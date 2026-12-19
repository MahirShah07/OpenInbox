// Attachment storage backed by the TrueNAS Postgres database via the local TrueNAS storage API.
import type { BlobStore } from './index';

export interface TrueNasDbConfig {
  endpointUrl: string;
  apiKey: string;
}

export class TrueNasBlobStore implements BlobStore {
  readonly kind = 'r2' as const;
  readonly maxBytes = 25 * 1024 * 1024;

  constructor(private config: TrueNasDbConfig) {}

  private url(key: string): string {
    return `${this.config.endpointUrl.replace(/\/$/, '')}/blobs/${encodeURIComponent(key)}`;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.config.apiKey}`,
      ...extra,
    };
  }

  async selfTest(): Promise<void> {
    const res = await fetch(`${this.config.endpointUrl.replace(/\/$/, '')}/test`, {
      method: 'POST',
      headers: this.headers(),
    });
    if (!res.ok) throw new Error(`TrueNAS DB returned HTTP ${res.status}`);
  }

  async put(key: string, data: Uint8Array, contentType = 'application/octet-stream'): Promise<void> {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const res = await fetch(this.url(key), {
      method: 'PUT',
      headers: this.headers({ 'Content-Type': contentType }),
      body: copy,
    });
    if (!res.ok) throw new Error(`TrueNAS DB put failed: HTTP ${res.status}`);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const res = await fetch(this.url(key), { headers: this.headers() });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`TrueNAS DB get failed: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async getRange(key: string, offset: number, length: number): Promise<Uint8Array | null> {
    const res = await fetch(this.url(key), {
      headers: this.headers({ Range: `bytes=${offset}-${offset + length - 1}` }),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`TrueNAS DB range failed: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async delete(keys: string[]): Promise<void> {
    if (!keys.length) return;
    await Promise.all(
      keys.map((k) =>
        fetch(this.url(k), {
          method: 'DELETE',
          headers: this.headers(),
        }),
      ),
    );
  }
}
