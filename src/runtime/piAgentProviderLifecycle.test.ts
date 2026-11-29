import { PiCoreAgentLoop } from './piAgentLoop';
import { LocalAgentRunController } from './localAgentRunController';
import { createLocalProviderExecutor } from './localProviderExecution';
import {
  collect, FakeXhr, HangingXhr, createClient, sse, request, completedResponse,
  functionCallItem, outputItemDone,
} from '../provider/openAiStandardClientTestSupport';
import type { OpenAiMessage } from '../provider/openAiStandardClient';
import type { OpenAiStandardProtocol } from '../provider/openAiStandardProtocol';
import type { RuntimeEvent } from './conversationRuntime';

const messages: OpenAiMessage[] = [{ role: 'user', content: 'fixture' }];
const gateway = () => ({
  listTools: async () => [{ name: 'search', parameters: { type: 'object' } }],
  callTool: jest.fn(async () => ({ content: 'ok' })),
});
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const executorFor = (protocol: OpenAiStandardProtocol, xhr: FakeXhr) =>
  createLocalProviderExecutor(createClient(protocol, xhr), {
    id: 'fixture', name: 'Fixture', baseUrl: 'https://provider.example.com',
    model: 'model-1', protocol,
  });

describe('MOB-115 provider lifecycle', () => {
  it('aborts the actual XHR on Pi deadline', async () => {
    const xhr = new HangingXhr();
    const executor = executorFor('openai-chat-completions', xhr);
    try {
      const events = await collect(await new PiCoreAgentLoop(gateway()).run(
        messages, executor.streamMessages, { overallTimeoutMs: 25 },
      ));
      expect(events).toContainEqual({ type: 'run-paused', reason: 'timeout' });
      expect(xhr.aborted).toBe(true);
    } finally {
      executor.client.cancelActiveRun();
    }
  });

  it.each(['openai-chat-completions', 'openai-responses'] as const)(
    'propagates cancellation through the real Agent controller and %s executor',
    async protocol => {
      let dispatched!: () => void;
      const sent = new Promise<void>(resolve => { dispatched = resolve; });
      class ObservedXhr extends HangingXhr {
        send(body: string) {
          super.send(body);
          dispatched();
        }
      }
      const xhr = new ObservedXhr();
      const executor = executorFor(protocol, xhr);
      const controller = new LocalAgentRunController(gateway());
      const run = await controller.beginRun({ executor, strength: 'standard', initialMessages: messages });
      const pending = collect(run.stream);
      await sent;
      controller.cancelActiveRun();
      expect(await pending).toContainEqual({ type: 'run-paused', reason: 'cancelled' });
      expect(xhr.aborted).toBe(true);
      controller.finishRun(run);
    },
  );

  it('does not wait for a late provider setup after cancellation', async () => {
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const stalled = new Promise<void>(resolve => { release = resolve; });
    const ctrl = new AbortController();
    let observed: AbortSignal | undefined;
    const close = jest.fn(async () => ({ done: true as const, value: undefined }));
    const next = jest.fn(async () => ({ done: true as const, value: undefined }));
    const pending = new PiCoreAgentLoop(gateway()).run(messages, async (_m, _t, signal) => {
      observed = signal;
      entered();
      await stalled;
      return { [Symbol.asyncIterator]: () => ({ next, return: close }) };
    }, { signal: ctrl.signal }).then(collect);
    try {
      await started;
      ctrl.abort();
      expect(await Promise.race([pending, wait(200).then(() => null)]))
        .toContainEqual({ type: 'run-paused', reason: 'cancelled' });
      expect(observed?.aborted).toBe(true);
    } finally {
      release();
      await pending;
    }
    await wait(0);
    expect(next).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('rejects a model stream with no terminal event', async () => {
    const stream = await new PiCoreAgentLoop(gateway()).run(messages, async () =>
      (async function* () { yield { type: 'text-delta' as const, delta: 'partial' }; })(),
    );
    const events: RuntimeEvent[] = [];
    await expect((async () => {
      for await (const event of stream) events.push(event);
    })()).rejects.toMatchObject({ code: 'INVALID_PROVIDER_EVENT' });
    expect(events).toEqual([{ type: 'text-delta', delta: 'partial' }]);
  });

  it('rejects accidental EOF in actual Chat Completions', async () => {
    const xhr = new FakeXhr(sse({ choices: [{ delta: { content: 'partial' } }] }));
    await expect(collect(await createClient('openai-chat-completions', xhr).streamMessages(request('fixture'))))
      .rejects.toMatchObject({ code: 'INVALID_PROVIDER_EVENT' });
  });

  it.each([
    ['openai-chat-completions', sse({ choices: [{ delta: { content: 'answer' } }] }, '[DONE]')],
    ['openai-responses', sse({ type: 'response.output_text.delta', delta: 'answer' }, completedResponse())],
  ] as const)('accepts explicit %s terminal evidence', async (protocol, fixture) => {
    const executor = executorFor(protocol, new FakeXhr(fixture));
    const events = await collect(await new PiCoreAgentLoop(gateway()).run(messages, executor.streamMessages));
    expect(events).toEqual([{ type: 'text-delta', delta: 'answer' }, { type: 'finish', reason: 'stop' }]);
  });

  const partialCall = { choices: [{ delta: { tool_calls: [{
    index: 0, id: 'call-1', function: { name: 'search', arguments: '{}' },
  }] } }] };
  it.each([
    ['openai-chat-completions', sse(partialCall, '[DONE]')],
    ['openai-chat-completions', sse(partialCall, { choices: [{ delta: {}, finish_reason: 'unknown' }] })],
    ['openai-responses', sse(outputItemDone(0, functionCallItem('item-1', 'call-1', '{}')), '[DONE]')],
  ] as const)('never dispatches an unconfirmed %s tool call', async (protocol, fixture) => {
    const tools = gateway();
    const executor = executorFor(protocol, new FakeXhr(fixture));
    await expect(collect(await new PiCoreAgentLoop(tools).run(messages, executor.streamMessages)))
      .rejects.toMatchObject({ code: 'INVALID_PROVIDER_EVENT' });
    expect(tools.callTool).not.toHaveBeenCalled();
  });

  it.each([
    ['openai-chat-completions', sse(partialCall, { choices: [{ delta: {}, finish_reason: 'length' }] })],
    ['openai-chat-completions', sse(partialCall, { choices: [{ delta: {}, finish_reason: 'content_filter' }] })],
    ['openai-responses', sse(outputItemDone(0, functionCallItem('item-1', 'call-1', '{}')), { type: 'response.incomplete', response: { status: 'incomplete' } })],
  ] as const)('marks incomplete %s output without dispatching tools', async (protocol, fixture) => {
    const tools = gateway();
    const executor = executorFor(protocol, new FakeXhr(fixture));
    const events = await collect(await new PiCoreAgentLoop(tools).run(messages, executor.streamMessages));
    expect(events).toContainEqual({ type: 'finish', reason: 'length' });
    expect(events).not.toContainEqual({ type: 'finish', reason: 'stop' });
    expect(tools.callTool).not.toHaveBeenCalled();
  });
});
