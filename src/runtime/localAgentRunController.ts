import type { OpenAiMessage } from '../provider/openAiStandardClient';
import { PiCoreAgentLoop } from './piAgentLoop';
import {
  getAgentExecutionStrength,
  type AgentExecutionStrengthId,
} from '../settings/agentExecutionStrength';
import type { LocalProviderExecutor } from './localProviderExecution';
import type { RuntimeEvent } from './conversationRuntime';
import type {
  ToolApprovalDecision,
  ToolApprovalRequest,
  ToolGatewayClient,
} from '../tools/toolGatewayClient';

// Local Agent lifecycle only.
//
// Provider request ownership deliberately lives in localProviderExecution.
// This controller owns Agent-specific state: run token, abort signal and the
// single pending approval. Suspension is supplied as a predicate by the caller,
// so Agent runs preserve the existing app-suspended semantics without retaining
// Provider clients after a run finishes.

interface PendingApproval {
  runToken: symbol;
  invocationId: string;
  resolve: (decision: ToolApprovalDecision) => void;
  reject: (error: Error) => void;
}

export interface LocalAgentRunInput {
  executor: LocalProviderExecutor;
  /** Effective thread strength, already snapshotted for this run. */
  strength: AgentExecutionStrengthId;
  initialMessages: readonly OpenAiMessage[];
  approvalRecipient?: string;
  /** Local Provider conversation id used as the Desktop MCP thread context. */
  threadId?: string;
  /** Current user turn used only to bind an explicitly named Cloud Host. */
  selectionText?: string;
  previousAssistantText?: string;
  attemptId?: string;
  sendOrder?: number;
  onSuperseded?: () => void;
  waitForForeground?: (signal?: AbortSignal) => Promise<void>;
  shouldPause?: () => boolean;
}

export interface LocalAgentRun {
  stream: AsyncIterable<RuntimeEvent>;
  abortController: AbortController;
  runToken: symbol;
}

export type LocalAgentToolGatewaySource =
  | ToolGatewayClient
  | ((
      selectionText?: string,
      previousAssistantText?: string,
      threadId?: string,
    ) => ToolGatewayClient);

const resolveToolGateway = (
  source: LocalAgentToolGatewaySource,
  selectionText?: string,
  previousAssistantText?: string,
  threadId?: string,
): ToolGatewayClient =>
  typeof source === 'function'
    ? source(selectionText, previousAssistantText, threadId)
    : source;

/**
 * A configured execution strength is a user safety boundary. If the effective
 * value cannot be read, never silently replace it with a different strength.
 */
export class LocalAgentExecutionStrengthUnavailableError extends Error {
  readonly code = 'LOCAL_AGENT_STRENGTH_UNAVAILABLE';

  constructor() {
    super('无法读取智能体执行强度，请打开「设置 → 通用 → 常规」检查设置后重试。');
    this.name = 'LocalAgentExecutionStrengthUnavailableError';
  }
}

export class LocalAgentRunSupersededError extends Error {}

export class LocalAgentRunController {
  private latestSendOrder = 0;
  private activeAbortController: AbortController | null = null;
  private activeRunToken: symbol | null = null;
  private attemptId?: string;
  private onSuperseded?: () => void;
  private pendingApproval: PendingApproval | null = null;

  constructor(private readonly toolGateway: LocalAgentToolGatewaySource) {}

  get active(): boolean {
    return this.activeRunToken !== null;
  }

