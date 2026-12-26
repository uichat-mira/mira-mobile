// General settings are a native IO boundary in unit tests.
jest.mock('../settings/generalSettings', () => ({
  loadGeneralSettings: jest.fn(async () => ({
    agentExecutionStrength: 'standard',
  })),
}));

import { RemoteHostError } from '../api/remoteHttp';
import { MemoryLocalKeyValueStore } from '../storage/localKeyValueStore';
import {
  LocalProviderSessionRollbackIncompleteError,
  LocalSessionRepository,
} from '../local/localSessionRepository';
import { ProviderConfigStore, type LocalProviderConfig } from '../provider/providerConfigStore';
import type { OpenAiStandardClient } from '../provider/openAiStandardClient';
import { MemoryProviderCredentialStore } from '../security/providerCredentialStore';
import {
  ToolApprovalRequiredError,
  type ToolApprovalRequest,
} from '../tools/toolGatewayClient';
import {
  DEFAULT_PERSONALIZATION_SETTINGS,
  type PersonalizationSettings,
} from '../settings/personalizationSettings';
import {
  LocalProviderConfigReviewRequiredError,
  LocalProviderRuntime,
  type LocalProviderRuntimeOptions,
} from './localProviderRuntime';

const config: LocalProviderConfig = {
  id: 'provider-a',
  name: 'Provider A',
  baseUrl: 'https://provider.example.com',
  model: 'model-a',
  protocol: 'openai-chat-completions',
};

const storedConfig = (value: LocalProviderConfig): LocalProviderConfig => ({
  ...value,
});

const createSendReadyRuntime = async () => {
  const configStore = new ProviderConfigStore(new MemoryLocalKeyValueStore());
  await configStore.save([config]);
  const credentialStore = new MemoryProviderCredentialStore();
  await credentialStore.save(config.id, 'sk-test');
  const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
  const runtime = new LocalProviderRuntime({
    configStore,
    credentialStore,
    sessionRepository: repository,
    loadGlobalAgentStrength: async () => 'plain',
    clientFactory: () => ({
      cancelActiveRun: jest.fn(),
      streamMessages: jest.fn(async () => (async function* () {})()),
    } as unknown as OpenAiStandardClient),
  });
  return { runtime, repository };
};

const createConfiguredRuntime = async (options: {
  providerConfig?: LocalProviderConfig;
  configStore?: ProviderConfigStore;
  clientFactory?: LocalProviderRuntimeOptions['clientFactory'];
  toolGateway?: LocalProviderRuntimeOptions['toolGateway'];
  loadGlobalAgentStrength?: LocalProviderRuntimeOptions['loadGlobalAgentStrength'];
}) => {
  const providerConfig = options.providerConfig ?? config;
  const configStore =
    options.configStore ??
    new ProviderConfigStore(new MemoryLocalKeyValueStore());
  if (!options.configStore) {
    await configStore.save([providerConfig]);
  }
  const credentialStore = new MemoryProviderCredentialStore();
  await credentialStore.save(providerConfig.id, 'sk-test');
  const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
  const runtime = new LocalProviderRuntime({
    configStore,
    credentialStore,
    sessionRepository: repository,
    ...(options.clientFactory ? { clientFactory: options.clientFactory } : {}),
    ...(options.toolGateway ? { toolGateway: options.toolGateway } : {}),
    loadGlobalAgentStrength:
      options.loadGlobalAgentStrength ?? (async () => 'plain'),
  });
  return { runtime, repository, configStore, credentialStore };
};

const enableStandardAgent = (runtime: LocalProviderRuntime, sessionId: string) =>
  runtime.setAgentStrength(sessionId, 'standard');

describe('LocalProviderRuntime', () => {
  it('persists a thread strength override separately from inheritance', async () => {
    const configStore = new ProviderConfigStore(new MemoryLocalKeyValueStore());
    await configStore.save([config]);
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const runtime = new LocalProviderRuntime({
      configStore,
      credentialStore: new MemoryProviderCredentialStore(),
      sessionRepository: repository,
      loadGlobalAgentStrength: async () => 'light',
      toolGateway: {
        listTools: async () => [],
        callTool: async () => ({ content: 'unused' }),
      },
    });
    const session = await runtime.createSession('Agent session', 'provider-a');

    await expect(runtime.getAgentStrengthOverride(session.id)).resolves.toBeNull();
    await expect(runtime.getEffectiveAgentStrength(session.id)).resolves.toBe('light');

    await runtime.setAgentStrength(session.id, 'deep');
    await expect(runtime.getAgentStrengthOverride(session.id)).resolves.toBe('deep');
    await expect(runtime.getEffectiveAgentStrength(session.id)).resolves.toBe('deep');

    await runtime.resetAgentStrength(session.id);
    await expect(runtime.getAgentStrengthOverride(session.id)).resolves.toBeNull();
    await expect(runtime.getEffectiveAgentStrength(session.id)).resolves.toBe('light');
    await expect(runtime.listSessions()).resolves.toEqual([
      expect.objectContaining({
        id: session.id,
        agentEnabled: true,
        agentStrengthOverride: null,
      }),
    ]);
  });

  it('cancels the previous Provider client before replacing a local Agent run', async () => {
    const configStore = new ProviderConfigStore(new MemoryLocalKeyValueStore());
    await configStore.save([config]);
    const credentialStore = new MemoryProviderCredentialStore();
    await credentialStore.save(config.id, 'sk-test');
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const makeClient = () => ({
      cancelActiveRun: jest.fn(),
      streamMessages: jest.fn(async () => (async function* () {
        yield { type: 'finish', reason: 'stop' as const };
      })()),
    });
    const firstClient = makeClient();
    const secondClient = makeClient();
    const clients = [firstClient, secondClient];
    const runtime = new LocalProviderRuntime({
      configStore,
      credentialStore,
      sessionRepository: repository,
      clientFactory: () => clients.shift() as never,
      toolGateway: {
        listTools: async () => [],
        callTool: async () => ({ content: 'unused' }),
      },
    });
    const firstSession = await runtime.createSession('First', config.id);
    const secondSession = await runtime.createSession('Second', config.id);
    await enableStandardAgent(runtime, firstSession.id);
    await enableStandardAgent(runtime, secondSession.id);

    const firstStream = await runtime.sendMessage(firstSession.id, 'first');
    const firstIterator = firstStream[Symbol.asyncIterator]();
    await expect(firstIterator.next()).resolves.toMatchObject({ done: false });

    const secondStream = await runtime.sendMessage(secondSession.id, 'second');
    const secondIterator = secondStream[Symbol.asyncIterator]();
    await expect(secondIterator.next()).resolves.toMatchObject({ done: false });

    expect(firstClient.cancelActiveRun).toHaveBeenCalledTimes(1);
    expect(secondClient.cancelActiveRun).not.toHaveBeenCalled();

    await firstIterator.return?.();
    await secondIterator.return?.();
  });

  it('derives the session title from the first non-empty user message', async () => {
    const { runtime } = await createSendReadyRuntime();
    const session = await runtime.createSession(undefined, config.id);

    await drain(await runtime.sendMessage(session.id, '   '));
    await expect(runtime.getSession(session.id)).resolves.toMatchObject({
      title: 'New local conversation',
    });

    await drain(await runtime.sendMessage(session.id, '  帮我写一个\n快速排序算法，并解释复杂度  '));

    await expect(runtime.getSession(session.id)).resolves.toMatchObject({
      title: '帮我写一个 快速排序算法，并解释复杂度',
    });
  });

  it('caps the derived session title at thirty characters', async () => {
    const { runtime } = await createSendReadyRuntime();
    const session = await runtime.createSession(undefined, config.id);

    await drain(await runtime.sendMessage(session.id, `${'a'.repeat(40)}\n${'b'.repeat(20)}`));

    await expect(runtime.getSession(session.id)).resolves.toMatchObject({
      title: `${'a'.repeat(30)}…`,
    });
  });

  it('keeps a custom session title when the first message arrives', async () => {
    const { runtime } = await createSendReadyRuntime();
    const session = await runtime.createSession('Custom title', config.id);

    await drain(await runtime.sendMessage(session.id, 'hello'));

    await expect(runtime.getSession(session.id)).resolves.toMatchObject({
      title: 'Custom title',
    });
  });

  it('creates a session for the selected provider', async () => {
    const configStore = new ProviderConfigStore(new MemoryLocalKeyValueStore());
    await configStore.save([config, { ...config, id: 'provider-b', name: 'Provider B' }]);
    const runtime = new LocalProviderRuntime({
      configStore,
      credentialStore: new MemoryProviderCredentialStore(),
      sessionRepository: new LocalSessionRepository(new MemoryLocalKeyValueStore()),
    });

    const session = await runtime.createSession('Selected', 'provider-b');

    await expect(runtime.listSessions()).resolves.toEqual([
      expect.objectContaining({ id: session.id, providerName: 'Provider B', providerModel: 'model-a' }),
    ]);
  });
});


