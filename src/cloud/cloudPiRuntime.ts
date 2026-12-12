import type { ChatAttachment } from '../chat/chatAttachment';
import type { PostSseRequest, PostSseSession, SseFrameMeta } from '../api/postSse';
import { openPostSse } from '../api/postSse';
import { RemoteHostError } from '../api/remoteHttp';
import type {
  ConversationRuntime,
  RuntimeEvent,
} from '../runtime/conversationRuntime';
import type { ChatMessage, Session } from '../types';
import {
  CLOUD_PI_BASE_URL,
  cloudPiCredentialBroker,
  type CloudPiIssuedCredential,
} from './cloudPiCredentials';

/**
 * cloud-pi publishes one public origin for conversations, memory and the
 * existing Ask SSE transport. The service declaration freezes the resource as
 * `<origin>/v1`, so the runtime keeps that prefix in its base URL and every
 * request below is an ordinary path from this module's point of view.
 */

const RUN_ID_PATTERN = /^r-\d{8}T\d{6}-[a-z0-9]{6}$/u;
const CONVERSATION_ID_PATTERN = /^c-\d{8}T\d{6}-[a-z0-9]{6}$/u;
const MEMORY_ID_PATTERN = /^m-\d{8}T\d{6}-[a-z0-9]{6}$/u;
const DEFAULT_RECONNECT_ATTEMPTS = 8;
const DEFAULT_RECONNECT_BASE_DELAY_MS = 500;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 8_000;

export type CloudPiSseEvent =
  | {
      type: 'meta';
      seq: number;
      conversationId?: string;
      turnIndex?: number;
      contextTurns?: number;
      trimmed?: boolean;
      memoryIdsUsed?: readonly string[];
    }
  | { type: 'delta'; seq: number; text: string }
  | { type: 'done'; seq: number; finishReason: string | null }
  | {
      type: 'error';
      seq: number;
      code: string;
      message: string;
      retryable: boolean;
      retryAfterMs: number | null;
    }
  | { type: 'unknown'; seq: number };

export interface CloudPiAskRun {
  runId: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  answer: string;
  finishReason: string | null;
  lastEventSeq: number;
}

export interface CloudPiConversation {
  conversationId: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
  turnCount: number;
  lastRunId: string | null;
}

export interface CloudPiMemoryEntry {
  memoryId: string;
  content: string;
  tags: readonly string[];
  sourceConversationId: string | null;
  sourceMessageId: string | null;
  createdAt: Date;
  lastUsedAt: Date;
}

export interface CloudPiAppendMessageResult {
  conversationId: string;
  userMessageId: string;
  assistantMessageId: string;
  runId: string;
}

export interface CloudPiRunCredential {
  token: string;
  expiresAt: string;
  accountId: string;
  resource: string;
}

/** Injected in tests; production shares the Mira ID ticket broker. */
export interface CloudPiCredentialSource {
  acquire(signal?: AbortSignal): Promise<CloudPiRunCredential>;
  /** Drops cached catalog state after the server rejects a ticket. */
  invalidate?(): void;
}

export type CloudPiSseTransport = <T>(
  request: PostSseRequest<T>,
) => PostSseSession<T>;

export interface CloudPiRuntimeOptions {
  baseUrl?: string;
  credentials?: CloudPiCredentialSource;
  /** Injected for tests; production uses the existing XHR SSE client. */
  openSse?: CloudPiSseTransport;
  /** Injected for tests; production uses the platform fetch. */
  fetch?: typeof fetch;
  now?: () => number;
  delay?: (ms: number, signal?: AbortSignal) => Promise<void>;
  maxReconnectAttempts?: number;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
}

interface ActiveRun {
  controller: AbortController;
  token: string;
  runId: string | null;
  sse: PostSseSession<CloudPiSseEvent> | null;
  cancelled: boolean;
  cancelSent: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const normalizeBaseUrl = (value: string): string => {
  const trimmed = value.trim().replace(/\/+$/u, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Mira Cloud Pi address is not a valid URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Mira Cloud Pi must use HTTPS');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(
      'Mira Cloud Pi URL must not contain credentials, query, or hash',
    );
  }
  return trimmed;
};

