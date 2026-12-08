import type { ChatMessage, Session } from '../types';
import type { ChatAttachment } from '../chat/chatAttachment';
import { persistMessageAttachments } from '../local/localAttachmentStore';
import type { RemoteMessagePart } from '../protocol/remoteHostV1';
import {
  DEFAULT_LOCAL_SESSION_TITLE,
  LocalSessionRepository,
} from '../local/localSessionRepository';
import { localSensitiveDataMetadata } from '../local/localDataProtection';
import type { LocalMemoryService } from '../memory';
import type { LocalProviderConfig } from '../provider/providerConfigStore';
import type { RuntimeEvent } from './conversationRuntime';
import type { LocalAgentRunController, LocalAgentRun } from './localAgentRunController';
import type {
  LocalProviderExecutionController,
  LocalProviderExecutionRun,
  LocalProviderExecutor,
} from './localProviderExecution';
import type { LocalRequestContext } from './localRequestContext';
import { consolidateLocalTurn, isCompletedTurn } from './localTurnConsolidation';
import type { AgentExecutionStrengthId } from '../settings/agentExecutionStrength';

// Canonical Local conversation turn execution.
//
// This boundary owns the complete canonical turn lifecycle:
// user-message dedup/persistence -> request assembly -> Provider/Agent stream ->
// Assistant persistence -> completed-turn post processing. LocalProviderRuntime
// resolves session/provider/credential facts and delegates here.

let localMessageIdSequence = 0;
const createMessageId = () => {
  localMessageIdSequence += 1;
  return `local-message-${Date.now()}-${localMessageIdSequence.toString(36)}`;
};

const MAX_SESSION_TITLE_LENGTH = 30;

/**
 * Persist this turn's images and project them into read-only message parts.
 * A storage failure degrades to "text-only transcript" rather than failing the
 * send, because the Provider request already carries the attachments.
 */
const attachmentsAsMessageParts = async (
  sessionId: string,
  messageId: string,
  attachments: readonly ChatAttachment[],
): Promise<RemoteMessagePart[]> => {
  if (attachments.length === 0) return [];
  let persisted: Awaited<ReturnType<typeof persistMessageAttachments>>;
  try {
    persisted = await persistMessageAttachments(sessionId, messageId, attachments);
  } catch {
    return [];
  }
  return persisted.map(attachment => ({
    type: 'image',
    image: attachment.uri,
    filename: attachment.name,
    mediaType: attachment.mimeType,
  }));
};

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
  /** Attachments chosen for this turn; not persisted as transcript records. */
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

  const userMessage: ChatMessage = {
    id: turn.messageId?.trim() || createMessageId(),
    role: 'user',
    content: turn.input,
    timestamp: new Date(),
  };
  const previous = await repository.getMessages(turn.session.id);
  const alreadyRecorded = previous.some((message) => message.id === userMessage.id);
  if (!alreadyRecorded) {
    // Attachments are written to disk and recorded as read-only `image` parts so
    // the transcript can redraw them. They never enter later model context.
    const parts = await attachmentsAsMessageParts(
      turn.session.id,
      userMessage.id,
      turn.attachments ?? [],
    );
    await repository.appendMessages(turn.session.id, [
      parts.length > 0 ? { ...userMessage, parts } : userMessage,
    ]);
  }
  const canonicalMessages = alreadyRecorded ? previous : [...previous, userMessage];

  if (turn.session.title === DEFAULT_LOCAL_SESSION_TITLE) {
    const firstUserMessage = canonicalMessages.find(
      (message) => message.role === 'user' && message.content.trim().length > 0,
    );
    if (firstUserMessage) {
      await repository.rename(
        turn.session.id,
        deriveSessionTitle(firstUserMessage.content),
      );
    }
  }

  const request = await assembleRequest(
    canonicalMessages,
    turn.attachments ?? [],
  );
  // Snapshot the effective strength before any model request. The global
  // setting and the thread override are read once for this run; later changes
  // only affect the next send.
  const strength = await resolveAgentStrength(turn.session.id);
  const useAgent = Boolean(agentRun && strength !== 'plain');

  // Preserve existing replacement semantics: a newer Agent turn supersedes the
  // current Agent's Provider request before starting its own execution.
  if (useAgent && agentRun?.active) {
    providerExecution.cancelActiveRun();
  }

  const providerRun: LocalProviderExecutionRun =
    providerExecution.beginRun(executor);
  let agentRunHandle: LocalAgentRun | null = null;
  let stream: AsyncIterable<RuntimeEvent>;

  try {
    if (useAgent && agentRun) {
      agentRunHandle = await agentRun.beginRun({
        executor,
        strength,
        initialMessages: request.messages,
        approvalRecipient: `${config.name.slice(0, 80)} (${new URL(config.baseUrl).hostname}) · ${config.model.slice(0, 80)}`,
        threadId: turn.session.id,
        selectionText: turn.input,
        previousAssistantText: previous[previous.length - 1]?.role === 'assistant'
          ? previous[previous.length - 1].content : undefined,
        shouldPause: () => providerExecution.executionSuspended,
      });
      stream = agentRunHandle.stream;
    } else {
      stream = await executor.streamMessages(request.messages);
    }
  } catch (error) {
    providerExecution.finishRun(providerRun);
    throw error;
  }

  const assistantId = createMessageId();
  const threadId = turn.session.id;
  const canonicalUserMessageId = userMessage.id;
  const userText = turn.input;

  return (async function* () {
    let content = '';
    let sawError = false;
    let paused = false;
    let finished = false;
    let finishReason: string | null = null;
    let usedPrivateData = false;
    let completedTurn = false;

    try {
      for await (const event of stream) {
        if (event.type === 'text-delta') content += event.delta;
        if (event.type === 'error') sawError = true;
        // A trusted gateway marks private results by service instance and
        // canonical tool identity; the runtime never recognizes business names.
        if (event.type === 'tool-result' && event.dataDisclosure) {
          usedPrivateData = true;
        }
        if (event.type === 'run-paused') paused = true;
        if (event.type === 'finish') {
          finished = true;
          finishReason = event.reason;
        }
        yield event;
      }

      if (content) {
        await repository.appendMessages(threadId, [
          {
            id: assistantId,
            role: 'assistant',
            content,
            timestamp: new Date(),
            // Retain the answer for on-device viewing, never silently
            // re-disclose it to a Provider in a later conversation turn.
            ...(usedPrivateData
              ? { metadata: localSensitiveDataMetadata() }
              : {}),
          },
        ]);
      }

      completedTurn = isCompletedTurn({
        content,
        sawError,
        paused,
        finished,
        finishReason,
      });
    } finally {
      if (agentRun && agentRunHandle) {
        agentRun.finishRun(agentRunHandle);
      }
      providerExecution.finishRun(providerRun);
    }

    // The explicit per-call model disclosure is not a grant to also store
    // private service data in persistent memory summaries.
    if (completedTurn && !usedPrivateData) {
      consolidateLocalTurn(
        {
          threadId,
          userMessageId: canonicalUserMessageId,
          assistantMessageId: assistantId,
          userText,
          assistantText: content,
        },
        { service: memoryService, executor, config },
      ).catch(() => undefined);
    }
  })();
}
