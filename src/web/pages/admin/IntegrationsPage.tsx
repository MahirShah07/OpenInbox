import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronUp, CircleCheck, CircleX, Cloud, Download, Ellipsis, ExternalLink, Globe, HardDrive, HelpCircle, KeyRound, Lock, Pencil, Plug, RefreshCw, Star, Trash2, TriangleAlert, Webhook } from 'lucide-react';
import { del, get, patch, post, errorText } from '../../lib/api';
import { num, timeAgo } from '../../lib/format';
import { useAction, useInvalidate } from '../../lib/hooks';
import { cn } from '../../lib/utils';
import { PROVIDER_INFO, tokenTemplateUrl, type ProviderType } from '../../../shared/constants';
import type { PermissionCheck, ProviderInfo } from '../../lib/types';
import { Button, IconButton } from '../../components/ui/button';
import { Field, Input, PasswordInput, SegmentedControl, Select } from '../../components/ui/form';
import { Alert, Badge, Card, CardHeader, Meter, PageHeader, PageSpinner, StatusDot, StatusPill } from '../../components/ui/misc';
import { ConfirmDialog, Dialog, Menu, MenuItem, MenuSeparator } from '../../components/ui/overlay';
import { PermissionList } from '../setup/SetupPage';

export function IntegrationsPage() {
  useEffect(() => {
    if (location.hash) setTimeout(() => document.querySelector(location.hash)?.scrollIntoView({ behavior: 'smooth' }), 300);
  }, []);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Integrations" description="Sending providers, your Cloudflare connection and optional attachment storage." />
      <ProvidersSection />
      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <CloudflareSection />
        <StorageSection />
      </div>
    </div>
  );
}

const PROVIDER_ACCENT: Record<ProviderType, string> = { microsoft365: '#0078d4', brevo: '#0b996e', resend: '#111111', mailjet: '#fea500', cloudflare: '#f6821f', smtp: '#6366f1' };

function ProviderMark({ type, size = 38 }: { type: ProviderType; size?: number }) {
  if (type === 'microsoft365') {
    return (
      <div className="flex shrink-0 items-center justify-center rounded-[9px] border border-border bg-white p-1.5 shadow-xs" style={{ width: size, height: size }}>
        <svg viewBox="0 0 21 21" className="h-full w-full" aria-label="Microsoft 365">
          <rect x="1" y="1" width="9" height="9" fill="#f25022" />
          <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
          <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
          <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
        </svg>
      </div>
    );
  }
  if (type === 'brevo') {
    return (
      <div className="flex shrink-0 items-center justify-center rounded-[9px] bg-[#0b996e] p-1.5 text-white" style={{ width: size, height: size }}>
        <svg viewBox="0 0 24 24" className="h-full w-full fill-current" aria-label="Brevo">
          <path d="M6.5 4h6.3c2.8 0 4.7 1.4 4.7 3.7 0 1.4-.7 2.5-2 3.1 1.8.6 2.8 1.9 2.8 3.7 0 2.6-2.1 4.5-5.2 4.5H6.5V4zm3.2 5.8h2.8c1.2 0 1.9-.6 1.9-1.5s-.7-1.5-1.9-1.5H9.7v3zm0 6.4h3.2c1.4 0 2.2-.7 2.2-1.8 0-1.1-.8-1.8-2.2-1.8H9.7v3.6z" />
        </svg>
      </div>
    );
  }
  if (type === 'mailjet') {
    return (
      <div className="flex shrink-0 items-center justify-center rounded-[9px] bg-[#fea500] p-1.5 text-white" style={{ width: size, height: size }}>
        <svg viewBox="0 0 24 24" className="h-full w-full fill-current" aria-label="Mailjet">
          <path d="M21 3L3 10.5l6.8 2.6L18 6.5l-5.6 8.3 2.6 6.2L21 3z" />
        </svg>
      </div>
    );
  }
  if (type === 'resend') {
    return (
      <div className="flex shrink-0 items-center justify-center rounded-[9px] bg-[#111111] p-1.5 text-white" style={{ width: size, height: size }}>
        <svg viewBox="0 0 24 24" className="h-full w-full fill-current" aria-label="Resend">
          <path d="M6 4h7.2c3 0 4.8 1.6 4.8 4.2 0 2-1.1 3.4-2.9 4L18.6 20h-3.6l-3.1-7H9.2v7H6V4zm3.2 6.3h3.7c1.3 0 2-.6 2-1.7s-.7-1.7-2-1.7H9.2v3.4z" />
        </svg>
      </div>
    );
  }
  if (type === 'cloudflare') {
    return (
      <div className="flex shrink-0 items-center justify-center rounded-[9px] bg-[#f6821f] p-1.5 text-white" style={{ width: size, height: size }}>
        <svg viewBox="0 0 24 24" className="h-full w-full fill-current" aria-label="Cloudflare">
          <path d="M18.6 11.4c-.4-2.8-2.8-4.9-5.7-4.9-2.4 0-4.5 1.5-5.4 3.6-.3-.1-.7-.1-1-.1-2.5 0-4.5 2-4.5 4.5S4 19 6.5 19h11.8c2.1 0 3.7-1.7 3.7-3.8 0-1.9-1.4-3.5-3.4-3.8z" />
        </svg>
      </div>
    );
  }
  return (
    <div className="flex shrink-0 items-center justify-center rounded-[9px] font-bold text-white" style={{ width: size, height: size, background: PROVIDER_ACCENT[type], fontSize: size * 0.42 }}>
      @
    </div>
  );
}

