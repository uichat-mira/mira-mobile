import { loadPluginBrandIcon, pluginBrandIconCache } from './pluginBrandIcon';

type Request = {
  requestId: string;
  url: string;
  maxBytes: number;
  timeoutMs: number;
  responseMode: 'base64';
  allowRedirects: false;
  httpsOnly: true;
};

const valid = (request: Request, overrides: Record<string, unknown> = {}) => ({
  status: 200,
  finalUrl: request.url,
  contentType: 'image/png',
  bodyBase64: 'iVBORw0KGgo=',
  redirectCount: 0,
  ...overrides,
});

beforeEach(() => pluginBrandIconCache.invalidate());

test('uses the native public-only transport with HTTPS, redirect and byte constraints', async () => {
  const nativeFetch = jest.fn(async (request: Request) => valid(request));
  const result = await loadPluginBrandIcon('https://app.example/icon.png', { nativeFetch });
  expect(result).toBe('data:image/png;base64,iVBORw0KGgo=');
  expect(nativeFetch).toHaveBeenCalledWith(expect.objectContaining({
    requestId: expect.stringMatching(/^brand-icon-\d+-\d+$/u),
    url: 'https://app.example/icon.png',
    maxBytes: 256 * 1024,
    timeoutMs: 5_000,
    responseMode: 'base64',
    allowRedirects: false,
    httpsOnly: true,
  }));
  expect(Object.keys(nativeFetch.mock.calls[0][0])).not.toEqual(
    expect.arrayContaining(['headers', 'authorization', 'cookie', 'credentials']),
  );
});

test('rejects unsafe URLs before invoking native transport', async () => {
  const nativeFetch = jest.fn();
  for (const url of [
    'http://app.example/icon.png',
    'https://user:pass@app.example/icon.png',
    'https://app.example/icon.png#fragment',
    ' https://app.example/icon.png',
  ]) {
    await expect(loadPluginBrandIcon(url, { nativeFetch })).resolves.toBeNull();
  }
  expect(nativeFetch).not.toHaveBeenCalled();
});

test('rejects redirect reports, wrong MIME, malformed or oversized base64 and HTTP errors', async () => {
  const url = 'https://app.example/icon.png';
  const cases: Record<string, unknown>[] = [
    { finalUrl: 'https://other.example/icon.png' },
    { redirectCount: 1 },
    { contentType: 'image/svg+xml' },
    { bodyBase64: 'not base64!' },
    { bodyBase64: 'A'.repeat(100), contentType: 'image/png' },
    { status: 404 },
  ];
  for (const overrides of cases) {
    pluginBrandIconCache.invalidate();
    const nativeFetch = jest.fn(async (request: Request) => valid(request, overrides));
    await expect(loadPluginBrandIcon(url, { nativeFetch, maxBytes: 16 })).resolves.toBeNull();
  }
});

test('falls back safely when native transport rejects and negative-caches the result', async () => {
  const nativeFetch = jest.fn(async () => { throw { code: 'WEB_TIMEOUT' }; });
  await expect(loadPluginBrandIcon('https://app.example/icon.png', { nativeFetch })).resolves.toBeNull();
  await expect(loadPluginBrandIcon('https://app.example/icon.png', { nativeFetch })).resolves.toBeNull();
  expect(nativeFetch).toHaveBeenCalledTimes(1);
});

test('serializes multiple icon reads for the single-request native transport', async () => {
  const releases: Array<() => void> = [];
  let active = 0;
  let maxActive = 0;
  const nativeFetch = jest.fn((request: Request) => new Promise(resolve => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    releases.push(() => {
      active -= 1;
      resolve(valid(request));
    });
  }));
  const first = loadPluginBrandIcon('https://one.example/icon.png', { nativeFetch });
  const second = loadPluginBrandIcon('https://two.example/icon.png', { nativeFetch });
  await Promise.resolve();
  expect(nativeFetch).toHaveBeenCalledTimes(1);
  releases.shift()?.();
  await first;
  await Promise.resolve();
  expect(nativeFetch).toHaveBeenCalledTimes(2);
  releases.shift()?.();
  await second;
  expect(maxActive).toBe(1);
});

test('caches by icon URL and refreshes after TTL or URL change', async () => {
  let now = 1_000;
  const nativeFetch = jest.fn(async (request: Request) => valid(request));
  const load = (url: string) => loadPluginBrandIcon(url, { nativeFetch, now: () => now });
  const first = await load('https://one.example/icon.png');
  expect(await load('https://one.example/icon.png')).toBe(first);
  expect(nativeFetch).toHaveBeenCalledTimes(1);
  await load('https://two.example/icon.png');
  expect(nativeFetch).toHaveBeenCalledTimes(2);
  now += 16 * 60_000;
  await load('https://one.example/icon.png');
  expect(nativeFetch).toHaveBeenCalledTimes(3);
});

test('keeps the cache bounded', async () => {
  const nativeFetch = jest.fn(async (request: Request) => valid(request));
  for (let index = 0; index < 40; index += 1) {
    await loadPluginBrandIcon(`https://app-${index}.example/icon.png`, { nativeFetch });
  }
  expect(pluginBrandIconCache.size()).toBeLessThanOrEqual(24);
});
