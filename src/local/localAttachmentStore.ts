import type { ChatAttachment } from '../chat/chatAttachment';

// Persisted composer attachments for Local Provider conversations.
//
// Images travel as base64 data URLs while a turn is in flight, but a data URL is
// far too large for the JSON key-value store that owns the transcript. They are
// written to the app document directory instead and only a `file://` URI is kept
// in the stored message. Each session owns a directory that is deleted with the
// session, so this cache cannot grow without bound.

/**
 * Loaded lazily: `react-native-blob-util` ships ESM that Jest cannot parse at
 * module scope, and the transcript repository imports this file in every test.
 * Every caller treats a load failure as "no attachment cache", never as a send
 * failure.
 */
const loadFs = async (): Promise<
  typeof import('react-native-blob-util').default.fs
> => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const module = require('react-native-blob-util') as typeof import('react-native-blob-util');
  return module.default.fs;
};

export interface LocalMessageAttachment {
  id: string;
  kind: 'image';
  name: string;
  mimeType: string;
  size: number;
  /** `data:` for the optimistic in-memory copy, `file://` once persisted. */
  uri: string;
}

/** Mirrors the composer per-message limit. */
export const MAX_PERSISTED_ATTACHMENTS_PER_MESSAGE = 5;

const ATTACHMENTS_ROOT = 'mira-attachments';

const sanitizeSegment = (value: string): string =>
  value.replace(/[^A-Za-z0-9._-]/gu, '_');

const sessionDirectory = (documentDir: string, sessionId: string): string =>
  `${documentDir}/${ATTACHMENTS_ROOT}/${sanitizeSegment(sessionId)}`;

const messageDirectory = (
  documentDir: string,
  sessionId: string,
  messageId: string,
): string =>
  `${sessionDirectory(documentDir, sessionId)}/${sanitizeSegment(messageId)}`;

const extensionFor = (mimeType: string, name: string): string => {
  const index = name.lastIndexOf('.');
  if (index >= 0) return sanitizeSegment(name.slice(index + 1).toLowerCase());
  switch (mimeType) {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    default:
      return 'jpg';
  }
};

const dataUrlPayload = (dataUrl: string): string => {
  const index = dataUrl.indexOf(',');
  return index >= 0 ? dataUrl.slice(index + 1) : dataUrl;
};

/**
 * In-memory projection used before the turn is persisted, so the picture shows
 * up as soon as it is sent instead of waiting for the canonical reload.
 */
export const toPendingImageAttachment = (
  attachment: ChatAttachment,
): LocalMessageAttachment | null => {
  if (attachment.kind !== 'image' || !attachment.dataUrl) return null;
  return {
    id: attachment.id,
    kind: 'image',
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    uri: attachment.dataUrl,
  };
};

/**
 * Writes image attachments for one message and returns their persisted form.
 * A failed write is dropped rather than failing the send: the text turn has
 * already been delivered to the Provider and must not be rolled back.
 */
export const persistMessageAttachments = async (
  sessionId: string,
  messageId: string,
  attachments: readonly ChatAttachment[],
): Promise<LocalMessageAttachment[]> => {
  const images = attachments
    .filter(attachment => attachment.kind === 'image' && attachment.dataUrl)
    .slice(0, MAX_PERSISTED_ATTACHMENTS_PER_MESSAGE);
  if (images.length === 0) return [];

  let fs: Awaited<ReturnType<typeof loadFs>>;
  try {
    fs = await loadFs();
  } catch {
    return [];
  }
  const directory = messageDirectory(fs.dirs.DocumentDir, sessionId, messageId);
  try {
    await fs.mkdir(directory);
  } catch {
    // `mkdir` rejects when the directory already exists, which is the normal
    // case for a retried turn; the write below is the real failure signal.
  }

  const persisted: LocalMessageAttachment[] = [];
  for (const [index, attachment] of images.entries()) {
    const path = `${directory}/${index}-${sanitizeSegment(attachment.id)}.${extensionFor(
      attachment.mimeType,
      attachment.name,
    )}`;
    try {
      await fs.writeFile(
        path,
        dataUrlPayload(attachment.dataUrl as string),
        'base64',
      );
      persisted.push({
        id: attachment.id,
        kind: 'image',
        name: attachment.name,
        mimeType: attachment.mimeType,
        size: attachment.size,
        uri: `file://${path}`,
      });
    } catch {
      // One unreadable image must not drop the others.
    }
  }
  return persisted;
};

/**
 * Removes a session's attachment directory. Best effort by design: a missing
 * cache or an unreadable directory must never block deleting the transcript.
 */
export const deleteSessionAttachments = async (
  sessionId: string,
): Promise<void> => {
  try {
    const fs = await loadFs();
    const path = sessionDirectory(fs.dirs.DocumentDir, sessionId);
    // The native bridge returns `[exists, isDirectory]`; only the first matters.
    const [exists] = (await fs.exists(path)) as unknown as boolean[];
    if (exists) await fs.unlink(path);
  } catch {
    // An orphaned directory is reclaimed on app data reset.
  }
};
