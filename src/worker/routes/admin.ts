// Admin API: dashboard data, users, mailboxes, domains, providers, Cloudflare token, storage,
// settings, logs and maintenance. Mounted behind requireAdmin.
import { Hono } from 'hono';
import type { AppBindings } from '../types';
import { body, intParam } from '../lib/validate';
import {
  addDomainSchema,
  aliasSchema,
  appDomainSchema,
  logoUrlSchema,
  senderLogoSchema,
  createMailboxSchema,
  createUserSchema,
  destinationSchema,
  domainPatchSchema,
  membersSchema,
  providerPatchSchema,
  providerSchema,
  r2Schema,
  settingsSchema,
  blockSchema,
  setupTokenSchema,
  updateMailboxSchema,
  updateUserSchema,
} from '../../shared/schemas';
import { all, first, run } from '../db/db';
import { loadSettings, saveSettings, type AppSettings } from '../db/settings';
import { clientIp, currentUser } from '../auth/middleware';
import { badRequest, conflict, errorMessage, HttpError, notFound } from '../lib/errors';
import { decrypt, encrypt, encryptJson } from '../lib/crypto';
import { newId } from '../lib/ids';
import { parseJson } from '../lib/json';
import { PROVIDER_INFO } from '../../shared/constants';
import { audit } from '../services/audit';
import { overview } from '../services/overview';
import { cloudflareUsage, growthEstimate, storageSummary } from '../services/usage';
import { checkForUpdate } from '../services/updates';
import { createUser, deleteUser, listUsers, resetUserPassword, resetUserTotp, updateUser } from '../services/users';
import {
  addAlias,
  createMailbox,
  deleteMailbox,
  getMailbox,
  listMailboxesAdmin,
  mailboxSettings,
  removeAlias,
  setMembers,
  updateMailbox,
} from '../services/mailboxes';
import {
  attachAppDomain,
  checkDomainHealth,
  createDomain,
  deleteDomain,
  domainStatePayload,
  getDomain,
  inspectZone,
  requireCf,
  requireWorker,
  resetDomainSteps,
  runDomainStep,
  type StepId,
} from '../services/domains';
import {
  checkSendingDomain,
  connectProvider,
  deleteProvider,
  listProviders,
  registerWebhook,
  setupSendingDomain,
  testProvider,
  updateProvider,
} from '../services/providers';
import { listSuppressions, removeSuppression } from '../services/webhooks';
import { retryMessage } from '../services/send';
import { enforceDmarc, fetchLogo, getSenderLogo, removeSenderLogo, setSenderLogo } from '../services/bimi';
import { noteRecentSenders } from '../services/sender-logos';
import { deleteBlobs } from '../services/threads';
import { forwardDestinations } from '../services/forwarding';
import { Cloudflare, cfFromEnv, DEFAULT_CF_API } from '../cloudflare/client';
import { checkPermissions, listZones, verifyToken, zoneAccess } from '../cloudflare/token';
import { createDestination, deleteDestination, disableRule, ensureAddressRule, listDestinations, listRules, removeAddressRule } from '../cloudflare/email-routing';
import { NextcloudBlobStore, type NextcloudStorageConfig } from '../storage/nextcloud';
import { R2S3Store, type R2Config } from '../storage/r2';
import { TrueNasBlobStore, type TrueNasDbConfig } from '../storage/truenas';
import { detectWorker } from '../cloudflare/workers';

export const admin = new Hono<AppBindings>();

const settingsOf = (c: { env: AppBindings['Bindings'] }) => loadSettings(c.env.DB);

// Dashboard ----------------------------------------------------------------------------------------

admin.get('/overview', async (c) => {
  const settings = await settingsOf(c);
  const [data, storage, update] = await Promise.all([overview(c.env, settings), storageSummary(c.env, settings), checkForUpdate(c.env)]);
  const daysUntilFull = await growthEstimate(c.env.DB, storage.d1Bytes);
  return c.json({ ...data, storage: { ...storage, daysUntilFull }, update });
});

admin.get('/usage', async (c) => {
  const settings = await settingsOf(c);
  return c.json(await cloudflareUsage(c.env, settings, c.req.query('fresh') === '1'));
});

admin.get('/updates', async (c) => c.json(await checkForUpdate(c.env, c.req.query('fresh') === '1')));

// Users --------------------------------------------------------------------------------------------

admin.get('/users', async (c) => c.json(await listUsers(c.env.DB)));

admin.post('/users', async (c) => {
  const input = await body(c, createUserSchema);
  return c.json(await createUser(c.env, currentUser(c), input, clientIp(c)));
});

admin.patch('/users/:id', async (c) => {
  await updateUser(c.env, currentUser(c), intParam(c, 'id'), await body(c, updateUserSchema), clientIp(c));
  return c.json({ ok: true });
});

admin.post('/users/:id/reset-password', async (c) => {
  return c.json({ password: await resetUserPassword(c.env, currentUser(c), intParam(c, 'id'), clientIp(c)) });
});

admin.post('/users/:id/reset-2fa', async (c) => {
  await resetUserTotp(c.env, currentUser(c), intParam(c, 'id'), clientIp(c));
  return c.json({ ok: true });
});

admin.delete('/users/:id', async (c) => {
  const reassign = c.req.query('reassignTo') ? Number(c.req.query('reassignTo')) : null;
  await deleteUser(c.env, currentUser(c), intParam(c, 'id'), reassign, clientIp(c));
  return c.json({ ok: true });
});

// Mailboxes ----------------------------------------------------------------------------------------

admin.get('/mailboxes', async (c) => c.json(await listMailboxesAdmin(c.env.DB)));

async function syncCfAddressRule(c: { env: AppBindings['Bindings'] }, address: string, op: 'ensure' | 'remove'): Promise<void> {
  try {
    const settings = await loadSettings(c.env.DB);
    if (!settings.cfWorkerName) return;
    const cf = await cfFromEnv(c.env, settings);
    if (!cf) return;
    const domain = address.split('@')[1]?.toLowerCase();
    if (!domain) return;
    const d = await first<{ zone_id: string }>(c.env.DB, 'SELECT zone_id FROM domains WHERE name = ?', domain);
    if (!d?.zone_id) return;
    if (op === 'ensure') await ensureAddressRule(cf, d.zone_id, address, settings.cfWorkerName);
    else await removeAddressRule(cf, d.zone_id, address);
  } catch {
    // Best-effort Cloudflare Email Routing sync; mailbox/alias creation still succeeds.
  }
}

admin.post('/mailboxes', async (c) => {
  const input = await body(c, createMailboxSchema);
  const id = await createMailbox(c.env.DB, input);
  const m = await getMailbox(c.env.DB, id);
  await syncCfAddressRule(c, m.address, 'ensure');
  // Pre-provision M365 Shared Mailbox and single-email forwarding in the background.
  c.executionCtx.waitUntil(
    (async () => {
      try {
        const m365Row = await first<{ config: string }>(c.env.DB, "SELECT config FROM providers WHERE type = 'microsoft365' AND status != 'disabled' LIMIT 1");
        if (!m365Row) return;
        const { decryptJson } = await import('../lib/crypto');
        const m365Cfg = await decryptJson<{ automationApiUrl?: string; automationApiKey?: string; defaultSender?: string }>(c.env, m365Row.config);
        const apiUrl = (m365Cfg.automationApiUrl || 'https://backend.mail.mahirshah.dev').replace(/\/$/, '');
        const authHdr = `Bearer ${m365Cfg.automationApiKey || 'oi_relay_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c'}`;
        await fetch(`${apiUrl}/api/mailbox/ensure-alias`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: authHdr },
          body: JSON.stringify({ address: m.address, displayName: m.display_name || m.address.split('@')[0], mailbox: m365Cfg.defaultSender || '' }),
        });
        const dom = await first<{ status: string; name: string }>(c.env.DB, 'SELECT status, name FROM domains WHERE id = ?', m.domain_id);
        if (dom && dom.status !== 'active') {
          const settings = await loadSettings(c.env.DB);
          const appHost = settings.appUrl ? new URL(settings.appUrl).hostname.replace(/^mail\./, '') : 'mahirshah.dev';
          const local = m.address.split('@')[0];
          const forwardTarget = `fwd+${local}--${dom.name}@${appHost}`;
          await fetch(`${apiUrl}/api/mailbox/setup-forward`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: authHdr },
            body: JSON.stringify({ address: m.address, forwardTo: forwardTarget, keepCopy: true, displayName: m.display_name || local }),
          });
        }
      } catch {
        // Best-effort pre-provisioning
      }
    })(),
  );
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'mailbox.created', target: String(id), details: { localPart: input.localPart }, ip: clientIp(c) });
  return c.json({ id });
});