describe('LocalProviderRuntime standard protocol routing', () => {
  it.each([
    'openai-chat-completions',
    'openai-responses',
  ] as const)('uses the selected %s protocol through the same canonical turn path', async (protocol) => {
    const selectedConfig: LocalProviderConfig = {
      ...config,
      id: `provider-${protocol}`,
      protocol,
    };
    const selectedProtocols: LocalProviderConfig['protocol'][] = [];
    const { runtime, repository } = await createConfiguredRuntime({
      providerConfig: selectedConfig,
      clientFactory: (providerConfig) => {
        selectedProtocols.push(providerConfig.protocol);
        return {
          cancelActiveRun: jest.fn(),
          streamMessages: jest.fn(async () =>
            (async function* () {
              yield { type: 'text-delta' as const, delta: 'reply' };
              yield { type: 'finish' as const, reason: 'stop' };
            })(),
          ),
        } as unknown as OpenAiStandardClient;
      },
    });
    const session = await runtime.createSession('Protocol', selectedConfig.id);

    await expect(
      drain(await runtime.sendMessage(session.id, 'hello')),
    ).resolves.toEqual([
      { type: 'text-delta', delta: 'reply' },
      { type: 'finish', reason: 'stop' },
    ]);

    expect(selectedProtocols).toEqual([protocol]);
    await expect(repository.getMessages(session.id)).resolves.toMatchObject([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'reply' },
    ]);
  });
});

describe('LocalProviderRuntime Pi Core Agent engine (default)', () => {
  it('keeps ConversationRuntime approval, tool gateway, and assistant persistence around the real Pi loop', async () => {
    const approval: ToolApprovalRequest = {
      invocationId: 'pi-inv-1',
      callId: 'pi-call-1',
      name: 'terminal_session',
      arguments: '{"command":"pwd"}',
      message: 'Run terminal command',
      scope: 'terminal',
    };
    const streamMessages = jest
      .fn()
      .mockImplementationOnce(async () =>
        (async function* () {
          yield {
            type: 'tool-call' as const,
            callId: 'pi-call-1',
            name: 'terminal_session',
            arguments: '{"command":"pwd"}',
          };
          yield { type: 'finish' as const, reason: 'tool_calls' };
        })(),
      )
      .mockImplementationOnce(async () =>
        (async function* () {
          yield { type: 'text-delta' as const, delta: 'pi-done' };
          yield { type: 'finish' as const, reason: 'stop' };
        })(),
      );
    const resolveApproval = jest.fn(async () => ({
      status: 'completed' as const,
      result: { content: '/workspace' },
    }));
    const callTool = jest.fn(async () => {
      throw new ToolApprovalRequiredError(approval);
    });
    const { runtime, repository } = await createConfiguredRuntime({
      clientFactory: () => ({
        cancelActiveRun: jest.fn(),
        streamMessages,
      } as unknown as OpenAiStandardClient),
      toolGateway: {
        listTools: async () => [{
          name: 'terminal_session',
          description: 'Run a terminal command',
          parameters: {
            type: 'object',
            properties: { command: { type: 'string' } },
          },
          requiresApproval: true,
        }],
        callTool,
        resolveApproval,
      },
    });
    const session = await runtime.createSession('Pi Agent', config.id);
    await enableStandardAgent(runtime, session.id);
    const events: unknown[] = [];

    for await (const event of await runtime.sendMessage(session.id, 'show cwd')) {
      events.push(event);
      if (event.type === 'approval-required') {
        runtime.resolveToolApproval(event.invocationId, 'approved');
      }
    }

    expect(streamMessages).toHaveBeenCalledTimes(2);
    expect(resolveApproval).toHaveBeenCalledWith(
      approval,
      'approved',
      expect.anything(),
    );
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'approval-required',
        invocationId: 'pi-inv-1',
      }),
      expect.objectContaining({
        type: 'tool-result',
        callId: 'pi-call-1',
        content: '/workspace',
      }),
      { type: 'text-delta', delta: 'pi-done' },
    ]));
    await expect(repository.getMessages(session.id)).resolves.toEqual([
      expect.objectContaining({ role: 'user', content: 'show cwd' }),
      expect.objectContaining({ role: 'assistant', content: 'pi-done' }),
    ]);
  });

  it('uses Pi Core as the sole Local Agent engine', async () => {
    const { runtime } = await createConfiguredRuntime({
      toolGateway: { listTools: async () => [], callTool: async () => ({ content: 'unused' }) },
      loadGlobalAgentStrength: async () => 'standard',
    });
    expect(runtime.supportsAgent).toBe(true);
  });
});

describe('LocalProviderRuntime Responses Agent client reuse', () => {  it('reuses one Responses client across model rounds in the same Agent turn', async () => {
    const responsesConfig: LocalProviderConfig = {
      ...config,
      protocol: 'openai-responses',
    };
    const streamMessages = jest
      .fn()
      .mockImplementationOnce(async () =>
        (async function* () {
          yield {
            type: 'tool-call' as const,
            callId: 'call-1',
            name: 'search',
            arguments: '{"q":"mira"}',
          };
          yield { type: 'finish' as const, reason: 'tool_calls' };
        })(),
      )
      .mockImplementationOnce(async () =>
        (async function* () {
          yield { type: 'text-delta' as const, delta: 'done' };
          yield { type: 'finish' as const, reason: 'stop' };
        })(),
      );
    const client = {
      cancelActiveRun: jest.fn(),
      streamMessages,
    } as unknown as OpenAiStandardClient;
    const clientFactory = jest.fn(() => client);
    const callTool = jest.fn(async () => ({ content: '{"result":"ok"}' }));
    const { runtime, repository } = await createConfiguredRuntime({
      providerConfig: responsesConfig,
      clientFactory,
      toolGateway: {
        listTools: async () => [{
          name: 'search',
          description: 'Search',
          parameters: { type: 'object' },
        }],
        callTool,
      },
    });
    const session = await runtime.createSession('Responses Agent', config.id);
    await enableStandardAgent(runtime, session.id);

    const events = await drain(await runtime.sendMessage(session.id, 'find'));

    expect(clientFactory).toHaveBeenCalledTimes(1);
    expect(streamMessages).toHaveBeenCalledTimes(2);
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual({ type: 'text-delta', delta: 'done' });
    await expect(repository.getMessages(session.id)).resolves.toEqual([
      expect.objectContaining({ role: 'user', content: 'find' }),
      expect.objectContaining({ role: 'assistant', content: 'done' }),
    ]);
  });
});

