import React from 'react';
import { Alert, AppState, Image } from 'react-native';
import type { ReactTestRenderer } from 'react-test-renderer';
import renderer, { act } from 'react-test-renderer';

import { CustomDrawer } from './CustomDrawer';
import { useCloudAccountStore, type CloudAccountStatus } from '../cloud/cloudAccountStore';
import { useDesktopConnectionStore } from '../connectivity/desktopConnectionAuthority';
import { CLOUD_APP_ENTRY_FALLBACK_NAME } from '../cloud/cloudAppEntry';
import { loadPluginBrandIcon } from '../screens/pluginBrandIcon';

// Use the real Zustand subscription path. Only remote OAuth I/O is isolated;
// a hand-crafted selector mock would miss an open drawer that stops updating.
jest.mock('../cloud/cloudAuthService', () => ({
  CloudAuthServiceError: class CloudAuthServiceError extends Error {},
  cloudAuthService: {
    restoreSession: jest.fn(),
    beginSignIn: jest.fn(),
    cancelPendingSignIn: jest.fn(),
    completeSignIn: jest.fn(),
    logout: jest.fn(),
    listDevices: jest.fn(),
    revokeDevice: jest.fn(),
  },
}));

const mockNavigate = jest.fn();
const mockResolveAgents = jest.fn();
let mockSelectedKey: string | undefined;
const mockClearAgents = jest.fn(() => { mockSelectedKey = undefined; });
const mockValues = new Map<string, string>();
const mockSaveChoice = jest.fn(async (key: string, value: string) => { mockValues.set(key, value); });

jest.mock('../cloud/secureStorage', () => ({
  ...jest.requireActual('../cloud/secureStorage'),
  requireNativeSecureCredentialModule: () => ({
    get: async (key: string) => mockValues.get(key) ?? null,
    set: mockSaveChoice,
  }),
}));

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
}));

jest.mock('../screens/pluginBrandIcon', () => ({
  loadPluginBrandIcon: jest.fn(),
}));

const mockListSessions = jest.fn<Promise<unknown[]>, []>(async () => []);
const mockCanDeleteSession = jest.fn(async () => true);

jest.mock('../api/miraHostClient', () => ({
  miraHostClient: {
    createSession: jest.fn(),
    canDeleteSession: () => mockCanDeleteSession(),
  },
}));

jest.mock('../cloud/cloudRemoteBusiness', () => ({
  cloudRemoteBusinessClient: {
    createThread: jest.fn(),
    reset: jest.fn(),
  },
}));

jest.mock('../settings/generalSettings', () => ({
  DEFAULT_GENERAL_SETTINGS: { defaultSessionSource: 'ask' },
  loadGeneralSettings: jest.fn(async () => ({
    defaultSessionSource: 'remote-host',
  })),
}));

jest.mock('../runtime/runtimeRegistry', () => ({
  runtimeRegistry: {
    listSessions: () => mockListSessions(),
    clearCloudPiAgents: () => mockClearAgents(),
    cloudPiRuntimeFor: (key: string) => key === mockSelectedKey ? {} : null,
    refreshCloudPiAgents: async (force: boolean) => {
      const state = await mockResolveAgents(force);
      if (state?.status === 'ready') {
        const { getSelectedCloudAgent } = require('../cloud/cloudAgentSelection');
        const { mobileAgentKey } = require('../cloud/mobileAgentAdapter');
        const entry = await getSelectedCloudAgent(state.accountId, state.agents);
        mockSelectedKey = entry && mobileAgentKey(entry);
      }
      return state;
    },
  },
}));

