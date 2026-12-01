import { NativeModules } from 'react-native';

const DEFAULT_MAX_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 5_000;
const SUCCESS_TTL_MS = 15 * 60_000;
const FAILURE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 24;
const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

type CacheEntry = {
  readonly value: string | null;
  readonly expiresAt: number;
};

type NativeBrandIconRequest = {
  requestId: string;
  url: string;
  maxBytes: number;
  timeoutMs: number;
  responseMode: 'base64';
  allowRedirects: false;
  httpsOnly: true;
};

type NativeBrandIconFetch = (request: NativeBrandIconRequest) => Promise<unknown>;

class BrandIconCache {
  private readonly entries = new Map<string, CacheEntry>();

  get(url: string, now: number): string | null | undefined {
    const entry = this.entries.get(url);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.entries.delete(url);
      return undefined;
    }
    this.entries.delete(url);
    this.entries.set(url, entry);
    return entry.value;
  }

  set(url: string, value: string | null, expiresAt: number): void {
    this.entries.delete(url);
    this.entries.set(url, { value, expiresAt });
    while (this.entries.size > MAX_CACHE_ENTRIES) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  invalidate(url?: string): void {
    if (url) this.entries.delete(url);
    else this.entries.clear();
  }

  size(): number {
    return this.entries.size;
  }
}

export const pluginBrandIconCache = new BrandIconCache();

const safeHttpsUrl = (value: string): URL | null => {
  if (!value || value !== value.trim() || /[\s\\*]/u.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash) return null;
    return url;
  } catch {
    return null;
  }
};

const nativeBrandIconFetch = (): NativeBrandIconFetch | null => {
  const module = NativeModules.MiraWebFetcher as { fetch?: NativeBrandIconFetch } | undefined;
  return module && typeof module.fetch === 'function' ? module.fetch.bind(module) : null;
};

const parseNativeResponse = (value: unknown, expectedUrl: string, maxBytes: number): string | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const response = value as Record<string, unknown>;
  if (typeof response.status !== 'number' || response.status < 200 || response.status >= 300 ||
      typeof response.finalUrl !== 'string' || typeof response.contentType !== 'string' ||
      typeof response.bodyBase64 !== 'string' || response.redirectCount !== 0) return null;
  const finalUrl = safeHttpsUrl(response.finalUrl);
  if (!finalUrl || finalUrl.href !== expectedUrl) return null;
  const mime = response.contentType.split(';', 1)[0].trim().toLowerCase();
  if (!ALLOWED_MIME.has(mime)) return null;
  const body = response.bodyBase64;
  if (!body || !BASE64_PATTERN.test(body) || body.length > Math.ceil(maxBytes / 3) * 4 + 4) return null;
  return `data:${mime};base64,${body}`;
};

let nextRequestId = 0;
let iconFetchQueue: Promise<void> = Promise.resolve();

const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
  const pending = iconFetchQueue.then(operation, operation);
  iconFetchQueue = pending.then(() => undefined, () => undefined);
  return pending;
};

export interface PluginBrandIconLoadOptions {
  nativeFetch?: NativeBrandIconFetch;
  now?: () => number;
  timeoutMs?: number;
  maxBytes?: number;
  force?: boolean;
}

/**
 * Loads public presentation metadata through the existing native public-only
 * transport. The platform layer has no cookie/credential store, rejects private
 * addresses, bounds bytes/time and can reject redirects before a second request.
 * React Native Image receives only the resulting local data URI.
 */
export async function loadPluginBrandIcon(
  value: string,
  options: PluginBrandIconLoadOptions = {},
): Promise<string | null> {
  const parsed = safeHttpsUrl(value);
  if (!parsed) return null;
  const url = parsed.href;
  const now = options.now ?? Date.now;
  if (!options.force) {
    const cached = pluginBrandIconCache.get(url, now());
    if (cached !== undefined) return cached;
  }

  const nativeFetch = options.nativeFetch ?? nativeBrandIconFetch();
  if (!nativeFetch) return null;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  let valueForCache: string | null = null;
  try {
    const response = await enqueue(() => nativeFetch({
      requestId: `brand-icon-${Date.now()}-${++nextRequestId}`,
      url,
      maxBytes,
      timeoutMs,
      responseMode: 'base64',
      allowRedirects: false,
      httpsOnly: true,
    }));
    valueForCache = parseNativeResponse(response, url, maxBytes);
    return valueForCache;
  } catch {
    return null;
  } finally {
    pluginBrandIconCache.set(
      url,
      valueForCache,
      now() + (valueForCache ? SUCCESS_TTL_MS : FAILURE_TTL_MS),
    );
  }
}
