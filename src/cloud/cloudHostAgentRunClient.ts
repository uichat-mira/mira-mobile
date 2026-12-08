import type { PostSseSession } from '../api/postSse';
import { RemoteHostError, type RemoteJsonRequest } from '../api/remoteHttp';
import { requestCloudRelayJson, openCloudRelayPostSse } from '../api/cloudRelay';
import {
  parseRemoteAgentRun,
  parseRemoteChatStreamEvent,
  type RemoteChatStreamEvent,
  parseRemoteManifest,
  type RemoteAgentRun,
  type RemoteManifest,
} from '../protocol/remoteHostV1';
import type { HostAgentRunClient } from '../runtime/durableHostAgentRuntime';
import { assertDesktopConnectionActive } from '../connectivity/desktopConnectionAuthority';
import { useCloudAccountStore } from './cloudAccountStore';
import {
  cloudRelayEntry,
  type CloudRelayAccess,
  type CloudRelayEntry,
} from './cloudRelayEntry';

type AgentOperation<T> = Pick<
  RemoteJsonRequest<T>,
  'path' | 'method' | 'signal' | 'parse' | 'body'
>;

/**
 * Cloud identity/transport adapter for the existing DurableHostAgentRuntime.
 * The Host's canonical Agent Run, scope and approval rules are unchanged.
 * The Cloud Relay ticket only authenticates transport and is never a Host
 * business bearer credential.
 */
export class CloudHostAgentRunClient implements HostAgentRunClient {
  private boundAccess: CloudRelayAccess | null = null;

  constructor(
    accountId: string,
    private readonly entry: Pick<CloudRelayEntry, 'discover' | 'assertCurrentAccess'> =
      cloudRelayEntry,
    private readonly json: typeof requestCloudRelayJson = requestCloudRelayJson,
    private readonly ownerIsActive: () => boolean = () => {
      // A Cloud Agent thread belongs to its route-selected account and to the
      // active Cloud transport. Opening history stays possible; new reads for
      // mutations and observations stop once Cloud is no longer active.
      const state = useCloudAccountStore.getState();
      try {
        assertDesktopConnectionActive('cloud');
      } catch {
        return false;
      }
      return state.status === 'signed_in' && state.account?.id === accountId;
    },
    private readonly sse: typeof openCloudRelayPostSse = openCloudRelayPostSse,
  ) {}

  private assertOwner(): void {
    if (!this.ownerIsActive()) {
      throw new RemoteHostError('CLOUD_AGENT_SESSION_CHANGED',
        'Mira Cloud identity changed; reopen the Agent conversation', 403);
    }
  }

  private async currentAccess(): Promise<CloudRelayAccess> {
    this.assertOwner();
    const access = await this.entry.discover();
    this.assertOwner();
    this.entry.assertCurrentAccess(access);
    if (this.boundAccess && this.boundAccess !== access) {
      throw new RemoteHostError('CLOUD_AGENT_SESSION_CHANGED',
        'Agent operation cannot switch to a different Cloud Host or session', 403);
    }
    this.boundAccess = access;
    return access;
  }

  private async request<T>(operation: AgentOperation<T>): Promise<T> {
    const access = await this.currentAccess();
    const result = await this.json(access.target, access.tickets, {
      ...operation,
      hostUrl: access.target.endpoint,
      allowInsecureDevelopment: false,
    });
    this.assertOwner();
    this.entry.assertCurrentAccess(access);
    return result;
  }

  async recoverAgentRun(runId: string, signal?: AbortSignal): Promise<PostSseSession<RemoteChatStreamEvent>> {
    const access = await this.currentAccess();
    if (signal?.aborted) throw new RemoteHostError('REQUEST_ABORTED', 'Recovery was cancelled before dispatch');
    const session = this.sse(access.target, access.tickets, {
      hostUrl: access.target.endpoint,
      allowInsecureDevelopment: false,
      credential: '',
      path: '/agent/runs/' + encodeURIComponent(runId) + '/recover',
      body: {},
      parse: parseRemoteChatStreamEvent,
    });
    const self = this;
    return {
      abort: session.abort,
      events: (async function* () {
        try {
          for await (const event of session.events) {
            self.assertOwner();
            self.entry.assertCurrentAccess(access);
            yield event;
          }
        } finally {
          session.abort();
        }
      })(),
    };
  }

  getManifest(signal?: AbortSignal): Promise<RemoteManifest> {
    return this.request({
      path: '/remote/v1/manifest',
      signal,
      parse: parseRemoteManifest,
    });
  }

  getAgentRun(runId: string, signal?: AbortSignal): Promise<RemoteAgentRun> {
    return this.agentRequest(runId, 'GET', '', signal);
  }

  approveAgentRun(runId: string, approvalId: string): Promise<RemoteAgentRun> {
    return this.agentRequest(runId, 'POST', '/approve', undefined, { approvalId });
  }

  rejectAgentRun(runId: string, approvalId: string): Promise<RemoteAgentRun> {
    return this.agentRequest(runId, 'POST', '/reject', undefined, { approvalId });
  }

  cancelAgentRun(runId: string): Promise<RemoteAgentRun> {
    return this.agentRequest(runId, 'POST', '/cancel');
  }

  private agentRequest(
    runId: string,
    method: 'GET' | 'POST',
    suffix: string,
    signal?: AbortSignal,
    body?: { approvalId: string },
  ): Promise<RemoteAgentRun> {
    if (!runId.trim()) {
      throw new RemoteHostError('AGENT_RUN_ID_REQUIRED', 'Missing Agent Run id');
    }
    return this.request({
      path: '/agent/runs/' + encodeURIComponent(runId) + suffix,
      method,
      signal,
      ...(body ? { body } : {}),
      parse: parseRemoteAgentRun,
    });
  }
}
