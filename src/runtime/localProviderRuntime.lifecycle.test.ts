import { createAppLifecycleController } from '../bootstrap/appLifecycle';
import { collect, sse } from '../provider/openAiStandardClientTestSupport';
import { createEndpointRuntime, reply, startEndpoint } from '../test/localProviderEndpoint';
import type { LocalProviderRuntime } from './localProviderRuntime';

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const protocol = 'openai-chat-completions';
const lifecycle = (runtime: LocalProviderRuntime) => createAppLifecycleController('active', {
  setLocalAppState: state => runtime.setAppState(state),
  getConnectionStatus: () => 'disconnected',
  setConnectionStatus: jest.fn(),
  restoreConnection: jest.fn(),
});
const pulse = (runtime: LocalProviderRuntime) => {
  const app = lifecycle(runtime);
  app.handleStateChange('inactive');
  app.handleStateChange('background');
  app.handleStateChange('active');
  app.dispose();
};

it.each([false, true])('does not cancel an in-flight request on a quick app switch, Pi: %s', async agent => {
  let count = 0;
  const finish = deferred<void>();
  const server = await startEndpoint(response => {
    count++;
    response.write(sse({ choices: [{ delta: { content: 'first' } }] }));
    finish.promise.then(() => response.end(reply(protocol, ' last')));
  });
  try {
    const { runtime, config, aborted } = await createEndpointRuntime(server.baseUrl, protocol, agent);
    const session = await runtime.createSession('fixture', config.id);
    const stream = await runtime.sendMessage(session.id, 'A');
    for await (const event of stream) {
      if (event.type === 'text-delta' && event.delta === 'first') {
        pulse(runtime);
        finish.resolve();
      }
    }
    expect(count).toBe(1);
    expect(aborted).not.toHaveBeenCalled();
    expect((await runtime.getMessages(session.id))[0].localTurn?.outcome).toBe('completed');
  } finally {
    await server.close();
  }
});

it.each(['quick-switch', 'suspend', 'stop'])('keeps discovery cancellation cause across resume: %s', async mode => {
  let calls = 0;
  const server = await startEndpoint(response => { calls++; response.end(reply(protocol)); });
  try {
    const started = deferred<void>();
    const tools = deferred<[]>();
    const listTools = jest.fn(async () => { started.resolve(); return tools.promise; });
    const callTool = jest.fn(async () => ({ content: 'unused' }));
    const { runtime, config } = await createEndpointRuntime(server.baseUrl, protocol, true, {
      toolGateway: { listTools, callTool },
    });
    const session = await runtime.createSession('fixture', config.id);
    const result = collect(await runtime.sendMessage(session.id, 'A'));
    await started.promise;
    if (mode === 'suspend') {
      runtime.setExecutionSuspended(true);
      runtime.setExecutionSuspended(false);
    } else if (mode === 'stop') {
      runtime.cancelActiveRun();
    } else {
      pulse(runtime);
    }
    tools.resolve([]);
    const events = await result;
    const outcome = mode === 'quick-switch' ? 'completed' : mode === 'stop' ? 'cancelled' : 'app-suspended';
    if (mode !== 'quick-switch') expect(events.at(-1)).toEqual({ type: 'run-paused', reason: outcome });
    expect(calls).toBe(mode === 'quick-switch' ? 1 : 0);
    expect(callTool).not.toHaveBeenCalled();
    expect(listTools).toHaveBeenCalledTimes(1);
    expect((await runtime.getMessages(session.id))[0].localTurn?.outcome).toBe(outcome);
  } finally {
    await server.close();
  }
});

it.each(['resume', 'stop'])('gates model dispatch after tool discovery in the background: %s', async mode => {
  const calls = jest.fn();
  const server = await startEndpoint(response => {
    calls();
    response.end(reply(protocol));
  });
  try {
    const started = deferred<void>();
    const tools = deferred<[]>();
    const listTools = jest.fn(() => { started.resolve(); return tools.promise; });
    const callTool = jest.fn(async () => ({ content: 'unused' }));
    const { runtime, config } = await createEndpointRuntime(server.baseUrl, protocol, true, {
      toolGateway: { listTools, callTool },
    });
    const session = await runtime.createSession('fixture', config.id);
    const result = collect(await runtime.sendMessage(session.id, 'A', { localAttemptId: 'a-1' }));
    await started.promise;
    runtime.setAppState('background');
    tools.resolve([]);
    await new Promise<void>(resolve => setTimeout(resolve, 20));
    expect(calls).not.toHaveBeenCalled();
    runtime.cancelActiveRun('previous');
    if (mode === 'stop') runtime.cancelActiveRun('a-1');
    runtime.setAppState('active');
    await result;
    expect(calls).toHaveBeenCalledTimes(mode === 'stop' ? 0 : 1);
    expect(listTools).toHaveBeenCalledTimes(1);
    expect(callTool).not.toHaveBeenCalled();
    expect((await runtime.getMessages(session.id))[0].localTurn?.outcome).toBe(
      mode === 'stop' ? 'cancelled' : 'completed',
    );
  } finally {
    await server.close();
  }
});

it.each([false, true])('settles a live transport once while backgrounded, Pi: %s', async agent => {
  let count = 0;
  const finish = deferred<void>();
  const server = await startEndpoint(response => {
    count++;
    response.write(sse({ choices: [{ delta: { content: 'first' } }] }));
    finish.promise.then(() => response.end(reply(protocol, ' last')));
  });
  try {
    const { runtime, config, aborted, consolidate } = await createEndpointRuntime(server.baseUrl, protocol, agent);
    const session = await runtime.createSession('fixture', config.id);
    for await (const event of await runtime.sendMessage(session.id, 'A')) {
      if (event.type === 'text-delta' && event.delta === 'first') {
        runtime.setAppState('background');
        finish.resolve();
      }
    }
    const messages = await runtime.getMessages(session.id);
    expect(messages).toHaveLength(2);
    expect(messages[0].localTurn?.outcome).toBe('completed');
    expect(messages[1].content).toBe('first last');
    runtime.setAppState('active');
    expect(count).toBe(1);
    expect(aborted).not.toHaveBeenCalled();
    expect(consolidate).not.toHaveBeenCalled();
  } finally {
    await server.close();
  }
});