const readErrorRecord = (
  value: unknown,
): { code: string; message: string } => {
  let source: unknown = value;
  if (isRecord(source) && isRecord(source.error)) {
    source = source.error;
  }
  if (isRecord(source)) {
    return {
      code:
        typeof source.code === 'string' && source.code.length > 0
          ? source.code
          : 'CLOUD_PI_REQUEST_FAILED',
      message:
        typeof source.message === 'string' && source.message.trim().length > 0
          ? source.message
          : 'Mira Cloud Pi request failed',
    };
  }
  return {
    code: 'CLOUD_PI_REQUEST_FAILED',
    message: 'Mira Cloud Pi request failed',
  };
};

const unwrapEnvelope = (value: unknown): unknown => {
  if (!isRecord(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid response',
    );
  }
  if (value.ok === true) return value.data;
  if (value.ok === false) {
    const error = readErrorRecord(value);
    throw new RemoteHostError(error.code, error.message, undefined, value);
  }
  // cloud-pi returns the view object directly. Accept both direct payloads and
  // the shared `{ok,data}` envelope so contract fixtures stay readable.
  return value;
};

const normalizeFinishReason = (value: string | null): string =>
  value && value.length > 0 ? value : 'stop';

const parseDate = (value: unknown, source: string): Date => {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      `Mira Cloud Pi returned an invalid ${source} timestamp`,
    );
  }
  return new Date(value);
};

const parseRunId = (value: unknown, source: string): string => {
  if (typeof value !== 'string' || !RUN_ID_PATTERN.test(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      `Mira Cloud Pi returned an invalid ${source} run id`,
    );
  }
  return value;
};

const parseConversationId = (value: unknown): string => {
  if (typeof value !== 'string' || !CONVERSATION_ID_PATTERN.test(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid conversation id',
    );
  }
  return value;
};

const parseMemoryId = (value: unknown): string => {
  if (typeof value !== 'string' || !MEMORY_ID_PATTERN.test(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid memory id',
    );
  }
  return value;
};

const parseAskRun = (value: unknown): CloudPiAskRun => {
  if (!isRecord(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid run response',
    );
  }
  const runId = parseRunId(value.runId, 'terminal');
  const status = value.status;
  if (
    status !== 'running' &&
    status !== 'done' &&
    status !== 'error' &&
    status !== 'cancelled'
  ) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an unsupported run status',
    );
  }
  return {
    runId,
    status,
    answer: typeof value.answer === 'string' ? value.answer : '',
    finishReason:
      typeof value.finishReason === 'string' ? value.finishReason : null,
    lastEventSeq:
      typeof value.lastEventSeq === 'number' &&
      Number.isSafeInteger(value.lastEventSeq) &&
      value.lastEventSeq >= 0
        ? value.lastEventSeq
        : 0,
  };
};

const parseConversation = (value: unknown): CloudPiConversation => {
  if (!isRecord(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid conversation',
    );
  }
  const lastRunId =
    value.lastRunId === null
      ? null
      : typeof value.lastRunId === 'string' &&
          RUN_ID_PATTERN.test(value.lastRunId)
        ? value.lastRunId
        : null;
  return {
    conversationId: parseConversationId(value.conversationId),
    title:
      typeof value.title === 'string' && value.title.trim().length > 0
        ? value.title
        : '云 Pi 对话',
    createdAt: parseDate(value.createdAt, 'conversation'),
    updatedAt: parseDate(value.updatedAt, 'conversation'),
    turnCount:
      typeof value.turnCount === 'number' &&
      Number.isSafeInteger(value.turnCount) &&
      value.turnCount >= 0
        ? value.turnCount
        : 0,
    lastRunId,
  };
};

const parseConversationList = (value: unknown): CloudPiConversation[] => {
  if (!isRecord(value) || !Array.isArray(value.conversations)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid conversation list',
    );
  }
  return value.conversations.map(parseConversation);
};

const parseMessages = (value: unknown): ChatMessage[] => {
  if (!isRecord(value) || !Array.isArray(value.messages)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid message history',
    );
  }
  const messages: ChatMessage[] = [];
  for (const raw of value.messages) {
    if (
      !isRecord(raw) ||
      typeof raw.messageId !== 'string' ||
      raw.messageId.length === 0 ||
      (raw.role !== 'user' &&
        raw.role !== 'assistant' &&
        raw.role !== 'system') ||
      typeof raw.content !== 'string'
    ) {
      throw new RemoteHostError(
        'INVALID_RESPONSE',
        'Mira Cloud Pi returned an invalid message',
      );
    }
    messages.push({
      id: raw.messageId,
      role: raw.role,
      content: raw.content,
      timestamp: parseDate(raw.createdAt, 'message'),
      metadata: {
        ...(typeof raw.runId === 'string' ? { runId: raw.runId } : {}),
        ...(typeof raw.status === 'string' ? { status: raw.status } : {}),
      },
    });
  }
  return messages;
};

