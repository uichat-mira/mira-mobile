import React from 'react';
import { Alert, AppState, DeviceEventEmitter, Text, TextInput } from 'react-native';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { launchImageLibrary } from 'react-native-image-picker';
import { pick } from '@react-native-documents/picker';
import { matchesImages, syntheticImage } from '../test/localProviderImages';
import type { ChatAttachment } from '../chat/chatAttachment';
import type { WireMessage } from '../test/localProviderEndpoint';
import type { ServerResponse } from 'node:http';
import { ChatScreen } from './ChatScreen';
import { ChatComposer } from '../chat/ChatComposer';
import { ChatMessageRow, ChatStreamingBubble } from '../chat/ChatMessagePresentation';
import { LocalAgentRunCard } from '../agent/LocalAgentRunCard';
import { ToolApprovalRequiredError, ToolGatewayError, type ToolGatewayClient } from '../tools/toolGatewayClient';
import { sse } from '../provider/openAiStandardClientTestSupport';
import { createEndpointRuntime, reply, startEndpoint } from '../test/localProviderEndpoint';
import type { LocalProviderRuntime } from '../runtime/localProviderRuntime';
import { originalTarget } from '../local/localRequestOrigin';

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
const mockFiles = new Map<string, string>();
let mockBeforeImageWrite: (() => Promise<void>) | undefined;
jest.mock('react-native-blob-util', () => ({
  __esModule: true, default: { fs: {
    dirs: { DocumentDir: '/fixture' },
    mkdir: async () => undefined,
    writeFile: async (path: string, data: string) => {
      await mockBeforeImageWrite?.();
      mockFiles.set(path, data);
    },
    readFile: async (path: string) => {
      if (!mockFiles.has(path)) throw new Error('Missing fixture');
      return mockFiles.get(path);
    },
    hash: async (path: string) => require('node:crypto').createHash('sha256')
      .update(mockFiles.get(path), 'base64').digest('hex'),
    exists: async (path: string) => [...mockFiles.keys()].some(key => key.startsWith(path)),
    unlink: async (path: string) => {
      for (const key of mockFiles.keys()) if (key.startsWith(path)) mockFiles.delete(key);
    },
  } },
}));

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

const red = syntheticImage('red', [230, 10, 10]);
const blue = syntheticImage('blue', [10, 10, 230]);
const green = syntheticImage('green', [10, 230, 10]);
const documentFixture: ChatAttachment = {
  id: 'doc', name: 'memo.txt', kind: 'file', mimeType: 'text/plain', size: 18, text: 'SYNTHETIC_DOCUMENT',
};

function queuePick(item: ChatAttachment) {
  if (item.kind === 'image') {
    (launchImageLibrary as jest.Mock).mockResolvedValueOnce({
      assets: [{ base64: item.dataUrl?.split(',')[1], fileName: item.name, type: item.mimeType, fileSize: item.size }],
    });
  } else {
    const path = '/source/' + item.name;
    mockFiles.set(path, item.text ?? '');
    (pick as jest.Mock).mockResolvedValueOnce([{
      name: item.name, type: item.mimeType, size: item.size, uri: 'file://' + path,
    }]);
  }
}

async function addAttachment(item: ChatAttachment) {
  queuePick(item);
  const before = composer().attachments.length;
  await press('添加附件');
  await press(item.kind === 'image' ? '图片' : '文件');
  expect(composer().attachments.length).toBe(before + 1);
}

async function retry(twice = false, originalText?: string) {
  const scope = originalText === undefined ? tree.root : rows().find(row => row.props.item.content === originalText)!;
  let button = scope.findAllByType(Text).find(node => node.props.children === '点击重试');
  while (button && !button.props.onPress) button = button.parent ?? undefined;
  expect(button).toBeDefined();
  await act(async () => {
    button?.props.onPress();
    if (twice) button?.props.onPress();
  });
}

