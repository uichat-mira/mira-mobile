import type { ChatAttachment } from '../chat/chatAttachment';
import type { PostSseRequest, PostSseSession, SseFrameMeta } from '../api/postSse';
import { openPostSse } from '../api/postSse';
import { RemoteHostError } from '../api/remoteHttp';
import type {
  ConversationRuntime,
  RuntimeAttachmentUploadOptions,
  RuntimeEvent,
  RuntimeUploadedAttachment,
} from '../runtime/conversationRuntime';
import type { ConversationModelOption } from '../runtime/conversationModelSelection';
import type { ChatMessage, Session } from '../types';
import type { CloudPiIssuedCredential } from './cloudPiCredentials';
import type { MobileAgentAdapter } from './mobileAgentAdapter';

/**
 * cloud-pi publishes one public origin for conversations, memory and the
 * existing Ask SSE transport. The service declaration freezes the resource as
 * `<origin>/v1`, so the runtime keeps that prefix in its base URL and every
 * request below is an ordinary path from this module's point of view.
 */

const RUN_ID_PATTERN = /^r-\d{8}T\d{6}-[a-z0-9]{6}$/u;
const CONVERSATION_ID_PATTERN = /^c-\d{8}T\d{6}-[a-z0-9]{6}$/u;
const CLOUD_AGENT_SESSION_PREFIX = 'cloud-pi::';

export interface CloudPiSessionScope {
  accountId: string;
  appId: string;
  serviceId: string;
  baseUrl: string;
  conversationId: string;
}

// A stored ID identifies an existing binding. Its resource is never used to
// construct a runtime. Older IDs cannot prove account or service ownership.
export const encodeCloudPiSessionId = (scope: CloudPiSessionScope): string =>
  CLOUD_AGENT_SESSION_PREFIX + [
    scope.accountId, scope.appId, scope.serviceId, scope.baseUrl, scope.conversationId,
  ].map(encodeURIComponent).join('::');

export const parseCloudPiSessionId = (sessionId: string): CloudPiSessionScope | null => {
  if (!sessionId.startsWith(CLOUD_AGENT_SESSION_PREFIX)) return null;
  const parts = sessionId.slice(CLOUD_AGENT_SESSION_PREFIX.length).split('::');
  if (parts.length !== 5 || parts.some(part => !part)) return null;
  try {
    const [accountId, appId, serviceId, baseUrl, conversationId] = parts.map(decodeURIComponent);
    if (!CONVERSATION_ID_PATTERN.test(conversationId)) return null;
    const scope = { accountId, appId, serviceId, baseUrl, conversationId };
    return encodeCloudPiSessionId(scope) === sessionId ? scope : null;
  } catch {
    return null;
  }
};

const MEMORY_ID_PATTERN = /^m-\d{8}T\d{6}-[a-z0-9]{6}$/u;
const ATTACHMENT_ID_PATTERN = /^att-\d{8}T\d{6}-[a-z0-9]{6}$/u;
const DEFAULT_RECONNECT_ATTEMPTS = 8;
const DEFAULT_RECONNECT_BASE_DELAY_MS = 500;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 8_000;
// Server contract v1: single upload cap and text extraction budget.
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const SUPPORTED_UPLOAD_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
]);
const SUPPORTED_UPLOAD_TEXT_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
]);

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
  modelId: string | null;
  createdAt: Date;
  updatedAt: Date;
  turnCount: number;
  lastRunId: string | null;
}

export interface CloudPiModel {
  modelId: string;
  name: string;
  provider: string;
  supportsVision: boolean;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  default: boolean;
}

export interface CloudPiModelList {
  models: CloudPiModel[];
  defaultModelId: string | null;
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
  attachmentIds: readonly string[];
  truncatedAttachmentIds: readonly string[];
}

export interface CloudPiUploadedAttachment extends RuntimeUploadedAttachment {
  sha256: string;
}

export interface CloudPiUploadPart {
  filename: string;
  mimeType: string;
  /** Exactly one of the payloads is set. */
  base64?: string;
  text?: string;
}