jest.mock('../theme/ThemeContext', () => {
  const { createSessionSurfaceThemeMock } = jest.requireActual(
    '../test/sessionSurfaceTestKit',
  );
  return createSessionSurfaceThemeMock();
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('../connectivity/RemoteDiagnosticNotice', () => ({
  RemoteDiagnosticNotice: () => null,
}));
jest.mock('./SessionKindIcon', () => ({
  SessionKindIcon: () => null,
  getSessionVisualKindLabel: () => '普通对话',
}));
jest.mock('../hooks/useRoleNameMap', () => ({ useRoleNameMap: () => ({}) }));
jest.mock('lucide-react-native', () => ({
  Check: () => null,
  Clock: () => null,
  Cloud: () => null,
  FolderKanban: () => null,
  FolderOpen: () => null,
  Grid3x3: () => null,
  Image: () => null,
  Monitor: () => null,
  Search: () => null,
  Smartphone: () => null,
  SquarePen: () => null,
  User: () => null,
}));

jest.mock('../store/threadPinStore', () => {
  const { createSessionSurfacePinStoreMock } = jest.requireActual(
    '../test/sessionSurfaceTestKit',
  );
  return createSessionSurfacePinStoreMock({
    'thread-pinned': '2026-08-28T00:00:00.000Z',
  });
});

jest.mock('../store/threadReadStore', () => {
  const { createSessionSurfaceReadStoreMock } = jest.requireActual(
    '../test/sessionSurfaceTestKit',
  );
  return createSessionSurfaceReadStoreMock();
});

jest.mock('../connectivity/remoteConnectionDiagnostics', () => ({
  classifySessionLoadFailure: jest.fn(async () => ({
    kind: 'host_unreachable',
    title: '暂时无法连接 Mira Desktop',
    message: 'unavailable',
    primaryAction: { kind: 'retry', label: '重试' },
  })),
}));

const session = (id: string, title: string, updatedAt: string) => ({
  id,
  title,
  updatedAt: new Date(updatedAt),
  source: 'remote-host' as const,
});

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const renderDrawer = async (
  onClose: () => void = jest.fn(),
): Promise<ReactTestRenderer> => {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<CustomDrawer onClose={onClose} />);
  });
  await flush();
  return tree;
};

const setCloudAccount = (
  status: CloudAccountStatus,
  account: { id: string; username: string } | null,
) => {
  useCloudAccountStore.setState({ status, account, initialized: true });
};

const collectText = (tree: ReactTestRenderer): string[] =>
  tree.root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => node.children.filter((child) => typeof child === 'string'))
    .map((child) => String(child));

beforeEach(() => {
  mockResolveAgents.mockReset().mockResolvedValue({ status: 'empty' });
  jest.mocked(loadPluginBrandIcon).mockReset().mockResolvedValue(null);
  jest.mocked(AppState.addEventListener).mockImplementation(() => ({ remove: jest.fn() }));
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    writable: true,
    value: 'active',
  });
});

describe('CustomDrawer session collection', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
    mockListSessions.mockReset();
    mockCanDeleteSession.mockReset();
    mockCanDeleteSession.mockResolvedValue(true);
    setCloudAccount('signed_out', null);
    useDesktopConnectionStore.setState({ mode: 'none', hydrated: true });
  });

  it('groups pinned threads above recent threads', async () => {
    mockListSessions.mockResolvedValue([
      session('thread-recent', '最近会话', '2026-08-28T00:10:00.000Z'),
      session('thread-pinned', '置顶会话', '2026-08-28T00:05:00.000Z'),
    ]);

    const tree = await renderDrawer();
    const texts = collectText(tree);

    expect(texts.indexOf('置顶')).toBeLessThan(texts.indexOf('最近'));
    expect(texts).toContain('置顶会话');
    expect(texts).toContain('最近会话');
    await act(async () => tree.unmount());
  });

  it('does not turn a Remote collection failure into an empty drawer', async () => {
    mockListSessions.mockRejectedValue(new Error('unreachable'));

    const tree = await renderDrawer();
    const texts = collectText(tree);

    expect(texts).not.toContain('暂无会话');
    await act(async () => tree.unmount());
  });

  it('shows the empty hint when the collection is genuinely empty', async () => {
    mockListSessions.mockResolvedValue([]);

    const tree = await renderDrawer();
    expect(collectText(tree)).toContain('暂无会话');
    await act(async () => tree.unmount());
  });
});

