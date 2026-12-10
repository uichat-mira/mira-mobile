import type { ChatAttachment } from '../chat/chatAttachment';
import type { PostSseRequest, PostSseSession, SseFrameMeta } from '../api/postSse';
import { openPostSse } from '../api/postSse';
import { RemoteHostError } from '../api/remoteHttp';
import type {
  ConversationRuntime,
  RuntimeEvent,
} from '../runtime/conversationRuntime';
import type { ChatMessage, Session } from '../types';
import { useCloudAccountStore } from './cloudAccountStore';
import {
  cloudSessionStore,
  type CloudSessionStore,
} from './cloudSessionStore';

/**
 * The Caddy entry owned by cloud-pi intentionally exposes only the enumerated
 * `/agent-control/*` routes on the existing Cloud Auth origin. The runtime keeps
 * the prefix in its base URL so every request below is an ordinary `/v1/...`
 * path from this module's point of view.
 */
export const CLOUD_PI_BASE_URL =
  'https://cloud-auth.tomzlab.cn/agent-control';

const ASK_RUN_ID_PATTERN = /^r-\d{8}T\d{6}-[a-z0-9]{6}$/u;
const DEFAULT_RECONNECT_ATTEMPTS = 8;
const DEFAULT_RECONNECT_BASE_DELAY_MS = 500;
const DEFAULT_RECONNECT_MAX_DELAY_MS = 8_000;

export type CloudPiSseEvent =
  | { type: 'meta'; seq: number }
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

export type CloudPiSseTransport = <T>(
  request: PostSseRequest<T>,
) => PostSseSession<T>;

export interface CloudPiRuntimeOptions {
  baseUrl?: string;
  sessionStore?: Pick<CloudSessionStore, 'load'>;
  /** Injected for tests; production uses the existing XHR SSE client. */
  openSse?: CloudPiSseTransport;
  /** Injected for tests; production uses the platform fetch. */
  fetch?: typeof fetch;
  now?: () => number;
  delay?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Refresh the existing Cloud account state after a confirmed 401. */
  invalidateSession?: () => void | Promise<void>;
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
  // The local API's JSON envelope is authoritative, but accepting a bare
  // payload keeps this adapter usable with the frozen contract fixtures.
  return value;
};

const normalizeFinishReason = (value: string | null): string =>
  value && value.length > 0 ? value : 'stop';

const parseRunId = (value: unknown, source: string): string => {
  if (!isRecord(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      `Mira Cloud Pi returned an invalid ${source} response`,
    );
  }
  const runId = value.runId;
  if (typeof runId !== 'string' || runId.length === 0) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi did not return a run id',
    );
  }
  // The frozen contract requires this shape. Rejecting it here keeps a
  // malformed id out of every subsequent URL instead of relying on encoding.
  if (!ASK_RUN_ID_PATTERN.test(runId)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid run id',
    );
  }
  return runId;
};

const parseAskRun = (value: unknown): CloudPiAskRun => {
  if (!isRecord(value)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid run response',
    );
  }
  const runId = typeof value.runId === 'string' ? value.runId : '';
  if (!runId || !ASK_RUN_ID_PATTERN.test(runId)) {
    throw new RemoteHostError(
      'INVALID_RESPONSE',
      'Mira Cloud Pi returned an invalid run id',
    );
  }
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

const inferEventType = (value: Record<string, unknown>): string | null => {
  if (typeof value.text === 'string') return 'delta';
  if (typeof value.code === 'string') return 'error';
  if (Object.prototype.hasOwnProperty.call(value, 'finishReason')) return 'done';
  if (value.v === 1 || typeof value.runId === 'string') return 'meta';
  return null;
};

/**
 * Parse one cloud-pi SSE payload. The SSE `event:` name is authoritative when
 * present; data-shape inference exists only for fixtures that omit it.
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
    case 'meta':
      return { type: 'meta', seq };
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
      return 'Mira Cloud 登录已失效，请重新登录后重试。';
    case 'NOT_FOUND':
      return '这次云端回答已不存在或无法访问。';
    case 'INVALID_REQUEST':
      return '云端回答请求无效，请修改问题后重试。';
    case 'UPSTREAM_FAILED':
      return '云端回答暂时不可用，请稍后重试。';
    default:
      return '云端回答暂时失败，请稍后重试。';
  }
};

const isAbortError = (error: unknown): boolean =>
  error instanceof RemoteHostError && error.code === 'REQUEST_ABORTED';

const isExpiredError = (error: unknown): boolean =>
  error instanceof RemoteHostError &&
  (error.code === 'EVENTS_EXPIRED' ||
    readErrorRecord(error.details).code === 'EVENTS_EXPIRED');

const isRetryableError = (error: unknown): boolean => {
  if (!(error instanceof RemoteHostError)) return false;
  if (error.code === 'NETWORK_ERROR' || error.code === 'STREAM_TIMEOUT') {
    return true;
  }
  if (error.code === 'CLOUD_PI_STREAM_INCOMPLETE') return true;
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

/**
 * ConversationRuntime adapter for cloud-pi Ask + SSE v1.
 *
 * The runtime owns only wire mapping: cloud-pi continues to own run state,
 * event sequence, cancellation and terminal facts. It deliberately exposes no
 * thread list/history because Ask v1 is a single-turn protocol.
 */
export class CloudPiRuntime implements ConversationRuntime {
  readonly kind = 'remote-host' as const;
  readonly supportsAgent = false;

  private readonly baseUrl: string;
  private readonly sessionStore: Pick<CloudSessionStore, 'load'>;
  private readonly openSse: CloudPiSseTransport;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly delay: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly invalidateSession: () => void | Promise<void>;
  private readonly maxReconnectAttempts: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private active: ActiveRun | null = null;