function hasText(user: WireMessage, fragment: string) {
  return typeof user.content === 'string'
    ? user.content.includes(fragment) : user.content.some(part => part.text?.includes(fragment));
}

describe('local attachment retry through the composer', () => {
  beforeEach(() => {
    mockFiles.clear();
    (launchImageLibrary as jest.Mock).mockReset();
    (pick as jest.Mock).mockReset();
    jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, actions) => {
      actions?.at(-1)?.onPress?.();
    });
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it.each([
    { label: 'two images and text', text: 'A', items: [red, blue] },
    { label: 'images only', text: '', items: [red, blue] },
    { label: 'file only', text: '', items: [documentFixture] },
    { label: 'file and text', text: 'A', items: [documentFixture] },
    { label: 'ordered mixed parts', text: 'A', items: [red, documentFixture, blue] },
  ])('retries $label exactly once and keeps a new draft', async ({ text, items }) => {
    const users: WireMessage[] = [];
    const server = await startEndpoint((response, body) => {
      users.push(body.messages!.filter(item => item.role === 'user').at(-1)!);
      if (users.length === 1) response.writeHead(422).end();
      else response.end(reply(protocol));
    });
    try {
      const { runtime, config, store } = await createEndpointRuntime(server.baseUrl, protocol, false);
      mockRuntime = runtime;
      const session = await runtime.createSession('fixture', config.id);
      await open(session.id);
      for (const item of items) await addAttachment(item);
      await send(text);
      await until(() => !composer().running && visible('点击重试'));
      const index = await store.get('mira.local-provider.sessions.v1');
      expect(index?.includes('base64,')).toBe(false);
      expect(index?.includes(documentFixture.text!)).toBe(false);
      if (items.includes(documentFixture)) expect(visible(documentFixture.name)).toBe(true);
      await typeText('draft-C');
      await addAttachment(green);
      const draftId = composer().attachments[0].id;
      const input = tree.root.findByType(TextInput);
      await retry(true);
      await until(() => !composer().running);
      expect(users.length).toBe(2);
      // Report only the match, never the raw payload.
      expect(JSON.stringify(users[1]) === JSON.stringify(users[0])).toBe(true);
      expect(rows()).toHaveLength(2);
      expect(rows()[1].props.item.localReplyTo).toBe(rows()[0].props.item.id);
      expect(composer().value).toBe('draft-C');
      expect(tree.root.findByType(TextInput) === input).toBe(true);
      expect(composer().attachments[0].id).toBe(draftId);
    } finally {
      await leave();
      await server.close();
    }
  });

  it.each(['confirm', 'dismiss', 'unmount', 'unfocused', 'background'])(
    'keeps the native draft selection across a retry prompt (%s)', async mode => {
      let calls = 0;
      const server = await startEndpoint(response => {
        if (++calls === 1) response.writeHead(413).end();
        else response.end(reply(protocol));
      });
      try {
        const { runtime, config } = await createEndpointRuntime(server.baseUrl, protocol, true);
        mockRuntime = runtime;
        const session = await runtime.createSession('fixture', config.id);
        await open(session.id);
        await addAttachment(red);
        await send('');
        await until(() => !composer().running && visible('点击重试'));
        await typeText('draft-C');
        const input = tree.root.findByType(TextInput);
        const native = input.instance as TextInput;
        native.isFocused = jest.fn(() => mode !== 'unfocused');
        native.focus = jest.fn();
        native.blur = jest.fn();
        native.setSelection = jest.fn();
        await act(async () => {
          if (mode !== 'unfocused') input.props.onFocus();
          input.props.onSelectionChange?.({ nativeEvent: { selection: { start: 2, end: 4 } } });
        });
        let dismiss: (() => void) | undefined;
        jest.mocked(Alert.alert).mockImplementationOnce((_title, _detail, actions) => {
          // A system alert hides the keyboard even though the user did not
          // finish editing the next message. No model reply has arrived yet.
          DeviceEventEmitter.emit('keyboardDidHide', {
            endCoordinates: { screenX: 0, screenY: 800, width: 360, height: 0 },
            duration: 0, easing: 'keyboard',
          });
          dismiss = () => actions?.at(mode === 'confirm' ? -1 : 0)?.onPress?.();
        });
        await retry();
        await until(() => Boolean(dismiss));
        if (mode === 'unmount') await leave();
        if (mode === 'background') {
          Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true });
        }
        await act(async () => { dismiss?.(); });
        if (mounted) await until(() => !composer().running);
        if (mode === 'confirm' || mode === 'dismiss') {
          expect(native.blur).not.toHaveBeenCalled();
          expect(native.focus).toHaveBeenCalledTimes(1);
          expect(native.setSelection).toHaveBeenCalledWith(2, 4);
          expect(composer().value).toBe('draft-C');
        } else {
          expect(native.focus).not.toHaveBeenCalled();
          expect(native.setSelection).not.toHaveBeenCalled();
        }
        expect(calls).toBe(mode === 'confirm' ? 2 : 1);
      } finally {
        await leave();
        await server.close();
      }
    },
  );

  it('preserves the cursor host and draft across a plain local retry', async () => {
    let calls = 0;
    const server = await startEndpoint(response => {
      if (++calls === 1) response.writeHead(400).end();
      else response.end(reply(protocol));
    });
    try {
      const { runtime, config } = await createEndpointRuntime(server.baseUrl, protocol, false);
      mockRuntime = runtime;
      const session = await runtime.createSession('fixture', config.id);
      await open(session.id);
      await send('A');
      await until(() => !composer().running && visible('点击重试'));
      await typeText('draft-C');
      const input = tree.root.findByType(TextInput);
      await retry();
      await until(() => calls === 2 && !composer().running);
      expect(composer().value).toBe('draft-C');
      expect(tree.root.findByType(TextInput) === input).toBe(true);
    } finally {
      await leave();
      await server.close();
    }
  });

  it.each([
    ['openai-chat-completions', false],
    ['openai-chat-completions', true],
    ['openai-responses', false],
    ['openai-responses', true],
  ] as const)('reattaches A after restart without including B or draft C, %s Pi=%s', async (wire, agent) => {
    const turns: WireMessage[][] = [];
    let third!: ServerResponse;
    const server = await startEndpoint((response, body) => {
      turns.push((body.messages ?? body.input ?? []).filter(item => item.role === 'user'));
      if (turns.length === 1) response.writeHead(400).end();
      else if (turns.length === 2) response.end(reply(wire, 'answer-B'));
      else third = response;
    });
    try {
      const { runtime, config, store } = await createEndpointRuntime(server.baseUrl, wire, agent);
      mockRuntime = runtime;
      const session = await runtime.createSession('fixture', config.id);
      await open(session.id);
      await addAttachment(red);
      await addAttachment(blue);
      await send('question-A');
      await until(() => !composer().running && visible('点击重试'));
      const originalId = rows()[0].props.item.id;
      await leave();
      mockRuntime = (await createEndpointRuntime(server.baseUrl, wire, agent, { store })).runtime;
      await open(session.id);
      expect(visible('点击重试')).toBe(true);
      await send('question-B');
      await until(() => turns.length === 2 && !composer().running);
      expect(turns[1].some(item => Array.isArray(item.content) && item.content.some(part => part.image_url))).toBe(false);
      const before = await mockRuntime.getMessages(session.id);
      await typeText('draft-C');
      await addAttachment(green);
      const draftId = composer().attachments[0].id;
      const input = tree.root.findByType(TextInput);
      await retry(true);
      await until(() => turns.length === 3);
      expect(tree.root.findByType(TextInput) === input).toBe(true);
      expect(input.props.editable).toBe(true);
      expect(composer().value).toBe('draft-C');
      expect(composer().attachments[0].id).toBe(draftId);
      expect(turns[2].length).toBe(1);
      expect(hasText(turns[2][0], 'question-A')).toBe(true);
      expect(matchesImages(turns[2][0], wire, [red, blue])).toBe(true);
      expect(JSON.stringify(turns[2]) === JSON.stringify(turns[0])).toBe(true);
      expect(Alert.alert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('synthetic'), expect.any(Array), expect.any(Object));
      third.end(reply(wire, 'answer-A'));
      await until(() => !composer().running);
      const history = await mockRuntime.getMessages(session.id);
      expect(history.length).toBe(4);
      expect(history[0].id).toBe(originalId);
      expect(history[0].localTurn?.outcome).toBe('completed');
      expect(history[1]).toMatchObject({ localReplyTo: originalId, content: 'answer-A' });
      expect(history.slice(2)).toEqual(before.slice(1));
      expect(composer().value).toBe('draft-C');
      expect(composer().attachments[0].id).toBe(draftId);
      expect(turns.length).toBe(3);
    } finally {
      await leave();
      await server.close();
    }
  });

  it.each(['missing image', 'changed image', 'text after restart'])('requires exact replacement for %s', async mode => {
    const file = mode === 'text after restart';
    const turns: WireMessage[] = [];
    const server = await startEndpoint((response, body) => {
      turns.push(body.messages!.filter(message => message.role === 'user').at(-1)!);
      if (turns.length === 1) response.writeHead(400).end();
      else response.end(reply(protocol));
    });
    try {
      const { runtime, config, store } = await createEndpointRuntime(server.baseUrl, protocol, false);
      mockRuntime = runtime;
      const session = await runtime.createSession('fixture', config.id);
      await open(session.id);
      const missing = file ? documentFixture : blue;
      if (!file) await addAttachment(red);
      await addAttachment(missing);
      await send('');
      await until(() => !composer().running && visible('点击重试'));
      const path = [...mockFiles.keys()].find(key => key.includes('/1-'));
      if (!file) {
        expect(path).toBeDefined();
        if (mode === 'missing image') mockFiles.delete(path!);
        else mockFiles.set(path!, green.dataUrl!.split(',')[1]);
      }
      await leave();
      mockRuntime = (await createEndpointRuntime(server.baseUrl, protocol, false, { store })).runtime;
      await open(session.id);
      if (file) expect(visible(documentFixture.name)).toBe(true);
      await typeText('draft-C');
      queuePick(file ? { ...documentFixture, text: 'WRONG_DOCUMENT_123' } : { ...green, name: blue.name });
      await retry();
      await until(() => !composer().running);
      expect(turns.length).toBe(1);
      expect(Alert.alert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining(missing.name), expect.any(Array), expect.any(Object));
      queuePick(missing);
      await retry();
      await until(() => turns.length === 2 && !composer().running);
      expect(JSON.stringify(turns[1]) === JSON.stringify(turns[0])).toBe(true);
      expect(composer().value).toBe('draft-C');
      expect((await store.get('mira.local-provider.sessions.v1'))?.includes(documentFixture.text!)).toBe(false);
    } finally {
      await leave();
      await server.close();
    }
  });
  it.each(['model', 'protocol', 'service', 'missing key', 'rotated key', 'decline', 'during confirmation'])(
    'does not silently retry attachments after a target or consent change: %s', async change => {
      let calls = 0;
      const server = await startEndpoint(response => {
        calls++;
        response.writeHead(413).end();
      });
      try {
        const { runtime, config, configStore, credentialStore, store } = await createEndpointRuntime(server.baseUrl, protocol, false);
        mockRuntime = runtime;
        const session = await runtime.createSession('fixture', config.id);
        await open(session.id);
        await addAttachment(red);
        await send('question-A');
        await until(() => !composer().running && visible('点击重试'));
        const [first] = await runtime.getMessages(session.id);
        if (change === 'model') await configStore.save([{ ...config, model: 'changed' }]);
        if (change === 'protocol') await configStore.save([{ ...config, protocol: 'openai-responses' }]);
        if (change === 'service') {
          await configStore.save([config, { ...config, id: 'second' }]);
          await credentialStore.save('second', 'other-credential');
          await runtime.selectLocalProviderModel(session.id, 'second');
        }
        if (change === 'missing key') await credentialStore.clear(config.id);
        if (change === 'rotated key') await credentialStore.save(config.id, 'different-credential');
        if (change === 'rotated key' || change === 'decline') {
          jest.mocked(Alert.alert).mockImplementationOnce((_title, _message, actions) => actions?.[0].onPress?.());
        }
        if (change === 'during confirmation') {
          jest.mocked(Alert.alert).mockImplementationOnce((_title, _message, actions) => {
            credentialStore.save(config.id, 'different-credential').then(() => actions?.at(-1)?.onPress?.());
          });
        }
        await typeText('draft-C');
        await retry(true);
        await until(() => !composer().running);
        expect(calls).toBe(1);
        if (change === 'rotated key' || change === 'decline' || change === 'during confirmation') {
          expect(jest.mocked(Alert.alert).mock.calls.some(([, message]) =>
            message?.includes('凭据') && message.includes('synthetic') && message.includes('127.0.0.1'),
          )).toBe(true);
        } else {
          expect(visible(change === 'missing key' ? 'API Key' : '原服务')).toBe(true);
        }
        expect(composer().value).toBe('draft-C');
        expect(rows()[0].props.failureMessage).toContain('413');
        expect((await runtime.getMessages(session.id))[0].localTurn).toEqual(first.localTurn);
        expect((await store.get('mira.local-provider.sessions.v1'))?.includes('different-credential')).toBe(false);
      } finally {
        await leave();
        await server.close();
      }
    },
  );
  it('restores an unsent attachment draft when credential preflight fails before the first write', async () => {
    let count = 0;
    const server = await startEndpoint(response => { count++; response.end(reply(protocol)); });
    try {
      const { runtime, config, credentialStore } = await createEndpointRuntime(server.baseUrl, protocol, false);
      mockRuntime = runtime;
      const session = await runtime.createSession('fixture', config.id);
      await open(session.id);
      await addAttachment(blue);
      const original = composer().attachments[0].id;
      await credentialStore.clear(config.id);
      await send('unsent');
      await until(() => !composer().running);
      expect(count).toBe(0);
      expect(rows().length).toBe(0);
      expect(composer().value).toBe('unsent');
      expect(composer().attachments[0].id).toBe(original);
      expect(visible('API Key')).toBe(true);
    } finally {
      await leave();
      await server.close();
    }
  });
});