const parseAppendMessage = (value: unknown): CloudPiAppendMessageResult => {
  if (!isRecord(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid message response',
    );
  }
  const conversationId = parseConversationId(value.conversationId);
  if (
    typeof value.userMessageId !== 'string' ||
    value.userMessageId.length === 0 ||
    typeof value.assistantMessageId !== 'string' ||
    value.assistantMessageId.length === 0
  ) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid message id',
    );
  }
  return {
    conversationId,
    userMessageId: value.userMessageId,
    assistantMessageId: value.assistantMessageId,
    runId: parseRunId(value.runId, 'create'),
  };
};

const parseMemoryList = (value: unknown): CloudPiMemoryEntry[] => {
  if (!isRecord(value) || !Array.isArray(value.memory)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid memory list',
    );
  }
  return value.memory.map((raw): CloudPiMemoryEntry => {
    if (
      !isRecord(raw) ||
      typeof raw.content !== 'string' ||
      !Array.isArray(raw.tags) ||
      !raw.tags.every((tag) => typeof tag === 'string')
    ) {
      throw new RemoteHostError(
        'INVALID_RESPONSE',
        'Mira Cloud Pi returned an invalid memory entry',
      );
    }
    return {
      memoryId: parseMemoryId(raw.memoryId),
      content: raw.content,
      tags: [...raw.tags],
      sourceConversationId:
        typeof raw.sourceConversationId === 'string'
          ? raw.sourceConversationId
          : null,
      sourceMessageId:
        typeof raw.sourceMessageId === 'string' ? raw.sourceMessageId : null,
      createdAt: parseDate(raw.createdAt, 'memory'),
      lastUsedAt: parseDate(raw.lastUsedAt, 'memory'),
    };
  });
};

const inferEventType = (value: Record<string, unknown>): string | null => {
  if (typeof value.text === 'string') return 'delta';
  if (typeof value.code === 'string') return 'error';
  if (Object.prototype.hasOwnProperty.call(value, 'finishReason')) return 'done';
  if (value.v === 1 || typeof value.runId === 'string') return 'meta';
  return null;
};

const optionalStringArray = (value: unknown): readonly string[] | undefined =>
  Array.isArray(value) &&
  value.length <= 64 &&
  value.every((item) => typeof item === 'string')
    ? value
    : undefined;

/**
 * Parse one cloud-pi SSE payload. The SSE `event:` name is authoritative when
 * present; data-shape inference exists only for fixtures that omit it. Unknown
 * fields and event types are ignored, per the conversation v1 contract.
 */
