import { MAX_ATTACHMENTS_PER_MESSAGE, type ChatAttachment } from '../chat/chatAttachment';
import type { LocalProviderConfig } from '../provider/providerConfigStore';
import { resolveOpenAiStandardEndpoint } from '../provider/openAiStandardProtocol';
import type { RemoteMessagePart } from '../protocol/remoteHostV1';

// User intent belongs to the original message. Per-attempt results may change
// without changing the recipient, attachment order, or conversation boundary.
export interface LocalAttachmentRef extends Pick<ChatAttachment, 'id' | 'kind' | 'name' | 'mimeType' | 'size'> {
  uri?: string;
  digest?: string;
}

export interface LocalRequestOrigin {
  providerId: string;
  model: string;
  endpoint: string;
  attachments: LocalAttachmentRef[];
  memoryVersion?: string;
  /** Only IDs of history that was eligible on the original send, never content. */
  historyMessageIds?: string[];
}

export function originalTarget(config: LocalProviderConfig) {
  return {
    providerId: config.id,
    model: config.model,
    endpoint: resolveOpenAiStandardEndpoint(config.baseUrl, config.protocol),
  };
}

export function matchesTarget(original: LocalRequestOrigin, config: LocalProviderConfig) {
  return original.providerId === config.id && original.model === config.model &&
    original.endpoint === originalTarget(config).endpoint;
}

// If any slot is corrupt, retain the transcript but fail closed on retry.
// Never round-trip unknown fields, credentials, data URLs or document bodies.
export function parseLocalRequest(value: unknown): LocalRequestOrigin | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { providerId, model, endpoint, attachments, memoryVersion, historyMessageIds } = value as Record<string, unknown>;
  if (typeof providerId !== 'string' || !providerId || typeof model !== 'string' || !model ||
      typeof endpoint !== 'string' || !/^https?:\/\/[^/?#@]+\/v1\/(?:chat\/completions|responses)$/u.test(endpoint) ||
      !Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS_PER_MESSAGE ||
      (historyMessageIds !== undefined && (!Array.isArray(historyMessageIds) ||
        !historyMessageIds.every(id => typeof id === 'string' && id.length > 0)))) return undefined;
  const refs: LocalAttachmentRef[] = [];
  for (const item of attachments) {
    if (!item || typeof item !== 'object') return undefined;
    const { id, kind, name, mimeType, size, digest, uri } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !id || (kind !== 'file' && kind !== 'image') ||
        typeof name !== 'string' || !name || typeof mimeType !== 'string' ||
        typeof size !== 'number' || !Number.isFinite(size) || size < 0 ||
        (digest !== undefined && (typeof digest !== 'string' || !/^[a-f0-9]{64}$/iu.test(digest))) ||
        (uri !== undefined && (kind !== 'image' || typeof uri !== 'string' || !uri.startsWith('file:///')))) {
      return undefined;
    }
    refs.push({ id, kind, name, mimeType, size, ...(digest ? { digest } : {}), ...(uri ? { uri } : {}) });
  }
  return {
    providerId, model, endpoint, attachments: refs,
    ...(typeof memoryVersion === 'string' ? { memoryVersion } : {}),
    ...(Array.isArray(historyMessageIds) ? { historyMessageIds: historyMessageIds as string[] } : {}),
  };
}

export function localAttachmentParts(refs: readonly LocalAttachmentRef[]): RemoteMessagePart[] {
  return refs.map(ref => ref.kind === 'image'
    ? { type: 'image', image: ref.uri ?? '', filename: ref.name, mediaType: ref.mimeType }
    : { type: 'file', data: '', filename: ref.name, mimeType: ref.mimeType });
}
