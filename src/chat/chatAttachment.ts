// Composer attachment model.
//
// An attachment is chosen on-device and stays in memory until the send either
// consumes it (Local Provider / Remote Host) or the composer is cleared. The
// model is runtime-agnostic: it describes what the user picked, not how a
// particular runtime transports it.

export type ChatAttachmentKind = 'image' | 'file';

export interface ChatAttachment {
  /** Stable id used for list keys and removal. */
  id: string;
  kind: ChatAttachmentKind;
  /** Original filename presented to the user and sent to the runtime. */
  name: string;
  /** Normalized MIME type, e.g. `image/jpeg` or `text/plain`. */
  mimeType: string;
  /** Byte size after any client-side normalization. */
  size: number;
  /**
   * Image attachments carry an inline `data:` URL so both Local Provider and
   * Remote Host can consume them without a pre-upload endpoint.
   */
  dataUrl?: string;
  /**
   * File attachments carry decoded UTF-8 text. Only text-like documents are
   * accepted; binary formats have no provider-agnostic representation here.
   */
  text?: string;
  /**
   * Runtime upload reference for runtimes that upload before sending (cloud
   * Pi). Local Provider and Remote Host leave this unset.
   */
  remoteId?: string;
  /** True when the server truncated the attachment text before the run. */
  truncated?: boolean;
}

/** Images larger than this are rejected before reading them into memory. */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Text documents larger than this are rejected before reading them. */
export const MAX_FILE_TEXT_BYTES = 1024 * 1024;
/** Cap on the number of attachments per outgoing turn. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;

const SUPPORTED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const TEXT_FILE_MIME_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/tsv',
  'text/html',
  'text/css',
  'text/javascript',
  'text/x-typescript',
  'text/x-python',
  'text/x-java',
  'text/x-kotlin',
  'text/x-go',
  'text/x-rust',
  'text/x-shellscript',
]);

const TEXT_FILE_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'json',
  'jsonl',
  'yaml',
  'yml',
  'xml',
  'ini',
  'conf',
  'cfg',
  'html',
  'css',
  'scss',
  'less',
  'log',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'py',
  'java',
  'kt',
  'go',
  'rs',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'bat',
  'cmd',
  'sql',
  'toml',
]);

export const normalizeMimeType = (mimeType: string): string =>
  (mimeType.split(';', 1)[0] ?? '').trim().toLowerCase();

export const isSupportedImageMimeType = (mimeType: string): boolean =>
  SUPPORTED_IMAGE_MIME_TYPES.has(normalizeMimeType(mimeType));

const extensionOf = (name: string): string => {
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index + 1).toLowerCase() : '';
};

export const isSupportedTextFile = (
  mimeType: string,
  name: string,
): boolean =>
  TEXT_FILE_MIME_TYPES.has(normalizeMimeType(mimeType)) ||
  TEXT_FILE_EXTENSIONS.has(extensionOf(name));

export const createAttachmentId = (): string =>
  `attach-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Validates one pending attachment against the per-message limit. Returns a
 * user-facing reason when the attachment cannot be added.
 */
export const attachmentRejectionReason = (
  current: readonly ChatAttachment[],
  next: ChatAttachment,
): string | null => {
  if (current.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
    return `每条消息最多 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`;
  }
  if (next.kind === 'image') {
    if (!isSupportedImageMimeType(next.mimeType)) {
      return '仅支持 PNG、JPEG、WebP 或 GIF 图片';
    }
    if (next.size > MAX_IMAGE_BYTES) {
      return '图片超过 8 MB，请选择更小的图片';
    }
    if (!next.dataUrl) return '无法读取这张图片';
    return null;
  }
  if (!isSupportedTextFile(next.mimeType, next.name)) {
    return '仅支持文本类文件（代码、Markdown、CSV、JSON 等）';
  }
  if (next.size > MAX_FILE_TEXT_BYTES) {
    return '文本文件超过 1 MB，请选择更小的文件';
  }
  if (typeof next.text !== 'string' || next.text.length === 0) {
    return '这个文件没有可读取的文本内容';
  }
  return null;
};

/** Human-readable byte size for the composer chip. */
export const formatAttachmentSize = (size: number): string => {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
};
