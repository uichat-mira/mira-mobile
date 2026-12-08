import type { PostSseSession } from '../api/postSse';
import type { RemoteChatStreamEvent } from '../protocol/remoteHostV1';
import { RemoteHostError } from '../api/remoteHttp';
import {
  remoteMiraHostClient,
  type RemoteMiraHostClient,
} from '../api/remoteMiraHost';
import { assertDesktopConnectionActive } from '../connectivity/desktopConnectionAuthority';
import { parseRemoteDurableBinding } from '../protocol/remoteHostV1';
import type {
  RemoteAgentRun,
  RemoteDeviceScope,
  RemoteManifest,
} from '../protocol/remoteHostV1';

/** Same Host Agent Run business contract, independent of Cloud/paired transport. */
export type HostAgentRunClient = Pick<
  RemoteMiraHostClient,
  'getManifest' | 'getAgentRun' | 'approveAgentRun' | 'rejectAgentRun' | 'cancelAgentRun' | 'recoverAgentRun'
>;

export type DurableHostAgentAction = 'approve' | 'reject' | 'cancel' | 'recover';

const AGENT_ROUTES = {
  read: 'GET /agent/runs/:runId',
  approve: 'POST /agent/runs/:runId/approve',
  reject: 'POST /agent/runs/:runId/reject',
  cancel: 'POST /agent/runs/:runId/cancel',
  recover: 'POST /agent/runs/:runId/recover',
} as const;

const TERMINAL_STATUSES = new Set<RemoteAgentRun['status']>([
  'completed',
  'failed',
  'blocked',
  'cancelled',
]);

const capabilityForAction = (
  action: 'read' | DurableHostAgentAction,
): { scope: RemoteDeviceScope; route: string } =>
  action === 'read'
    ? { scope: 'agent:read', route: AGENT_ROUTES.read }
    : action === 'cancel' || action === 'recover'
      ? { scope: 'agent:control', route: AGENT_ROUTES[action] }
      : {
          scope: 'agent:approve',
          route: action === 'approve' ? AGENT_ROUTES.approve : AGENT_ROUTES.reject,
        };

const waitForPoll = (delayMs: number, signal?: AbortSignal) =>
  new Promise<void>(resolve => {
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

    timer = setTimeout(finish, delayMs);
    signal?.addEventListener('abort', finish, { once: true });
  });

const fingerprintRun = (run: RemoteAgentRun) =>
  JSON.stringify([
    run.updatedAt,
    run.status,
    run.pendingApproval?.id ?? null,
    run.blockedReason ?? null,
    run.terminalReason ?? null,
  ]);

export function assertDurableHostRunBelongsToThread(
  run: RemoteAgentRun,
  threadId: string,
  runId?: string,
): RemoteAgentRun {
  if (run.threadId !== threadId || (runId !== undefined && run.id !== runId)) {
    throw new RemoteHostError(
      'AGENT_RUN_THREAD_MISMATCH',
      'Mira Host returned an Agent Run that does not belong to this thread',
    );
  }
  return run;
}

export class DurableHostAgentRuntimeAdapter {
  constructor(
    private readonly remote: HostAgentRunClient = remoteMiraHostClient,
    private readonly pollIntervalMs = 1_200,
    private readonly assertTransportActive: () => void = () => undefined,
    private readonly recoveryTimeoutMs = 30_000,
  ) {}

  private assertCapability(
    manifest: RemoteManifest,
    action: 'read' | DurableHostAgentAction,
  ) {
    const required = capabilityForAction(action);
    if (!manifest.device.scopes.includes(required.scope)) {
      throw new RemoteHostError(
        'REMOTE_SCOPE_REQUIRED',
        `Paired device is missing required scope: ${required.scope}`,
        403,
        { scope: required.scope },
      );
    }
    if (!manifest.routes.agent.includes(required.route)) {
      throw new RemoteHostError(
        'AGENT_ROUTE_UNAVAILABLE',
        `Mira Host does not advertise required Agent route: ${required.route}`,
        403,
        { route: required.route },
      );
    }
  }

  async readRun(threadId: string, runId: string, signal?: AbortSignal): Promise<RemoteAgentRun> {
    const manifest = await (signal ? this.remote.getManifest(signal) : this.remote.getManifest());
    this.assertCapability(manifest, 'read');
    return assertDurableHostRunBelongsToThread(
      await (signal ? this.remote.getAgentRun(runId, signal) : this.remote.getAgentRun(runId)),
      threadId,
      runId,
    );
  }