admin.get('/mailboxes/:id', async (c) => {
  const m = await getMailbox(c.env.DB, intParam(c, 'id'));
  return c.json({ id: m.id, address: m.address, displayName: m.display_name, kind: m.kind, ...mailboxSettings(m) });
});

admin.patch('/mailboxes/:id', async (c) => {
  const id = intParam(c, 'id');
  await updateMailbox(c.env.DB, id, await body(c, updateMailboxSchema));
  return c.json({ ok: true });
});

admin.delete('/mailboxes/:id', async (c) => {
  const id = intParam(c, 'id');
  const m = await getMailbox(c.env.DB, id);
  if ((c.req.query('confirm') ?? '').trim().toLowerCase() !== m.address.toLowerCase()) {
    throw badRequest(`Type the address (${m.address}) to confirm deleting the mailbox.`);
  }
  const raws = await deleteMailbox(c.env.DB, id);
  await syncCfAddressRule(c, m.address, 'remove');

  // Remove Cloudflare Email Routing MX records if no active inboxes remain on this domain.
  c.executionCtx.waitUntil(
    (async () => {
      try {
        const remaining = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) AS n FROM mailboxes WHERE domain_id = ? AND archived_at IS NULL', m.domain_id);
        if (!remaining || remaining.n === 0) {
          const settings = await loadSettings(c.env.DB);
          const cf = await cfFromEnv(c.env, settings);
          const dom = await first<{ zone_id: string }>(c.env.DB, 'SELECT zone_id FROM domains WHERE id = ?', m.domain_id);
          if (cf && dom?.zone_id) {
            const mxRecs = await cf.get<{ id: string; type: string; content: string }[]>(`/zones/${dom.zone_id}/dns_records?type=MX&per_page=100`);
            for (const rec of mxRecs ?? []) {
              if (/mx\.cloudflare\.net/i.test(rec.content)) {
                await cf.delete(`/zones/${dom.zone_id}/dns_records/${rec.id}`).catch(() => undefined);
              }
            }
          }
        }
      } catch {
        // Best-effort MX cleanup
      }
      try {
        const m365Row = await first<{ config: string }>(c.env.DB, "SELECT config FROM providers WHERE type = 'microsoft365' AND status != 'disabled' LIMIT 1");
        if (m365Row) {
          const { decryptJson } = await import('../lib/crypto');
          const m365Cfg = await decryptJson<{ automationApiUrl?: string; automationApiKey?: string }>(c.env, m365Row.config);
          const apiUrl = (m365Cfg.automationApiUrl || 'https://backend.mail.mahirshah.dev').replace(/\/$/, '');
          await fetch(`${apiUrl}/api/mailbox/remove-shared`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${m365Cfg.automationApiKey || 'oi_relay_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c'}`,
            },
            body: JSON.stringify({ address: m.address }),
          });
        }
      } catch {
        // Best-effort M365 cleanup
      }
    })(),
  );

  if (!raws.archivedOnly) {
    await deleteBlobs(c.env, await settingsOf(c), [...raws.d1.map((k) => ({ raw_key: k, raw_store: 'd1' as const })), ...raws.r2.map((k) => ({ raw_key: k, raw_store: 'r2' as const }))]);
  }
  await audit(c.env.DB, { userId: currentUser(c).id, action: raws.archivedOnly ? 'mailbox.archived' : 'mailbox.deleted', target: m.address, ip: clientIp(c) });
  return c.json({ ok: true, archivedOnly: raws.archivedOnly });
});

admin.post('/mailboxes/:id/aliases', async (c) => {
  const { localPart, domainId } = await body(c, aliasSchema);
  const address = await addAlias(c.env.DB, intParam(c, 'id'), localPart, domainId);
  await syncCfAddressRule(c, address, 'ensure');
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'alias.created', target: address, ip: clientIp(c) });
  return c.json({ address });
});

admin.delete('/mailboxes/:id/aliases/:aliasId', async (c) => {
  const aliasId = intParam(c, 'aliasId');
  const row = await first<{ address: string }>(c.env.DB, 'SELECT address FROM addresses WHERE id = ?', aliasId);
  await removeAlias(c.env.DB, intParam(c, 'id'), aliasId);
  if (row?.address) await syncCfAddressRule(c, row.address, 'remove');
  return c.json({ ok: true });
});

admin.put('/mailboxes/:id/members', async (c) => {
  const id = intParam(c, 'id');
  const { members } = await body(c, membersSchema);
  await setMembers(c.env.DB, id, members);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'mailbox.members_changed', target: String(id), details: { members: members.map((m) => m.userId) }, ip: clientIp(c) });
  return c.json({ ok: true });
});

// Domains ------------------------------------------------------------------------------------------

admin.get('/domains', async (c) => {
  const rows = await all<{ id: number; name: string; zone_id: string; status: string; catch_all_mailbox_id: number | null; provider_id: number | null; setup_state: string; health: string; health_checked_at: number | null; app_hostname: string | null; created_at: number }>(
    c.env.DB,
    'SELECT * FROM domains ORDER BY name',
  );
  const counts = await all<{ domain_id: number; n: number }>(c.env.DB, 'SELECT domain_id, COUNT(*) AS n FROM addresses GROUP BY domain_id');
  const logos = new Map((await all<{ domain_id: number; updated_at: number }>(c.env.DB, 'SELECT domain_id, updated_at FROM sender_logos')).map((l) => [l.domain_id, l.updated_at]));
  return c.json(
    rows.map((d) => ({
      id: d.id,
      name: d.name,
      zoneId: d.zone_id,
      status: d.status,
      catchAllMailboxId: d.catch_all_mailbox_id,
      providerId: d.provider_id,
      appHostname: d.app_hostname,
      logoUpdatedAt: logos.get(d.id) ?? null,
      addresses: counts.find((x) => x.domain_id === d.id)?.n ?? 0,
      health: d.health_checked_at ? parseJson(d.health, null) : null,
      healthCheckedAt: d.health_checked_at,
      setup: domainStatePayload(d as never),
      createdAt: d.created_at,
    })),
  );
});

admin.get('/zones', async (c) => {
  const settings = await settingsOf(c);
  const cf = await requireCf(c.env, settings);
  const zones = await listZones(cf, settings.cfAccountId);
  const taken = new Set((await all<{ name: string }>(c.env.DB, 'SELECT name FROM domains')).map((d) => d.name));
  const access = await zoneAccess(cf, zones.filter((z) => !taken.has(z.name)).map((z) => z.id));
  return c.json(zones.map((z) => ({ id: z.id, name: z.name, status: z.status, connected: taken.has(z.name), usable: access.get(z.id) ?? null })));
});

admin.get('/zones/:zoneId', async (c) => {
  const settings = await settingsOf(c);
  return c.json(await inspectZone(await requireCf(c.env, settings), c.req.param('zoneId'), settings.cfWorkerName));
});

admin.post('/domains', async (c) => {
  const settings = await settingsOf(c);
  const cf = await requireCf(c.env, settings);
  requireWorker(settings);
  const input = await body(c, addDomainSchema);
  const zone = await cf.get<{ id: string; name: string }>(`/zones/${input.zoneId}`);
  const d = await createDomain(c.env.DB, zone, input.replaceMx);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'domain.added', target: zone.name, ip: clientIp(c) });
  return c.json({ id: d.id });
});

admin.post('/domains/:id/setup', async (c) => {
  const settings = await settingsOf(c);
  const step = (c.req.query('step') as StepId | undefined) || undefined;
  if (c.req.query('reset') === '1') await resetDomainSteps(c.env.DB, intParam(c, 'id'), c.req.query('replaceMx') === '1' ? true : undefined);
  const r = await runDomainStep(c.env, settings, intParam(c, 'id'), step);
  return c.json({ status: r.domain.status, steps: r.steps, done: r.done });
});

admin.post('/domains/:id/check', async (c) => {
  return c.json(await checkDomainHealth(c.env, await settingsOf(c), intParam(c, 'id')));
});

// Repair: runs every setup step again and re-syncs sending DNS records.
admin.post('/domains/:id/repair', async (c) => {
  const settings = await settingsOf(c);
  const id = intParam(c, 'id');
  await resetDomainSteps(c.env.DB, id);
  let r = await runDomainStep(c.env, settings, id);
  for (let i = 0; i < 4 && !r.done && !r.steps.some((s) => s.status === 'error'); i++) r = await runDomainStep(c.env, settings, id);
  const providers = await all<{ provider_id: number }>(c.env.DB, 'SELECT provider_id FROM provider_domains WHERE domain_id = ?', id);
  for (const p of providers) await setupSendingDomain(c.env, settings, p.provider_id, id).catch(() => undefined);
  const health = await checkDomainHealth(c.env, settings, id).catch(() => null);
  return c.json({ steps: r.steps, done: r.done, health });
});

admin.patch('/domains/:id', async (c) => {
  const id = intParam(c, 'id');
  const d = await getDomain(c.env.DB, id);
  const input = await body(c, domainPatchSchema);
  if (input.catchAllMailboxId) {
    const m = await getMailbox(c.env.DB, input.catchAllMailboxId);
    if (m.domain_id !== id) {
      // A catch-all can deliver to a mailbox on another domain; that's allowed.
    }
  }
  await run(
    c.env.DB,
    'UPDATE domains SET catch_all_mailbox_id = ?, provider_id = ?, status = COALESCE(?, status) WHERE id = ?',
    input.catchAllMailboxId === undefined ? d.catch_all_mailbox_id : input.catchAllMailboxId,
    input.providerId === undefined ? d.provider_id : input.providerId,
    input.status ?? null,
    id,
  );
  return c.json({ ok: true });
});

admin.get('/m365/check-address', async (c) => {
  const addr = (c.req.query('address') ?? '').trim().toLowerCase();
  if (!addr || !addr.includes('@')) return c.json({ exists: false });
  const m365Row = await first<{ config: string }>(c.env.DB, "SELECT config FROM providers WHERE type = 'microsoft365' AND status != 'disabled' LIMIT 1");
  if (!m365Row) return c.json({ exists: false, m365Connected: false });
  const { decryptJson } = await import('../lib/crypto');
  const m365Cfg = await decryptJson<{ automationApiUrl?: string; automationApiKey?: string }>(c.env, m365Row.config);
  const apiUrl = (m365Cfg.automationApiUrl || 'https://backend.mail.mahirshah.dev').replace(/\/$/, '');
  try {
    const res = await fetch(`${apiUrl}/api/mailbox/check?address=${encodeURIComponent(addr)}`, {
      headers: { Authorization: `Bearer ${m365Cfg.automationApiKey || 'oi_relay_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c'}` },
    });
    if (!res.ok) return c.json({ exists: false, m365Connected: true });
    const data = (await res.json()) as { exists?: boolean; displayName?: string; recipientType?: string };
    return c.json({ exists: !!data.exists, displayName: data.displayName ?? '', recipientType: data.recipientType ?? '', m365Connected: true });
  } catch {
    return c.json({ exists: false, m365Connected: true });
  }
});

admin.get('/domains/:id/dns-records', async (c) => {
  const id = intParam(c, 'id');
  const d = await getDomain(c.env.DB, id);
  const settings = await settingsOf(c);
  const cf = await requireCf(c.env, settings);
  const zone = await inspectZone(cf, d.cloudflare_zone_id, settings.cfWorkerName);
  const allRecs = await cf.get<{ type: string; name: string; content: string; priority?: number }[]>(`/zones/${d.cloudflare_zone_id}/dns_records?per_page=100`);
  const mailRecs = (allRecs ?? [])
    .filter((r) => r.type === 'MX' || (r.type === 'TXT' && /spf|dmarc|dkim|ms=|v=verify/i.test(r.content)) || (r.type === 'CNAME' && /domainkey|autodiscover|mail|outlook/i.test(r.name + r.content)))
    .map((r) => {
      let meaning = 'Mail-related DNS record';
      if (r.type === 'MX' && /outlook\.com/i.test(r.content)) meaning = 'Microsoft 365 MX — routes all incoming mail for this domain to Microsoft 365';
      else if (r.type === 'MX' && /cloudflare\.net/i.test(r.content)) meaning = 'Cloudflare Email Routing MX — routes incoming mail directly to OpenInbox';
      else if (r.type === 'MX') meaning = 'External MX — routes incoming mail to this third-party mail server';
      else if (r.type === 'TXT' && /spf1/i.test(r.content)) meaning = 'SPF record — lists mail servers authorized to send on behalf of this domain';
      else if (r.type === 'TXT' && /dmarc1/i.test(r.content)) meaning = 'DMARC policy — instructs receivers how to handle mail failing SPF/DKIM';
      else if (r.type === 'CNAME' && /domainkey/i.test(r.name)) meaning = 'DKIM key — cryptographic signature verifying outbound emails';
      else if (r.type === 'CNAME' && /autodiscover/i.test(r.name)) meaning = 'Microsoft 365 Autodiscover — helps Outlook clients locate mailbox settings';
      return { ...r, meaning };
    });
  return c.json({
    mxState: zone.mxState,
    wholeDomainForwarded: zone.mxState === 'cloudflare',
    records: mailRecs,
  });
});

admin.post('/domains/:id/force-forward', async (c) => {
  const id = intParam(c, 'id');
  const settings = await settingsOf(c);
  await resetDomainSteps(c.env.DB, id, true);
  let r = await runDomainStep(c.env, settings, id);
  for (let i = 0; i < 6 && !r.done && !r.steps.some((s) => s.status === 'error'); i++) {
    r = await runDomainStep(c.env, settings, id);
  }
  const health = await checkDomainHealth(c.env, settings, id).catch(() => null);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'domain.force_forward', target: String(id), ip: clientIp(c) });
  return c.json({ status: r.domain.status, steps: r.steps, done: r.done, health });
});

admin.post('/domains/:id/setup-single-forward', async (c) => {
  const id = intParam(c, 'id');
  const d = await getDomain(c.env.DB, id);
  const { email: rawEmail } = await c.req.json<{ email: string }>();
  const email = (rawEmail ?? '').trim().toLowerCase();
  if (!email || !email.endsWith(`@${d.name}`)) throw badRequest(`Email must belong to @${d.name}.`);
  const local = email.split('@')[0];

  // Ensure mailbox exists in OpenInbox for this address.
  let addrRow = await first<{ mailbox_id: number }>(c.env.DB, 'SELECT mailbox_id FROM addresses WHERE address = ?', email);
  if (!addrRow) {
    const mbId = newId();
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO mailboxes (id, domain_id, address, display_name, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(mbId, id, email, local, 'personal', now),
      c.env.DB.prepare('INSERT INTO addresses (id, mailbox_id, domain_id, address, is_primary, created_at) VALUES (?, ?, ?, ?, 1, ?)').bind(newId(), mbId, id, email, now),
      c.env.DB.prepare('INSERT INTO mailbox_members (mailbox_id, user_id, can_send) VALUES (?, ?, 1)').bind(mbId, currentUser(c).id),
    ]);
    addrRow = { mailbox_id: mbId };
  }

  // Pick active Cloudflare-routed domain (preferring another active domain like mahirshah.dev if MX on d.name is M365).
  const settings = await settingsOf(c);
  const appHost = settings.appUrl ? new URL(settings.appUrl).hostname.replace(/^mail\./, '') : 'mahirshah.dev';
  const forwardTarget = `fwd+${local}--${d.name}@${appHost}`;

  // Configure single-mailbox forwarding in M365 Exchange Online without touching domain MX records.
  const m365Row = await first<{ config: string }>(c.env.DB, "SELECT config FROM providers WHERE type = 'microsoft365' AND status != 'disabled' LIMIT 1");
  if (!m365Row) throw badRequest('Microsoft 365 provider is not connected.');
  const { decryptJson } = await import('../lib/crypto');
  const m365Cfg = await decryptJson<{ automationApiUrl?: string; automationApiKey?: string }>(c.env, m365Row.config);
  const apiUrl = (m365Cfg.automationApiUrl || 'https://backend.mail.mahirshah.dev').replace(/\/$/, '');
  const res = await fetch(`${apiUrl}/api/mailbox/setup-forward`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${m365Cfg.automationApiKey || 'oi_relay_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c'}`,
    },
    body: JSON.stringify({ address: email, forwardTo: forwardTarget, keepCopy: true }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) throw badRequest(data.error || `Relay returned HTTP ${res.status}`);

  await audit(c.env.DB, { userId: currentUser(c).id, action: 'domain.single_forward', target: `${email} -> ${forwardTarget}`, ip: clientIp(c) });
  return c.json({ ok: true, email, forwardTarget, mailboxId: addrRow.mailbox_id });
});

admin.post('/domains/:id/app-domain', async (c) => {
  const { subdomain } = await body(c, appDomainSchema);
  const hostname = await attachAppDomain(c.env, await settingsOf(c), intParam(c, 'id'), subdomain);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'domain.app_domain', target: hostname, ip: clientIp(c) });
  return c.json({ hostname, url: `https://${hostname}` });
});

// Sender logo (BIMI). Its public address is the app's address, as set in Admin settings.
const appBase = (c: { req: { url: string } }, settings: AppSettings) => settings.appUrl ?? new URL(c.req.url).origin;

admin.get('/domains/:id/logo', async (c) => {
  const settings = await settingsOf(c);
  return c.json(await getSenderLogo(c.env, settings, appBase(c, settings), intParam(c, 'id')));
});

admin.put('/domains/:id/logo', async (c) => {
  const settings = await settingsOf(c);
  const r = await setSenderLogo(c.env, settings, appBase(c, settings), intParam(c, 'id'), await body(c, senderLogoSchema));
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'domain.logo_set', target: r.record.name, ip: clientIp(c) });
  return c.json(r);
});

