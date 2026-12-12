import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session, SessionSource } from '../types';
import type { SessionSourceFilter } from '../runtime/runtimeRegistry';
import type { RemoteConnectionDiagnostic } from '../connectivity/remoteConnectionDiagnostics';
import { isCloudPiAccessError } from '../cloud/cloudPiCredentials';
import { classifySessionCollectionFailure } from './sessionCollection';

export interface UseSessionCollectionOptions {
  listSessions: (filter: SessionSourceFilter) => Promise<Session[]>;
  canDeleteRemoteSessions?: () => Promise<boolean>;
  syncUnreadSessions?: (sessions: Session[]) => Promise<void>;
  /** Hydrates device-local pin/read state before the collection is read. */
  hydrateLocalState?: () => Promise<void>;
  /** Defaults to true. SessionList disables this and drives reads from focus. */
  autoLoad?: boolean;
  filter?: SessionSourceFilter;
  connectionGeneration?: number;
  /** When supplied, all is projected as local plus this selected remote source.
   * null means no remote read has been requested. Undefined preserves the
   * single-source consumer contract (e.g. Search). */
  remoteSource?: 'remote-host' | 'cloud-host' | null;
  /** Drawer recent groups include the Pi source even when Desktop is unselected. */
  includeCloudPi?: boolean;
}

export interface SessionCollectionHandle {
  sessions: Session[];
  loading: boolean;
  diagnostic: RemoteConnectionDiagnostic | null;
  canDeleteSessions: boolean;
  /** Re-reads the collection, reusing the surface's current filter. */
  reload: () => Promise<void>;
  /** Drops a deleted session from the in-memory collection. */
  removeSession: (sessionId: string, source?: SessionSource) => void;
}

/**
 * Owns the shared collection-loading lifecycle used by SessionList, Search and
 * Drawer: hydrate device-local state, read the Local / Remote collection,
 * classify failures into the shared Remote diagnostic and expose an in-place
 * reload. Surface-specific rendering, filtering and search stay with the UI.
 */
