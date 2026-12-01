import type { ChatMessage } from '../types';
import { ConversationShareCoordinator } from './conversationShareCoordinator';
import { SHARE_CARD_MAX_PAGES } from './shareCardLayout';
import type { ShareCardModel, ShareCardPage } from './shareCardModel';

jest.mock('../chat/AssistantMarkdown', () => {
  const mockReact = require('react');
  return {
    AssistantMarkdown: (props: { content: string; variant: string }) =>
      mockReact.createElement('AssistantMarkdown', props),
  };
});

const messages: ChatMessage[] = [
  {
    id: 'u1',
    role: 'user',
    content: '你好',
    timestamp: new Date('2026-09-15T00:00:00Z'),
  },
  {
    id: 'a1',
    role: 'assistant',
    content: '你好，我是 Mira。',
    timestamp: new Date('2026-09-15T00:00:01Z'),
  },
];

const buildPage = (part: number, pageCount: number): ShareCardPage => ({
  part,
  pageCount,
  messages: [
    {
      id: 'a1',
      role: 'assistant',
      content: `第 ${part} 页`,
      continuedFromPrevious: part > 1,
      continuesNext: part < pageCount,
    },
  ],
});

const buildModel = (pageCount: number): ShareCardModel => ({
  title: 'Mira 对话',
  date: '2026.09.15',
  messages: [{ id: 'a1', role: 'assistant', content: '内容' }],
  totalCount: 1,
  pages: Array.from({ length: pageCount }, (_, index) =>
    buildPage(index + 1, pageCount),
  ),
});

