import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  attachmentRejectionReason,
  formatAttachmentSize,
  isSupportedImageMimeType,
  isSupportedTextFile,
  type ChatAttachment,
} from './chatAttachment';

const image = (overrides: Partial<ChatAttachment> = {}): ChatAttachment => ({
  id: 'img',
  kind: 'image',
  name: 'photo.jpg',
  mimeType: 'image/jpeg',
  size: 1024,
  dataUrl: 'data:image/jpeg;base64,AAAA',
  ...overrides,
});

const file = (overrides: Partial<ChatAttachment> = {}): ChatAttachment => ({
  id: 'file',
  kind: 'file',
  name: 'notes.md',
  mimeType: 'text/markdown',
  size: 512,
  text: '# Notes',
  ...overrides,
});

describe('chat attachment policy', () => {
  test('accepts supported image and text file types', () => {
    expect(isSupportedImageMimeType('image/png')).toBe(true);
    expect(isSupportedImageMimeType('image/jpeg; charset=binary')).toBe(true);
    expect(isSupportedImageMimeType('image/svg+xml')).toBe(false);
    expect(isSupportedTextFile('text/plain', 'a.txt')).toBe(true);
    expect(isSupportedTextFile('application/octet-stream', 'main.ts')).toBe(
      true,
    );
    expect(isSupportedTextFile('application/pdf', 'doc.pdf')).toBe(false);
  });

  test('rejects invalid attachments with a user-facing reason', () => {
    expect(attachmentRejectionReason([], image())).toBeNull();
    expect(attachmentRejectionReason([], file())).toBeNull();
    expect(
      attachmentRejectionReason([], image({ mimeType: 'image/svg+xml' })),
    ).toContain('仅支持');
    expect(attachmentRejectionReason([], image({ size: 9 * 1024 * 1024 }))).toContain(
      '8 MB',
    );
    expect(attachmentRejectionReason([], image({ dataUrl: undefined }))).toContain(
      '无法读取',
    );
    expect(
      attachmentRejectionReason([], file({ name: 'a.pdf', mimeType: 'application/pdf' })),
    ).toContain('文本类文件');
    expect(attachmentRejectionReason([], file({ text: '' }))).toContain(
      '没有可读取',
    );
  });

  test('enforces the per-message attachment limit', () => {
    const full = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE }, (_, index) =>
      image({ id: `img-${index}` }),
    );
    expect(attachmentRejectionReason(full, image())).toContain('最多');
  });

  test('formats sizes for the composer chip', () => {
    expect(formatAttachmentSize(512)).toBe('512 B');
    expect(formatAttachmentSize(2048)).toBe('2 KB');
    expect(formatAttachmentSize(2 * 1024 * 1024)).toBe('2.0 MB');
  });
});
