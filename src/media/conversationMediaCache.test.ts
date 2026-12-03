import {
  NativeConversationMediaCache,
  describeConversationMediaCache,
  normalizeMediaCacheUsage,
} from './conversationMediaCache';

describe('normalizeMediaCacheUsage', () => {
  it('sums image and network bytes', () => {
    expect(normalizeMediaCacheUsage({ imageBytes: 1024, networkBytes: 512 })).toEqual({
      imageBytes: 1024,
      networkBytes: 512,
      totalBytes: 1536,
    });
  });

  it('treats missing, negative and non-numeric values as zero', () => {
    expect(normalizeMediaCacheUsage({ imageBytes: -1, networkBytes: 'nope' })).toEqual({
      imageBytes: 0,
      networkBytes: 0,
      totalBytes: 0,
    });
    expect(normalizeMediaCacheUsage(undefined)).toEqual({
      imageBytes: 0,
      networkBytes: 0,
      totalBytes: 0,
    });
  });

  it('floors fractional byte counts', () => {
    expect(normalizeMediaCacheUsage({ imageBytes: 10.9, networkBytes: 0.4 }).totalBytes).toBe(10);
  });
});

describe('NativeConversationMediaCache', () => {
  it('reports unavailable when the native module is missing', () => {
    const cache = new NativeConversationMediaCache(() => null);
    expect(cache.isAvailable()).toBe(false);
  });

  it('normalizes the native payload', async () => {
    const cache = new NativeConversationMediaCache(() => ({
      getUsage: async () => ({ imageBytes: 2048, networkBytes: 0 }),
      clear: async () => undefined,
    }));
    await expect(cache.readUsage()).resolves.toEqual({
      imageBytes: 2048,
      networkBytes: 0,
      totalBytes: 2048,
    });
  });

  it('surfaces native read failures instead of reporting zero', async () => {
    const cache = new NativeConversationMediaCache(() => ({
      getUsage: async () => {
        throw new Error('native read failed');
      },
      clear: async () => undefined,
    }));
    await expect(cache.readUsage()).rejects.toThrow('native read failed');
  });

  it('propagates clear failures so the screen can show a real error', async () => {
    const cache = new NativeConversationMediaCache(() => ({
      getUsage: async () => ({ imageBytes: 0, networkBytes: 0 }),
      clear: async () => {
        throw new Error('native clear failed');
      },
    }));
    await expect(cache.clear()).rejects.toThrow('native clear failed');
  });
});

describe('describeConversationMediaCache', () => {
  it('explains the platform-specific cache layer', () => {
    expect(describeConversationMediaCache('ios')).toContain('系统网络缓存');
    expect(describeConversationMediaCache('android')).toContain('图片磁盘缓存');
  });
});
