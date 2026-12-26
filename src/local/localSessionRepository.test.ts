import { MemoryLocalKeyValueStore } from '../storage/localKeyValueStore';

class DelayedLocalKeyValueStore extends MemoryLocalKeyValueStore {
  async set(key: string, value: string) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    await super.set(key, value);
  }
}

class FailAfterPersistLocalKeyValueStore extends MemoryLocalKeyValueStore {
  failNextSetAfterPersist = false;

  async set(key: string, value: string) {
    await super.set(key, value);
    if (this.failNextSetAfterPersist) {
      this.failNextSetAfterPersist = false;
      throw new Error('simulated write acknowledgement failure');
    }
  }
}

class FailCascadeAndRestoreLocalKeyValueStore extends MemoryLocalKeyValueStore {
  failuresRemaining = 0;

  async set(key: string, value: string) {
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1;
      throw new Error('simulated persistent storage failure');
    }
    await super.set(key, value);
  }
}
import { LocalSessionRepository } from './localSessionRepository';

describe('LocalSessionRepository', () => {
  it('stores provider ownership and appends canonical chat messages', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const session = await repository.create('provider-a', 'Local chat');

    await repository.appendMessages(session.id, [
      { id: 'user-1', role: 'user', content: 'hello', timestamp: new Date('2026-09-05T00:00:00Z') },
      { id: 'assistant-1', role: 'assistant', content: 'hi', timestamp: new Date('2026-09-05T00:00:01Z') },
    ]);

    await expect(repository.getProviderId(session.id)).resolves.toBe('provider-a');
    await expect(repository.getMessages(session.id)).resolves.toMatchObject([
      { id: 'user-1', role: 'user', content: 'hello' },
      { id: 'assistant-1', role: 'assistant', content: 'hi' },
    ]);
  });

  it('persists private result visibility without losing its no-reupload marker', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const session = await repository.create('provider-a', 'Private mail');
    await repository.appendMessages(session.id, [
      {
        id: 'private-answer',
        role: 'assistant',
        content: 'PRIVATE MAIL DETAILS for local display only',
        timestamp: new Date('2026-11-22T00:00:00Z'),
        metadata: { localSensitiveData: true },
      },
      {
        id: 'normal-answer',
        role: 'assistant',
        content: 'ordinary',
        timestamp: new Date('2026-11-22T00:00:01Z'),
      },
    ]);
    const messages = await repository.getMessages(session.id);
    expect(messages[0]).toMatchObject({
      content: 'PRIVATE MAIL DETAILS for local display only',
      metadata: { localSensitiveData: true },
    });
    expect(messages[1].metadata).toBeUndefined();
  });

  it('keeps legacy mail-private records protected after the marker migration', async () => {
    const store = new MemoryLocalKeyValueStore();
    await store.set('mira.local-provider.sessions.v1', JSON.stringify([{
      id: 'legacy-session',
      providerId: 'provider-a',
      title: 'Legacy private mail',
      updatedAt: '2026-11-22T00:00:00.000Z',
      messages: [{
        id: 'legacy-answer',
        role: 'assistant',
        content: 'LEGACY PRIVATE MAIL',
        timestamp: '2026-11-22T00:00:00.000Z',
        mailPrivate: true,
      }],
    }]));
    const repository = new LocalSessionRepository(store);
    const messages = await repository.getMessages('legacy-session');
    expect(messages[0].metadata).toEqual({ localSensitiveData: true });
  });

  it('filters sessions by provider and rejects unknown sessions', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    await repository.create('provider-a', 'A');
    await repository.create('provider-b', 'B');

    await expect(repository.list('provider-a')).resolves.toHaveLength(1);
    await expect(repository.getMessages('missing')).rejects.toThrow('not found');
  });

  it('deletes only the requested local session', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const first = await repository.create('provider-a', 'A1');
    const second = await repository.create('provider-a', 'A2');
    const otherProvider = await repository.create('provider-b', 'B1');

    await repository.delete(first.id);

    await expect(repository.get(first.id)).rejects.toThrow('not found');
    await expect(repository.list('provider-a')).resolves.toMatchObject([
      { id: second.id, title: 'A2' },
    ]);
    await expect(repository.list('provider-b')).resolves.toMatchObject([
      { id: otherProvider.id, title: 'B1' },
    ]);
  });

  it('deletes only sessions owned by the requested provider and returns their ids', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const first = await repository.create('provider-a', 'A1');
    const second = await repository.create('provider-a', 'A2');
    const otherProvider = await repository.create('provider-b', 'B1');

    await expect(repository.deleteByProvider('provider-a')).resolves.toEqual([
      second.id,
      first.id,
    ]);

    await expect(repository.list('provider-a')).resolves.toEqual([]);
    await expect(repository.list('provider-b')).resolves.toMatchObject([
      { id: otherProvider.id, title: 'B1' },
    ]);
  });

  it('rejects a cascade when the frozen Provider session ids changed', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const first = await repository.create('provider-a', 'A1');
    const second = await repository.create('provider-a', 'A2');

    await expect(
      repository.deleteByProvider('provider-a', [first.id, 'local-stale']),
    ).rejects.toMatchObject({
      actualSessionIds: [second.id, first.id],
    });

    await expect(repository.list('provider-a')).resolves.toHaveLength(2);
  });

  it('restores the full canonical session snapshot when cascade persistence fails after writing', async () => {
    const storage = new FailAfterPersistLocalKeyValueStore();
    const repository = new LocalSessionRepository(storage);
    const first = await repository.create('provider-a', 'A1');
    const second = await repository.create('provider-b', 'B1');

    storage.failNextSetAfterPersist = true;

    await expect(
      repository.deleteByProvider('provider-a', [first.id]),
    ).rejects.toThrow('simulated write acknowledgement failure');

    await expect(repository.list()).resolves.toMatchObject([
      { id: second.id, title: 'B1' },
      { id: first.id, title: 'A1' },
    ]);
  });

  it('completes cascade rollback before a queued single-session delete runs', async () => {
    const storage = new FailAfterPersistLocalKeyValueStore();
    const repository = new LocalSessionRepository(storage);
    const cascadeSession = await repository.create('provider-a', 'Cascade');
    const queuedDeleteSession = await repository.create('provider-b', 'Delete later');

    storage.failNextSetAfterPersist = true;

    const cascade = repository.deleteByProvider(
      'provider-a',
      [cascadeSession.id],
    );
    const queuedDelete = repository.delete(queuedDeleteSession.id);

    await expect(cascade).rejects.toThrow(
      'simulated write acknowledgement failure',
    );
    await expect(queuedDelete).resolves.toBeUndefined();

    await expect(repository.get(cascadeSession.id)).resolves.toBeDefined();
    await expect(repository.get(queuedDeleteSession.id)).rejects.toThrow(
      'not found',
    );
  });

  it('surfaces incomplete canonical-session rollback when the snapshot cannot be restored', async () => {
    const storage = new FailCascadeAndRestoreLocalKeyValueStore();
    const repository = new LocalSessionRepository(storage);
    const first = await repository.create('provider-a', 'A1');

    storage.failuresRemaining = 2;

    await expect(
      repository.deleteByProvider('provider-a', [first.id]),
    ).rejects.toMatchObject({
      name: 'LocalProviderSessionRollbackIncompleteError',
      originalError: expect.any(Error),
    });
  });

  it('treats provider cascade deletion with no owned sessions as a no-op', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const otherProvider = await repository.create('provider-b', 'B1');

    await expect(repository.deleteByProvider('provider-a')).resolves.toEqual([]);
    await expect(repository.list()).resolves.toMatchObject([
      { id: otherProvider.id, title: 'B1' },
    ]);
  });

  it('rejects deleting an unknown session without changing stored sessions', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const session = await repository.create('provider-a', 'Keep me');

    await expect(repository.delete('missing')).rejects.toThrow('not found');
    await expect(repository.list()).resolves.toMatchObject([
      { id: session.id, title: 'Keep me' },
    ]);
  });

  it('serializes delete with concurrent create so neither update is lost', async () => {
    const repository = new LocalSessionRepository(new DelayedLocalKeyValueStore());
    const obsolete = await repository.create('provider-a', 'Delete me');

    const [, created] = await Promise.all([
      repository.delete(obsolete.id),
      repository.create('provider-a', 'Keep me'),
    ]);

    await expect(repository.get(obsolete.id)).rejects.toThrow('not found');
    await expect(repository.list('provider-a')).resolves.toMatchObject([
      { id: created.id, title: 'Keep me' },
    ]);
  });

  it('does not append the same message id twice during a retry', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const session = await repository.create('provider-a', 'Retryable');
    const message = {
      id: 'retry-user-1',
      role: 'user' as const,
      content: 'hello',
      timestamp: new Date('2026-09-05T00:00:00Z'),
    };

    await repository.appendMessages(session.id, [message]);
    await repository.appendMessages(session.id, [message]);

    await expect(repository.getMessages(session.id)).resolves.toEqual([message]);
  });

  it('renames only the requested session', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const session = await repository.create('provider-a');
    const other = await repository.create('provider-a', 'Other');

    await repository.rename(session.id, 'Renamed title');

    await expect(repository.get(session.id)).resolves.toMatchObject({ title: 'Renamed title' });
    await expect(repository.get(other.id)).resolves.toMatchObject({ title: 'Other' });
  });

  it('rejects renaming an unknown session', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());

    await expect(repository.rename('missing', 'Nope')).rejects.toThrow('not found');
  });

  it('rebinds provider ownership without touching history, identity, or Agent mode', async () => {
    const storage = new MemoryLocalKeyValueStore();
    const repository = new LocalSessionRepository(storage);
    const session = await repository.create('provider-a', 'Keep my history');
    const other = await repository.create('provider-a', 'Other thread');
    const message = {
      id: 'user-1',
      role: 'user' as const,
      content: 'hello',
      timestamp: new Date('2026-09-05T00:00:00Z'),
    };
    await repository.appendMessages(session.id, [message]);
    await repository.setAgentStrengthOverride(session.id, 'deep');
    const before = await repository.get(session.id);

    await repository.setProviderId(session.id, 'provider-b');

    await expect(repository.getProviderId(session.id)).resolves.toBe('provider-b');
    await expect(repository.get(session.id)).resolves.toEqual(before);
    await expect(repository.getMessages(session.id)).resolves.toEqual([message]);
    await expect(repository.getAgentStrengthOverride(session.id)).resolves.toBe('deep');
    await expect(repository.getProviderId(other.id)).resolves.toBe('provider-a');
    await expect(repository.list('provider-a')).resolves.toMatchObject([
      { id: other.id, title: 'Other thread' },
    ]);
    await expect(repository.list('provider-b')).resolves.toMatchObject([
      { id: session.id, title: 'Keep my history' },
    ]);

    const restarted = new LocalSessionRepository(storage);
    await expect(restarted.getProviderId(session.id)).resolves.toBe('provider-b');
    await expect(restarted.getMessages(session.id)).resolves.toEqual([message]);
  });

  it('preserves a concurrent Agent-mode write when selection rebinds provider ownership', async () => {
    const repository = new LocalSessionRepository(
      new DelayedLocalKeyValueStore(),
    );
    const session = await repository.create('provider-a', 'Concurrent');

    await Promise.all([
      repository.setAgentStrengthOverride(session.id, 'deep'),
      repository.setProviderId(session.id, 'provider-b'),
    ]);

    await expect(repository.getProviderId(session.id)).resolves.toBe('provider-b');
    await expect(repository.getAgentStrengthOverride(session.id)).resolves.toBe('deep');
  });

  it('rejects rebinding an unknown session', async () => {
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());

    await expect(
      repository.setProviderId('missing', 'provider-b'),
    ).rejects.toThrow('not found');
  });

  it('persists thread strength overrides and inheritance across reloads', async () => {
    const storage = new MemoryLocalKeyValueStore();
    const repository = new LocalSessionRepository(storage);
    const first = await repository.create('provider-a', 'First');
    const second = await repository.create('provider-a', 'Second');

    await repository.setAgentStrengthOverride(first.id, 'deep');
    await expect(repository.getAgentStrengthOverride(first.id)).resolves.toBe('deep');
    await expect(repository.getAgentStrengthOverride(second.id)).resolves.toBeNull();

    const reloaded = new LocalSessionRepository(storage);
    await expect(reloaded.getAgentStrengthOverride(first.id)).resolves.toBe('deep');
    await expect(reloaded.getAgentStrengthOverride(second.id)).resolves.toBeNull();
    await expect(reloaded.list('provider-a')).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: first.id,
        agentStrengthOverride: 'deep',
        agentEnabled: true,
      }),
      expect.objectContaining({
        id: second.id,
        agentStrengthOverride: null,
        agentEnabled: true,
      }),
    ]));

    await reloaded.resetAgentStrength(first.id);
    await expect(reloaded.getAgentStrengthOverride(first.id)).resolves.toBeNull();
  });

  it('migrates legacy explicit Agent booleans without keeping a second switch', async () => {
    const storage = new MemoryLocalKeyValueStore();
    await storage.set('mira.local-provider.sessions.v1', JSON.stringify([
      {
        id: 'legacy-plain', providerId: 'provider-a', title: 'Plain',
        updatedAt: '2026-11-24T00:00:00.000Z', agentEnabled: false, messages: [],
      },
      {
        id: 'legacy-agent', providerId: 'provider-a', title: 'Agent',
        updatedAt: '2026-11-24T00:00:01.000Z', agentEnabled: true,
        futureModelId: 'model-from-a-parallel-card', messages: [],
      },
      {
        id: 'unknown-strength', providerId: 'provider-a', title: 'Unknown',
        updatedAt: '2026-11-24T00:00:02.000Z', agentStrength: 'unlimited',
        messages: [],
      },
    ]));
    const repository = new LocalSessionRepository(storage);

    await expect(repository.getAgentStrengthOverride('legacy-plain')).resolves.toBe('plain');
    await expect(repository.getAgentStrengthOverride('legacy-agent')).resolves.toBeNull();
    // Unknown persisted strengths fail closed instead of granting tools.
    await expect(repository.getAgentStrengthOverride('unknown-strength')).resolves.toBe('plain');

    await repository.setAgentStrengthOverride('legacy-agent', 'light');
    const stored = JSON.parse(
      (await storage.get('mira.local-provider.sessions.v1')) ?? '[]',
    ) as Array<Record<string, unknown>>;
    expect(stored.find((item) => item.id === 'legacy-agent')).toMatchObject({
      agentStrength: 'light',
      // Fields owned by a parallel session-settings card survive the write.
      futureModelId: 'model-from-a-parallel-card',
    });
    expect(stored.find((item) => item.id === 'legacy-agent')).not.toHaveProperty('agentEnabled');
  });

  it('updates only the requested thread strength when writes race', async () => {
    const repository = new LocalSessionRepository(new DelayedLocalKeyValueStore());
    const first = await repository.create('provider-a', 'First');
    const second = await repository.create('provider-a', 'Second');

    await Promise.all([
      repository.setAgentStrengthOverride(first.id, 'enhanced'),
      repository.setAgentStrengthOverride(second.id, 'light'),
      repository.rename(second.id, 'Second renamed'),
    ]);

    await expect(repository.getAgentStrengthOverride(first.id)).resolves.toBe('enhanced');
    await expect(repository.getAgentStrengthOverride(second.id)).resolves.toBe('light');
    await expect(repository.get(second.id)).resolves.toMatchObject({
      title: 'Second renamed',
      agentStrengthOverride: 'light',
    });
  });
});