  constructor(options: CloudPiRuntimeOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? CLOUD_PI_BASE_URL);
    this.sessionStore = options.sessionStore ?? cloudSessionStore;
    this.openSse = options.openSse ?? openPostSse;
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.delay = options.delay ?? waitFor;
    this.invalidateSession =
      options.invalidateSession ??
      (() => {
        useCloudAccountStore
          .getState()
          .refresh()
          .catch(() => undefined);
      });
    this.maxReconnectAttempts =
      options.maxReconnectAttempts ?? DEFAULT_RECONNECT_ATTEMPTS;
    this.reconnectBaseDelayMs =
      options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_DELAY_MS;
    this.reconnectMaxDelayMs =
      options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_DELAY_MS;
  }

  async listSessions(): Promise<Session[]> {
    // Ask v1 has no cloud thread directory. Returning an empty list is honest:
    // the chat UI must not invent persistent conversations for this runtime.
    return [];
  }

  async getMessages(_sessionId: string): Promise<ChatMessage[]> {
    return [];
  }

  async deleteSession(_sessionId: string): Promise<void> {
    // No cloud-pi Ask state belongs to Mobile, so there is nothing to delete.
  }

  async sendMessage(
    _sessionId: string,
    input: string,
    options?: { messageId?: string; attachments?: readonly ChatAttachment[] },
  ): Promise<AsyncIterable<RuntimeEvent>> {
    this.cancelActiveRun();
    const token = await this.loadCredential();
    const controller = new AbortController();
    const active: ActiveRun = {
      controller,
      token,
      runId: null,
      sse: null,
      cancelled: false,
      cancelSent: false,
    };
    this.active = active;

    let runId: string;
    try {
      const created = await this.requestJson(
        '/v1/ask',
        {
          method: 'POST',
          token,
          signal: controller.signal,
          body: {
            prompt: input,
            ...(options?.messageId &&
            options.messageId.length > 0 &&
            options.messageId.length <= 128
              ? { clientRequestId: options.messageId }
              : {}),
          },
        },
        value => parseRunId(value, 'create'),
      );
      runId = created;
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

    return this.streamRun(runId, token, active);
  }

  private async *streamRun(
    runId: string,
    token: string,
    active: ActiveRun,
  ): AsyncIterable<RuntimeEvent> {
    const controller = active.controller;
    let lastSeq = 0;
    let attempt = 0;
    let accumulated = '';
    try {
      while (!active.cancelled && !controller.signal.aborted) {
        let sse: PostSseSession<CloudPiSseEvent> | null = null;
        try {
          sse = this.openSse<CloudPiSseEvent>({
            hostUrl: this.baseUrl,
            path: `/v1/ask/${encodeURIComponent(runId)}/events`,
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
                token,
                accumulated,
                active,
              );
              return;
            }

            if (
              event.code === 'UNAUTHENTICATED' ||
              event.code === 'FORBIDDEN'
            ) {
              await this.rejectSession();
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
            yield* this.recoverTerminal(
              runId,
              token,
              accumulated,
              active,
            );
            return;
          }
          if (
            error instanceof RemoteHostError &&
            error.status === 401
          ) {
            await this.rejectSession();
            throw new RemoteHostError(
              'CLOUD_RELAY_SESSION_REJECTED',
              'Mira Cloud 登录已失效，请重新登录后重试。',
              401,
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
    this.cancelRemoteRun(runId, active.token).catch(() => undefined);
  }

  private async cancelRemoteRun(runId: string, token: string): Promise<void> {
    try {
      await this.requestJson(
        `/v1/ask/${encodeURIComponent(runId)}/cancel`,
        { method: 'POST', token },
        () => undefined,
      );
    } catch {
      // The local stream is already stopped. Cancellation is best-effort and
      // must not surface as a second chat failure or leave a spinner behind.
    }
  }

  private async *recoverTerminal(
    runId: string,
    token: string,
    accumulated: string,
    active: ActiveRun,
  ): AsyncIterable<RuntimeEvent> {
    const run = await this.requestJson(
      `/v1/ask/${encodeURIComponent(runId)}`,
      { method: 'GET', token },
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

  private async loadCredential(): Promise<string> {
    let stored;
    try {
      stored = await this.sessionStore.load();
    } catch {
      throw new RemoteHostError(
        'CLOUD_RELAY_SESSION_REQUIRED',
        '无法读取 Mira Cloud 登录状态，请重新登录。',
        401,
      );
    }
    if (!stored) {
      throw new RemoteHostError(
        'CLOUD_RELAY_SESSION_REQUIRED',
        '请先登录 Mira Cloud 账号后再使用云端回答。',
        401,
      );
    }
    if (Date.parse(stored.expiresAt) <= this.now()) {
      throw new RemoteHostError(
        'CLOUD_RELAY_SESSION_REJECTED',
        'Mira Cloud 登录已过期，请重新登录。',
        401,
      );
    }
    return stored.sessionToken;
  }

  private async rejectSession(): Promise<void> {
    try {
      await this.invalidateSession();
    } catch {
      // The existing Cloud account entry owns the visible re-login state.
    }
  }

  private async requestJson<T>(
    path: string,
    init: {
      method: 'GET' | 'POST';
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
        '无法连接 Mira Cloud 云端回答服务',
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
        '无法读取 Mira Cloud 云端回答响应',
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
      if (response.status === 401) {
        await this.rejectSession();
        // Reuse the existing Cloud Session rejection semantics so every
        // caller sees one login-expiry contract instead of a Pi-specific code.
        throw new RemoteHostError(
          'CLOUD_RELAY_SESSION_REJECTED',
          'Mira Cloud 登录已失效，请重新登录后重试。',
          401,
          payload,
        );
      }
      throw new RemoteHostError(
        error.code,
        error.message,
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