describe('LocalProviderRuntime rejected provider streams', () => {
  it('persists interrupted text only for display when a provider stream fails late', async () => {
    const { runtime, repository } = await createConfiguredRuntime({
      clientFactory: () => ({
        cancelActiveRun: jest.fn(),
        streamMessages: jest.fn(async () =>
          (async function* () {
            yield { type: 'text-delta' as const, delta: 'partial' };
            throw new RemoteHostError(
              'INVALID_PROVIDER_EVENT',
              'provider stream became invalid',
            );
          })(),
        ),
      } as unknown as OpenAiStandardClient),
    });
    const session = await runtime.createSession('Partial failure', config.id);
    const stream = await runtime.sendMessage(session.id, 'hello');
    const seen: unknown[] = [];

    await expect((async () => {
      for await (const event of stream) seen.push(event);
    })()).rejects.toMatchObject({ code: 'INVALID_PROVIDER_EVENT' });

    expect(seen).toEqual([{ type: 'text-delta', delta: 'partial' }]);
    const [user, reply] = await repository.getMessages(session.id);
    expect(user.localTurn).toEqual({ attemptId: reply.id, outcome: 'interrupted' });
    expect(reply).toMatchObject({ role: 'assistant', content: 'partial', localReplyTo: user.id, localIncomplete: true });
  });

  it('does not execute a pending Agent tool call when the provider stream fails before completion', async () => {
    const callTool = jest.fn(async () => ({ content: 'should-not-run' }));
    const { runtime, repository } = await createConfiguredRuntime({
      toolGateway: {
        listTools: async () => [{
          name: 'search',
          description: 'Search',
          parameters: { type: 'object' },
        }],
        callTool,
      },
      clientFactory: () => ({
        cancelActiveRun: jest.fn(),
        streamMessages: jest.fn(async () =>
          (async function* () {
            yield {
              type: 'tool-call' as const,
              callId: 'call-1',
              name: 'search',
              arguments: '{"q":"mira"}',
            };
            throw new RemoteHostError(
              'INVALID_PROVIDER_EVENT',
              'provider stream became invalid',
            );
          })(),
        ),
      } as unknown as OpenAiStandardClient),
    });
    const session = await runtime.createSession('Agent failure', config.id);
    await enableStandardAgent(runtime, session.id);
    const stream = await runtime.sendMessage(session.id, 'find');

    await expect(drain(stream)).rejects.toMatchObject({
      code: 'INVALID_PROVIDER_EVENT',
    });
    expect(callTool).not.toHaveBeenCalled();
    await expect(repository.getMessages(session.id)).resolves.toEqual([
      expect.objectContaining({ role: 'user', content: 'find' }),
    ]);
  });

  it('keeps a standard migrated legacy Provider usable while surfacing only a non-blocking behavior notice', async () => {
    const storage = new MemoryLocalKeyValueStore();
    await storage.set(
      'mira.local-provider.configs.v1',
      JSON.stringify([{
        id: config.id,
        name: config.name,
        baseUrl: config.baseUrl,
        model: config.model,
        protocol: 'chat-completions',
      }]),
    );
    const configStore = new ProviderConfigStore(storage);
    const [migrated] = await configStore.load();
    expect(migrated).toMatchObject({
      protocol: 'openai-chat-completions',
      legacyReasoningBehaviorChanged: true,
    });
    expect(migrated).not.toHaveProperty('requiresStandardProtocolReview');

    const credentialStore = new MemoryProviderCredentialStore();
    await credentialStore.save(config.id, 'sk-test');
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const runtime = new LocalProviderRuntime({
      configStore,
      credentialStore,
      sessionRepository: repository,
      clientFactory: () => ({
        cancelActiveRun: jest.fn(),
        streamMessages: jest.fn(async () =>
          (async function* () {
            yield { type: 'text-delta' as const, delta: 'reply' };
            yield { type: 'finish' as const, reason: 'stop' };
          })(),
        ),
      } as unknown as OpenAiStandardClient),
    });

    const session = await runtime.createSession('Migrated', config.id);
    await expect(drain(await runtime.sendMessage(session.id, 'hello'))).resolves.toEqual([
      { type: 'text-delta', delta: 'reply' },
      { type: 'finish', reason: 'stop' },
    ]);
  });
});

describe('LocalProviderRuntime provider review and client isolation', () => {
  it('uses a typed error for a migrated Provider that still requires standard-protocol review', async () => {
    const storage = new MemoryLocalKeyValueStore();
    await storage.set(
      'mira.local-provider.configs.v1',
      JSON.stringify([{
        id: config.id,
        name: config.name,
        baseUrl: 'https://provider.example.com/api/v1',
        model: config.model,
        protocol: 'chat-completions',
      }]),
    );
    const runtime = new LocalProviderRuntime({
      configStore: new ProviderConfigStore(storage),
      credentialStore: new MemoryProviderCredentialStore(),
      sessionRepository: new LocalSessionRepository(
        new MemoryLocalKeyValueStore(),
      ),
    });

    await expect(
      runtime.createSession('Blocked', config.id),
    ).rejects.toBeInstanceOf(LocalProviderConfigReviewRequiredError);
    await expect(
      runtime.createSession('Blocked', config.id),
    ).rejects.toMatchObject({
      code: 'LOCAL_PROVIDER_CONFIG_REVIEW_REQUIRED',
    });
  });

  it('creates a distinct Provider client for overlapping sends on the same session', async () => {
    const configStore = new ProviderConfigStore(new MemoryLocalKeyValueStore());
    await configStore.save([{
      ...config,
      protocol: 'openai-responses',
    }]);
    const credentialStore = new MemoryProviderCredentialStore();
    await credentialStore.save(config.id, 'sk-test');
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());

    let markFirstStarted: (() => void) | undefined;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstClient = {
      cancelActiveRun: jest.fn(),
      streamMessages: jest.fn(async () => {
        markFirstStarted?.();
        return (async function* () {
          await firstGate;
          yield { type: 'finish' as const, reason: 'stop' };
        })();
      }),
    } as unknown as OpenAiStandardClient;
    const secondClient = {
      cancelActiveRun: jest.fn(),
      streamMessages: jest.fn(async () =>
        (async function* () {
          yield { type: 'finish' as const, reason: 'stop' };
        })(),
      ),
    } as unknown as OpenAiStandardClient;
    const clientFactory = jest
      .fn()
      .mockReturnValueOnce(firstClient)
      .mockReturnValueOnce(secondClient);
    const runtime = new LocalProviderRuntime({
      configStore,
      credentialStore,
      sessionRepository: repository,
      clientFactory,
    });
    const session = await runtime.createSession('Overlap', config.id);

    const firstDrain = drain(
      await runtime.sendMessage(session.id, 'first'),
    );
    await firstStarted;

    await expect(
      drain(await runtime.sendMessage(session.id, 'second')),
    ).resolves.toContainEqual({ type: 'finish', reason: 'stop' });

    expect(clientFactory).toHaveBeenCalledTimes(2);
    expect(firstClient).not.toBe(secondClient);

    releaseFirst?.();
    await expect(firstDrain).resolves.toContainEqual({
      type: 'finish',
      reason: 'stop',
    });
  });
});

