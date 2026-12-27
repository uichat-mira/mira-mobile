import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { ChatComposer } from '../chat/ChatComposer';
import { ChatScreen } from './ChatScreen';

const mockAccount = { status: 'signed_in', account: { id: 'acct-a' } };
const mockParams = {
  source: 'cloud-pi', sessionId: 'app-a/thread', title: 'Thread',
  cloudAccountId: 'acct-a', providerName: 'App A',
};
const mockMarkRead = jest.fn(async () => undefined);
const mockClearRead = jest.fn(async () => undefined);
const mockGetWorkspace = jest.fn();
let mockFocused = true;
const agent = (attachments = false) => ({
  kind: 'cloud-pi',
  mobileAdapter: { models: false, memory: false, attachments, maxImages: 1, maxFileBytes: 2048 },
  getMessages: jest.fn(async () => []),
  getSession: jest.fn(async () => ({ title: 'Thread' })),
  listConversationModels: jest.fn(),
  selectConversationModel: jest.fn(),
  listMemory: jest.fn(),
  uploadAttachment: jest.fn<Promise<void>, [string, unknown, { signal: AbortSignal }]>(
    () => new Promise<void>(() => {}),
  ),
  sendMessage: jest.fn(),
  cancelActiveRun: jest.fn(),
});
let mockRuntime = agent();

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
  useRoute: () => ({ params: mockParams }),
  useFocusEffect: (effect: () => (() => void) | undefined) => {
    const { useEffect } = jest.requireActual('react') as typeof import('react');
    const focused = mockFocused;
    useEffect(() => focused ? effect() : undefined, [effect, focused]);
  },
}));
jest.mock('../cloud/cloudAccountStore', () => ({
  useCloudAccountStore: Object.assign(
    (select: (state: typeof mockAccount) => unknown) => select(mockAccount),
    { getState: () => mockAccount },
  ),
}));
jest.mock('../runtime/runtimeRegistry', () => ({
  runtimeRegistry: { runtimeForSession: () => mockRuntime },
}));
jest.mock('../mcp/desktopThreadWorkspace', () => ({
  desktopThreadWorkspaceService: { getBinding: () => mockGetWorkspace() },
}));
jest.mock('../store/threadReadStore', () => ({
  useThreadReadStore: (select: (state: unknown) => unknown) =>
    select({ markThreadRead: mockMarkRead, clearThread: mockClearRead }),
}));
jest.mock('../store/threadPinStore', () =>
  jest.requireActual('../test/sessionSurfaceTestKit').createSessionSurfacePinStoreMock());
jest.mock('../theme/ThemeContext', () =>
  jest.requireActual('../test/sessionSurfaceTestKit').createSessionSurfaceThemeMock());
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('lucide-react-native', () => ({
  ChevronLeft: () => null, Share2: () => null, MoreVertical: () => null,
}));
jest.mock('../chat/ChatComposer', () => ({ ChatComposer: () => null }));
jest.mock('../chat/ConversationMenu', () => ({ ConversationMenu: () => null }));
jest.mock('../chat/ConversationSearchBar', () => ({}));
jest.mock('../chat/ChatMessagePresentation', () => ({}));
jest.mock('../chat/ChatLoadingIndicators', () => ({ MessageHistorySkeleton: () => null }));
jest.mock('../chat/localRetryInteraction', () => ({}));
jest.mock('../chat/localTurnObservation', () => ({}));
jest.mock('../api/miraHostClient', () => ({}));
jest.mock('../local/localAttachmentStore', () => ({}));
jest.mock('../tools/toolGatewayClient', () => ({}));
jest.mock('../agent/LocalAgentRunCard', () => ({}));
jest.mock('../session/lastOpenedSession', () => ({}));
jest.mock('../share/ShareMessageSelector', () => ({ ShareMessageSelector: () => null }));
jest.mock('../share/shareCardLayout', () => ({}));
jest.mock('../share/shareCardModel', () => ({}));
jest.mock('../share/conversationShareCoordinator', () => ({ ConversationShareCoordinator: class {} }));
jest.mock('../haptics/haptics', () => ({ lightImpact: jest.fn() }));
jest.mock('../haptics/newAssistantMessageHaptics', () => ({
  AssistantMessageHapticsObserver: class { reset() {} observe() {} },
}));

