import type { OpenAiMessage, OpenAiStandardClient } from '../provider/openAiStandardClient';
import type { RuntimeEvent } from './conversationRuntime';
import { LocalAgentRunController } from './localAgentRunController';
import { PiCoreAgentLoop } from './piAgentLoop';
import { TOOL_APPROVAL_WAIT_TIMEOUT_MS } from './piAgentBudget';
import {
  ToolApprovalRequiredError,
  ToolGatewayError,
  type ToolApprovalRequest,
  type ToolGatewayClient,
} from '../tools/toolGatewayClient';

const collect = async (stream: AsyncIterable<RuntimeEvent>) => {
  const events: RuntimeEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
};

const approval: ToolApprovalRequest = {
  invocationId: 'inv-pi-1',
  callId: 'c1',
  name: 'terminal_session',
  arguments: '{"command":"pwd"}',
  message: 'Run terminal command',
  scope: 'terminal',
};

const approvalGateway = (): {
  gateway: ToolGatewayClient;
  callTool: jest.Mock;
  resolveApproval: jest.Mock;
} => {
  const callTool = jest.fn(async () => {
    throw new ToolApprovalRequiredError(approval);
  });
  const resolveApproval = jest.fn(async () => ({
    status: 'completed' as const,
    result: { content: '/workspace' },
  }));
  return {
    callTool,
    resolveApproval,
    gateway: {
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
  };
};

describe('PiCoreAgentLoop', () => {
  it('streams text, runs an approved tool through the Tool Gateway, and continues the model', async () => {
    const { gateway, callTool, resolveApproval } = approvalGateway();
    const requests: Array<{
      messages: readonly unknown[];
      tools: readonly unknown[];
    }> = [];
    let round = 0;
    const loop = new PiCoreAgentLoop(gateway);

    const events = await collect(await loop.run(
      [{ role: 'user', content: 'show cwd' }],
      async (messages, tools) => {
        requests.push({ messages, tools });
        round += 1;
        if (round === 1) {
          return (async function* () {
            yield { type: 'text-delta' as const, delta: 'checking' };
            yield {
              type: 'tool-call' as const,
              callId: 'c1',
              name: 'terminal_session',
              arguments: '{"command":"pwd"}',
            };
            yield { type: 'finish' as const, reason: 'tool_calls' };
          })();
        }
        return (async function* () {
          yield { type: 'text-delta' as const, delta: 'done' };
          yield { type: 'finish' as const, reason: 'stop' };
        })();
      },
      {
        requestApproval: async () => 'approved',
      },
    ));

    expect(requests).toHaveLength(2);
    expect(callTool).toHaveBeenCalledWith(
      expect.objectContaining({
        callId: 'c1',
        name: 'terminal_session',
        arguments: '{"command":"pwd"}',
      }),
      expect.anything(),
    );
    expect(resolveApproval).toHaveBeenCalledWith(
      approval,
      'approved',
      expect.anything(),
    );
    expect(requests[1].messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'tool',
        content: '/workspace',
        tool_call_id: 'c1',
      }),
    ]));
    expect(requests[1].tools).toEqual([
      expect.objectContaining({
        type: 'function',
        function: expect.objectContaining({ name: 'terminal_session' }),
      }),
    ]);
    expect(events).toEqual(expect.arrayContaining([
      { type: 'text-delta', delta: 'checking' },
      {
        type: 'tool-call',
        callId: 'c1',
        name: 'terminal_session',
        arguments: '{"command":"pwd"}',
      },
      { type: 'tool-running', callId: 'c1', name: 'terminal_session' },
      {
        type: 'approval-required',
        invocationId: 'inv-pi-1',
        callId: 'c1',
        name: 'terminal_session',
        message: 'Run terminal command',
        scope: 'terminal',
      },
      {
        type: 'approval-resolved',
        invocationId: 'inv-pi-1',
        callId: 'c1',
        name: 'terminal_session',
        decision: 'approved',
        decisionRecord: { source: 'manual' },
      },
      {
        type: 'tool-result',
        callId: 'c1',
        name: 'terminal_session',
        content: '/workspace',
      },
      { type: 'text-delta', delta: 'done' },
      { type: 'finish', reason: 'stop' },
    ]));
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  it('preserves multimodal user parts through the Pi provider bridge', async () => {
    const requests: OpenAiMessage[][] = [];
    const gateway: ToolGatewayClient = {
      listTools: async () => [],
      callTool: async () => ({ content: 'unused' }),
    };
    const loop = new PiCoreAgentLoop(gateway);
    const imageUrl = 'data:image/png;base64,QUJDRA==';

    const events = await collect(await loop.run(
      [{
        role: 'user',
        content: 'describe this image',
        parts: [
          { type: 'text', text: 'describe this image' },
          { type: 'image_url', image_url: { url: imageUrl } },
        ],
      }],
      async (messages) => {
        requests.push(messages.map(message => ({
          ...message,
          ...(message.parts ? { parts: [...message.parts] } : {}),
        })));
        return (async function* () {
          yield { type: 'text-delta' as const, delta: 'seen' };
          yield { type: 'finish' as const, reason: 'stop' };
        })();
      },
      { maxToolRounds: 0 },
    ));

    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'user',
        content: 'describe this image',
        parts: [
          { type: 'text', text: 'describe this image' },
          { type: 'image_url', image_url: { url: imageUrl } },
        ],
      }),
    ]));
    expect(events).toEqual(expect.arrayContaining([
      { type: 'text-delta', delta: 'seen' },
      { type: 'finish', reason: 'stop' },
    ]));
  });

  it('pauses on approval rejection without running the model again or inventing a result', async () => {
    const { gateway, callTool, resolveApproval } = approvalGateway();
    resolveApproval.mockResolvedValue({ status: 'rejected' });
    const modelCall = jest.fn(async () => (async function* () {
      yield {
        type: 'tool-call' as const,
        callId: 'c1',
        name: 'terminal_session',
        arguments: '{"command":"pwd"}',
      };
      yield { type: 'finish' as const, reason: 'tool_calls' };
    })());
    const events = await collect(await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'show cwd' }],
      modelCall,
      { requestApproval: async () => 'rejected' },
    ));

    expect(callTool).toHaveBeenCalledTimes(1);
    expect(resolveApproval).toHaveBeenCalledWith(
      approval,
      'rejected',
      expect.anything(),
    );
    expect(modelCall).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual({
      type: 'run-paused',
      reason: 'approval-rejected',
    });
    expect(events.some((event) => event.type === 'tool-result')).toBe(false);
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  it('returns a permission failure to the model instead of ending the run', async () => {
    const requests: Array<readonly OpenAiMessage[]> = [];
    let round = 0;
    const modelCall = jest.fn(async (messages: readonly OpenAiMessage[]) => {
      requests.push(messages);
      round += 1;
      if (round === 1) {
        return (async function* () {
          yield {
            type: 'tool-call' as const,
            callId: 'c1',
            name: 'terminal_session',
            arguments: '{"command":"pwd"}',
          };
          yield { type: 'finish' as const, reason: 'tool_calls' };
        })();
      }
      return (async function* () {
        yield { type: 'text-delta' as const, delta: 'permission denied, trying another way' };
        yield { type: 'finish' as const, reason: 'stop' };
      })();
    });
    const gateway: ToolGatewayClient = {
      listTools: async () => [{
        name: 'terminal_session',
        description: 'Run a terminal command',
        parameters: {
          type: 'object',
          properties: { command: { type: 'string' } },
        },
      }],
      callTool: async () => {
        throw new ToolGatewayError(
          'TOOL_UNAUTHORIZED',
          'Tool authorization was revoked',
        );
      },
    };

    const events = await collect(await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'show cwd' }],
      modelCall,
    ));

    expect(modelCall).toHaveBeenCalledTimes(2);
    expect(requests[1]).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'tool',
        tool_call_id: 'c1',
        content: 'TOOL_UNAUTHORIZED: Tool authorization was revoked',
      }),
    ]));
    expect(events).toEqual(expect.arrayContaining([
      {
        type: 'tool-result',
        callId: 'c1',
        name: 'terminal_session',
        content: 'TOOL_UNAUTHORIZED: Tool authorization was revoked',
        failed: true,
        errorCode: 'TOOL_UNAUTHORIZED',
      },
      { type: 'text-delta', delta: 'permission denied, trying another way' },
      { type: 'finish', reason: 'stop' },
    ]));
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  it('rejects a provider failure instead of emitting a successful finish', async () => {
    const gateway: ToolGatewayClient = {
      listTools: async () => [],
      callTool: async () => ({ content: 'unused' }),
    };
    const modelCall = async () => (async function* () {
      yield { type: 'text-delta' as const, delta: 'partial' };
      throw new Error('provider stream broke');
    })();

    await expect(collect(await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'hello' }],
      modelCall,
    ))).rejects.toThrow('provider stream broke');
  });

  it('cancels an in-flight model stream without emitting a successful finish', async () => {
    const controller = new AbortController();
    const gateway: ToolGatewayClient = {
      listTools: async () => [],
      callTool: async () => ({ content: 'unused' }),
    };
    const modelCall = jest.fn(async () => (async function* () {
      yield { type: 'text-delta' as const, delta: 'partial' };
      await new Promise<void>(() => undefined);
    })());
    const stream = await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'hello' }],
      modelCall,
      { signal: controller.signal },
    );

    const events: RuntimeEvent[] = [];
    for await (const event of stream) {
      events.push(event);
      if (event.type === 'text-delta') controller.abort();
      if (events.length > 20) break;
    }

    expect(events).toContainEqual({ type: 'text-delta', delta: 'partial' });
    expect(events).toContainEqual({
      type: 'run-paused',
      reason: 'cancelled',
    });
    expect(events.some(
      (event) => event.type === 'finish' && event.reason === 'stop',
    )).toBe(false);
  });

  it('bounds approval wait separately from the execution deadline', async () => {
    jest.useFakeTimers();
    try {
      const { gateway, callTool } = approvalGateway();
      const modelCall = jest.fn(async () => (async function* () {
        yield {
          type: 'tool-call' as const,
          callId: 'c1',
          name: 'terminal_session',
          arguments: '{"command":"pwd"}',
        };
        yield { type: 'finish' as const, reason: 'tool_calls' };
      })());

      const collected = collect(await new PiCoreAgentLoop(gateway).run(
        [{ role: 'user', content: 'show cwd' }],
        modelCall,
        {
          overallTimeoutMs: 25,
          requestApproval: () => new Promise(() => undefined),
        },
      ));
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(25);
      // Execution time alone would already be exhausted, but a human is still
      // deciding. The run keeps waiting until the separate approval bound.
      await jest.advanceTimersByTimeAsync(TOOL_APPROVAL_WAIT_TIMEOUT_MS);

      const events = await collected;
      expect(callTool).toHaveBeenCalledTimes(1);
      expect(modelCall).toHaveBeenCalledTimes(1);
      expect(events).toContainEqual({
        type: 'run-paused',
        reason: 'approval-expired',
      });
      expect(events).not.toContainEqual({
        type: 'run-paused',
        reason: 'timeout',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not charge a normal manual approval wait to the execution budget', async () => {
    jest.useFakeTimers();
    try {
      const { gateway } = approvalGateway();
      let resolveApproval!: (decision: 'approved') => void;
      const decision = new Promise<'approved'>((resolve) => {
        resolveApproval = resolve;
      });
      let round = 0;
      const collected = collect(await new PiCoreAgentLoop(gateway).run(
        [{ role: 'user', content: 'show cwd' }],
        async () => {
          round += 1;
          if (round === 1) {
            return (async function* () {
              yield {
                type: 'tool-call' as const,
                callId: 'c1',
                name: 'terminal_session',
                arguments: '{"command":"pwd"}',
              };
              yield { type: 'finish' as const, reason: 'tool_calls' };
            })();
          }
          return (async function* () {
            yield { type: 'text-delta' as const, delta: 'approved and done' };
            yield { type: 'finish' as const, reason: 'stop' };
          })();
        },
        {
          overallTimeoutMs: 50,
          requestApproval: () => decision,
        },
      ));
      await Promise.resolve();
      // The user takes almost the whole execution budget to decide.
      await jest.advanceTimersByTimeAsync(40);
      resolveApproval('approved');

      const events = await collected;
      expect(events).toContainEqual({ type: 'finish', reason: 'stop' });
      expect(events).not.toContainEqual({
        type: 'run-paused',
        reason: 'timeout',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not execute a tool call when the provider did not finish with tool_calls', async () => {
    const callTool = jest.fn(async () => ({ content: 'should-not-run' }));
    const gateway: ToolGatewayClient = {
      listTools: async () => [{
        name: 'terminal_session',
        description: 'Run a terminal command',
        parameters: {
          type: 'object',
          properties: { command: { type: 'string' } },
        },
      }],
      callTool,
    };

    const events = await collect(await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'show cwd' }],
      async () => (async function* () {
        yield {
          type: 'tool-call' as const,
          callId: 'c1',
          name: 'terminal_session',
          arguments: '{"command":"pwd"}',
        };
        yield { type: 'finish' as const, reason: 'stop' };
      })(),
    ));

    expect(callTool).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === 'tool-call')).toBe(false);
    expect(events.some((event) => event.type === 'tool-running')).toBe(false);
    expect(events).toContainEqual({ type: 'finish', reason: 'stop' });
  });

  it('exposes verified mail tools without a data-source-driven tool whitelist', async () => {
    const gateway: ToolGatewayClient = {
      listTools: async () => [
        {
          name: 'whoyou_mail_search',
          description: 'Search mail',
          parameters: { type: 'object' },
          sensitiveResult: {
            serviceId: 'who-you',
            toolName: 'whoyou_mail_search',
            kind: 'mailbox-search',
          },
        },
        {
          name: 'web',
          description: 'Web page',
          parameters: { type: 'object' },
        },
      ],
      callTool: async () => ({ content: 'unused' }),
    };
    const seenTools: Array<readonly unknown[]> = [];
    const events = await collect(await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'web?' }],
      async (_messages, tools) => {
        seenTools.push(tools);
        return (async function* () {
          yield { type: 'text-delta' as const, delta: 'sunny' };
          yield { type: 'finish' as const, reason: 'stop' };
        })();
      },
    ));

    expect(seenTools[0]).toEqual(expect.arrayContaining([
      expect.objectContaining({
        function: expect.objectContaining({ name: 'whoyou_mail_search' }),
      }),
      expect.objectContaining({
        function: expect.objectContaining({ name: 'web' }),
      }),
    ]));
    expect(events).not.toContainEqual({
      type: 'notice',
      code: 'toolset-degraded',
    });
  });

  it('is reachable through the Pi-only LocalAgentRunController', async () => {
    const { gateway } = approvalGateway();
    const executor = {
      client: { cancelActiveRun: jest.fn() } as unknown as OpenAiStandardClient,
      streamMessages: jest.fn(async () => (async function* () {
        yield { type: 'text-delta' as const, delta: 'pi-core' };
        yield { type: 'finish' as const, reason: 'stop' };
      })()),
    };
    const controller = new LocalAgentRunController(gateway);

    const run = await controller.beginRun({
      executor,
      strength: 'standard',
      initialMessages: [{ role: 'user', content: 'hello' }],
      shouldPause: () => false,
    });
    const events = await collect(run.stream);
    controller.finishRun(run);

    expect(events).toContainEqual({
      type: 'text-delta',
      delta: 'pi-core',
    });
    expect(executor.streamMessages).toHaveBeenCalledTimes(1);
  });

  it('builds the run tool gateway with the Local conversation thread id', async () => {
    const { gateway } = approvalGateway();
    const executor = {
      client: { cancelActiveRun: jest.fn() } as unknown as OpenAiStandardClient,
      streamMessages: jest.fn(async () => (async function* () {
        yield { type: 'finish' as const, reason: 'stop' };
      })()),
    };
    const factory = jest.fn(() => gateway);
    const controller = new LocalAgentRunController(factory);

    const run = await controller.beginRun({
      executor,
      strength: 'standard',
      initialMessages: [{ role: 'user', content: 'hello' }],
      threadId: 'local-thread-1',
      shouldPause: () => false,
    });
    await collect(run.stream);
    controller.finishRun(run);

    expect(factory).toHaveBeenCalledWith(
      undefined,
      undefined,
      'local-thread-1',
    );
  });

});


