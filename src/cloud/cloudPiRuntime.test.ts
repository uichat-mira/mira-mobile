import {
  SseFrameDecoder,
  type PostSseRequest,
  type PostSseSession,
} from '../api/postSse';
import { RemoteHostError } from '../api/remoteHttp';
import type { RuntimeEvent } from '../runtime/conversationRuntime';
import type {
  CloudPiSseEvent,
  CloudPiSseTransport,
  CloudPiRuntimeOptions,
} from './cloudPiRuntime';
import { CloudPiRuntime, parseCloudPiSseEvent } from './cloudPiRuntime';

const RUN_ID = 'r-20261210T124501-a1b2c3';
const TOKEN = 'mcs_v1.session-id.session-secret';
const NOW = Date.parse('2026-12-10T12:45:00Z');

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const envelope = (data: unknown, status = 200) =>
  jsonResponse(status, { ok: true, data });

const sessionStore = {
  load: jest.fn(async () => ({
    schemaVersion: 1 as const,
    sessionToken: TOKEN,
    account: { id: 'account-a', username: 'alice' },
    expiresAt: '2099-01-01T00:00:00.000Z',
    savedAt: '2026-12-10T00:00:00.000Z',
  })),
};

const sseFrom = (
  events: CloudPiSseEvent[],
  failure?: unknown,
): PostSseSession<CloudPiSseEvent> => ({
  abort: jest.fn(),
  events: (async function* () {
    for (const event of events) yield event;
    if (failure) throw failure;
  })(),
});

const createOpenSse = (sessions: PostSseSession<CloudPiSseEvent>[]) => {
  const calls: PostSseRequest<CloudPiSseEvent>[] = [];
  const openSse: CloudPiSseTransport = <T,>(request: PostSseRequest<T>) => {
    calls.push(request as PostSseRequest<CloudPiSseEvent>);
    const session = sessions.shift();
    if (!session) throw new Error('unexpected SSE open');
    return session as PostSseSession<T>;
  };
  return { openSse, calls };
};

const createRuntime = (
  options: Partial<CloudPiRuntimeOptions> = {},
): CloudPiRuntime =>
  new CloudPiRuntime({
    baseUrl: 'https://cloud-pi.test/agent-control',
    sessionStore,
    now: () => NOW,
    invalidateSession: jest.fn(),
    delay: jest.fn(async () => undefined),
    ...options,
  });

const collect = async (
  stream: AsyncIterable<RuntimeEvent>,
): Promise<RuntimeEvent[]> => {
  const events: RuntimeEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
};

const createResponse = (
  body: Record<string, unknown> = {},
  status = 202,
) => envelope({ runId: RUN_ID, status: 'running', ...body }, status);

describe('parseCloudPiSseEvent', () => {
  it('uses the SSE event field and ignores heartbeats and future event types', () => {
    const decoder = new SseFrameDecoder(parseCloudPiSseEvent);

    expect(
      decoder.feed(
        'id: 1\nevent: meta\ndata: {"v":1,"runId":"' +
          RUN_ID +
          '"}\n\n' +
          'id: 2\nevent: delta\ndata: {"seq":2,"text":"你"}\n\n' +
          ': ping\n\n' +
          'id: 3\nevent: done\ndata: {"seq":3,"finishReason":"stop"}\n\n',
      ),
    ).toEqual([
      { type: 'meta', seq: 1 },
      { type: 'delta', seq: 2, text: '你' },
      { type: 'done', seq: 3, finishReason: 'stop' },
    ]);
    expect(
      parseCloudPiSseEvent(
        { seq: 4, code: 'RATE_LIMITED', retryAfterMs: 1000 },
        { event: 'error', id: '4' },
      ),
    ).toMatchObject({ type: 'error', seq: 4, code: 'RATE_LIMITED' });
    expect(
      parseCloudPiSseEvent({ seq: 5, unknown: true }, { event: 'future', id: '5' }),
    ).toEqual({ type: 'unknown', seq: 5 });
  });

  it('rejects an event without a usable sequence', () => {
    expect(() =>
      parseCloudPiSseEvent({ text: '你' }, { event: 'delta', id: null }),
    ).toThrow(RemoteHostError);
  });
});

