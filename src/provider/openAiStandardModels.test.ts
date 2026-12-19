import {
  fetchOpenAiStandardModels,
  type OpenAiStandardModelListOptions,
} from './openAiStandardModels';

const SECRET_KEY = 'secret-model-list-key';

class ModelListXhrFixture {
  method = '';
  url = '';
  headers: Record<string, string> = {};
  timeout = 0;
  status = 0;
  responseText = '';
  sent = false;
  aborted = false;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  send(): void {
    this.sent = true;
  }

  abort(): void {
    if (this.aborted) return;
    this.aborted = true;
    this.onabort?.();
  }

  respond(status: number, body: unknown): void {
    this.status = status;
    this.responseText =
      typeof body === 'string' ? body : JSON.stringify(body);
    this.onload?.();
  }
}

const startRequest = (
  options: Partial<OpenAiStandardModelListOptions> = {},
) => {
  const xhr = new ModelListXhrFixture();
  const promise = fetchOpenAiStandardModels({
    baseUrl: 'https://api.example.com',
    apiKey: SECRET_KEY,
    xhrFactory: () => xhr as unknown as XMLHttpRequest,
    ...options,
  });
  return { xhr, promise };
};

describe('OpenAI standard model list provider', () => {
  it.each([
    'https://api.example.com',
    'https://api.example.com/v1',
    'https://api.example.com/v1/',
    'https://api.example.com///',
  ])(
    'requests the single standard /v1/models path from %s with Bearer auth',
    async (baseUrl) => {
      const { xhr, promise } = startRequest({ baseUrl });
      expect(xhr.method).toBe('GET');
      expect(xhr.url).toBe('https://api.example.com/v1/models');
      expect(xhr.headers.Authorization).toBe(`Bearer ${SECRET_KEY}`);
      expect(xhr.headers.Accept).toBe('application/json');
      expect(xhr.sent).toBe(true);

      xhr.respond(200, {
        data: [
          { id: 'model-first', owned_by: 'provider' },
          { id: 'model-second' },
          { id: 'model-first' },
          { id: '' },
          { id: '   ' },
          { id: 42 },
          null,
          { owned_by: 'missing-id' },
        ],
      });

      await expect(promise).resolves.toEqual({
        ok: true,
        models: ['model-first', 'model-second'],
      });
    },
  );

  it('omits Authorization when no usable API key is provided', async () => {
    const { xhr, promise } = startRequest({ apiKey: '   ' });
    expect(xhr.headers.Authorization).toBeUndefined();
    xhr.respond(200, { data: [] });
    await expect(promise).resolves.toEqual({ ok: true, models: [] });
  });

  it('treats an empty standard data array as an explicit empty list', async () => {
    const { xhr, promise } = startRequest();
    xhr.respond(200, { data: [] });
    await expect(promise).resolves.toEqual({ ok: true, models: [] });
  });

  it.each([401, 403, 500])(
    'reports HTTP %i separately without echoing the API key or response body',
    async (status) => {
      const { xhr, promise } = startRequest();
      xhr.respond(status, { error: `denied ${SECRET_KEY}` });
      const result = await promise;
      expect(result).toMatchObject({
        ok: false,
        code: 'HTTP_ERROR',
        status,
      });
      if (!result.ok) {
        expect(result.message).not.toContain(SECRET_KEY);
      }
    },
  );

  it('reports invalid JSON separately', async () => {
    const { xhr, promise } = startRequest();
    xhr.respond(200, '{not-json');
    const result = await promise;
    expect(result).toMatchObject({ ok: false, code: 'INVALID_JSON' });
    if (!result.ok) expect(result.message).not.toContain(SECRET_KEY);
  });

  it.each([
    {},
    { data: 'not-an-array' },
    { data: null },
    [],
    'null',
  ])('reports a non-standard response structure for %j', async (body) => {
    const { xhr, promise } = startRequest();
    xhr.respond(200, body);
    await expect(promise).resolves.toMatchObject({
      ok: false,
      code: 'INVALID_RESPONSE',
    });
  });

  it('reports network failures separately', async () => {
    const { xhr, promise } = startRequest();
    xhr.onerror?.();
    const result = await promise;
    expect(result).toMatchObject({ ok: false, code: 'NETWORK_ERROR' });
    if (!result.ok) expect(result.message).not.toContain(SECRET_KEY);
  });

  it('configures and reports request timeouts separately', async () => {
    const { xhr, promise } = startRequest({ requestTimeoutMs: 4321 });
    expect(xhr.timeout).toBe(4321);
    xhr.ontimeout?.();
    await expect(promise).resolves.toMatchObject({
      ok: false,
      code: 'PROVIDER_TIMEOUT',
    });
  });

  it('does not create a request for invalid base URLs or pre-aborted signals', async () => {
    const xhrFactory = jest.fn();
    const invalid = await fetchOpenAiStandardModels({
      baseUrl: 'https://api.example.com/custom',
      apiKey: SECRET_KEY,
      xhrFactory: xhrFactory as unknown as () => XMLHttpRequest,
    });
    expect(invalid).toMatchObject({ ok: false, code: 'INVALID_BASE_URL' });

    const controller = new AbortController();
    controller.abort();
    const aborted = await fetchOpenAiStandardModels({
      baseUrl: 'https://api.example.com',
      apiKey: SECRET_KEY,
      signal: controller.signal,
      xhrFactory: xhrFactory as unknown as () => XMLHttpRequest,
    });
    expect(aborted).toMatchObject({ ok: false, code: 'REQUEST_ABORTED' });
    expect(xhrFactory).not.toHaveBeenCalled();
  });

  it('aborts an in-flight request and reports cancellation', async () => {
    const controller = new AbortController();
    const { xhr, promise } = startRequest({ signal: controller.signal });
    controller.abort();
    expect(xhr.aborted).toBe(true);
    await expect(promise).resolves.toMatchObject({
      ok: false,
      code: 'REQUEST_ABORTED',
    });
  });
});
