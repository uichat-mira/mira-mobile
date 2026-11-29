import { PiCoreAgentLoop } from './piAgentLoop';
import type { RuntimeEvent } from './conversationRuntime';
import type { ToolGatewayClient } from '../tools/toolGatewayClient';

const collect = async (stream: AsyncIterable<RuntimeEvent>) => {
  const events: RuntimeEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
};
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const model = () => (async function* () {
  yield { type: 'finish' as const, reason: 'stop' };
})();
const messages = [{ role: 'user' as const, content: 'fixture' }];

describe('Pi complete run lifecycle', () => {
  it.each(['cancelled', 'app-suspended'] as const)('does not discover for a %s run', async reason => {
    const controller = new AbortController();
    if (reason === 'cancelled') controller.abort();
    const listTools = jest.fn(async () => []);
    const modelCall = jest.fn(async () => model());
    const events = await collect(await new PiCoreAgentLoop({
      listTools, callTool: async () => ({ content: 'unused' }),
    }).run(messages, modelCall, {
      signal: controller.signal, shouldPause: () => reason === 'app-suspended',
    }));
    expect(listTools).not.toHaveBeenCalled();
    expect(modelCall).not.toHaveBeenCalled();
    expect(events).toEqual([{ type: 'run-paused', reason }]);
  });

  it.each(['timeout', 'cancelled'] as const)('ends discovery on %s and ignores late results', async reason => {
    const controller = new AbortController();
    let discoverySignal: AbortSignal | undefined;
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gateway: ToolGatewayClient = {
      listTools: async (...args: unknown[]) => {
        discoverySignal = args[0] as AbortSignal | undefined;
        entered();
        await waiting;
        return [];
      },
      callTool: async () => ({ content: 'unused' }),
    };
    const modelCall = jest.fn(async () => model());
    const pending = new PiCoreAgentLoop(gateway).run(messages, modelCall, {
      signal: controller.signal, overallTimeoutMs: reason === 'timeout' ? 20 : 1000,
    }).then(collect);
    try {
      await started;
      if (reason === 'cancelled') controller.abort();
      const result = await Promise.race([pending, delay(100).then(() => 'still waiting')]);
      expect(result).toEqual([{ type: 'run-paused', reason }]);
      expect(discoverySignal?.aborted).toBe(true);
      expect(modelCall).not.toHaveBeenCalled();
    } finally {
      release();
      await pending;
    }
    expect(modelCall).not.toHaveBeenCalled();
  });
});