const file = { id: 'attachment', kind: 'file', size: 10, name: 'draft.txt', mimeType: 'text/plain' };
describe('Cloud agent chat', () => {
  let tree: ReactTestRenderer;
  const composer = () => tree.root.findByType(ChatComposer).props;
  beforeEach(() => {
    mockParams.sessionId = 'app-a/thread';
    mockRuntime = agent();
    mockFocused = true;
    jest.clearAllMocks();
  });
  afterEach(async () => { await act(async () => { tree.unmount(); }); });

  it('opens and refocuses a dialog without requesting optional features', async () => {
    await act(async () => { tree = renderer.create(<ChatScreen />); });
    for (const focused of [false, true]) {
      mockFocused = focused;
      await act(async () => { tree.update(<ChatScreen />); });
    }
    expect(mockRuntime.getMessages).toHaveBeenCalledTimes(2);
    expect(composer().models).toBeUndefined();
    expect(composer().attachmentsEnabled).toBe(false);
    await act(async () => { composer().onAddAttachment(file); });
    expect(composer().attachments).toEqual([]);
    expect(mockRuntime.uploadAttachment).not.toHaveBeenCalled();
    expect(mockRuntime.listConversationModels).not.toHaveBeenCalled();
    expect(mockRuntime.listMemory).not.toHaveBeenCalled();
    expect(mockGetWorkspace).not.toHaveBeenCalled();
  });

  it('drops a delayed picker result and aborts uploads when the thread changes', async () => {
    mockRuntime = agent(true);
    await act(async () => { tree = renderer.create(<ChatScreen />); });
    const old = composer();
    await act(async () => { old.onChangeText('private draft'); old.onAddAttachment(file); });
    const [, , options] = mockRuntime.uploadAttachment.mock.calls[0];
    expect(options.signal.aborted).toBe(false);
    mockParams.sessionId = 'app-a/other';
    await act(async () => { tree.update(<ChatScreen />); });
    await act(async () => { old.onAddAttachment({ ...file, id: 'late' }); });
    expect(options.signal.aborted).toBe(true);
    expect(mockRuntime.uploadAttachment).toHaveBeenCalledTimes(1);
    expect(composer().value).toBe('');
    expect(composer().attachments).toEqual([]);
  });

  it('does not reload the old thread when its pending reply lands in another application', async () => {
    const previous = mockRuntime;
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    previous.sendMessage.mockResolvedValueOnce((async function* () {
      await pending;
      yield { type: 'text-delta', delta: 'private reply' };
      yield { type: 'finish', reason: 'stop' };
    })());
    await act(async () => { tree = renderer.create(<ChatScreen />); });
    await act(async () => { composer().onChangeText('private'); });
    const old = composer();
    await act(async () => { old.onSend(); });
    expect(previous.sendMessage).toHaveBeenCalledTimes(1);
    mockRuntime = agent();
    mockParams.sessionId = 'app-b/thread';
    await act(async () => { tree.update(<ChatScreen />); });
    await act(async () => { finish(); old.onSend(); old.onStop(); });
    expect(previous.getMessages).toHaveBeenCalledTimes(1);
    expect(previous.getSession).toHaveBeenCalledTimes(1);
    expect(previous.sendMessage).toHaveBeenCalledTimes(1);
    expect(previous.cancelActiveRun).not.toHaveBeenCalled();
    expect(mockRuntime.getMessages).toHaveBeenCalledTimes(1);
    expect(mockRuntime.sendMessage).not.toHaveBeenCalled();
    expect(composer().running).toBe(false);
    expect(composer().value).toBe('');
  });
});
