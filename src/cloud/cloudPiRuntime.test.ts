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
import { CloudPiRuntime, encodeCloudPiSessionId, parseCloudPiSseEvent } from './cloudPiRuntime';

const RUN_ID = 'r-20261210T124501-a1b2c3';
const CONVERSATION_ID = 'c-20261210T124500-a1b2c3';
const MEMORY_ID = 'm-20261210T124500-a1b2c3';
const TOKEN = 'instance-ticket';
const NOW = Date.parse('2026-12-10T12:45:00Z');
const BASE = 'https://pi.test/v1';
const binding = { accountId: 'account-a', appId: 'test-app', serviceId: 'ask' };
const scopedId = (conversationId: string) =>
  encodeCloudPiSessionId({ ...binding, baseUrl: BASE, conversationId });
const SESSION_ID = scopedId(CONVERSATION_ID);
const adapter = {
  models: true, memory: true, attachments: true, maxImages: 4, maxFileBytes: 16 * 1024 * 1024,
};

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
    binding,
    mobileAdapter: adapter,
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
      id: SESSION_ID,
      title: '新会话',
      source: 'cloud-pi',
    });
    expect(sessions.map(session => [session.id, session.title, session.source]))
      .toEqual([
        [SESSION_ID, '多轮会话', 'cloud-pi'],
        [scopedId('c-20261210T124400-a1b2c3'), '更早的会话', 'cloud-pi'],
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

    const messages = await runtime.getMessages(SESSION_ID);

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
      await runtime.sendMessage(SESSION_ID, '第二轮', { messageId: 'm-2' }),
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
      runtime.sendMessage(SESSION_ID, '再来一次'),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: '这个会话正在回答，请先停止或等待完成。',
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
      await collect(await rateLimited.sendMessage(SESSION_ID, '你好')),
    ).toEqual([
      {
        type: 'error',
        message: '云端回答请求过于频繁，约 3 秒后重试。',
      },
    ]);
    expect(
      await collect(await cancelled.sendMessage(SESSION_ID, '你好')),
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

    const stream = await runtime.sendMessage(SESSION_ID, '你好');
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
      await runtime.sendMessage(SESSION_ID, '你好'),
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
      await runtime.sendMessage(SESSION_ID, '你好'),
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
    await expect(runtime.deleteSession(SESSION_ID)).resolves.toBeUndefined();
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
      message: '云端应用授权已失效，请重新授权。',
    });
    expect(credentialSource.invalidate).toHaveBeenCalled();
  });

  it('lists models with the conversation selection and switches it through PATCH', async () => {
    const fetchMock = jest.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        if (target === `${BASE}/models`) {
          return jsonResponse(200, {
            models: [
              {
                modelId: 'vision-model',
                name: 'Vision',
                provider: 'primary',
                supportsVision: true,
                contextWindow: 131072,
                maxOutputTokens: 8192,
                enabled: true,
                default: true,
              },
              {
                modelId: 'text-model',
                name: 'Text',
                provider: 'primary',
                supportsVision: false,
                contextWindow: 32768,
                maxOutputTokens: 4096,
                enabled: true,
              },
            ],
            defaultModelId: 'vision-model',
          });
        }
        if (
          target === `${BASE}/conversations/${CONVERSATION_ID}` &&
          (init?.method === undefined || init.method === 'GET')
        ) {
          return jsonResponse(200, conversation({ modelId: 'text-model' }));
        }
        if (
          target === `${BASE}/conversations/${CONVERSATION_ID}` &&
          init?.method === 'PATCH'
        ) {
          const body = JSON.parse(String(init.body)) as { modelId: string };
          return jsonResponse(200, conversation({ modelId: body.modelId }));
        }
        throw new Error(`unexpected fetch ${target}`);
      },
    );
    const runtime = createRuntime({
      fetch: fetchMock as unknown as typeof fetch,
    });

    await expect(
      runtime.listConversationModels(SESSION_ID),
    ).resolves.toEqual([
      {
        id: 'vision-model',
        label: 'Vision',
        detail: 'primary · 支持图片',
        selected: false,
        supportsVision: true,
      },
      {
        id: 'text-model',
        label: 'Text',
        detail: 'primary · 仅文本',
        selected: true,
        supportsVision: false,
      },
    ]);

    await runtime.selectConversationModel(SESSION_ID, 'vision-model');
    const patch = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url) === `${BASE}/conversations/${CONVERSATION_ID}` &&
        (init as RequestInit | undefined)?.method === 'PATCH',
    );
    expect(patch).toBeDefined();
    expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toEqual({
      modelId: 'vision-model',
    });
  });

  it('rejects a disabled model with actionable model-selection copy', async () => {
    const fetchMock = jest.fn(async () =>
      jsonResponse(403, {
        error: { code: 'FORBIDDEN', message: 'model disabled' },
      }),
    );
    const runtime = createRuntime({
      fetch: fetchMock as unknown as typeof fetch,
    });

    await expect(
      runtime.selectConversationModel(SESSION_ID, 'retired-model'),
    ).rejects.toMatchObject({
      code: 'CLOUD_PI_MODEL_SELECTION_FAILED',
      message: '所选模型已被停用，请选择其他可用模型。',
      status: 403,
    });
  });

  it('uploads an attachment with progress and never sends it through history', async () => {
    const attachmentId = 'att-20261213T060000-a1b2c3';
    const upload = jest.fn(async (request: {
      url: string;
      token: string;
      part: { filename: string; mimeType: string; text?: string };
      onProgress?: (fraction: number) => void;
    }) => {
      request.onProgress?.(0.5);
      return {
        status: 201,
        body: JSON.stringify({
          attachmentId,
          mimeType: 'text/plain',
          kind: 'text',
          size: 12,
          sha256: 'a'.repeat(64),
          filename: 'notes.txt',
          createdAt: '2026-12-13T06:00:00Z',
        }),
      };
    });
    const progress: number[] = [];
    const runtime = createRuntime({ upload });
    const uploaded = await runtime.uploadAttachment(
      SESSION_ID,
      {
        id: 'local-1',
        kind: 'file',
        name: 'notes.txt',
        mimeType: 'text/plain',
        size: 12,
        text: 'hello world',
      },
      { onProgress: fraction => progress.push(fraction) },
    );

    expect(uploaded).toMatchObject({ attachmentId, kind: 'text', size: 12 });
    expect(progress).toEqual([0, 0.5, 1]);
    expect(upload).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `${BASE}/conversations/${CONVERSATION_ID}/attachments`,
        token: TOKEN,
        part: {
          filename: 'notes.txt',
          mimeType: 'text/plain',
          text: 'hello world',
        },
      }),
    );
  });

  it('maps upload size and type failures to user-actionable errors', async () => {
    const tooLarge = createRuntime({
      upload: jest.fn(async () => ({
        status: 413,
        body: JSON.stringify({
          error: { code: 'PAYLOAD_TOO_LARGE', message: 'too large' },
        }),
      })),
    });
    const unsupported = createRuntime({
      upload: jest.fn(async () => ({
        status: 415,
        body: JSON.stringify({
          error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'unsupported' },
        }),
      })),
    });
    const attachment = {
      id: 'local-1',
      kind: 'image' as const,
      name: 'photo.png',
      mimeType: 'image/png',
      size: 3,
      dataUrl: 'data:image/png;base64,QUJD',
    };

    await expect(
      tooLarge.uploadAttachment(SESSION_ID, attachment),
    ).rejects.toMatchObject({
      status: 413,
      message:
        '附件超过云端应用大小限制（图片 8 MB、文本 2 MB），请选择更小的文件。',
    });
    await expect(
      unsupported.uploadAttachment(SESSION_ID, attachment),
    ).rejects.toMatchObject({
      status: 415,
      message:
        '云端应用不支持这种文件类型，只支持 PNG/JPEG/WebP 图片和 TXT/Markdown/CSV/JSON 文本。',
    });
  });

  it('sends uploaded attachment ids and keeps truncated text only in memory', async () => {
    const attachmentId = 'att-20261213T060000-a1b2c3';
    const fetchMock = jest.fn(
      async (url: string | URL | Request, _init?: RequestInit) => {
        const target = String(url);
        if (target === `${BASE}/conversations/${CONVERSATION_ID}/messages`) {
          return appendResponse({
            attachmentIds: [attachmentId],
            truncatedAttachmentIds: [attachmentId],
          });
        }
        if (
          target ===
          `${BASE}/conversations/${CONVERSATION_ID}/messages?limit=100`
        ) {
          return jsonResponse(200, {
            messages: [
              {
                messageId: 'msg-user',
                role: 'user',
                content: '请总结',
                createdAt: '2026-12-13T06:00:01Z',
                runId: RUN_ID,
                status: 'done',
              },
            ],
            nextCursor: null,
          });
        }
        throw new Error(`unexpected fetch ${target}`);
      },
    );
    const { openSse } = createOpenSse([
      sseFrom([
        { type: 'meta', seq: 1 },
        { type: 'done', seq: 2, finishReason: 'stop' },
      ]),
    ]);
    const runtime = createRuntime({
      fetch: fetchMock as unknown as typeof fetch,
      openSse,
      upload: jest.fn(async () => ({
        status: 201,
        body: JSON.stringify({
          attachmentId,
          mimeType: 'text/plain',
          kind: 'text',
          size: 12,
          sha256: 'b'.repeat(64),
          filename: 'notes.txt',
          createdAt: '2026-12-13T06:00:00Z',
        }),
      })),
    });

    await collect(
      await runtime.sendMessage(SESSION_ID, '请总结', {
        attachments: [
          {
            id: 'local-1',
            kind: 'file',
            name: 'notes.txt',
            mimeType: 'text/plain',
            size: 12,
            text: 'hello world',
          },
        ],
      }),
    );

    const append = fetchMock.mock.calls.find(
      ([url]) => String(url) === `${BASE}/conversations/${CONVERSATION_ID}/messages`,
    );
    expect(JSON.parse(String((append?.[1] as RequestInit).body))).toEqual({
      content: '请总结',
      attachmentIds: [attachmentId],
    });

    const history = await runtime.getMessages(SESSION_ID);
    expect(history[0].transientAttachments).toEqual([
      expect.objectContaining({
        id: 'local-1',
        text: 'hello world',
        remoteId: attachmentId,
        truncated: true,
      }),
    ]);
  });

  it('reuses an attachment reference that was already uploaded', async () => {
    const attachmentId = 'att-20261213T060000-a1b2c3';
    const upload = jest.fn();
    const fetchMock = jest.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        appendResponse(),
    );
    const { openSse } = createOpenSse([
      sseFrom([
        { type: 'meta', seq: 1 },
        { type: 'done', seq: 2, finishReason: 'stop' },
      ]),
    ]);
    const runtime = createRuntime({
      fetch: fetchMock as unknown as typeof fetch,
      openSse,
      upload,
    });

    await collect(
      await runtime.sendMessage(SESSION_ID, '继续', {
        attachments: [
          {
            id: 'local-1',
            kind: 'image',
            name: 'photo.png',
            mimeType: 'image/png',
            size: 3,
            dataUrl: 'data:image/png;base64,QUJD',
            remoteId: attachmentId,
          },
        ],
      }),
    );

    expect(upload).not.toHaveBeenCalled();
    const append = fetchMock.mock.calls.find(
      ([url]) => String(url) === `${BASE}/conversations/${CONVERSATION_ID}/messages`,
    );
    expect(JSON.parse(String((append?.[1] as RequestInit).body))).toEqual({
      content: '继续',
      attachmentIds: [attachmentId],
    });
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
      collect(await runtime.sendMessage(SESSION_ID, '你好')),
    ).rejects.toMatchObject({ code: 'CLOUD_PI_STREAM_INCOMPLETE' });
  });
});


