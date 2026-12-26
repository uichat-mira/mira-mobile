import type { ConversationRuntime } from '../runtime/conversationRuntime';
import {
  ConversationOrchestrator,
  type ConversationLifecycleEvent,
  type ConversationLifecycleSink,
  type DispatchConversationTurnOptions,
} from './conversationOrchestration';

export interface ObservedLocalTurn {
  readonly messageId: string;
  readonly attemptId: string;
  readonly agentEnabled: boolean;
  readonly retrying: boolean;
  readonly orchestrator: ConversationOrchestrator;
}

interface Observer extends ConversationLifecycleSink {
  onChange(turn: ObservedLocalTurn | null): void;
}

interface Observation {
  observers: Set<Observer>;
  active: ObservedLocalTurn | null;
  latest: Map<string, ConversationLifecycleEvent>;
}

// Only in-flight presentation belongs here. The original orchestrator drains
// the stream exactly once. No screen, transcript, or settled run is retained.
const channels = new WeakMap<ConversationRuntime, Map<string, Observation>>();

function channel(runtime: ConversationRuntime, sessionId: string): Observation {
  let sessions = channels.get(runtime);
  if (!sessions) {
    sessions = new Map();
    channels.set(runtime, sessions);
  }
  let observation = sessions.get(sessionId);
  if (!observation) {
    observation = { observers: new Set(), active: null, latest: new Map() };
    sessions.set(sessionId, observation);
  }
  return observation;
}

export function observeLocalTurn(runtime: ConversationRuntime, sessionId: string, observer: Observer) {
  const state = channel(runtime, sessionId);
  state.observers.add(observer);
  observer.onChange(state.active);
  for (const event of state.latest.values()) observer.emit(event);
  return () => {
    state.observers.delete(observer);
    if (!state.active && !state.observers.size) channels.get(runtime)?.delete(sessionId);
  };
}

function publish(state: Observation, event: ConversationLifecycleEvent) {
  // Reattachment must never replay a send, clear a draft, submit an approval
  // or keep a second copy of private tool output.
  switch (event.type) {
    case 'text':
    case 'phase':
    case 'pause':
    case 'notice':
    case 'approval-required':
      state.latest.set(event.type, event);
      break;
    case 'clear-approval':
      state.latest.delete('approval-required');
      break;
    case 'activity':
      state.latest.set('activity:' + event.callId, { ...event, detail: undefined });
      break;
  }
  for (const observer of state.observers) observer.emit(event);
}

export async function dispatchLocalTurn(
  runtime: ConversationRuntime,
  sessionId: string,
  input: DispatchConversationTurnOptions & {
    messageId: string;
    localRetry?: import('../runtime/localTurnRetry').LocalRetryInteraction;
  },
  createMessageId: () => string,
) {
  const state = channel(runtime, sessionId);
  if (state.active) return;
  const attemptId = createMessageId();
  const orchestrator = new ConversationOrchestrator(
    {
      runtime,
      loadCanonicalMessages: () => runtime.getMessages(sessionId).catch(error => {
        publish(state, { type: 'canonical-read-failed', error });
        return null;
      }),
      refreshSessionTitle: () => {},
    },
    turn => runtime.sendMessage(sessionId, turn.content, {
      messageId: turn.messageId,
      localAttemptId: attemptId,
      attachments: turn.attachments,
      localRetry: input.localRetry,
    }),
  );
  const active = {
    messageId: input.messageId, attemptId, orchestrator,
    agentEnabled: Boolean(input.agentEnabled), retrying: Boolean(input.localRetry),
  };
  state.active = active;
  try {
    for (const observer of state.observers) observer.onChange(active);
    await orchestrator.dispatchTurn(input, { emit: event => publish(state, event) }, () => attemptId);
  } finally {
    state.latest.clear();
    state.active = null;
    for (const observer of state.observers) observer.onChange(null);
    if (!state.observers.size) channels.get(runtime)?.delete(sessionId);
  }
}