describe('CustomDrawer Cloud account entry', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
    mockListSessions.mockReset();
    mockListSessions.mockResolvedValue([]);
    mockCanDeleteSession.mockReset();
    mockCanDeleteSession.mockResolvedValue(true);
    setCloudAccount('signed_out', null);
    useDesktopConnectionStore.setState({ mode: 'none', hydrated: true });
  });

  it('replaces the static M placeholder with an explicit signed-out entry', async () => {
    const tree = await renderDrawer();
    const texts = collectText(tree);

    expect(texts).toContain('未登录');
    expect(texts).not.toContain('M');
    await act(async () => tree.unmount());
  });

  it('opens the existing CloudAccount screen when the entry is pressed', async () => {
    setCloudAccount('signed_in', { id: 'account-alice', username: 'alice' });
    const onClose = jest.fn();
    const tree = await renderDrawer(onClose);

    const entry = tree.root.findAll(
      node =>
        node.props.testID === 'drawer-account-entry' &&
        typeof node.props.onPress === 'function',
    )[0];
    expect(entry.props.accessibilityRole).toBe('button');
    expect(entry.props.accessibilityLabel).toContain('alice');

    await act(async () => entry.props.onPress());

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('CloudAccount');
    await act(async () => tree.unmount());
  });

  it('shows the verified identity and initial when signed in', async () => {
    setCloudAccount('signed_in', { id: 'account-alice', username: 'alice' });
    const tree = await renderDrawer();
    const texts = collectText(tree);

    expect(texts).toContain('alice');
    expect(texts).toContain('A');
    await act(async () => tree.unmount());
  });

  it('keeps the identity but marks a Cloud outage as an interruption', async () => {
    setCloudAccount('cloud_unavailable', {
      id: 'account-alice',
      username: 'alice',
    });
    const tree = await renderDrawer();
    const texts = collectText(tree);

    expect(texts).toContain('alice');
    expect(texts).toContain('Cloud 连接中断');
    expect(texts).not.toContain('未登录');
    await act(async () => tree.unmount());
  });

  it('drops the previous account when the Cloud session is rejected', async () => {
    setCloudAccount('session_rejected', {
      id: 'account-alice',
      username: 'alice',
    });
    const tree = await renderDrawer();
    const texts = collectText(tree);

    expect(texts).toContain('登录已失效');
    expect(texts).not.toContain('alice');
    await act(async () => tree.unmount());
  });

  it('does not flash a default identity while Cloud state is loading', async () => {
    setCloudAccount('loading', null);
    const tree = await renderDrawer();
    const texts = collectText(tree);

    expect(texts).toContain('检查中');
    expect(texts).not.toContain('未登录');
    expect(texts).not.toContain('M');
    await act(async () => tree.unmount());
  });

  it('truncates a long username without displacing the chat action', async () => {
    const username = 'a-very-long-cloud-username-that-needs-ellipsis';
    setCloudAccount('signed_in', { id: 'account-long', username });
    const tree = await renderDrawer();

    const name = tree.root.findAll(
      node => node.props.children === username && node.props.numberOfLines === 1,
    );
    expect(name.length).toBeGreaterThan(0);
    expect(
      tree.root.findAll(node => node.props.accessibilityLabel === '聊天').length,
    ).toBeGreaterThan(0);
    await act(async () => tree.unmount());
  });

  it('switches the visible identity immediately after an account change', async () => {
    setCloudAccount('signed_in', { id: 'account-alice', username: 'alice' });
    const onClose = jest.fn();
    const tree = await renderDrawer(onClose);
    expect(collectText(tree)).toContain('alice');

    await act(async () => {
      setCloudAccount('signed_in', { id: 'account-bob', username: 'bob' });
    });

    // Store subscriptions must update the already mounted drawer without
    // replacing the component or forcing an explicit renderer.update().
    const texts = collectText(tree);
    expect(texts).toContain('bob');
    expect(texts).not.toContain('alice');

    await act(async () => {
      setCloudAccount('device_revoked', null);
    });
    expect(collectText(tree)).toContain('授权已撤销');
    expect(collectText(tree)).not.toContain('bob');

    await act(async () => {
      setCloudAccount('signed_out', null);
    });
    expect(collectText(tree)).toContain('未登录');
    expect(collectText(tree)).not.toContain('bob');

    await act(async () => tree.unmount());
  });
});

