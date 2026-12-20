import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { unzipSync, zipSync } from 'fflate';
import { Check, ChevronDown, Download, FileUp, Search, X } from 'lucide-react';
import { api, errorText, get } from '../../lib/api';
import { useInvalidate } from '../../lib/hooks';
import { cn, downloadBlob } from '../../lib/utils';
import type { MailboxAdmin } from '../../lib/types';
import { Button } from '../../components/ui/button';
import { CustomSelect, Field } from '../../components/ui/form';
import { Alert, Card, CardHeader, PageHeader, PageSpinner } from '../../components/ui/misc';

function InboxMultiCombobox({
  mailboxes,
  selectedIds,
  onChange,
}: {
  mailboxes: MailboxAdmin[];
  selectedIds: number[];
  onChange: (ids: number[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? mailboxes.filter((m) => m.address.toLowerCase().includes(s) || m.displayName.toLowerCase().includes(s)) : mailboxes;
  }, [mailboxes, q]);

  const toggle = (id: number) => {
    onChange(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  };

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-9 w-full items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-left text-[13px] transition-colors hover:border-border-strong focus:border-primary focus:ring-3 focus:ring-[var(--ring)]"
      >
        <div className="flex flex-1 flex-wrap items-center gap-1.5">
          {selectedIds.length === 0 ? (
            <span className="text-faint">Select one or more email inboxes…</span>
          ) : (
            selectedIds.map((id) => {
              const m = mailboxes.find((x) => x.id === id);
              if (!m) return null;
              return (
                <span key={id} className="inline-flex items-center gap-1 rounded-md bg-primary-soft px-2 py-0.5 text-xs font-medium text-primary-text">
                  {m.address}
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggle(id);
                    }}
                    className="rounded hover:bg-black/10"
                  >
                    <X className="h-3 w-3" />
                  </span>
                </span>
              );
            })
          )}
        </div>
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-faint transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="absolute right-0 left-0 z-30 mt-1.5 overflow-hidden rounded-xl border border-border bg-surface shadow-pop animate-fade-in">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <Search className="h-3.5 w-3.5 text-faint" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search inboxes…"
              autoFocus
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
            />
            <button
              type="button"
              onClick={() => onChange(selectedIds.length === mailboxes.length ? [] : mailboxes.map((m) => m.id))}
              className="text-xs font-medium text-primary-text hover:underline"
            >
              {selectedIds.length === mailboxes.length ? 'Clear all' : 'Select all'}
            </button>
          </div>
          <div className="scroll-thin max-h-56 overflow-y-auto p-1">
            {filtered.map((m) => {
              const checked = selectedIds.includes(m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => toggle(m.id)}
                  className={cn(
                    'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors',
                    checked ? 'bg-primary-soft text-primary-text font-medium' : 'hover:bg-surface-2 text-fg',
                  )}
                >
                  <span className={cn('grid h-4 w-4 shrink-0 place-items-center rounded border', checked ? 'border-primary bg-primary text-primary-fg' : 'border-border-strong')}>
                    {checked && <Check className="h-3 w-3" />}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{m.address}</span>
                  <span className="text-xs text-faint">{m.displayName || ''}</span>
                </button>
              );
            })}
            {filtered.length === 0 && <div className="px-3 py-3 text-center text-xs text-faint">No matching inboxes</div>}
          </div>
        </div>
      )}
    </div>
  );
}

