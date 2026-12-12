import {
  SseFrameDecoder,
  type PostSseRequest,
  type PostSseSession,
} from '../api/postSse';
import { RemoteHostError } from '../api/remoteHttp';
import type { RuntimeEvent } from '../runtime/conversationRuntime';
import type {
  CloudPiCredentialSource,
  CloudPiSseEvent,
  CloudPiSseTransport,
  CloudPiRuntimeOptions,
} from './cloudPiRuntime';
import { CloudPiRuntime, parseCloudPiSseEvent } from './cloudPiRuntime';

const RUN_ID = 'r-20261210T124501-a1b2c3';
const CONVERSATION_ID = 'c-20261210T124500-a1b2c3';
const MEMORY_ID = 'm-20261210T124500-a1b2c3';
const TOKEN = 'instance-ticket';
const NOW = Date.parse('2026-12-10T12:45:00Z');
const BASE = 'https://pi.test/v1';

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const emptyResponse = (status: number) =>
  new Response(null, { status });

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

const credentials = (): CloudPiCredentialSource & {
  acquire: jest.Mock;
  invalidate: jest.Mock;
} => ({
  acquire: jest.fn(async () => ({
    token: TOKEN,
    expiresAt: '2099-01-01T00:00:00.000Z',
    accountId: 'account-a',
    resource: BASE,
  })),
  invalidate: jest.fn(),
});