export interface CloudPiUploadRequest {
  url: string;
  token: string;
  part: CloudPiUploadPart;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export interface CloudPiUploadResponse {
  status: number;
  body: string;
}

export type CloudPiUploadTransport = (
  request: CloudPiUploadRequest,
) => Promise<CloudPiUploadResponse>;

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
  baseUrl: string;
  binding: Pick<CloudPiSessionScope, 'accountId' | 'appId' | 'serviceId'>;
  mobileAdapter: MobileAgentAdapter;
  credentials: CloudPiCredentialSource;
  /** Injected for tests; production uses the existing XHR SSE client. */
  openSse?: CloudPiSseTransport;
  /** Injected for tests; production uses the platform fetch. */
  fetch?: typeof fetch;
  /** Injected for tests; production uses react-native-blob-util multipart. */
  upload?: CloudPiUploadTransport;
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
    throw new Error('Conversation service address is not a valid URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Conversation service must use HTTPS');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(
      'Conversation service URL must not contain credentials, query, or hash',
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
          : 'Conversation service request failed',
    };
  }
  return {
    code: 'CLOUD_PI_REQUEST_FAILED',
    message: 'Conversation service request failed',
  };
};

const unwrapEnvelope = (value: unknown): unknown => {
  if (!isRecord(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Conversation service returned an invalid response',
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
      `Conversation service returned an invalid ${source} timestamp`,
    );
  }
  return new Date(value);
};

const parseRunId = (value: unknown, source: string): string => {
  if (typeof value !== 'string' || !RUN_ID_PATTERN.test(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      `Conversation service returned an invalid ${source} run id`,
    );
  }
  return value;
};

const parseConversationId = (value: unknown): string => {
  if (typeof value !== 'string' || !CONVERSATION_ID_PATTERN.test(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Conversation service returned an invalid conversation id',
    );
  }
  return value;
};

const parseMemoryId = (value: unknown): string => {
  if (typeof value !== 'string' || !MEMORY_ID_PATTERN.test(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Conversation service returned an invalid memory id',
    );
  }
  return value;
};

const parseAskRun = (value: unknown): CloudPiAskRun => {
  if (!isRecord(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Conversation service returned an invalid run response',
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
      'Conversation service returned an unsupported run status',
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
      'Conversation service returned an invalid conversation',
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
        : '云端对话',
    modelId:
      typeof value.modelId === 'string' && value.modelId.trim().length > 0
        ? value.modelId
        : null,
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
      'Conversation service returned an invalid conversation list',
    );
  }
  return value.conversations.map(parseConversation);
};

const parseMessages = (value: unknown): ChatMessage[] => {
  if (!isRecord(value) || !Array.isArray(value.messages)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Conversation service returned an invalid message history',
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
        'Conversation service returned an invalid message',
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
      'Conversation service returned an invalid message response',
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
      'Conversation service returned an invalid message id',
    );
  }
  const attachmentIds = optionalAttachmentIds(value.attachmentIds, 'attachmentIds');
  const truncatedAttachmentIds = optionalAttachmentIds(
    value.truncatedAttachmentIds,
    'truncatedAttachmentIds',
  );
  return {
    conversationId,
    userMessageId: value.userMessageId,
    assistantMessageId: value.assistantMessageId,
    runId: parseRunId(value.runId, 'create'),
    attachmentIds,
    truncatedAttachmentIds,
  };
};

const optionalAttachmentIds = (
  value: unknown,
  source: string,
): readonly string[] => {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every(
      (item) => typeof item === 'string' && ATTACHMENT_ID_PATTERN.test(item),
    )
  ) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      `Conversation service returned invalid ${source}`,
    );
  }
  return [...value];
};

const parseModels = (value: unknown): CloudPiModelList => {
  if (!isRecord(value) || !Array.isArray(value.models)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Conversation service returned an invalid model list',
    );
  }
  const models = value.models.map((raw): CloudPiModel => {
    if (!isRecord(raw) || typeof raw.modelId !== 'string' || !raw.modelId.trim()) {
      throw new RemoteHostError(
        'INVALID_RESPONSE',
        'Conversation service returned an invalid model entry',
      );
    }
    return {
      modelId: raw.modelId.trim(),
      name:
        typeof raw.name === 'string' && raw.name.trim().length > 0
          ? raw.name
          : raw.modelId.trim(),
      provider: typeof raw.provider === 'string' ? raw.provider : '',
      supportsVision: raw.supportsVision === true,
      contextWindow:
        typeof raw.contextWindow === 'number' &&
        Number.isSafeInteger(raw.contextWindow) &&
        raw.contextWindow > 0
          ? raw.contextWindow
          : null,
      maxOutputTokens:
        typeof raw.maxOutputTokens === 'number' &&
        Number.isSafeInteger(raw.maxOutputTokens) &&
        raw.maxOutputTokens > 0
          ? raw.maxOutputTokens
          : null,
      default: raw.default === true,
    };
  });
  return {
    models,
    defaultModelId:
      typeof value.defaultModelId === 'string' &&
      value.defaultModelId.trim().length > 0
        ? value.defaultModelId
        : null,
  };
};

