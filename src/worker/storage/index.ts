// One storage interface, two modes. Text-only (default): raw .eml up to 950 KB in D1. Attachments
// mode (opt-in): everything in R2 through its S3 API, with credentials stored encrypted in D1, so
// the setup survives redeploys (an R2 binding would be reset to wrangler.jsonc on every deploy).
import type { Env } from '../env';
import type { AppSettings } from '../db/settings';
import { decryptJson } from '../lib/crypto';
import { D1BlobStore } from './d1';
import { NextcloudBlobStore, type NextcloudStorageConfig } from './nextcloud';
import { R2S3Store, type R2Config } from './r2';
import { TrueNasBlobStore, type TrueNasDbConfig } from './truenas';

export interface BlobStore {
  readonly kind: 'd1' | 'r2';
  readonly maxBytes: number;
  put(key: string, data: Uint8Array, contentType?: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  getRange(key: string, offset: number, length: number): Promise<Uint8Array | null>;
  delete(keys: string[]): Promise<void>;
}

const r2Cache = new Map<string, R2S3Store>();
const truenasCache = new Map<string, TrueNasBlobStore>();
const nextcloudCache = new Map<string, NextcloudBlobStore>();

export async function nextcloudStore(env: Env, settings: AppSettings): Promise<NextcloudBlobStore | null> {
  if (!settings.nextcloudEnc) return null;
  let store = nextcloudCache.get(settings.nextcloudEnc);
  if (!store) {
    store = new NextcloudBlobStore(await decryptJson<NextcloudStorageConfig>(env, settings.nextcloudEnc));
    nextcloudCache.set(settings.nextcloudEnc, store);
  }
  return store;
}

export async function r2Store(env: Env, settings: AppSettings): Promise<R2S3Store | null> {
  if (!settings.r2Enc) return null;
  let store = r2Cache.get(settings.r2Enc);
  if (!store) {
    store = new R2S3Store(await decryptJson<R2Config>(env, settings.r2Enc));
    r2Cache.set(settings.r2Enc, store);
  }
  return store;
}

export async function truenasStore(env: Env, settings: AppSettings): Promise<TrueNasBlobStore | null> {
  if (!settings.truenasDbEnc) return null;
  let store = truenasCache.get(settings.truenasDbEnc);
  if (!store) {
    store = new TrueNasBlobStore(await decryptJson<TrueNasDbConfig>(env, settings.truenasDbEnc));
    truenasCache.set(settings.truenasDbEnc, store);
  }
  return store;
}

// The store new data is written to.
export async function activeStore(env: Env, settings: AppSettings): Promise<BlobStore> {
  if (settings.storageMode === 'nextcloud') {
    const nc = await nextcloudStore(env, settings);
    if (nc) return nc;
  }
  if (settings.storageMode === 'truenas') {
    const tn = await truenasStore(env, settings);
    if (tn) return tn;
  }
  if (settings.storageMode === 'r2') {
    const r2 = await r2Store(env, settings);
    if (r2) return r2;
  }
  return new D1BlobStore(env.DB);
}

// The store an existing object lives in (messages remember where their raw .eml went).
export async function storeFor(env: Env, settings: AppSettings, kind: 'd1' | 'r2'): Promise<BlobStore | null> {
  if (kind === 'r2') {
    if (settings.storageMode === 'nextcloud') return (await nextcloudStore(env, settings)) ?? (await truenasStore(env, settings)) ?? r2Store(env, settings);
    if (settings.storageMode === 'truenas') return (await truenasStore(env, settings)) ?? (await nextcloudStore(env, settings)) ?? r2Store(env, settings);
    return (await r2Store(env, settings)) ?? (await nextcloudStore(env, settings)) ?? truenasStore(env, settings);
  }
  return new D1BlobStore(env.DB);
}

export { D1BlobStore, NextcloudBlobStore, R2S3Store, TrueNasBlobStore };
export type { NextcloudStorageConfig, R2Config, TrueNasDbConfig };
