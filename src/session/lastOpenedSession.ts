import { localKeyValueStore, type LocalKeyValueStore } from '../storage/localKeyValueStore';
import { isThreadReferenceMutationFenced } from '../store/threadReferenceMutationFence';
import type { SessionSource } from '../types';

export interface LastOpenedSession {
  sessionId: string;
  title: string;
  source: SessionSource;
  cloudAccountId?: string;
  providerName: string | null;
  providerModel: string | null;
}

export interface LastOpenedSessionInput {
  sessionId: string;
  title?: string;
  source?: SessionSource;
  cloudAccountId?: string;
  providerName?: string | null;
  providerModel?: string | null;
}

const LAST_OPENED_SESSION_KEY = 'mira.mobile.last-opened-session.v1';
const writeQueues = new WeakMap<LocalKeyValueStore, Promise<void>>();

const enqueueWrite = <T>(
  store: LocalKeyValueStore,
  operation: () => Promise<T>,
): Promise<T> => {
  const previous = writeQueues.get(store) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(operation);
  writeQueues.set(store, result.then(() => undefined, () => undefined));
  return result;
};

export async function saveLastOpenedSession(
  input: LastOpenedSessionInput,
  store: LocalKeyValueStore = localKeyValueStore,
): Promise<void> {
  const sessionId = input.sessionId.trim();
  if (!sessionId) return;
  if (isThreadReferenceMutationFenced(sessionId)) return;

  const source: SessionSource =
    input.source ?? (sessionId.startsWith('local-') ? 'local-provider' : 'remote-host');
  if (source === 'cloud-pi' && !input.cloudAccountId) return;
  const record: LastOpenedSession = {
    sessionId,
    title: input.title?.trim() || '会话',
    source,
    ...(source === 'cloud-pi' ? { cloudAccountId: input.cloudAccountId } : {}),
    providerName: input.providerName ?? null,
    providerModel: input.providerModel ?? null,
  };
  await enqueueWrite(store, () =>
    store.set(LAST_OPENED_SESSION_KEY, JSON.stringify(record)),
  );
}

export async function loadLastOpenedSession(
  store: LocalKeyValueStore = localKeyValueStore,
): Promise<LastOpenedSession | null> {
  try {
    const raw = await store.get(LAST_OPENED_SESSION_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return null;

    const candidate = parsed as Record<string, unknown>;
    if (typeof candidate.sessionId !== 'string' || candidate.sessionId.trim().length === 0) {
      return null;
    }
    // Older cloud pointers have no account scope. They require manual reselection.
    const cloudAccountId = typeof candidate.cloudAccountId === 'string' ? candidate.cloudAccountId : null;
    if (candidate.source === 'cloud-pi' && !cloudAccountId) return null;
    return {
      sessionId: candidate.sessionId,
      ...(candidate.source === 'cloud-pi' && cloudAccountId ? { cloudAccountId } : {}),
      title: typeof candidate.title === 'string' && candidate.title.trim() ? candidate.title : '会话',
      source: candidate.source === 'local-provider' ? 'local-provider'
        : candidate.source === 'cloud-host' ? 'cloud-host'
        : candidate.source === 'cloud-pi' ? 'cloud-pi'
        : 'remote-host',
      providerName: typeof candidate.providerName === 'string' ? candidate.providerName : null,
      providerModel: typeof candidate.providerModel === 'string' ? candidate.providerModel : null,
    };
  } catch {
    return null;
  }
}

export async function removeLastOpenedSessions(
  sessionIds: readonly string[],
  store: LocalKeyValueStore = localKeyValueStore,
): Promise<LastOpenedSession | null> {
  const ids = new Set(sessionIds.filter((sessionId) => sessionId.trim().length > 0));
  if (ids.size === 0) return null;

  return enqueueWrite(store, async () => {
    const record = await loadLastOpenedSession(store);
    if (!record || !ids.has(record.sessionId)) return null;

    await store.remove(LAST_OPENED_SESSION_KEY);
    return record;
  });
}

export async function restoreLastOpenedSessionIfMissing(
  record: LastOpenedSession,
  store: LocalKeyValueStore = localKeyValueStore,
): Promise<void> {
  await enqueueWrite(store, async () => {
    const current = await loadLastOpenedSession(store);
    if (current) return;
    await store.set(LAST_OPENED_SESSION_KEY, JSON.stringify(record));
  });
}

export async function removeLastOpenedSession(
  sessionId: string,
  store: LocalKeyValueStore = localKeyValueStore,
): Promise<void> {
  await removeLastOpenedSessions([sessionId], store);
}