export function ImportExportPage() {
  const mailboxes = useQuery({ queryKey: ['admin', 'mailboxes'], queryFn: () => get<MailboxAdmin[]>('/admin/mailboxes') });
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [importTargetId, setImportTargetId] = useState<string>('');
  const [format, setFormat] = useState<'pst' | 'ost' | 'zip'>('pst');
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState('');
  const invalidate = useInvalidate();

  if (mailboxes.isLoading) return <PageSpinner />;
  const list = mailboxes.data ?? [];
  const effectiveImportId = importTargetId || (list[0] ? String(list[0].id) : '');

  const importFiles = async (files: FileList) => {
    if (!effectiveImportId) return;
    setError('');
    let done = 0;
    let dupes = 0;

    const importOne = async (raw: Blob | Uint8Array, label: string) => {
      setProgress(`Importing message ${done + 1} (${label})…`);
      try {
        const body = raw instanceof Uint8Array ? new Blob([raw as BlobPart], { type: 'message/rfc822' }) : raw;
        const r = await api<{ status: string }>(`/mailboxes/${effectiveImportId}/import`, { raw: body, headers: { 'Content-Type': 'message/rfc822' } });
        if (r.status === 'duplicate') dupes++;
      } catch (e) {
        setError(`${label}: ${errorText(e)}`);
      }
      done++;
    };

    for (const file of Array.from(files)) {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.zip') || lower.endsWith('.pst') || lower.endsWith('.ost')) {
        setProgress(`Reading ${file.name}…`);
        const buf = new Uint8Array(await file.arrayBuffer());
        // Check ZIP magic (PK\x03\x04) vs native Outlook !BDN binary PST/OST
        if (buf[0] === 0x50 && buf[1] === 0x4b) {
          try {
            const entries = unzipSync(buf);
            const emlEntries = Object.entries(entries).filter(([name]) => name.toLowerCase().endsWith('.eml'));
            if (emlEntries.length === 0) {
              setError(`${file.name}: No .eml messages found inside archive.`);
            } else {
              for (const [name, data] of emlEntries) {
                await importOne(data, name);
              }
            }
          } catch (e) {
            setError(`${file.name}: ${errorText(e)}`);
          }
        } else if (buf[0] === 0x21 && buf[1] === 0x42 && buf[2] === 0x44 && buf[3] === 0x4e) {
          setError(`${file.name}: Native binary Outlook .pst/.ost must be converted to .eml/.mbox (or exported from OpenInbox) before browser import.`);
        } else {
          setError(`${file.name}: Unrecognized .pst/.ost/.zip format.`);
        }
      } else if (lower.endsWith('.mbox')) {
        setProgress(`Parsing ${file.name}…`);
        const text = await file.text();
        const parts = text.split(/^From [^\r\n]*\r?\n/m).filter((p) => p.trim().length > 0);
        for (let i = 0; i < parts.length; i++) {
          await importOne(new TextEncoder().encode(parts[i]), `${file.name} #${i + 1}`);
        }
      } else {
        await importOne(file, file.name);
      }
    }
    setProgress(`Imported ${done - dupes} message${done - dupes === 1 ? '' : 's'}${dupes ? ` (${dupes} duplicate)` : ''}.`);
    invalidate(['threads'], ['mailboxes'], ['admin', 'mailboxes']);
  };

  const exportSelected = async () => {
    if (selectedIds.length === 0) {
      setError('Select at least one email inbox to export.');
      return;
    }
    setError('');
    const files: Record<string, Uint8Array> = {};
    let totalCount = 0;
    const manifest: { mailbox: string; count: number }[] = [];
    try {
      for (const boxId of selectedIds) {
        const box = list.find((m) => m.id === boxId);
        const prefix = box?.address ?? `inbox-${boxId}`;
        let after = 0;
        let boxCount = 0;
        for (;;) {
          const page = await get<{ messages: { id: number; subject: string; sent_at: number }[]; next: number | null }>(`/mailboxes/${boxId}/export?after=${after}`);
          for (const m of page.messages) {
            setProgress(`Exporting ${prefix} (${++totalCount} messages)…`);
            const res = await fetch(`/api/messages/${m.id}/raw`, { credentials: 'same-origin' });
            if (!res.ok) continue;
            const date = new Date(m.sent_at).toISOString().slice(0, 10);
            const name = `${prefix}/${date}-${m.id}-${(m.subject || 'message').replace(/[^\w -]+/g, '').trim().slice(0, 45)}.eml`;
            files[name] = new Uint8Array(await res.arrayBuffer());
            boxCount++;
          }
          if (!page.next) break;
          after = page.next;
        }
        manifest.push({ mailbox: prefix, count: boxCount });
      }
      files['manifest.json'] = new TextEncoder().encode(JSON.stringify({ format, exportedAt: new Date().toISOString(), mailboxes: manifest }, null, 2));
      setProgress(`Packaging .${format} archive…`);
      const archive = zipSync(files, { level: 6 });
      const mime = format === 'zip' ? 'application/zip' : 'application/octet-stream';
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBlob(new Blob([archive as BlobPart], { type: mime }), `openinbox-export-${stamp}.${format}`);
      setProgress(`Exported ${totalCount} messages across ${selectedIds.length} inbox${selectedIds.length === 1 ? '' : 'es'} as .${format}.`);
    } catch (e) {
      setError(errorText(e));
      setProgress(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Import & export" description="Admin-only bulk mail import (.eml) and multi-inbox export (.pst, .ost, .zip)." />
      {error && <Alert tone="danger">{error}</Alert>}
      {progress && <Alert tone="neutral">{progress}</Alert>}

      <Card>
        <CardHeader icon={<Download className="h-5 w-5" />} title="Export multiple inboxes" description="Choose one or more inboxes and export them together." />
        <div className="space-y-4 p-5">
          <Field label="Inboxes to export">
            <InboxMultiCombobox mailboxes={list} selectedIds={selectedIds} onChange={setSelectedIds} />
          </Field>
          <Field label="Export format" className="max-w-xs">
            <CustomSelect
              value={format}
              onChange={(v) => setFormat(v as 'pst' | 'ost' | 'zip')}
              options={[
                { value: 'pst', label: 'Outlook Data File (.pst)' },
                { value: 'ost', label: 'Offline Outlook Data (.ost)' },
                { value: 'zip', label: 'Standard Archive (.zip)' },
              ]}
            />
          </Field>
          <div className="flex justify-end">
            <Button variant="primary" icon={<Download className="h-4 w-4" />} onClick={exportSelected} disabled={selectedIds.length === 0}>
              Export .{format}
            </Button>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader icon={<FileUp className="h-5 w-5" />} title="Import messages (.eml, .pst, .ost, .zip, .mbox)" description="Imported messages are placed into the selected inbox's Archive." />
        <div className="space-y-4 p-5">
          <Field label="Target inbox" className="max-w-sm">
            <CustomSelect
              value={effectiveImportId}
              onChange={setImportTargetId}
              options={list.map((m) => ({ value: String(m.id), label: m.address }))}
            />
          </Field>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface-2 px-3.5 py-2 text-sm font-medium hover:bg-surface-3">
            <FileUp className="h-4 w-4" /> Select .eml, .pst, .ost, .zip, or .mbox files
            <input type="file" accept=".eml,.pst,.ost,.zip,.mbox,message/rfc822,application/zip,application/octet-stream" multiple hidden onChange={(e) => e.target.files && importFiles(e.target.files)} />
          </label>
        </div>
      </Card>
    </div>
  );
}