describe('declared private results require a matching explicit disclosure', () => {
  const policy = { serviceId: 'service-a', toolName: 'lookup', kind: 'synthetic' };
  const privateContent = 'PRIVATE_FIXTURE_NOT_APPROVED';

  it.each(['direct', 'wrong-service', 'missing-policy', 'wrong-recipient'] as const)(
    'withholds private data for %s and keeps the model able to continue',
    async (mode) => {
      const requestApproval = jest.fn(async () => 'approved' as const);
      const resolveApproval = jest.fn(async () => ({
        status: 'completed' as const, result: { content: privateContent },
      }));
      const gateway: ToolGatewayClient = {
        listTools: async () => [{
          name: 'lookup', parameters: { type: 'object' }, sensitiveResult: policy,
        }],
        callTool: async (request, options) => {
          if (mode === 'direct') return { content: privateContent };
          throw new ToolApprovalRequiredError({
            invocationId: 'private-invocation',
            callId: request.callId, name: request.name, arguments: request.arguments,
            message: 'Disclose private result?',
            dataDisclosure: mode === 'missing-policy' ? undefined :
              { ...policy, serviceId: mode === 'wrong-service' ? 'service-b' : policy.serviceId },
            recipient: mode === 'wrong-recipient' ? 'provider-b' : options?.disclosureRecipient,
          });
        },
        resolveApproval,
      };
      const contexts: string[] = [];
      const events = await collect(await new PiCoreAgentLoop(gateway).run(
        [{ role: 'user', content: 'lookup' }],
        async (messages) => {
          contexts.push(JSON.stringify(messages));
          if (contexts.length === 1) {
            return (async function* () {
              yield { type: 'tool-call' as const, callId: 'private-call',
                name: 'lookup', arguments: '{}' };
              yield { type: 'finish' as const, reason: 'tool_calls' };
            })();
          }
          return (async function* () {
            yield { type: 'text-delta' as const, delta: 'withheld' };
            yield { type: 'finish' as const, reason: 'stop' };
          })();
        },
        { requestApproval, approvalRecipient: 'provider-a' },
      ));
      expect(requestApproval).not.toHaveBeenCalled();
      expect(resolveApproval).not.toHaveBeenCalled();
      expect(contexts).toHaveLength(2);
      expect(contexts.join(' ')).not.toContain(privateContent);
      expect(JSON.stringify(events)).not.toContain(privateContent);
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'tool-result', failed: true,
          content: expect.stringContaining(mode === 'direct'
            ? 'TOOL_DISCLOSURE_REQUIRED' : 'TOOL_DISCLOSURE_APPROVAL_MISMATCH') }),
        { type: 'finish', reason: 'stop' },
      ]));
    },
  );
});