describe('LocalProviderRuntime send preflight', () => {
  it('rejects a missing API key before returning a stream', async () => {
    const configStore = new ProviderConfigStore(new MemoryLocalKeyValueStore());
    await configStore.save([config]);
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const runtime = new LocalProviderRuntime({
      configStore,
      credentialStore: new MemoryProviderCredentialStore(),
      sessionRepository: repository,
    });
    const session = await runtime.createSession('Missing key', config.id);

    await expect(runtime.sendMessage(session.id, 'hello')).rejects.toThrow(
      'Local Provider API key is not configured',
    );
    await expect(repository.getMessages(session.id)).resolves.toEqual([]);
  });

  it('rejects a missing Provider before returning a stream', async () => {
    const configStore = new ProviderConfigStore(new MemoryLocalKeyValueStore());
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const credentialStore = new MemoryProviderCredentialStore();
    await credentialStore.save(config.id, 'key-a');
    const session = await repository.create(config.id, 'Missing provider');
    const runtime = new LocalProviderRuntime({
      configStore,
      credentialStore,
      sessionRepository: repository,
    });

    await expect(runtime.sendMessage(session.id, 'hello')).rejects.toMatchObject({
      code: 'LOCAL_PROVIDER_SEND_UNAVAILABLE',
      reason: 'provider-missing',
    });
    await expect(repository.getMessages(session.id)).resolves.toEqual([]);
  });
});

