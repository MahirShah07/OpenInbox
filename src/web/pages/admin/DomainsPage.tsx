import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, CircleCheck, CircleDashed, CircleX, Ellipsis, Globe, ListChecks, LoaderCircle, Plus, RefreshCw, RotateCw, Trash2, TriangleAlert, Wrench, X } from 'lucide-react';
import { del, get, patch, post, errorText } from '../../lib/api';
import { timeAgo } from '../../lib/format';
import { useAction, useInvalidate } from '../../lib/hooks';
import { cn } from '../../lib/utils';
import { runDomainSetup } from '../../lib/domain-setup';
import { PROVIDER_INFO } from '../../../shared/constants';
import type { DomainInfo, DomainSetupStep, MailboxAdmin, ProviderInfo, ZoneInspection } from '../../lib/types';
import { Button, IconButton } from '../../components/ui/button';
import { Checkbox, CustomSelect, Field, Input } from '../../components/ui/form';
import { Alert, Card, EmptyState, IconTile, PageHeader, PageSpinner } from '../../components/ui/misc';
import { ConfirmDialog, Dialog, Menu, MenuItem } from '../../components/ui/overlay';

function UseDomainHereDialog({ domain, onClose, onForceForward }: { domain: DomainInfo; onClose: () => void; onForceForward: () => void }) {
  const [checkAddr, setCheckAddr] = useState(`info@${domain.name}`);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<{ exists: boolean; displayName?: string; recipientType?: string } | null>(null);

  const runCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    setChecking(true);
    try {
      const r = await get<{ exists: boolean; displayName?: string; recipientType?: string }>(`/admin/m365/check-address?address=${encodeURIComponent(checkAddr.trim())}`);
      setCheckResult(r);
    } finally {
      setChecking(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title={`Use ${domain.name} in OpenInbox`} size="md">
      <div className="space-y-4 text-[13px]">
        <Alert tone="neutral">
          <b>How it works when creating a new email:</b>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-muted">
            <li>OpenInbox automatically checks Microsoft 365 first. If the email already exists in M365, you&apos;ll be asked to delete it from M365 before creating it here.</li>
            <li>For new emails on <b>{domain.name}</b>, OpenInbox automatically sets up single-email forwarding (or uses Cloudflare MX if you force-forward the whole domain) so mail lands in your OpenInbox inbox without breaking existing M365 mailboxes.</li>
          </ul>
        </Alert>

        <form onSubmit={runCheck} className="space-y-2 rounded-lg border border-border bg-surface-2 p-3.5">
          <div className="font-medium text-fg">Check if an email already exists in Microsoft 365</div>
          <div className="flex gap-2">
            <Input type="email" value={checkAddr} onChange={(e) => setCheckAddr(e.target.value)} required placeholder={`info@${domain.name}`} />
            <Button type="submit" size="sm" loading={checking}>
              Check
            </Button>
          </div>
          {checkResult && (
            checkResult.exists ? (
              <Alert tone="danger">
                <b>{checkAddr}</b> exists in Microsoft 365 ({checkResult.displayName || checkResult.recipientType || 'Mailbox'}). Delete it in M365 first before creating it here.
              </Alert>
            ) : (
              <Alert tone="success">
                <b>{checkAddr}</b> is free (not in Microsoft 365) — ready to create in Inboxes!
              </Alert>
            )
          )}
        </form>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <Button type="button" variant="primary" size="sm" onClick={onForceForward}>
            Force forward whole domain (replace MX)
          </Button>
          <Button type="button" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function DomainsPage() {
  const domains = useQuery({ queryKey: ['admin', 'domains'], queryFn: () => get<DomainInfo[]>('/admin/domains') });
  const mailboxes = useQuery({ queryKey: ['admin', 'mailboxes'], queryFn: () => get<MailboxAdmin[]>('/admin/mailboxes') });
  const providers = useQuery({ queryKey: ['admin', 'providers'], queryFn: () => get<ProviderInfo[]>('/admin/providers') });
  const [adding, setAdding] = useState(false);
  const invalidate = useInvalidate();
  const refresh = () => invalidate(['admin', 'domains'], ['admin', 'overview'], ['admin', 'providers']);
  if (domains.isLoading) return <PageSpinner />;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Domains"
        description="Domains configured for email routing and delivery. DNS checks and per-email forwarding can be managed here without affecting existing mailboxes."
        actions={
          <Button variant="primary" icon={<Plus className="h-[15px] w-[15px]" />} onClick={() => setAdding(true)}>
            Add a domain
          </Button>
        }
      />
      {domains.data?.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Globe />}
            title="No domains yet"
            action={
              <Button variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setAdding(true)}>
                Add a domain
              </Button>
            }
          >
            Add a domain from your Cloudflare account to start receiving mail.
          </EmptyState>
        </Card>
      ) : (
        domains.data?.map((d) => <DomainCard key={d.id} domain={d} mailboxes={mailboxes.data ?? []} providers={providers.data ?? []} onChanged={refresh} />)
      )}
      {adding && (
        <AddDomainDialog
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function StepList({ steps, running, onUseDomainHere }: { steps: DomainSetupStep[]; running?: boolean; onUseDomainHere?: () => void }) {
  const active = steps.findIndex((s) => s.status !== 'done' && s.status !== 'skipped');
  return (
    <div className="flex flex-col">
      {steps.map((s, i) => {
        const state = s.status === 'done' || s.status === 'skipped' ? 'done' : s.status === 'error' ? 'err' : running && i === active ? 'run' : 'wait';
        const tile = { done: 'bg-success-soft text-success', err: 'bg-danger-soft text-danger', run: 'bg-primary-soft text-primary-text', wait: 'bg-surface-2 text-faint' }[state];
        const isVerifyStep = state !== 'done' && (s.id === 'verify' || /check that mail can arrive/i.test(s.label));
        return (
          <div key={s.id} className="relative flex gap-3 pb-3.5 last:pb-0">
            {i < steps.length - 1 && <span className="absolute top-[24px] bottom-0.5 left-[10.5px] w-px bg-border" />}
            <span className={cn('relative grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full [&>svg]:h-[13px] [&>svg]:w-[13px]', tile)}>
              {state === 'done' ? <Check /> : state === 'err' ? <X /> : state === 'run' ? <LoaderCircle className="animate-spin" /> : <CircleDashed />}
            </span>
            <div className="min-w-0 flex-1 pt-px leading-snug">
              <div className="flex flex-wrap items-center gap-2">
                <span className={cn('text-[13px]', state === 'run' || state === 'err' ? 'font-semibold' : 'font-[450]', state === 'wait' && 'text-faint')}>{s.label}</span>
                {isVerifyStep && onUseDomainHere && (
                  <button
                    type="button"
                    onClick={onUseDomainHere}
                    className="text-xs font-medium text-primary-text hover:underline"
                  >
                    Still want to use this domain here?
                  </button>
                )}
              </div>
              {s.message && <div className={cn('mt-0.5 text-xs break-words', state === 'err' ? 'text-danger' : 'text-muted')}>{s.message}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Status({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="flex items-center gap-[5px] whitespace-nowrap [&>svg]:h-[13px] [&>svg]:w-[13px]">
      {icon}
      {children}
    </span>
  );
}

function DomainCard({ domain: d, mailboxes, providers, onChanged }: { domain: DomainInfo; mailboxes: MailboxAdmin[]; providers: ProviderInfo[]; onChanged: () => void }) {
  const { run, busy } = useAction();
  const [steps, setSteps] = useState<DomainSetupStep[] | null>(null);
  const [running, setRunning] = useState(false);
  const [useDomainOpen, setUseDomainOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [showHealth, setShowHealth] = useState(false);
  const [confirmForce, setConfirmForce] = useState(false);
  const [repairPrompt, setRepairPrompt] = useState(false);
  const dnsInfo = useQuery({
    queryKey: ['admin', 'domain-dns', d.id],
    queryFn: () => get<{ mxState: string; wholeDomainForwarded: boolean; records: { type: string; name: string; content: string; priority?: number; meaning: string }[] }>(`/admin/domains/${d.id}/dns-records`),
    staleTime: 60_000,
  });
  const wholeDomainForwarded = dnsInfo.data ? dnsInfo.data.wholeDomainForwarded : d.status === 'active';
  const health = d.health;
  const shownSteps = steps ?? d.setup.steps;

  const finish = async () => {
    setRunning(true);
    try {
      await runDomainSetup(d.id, setSteps);
    } finally {
      setRunning(false);
      onChanged();
    }
  };

  // Sending is verified per provider; the domain sends once any provider has verified it, or once a
  // provider that has no domain API (Cloudflare, SMTP) is connected.
  const sending = providers.flatMap((p) => p.domains.filter((x) => x.domainId === d.id));
  const noDomainApi = providers.some((p) => !PROVIDER_INFO[p.type].hasDomainApi || p.type === 'microsoft365');
  const sendState = sending.some((x) => x.status === 'verified') ? 'ok' : sending.some((x) => x.status === 'pending') ? 'pending' : noDomainApi ? 'ok' : 'off';
  const issues = health?.items.filter((h) => h.status !== 'ok') ?? [];
  const errors = issues.filter((h) => h.status === 'error');
  const tone = d.status === 'error' || errors.length ? 'danger' : !d.setup.done || d.status === 'pending' || issues.length ? 'warning' : d.status === 'active' ? 'success' : 'neutral';

  return (
    <Card className={cn(tone === 'warning' && 'border-[color-mix(in_oklch,var(--warning)_35%,var(--border))]', tone === 'danger' && 'border-[color-mix(in_oklch,var(--danger)_35%,var(--border))]')}>
      <div className="flex flex-wrap items-center gap-3.5 px-5 py-[18px]">
        <IconTile tone={tone} size={36}>
          <Globe />
        </IconTile>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold">{d.name}</div>
          <div className="mt-[3px] flex flex-wrap gap-x-3.5 gap-y-1 text-[12.5px] text-muted">
            <Status icon={d.status === 'active' ? <CircleCheck className="text-success" /> : d.status === 'error' ? <CircleX className="text-danger" /> : <CircleDashed className="text-warning" />}>
              {d.status === 'active' ? 'Receiving mail' : d.status === 'error' ? 'Not receiving' : d.status === 'disabled' ? 'Disabled' : 'Receiving pending'}
            </Status>
            <Status icon={sendState === 'ok' ? <CircleCheck className="text-success" /> : sendState === 'pending' ? <CircleDashed className="text-warning" /> : <CircleX className="text-faint" />}>
              {sendState === 'ok' ? 'Sending' : sendState === 'pending' ? 'Sending pending' : 'Not sending'}
            </Status>
            {health && (
              <Status icon={!issues.length ? <CircleCheck className="text-success" /> : errors.length ? <CircleX className="text-danger" /> : <TriangleAlert className="text-warning" />}>
                {!issues.length ? 'DNS records' : `${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}`}
              </Status>
            )}
            <span>
              {d.addresses} address{d.addresses === 1 ? '' : 'es'}
              {d.healthCheckedAt ? ` · checked ${timeAgo(d.healthCheckedAt)}` : ''}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="xs" icon={<ListChecks />} onClick={() => setShowHealth((s) => !s)} className={cn(showHealth && 'bg-surface-2')}>
            DNS records
          </Button>
          <Button
            size="xs"
            icon={<Wrench />}
            loading={busy === 'repair' || busy === 'force'}
            onClick={() => {
              if (dnsInfo.data?.mxState === 'other') setRepairPrompt(true);
              else run('repair', () => post(`/admin/domains/${d.id}/repair`).then(onChanged), 'Repair finished');
            }}
          >
            Repair
          </Button>
          <Menu trigger={({ onClick }) => <IconButton label="More" onClick={onClick} icon={<Ellipsis />} />}>
            <MenuItem icon={<RefreshCw />} onClick={() => run('check', () => post(`/admin/domains/${d.id}/check`).then(onChanged), 'Checked')}>
              Check health now
            </MenuItem>
            <MenuItem icon={<Trash2 />} danger disabled={d.addresses > 0} onClick={() => setRemoving(true)}>
              {d.addresses > 0 ? 'Remove (delete its inboxes first)' : 'Remove domain'}
            </MenuItem>
          </Menu>
        </div>
      </div>

      {!d.setup.done && (
        <div className="mx-5 mb-[18px] flex flex-col gap-3 rounded-lg bg-warning-soft px-3.5 py-3">
          <div className="flex items-start gap-2.5 text-[12.5px]">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
            <span className="flex-1">
              <b className="font-semibold">Setup isn't finished.</b> You can re-run or repair setup from this page at any time.
            </span>
            <Button size="xs" variant="primary" icon={<RotateCw />} loading={running} onClick={finish}>
              Re-run setup
            </Button>
          </div>
          <div className="rounded-lg bg-surface px-3.5 py-3">
            <StepList steps={shownSteps} running={running} onUseDomainHere={() => setUseDomainOpen(true)} />
          </div>
        </div>
      )}

      {showHealth && (
        <div className="mx-5 mb-[18px] overflow-hidden rounded-lg border border-border">
          {health?.items?.length ? (
            health.items.map((h) => (
              <div key={h.key} className="flex gap-2.5 border-b border-border px-3.5 py-2.5 last:border-b-0">
                {h.status === 'ok' ? <CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" /> : h.status === 'warn' ? <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" /> : <CircleX className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" />}
                <div className="min-w-0">
                  <div className="text-[13px] font-medium">{h.label}</div>
                  <div className="text-xs break-words text-muted">{h.detail}</div>
                </div>
              </div>
            ))
          ) : (
            <div className="flex items-center justify-between gap-3 px-3.5 py-3 text-[13px] text-muted">
              Not checked yet.
              <Button size="xs" loading={busy === 'check'} onClick={() => run('check', () => post(`/admin/domains/${d.id}/check`).then(onChanged))}>
                Check now
              </Button>
            </div>
          )}
        </div>
      )}

      <div className="grid gap-x-6 gap-y-[18px] border-t border-border px-5 pt-[18px] pb-5 md:grid-cols-2">
        <Field label="Send through" hint="Others are used as fallbacks when it reaches its limit.">
          <CustomSelect
            value={String(d.providerId ?? '')}
            onChange={(v) => run('provider', () => patch(`/admin/domains/${d.id}`, { providerId: v ? Number(v) : null }).then(onChanged), 'Saved')}
            options={[
              { value: '', label: 'The default provider' },
              ...providers.map((p) => ({ value: String(p.id), label: p.name })),
            ]}
          />
        </Field>
        <Field label="Catch-all" hint="Mail to addresses that don't exist goes here instead of being rejected. Catch-alls attract spam.">
          <CustomSelect
            value={String(d.catchAllMailboxId ?? '')}
            onChange={(v) => run('catchall', () => patch(`/admin/domains/${d.id}`, { catchAllMailboxId: v ? Number(v) : null }).then(onChanged), 'Catch-all updated')}
            options={[
              { value: '', label: 'Off: reject unknown addresses' },
              ...mailboxes.map((m) => ({ value: String(m.id), label: `Deliver to ${m.address}` })),
            ]}
          />
        </Field>
        {!wholeDomainForwarded && dnsInfo.data?.records?.length ? (
          <Field label="Current Microsoft / mail DNS records" hint="What each active record on this domain does." className="sm:col-span-2">
            <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface text-xs">
              {dnsInfo.data.records.map((r, idx) => (
                <div key={`${r.type}-${r.name}-${idx}`} className="flex flex-col gap-0.5 px-3 py-2">
                  <div className="flex items-center gap-2 font-mono text-[12px]">
                    <span className="rounded bg-surface-2 px-1.5 py-0.5 font-sans font-semibold text-fg">{r.type}</span>
                    <span className="truncate font-medium text-fg">{r.content}</span>
                  </div>
                  <span className="text-muted">{r.meaning}</span>
                </div>
              ))}
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="primary" loading={busy === 'force'} onClick={() => setConfirmForce(true)}>
                Force forward whole domain to OpenInbox
              </Button>
            </div>
          </Field>
        ) : null}
        <Field label="Addresses that bypass OpenInbox" hint="Mail to these keeps going to its existing Email Routing rule.">
          {health?.conflicts?.length ? (
            <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border border-border px-2 py-[5px]">
              {health.conflicts.map((c) => (
                <span key={c.address} title={`${c.address} → ${c.action}`} className="inline-flex h-6 items-center gap-[5px] rounded-md bg-surface-2 pr-1 pl-2 text-[12.5px]">
                  {c.address}
                  <button
                    type="button"
                    aria-label={`Send ${c.address} to OpenInbox`}
                    title="Disable this rule so mail comes to OpenInbox"
                    className="grid h-4 w-4 place-items-center rounded text-faint hover:text-fg"
                    onClick={() => run('rule', () => post(`/admin/domains/${d.id}/disable-rule`, { address: c.address }).then(() => post(`/admin/domains/${d.id}/check`)).then(onChanged), 'Rule disabled')}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          ) : (
            <div className="flex h-9 items-center rounded-lg border border-dashed border-border px-3 text-[13px] text-faint">None</div>
          )}
        </Field>
      </div>
      {useDomainOpen && (
        <UseDomainHereDialog
          domain={d}
          onClose={() => setUseDomainOpen(false)}
          onForceForward={() => {
            setUseDomainOpen(false);
            setConfirmForce(true);
          }}
        />
      )}
      <Dialog
        open={repairPrompt}
        onClose={() => setRepairPrompt(false)}
        title={`Existing mail provider on ${d.name}`}
        description="Another mail provider (such as Microsoft 365) currently handles MX records for this domain."
        size="sm"
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={() => setRepairPrompt(false)}>Cancel</Button>
            <Button
              loading={busy === 'repair'}
              onClick={() =>
                run(
                  'repair',
                  () =>
                    post(`/admin/domains/${d.id}/repair`).then(() => {
                      setRepairPrompt(false);
                      dnsInfo.refetch();
                      onChanged();
                    }),
                  'Repair finished (existing MX preserved)',
                )
              }
            >
              Keep existing MX (single-email forward)
            </Button>
            <Button
              variant="primary"
              loading={busy === 'force'}
              onClick={() =>
                run(
                  'force',
                  () =>
                    post(`/admin/domains/${d.id}/force-forward`).then(() => {
                      setRepairPrompt(false);
                      dnsInfo.refetch();
                      onChanged();
                    }),
                  'Whole domain forwarded to OpenInbox',
                )
              }
            >
              Forward whole domain here (replace MX)
            </Button>
          </div>
        }
      >
        <p className="text-[13px] text-muted">
          Choose whether to keep your existing MX records (and forward individual emails) or replace MX records so all mail for <b>{d.name}</b> comes directly to OpenInbox.
        </p>
      </Dialog>
      <ConfirmDialog
        open={confirmForce}
        danger
        icon={<Globe />}
        onClose={() => setConfirmForce(false)}
        title={`Force forward all mail for ${d.name} to OpenInbox?`}
        confirmLabel="Force forward whole domain"
        loading={busy === 'force'}
        onConfirm={() =>
          run(
            'force',
            () =>
              post(`/admin/domains/${d.id}/force-forward`).then(() => {
                setConfirmForce(false);
                dnsInfo.refetch();
                onChanged();
              }),
            'Whole domain forwarded to OpenInbox',
          )
        }
      >
        This replaces existing Microsoft 365 MX records on <b>{d.name}</b> with Cloudflare Email Routing MX records so every address on {d.name} delivers directly into OpenInbox.
      </ConfirmDialog>
      <ConfirmDialog
        open={removing}
        danger
        icon={<Trash2 />}
        onClose={() => setRemoving(false)}
        title={`Remove ${d.name}?`}
        confirmLabel="Remove domain"
        loading={busy === 'remove'}
        onConfirm={() =>
          run(
            'remove',
            () =>
              del(`/admin/domains/${d.id}`).then(() => {
                setRemoving(false);
                onChanged();
              }),
            'Domain removed',
          )
        }
      >
        OpenInbox turns off its catch-all rule for this domain. Email Routing and DNS records stay as they are.
      </ConfirmDialog>
    </Card>
  );
}

function AddDomainDialog({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const zones = useQuery({ queryKey: ['admin', 'zones'], queryFn: () => get<{ id: string; name: string; status: string; connected: boolean; usable: boolean | null }[]>('/admin/zones') });
  const all = zones.data ?? [];
  const available = all.filter((z) => !z.connected && z.usable !== false);
  const [zoneId, setZoneId] = useState('');
  const [replaceMx, setReplaceMx] = useState(false);
  const [domainId, setDomainId] = useState<number | null>(null);
  const [steps, setSteps] = useState<DomainSetupStep[] | null>(null);
  const [error, setError] = useState<{ message: string; step?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!zoneId && available[0]) setZoneId(available[0].id);
  }, [available, zoneId]);
  const inspection = useQuery({ queryKey: ['admin', 'zone', zoneId], queryFn: () => get<ZoneInspection>(`/admin/zones/${zoneId}`), enabled: !!zoneId && !steps });
  const mx = inspection.data;
  const zone = all.find((z) => z.id === zoneId);

  const setup = async (id: number) => {
    setBusy(true);
    setError(null);
    try {
      const r = await runDomainSetup(id, setSteps);
      if (r.done) setDone(true);
      else if (r.error) setError({ message: r.error, step: r.step });
    } catch (e) {
      setError({ message: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const effectiveReplace = mx?.mxState === 'other' ? replaceMx : true;
      const { id } = await post<{ id: number }>('/admin/domains', { zoneId, replaceMx: effectiveReplace });
      setDomainId(id);
      await setup(id);
    } catch (e) {
      setError({ message: errorText(e) });
      setBusy(false);
    }
  };

  if (steps)
    return (
      <Dialog
        open
        onClose={onAdded}
        title={done ? `${zone?.name ?? 'The domain'} is ready` : `Setting up ${zone?.name ?? 'the domain'}`}
        description={done ? 'Mail for this domain now arrives in OpenInbox. Create inboxes for it on the Inboxes page.' : 'Keep this open. It takes about 30 seconds.'}
        footer={
          <Button variant="primary" onClick={onAdded} disabled={busy}>
            {done ? 'Done' : 'Close'}
          </Button>
        }
      >
        <StepList steps={steps} running={busy} />
        {error && (
          <div className="mt-4 flex items-center gap-2.5 rounded-lg bg-danger-soft px-3 py-2.5 text-[12.5px]">
            <CircleX className="h-[15px] w-[15px] shrink-0 text-danger" />
            <span className="min-w-0 flex-1">
              <b className="font-semibold">Setup stopped</b>
              {error.step ? ` at “${error.step}”` : ''}. {error.message}
            </span>
            {domainId && (
              <Button size="xs" icon={<RotateCw />} onClick={() => setup(domainId)}>
                Retry
              </Button>
            )}
          </div>
        )}
      </Dialog>
    );

  return (
    <Dialog
      open
      onClose={onClose}
      title="Add a domain"
      description="Pick one of the zones on your Cloudflare account. OpenInbox turns on Email Routing, routes its mail here and adds DMARC if it's missing."
      footer={
        available.length ? (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!zoneId} onClick={add}>
              Set up {zone?.name ?? 'domain'}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
    >
      {zones.isLoading ? (
        <PageSpinner />
      ) : available.length === 0 ? (
        <EmptyState icon={<Globe />} tone="warning" title="No more domains">
          {all.some((z) => !z.connected)
            ? `The Cloudflare token can't manage ${all.filter((z) => !z.connected).map((z) => z.name).join(', ')}. Add ${all.filter((z) => !z.connected).length === 1 ? 'it' : 'them'} to the token's zone resources in Cloudflare, then come back.`
            : 'Every zone on this Cloudflare account is already connected. Add a new domain to Cloudflare first, then come back.'}
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-2">
          {error && <Alert tone="danger">{error.message}</Alert>}
          {all.map((z) => {
            const on = z.id === zoneId;
            const desc = z.connected ? 'Already set up' : z.usable === false ? "The Cloudflare token can't manage this domain. Add it to the token's zone resources." : on ? (inspection.isLoading ? 'Checking mail records…' : mx?.mxState === 'none' ? 'This domain does not receive mail yet.' : mx?.mxState === 'cloudflare' ? 'Email Routing is already on for this domain.' : mx?.mxState === 'other' ? `MX points to ${mx.mx[0]?.host}` : '') : '';
            return (
              <button
                key={z.id}
                type="button"
                disabled={z.connected || z.usable === false}
                onClick={() => {
                  setZoneId(z.id);
                  setReplaceMx(false);
                }}
                className={cn('flex items-center gap-3 rounded-[10px] border px-3.5 py-3 text-left transition-colors disabled:opacity-50', on ? 'border-primary bg-primary-soft' : 'border-border enabled:hover:bg-surface-2')}
              >
                <span className={cn('h-4 w-4 shrink-0 rounded-full', on ? 'border-[5px] border-primary' : 'border-[1.5px] border-border-strong')} />
                <span className="min-w-0 flex-1 leading-snug">
                  <span className="block text-[13.5px] font-medium">{z.name}</span>
                  {desc && <span className="block truncate text-xs text-muted">{desc}</span>}
                </span>
                {on && mx?.mxState === 'other' && <span className="rounded-full bg-warning-soft px-2 py-0.5 text-[11.5px] font-medium text-warning">MX elsewhere</span>}
              </button>
            );
          })}
          {mx?.mxState === 'other' && (
            <div className="mt-2 flex flex-col gap-3 rounded-[10px] border border-border bg-surface-2 p-3.5">
              <div className="text-[13px]">
                <b className="font-semibold">Microsoft / external mail records detected.</b>{' '}
                <span className="text-muted">
                  These MX records currently route all mail for this domain to Microsoft 365 instead of OpenInbox.
                </span>
              </div>
              <div className="overflow-hidden rounded-lg border border-border bg-surface font-mono text-[12.5px]">
                <div className="grid grid-cols-[60px_70px_1fr] bg-surface-2 px-3 py-2 font-sans text-xs font-medium text-faint">
                  <span>Type</span>
                  <span>Priority</span>
                  <span>Value (Routes incoming mail)</span>
                </div>
                {mx.mx.map((r) => (
                  <div key={r.host} className="grid grid-cols-[60px_70px_1fr] border-t border-border px-3 py-2">
                    <span>MX</span>
                    <span>{r.priority ?? '–'}</span>
                    <span className="truncate">{r.host}</span>
                  </div>
                ))}
              </div>
              <Checkbox
                checked={replaceMx}
                onChange={setReplaceMx}
                label="Force forward whole domain to OpenInbox (replaces M365 MX with Cloudflare Email Routing MX)"
                hint="Uncheck to keep existing Microsoft 365 mailboxes untouched and forward only selected emails."
              />
            </div>
          )}
          {!!mx?.conflicts.length && <Alert tone="neutral">{mx.conflicts.map((c) => c.address).join(', ')} have their own routing rules and will bypass OpenInbox until disabled.</Alert>}
          <p className="mt-1 text-xs text-faint">You can re-run or repair setup from this page at any time.</p>
        </div>
      )}
    </Dialog>
  );
}