export const parseCloudPiSseEvent = (
  value: unknown,
  meta?: Pick<SseFrameMeta, 'event' | 'id'>,
): CloudPiSseEvent => {
  if (!isRecord(value)) {
    throw new RemoteHostError(
      'INVALID_SSE_EVENT',
      'Mira Cloud Pi returned an invalid SSE event',
    );
  }
  const headerSeq =
    typeof meta?.id === 'string' && /^\d+$/u.test(meta.id)
      ? Number(meta.id)
      : Number.NaN;
  const seq =
    typeof value.seq === 'number' ? value.seq : headerSeq;
  if (!Number.isSafeInteger(seq) || seq < 1) {
    throw new RemoteHostError(
      'INVALID_SSE_EVENT',
      'Mira Cloud Pi returned an event without a valid sequence',
    );
  }

  const eventType = meta?.event ?? inferEventType(value);
  switch (eventType) {
    case 'meta': {
      const memoryIdsUsed = optionalStringArray(value.memoryIdsUsed);
      return {
        type: 'meta',
        seq,
        ...(typeof value.conversationId === 'string'
          ? { conversationId: value.conversationId }
          : {}),
        ...(typeof value.turnIndex === 'number' &&
        Number.isSafeInteger(value.turnIndex)
          ? { turnIndex: value.turnIndex }
          : {}),
        ...(typeof value.contextTurns === 'number' &&
        Number.isSafeInteger(value.contextTurns)
          ? { contextTurns: value.contextTurns }
          : {}),
        ...(typeof value.trimmed === 'boolean'
          ? { trimmed: value.trimmed }
          : {}),
        ...(memoryIdsUsed ? { memoryIdsUsed } : {}),
      };
    }
    case 'delta':
      if (typeof value.text !== 'string') {
        throw new RemoteHostError(
          'INVALID_SSE_EVENT',
          'Mira Cloud Pi returned a delta without text',
        );
      }
      return { type: 'delta', seq, text: value.text };
    case 'done':
      return {
        type: 'done',
        seq,
        finishReason:
          typeof value.finishReason === 'string' ? value.finishReason : null,
      };
    case 'error':
      return {
        type: 'error',
        seq,
        code:
          typeof value.code === 'string' && value.code.length > 0
            ? value.code
            : 'UPSTREAM_FAILED',
        message:
          typeof value.message === 'string' && value.message.length > 0
            ? value.message
            : 'Mira Cloud Pi stream failed',
        retryable: value.retryable === true,
        retryAfterMs:
          typeof value.retryAfterMs === 'number' &&
          Number.isFinite(value.retryAfterMs) &&
          value.retryAfterMs >= 0
            ? value.retryAfterMs
            : null,
      };
    default:
      return { type: 'unknown', seq };
  }
};

const messageForCloudPiError = (
  code: string,
  retryAfterMs: number | null,
): string => {
  switch (code) {
    case 'RATE_LIMITED': {
      const retry =
        retryAfterMs !== null && retryAfterMs > 0
          ? `约 ${Math.max(1, Math.ceil(retryAfterMs / 1000))} 秒后重试。`
          : '请稍后重试。';
      return `云端回答请求过于频繁，${retry}`;
    }
    case 'BUDGET_EXCEEDED':
      return '云端回答额度已用完，请稍后再试。';
    case 'TIMEOUT':
      return '云端回答超时，请重试。';
    case 'UNAUTHENTICATED':
    case 'FORBIDDEN':
      return '云 Pi 授权已失效，请重新授权。';
    case 'NOT_FOUND':
      return '这个云 Pi 会话已不存在或无法访问，请返回云 Pi 会话列表重新选择。';
    case 'CONFLICT':
      return '这个云 Pi 会话正在回答，请先停止或等待完成。';
    case 'CANCELLED':
      return '本次云端回答已取消。';
    case 'EVENTS_EXPIRED':
      return '这次云端回答的事件已过期，请重新打开会话查看结果。';
    case 'INVALID_REQUEST':
      return '云端回答请求无效，请修改问题后重试。';
    case 'UPSTREAM_FAILED':
      return '云端回答暂时不可用，请稍后重试。';
    default:
      return '云端回答暂时失败，请稍后重试。';
  }
};

const messageForHttpFailure = (
  status: number,
  code: string,
  retryAfterMs: number | null,
  fallback: string,
): string => {
  if (code !== 'CLOUD_PI_REQUEST_FAILED') {
    return messageForCloudPiError(code, retryAfterMs);
  }
  if (status === 401 || status === 403) {
    return messageForCloudPiError('UNAUTHENTICATED', retryAfterMs);
  }
  if (status === 404) return messageForCloudPiError('NOT_FOUND', retryAfterMs);
  if (status === 409) return messageForCloudPiError('CONFLICT', retryAfterMs);
  if (status === 429) return messageForCloudPiError('RATE_LIMITED', retryAfterMs);
  if (status >= 500) {
    return messageForCloudPiError('UPSTREAM_FAILED', retryAfterMs);
  }
  return fallback;
};

const isAbortError = (error: unknown): boolean =>
  error instanceof RemoteHostError && error.code === 'REQUEST_ABORTED';

const isExpiredError = (error: unknown): boolean =>
  error instanceof RemoteHostError &&
  (error.code === 'EVENTS_EXPIRED' ||
    readErrorRecord(error.details).code === 'EVENTS_EXPIRED');

