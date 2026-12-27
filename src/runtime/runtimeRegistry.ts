import type { Session, SessionSource } from '../types';
import { RemoteHostError } from '../api/remoteHttp';
import { requestDesktopConnection, useDesktopConnectionStore } from '../connectivity/desktopConnectionAuthority';
import { LocalProviderRuntime } from './localProviderRuntime';
import { RemoteHostRuntime } from './remoteHostRuntime';
import { CloudHostRuntime } from './cloudHostRuntime';
import { CloudPiRuntime } from '../cloud/cloudPiRuntime';
import {
  cloudPiCredentialBroker,
  isCloudPiAccessError,
  type CloudPiAgentsState,
} from '../cloud/cloudPiCredentials';
import { getSelectedCloudAgent } from '../cloud/cloudAgentSelection';
import { matchesMobileAgentBinding, mobileAgentKey, resolveMobileAdapter } from '../cloud/mobileAgentAdapter';
import type { AccountServiceEntry } from '../mcp/accountServiceRegistry';
import { useCloudAccountStore } from '../cloud/cloudAccountStore';
import type { ConversationRuntime } from './conversationRuntime';
import { createLocalAgentToolGateway } from '../tools/localAgentToolGateway';
import { desktopThreadWorkspaceService } from '../mcp/desktopThreadWorkspace';

export type SessionSourceFilter = 'all' | SessionSource;

interface CloudPiAgentBinding {
  accountId: string;
  key: string;
  entry: AccountServiceEntry;
  runtime: CloudPiRuntime;
}

interface AgentRefresh {
  accountId: string | undefined;
  force: boolean;
  promise: Promise<CloudPiAgentsState>;
  replacement?: Promise<CloudPiAgentsState>;
}

const signedInAccount = () => {
  const { status, account } = useCloudAccountStore.getState();
  return status === 'signed_in' ? account?.id : undefined;
};

const missingCloudAgent = () => new RemoteHostError(
  'CLOUD_PI_NOT_BOUND',
  '云端应用已切换或不可用，请重新选择。',
);

// Chat resolves its runtime while rendering. A stale route must remain
// renderable, but it must never pick an endpoint from a stored session ID.
const unavailableCloudAgent: ConversationRuntime = {
  kind: 'cloud-pi',
  listSessions: async () => [],
  getMessages: async () => { throw missingCloudAgent(); },
  deleteSession: async () => { throw missingCloudAgent(); },
  sendMessage: async () => { throw missingCloudAgent(); },
  cancelActiveRun: () => undefined,
};

export class RuntimeRegistry {
  private pendingRemoteList: { key: string; promise: Promise<Session[]> } | null = null;
  readonly remote: RemoteHostRuntime;
  readonly cloud: CloudHostRuntime;
  readonly local: LocalProviderRuntime;
  private selectedAgent: CloudPiAgentBinding | null = null;
  private readonly bindingListeners = new Set<() => void>();
  private pendingAgents: AgentRefresh | null = null;

  constructor(
    local = new LocalProviderRuntime({
      toolGateway: createLocalAgentToolGateway,
    }),
    remote = new RemoteHostRuntime(),
    cloud = new CloudHostRuntime(),
    private readonly endLocalThread: (threadId: string) => Promise<unknown> =
      threadId => desktopThreadWorkspaceService.endThread(threadId),
  ) {
    this.local = local;
    this.remote = remote;
    this.cloud = cloud;
  }

  readonly subscribeCloudPiBinding = (listener: () => void): (() => void) => {
    this.bindingListeners.add(listener);
    return () => { this.bindingListeners.delete(listener); };
  };

  private setBinding(next: CloudPiAgentBinding | null): void {
    if (next === this.selectedAgent) return;
    this.selectedAgent?.runtime.dispose();
    this.selectedAgent = next;
    this.bindingListeners.forEach(listener => listener());
  }

  clearCloudPiAgents(): void {
    this.pendingAgents = null;
    this.setBinding(null);
  }