describe('Mira ID mobile conversation capabilities', () => {
  const image = {
    id: 'local-image', kind: 'image' as const, name: 'photo.png',
    mimeType: 'image/png', size: 3, dataUrl: 'data:image/png;base64,QUJD',
    remoteId: 'att-20261210T124500-a1b2c3',
  };

  it('rejects disabled options before signing, including pre-uploaded attachments', async () => {
    const source = credentials();
    const fetchMock = jest.fn();
    const upload = jest.fn();
    const runtime = createRuntime({
      credentials: source, fetch: fetchMock, upload,
      mobileAdapter: { models: false, memory: false, attachments: false, maxImages: 0, maxFileBytes: 0 },
    });
    for (const run of [
      () => runtime.listModels(),
      () => runtime.listConversationModels(SESSION_ID),
      () => runtime.selectConversationModel(SESSION_ID, 'test'),
      () => runtime.listMemory(),
      () => runtime.deleteMemory(MEMORY_ID),
      () => runtime.uploadAttachment(SESSION_ID, image),
      () => runtime.sendMessage(SESSION_ID, 'hello', { attachments: [image] }),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: 'CLOUD_PI_UNSUPPORTED' });
    }
    expect(source.acquire).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('checks the declared image budget before uploading or committing a message', async () => {
    const source = credentials();
    const runtime = createRuntime({
      credentials: source, mobileAdapter: { ...adapter, maxImages: 1, maxFileBytes: 3 },
    });
    for (const attachments of [[image, image], [{ ...image, size: 4 }]]) {
      await expect(runtime.sendMessage(SESSION_ID, 'hello', { attachments }))
        .rejects.toMatchObject({ code: 'CLOUD_PI_INVALID_REQUEST' });
    }
    expect(source.acquire).not.toHaveBeenCalled();
  });

  it('does not deliver a late ticket to a service after a binding switch', async () => {
    const source = credentials();
    const fetchMock = jest.fn();
    const runtime = createRuntime({ credentials: source, fetch: fetchMock });
    const pending = runtime.listSessions();
    runtime.dispose();
    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_ABORTED' });
    await expect(runtime.createSession()).rejects.toMatchObject({ code: 'REQUEST_ABORTED' });
    expect(source.acquire).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops a pending first ticket before an old thread can append a message', async () => {
    const source = credentials();
    const fetchMock = jest.fn();
    const runtime = createRuntime({ credentials: source, fetch: fetchMock });
    const pending = runtime.sendMessage(SESSION_ID, 'hello');
    runtime.cancelActiveRun();
    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_ABORTED' });
    expect(source.acquire).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('disposes a stream locally without issuing a cancellation to a revoked service', async () => {
    const source = credentials();
    const fetchMock = jest.fn(async () => appendResponse());
    const sse = sseFrom([{ type: 'delta', seq: 1, text: 'a' }, { type: 'delta', seq: 2, text: 'b' }]);
    const { openSse } = createOpenSse([sse]);
    const runtime = createRuntime({
      credentials: source, fetch: fetchMock as unknown as typeof fetch, openSse,
    });
    const stream = await runtime.sendMessage(SESSION_ID, 'hello');
    const iterator = stream[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toMatchObject({ done: false });
    runtime.dispose();
    expect(sse.abort).toHaveBeenCalled();
    await expect(iterator.next()).resolves.toMatchObject({ done: true });
    expect(source.acquire).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
