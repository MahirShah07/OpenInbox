import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ImageUp, Info, KeyRound, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { del, get, patch, post, errorText } from '../../lib/api';
import { timeAgo } from '../../lib/format';
import { useAction, useInvalidate } from '../../lib/hooks';
import type { DomainInfo, MailboxAdmin } from '../../lib/types';
import { ImageCropperModal } from '../../components/ImageCropperModal';
import { Button, IconButton } from '../../components/ui/button';
import { AddressInput, CustomSelect, Field, Input, SegmentedControl } from '../../components/ui/form';
import { Alert, Card, CardHeader, CopyButton, EmptyState, PageHeader, PageSpinner } from '../../components/ui/misc';
import { Dialog } from '../../components/ui/overlay';

interface ApiKeyRow {
  id: number;
  name: string;
  fromAddress: string;
  fromName: string;
  logoUrl?: string;
  tokenPrefix: string;
  createdAt: number;
  lastUsedAt: number | null;
}

interface CreatedToken extends ApiKeyRow {
  token: string;
}

export function ApiKeysPage() {
  const keys = useQuery({ queryKey: ['admin', 'api-keys'], queryFn: () => get<ApiKeyRow[]>('/admin/api-keys') });
  const mailboxes = useQuery({ queryKey: ['admin', 'mailboxes'], queryFn: () => get<MailboxAdmin[]>('/admin/mailboxes') });
  const domains = useQuery({ queryKey: ['admin', 'domains'], queryFn: () => get<DomainInfo[]>('/admin/domains') });
  const invalidate = useInvalidate();
  const { run } = useAction();

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ApiKeyRow | null>(null);
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [colWidths, setColWidths] = useState<number[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('oi.apikeys.cols') || 'null');
      if (Array.isArray(saved) && saved.length === 4) return saved;
    } catch {
      // ignore
    }
    return [220, 240, 140, 110];
  });

  const startResize = (idx: number, e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = colWidths[idx];
    const onMove = (ev: MouseEvent) => {
      const next = [...colWidths];
      next[idx] = Math.max(90, Math.min(480, startW + (ev.clientX - startX)));
      setColWidths(next);
      localStorage.setItem('oi.apikeys.cols', JSON.stringify(next));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
    };
    document.body.style.cursor = 'col-resize';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  const gridTemplate = `${colWidths[0]}px ${colWidths[1]}px ${colWidths[2]}px ${colWidths[3]}px minmax(108px, 1fr)`;

  if (keys.isLoading) return <PageSpinner />;
  const list = keys.data ?? [];
  const existingAddrs = (mailboxes.data ?? []).flatMap((m) => [
    { value: m.address, label: `${m.address}${m.displayName ? ` (${m.displayName})` : ''}` },
    ...m.aliases.map((a) => ({ value: a.address, label: `${a.address} (alias of ${m.address})` })),
  ]);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="API & SMTP"
        description="Create API key tokens and OpenInbox SMTP credentials for existing emails or new send-only addresses."
        actions={
          <div className="flex items-center gap-2">
            <Button icon={<Info className="h-[15px] w-[15px]" />} onClick={() => setInfoOpen(true)}>
              Info
            </Button>
            <Button variant="primary" icon={<Plus className="h-[15px] w-[15px]" />} onClick={() => setCreating(true)}>
              Create API / SMTP key
            </Button>
          </div>
        }
      />

      {created && (
        <Alert tone="success">
          <div className="space-y-3">
            <div className="font-semibold">API / SMTP key ready for {created.fromAddress} — copy your credentials now (shown only once):</div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5 rounded-lg border border-border bg-surface p-3 text-xs">
                <div className="font-semibold text-fg">SMTP Configuration</div>
                <div>Host: <code className="text-fg">backend.{location.host}</code> · Port: <code className="text-fg">31078</code> (STARTTLS / Plain)</div>
                <div>Username: <code className="text-fg">{created.fromAddress}</code></div>
                <div className="flex items-center gap-2">
                  <span>Password:</span>
                  <code className="min-w-0 flex-1 break-all font-mono text-fg">{created.token}</code>
                  <CopyButton text={created.token} />
                </div>
              </div>
              <div className="space-y-1.5 rounded-lg border border-border bg-surface p-3 text-xs">
                <div className="font-semibold text-fg">HTTP Send API</div>
                <div className="font-mono break-all text-muted">POST {location.origin}/api/v1/send</div>
                <div>Header: <code className="text-fg">Authorization: Bearer {created.token}</code></div>
                <div className="font-mono text-[11px] text-muted break-all">{`{"to":"user@example.com","subject":"Hello","text":"Message"}`}</div>
              </div>
            </div>
          </div>
        </Alert>
      )}

      {list.length === 0 ? (
        <Card>
          <EmptyState
            icon={<KeyRound />}
            title="No API / SMTP keys yet"
            action={
              <Button variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setCreating(true)}>
                Create API / SMTP key
              </Button>
            }
          >
            Create a key for an existing inbox or a new send-only email (like noreply-app@domain) to send via HTTP API or SMTP.
          </EmptyState>
        </Card>
      ) : (
        <Card className="overflow-x-auto">
          <div style={{ gridTemplateColumns: gridTemplate }} className="hidden items-center gap-4 border-b border-border bg-surface-2 px-5 h-[38px] text-xs font-medium text-faint md:grid">
            {(['Name & Logo', 'Sender email', 'Token', 'Last used'] as const).map((label, idx) => (
              <div key={label} className="relative flex items-center pr-2 select-none">
                <span className="truncate">{label}</span>
                <span
                  onMouseDown={(e) => startResize(idx, e)}
                  title="Drag to resize column"
                  className="absolute top-0 right-0 bottom-0 w-2 cursor-col-resize hover:bg-primary/40"
                />
              </div>
            ))}
            <span />
          </div>
          {list.map((k) => (
            <div key={k.id} style={{ gridTemplateColumns: gridTemplate }} className="grid grid-cols-[minmax(0,1fr)_108px] items-center gap-4 border-b border-border px-5 py-3 text-[13px] last:border-b-0 max-md:!grid-cols-[minmax(0,1fr)_108px]">
              <div className="flex min-w-0 items-center gap-3">
                {k.logoUrl ? (
                  <img src={k.logoUrl} alt="" className="h-9 w-9 shrink-0 rounded-lg border border-border bg-white object-cover" />
                ) : (
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-surface-2 text-muted">
                    <KeyRound className="h-4 w-4" />
                  </span>
                )}
                <div className="min-w-0">
                  <div className="truncate font-semibold text-fg">{k.name}</div>
                  <div className="truncate text-xs text-muted md:hidden">{k.fromAddress}</div>
                </div>
              </div>
              <div className="hidden truncate text-muted md:block">
                {k.fromName ? `${k.fromName} <${k.fromAddress}>` : k.fromAddress}
              </div>
              <div className="hidden font-mono text-xs text-faint md:block">{k.tokenPrefix}…</div>
              <div className="hidden text-xs text-faint md:block">{k.lastUsedAt ? timeAgo(k.lastUsedAt) : 'Never'}</div>
              <div className="flex items-center justify-end gap-1">
                <IconButton
                  label="Regenerate key"
                  icon={<RefreshCw />}
                  className="h-8 w-8 text-muted hover:text-fg [&>svg]:h-3.5 [&>svg]:w-3.5"
                  onClick={() =>
                    run(
                      'regen',
                      () =>
                        post<CreatedToken>(`/admin/api-keys/${k.id}/regenerate`).then((res) => {
                          setCreated(res);
                          invalidate(['admin', 'api-keys']);
                        }),
                      'New API key generated',
                    )
                  }
                />
                <IconButton
                  label="Edit key"
                  icon={<Pencil />}
                  className="h-8 w-8 text-muted hover:text-fg [&>svg]:h-3.5 [&>svg]:w-3.5"
                  onClick={() => setEditing(k)}
                />
                <IconButton
                  label="Revoke key"
                  icon={<Trash2 />}
                  className="h-8 w-8 text-danger hover:bg-danger-soft [&>svg]:h-3.5 [&>svg]:w-3.5"
                  onClick={() => run('revoke', () => del(`/admin/api-keys/${k.id}`).then(() => invalidate(['admin', 'api-keys'])), 'Key revoked')}
                />
              </div>
            </div>
          ))}
        </Card>
      )}

      {creating && (
        <CreateApiKeyDialog
          existingAddrs={existingAddrs}
          domains={domains.data ?? []}
          onClose={() => setCreating(false)}
          onCreated={(tok) => {
            setCreated(tok);
            setCreating(false);
            invalidate(['admin', 'api-keys']);
          }}
        />
      )}

      {editing && (
        <EditApiKeyDialog
          item={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            invalidate(['admin', 'api-keys']);
          }}
        />
      )}

      {infoOpen && (
        <Dialog
          open
          onClose={() => setInfoOpen(false)}
          title="API & SMTP Setup Instructions"
          description="How to send email from apps and scripts using OpenInbox."
          footer={
            <Button variant="primary" onClick={() => setInfoOpen(false)}>
              Done
            </Button>
          }
        >
          <div className="space-y-4 text-[13px]">
            <div className="space-y-1.5 rounded-lg border border-border bg-surface-2 p-3.5">
              <div className="font-semibold text-fg">1. Create a key</div>
              <p className="text-xs text-muted">Click <b>Create API / SMTP key</b>, pick an existing email or create a new send-only address (e.g. <code>noreply-app@domain</code>), and copy the generated <code>oi_tok_...</code> token.</p>
            </div>
            <div className="space-y-1.5 rounded-lg border border-border bg-surface-2 p-3.5">
              <div className="font-semibold text-fg">2. Connect via SMTP (TrueNAS, Gitea, Nextcloud, etc.)</div>
              <div className="text-xs text-muted">Host: <code className="text-fg">backend.{location.host}</code> · Port: <code className="text-fg">31078</code> (STARTTLS / Plain)</div>
              <div className="text-xs text-muted">Username: <code className="text-fg">&lt;your-sender-email&gt;</code></div>
              <div className="text-xs text-muted">Password: <code className="text-fg">&lt;your-generated-token&gt;</code></div>
            </div>
            <div className="space-y-1.5 rounded-lg border border-border bg-surface-2 p-3.5">
              <div className="font-semibold text-fg">3. Or send via HTTP API (Works anywhere)</div>
              <div className="font-mono text-xs text-muted break-all">POST {location.origin}/api/v1/send</div>
              <div className="text-xs text-muted">Header: <code className="text-fg">Authorization: Bearer &lt;your-generated-token&gt;</code></div>
              <div className="font-mono text-[11px] text-muted break-all">{`{"to":"user@example.com","subject":"Hello","text":"Message body"}`}</div>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function LogoUploadPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-center gap-2.5">
      {value && <img src={value} alt="" className="h-9 w-9 shrink-0 rounded-lg border border-border object-cover" />}
      <Input value={value.startsWith('data:') ? 'Cropped logo ready' : value} onChange={(e) => onChange(e.target.value)} placeholder="https://... or upload logo" />
      <Button type="button" size="sm" icon={<ImageUp className="h-3.5 w-3.5" />} onClick={() => setOpen(true)}>
        Upload
      </Button>
      <ImageCropperModal
        open={open}
        title="Crop sender logo"
        shape="rounded"
        initialUrl={value}
        onClose={() => setOpen(false)}
        onSave={(dataUrl) => {
          onChange(dataUrl);
          setOpen(false);
        }}
      />
    </div>
  );
}