describe('LocalProviderRuntime Provider deletion', () => {
  const otherConfig: LocalProviderConfig = {
    ...config,
    id: 'provider-b',
    name: 'Provider B',
    model: 'model-b',
  };

  const createDeletionRuntime = async (
    stageSessionReferenceRemoval = jest.fn(async () => ({
      commit: jest.fn(),
      rollback: jest.fn(async () => undefined),
    })),
  ) => {
    const configStore = new ProviderConfigStore(new MemoryLocalKeyValueStore());
    await configStore.save([config, otherConfig]);
    const credentialStore = new MemoryProviderCredentialStore();
    await credentialStore.save(config.id, 'key-a');
    await credentialStore.save(otherConfig.id, 'key-b');
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const runtime = new LocalProviderRuntime({
      configStore,
      credentialStore,
      sessionRepository: repository,
      stageSessionReferenceRemoval,
      clientFactory: () => ({
        cancelActiveRun: jest.fn(),
        streamMessages: jest.fn(async () => (async function* () {
          yield { type: 'finish', reason: 'stop' as const };
        })()),
      } as unknown as OpenAiStandardClient),
    });
    return {
      runtime,
      configStore,
      credentialStore,
      repository,
      stageSessionReferenceRemoval,
    };
  };

  it('deletes only the selected Provider, its credential, and its owned sessions', async () => {
    const {
      runtime,
      configStore,
      credentialStore,
      repository,
      stageSessionReferenceRemoval,
    } = await createDeletionRuntime();
    const first = await runtime.createSession('A1', config.id);
    const second = await runtime.createSession('A2', config.id);
    const other = await runtime.createSession('B1', otherConfig.id);

    await expect(runtime.getProviderDeletionImpact(config.id)).resolves.toEqual({
      providerId: config.id,
      sessionCount: 2,
    });

    await expect(runtime.deleteProvider(config.id, 2)).resolves.toEqual({
      providerId: config.id,
      sessionCount: 2,
      deletedSessionIds: [second.id, first.id],
    });
    expect(stageSessionReferenceRemoval).toHaveBeenCalledWith([
      second.id,
      first.id,
    ]);

    await expect(configStore.load()).resolves.toEqual([storedConfig(otherConfig)]);
    await expect(credentialStore.load(config.id)).resolves.toBeNull();
    await expect(credentialStore.load(otherConfig.id)).resolves.toBe('key-b');
    await expect(repository.list(config.id)).resolves.toEqual([]);
    await expect(repository.list(otherConfig.id)).resolves.toMatchObject([
      { id: other.id, title: 'B1' },
    ]);
    await expect(runtime.listSessions()).resolves.toMatchObject([
      {
        id: other.id,
        providerName: 'Provider B',
        providerModel: 'model-b',
      },
    ]);
  });

  it('matches Provider ownership by exact id without folding case or whitespace', async () => {
    const { runtime, repository } = await createDeletionRuntime();
    const exact = await runtime.createSession('Exact', config.id);
    const caseVariant = await repository.create('Provider-A', 'Case variant');
    const whitespaceVariant = await repository.create(
      'provider-a ',
      'Whitespace variant',
    );

    await expect(runtime.getProviderDeletionImpact(config.id)).resolves.toEqual({
      providerId: config.id,
      sessionCount: 1,
    });

    await expect(runtime.deleteProvider(config.id, 1)).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 1,
      deletedSessionIds: [exact.id],
    });

    await expect(repository.get(exact.id)).rejects.toThrow('not found');
    await expect(repository.get(caseVariant.id)).resolves.toBeDefined();
    await expect(repository.get(whitespaceVariant.id)).resolves.toBeDefined();
  });

  it('keeps deletion reservation scoped to the exact Provider id', async () => {
    const { runtime, configStore, credentialStore } =
      await createDeletionRuntime();
    const whitespaceConfig: LocalProviderConfig = {
      ...config,
      id: 'provider-a ',
      name: 'Whitespace Provider',
    };
    await configStore.upsert(whitespaceConfig);
    await credentialStore.save(whitespaceConfig.id, 'key-space');
    const whitespaceSession = await runtime.createSession(
      'Whitespace session',
      whitespaceConfig.id,
    );

    let releaseClear!: () => void;
    let signalClearStarted!: () => void;
    const clearGate = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    const clearStarted = new Promise<void>((resolve) => {
      signalClearStarted = resolve;
    });
    const clearCredential = credentialStore.clear.bind(credentialStore);
    jest.spyOn(credentialStore, 'clear').mockImplementationOnce(
      async (providerId) => {
        signalClearStarted();
        await clearGate;
        await clearCredential(providerId);
      },
    );

    const deletion = runtime.deleteProvider(config.id, 0);
    await clearStarted;

    await expect(
      runtime.sendMessage(whitespaceSession.id, 'still valid'),
    ).resolves.toBeDefined();
    await expect(
      runtime.createSession('Another whitespace session', whitespaceConfig.id),
    ).resolves.toBeDefined();

    releaseClear();
    await expect(deletion).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 0,
    });
  });

  it('deletes a Provider with zero conversations without touching another Provider', async () => {
    const { runtime, configStore, credentialStore, repository } =
      await createDeletionRuntime();
    const other = await runtime.createSession('B1', otherConfig.id);

    await expect(runtime.deleteProvider(config.id, 0)).resolves.toEqual({
      providerId: config.id,
      sessionCount: 0,
      deletedSessionIds: [],
    });

    await expect(configStore.load()).resolves.toEqual([storedConfig(otherConfig)]);
    await expect(credentialStore.load(config.id)).resolves.toBeNull();
    await expect(credentialStore.load(otherConfig.id)).resolves.toBe('key-b');
    await expect(repository.list()).resolves.toMatchObject([
      { id: other.id, title: 'B1' },
    ]);
  });

  it('requires reconfirmation when the owned conversation count changed', async () => {
    const { runtime, configStore, credentialStore, repository } =
      await createDeletionRuntime();
    await runtime.createSession('A1', config.id);
    const impact = await runtime.getProviderDeletionImpact(config.id);
    await runtime.createSession('A2', config.id);

    await expect(
      runtime.deleteProvider(config.id, impact.sessionCount),
    ).rejects.toMatchObject({
      code: 'LOCAL_PROVIDER_DELETION_SCOPE_CHANGED',
      actualSessionCount: 2,
    });

    await expect(configStore.load()).resolves.toEqual([storedConfig(config), storedConfig(otherConfig)]);
    await expect(credentialStore.load(config.id)).resolves.toBe('key-a');
    await expect(repository.list(config.id)).resolves.toHaveLength(2);
  });

  it('does not mutate Provider data when reference staging fails', async () => {
    const stageSessionReferenceRemoval = jest.fn(async () => {
      throw new Error('reference cleanup failed');
    });
    const { runtime, configStore, credentialStore, repository } =
      await createDeletionRuntime(stageSessionReferenceRemoval);
    const session = await runtime.createSession('Keep me', config.id);

    await expect(runtime.deleteProvider(config.id, 1)).rejects.toThrow(
      'reference cleanup failed',
    );

    await expect(configStore.load()).resolves.toEqual([
      storedConfig(config),
      storedConfig(otherConfig),
    ]);
    await expect(credentialStore.load(config.id)).resolves.toBe('key-a');
    await expect(repository.get(session.id)).resolves.toBeDefined();
  });

  it('restores staged references when the canonical session cascade fails', async () => {
    const rollbackReferences = jest.fn(async () => undefined);
    const commitReferences = jest.fn();
    const stageSessionReferenceRemoval = jest.fn(async () => ({
      commit: commitReferences,
      rollback: rollbackReferences,
    }));
    const { runtime, configStore, credentialStore, repository } =
      await createDeletionRuntime(stageSessionReferenceRemoval);
    const session = await runtime.createSession('Keep me', config.id);
    jest.spyOn(repository, 'deleteByProvider').mockRejectedValueOnce(
      new Error('session persistence failed'),
    );

    await expect(runtime.deleteProvider(config.id, 1)).rejects.toThrow(
      'session persistence failed',
    );

    expect(stageSessionReferenceRemoval).toHaveBeenCalledWith([session.id]);
    expect(rollbackReferences).toHaveBeenCalledTimes(1);
    expect(commitReferences).not.toHaveBeenCalled();
    await expect(configStore.load()).resolves.toEqual([
      storedConfig(otherConfig),
      storedConfig(config),
    ]);
    await expect(credentialStore.load(config.id)).resolves.toBe('key-a');
    await expect(repository.get(session.id)).resolves.toBeDefined();
  });

  it('keeps staged references removed when canonical session rollback is incomplete', async () => {
    const rollbackReferences = jest.fn(async () => undefined);
    const commitReferences = jest.fn();
    const stageSessionReferenceRemoval = jest.fn(async () => ({
      commit: commitReferences,
      rollback: rollbackReferences,
    }));
    const { runtime, configStore, credentialStore, repository } =
      await createDeletionRuntime(stageSessionReferenceRemoval);
    const session = await runtime.createSession('Partial canonical rollback', config.id);
    jest.spyOn(repository, 'deleteByProvider').mockRejectedValueOnce(
      new LocalProviderSessionRollbackIncompleteError(
        new Error('canonical restore failed'),
      ),
    );

    await expect(runtime.deleteProvider(config.id, 1)).rejects.toMatchObject({
      code: 'LOCAL_PROVIDER_DELETION_ROLLBACK_INCOMPLETE',
      reason: 'canonical-sessions',
    });

    expect(stageSessionReferenceRemoval).toHaveBeenCalledWith([session.id]);
    expect(commitReferences).toHaveBeenCalledTimes(1);
    expect(rollbackReferences).not.toHaveBeenCalled();
    await expect(configStore.load()).resolves.toContainEqual(storedConfig(config));
    await expect(credentialStore.load(config.id)).resolves.toBe('key-a');
  });

  it('escalates canonical rollback failure when credential restoration also fails', async () => {
    const stageSessionReferenceRemoval = jest.fn(async () => ({
      commit: jest.fn(),
      rollback: jest.fn(async () => undefined),
    }));
    const { runtime, credentialStore, repository } =
      await createDeletionRuntime(stageSessionReferenceRemoval);
    await runtime.createSession('Credential rollback failure', config.id);
    jest.spyOn(repository, 'deleteByProvider').mockRejectedValueOnce(
      new LocalProviderSessionRollbackIncompleteError(
        new Error('canonical restore failed'),
      ),
    );
    jest.spyOn(credentialStore, 'save').mockRejectedValueOnce(
      new Error('credential restore failed'),
    );

    await expect(runtime.deleteProvider(config.id, 1)).rejects.toMatchObject({
      code: 'LOCAL_PROVIDER_DELETION_ROLLBACK_INCOMPLETE',
      reason: 'rollback',
    });
    await expect(credentialStore.load(config.id)).resolves.toBeNull();
  });

  it('cancels every pending lazy send when no local run has started yet', async () => {
    const { runtime, repository } = await createDeletionRuntime();
    const first = await runtime.createSession('Pending first', config.id);
    const second = await runtime.createSession('Pending second', config.id);
    const firstStream = await runtime.sendMessage(first.id, 'first');
    const secondStream = await runtime.sendMessage(second.id, 'second');

    runtime.cancelActiveRun();

    await expect(
      firstStream[Symbol.asyncIterator]().next(),
    ).rejects.toThrow('Local Provider request was cancelled');
    await expect(
      secondStream[Symbol.asyncIterator]().next(),
    ).rejects.toThrow('Local Provider request was cancelled');
    await expect(repository.getMessages(first.id)).resolves.toEqual([]);
    await expect(repository.getMessages(second.id)).resolves.toEqual([]);
  });

  it('does not clear credential storage when the Provider had no stored key', async () => {
    const configStore = new ProviderConfigStore(new MemoryLocalKeyValueStore());
    await configStore.save([config]);
    const credentialStore = new MemoryProviderCredentialStore();
    const clear = jest.spyOn(credentialStore, 'clear');
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const runtime = new LocalProviderRuntime({
      configStore,
      credentialStore,
      sessionRepository: repository,
      stageSessionReferenceRemoval: async () => ({
        commit: jest.fn(),
        rollback: jest.fn(async () => undefined),
      }),
    });
    await runtime.createSession('No key', config.id);
    jest.spyOn(repository, 'deleteByProvider').mockRejectedValueOnce(
      new Error('session persistence failed'),
    );

    await expect(runtime.deleteProvider(config.id, 1)).rejects.toThrow(
      'session persistence failed',
    );
    expect(clear).not.toHaveBeenCalled();
    await expect(credentialStore.load(config.id)).resolves.toBeNull();
  });

  it('cancels every unconsumed send for the Provider before cascade deletion', async () => {
    const { runtime, repository } = await createDeletionRuntime();
    const first = await runtime.createSession('Pending first', config.id);
    const second = await runtime.createSession('Pending second', config.id);
    const firstStream = await runtime.sendMessage(first.id, 'first');
    const secondStream = await runtime.sendMessage(second.id, 'second');

    await expect(runtime.deleteProvider(config.id, 2)).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 2,
    });

    await expect(
      firstStream[Symbol.asyncIterator]().next(),
    ).rejects.toThrow('Local Provider request was cancelled');
    await expect(
      secondStream[Symbol.asyncIterator]().next(),
    ).rejects.toThrow('Local Provider request was cancelled');
    await expect(repository.list(config.id)).resolves.toEqual([]);
  });

  it('cancels a lazy send before its first iterator step without writing messages', async () => {
    const { runtime, repository } = await createDeletionRuntime();
    const session = await runtime.createSession('Cancel before start', config.id);
    const stream = await runtime.sendMessage(session.id, 'hello');

    runtime.cancelActiveRun();

    const iterator = stream[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toThrow(
      'Local Provider request was cancelled',
    );
    await expect(repository.getMessages(session.id)).resolves.toEqual([]);
  });

  it('suppresses a lazy send when the app suspends before first iteration', async () => {
    const { runtime, repository } = await createDeletionRuntime();
    const session = await runtime.createSession('Suspend before start', config.id);
    const stream = await runtime.sendMessage(session.id, 'hello');

    runtime.setExecutionSuspended(true);

    const iterator = stream[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toThrow(
      'Local Provider request was cancelled',
    );
    await expect(repository.getMessages(session.id)).resolves.toEqual([]);

    runtime.setExecutionSuspended(false);
  });

  it('does not acquire a Provider lease for an unconsumed send stream', async () => {
    const { runtime, repository } = await createDeletionRuntime();
    const session = await runtime.createSession('Never started', config.id);

    await runtime.sendMessage(session.id, 'hello');

    await expect(runtime.deleteProvider(config.id, 1)).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 1,
    });
    await expect(repository.get(session.id)).rejects.toThrow('not found');
  });

  it('stops an active send before cascading Provider deletion', async () => {
    const { runtime, repository } = await createDeletionRuntime();
    const session = await runtime.createSession('Running', config.id);
    const stream = await runtime.sendMessage(session.id, 'hello');
    const iterator = stream[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toMatchObject({ done: false });

    await expect(runtime.deleteProvider(config.id, 1)).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 1,
    });
    await expect(repository.get(session.id)).rejects.toThrow('not found');
  });

  it('keeps ordinary cancel current-only while Provider deletion stops all remaining sends', async () => {
    const { runtime, repository } = await createDeletionRuntime();
    const firstSession = await runtime.createSession('First active', config.id);
    const secondSession = await runtime.createSession('Second active', config.id);
    const firstStream = await runtime.sendMessage(firstSession.id, 'first');
    const secondStream = await runtime.sendMessage(secondSession.id, 'second');
    const firstIterator = firstStream[Symbol.asyncIterator]();
    const secondIterator = secondStream[Symbol.asyncIterator]();

    await expect(firstIterator.next()).resolves.toMatchObject({ done: false });
    await expect(secondIterator.next()).resolves.toMatchObject({ done: false });

    runtime.cancelActiveRun();

    await expect(firstIterator.next()).resolves.toMatchObject({ done: true });

    await expect(runtime.deleteProvider(config.id, 2)).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 2,
    });
    await expect(repository.list(config.id)).resolves.toEqual([]);
  });

  it('rejects the cascade when the frozen session id set changes at the same count', async () => {
    const stageSessionReferenceRemoval = jest.fn(async () => ({
      commit: jest.fn(),
      rollback: jest.fn(async () => undefined),
    }));
    const {
      runtime,
      configStore,
      credentialStore,
      repository,
    } = await createDeletionRuntime(stageSessionReferenceRemoval);
    const first = await runtime.createSession('A1', config.id);
    const second = await runtime.createSession('A2', config.id);

    stageSessionReferenceRemoval.mockImplementationOnce(async () => {
      await repository.delete(first.id);
      await repository.create('provider-a', 'A3');
      return {
        commit: jest.fn(),
        rollback: jest.fn(async () => undefined),
      };
    });

    await expect(runtime.deleteProvider(config.id, 2)).rejects.toMatchObject({
      code: 'LOCAL_PROVIDER_DELETION_SCOPE_CHANGED',
      actualSessionCount: 2,
    });

    await expect(configStore.load()).resolves.toEqual([
      storedConfig(otherConfig),
      storedConfig(config),
    ]);
    await expect(credentialStore.load(config.id)).resolves.toBe('key-a');
    await expect(repository.list(config.id)).resolves.toHaveLength(2);
    await expect(repository.get(second.id)).resolves.toBeDefined();
  });

  it('accepts a semantically restored Provider config regardless of object key order', async () => {
    const { runtime, configStore, repository } = await createDeletionRuntime();
    await runtime.createSession('Keep me', config.id);
    jest.spyOn(repository, 'deleteByProvider').mockRejectedValueOnce(
      new Error('session persistence failed'),
    );
    const originalUpsert = configStore.upsert.bind(configStore);
    jest.spyOn(configStore, 'upsert').mockImplementationOnce(async (value) => {
      const reordered: LocalProviderConfig = {
        protocol: value.protocol,
        model: value.model,
        baseUrl: value.baseUrl,
        name: value.name,
        id: value.id,
        ...(value.toolGatewayId ? { toolGatewayId: value.toolGatewayId } : {}),
        ...(value.requiresStandardProtocolReview
          ? { requiresStandardProtocolReview: true }
          : {}),
      };
      await originalUpsert(reordered);
    });

    await expect(runtime.deleteProvider(config.id, 1)).rejects.toThrow(
      'session persistence failed',
    );
    await expect(configStore.load()).resolves.toContainEqual(storedConfig(config));
  });

  it('detects a config rollback that resolves without restoring persisted state', async () => {
    const { runtime, configStore, repository } = await createDeletionRuntime();
    await runtime.createSession('Keep me', config.id);
    jest.spyOn(repository, 'deleteByProvider').mockRejectedValueOnce(
      new Error('session persistence failed'),
    );
    jest.spyOn(configStore, 'upsert').mockResolvedValueOnce(undefined);

    await expect(runtime.deleteProvider(config.id, 1)).rejects.toMatchObject({
      code: 'LOCAL_PROVIDER_DELETION_ROLLBACK_INCOMPLETE',
      originalError: expect.any(Error),
    });

    await expect(
      configStore.load(),
    ).resolves.toEqual([storedConfig(otherConfig)]);
  });

  it('waits for a paused send to unwind before cascading deletion', async () => {
    const { runtime, configStore, repository } = await createDeletionRuntime();
    const session = await runtime.createSession('Paused send', config.id);
    const originalLoad = configStore.load.bind(configStore);
    let releaseLoad!: () => void;
    let signalLoadStarted!: () => void;
    const loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    const loadStarted = new Promise<void>((resolve) => {
      signalLoadStarted = resolve;
    });
    const stream = await runtime.sendMessage(session.id, 'hello');
    jest.spyOn(configStore, 'load').mockImplementationOnce(async () => {
      signalLoadStarted();
      await loadGate;
      return originalLoad();
    });
    const iterator = stream[Symbol.asyncIterator]();
    const firstEvent = iterator.next();
    await loadStarted;

    const deletion = runtime.deleteProvider(config.id, 1);
    await expect(repository.getMessages(session.id)).resolves.toEqual([]);

    releaseLoad();
    await expect(firstEvent).rejects.toThrow('cancelled');
    await expect(deletion).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 1,
    });
  });

  it('keeps an unconsumed stream inert after its Provider is deleted', async () => {
    const { runtime, repository } = await createDeletionRuntime();
    const session = await runtime.createSession('Never started', config.id);
    const stream = await runtime.sendMessage(session.id, 'hello');

    await expect(runtime.deleteProvider(config.id, 1)).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 1,
    });

    const iterator = stream[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toThrow(
      'Local Provider request was cancelled',
    );
    await expect(repository.list(config.id)).resolves.toEqual([]);
  });

  it('lets Provider deletion win if a single-session delete has not acquired its mutation lease yet', async () => {
    const { runtime, repository } = await createDeletionRuntime();
    const first = await runtime.createSession('Delete first', config.id);
    await runtime.createSession('Cascade second', config.id);
    const originalGetProviderId = repository.getProviderId.bind(repository);
    let releaseProviderId!: () => void;
    let signalProviderIdResolved!: () => void;
    const providerIdGate = new Promise<void>((resolve) => {
      releaseProviderId = resolve;
    });
    const providerIdResolved = new Promise<void>((resolve) => {
      signalProviderIdResolved = resolve;
    });
    jest.spyOn(repository, 'getProviderId').mockImplementationOnce(
      async (sessionId) => {
        const providerId = await originalGetProviderId(sessionId);
        signalProviderIdResolved();
        await providerIdGate;
        return providerId;
      },
    );

    const singleDelete = runtime.deleteSession(first.id);
    await providerIdResolved;
    const providerDelete = runtime.deleteProvider(config.id, 2);

    releaseProviderId();

    await expect(singleDelete).rejects.toThrow('正在删除');
    await expect(providerDelete).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 2,
    });
    await expect(repository.list(config.id)).resolves.toEqual([]);
  });

  it('reserves Provider deletion synchronously before the first await', async () => {
    const { runtime } = await createDeletionRuntime();
    const session = await runtime.createSession('Delete now', config.id);

    const deletion = runtime.deleteProvider(config.id, 1);

    await expect(runtime.sendMessage(session.id, 'Too late')).rejects.toThrow(
      '正在删除',
    );
    await expect(runtime.createSession('Too late', config.id)).rejects.toThrow(
      '正在删除',
    );
    await expect(runtime.deleteProvider(config.id, 1)).rejects.toThrow(
      '正在删除',
    );

    await expect(deletion).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 1,
    });
  });

  it('waits for an in-flight single-session mutation instead of reporting an active request', async () => {
    const { runtime, repository } = await createDeletionRuntime();
    const first = await runtime.createSession('Delete first', config.id);
    const second = await runtime.createSession('Cascade second', config.id);
    const originalDelete = repository.delete.bind(repository);
    let releaseDelete!: () => void;
    let signalDeleteStarted!: () => void;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    const deleteStarted = new Promise<void>((resolve) => {
      signalDeleteStarted = resolve;
    });
    jest.spyOn(repository, 'delete').mockImplementationOnce(async (sessionId) => {
      signalDeleteStarted();
      await deleteGate;
      await originalDelete(sessionId);
    });

    const singleDelete = runtime.deleteSession(first.id);
    await deleteStarted;
    const providerDelete = runtime.deleteProvider(config.id);

    releaseDelete();
    await expect(singleDelete).resolves.toBeUndefined();
    await expect(providerDelete).resolves.toEqual({
      providerId: config.id,
      sessionCount: 1,
      deletedSessionIds: [second.id],
    });

    await expect(repository.list(config.id)).resolves.toEqual([]);
  });

  it('stops all selected-Provider runs without touching another Provider', async () => {
    const { runtime, configStore, credentialStore, repository } =
      await createDeletionRuntime();
    const selected = await runtime.createSession('Selected running', config.id);
    const other = await runtime.createSession('Other provider', otherConfig.id);
    const selectedStream = await runtime.sendMessage(selected.id, 'hello');
    const selectedIterator = selectedStream[Symbol.asyncIterator]();
    await expect(selectedIterator.next()).resolves.toMatchObject({ done: false });

    await expect(runtime.deleteProvider(config.id, 1)).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 1,
    });

    await expect(configStore.load()).resolves.toEqual([storedConfig(otherConfig)]);
    await expect(credentialStore.load(config.id)).resolves.toBeNull();
    await expect(credentialStore.load(otherConfig.id)).resolves.toBe('key-b');
    await expect(repository.get(selected.id)).rejects.toThrow('not found');
    await expect(repository.get(other.id)).resolves.toBeDefined();
  });

  it('blocks new sessions and sends while deletion is in progress', async () => {
    const { runtime, credentialStore, repository } =
      await createDeletionRuntime();
    const session = await runtime.createSession('Delete me', config.id);

    let releaseClear!: () => void;
    let signalClearStarted!: () => void;
    const clearGate = new Promise<void>((resolve) => {
      releaseClear = resolve;
    });
    const clearStarted = new Promise<void>((resolve) => {
      signalClearStarted = resolve;
    });
    const clearCredential = credentialStore.clear.bind(credentialStore);
    jest.spyOn(credentialStore, 'clear').mockImplementation(async (providerId) => {
      signalClearStarted();
      await clearGate;
      await clearCredential(providerId);
    });

    const deletion = runtime.deleteProvider(config.id, 1);
    await clearStarted;

    await expect(runtime.createSession('Too late', config.id)).rejects.toThrow(
      '正在删除',
    );
    await expect(runtime.sendMessage(session.id, 'Too late')).rejects.toThrow(
      '正在删除',
    );
    await expect(repository.getMessages(session.id)).resolves.toEqual([]);

    releaseClear();
    await expect(deletion).resolves.toMatchObject({
      providerId: config.id,
      sessionCount: 1,
    });
  });
});