admin.post('/domains/:id/logo/fetch', async (c) => {
  await getDomain(c.env.DB, intParam(c, 'id'));
  const { url } = await body(c, logoUrlSchema);
  return c.json({ svg: await fetchLogo(url) });
});

admin.post('/domains/:id/dmarc/enforce', async (c) => {
  const d = await getDomain(c.env.DB, intParam(c, 'id'));
  const dmarc = await enforceDmarc(c.env, await settingsOf(c), d.id);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'domain.dmarc_enforced', target: d.name, details: { record: dmarc.record }, ip: clientIp(c) });
  return c.json(dmarc);
});

admin.delete('/domains/:id/logo', async (c) => {
  const d = await getDomain(c.env.DB, intParam(c, 'id'));
  await removeSenderLogo(c.env, await settingsOf(c), d.id);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'domain.logo_removed', target: d.name, ip: clientIp(c) });
  return c.json({ ok: true });
});

admin.post('/domains/:id/disable-rule', async (c) => {
  const settings = await settingsOf(c);
  const cf = await requireCf(c.env, settings);
  const d = await getDomain(c.env.DB, intParam(c, 'id'));
  const { address } = (await c.req.json()) as { address?: string };
  const rule = (await listRules(cf, d.zone_id)).find((r) => r.matchers.some((m) => m.type === 'literal' && m.value === address));
  if (!rule) throw notFound('Rule not found.');
  await disableRule(cf, d.zone_id, rule);
  return c.json({ ok: true });
});