function CreateApiKeyDialog({
  existingAddrs,
  domains,
  onClose,
  onCreated,
}: {
  existingAddrs: { value: string; label: string }[];
  domains: DomainInfo[];
  onClose: () => void;
  onCreated: (t: CreatedToken) => void;
}) {
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'existing' | 'new'>(existingAddrs.length ? 'existing' : 'new');
  const [address, setAddress] = useState(existingAddrs[0]?.value ?? '');
  const [localPart, setLocalPart] = useState('');
  const [domainId, setDomainId] = useState(domains[0]?.id ?? 0);
  const [fromName, setFromName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await post<CreatedToken>('/admin/api-keys', {
        name,
        mode,
        ...(mode === 'existing' ? { address } : { localPart, domainId }),
        fromName,
        logoUrl,
      });
      onCreated(res);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Create API / SMTP key"
      description="Create a sending token for an existing email or a new send-only email."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            type="submit"
            form="create-api-key"
            loading={busy}
            disabled={!name.trim() || (mode === 'existing' ? !address : !localPart.trim() || !domainId)}
          >
            Create key
          </Button>
        </>
      }
    >
      <form id="create-api-key" onSubmit={submit} className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Key name" hint="Where this key will be used (e.g. Gitea, Nextcloud, TrueNAS).">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="TrueNAS SMTP" required autoFocus />
        </Field>
        <Field label="Sender email">
          <div className="mb-2.5 flex">
            <SegmentedControl
              value={mode}
              onChange={(v) => setMode(v as 'existing' | 'new')}
              options={[
                { value: 'existing', label: 'Already added email' },
                { value: 'new', label: 'New send-only email' },
              ]}
            />
          </div>
          {mode === 'existing' ? (
            existingAddrs.length ? (
              <CustomSelect value={address} onChange={setAddress} options={existingAddrs} />
            ) : (
              <Alert tone="neutral">No existing inboxes yet — switch to "New send-only email".</Alert>
            )
          ) : (
            <AddressInput local={localPart} onLocal={setLocalPart} domainId={domainId} onDomain={setDomainId} domains={domains} placeholder="noreply-app" />
          )}
        </Field>
        <Field label="Display name (optional)">
          <Input value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder="Reekhav TrueNAS" />
        </Field>
        <Field label="Logo (optional)">
          <LogoUploadPicker value={logoUrl} onChange={setLogoUrl} />
        </Field>
      </form>
    </Dialog>
  );
}

function EditApiKeyDialog({ item, onClose, onSaved }: { item: ApiKeyRow; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(item.name);
  const [fromAddress, setFromAddress] = useState(item.fromAddress);
  const [fromName, setFromName] = useState(item.fromName);
  const [logoUrl, setLogoUrl] = useState(item.logoUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await patch(`/admin/api-keys/${item.id}`, { name, fromAddress, fromName, logoUrl });
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Edit API / SMTP key"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="edit-api-key" loading={busy} disabled={!name.trim() || !fromAddress.trim()}>
            Save changes
          </Button>
        </>
      }
    >
      <form id="edit-api-key" onSubmit={submit} className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Key name">
          <Input value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        </Field>
        <Field label="Sender email">
          <Input type="email" value={fromAddress} onChange={(e) => setFromAddress(e.target.value)} required />
        </Field>
        <Field label="Display name">
          <Input value={fromName} onChange={(e) => setFromName(e.target.value)} />
        </Field>
        <Field label="Logo">
          <LogoUploadPicker value={logoUrl} onChange={setLogoUrl} />
        </Field>
      </form>
    </Dialog>
  );
}
