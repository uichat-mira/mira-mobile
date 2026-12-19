import type { Session, SessionSource } from '../types';
import { RemoteHostError } from '../api/remoteHttp';
import { requestDesktopConnection, useDesktopConnectionStore } from '../connectivity/desktopConnectionAuthority';
import { LocalProviderRuntime } from './localProviderRuntime';
import { RemoteHostRuntime } from './remoteHostRuntime';
import { CloudHostRuntime } from './cloudHostRuntime';
import {
  CloudPiRuntime,
  parseCloudPiSessionId,
} from '../cloud/cloudPiRuntime';
import {
  cloudPiCredentialBroker,
  isCloudPiAccessError,
  type CloudPiAgentsState,
} from '../cloud/cloudPiCredentials';
import type { AccountServiceEntry } from '../mcp/accountServiceRegistry';
import { useCloudAccountStore } from '../cloud/cloudAccountStore';
import type { ConversationRuntime } from './conversationRuntime';
import { createLocalAgentToolGateway } from '../tools/localAgentToolGateway';
import { desktopThreadWorkspaceService } from '../mcp/desktopThreadWorkspace';

export type SessionSourceFilter = 'all' | SessionSource;

interface CloudPiAgentBinding {
  entry: AccountServiceEntry | null;
  baseUrl: string;
  runtime: CloudPiRuntime;
}

export class RuntimeRegistry {
  private pendingRemoteList: { key: string; promise: Promise<Session[]> } | null = null;
  readonly remote: RemoteHostRuntime;
  readonly cloud: CloudHostRuntime;
  readonly cloudPi: CloudPiRuntime;
  readonly local: LocalProviderRuntime;
  private readonly explicitCloudPi: boolean;
  private readonly cloudPiAgents = new Map<string, CloudPiAgentBinding>();

  constructor(
    local = new LocalProviderRuntime({
      toolGateway: createLocalAgentToolGateway,
    }),
    remote = new RemoteHostRuntime(),
    cloud = new CloudHostRuntime(),
    private readonly endLocalThread: (threadId: string) => Promise<unknown> =
      threadId => desktopThreadWorkspaceService.endThread(threadId),
    cloudPi?: CloudPiRuntime,
  ) {
    this.local = local;
    this.remote = remote;
    this.cloud = cloud;
    this.explicitCloudPi = cloudPi !== undefined;
    this.cloudPi = cloudPi ?? new CloudPiRuntime();
  }

  private createAgentRuntime(appId: string, baseUrl: string): CloudPiRuntime {
    return new CloudPiRuntime({
      baseUrl,
      agentAppId: appId,
      credentials: {
        acquire: signal => cloudPiCredentialBroker.acquireForAgent(appId, signal),
        invalidate: () => cloudPiCredentialBroker.invalidateCatalog(),
      },
    });
  }

  private runtimeForAgent(appId: string, baseUrl: string): CloudPiRuntime {
    const existing = this.cloudPiAgents.get(appId);
    if (existing && existing.baseUrl === baseUrl) return existing.runtime;
    const runtime = this.createAgentRuntime(appId, baseUrl);
    this.cloudPiAgents.set(appId, {
      entry: existing?.entry ?? null,
      baseUrl,
      runtime,
    });
    return runtime;
  }

  /** Aligns cloud-pi runtimes with the latest Mira ID cloud-agent directory. */
  syncCloudPiAgents(agents: readonly AccountServiceEntry[]): void {
    const seen = new Set<string>();
    for (const entry of agents) {
      const appId = entry.definition.appId;
      seen.add(appId);
      const runtime = this.runtimeForAgent(appId, entry.definition.resource);
      const binding = this.cloudPiAgents.get(appId);
      if (binding) {
        binding.entry = entry;
        binding.runtime = runtime;
      }
    }
    for (const appId of [...this.cloudPiAgents.keys()]) {
      if (!seen.has(appId)) this.cloudPiAgents.delete(appId);
    }
  }

