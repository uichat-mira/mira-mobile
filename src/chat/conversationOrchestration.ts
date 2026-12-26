import type { ChatMessage } from '../types';
import type { ChatAttachment } from './chatAttachment';
import { localFinishOutcome } from '../local/localTurn';
import { getChatSendErrorMessage, localTurnMessage } from './chatSessionState';
import type {
  ConversationRuntime,
  ApprovalDecisionRecord,
  RuntimeEvent,
  RuntimeKind,
} from '../runtime/conversationRuntime';

export type ConversationStreamPhase =
  | 'idle'
  | 'thinking'
  | 'running-tool'
  | 'continuing'
  | 'waiting-approval'
  | 'paused'
  | 'incomplete'
  | 'degraded'
  | 'completed'
  | 'error';

export type ConversationActivityStatus =
  | 'requested'
  | 'running'
  | 'awaiting-approval'
  | 'approved'
  | 'rejected'
  | 'completed'
  | 'truncated'
  | 'failed';

export interface ConversationStreamApproval {
  invocationId: string;
  callId: string;
  name: string;
  message: string;
  scope?: string;
}

export type ConversationStreamPauseReason =
  | 'interrupted'
  | 'app-suspended'
  | 'timeout'
  | 'cancelled'
  | 'approval-rejected'
  | 'approval-expired'
  | 'budget-exhausted';

export type ConversationStreamErrorKind =
  | 'provider-or-host'
  | 'cancelled'
  | 'timeout';

export type ConversationLifecycleEvent =
  | { type: 'turn-started'; messageId: string }
  | { type: 'agent-reset' }
  /** Clears only the in-flight approval action, without dropping the pending request. */
  | { type: 'clear-approval-action' }
  /** Clears both the pending approval request and the in-flight approval action. */
  | { type: 'clear-approval' }
  | { type: 'text'; text: string }
  | {
      type: 'activity';
      callId: string;
      name: string;
      status: ConversationActivityStatus;
      detail?: string;
      approvalDecision?: ApprovalDecisionRecord;
    }
  | { type: 'approval-required'; approval: ConversationStreamApproval }
  | { type: 'approval-resolved'; callId: string; name: string; approved: boolean; decisionRecord: ApprovalDecisionRecord }
  | { type: 'phase'; phase: ConversationStreamPhase }
  | {
      type: 'notice';
      code:
        | 'tool-channel-unavailable'
        | 'toolset-degraded'
        | 'cloud-tools-unavailable'
        | 'cloud-tools-unauthorized'
        | 'cloud-tools-session-invalid'
        | 'cloud-tools-host-ambiguous'
        | 'mcp-service-degraded';
    }
  | { type: 'pause'; reason: ConversationStreamPauseReason }
  | { type: 'canonical-read-failed'; error: unknown }
  | { type: 'canonical-reload'; messages: ChatMessage[] }
  | {
      type: 'failure';
      kind: ConversationStreamErrorKind;
      beforeRetry?: true;
      messageId: string;
      message: string;
    };

export interface ConversationLifecycleSink {
  emit(event: ConversationLifecycleEvent): void;
}

export interface ConversationLifecycleOptions {
  runtime: ConversationRuntime;
  /** Canonical read used after completion and after failure so the stream never invents an Assistant message. */
  loadCanonicalMessages(): Promise<ChatMessage[] | null>;
  refreshSessionTitle(): void;
}

export interface ConversationSendInput {
  localAttemptId?: string;
  content: string;
  messageId: string;
  attachments?: readonly ChatAttachment[];
}

/**
 * The orchestration layer replaces the whole Assistant text on every delta.
 * Emitting every raw stream frame therefore re-renders the growing string at
 * network granularity. Coalesce trailing updates into a ~24ms window while
 * still emitting the first delta immediately and flushing the final text.
 */
const TEXT_UPDATE_INTERVAL_MS = 24;

