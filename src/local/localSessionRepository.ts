import { parseLocalTurn, type LocalTurn, type StoredLocalTurn } from './localTurn';
import type { ChatMessage, Session } from '../types';
import type { RemoteMessagePart } from '../protocol/remoteHostV1';
import { localKeyValueStore, type LocalKeyValueStore } from '../storage/localKeyValueStore';
import { deleteSessionAttachments, LocalRetryError } from './localAttachmentStore';
import { MAX_ATTACHMENTS_PER_MESSAGE, type ChatAttachment } from '../chat/chatAttachment';
import { localAttachmentParts, parseLocalRequest, type LocalRequestOrigin } from './localRequestOrigin';
import { LOCAL_SENSITIVE_DATA_METADATA_KEY, localSensitiveDataMetadata } from './localDataProtection';
import {
  isAgentExecutionStrengthId,
  type AgentExecutionStrengthId,
} from '../settings/agentExecutionStrength';

interface StoredLocalSession {
  id: string;
  providerId: string;
  title: string;
  updatedAt: string;
  /**
   * null means "inherit the global strength". A missing field is a legacy
   * record and is migrated from the old agentEnabled boolean on read.
   */
  agentStrength?: AgentExecutionStrengthId | null;
  /** Legacy read-only field; new writes use agentStrength exclusively. */
  agentEnabled?: boolean;
  messages: Array<{
    id: string;
    role: ChatMessage['role'];
    content: string;
    timestamp: string;
    localTurn?: StoredLocalTurn;
    localRequest?: LocalRequestOrigin;
    localReplyTo?: string;
    /** This answer may be shown locally but must not enter later model context. */
    sensitiveData?: true;
    /** Legacy marker from the private-mail slice; never written, only migrated. */
    mailPrivate?: true;
    /**
     * Composer attachments kept so the transcript can redraw them. Only
     * read-only `image` / `file` parts are stored; nothing here enters later
     * model context, which is assembled from `content` alone.
     */
    parts?: RemoteMessagePart[];
  }>;
}

const STORAGE_KEY = 'mira.local-provider.sessions.v1';
const writeQueues = new WeakMap<LocalKeyValueStore, Promise<void>>();
let localSessionIdSequence = 0;

/**
 * Only read-only `image` / `file` parts survive a read. Unknown shapes are
 * dropped instead of being replayed into the transcript.
 */
const parseStoredMessageParts = (value: unknown): RemoteMessagePart[] => {
  if (!Array.isArray(value)) return [];
  const parts: RemoteMessagePart[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const part = entry as Record<string, unknown>;
    if (
      part.type === 'image' &&
      typeof part.image === 'string' &&
      part.image.startsWith('file://')
    ) {
      parts.push({
        type: 'image',
        image: part.image,
        ...(typeof part.filename === 'string' ? { filename: part.filename } : {}),
        ...(typeof part.mediaType === 'string' ? { mediaType: part.mediaType } : {}),
      });
      continue;
    }
    if (
      part.type === 'file' &&
      typeof part.data === 'string' &&
      typeof part.filename === 'string' &&
      typeof part.mimeType === 'string'
    ) {
      parts.push({
        type: 'file',
        data: '',
        filename: part.filename,
        mimeType: part.mimeType,
      });
    }
  }
  return parts;
};

/** Persist only renderable attachment parts; never text or data parts. */
const storedMessageParts = (
  message: ChatMessage,
): { parts?: RemoteMessagePart[] } => {
  const parts = parseStoredMessageParts(message.parts);
  return parts.length > 0 ? { parts } : {};
};

export const DEFAULT_LOCAL_SESSION_TITLE = 'New local conversation';

export class LocalProviderSessionSetChangedError extends Error {
  constructor(readonly actualSessionIds: string[]) {
    super('Local Provider session set changed during deletion');
    this.name = 'LocalProviderSessionSetChangedError';
  }
}

export class LocalProviderSessionRollbackIncompleteError extends Error {
  constructor(readonly originalError: unknown) {
    super('Local Provider sessions could not be restored after deletion failure');
    this.name = 'LocalProviderSessionRollbackIncompleteError';
  }
}