it('does not offer replay or claim the tool stopped when a cancelled Pi call is uncertain', async () => {
  let requests = 0;
  const server = await startEndpoint(response => {
    requests++;
    response.end(sse({ choices: [{ delta: { tool_calls: [{
      index: 0, id: 'c', type: 'function', function: { name: 'fixture', arguments: '{}' },
    }] }, finish_reason: 'tool_calls' }] }));
  });
  let calls = 0;
  const callTool: ToolGatewayClient['callTool'] = (_request, options) => new Promise((_resolve, reject) => {
    calls++;
    options?.signal?.addEventListener('abort', () =>
      reject(new ToolGatewayError('TOOL_EXECUTION_UNCERTAIN', 'uncertain fixture')));
  });
  try {
    const { runtime, config, consolidate } = await createEndpointRuntime(server.baseUrl, protocol, true, {
      toolGateway: {
        listTools: async () => [{ name: 'fixture', description: 'fixture', parameters: { type: 'object' } }],
        callTool,
      },
    });
    mockRuntime = runtime;
    const session = await runtime.createSession('fixture', config.id);
    await open(session.id);
    await send('A');
    await until(() => calls === 1);
    await leave();
    await open(session.id);
    await press('停止生成');
    await until(() => !composer().running);
    expect(rows()[0].props.item.localTurn.outcome).toBe('tool-uncertain');
    expect(tree.root.findByType(LocalAgentRunCard).props.phase).toBe('error');
    expect(visible('点击重试')).toBe(false);
    await leave();
    await open(session.id);
    expect(visible('点击重试')).toBe(false);
    expect(visible('可能已生效')).toBe(true);
    expect(requests).toBe(1);
    expect(calls).toBe(1);
    expect(consolidate).not.toHaveBeenCalled();
  } finally {
    await leave();
    await server.close();
  }
});


