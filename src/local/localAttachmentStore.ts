import {
  MAX_ATTACHMENTS_PER_MESSAGE, MAX_IMAGE_BYTES, attachmentRejectionReason, type ChatAttachment,
} from '../chat/chatAttachment';
import { base64UrlToBytes, sha256, utf8Bytes } from '../cloud/pkce';
import type { LocalAttachmentRef } from './localRequestOrigin';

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
export const MAX_PERSISTED_ATTACHMENTS_PER_MESSAGE = MAX_ATTACHMENTS_PER_MESSAGE;

const ATTACHMENTS_ROOT = 'mira-attachments';

const sanitizeSegment = (value: string): string =>
  value.replace(/[^A-Za-z0-9._-]/gu, '_').replace(/^\.{1,2}$/u, '_') || '_';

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
    if (await fs.exists(path)) await fs.unlink(path);
  } catch {
    // An orphaned directory is reclaimed on app data reset.
  }
};

const digestBytes = (bytes: Uint8Array) => Array.from(
  sha256(bytes), byte => byte.toString(16).padStart(2, '0'),
).join('');

const textDigest = (text: string) => digestBytes(utf8Bytes(text));

// Only used when native persistence/hashing failed. Decode in bounded
// blocks to avoid growing a large JS number array for a full-size image.
function inlineImageDigest(dataUrl: string): string | undefined {
  const payload = dataUrlPayload(dataUrl);
  if (!payload || payload.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)) return undefined;
  try {
    const block = 32 * 1024;
    const bytes = new Uint8Array(Math.ceil(payload.length * 3 / 4));
    let written = 0;
    for (let start = 0; start < payload.length; start += block) {
      const decoded = base64UrlToBytes(payload.slice(start, start + block));
      bytes.set(decoded, written);
      written += decoded.length;
    }
    return digestBytes(bytes.subarray(0, written));
  } catch {
    return undefined;
  }
}

async function imageDigest(path: string): Promise<string | undefined> {
  try {
    const fs = await loadFs();
    return (await fs.hash(path, 'sha256')).toLowerCase();
  } catch {
    return undefined;
  }
}

/** Preserve *all* slots. A failed cache write cannot silently shorten a retry. */
export async function saveLocalAttachmentRefs(
  sessionId: string, messageId: string, attachments: readonly ChatAttachment[],
): Promise<LocalAttachmentRef[]> {
  const images = await persistMessageAttachments(sessionId, messageId, attachments).catch(() => []);
  const refs: LocalAttachmentRef[] = [];
  for (const item of attachments) {
    const { id, kind, name, mimeType, size } = item;
    const ref: LocalAttachmentRef = { id, kind, name, mimeType, size };
    if (kind === 'file' && item.text) ref.digest = textDigest(item.text);
    if (kind === 'image') {
      const saved = images.find(image => image.id === id);
      if (saved) {
        ref.uri = saved.uri;
        ref.digest = await imageDigest(saved.uri.slice('file://'.length));
      }
      if (!ref.digest && item.dataUrl) ref.digest = inlineImageDigest(item.dataUrl);
    }
    refs.push(ref);
  }
  return refs;
}

// Rebuild the path under this thread's current Documents root. Never open a
// path supplied by the transcript, another session or a picker directly.
async function readImage(
  sessionId: string, messageId: string, index: number, ref: LocalAttachmentRef,
): Promise<ChatAttachment | null> {
  if (!ref.digest || !ref.uri) return null;
  try {
    const fs = await loadFs();
    const directory = messageDirectory(fs.dirs.DocumentDir, sessionId, messageId);
    const filename = index + '-' + sanitizeSegment(ref.id) + '.' + extensionFor(ref.mimeType, ref.name);
    if (!ref.uri.endsWith('/' + filename)) return null;
    const path = directory + '/' + filename;
    if (await imageDigest(path) !== ref.digest) return null;
    const data = await fs.readFile(path, 'base64');
    if (!data || data.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)) return null;
    return {
      id: ref.id, kind: 'image', name: ref.name, size: ref.size, mimeType: ref.mimeType,
      dataUrl: 'data:' + ref.mimeType + ';base64,' + data,
    };
  } catch {
    return null;
  }
}

// Verify the picker result before replacing a broken private cache file.
// Native hashing avoids a second decoded image on the JavaScript heap.
async function replaceImage(
  sessionId: string, messageId: string, index: number, ref: LocalAttachmentRef, item: ChatAttachment,
): Promise<boolean> {
  if (!item.dataUrl) return false;
  if (!ref.digest) return false;
  if (!ref.uri) return inlineImageDigest(item.dataUrl) === ref.digest;
  try {
    const fs = await loadFs();
    const directory = messageDirectory(fs.dirs.DocumentDir, sessionId, messageId);
    const filename = index + '-' + sanitizeSegment(ref.id) + '.' + extensionFor(ref.mimeType, ref.name);
    const temporary = directory + '/reselect-' + sanitizeSegment(item.id);
    await fs.mkdir(directory).catch(() => undefined);
    const payload = dataUrlPayload(item.dataUrl);
    try {
      await fs.writeFile(temporary, payload, 'base64');
      if (await imageDigest(temporary) !== ref.digest) return false;
      await fs.writeFile(directory + '/' + filename, payload, 'base64');
      return true;
    } finally {
      await fs.unlink(temporary).catch(() => undefined);
    }
  } catch {
    return false;
  }
}

export async function restoreLocalAttachments(
  sessionId: string,
  messageId: string,
  refs: readonly LocalAttachmentRef[],
  files: readonly ChatAttachment[],
  chooseMissing: (ref: LocalAttachmentRef) => Promise<ChatAttachment | null>,
): Promise<ChatAttachment[]> {
  const restored: ChatAttachment[] = [];
  let imageIndex = 0;
  for (const ref of refs) {
    const cached = ref.kind === 'image'
      ? await readImage(sessionId, messageId, imageIndex++, ref)
      : files.find(file => file.id === ref.id);
    const item = cached ?? await chooseMissing(ref);
    if (!item || item.kind !== ref.kind || attachmentRejectionReason(restored, item) ||
        item.mimeType !== ref.mimeType ||
        (ref.kind === 'file' && (!item.text || item.name !== ref.name || textDigest(item.text) !== ref.digest)) ||
        (!cached && ref.kind === 'image' && !await replaceImage(sessionId, messageId, imageIndex - 1, ref, item))) {
      throw new LocalRetryError('请重新选择原附件「' + ref.name + '」，本轮尚未发送。');
    }
    restored.push({ ...item, id: ref.id, name: ref.name });
  }
  return restored;
}

export class LocalRetryError extends Error {}
