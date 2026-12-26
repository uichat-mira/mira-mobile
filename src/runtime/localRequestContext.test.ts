import type { ChatMessage } from '../types';
import type { PersonalizationSettings } from '../settings/personalizationSettings';
import type { MemoryContextSnapshot } from '../memory';
import type { LocalMemoryService } from '../memory';
import { assembleLocalRequestContext } from './localRequestContext';

// #227 request context assembly contract: canonical history plus the two
// Local-only system contexts, in a fixed order, with best-effort degradation.

const history: ChatMessage[] = [
  { id: 'u1', role: 'user', content: '你好', timestamp: new Date() },
  { id: 'a1', role: 'assistant', content: '你好呀', timestamp: new Date() },
];

const personalization = (): PersonalizationSettings => ({
  baseStyle: { tone: 'professional' },
  characteristics: { traits: [] },
  instructions: '',
});

const memoryService = (snapshot: MemoryContextSnapshot | (() => Promise<never>)): LocalMemoryService =>
  ({
    buildContext: async () => {
      if (typeof snapshot === 'function') return snapshot();
      return snapshot;
    },
  } as unknown as LocalMemoryService);

const snapshot = (content: string): MemoryContextSnapshot =>
  ({ content } as MemoryContextSnapshot);

describe('#227 assembleLocalRequestContext', () => {
  it('orders Personalization before Memory before the conversation history', async () => {
    const result = await assembleLocalRequestContext(history, {
      loadPersonalization: async () => personalization(),
      memoryService: memoryService(snapshot('用户偏好先给结论。')),
    });

    const roles = result.messages.map((message) => message.role);
    expect(roles).toEqual(['system', 'system', 'user', 'assistant']);
    expect(result.messages[0].content).toContain('professional');
    expect(result.messages[1].content).toContain('用户偏好先给结论。');
    expect(result.messages.at(-1)?.content).toBe('你好呀');
    expect(result.personalizationContext).not.toBeNull();
    expect(result.memoryContext).not.toBeNull();
  });

  it('never re-discloses locally retained private service replies on later requests', async () => {
    const past: ChatMessage[] = [
      { id: 'u1', role: 'user', content: 'find my mail', timestamp: new Date() },
      {
        id: 'a1',
        role: 'assistant',
        content: 'PRIVATE MAIL DETAILS: never upload twice',
        timestamp: new Date(),
        metadata: { localSensitiveData: true },
      },
      { id: 'u2', role: 'user', content: 'what time is it?', timestamp: new Date() },
      { id: 'a2', role: 'assistant', content: 'The ordinary reply stays.', timestamp: new Date() },
    ];
    const result = await assembleLocalRequestContext(past, {
      loadPersonalization: async () => personalization(),
      memoryService: memoryService(snapshot('ordinary memory')),
    });
    const providerPayload = JSON.stringify(result.messages);
    expect(providerPayload).not.toContain('PRIVATE MAIL DETAILS');
    expect(providerPayload).toContain('find my mail');
    expect(providerPayload).toContain('The ordinary reply stays.');
    expect(past[1].content).toContain('PRIVATE MAIL DETAILS');
  });

  it('also withholds legacy private records from older local sessions', async () => {
    const past: ChatMessage[] = [
      {
        id: 'a-old',
        role: 'assistant',
        content: 'LEGACY PRIVATE MAIL DETAILS',
        timestamp: new Date(),
        metadata: { localMailPrivate: true },
      },
      { id: 'u2', role: 'user', content: 'ordinary', timestamp: new Date() },
    ];
    const result = await assembleLocalRequestContext(past, {
      loadPersonalization: async () => personalization(),
      memoryService: memoryService(snapshot('ordinary memory')),
    });
    expect(JSON.stringify(result.messages)).not.toContain('LEGACY PRIVATE MAIL DETAILS');
  });

  it('keeps incomplete replies for display only', async () => {
    const result = await assembleLocalRequestContext([
      ...history, { ...history[1], id: 'partial', content: 'incomplete', localIncomplete: true },
    ], {
      loadPersonalization: async () => personalization(),
      memoryService: memoryService(snapshot('memory')),
    });
    expect(result.messages.some(message => message.content === 'incomplete')).toBe(false);
    expect(result.messages.at(-1)?.content).toBe(history[1].content);
  });

  it('does not mutate the canonical history array', async () => {
    const before = history.map((message) => ({ ...message }));
    await assembleLocalRequestContext(history, {
      loadPersonalization: async () => personalization(),
      memoryService: memoryService(snapshot('memory')),
    });
    expect(history).toEqual(before);
  });

  it('degrades to no Personalization context when loading fails', async () => {
    const result = await assembleLocalRequestContext(history, {
      loadPersonalization: async () => {
        throw new Error('corrupted');
      },
      memoryService: memoryService(snapshot('memory')),
    });

    expect(result.personalizationContext).toBeNull();
    expect(result.messages[0].content).toContain('memory');
  });

  it('degrades to no Memory context when the memory read fails', async () => {
    const result = await assembleLocalRequestContext(history, {
      loadPersonalization: async () => personalization(),
      memoryService: memoryService(() => Promise.reject(new Error('unavailable'))),
    });

    expect(result.memoryContext).toBeNull();
    expect(result.messages).toHaveLength(3);
  });

  it('omits both system contexts when neither carries signal', async () => {
    const result = await assembleLocalRequestContext(history, {
      loadPersonalization: async () => ({
        baseStyle: { tone: 'default' },
        characteristics: { traits: [] },
        instructions: '',
      }),
      memoryService: memoryService(snapshot('   ')),
    });

    expect(result.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
  });

  it('folds pending attachments into the last user message as content parts', async () => {
    const result = await assembleLocalRequestContext(
      [
        { id: 'u0', role: 'user', content: 'older turn', timestamp: new Date() },
        { id: 'u1', role: 'user', content: 'look at this', timestamp: new Date() },
      ],
      {
        loadPersonalization: async () => personalization(),
        memoryService: memoryService(snapshot('memory')),
      },
      [
        {
          id: 'img',
          kind: 'image',
          name: 'photo.png',
          mimeType: 'image/png',
          size: 4,
          dataUrl: 'data:image/png;base64,AAAA',
        },
        {
          id: 'file',
          kind: 'file',
          name: 'notes.md',
          mimeType: 'text/markdown',
          size: 7,
          text: '# Notes',
        },
      ],
    );

    const lastUser = result.messages.at(-1);
    expect(lastUser?.role).toBe('user');
    expect(lastUser?.parts).toEqual([
      { type: 'text', text: 'look at this' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      {
        type: 'text',
        text: '[文件: notes.md]\n[类型: text/markdown]\n# Notes\n[文件结束: notes.md]',
      },
    ]);
    // The earlier turn is untouched: attachments belong only to this send.
    expect(
      result.messages.find(message => message.content === 'older turn')?.parts,
    ).toBeUndefined();
  });

  it('leaves history untouched when no attachments are pending', async () => {
    const result = await assembleLocalRequestContext(history, {
      loadPersonalization: async () => personalization(),
      memoryService: memoryService(snapshot('memory')),
    });
    expect(result.messages.every(message => message.parts === undefined)).toBe(
      true,
    );
  });
});

describe('original local request context', () => {
  it('does not fall back to attaching to a different user if the current message is absent', async () => {
    await expect(assembleLocalRequestContext(history, {
      loadPersonalization: async () => personalization(),
      memoryService: memoryService(snapshot('memory')),
    }, [{ id: 'i', kind: 'image', name: 'a.png', mimeType: 'image/png', size: 3, dataUrl: 'data:image/png;base64,AAAA' }]))
      .rejects.toThrow('original user');
  });

  it.each(['original', 'later'])('uses only the original Memory revision during an older retry: %s', async version => {
    const user: ChatMessage = {
      ...history[0], localTurn: { attemptId: 'a', outcome: 'failed' },
      localRequest: { providerId: 'provider', model: 'model', endpoint: 'https://test/v1/responses',
        attachments: [], memoryVersion: 'original' },
    };
    const result = await assembleLocalRequestContext([user], {
      loadPersonalization: async () => personalization(),
      memoryService: memoryService({ content: 'memory', recordCount: 1, updatedAt: version }),
    });
    expect(Boolean(result.memoryContext)).toBe(version === 'original');
  });
});