it('keeps the original A history when an earlier failed X succeeds later', async () => {
  const requests: WireMessage[][] = [];
  const server = await startEndpoint((response, body) => {
    requests.push(body.messages!);
    if (requests.length <= 2) response.writeHead(503).end();
    else response.end(reply(protocol, requests.length === 3 ? 'answer-X' : 'answer-A'));
  });
  try {
    const { runtime, config, store } = await createEndpointRuntime(server.baseUrl, protocol, false);
    mockRuntime = runtime;
    const session = await runtime.createSession('fixture', config.id);
    await open(session.id);
    await send('X');
    await until(() => requests.length === 1 && !composer().running);
    await send('A');
    await until(() => requests.length === 2 && !composer().running);
    await retry(false, 'X');
    await until(() => requests.length === 3 && !composer().running);
    await leave();
    mockRuntime = (await createEndpointRuntime(server.baseUrl, protocol, false, { store })).runtime;
    await open(session.id);
    await retry(false, 'A');
    await until(() => requests.length === 4 && !composer().running);
    const context = (messages: WireMessage[]) => messages.filter(message => message.role !== 'system');
    expect(context(requests[3])).toEqual(context(requests[1]));
    await send('new');
    await until(() => requests.length === 5 && !composer().running);
    expect(context(requests[4]).map(message => message.content)).toEqual(['X', 'answer-X', 'A', 'answer-A', 'new']);
    expect((await store.get('mira.local-provider.sessions.v1'))?.includes('historyMessageIds')).toBe(false);
  } finally {
    await leave();
    await server.close();
  }
});

