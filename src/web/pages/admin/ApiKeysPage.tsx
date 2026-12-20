import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, KeyRound, Plus, Server, Trash2 } from 'lucide-react';
import { del, get, post, errorText } from '../../lib/api';
import { timeAgo } from '../../lib/format';
import { useAction, useInvalidate } from '../../lib/hooks';
import { copyText } from '../../lib/utils';
import type { DomainInfo, MailboxAdmin } from '../../lib/types';
import { Button, IconButton } from '../../components/ui/button';
import { AddressInput, CustomSelect, Field, Input, SegmentedControl } from '../../components/ui/form';
import { Alert, Card, CardHeader, CopyButton, EmptyState, PageHeader, PageSpinner } from '../../components/ui/misc';
import { Dialog } from '../../components/ui/overlay';

interface ApiKeyRow {
  id: number;
  name: string;
  fromAddress: string;
  fromName: string;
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
  const [created, setCreated] = useState<CreatedToken | null>(null);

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
          <Button variant="primary" icon={<Plus className="h-[15px] w-[15px]" />} onClick={() => setCreating(true)}>
            Create API / SMTP key
          </Button>
        }
      />

      <Card>
        <CardHeader icon={<Server />} title="OpenInbox SMTP & HTTP Send Endpoints" description="Use any generated token below as your Bearer API key or SMTP password." />
        <div className="grid gap-4 p-5 text-[13px] md:grid-cols-2">
          <div className="rounded-lg border border-border bg-surface-2 p-3.5 space-y-1.5">
            <div className="font-semibold text-fg">HTTP Send API (Works anywhere)</div>
            <div className="font-mono text-xs text-muted break-all">POST {location.origin}/api/v1/send</div>
            <div className="text-xs text-faint">Header: <code className="text-fg">Authorization: Bearer &lt;token&gt;</code></div>
            <div className="text-xs text-faint">Body: <code className="text-fg">{`{"to":"user@example.com","subject":"Hi","text":"Hello"}`}</code></div>
          </div>
          <div className="rounded-lg border border-border bg-surface-2 p-3.5 space-y-1.5">
            <div className="font-semibold text-fg">OpenInbox SMTP Server</div>
            <div className="text-xs text-muted">Host: <code className="text-fg">192.168.1.16</code> · Port: <code className="text-fg">31078</code> (STARTTLS / Plain)</div>
            <div className="text-xs text-faint">Username: <code className="text-fg">&lt;your-sender-email&gt;</code></div>
            <div className="text-xs text-faint">Password: <code className="text-fg">&lt;your-generated-token&gt;</code></div>
          </div>
        </div>
      </Card>

      {created && (
        <Alert tone="success">
          <div className="space-y-2">
            <div className="font-semibold">Token created for {created.fromAddress} — copy it now (shown only once):</div>
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 font-mono text-xs text-fg">
              <span className="min-w-0 flex-1 break-all">{created.token}</span>
              <CopyButton text={created.token} />
            </div>
            <div className="text-xs text-muted">
              SMTP Username: <b>{created.fromAddress}</b> · SMTP Password / HTTP Bearer: <b>{created.tokenPrefix}…</b>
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
        <Card className="overflow-hidden">
          <div className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,1.6fr)_130px_120px_44px] items-center gap-4 border-b border-border bg-surface-2 px-5 h-[38px] text-xs font-medium text-faint md:grid">
            <span>Name</span>
            <span>Sender email</span>
            <span>Token</span>
            <span>Last used</span>
            <span />
          </div>
          {list.map((k) => (
            <div key={k.id} className="grid grid-cols-[minmax(0,1fr)_44px] items-center gap-4 border-b border-border px-5 py-3 text-[13px] last:border-b-0 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.6fr)_130px_120px_44px]">
              <div className="min-w-0">
                <div className="truncate font-semibold text-fg">{k.name}</div>
                <div className="truncate text-xs text-muted md:hidden">{k.fromAddress}</div>
              </div>
              <div className="hidden truncate text-muted md:block">
                {k.fromName ? `${k.fromName} <${k.fromAddress}>` : k.fromAddress}
              </div>
              <div className="hidden font-mono text-xs text-faint md:block">{k.tokenPrefix}…</div>
              <div className="hidden text-xs text-faint md:block">{k.lastUsedAt ? timeAgo(k.lastUsedAt) : 'Never'}</div>
              <IconButton
                label="Revoke key"
                icon={<Trash2 />}
                className="h-8 w-8 text-danger hover:bg-danger-soft [&>svg]:h-4 [&>svg]:w-4"
                onClick={() => run('revoke', () => del(`/admin/api-keys/${k.id}`).then(() => invalidate(['admin', 'api-keys'])), 'Key revoked')}
              />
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
        <Field label="Key name" hint="Where this key will be used (e.g. Gitea, Nextcloud, App API).">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Gitea SMTP" required autoFocus />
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
          <Input value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder="Acme Notifications" />
        </Field>
      </form>
    </Dialog>
  );
}
