import {
  deleteSessionAttachments,
  saveLocalAttachmentRefs,
  restoreLocalAttachments,
  persistMessageAttachments,
  toPendingImageAttachment,
} from '../local/localAttachmentStore';
import type { ChatAttachment } from '../chat/chatAttachment';

jest.mock('react-native-blob-util', () => ({
  __esModule: true,
  default: {
    fs: {
      dirs: { DocumentDir: '/docs' },
      mkdir: jest.fn(),
      writeFile: jest.fn(),
      exists: jest.fn(),
      unlink: jest.fn(),
    },
  },
}));

const blobModule = jest.requireMock('react-native-blob-util') as {
  default: {
    fs: {
      mkdir: jest.Mock;
      writeFile: jest.Mock;
      exists: jest.Mock;
      unlink: jest.Mock;
    };
  };
};
const fs = blobModule.default.fs;

const imageAttachment = (overrides: Partial<ChatAttachment> = {}): ChatAttachment => ({
  id: 'attach-1',
  kind: 'image',
  name: 'shot.png',
  mimeType: 'image/png',
  size: 12,
  dataUrl: 'data:image/png;base64,QUJD',
  ...overrides,
});

describe('local attachment store', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fs.mkdir.mockResolvedValue(undefined);
    fs.writeFile.mockResolvedValue(1);
    fs.exists.mockResolvedValue(true);
    fs.unlink.mockResolvedValue(undefined);
  });

  test('writes the data URL payload as base64 and keeps a file URI', async () => {
    const persisted = await persistMessageAttachments('local-1', 'msg-1', [
      imageAttachment(),
    ]);

    expect(fs.writeFile).toHaveBeenCalledWith(
      '/docs/mira-attachments/local-1/msg-1/0-attach-1.png',
      'QUJD',
      'base64',
    );
    expect(persisted).toEqual([
      {
        id: 'attach-1',
        kind: 'image',
        name: 'shot.png',
        mimeType: 'image/png',
        size: 12,
        uri: 'file:///docs/mira-attachments/local-1/msg-1/0-attach-1.png',
      },
    ]);
  });

  test('treats an existing directory as success', async () => {
    fs.mkdir.mockRejectedValueOnce(new Error('EEXIST'));
    await expect(
      persistMessageAttachments('local-1', 'msg-1', [imageAttachment()]),
    ).resolves.toHaveLength(1);
  });

  test('drops a failed image without failing the whole turn', async () => {
    fs.writeFile.mockRejectedValueOnce(new Error('ENOSPC'));
    await expect(
      persistMessageAttachments('local-1', 'msg-1', [imageAttachment()]),
    ).resolves.toEqual([]);
  });

  test('ignores text attachments and the per-message cap', async () => {
    const images = Array.from({ length: 7 }, (_, index) =>
      imageAttachment({ id: `attach-${index}` }),
    );
    const persisted = await persistMessageAttachments('local-1', 'msg-1', [
      { id: 'file-1', kind: 'file', name: 'a.md', mimeType: 'text/markdown', size: 3, text: '#a' },
      ...images,
    ]);
    expect(persisted).toHaveLength(5);
    expect(fs.writeFile).toHaveBeenCalledTimes(5);
  });

  test('projects a pending image without touching the file system', () => {
    expect(toPendingImageAttachment(imageAttachment())).toMatchObject({
      uri: 'data:image/png;base64,QUJD',
      name: 'shot.png',
    });
    expect(
      toPendingImageAttachment({
        id: 'file-1',
        kind: 'file',
        name: 'a.md',
        mimeType: 'text/markdown',
        size: 3,
        text: '#a',
      }),
    ).toBeNull();
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  test('deletes a session directory only when it exists', async () => {
    await deleteSessionAttachments('local-1');
    expect(fs.unlink).toHaveBeenCalledWith('/docs/mira-attachments/local-1');

    fs.exists.mockResolvedValueOnce(false);
    await deleteSessionAttachments('local-2');
    expect(fs.unlink).toHaveBeenCalledTimes(1);
  });

  test('never lets cleanup failures escape', async () => {
    fs.unlink.mockRejectedValueOnce(new Error('EPERM'));
    await expect(deleteSessionAttachments('local-1')).resolves.toBeUndefined();
  });
});

it('keeps a missing slot identifiable even if its initial disk write failed', async () => {
  fs.writeFile.mockRejectedValueOnce(new Error('no space'));
  const image = imageAttachment({ size: 3 });
  const refs = await saveLocalAttachmentRefs('local-1', 'msg-1', [image]);
  expect(refs.length).toBe(1);
  expect(refs[0].uri).toBeUndefined();
  const wrong = { ...image, dataUrl: 'data:image/png;base64,QUJE' };
  await expect(restoreLocalAttachments('local-1', 'msg-1', refs, [], async () => wrong))
    .rejects.toThrow('shot.png');
  const restored = await restoreLocalAttachments('local-1', 'msg-1', refs, [], async () => image);
  expect(restored[0].dataUrl === image.dataUrl).toBe(true);
});