it('keeps the possible tool effect warning after a retry fails before any tool', async () => {
  let requests = 0;
  const server = await startEndpoint(response => {
    requests++;
    if (requests === 1) response.end(sse({ choices: [{ delta: { tool_calls: [{
      index: 0, id: 'c', type: 'function', function: { name: 'fixture', arguments: '{}' },
    }] }, finish_reason: 'tool_calls' }] }));
    else response.writeHead(503).end();
  });
  const callTool = jest.fn(async () => ({ content: 'ok' }));
  const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, actions) => {
    actions?.at(-1)?.onPress?.();
  });
  try {
    const { runtime, config } = await createEndpointRuntime(server.baseUrl, protocol, true, {
      toolGateway: {
        listTools: async () => [{ name: 'fixture', description: 'fixture', parameters: { type: 'object' } }],
        callTool,
      },
    });
    mockRuntime = runtime;
    const session = await runtime.createSession('fixture', config.id);
    await open(session.id);
    await send('A');
    await until(() => requests === 2 && !composer().running);
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(rows()[0].props.item.localTurn.toolActivity).toBe(true);
    await retry();
    await until(() => requests === 3 && !composer().running);
    expect(alert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('上次操作可能已经生效'), expect.any(Array), expect.any(Object));
    alert.mockClear();
    alert.mockImplementation((_title, _message, actions) => actions?.[0]?.onPress?.());
    await retry();
    await until(() => !composer().running);
    expect(alert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('上次操作可能已经生效'), expect.any(Array), expect.any(Object));
    expect(requests).toBe(3);
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(rows()[0].props.item.localTurn.toolActivity).toBe(true);
  } finally {
    alert.mockRestore();
    await leave();
    await server.close();
  }
});

