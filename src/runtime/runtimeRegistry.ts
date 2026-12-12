import type { Session, SessionSource } from '../types';
import { RemoteHostError } from '../api/remoteHttp';
import { requestDesktopConnection, useDesktopConnectionStore } from '../connectivity/desktopConnectionAuthority';
import { LocalProviderRuntime } from './localProviderRuntime';
import { RemoteHostRuntime } from './remoteHostRuntime';
import { CloudHostRuntime } from './cloudHostRuntime';
import { CloudPiRuntime } from '../cloud/cloudPiRuntime';
import { isCloudPiAccessError } from '../cloud/cloudPiCredentials';
import { useCloudAccountStore } from '../cloud/cloudAccountStore';
import type { ConversationRuntime } from './conversationRuntime';
import { createLocalAgentToolGateway } from '../tools/localAgentToolGateway';
import { desktopThreadWorkspaceService } from '../mcp/desktopThreadWorkspace';

export type SessionSourceFilter = 'all' | SessionSource;

export class RuntimeRegistry {
  private pendingRemoteList: { key: string; promise: Promise<Session[]> } | null = null;
  readonly remote: RemoteHostRuntime;
  readonly cloud: CloudHostRuntime;
  readonly cloudPi: CloudPiRuntime;
  readonly local: LocalProviderRuntime;

  constructor(
    local = new LocalProviderRuntime({
      toolGateway: createLocalAgentToolGateway,
    }),
    remote = new RemoteHostRuntime(),
    cloud = new CloudHostRuntime(),
    private readonly endLocalThread: (threadId: string) => Promise<unknown> =
      threadId => desktopThreadWorkspaceService.endThread(threadId),
    cloudPi = new CloudPiRuntime(),
  ) {
    this.local = local;
    this.remote = remote;
    this.cloud = cloud;
    this.cloudPi = cloudPi;
  }

  runtimeForSession(sessionId: string, source?: SessionSource): ConversationRuntime {
    if (source === 'local-provider') return this.local;
    if (source === 'cloud-host') return this.cloud;
    if (source === 'cloud-pi') return this.cloudPi;
    if (source) return this.remote;
    return sessionId.startsWith('local-') ? this.local : this.remote;
  }

  runtimeForSource(source: SessionSource): ConversationRuntime {
    return source === 'local-provider'
      ? this.local
      : source === 'cloud-host'
        ? this.cloud
        : source === 'cloud-pi'
          ? this.cloudPi
          : this.remote;
  }

  async listSessions(filter: SessionSourceFilter = 'all'): Promise<Session[]> {
    const { mode, generation, transitioning } = useDesktopConnectionStore.getState();
    const selected = !transitioning && mode === 'direct' ? this.remote
      : !transitioning && mode === 'cloud' ? this.cloud : null;
    const readSelected = async (): Promise<Session[]> => {
      if (!selected) return [];
      if (!requestDesktopConnection(mode === 'direct' ? 'direct' : 'cloud')) return [];
      const key = mode + ':' + generation;
      if (this.pendingRemoteList?.key === key) return this.pendingRemoteList.promise;
      const promise = (async () => {
        try {
          const sessions = await selected.listSessions();
          const current = useDesktopConnectionStore.getState();
          if (current.generation !== generation || current.mode !== mode || current.transitioning) return [];
          if (mode === 'cloud') useDesktopConnectionStore.setState({ cloudConnectionStatus: 'connected' });
          return sessions;
        } catch (error) {
          const current = useDesktopConnectionStore.getState();
          if (current.generation === generation && current.mode === mode && !current.transitioning && mode === 'cloud') {
            useDesktopConnectionStore.setState({ cloudConnectionStatus: 'reconnecting' });
          }
          throw error;
        }
      })();
      const entry = { key, promise };
      this.pendingRemoteList = entry;
      try {
        return await promise;
      } finally {
        if (this.pendingRemoteList === entry) this.pendingRemoteList = null;
      }
    };
    if (filter === 'remote-host' || filter === 'cloud-host') {
      if ((filter === 'remote-host' && selected !== this.remote) ||
          (filter === 'cloud-host' && selected !== this.cloud)) return [];
      return readSelected();
    }
    if (filter === 'local-provider') return this.local.listSessions();
    if (filter === 'cloud-pi') return this.cloudPi.listSessions();
    // The Pi entry owns its own binding state. A missing/revoked binding must
    // not turn every other conversation source into a global list failure.
    const readCloudPi = async (): Promise<Session[]> => {
      if (useCloudAccountStore.getState().status !== 'signed_in') return [];
      try {
        return await this.cloudPi.listSessions();
      } catch (error) {
        if (isCloudPiAccessError(error) ||
            (error instanceof RemoteHostError &&
              (error.code === 'CLOUD_PI_SIGNED_OUT' ||
                error.code === 'CLOUD_PI_NOT_BOUND' ||
                error.code === 'CLOUD_PI_CATALOG_UNAVAILABLE' ||
                error.code === 'CLOUD_PI_AUTHORIZATION_REVOKED'))) {
          return [];
        }
        throw error;
      }
    };
    const results = await Promise.allSettled([
      readSelected(),
      this.local.listSessions(),
      readCloudPi(),
    ]);
    const sessions = results.flatMap((result) => result.status === 'fulfilled' ? result.value : []);
    if (sessions.length === 0) {
      const [remote, local, pi] = results;
      // A missing Desktop pairing is not a global list failure. Users who
      // only configure a Local Provider legitimately have no Remote threads.
      if (local.status === 'rejected') throw local.reason;
      if (remote.status === 'rejected' &&
          !(remote.reason instanceof RemoteHostError &&
            remote.reason.code === 'PAIRING_REQUIRED')) {
        throw remote.reason;
      }
      if (pi.status === 'rejected') throw pi.reason;
    }
    return sessions.sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime());
  }

  async deleteSession(sessionId: string, source?: SessionSource): Promise<void> {
    const isLocalThread = source === 'local-provider' ||
      (source === undefined && sessionId.startsWith('local-'));
    if (isLocalThread) {
      // Deleting the Mobile thread is an explicit end of its remote work. The
      // dedicated end action retries idempotently; only a confirmed end allows
      // the local record to disappear.
      await this.endLocalThread(sessionId);
    }
    return this.runtimeForSession(sessionId, source).deleteSession(sessionId);
  }

  createLocalSession(title?: string, providerId?: string): Promise<Session> {
    return this.local.createSession(title, providerId);
  }

  createCloudPiSession(title?: string): Promise<Session> {
    return this.cloudPi.createSession(title);
  }

  getLocalProviderDeletionImpact(providerId: string) {
    return this.local.getProviderDeletionImpact(providerId);
  }

  deleteLocalProvider(providerId: string, expectedSessionCount?: number) {
    return this.local.deleteProvider(providerId, expectedSessionCount);
  }
}

export const runtimeRegistry = new RuntimeRegistry();