describe('CloudPiRuntime', () => {
  beforeEach(() => {
    sessionStore.load.mockClear();
  });

  it('maps three deltas in order, deduplicates replayed seq, and finishes on done', async () => {
    const fetchMock = jest.fn(
      async (url: string | URL | Request, _init?: RequestInit) => {
        expect(String(url)).toBe(
          'https://cloud-pi.test/agent-control/v1/ask',
        );
        return createResponse();
      },
    );
    const { openSse, calls } = createOpenSse([
      sseFrom([
        { type: 'meta', seq: 1 },
        { type: 'delta', seq: 2, text: '你' },
        { type: 'delta', seq: 3, text: '好' },
        { type: 'delta', seq: 3, text: '好' },
        { type: 'delta', seq: 4, text: '呀' },
        { type: 'done', seq: 5, finishReason: 'stop' },
      ]),
    ]);
    const runtime = createRuntime({
      openSse,
      fetch: fetchMock as unknown as typeof fetch,
    });

    const events = await collect(
      await runtime.sendMessage('session-1', '你好', { messageId: 'm-1' }),
    );

    expect(events).toEqual([
      { type: 'text-delta', delta: '你' },
      { type: 'text-delta', delta: '好' },
      { type: 'text-delta', delta: '呀' },
      { type: 'finish', reason: 'stop' },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      hostUrl: 'https://cloud-pi.test/agent-control',
      path: `/v1/ask/${RUN_ID}/events`,
      credential: TOKEN,
      body: { since: 0 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [
      string,
      { method?: string; body?: string; headers?: Record<string, string> },
    ];
    expect(String(url)).toBe('https://cloud-pi.test/agent-control/v1/ask');
    expect(init.method).toBe('POST');
    expect(init.headers?.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init.body ?? '{}')).toEqual({
      prompt: '你好',
      clientRequestId: 'm-1',
    });
  });

  it('maps RATE_LIMITED to a retryable failure event', async () => {
    const fetchMock = jest.fn(async () => createResponse());
    const { openSse } = createOpenSse([
      sseFrom([
        { type: 'meta', seq: 1 },
        {
          type: 'error',
          seq: 2,
          code: 'RATE_LIMITED',
          message: 'too many requests',
          retryable: true,
          retryAfterMs: 3_000,
        },
      ]),
    ]);
    const runtime = createRuntime({
      openSse,
      fetch: fetchMock as unknown as typeof fetch,
    });

    const events = await collect(
      await runtime.sendMessage('session-1', '你好'),
    );

    expect(events).toEqual([
      {
        type: 'error',
        message: '云端回答请求过于频繁，约 3 秒后重试。',
      },
    ]);
    expect(events).not.toContainEqual({ type: 'finish', reason: 'stop' });
  });

  it('maps CANCELLED to the cancelled state without an error event', async () => {
    const fetchMock = jest.fn(async () => createResponse());
    const { openSse } = createOpenSse([
      sseFrom([
        { type: 'meta', seq: 1 },
        {
          type: 'error',
          seq: 2,
          code: 'CANCELLED',
          message: 'run was cancelled',
          retryable: false,
          retryAfterMs: null,
        },
      ]),
    ]);
    const runtime = createRuntime({
      openSse,
      fetch: fetchMock as unknown as typeof fetch,
    });

    const events = await collect(
      await runtime.sendMessage('session-1', '你好'),
    );

    expect(events).toEqual([{ type: 'run-paused', reason: 'cancelled' }]);
    expect(events.some(event => event.type === 'error')).toBe(false);
  });

  it('calls the cancel endpoint and ends the active stream', async () => {
    const fetchMock = jest.fn(
      async (url: string | URL | Request, _init?: RequestInit) => {
        const target = String(url);
        if (target.endsWith('/v1/ask')) return createResponse();
        if (target.endsWith(`/v1/ask/${RUN_ID}/cancel`)) {
          return envelope({ runId: RUN_ID, status: 'cancelled' }, 202);
        }
        throw new Error(`unexpected fetch ${target}`);
      },
    );
    let releaseWait: () => void = () => undefined;
    let aborted = false;
    const wait = new Promise<void>(resolve => {
      releaseWait = resolve;
    });
    const abort = jest.fn(() => {
      aborted = true;
      releaseWait();
    });
    const openSse: CloudPiSseTransport = <T,>(
      _request: PostSseRequest<T>,
    ): PostSseSession<T> =>
      ({
        abort,
        events: (async function* () {
          yield { type: 'meta', seq: 1 } as unknown as T;
          await wait;
          if (aborted) {
            throw new RemoteHostError('REQUEST_ABORTED', 'aborted');
          }
          yield { type: 'done', seq: 2, finishReason: 'stop' } as unknown as T;
        })(),
      } as PostSseSession<T>);
    const runtime = createRuntime({
      openSse,
      fetch: fetchMock as unknown as typeof fetch,
    });

    const stream = await runtime.sendMessage('session-1', '你好');
    const iterator = stream[Symbol.asyncIterator]();
    const pending = iterator.next();
    await Promise.resolve();
    runtime.cancelActiveRun();

    await expect(pending).resolves.toEqual({ value: undefined, done: true });
    expect(abort).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [cancelUrl, cancelInit] = fetchMock.mock.calls[1] as [
      string,
      { method?: string; headers?: Record<string, string> },
    ];
    expect(String(cancelUrl)).toBe(
      `https://cloud-pi.test/agent-control/v1/ask/${RUN_ID}/cancel`,
    );
    expect(cancelInit.method).toBe('POST');
    expect(cancelInit.headers?.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('reconnects with the last seq and does not repeat replayed text', async () => {
    const fetchMock = jest.fn(async () => createResponse());
    const first = sseFrom(
      [
        { type: 'meta', seq: 1 },
        { type: 'delta', seq: 2, text: '你' },
      ],
      new RemoteHostError('NETWORK_ERROR', 'offline'),
    );
    const second = sseFrom([
      { type: 'delta', seq: 3, text: '好' },
      { type: 'delta', seq: 2, text: '你' },
      { type: 'done', seq: 4, finishReason: 'stop' },
    ]);
    const { openSse, calls } = createOpenSse([first, second]);
    const delay = jest.fn(async () => undefined);
    const runtime = createRuntime({
      openSse,
      fetch: fetchMock as unknown as typeof fetch,
      delay,
    });

    const events = await collect(
      await runtime.sendMessage('session-1', '你好'),
    );

    expect(events).toEqual([
      { type: 'text-delta', delta: '你' },
      { type: 'text-delta', delta: '好' },
      { type: 'finish', reason: 'stop' },
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toEqual({ since: 2 });
    expect(delay).toHaveBeenCalledWith(500, expect.any(Object));
  });

  it('falls back to GET terminal state after EVENTS_EXPIRED without duplicating text', async () => {
    const fetchMock = jest.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        if (target.endsWith('/v1/ask') && init?.method === 'POST') {
          return createResponse();
        }
        if (target.endsWith(`/v1/ask/${RUN_ID}`) && init?.method === 'GET') {
          return envelope({
            runId: RUN_ID,
            status: 'done',
            answer: '你好',
            finishReason: 'stop',
            lastEventSeq: 9,
          });
        }
        throw new Error(`unexpected fetch ${target}`);
      },
    );
    const { openSse } = createOpenSse([
      sseFrom(
        [
          { type: 'meta', seq: 1 },
          { type: 'delta', seq: 2, text: '你' },
        ],
        new RemoteHostError('EVENTS_EXPIRED', 'expired'),
      ),
    ]);
    const runtime = createRuntime({
      openSse,
      fetch: fetchMock as unknown as typeof fetch,
    });

    const events = await collect(
      await runtime.sendMessage('session-1', '你好'),
    );

    expect(events).toEqual([
      { type: 'text-delta', delta: '你' },
      { type: 'text-delta', delta: '好' },
      { type: 'finish', reason: 'stop' },
    ]);
  });

  it('routes a 401 through the existing Cloud session invalidation path', async () => {
    const invalidateSession = jest.fn();
    const fetchMock = jest.fn(async () =>
      jsonResponse(401, {
        ok: false,
        error: { code: 'UNAUTHENTICATED', message: 'session rejected' },
      }),
    );
    const runtime = createRuntime({
      fetch: fetchMock as unknown as typeof fetch,
      invalidateSession,
    });

    await expect(
      runtime.sendMessage('session-1', '你好'),
    ).rejects.toMatchObject({
      code: 'CLOUD_RELAY_SESSION_REJECTED',
      status: 401,
    });
    expect(invalidateSession).toHaveBeenCalledTimes(1);
  });

  it('never silently completes a stream that ends without done or error', async () => {
    const fetchMock = jest.fn(async () => createResponse());
    const { openSse } = createOpenSse([
      sseFrom([{ type: 'meta', seq: 1 }]),
    ]);
    const runtime = createRuntime({
      openSse,
      fetch: fetchMock as unknown as typeof fetch,
      maxReconnectAttempts: 0,
    });

    await expect(
      collect(await runtime.sendMessage('session-1', '你好')),
    ).rejects.toMatchObject({ code: 'CLOUD_PI_STREAM_INCOMPLETE' });
  });
});
