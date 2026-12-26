import { OpenAiStandardClient } from './openAiStandardClient';
import {
  FakeXhr,
  HangingXhr,
  collect,
  createClient,
  interleavedToolTranscript,
  request,
} from './openAiStandardClientTestSupport';

describe('OpenAiStandardClient transport', () => {
  it('rejects insecure URLs outside development builds', () => {
    if (__DEV__) return;
    expect(
      () =>
        new OpenAiStandardClient({
          baseUrl: 'http://provider.example.com',
          apiKey: 'secret',
          protocol: 'openai-chat-completions',
        }),
    ).toThrow('HTTPS');
  });


  it('preempts an active Responses request before a replacement request fails transcript validation', async () => {
    const firstXhr = new HangingXhr();
    const xhrFactory = jest.fn(
      () => firstXhr as unknown as XMLHttpRequest,
    );
    const client = new OpenAiStandardClient({
      baseUrl: 'https://provider.example.com',
      apiKey: 'secret',
      protocol: 'openai-responses',
      xhrFactory,
    });

    const firstStream = await client.streamMessages(request('first'));
    const firstPending = collect(firstStream);
    await Promise.resolve();

    await expect(
      client.streamMessages(
        request('invalid', {
          messages: interleavedToolTranscript('search'),
        }),
      ),
    ).rejects.toThrow(
      'Responses transcript has a function call without its tool output',
    );

    expect(firstXhr.aborted).toBe(true);
    await expect(firstPending).rejects.toMatchObject({
      code: 'REQUEST_ABORTED',
    });
    expect(xhrFactory).toHaveBeenCalledTimes(1);
  });

  it('reports explicit cancellation', async () => {
    const xhr = new HangingXhr();
    const client = createClient('openai-responses', xhr);

    const stream = await client.streamMessages(request('hello'));
    const pending = collect(stream);
    await Promise.resolve();

    client.cancelActiveRun();

    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_ABORTED' });
    expect(xhr.aborted).toBe(true);
  });

  it('reports timeout separately from cancellation', async () => {
    jest.useFakeTimers();
    try {
      const xhr = new HangingXhr();
      const client = new OpenAiStandardClient({
        baseUrl: 'https://provider.example.com',
        apiKey: 'secret',
        protocol: 'openai-chat-completions',
        requestTimeoutMs: 1000,
        xhrFactory: () => xhr as unknown as XMLHttpRequest,
      });

      const stream = await client.streamMessages(request('hello'));
      const timeoutExpectation = expect(collect(stream)).rejects.toMatchObject({
        code: 'PROVIDER_TIMEOUT',
      });
      await jest.advanceTimersByTimeAsync(1000);

      await timeoutExpectation;
    } finally {
      jest.useRealTimers();
    }
  });

  it('preserves HTTP status on Provider errors', async () => {
    const xhr = new FakeXhr('{"error":"bad key"}');
    xhr.status = 401;

    const stream = await createClient(
      'openai-chat-completions',
      xhr,
    ).streamMessages(request('hello'));

    await expect(collect(stream)).rejects.toMatchObject({
      code: 'PROVIDER_REQUEST_FAILED',
      status: 401,
    });
  });
});

describe('MOB-115 request ownership', () => {
  it('does not cancel a current request when a stale signal or iterator closes', async () => {
    const first = new HangingXhr();
    const second = new HangingXhr();
    const xhrs = [first, second];
    const client = new OpenAiStandardClient({
      baseUrl: 'https://provider.example.com', apiKey: 'secret',
      protocol: 'openai-responses',
      xhrFactory: () => xhrs.shift() as unknown as XMLHttpRequest,
    });
    const oldSignal = new AbortController();
    const old = await client.streamMessages(request('old'), oldSignal.signal);
    const oldIterator = old[Symbol.asyncIterator]();
    const oldRead = expect(oldIterator.next()).rejects.toMatchObject({ code: 'REQUEST_ABORTED' });
    const current = await client.streamMessages(request('current'));
    await oldRead;
    expect(first.aborted).toBe(true);
    oldSignal.abort();
    await oldIterator.return?.();
    expect(second.aborted).toBe(false);
    await expect(client.streamMessages(request('pre-cancelled'), oldSignal.signal))
      .rejects.toMatchObject({ code: 'REQUEST_ABORTED' });
    expect(second.aborted).toBe(false);
    await current[Symbol.asyncIterator]().return?.();
    expect(second.aborted).toBe(true);
  });

  it('reports an XHR setup failure rather than leaving a stream waiting', async () => {
    const client = new OpenAiStandardClient({
      baseUrl: 'https://provider.example.com', apiKey: 'secret',
      protocol: 'openai-chat-completions',
      xhrFactory: () => { throw new Error('fixture setup failed'); },
    });
    await expect(collect(await client.streamMessages(request('fixture'))))
      .rejects.toThrow('fixture setup failed');
  });
});

describe('Provider refusal evidence', () => {
  it.each([
    [0, 'NETWORK_ERROR', undefined],
    [422, 'PROVIDER_REQUEST_FAILED', 422],
    [413, 'PROVIDER_REQUEST_FAILED', 413],
  ] as const)('keeps only verified status for an XHR load with status %d', async (status, code, expected) => {
    const xhr = new FakeXhr('{"error":{"code":"UNKNOWN","message":"UNTRUSTED"}}');
    xhr.status = status;
    const client = createClient('openai-chat-completions', xhr);
    const stream = await client.streamMessages(request('fixture'));
    const result = await collect(stream).catch((error: unknown) => error);
    expect(result).toMatchObject({ code, status: expected, details: undefined });
    expect(String(result)).not.toContain('UNTRUSTED');
  });

  it('recovers a known HTTP response on error without propagating its message', async () => {
    const xhr = new HangingXhr();
    const client = createClient('openai-responses', xhr);
    const stream = await client.streamMessages(request('fixture'));
    xhr.status = 400;
    xhr.responseText = '{"error":{"code":"image_too_large","message":"UNTRUSTED"}}';
    xhr.onerror?.();
    const result = await collect(stream).catch((error: unknown) => error);
    expect(result).toMatchObject({ code: 'PROVIDER_REQUEST_FAILED', status: 400, details: 'image_too_large' });
    expect(String(result)).not.toContain('UNTRUSTED');
  });
});
