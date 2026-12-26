import React from 'react';
import { AppState, Text, TextInput } from 'react-native';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import type { ServerResponse } from 'node:http';
import { ChatScreen } from './ChatScreen';
import { ChatComposer } from '../chat/ChatComposer';
import { ChatMessageRow, ChatStreamingBubble } from '../chat/ChatMessagePresentation';
import { LocalAgentRunCard } from '../agent/LocalAgentRunCard';
import { ToolApprovalRequiredError } from '../tools/toolGatewayClient';
import { sse } from '../provider/openAiStandardClientTestSupport';
import { createEndpointRuntime, reply, startEndpoint } from '../test/localProviderEndpoint';
import type { LocalProviderRuntime } from '../runtime/localProviderRuntime';

let mockRuntime: LocalProviderRuntime;
const mockRoute = { params: { sessionId: '', title: 'fixture', source: 'local-provider' } };
const mockEnd = jest.fn();
const mockRead = { markThreadRead: jest.fn(async () => undefined), clearThread: jest.fn() };
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
  useRoute: () => mockRoute,
  useFocusEffect: (effect: React.EffectCallback) =>
    jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('../runtime/runtimeRegistry', () => ({
  runtimeRegistry: { runtimeForSession: () => mockRuntime },
}));
jest.mock('../api/miraHostClient', () => ({ miraHostClient: {} }));
jest.mock('../mcp/desktopThreadWorkspace', () => ({
  desktopThreadWorkspaceService: { getBinding: async () => null, endThread: () => mockEnd() },
}));
jest.mock('../store/threadReadStore', () => ({
  useThreadReadStore: (select: (state: typeof mockRead) => unknown) => select(mockRead),
}));
jest.mock('../cloud/cloudAccountStore', () => ({
  useCloudAccountStore: (select: (state: object) => unknown) => select({}),
}));
jest.mock('../share/ShareMessageSelector', () => ({ ShareMessageSelector: () => null }));
jest.mock('../share/conversationShareCoordinator', () => ({ ConversationShareCoordinator: class {} }));
jest.mock('../chat/AssistantMarkdown', () => ({ AssistantMarkdown: () => null }));
jest.mock('../chat/ChatLoadingIndicators', () => ({ ThinkingIndicator: () => null, MessageHistorySkeleton: () => null }));
jest.mock('../haptics/haptics', () => ({ lightImpact: jest.fn() }));
jest.mock('../haptics/newAssistantMessageHaptics', () => ({
  AssistantMessageHapticsObserver: class { reset() {} observe() {} },
}));
jest.mock('../theme/ThemeContext', () => ({
  useTheme: () => ({ colors: require('../theme/palette').themePresets.default.light }),
}));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: require('react-native').View }));
jest.mock('@react-native-community/slider', () => 'MockSlider');
jest.mock('react-native-image-picker', () => ({ launchImageLibrary: jest.fn(), launchCamera: jest.fn() }));
jest.mock('@react-native-documents/picker', () => ({ pick: jest.fn(), types: {} }));
jest.mock('react-native-permissions', () => ({
  PERMISSIONS: { IOS: { CAMERA: 'camera' }, ANDROID: { CAMERA: 'camera' } },
}));
jest.mock('react-native-blob-util', () => ({ __esModule: true, default: { fs: {} } }));

// Cold Jest builds lazily transform the RN list and icon modules on first render.
jest.setTimeout(20000);
const protocol = 'openai-chat-completions';
let tree: ReactTestRenderer;
let mounted = false;

const open = async (sessionId: string) => {
  mockRoute.params.sessionId = sessionId;
  await act(async () => { tree = renderer.create(<ChatScreen />); });
  mounted = true;
};

const leave = async () => {
  if (mounted) await act(async () => tree.unmount());
  mounted = false;
};

const until = async (ready: () => boolean) => {
  const deadline = Date.now() + 2000;
  while (!ready() && Date.now() < deadline) {
    await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 10)); });
  }
  expect(ready()).toBe(true);
};