export const useSessionCollection = (
  options: UseSessionCollectionOptions,
): SessionCollectionHandle => {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [diagnostic, setDiagnostic] =
    useState<RemoteConnectionDiagnostic | null>(null);
  const [canDeleteSessions, setCanDeleteSessions] = useState(false);
  const requestSequenceRef = useRef(0);

  // Keep the latest options in a ref so reload stays stable across renders
  // while still reading the surface's current filter and deps.
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const reload = useCallback(async () => {
    const requestSequence = requestSequenceRef.current + 1;
    requestSequenceRef.current = requestSequence;
    const current = optionsRef.current;
    setLoading(true);
    setDiagnostic(null);
    setCanDeleteSessions(false);
    const filter = current.filter ?? 'all';
    const isCurrent = () => requestSequence === requestSequenceRef.current &&
      optionsRef.current.connectionGeneration === current.connectionGeneration &&
      optionsRef.current.filter === current.filter &&
      optionsRef.current.remoteSource === current.remoteSource &&
      optionsRef.current.includeCloudPi === current.includeCloudPi;
    let remoteReadFailed = false;
    const read = async (source: SessionSourceFilter) => {
      try {
        const list = await current.listSessions(source);
        if (!isCurrent()) return;
        setSessions(previous => {
          const retained = filter !== 'all' || source === 'all' ? [] : previous.filter(item =>
            source === 'local-provider' ? item.source !== 'local-provider'
              : source === 'cloud-pi' ? item.source !== 'cloud-pi'
              : item.source === 'local-provider' || item.source === 'cloud-pi');
          const combined = [...retained, ...list];
          const unique = new Map(combined.map(item => [`${item.source ?? 'remote-host'}:${item.id}`, item]));
          return [...unique.values()].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
        });
        if (current.syncUnreadSessions && source !== 'local-provider') {
          void current.syncUnreadSessions(list.filter(item => item.source !== 'local-provider')).catch(() => undefined);
        }
      } catch (error) {
        if (!isCurrent()) return;
        // Cloud Pi has its own explicit binding screen. Its absent/revoked
        // access is not a Desktop Remote failure, so it must not replace the
        // shared list with a misleading diagnostic.
        if (source === 'cloud-pi' && isCloudPiAccessError(error)) return;
        if (source !== 'local-provider') {
          remoteReadFailed = true;
          setCanDeleteSessions(false);
        }
        const failure = await classifySessionCollectionFailure(error);
        if (isCurrent()) setDiagnostic(failure);
      }
    };
    const sources: SessionSourceFilter[] = filter === 'all' && current.remoteSource !== undefined
      ? [
          'local-provider',
          ...(current.remoteSource ? [current.remoteSource] : []),
          ...(current.includeCloudPi ? ['cloud-pi' as const] : []),
        ]
      : [filter];
    const readPermissions = async () => {
      if (!current.canDeleteRemoteSessions || !sources.some(source => source !== 'local-provider')) return;
      const allowed = await current.canDeleteRemoteSessions().catch(() => false);
      if (isCurrent() && !remoteReadFailed) setCanDeleteSessions(allowed);
    };
    // Permission probes must not delay list visibility or loading completion.
    void readPermissions();
    await Promise.all(sources.map(read));
    if (isCurrent()) setLoading(false);
  }, []);

  // Read hydration through the ref so a caller that recreates the callback
  // (for example an inline `useCallback` with an unstable dep list) cannot
  // retrigger the collection load on every render. The mount effect is the
  // single load lifecycle; `reload` handles explicit refreshes.
  useEffect(() => {
    if (optionsRef.current.autoLoad === false) {
      return () => {
        requestSequenceRef.current += 1;
      };
    }

    let cancelled = false;
    (async () => {
      const hydrate = optionsRef.current.hydrateLocalState;
      if (hydrate) {
        await hydrate().catch(() => undefined);
      }
      if (cancelled) return;
      await reload();
    })().catch(() => undefined);
    return () => {
      cancelled = true;
      requestSequenceRef.current += 1;
    };
  }, [reload]);

  const filter = options.filter ?? 'all';
  const connectionGeneration = options.connectionGeneration;
  const previousFilterRef = useRef(filter);
  const previousGenerationRef = useRef(connectionGeneration);
  const previousRemoteSourceRef = useRef(options.remoteSource);
  const previousIncludeCloudPiRef = useRef(options.includeCloudPi);
  useEffect(() => {
    if (previousFilterRef.current === filter && previousGenerationRef.current === connectionGeneration && previousRemoteSourceRef.current === options.remoteSource && previousIncludeCloudPiRef.current === options.includeCloudPi) return;
    const filterChanged = previousFilterRef.current !== filter;
    previousRemoteSourceRef.current = options.remoteSource;
    previousIncludeCloudPiRef.current = options.includeCloudPi;
    previousFilterRef.current = filter;
    previousGenerationRef.current = connectionGeneration;
    // A source transition changes the collection's authority. Do not keep
    // rendering rows from the previous source while the new read is pending.
    setSessions(previous => filter !== 'all' && filter !== 'local-provider' ? [] :
      filterChanged && filter === 'local-provider' ? [] : previous.filter(item => item.source === 'local-provider'));
    setCanDeleteSessions(false);
    setDiagnostic(null);
    setLoading(true);
    reload().catch(() => undefined);
  }, [filter, connectionGeneration, options.remoteSource, options.includeCloudPi, reload]);

  const removeSession = useCallback((sessionId: string, source?: SessionSource) => {
    setSessions((current) => current.filter((item) => item.id !== sessionId || (source !== undefined && item.source !== source)));
  }, []);

  const authorityChanged = previousGenerationRef.current !== connectionGeneration ||
    previousFilterRef.current !== filter || previousRemoteSourceRef.current !== options.remoteSource ||
    previousIncludeCloudPiRef.current !== options.includeCloudPi;
  return {
    sessions: authorityChanged ? (filter === 'all' || filter === 'local-provider'
      ? sessions.filter(item => item.source === 'local-provider' || item.source === 'cloud-pi') : []) : sessions,
    loading: authorityChanged || loading,
    diagnostic: authorityChanged ? null : diagnostic,
    canDeleteSessions: !authorityChanged && canDeleteSessions,
    reload,
    removeSession,
  };
};
