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
  memoryService: LocalMemoryService,
): Promise<string | null> => {
  try {
    return buildMemoryContext(await memoryService.buildContext());
  } catch {
    return null;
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
  const messages = canonicalMessages
    // Per-call consent to disclose private service data expires after that
    // turn. Keep the derived answer visible in local history without silently
    // resending it to any Local Provider on later model requests.
    .filter(message => !message.localIncomplete && !(message.role === 'assistant' && hasLocalSensitiveData(message)))
    .map<OpenAiMessage>(message => ({
      role: message.role,
      content: message.content,
    }));

  if (pendingAttachments.length > 0) {
    const lastUserIndex = messages.reduce(
      (found, message, index) => (message.role === 'user' ? index : found),
      -1,
    );
    if (lastUserIndex >= 0) {
      const current = messages[lastUserIndex]!;
      messages[lastUserIndex] = {
        ...current,
        parts: [
          ...(current.content ? [{ type: 'text', text: current.content } as const] : []),
          ...attachmentContentParts(pendingAttachments),
        ],
      };
    }
  }

  const personalizationContext = await compilePersonalizationContext(
    dependencies.loadPersonalization,
  );
  if (personalizationContext) {
    messages.unshift({ role: 'system', content: personalizationContext });
  }

  const memoryContext = await compileMemoryContext(dependencies.memoryService);
  if (memoryContext) {
    const insertAt = personalizationContext ? 1 : 0;
    messages.splice(insertAt, 0, { role: 'system', content: memoryContext });
  }

  return { messages, personalizationContext, memoryContext };
}