describe('CustomDrawer cloud application entries', () => {
  const agentEntry = (
    appId: string,
    appName: string | null = 'Mira Cloud Pi',
    appIconUrl: string | null = null,
  ) => ({
    definition: {
      appId,
      serviceId: 'conversation',
      projectId: 'cloud-pi',
      displayName: '对话服务',
      type: 'http',
      protocol: {
        name: 'http',
        version: '1',
        endpoint: 'https://pi.example/v1/conversations',
      },
      resource: 'https://pi.example/v1',
      scopes: ['conversation'],
      targets: ['mobile'],
    },
    appName,
    appIconUrl,
    revision: 1,
    manifestRevision: 1,
  });
  const ready = (agents: unknown[]) => ({
    status: 'ready' as const,
    accountId: 'account-alice',
    agents,
  });

  beforeEach(() => {
    mockValues.clear();
    mockSelectedKey = undefined;
    mockClearAgents.mockClear();
    mockNavigate.mockReset();
    mockResolveAgents.mockReset();
    mockListSessions.mockReset();
    mockListSessions.mockResolvedValue([]);
    jest.mocked(loadPluginBrandIcon).mockClear();
    jest.mocked(loadPluginBrandIcon).mockResolvedValue('data:image/png;base64,AAA');
    setCloudAccount('signed_in', { id: 'account-alice', username: 'alice' });
    useDesktopConnectionStore.setState({ mode: 'none', hydrated: true });
  });

  it('hides the cloud entry when no cloud-pi server has joined Cloud Auth', async () => {
    mockResolveAgents.mockResolvedValue({ status: 'empty' });
    const tree = await renderDrawer();
    const texts = collectText(tree);

    expect(mockResolveAgents).toHaveBeenCalledWith(true);
    expect(texts).not.toContain('云 Pi');
    expect(texts).not.toContain(CLOUD_APP_ENTRY_FALLBACK_NAME);
    expect(tree.root.findAll(
      node =>
        typeof node.props.accessibilityLabel === 'string' &&
        node.props.accessibilityLabel.includes(CLOUD_APP_ENTRY_FALLBACK_NAME) &&
        typeof node.props.onPress === 'function',
    )).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  it('does not query the directory before Mira ID sign-in', async () => {
    setCloudAccount('signed_out', null);
    const tree = await renderDrawer();

    expect(mockResolveAgents).not.toHaveBeenCalled();
    expect(collectText(tree)).not.toContain('云 Pi');
    expect(collectText(tree)).not.toContain(CLOUD_APP_ENTRY_FALLBACK_NAME);
    await act(async () => tree.unmount());
  });

  it('shows a single branded app with catalog avatar and opens that server', async () => {
    const iconDataUri = 'data:image/png;base64,iVBORw0KGgo=';
    jest.mocked(loadPluginBrandIcon).mockResolvedValue(iconDataUri);
    mockResolveAgents.mockResolvedValue(
      ready([
        agentEntry(
          'app-cloud-pi-6260381',
          'Mira Cloud Pi',
          'https://app.example/icon.png',
        ),
      ]),
    );
    const onClose = jest.fn();
    const tree = await renderDrawer(onClose);

    expect(collectText(tree)).toContain('Mira Cloud Pi');
    expect(collectText(tree)).not.toContain('云 Pi');
    expect(loadPluginBrandIcon).toHaveBeenCalledWith('https://app.example/icon.png');
    const avatar = tree.root.findAllByType(Image).find(
      node => node.props.source?.uri === iconDataUri,
    );
    expect(avatar).toBeDefined();

    const entry = tree.root.findAll(
      node =>
        node.props.accessibilityLabel === 'Mira Cloud Pi' &&
        typeof node.props.onPress === 'function',
    )[0];
    await act(async () => entry.props.onPress());

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('CloudPi', {
      accountId: 'account-alice',
      bindingKey: JSON.stringify(['app-cloud-pi-6260381', 'conversation', 'https://pi.example/v1']),
    });
    await act(async () => tree.unmount());
  });

  const press = async (tree: ReactTestRenderer, label: string) => {
    const button = tree.root.findAll(node =>
      node.props.accessibilityLabel === label && typeof node.props.onPress === 'function',
    )[0];
    await act(async () => button.props.onPress());
  };

  it('stays in the drawer when a choice cannot be saved and allows retry', async () => {
    mockResolveAgents.mockResolvedValue(ready([agentEntry('a', '云笺'), agentEntry('b', '松墨')]));
    const tree = await renderDrawer();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      mockSaveChoice.mockRejectedValueOnce(new Error('storage unavailable'));
      await press(tree, '选择云端应用');
      await press(tree, '松墨');
      expect(alert).toHaveBeenCalledWith('无法保存云端应用选择', '请重新选择后再试。');
      expect(mockNavigate).not.toHaveBeenCalled();
      await press(tree, '选择云端应用');
      await press(tree, '松墨');
      expect(collectText(tree)).toContain('松墨');
    } finally {
      alert.mockRestore();
      await act(async () => tree.unmount());
    }
  });

  it('offers one chooser and changes apps in the same row', async () => {
    mockResolveAgents.mockResolvedValue(ready([agentEntry('a', '云笺'), agentEntry('b', '松墨')]));
    const tree = await renderDrawer();
    expect(collectText(tree).filter(text => text === '选择云端应用')).toHaveLength(1);
    expect(collectText(tree)).not.toContain('云笺');
    await press(tree, '选择云端应用');
    await press(tree, '松墨');
    expect(mockNavigate).toHaveBeenLastCalledWith('CloudPi', {
      accountId: 'account-alice',
      bindingKey: JSON.stringify(['b', 'conversation', 'https://pi.example/v1']),
    });
    expect(collectText(tree)).toContain('松墨');
    await press(tree, '切换云端应用');
    await press(tree, '云笺');
    expect(mockClearAgents).toHaveBeenCalledTimes(2);
    expect(collectText(tree)).toContain('云笺');
    expect(mockNavigate).toHaveBeenLastCalledWith('CloudPi', {
      accountId: 'account-alice',
      bindingKey: JSON.stringify(['a', 'conversation', 'https://pi.example/v1']),
    });
    await act(async () => tree.unmount());
  });

  it.each([
    ['incompatible', '云端应用协议不兼容，重试'],
    ['unavailable', '云端应用加载失败，重试'],
  ])('allows explicit retry after %s', async (status, label) => {
    mockResolveAgents.mockResolvedValueOnce({ status }).mockResolvedValue(ready([agentEntry('a', '云笺')]));
    const tree = await renderDrawer();
    await press(tree, label);
    expect(collectText(tree)).toContain('云笺');
    expect(mockNavigate).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  it('falls back to the product name when catalog metadata is missing', async () => {
    mockResolveAgents.mockResolvedValue(
      ready([agentEntry('app-cloud-pi-6260381', null, null)]),
    );
    const tree = await renderDrawer();

    const texts = collectText(tree);
    expect(texts).toContain(CLOUD_APP_ENTRY_FALLBACK_NAME);
    expect(texts).not.toContain('云 Pi');
    expect(loadPluginBrandIcon).not.toHaveBeenCalled();
    expect(tree.root.findAll(
      node =>
        node.props.accessibilityLabel === CLOUD_APP_ENTRY_FALLBACK_NAME &&
        typeof node.props.onPress === 'function',
    )).toHaveLength(1);
    await act(async () => tree.unmount());
  });

  it('refreshes connected servers when returning to the foreground', async () => {
    let listener: ((state: string) => void) | undefined;
    jest.mocked(AppState.addEventListener).mockImplementation((_event, callback) => {
      listener = callback as (state: string) => void;
      return { remove: jest.fn() };
    });
    mockResolveAgents
      .mockResolvedValueOnce({ status: 'empty' })
      .mockResolvedValueOnce(
        ready([agentEntry('app-cloud-pi-0002', 'Mira Cloud Pi')]),
      );
    const tree = await renderDrawer();
    expect(collectText(tree)).not.toContain('Mira Cloud Pi');

    await act(async () => {
      listener?.('background');
      listener?.('active');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockResolveAgents).toHaveBeenLastCalledWith(true);
    expect(collectText(tree)).toContain('Mira Cloud Pi');
    await act(async () => tree.unmount());
  });
});

describe('CustomDrawer remote chat routing', () => {
  const { miraHostClient } = jest.requireMock('../api/miraHostClient');
  const { cloudRemoteBusinessClient } = jest.requireMock(
    '../cloud/cloudRemoteBusiness',
  );

  beforeEach(() => {
    mockNavigate.mockReset();
    mockListSessions.mockReset();
    mockListSessions.mockResolvedValue([]);
    miraHostClient.createSession.mockReset();
    cloudRemoteBusinessClient.createThread.mockReset();
    setCloudAccount('signed_out', null);
    useDesktopConnectionStore.setState({ mode: 'none', hydrated: true });
  });

  const pressChat = async (tree: ReactTestRenderer) => {
    const button = tree.root.findAll(
      node =>
        node.props.accessibilityLabel === '聊天' &&
        typeof node.props.onPress === 'function',
    )[0];
    await act(async () => {
      button.props.onPress();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  it('creates a Direct Agent thread and navigates as remote-host', async () => {
    useDesktopConnectionStore.setState({ mode: 'direct', hydrated: true });
    miraHostClient.createSession.mockResolvedValue({
      id: 'thread-direct', title: 'Direct chat', source: 'remote-host',
    });
    const tree = await renderDrawer();

    await pressChat(tree);

    expect(miraHostClient.createSession).toHaveBeenCalledWith(undefined, {
      agentEnabled: true,
    });
    expect(cloudRemoteBusinessClient.createThread).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith('Chat', {
      sessionId: 'thread-direct',
      title: 'Direct chat',
      source: 'remote-host',
    });
    await act(async () => tree.unmount());
  });

  it('creates a Cloud Agent thread with the exact initiating account', async () => {
    setCloudAccount('signed_in', { id: 'account-alice', username: 'alice' });
    useDesktopConnectionStore.setState({ mode: 'cloud', hydrated: true });
    cloudRemoteBusinessClient.createThread.mockResolvedValue({
      id: 'thread-cloud', title: 'Cloud chat',
    });
    const tree = await renderDrawer();

    await pressChat(tree);

    expect(cloudRemoteBusinessClient.createThread).toHaveBeenCalledWith(
      undefined,
      { agentEnabled: true },
    );
    expect(miraHostClient.createSession).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith('Chat', {
      sessionId: 'thread-cloud',
      title: 'Cloud chat',
      source: 'cloud-host',
      cloudAccountId: 'account-alice',
    });
    await act(async () => tree.unmount());
  });

  it('does not navigate a Direct result after the active mode changed', async () => {
    useDesktopConnectionStore.setState({ mode: 'direct', hydrated: true });
    let resolveCreate!: (value: unknown) => void;
    miraHostClient.createSession.mockReturnValue(
      new Promise(resolve => { resolveCreate = resolve; }),
    );
    const tree = await renderDrawer();

    await pressChat(tree);
    useDesktopConnectionStore.setState({ mode: 'cloud', generation: 9 });
    await act(async () => {
      resolveCreate({ id: 'stale', title: 'Stale', source: 'remote-host' });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockNavigate).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  it('presents the existing connection choice instead of creating without a mode', async () => {
    const tree = await renderDrawer();

    await pressChat(tree);

    expect(miraHostClient.createSession).not.toHaveBeenCalled();
    expect(cloudRemoteBusinessClient.createThread).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(collectText(tree)).toContain('连接 Mira Desktop');
    await act(async () => tree.unmount());
  });
});