const createPersonalizationRuntime = async (
  personalization: PersonalizationSettings,
  loadPersonalization: () => Promise<PersonalizationSettings> = async () => personalization,
) => {
  const configStore = new ProviderConfigStore(new MemoryLocalKeyValueStore());
  await configStore.save([config]);
  const credentialStore = new MemoryProviderCredentialStore();
  await credentialStore.save(config.id, 'sk-test');
  const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
  const streamMessages = jest.fn(async () => (async function* () {
    yield { type: 'finish' as const, reason: 'stop' };
  })());
  const runtime = new LocalProviderRuntime({
    configStore,
    credentialStore,
    sessionRepository: repository,
    clientFactory: () => ({
      cancelActiveRun: jest.fn(),
      streamMessages,
    } as unknown as OpenAiStandardClient),
    loadPersonalization,
    loadGlobalAgentStrength: async () => 'plain',
    toolGateway: {
      listTools: async () => [],
      callTool: async () => ({ content: 'unused' }),
    },
  });
  return { runtime, streamMessages };
};

const firstRequestMessages = (streamMessages: jest.Mock) => {
  const request = streamMessages.mock.calls[0][0] as {
    messages: Array<{ role: string; content: string | null }>;
  };
  return request.messages;
};

const drain = async (stream: AsyncIterable<unknown>) => {
  // Exhaust the runtime stream so lazy model calls are dispatched, while
  // preserving the emitted events for assertions that verify lifecycle order.
  const events: unknown[] = [];
  for await (const event of stream) {
    events.push(event);
  }
  return events;
};