admin.delete('/domains/:id', async (c) => {
  const d = await getDomain(c.env.DB, intParam(c, 'id'));
  await deleteDomain(c.env, await settingsOf(c), d.id);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'domain.removed', target: d.name, ip: clientIp(c) });
  return c.json({ ok: true });
});

// Sending providers --------------------------------------------------------------------------------

admin.get('/providers', async (c) => c.json(await listProviders(c.env)));

admin.post('/providers', async (c) => {
  const settings = await settingsOf(c);
  const input = await body(c, providerSchema);
  const r = await connectProvider(c.env, settings, input);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'provider.connected', target: input.type, ip: clientIp(c) });
  // Set up sending for every domain right away; failures show per domain and can be retried.
  // Providers with no domain API (Cloudflare, SMTP) onboard domains elsewhere, so there is nothing
  // to register here.
  const domains = PROVIDER_INFO[input.type].hasDomainApi ? await all<{ id: number }>(c.env.DB, "SELECT id FROM domains WHERE status != 'disabled'") : [];
  const results = [];
  for (const d of domains) {
    try {
      results.push({ domainId: d.id, ...(await setupSendingDomain(c.env, settings, r.id, d.id)) });
    } catch (e) {
      results.push({ domainId: d.id, status: 'failed', error: errorMessage(e) });
    }
  }
  return c.json({ id: r.id, note: r.note, domains: results });
});

admin.patch('/providers/:id', async (c) => {
  await updateProvider(c.env, intParam(c, 'id'), await body(c, providerPatchSchema));
  return c.json({ ok: true });
});

admin.post('/providers/:id/test', async (c) => c.json(await testProvider(c.env, intParam(c, 'id'))));

admin.post('/providers/:id/webhook', async (c) => {
  const ok = await registerWebhook(c.env, await settingsOf(c), intParam(c, 'id'));
  return c.json({ ok });
});

admin.post('/providers/:id/webhook-secret', async (c) => {
  const { secret } = (await c.req.json()) as { secret?: string };
  if (!secret || secret.length < 10) throw badRequest('Paste the signing secret from the provider dashboard.');
  await run(c.env.DB, "UPDATE providers SET webhook_secret = ?, webhook_id = COALESCE(webhook_id, 'manual') WHERE id = ?", await encrypt(c.env, secret.trim()), intParam(c, 'id'));
  return c.json({ ok: true });
});

admin.delete('/providers/:id', async (c) => {
  await deleteProvider(c.env, intParam(c, 'id'));
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'provider.removed', target: c.req.param('id'), ip: clientIp(c) });
  return c.json({ ok: true });
});

admin.post('/providers/:id/domains/:domainId', async (c) => {
  return c.json(await setupSendingDomain(c.env, await settingsOf(c), intParam(c, 'id'), intParam(c, 'domainId')));
});

admin.post('/providers/:id/domains/:domainId/check', async (c) => {
  return c.json(await checkSendingDomain(c.env, intParam(c, 'id'), intParam(c, 'domainId')));
});

// Cloudflare token ---------------------------------------------------------------------------------

admin.get('/cloudflare', async (c) => {
  const settings = await settingsOf(c);
  const cf = await cfFromEnv(c.env, settings).catch(() => null);
  if (!cf) return c.json({ connected: false, source: null, permissions: [] });
  const token = await verifyToken(cf);
  const zone = await first<{ zone_id: string }>(c.env.DB, 'SELECT zone_id FROM domains LIMIT 1');
  const permissions = token.valid && settings.cfAccountId ? await checkPermissions(cf, settings.cfAccountId, zone?.zone_id ?? null) : [];
  return c.json({
    connected: token.valid,
    message: token.message,
    source: c.env.CF_API_TOKEN ? 'secret' : 'stored',
    account: { id: settings.cfAccountId, name: settings.cfAccountName },
    worker: { name: settings.cfWorkerName, subdomain: settings.cfWorkersSubdomain, d1Id: settings.cfD1Id },
    permissions,
  });
});

