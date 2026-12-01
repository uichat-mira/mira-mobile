import { useEffect, useRef, useState } from 'react';
import { releaseChannel } from 'mira-release-channel';
import { version } from '../../package.json';
import { miraHostClient } from '../api/miraHostClient';
import {
  installDesktopConnectionLifecycle,
  restoreDesktopConnection,
  requestDesktopConnection,
  useDesktopConnectionStore,
} from '../connectivity/desktopConnectionAuthority';
import { activeDesktopConnectionKey, reconnectActiveDesktop } from '../connectivity/reconnectActiveDesktop';
import { useHostStore } from '../store/hostStore';
import { runtimeRegistry } from '../runtime/runtimeRegistry';
import { loadGeneralSettings } from '../settings/generalSettings';
import { loadLastOpenedSession, type LastOpenedSession } from '../session/lastOpenedSession';
import { fetchLatestRelease } from '../update/appUpdate';
import { parseSemver } from '../update/semver';
import { presentUpdatePrompt } from '../update/updatePrompt';
import {
  runAppBootstrap,
  restoreStartupConnection,
  checkStartupUpdate,
  type AppBootstrapResult,
} from './appBootstrap';
import { resolveRestoreTarget } from './restoreTarget';

/**
 * The navigator mounts without waiting for this hook. Local launch intent,
 * connection recovery and version checks each have their own completion path.
 * Network work starts only after the navigator has had a frame to render.
 */
export const useAppBootstrap = (postFrameReady: boolean): LastOpenedSession | null => {
  const [bootstrap, setBootstrap] = useState<AppBootstrapResult | null>(null);
  const [settledConnectionKey, setSettledConnectionKey] = useState<string | null>(null);
  const [remoteRestore, setRemoteRestore] = useState<{ key: string; target: LastOpenedSession } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void runAppBootstrap({
      loadGeneralSettings,
      loadLastOpenedSession,
      listLocalSessions: () => runtimeRegistry.local.listSessions(),
    }, () => cancelled).then(result => {
      if (!cancelled) setBootstrap(result);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!postFrameReady) return;
    installDesktopConnectionLifecycle();
    // Restore the authorization and intent without opening a transport.
    void restoreDesktopConnection().catch(() => undefined);
  }, [postFrameReady]);

  const pendingRemoteRestore = bootstrap?.pendingRemoteRestore ?? null;
  const mode = useDesktopConnectionStore(state => state.mode);
  const generation = useDesktopConnectionStore(state => state.generation);
  const currentKey = mode === 'none' ? null : `${mode}:${generation}`;
  const hydrated = useDesktopConnectionStore(state => state.hydrated);
  const startupConnectionKey = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!postFrameReady || !pendingRemoteRestore || !hydrated) return;
    if (startupConnectionKey.current === undefined) startupConnectionKey.current = currentKey;
    if (mode !== 'direct' || currentKey !== startupConnectionKey.current) return;
    let cancelled = false;
    if (!requestDesktopConnection('direct')) return;
    void restoreStartupConnection({
      restoreIntent: restoreDesktopConnection,
      connectionKey: () => activeDesktopConnectionKey() === currentKey ? currentKey : null,
      reconnect: reconnectActiveDesktop,
      setConnectionStatus: status => useHostStore.getState().setConnectionStatus(status),
    }, () => cancelled).then(key => {
      if (!cancelled) setSettledConnectionKey(key);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [postFrameReady, pendingRemoteRestore, hydrated, mode, currentKey]);

  useEffect(() => {
    if (!pendingRemoteRestore || mode !== 'direct' || !settledConnectionKey ||
        settledConnectionKey !== currentKey) return;
    let cancelled = false;
    void resolveRestoreTarget({
      loadLastOpenedSession: async () => pendingRemoteRestore,
      listLocalSessions: () => runtimeRegistry.local.listSessions(),
      listRemoteSessions: () => miraHostClient.listSessions(),
      isRemoteConnected: () => useHostStore.getState().connectionStatus === 'connected',
    }).then(target => {
      if (!cancelled && activeDesktopConnectionKey() === settledConnectionKey && target) {
        setRemoteRestore({ key: settledConnectionKey, target });
      }
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [pendingRemoteRestore, mode, currentKey, settledConnectionKey]);

  useEffect(() => {
    if (!postFrameReady || !bootstrap) return;
    let cancelled = false;
    void checkStartupUpdate({
      fetchLatestRelease: () => fetchLatestRelease(releaseChannel, fetch),
      parseCurrentVersion: () => parseSemver(version),
      presentUpdatePrompt,
    }, bootstrap.settings.autoCheckUpdates, () => cancelled);
    return () => { cancelled = true; };
  }, [postFrameReady, bootstrap]);

  return bootstrap?.restoreTarget ?? (remoteRestore?.key === currentKey ? remoteRestore.target : null);
};