describe('LocalProviderRuntime personalization context', () => {
  const personalized: PersonalizationSettings = {
    baseStyle: { tone: 'professional' },
    characteristics: { traits: ['给出反例'] },
    instructions: '保持克制',
  };

  it('injects a Personalization system context into plain Local Chat requests', async () => {
    const { runtime, streamMessages } = await createPersonalizationRuntime(personalized);
    const session = await runtime.createSession('Chat', config.id);

    await drain(await runtime.sendMessage(session.id, '你好'));

    const messages = firstRequestMessages(streamMessages);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('professional');
    expect(messages[0].content).toContain('保持克制');
    expect(messages.some((message) => message.role === 'user')).toBe(true);
  });

  it('injects the same Personalization context into Local Agent requests', async () => {
    const { runtime, streamMessages } = await createPersonalizationRuntime(personalized);
    const session = await runtime.createSession('Agent', config.id);
    await enableStandardAgent(runtime, session.id);

    await drain(await runtime.sendMessage(session.id, '你好'));

    const messages = firstRequestMessages(streamMessages);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('professional');
  });

  it('does not inject a system context when personalization is default and no instruction is present', async () => {
    const { runtime, streamMessages } = await createPersonalizationRuntime(
      DEFAULT_PERSONALIZATION_SETTINGS,
    );
    const session = await runtime.createSession('Chat', config.id);

    await drain(await runtime.sendMessage(session.id, '你好'));

    const messages = firstRequestMessages(streamMessages);
    expect(messages.some((message) => message.role === 'system')).toBe(false);
  });

  it('carries the precedence note so the current user message can override the stored style', async () => {
    const { runtime, streamMessages } = await createPersonalizationRuntime(personalized);
    const session = await runtime.createSession('Chat', config.id);

    await drain(await runtime.sendMessage(session.id, '请用非常简短的一句话回答'));

    const messages = firstRequestMessages(streamMessages);
    expect(messages[0].content).toContain('follow the current user message');
  });

  it('never persists the compiled context into stored conversation history', async () => {
    const { runtime } = await createPersonalizationRuntime(personalized);
    const session = await runtime.createSession('Chat', config.id);

    await drain(await runtime.sendMessage(session.id, '你好'));

    const stored = await runtime.getMessages(session.id);
    expect(stored.some((message) => message.role === 'system')).toBe(false);
  });

  it('degrades to no personalization context when loading fails, without failing the send', async () => {
    const { runtime, streamMessages } = await createPersonalizationRuntime(personalized, () => {
      throw new Error('corrupted personalization payload');
    });
    const session = await runtime.createSession('Chat', config.id);

    await expect(
      drain(await runtime.sendMessage(session.id, '你好')),
    ).resolves.toEqual([{ type: 'finish', reason: 'stop' }]);

    const messages = firstRequestMessages(streamMessages);
    expect(messages.some((message) => message.role === 'system')).toBe(false);
  });
});