  async beginRun(input: LocalAgentRunInput): Promise<LocalAgentRun> {
    // Request order belongs to the original send, not the time its async
    // attachment persistence/context assembly happened to finish.
    if (input.sendOrder !== undefined) {
      if (input.sendOrder < this.latestSendOrder) throw new LocalAgentRunSupersededError();
      this.latestSendOrder = input.sendOrder;
    }
    this.supersedeActiveRun('A newer local Agent run replaced the previous run');
    const abortController = new AbortController();
    const runToken = Symbol('local-agent-run');
    this.activeAbortController = abortController;
    this.activeRunToken = runToken;
    this.attemptId = input.attemptId;
    this.onSuperseded = input.onSuperseded;

    try {
      // A source factory supplies a fresh gateway for each run so Cloud account
      // / Host authority and tool aliases never leak into a later Agent run.
      const gateway = resolveToolGateway(
        this.toolGateway,
        input.selectionText,
        input.previousAssistantText,
        input.threadId,
      );
      const strength = getAgentExecutionStrength(input.strength);
      const loop = new PiCoreAgentLoop(gateway);
      const stream = await loop.run(
        input.initialMessages,
        (messages, tools, signal) => input.executor.streamMessages(messages, tools, signal),
        {
          strength: strength.id,
          maxToolRounds: strength.maxToolRounds,
          overallTimeoutMs:
            strength.maxDurationMinutes === null
              ? undefined
              : strength.maxDurationMinutes * 60_000,
          shouldPause: input.shouldPause,
          waitForForeground: input.waitForForeground,
          approvalRecipient: input.approvalRecipient,
          signal: abortController.signal,
          // A Local turn must stay answerable when the approved remote tool
          // channel is temporarily unreachable; Agent mode degrades to a plain
          // model round instead of failing the whole turn.
          onToolChannelUnavailable: 'continue-without-tools',
          requestApproval: (approval) =>
            this.waitForApprovalDecision(runToken, approval),
        },
      );
      return { stream, abortController, runToken };
    } catch (error) {
      this.releaseRun(abortController, runToken);
      abortController.abort();
      this.rejectPendingApproval(
        new Error('Local Agent setup failed before the run started'),
        runToken,
      );
      throw error;
    }
  }

  finishRun(run: LocalAgentRun): void {
    this.releaseRun(run.abortController, run.runToken);
    this.rejectPendingApproval(
      new Error('Local Agent run ended before approval was resolved'),
      run.runToken,
    );
  }

  resolveToolApproval(invocationId: string, decision: ToolApprovalDecision, attemptId?: string): void {
    if (attemptId !== undefined && this.attemptId !== attemptId) return;
    const pending = this.pendingApproval;
    if (!pending || pending.invocationId !== invocationId) return;
    this.pendingApproval = null;
    pending.resolve(decision);
  }

  cancelActiveRun(attemptId?: string): void {
    if (attemptId !== undefined && this.attemptId !== attemptId) return;
    this.activeAbortController?.abort();
    this.rejectPendingApproval(new Error('Local Agent run was cancelled'));
    this.releaseRun(this.activeAbortController, this.activeRunToken);
  }

  private supersedeActiveRun(reason: string): void {
    this.activeAbortController?.abort();
    this.onSuperseded?.();
    this.rejectPendingApproval(new Error(reason));
    this.releaseRun(this.activeAbortController, this.activeRunToken);
  }

  private releaseRun(
    abortController: AbortController | null,
    runToken: symbol | null,
  ): void {
    if (this.activeAbortController === abortController) {
      this.activeAbortController = null;
    }
    if (this.activeRunToken === runToken) {
      this.activeRunToken = null;
      this.attemptId = undefined;
      this.onSuperseded = undefined;
    }
  }

  private waitForApprovalDecision(
    runToken: symbol,
    approval: ToolApprovalRequest,
  ): Promise<ToolApprovalDecision> {
    if (this.activeRunToken !== runToken) {
      return Promise.reject(new Error('Local Agent run is no longer active'));
    }
    this.rejectPendingApproval(
      new Error('A newer tool approval replaced the previous request'),
    );

    return new Promise<ToolApprovalDecision>((resolve, reject) => {
      this.pendingApproval = {
        runToken,
        invocationId: approval.invocationId,
        resolve,
        reject,
      };
    });
  }

  private rejectPendingApproval(error: Error, runToken?: symbol): void {
    const pending = this.pendingApproval;
    if (!pending || (runToken && pending.runToken !== runToken)) return;
    this.pendingApproval = null;
    pending.reject(error);
  }
}