const parseUploadedAttachment = (value: unknown): CloudPiUploadedAttachment => {
  const data = unwrapEnvelope(value);
  if (!isRecord(data)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Conversation service returned an invalid attachment',
    );
  }
  if (
    typeof data.attachmentId !== 'string' ||
    !ATTACHMENT_ID_PATTERN.test(data.attachmentId) ||
    typeof data.mimeType !== 'string' ||
    data.mimeType.length === 0 ||
    (data.kind !== 'image' && data.kind !== 'text') ||
    typeof data.size !== 'number' ||
    !Number.isSafeInteger(data.size) ||
    data.size < 0 ||
    typeof data.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(data.sha256) ||
    (data.filename !== null && typeof data.filename !== 'string') ||
    typeof data.createdAt !== 'string'
  ) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Conversation service returned an invalid attachment',
    );
  }
  return {
    attachmentId: data.attachmentId,
    mimeType: data.mimeType,
    kind: data.kind,
    size: data.size,
    filename: data.filename,
    sha256: data.sha256,
    createdAt: data.createdAt,
  };
};

const parseMemoryList = (value: unknown): CloudPiMemoryEntry[] => {
  if (!isRecord(value) || !Array.isArray(value.memory)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Conversation service returned an invalid memory list',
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
        'Conversation service returned an invalid memory entry',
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
      'Conversation service returned an invalid SSE event',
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
      'Conversation service returned an event without a valid sequence',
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
          'Conversation service returned a delta without text',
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
            : 'Conversation service stream failed',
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
  switch (code.trim().toUpperCase()) {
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
      return '云端应用授权已失效，请重新授权。';
    case 'NOT_FOUND':
      return '这个会话已不存在或无法访问，请返回会话列表重新选择。';
    case 'CONFLICT':
      return '这个会话正在回答，请先停止或等待完成。';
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

const normalizeUploadMimeType = (value: string): string =>
  (value.split(';', 1)[0] ?? '').trim().toLowerCase();

const validateUploadMimeType = (attachment: ChatAttachment): string => {
  const mimeType = normalizeUploadMimeType(attachment.mimeType);
  if (attachment.kind === 'image') {
    if (!SUPPORTED_UPLOAD_IMAGE_TYPES.has(mimeType)) {
      throw new RemoteHostError(
        'CLOUD_PI_ATTACHMENT_UNSUPPORTED',
        '云端应用不支持这种图片格式，请选择 PNG、JPEG 或 WebP 图片。',
      );
    }
    return mimeType;
  }
  if (!SUPPORTED_UPLOAD_TEXT_TYPES.has(mimeType)) {
    throw new RemoteHostError(
      'CLOUD_PI_ATTACHMENT_UNSUPPORTED',
      '云端应用目前只支持 TXT、Markdown、CSV 或 JSON 文本文件。',
    );
  }
  return mimeType;
};

const imageBase64Payload = (attachment: ChatAttachment): string => {
  const match =
    typeof attachment.dataUrl === 'string'
      ? /^data:[^;,]+;base64,(.+)$/su.exec(attachment.dataUrl)
      : null;
  if (!match || match[1].length === 0) {
    throw new RemoteHostError(
      'CLOUD_PI_ATTACHMENT_INVALID',
      '无法读取这张图片，请重新选择后重试。',
    );
  }
  return match[1];
};

const uploadPartFor = (attachment: ChatAttachment): CloudPiUploadPart => {
  const mimeType = validateUploadMimeType(attachment);
  if (attachment.kind === 'image') {
    return {
      filename: attachment.name,
      mimeType,
      base64: imageBase64Payload(attachment),
    };
  }
  if (typeof attachment.text !== 'string' || attachment.text.length === 0) {
    throw new RemoteHostError(
      'CLOUD_PI_ATTACHMENT_INVALID',
      '这个文件没有可读取的文本内容，请重新选择。',
    );
  }
  return {
    filename: attachment.name,
    mimeType,
    text: attachment.text,
  };
};

const validateAttachmentForUpload = (attachment: ChatAttachment): void => {
  validateUploadMimeType(attachment);
  if (attachment.size > MAX_ATTACHMENT_BYTES) {
    throw new RemoteHostError(
      'CLOUD_PI_ATTACHMENT_TOO_LARGE',
      '附件超过 8 MB，请选择更小的文件。',
    );
  }
  if (
    attachment.kind === 'file' &&
    attachment.size > MAX_TEXT_ATTACHMENT_BYTES
  ) {
    throw new RemoteHostError(
      'CLOUD_PI_ATTACHMENT_TOO_LARGE',
      '文本文件超过 2 MB，请选择更小的文件。',
    );
  }
};

const messageForUploadFailure = (status: number, code: string): string => {
  if (code === 'UNAUTHENTICATED' || status === 401) {
    return '云端应用授权已失效，请重新完成授权后重试上传。';
  }
  if (status === 413 || code === 'PAYLOAD_TOO_LARGE') {
    return '附件超过云端应用大小限制（图片 8 MB、文本 2 MB），请选择更小的文件。';
  }
  if (status === 415 || code === 'UNSUPPORTED_MEDIA_TYPE') {
    return '云端应用不支持这种文件类型，只支持 PNG/JPEG/WebP 图片和 TXT/Markdown/CSV/JSON 文本。';
  }
  if (status === 404 || code === 'NOT_FOUND') {
    return '这个会话已不存在，请返回会话列表重新选择。';
  }
  if (status === 403 || code === 'FORBIDDEN') {
    return '当前账号没有上传附件的权限，请重新完成云端应用授权。';
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    return '上传过于频繁，请稍后重试。';
  }
  if (status >= 500) return '云端应用暂时无法接收附件，请稍后重试。';
  return '附件上传请求无效，请重新选择文件后重试。';
};

const messageForModelSelectionFailure = (
  status: number,
  code: string,
): string => {
  if (code === 'UNAUTHENTICATED' || status === 401) {
    return '云端应用授权已失效，请重新完成授权。';
  }
  if (status === 400 || code === 'INVALID_REQUEST') {
    return '所选模型不可用，请重新选择模型。';
  }
  if (status === 403 || code === 'FORBIDDEN') {
    return '所选模型已被停用，请选择其他可用模型。';
  }
  if (status === 404 || code === 'NOT_FOUND') {
    return '这个会话已不存在，请返回会话列表重新选择。';
  }
  if (status >= 500) return '云端应用暂时无法切换模型，请稍后重试。';
  return '暂时无法切换模型，请稍后重试。';
};

const defaultUploadTransport: CloudPiUploadTransport = async (request) => {
  // Loaded lazily so Jest and non-native hosts do not parse the native module
  // while importing the cloud runtime.
  const module = require('react-native-blob-util') as typeof import('react-native-blob-util');
  if (request.signal?.aborted) {
    throw new RemoteHostError('REQUEST_ABORTED', '附件上传已取消');
  }
  const task = module.fetch(
    'POST',
    request.url,
    {
      Accept: 'application/json',
      Authorization: `Bearer ${request.token}`,
    },
    [
      {
        name: 'file',
        filename: request.part.filename,
        type: request.part.mimeType,
        data:
          request.part.base64 !== undefined
            ? { base64: request.part.base64 }
            : { text: request.part.text ?? '' },
      },
    ],
  );
  task.uploadProgress((sent, total) => {
    if (total <= 0) return;
    request.onProgress?.(Math.max(0, Math.min(1, sent / total)));
  });
  const abort = () => {
    void task.cancel();
  };
  request.signal?.addEventListener('abort', abort, { once: true });
  try {
    const response = await task;
    return { status: response.info().status, body: await response.text() };
  } catch (error) {
    if (request.signal?.aborted) {
      throw new RemoteHostError('REQUEST_ABORTED', '附件上传已取消');
    }
    throw error;
  } finally {
    request.signal?.removeEventListener('abort', abort);
  }
};

const toSession = (
  conversation: CloudPiConversation,
  id: string = conversation.conversationId,
): Session => ({
  id,
  title: conversation.title,
  updatedAt: conversation.updatedAt,
  source: 'cloud-pi',
  providerName: null,
  providerModel: conversation.modelId,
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
  readonly mobileAdapter: MobileAgentAdapter;
  private readonly binding: CloudPiRuntimeOptions['binding'];
  private readonly lifetime = new AbortController();
  private readonly credentials: CloudPiCredentialSource;
  private readonly openSse: CloudPiSseTransport;
  private readonly fetchImpl: typeof fetch;
  private readonly uploadTransport: CloudPiUploadTransport;
  private readonly now: () => number;
  private readonly delay: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly maxReconnectAttempts: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private active: ActiveRun | null = null;
  private readonly uploadControllers = new Set<AbortController>();
  /**
   * Composer attachments for the current process, keyed by the server user
   * message id. Text and image payloads stay in memory; they are never written
   * to storage or sent back as history.
   */
  private readonly transientAttachments = new Map<string, ChatAttachment[]>();

  constructor(options: CloudPiRuntimeOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.binding = options.binding;
    this.mobileAdapter = options.mobileAdapter;
    this.credentials = options.credentials;
    this.openSse = options.openSse ?? openPostSse;
    this.fetchImpl = options.fetch ?? fetch;
    this.uploadTransport = options.upload ?? defaultUploadTransport;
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
        '会话标题最多 80 个字符。',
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
    return this.toSession(conversation);
  }

  async listSessions(): Promise<Session[]> {
    const credential = await this.acquireCredential();
    const conversations = await this.requestJson(
      '/conversations?limit=50',
      { method: 'GET', token: credential.token },
      parseConversationList,
    );
    return conversations
      .map(conversation => this.toSession(conversation))
      .sort(
        (left, right) => right.updatedAt.getTime() - left.updatedAt.getTime(),
      );
  }

  async getSession(sessionId: string): Promise<Session> {
    const conversationId = this.rawConversationId(sessionId);
    const credential = await this.acquireCredential();
    const conversation = await this.requestJson(
      `/conversations/${encodeURIComponent(conversationId)}`,
      { method: 'GET', token: credential.token },
      parseConversation,
    );
    return this.toSession(conversation);
  }

  async getMessages(sessionId: string): Promise<ChatMessage[]> {
    const conversationId = this.rawConversationId(sessionId);
    const credential = await this.acquireCredential();
    const messages = await this.requestJson(
      `/conversations/${encodeURIComponent(conversationId)}/messages?limit=100`,
      { method: 'GET', token: credential.token },
      parseMessages,
    );
    return messages.map((message) => {
      const transient = this.transientAttachments.get(
        this.transientKey(sessionId, message.id),
      );
      return transient && transient.length > 0
        ? { ...message, transientAttachments: transient }
        : message;
    });
  }

  async listModels(): Promise<CloudPiModelList> {
    this.requireCapability('models');
    const credential = await this.acquireCredential();
    return this.requestJson(
      '/models',
      { method: 'GET', token: credential.token },
      parseModels,
    );
  }

  async listConversationModels(
    sessionId: string,
  ): Promise<ConversationModelOption[]> {
    this.requireCapability('models');
    const conversationId = this.rawConversationId(sessionId);
    const credential = await this.acquireCredential();
    const [models, conversation] = await Promise.all([
      this.requestJson(
        '/models',
        { method: 'GET', token: credential.token },
        parseModels,
      ),
      this.requestJson(
        `/conversations/${encodeURIComponent(conversationId)}`,
        { method: 'GET', token: credential.token },
        parseConversation,
      ),
    ]);
    const selectedModelId = conversation.modelId ?? models.defaultModelId;
    return models.models.map((model) => ({
      id: model.modelId,
      label: model.name,
      detail: [model.provider, model.supportsVision ? '支持图片' : '仅文本']
        .filter(Boolean)
        .join(' · '),
      selected: model.modelId === selectedModelId,
      supportsVision: model.supportsVision,
    }));
  }

  async selectConversationModel(
    sessionId: string,
    modelId: string,
  ): Promise<void> {
    this.requireCapability('models');
    const conversationId = this.rawConversationId(sessionId);
    const normalized = modelId.trim();
    if (normalized.length === 0 || normalized.length > 200) {
      throw new RemoteHostError(
        'CLOUD_PI_MODEL_SELECTION_FAILED',
        '所选模型不可用，请重新选择模型。',
      );
    }
    const credential = await this.acquireCredential();
    let conversation: CloudPiConversation;
    try {
      conversation = await this.requestJson(
        `/conversations/${encodeURIComponent(conversationId)}`,
        {
          method: 'PATCH',
          token: credential.token,
          body: { modelId: normalized },
        },
        parseConversation,
      );
    } catch (error) {
      if (error instanceof RemoteHostError && error.status !== undefined) {
        throw new RemoteHostError(
          'CLOUD_PI_MODEL_SELECTION_FAILED',
          messageForModelSelectionFailure(error.status, error.code),
          error.status,
          error,
        );
      }
      throw error;
    }
    if (conversation.modelId !== null && conversation.modelId !== normalized) {
      throw new RemoteHostError(
        'INVALID_RESPONSE',
        '云端应用返回了与所选不一致的模型，请重新打开会话确认。',
      );
    }
  }

  async uploadAttachment(
    sessionId: string,
    attachment: ChatAttachment,
    options: RuntimeAttachmentUploadOptions = {},
  ): Promise<CloudPiUploadedAttachment> {
    this.requireCapability('attachments');
    const conversationId = this.rawConversationId(sessionId);
    validateAttachmentForUpload(attachment);
    const part = uploadPartFor(attachment);
    const controller = new AbortController();
    const { signal } = controller;
    const cancel = () => controller.abort();
    if (options.signal?.aborted) cancel();
    else options.signal?.addEventListener('abort', cancel);
    this.uploadControllers.add(controller);
    try {
      if (signal?.aborted) {
        throw new RemoteHostError('REQUEST_ABORTED', '附件上传已取消');
      }
      const credential = await this.acquireCredential(signal);
      options.onProgress?.(0);
      this.assertLive(signal);
      let response: CloudPiUploadResponse;
      try {
        response = await this.uploadTransport({
          url: `${this.baseUrl}/conversations/${encodeURIComponent(
            conversationId,
          )}/attachments`,
          token: credential.token,
          part,
          ...(options.onProgress ? { onProgress: options.onProgress } : {}),
          signal,
        });
      } catch (error) {
        if (
          signal?.aborted ||
          (error instanceof RemoteHostError &&
            error.code === 'REQUEST_ABORTED') ||
          (isRecord(error) && error.code === 'ECANCELED')
        ) {
          throw new RemoteHostError('REQUEST_ABORTED', '附件上传已取消');
        }
        if (error instanceof RemoteHostError) throw error;
        throw new RemoteHostError(
          'NETWORK_ERROR',
          '附件上传失败，请检查网络后重试。',
          undefined,
          error,
        );
      }
      this.assertLive(signal);
      if (response.status < 200 || response.status >= 300) {
        let payload: unknown = null;
        try {
          payload = response.body.trim() ? JSON.parse(response.body) : null;
        } catch {
          payload = null;
        }
        const error = readErrorRecord(payload);
        if (response.status === 401 || response.status === 403) {
          this.credentials.invalidate?.();
        }
        throw new RemoteHostError(
          error.code,
          messageForUploadFailure(response.status, error.code),
          response.status,
          payload,
        );
      }
      let payload: unknown = null;
      if (response.body.trim().length > 0) {
        try {
          payload = JSON.parse(response.body) as unknown;
        } catch {
          throw new RemoteHostError(
            'INVALID_RESPONSE',
            '云端应用返回了无法解析的附件响应。',
            response.status,
          );
        }
      }
      const uploaded = parseUploadedAttachment(payload);
      options.onProgress?.(1);
      return uploaded;
    } finally {
      options.signal?.removeEventListener('abort', cancel);
      this.uploadControllers.delete(controller);
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    const conversationId = this.rawConversationId(sessionId);
    const credential = await this.acquireCredential();
    try {
      await this.requestJson(
        `/conversations/${encodeURIComponent(conversationId)}`,
        { method: 'DELETE', token: credential.token },
        () => undefined,
      );
    } catch (error) {
      // A missing conversation is already in the requested state. Every other
      // failure remains visible so local UI cannot pretend a deletion worked.
      if (error instanceof RemoteHostError && error.code === 'NOT_FOUND') {
        this.clearTransientAttachments(sessionId);
        return;
      }
      throw error;
    }
    this.clearTransientAttachments(sessionId);
  }

  async listMemory(limit = 200): Promise<CloudPiMemoryEntry[]> {
    this.requireCapability('memory');
    const credential = await this.acquireCredential();
    const capped = Math.max(1, Math.min(200, Math.floor(limit)));
    return this.requestJson(
      `/memory?limit=${capped}`,
      { method: 'GET', token: credential.token },
      parseMemoryList,
    );
  }

  async deleteMemory(memoryId: string): Promise<void> {
    this.requireCapability('memory');
    if (!MEMORY_ID_PATTERN.test(memoryId)) {
      throw new RemoteHostError(
        'CLOUD_PI_INVALID_MEMORY',
        '云端应用记忆编号无效。',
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
    const conversationId = this.rawConversationId(sessionId);
    if (input.trim().length === 0) {
      throw new RemoteHostError(
        'CLOUD_PI_INVALID_REQUEST',
        '请输入要发给云端应用的内容。',
      );
    }
    const attachments = options?.attachments ?? [];
    if (attachments.length) {
      this.requireCapability('attachments');
      const images = attachments.filter(item => item.kind === 'image');
      if (
        images.length > this.mobileAdapter.maxImages ||
        images.reduce((sum, image) => sum + image.size, 0) > this.mobileAdapter.maxFileBytes
      ) {
        throw new RemoteHostError('CLOUD_PI_INVALID_REQUEST', '图片数量或总大小超过限制。');
      }
      for (const attachment of attachments) validateAttachmentForUpload(attachment);
    }
    this.cancelActiveRun();
    // Register before the first await so a switch or stop can also abort the
    // initial ticket request and prevent a late message from being committed.
    const controller = new AbortController();
    const active: ActiveRun = {
      controller,
      token: '',
      runId: null,
      sse: null,
      cancelled: false,
      cancelSent: false,
    };
    this.active = active;

    let runId: string;
    try {
      active.token = (await this.acquireCredential(controller.signal)).token;
      this.assertLive(controller.signal);
      const uploadedAttachments: ChatAttachment[] = [];
      for (const attachment of attachments) {
        const existingId =
          attachment.remoteId && ATTACHMENT_ID_PATTERN.test(attachment.remoteId)
            ? attachment.remoteId
            : null;
        if (existingId) {
          uploadedAttachments.push({ ...attachment, remoteId: existingId });
          continue;
        }
        const uploaded = await this.uploadAttachment(sessionId, attachment, {
          signal: controller.signal,
        });
        uploadedAttachments.push({
          ...attachment,
          remoteId: uploaded.attachmentId,
        });
      }

      const created = await this.requestJson(
        `/conversations/${encodeURIComponent(conversationId)}/messages`,
        {
          method: 'POST',
          token: active.token,
          signal: controller.signal,
          body: {
            content: input,
            ...(options?.messageId &&
            options.messageId.length > 0 &&
            options.messageId.length <= 128
              ? { clientRequestId: options.messageId }
              : {}),
            ...(uploadedAttachments.length > 0
              ? {
                  attachmentIds: uploadedAttachments.map(
                    (attachment) => attachment.remoteId,
                  ),
                }
              : {}),
          },
        },
        parseAppendMessage,
      );
      this.assertLive();
      runId = created.runId;
      active.runId = runId;
      this.rememberTransientAttachments(
        sessionId,
        created,
        uploadedAttachments,
      );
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

    return this.streamRun(runId, active.token, active);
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
          this.assertLive(controller.signal);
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
              '云端应用授权已失效，请重新授权。',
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

  dispose(): void {
    this.lifetime.abort();
    this.cancelActiveRun();
    this.active = null;
    this.transientAttachments.clear();
  }

  cancelActiveRun(): void {
    for (const controller of this.uploadControllers) {
      controller.abort();
    }
    this.uploadControllers.clear();
    const active = this.active;
    if (!active) return;
    active.cancelled = true;
    active.controller.abort();
    active.sse?.abort();
    this.sendCancel(active);
  }

  private sendCancel(active: ActiveRun): void {
    const runId = active.runId;
    if (!runId || active.cancelSent || this.lifetime.signal.aborted) return;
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

  private transientKey(sessionId: string, messageId: string): string {
    return `${sessionId}\u0000${messageId}`;
  }

  private rememberTransientAttachments(
    sessionId: string,
    created: CloudPiAppendMessageResult,
    uploaded: readonly ChatAttachment[],
  ): void {
    if (uploaded.length === 0) return;
    const truncated = new Set(created.truncatedAttachmentIds);
    const byId = new Map(
      uploaded
        .filter(
          (attachment): attachment is ChatAttachment & { remoteId: string } =>
            typeof attachment.remoteId === 'string',
        )
        .map((attachment) => [attachment.remoteId, attachment]),
    );
    const ordered =
      created.attachmentIds.length > 0
        ? created.attachmentIds.flatMap((attachmentId) => {
            const attachment = byId.get(attachmentId);
            return attachment ? [attachment] : [];
          })
        : uploaded;
    this.transientAttachments.set(
      this.transientKey(sessionId, created.userMessageId),
      ordered.map((attachment) =>
        attachment.remoteId && truncated.has(attachment.remoteId)
          ? { ...attachment, truncated: true }
          : attachment,
      ),
    );
    // Keep only the most recent turns' attachment payloads. Older history can
    // still render its text; it must not pin unbounded file contents.
    while (this.transientAttachments.size > 50) {
      const oldest = this.transientAttachments.keys().next().value;
      if (typeof oldest !== 'string') break;
      this.transientAttachments.delete(oldest);
    }
  }

  private clearTransientAttachments(sessionId: string): void {
    const prefix = `${sessionId}\u0000`;
    for (const key of this.transientAttachments.keys()) {
      if (key.startsWith(prefix)) this.transientAttachments.delete(key);
    }
  }

  private toSession(conversation: CloudPiConversation): Session {
    return toSession(conversation, encodeCloudPiSessionId({
      ...this.binding, baseUrl: this.baseUrl, conversationId: conversation.conversationId,
    }));
  }

  private ownedConversation(sessionId: string): string | null {
    const scope = parseCloudPiSessionId(sessionId);
    if (!scope || this.lifetime.signal.aborted ||
        scope.accountId !== this.binding.accountId ||
        scope.appId !== this.binding.appId ||
        scope.serviceId !== this.binding.serviceId ||
        scope.baseUrl !== this.baseUrl) return null;
    return scope.conversationId;
  }

  ownsSession(sessionId: string): boolean {
    return this.ownedConversation(sessionId) !== null;
  }

  private rawConversationId(sessionId: string): string {
    const id = this.ownedConversation(sessionId);
    if (!id) {
      throw new RemoteHostError(
        'CLOUD_PI_INVALID_CONVERSATION',
        '会话与当前账号或服务不匹配，请返回会话列表重新选择。',
      );
    }
    return id;
  }

  private requireCapability(feature: 'models' | 'memory' | 'attachments'): void {
    if (!this.mobileAdapter[feature]) {
      throw new RemoteHostError('CLOUD_PI_UNSUPPORTED', '当前应用不支持此操作。');
    }
  }

  private assertLive(signal?: AbortSignal): void {
    if (this.lifetime.signal.aborted || signal?.aborted) {
      throw new RemoteHostError('REQUEST_ABORTED', '云端请求已取消');
    }
  }

  private async acquireCredential(
    signal?: AbortSignal,
  ): Promise<CloudPiRunCredential> {
    try {
      this.assertLive(signal);
      const credential = await this.credentials.acquire(signal ?? this.lifetime.signal);
      this.assertLive(signal);
      if (
        credential.accountId !== this.binding.accountId ||
        credential.token.trim().length === 0 ||
        credential.resource !== this.baseUrl ||
        !(Date.parse(credential.expiresAt) > this.now())
      ) {
        throw new RemoteHostError(
          'CLOUD_PI_CREDENTIAL_INVALID',
          '云端应用授权凭证无效，请重新授权。',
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
        '暂时无法获取云端应用授权，请稍后重试。',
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
    const signal = init.signal ?? this.lifetime.signal;
    this.assertLive(signal);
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
        signal,
      });
    } catch (error) {
      if (signal.aborted) {
        throw new RemoteHostError('REQUEST_ABORTED', '云端请求已取消');
      }
      throw new RemoteHostError(
        'NETWORK_ERROR',
        '无法连接云端应用，请检查网络后重试。',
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
        '无法读取云端应用响应，请稍后重试。',
        response.status,
        error,
      );
    }
    // If the user stopped an already-committed message, retain the returned
    // run ID for best-effort cancellation, except after the binding is gone.
    this.assertLive();
    let payload: unknown = null;
    if (text.trim().length > 0) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        throw new RemoteHostError(
          'INVALID_RESPONSE',
          'Conversation service returned invalid JSON',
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
          : 'Conversation service returned an invalid response',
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
          : 'Conversation service returned an invalid response',
        response.status,
      );
    }
  }
}

export type { CloudPiIssuedCredential };