describe('LocalSessionRepository turn ownership', () => {
  const user = { id: 'A', role: 'user' as const, content: 'first', timestamp: new Date(1) };

  it('keeps legacy history neutral and an abandoned attempt unknown, never running', async () => {
    const store = new MemoryLocalKeyValueStore();
    const repo = new LocalSessionRepository(store);
    const session = await repo.create('p');
    await repo.appendMessages(session.id, [user]);
    expect((await repo.getMessages(session.id))[0].localTurn).toBeUndefined();
    await repo.beginTurn(session.id, user, 'attempt-1');
    const [restored] = await new LocalSessionRepository(store).getMessages(session.id);
    expect(restored.localTurn).toEqual({ attemptId: 'attempt-1', outcome: 'unknown' });
  });

  it('rejects a stale finish and inserts an older retry next to its own user', async () => {
    const repo = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const session = await repo.create('p');
    await repo.beginTurn(session.id, user, 'a1');
    await repo.beginTurn(session.id, { ...user, id: 'B', content: 'second' }, 'b1');
    await repo.finishTurn(session.id, 'B', { attemptId: 'b1', outcome: 'completed' }, 'reply B');
    await repo.beginTurn(session.id, user, 'a2');
    expect(await repo.finishTurn(session.id, 'A', { attemptId: 'a1', outcome: 'completed' }, 'stale')).toBe(false);
    expect(await repo.finishTurn(session.id, 'A', { attemptId: 'a2', outcome: 'truncated' }, 'partial')).toBe(true);
    expect(await repo.finishTurn(session.id, 'A', { attemptId: 'a2', outcome: 'completed' }, 'late')).toBe(false);
    const messages = await repo.getMessages(session.id);
    expect(messages.map(m => m.id)).toEqual(['A', 'a2', 'B', 'b1']);
    expect(messages[0].localTurn?.outcome).toBe('truncated');
    expect(messages[1].localIncomplete).toBe(true);
    expect(messages[2].localTurn?.outcome).toBe('completed');
    expect(messages[3].localReplyTo).toBe('B');
    await repo.delete(session.id);
    expect(await repo.finishTurn(session.id, 'B', { attemptId: 'b1', outcome: 'completed' }, 'late')).toBe(false);
    expect(await repo.list()).toEqual([]);
  });
});
