// Public API v1 authenticated by Bearer API tokens (oi_tok_...).
import { Hono } from 'hono';
import type { AppBindings } from '../types';
import { first, run } from '../db/db';
import { sha256Hex } from '../lib/crypto';
import { badRequest, unauthorized } from '../lib/errors';
import { domainOf, normalizeAddress } from '../mail/address';
import { buildMime } from '../mail/mime';
import { newMessageId } from '../mail/threading';
import { adapterFor, type ProviderRow } from '../providers';

export const v1 = new Hono<AppBindings>();

interface ApiTokenRow {
  id: number;
  name: string;
  from_address: string;
  from_name: string;
  token_hash: string;
}

async function authenticateToken(db: D1Database, authHeader: string | undefined): Promise<ApiTokenRow> {
  const m = /^Bearer\s+(\S+)$/i.exec(authHeader ?? '');
  if (!m) throw unauthorized('Missing Bearer API token.');
  const hash = await sha256Hex(m[1].trim());
  const row = await first<ApiTokenRow>(db, 'SELECT id, name, from_address, from_name, token_hash FROM api_tokens WHERE token_hash = ?', hash);
  if (!row) throw unauthorized('Invalid or revoked API token.');
  return row;
}

v1.post('/verify-smtp', async (c) => {
  const { username, password } = (await c.req.json<{ username?: string; password?: string }>().catch(() => ({ username: undefined, password: undefined }))) ?? {};
  if (!password) throw unauthorized('Password required.');
  const hash = await sha256Hex(password.trim());
  const row = await first<ApiTokenRow>(c.env.DB, 'SELECT id, name, from_address, from_name, token_hash FROM api_tokens WHERE token_hash = ?', hash);
  if (!row) throw unauthorized('Invalid SMTP token.');
  const u = (username ?? '').trim().toLowerCase();
  if (u && u !== 'openinbox' && u !== row.from_address.toLowerCase()) {
    throw unauthorized('SMTP username does not match token sender address.');
  }
  await run(c.env.DB, 'UPDATE api_tokens SET last_used_at = ? WHERE id = ?', Date.now(), row.id);
  return c.json({ ok: true, fromAddress: row.from_address, fromName: row.from_name });
});

v1.post('/send', async (c) => {
  const tok = await authenticateToken(c.env.DB, c.req.header('Authorization'));
  const body = await c.req.json<{
    to: string | string[];
    cc?: string | string[];
    bcc?: string | string[];
    subject?: string;
    text?: string;
    html?: string;
    from?: string;
    fromName?: string;
    replyTo?: string;
  }>();

  const toList = (Array.isArray(body.to) ? body.to : body.to ? [body.to] : []).map((a) => ({ name: '', address: normalizeAddress(a) })).filter((a) => a.address);
  if (!toList.length) throw badRequest('At least one "to" recipient is required.');
  const ccList = (Array.isArray(body.cc) ? body.cc : body.cc ? [body.cc] : []).map((a) => ({ name: '', address: normalizeAddress(a) })).filter((a) => a.address);
  const bccList = (Array.isArray(body.bcc) ? body.bcc : body.bcc ? [body.bcc] : []).map((a) => ({ name: '', address: normalizeAddress(a) })).filter((a) => a.address);

  const fromAddr = normalizeAddress(body.from || tok.from_address);
  if (fromAddr !== normalizeAddress(tok.from_address)) {
    throw badRequest(`This token is scoped to send from ${tok.from_address}.`);
  }
  const from = { name: body.fromName ?? tok.from_name ?? '', address: fromAddr };
  const subject = body.subject ?? '(No subject)';
  const text = body.text ?? '';
  const html = body.html ?? null;
  const replyTo = body.replyTo ? { name: '', address: normalizeAddress(body.replyTo) } : null;
  const messageId = newMessageId(domainOf(fromAddr));
  const now = Date.now();

  const raw = buildMime({
    from,
    to: toList,
    cc: ccList,
    subject,
    text,
    html,
    messageId,
    inReplyTo: null,
    references: [messageId],
    date: new Date(now),
    headers: {},
    attachments: [],
  });

  const pRow = await first<ProviderRow>(c.env.DB, "SELECT * FROM providers WHERE status != 'disabled' ORDER BY is_default DESC, priority ASC LIMIT 1");
  if (!pRow) throw badRequest('No sending provider is configured.');
  const adapter = await adapterFor(c.env, pRow);
  await adapter.send({
    from,
    to: toList,
    cc: ccList,
    bcc: bccList,
    subject,
    text,
    html,
    messageId,
    inReplyTo: null,
    references: [messageId],
    headers: {},
    attachments: [],
    replyTo,
    raw,
  });

  await run(c.env.DB, 'UPDATE api_tokens SET last_used_at = ? WHERE id = ?', now, tok.id);
  return c.json({ ok: true, id: messageId, from: fromAddr, to: toList.map((t) => t.address) });
});