it('does not let delayed image preparation from A interrupt a newer Pi run in B', async () => {
  let preparingImage = false;
  let releaseImage!: () => void;
  const imageGate = new Promise<void>(resolve => { releaseImage = resolve; });
  mockBeforeImageWrite = async () => {
    preparingImage = true;
    await imageGate;
  };
  const responses: ServerResponse[] = [];
  const server = await startEndpoint(response => {
    responses.push(response);
    if (responses.length === 1) response.write(sse({ choices: [{ delta: { content: 'B-half' } }] }));
    else response.end(reply(protocol, 'late A'));
  });
  try {
    const { runtime, config, aborted } = await createEndpointRuntime(server.baseUrl, protocol, true);
    mockRuntime = runtime;
    const a = await runtime.createSession('first', config.id);
    const b = await runtime.createSession('second', config.id);
    await open(a.id);
    await addAttachment(red);
    await send('A');
    await until(() => preparingImage && composer().running);
    await press('返回');
    await leave();
    await open(b.id);
    await send('B');
    await until(() => streaming() === 'B-half');
    await act(async () => releaseImage());
    // Wait until the delayed turn settles, keeping B's transport in flight.
    let aSettled = false;
    const deadline = Date.now() + 2000;
    while (!aSettled && Date.now() < deadline) {
      await act(async () => {
        aSettled = Boolean((await runtime.getMessages(a.id))[0]?.localTurn?.outcome &&
          (await runtime.getMessages(a.id))[0]?.localTurn?.outcome !== 'unknown');
        if (!aSettled) await new Promise<void>(resolve => setTimeout(resolve, 10));
      });
    }
    expect(aSettled).toBe(true);
    expect(aborted).not.toHaveBeenCalled();
    expect(responses).toHaveLength(1);
    expect(streaming()).toBe('B-half');
    expect((await runtime.getMessages(a.id))[0].localTurn?.outcome).toBe('interrupted');
    await act(async () => { responses[0].end(reply(protocol, '-done')); });
    await until(() => !composer().running);
    expect(rows()[1].props.item.content).toBe('B-half-done');
  } finally {
    mockBeforeImageWrite = undefined;
    releaseImage();
    await leave();
    await server.close();
  }
});


