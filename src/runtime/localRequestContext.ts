import type { ChatMessage } from '../types';
import type { OpenAiContentPart, OpenAiMessage } from '../provider/openAiStandardClient';
import type { PersonalizationSettings } from '../settings/personalizationSettings';
import type { LocalMemoryService } from '../memory';
import type { ChatAttachment } from '../chat/chatAttachment';
import { buildLocalPersonalizationContext } from './localPersonalizationContext';
import { hasLocalSensitiveData } from '../local/localDataProtection';
import { buildMemoryContext } from '../memory';

// Local request context assembly for the Local Provider runtime.
//
// The Local Provider request payload is the canonical transcript plus two
// Local-only system contexts, in a fixed order:
//
//   system / agent context -> Personalization -> Local Memory -> conversation
//
// Both Local-only contexts are compiled here, after canonical storage reads, so
// persisted history is never polluted and the Remote Host path (which never
// enters this runtime) can never receive them. Each context is best-effort: a
// read / compile failure degrades to that context being absent rather than
// failing the send, and never rewrites persisted settings.

export interface LocalRequestContextDependencies {
  loadPersonalization: () => Promise<PersonalizationSettings>;
  memoryService: LocalMemoryService;
}

export interface LocalRequestContext {
  /** The full request payload: Local-only system contexts followed by history. */
  messages: OpenAiMessage[];
  personalizationContext: string | null;
  memoryContext: string | null;
  memoryVersion?: string;
}

const compilePersonalizationContext = async (
  loadPersonalization: () => Promise<PersonalizationSettings>,
): Promise<string | null> => {
  try {
    return buildLocalPersonalizationContext(await loadPersonalization());
  } catch {
    return null;
  }
};

const compileMemoryContext = async (
  memoryService: LocalMemoryService, current?: ChatMessage,
): Promise<Pick<LocalRequestContext, 'memoryContext' | 'memoryVersion'>> => {
  try {
    const snapshot = await memoryService.buildContext();
    // Later successful turns may already have updated Memory. Never mix that
    // newer snapshot into an older request or persist its content to retry.
    if (current?.localTurn && (!snapshot.updatedAt || current.localRequest?.memoryVersion !== snapshot.updatedAt)) {
      return { memoryContext: null };
    }
    return {
      memoryContext: buildMemoryContext(snapshot),
      ...(snapshot.updatedAt ? { memoryVersion: snapshot.updatedAt } : {}),
    };
  } catch {
    return { memoryContext: null };
  }
};

/**
 * Project one attachment into provider request content.
 *
 * Images become `image_url` parts so multimodal Providers can see them. Text
 * files become delimited text blocks; the delimiter keeps the model from
 * treating file content as a new instruction channel.
 */
const attachmentContentParts = (
  attachments: readonly ChatAttachment[],
): OpenAiContentPart[] =>
  attachments.map(attachment => {
    if (attachment.kind === 'image' && attachment.dataUrl) {
      return { type: 'image_url', image_url: { url: attachment.dataUrl } };
    }
    return {
      type: 'text',
      text: [
        `[文件: ${attachment.name}]`,
        `[类型: ${attachment.mimeType}]`,
        attachment.text ?? '',
        `[文件结束: ${attachment.name}]`,
      ].join('\n'),
    };
  });

export function isLocalRequestMessage(message: ChatMessage, current?: ChatMessage): boolean {
  return !message.localIncomplete &&
    !(message.role === 'assistant' && hasLocalSensitiveData(message)) &&
    !(message !== current && message.role === 'user' &&
      (!message.content.trim() || (message.localTurn && message.localTurn.outcome !== 'completed')));
}

/**
 * Compile the canonical history plus the Local-only Personalization and Local
 * Memory system contexts into one Provider request payload.
 *
 * `pendingAttachments` belong to the turn currently being sent. They are folded
 * into the last user message as content parts instead of being persisted as a
 * separate transcript record.
 */
export async function assembleLocalRequestContext(
  canonicalMessages: readonly ChatMessage[],
  dependencies: LocalRequestContextDependencies,
  pendingAttachments: readonly ChatAttachment[] = [],
): Promise<LocalRequestContext> {
  // Execution slices through the original user, even on a retry of A after B.
  // Reject a misplaced attachment instead of finding some earlier user.
  const current = canonicalMessages.at(-1);
  if (pendingAttachments.length && current?.role !== 'user') {
    throw new Error('Attachments require their original user message');
  }
  const messages = canonicalMessages
    .filter(message => isLocalRequestMessage(message, current))
    .map<OpenAiMessage>(message => ({
      role: message.role,
      content: message.content,
      ...(message === current && pendingAttachments.length ? {
        parts: [
          ...(message.content ? [{ type: 'text' as const, text: message.content }] : []),
          ...attachmentContentParts(pendingAttachments),
        ],
      } : {}),
    }));

  const personalizationContext = await compilePersonalizationContext(
    dependencies.loadPersonalization,
  );
  if (personalizationContext) {
    messages.unshift({ role: 'system', content: personalizationContext });
  }

  const { memoryContext, memoryVersion } = await compileMemoryContext(dependencies.memoryService, current);
  if (memoryContext) {
    const insertAt = personalizationContext ? 1 : 0;
    messages.splice(insertAt, 0, { role: 'system', content: memoryContext });
  }

  return { messages, personalizationContext, memoryContext, memoryVersion };
}