const createRuntime = (
  options: Partial<CloudPiRuntimeOptions> = {},
): CloudPiRuntime =>
  new CloudPiRuntime({
    baseUrl: BASE,
    credentials: credentials(),
    now: () => NOW,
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

const conversation = (overrides: Record<string, unknown> = {}) => ({
  conversationId: CONVERSATION_ID,
  title: '多轮会话',
  createdAt: '2026-12-10T12:40:00Z',
  updatedAt: '2026-12-10T12:45:00Z',
  turnCount: 2,
  lastRunId: RUN_ID,
  ...overrides,
});

const appendResponse = (overrides: Record<string, unknown> = {}) =>
  jsonResponse(202, {
    conversationId: CONVERSATION_ID,
    userMessageId: 'msg-user',
    assistantMessageId: 'msg-assistant',
    runId: RUN_ID,
    status: 'running',
    eventsUrl: `/v1/ask/${RUN_ID}/events`,
    createdAt: '2026-12-10T12:45:01Z',
    ...overrides,
  });

describe('parseCloudPiSseEvent', () => {
  it('uses the SSE event field, keeps optional meta fields and ignores unknown events', () => {
    const decoder = new SseFrameDecoder(parseCloudPiSseEvent);

    expect(
      decoder.feed(
        'id: 1\nevent: meta\ndata: {"v":1,"runId":"' +
          RUN_ID +
          '","conversationId":"' +
          CONVERSATION_ID +
          '","turnIndex":2,"contextTurns":4,"trimmed":false,"memoryIdsUsed":["' +
          MEMORY_ID +
          '"],"future":true}\n\n' +
          'id: 2\nevent: delta\ndata: {"seq":2,"text":"你"}\n\n' +
          'id: 3\nevent: done\ndata: {"seq":3,"finishReason":"stop"}\n\n' +
          'id: 4\nevent: future\ndata: {"seq":4,"whatever":true}\n\n',
      ),
    ).toEqual([
      {
        type: 'meta',
        seq: 1,
        conversationId: CONVERSATION_ID,
        turnIndex: 2,
        contextTurns: 4,
        trimmed: false,
        memoryIdsUsed: [MEMORY_ID],
      },
      { type: 'delta', seq: 2, text: '你' },
      { type: 'done', seq: 3, finishReason: 'stop' },
      { type: 'unknown', seq: 4 },
    ]);
  });

  it('rejects an event without a usable sequence', () => {
    expect(() =>
      parseCloudPiSseEvent({ text: '你' }, { event: 'delta', id: null }),
    ).toThrow(RemoteHostError);
  });
});

describe('CloudPiRuntime conversation + memory v1', () => {
  it('creates a conversation and maps the server list into cloud-pi sessions', async () => {
    const fetchMock = jest.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        if (target === `${BASE}/conversations` && init?.method === 'POST') {
          return jsonResponse(201, conversation({ title: '新会话' }));
        }
        if (target === `${BASE}/conversations?limit=50`) {
          return jsonResponse(200, {
            conversations: [conversation(), conversation({
              conversationId: 'c-20261210T124400-a1b2c3',
              title: '更早的会话',
              updatedAt: '2026-12-10T12:44:00Z',
              turnCount: 1,
            })],
            nextCursor: null,
          });
        }
        throw new Error(`unexpected fetch ${target}`);
      },
    );
    const runtime = createRuntime({
      fetch: fetchMock as unknown as typeof fetch,
    });

    const created = await runtime.createSession('新会话');
    const sessions = await runtime.listSessions();

    expect(created).toMatchObject({
      id: CONVERSATION_ID,
      title: '新会话',
      source: 'cloud-pi',
    });
    expect(sessions.map(session => [session.id, session.title, session.source]))
      .toEqual([
        [CONVERSATION_ID, '多轮会话', 'cloud-pi'],
        ['c-20261210T124400-a1b2c3', '更早的会话', 'cloud-pi'],
      ]);
    const [url, init] = fetchMock.mock.calls[0] as [
      string,
      { method?: string; body?: string; headers?: Record<string, string> },
    ];
    expect(url).toBe(`${BASE}/conversations`);
    expect(init.method).toBe('POST');
    expect(init.headers?.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init.body ?? '{}')).toEqual({ title: '新会话' });
  });

  it('reads history with the ticket and never posts client-side history', async () => {
    const fetchMock = jest.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target === `${BASE}/conversations/${CONVERSATION_ID}/messages?limit=100`) {
        return jsonResponse(200, {
          messages: [
            {
              messageId: 'msg-user',
              role: 'user',
              content: '第一轮',
              createdAt: '2026-12-10T12:44:00Z',
              runId: RUN_ID,
              status: 'done',
            },
            {
              messageId: 'msg-assistant',
              role: 'assistant',
              content: '第一轮回答',
              createdAt: '2026-12-10T12:44:05Z',
              runId: RUN_ID,
              status: 'done',
            },
          ],
          nextCursor: null,
        });
      }
      throw new Error(`unexpected fetch ${target}`);
    });
    const runtime = createRuntime({
      fetch: fetchMock as unknown as typeof fetch,
    });

    const messages = await runtime.getMessages(CONVERSATION_ID);

    expect(messages.map(message => [message.id, message.role, message.content]))
      .toEqual([
        ['msg-user', 'user', '第一轮'],
        ['msg-assistant', 'assistant', '第一轮回答'],
      ]);
    expect(messages[1].metadata).toMatchObject({ runId: RUN_ID, status: 'done' });
  });

  it('creates a run by posting only the new message, then streams seq-deduped deltas', async () => {
    const fetchMock = jest.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target === `${BASE}/conversations/${CONVERSATION_ID}/messages`) {
        return appendResponse();
      }
      throw new Error(`unexpected fetch ${target}`);
    });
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
      await runtime.sendMessage(CONVERSATION_ID, '第二轮', { messageId: 'm-2' }),
    );

    expect(events).toEqual([
      { type: 'text-delta', delta: '你' },
      { type: 'text-delta', delta: '好' },
      { type: 'text-delta', delta: '呀' },
      { type: 'finish', reason: 'stop' },
    ]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { body?: string; headers?: Record<string, string> },
    ];
    expect(url).toBe(`${BASE}/conversations/${CONVERSATION_ID}/messages`);
    expect(JSON.parse(init.body ?? '{}')).toEqual({
      content: '第二轮',
      clientRequestId: 'm-2',
    });
    expect(calls[0]).toMatchObject({
      hostUrl: BASE,
      path: `/ask/${RUN_ID}/events`,
      credential: TOKEN,
      body: { since: 0 },
    });
  });

  it('maps a same-conversation in-flight run to an actionable conflict', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse(409, {
        error: { code: 'CONFLICT', message: 'in flight' },
      }),
    );
    const runtime = createRuntime({
      fetch: fetchMock as unknown as typeof fetch,
    });

    await expect(
      runtime.sendMessage(CONVERSATION_ID, '再来一次'),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: '这个云 Pi 会话正在回答，请先停止或等待完成。',
      status: 409,
    });
  });

  it('maps RATE_LIMITED and CANCELLED without faking completion', async () => {
    const fetchMock = jest.fn(async () => appendResponse());
    const rateLimited = createRuntime({
      openSse: createOpenSse([
        sseFrom([
          { type: 'meta', seq: 1 },
          {
            type: 'error',
            seq: 2,
            code: 'RATE_LIMITED',
            message: 'too many',
            retryable: true,
            retryAfterMs: 3_000,
          },
        ]),
      ]).openSse,
      fetch: fetchMock as unknown as typeof fetch,
    });
    const cancelled = createRuntime({
      openSse: createOpenSse([
        sseFrom([
          { type: 'meta', seq: 1 },
          {
            type: 'error',
            seq: 2,
            code: 'CANCELLED',
            message: 'cancelled',
            retryable: false,
            retryAfterMs: null,
          },
        ]),
      ]).openSse,
      fetch: fetchMock as unknown as typeof fetch,
    });

    expect(
      await collect(await rateLimited.sendMessage(CONVERSATION_ID, '你好')),
    ).toEqual([
      {
        type: 'error',
        message: '云端回答请求过于频繁，约 3 秒后重试。',
      },
    ]);
    expect(
      await collect(await cancelled.sendMessage(CONVERSATION_ID, '你好')),
    ).toEqual([{ type: 'run-paused', reason: 'cancelled' }]);
  });

  it('calls cancel and ends the active stream', async () => {
    const fetchMock = jest.fn(
      async (url: string | URL | Request) => {
        const target = String(url);
        if (target === `${BASE}/conversations/${CONVERSATION_ID}/messages`) {
          return appendResponse();
        }
        if (target === `${BASE}/ask/${RUN_ID}/cancel`) {
          return jsonResponse(202, { runId: RUN_ID, status: 'cancelled' });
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
    const openSse: CloudPiSseTransport = <T,>(): PostSseSession<T> =>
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

    const stream = await runtime.sendMessage(CONVERSATION_ID, '你好');
    const iterator = stream[Symbol.asyncIterator]();
    const pending = iterator.next();
    await Promise.resolve();
    runtime.cancelActiveRun();

    await expect(pending).resolves.toEqual({ value: undefined, done: true });
    expect(abort).toHaveBeenCalled();
    const cancelCall = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith(`/ask/${RUN_ID}/cancel`),
    );
    expect(cancelCall).toBeDefined();
    expect((cancelCall as unknown as [string, { method?: string }] | undefined)?.[1]?.method).toBe(
      'POST',
    );
  });

  it('reacquires the ticket and resumes with the last seq after a disconnect', async () => {
    const credentialSource = credentials();
    const fetchMock = jest.fn(async () =>
      appendResponse(),
    );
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
    const runtime = createRuntime({
      credentials: credentialSource,
      openSse,
      fetch: fetchMock as unknown as typeof fetch,
      delay: jest.fn(async () => undefined),
    });

    const events = await collect(
      await runtime.sendMessage(CONVERSATION_ID, '你好'),
    );

    expect(events).toEqual([
      { type: 'text-delta', delta: '你' },
      { type: 'text-delta', delta: '好' },
      { type: 'finish', reason: 'stop' },
    ]);
    expect(credentialSource.acquire).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toEqual({ since: 2 });
  });

  it('falls back to the terminal run after EVENTS_EXPIRED without duplicating text', async () => {
    const credentialSource = credentials();
    const fetchMock = jest.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        if (target === `${BASE}/conversations/${CONVERSATION_ID}/messages`) {
          return appendResponse();
        }
        if (target === `${BASE}/ask/${RUN_ID}` && init?.method === 'GET') {
          return jsonResponse(200, {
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
      credentials: credentialSource,
      openSse,
      fetch: fetchMock as unknown as typeof fetch,
    });

    const events = await collect(
      await runtime.sendMessage(CONVERSATION_ID, '你好'),
    );

    expect(events).toEqual([
      { type: 'text-delta', delta: '你' },
      { type: 'text-delta', delta: '好' },
      { type: 'finish', reason: 'stop' },
    ]);
    expect(credentialSource.acquire).toHaveBeenCalledTimes(2);
  });

  it('lists and deletes memory, and deletes a conversation', async () => {
    const fetchMock = jest.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        if (target === `${BASE}/memory?limit=100`) {
          return jsonResponse(200, {
            memory: [
              {
                memoryId: MEMORY_ID,
                content: '用户喜欢简洁回答',
                tags: ['偏好'],
                sourceConversationId: CONVERSATION_ID,
                sourceMessageId: 'msg-user',
                createdAt: '2026-12-10T12:40:00Z',
                lastUsedAt: '2026-12-10T12:45:00Z',
              },
            ],
            count: 1,
            total: 1,
          });
        }
        if (target === `${BASE}/memory/${MEMORY_ID}` && init?.method === 'DELETE') {
          return emptyResponse(204);
        }
        if (
          target === `${BASE}/conversations/${CONVERSATION_ID}` &&
          init?.method === 'DELETE'
        ) {
          return emptyResponse(204);
        }
        throw new Error(`unexpected fetch ${target}`);
      },
    );
    const runtime = createRuntime({
      fetch: fetchMock as unknown as typeof fetch,
    });

    expect(await runtime.listMemory(100)).toEqual([
      {
        memoryId: MEMORY_ID,
        content: '用户喜欢简洁回答',
        tags: ['偏好'],
        sourceConversationId: CONVERSATION_ID,
        sourceMessageId: 'msg-user',
        createdAt: new Date('2026-12-10T12:40:00Z'),
        lastUsedAt: new Date('2026-12-10T12:45:00Z'),
      },
    ]);
    await expect(runtime.deleteMemory(MEMORY_ID)).resolves.toBeUndefined();
    await expect(runtime.deleteSession(CONVERSATION_ID)).resolves.toBeUndefined();
  });

  it('routes a rejected ticket through the Pi authorization error and invalidates catalog state', async () => {
    const credentialSource = credentials();
    const fetchMock = jest.fn(async () =>
      jsonResponse(401, {
        error: { code: 'UNAUTHENTICATED', message: 'invalid ticket' },
      }),
    );
    const runtime = createRuntime({
      credentials: credentialSource,
      fetch: fetchMock as unknown as typeof fetch,
    });

    await expect(runtime.listSessions()).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      status: 401,
      message: '云 Pi 授权已失效，请重新授权。',
    });
    expect(credentialSource.invalidate).toHaveBeenCalled();
  });

  it('never silently completes a stream that ends without done or error', async () => {
    const fetchMock = jest.fn(async () => appendResponse());
    const { openSse } = createOpenSse([
      sseFrom([{ type: 'meta', seq: 1 }]),
    ]);
    const runtime = createRuntime({
      openSse,
      fetch: fetchMock as unknown as typeof fetch,
      maxReconnectAttempts: 0,
    });

    await expect(
      collect(await runtime.sendMessage(CONVERSATION_ID, '你好')),
    ).rejects.toMatchObject({ code: 'CLOUD_PI_STREAM_INCOMPLETE' });
  });
});