describe('ConversationShareCoordinator', () => {
  test('builds the branded model, captures every page in order, then shares them', async () => {
    const calls: string[] = [];
    const capture = jest.fn(
      async (_model: ShareCardModel, page: ShareCardPage) => {
        calls.push(`capture-${page.part}`);
        return `file:///tmp/card-${page.part}.png`;
      },
    );
    const sharePngs = jest.fn(async (uris: string[], title: string) => {
      calls.push(`share-${uris.length}-${title}`);
    });
    const release = jest.fn();
    const coordinator = new ConversationShareCoordinator({
      capture,
      sharePngs,
      release,
    });
    const multiPage = buildModel(3);

    await expect(coordinator.share(multiPage)).resolves.toBe('shared');

    expect(calls).toEqual(['capture-1', 'capture-2', 'capture-3', 'share-3-Mira 对话']);
    expect(capture.mock.calls.map((call) => call[1].part)).toEqual([1, 2, 3]);
    expect(sharePngs).toHaveBeenCalledWith(
      [
        'file:///tmp/card-1.png',
        'file:///tmp/card-2.png',
        'file:///tmp/card-3.png',
      ],
      'Mira 对话',
    );
    expect(release).toHaveBeenCalledTimes(3);
    expect(coordinator.isActive).toBe(false);
  });

  test('builds the model from canonical messages when no prepared model is given', async () => {
    const capture = jest.fn(
      async (_model: ShareCardModel, _page: ShareCardPage) => 'file:///tmp/card.png',
    );
    const sharePngs = jest.fn(async () => undefined);
    const release = jest.fn();
    const coordinator = new ConversationShareCoordinator({
      capture,
      sharePngs,
      release,
    });

    await expect(coordinator.share(messages, 'Mira 对话')).resolves.toBe('shared');

    expect(capture).toHaveBeenCalledTimes(1);
    const passedModel = capture.mock.calls[0]?.[0];
    expect(passedModel?.title).toBe('Mira 对话');
    expect(passedModel?.messages).toEqual([
      { id: 'u1', role: 'user', content: '你好' },
      { id: 'a1', role: 'assistant', content: '你好，我是 Mira。' },
    ]);
  });

  test('returns empty without capture or platform share for an unshareable conversation', async () => {
    const capture = jest.fn(async () => 'file:///tmp/card.png');
    const sharePngs = jest.fn(async () => undefined);
    const coordinator = new ConversationShareCoordinator({ capture, sharePngs });
    const emptyMessages: ChatMessage[] = [
      {
        id: 'system-1',
        role: 'system',
        content: 'hidden instruction',
        timestamp: new Date('2026-09-15T00:00:00Z'),
      },
    ];

    await expect(coordinator.share(emptyMessages, '空会话')).resolves.toBe('empty');
    expect(capture).not.toHaveBeenCalled();
    expect(sharePngs).not.toHaveBeenCalled();
    expect(coordinator.isActive).toBe(false);
  });

  test('refuses a plan above the announced page limit before capturing', async () => {
    const capture = jest.fn(async () => 'file:///tmp/card.png');
    const sharePngs = jest.fn(async () => undefined);
    const coordinator = new ConversationShareCoordinator({ capture, sharePngs });

    await expect(
      coordinator.share(buildModel(SHARE_CARD_MAX_PAGES + 1)),
    ).rejects.toThrow(`above the export limit of ${SHARE_CARD_MAX_PAGES}`);
    expect(capture).not.toHaveBeenCalled();
    expect(sharePngs).not.toHaveBeenCalled();
  });

  test('guards overlapping work without starting a second capture', async () => {
    let finishCapture: ((uri: string) => void) | undefined;
    const capture = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          finishCapture = resolve;
        }),
    );
    const sharePngs = jest.fn(async () => undefined);
    const coordinator = new ConversationShareCoordinator({
      capture,
      sharePngs,
      release: jest.fn(),
    });

    const first = coordinator.share(messages, 'Mira 对话');
    expect(coordinator.isActive).toBe(true);
    await expect(coordinator.share(messages, 'Mira 对话')).resolves.toBe('busy');
    expect(capture).toHaveBeenCalledTimes(1);

    finishCapture?.('file:///tmp/card.png');
    await expect(first).resolves.toBe('shared');
    expect(sharePngs).toHaveBeenCalledTimes(1);
    expect(coordinator.isActive).toBe(false);
  });

  test('releases partial page captures and recovers after capture failure', async () => {
    let calls = 0;
    const capture = jest.fn(
      async (_model: ShareCardModel, page: ShareCardPage) => {
        calls += 1;
        if (calls === 2) throw new Error('capture failed');
        return `file:///tmp/page-${page.part}.png`;
      },
    );
    const sharePngs = jest.fn(async () => undefined);
    const release = jest.fn();
    const coordinator = new ConversationShareCoordinator({
      capture,
      sharePngs,
      release,
    });
    const multiPage = buildModel(2);

    await expect(coordinator.share(multiPage)).rejects.toThrow('capture failed');
    expect(release).toHaveBeenCalledWith('file:///tmp/page-1.png');
    expect(coordinator.isActive).toBe(false);

    await expect(coordinator.share(multiPage)).resolves.toBe('shared');
    expect(capture).toHaveBeenCalledTimes(4);
  });

  test('releases every page and recovers after platform share failure', async () => {
    const capture = jest.fn(
      async (_model: ShareCardModel, page: ShareCardPage) =>
        `file:///tmp/page-${page.part}.png`,
    );
    const sharePngs = jest
      .fn<Promise<void>, [string[], string]>()
      .mockRejectedValueOnce(new Error('share failed'))
      .mockResolvedValueOnce(undefined);
    const release = jest.fn();
    const coordinator = new ConversationShareCoordinator({
      capture,
      sharePngs,
      release,
    });
    const multiPage = buildModel(2);

    await expect(coordinator.share(multiPage)).rejects.toThrow('share failed');
    expect(release).toHaveBeenCalledWith('file:///tmp/page-1.png');
    expect(release).toHaveBeenCalledWith('file:///tmp/page-2.png');
    expect(coordinator.isActive).toBe(false);

    await expect(coordinator.share(multiPage)).resolves.toBe('shared');
    expect(sharePngs).toHaveBeenCalledTimes(2);
  });
});
