import { MemoryLocalKeyValueStore } from '../storage/localKeyValueStore';
import { LocalSessionRepository } from '../local/localSessionRepository';
import { LocalProviderExecutionController } from './localProviderExecution';
import type { LocalProviderExecutor } from './localProviderExecution';
import { executeLocalConversationTurn } from './localConversationExecution';
import type { LocalMemoryService } from '../memory';
import type { RuntimeEvent } from './conversationRuntime';
import type { LocalProviderConfig } from '../provider/providerConfigStore';

const config: LocalProviderConfig = {
  id: 'provider-a',
  name: 'Synthetic Provider',
  baseUrl: 'https://provider.example.test/v1',
  model: 'synthetic-model',
  protocol: 'openai-chat-completions',
};

const executorWith = (events: readonly RuntimeEvent[]): LocalProviderExecutor => ({
  client: { cancelActiveRun: jest.fn() } as unknown as LocalProviderExecutor['client'],
  streamMessages: async () => (async function* () {
    yield* events;
  })(),
});

const memoryStub = () => {
  const commitTurn = jest.fn(async () => undefined);
  const isProcessed = jest.fn(async () => false);
  return {
    commitTurn,
    isProcessed,
    service: { commitTurn, isProcessed } as unknown as LocalMemoryService,
  };
};

const collect = async (stream: AsyncIterable<RuntimeEvent>): Promise<RuntimeEvent[]> => {
  const events: RuntimeEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
};

const runTurn = async (
  events: readonly RuntimeEvent[],
  memory: ReturnType<typeof memoryStub>,
) => {
  const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
  const session = await repository.create('provider-a', 'New local conversation');
  const providerExecution = new LocalProviderExecutionController();
  const stream = await executeLocalConversationTurn({
    session,
    input: 'summarize the private result',
  }, {
    repository,
    executor: executorWith(events),
    providerExecution,
    agentRun: null,
    resolveAgentStrength: async () => 'plain',
    assembleRequest: async () => ({
      messages: [{ role: 'user', content: 'summarize the private result' }],
      personalizationContext: null,
      memoryContext: null,
    }),
    memoryService: memory.service,
    config,
  });
  await collect(stream);
  return repository.getMessages(session.id);
};

describe('local conversation data-disclosure protection', () => {
  it('marks a reply derived from a trusted private result and skips Memory', async () => {
    const memory = memoryStub();
    const messages = await runTurn([
      {
        type: 'tool-result',
        callId: 'call-1',
        name: 'synthetic_lookup',
        content: 'private fixture',
        dataDisclosure: {
          serviceId: 'service-a',
          toolName: 'lookup',
          kind: 'synthetic',
        },
      },
      { type: 'text-delta', delta: 'The private answer.' },
      { type: 'finish', reason: 'stop' },
    ], memory);

    expect(messages.at(-1)).toMatchObject({
      role: 'assistant',
      content: 'The private answer.',
      metadata: { localSensitiveData: true },
    });
    expect(memory.commitTurn).not.toHaveBeenCalled();
    expect(memory.isProcessed).not.toHaveBeenCalled();
  });

  it('keeps ordinary completed turns eligible for Memory', async () => {
    const memory = memoryStub();
    const messages = await runTurn([
      { type: 'text-delta', delta: 'An ordinary answer.' },
      { type: 'finish', reason: 'stop' },
    ], memory);

    expect(messages.at(-1)?.metadata).toBeUndefined();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(memory.commitTurn).toHaveBeenCalledTimes(1);
  });
});

describe('Local turn facts (#497)', () => {
  it.each([
    ['completed', { type: 'finish', reason: 'stop' }],
    ['truncated', { type: 'finish', reason: 'length' }],
    ['truncated', { type: 'finish', reason: 'content_filter' }],
    ['unknown', { type: 'finish', reason: null }],
    ['cancelled', { type: 'run-paused', reason: 'cancelled' }],
    ['app-suspended', { type: 'run-paused', reason: 'app-suspended' }],
    ['timeout', { type: 'run-paused', reason: 'timeout' }],
    ['approval-rejected', { type: 'run-paused', reason: 'approval-rejected' }],
    ['failed', { type: 'error', message: 'DO_NOT_STORE' }],
  ] as const)('keeps %s separate from success after reload', async (outcome, terminal) => {
    const memory = memoryStub();
    const [user, reply] = await runTurn([
      { type: 'text-delta', delta: 'synthetic' },
      terminal,
    ], memory);
    expect(user.localTurn).toEqual({ attemptId: reply.id, outcome });
    expect(reply.localReplyTo).toBe(user.id);
    expect(Boolean(reply.localIncomplete)).toBe(outcome !== 'completed');
    expect(JSON.stringify(user)).not.toContain('DO_NOT_STORE');
    expect(memory.isProcessed).toHaveBeenCalledTimes(outcome === 'completed' ? 1 : 0);
  });

  it('preserves partial private output but never consolidates it or saves the raw failure', async () => {
    const store = new MemoryLocalKeyValueStore();
    const repository = new LocalSessionRepository(store);
    const session = await repository.create(config.id, 'test');
    const memory = memoryStub();
    const stream = await executeLocalConversationTurn(
      { session, input: 'A', messageId: 'a' },
      {
        repository, providerExecution: new LocalProviderExecutionController(),
        agentRun: null, resolveAgentStrength: async () => 'plain',
        assembleRequest: async () => ({ messages: [], personalizationContext: null, memoryContext: null }),
        memoryService: memory.service, config,
        executor: {
          ...executorWith([]),
          streamMessages: async () => (async function* (): AsyncGenerator<RuntimeEvent> {
            yield { type: 'tool-result', callId: 'c', name: 'lookup', content: 'DO_NOT_STORE',
              dataDisclosure: { serviceId: 's', toolName: 'lookup', kind: 'private' } };
            yield { type: 'text-delta', delta: 'partial' };
            throw new Error('DO_NOT_STORE');
          })(),
        },
      },
    );
    await expect(collect(stream)).rejects.toThrow('DO_NOT_STORE');
    const messages = await new LocalSessionRepository(store).getMessages(session.id);
    expect(messages[0].localTurn?.outcome).toBe('interrupted');
    expect(messages[1]).toMatchObject({
      localReplyTo: 'a', localIncomplete: true, content: 'partial',
      metadata: { localSensitiveData: true },
    });
    expect(await store.get('mira.local-provider.sessions.v1')).not.toContain('DO_NOT_STORE');
    expect(memory.isProcessed).not.toHaveBeenCalled();
  });
});
