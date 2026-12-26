import type { ChatMessage, Session } from '../types';
import type { ChatAttachment } from '../chat/chatAttachment';
import { LocalRetryError, saveLocalAttachmentRefs } from '../local/localAttachmentStore';
import { originalTarget, type LocalRequestOrigin } from '../local/localRequestOrigin';
import { hasLocalSensitiveData } from '../local/localDataProtection';
import { prepareLocalRetry, type LocalRetryInteraction } from './localTurnRetry';
import {
  DEFAULT_LOCAL_SESSION_TITLE,
  LocalSessionRepository,
} from '../local/localSessionRepository';
import { localFinishOutcome, type LocalTurn, type LocalTurnOutcome } from '../local/localTurn';
import { readProviderRejection } from '../provider/providerRejection';
import { RemoteHostError } from '../api/remoteHttp';
import { ToolGatewayError } from '../tools/toolGatewayClient';
import { isUncertainToolExecution } from './piAgentErrors';
import type { LocalMemoryService } from '../memory';
import type { LocalProviderConfig } from '../provider/providerConfigStore';
import type { RuntimeEvent } from './conversationRuntime';
import { LocalAgentRunSupersededError, type LocalAgentRunController, type LocalAgentRun } from './localAgentRunController';
import type {
  LocalProviderExecutionController,
  LocalProviderExecutor,
} from './localProviderExecution';
import { isLocalRequestMessage, type LocalRequestContext } from './localRequestContext';
import { consolidateLocalTurn } from './localTurnConsolidation';
import type { AgentExecutionStrengthId } from '../settings/agentExecutionStrength';

// Canonical Local conversation turn execution.
//
// This boundary owns the complete canonical turn lifecycle:
// user-message dedup/persistence -> request assembly -> Provider/Agent stream ->
// Assistant persistence -> completed-turn post processing. LocalProviderRuntime
// resolves session/provider/credential facts and delegates here.

let localMessageIdSequence = 0;
export const createMessageId = () => {
  localMessageIdSequence += 1;
  return `local-message-${Date.now()}-${localMessageIdSequence.toString(36)}`;
};

const MAX_SESSION_TITLE_LENGTH = 30;

const deriveSessionTitle = (input: string): string => {
  const normalized = input.replace(/\s+/gu, ' ').trim();
  if (!normalized) return DEFAULT_LOCAL_SESSION_TITLE;
  return normalized.length > MAX_SESSION_TITLE_LENGTH
    ? `${normalized.slice(0, MAX_SESSION_TITLE_LENGTH)}…`
    : normalized;
};

export interface LocalConversationTurnInput {
  session: Session;
  input: string;
  messageId?: string;
  localAttemptId?: string;
  localRetry?: LocalRetryInteraction;
  attachments?: readonly ChatAttachment[];
}

export interface LocalConversationExecutionDependencies {
  repository: LocalSessionRepository;
  executor: LocalProviderExecutor;
  providerExecution: LocalProviderExecutionController;
  agentRun: LocalAgentRunController | null;
  /** Resolved once per turn so a mid-run setting change cannot alter the run. */
  resolveAgentStrength(sessionId: string): Promise<AgentExecutionStrengthId>;
  assembleRequest(
    canonicalMessages: readonly ChatMessage[],
    attachments: readonly ChatAttachment[],
  ): Promise<LocalRequestContext>;
  memoryService: LocalMemoryService;
  config: LocalProviderConfig;
  verifyRetryTarget?: (origin: LocalRequestOrigin) => Promise<void>;
  signal?: AbortSignal;
  sendOrder?: number;
  interruption?: () => 'app-suspended' | 'cancelled' | undefined;
}

function failureOutcome(error: unknown, partial: boolean): LocalTurnOutcome {
  if (error instanceof ToolGatewayError && error.code === 'TOOL_STREAM_INCOMPLETE') return 'interrupted';
  if (error instanceof RemoteHostError) {
    switch (error.code) {
      case 'PROVIDER_TIMEOUT': return 'timeout';
      case 'PROVIDER_REQUEST_FAILED': return 'provider-error';
      case 'NETWORK_ERROR': return partial ? 'interrupted' : 'network';
      case 'INVALID_PROVIDER_EVENT': return partial ? 'interrupted' : 'invalid-response';
      case 'REQUEST_ABORTED': return 'interrupted';
    }
  }
  return partial ? 'interrupted' : 'failed';
}