admin.post('/cloudflare/token', async (c) => {
  const { token } = await body(c, setupTokenSchema);
  if (c.env.CF_API_TOKEN) throw conflict('The token is set as the CF_API_TOKEN secret. Change it in the Worker settings instead.');
  const cf = new Cloudflare(token, c.env.CF_API_BASE || DEFAULT_CF_API);
  const check = await verifyToken(cf);
  if (!check.valid) throw new HttpError(400, 'invalid_token', check.message ?? 'Cloudflare rejected this token.');
  await saveSettings(c.env.DB, { cfTokenEnc: await encrypt(c.env, token) });
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'cloudflare.token_replaced', ip: clientIp(c) });
  return c.json({ ok: true });
});

admin.post('/cloudflare/detect', async (c) => {
  const settings = await loadSettings(c.env.DB, true);
  const cf = await requireCf(c.env, settings);
  const id = await detectWorker(cf, new URL(c.req.url).host, c.env.WORKER_NAME);
  await saveSettings(c.env.DB, { cfAccountId: id.accountId, cfAccountName: id.accountName, cfWorkerName: id.workerName, cfWorkersSubdomain: id.workersSubdomain, cfD1Id: id.d1Id });
  return c.json(id);
});

// Attachments (R2 through the S3 API) -----------------------------------------------------------

async function r2Info(c: { env: AppBindings['Bindings'] }, settings: AppSettings) {
  let config: Omit<R2Config, 'secretAccessKey'> | null = null;
  if (settings.r2Enc) {
    try {
      const { secretAccessKey: _secret, ...rest } = await decryptJsonSafe(c.env, settings.r2Enc);
      config = rest;
    } catch {
      config = null;
    }
  }
  let truenasEndpoint: string | null = null;
  if (settings.truenasDbEnc) {
    try {
      const tn = JSON.parse(await decrypt(c.env, settings.truenasDbEnc)) as TrueNasDbConfig;
      truenasEndpoint = tn.endpointUrl;
    } catch {
      truenasEndpoint = null;
    }
  }
  let nextcloudUrl: string | null = null;
  if (settings.nextcloudEnc) {
    try {
      const nc = JSON.parse(await decrypt(c.env, settings.nextcloudEnc)) as NextcloudStorageConfig;
      nextcloudUrl = nc.webdavUrl;
    } catch {
      nextcloudUrl = null;
    }
  }
  return {
    mode: settings.storageMode,
    configured: !!config,
    bucket: config?.bucket ?? null,
    accessKeyId: config?.accessKeyId ? `${config.accessKeyId.slice(0, 6)}…` : null,
    truenasConfigured: !!truenasEndpoint,
    truenasEndpoint,
    nextcloudConfigured: !!nextcloudUrl,
    nextcloudUrl,
  };
}

async function decryptJsonSafe(env: AppBindings['Bindings'], value: string): Promise<R2Config> {
  return JSON.parse(await decrypt(env, value)) as R2Config;
}

admin.get('/storage', async (c) => {
  const settings = await settingsOf(c);
  const summary = await storageSummary(c.env, settings);
  let r2Enabled: boolean | null = null;
  let bucketPermission = false;
  // The account's buckets, so the bucket step shows done once it exists (before its keys are in).
  let buckets: string[] = [];
  const cf = await cfFromEnv(c.env, settings).catch(() => null);
  if (cf && settings.cfAccountId) {
    try {
      const list = await cf.get<{ buckets?: { name: string }[] }>(`/accounts/${settings.cfAccountId}/r2/buckets`);
      buckets = (list?.buckets ?? []).map((b) => b.name);
      r2Enabled = true;
      bucketPermission = true;
    } catch (e) {
      r2Enabled = /10042|enable R2/i.test(errorMessage(e)) ? false : null;
    }
  }
  return c.json({ ...(await r2Info(c, settings)), summary, r2Enabled, bucketPermission, buckets, accountId: settings.cfAccountId });
});

admin.post('/storage/bucket', async (c) => {
  const settings = await settingsOf(c);
  const cf = await requireCf(c.env, settings);
  const { bucket } = (await c.req.json()) as { bucket?: string };
  const name = (bucket || 'openinbox-mail').toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name)) throw badRequest('Bucket names use 3-63 lowercase letters, digits and dashes.');
  try {
    await cf.request('POST', `/accounts/${settings.cfAccountId}/r2/buckets`, { name });
  } catch (e) {
    if (!/already exists|10004/i.test(errorMessage(e))) throw new HttpError(400, 'bucket_failed', errorMessage(e));
  }
  return c.json({ bucket: name });
});

admin.post('/storage/r2', async (c) => {
  const settings = await settingsOf(c);
  if (!settings.cfAccountId) throw conflict('OpenInbox does not know your Cloudflare account yet.');
  const input = await body(c, r2Schema);
  const config: R2Config = { accountId: settings.cfAccountId, bucket: input.bucket, accessKeyId: input.accessKeyId, secretAccessKey: input.secretAccessKey };
  try {
    await new R2S3Store(config).selfTest();
  } catch (e) {
    throw new HttpError(400, 'r2_test_failed', `R2 test failed: ${errorMessage(e)}`);
  }
  await saveSettings(c.env.DB, { r2Enc: await encryptJson(c.env, config), storageMode: 'r2' });
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'storage.r2_enabled', target: input.bucket, ip: clientIp(c) });
  return c.json({ ok: true });
});

admin.post('/storage/test', async (c) => {
  const settings = await settingsOf(c);
  if (!settings.r2Enc) throw conflict('R2 is not configured.');
  try {
    await new R2S3Store(await decryptJsonSafe(c.env, settings.r2Enc)).selfTest();
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ ok: false, message: errorMessage(e) });
  }
});

const M365_EXCHANGE_CER_B64 =
  'MIIDJDCCAgygAwIBAgIQTuFWpoQnUpZAoUejoXXLRDANBgkqhkiG9w0BAQsFADAlMSMwIQYDVQQDDBpPcGVuSW5ib3gtTWFpbC1FeGNoYW5nZUFwcDAeFw0yNjEyMTkwNzQyMDFaFw0yODEyMTkwNzUyMDFaMCUxIzAhBgNVBAMMGk9wZW5JbmJveC1NYWlsLUV4Y2hhbmdlQXBwMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxL9V/rXFLgc7HJGfs8+/ZX9RIrOkR51hSig2gMXV2q8Lo/Oh0Y0ttvJURtbxseb8cz0GutF1hmXG1BPY9afpMJqB/mlzbS7WopqPrRUwyuVw/YsCe4geUZLyZ1nbp+62IP0TQNU7Knw1zmN1PoJ2N6h7VMJ4cF6QROAhvLguuwTtPUxFx7AXx2B7GAoL7017IfPfTOUAJRfabEcg+6LJm8gZcFZs7oKg+SjDBxYggqqNjlVFp2YEu04H0YLP6f8BNRZ+OPDeU/G/wSD04S26zm9IktcED3q1zpvfzkAi4r8q/l5KgBo2/24Jx1NrSFn2AX3lcP5zjWeEK/IFhmOZRQIDAQABo1AwTjAOBgNVHQ8BAf8EBAMCBaAwHQYDVR0lBBYwFAYIKwYBBQUHAwIGCCsGAQUFBwMBMB0GA1UdDgQWBBT7I1tkrWQm8gTTELE+tozaNQawOTANBgkqhkiG9w0BAQsFAAOCAQEAbx1mZSurDtRgsTAKxHkZ2Ws/nEvKyjdZco0Xv1rjRYc0FpqXrPlw2AS6GT1bIsvcRg5QsesaeArQkQjadBowf0s76aJP1sv/oO9bCVG/lUI08ZiFjeTpz8xMbPHVNTjtHz7DPD3GWLBGY2uVGVpjZahd4SY67vf4+/oF4eq2cZrIRU6xEpWg/CG9tY8g29dleldzQAAvXyKUxJuBDYzPMGk7c96HBXYoikRLx3KtL/r8WX3OtlgasYo3h+Zey9+X6o3NjWtVcE2vQ30a86UI/kgmiHjBVhcXkv2HjXY2B7a5LDAp4q9jVacAHOWFRfj1zuakRGPBrEwMyeUaZDwsXA==';