  private bindAgent(accountId: string, entry: AccountServiceEntry | null): void {
    const adapter = entry && resolveMobileAdapter(entry);
    if (!entry || !adapter) {
      this.setBinding(null);
      return;
    }
    const key = mobileAgentKey(entry);
    if (this.selectedAgent?.accountId === accountId &&
        matchesMobileAgentBinding(this.selectedAgent.entry, entry)) return;
    const { appId, serviceId, resource } = entry.definition;
    const runtime = new CloudPiRuntime({
      baseUrl: resource,
      binding: { accountId, appId, serviceId },
      mobileAdapter: adapter,
      credentials: {
        acquire: signal => cloudPiCredentialBroker.acquireForBinding(accountId, entry, signal),
        invalidate: () => cloudPiCredentialBroker.invalidateCatalog(),
      },
    });
    this.setBinding({
      accountId, key, entry, runtime,
    });
  }

  /** A catalog can contain many compatible services, but only one owns this slot. */
  async refreshCloudPiAgents(force = false): Promise<CloudPiAgentsState> {
    const accountId = signedInAccount();
    const pending = this.pendingAgents;
    if (pending && pending.accountId === accountId && (!force || pending.force)) {
      return pending.promise;
    }

    // A forced refresh may overtake an ordinary history load. Let callers
    // awaiting that load share its replacement, but never bridge account changes.
    const request: AgentRefresh = {
      accountId,
      force,
      promise: cloudPiCredentialBroker.resolveAgents(force).then(async (state): Promise<CloudPiAgentsState> => {
        const current = () => this.pendingAgents === request && signedInAccount() === accountId;
        const superseded = () => request.replacement ??
          { status: 'unavailable' as const, message: '应用列表已变更', retryable: true };
        if (!current()) return superseded();
        if (state.status === 'unavailable') return state;
        if (!accountId || state.status === 'signed_out' ||
            (state.status === 'ready' && accountId !== state.accountId)) {
          this.setBinding(null);
          return { status: 'signed_out', message: '账号已切换' };
        }
        const entries = state.status === 'ready' ? state.agents : [];
        const previous = this.selectedAgent;
        if (previous && (previous.accountId !== accountId ||
            entries.filter(entry => mobileAgentKey(entry) === previous.key).length !== 1)) {
          // A revoked stream must stop even if persisting the reselect marker fails.
          this.setBinding(null);
        }
        const selected = await getSelectedCloudAgent(accountId, entries);
        if (!current()) return superseded();
        this.bindAgent(accountId, selected);
        return state;
      }),
    };
    if (pending && pending.accountId === accountId) pending.replacement = request.promise;
    this.pendingAgents = request;
    try {
      return await request.promise;
    } finally {
      if (this.pendingAgents === request) this.pendingAgents = null;
    }
  }

  private currentCloudPiRuntime(): CloudPiRuntime | null {
    const selected = this.selectedAgent;
    return selected && selected.accountId === signedInAccount() ? selected.runtime : null;
  }

  cloudPiRuntimeFor(key: string): CloudPiRuntime | null {
    return this.selectedAgent?.key === key ? this.currentCloudPiRuntime() : null;
  }

  runtimeForSession(sessionId: string, source?: SessionSource): ConversationRuntime {
    if (source === 'local-provider') return this.local;
    if (source === 'cloud-host') return this.cloud;
    if (source === 'cloud-pi') {
      const selected = this.currentCloudPiRuntime();
      return selected?.ownsSession(sessionId) ? selected : unavailableCloudAgent;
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
          ? this.currentCloudPiRuntime() ?? unavailableCloudAgent
          : this.remote;
  }

  private async listCloudPiSessions(): Promise<Session[]> {
    const state = await this.refreshCloudPiAgents(false);
    if (state.status !== 'ready' || state.accountId !== signedInAccount()) return [];
    const runtime = this.currentCloudPiRuntime();
    if (!runtime || !state.agents.some(entry => this.cloudPiRuntimeFor(mobileAgentKey(entry)) === runtime)) return [];
    try {
      const sessions = await runtime.listSessions();
      return runtime === this.currentCloudPiRuntime() ? sessions : [];
    } catch (error) {
      if (runtime !== this.currentCloudPiRuntime() || isCloudPiAccessError(error)) return [];
      throw error;
    }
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

  async createCloudPiSession(key: string, title?: string): Promise<Session> {
    const runtime = this.cloudPiRuntimeFor(key);
    if (!runtime) throw missingCloudAgent();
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