export async function executeLocalConversationTurn(
  turn: LocalConversationTurnInput,
  dependencies: LocalConversationExecutionDependencies,
): Promise<AsyncIterable<RuntimeEvent>> {
  const {
    repository,
    executor,
    providerExecution,
    agentRun,
    resolveAgentStrength,
    assembleRequest,
    memoryService,
    config,
  } = dependencies;

  const threadId = turn.session.id;
  const attemptId = turn.localAttemptId ?? createMessageId();
  const messageId = turn.messageId?.trim() || createMessageId();
  const previous = await repository.getMessages(threadId);
  const existing = previous.findIndex(message => message.id === messageId);
  const userMessage: ChatMessage = previous[existing] ?? {
    id: messageId, role: 'user', content: turn.input, timestamp: new Date(),
  };
  let attachments = turn.attachments ?? [];
  if (existing >= 0) {
    attachments = await prepareLocalRetry(
      threadId, userMessage, config, repository, turn.localRetry, dependencies.signal,
    );
    if (userMessage.localRequest) await dependencies.verifyRetryTarget?.(userMessage.localRequest);
  } else {
    if (turn.localRetry) throw new LocalRetryError('原消息已不存在，本轮尚未发送。');
    userMessage.localRequest = {
      ...originalTarget(config),
      historyMessageIds: previous.filter(message => isLocalRequestMessage(message)).map(message => message.id),
      attachments: await saveLocalAttachmentRefs(threadId, messageId, attachments),
    };
  }
  await repository.beginTurn(threadId, userMessage, attemptId, attachments);
  const originalHistory = userMessage.localRequest?.historyMessageIds;
  const originalIds = originalHistory && new Set(originalHistory);
  const canonicalMessages = existing < 0 ? [...previous, userMessage] :
    previous.slice(0, existing + 1).filter(message => message === userMessage || !originalIds || originalIds.has(message.id));

  return (async function* () {
    let superseded = false;
    let agentRunHandle: LocalAgentRun | undefined;
    let content = '';
    let usedPrivateData = false;
    let toolActivity = false;
    let finishReason: string | null = null;
    let outcome: LocalTurnOutcome | undefined;
    let httpStatus: number | undefined;
    let rejection: LocalTurn['rejection'];
    let persisted = false;
    let memoryVersion: string | undefined;
    try {
      if (turn.session.title === DEFAULT_LOCAL_SESSION_TITLE) {
        const first = canonicalMessages.find(message => message.role === 'user' && message.content.trim());
        if (first) await repository.rename(threadId, deriveSessionTitle(first.content));
      }
      const request = await assembleRequest(canonicalMessages, attachments);
      memoryVersion = request.memoryVersion;
      const strength = await resolveAgentStrength(threadId);
      const useAgent = Boolean(agentRun && strength !== 'plain');
      if (dependencies.interruption?.()) return;
      let stream: AsyncIterable<RuntimeEvent>;
      if (useAgent && agentRun) {
        const previousReply = previous[(existing < 0 ? previous.length : existing) - 1];
        agentRunHandle = await agentRun.beginRun({
          executor,
          strength,
          initialMessages: request.messages,
          approvalRecipient: `${config.name.slice(0, 80)} (${new URL(config.baseUrl).hostname}) · ${config.model.slice(0, 80)}`,
          threadId,
          selectionText: userMessage.content,
          previousAssistantText: previousReply?.role === 'assistant' && !previousReply.localIncomplete && !hasLocalSensitiveData(previousReply) &&
            (!originalIds || originalIds.has(previousReply.id))
            ? previousReply.content : undefined,
          attemptId,
          sendOrder: dependencies.sendOrder,
          onSuperseded: () => {
            superseded = true;
            executor.client.cancelActiveRun();
          },
          shouldPause: () => dependencies.interruption?.() === 'app-suspended' ||
            providerExecution.executionSuspended,
          waitForForeground: signal => providerExecution.waitForForeground(signal),
        });
        stream = agentRunHandle.stream;
      } else {
        await providerExecution.waitForForeground(dependencies.signal);
        stream = await executor.streamMessages(request.messages);
      }
      for await (const received of stream) {
        const event: RuntimeEvent = superseded && received.type === 'run-paused' && received.reason === 'cancelled'
          ? { type: 'run-paused', reason: 'interrupted' } : received;
        if (event.type === 'text-delta') content += event.delta;
        if (event.type === 'error') outcome = 'failed';
        if (event.type === 'tool-running' || event.type === 'tool-result') toolActivity = true;
        if (event.type === 'tool-result' && event.dataDisclosure) usedPrivateData = true;
        if (event.type === 'run-paused') outcome = event.reason;
        if (event.type === 'finish') finishReason = event.reason;
        yield event;
      }
      outcome ??= dependencies.interruption?.() ?? localFinishOutcome(content, finishReason);
    } catch (error) {
      if (error instanceof LocalAgentRunSupersededError) {
        outcome = 'interrupted';
        yield { type: 'run-paused', reason: 'interrupted' };
        return;
      }
      outcome = isUncertainToolExecution(error)
        ? 'tool-uncertain'
        : dependencies.interruption?.() ?? failureOutcome(error, Boolean(content));
      if (error instanceof RemoteHostError && error.code === 'PROVIDER_REQUEST_FAILED') {
        httpStatus = error.status;
        rejection = readProviderRejection(error.details);
      }
      throw error;
    } finally {
      if (agentRun && agentRunHandle) agentRun.finishRun(agentRunHandle);
      // Iterator.return(), including a user stop mid-delta, must settle too.
      const result: LocalTurn = {
        attemptId,
        outcome: outcome ?? dependencies.interruption?.() ?? 'interrupted',
        ...(rejection ? { rejection } : {}),
        ...(httpStatus ? { httpStatus } : {}),
        ...(toolActivity ? { toolActivity: true } : {}),
      };
      persisted = await repository.finishTurn(threadId, userMessage.id, result, content, usedPrivateData, memoryVersion);
    }

    // Best-effort Memory must not start a background model request or queue
    // one for the next AppState transition.
    if (persisted && outcome === 'completed' && !usedPrivateData && providerExecution.canStartRequest) {
      consolidateLocalTurn(
        {
          threadId,
          userMessageId: userMessage.id,
          assistantMessageId: attemptId,
          userText: userMessage.content,
          assistantText: content,
        },
        { service: memoryService, executor, config },
      ).catch(() => undefined);
    }
  })();
}
