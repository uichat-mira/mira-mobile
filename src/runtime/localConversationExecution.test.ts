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
