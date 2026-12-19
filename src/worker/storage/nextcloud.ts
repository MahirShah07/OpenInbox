// Block/attachment storage backed by Nextcloud WebDAV (MKCOL, PUT, GET, Range, DELETE).
import type { BlobStore } from './index';

export interface NextcloudStorageConfig {
  webdavUrl: string; // e.g. https://nextcloud.reekhav.com/remote.php/dav/files/mahir/OpenInbox
  username: string;
  password: string;
}

export class NextcloudBlobStore implements BlobStore {
  readonly kind = 'r2' as const;
  readonly maxBytes = 25 * 1024 * 1024;

  constructor(private config: NextcloudStorageConfig) {}

  private authHeader(): string {
    const bytes = new TextEncoder().encode(`${this.config.username}:${this.config.password}`);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return `Basic ${btoa(bin)}`;
  }

  private baseUrl(): string {
    return this.config.webdavUrl.replace(/\/+$/, '');
  }

  private fileUrl(key: string): string {
    const safe = key.replace(/^\/+/, '').replace(/\//g, '_');
    return `${this.baseUrl()}/${encodeURIComponent(safe)}`;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return { Authorization: this.authHeader(), ...extra };
  }

  async selfTest(): Promise<void> {
    // Ensure base folder exists (201 Created or 405 Method Not Allowed if already exists).
    const mk = await fetch(this.baseUrl(), { method: 'MKCOL', headers: this.headers() });
    if (!mk.ok && mk.status !== 405 && mk.status !== 301 && mk.status !== 302) {
      throw new Error(`Nextcloud WebDAV MKCOL returned HTTP ${mk.status}`);
    }
    const pf = await fetch(this.baseUrl(), {
      method: 'PROPFIND',
      headers: this.headers({ Depth: '0' }),
    });
    if (!pf.ok && pf.status !== 207) {
      throw new Error(`Nextcloud WebDAV PROPFIND returned HTTP ${pf.status}`);
    }
  }

  async put(key: string, data: Uint8Array, contentType = 'application/octet-stream'): Promise<void> {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const res = await fetch(this.fileUrl(key), {
      method: 'PUT',
      headers: this.headers({ 'Content-Type': contentType }),
      body: copy,
    });
    if (!res.ok && res.status !== 201 && res.status !== 204) {
      throw new Error(`Nextcloud WebDAV put failed: HTTP ${res.status}`);
    }
  }

  async get(key: string): Promise<Uint8Array | null> {
    const res = await fetch(this.fileUrl(key), { headers: this.headers() });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Nextcloud WebDAV get failed: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async getRange(key: string, offset: number, length: number): Promise<Uint8Array | null> {
    const res = await fetch(this.fileUrl(key), {
      headers: this.headers({ Range: `bytes=${offset}-${offset + length - 1}` }),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Nextcloud WebDAV range failed: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async delete(keys: string[]): Promise<void> {
    if (!keys.length) return;
    await Promise.all(
      keys.map((k) => fetch(this.fileUrl(k), { method: 'DELETE', headers: this.headers() })),
    );
  }
}