function M365SetupGuide({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <Dialog
      open
      onClose={onClose}
      title="Microsoft 365 (OpenInbox-Mail) Setup Guide"
      description="Complete step-by-step guide for connecting Entra ID + Exchange Online app-only automation."
      footer={
        <>
          <a
            href="/api/admin/m365/cert"
            download="openinbox-exchange.cer"
            className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-border px-3 text-[13px] font-medium hover:bg-surface-2"
          >
            Download .cer Certificate
          </a>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <ol className="space-y-3 text-[13px] leading-relaxed text-muted">
        <li>
          <b className="font-semibold text-fg">1. Create App Registration:</b> Open{' '}
          <a href="https://entra.microsoft.com" target="_blank" rel="noreferrer" className="font-medium text-primary-text underline">
            Entra Admin Center
          </a>{' '}
          → <b>App registrations</b> → <b>New registration</b> (e.g. <code>OpenInbox-Mail</code>). Copy the <b>Directory (tenant) ID</b> and <b>Application (client) ID</b>.
        </li>
        <li>
          <b className="font-semibold text-fg">2. Add Application Permissions (NOT Delegated):</b> Go to <b>API permissions → + Add a permission</b>:
          <ul className="mt-1 list-disc pl-5">
            <li><b>Microsoft Graph → Application permissions:</b> <code>Mail.Send</code>, <code>Mail.ReadWrite</code>, <code>User.Read.All</code></li>
            <li><b>APIs my organization uses → Office 365 Exchange Online → Application permissions:</b> <code>Exchange.ManageAsApp</code></li>
          </ul>
          Click <b>Grant admin consent</b> for your organization.
        </li>
        <li>
          <b className="font-semibold text-fg">3. Assign Exchange Administrator Role:</b> Go to <b>Entra ID → Roles &amp; admins → Exchange Administrator → + Add assignments</b> and select <code>OpenInbox-Mail</code>.
        </li>
        <li>
          <b className="font-semibold text-fg">4. Upload Certificate &amp; Create Client Secret:</b>
          <ul className="mt-1 list-disc pl-5">
            <li>Click <b>Download .cer Certificate</b> below, then upload it under <b>Certificates &amp; secrets → Certificates</b>.</li>
            <li>Under <b>Client secrets → + New client secret</b>, create a 24-month secret, copy its <b>Value</b>, and enter its expiry date here for automatic reminders.</li>
          </ul>
        </li>
        <li>
          <b className="font-semibold text-fg">5. Connect &amp; Verify Domains:</b> Any custom domain verified in Entra ID (such as <code>reekhav.com</code>, <code>mahirshah.dev</code>, or <code>jyot.co.in</code>) works. Existing MX records stay untouched unless changed in Cloudflare DNS.
        </li>
      </ol>
    </Dialog>
  );
}

function M365DomainsDialog({
  open,
  domains,
  loading,
  onClose,
}: {
  open: boolean;
  domains: { name: string; isDefault: boolean }[];
  loading: boolean;
  onClose: () => void;
}) {
  const [showGuide, setShowGuide] = useState(false);
  if (!open) return null;
  return (
    <Dialog
      open
      onClose={onClose}
      title="Microsoft 365 Domains"
      description="Verified custom domains fetched live from Microsoft 365 (OpenInbox-Mail)."
      footer={
        <>
          <Button icon={<HelpCircle />} onClick={() => setShowGuide((g) => !g)}>
            {showGuide ? 'Hide Add Domain Guide' : 'Guide to Add Domain'}
          </Button>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {loading ? (
          <PageSpinner />
        ) : domains.length === 0 ? (
          <Alert tone="neutral">No verified custom domains returned by Microsoft Graph yet.</Alert>
        ) : (
          <div className="overflow-hidden rounded-lg border border-border">
            {domains.map((d) => (
              <div key={d.name} className="flex items-center justify-between border-b border-border px-3.5 py-2.5 text-[13px] last:border-0">
                <span className="flex items-center gap-2 font-medium">
                  <Globe className="h-3.5 w-3.5 text-muted" />
                  {d.name}
                </span>
                <div className="flex items-center gap-1.5">
                  {d.isDefault && <Badge tone="primary">Primary</Badge>}
                  <StatusPill tone="success">Verified</StatusPill>
                </div>
              </div>
            ))}
          </div>
        )}
        {showGuide && (
          <div className="rounded-lg border border-border bg-surface-2 p-3.5 text-[12.5px] leading-relaxed text-muted">
            <div className="mb-1.5 font-semibold text-fg">How to add a new domain to Microsoft 365:</div>
            <ol className="list-decimal space-y-1 pl-4">
              <li>
                Open{' '}
                <a href="https://admin.microsoft.com/#/Domains" target="_blank" rel="noreferrer" className="font-medium text-primary-text underline">
                  Microsoft 365 Admin Center → Settings → Domains
                </a>{' '}
                (or <b>Entra ID → Custom domain names</b>) and click <b>Add domain</b>.
              </li>
              <li>Enter your domain name and copy the <b>TXT verification record</b>.</li>
              <li>Add that TXT record in <b>Cloudflare DNS</b> (leave existing MX records untouched if keeping M365 mail, or manage routing in Cloudflare).</li>
              <li>Click <b>Verify</b> in Microsoft 365 — it will immediately appear here automatically.</li>
            </ol>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function ProvidersSection() {
  const providers = useQuery({ queryKey: ['admin', 'providers'], queryFn: () => get<ProviderInfo[]>('/admin/providers') });
  const [connect, setConnect] = useState<ProviderType | null>(null);
  const [showOther, setShowOther] = useState(false);
  const invalidate = useInvalidate();
  const refresh = () => invalidate(['admin', 'providers'], ['admin', 'overview'], ['admin', 'domains'], ['admin', 'm365', 'domains']);
  const hasConnected = (providers.data?.length ?? 0) > 0;
  const availableTypes = (Object.keys(PROVIDER_INFO) as ProviderType[]).filter((t) => t !== 'cloudflare');
  return (
    <section className="flex flex-col gap-3">
      <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h2 className="text-sm font-semibold">Sending providers</h2>
        <p className="text-[12.5px] text-muted text-pretty">Cloudflare receives your mail; a provider sends it. Tried in fallback order when one hits its limit or fails.</p>
      </div>
      {hasConnected && (
        <div className="rounded-xl border border-border bg-surface p-3.5 shadow-card">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-fg">Add another sending provider</span>
            <Button size="xs" onClick={() => setShowOther((s) => !s)} icon={showOther ? <ChevronUp /> : <ChevronDown />}>
              Connect other
            </Button>
          </div>
          {showOther && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {availableTypes.map((t) => {
                const matching = providers.data?.filter((p) => p.type === t) ?? [];
                const connected = matching.length > 0;
                return (
                  <button key={t} type="button" onClick={() => setConnect(t)} className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 text-left shadow-card transition-colors hover:border-border-strong">
                    <div className="flex w-full items-center gap-3">
                      <ProviderMark type={t} />
                      <div className="min-w-0 flex-1 leading-snug">
                        <div className="text-sm font-semibold">Connect {PROVIDER_INFO[t].label}</div>
                        <div className="text-xs text-muted">{PROVIDER_INFO[t].freeTier}</div>
                      </div>
                    </div>
                    <div className="mt-auto flex w-full items-center justify-between gap-2">
                      <StatusPill tone={connected ? 'success' : 'neutral'}>{connected ? 'Connected' : 'Not connected'}</StatusPill>
                      <span className="flex h-7 items-center gap-1.5 rounded-[7px] border border-border px-2.5 text-[12.5px] font-medium whitespace-nowrap shadow-card">
                        <Plug className="h-3.5 w-3.5" />
                        {connected ? 'Add another' : 'Connect'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
      {providers.isLoading ? <PageSpinner /> : providers.data?.map((p) => <ProviderCard key={p.id} provider={p} onChanged={refresh} />)}
      {!hasConnected && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {availableTypes.map((t) => (
            <button key={t} type="button" onClick={() => setConnect(t)} className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 text-left shadow-card transition-colors hover:border-border-strong">
              <div className="flex w-full items-center gap-3">
                <ProviderMark type={t} />
                <div className="min-w-0 flex-1 leading-snug">
                  <div className="text-sm font-semibold">Connect {PROVIDER_INFO[t].label}</div>
                  <div className="text-xs text-muted">{PROVIDER_INFO[t].freeTier}</div>
                </div>
              </div>
              <div className="mt-auto flex w-full items-center justify-between gap-2">
                <StatusPill tone="neutral">Not connected</StatusPill>
                <span className="flex h-7 items-center gap-1.5 rounded-[7px] border border-border px-2.5 text-[12.5px] font-medium whitespace-nowrap shadow-card">
                  <Plug className="h-3.5 w-3.5" />
                  Connect
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
      {connect && (
        <ConnectDialog
          type={connect}
          onClose={() => setConnect(null)}
          onConnected={() => {
            setConnect(null);
            refresh();
          }}
        />
      )}
    </section>
  );
}

function Usage({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  return (
    <>
      <div className="flex text-[12.5px]">
        <span className="flex-1 text-muted">{label}</span>
        <span className="tabular-nums">
          <b className="font-semibold">{num(used)}</b>
          <span className="text-faint"> / {limit !== null ? num(limit) : 'no cap'}</span>
        </span>
      </div>
      {limit !== null && <Meter value={used} max={limit} />}
    </>
  );
}

function secretExpiryBadge(expiry?: string | number) {
  if (!expiry || typeof expiry !== 'string') return null;
  const ms = Date.parse(expiry);
  if (Number.isNaN(ms)) return null;
  const days = Math.ceil((ms - Date.now()) / 86_400_000);
  if (days < 0) return <Badge tone="danger">Secret expired ({expiry})</Badge>;
  if (days <= 30) return <Badge tone="warning">Rotate secret in {days}d ({expiry})</Badge>;
  return <Badge tone="neutral">Secret expires {expiry} ({days}d left)</Badge>;
}

function ProviderCard({ provider: p, onChanged }: { provider: ProviderInfo; onChanged: () => void }) {
  const { run, busy } = useAction();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [domainsOpen, setDomainsOpen] = useState(false);
  const [expanded, setExpanded] = useState<number | null>(null);
  const domains = useQuery({ queryKey: ['admin', 'domains'], queryFn: () => get<{ id: number; name: string }[]>('/admin/domains') });
  const m365Domains = useQuery({
    queryKey: ['admin', 'm365', 'domains'],
    queryFn: () => get<{ domains: { name: string; isDefault: boolean }[] }>('/admin/m365/domains'),
    enabled: p.type === 'microsoft365',
  });
  const m365List = m365Domains.data?.domains ?? [];
  const unconfigured = (domains.data ?? []).filter((d) => !p.domains.some((x) => x.domainId === d.id));
  return (
    <Card>
      <div className="flex items-center justify-between gap-3 px-5 py-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <ProviderMark type={p.type} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold">{p.name}</span>
              <StatusPill tone={p.status === 'connected' ? 'success' : p.status === 'error' ? 'danger' : 'neutral'}>{p.status === 'connected' ? 'Connected' : p.status === 'error' ? 'Error' : 'Not checked'}</StatusPill>
              {p.isDefault && (
                <Badge tone="primary">
                  <Star /> Default
                </Badge>
              )}
              {p.type === 'microsoft365' && secretExpiryBadge(p.config.secretExpiry)}
            </div>
            {p.type !== 'microsoft365' && (
              <div className="mt-0.5 text-xs text-muted">
                Fallback order {p.priority}
                {Object.entries(p.config)
                  .filter(([k]) => k !== 'password' && k !== 'apiSecret' && k !== 'clientSecret')
                  .map(([k, v]) => ` · ${k}: ${v}`)
                  .join('')}
                {p.checkedAt ? ` · checked ${timeAgo(p.checkedAt)}` : ''}
              </div>
            )}
            {p.lastError && <div className="mt-1 text-xs text-danger">{p.lastError}</div>}
          </div>
        </div>
        <div className="hidden w-40 shrink-0 flex-col gap-1 sm:flex">
          <Usage label="Today" used={p.usedToday} limit={p.dailyLimit} />
          {p.monthlyLimit !== null && <Usage label="This month" used={p.usedMonth} limit={p.monthlyLimit} />}
        </div>
        <Menu className="w-[260px]" trigger={({ onClick }) => <IconButton label="Provider actions" onClick={onClick} icon={<Ellipsis />} />}>
          <MenuItem
            icon={<RefreshCw />}
            onClick={() =>
              run(
                'test',
                async () => {
                  const r = await post<{ ok: boolean; message: string }>(`/admin/providers/${p.id}/test`);
                  onChanged();
                  if (!r.ok) throw new Error(r.message);
                },
                'Connection works',
              )
            }
          >
            Test connection
          </MenuItem>
          {!p.isDefault && (
            <MenuItem icon={<Star />} onClick={() => run('default', () => patch(`/admin/providers/${p.id}`, { isDefault: true }).then(onChanged), 'Default provider changed')}>
              Make default
            </MenuItem>
          )}
          <MenuItem icon={<Pencil />} onClick={() => setEditing(true)}>
            Edit limits and credentials
          </MenuItem>
          {PROVIDER_INFO[p.type].hasWebhookApi && (
            <MenuItem
              icon={<Webhook />}
              onClick={() =>
                run(
                  'webhook',
                  async () => {
                    const r = await post<{ ok: boolean }>(`/admin/providers/${p.id}/webhook`);
                    onChanged();
                    if (!r.ok) throw new Error('The provider did not accept the webhook. Register it in their dashboard instead.');
                  },
                  'Delivery webhook registered',
                )
              }
            >
              {p.webhook ? 'Re-register delivery webhook' : 'Register delivery webhook'}
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem icon={<Trash2 />} danger onClick={() => setRemoving(true)}>
            Remove
          </MenuItem>
        </Menu>
      </div>
      {PROVIDER_INFO[p.type].hasDomainApi && (p.domains.length > 0 || unconfigured.length > 0) && (
        <div className="border-t border-border">
          {p.domains.map((d) => (
            <div key={d.domainId} className="border-b border-border last:border-0">
              <div className="flex flex-wrap items-center gap-2.5 px-5 py-2.5">
                <StatusDot tone={d.status === 'verified' ? 'success' : d.status === 'failed' ? 'danger' : 'warning'} />
                <span className="text-[13px] font-medium">{d.name}</span>
                <span className="text-xs text-muted">{d.status === 'verified' ? 'Verified for sending' : d.lastError || 'Waiting for verification'}</span>
                <div className="flex-1" />
                <Button size="xs" variant="ghost" onClick={() => setExpanded(expanded === d.domainId ? null : d.domainId)}>
                  {expanded === d.domainId ? 'Hide' : 'DNS records'}
                </Button>
                {d.status !== 'verified' && (
                  <Button size="xs" loading={busy === `check-${d.domainId}`} onClick={() => run(`check-${d.domainId}`, () => post(`/admin/providers/${p.id}/domains/${d.domainId}/check`).then(onChanged))}>
                    Check now
                  </Button>
                )}
                <Button size="xs" variant="ghost" loading={busy === `sync-${d.domainId}`} onClick={() => run(`sync-${d.domainId}`, () => post(`/admin/providers/${p.id}/domains/${d.domainId}`).then(onChanged), 'DNS records written')}>
                  Rewrite DNS
                </Button>
              </div>
              {expanded === d.domainId && (
                <div className="mx-5 mb-3 overflow-x-auto rounded-lg border border-border">
                  <table className="w-full text-xs">
                    <thead className="bg-surface-2 text-left text-faint">
                      <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:font-medium">
                        <th>Type</th>
                        <th>Name</th>
                        <th>Value</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.records.map((r, i) => (
                        <tr key={i} className="border-t border-border align-top [&>td]:px-3 [&>td]:py-1.5">
                          <td className="font-mono">{r.type}</td>
                          <td className="font-mono">{r.name}</td>
                          <td className="max-w-md font-mono break-all">
                            {r.priority !== undefined ? `${r.priority} ` : ''}
                            {r.content}
                          </td>
                          <td>{r.status ?? '–'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
          {unconfigured.map((d) => (
            <div key={d.id} className="flex items-center gap-2.5 border-b border-border px-5 py-2.5 last:border-0">
              <StatusDot tone="neutral" />
              <span className="text-[13px] font-medium">{d.name}</span>
              <span className="text-xs text-muted">Not set up with {p.name}</span>
              <div className="flex-1" />
              <Button size="xs" variant="primary" loading={busy === `sync-${d.id}`} onClick={() => run(`sync-${d.id}`, () => post(`/admin/providers/${p.id}/domains/${d.id}`).then(onChanged), 'Domain set up')}>
                Set up sending
              </Button>
            </div>
          ))}
        </div>
      )}
      {!PROVIDER_INFO[p.type].hasDomainApi && (
        <div className="border-t border-border px-5 py-3 text-xs text-muted text-pretty">
          {p.type === 'microsoft365' ? (
            <div className="flex items-center gap-2">
              <a
                href="/api/admin/m365/cert"
                download="openinbox-exchange.cer"
                className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-border bg-surface px-2.5 text-xs font-medium text-fg hover:bg-surface-2"
              >
                <Download className="h-3.5 w-3.5" />
                Download .cer
              </a>
              <Button size="xs" icon={<Globe />} onClick={() => setDomainsOpen(true)}>
                Domains
              </Button>
            </div>
          ) : p.type === 'cloudflare' ? (
            'Cloudflare has no sending-domain API: enable Email Sending for each domain in the Cloudflare dashboard (Email Service > Email Sending). Cloudflare manages SPF and DKIM once the domain is onboarded there.'
          ) : (
            "SMTP has no domain API: publish your SMTP provider's SPF and DKIM records for each domain yourself. Domain health shows whether SPF includes them."
          )}
        </div>
      )}
      {p.type === 'microsoft365' && (
        <M365DomainsDialog
          open={domainsOpen}
          domains={m365List}
          loading={m365Domains.isLoading}
          onClose={() => setDomainsOpen(false)}
        />
      )}
      {editing && (
        <EditProviderDialog
          provider={p}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            onChanged();
          }}
        />
      )}
      <ConfirmDialog
        open={removing}
        danger
        icon={<Trash2 />}
        onClose={() => setRemoving(false)}
        title={`Remove ${p.name}?`}
        confirmLabel="Remove"
        loading={busy === 'remove'}
        onConfirm={() =>
          run(
            'remove',
            () =>
              del(`/admin/providers/${p.id}`).then(() => {
                setRemoving(false);
                onChanged();
              }),
            'Provider removed',
          )
        }
      >
        OpenInbox stops sending through it. DNS records stay in place. Domains set to send through it must be switched first.
      </ConfirmDialog>
    </Card>
  );
}

function credentialFields(type: ProviderType) {
  if (type === 'cloudflare') return [];
  if (type === 'microsoft365')
    return [
      { key: 'tenantId', label: 'Directory (tenant) ID', placeholder: '4c986472-...' },
      { key: 'clientId', label: 'Application (client) ID', placeholder: 'aaaec7be-...' },
      { key: 'clientSecret', label: 'Client secret value', placeholder: '', secret: true },
      { key: 'defaultSender', label: 'Default sender mailbox', placeholder: 'admin@reekhav.com' },
      { key: 'secretExpiry', label: 'Secret expiry reminder (YYYY-MM-DD)', placeholder: '2028-12-19' },
      { key: 'automationApiUrl', label: 'Auto-alias bridge URL (optional)', placeholder: 'https://backend.mail.mahirshah.dev' },
    ];
  if (type === 'smtp')
    return [
      { key: 'host', label: 'SMTP server', placeholder: 'smtp.example.com' },
      { key: 'port', label: 'Port', placeholder: '587' },
      { key: 'username', label: 'Username', placeholder: '' },
      { key: 'password', label: 'Password', placeholder: '', secret: true },
    ];
  if (type === 'mailjet')
    return [
      { key: 'apiKey', label: 'API key', placeholder: '' },
      { key: 'apiSecret', label: 'Secret key', placeholder: '', secret: true },
    ];
  return [{ key: 'apiKey', label: 'API key', placeholder: type === 'resend' ? 're_...' : 'xkeysib-...', secret: true }];
}

const KEY_HELP: Record<ProviderType, { href: string; text: string }> = {
  microsoft365: { href: 'https://entra.microsoft.com', text: 'Uses your Entra ID App Registration (OpenInbox-Mail) with Mail.Send / Mail.ReadWrite / User.Read.All Application permissions and tracks secret expiry inside OpenInbox.' },
  cloudflare: { href: 'https://developers.cloudflare.com/email-service/', text: 'Sends with the Cloudflare API token OpenInbox already uses, so there is no key to paste. Cloudflare requires a Workers Paid plan, and each sending domain has to be onboarded in the dashboard first.' },
  resend: { href: 'https://resend.com/api-keys', text: 'Create a key with Full access in Resend → API Keys (full access lets OpenInbox verify domains for you).' },
  brevo: { href: 'https://app.brevo.com/settings/keys/api', text: 'Create an API key in Brevo → SMTP & API → API Keys.' },
  mailjet: { href: 'https://app.mailjet.com/account/apikeys', text: 'Find your API key and secret key in Mailjet → Account settings → API Key Management.' },
  smtp: { href: '', text: 'Use port 587 (STARTTLS) or 465 (TLS). Port 25 is blocked on Cloudflare Workers.' },
};

const encrypted: ReactNode = (
  <>
    <Lock className="h-[13px] w-[13px]" />
    Encrypted at rest
  </>
);

function ConnectDialog({ type, onClose, onConnected }: { type: ProviderType; onClose: () => void; onConnected: () => void }) {
  const info = PROVIDER_INFO[type];
  const [values, setValues] = useState<Record<string, string>>({ port: '587' });
  const [security, setSecurity] = useState<'starttls' | 'tls'>('starttls');
  const [daily, setDaily] = useState(info.dailyLimit?.toString() ?? '');
  const [monthly, setMonthly] = useState(info.monthlyLimit?.toString() ?? '');
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ note?: string; domains: { domainId: number; status: string; error?: string; message?: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const fields = credentialFields(type);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const config: Record<string, unknown> = { ...values };
      if (type === 'smtp') {
        config.port = Number(values.port);
        config.security = security;
      }
      const r = await post<{ note?: string; domains: { domainId: number; status: string; error?: string }[] }>('/admin/providers', {
        type,
        config,
        dailyLimit: daily ? Number(daily) : null,
        monthlyLimit: monthly ? Number(monthly) : null,
      });
      setResult(r);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={result ? onConnected : onClose}
      title={`Connect ${info.label}`}
      description={type === 'smtp' ? 'Any provider that gives you SMTP credentials.' : type === 'cloudflare' ? 'Sends through Cloudflare with the API token you connected. No separate credentials.' : `Free tier: ${info.freeTier}.`}
      footerStart={!result && encrypted}
      footer={
        result ? (
          <Button variant="primary" onClick={onConnected}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" type="submit" form="connect-provider" loading={busy}>
              Connect
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="space-y-3">
          <Alert tone="success" title={`${info.label} connected`}>
            {result.note ?? 'Credentials work. Domain setup results:'}
          </Alert>
          {result.domains.map((d) => (
            <div key={d.domainId} className="flex items-center gap-2 text-[13px]">
              {d.status === 'verified' ? <CircleCheck className="h-4 w-4 text-success" /> : d.status === 'failed' ? <CircleX className="h-4 w-4 text-danger" /> : <TriangleAlert className="h-4 w-4 text-warning" />}
              <span>{d.status === 'verified' ? 'Verified' : d.status === 'failed' ? (d.error ?? 'Failed') : 'DNS written; waiting for the provider to verify (usually a few minutes)'}</span>
            </div>
          ))}
          {type === 'microsoft365' && (
            <div className="rounded-lg border border-border bg-surface-2 p-3 text-xs leading-relaxed text-muted">
              <div className="font-semibold text-fg">Microsoft 365 (OpenInbox-Mail) Setup Summary:</div>
              <p className="mt-1">Connected via Microsoft Graph Application permissions with 24-month secret expiry tracking. Upload <code>openinbox-exchange.cer</code> in Entra ID → Certificates &amp; secrets → Certificates for Exchange Online auto-alias support.</p>
            </div>
          )}
        </div>
      ) : (
        <form id="connect-provider" onSubmit={submit} className="space-y-4">
          {error && <Alert tone="danger">{error}</Alert>}
          <p className="text-[13px] text-muted text-pretty">
            {KEY_HELP[type].text}{' '}
            {KEY_HELP[type].href && (
              <a href={KEY_HELP[type].href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-primary-text hover:underline">
                Open <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </p>
          {type === 'microsoft365' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs">
                <span className="text-muted">Upload this certificate in Entra ID → Certificates &amp; secrets → Certificates:</span>
                <div className="flex items-center gap-2">
                  <a href="/api/admin/m365/cert" download="openinbox-exchange.cer" className="font-medium text-primary-text underline">
                    Download .cer
                  </a>
                  <Button type="button" size="xs" onClick={() => setGuideOpen(true)}>
                    Microsoft 365 (OpenInbox-Mail) Setup Guide
                  </Button>
                </div>
              </div>
              <M365SetupGuide open={guideOpen} onClose={() => setGuideOpen(false)} />
            </>
          )}
          <div className="grid gap-3.5 sm:grid-cols-2">
            {fields.map((f) => (
              <Field key={f.key} label={f.label} id={f.key} className={cn(fields.length === 1 && 'sm:col-span-2')}>
                {f.secret ? (
                  <PasswordInput id={f.key} value={values[f.key] ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} placeholder={f.placeholder} required={f.key !== 'password'} />
                ) : (
                  <Input id={f.key} value={values[f.key] ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} placeholder={f.placeholder} required={f.key !== 'username'} />
                )}
              </Field>
            ))}
            {type === 'smtp' && (
              <Field label="Security" className="sm:col-span-2">
                <div className="grid">
                  <SegmentedControl
                    value={security}
                    onChange={setSecurity}
                    options={[
                      { value: 'starttls', label: 'STARTTLS (587)' },
                      { value: 'tls', label: 'TLS (465)' },
                    ]}
                  />
                </div>
              </Field>
            )}
            <Field label="Daily limit">
              <Input type="number" min={0} value={daily} onChange={(e) => setDaily(e.target.value)} placeholder="No cap" />
            </Field>
            <Field label="Monthly limit">
              <Input type="number" min={0} value={monthly} onChange={(e) => setMonthly(e.target.value)} placeholder="No cap" />
            </Field>
            <p className="-mt-1.5 text-xs text-muted sm:col-span-2">Leave empty for no cap.</p>
          </div>
          {info.hasDomainApi && <p className="text-xs text-muted text-pretty">After connecting, OpenInbox registers each of your domains with {info.label} and writes the DNS records it asks for.</p>}
        </form>
      )}
    </Dialog>
  );
}

function EditProviderDialog({ provider: p, onClose, onSaved }: { provider: ProviderInfo; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(p.name);
  const [daily, setDaily] = useState(p.dailyLimit?.toString() ?? '');
  const [monthly, setMonthly] = useState(p.monthlyLimit?.toString() ?? '');
  const [priority, setPriority] = useState(String(p.priority));
  const [config, setConfig] = useState<Record<string, string>>(Object.fromEntries(Object.entries(p.config).map(([k, v]) => [k, String(v)])));
  const [secret, setSecret] = useState('');
  const { run, busy } = useAction();
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Edit ${p.name}`}
      footerStart={encrypted}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={!!busy}
            onClick={() =>
              run(
                'save',
                async () => {
                  await patch(`/admin/providers/${p.id}`, {
                    name,
                    dailyLimit: daily ? Number(daily) : null,
                    monthlyLimit: monthly ? Number(monthly) : null,
                    priority: Number(priority) || 0,
                    config: p.type === 'smtp' ? { ...config, port: Number(config.port) } : config,
                  });
                  if (secret) await post(`/admin/providers/${p.id}/webhook-secret`, { secret });
                  onSaved();
                },
                'Saved',
              )
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Daily limit">
            <Input type="number" value={daily} onChange={(e) => setDaily(e.target.value)} placeholder="No cap" />
          </Field>
          <Field label="Monthly limit">
            <Input type="number" value={monthly} onChange={(e) => setMonthly(e.target.value)} placeholder="No cap" />
          </Field>
          <Field label="Fallback order" hint="Lower goes first.">
            <Input type="number" value={priority} onChange={(e) => setPriority(e.target.value)} />
          </Field>
        </div>
        {credentialFields(p.type).length > 0 && <div className="space-y-3 rounded-[10px] border border-border p-3.5">
          <div className="text-xs font-medium text-muted">Credentials (leave masked values to keep them)</div>
          {credentialFields(p.type).map((f) => (
            <Field key={f.key} label={f.label}>
              <Input value={config[f.key] ?? ''} onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })} />
            </Field>
          ))}
          {p.type === 'smtp' && (
            <Field label="Security">
              <Select value={config.security ?? 'starttls'} onChange={(e) => setConfig({ ...config, security: e.target.value })}>
                <option value="starttls">STARTTLS (587)</option>
                <option value="tls">TLS (465)</option>
              </Select>
            </Field>
          )}
        </div>}
        {p.type === 'resend' && (
          <Field label="Webhook signing secret" hint="Only if you registered the webhook yourself in the Resend dashboard (whsec_…).">
            <Input value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="whsec_..." className="font-mono" />
          </Field>
        )}
      </div>
    </Dialog>
  );
}

interface CloudflareInfo {
  connected: boolean;
  message?: string;
  source: 'secret' | 'stored' | null;
  account?: { id: string | null; name: string | null };
  worker?: { name: string | null; subdomain: string | null; d1Id: string | null };
  permissions: PermissionCheck[];
}

function CloudflareSection() {
  const cf = useQuery({ queryKey: ['admin', 'cloudflare'], queryFn: () => get<CloudflareInfo>('/admin/cloudflare') });
  const [token, setToken] = useState('');
  const [replacing, setReplacing] = useState(false);
  const { run, busy } = useAction();
  const data = cf.data;
  const source = data?.source === 'secret' ? 'token from the CF_API_TOKEN secret' : data?.source === 'stored' ? 'token pasted in OpenInbox' : 'no token';
  return (
    <Card>
      <CardHeader
        icon={<Cloud />}
        title="Cloudflare connection"
        description={data ? `${data.connected ? (data.account?.name ?? 'Connected') : (data.message ?? 'No API token')} · ${source}` : undefined}
        action={
          data?.source !== 'secret' ? (
            <Button size="xs" icon={<KeyRound />} onClick={() => setReplacing((r) => !r)}>
              Replace API token
            </Button>
          ) : undefined
        }
      />
      {cf.isLoading ? (
        <PageSpinner />
      ) : (
        <div className="flex flex-col gap-4 px-5 pt-3.5 pb-4">
          {replacing && (
            <form
              className="space-y-2 rounded-[10px] bg-surface-2 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                run(
                  'token',
                  () =>
                    post('/admin/cloudflare/token', { token }).then(() => {
                      setToken('');
                      setReplacing(false);
                      cf.refetch();
                    }),
                  'Token saved',
                );
              }}
            >
              <Field label="Replace API token">
                <div className="flex gap-2">
                  <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="New Cloudflare API token" required autoFocus />
                  <Button type="submit" variant="primary" loading={busy === 'token'} className="h-9">
                    Save
                  </Button>
                </div>
              </Field>
              <a href={tokenTemplateUrl()} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-xs font-medium text-primary-text hover:underline">
                Create a token with every permission filled in <ExternalLink className="h-3 w-3" />
              </a>
            </form>
          )}
          <dl className="grid grid-cols-[110px_1fr] gap-y-1.5 text-[12.5px]">
            <dt className="text-faint">Status</dt>
            <dd className="flex items-center gap-1.5">
              {data?.connected ? <CircleCheck className="h-3.5 w-3.5 text-success" /> : <CircleX className="h-3.5 w-3.5 text-danger" />}
              {data?.connected ? 'API token connected' : (data?.message ?? 'No API token')}
            </dd>
            <dt className="text-faint">Account</dt>
            <dd>{data?.account?.name ?? '–'}</dd>
            <dt className="text-faint">D1 database</dt>
            <dd className="truncate font-mono text-xs">{data?.worker?.d1Id ?? '–'}</dd>
          </dl>
          <div className="border-t border-border pt-3">
            <div className="mb-1 text-xs font-medium text-faint">Permissions</div>
            {data?.permissions.length ? <PermissionList permissions={data.permissions} compact /> : <div className="text-[13px] text-muted">Unavailable.</div>}
          </div>
        </div>
      )}
    </Card>
  );
}

interface StorageInfo {
  mode: 'text' | 'r2' | 'truenas' | 'nextcloud';
  configured: boolean;
  truenasConfigured?: boolean;
  truenasEndpoint?: string | null;
  nextcloudConfigured?: boolean;
  nextcloudUrl?: string | null;
  bucket: string | null;
  accessKeyId: string | null;
  r2Enabled: boolean | null;
  bucketPermission: boolean;
  buckets?: string[];
  accountId: string | null;
  summary: { d1Bytes: number | null; messages: number };
}

function StorageSection() {
  const storage = useQuery({ queryKey: ['admin', 'storage'], queryFn: () => get<StorageInfo>('/admin/storage') });
  const [bucket, setBucket] = useState('openinbox-mail');
  const [keyId, setKeyId] = useState('');
  const [secret, setSecret] = useState('');
  const [tnUrl, setTnUrl] = useState('https://backend.mail.mahirshah.dev/api/storage');
  const [tnKey, setTnKey] = useState('');
  const [ncUrl, setNcUrl] = useState('https://nextcloud.reekhav.com/remote.php/dav/files/mahir/OpenInbox');
  const [ncUser, setNcUser] = useState('mahir');
  const [ncPass, setNcPass] = useState('');
  const [selectedTab, setSelectedTab] = useState<'text' | 'truenas' | 'nextcloud' | 'r2'>('text');
  const { run, busy } = useAction();
  const invalidate = useInvalidate();
  const s = storage.data;
  useEffect(() => {
    if (s?.mode) setSelectedTab(s.mode);
    if (s?.truenasEndpoint) setTnUrl(s.truenasEndpoint);
    if (s?.nextcloudUrl) setNcUrl(s.nextcloudUrl);
  }, [s?.mode, s?.truenasEndpoint, s?.nextcloudUrl]);
  const refresh = () => invalidate(['admin', 'storage'], ['admin', 'overview'], ['session']);
  const dash = s?.accountId ? `https://dash.cloudflare.com/${s.accountId}/r2` : 'https://dash.cloudflare.com/?to=/:account/r2';
  const link = 'inline-flex items-center gap-0.5 font-medium text-primary-text hover:underline';

  return (
    <section id="storage" className="scroll-mt-6">
      <Card>
        <CardHeader
          icon={<HardDrive />}
          title="Block & attachment storage"
          description={s?.mode === 'nextcloud' ? 'Nextcloud block storage is on' : s?.mode === 'truenas' ? 'Postgres DB storage is on' : s?.mode === 'r2' ? 'R2 attachments are on' : 'Text-only mode'}
        />
        {storage.isLoading ? (
          <PageSpinner />
        ) : (
          <div className="flex flex-col gap-4 px-5 py-[18px]">
            <div className="grid">
              <SegmentedControl
                value={selectedTab}
                onChange={(mode) => {
                  setSelectedTab(mode);
                  if (mode === 'text' || (mode === 'r2' && s?.configured) || (mode === 'truenas' && s?.truenasConfigured) || (mode === 'nextcloud' && s?.nextcloudConfigured)) {
                    run('mode', () => post('/admin/storage/mode', { mode }).then(refresh), mode === 'nextcloud' ? 'Nextcloud block storage on' : mode === 'truenas' ? 'Postgres DB storage on' : mode === 'r2' ? 'R2 attachments on' : 'Text-only mode on');
                  }
                }}
                options={[
                  { value: 'text', label: 'Text-only' },
                  { value: 'nextcloud', label: 'Nextcloud' },
                  { value: 'truenas', label: 'Postgres DB' },
                  { value: 'r2', label: 'R2' },
                ]}
              />
            </div>
            <p className="text-[13px] leading-relaxed text-muted text-pretty">
              {selectedTab === 'nextcloud'
                ? 'Store full emails & block attachments (up to 25 MB) directly in your Nextcloud WebDAV storage.'
                : selectedTab === 'truenas'
                  ? 'Store full emails & attachments (up to 25 MB) directly in your Postgres DB — no Cloudflare R2 payment method required.'
                  : selectedTab === 'r2'
                    ? `New mail is kept in full in the R2 bucket "${s?.bucket ?? bucket}". You can attach files when composing.`
                    : "Message text is stored in D1. Attachments are listed but not kept (except on small messages), and you can't attach files when composing."}
            </p>
            {selectedTab === 'nextcloud' && (
              <div className="flex flex-col gap-3 rounded-[10px] border border-border bg-surface-2 p-3.5">
                {s?.nextcloudConfigured && (
                  <div className="flex flex-wrap items-center gap-2.5 text-[12.5px]">
                    <StatusPill tone="success">Connected</StatusPill>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">{s.nextcloudUrl}</span>
                    <Button
                      size="xs"
                      loading={busy === 'nc-test'}
                      onClick={() =>
                        run(
                          'nc-test',
                          async () => {
                            const r = await post<{ ok: boolean; message?: string }>('/admin/storage/nextcloud/test');
                            if (!r.ok) throw new Error(r.message);
                          },
                          'Nextcloud WebDAV works',
                        )
                      }
                    >
                      Test
                    </Button>
                  </div>
                )}
                <form
                  className="grid gap-2.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(
                      'nc-connect',
                      () =>
                        post('/admin/storage/nextcloud', { webdavUrl: ncUrl, username: ncUser, password: ncPass }).then(() => {
                          setNcPass('');
                          refresh();
                        }),
                      'Nextcloud block storage enabled',
                    );
                  }}
                >
                  <Input value={ncUrl} onChange={(e) => setNcUrl(e.target.value)} placeholder="https://nextcloud.reekhav.com/remote.php/dav/files/mahir/OpenInbox" className="font-mono text-xs" required />
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <Input value={ncUser} onChange={(e) => setNcUser(e.target.value)} placeholder="Nextcloud Username" required />
                    <Input type="password" value={ncPass} onChange={(e) => setNcPass(e.target.value)} placeholder="Nextcloud Password / App Password" required />
                  </div>
                  <div>
                    <Button type="submit" variant="primary" loading={busy === 'nc-connect'}>
                      Connect Nextcloud &amp; turn on
                    </Button>
                  </div>
                </form>
              </div>
            )}
            {selectedTab === 'truenas' && (
              <div className="flex flex-col gap-3 rounded-[10px] border border-border bg-surface-2 p-3.5">
                {s?.truenasConfigured && (
                  <div className="flex flex-wrap items-center gap-2.5 text-[12.5px]">
                    <StatusPill tone="success">Connected</StatusPill>
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">{s.truenasEndpoint}</span>
                    <Button
                      size="xs"
                      loading={busy === 'tn-test'}
                      onClick={() =>
                        run(
                          'tn-test',
                          async () => {
                            const r = await post<{ ok: boolean; message?: string }>('/admin/storage/truenas/test');
                            if (!r.ok) throw new Error(r.message);
                          },
                          'Postgres DB works',
                        )
                      }
                    >
                      Test
                    </Button>
                  </div>
                )}
                <form
                  className="grid gap-2.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(
                      'tn-connect',
                      () =>
                        post('/admin/storage/truenas', { endpointUrl: tnUrl, apiKey: tnKey }).then(() => {
                          setTnKey('');
                          refresh();
                        }),
                      'Postgres DB attachments enabled',
                    );
                  }}
                >
                  <Input value={tnUrl} onChange={(e) => setTnUrl(e.target.value)} placeholder="https://backend.mail.mahirshah.dev/api/storage" className="font-mono text-xs" required />
                  <Input type="password" value={tnKey} onChange={(e) => setTnKey(e.target.value)} placeholder="Postgres Storage API Key" required />
                  <div>
                    <Button type="submit" variant="primary" loading={busy === 'tn-connect'}>
                      Connect Postgres DB &amp; turn on
                    </Button>
                  </div>
                </form>
              </div>
            )}
            {selectedTab === 'r2' && s?.configured && (
              <div className="flex flex-wrap items-center gap-2.5 text-[12.5px]">
                <StatusPill tone="success">Connected</StatusPill>
                <span className="min-w-0 flex-1 truncate text-muted">
                  Bucket {s.bucket} · key {s.accessKeyId}
                </span>
                <Button
                  size="xs"
                  loading={busy === 'test'}
                  onClick={() =>
                    run(
                      'test',
                      async () => {
                        const r = await post<{ ok: boolean; message?: string }>('/admin/storage/test');
                        if (!r.ok) throw new Error(r.message);
                      },
                      'R2 works',
                    )
                  }
                >
                  Test
                </Button>
              </div>
            )}
            {selectedTab === 'r2' && <ol className="flex flex-col gap-4">
              <SetupStep n={1} title="Enable R2 on your Cloudflare account" done={s?.r2Enabled === true}>
                R2 has a free tier (10 GB), but Cloudflare asks for a payment method before turning it on.{' '}
                <a href={dash} target="_blank" rel="noreferrer" className={link}>
                  Open R2 <ExternalLink className="h-3 w-3" />
                </a>
                {s?.r2Enabled === false && <div className="mt-1 text-warning">R2 is not enabled on this account yet.</div>}
              </SetupStep>
              <SetupStep n={2} title="Create a bucket" done={s?.configured || s?.buckets?.includes(bucket)}>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Input value={bucket} onChange={(e) => setBucket(e.target.value.toLowerCase())} className="max-w-60 font-mono text-xs" aria-label="Bucket name" />
                  {s?.buckets?.includes(bucket) ? (
                    <span className="self-center text-xs text-muted">This bucket exists. Next, its keys.</span>
                  ) : s?.bucketPermission ? (
                    <Button size="sm" className="h-9" loading={busy === 'bucket'} onClick={() => run('bucket', () => post('/admin/storage/bucket', { bucket }).then(refresh), `Bucket ${bucket} is ready`)}>
                      Create it for me
                    </Button>
                  ) : (
                    <span className="self-center text-xs text-muted">Create it in the R2 dashboard (the token lacks R2 permission), then enter its name here.</span>
                  )}
                </div>
              </SetupStep>
              <SetupStep n={3} title="Create an R2 API token and paste its S3 keys" done={s?.configured}>
                Permission: <b className="font-medium text-fg">Object Read &amp; Write</b>, scoped to that bucket.{' '}
                <a href={`${dash}/api-tokens`} target="_blank" rel="noreferrer" className={link}>
                  Open R2 API tokens <ExternalLink className="h-3 w-3" />
                </a>
                <form
                  className="mt-3 grid gap-2.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(
                      'connect',
                      () =>
                        post('/admin/storage/r2', { bucket, accessKeyId: keyId, secretAccessKey: secret }).then(() => {
                          setSecret('');
                          refresh();
                        }),
                      'Attachments are on',
                    );
                  }}
                >
                  <Input value={keyId} onChange={(e) => setKeyId(e.target.value)} placeholder="Access Key ID" className="font-mono text-xs" required />
                  <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Secret Access Key" required />
                  <div>
                    <Button type="submit" variant="primary" loading={busy === 'connect'}>
                      Check and turn on
                    </Button>
                  </div>
                </form>
              </SetupStep>
            </ol>}
            <p className="text-xs text-faint text-pretty">The keys are stored encrypted in D1/TrueNAS DB, so redeploys never undo this. Mail that arrived in text-only mode stays text-only.</p>
          </div>
        )}
      </Card>
    </section>
  );
}

function SetupStep({ n, title, done, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold', done ? 'bg-success-soft text-success' : 'bg-primary text-primary-fg')}>{done ? <Check className="h-3.5 w-3.5" /> : n}</span>
      <div className="min-w-0 flex-1 pt-0.5">
        <div className={cn('text-[13px]', done ? 'text-muted' : 'font-semibold')}>{title}</div>
        <div className="mt-0.5 text-[12.5px] text-muted text-pretty">{children}</div>
      </div>
    </li>
  );
}
