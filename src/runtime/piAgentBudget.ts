import type { OpenAiMessage } from '../provider/openAiStandardClient';
import type { AgentExecutionStrengthId } from '../settings/agentExecutionStrength';

/**
 * Trusted, per-request execution facts. This is context only: it never grants
 * tools, raises a limit or acts as a planner/classifier. The numeric values come
 * from the same closure that enforces them.
 */
const budgetFactsMessage = (input: {
  strength: AgentExecutionStrengthId;
  remainingToolRounds: number;
  remainingTimeMs: number;
}): OpenAiMessage => {
  const remainingSeconds = Number.isFinite(input.remainingTimeMs)
    ? Math.max(0, Math.ceil(input.remainingTimeMs / 1_000))
    : null;
  return {
    role: 'system',
    content: [
      '[Trusted execution budget — Mira Mobile]',
      `strength: ${input.strength}`,
      `remaining_tool_rounds: ${Math.max(0, input.remainingToolRounds)}`,
      `remaining_time_seconds: ${
        remainingSeconds === null ? 'unbounded' : remainingSeconds
      }`,
      'This execution budget is separate from model reasoning effort. It bounds',
      'tool rounds and elapsed run time; it is an upper limit, not a target.',
      'You cannot change or extend it. One model turn may contain multiple tool',
      'calls and still consumes one tool round. When no tool rounds remain, tools',
      'are not provided: summarize the work already completed and what remains',
      'without claiming unfinished work succeeded. If time runs out, the run is',
      'paused rather than reported as completed.',
    ].join('\n'),
  };
};

export const withBudgetFacts = (
  messages: readonly OpenAiMessage[],
  facts: Parameters<typeof budgetFactsMessage>[0],
): OpenAiMessage[] => {
  // Keep the existing leading system context (service/personalization) first,
  // then state the trusted budget before the user turn.
  let insertAt = 0;
  while (messages[insertAt]?.role === 'system') insertAt += 1;
  return [
    ...messages.slice(0, insertAt),
    budgetFactsMessage(facts),
    ...messages.slice(insertAt),
  ];
};

/**
 * A real manual approval may legitimately take minutes. Waiting for a human is
 * separate from the run's execution budget, but it is still bounded so a lost
 * UI decision cannot keep a run alive forever. This matches the existing
 * one-shot local disclosure validity; it is a safety bound, not a second
 * configurable Agent budget.
 */
export const TOOL_APPROVAL_WAIT_TIMEOUT_MS = 5 * 60_000;

/**
 * Tracks elapsed execution time separately from the existing bounded human wait.
 * The caller owns Agent cancellation and the overall run outcome.
 */
export const createPiRunClock = (initialDeadline: number, abortRun: () => void) => {
  let deadline = initialDeadline;
  let disposed = false;
  let timedOut = false;
  let approvalExpired = false;
  let approvalWaitStartedAt: number | null = null;
  let timeout: ReturnType<typeof setTimeout> | null = null;
  let approvalTimer: ReturnType<typeof setTimeout> | null = null;
  // On mobile, dispatch can resume before a delayed JS timer. Check the
  // same absolute deadlines at effect boundaries, including approval return.
  const expire = (approval: boolean) => {
    if (disposed || timedOut || approvalExpired) return;
    if (approval) approvalExpired = true;
    else timedOut = true;
    abortRun();
  };
  const checkDeadline = () => {
    if (approvalWaitStartedAt !== null) {
      if (Date.now() - approvalWaitStartedAt >= TOOL_APPROVAL_WAIT_TIMEOUT_MS) expire(true);
    } else if (Date.now() >= deadline) {
      expire(false);
    }
  };
  const armExecutionDeadline = () => {
    if (disposed) return;
    if (timeout !== null) {
      clearTimeout(timeout);
      timeout = null;
    }
    if (Number.isFinite(deadline)) {
      timeout = setTimeout(() => expire(false), Math.max(0, deadline - Date.now()));
    }
  };
  const beginApprovalWait = () => {
    if (disposed || approvalWaitStartedAt !== null) return;
    approvalWaitStartedAt = Date.now();
    // Human wait must not consume the execution budget or be charged as
    // tool/model time. The separate approval timer still bounds it.
    if (timeout !== null) {
      clearTimeout(timeout);
      timeout = null;
    }
    approvalTimer = setTimeout(() => expire(true), TOOL_APPROVAL_WAIT_TIMEOUT_MS);
  };
  const endApprovalWait = () => {
    if (disposed || approvalWaitStartedAt === null) return;
    checkDeadline();
    if (approvalTimer !== null) {
      clearTimeout(approvalTimer);
      approvalTimer = null;
    }
    if (Number.isFinite(deadline)) {
      deadline += Date.now() - approvalWaitStartedAt;
    }
    approvalWaitStartedAt = null;
    if (!approvalExpired) armExecutionDeadline();
  };
  armExecutionDeadline();

  return {
    get deadline() { return deadline; },
    get timedOut() { return timedOut; },
    get approvalExpired() { return approvalExpired; },
    checkDeadline,
    beginApprovalWait,
    endApprovalWait,
    dispose: () => {
      disposed = true;
      if (timeout !== null) clearTimeout(timeout);
      if (approvalTimer !== null) clearTimeout(approvalTimer);
      timeout = approvalTimer = null;
      approvalWaitStartedAt = null;
    },
  };
};
