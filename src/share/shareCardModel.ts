import type { ChatMessage } from '../types';
import { paginateShareCardMessages } from './shareCardPagination';

export interface ShareCardMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

export interface ShareCardPageMessage extends ShareCardMessage {
  /** True when an earlier page already showed the start of this message. */
  continuedFromPrevious: boolean;
  /** True when a later page keeps showing this message. */
  continuesNext: boolean;
}

export interface ShareCardPage {
  /** 1-based page index. */
  part: number;
  pageCount: number;
  messages: ShareCardPageMessage[];
}

export interface ShareCardModel {
  title: string;
  date: string;
  /** Every selected message in conversation order, never truncated. */
  messages: ShareCardMessage[];
  totalCount: number;
  /** Bounded rasterization units; pages concatenated preserve all content. */
  pages: ShareCardPage[];
}

const MAX_TITLE_CHARS = 30;
const FALLBACK_TITLE = '对话分享';

export type ShareableChatMessage = ChatMessage & { role: 'user' | 'assistant' };

const isShareableMessage = (message: ChatMessage): message is ShareableChatMessage =>
  message.role === 'user' || message.role === 'assistant';

/**
 * Resolve the text a share card shows for one message. Canonical `content` wins;
 * assistant text `parts` are the fallback because a streamed reply can land its
 * text in `parts` before `content` is written.
 */
export const resolveShareMessageContent = (message: ChatMessage): string => {
  const direct = message.content.trim();
  if (direct) return direct;

  return (message.parts ?? [])
    .map((part) => (part.type === 'text' ? part.text : ''))
    .filter((part) => part.length > 0)
    .join('\n')
    .trim();
};

/**
 * Single source of truth for "which messages can be shared": user/assistant
 * order is preserved and empty-content messages are dropped. The pre-share
 * selector and the card model both consume this, so the offered list and the
 * exported list can never drift apart.
 */
export const collectShareableMessages = (
  messages: readonly ChatMessage[],
): ShareableChatMessage[] =>
  messages
    .filter(isShareableMessage)
    .filter((message) => resolveShareMessageContent(message).length > 0);

const truncateCodePoints = (value: string, max: number): string => {
  const characters = Array.from(value);
  if (characters.length <= max) return value;
  return `${characters.slice(0, Math.max(0, max - 1)).join('')}…`;
};

const truncateText = (value: string, max: number): string => {
  const normalized = value.replace(/\s+/gu, ' ').trim();
  return truncateCodePoints(normalized, max);
};

const formatDate = (now: Date): string => {
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}.${month}.${day}`;
};

/**
 * The title is a heading excerpt, not message content: the full first question
 * always appears unchanged in the message body. Only the derived heading itself
 * is capped so it cannot dominate the card.
 */
const deriveTitle = (title: string | undefined, messages: ShareCardMessage[]): string => {
  const explicit = title?.trim();
  if (explicit) return truncateText(explicit, MAX_TITLE_CHARS);
  const firstUserMessage = messages.find((message) => message.role === 'user');
  if (firstUserMessage) return truncateText(firstUserMessage.content, MAX_TITLE_CHARS);
  return FALLBACK_TITLE;
};

/**
 * Build the deterministic data model for the branded conversation share image.
 * The share card always uses the fixed brand light canvas, so this model must
 * stay independent of the user's runtime theme preset.
 */
export const buildShareCardModel = (
  messages: readonly ChatMessage[],
  title?: string,
  now: Date = new Date(),
): ShareCardModel | null => {
  const shareable = collectShareableMessages(messages).map((message) => ({
    id: message.id,
    role: message.role,
    content: resolveShareMessageContent(message),
  }));
  if (shareable.length === 0) return null;

  return {
    title: deriveTitle(title, shareable),
    date: formatDate(now),
    messages: shareable,
    totalCount: shareable.length,
    pages: paginateShareCardMessages(shareable),
  };
};
