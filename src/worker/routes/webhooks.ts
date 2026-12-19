// Provider delivery webhooks. Authenticated by signature (Resend) or a secret URL (Brevo, Mailjet);
// exempt from CSRF and sessions.
import { Hono } from 'hono';
import type { AppBindings } from '../types';
import { intParam } from '../lib/validate';
import { safeEqual } from '../lib/crypto';
import { handleEmail } from '../services/inbound';
import { handleBrevoWebhook, handleMailjetWebhook, handleResendWebhook } from '../services/webhooks';

export const webhooks = new Hono<AppBindings>();

// Receives forwarded raw RFC 5322 email from Cloudflare Email Routing Worker when OpenInbox
// is self-hosted on TrueNAS.
webhooks.post('/inbound', async (c) => {
  const secret = c.req.header('x-inbound-secret') ?? '';
  if (!c.env.ENCRYPTION_KEY || !(await safeEqual(secret, c.env.ENCRYPTION_KEY))) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  const from = c.req.header('x-envelope-from') ?? '';
  const to = c.req.header('x-envelope-to') ?? '';
  if (!to) return c.json({ error: 'Missing X-Envelope-To' }, 400);
  const rawBuf = new Uint8Array(await c.req.arrayBuffer());
  let rejectedReason: string | null = null;
  const msg = {
    from,
    to,
    rawSize: rawBuf.byteLength,
    headers: new Headers(),
    raw: new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(rawBuf);
        ctrl.close();
      },
    }),
    setReject(reason: string) {
      rejectedReason = reason;
    },
    async forward() {},
    async reply() {},
  } as unknown as ForwardableEmailMessage;

  await handleEmail(msg, c.env, c.executionCtx as unknown as ExecutionContext);
  if (rejectedReason) return c.json({ ok: false, rejected: rejectedReason }, 422);
  return c.json({ ok: true });
});

webhooks.post('/resend/:id', async (c) => {
  await handleResendWebhook(c.env, intParam(c, 'id'), c.req.raw);
  return c.json({ ok: true });
});

webhooks.post('/brevo/:id/:token', async (c) => {
  await handleBrevoWebhook(c.env, intParam(c, 'id'), c.req.param('token'), c.req.raw);
  return c.json({ ok: true });
});

webhooks.post('/mailjet/:id/:token', async (c) => {
  await handleMailjetWebhook(c.env, intParam(c, 'id'), c.req.param('token'), c.req.raw);
  return c.json({ ok: true });
});