const createLocalSessionId = (): string => {
  localSessionIdSequence += 1;
  return `local-${Date.now()}-${localSessionIdSequence.toString(36)}`;
};

const toSession = (value: StoredLocalSession): Session => ({
  id: value.id,
  title: value.title,
  updatedAt: new Date(value.updatedAt),
  source: 'local-provider',
  // Display projection only. The persisted truth is agentStrength; an
  // inherited thread is Agent-capable and resolved with the global setting by
  // LocalProviderRuntime.listSessions().
  agentEnabled: value.agentStrength !== 'plain',
  agentStrengthOverride: value.agentStrength ?? null,
  status: 'local',
});

const toMessage = (value: StoredLocalSession['messages'][number]): ChatMessage => ({
  id: value.id,
  role: value.role,
  content: value.content,
  timestamp: new Date(value.timestamp),
  ...(value.localTurn ? { localTurn: { ...value.localTurn, outcome: value.localTurn.outcome ?? 'unknown' } } : {}),
  ...(value.localReplyTo ? { localReplyTo: value.localReplyTo } : {}),
  ...(value.localRequest
    ? {
        localRequest: value.localRequest,
        ...(value.localRequest.attachments.length
          ? { parts: localAttachmentParts(value.localRequest.attachments) } : {}),
      }
    : value.parts?.length ? { parts: parseStoredMessageParts(value.parts) } : {}),
  ...(value.sensitiveData === true || value.mailPrivate === true
    ? { metadata: localSensitiveDataMetadata() }
    : {}),
});

const parseStored = (value: unknown): StoredLocalSession => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Stored local session is invalid');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== 'string' ||
    typeof record.providerId !== 'string' ||
    typeof record.title !== 'string' ||
    typeof record.updatedAt !== 'string' ||
    !Array.isArray(record.messages)
  ) {
    throw new Error('Stored local session is incomplete');
  }
  const messages = record.messages.map((message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      throw new Error('Stored local session message is invalid');
    }
    const item = message as Record<string, unknown>;
    if (
      typeof item.id !== 'string' ||
      !['user', 'assistant', 'system'].includes(String(item.role)) ||
      typeof item.content !== 'string' ||
      typeof item.timestamp !== 'string'
    ) {
      throw new Error('Stored local session message is incomplete');
    }
    return {
      id: item.id,
      role: item.role as ChatMessage['role'],
      content: item.content,
      timestamp: item.timestamp,
      ...(item.role === 'user' ? {
        localTurn: parseLocalTurn(item.localTurn),
        localRequest: parseLocalRequest(item.localRequest),
      } : {}),
      ...(item.role === 'assistant' && typeof item.localReplyTo === 'string' && item.localReplyTo
        ? { localReplyTo: item.localReplyTo } : {}),
      ...(Array.isArray(item.parts) ? { parts: parseStoredMessageParts(item.parts) } : {}),
      ...(item.sensitiveData === true || item.mailPrivate === true
        ? { sensitiveData: true as const }
        : {}),
    };
  });
  const hasStrength = Object.prototype.hasOwnProperty.call(record, 'agentStrength');
  // Legacy records always carried an explicit agentEnabled boolean. Missing
  // strength therefore maps false/absent to plain and true to inherit. Unknown
  // strength values fail closed to plain instead of silently granting tools.
  const agentStrength: AgentExecutionStrengthId | null = hasStrength
    ? record.agentStrength === null
      ? null
      : isAgentExecutionStrengthId(record.agentStrength)
        ? record.agentStrength
        : 'plain'
    : record.agentEnabled === true
      ? null
      : 'plain';
  // Preserve fields owned by parallel session settings (for example a model
  // switch card) while normalizing the strength field this repository owns.
  // The legacy boolean is dropped on the next write so it cannot become a
  // second active switch.
  const preserved: Record<string, unknown> = { ...record };
  delete preserved.agentEnabled;
  return {
    ...(preserved as unknown as StoredLocalSession),
    id: record.id,
    providerId: record.providerId,
    title: record.title,
    updatedAt: record.updatedAt,
    agentStrength,
    messages,
  };
};

export class LocalSessionRepository {
  constructor(private readonly store: LocalKeyValueStore = localKeyValueStore) {}