const isRetryableError = (error: unknown): boolean => {
  if (!(error instanceof RemoteHostError)) return false;
  if (
    error.code === 'NETWORK_ERROR' ||
    error.code === 'STREAM_TIMEOUT' ||
    error.code === 'CLOUD_PI_STREAM_INCOMPLETE'
  ) {
    return true;
  }
  return error.status !== undefined && error.status >= 500;
};

const waitFor = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise(resolve => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });

const missingSuffix = (answer: string, seen: string): string => {
  if (answer.startsWith(seen)) return answer.slice(seen.length);
  // Never replay text the UI already has when the terminal projection
  // diverges from the streamed prefix.
  return seen.length === 0 ? answer : '';
};

const toSession = (conversation: CloudPiConversation): Session => ({
  id: conversation.conversationId,
  title: conversation.title,
  updatedAt: conversation.updatedAt,
  source: 'cloud-pi',
  providerName: null,
  providerModel: null,
  agentEnabled: false,
  messageCount: conversation.turnCount * 2,
});

/**
 * ConversationRuntime adapter for cloud-pi Conversation + Memory v1.
 *
 * The service owns multi-turn history, memory recall, run state, sequence,
 * cancellation and terminal facts. Mobile sends only the current user message;
 * it never submits or rewrites history.
 */
export class CloudPiRuntime implements ConversationRuntime {
  readonly kind = 'cloud-pi' as const;
  readonly supportsAgent = false;

  private readonly baseUrl: string;
  private readonly credentials: CloudPiCredentialSource;
  private readonly openSse: CloudPiSseTransport;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly delay: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly maxReconnectAttempts: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private active: ActiveRun | null = null;