describe('LocalProviderRuntime execution strengths', () => {
  const budgetStrength = (
    messages: ReadonlyArray<{ role: string; content: string | null }>,
  ): string | null => {
    const message = messages.find((item) =>
      item.role === 'system' &&
      typeof item.content === 'string' &&
      item.content.includes('[Trusted execution budget')
    );
    const match = message?.content?.match(/strength: (plain|light|standard|enhanced|deep)/);
    return match?.[1] ?? null;
  };

  const createStrengthRuntime = async (options: {
    globalStrength: () => string;
    onModel?: (
      messages: ReadonlyArray<{ role: string; content: string | null }>,
    ) => Promise<void> | void;
  }) => {
    const configStore = new ProviderConfigStore(new MemoryLocalKeyValueStore());
    await configStore.save([config]);
    const credentialStore = new MemoryProviderCredentialStore();
    await credentialStore.save(config.id, 'sk-test');
    const repository = new LocalSessionRepository(new MemoryLocalKeyValueStore());
    const requests: Array<{
      messages: Array<{ role: string; content: string | null }>;
      tools?: unknown[];
    }> = [];
    const listTools = jest.fn(async () => [{
      name: 'echo',
      parameters: { type: 'object' },
    }]);
    const runtime = new LocalProviderRuntime({
      configStore,
      credentialStore,
      sessionRepository: repository,
      loadGlobalAgentStrength: async () =>
        options.globalStrength() as 'plain',
      toolGateway: {
        listTools,
        callTool: async () => ({ content: 'ok' }),
      },
      clientFactory: () => ({
        cancelActiveRun: jest.fn(),
        streamMessages: async (request: typeof requests[number]) => {
          requests.push(request);
          await options.onModel?.(request.messages);
          return (async function* () {
            yield { type: 'text-delta' as const, delta: 'done' };
            yield { type: 'finish' as const, reason: 'stop' };
          })();
        },
      } as unknown as OpenAiStandardClient),
    });
    return { runtime, repository, requests, listTools };
  };

  it('keeps pure conversation on the plain model path without tool schemas', async () => {
    const { runtime, requests, listTools } = await createStrengthRuntime({
      globalStrength: () => 'plain',
    });
    const session = await runtime.createSession('Plain', config.id);

    await drain(await runtime.sendMessage(session.id, 'hello'));

    expect(listTools).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
    expect(requests[0].tools).toBeUndefined();
  });

  it('uses Pi Core for non-plain strengths and applies thread override over global', async () => {
    let globalStrength = 'standard';
    const { runtime, requests, listTools } = await createStrengthRuntime({
      globalStrength: () => globalStrength,
    });
    const overridden = await runtime.createSession('Overridden', config.id);
    const inherited = await runtime.createSession('Inherited', config.id);
    await runtime.setAgentStrength(overridden.id, 'light');

    await drain(await runtime.sendMessage(overridden.id, 'one'));
    await drain(await runtime.sendMessage(inherited.id, 'two'));
    expect(listTools).toHaveBeenCalledTimes(2);
    expect(requests.map((request) => budgetStrength(request.messages))).toEqual([
      'light',
      'standard',
    ]);

    // A global change must not move an overridden thread's next run.
    globalStrength = 'deep';
    await drain(await runtime.sendMessage(overridden.id, 'three'));
    await drain(await runtime.sendMessage(inherited.id, 'four'));
    expect(requests.slice(2).map((request) => budgetStrength(request.messages)))
      .toEqual(['light', 'deep']);
  });

  it('snapshots the effective strength when a run starts, not when settings change', async () => {
    let globalStrength = 'light';
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { runtime, requests } = await createStrengthRuntime({
      globalStrength: () => globalStrength,
      onModel: async () => {
        started();
        await released;
      },
    });
    const session = await runtime.createSession('Snapshot', config.id);

    const stream = await runtime.sendMessage(session.id, 'snapshot');
    const iterator = stream[Symbol.asyncIterator]();
    const firstEvent = iterator.next();
    await startedPromise;
    // The model request has already been sent with the start-of-run snapshot.
    expect(budgetStrength(requests[0].messages)).toBe('light');

    globalStrength = 'deep';
    release();
    const events: unknown[] = [await firstEvent];
    for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
      events.push(next.value);
    }
    expect(events).toContainEqual({ type: 'finish', reason: 'stop' });
    expect(requests).toHaveLength(1);
    expect(budgetStrength(requests[0].messages)).toBe('light');
  });

  it('keeps an explicit thread override usable when global settings cannot be read', async () => {
    const { runtime } = await createStrengthRuntime({
      globalStrength: () => {
        throw new Error('storage unavailable');
      },
    });
    const session = await runtime.createSession('Overridden', config.id);
    await runtime.setAgentStrength(session.id, 'deep');

    await expect(runtime.getEffectiveAgentStrength(session.id)).resolves.toBe('deep');
    await expect(drain(await runtime.sendMessage(session.id, 'hello'))).resolves.toEqual([
      { type: 'text-delta', delta: 'done' },
      { type: 'finish', reason: 'stop' },
    ]);
  });

  it('fails closed when an inherited effective strength cannot be read', async () => {
    const { runtime } = await createStrengthRuntime({
      globalStrength: () => {
        throw new Error('storage unavailable');
      },
    });
    const session = await runtime.createSession('Unavailable', config.id);

    await expect(
      drain(await runtime.sendMessage(session.id, 'hello')),
    ).rejects.toMatchObject({
      code: 'LOCAL_AGENT_STRENGTH_UNAVAILABLE',
      message: expect.stringContaining('通用'),
    });
  });
});

