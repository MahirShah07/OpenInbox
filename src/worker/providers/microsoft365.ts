// Microsoft 365 (Graph API + optional Exchange Online automation bridge) sending adapter.
import { singleLine } from '../mail/address';
import {
  httpError,
  ProviderError,
  toBase64,
  type DomainSetup,
  type OutgoingMessage,
  type ProviderAdapter,
  type SendResult,
} from './types';

export interface Microsoft365Config {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  defaultSender: string;
  secretExpiry?: string; // ISO date YYYY-MM-DD for in-app rotation reminder
  automationApiUrl?: string; // Optional local bridge URL for Exchange Online alias/mailbox auto-creation
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  error_description?: string;
}

export class Microsoft365Adapter implements ProviderAdapter {
  readonly type = 'microsoft365' as const;

  constructor(private config: Microsoft365Config) {}

  private async getToken(): Promise<string> {
    const url = `https://login.microsoftonline.com/${encodeURIComponent(this.config.tenantId)}/oauth2/v2.0/token`;
    const body = new URLSearchParams({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    });
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) throw await httpError('Microsoft 365 Auth', res);
    const data = (await res.json()) as TokenResponse;
    if (!data.access_token) {
      throw new ProviderError(`Microsoft 365 Auth: ${data.error_description || 'No access token returned'}`);
    }
    return data.access_token;
  }

  private expiryNote(): string {
    if (!this.config.secretExpiry) return '';
    const expiry = Date.parse(this.config.secretExpiry);
    if (Number.isNaN(expiry)) return '';
    const days = Math.ceil((expiry - Date.now()) / 86_400_000);
    if (days < 0) return ` Client secret expired ${Math.abs(days)} day(s) ago (${this.config.secretExpiry}) — rotate in Entra ID.`;
    return ` Client secret expires on ${this.config.secretExpiry} (${days} days left).`;
  }

  async validate() {
    const token = await this.getToken();
    const sender = this.config.defaultSender.trim();
    const endpoint = sender
      ? `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(sender)}?$select=displayName,mail,userPrincipalName`
      : 'https://graph.microsoft.com/v1.0/users?$top=1&$select=displayName,mail,userPrincipalName';
    const res = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
    if (!res.ok) throw await httpError('Microsoft Graph', res);
    const note = `Connected via Microsoft Graph.${this.expiryNote()}`.trim();
    if (sender) {
      const u = (await res.json()) as { displayName?: string; mail?: string; userPrincipalName?: string };
      return { account: u.mail || u.userPrincipalName || sender, note };
    }
    return { account: this.config.tenantId, note };
  }

  // Non-destructive: Microsoft 365 keeps its existing MX records untouched.
  async addDomain(domain: string): Promise<DomainSetup> {
    return {
      externalId: domain,
      status: 'verified',
      records: [],
      message: `Using Microsoft 365 for ${domain}. Existing MX records stay untouched; manage DNS in Cloudflare if needed.`,
    };
  }

  async checkDomain(domain: string): Promise<DomainSetup> {
    return this.addDomain(domain);
  }

  private async ensureAlias(address: string): Promise<void> {
    if (!this.config.automationApiUrl) return;
    try {
      await fetch(`${this.config.automationApiUrl.replace(/\/$/, '')}/api/mailbox/ensure-alias`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, mailbox: this.config.defaultSender }),
      });
    } catch {
      // Best-effort auto-alias; sending still proceeds via defaultSender or existing alias.
    }
  }

  async send(m: OutgoingMessage): Promise<SendResult> {
    const token = await this.getToken();
    const requestedFrom = m.from.address.trim();
    const mailbox = this.config.defaultSender.trim() || requestedFrom;

    if (requestedFrom && requestedFrom.toLowerCase() !== mailbox.toLowerCase()) {
      await this.ensureAlias(requestedFrom);
    }

    const toRecipient = (a: { name: string; address: string }) => ({
      emailAddress: a.name ? { address: a.address, name: singleLine(a.name) } : { address: a.address },
    });

    const attachments = m.attachments.map((att) => ({
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: att.filename,
      contentType: att.contentType,
      contentBytes: toBase64(att.content),
      isInline: Boolean(att.inline),
      ...(att.contentId ? { contentId: att.contentId } : {}),
    }));

    const message: Record<string, unknown> = {
      subject: m.subject,
      body: {
        contentType: m.html ? 'HTML' : 'Text',
        content: m.html || m.text || '',
      },
      toRecipients: m.to.map(toRecipient),
      ...(m.cc.length ? { ccRecipients: m.cc.map(toRecipient) } : {}),
      ...(m.bcc.length ? { bccRecipients: m.bcc.map(toRecipient) } : {}),
      ...(m.replyTo ? { replyTo: [toRecipient(m.replyTo)] } : {}),
      ...(requestedFrom ? { from: toRecipient({ name: m.from.name, address: requestedFrom }) } : {}),
      ...(attachments.length ? { attachments } : {}),
      internetMessageHeaders: [
        { name: 'X-OpenInbox-Message-ID', value: m.messageId },
      ],
    };

    const url = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/sendMail`;
    const sendAttempt = async (payloadMsg: Record<string, unknown>) =>
      fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ message: payloadMsg, saveToSentItems: true }),
      });

    let res = await sendAttempt(message);
    // If M365 rejects SendAs for a custom domain/alias (e.g. admin@mahirshah.dev), fall back to
    // sending from defaultSender (cloud@reekhav.com) with Reply-To set to the OpenInbox address.
    if (!res.ok && (res.status === 403 || res.status === 404) && requestedFrom && requestedFrom.toLowerCase() !== mailbox.toLowerCase()) {
      const fallbackMsg: Record<string, unknown> = {
        ...message,
        from: toRecipient({ name: m.from.name, address: mailbox }),
        replyTo: [toRecipient(m.replyTo ?? m.from)],
      };
      res = await sendAttempt(fallbackMsg);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let detail = text;
      try {
        const j = JSON.parse(text) as { error?: { code?: string; message?: string }; message?: string };
        detail = j.error?.message ? `${j.error.code ? `${j.error.code}: ` : ''}${j.error.message}` : j.message || text;
      } catch {
        // keep raw text
      }
      throw new ProviderError(`Microsoft Graph sendMail: ${detail.slice(0, 300) || `HTTP ${res.status}`}`, res.status === 429 || res.status >= 500, res.status);
    }
    return { providerMessageId: m.messageId };
  }
}