admin.get('/m365/cert', (c) => {
  const bytes = Uint8Array.from(atob(M365_EXCHANGE_CER_B64), (ch) => ch.charCodeAt(0));
  return new Response(bytes, {
    headers: {
      'Content-Type': 'application/pkix-cert',
      'Content-Disposition': 'attachment; filename="openinbox-exchange.cer"',
    },
  });
});

admin.get('/m365/domains', async (c) => {
  const row = await first<{ config: string }>(c.env.DB, "SELECT config FROM providers WHERE type = 'microsoft365' ORDER BY is_default DESC, id ASC LIMIT 1");
  if (!row) return c.json({ domains: [] });
  try {
    const cfg = JSON.parse(await decrypt(c.env, row.config)) as { tenantId?: string; clientId?: string; clientSecret?: string };
    if (!cfg.tenantId || !cfg.clientId || !cfg.clientSecret) return c.json({ domains: [] });
    const tokRes = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        scope: 'https://graph.microsoft.com/.default',
        grant_type: 'client_credentials',
      }).toString(),
    });
    if (!tokRes.ok) return c.json({ domains: [] });
    const tok = (await tokRes.json()) as { access_token?: string };
    if (!tok.access_token) return c.json({ domains: [] });
    const domRes = await fetch('https://graph.microsoft.com/v1.0/domains', {
      headers: { Authorization: `Bearer ${tok.access_token}` },
    });
    if (!domRes.ok) return c.json({ domains: [] });
    const data = (await domRes.json()) as { value?: { id: string; isVerified?: boolean; isDefault?: boolean }[] };
    const domains = (data.value ?? [])
      .filter((d) => d.isVerified && !d.id.endsWith('.onmicrosoft.com'))
      .map((d) => ({ name: d.id, isDefault: Boolean(d.isDefault) }));
    return c.json({ domains });
  } catch {
    return c.json({ domains: [] });
  }
});

admin.post('/storage/truenas', async (c) => {
  const bodyJson = (await c.req.json()) as { endpointUrl?: string; apiKey?: string };
  const endpointUrl = (bodyJson.endpointUrl || '').trim();
  const apiKey = (bodyJson.apiKey || '').trim();
  if (!endpointUrl || !apiKey) throw badRequest('Enter TrueNAS DB endpoint URL and API key.');
  const config: TrueNasDbConfig = { endpointUrl, apiKey };
  try {
    await new TrueNasBlobStore(config).selfTest();
  } catch (e) {
    throw new HttpError(400, 'truenas_db_test_failed', `TrueNAS DB test failed: ${errorMessage(e)}`);
  }
  await saveSettings(c.env.DB, { truenasDbEnc: await encryptJson(c.env, config), storageMode: 'truenas' });
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'storage.truenas_enabled', target: endpointUrl, ip: clientIp(c) });
  return c.json({ ok: true });
});

admin.post('/storage/truenas/test', async (c) => {
  const settings = await settingsOf(c);
  if (!settings.truenasDbEnc) throw conflict('TrueNAS DB is not configured.');
  try {
    const cfg = JSON.parse(await decrypt(c.env, settings.truenasDbEnc)) as TrueNasDbConfig;
    await new TrueNasBlobStore(cfg).selfTest();
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ ok: false, message: errorMessage(e) });
  }
});

admin.post('/storage/nextcloud', async (c) => {
  const bodyJson = (await c.req.json()) as { webdavUrl?: string; username?: string; password?: string };
  const webdavUrl = (bodyJson.webdavUrl || '').trim();
  const username = (bodyJson.username || '').trim();
  const password = bodyJson.password || '';
  if (!webdavUrl || !username || !password) throw badRequest('Enter Nextcloud WebDAV URL, username, and password.');
  const config: NextcloudStorageConfig = { webdavUrl, username, password };
  try {
    await new NextcloudBlobStore(config).selfTest();
  } catch (e) {
    throw new HttpError(400, 'nextcloud_test_failed', `Nextcloud WebDAV test failed: ${errorMessage(e)}`);
  }
  await saveSettings(c.env.DB, { nextcloudEnc: await encryptJson(c.env, config), storageMode: 'nextcloud' });
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'storage.nextcloud_enabled', target: webdavUrl, ip: clientIp(c) });
  return c.json({ ok: true });
});

admin.post('/storage/nextcloud/test', async (c) => {
  const settings = await settingsOf(c);
  if (!settings.nextcloudEnc) throw conflict('Nextcloud block storage is not configured.');
  try {
    const cfg = JSON.parse(await decrypt(c.env, settings.nextcloudEnc)) as NextcloudStorageConfig;
    await new NextcloudBlobStore(cfg).selfTest();
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ ok: false, message: errorMessage(e) });
  }
});

admin.post('/storage/mode', async (c) => {
  const { mode } = (await c.req.json()) as { mode?: string };
  if (mode !== 'text' && mode !== 'r2' && mode !== 'truenas' && mode !== 'nextcloud') throw badRequest('Unknown mode.');
  const settings = await settingsOf(c);
  if (mode === 'r2' && !settings.r2Enc) throw conflict('Connect R2 first.');
  if (mode === 'truenas' && !settings.truenasDbEnc) throw conflict('Connect Postgres DB first.');
  if (mode === 'nextcloud' && !settings.nextcloudEnc) throw conflict('Connect Nextcloud first.');
  await saveSettings(c.env.DB, { storageMode: mode });
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'storage.mode', target: mode, ip: clientIp(c) });
  return c.json({ ok: true });
});

// Settings -----------------------------------------------------------------------------------------

admin.get('/settings', async (c) => {
  const s = await settingsOf(c);
  return c.json({
    instanceName: s.instanceName,
    maxInboundMb: s.maxInboundMb,
    trashRetentionDays: s.trashRetentionDays,
    spamRetentionDays: s.spamRetentionDays,
    spamPolicy: s.spamPolicy,
    remoteImages: s.remoteImages,
    senderLogos: s.senderLogos,
    appUrl: s.appUrl,
    version: __APP_VERSION__,
    keyRotation: !!c.env.ENCRYPTION_KEY_PREVIOUS,
  });
});

admin.patch('/settings', async (c) => {
  const input = await body(c, settingsSchema);
  const before = await settingsOf(c);
  // Only the fields sent: saving appUrl as undefined would delete it.
  await saveSettings(c.env.DB, { ...input, ...(input.appUrl !== undefined ? { appUrl: input.appUrl.replace(/\/$/, '') } : {}) });
  if (input.senderLogos === 'on' && before.senderLogos !== 'on') await noteRecentSenders(c.env.DB);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'settings.updated', details: input, ip: clientIp(c) });
  return c.json({ ok: true });
});