class TextUpdateThrottle {
  private latest = '';
  private emitted: string | null = null;
  private lastEmittedAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly emit: (text: string) => void) {}

  push(text: string): void {
    this.latest = text;
    if (text === this.emitted) return;

    const elapsed = Date.now() - this.lastEmittedAt;
    if (elapsed >= TEXT_UPDATE_INTERVAL_MS) {
      this.flush();
      return;
    }
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, TEXT_UPDATE_INTERVAL_MS - elapsed);
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.latest === this.emitted) return;
    // An empty turn must not create a transient Assistant bubble.
    if (this.latest.length === 0 && this.emitted === null) return;
    this.emitted = this.latest;
    this.lastEmittedAt = Date.now();
    this.emit(this.latest);
  }

  dispose(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

export interface DispatchConversationTurnOptions {
  content: string;
  /** Reuse the same user-message id on retry so an uncertain reconnect cannot duplicate it. */
  messageId?: string;
  agentEnabled?: boolean;
  /** Composer attachments for this turn; not part of the persisted transcript. */
  attachments?: readonly ChatAttachment[];
  /**
   * Timestamp (ms) of the user message that started this turn. Used to tell a
   * canonical Assistant reply for *this* turn apart from older history, so a
   * failure is only suppressed when this turn's reply was already persisted.
   */
  userTimestamp: number;
}

export interface ConversationTurnOutcome {
  messageId: string;
  cancelled: boolean;
  /** True when an actionable failure was surfaced (never set for a user cancel). */
  failed: boolean;
}

export class ConversationOrchestrator {
  private abortRequested = false;
  private localAttemptId?: string;

  constructor(
    private readonly options: ConversationLifecycleOptions,
    private readonly send: (
      input: ConversationSendInput,
    ) => Promise<AsyncIterable<RuntimeEvent>>,
  ) {}

  async dispatchTurn(
    input: DispatchConversationTurnOptions,
    sink: ConversationLifecycleSink,
    createMessageId: () => string,
  ): Promise<ConversationTurnOutcome> {
    const messageId = input.messageId ?? createMessageId();
    const useLocalAgent = Boolean(input.agentEnabled);

    this.abortRequested = false;
    sink.emit({ type: 'turn-started', messageId });
    if (useLocalAgent) {
      sink.emit({ type: 'agent-reset' });
      sink.emit({ type: 'phase', phase: 'thinking' });
    }

    const userTimestamp = input.userTimestamp;
    const localAttemptId = this.options.runtime.kind === 'local-provider' ? createMessageId() : undefined;
    let finishReason: string | null = null;

    let replyText = '';
    const textUpdates = new TextUpdateThrottle(text =>
      sink.emit({ type: 'text', text }),
    );
    let agentPaused = false;
    let sawToolResult = false;
    // Set when the runtime reports it answered without tools because the tool
    // channel was unavailable. The end-of-turn phase then stays 'degraded'
    // instead of claiming a full Agent completion, so the UI keeps the notice
    // visible for the whole turn.
    let agentDegraded = false;
    try {
      const stream = await this.send({
        content: input.content,
        messageId,
        ...(localAttemptId ? { localAttemptId } : {}),
        ...(input.attachments && input.attachments.length > 0
          ? { attachments: input.attachments }
          : {}),
      });
      this.localAttemptId = localAttemptId;
      // Stop may have arrived while the local credential preflight was pending.
      if (this.abortRequested && localAttemptId) this.options.runtime.cancelActiveRun(localAttemptId);
      for await (const event of stream) {
        if (this.abortRequested && !localAttemptId) break;
        if (event.type === 'finish') finishReason = event.reason;
        if (event.type === 'text-delta') {
          replyText += event.delta;
          if (useLocalAgent && sawToolResult) {
            sink.emit({ type: 'phase', phase: 'continuing' });
          }
        } else if (useLocalAgent) {
          switch (event.type) {
            case 'tool-call':
              emitActivity(sink, event.callId, event.name, 'requested');
              break;
            case 'tool-running':
              emitActivity(sink, event.callId, event.name, 'running');
              sink.emit({ type: 'phase', phase: 'running-tool' });
              break;
            case 'approval-required':
              emitActivity(sink, event.callId, event.name, 'awaiting-approval');
              sink.emit({
                type: 'approval-required',
                approval: {
                  invocationId: event.invocationId,
                  callId: event.callId,
                  name: event.name,
                  message: event.message,
                  ...(event.scope ? { scope: event.scope } : {}),
                },
              });
              sink.emit({ type: 'clear-approval-action' });
              sink.emit({ type: 'phase', phase: 'waiting-approval' });
              break;
            case 'approval-resolved':
              emitActivity(
                sink,
                event.callId,
                event.name,
                event.decision === 'approved' ? 'approved' : 'rejected',
                undefined,
                event.decisionRecord ?? { source: 'manual' },
              );
              if (event.decisionRecord?.source !== 'automatic') sink.emit({ type: 'clear-approval' });
              sink.emit({
                type: 'approval-resolved',
                callId: event.callId,
                name: event.name,
                approved: event.decision === 'approved',
                decisionRecord: event.decisionRecord ?? { source: 'manual' },
              });
              sink.emit({
                type: 'phase',
                phase: event.decision === 'approved' ? 'running-tool' : 'paused',
              });
              break;
            case 'tool-result':
              sawToolResult = true;
              emitActivity(
                sink,
                event.callId,
                event.name,
                event.failed ? 'failed' : event.truncated ? 'truncated' : 'completed',
                event.failed && event.errorCode
                  ? `错误码：${event.errorCode}\n${event.content}`
                  : event.truncated
                    ? `结果超过上下文限制，已截断后继续：${event.content}`
                    : event.content,
              );
              sink.emit({ type: 'phase', phase: 'continuing' });
              break;
            case 'notice':
              // Non-error: the turn keeps going, but the notice must stay
              // visible so the skipped or partial tooling is never hidden.
              agentDegraded = true;
              sink.emit({ type: 'notice', code: event.code });
              sink.emit({ type: 'phase', phase: 'degraded' });
              break;
            case 'run-paused':
              agentPaused = true;
              sink.emit({ type: 'clear-approval' });
              sink.emit({ type: 'pause', reason: event.reason });
              sink.emit({ type: 'phase', phase: 'paused' });
              break;
            case 'error':
              sink.emit({ type: 'phase', phase: 'error' });
              throw new Error(event.message);
            default:
              break;
          }
        } else if (event.type === 'error') {
          throw new Error(event.message);
        }
        textUpdates.push(replyText);
      }
      textUpdates.flush();
      const canonicalMessages = await this.options.loadCanonicalMessages();
      this.options.refreshSessionTitle();
      if (canonicalMessages) {
        sink.emit({ type: 'canonical-reload', messages: canonicalMessages });
      }

      // A terminal event can still be followed by an error. Do not publish
      // completion until the stream and its corresponding write have settled.
      if (!agentPaused && !this.abortRequested) {
        if (localAttemptId) {
          const recorded = canonicalMessages?.find(message => message.id === messageId)?.localTurn;
          const terminal = localFinishOutcome(replyText, finishReason);
          const turn = recorded?.attemptId === localAttemptId
            ? recorded
            : { attemptId: localAttemptId, outcome: terminal };
          const confirmed = hasCurrentTurnAssistant(canonicalMessages, messageId, userTimestamp, localAttemptId);
          const message = turn.outcome === 'completed' && !confirmed
            ? localTurnMessage({ attemptId: localAttemptId, outcome: 'unknown' })
            : localTurnMessage(turn);
          if (message) {
            if (useLocalAgent) sink.emit({ type: 'phase', phase: 'incomplete' });
            sink.emit({ type: 'failure', kind: 'provider-or-host', messageId, message });
            return { messageId, cancelled: false, failed: true };
          }
        }
        if (useLocalAgent) {
          sink.emit({ type: 'phase', phase: agentDegraded ? 'degraded' : 'completed' });
        }
      }
      return { messageId, cancelled: this.abortRequested, failed: false };
    } catch (error) {
      textUpdates.flush();
      const canonicalMessages = await this.options.loadCanonicalMessages();
      this.options.refreshSessionTitle();
      if (canonicalMessages) {
        sink.emit({ type: 'canonical-reload', messages: canonicalMessages });
      }
      const recorded = canonicalMessages?.find(message => message.id === messageId)?.localTurn;
      const uncertain = recorded?.attemptId === localAttemptId && recorded?.outcome === 'tool-uncertain';
      if (
        (!this.abortRequested || uncertain) &&
        !hasCurrentTurnAssistant(canonicalMessages, messageId, userTimestamp, localAttemptId)
      ) {
        const beforeRetry = localAttemptId && recorded && recorded.attemptId !== localAttemptId;
        const kind = classifyConversationSendError(error, this.options.runtime.kind);
        if (useLocalAgent) {
          sink.emit({ type: 'clear-approval' });
          sink.emit({ type: 'phase', phase: beforeRetry ? 'idle' : 'error' });
        }
        const durable = localAttemptId && recorded?.attemptId === localAttemptId
          ? localTurnMessage(recorded) : undefined;
        sink.emit({
          type: 'failure',
          kind,
          ...(beforeRetry ? { beforeRetry: true } : {}),
          messageId,
          message: durable ?? getChatSendErrorMessage(error, this.options.runtime.kind),
        });
        return { messageId, cancelled: false, failed: true };
      }
      return { messageId, cancelled: this.abortRequested, failed: false };
    } finally {
      textUpdates.dispose();
      this.localAttemptId = undefined;
    }
  }

  cancel(): void {
    if (this.abortRequested) return;
    this.abortRequested = true;
    if (this.options.runtime.kind === 'local-provider') {
      if (this.localAttemptId) this.options.runtime.cancelActiveRun(this.localAttemptId);
    } else {
      this.options.runtime.cancelActiveRun();
    }
  }
}

const emitActivity = (
  sink: ConversationLifecycleSink,
  callId: string,
  name: string,
  status: ConversationActivityStatus,
  detail?: string,
  approvalDecision?: ApprovalDecisionRecord,
): void => {
  sink.emit({
    type: 'activity',
    callId,
    name,
    status,
    ...(detail ? { detail } : {}),
    ...(approvalDecision ? { approvalDecision } : {}),
  });
};

// Local replies require an exact match on both user and execution. Keep the
// legacy Host reconciliation contract isolated to its existing path.
const hasCurrentTurnAssistant = (
  messages: ChatMessage[] | null,
  messageId: string,
  userTimestamp: number,
  localAttemptId?: string,
): boolean => {
  if (!messages) return false;
  if (localAttemptId) {
    const turn = messages.find(message => message.role === 'user' && message.id === messageId)?.localTurn;
    return turn?.outcome === 'completed' && turn.attemptId === localAttemptId &&
      messages.some(message => message.role === 'assistant' && message.id === localAttemptId &&
        message.localReplyTo === messageId && !message.localIncomplete && Boolean(message.content.trim()));
  }
  const userIndex = messages.findIndex((message) => message.id === messageId);
  if (userIndex >= 0) {
    return messages
      .slice(userIndex + 1)
      .some((message) => message.role === 'assistant');
  }
  return messages.some(
    (message) =>
      message.role === 'assistant' &&
      message.timestamp.getTime() >= userTimestamp,
  );
};

export const classifyConversationSendError = (
  error: unknown,
  runtimeKind: RuntimeKind,
): ConversationStreamErrorKind => {
  const code = readErrorCode(error);
  if (code === 'REQUEST_ABORTED' || code === 'TOOL_CANCELLED') {
    return 'cancelled';
  }
  if (code === 'PROVIDER_TIMEOUT' || code === 'TOOL_STREAM_INCOMPLETE') {
    return 'timeout';
  }
  if (runtimeKind === 'local-provider' && isAbortError(error)) {
    return 'cancelled';
  }
  return 'provider-or-host';
};

const readErrorCode = (error: unknown): string | undefined => {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
};

const isAbortError = (error: unknown): boolean => {
  if (error instanceof Error) {
    return error.name === 'AbortError' || error.message.includes('aborted');
  }
  return false;
};
