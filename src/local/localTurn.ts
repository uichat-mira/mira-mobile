import { readProviderRejection, type ProviderRejection } from '../provider/providerRejection';

// Only stable, non-sensitive facts cross the transcript boundary. An attempt
// uses the id reserved for its assistant reply, even if no text ever arrives.
const outcomes = [
  'completed', 'failed', 'interrupted', 'app-suspended', 'cancelled', 'timeout',
  'truncated', 'approval-rejected', 'approval-expired', 'budget-exhausted',
  'tool-uncertain', 'unknown', 'network', 'invalid-response', 'provider-error',
] as const;

export type LocalTurnOutcome = typeof outcomes[number];

export interface LocalTurn {
  attemptId: string;
  outcome: LocalTurnOutcome;
  httpStatus?: number;
  rejection?: ProviderRejection;
  /** Prior/current tool activity may have had effects; not proof a tool executed. */
  toolActivity?: true;
}

// Missing outcome means the writer never acknowledged a terminal event. Only
// the live runtime can show progress. A cold read projects this as unknown.
export type StoredLocalTurn = Omit<LocalTurn, 'outcome'> & { outcome?: LocalTurnOutcome };

export function parseLocalTurn(value: unknown): StoredLocalTurn | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { attemptId, outcome, httpStatus, toolActivity, rejection: code } = value as Record<string, unknown>;
  if (typeof attemptId !== 'string' || !attemptId) return undefined;
  const rejection = readProviderRejection(code);
  const known = outcomes.find(item => item === outcome);
  return {
    attemptId,
    ...(rejection ? { rejection } : {}),
    ...(known ? { outcome: known } : {}),
    ...(typeof httpStatus === 'number' && Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599
      ? { httpStatus } : {}),
    ...(toolActivity === true ? { toolActivity: true } : {}),
  };
}

/** A text delta alone, tool step, empty placeholder or EOF cannot prove success. */
export function localFinishOutcome(content: string, reason: string | null): LocalTurnOutcome {
  if (reason === 'length' || reason === 'content_filter' || reason === 'incomplete') return 'truncated';
  return reason === 'stop' && content.trim() ? 'completed' : 'unknown';
}