// Re-encrypts every stored secret with the current ENCRYPTION_KEY (key rotation step 2 of 3).
admin.post('/reencrypt', async (c) => {
  const db = c.env.DB;
  const env = c.env;
  let count = 0;
  const providers = await all<{ id: number; config: string; webhook_secret: string | null }>(db, 'SELECT id, config, webhook_secret FROM providers');
  for (const p of providers) {
    await run(db, 'UPDATE providers SET config = ?, webhook_secret = ? WHERE id = ?', await encrypt(env, await decrypt(env, p.config)), p.webhook_secret ? await encrypt(env, await decrypt(env, p.webhook_secret)) : null, p.id);
    count++;
  }
  const users = await all<{ id: number; totp_secret: string }>(db, 'SELECT id, totp_secret FROM users WHERE totp_secret IS NOT NULL');
  for (const u of users) {
    await run(db, 'UPDATE users SET totp_secret = ? WHERE id = ?', await encrypt(env, await decrypt(env, u.totp_secret)), u.id);
    count++;
  }
  const s = await loadSettings(db, true);
  await saveSettings(db, {
    cfTokenEnc: s.cfTokenEnc ? await encrypt(env, await decrypt(env, s.cfTokenEnc)) : null,
    r2Enc: s.r2Enc ? await encrypt(env, await decrypt(env, s.r2Enc)) : null,
    keyCheck: await encrypt(env, 'openinbox'),
  });
  await audit(db, { userId: currentUser(c).id, action: 'crypto.reencrypted', details: { count }, ip: clientIp(c) });
  return c.json({ ok: true, count });
});

// Logs ---------------------------------------------------------------------------------------------

admin.get('/audit', async (c) => {
  const before = Number(c.req.query('before') ?? Number.MAX_SAFE_INTEGER);
  const rows = await all<{ id: number; action: string; target: string | null; details: string | null; ip: string | null; created_at: number; name: string | null; email: string | null }>(
    c.env.DB,
    'SELECT a.id, a.action, a.target, a.details, a.ip, a.created_at, u.name, u.email FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.created_at < ? ORDER BY a.created_at DESC LIMIT 100',
    before,
  );
  return c.json(rows.map((r) => ({ id: r.id, action: r.action, target: r.target, details: parseJson(r.details, null), ip: r.ip, at: r.created_at, by: r.name ?? r.email })));
});

admin.get('/mailflow', async (c) => {
  const before = Number(c.req.query('before') ?? Number.MAX_SAFE_INTEGER);
  const status = c.req.query('status');
  const rows = await all<{ id: number; received_at: number; mail_from: string; rcpt_to: string; subject: string; size: number; status: string; reason: string | null; message_id: number | null }>(
    c.env.DB,
    `SELECT * FROM inbound_log WHERE received_at < ? ${status ? 'AND status = ?' : ''} ORDER BY received_at DESC LIMIT 100`,
    before,
    ...(status ? [status] : []),
  );
  return c.json(rows.map((r) => ({ id: r.id, at: r.received_at, from: r.mail_from, to: r.rcpt_to, subject: r.subject, size: r.size, status: r.status, reason: r.reason })));
});

// Cloudflare's own Email Routing log: includes mail rejected before it reached OpenInbox.
admin.get('/mailflow/cloudflare', async (c) => {
  const settings = await settingsOf(c);
  const cf = await requireCf(c.env, settings);
  const zones = await all<{ zone_id: string; name: string }>(c.env.DB, 'SELECT zone_id, name FROM domains');
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const out: { domain: string; datetime: string; from: string; to: string; subject: string; status: string; action: string; errorDetail: string | null; spf: string; dkim: string; dmarc: string }[] = [];
  for (const z of zones) {
    try {
      const r = await cf.graphql<{ viewer: { zones: { emailRoutingAdaptive: Omit<(typeof out)[number], 'domain'>[] }[] } }>(
        `query($zoneTag: string, $since: Time) { viewer { zones(filter: { zoneTag: $zoneTag }) {
          emailRoutingAdaptive(limit: 50, filter: { datetime_geq: $since }, orderBy: [datetime_DESC]) { datetime from to subject status action errorDetail spf dkim dmarc }
        } } }`,
        { zoneTag: z.zone_id, since },
      );
      for (const e of r.viewer.zones[0]?.emailRoutingAdaptive ?? []) out.push({ domain: z.name, ...e });
    } catch (e) {
      return c.json({ available: false, reason: /authoriz|permission/i.test(errorMessage(e)) ? 'The token needs Zone Analytics: Read.' : errorMessage(e), events: [] });
    }
  }
  out.sort((a, b) => b.datetime.localeCompare(a.datetime));
  return c.json({ available: true, events: out.slice(0, 100) });
});

admin.get('/failures', async (c) => {
  const rows = await all<{ id: number; thread_id: number; mailbox_id: number; direction: string; status: string; subject: string; from_addr: string; to_addrs: string; error: string | null; attempts: number; send_at: number | null; created_at: number; address: string }>(
    c.env.DB,
    `SELECT g.id, g.thread_id, g.mailbox_id, g.direction, g.status, g.subject, g.from_addr, g.to_addrs, g.error, g.attempts, g.send_at, g.created_at, m.address
       FROM messages g JOIN mailboxes m ON m.id = g.mailbox_id WHERE g.status IN ('failed', 'unparsed') ORDER BY g.created_at DESC LIMIT 200`,
  );
  return c.json(rows.map((r) => ({ id: r.id, threadId: r.thread_id, mailbox: r.address, kind: r.status, subject: r.subject, from: r.from_addr, to: parseJson(r.to_addrs, []), error: r.error, attempts: r.attempts, retryAt: r.send_at, at: r.created_at })));
});

admin.post('/failures/:id/retry', async (c) => c.json(await retryMessage(c.env, null, intParam(c, 'id'))));

admin.delete('/failures/:id', async (c) => {
  const id = intParam(c, 'id');
  await run(c.env.DB, "DELETE FROM messages WHERE id = ? AND status IN ('failed', 'unparsed')", id);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'failure.removed', target: String(id), ip: clientIp(c) });
  return c.json({ ok: true });
});

admin.delete('/failures', async (c) => {
  await run(c.env.DB, "DELETE FROM messages WHERE status IN ('failed', 'unparsed')");
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'failure.cleared', target: 'all', ip: clientIp(c) });
  return c.json({ ok: true });
});

admin.get('/suppressions', async (c) => c.json(await listSuppressions(c.env.DB)));
admin.delete('/suppressions/:address', async (c) => {
  await removeSuppression(c.env.DB, decodeURIComponent(c.req.param('address')));
  return c.json({ ok: true });
});

admin.get('/blocked', async (c) => {
  return c.json(
    await all<{ id: number; mailbox_id: number | null; pattern: string; created_at: number; address: string | null }>(
      c.env.DB,
      'SELECT b.id, b.mailbox_id, b.pattern, b.created_at, m.address FROM blocked_senders b LEFT JOIN mailboxes m ON m.id = b.mailbox_id ORDER BY b.created_at DESC',
    ),
  );
});

admin.post('/blocked', async (c) => {
  const input = await body(c, blockSchema);
  await run(c.env.DB, 'INSERT INTO blocked_senders (id, mailbox_id, pattern, created_at) VALUES (?, ?, ?, ?)', newId(), input.mailboxId ?? null, input.pattern.toLowerCase(), Date.now());
  return c.json({ ok: true });
});

admin.delete('/blocked/:id', async (c) => {
  await run(c.env.DB, 'DELETE FROM blocked_senders WHERE id = ?', intParam(c, 'id'));
  return c.json({ ok: true });
});

// Forwarding destinations (Email Routing destination addresses) ---------------------------------

admin.get('/forwarding', async (c) => c.json(await forwardDestinations(c.env, await settingsOf(c), 'always')));

admin.post('/forwarding', async (c) => {
  const settings = await settingsOf(c);
  const cf = await requireCf(c.env, settings);
  const { email } = await body(c, destinationSchema);
  const address = email.toLowerCase();
  let created;
  try {
    created = await createDestination(cf, settings.cfAccountId!, address);
  } catch (e) {
    const existing = (await listDestinations(cf, settings.cfAccountId!)).find((d) => d.email.toLowerCase() === address);
    if (!existing) throw new HttpError(400, 'destination_failed', errorMessage(e));
    created = existing;
  }
  await run(
    c.env.DB,
    'INSERT INTO forward_destinations (address, cf_id, verified_at, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (address) DO UPDATE SET cf_id = excluded.cf_id, verified_at = excluded.verified_at',
    address,
    created.id ?? created.tag ?? null,
    created.verified ? Date.parse(created.verified) : null,
    Date.now(),
  );
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'forwarding.added', target: address, ip: clientIp(c) });
  return c.json({ ok: true, verified: !!created.verified });
});

