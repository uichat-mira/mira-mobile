import { normalizeLocalFileUri, sharePngFiles } from './systemShareAdapter';

describe('systemShareAdapter', () => {
  test('normalizes an absolute path to a file URI', () => {
    expect(normalizeLocalFileUri('/tmp/mira-share-card.png')).toBe(
      'file:///tmp/mira-share-card.png',
    );
  });

  test('preserves an existing URI scheme', () => {
    expect(normalizeLocalFileUri('file:///tmp/card.png')).toBe(
      'file:///tmp/card.png',
    );
  });

  test('rejects an empty capture URI', () => {
    expect(() => normalizeLocalFileUri('   ')).toThrow('Share image URI is empty');
  });

  test('rejects an empty page list', async () => {
    await expect(
      sharePngFiles([], 'Mira 对话', { platform: 'ios' }),
    ).rejects.toThrow('Share image URI list is empty');
  });

  test('shares every page in order through the iOS bridge', async () => {
    const nativeShare = jest.fn(async () => undefined);

    await sharePngFiles(
      ['/tmp/card-1.png', 'file:///tmp/card-2.png', '/tmp/card-3.png'],
      'Mira 对话',
      { platform: 'ios', nativeShare },
    );

    expect(nativeShare).toHaveBeenCalledTimes(1);
    expect(nativeShare).toHaveBeenCalledWith(
      [
        'file:///tmp/card-1.png',
        'file:///tmp/card-2.png',
        'file:///tmp/card-3.png',
      ],
      'Mira 对话',
    );
  });

  test('uses the Android multi-image bridge with ordered FileProvider URIs', async () => {
    const nativeShare = jest.fn(async () => undefined);

    await sharePngFiles(['file:///cache/card-1.png', 'file:///cache/card-2.png'], 'Mira 对话', {
      platform: 'android',
      nativeShare,
    });

    expect(nativeShare).toHaveBeenCalledWith(
      ['file:///cache/card-1.png', 'file:///cache/card-2.png'],
      'Mira 对话',
    );
  });

  test('surfaces an unavailable native bridge', async () => {
    await expect(
      sharePngFiles(['/tmp/card.png'], 'Mira 对话', { platform: 'android' }),
    ).rejects.toThrow('Image share bridge is unavailable on android');
  });

  test('surfaces unsupported platforms', async () => {
    await expect(
      sharePngFiles(['/tmp/card.png'], 'Mira 对话', { platform: 'windows' }),
    ).rejects.toThrow('Conversation image sharing is unsupported on windows');
  });
});
