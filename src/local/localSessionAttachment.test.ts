import { LocalSessionRepository } from './localSessionRepository';
import { MemoryLocalKeyValueStore } from '../storage/localKeyValueStore';
import type { ChatMessage } from '../types';

const repositoryWithStore = () => {
  const store = new MemoryLocalKeyValueStore();
  return { store, repository: new LocalSessionRepository(store) };
};

describe('local session attachment transcript', () => {
  test('keeps image parts across a reload so the picture can be redrawn', async () => {
    const { store, repository } = repositoryWithStore();
    const session = await repository.create('provider-1');
    const message: ChatMessage = {
      id: 'msg-1',
      role: 'user',
      content: '看图',
      timestamp: new Date('2026-12-08T00:00:00Z'),
      parts: [
        {
          type: 'image',
          image: 'file:///docs/mira-attachments/local-1/msg-1/0-a.png',
          filename: 'shot.png',
          mediaType: 'image/png',
        },
      ],
    };
    await repository.appendMessages(session.id, [message]);

    // A fresh repository over the same store is what a restart looks like.
    const reloaded = new LocalSessionRepository(store);
    const messages = await reloaded.getMessages(session.id);
    expect(messages).toHaveLength(1);
    expect(messages[0].parts).toEqual(message.parts);
  });

  test('stores nothing for a message without parts', async () => {
    const { store, repository } = repositoryWithStore();
    const session = await repository.create('provider-1');
    await repository.appendMessages(session.id, [
      { id: 'msg-1', role: 'user', content: '纯文本', timestamp: new Date() },
    ]);

    const raw = JSON.parse((await store.get('mira.local-provider.sessions.v1')) ?? '[]');
    expect(raw[0].messages[0]).not.toHaveProperty('parts');
  });

  test('drops unknown or malformed stored parts instead of replaying them', async () => {
    const { store, repository } = repositoryWithStore();
    const session = await repository.create('provider-1');
    await repository.appendMessages(session.id, [
      {
        id: 'msg-1',
        role: 'user',
        content: '看图',
        timestamp: new Date(),
        parts: [{ type: 'text', text: 'not persisted' }],
      },
    ]);

    const messages = await repository.getMessages(session.id);
    expect(messages[0].parts).toBeUndefined();
  });

  test('still reads messages written before parts existed', async () => {
    const { store, repository } = repositoryWithStore();
    await store.set(
      'mira.local-provider.sessions.v1',
      JSON.stringify([
        {
          id: 'local-legacy',
          providerId: 'provider-1',
          title: '旧会话',
          updatedAt: '2026-01-01T00:00:00.000Z',
          agentStrength: 'plain',
          messages: [
            {
              id: 'msg-1',
              role: 'user',
              content: '历史消息',
              timestamp: '2026-01-01T00:00:00.000Z',
            },
          ],
        },
      ]),
    );

    const messages = await repository.getMessages('local-legacy');
    expect(messages).toEqual([
      {
        id: 'msg-1',
        role: 'user',
        content: '历史消息',
        timestamp: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);
  });
});
