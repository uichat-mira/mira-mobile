import * as attachmentStore from './localAttachmentStore';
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
    const { repository } = repositoryWithStore();
    const session = await repository.create('provider-1');
    await repository.appendMessages(session.id, [
      { id: 'msg-1', role: 'user', content: '纯文本', timestamp: new Date() },
    ]);

    const messages = await repository.getMessages(session.id);
    expect(messages[0]).not.toHaveProperty('parts');
  });

  test('drops unknown or malformed stored parts instead of replaying them', async () => {
    const { repository } = repositoryWithStore();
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

describe('local retry data lifetime', () => {
  const file = { id: 'document', kind: 'file' as const, name: 'fixture.txt', mimeType: 'text/plain', size: 7, text: 'private' };
  const message: ChatMessage = {
    id: 'user', role: 'user', content: '', timestamp: new Date(1),
    localRequest: {
      providerId: 'p', model: 'fixture', endpoint: 'https://fixture.example/v1/responses',
      attachments: [file],
    },
  };

  it('keeps document names, never file contents or inline images in session JSON', async () => {
    const { store, repository } = repositoryWithStore();
    const session = await repository.create('p');
    await repository.beginTurn(session.id, message, 'first', [file]);
    await repository.finishTurn(session.id, 'user', { attemptId: 'first', outcome: 'failed' }, '');
    await repository.appendMessages(session.id, [{
      ...message, id: 'legacy', parts: [
        { type: 'image', image: 'data:image/png;base64,AAAA' },
        { type: 'file', filename: 'fixture.txt', mimeType: 'text/plain', data: file.text },
      ],
    }]);
    const raw = await store.get('mira.local-provider.sessions.v1');
    expect(raw?.includes('fixture.txt')).toBe(true);
    expect(raw?.includes('base64')).toBe(false);
    expect(raw?.includes(file.text)).toBe(false);
    const fresh = new LocalSessionRepository(store);
    expect((await fresh.getMessages(session.id))[0].parts?.[0]).toMatchObject({ type: 'file', filename: 'fixture.txt', data: '' });
    expect(fresh.getRetryFiles(session.id, message.id)).toHaveLength(0);
    expect(repository.getRetryFiles(session.id, message.id).length).toBe(1);
    await repository.beginTurn(session.id, message, 'second', [file]);
    await repository.finishTurn(session.id, 'user', { attemptId: 'second', outcome: 'completed' }, 'ok');
    expect(repository.getRetryFiles(session.id, message.id).length).toBe(0);
  });

  it.each(['session', 'provider', 'all'])('releases only committed files on %s deletion', async removal => {
    const { store, repository } = repositoryWithStore();
    const session = await repository.create('p');
    const other = await repository.create('q');
    const cleanup = jest.spyOn(attachmentStore, 'deleteSessionAttachments').mockResolvedValue(undefined);
    try {
      await repository.beginTurn(session.id, message, 'first', [file]);
      if (removal === 'provider') {
        jest.spyOn(store, 'set').mockRejectedValueOnce(new Error('failed write'));
        await expect(repository.deleteByProvider('p')).rejects.toThrow('failed write');
        expect(cleanup).not.toHaveBeenCalled();
        expect(repository.getRetryFiles(session.id, message.id).length).toBe(1);
        await repository.deleteByProvider('p');
      } else if (removal === 'session') {
        await repository.delete(session.id);
      } else {
        await repository.clear();
      }
      expect(repository.getRetryFiles(session.id, message.id).length).toBe(0);
      expect(cleanup).toHaveBeenCalledWith(session.id);
      if (removal === 'all') expect(cleanup).toHaveBeenCalledWith(other.id);
      else expect(cleanup).not.toHaveBeenCalledWith(other.id);
    } finally {
      cleanup.mockRestore();
    }
  });
});