  constructor(options: CloudPiRuntimeOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? CLOUD_PI_BASE_URL);
    this.credentials = options.credentials ?? cloudPiCredentialBroker;
    this.openSse = options.openSse ?? openPostSse;
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.delay = options.delay ?? waitFor;
    this.maxReconnectAttempts =
      options.maxReconnectAttempts ?? DEFAULT_RECONNECT_ATTEMPTS;
    this.reconnectBaseDelayMs =
      options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS;
    this.reconnectMaxDelayMs =
      options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
  }

  async createSession(title?: string): Promise<Session> {
    const trimmed = title?.trim();
    if (trimmed && trimmed.length > 80) {
      throw new RemoteHostError(
        'CLOUD_PI_INVALID_TITLE',
        '云 Pi 会话标题最多 80 个字符。',
      );
    }
    const credential = await this.acquireCredential();
    const conversation = await this.requestJson(
      '/conversations',
      {
        method: 'POST',
        token: credential.token,
        ...(trimmed ? { body: { title: trimmed } } : {}),
      },
      parseConversation,
    );
    return toSession(conversation);
  }

  async listSessions(): Promise<Session[]> {
    const credential = await this.acquireCredential();
    const conversations = await this.requestJson(
      '/conversations?limit=50',
      { method: 'GET', token: credential.token },
      parseConversationList,
    );
    return conversations
      .map(toSession)
      .sort(
        (left, right) => right.updatedAt.getTime() - left.updatedAt.getTime(),
      );
  }

  async getSession(sessionId: string): Promise<Session> {
    this.assertConversationId(sessionId);
    const credential = await this.acquireCredential();
    const conversation = await this.requestJson(
      `/conversations/${encodeURIComponent(sessionId)}`,
      { method: 'GET', token: credential.token },
      parseConversation,
    );
    return toSession(conversation);
  }

  async getMessages(sessionId: string): Promise<ChatMessage[]> {
    this.assertConversationId(sessionId);
    const credential = await this.acquireCredential();
    return this.requestJson(
      `/conversations/${encodeURIComponent(sessionId)}/messages?limit=100`,
      { method: 'GET', token: credential.token },
      parseMessages,
    );
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.assertConversationId(sessionId);
    const credential = await this.acquireCredential();
    try {
      await this.requestJson(
        `/conversations/${encodeURIComponent(sessionId)}`,
        { method: 'DELETE', token: credential.token },
        () => undefined,
      );
    } catch (error) {
      // A missing conversation is already in the requested state. Every other
      // failure remains visible so local UI cannot pretend a deletion worked.
      if (error instanceof RemoteHostError && error.code === 'NOT_FOUND') return;
      throw error;
    }
  }

  async listMemory(limit = 200): Promise<CloudPiMemoryEntry[]> {
    const credential = await this.acquireCredential();
    const capped = Math.max(1, Math.min(200, Math.floor(limit)));
    return this.requestJson(
      `/memory?limit=${capped}`,
      { method: 'GET', token: credential.token },
      parseMemoryList,
    );
  }

  async deleteMemory(memoryId: string): Promise<void> {
    if (!MEMORY_ID_PATTERN.test(memoryId)) {
      throw new RemoteHostError(
        'CLOUD_PI_INVALID_MEMORY',
        '云 Pi 记忆编号无效。',
      );
    }
    const credential = await this.acquireCredential();
    try {
      await this.requestJson(
        `/memory/${encodeURIComponent(memoryId)}`,
        { method: 'DELETE', token: credential.token },
        () => undefined,
      );
    } catch (error) {
      if (error instanceof RemoteHostError && error.code === 'NOT_FOUND') return;
      throw error;
    }
  }

  async sendMessage(
    sessionId: string,
    input: string,
    options?: { messageId?: string; attachments?: readonly ChatAttachment[] },
  ): Promise<AsyncIterable<RuntimeEvent>> {
    this.assertConversationId(sessionId);
    if (input.trim().length === 0) {
      throw new RemoteHostError(
        'CLOUD_PI_INVALID_REQUEST',
        '请输入要发给云 Pi 的内容。',
      );
    }
    this.cancelActiveRun();
    const credential = await this.acquireCredential();
    const controller = new AbortController();
    const active: ActiveRun = {
      controller,
      token: credential.token,
      runId: null,
      sse: null,
      cancelled: false,
      cancelSent: false,
    };
    this.active = active;

    let runId: string;
    try {
      const created = await this.requestJson(
        `/conversations/${encodeURIComponent(sessionId)}/messages`,
        {
          method: 'POST',
          token: credential.token,
          signal: controller.signal,
          body: {
            content: input,
            ...(options?.messageId &&
            options.messageId.length > 0 &&
            options.messageId.length <= 128
              ? { clientRequestId: options.messageId }
              : {}),
          },
        },
        parseAppendMessage,
      );
      runId = created.runId;
      active.runId = runId;
    } catch (error) {
      if (this.active === active) this.active = null;
      if (controller.signal.aborted || isAbortError(error)) {
        throw new RemoteHostError('REQUEST_ABORTED', '云端回答请求已取消');
      }
      throw error;
    }

    if (active.cancelled || controller.signal.aborted) {
      this.sendCancel(active);
      throw new RemoteHostError('REQUEST_ABORTED', '云端回答请求已取消');
    }

    return this.streamRun(runId, credential.token, active);
  }

  private async *streamRun(
    runId: string,
    initialToken: string,
    active: ActiveRun,
  ): AsyncIterable<RuntimeEvent> {
    const controller = active.controller;
    let lastSeq = 0;
    let attempt = 0;
    let accumulated = '';
    let token = initialToken;
    try {
      while (!active.cancelled && !controller.signal.aborted) {
        let sse: PostSseSession<CloudPiSseEvent> | null = null;
        try {
          if (attempt > 0) {
            // A reconnect is a new authenticated request. Reacquire instead of
            // assuming the run-start ticket is still valid.
            token = (await this.acquireCredential(controller.signal)).token;
            active.token = token;
          }
          sse = this.openSse<CloudPiSseEvent>({
            hostUrl: this.baseUrl,
            path: `/ask/${encodeURIComponent(runId)}/events`,
            credential: token,
            body: { since: lastSeq },
            parse: parseCloudPiSseEvent,
          });
          active.sse = sse;

          for await (const event of sse.events) {
            if (active.cancelled || controller.signal.aborted) return;
            if (event.type === 'unknown') {
              lastSeq = Math.max(lastSeq, event.seq);
              continue;
            }
            if (event.seq <= lastSeq) continue;
            lastSeq = event.seq;
            attempt = 0;

            if (event.type === 'meta') continue;

            if (event.type === 'delta') {
              accumulated += event.text;
              yield { type: 'text-delta', delta: event.text };
              continue;
            }

            if (event.type === 'done') {
              yield {
                type: 'finish',
                reason: normalizeFinishReason(event.finishReason),
              };
              sse.abort();
              return;
            }

            if (event.code === 'CANCELLED') {
              // User/server cancellation is a state, not an error. The
              // orchestrator already owns the visible cancelled turn.
              yield { type: 'run-paused', reason: 'cancelled' };
              sse.abort();
              return;
            }

            if (event.code === 'EVENTS_EXPIRED') {
              sse.abort();
              yield* this.recoverTerminal(
                runId,
                accumulated,
                active,
              );
              return;
            }

            if (
              event.code === 'UNAUTHENTICATED' ||
              event.code === 'FORBIDDEN'
            ) {
              this.credentials.invalidate?.();
            }
            yield {
              type: 'error',
              message: messageForCloudPiError(
                event.code,
                event.retryAfterMs,
              ),
            };
            sse.abort();
            return;
          }

          if (active.cancelled || controller.signal.aborted) return;
          throw new RemoteHostError(
            'CLOUD_PI_STREAM_INCOMPLETE',
            '云端回答流在完成前断开',
          );
        } catch (error) {
          if (
            active.cancelled ||
            controller.signal.aborted ||
            isAbortError(error)
          ) {
            return;
          }
          if (isExpiredError(error)) {
            yield* this.recoverTerminal(runId, accumulated, active);
            return;
          }
          if (
            error instanceof RemoteHostError &&
            (error.status === 401 || error.status === 403)
          ) {
            this.credentials.invalidate?.();
            throw new RemoteHostError(
              'CLOUD_PI_AUTHORIZATION_REVOKED',
              '云 Pi 授权已失效，请重新授权。',
              error.status,
            );
          }
          if (
            !isRetryableError(error) ||
            attempt >= this.maxReconnectAttempts
          ) {
            throw error;
          }
          attempt += 1;
          const delay = Math.min(
            this.reconnectBaseDelayMs * 2 ** (attempt - 1),
            this.reconnectMaxDelayMs,
          );
          await this.delay(delay, controller.signal);
        } finally {
          sse?.abort();
          if (active.sse === sse) active.sse = null;
        }
      }
    } finally {
      if (this.active === active) this.active = null;
    }
  }

  cancelActiveRun(): void {
    const active = this.active;
    if (!active) return;
    active.cancelled = true;
    active.controller.abort();
    active.sse?.abort();
    this.sendCancel(active);
  }

  private sendCancel(active: ActiveRun): void {
    const runId = active.runId;
    if (!runId || active.cancelSent) return;
    active.cancelSent = true;
    this.cancelRemoteRun(runId, active).catch(() => undefined);
  }

  private async cancelRemoteRun(
    runId: string,
    active: ActiveRun,
  ): Promise<void> {
    const send = async (token: string): Promise<void> => {
      await this.requestJson(
        `/ask/${encodeURIComponent(runId)}/cancel`,
        { method: 'POST', token },
        () => undefined,
      );
    };
    try {
      await send(active.token);
    } catch (error) {
      if (
        error instanceof RemoteHostError &&
        (error.status === 401 || error.status === 403)
      ) {
        try {
          const credential = await this.acquireCredential();
          active.token = credential.token;
          await send(credential.token);
        } catch {
          // The local stream is already stopped. Cancellation is best-effort
          // and must not surface as a second chat failure or a spinner.
        }
      }
      // Every other cancel failure is also best-effort: the local turn has
      // already ended and the server will settle it without this request.
    }
  }

  private async *recoverTerminal(
    runId: string,
    accumulated: string,
    active: ActiveRun,
  ): AsyncIterable<RuntimeEvent> {
    const credential = await this.acquireCredential(
      active.controller.signal,
    );
    active.token = credential.token;
    const run = await this.requestJson(
      `/ask/${encodeURIComponent(runId)}`,
      { method: 'GET', token: credential.token },
      parseAskRun,
    );
    if (active.cancelled || active.controller.signal.aborted) return;

    const suffix = missingSuffix(run.answer, accumulated);
    if (suffix.length > 0) {
      // Yield exactly what the UI is missing relative to this terminal
      // projection, so a replay boundary can never duplicate text.
      yield { type: 'text-delta', delta: suffix };
    }

    if (run.status === 'done') {
      yield {
        type: 'finish',
        reason: normalizeFinishReason(run.finishReason),
      };
      return;
    }
    if (run.status === 'cancelled') {
      yield { type: 'run-paused', reason: 'cancelled' };
      return;
    }
    if (run.status === 'error') {
      yield {
        type: 'error',
        message: messageForCloudPiError('UPSTREAM_FAILED', null),
      };
      return;
    }
    throw new RemoteHostError(
      'CLOUD_PI_RUN_INCOMPLETE',
      '云端回答流已过期，但原任务仍未结束',
    );
  }

  private assertConversationId(sessionId: string): void {
    if (!CONVERSATION_ID_PATTERN.test(sessionId)) {
      throw new RemoteHostError(
        'CLOUD_PI_INVALID_CONVERSATION',
        '云 Pi 会话编号无效，请返回云 Pi 会话列表重新选择。',
      );
    }
  }

  private async acquireCredential(
    signal?: AbortSignal,
  ): Promise<CloudPiRunCredential> {
    try {
      const credential = await this.credentials.acquire(signal);
      if (
        credential.token.length === 0 ||
        credential.resource !== this.baseUrl ||
        !(Date.parse(credential.expiresAt) > this.now())
      ) {
        throw new RemoteHostError(
          'CLOUD_PI_CREDENTIAL_INVALID',
          '云 Pi 授权凭证无效，请重新授权。',
        );
      }
      return credential;
    } catch (error) {
      if (error instanceof RemoteHostError) throw error;
      if (error instanceof Error) {
        throw new RemoteHostError(
          ((error as { code?: string }).code ??
            'CLOUD_PI_AUTHORIZATION_UNAVAILABLE') as string,
          error.message,
        );
      }
      throw new RemoteHostError(
        'CLOUD_PI_AUTHORIZATION_UNAVAILABLE',
        '暂时无法获取云 Pi 授权，请稍后重试。',
      );
    }
  }

  private async requestJson<T>(
    path: string,
    init: {
      method: 'GET' | 'POST' | 'DELETE' | 'PATCH';
      token: string;
      body?: unknown;
      signal?: AbortSignal;
    },
    parse: (value: unknown) => T,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${init.token}`,
    };
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: init.method,
        headers,
        ...(init.body === undefined
          ? {}
          : { body: JSON.stringify(init.body) }),
        ...(init.signal ? { signal: init.signal } : {}),
      });
    } catch (error) {
      if (init.signal?.aborted) {
        throw new RemoteHostError('REQUEST_ABORTED', '云端请求已取消');
      }
      throw new RemoteHostError(
        'NETWORK_ERROR',
        '无法连接 Mira Cloud Pi，请检查网络后重试。',
        undefined,
        error,
      );
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw new RemoteHostError(
        'NETWORK_ERROR',
        '无法读取 Mira Cloud Pi 响应，请稍后重试。',
        response.status,
        error,
      );
    }
    let payload: unknown = null;
    if (text.trim().length > 0) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        throw new RemoteHostError(
          'INVALID_RESPONSE',
          'Mira Cloud Pi returned invalid JSON',
          response.status,
          text.slice(0, 512),
        );
      }
    }

    if (!response.ok) {
      const error = readErrorRecord(payload);
      if (response.status === 401 || response.status === 403) {
        this.credentials.invalidate?.();
      }
      const retryAfterMs =
        isRecord(payload) && isRecord(payload.error) &&
        typeof payload.error.retryAfterMs === 'number'
          ? payload.error.retryAfterMs
          : null;
      const message = messageForHttpFailure(
        response.status,
        error.code,
        retryAfterMs,
        error.message,
      );
      throw new RemoteHostError(
        error.code,
        message,
        response.status,
        payload,
      );
    }

    let data: unknown;
    try {
      data = payload === null ? undefined : unwrapEnvelope(payload);
    } catch (error) {
      if (error instanceof RemoteHostError) throw error;
      throw new RemoteHostError(
        'INVALID_RESPONSE',
        error instanceof Error
          ? error.message
          : 'Mira Cloud Pi returned an invalid response',
        response.status,
      );
    }
    try {
      return parse(data);
    } catch (error) {
      if (error instanceof RemoteHostError) throw error;
      throw new RemoteHostError(
        'INVALID_RESPONSE',
        error instanceof Error
          ? error.message
          : 'Mira Cloud Pi returned an invalid response',
        response.status,
      );
    }
  }
}

export type { CloudPiIssuedCredential };
