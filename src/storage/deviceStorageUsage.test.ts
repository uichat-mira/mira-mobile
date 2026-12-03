import { MemoryLocalKeyValueStore } from '../storage/localKeyValueStore';
import {
  computeDeviceStorageUsage,
  formatBytes,
  UI_STATE_STORAGE_KEY_GROUPS_TO_RESET,
  utf8ByteLength,
} from './deviceStorageUsage';
import type { LocalCaptureMetadata } from '../shiyan/recording/localCaptureRepository';
import { ALL_PERSONALIZATION_STORAGE_KEYS } from '../settings/personalizationStorageKeys';

const baseCaptures = (
  overrides: Partial<LocalCaptureMetadata> = {},
): LocalCaptureMetadata => ({
  id: 'cap-1',
  filePath: '/private/shiyan/cap-1.m4a',
  sceneId: 'scene-1',
  sceneName: '会议',
  title: '标题',
  startedAt: '2026-09-16T01:00:00.000Z',
  endedAt: '2026-09-16T01:05:00.000Z',
  durationMs: 5 * 60 * 1000,
  fileSizeBytes: 1024 * 1024,
  status: 'submitted',
  ...overrides,
});

describe('computeDeviceStorageUsage', () => {
  it('reports zero usage on an empty store with no audio files', async () => {
    const store = new MemoryLocalKeyValueStore();
    const usage = await computeDeviceStorageUsage({
      store,
      includeAudioFiles: false,
    });
    expect(usage.totalBytes).toBe(0);
    expect(usage.audioFileCount).toBe(0);
    expect(usage.submittedAudioFileCount).toBe(0);
    expect(usage.audioFilesAvailable).toBe(false);
    expect(usage.categories.length).toBeGreaterThan(0);
    for (const category of usage.categories) {
      expect(category.keyValueBytes).toBe(0);
      expect(category.fileBytes).toBe(0);
    }
  });

  it('aggregates appearance keys into the appearance category', async () => {
    const store = new MemoryLocalKeyValueStore();
    await store.set('mira.mobile.theme.mode', 'dark');
    await store.set('mira.mobile.theme.accent', 'archive-green');

    const usage = await computeDeviceStorageUsage({
      store,
      includeAudioFiles: false,
    });

    const appearance = usage.categories.find((c) => c.id === 'appearance');
    expect(appearance).toBeDefined();
    expect(appearance!.keyValueBytes).toBeGreaterThan(0);
    expect(usage.totalBytes).toBe(appearance!.keyValueBytes);
  });

  it('accounts current and legacy personalization keys in the personalization category', async () => {
    const store = new MemoryLocalKeyValueStore();
    for (const key of ALL_PERSONALIZATION_STORAGE_KEYS) {
      await store.set(key, '{"value":"saved"}');
    }

    const usage = await computeDeviceStorageUsage({
      store,
      knownKeys: ALL_PERSONALIZATION_STORAGE_KEYS,
      includeAudioFiles: false,
    });

    const personalization = usage.categories.find((category) => category.id === 'personalization');
    const other = usage.categories.find((category) => category.id === 'other');
    expect(personalization?.keyValueBytes).toBeGreaterThan(0);
    expect(other?.keyValueBytes).toBe(0);
    expect(usage.totalBytes).toBe(personalization?.keyValueBytes);
  });

  it('includes every personalization storage version in the local UI reset boundary', () => {
    const resetKeys = UI_STATE_STORAGE_KEY_GROUPS_TO_RESET.flat();

    expect(resetKeys).toEqual(expect.arrayContaining([...ALL_PERSONALIZATION_STORAGE_KEYS]));
  });

  it('counts submitted capture audio bytes and separates non-submitted captures', async () => {
    const store = new MemoryLocalKeyValueStore();
    const captures: LocalCaptureMetadata[] = [
      baseCaptures({ id: 'submitted-1', status: 'submitted', fileSizeBytes: 2048 }),
      baseCaptures({ id: 'submitted-2', status: 'submitted', fileSizeBytes: 4096 }),
      baseCaptures({
        id: 'draft-1',
        status: 'pending_confirmation',
        fileSizeBytes: 8192,
      }),
      baseCaptures({ id: 'ready-1', status: 'ready_for_submission', fileSizeBytes: 16384 }),
    ];
    const fileSizes = new Map<string, number>([
      ['submitted-1', 2048],
      ['submitted-2', 4096],
    ]);

    const usage = await computeDeviceStorageUsage({
      store,
      captures,
      fileSizesByCaptureId: fileSizes,
      includeAudioFiles: true,
    });

    expect(usage.audioFileCount).toBe(4);
    expect(usage.submittedAudioFileCount).toBe(2);
    const audio = usage.categories.find((c) => c.id === 'shiyan-submitted-audio');
    expect(audio).toBeDefined();
    expect(audio!.fileBytes).toBe(2048 + 4096);
    expect(usage.totalBytes).toBe(audio!.fileBytes);
  });

  it('does not show submitted-audio category when no submitted captures exist', async () => {
    const store = new MemoryLocalKeyValueStore();
    const captures: LocalCaptureMetadata[] = [
      baseCaptures({ id: 'draft-1', status: 'pending_confirmation' }),
    ];
    const usage = await computeDeviceStorageUsage({
      store,
      captures,
      includeAudioFiles: true,
    });
    expect(usage.submittedAudioFileCount).toBe(0);
    expect(usage.categories.find((c) => c.id === 'shiyan-submitted-audio')).toBeUndefined();
  });

  it('excludes submitted captures whose file is missing from the count and bytes', async () => {
    const store = new MemoryLocalKeyValueStore();
    const captures: LocalCaptureMetadata[] = [
      baseCaptures({ id: 'submitted-kept', status: 'submitted', fileSizeBytes: 1024 }),
      baseCaptures({ id: 'submitted-missing', status: 'submitted', fileSizeBytes: 4096 }),
    ];
    const fileSizes = new Map<string, number>([
      ['submitted-kept', 1024],
      // submitted-missing 不在 map 中 → 由调用方视为文件缺失 / 0 字节
    ]);
    const usage = await computeDeviceStorageUsage({
      store,
      captures,
      fileSizesByCaptureId: fileSizes,
      includeAudioFiles: true,
    });
    expect(usage.audioFileCount).toBe(2);
    expect(usage.submittedAudioFileCount).toBe(1);
    const audio = usage.categories.find((c) => c.id === 'shiyan-submitted-audio');
    expect(audio!.fileBytes).toBe(1024);
  });

  it('groups unknown keys under "other"', async () => {
    const store = new MemoryLocalKeyValueStore();
    await store.set('mira.experimental.telemetry.v1', 'ping-pong');

    const usage = await computeDeviceStorageUsage({
      store,
      knownKeys: ['mira.experimental.telemetry.v1'],
      includeAudioFiles: false,
    });

    const other = usage.categories.find((c) => c.id === 'other');
    expect(other).toBeDefined();
    expect(other!.keyValueBytes).toBeGreaterThan(0);
  });

  it('adds a conversation media category and includes it in the total', async () => {
    const store = new MemoryLocalKeyValueStore();
    await store.set('mira.mobile.theme.mode', 'dark');

    const usage = await computeDeviceStorageUsage({
      store,
      includeAudioFiles: false,
      conversationMedia: { imageBytes: 4096, networkBytes: 1024, totalBytes: 5120 },
    });

    const media = usage.categories.find((c) => c.id === 'conversation-media');
    expect(media).toBeDefined();
    expect(media!.fileBytes).toBe(5120);
    expect(usage.conversationMediaBytes).toBe(5120);
    const appearance = usage.categories.find((c) => c.id === 'appearance')!;
    expect(usage.totalBytes).toBe(5120 + appearance.keyValueBytes);
  });

  it('omits the conversation media category when the cache is empty', async () => {
    const store = new MemoryLocalKeyValueStore();
    const usage = await computeDeviceStorageUsage({
      store,
      includeAudioFiles: false,
      conversationMedia: { imageBytes: 0, networkBytes: 0, totalBytes: 0 },
    });
    expect(usage.categories.find((c) => c.id === 'conversation-media')).toBeUndefined();
    expect(usage.conversationMediaBytes).toBe(0);
  });

  it('reports unknown conversation media usage as null when the module is unavailable', async () => {
    const store = new MemoryLocalKeyValueStore();
    const usage = await computeDeviceStorageUsage({
      store,
      includeAudioFiles: false,
    });
    expect(usage.conversationMediaBytes).toBeNull();
    expect(usage.categories.find((c) => c.id === 'conversation-media')).toBeUndefined();
  });

  it('propagates read failures so the UI can show a retry state', async () => {
    const broken = {
      get: () => Promise.reject(new Error('storage offline')),
      set: () => Promise.reject(new Error('storage offline')),
      remove: () => Promise.reject(new Error('storage offline')),
      isAvailable: () => false,
    };

    await expect(
      computeDeviceStorageUsage({
        store: broken,
        includeAudioFiles: false,
      }),
    ).rejects.toThrow('storage offline');
  });
});

describe('utf8ByteLength', () => {
  it.each([
    ['', 0],
    ['a', 1],
    ['hello', 5],
    ['中文', 6],
    ['Mira 会议', 11],
    ['😀', 4],
    ['a😀b', 6],
    ['🎙️', 7],
  ])('counts %j as %i bytes', (input, expected) => {
    expect(utf8ByteLength(input)).toBe(expected);
  });
});

describe('formatBytes', () => {
  it.each([
    [0, '0 B'],
    [512, '512 B'],
    [1024, '1 KB'],
    [1536, '1.5 KB'],
    [10 * 1024, '10 KB'],
    [1024 * 1024, '1 MB'],
    [5.5 * 1024 * 1024, '5.5 MB'],
  ])('formats %i as %s', (input, expected) => {
    expect(formatBytes(input)).toBe(expected);
  });
});