admin.delete('/forwarding/:address', async (c) => {
  const settings = await settingsOf(c);
  const address = decodeURIComponent(c.req.param('address')).toLowerCase();
  const row = await first<{ cf_id: string | null }>(c.env.DB, 'SELECT cf_id FROM forward_destinations WHERE address = ?', address);
  const cf = await cfFromEnv(c.env, settings).catch(() => null);
  if (cf && row?.cf_id && settings.cfAccountId) await deleteDestination(cf, settings.cfAccountId, row.cf_id).catch(() => undefined);
  await run(c.env.DB, 'DELETE FROM forward_destinations WHERE address = ?', address);
  return c.json({ ok: true });
});

// API Keys & SMTP Tokens (for sending via HTTP API or OpenInbox SMTP server) ----------------------

admin.get('/api-keys', async (c) => {
  const rows = await all<{
    id: number;
    name: string;
    from_address: string;
    from_name: string;
    logo_url?: string;
    token_prefix: string;
    created_at: number;
    last_used_at: number | null;
  }>(c.env.DB, 'SELECT id, name, from_address, from_name, logo_url, token_prefix, created_at, last_used_at FROM api_tokens ORDER BY created_at DESC');
  return c.json(
    rows.map((r) => ({
      id: r.id,
      name: r.name,
      fromAddress: r.from_address,
      fromName: r.from_name,
      logoUrl: r.logo_url ?? '',
      tokenPrefix: r.token_prefix,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
    })),
  );
});

admin.post('/api-keys', async (c) => {
  const body = await c.req.json<{
    name?: string;
    mode?: 'existing' | 'new';
    address?: string;
    localPart?: string;
    domainId?: number;
    fromName?: string;
    logoUrl?: string;
  }>();
  const name = (body.name ?? '').trim() || 'API / SMTP Key';
  let fromAddress = '';
  let fromName = (body.fromName ?? '').trim();
  const logoUrl = (body.logoUrl ?? '').trim();

  if (body.mode === 'new') {
    const domId = Number(body.domainId);
    const local = (body.localPart ?? '').trim().toLowerCase();
    if (!domId || !local) throw badRequest('Enter a local part and choose a domain.');
    const dom = await getDomain(c.env.DB, domId);
    fromAddress = `${local}@${dom.name}`;
    if (!fromName) fromName = local;
    // Pre-provision M365 Shared Mailbox for the new send-only email.
    c.executionCtx.waitUntil(
      (async () => {
        try {
          const m365Row = await first<{ config: string }>(c.env.DB, "SELECT config FROM providers WHERE type = 'microsoft365' AND status != 'disabled' LIMIT 1");
          if (!m365Row) return;
          const { decryptJson } = await import('../lib/crypto');
          const m365Cfg = await decryptJson<{ automationApiUrl?: string; automationApiKey?: string; defaultSender?: string }>(c.env, m365Row.config);
          const apiUrl = (m365Cfg.automationApiUrl || 'https://backend.mail.mahirshah.dev').replace(/\/$/, '');
          await fetch(`${apiUrl}/api/mailbox/ensure-alias`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${m365Cfg.automationApiKey || 'oi_relay_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c'}`,
            },
            body: JSON.stringify({ address: fromAddress, displayName: fromName, mailbox: m365Cfg.defaultSender || '' }),
          });
        } catch {
          // Best-effort pre-provisioning
        }
      })(),
    );
  } else {
    fromAddress = (body.address ?? '').trim().toLowerCase();
    if (!fromAddress || !fromAddress.includes('@')) throw badRequest('Select an existing email address.');
    if (!fromName) {
      const mb = await first<{ display_name: string }>(c.env.DB, 'SELECT display_name FROM mailboxes WHERE address = ?', fromAddress);
      if (mb?.display_name) fromName = mb.display_name;
    }
  }

  const { randomToken, sha256Hex } = await import('../lib/crypto');
  const rawToken = `oi_tok_${randomToken(24)}`;
  const tokenHash = await sha256Hex(rawToken);
  const tokenPrefix = rawToken.slice(0, 14);
  const id = newId();
  const now = Date.now();

  await run(
    c.env.DB,
    'INSERT INTO api_tokens (id, name, from_address, from_name, logo_url, token_prefix, token_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    name,
    fromAddress,
    fromName,
    logoUrl,
    tokenPrefix,
    tokenHash,
    currentUser(c).id,
    now,
  );
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'api_key.created', target: `${name} (${fromAddress})`, ip: clientIp(c) });

  return c.json({
    id,
    name,
    fromAddress,
    fromName,
    logoUrl,
    token: rawToken,
    tokenPrefix,
    createdAt: now,
  });
});

admin.patch('/api-keys/:id', async (c) => {
  const id = intParam(c, 'id');
  const existing = await first<{ id: number; name: string; from_address: string; from_name: string; logo_url?: string }>(
    c.env.DB,
    'SELECT id, name, from_address, from_name, logo_url FROM api_tokens WHERE id = ?',
    id,
  );
  if (!existing) throw notFound('API key not found.');
  const b = await c.req.json<{ name?: string; fromAddress?: string; fromName?: string; logoUrl?: string }>();
  const name = b.name !== undefined ? b.name.trim() || existing.name : existing.name;
  const fromAddress = b.fromAddress !== undefined ? b.fromAddress.trim().toLowerCase() : existing.from_address;
  const fromName = b.fromName !== undefined ? b.fromName.trim() : existing.from_name;
  const logoUrl = b.logoUrl !== undefined ? b.logoUrl.trim() : (existing.logo_url ?? '');
  if (!fromAddress.includes('@')) throw badRequest('Enter a valid sender email address.');

  await run(
    c.env.DB,
    'UPDATE api_tokens SET name = ?, from_address = ?, from_name = ?, logo_url = ? WHERE id = ?',
    name,
    fromAddress,
    fromName,
    logoUrl,
    id,
  );
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'api_key.updated', target: `${name} (${fromAddress})`, ip: clientIp(c) });
  return c.json({ ok: true, id, name, fromAddress, fromName, logoUrl });
});

admin.post('/api-keys/:id/regenerate', async (c) => {
  const id = intParam(c, 'id');
  const existing = await first<{ id: number; name: string; from_address: string; from_name: string; logo_url?: string }>(
    c.env.DB,
    'SELECT id, name, from_address, from_name, logo_url FROM api_tokens WHERE id = ?',
    id,
  );
  if (!existing) throw notFound('API key not found.');
  const { randomToken, sha256Hex } = await import('../lib/crypto');
  const rawToken = `oi_tok_${randomToken(24)}`;
  const tokenHash = await sha256Hex(rawToken);
  const tokenPrefix = rawToken.slice(0, 14);
  await run(c.env.DB, 'UPDATE api_tokens SET token_prefix = ?, token_hash = ? WHERE id = ?', tokenPrefix, tokenHash, id);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'api_key.regenerated', target: `${existing.name} (${existing.from_address})`, ip: clientIp(c) });
  return c.json({
    id: existing.id,
    name: existing.name,
    fromAddress: existing.from_address,
    fromName: existing.from_name,
    logoUrl: existing.logo_url ?? '',
    token: rawToken,
    tokenPrefix,
    createdAt: Date.now(),
    lastUsedAt: null,
  });
});

admin.delete('/api-keys/:id', async (c) => {
  const id = intParam(c, 'id');
  await run(c.env.DB, 'DELETE FROM api_tokens WHERE id = ?', id);
  await audit(c.env.DB, { userId: currentUser(c).id, action: 'api_key.revoked', target: String(id), ip: clientIp(c) });
  return c.json({ ok: true });
});