it('keeps the unknown-outcome warning after a cold restart retry is rejected', async () => {
  let requests = 0;
  const server = await startEndpoint(response => {
    requests++;
    response.writeHead(503).end();
  });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, actions) => {
    actions?.at(-1)?.onPress?.();
  });
  try {
    const { runtime, config, repository, store } = await createEndpointRuntime(server.baseUrl, protocol, true);
    const session = await runtime.createSession('fixture', config.id);
    // The exact durable state left by process death after reserving the turn
    // and before recording its outcome. No tool execution is asserted.
    await repository.beginTurn(session.id, {
      id: 'cold-A', role: 'user', content: 'A', timestamp: new Date(),
      localRequest: { ...originalTarget(config), attachments: [], historyMessageIds: [] },
    }, 'unfinished-attempt');
    mockRuntime = (await createEndpointRuntime(server.baseUrl, protocol, true, { store })).runtime;
    await open(session.id);
    await until(() => visible('点击重试'));
    expect(rows()[0].props.item.localTurn.outcome).toBe('unknown');
    expect(rows()[0].props.item.localTurn.toolActivity).toBeUndefined();
    await retry();
    await until(() => requests === 1 && !composer().running);
    expect(alert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('上次操作可能已经生效'), expect.any(Array), expect.any(Object));
    alert.mockClear();
    alert.mockImplementation((_title, _message, actions) => actions?.[0]?.onPress?.());
    await retry();
    await until(() => !composer().running);
    expect(alert).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('上次操作可能已经生效'), expect.any(Array), expect.any(Object));
    expect(requests).toBe(1);
  } finally {
    alert.mockRestore();
    await leave();
    await server.close();
  }
});