  // Only recent failed documents survive screen navigation. Nothing from
  // this bounded, process-local set enters the transcript or share payload.
  private readonly retryFiles = new Map<string, { sessionId: string; messageId: string; file: ChatAttachment }>();

  getRetryFiles(sessionId: string, messageId: string): ChatAttachment[] {
    return [...this.retryFiles.values()]
      .filter(item => item.sessionId === sessionId && item.messageId === messageId)
      .map(item => item.file);
  }

  private forgetFiles(sessionId: string, messageId?: string) {
    for (const [key, item] of this.retryFiles) {
      if (item.sessionId === sessionId && (!messageId || messageId === item.messageId)) this.retryFiles.delete(key);
    }
  }

  private async removeAttachments(sessionId: string) {
    this.forgetFiles(sessionId);
    await deleteSessionAttachments(sessionId);
  }

  private async loadStored(): Promise<StoredLocalSession[]> {
    const value = await this.store.get(STORAGE_KEY);
    if (!value) return [];
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) throw new Error('Stored local sessions must be an array');
    return parsed.map(parseStored);
  }

  private async saveStored(values: readonly StoredLocalSession[]) {
    await this.store.set(STORAGE_KEY, JSON.stringify(values));
  }

  private enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const previous = writeQueues.get(this.store) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(operation);
    writeQueues.set(this.store, result.then(() => undefined, () => undefined));
    return result;
  }

  async list(providerId?: string): Promise<Session[]> {
    const values = await this.loadStored();
    return values
      .filter((value) => !providerId || value.providerId === providerId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map(toSession);
  }

  create(providerId: string, title = DEFAULT_LOCAL_SESSION_TITLE): Promise<Session> {
    return this.enqueueWrite(async () => {
      const values = await this.loadStored();
      const now = new Date().toISOString();
      const value: StoredLocalSession = {
        id: createLocalSessionId(),
        providerId,
        title: title.trim() || DEFAULT_LOCAL_SESSION_TITLE,
        updatedAt: now,
        agentStrength: null,
        messages: [],
      };
      await this.saveStored([value, ...values]);
      return toSession(value);
    });
  }

  rename(sessionId: string, title: string): Promise<void> {
    return this.enqueueWrite(async () => {
      const values = await this.loadStored();
      const index = values.findIndex((item) => item.id === sessionId);
      if (index < 0) throw new Error('Local session was not found');
      const nextTitle = title.trim();
      if (!nextTitle) return;
      values[index] = { ...values[index], title: nextTitle };
      await this.saveStored(values);
    });
  }

  async get(sessionId: string): Promise<Session> {
    const value = (await this.loadStored()).find((item) => item.id === sessionId);
    if (!value) throw new Error('Local session was not found');
    return toSession(value);
  }

  async getProviderId(sessionId: string): Promise<string> {
    const value = (await this.loadStored()).find((item) => item.id === sessionId);
    if (!value) throw new Error('Local session was not found');
    return value.providerId;
  }

  async getAgentStrengthOverride(
    sessionId: string,
  ): Promise<AgentExecutionStrengthId | null> {
    const value = (await this.loadStored()).find((item) => item.id === sessionId);
    if (!value) throw new Error('Local session was not found');
    return value.agentStrength ?? null;
  }

  /**
   * Rebinds the conversation to another configured Provider/model.
   *
   * The write is based on the latest stored record and touches only
   * `providerId`, so concurrent Agent-mode or execution-strength writes are
   * preserved. History, title, ownership-independent metadata and timestamps are
   * intentionally unchanged: switching models is not a new conversation.
   */
  setProviderId(sessionId: string, providerId: string): Promise<void> {
    return this.enqueueWrite(async () => {
      const values = await this.loadStored();
      const index = values.findIndex((item) => item.id === sessionId);
      if (index < 0) throw new Error('Local session was not found');
      values[index] = { ...values[index], providerId };
      await this.saveStored(values);
    });
  }

  setAgentStrengthOverride(
    sessionId: string,
    strength: AgentExecutionStrengthId | null,
  ): Promise<void> {
    return this.enqueueWrite(async () => {
      const values = await this.loadStored();
      const index = values.findIndex((item) => item.id === sessionId);
      if (index < 0) throw new Error('Local session was not found');
      // Field-level update on the freshest record: another card may have
      // changed the thread's model/provider fields while this write was queued.
      values[index] = {
        ...values[index],
        agentStrength: strength,
      };
      await this.saveStored(values);
    });
  }

  resetAgentStrength(sessionId: string): Promise<void> {
    return this.setAgentStrengthOverride(sessionId, null);
  }

  async getMessages(sessionId: string): Promise<ChatMessage[]> {
    const value = (await this.loadStored()).find((item) => item.id === sessionId);
    if (!value) throw new Error('Local session was not found');
    const messages = value.messages.map(toMessage);
    const byId = new Map(messages.map(message => [message.id, message]));
    for (const message of messages) {
      const turn = message.localTurn;
      if (turn?.outcome === 'completed') {
        const reply = byId.get(turn.attemptId);
        if (reply?.localReplyTo !== message.id || !reply.content.trim()) turn.outcome = 'unknown';
      }
    }
    for (const reply of messages) {
      if (!reply.localReplyTo) continue;
      const turn = byId.get(reply.localReplyTo)?.localTurn;
      if (turn?.attemptId !== reply.id || turn.outcome !== 'completed') reply.localIncomplete = true;
    }
    return messages;
  }

  /** Reserve the attempt on the original user, without adding retry bubbles. */
  beginTurn(
    sessionId: string, user: ChatMessage, attemptId: string,
    attachments: readonly ChatAttachment[] = [],
  ): Promise<void> {
    return this.enqueueWrite(async () => {
      const values = await this.loadStored();
      const session = values.find(item => item.id === sessionId);
      if (!session) throw new Error('Local session was not found');
      const existing = session.messages.find(message => message.id === user.id);
      if (existing) {
        if (existing.role !== 'user' || existing.localTurn?.outcome === 'completed') {
          throw new Error('Local message cannot be retried');
        }
        if (user.localTurn && user.localTurn.attemptId !== existing.localTurn?.attemptId) {
          throw new LocalRetryError('这条消息已有更新，请查看最新结果。');
        }
        // Losing the process before a terminal write leaves possible tool effects
        // unknown. Later failed attempts cannot erase that uncertainty or earlier activity.
        const prior = existing.localTurn;
        const possibleToolActivity = prior && (prior.toolActivity ||
          prior.outcome === undefined || prior.outcome === 'unknown');
        existing.localTurn = { attemptId, ...(possibleToolActivity ? { toolActivity: true } : {}) };
      } else {
        if (user.localTurn) throw new LocalRetryError('原消息已不存在。');
        session.messages.push({
          id: user.id, role: 'user', content: user.content,
          timestamp: user.timestamp.toISOString(),
          ...(user.localRequest ? { localRequest: parseLocalRequest(user.localRequest) } : storedMessageParts(user)),
          localTurn: { attemptId },
        });
      }
      session.updatedAt = new Date().toISOString();
      await this.saveStored(values);
      for (const file of attachments) {
        if (file.kind !== 'file') continue;
        const key = JSON.stringify([sessionId, user.id, file.id]);
        this.retryFiles.delete(key);
        if (this.retryFiles.size >= MAX_ATTACHMENTS_PER_MESSAGE) {
          const oldest = this.retryFiles.keys().next().value;
          if (oldest !== undefined) this.retryFiles.delete(oldest);
        }
        this.retryFiles.set(key, { sessionId, messageId: user.id, file });
      }
    });
  }

  /** Commit the terminal fact and any displayable text in the same write. */
  finishTurn(
    sessionId: string,
    userId: string,
    turn: LocalTurn,
    content: string,
    sensitive = false,
    memoryVersion?: string,
  ): Promise<boolean> {
    return this.enqueueWrite(async () => {
      const values = await this.loadStored();
      const session = values.find(item => item.id === sessionId);
      if (!session) return false;
      const index = session.messages.findIndex(message => message.id === userId);
      const user = session.messages[index];
      if (!user?.localTurn || user.localTurn.attemptId !== turn.attemptId ||
          user.localTurn.outcome !== undefined) return false;
      user.localTurn = { ...turn, ...(user.localTurn.toolActivity ? { toolActivity: true } : {}) };
      if (user.localRequest) {
        if (memoryVersion) user.localRequest.memoryVersion ??= memoryVersion;
        // These IDs are only needed while a retry is possible.
        if (turn.outcome === 'completed' || turn.outcome === 'tool-uncertain') {
          delete user.localRequest.historyMessageIds;
        }
      }
      if (content.trim()) {
        let insert = index + 1;
        while (session.messages[insert]?.localReplyTo === userId) insert += 1;
        session.messages.splice(insert, 0, {
          id: turn.attemptId, role: 'assistant', localReplyTo: userId,
          content, timestamp: new Date().toISOString(),
          ...(sensitive ? { sensitiveData: true } : {}),
        });
      }
      session.updatedAt = new Date().toISOString();
      await this.saveStored(values);
      if (turn.outcome === 'completed' || turn.outcome === 'tool-uncertain') this.forgetFiles(sessionId, userId);
      return true;
    });
  }

  appendMessages(sessionId: string, messages: readonly ChatMessage[]): Promise<void> {
    return this.enqueueWrite(async () => {
      const values = await this.loadStored();
      const index = values.findIndex((item) => item.id === sessionId);
      if (index < 0) throw new Error('Local session was not found');
      const current = values[index];
      const knownIds = new Set(current.messages.map((message) => message.id));
      const nextMessages = messages
        .filter((message) => !knownIds.has(message.id))
        .map((message) => ({
          id: message.id,
          role: message.role,
          content: message.content,
          timestamp: message.timestamp.toISOString(),
          ...storedMessageParts(message),
          ...(message.role === 'assistant' &&
              message.metadata?.[LOCAL_SENSITIVE_DATA_METADATA_KEY] === true
            ? { sensitiveData: true as const }
            : {}),
        }));
      if (nextMessages.length === 0) return;
      values[index] = {
        ...current,
        updatedAt: new Date().toISOString(),
        messages: [...current.messages, ...nextMessages],
      };
      await this.saveStored(values);
    });
  }

  delete(sessionId: string): Promise<void> {
    return this.enqueueWrite(async () => {
      const values = await this.loadStored();
      const index = values.findIndex((item) => item.id === sessionId);
      if (index < 0) throw new Error('Local session was not found');
      await this.saveStored([
        ...values.slice(0, index),
        ...values.slice(index + 1),
      ]);
      // The transcript record is gone, so its attachment files have no owner.
      await this.removeAttachments(sessionId);
    });
  }

  deleteByProvider(
    providerId: string,
    expectedSessionIds?: readonly string[],
  ): Promise<string[]> {
    return this.enqueueWrite(async () => {
      const values = await this.loadStored();
      const deletedSessionIds = values
        .filter((item) => item.providerId === providerId)
        .map((item) => item.id);

      if (expectedSessionIds) {
        const expected = new Set(expectedSessionIds);
        if (
          expected.size !== deletedSessionIds.length ||
          deletedSessionIds.some((sessionId) => !expected.has(sessionId))
        ) {
          throw new LocalProviderSessionSetChangedError(deletedSessionIds);
        }
      }

      if (deletedSessionIds.length === 0) return [];
      const nextValues = values.filter((item) => item.providerId !== providerId);

      try {
        await this.saveStored(nextValues);
        const persisted = await this.loadStored();
        if (JSON.stringify(persisted) !== JSON.stringify(nextValues)) {
          throw new Error('Local Provider session cascade did not persist');
        }
      } catch (error) {
        try {
          await this.saveStored(values);
          const restored = await this.loadStored();
          if (JSON.stringify(restored) !== JSON.stringify(values)) {
            throw new Error('Local Provider session snapshot restore did not persist');
          }
        } catch {
          throw new LocalProviderSessionRollbackIncompleteError(error);
        }
        throw error;
      }

      // Only after verified persistence. Rollback must retain the files too.
      for (const id of deletedSessionIds) await this.removeAttachments(id);
      return deletedSessionIds;
    });
  }

  clear(): Promise<void> {
    return this.enqueueWrite(async () => {
      const sessions = await this.loadStored().catch(() => []);
      await this.store.remove(STORAGE_KEY);
      this.retryFiles.clear();
      for (const session of sessions) await deleteSessionAttachments(session.id);
    });
  }
}