  async resolve(
    threadId: string,
    runId: string,
    action: DurableHostAgentAction,
    approvalId?: string,
  ): Promise<RemoteAgentRun> {
    // Approval/rejection/cancel are new Host mutations, so they must obey the
    // active Desktop transport even for an already-open Agent thread.
    this.assertTransportActive();
    const manifest = await this.remote.getManifest();
    this.assertCapability(manifest, 'read');
    this.assertCapability(manifest, action);

    const current = assertDurableHostRunBelongsToThread(
      await this.remote.getAgentRun(runId),
      threadId,
      runId,
    );
    if (TERMINAL_STATUSES.has(current.status)) {
      throw new RemoteHostError('AGENT_RUN_ACTION_UNAVAILABLE', 'Agent Run has already settled');
    }
    if (action === 'recover') {
      return this.recover(current);
    }
    if (action === 'cancel') {
      return assertDurableHostRunBelongsToThread(await this.remote.cancelAgentRun(runId), threadId, runId);
    }
    if (current.status !== 'waiting_approval' || !current.pendingApproval) {
      throw new RemoteHostError('AGENT_RUN_ACTION_UNAVAILABLE', 'Agent Run is not waiting for approval');
    }
    if (!approvalId || current.pendingApproval.id !== approvalId ||
        current.pendingApproval.runId !== runId) {
      throw new RemoteHostError('AGENT_APPROVAL_CHANGED', '审批请求已变化，请核对新的请求后再操作');
    }
    const updated = action === 'approve'
      ? await this.remote.approveAgentRun(runId, approvalId)
      : await this.remote.rejectAgentRun(runId, approvalId);
    return assertDurableHostRunBelongsToThread(updated, current.threadId, runId);
  }

  private async recover(current: RemoteAgentRun): Promise<RemoteAgentRun> {
    // Bound only the client's confirmation window, not the lifetime of the
    // original Host Submission. An uncertain response must never resend chat.
    const controller = new AbortController();
    let session: PostSseSession<RemoteChatStreamEvent> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new RemoteHostError(
        'AGENT_RECOVERY_UNCONFIRMED', '恢复确认超时，Host 可能仍在运行，请刷新原运行状态。',
      )), this.recoveryTimeoutMs);
    });
    const confirm = async () => {
      const opened = await this.remote.recoverAgentRun(current.id, controller.signal);
      if (controller.signal.aborted) {
        opened.abort();
        throw new RemoteHostError('REQUEST_ABORTED', 'Recovery confirmation ended');
      }
      session = opened;
      for await (const event of opened.events) {
        if (event.type === 'error') {
          throw new RemoteHostError('CHAT_STREAM_ERROR', String(event.errorText));
        }
        if (event.type === 'finish') break;
        if (event.type !== 'data-durable-binding') continue;
        const binding = parseRemoteDurableBinding(event.data);
        if (binding.runId !== current.id || binding.threadId !== current.threadId ||
            binding.userId !== current.userId) {
          throw new RemoteHostError('AGENT_RUN_THREAD_MISMATCH', 'Host recovery binding does not match');
        }
        return await this.readRun(current.threadId, current.id, controller.signal);
      }
      throw new RemoteHostError('CHAT_STREAM_INCOMPLETE', 'Host recovery was not confirmed');
    };
    try {
      return await Promise.race([confirm(), timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
      session?.abort();
    }
  }

  async *observeRun(
    threadId: string,
    runId: string,
    signal?: AbortSignal,
  ): AsyncIterable<RemoteAgentRun> {
    try {
      const manifest = await this.remote.getManifest(signal);
      if (signal?.aborted) return;
      this.assertCapability(manifest, 'read');

      let lastFingerprint: string | null = null;
      while (!signal?.aborted) {
        const run = assertDurableHostRunBelongsToThread(
          await this.remote.getAgentRun(runId, signal),
          threadId,
          runId,
        );
        if (signal?.aborted) return;
        const fingerprint = fingerprintRun(run);
        if (fingerprint !== lastFingerprint) {
          lastFingerprint = fingerprint;
          yield run;
        }
        if (TERMINAL_STATUSES.has(run.status)) return;
        await waitForPoll(this.pollIntervalMs, signal);
      }
    } catch (error) {
      if (
        signal?.aborted &&
        error instanceof RemoteHostError &&
        error.code === 'REQUEST_ABORTED'
      ) {
        return;
      }
      throw error;
    }
  }
}

export const durableHostAgentRuntime = new DurableHostAgentRuntimeAdapter(
  remoteMiraHostClient,
  1_200,
  () => assertDesktopConnectionActive('direct'),
);