  /** Refreshes cloud agents from Mira ID; one agent per connected cloud-pi server. */
  async refreshCloudPiAgents(force = false): Promise<CloudPiAgentsState> {
    const state = await cloudPiCredentialBroker.resolveAgents(force);
    if (state.status === 'ready') {
      this.syncCloudPiAgents(state.agents);
    } else if (state.status === 'empty' || state.status === 'signed_out') {
      this.cloudPiAgents.clear();
    }
    return state;
  }

  cloudPiRuntimeFor(appId?: string): CloudPiRuntime | null {
    if (appId) return this.cloudPiAgents.get(appId)?.runtime ?? null;
    const first = this.cloudPiAgents.values().next().value as
      | CloudPiAgentBinding
      | undefined;
    if (first) return first.runtime;
    return this.explicitCloudPi ? this.cloudPi : null;
  }

  runtimeForSession(sessionId: string, source?: SessionSource): ConversationRuntime {
    if (source === 'local-provider') return this.local;
    if (source === 'cloud-host') return this.cloud;
    if (source === 'cloud-pi') {
      const parsed = parseCloudPiSessionId(sessionId);
      if (parsed) return this.runtimeForAgent(parsed.appId, parsed.baseUrl);
      return this.cloudPiRuntimeFor() ?? this.cloudPi;
    }
    if (source) return this.remote;
    return sessionId.startsWith('local-') ? this.local : this.remote;
  }

  runtimeForSource(source: SessionSource): ConversationRuntime {
    return source === 'local-provider'
      ? this.local
      : source === 'cloud-host'
        ? this.cloud
        : source === 'cloud-pi'
          ? this.runtimeForSession('', 'cloud-pi')
          : this.remote;
  }

  private async listCloudPiSessions(): Promise<Session[]> {
    if (this.explicitCloudPi && this.cloudPiAgents.size === 0) {
      return this.cloudPi.listSessions();
    }
    const state = await this.refreshCloudPiAgents(false);
    if (state.status !== 'ready' || this.cloudPiAgents.size === 0) return [];
    const bindings = [...this.cloudPiAgents.values()];
    const results = await Promise.allSettled(
      bindings.map(binding => binding.runtime.listSessions()),
    );
    const sessions: Session[] = [];
    let failure: unknown = null;
    for (const result of results) {
      if (result.status === 'fulfilled') {
        sessions.push(...result.value);
      } else if (!isCloudPiAccessError(result.reason)) {
        failure ??= result.reason;
      }
    }
    if (sessions.length === 0 && failure) throw failure;
    return sessions.sort(
      (left, right) => right.updatedAt.getTime() - left.updatedAt.getTime(),
    );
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
    if (filter === 'cloud-pi') return this.listCloudPiSessions();
    // Connected cloud agents own their own directory state. A missing or
    // revoked agent must not turn every other conversation source into a
    // global list failure.
    const readCloudPi = async (): Promise<Session[]> => {
      if (useCloudAccountStore.getState().status !== 'signed_in') return [];
      try {
        return await this.listCloudPiSessions();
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

  createCloudPiSession(appId?: string, title?: string): Promise<Session> {
    const runtime = this.cloudPiRuntimeFor(appId);
    if (!runtime) {
      return Promise.reject(
        new RemoteHostError(
          'CLOUD_PI_NOT_CONNECTED',
          '当前 Mira ID 账号下没有已接入的烤派。',
        ),
      );
    }
    return runtime.createSession(title);
  }

  getLocalProviderDeletionImpact(providerId: string) {
    return this.local.getProviderDeletionImpact(providerId);
  }

  deleteLocalProvider(providerId: string, expectedSessionCount?: number) {
    return this.local.deleteProvider(providerId, expectedSessionCount);
  }
}

export const runtimeRegistry = new RuntimeRegistry();