const composer = () => tree.root.findByType(ChatComposer).props;
const press = async (label: string) => {
  const button = tree.root.findAll(node => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
  expect(button?.props.disabled).not.toBe(true);
  await act(async () => button.props.onPress());
};
const typeText = async (value: string) => {
  await act(async () => tree.root.findByType(TextInput).props.onChangeText(value));
};
const send = async (text: string) => {
  await typeText(text);
  await press('发送消息');
};
const streaming = () => tree.root.findAllByType(ChatStreamingBubble)[0]?.props.streamingText;
const rows = () => tree.root.findAllByType(ChatMessageRow);
const visible = (text: string) => tree.root.findAllByType(Text).some(node => String(node.props.children).includes(text));

beforeEach(() => {
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  jest.clearAllMocks();
});
afterEach(leave);

it.each([false, true])('rejoins a delayed local stream across navigation, Pi: %s', async agent => {
  const responses: ServerResponse[] = [];
  const server = await startEndpoint(response => {
    responses.push(response);
    response.write(sse({ choices: [{ delta: { content: 'half' } }] }));
  });
  try {
    const { runtime, config, aborted } = await createEndpointRuntime(server.baseUrl, protocol, agent);
    mockRuntime = runtime;
    const session = await runtime.createSession('fixture', config.id);
    await open(session.id);
    await send('A');
    await until(() => streaming() === 'half');
    await leave();
    expect(aborted).not.toHaveBeenCalled();
    await open(session.id);
    expect(streaming()).toBe('half');
    expect(composer().running).toBe(true);
    expect(rows()[0].props.failureMessage).toBeUndefined();
    await leave();
    await act(async () => {
      responses[0].end(reply(protocol, '-done'));
      await new Promise<void>(resolve => setTimeout(resolve, 35));
    });
    await open(session.id);
    await until(() => !composer().running && rows().length === 2);
    expect(rows()[1].props.item.content).toBe('half-done');
    expect(rows()[0].props.item.localTurn.outcome).toBe('completed');
    expect(responses).toHaveLength(1);
    expect(aborted).not.toHaveBeenCalled();
    expect(mockEnd).not.toHaveBeenCalled();
  } finally {
    await leave();
    await server.close();
  }
});

it('restores only the frozen Pi approval and never replays its tool on re-entry', async () => {
  let requests = 0;
  const server = await startEndpoint(response => {
    requests++;
    response.end(requests === 1 ? sse({ choices: [{ delta: { tool_calls: [{
      index: 0, id: 'c', type: 'function', function: { name: 'fixture', arguments: '{}' },
    }] }, finish_reason: 'tool_calls' }] }) : reply(protocol));
  });
  const tool = jest.fn(async () => {
    throw new ToolApprovalRequiredError({
      name: 'fixture', callId: 'c', invocationId: 'inv', arguments: '{}', message: 'Confirm fixture',
    });
  });
  const resolve = jest.fn(async () => ({ status: 'completed' as const, result: { content: 'ok' } }));
  try {
    const { runtime, config } = await createEndpointRuntime(server.baseUrl, protocol, true, {
      toolGateway: {
        listTools: async () => [{ name: 'fixture', description: 'fixture', parameters: { type: 'object' }, requiresApproval: true }],
        callTool: tool, resolveApproval: resolve,
      },
    });
    mockRuntime = runtime;
    const session = await runtime.createSession('fixture', config.id);
    await open(session.id);
    await send('A');
    await until(() => visible('Confirm fixture'));
    await leave();
    runtime.setAppState('inactive');
    runtime.setAppState('background');
    runtime.resolveToolApproval('inv', 'approved', 'stale-attempt');
    runtime.setAppState('active');
    await open(session.id);
    expect(resolve).not.toHaveBeenCalled();
    expect(tree.root.findByType(LocalAgentRunCard).props.approval?.invocationId).toBe('inv');
    expect(requests).toBe(1);
    // A manual decision can race with the AppState notification. It must
    // neither dispatch an effect in the background nor prompt a second time.
    runtime.setAppState('background');
    await press('批准工具调用');
    expect(resolve).not.toHaveBeenCalled();
    expect(requests).toBe(1);
    await act(async () => { runtime.setAppState('active'); });
    await until(() => !composer().running);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(requests).toBe(2);
    expect(tool).toHaveBeenCalledTimes(1);
    expect(rows()).toHaveLength(2);
    expect(mockEnd).not.toHaveBeenCalled();
  } finally {
    await leave();
    await server.close();
  }
});

describe.each([false, true])('a reattached generation with Pi=%s', agent => {
  it.each(['stop', 'disconnect', 'suspend'])('retains partial output and distinguishes %s', async mode => {
    const responses: ServerResponse[] = [];
    const server = await startEndpoint(response => {
      responses.push(response);
      response.write(sse({ choices: [{ delta: { content: 'half' } }] }));
    });
    try {
      const { runtime, config, aborted, consolidate } = await createEndpointRuntime(server.baseUrl, protocol, agent);
      mockRuntime = runtime;
      const cancel = jest.spyOn(runtime, 'cancelActiveRun');
      const session = await runtime.createSession('fixture', config.id);
      await open(session.id);
      await send('A');
      await until(() => streaming() === 'half');
      await leave();
      runtime.setAppState('inactive');
      runtime.setAppState('background');
      runtime.setAppState('active');
      await open(session.id);
      expect(streaming()).toBe('half');
      expect(aborted).not.toHaveBeenCalled();
      if (mode === 'stop') {
        await press('停止生成');
      } else if (mode === 'suspend') {
        runtime.setExecutionSuspended(true);
        runtime.setExecutionSuspended(false);
      } else {
        responses[0].destroy();
      }
      await until(() => !composer().running);
      const reason = mode === 'stop' ? 'cancelled' : mode === 'suspend' ? 'app-suspended' : 'interrupted';
      const check = () => {
        expect(rows()).toHaveLength(2);
        expect(rows()[0].props.item.localTurn.outcome).toBe(reason);
        expect(rows()[0].props.failureMessage).toContain(
          mode === 'stop' ? '已停止' : mode === 'suspend' ? '系统挂起' : '已中断',
        );
        expect(visible('点击重试')).toBe(true);
        expect(rows()[1].props.item.localIncomplete).toBe(true);
        expect(rows()[1].props.item.content).toBe('half');
      };
      check();
      await leave();
      await open(session.id);
      check();
      expect(responses).toHaveLength(1);
      // A network failure releases the socket with xhr.abort() too.
      expect(aborted).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledTimes(mode === 'stop' ? 1 : 0);
      expect(consolidate).not.toHaveBeenCalled();
      expect(mockEnd).not.toHaveBeenCalled();
    } finally {
      await leave();
      await server.close();
    }
  });
});

it('separates a late A reply, stale stop control and an active B in a reused route', async () => {
  const responses: ServerResponse[] = [];
  const server = await startEndpoint(response => {
    responses.push(response);
    response.write(sse({ choices: [{ delta: { content: responses.length === 1 ? 'a' : 'b' } }] }));
  });
  try {
    const { runtime, config, aborted } = await createEndpointRuntime(server.baseUrl, protocol, false);
    mockRuntime = runtime;
    const a = await runtime.createSession('first', config.id);
    const b = await runtime.createSession('second', config.id);
    await open(a.id);
    await send('A');
    await until(() => streaming() === 'a');
    const oldStop = composer().onStop;
    mockRoute.params.sessionId = b.id;
    await act(async () => tree.update(<ChatScreen />));
    expect(rows()).toHaveLength(0);
    await send('B');
    await until(() => streaming() === 'b');
    await act(async () => {
      responses[0].end(reply(protocol, '-done'));
      await new Promise<void>(resolve => setTimeout(resolve, 40));
    });
    expect((await runtime.getMessages(a.id))[1].content).toBe('a-done');
    await act(async () => oldStop());
    expect(streaming()).toBe('b');
    expect(aborted).not.toHaveBeenCalled();
    await press('停止生成');
    await until(() => !composer().running);
    expect(aborted).toHaveBeenCalledTimes(1);
    expect(rows().map(row => row.props.item.content)).toEqual(['B', 'b']);
    expect(responses).toHaveLength(2);
    expect(mockEnd).not.toHaveBeenCalled();
  } finally {
    await leave();
    await server.close();
  }
});
