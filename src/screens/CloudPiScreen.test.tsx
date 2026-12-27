import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { Alert, AppState } from 'react-native';

import { CloudPiScreen } from './CloudPiScreen';
import { CLOUD_APP_ENTRY_FALLBACK_NAME } from '../cloud/cloudAppEntry';

const mockNavigate = jest.fn();
const mockRefreshCloudPiAgents = jest.fn();
const mockCloudPiRuntimeFor = jest.fn();
const mockRuntimeForSession = jest.fn();
const mockListSessions = jest.fn();
const mockListMemory = jest.fn();
const mockDeleteSession = jest.fn();
const mockDeleteMemory = jest.fn();
const mockCreateSession = jest.fn();
const routeFor = (appId: string) => ({
  accountId: 'account-a',
  bindingKey: JSON.stringify([appId, 'conversation', 'https://pi.example/v1']),
});
let mockRouteParams = routeFor('app-cloud-pi-0001');

jest.mock('../cloud/cloudAccountStore', () => ({
  useCloudAccountStore: () => 'account-a',
}));

jest.mock('@react-navigation/native', () => {
  const ReactModule = require('react');
  return {
    useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
    useRoute: () => ({ params: mockRouteParams }),
    useFocusEffect: (callback: () => void) => {
      ReactModule.useEffect(callback, [callback]);
    },
  };
});

jest.mock('../cloud/cloudPiCredentials', () => ({
  isCloudPiAccessError: (error: { code?: string; status?: number }) =>
    error.code === 'CLOUD_PI_CATALOG_UNAVAILABLE' || error.status === 403,
}));

jest.mock('../runtime/runtimeRegistry', () => ({
  runtimeRegistry: {
    subscribeCloudPiBinding: () => () => {},
    refreshCloudPiAgents: (...args: unknown[]) =>
      mockRefreshCloudPiAgents(...args),
    cloudPiRuntimeFor: (...args: unknown[]) => mockCloudPiRuntimeFor(...args),
    runtimeForSession: (...args: unknown[]) => mockRuntimeForSession(...args),
    createCloudPiSession: (...args: unknown[]) => mockCreateSession(...args),
  },
}));

jest.mock('../theme/ThemeContext', () => {
  const { createSessionSurfaceThemeMock } = jest.requireActual(
    '../test/sessionSurfaceTestKit',
  );
  return createSessionSurfaceThemeMock();
});

jest.mock('react-native-safe-area-context', () => {
  const ReactModule = require('react');
  const { View } = require('react-native');
  return {
    SafeAreaView: ({ children, ...props }: { children?: React.ReactNode }) =>
      ReactModule.createElement(View, props, children),
  };
});

jest.mock('lucide-react-native', () => ({
  Check: () => null,
  ChevronLeft: () => null,
  Cloud: () => null,
  LogIn: () => null,
  Plus: () => null,
  RefreshCw: () => null,
  ShieldCheck: () => null,
  Trash2: () => null,
}));

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const renderScreen = async (): Promise<ReactTestRenderer> => {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<CloudPiScreen />);
  });
  await flush();
  return tree;
};

const collectText = (tree: ReactTestRenderer): string[] =>
  tree.root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) =>
      node.children.filter((child) => typeof child === 'string'),
    )
    .map((child) => String(child));

const pressByLabel = async (tree: ReactTestRenderer, label: string) => {
  const target = tree.root.find(
    node =>
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  );
  await act(async () => {
    target.props.onPress();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const agentEntry = (
  appId: string,
  appName: string | null,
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
  accountId: 'account-a',
  agents,
});

const runtime = () => ({
  mobileAdapter: { memory: true },
  listSessions: (...args: unknown[]) => mockListSessions(...args),
  listMemory: (...args: unknown[]) => mockListMemory(...args),
  deleteSession: (...args: unknown[]) => mockDeleteSession(...args),
  deleteMemory: (...args: unknown[]) => mockDeleteMemory(...args),
});

describe('CloudPiScreen multi server cloud agents', () => {
  let appStateSpy: jest.SpyInstance;

  beforeEach(() => {
    appStateSpy = jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation(() => ({ remove: jest.fn() }));
    mockNavigate.mockReset();
    mockRefreshCloudPiAgents.mockReset();
    mockCloudPiRuntimeFor.mockReset();
    mockRuntimeForSession.mockReset();
    mockListSessions.mockReset();
    mockListMemory.mockReset();
    mockDeleteSession.mockReset();
    mockDeleteMemory.mockReset();
    mockCreateSession.mockReset();
    mockRouteParams = routeFor('app-cloud-pi-0001');
    mockListSessions.mockResolvedValue([]);
    mockListMemory.mockResolvedValue([]);
    mockCloudPiRuntimeFor.mockReturnValue(runtime());
    mockRuntimeForSession.mockReturnValue({
      deleteSession: (...args: unknown[]) => mockDeleteSession(...args),
    });
  });

  afterEach(() => {
    appStateSpy.mockRestore();
  });

  it('guides a signed-out user to Mira Cloud login without hardcoded branding', async () => {
    mockRefreshCloudPiAgents.mockResolvedValue({
      status: 'signed_out',
      message: '请先登录 Mira Cloud 账号后再使用烤派。',
    });

    const tree = await renderScreen();
    const texts = collectText(tree);

    expect(texts).toContain('登录 Mira Cloud');
    expect(texts).not.toContain('云 Pi');
    await pressByLabel(tree, '登录 Mira Cloud');
    expect(mockNavigate).toHaveBeenCalledWith('CloudAccount');
    await act(async () => tree.unmount());
  });

  it('states plainly that no cloud-pi server is connected and never asks for authorization', async () => {
    mockRefreshCloudPiAgents.mockResolvedValue({ status: 'empty' });

    const tree = await renderScreen();
    const texts = collectText(tree);

    expect(texts).toContain('尚未接入云端应用');
    expect(texts).not.toContain('尚未授权');
    expect(texts).not.toContain('去 Mira ID 授权烤派');
    expect(texts).not.toContain('云 Pi');
    await pressByLabel(tree, '重新读取云端应用');
    expect(mockRefreshCloudPiAgents).toHaveBeenLastCalledWith(true);
    await act(async () => tree.unmount());
  });

  it('opens the requested server among multiple connected cloud-pi agents', async () => {
    mockRouteParams = routeFor('app-cloud-pi-0002');
    mockRefreshCloudPiAgents.mockResolvedValue(
      ready([
        agentEntry('app-cloud-pi-0001', 'Mira Cloud Pi'),
        agentEntry('app-cloud-pi-0002', 'Mira Cloud Pi'),
      ]),
    );
    mockCreateSession.mockResolvedValue({
      id: 'cloud-pi::app-cloud-pi-0002::x::c-20261212T031501-a1b2c3',
      title: '新会话',
      updatedAt: new Date('2026-12-12T03:15:01.000Z'),
      source: 'cloud-pi',
      messageCount: 0,
    });

    const tree = await renderScreen();

    expect(mockCloudPiRuntimeFor).toHaveBeenCalledWith(mockRouteParams.bindingKey);
    const texts = collectText(tree);
    expect(texts).toContain('Mira Cloud Pi');
    expect(texts).not.toContain('尚未授权');
    expect(texts).not.toContain('云 Pi');

    await pressByLabel(tree, '新建对话');
    expect(mockCreateSession).toHaveBeenCalledWith(mockRouteParams.bindingKey);
    expect(mockNavigate).toHaveBeenCalledWith('Chat', {
      cloudAccountId: 'account-a',
      providerName: 'Mira Cloud Pi',
      sessionId: 'cloud-pi::app-cloud-pi-0002::x::c-20261212T031501-a1b2c3',
      title: '新会话',
      source: 'cloud-pi',
    });
    await act(async () => tree.unmount());
  });

  it('reports a missing server entry instead of reusing another connected server', async () => {
    mockRouteParams = routeFor('app-gone-0001');
    mockRefreshCloudPiAgents.mockResolvedValue(
      ready([agentEntry('app-cloud-pi-0001', 'Mira Cloud Pi')]),
    );

    const tree = await renderScreen();
    const texts = collectText(tree);

    expect(texts).toContain('云端应用不可用');
    expect(collectText(tree).join(' ')).not.toContain('新建对话');
    await act(async () => tree.unmount());
  });

  it('shows catalog metadata, opens conversations and deletes memory for the selected server', async () => {
    mockRouteParams = routeFor('app-cloud-pi-0001');
    mockRefreshCloudPiAgents.mockResolvedValue(
      ready([agentEntry('app-cloud-pi-0001', 'Mira Cloud Pi')]),
    );
    mockListSessions.mockResolvedValue([
      {
        id: 'cloud-pi::app-cloud-pi-0001::https%3A%2F%2Fpi.example%2Fv1::c-20261212T031501-a1b2c3',
        title: '多轮会话',
        updatedAt: new Date('2026-12-12T03:15:01.000Z'),
        source: 'cloud-pi',
        messageCount: 4,
      },
    ]);
    const memory = {
      memoryId: 'm-20261212T031501-a1b2c3',
      content: '用户偏好简洁回答',
      tags: ['偏好'],
      sourceConversationId: 'c-20261212T031501-a1b2c3',
      sourceMessageId: 'msg-user',
      createdAt: new Date('2026-12-12T03:15:01.000Z'),
      lastUsedAt: new Date('2026-12-12T03:16:01.000Z'),
    };
    mockListMemory.mockResolvedValue([memory]);
    mockDeleteMemory.mockResolvedValue(undefined);
    const alert = jest.spyOn(Alert, 'alert');

    const tree = await renderScreen();

    const texts = collectText(tree);
    expect(texts).toContain('Mira Cloud Pi');
    expect(texts).not.toContain('烤派');
    expect(texts).toContain('多轮会话');
    expect(texts).toContain('用户偏好简洁回答');
    expect(texts).not.toContain('云 Pi');

    await pressByLabel(tree, '打开会话：多轮会话');
    expect(mockNavigate).toHaveBeenCalledWith('Chat', {
      cloudAccountId: 'account-a',
      providerName: 'Mira Cloud Pi',
      sessionId:
        'cloud-pi::app-cloud-pi-0001::https%3A%2F%2Fpi.example%2Fv1::c-20261212T031501-a1b2c3',
      title: '多轮会话',
      source: 'cloud-pi',
    });

    await pressByLabel(tree, '删除这条记忆');
    expect(alert).toHaveBeenCalledWith(
      '删除记忆？',
      '删除后，后续 Mira Cloud Pi 对话不再召回这条记忆；已有回答不会改写。',
      expect.any(Array),
    );
    const actions = alert.mock.calls[0][2] as Array<{
      text: string;
      onPress?: () => void;
    }>;
    await act(async () => {
      actions.find(action => action.text === '删除')?.onPress?.();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockDeleteMemory).toHaveBeenCalledWith(memory.memoryId);
    expect(collectText(tree)).not.toContain('用户偏好简洁回答');
    alert.mockRestore();
    await act(async () => tree.unmount());
  });

  it('discovers a newly connected server when returning to the foreground', async () => {
    const listeners: Array<(state: string) => void> = [];
    appStateSpy.mockImplementation((event, listener) => {
      if (event === 'change') {
        listeners.push(listener as (state: string) => void);
      }
      return { remove: jest.fn() };
    });
    mockRefreshCloudPiAgents.mockResolvedValueOnce({ status: 'empty' });

    const tree = await renderScreen();
    expect(collectText(tree)).toContain('尚未接入云端应用');
    expect(mockRefreshCloudPiAgents).toHaveBeenCalledTimes(1);

    mockRefreshCloudPiAgents.mockResolvedValue(
      ready([agentEntry('app-cloud-pi-0001', '烤派 A')]),
    );
    await act(async () => {
      listeners[0]?.('background');
      listeners[0]?.('active');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockRefreshCloudPiAgents).toHaveBeenLastCalledWith(true);
    expect(collectText(tree)).toContain('烤派 A');
    await act(async () => tree.unmount());
  });

  it('requires an explicit retry after the credential revision changed', async () => {
    mockCloudPiRuntimeFor.mockReturnValue({ ...runtime(), mobileAdapter: { memory: false } });
    mockRefreshCloudPiAgents.mockResolvedValue(ready([agentEntry('app-cloud-pi-0001', 'A')]));
    mockListSessions.mockRejectedValueOnce(Object.assign(new Error('请重试'), {
      code: 'CLOUD_PI_CATALOG_UNAVAILABLE',
    }));
    const tree = await renderScreen();
    expect(mockListSessions).toHaveBeenCalledTimes(1);
    await pressByLabel(tree, '重试读取云端应用');
    expect(mockListSessions).toHaveBeenCalledTimes(2);
    expect(collectText(tree)).toContain('新建对话');
    await act(async () => tree.unmount());
  });

  it('keeps directory failures explicit and retryable', async () => {
    mockRefreshCloudPiAgents.mockResolvedValue({
      status: 'unavailable',
      message: '请检查网络或稍后重试。',
      retryable: true,
    });

    const tree = await renderScreen();
    expect(collectText(tree)).toContain('无法读取云端应用');
    expect(collectText(tree)).not.toContain('尚未授权');
    await pressByLabel(tree, '重试读取云端应用');
    expect(mockRefreshCloudPiAgents).toHaveBeenLastCalledWith(true);
    await act(async () => tree.unmount());
  });

  it('keeps threads usable when optional memory stalls or fails and retries memory alone', async () => {
    mockRefreshCloudPiAgents.mockResolvedValue(ready([agentEntry('app-cloud-pi-0001', 'A')]));
    mockListSessions.mockResolvedValue([{ id: 'c1', title: '已有会话', updatedAt: new Date() }]);
    let fail!: (error: Error) => void;
    mockListMemory.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const tree = await renderScreen();
    expect(collectText(tree)).toContain('已有会话');
    await act(async () => { fail(Object.assign(new Error('记忆不可用'), { status: 403 })); });
    expect(collectText(tree)).toContain('已有会话');
    expect(collectText(tree)).toContain('新建对话');
    await pressByLabel(tree, '重试加载记忆');
    expect(mockListMemory).toHaveBeenCalledTimes(2);
    expect(mockListSessions).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });

  it('skips memory on entry and resume for a conversation-only adapter', async () => {
    mockCloudPiRuntimeFor.mockReturnValue({ ...runtime(), mobileAdapter: { memory: false } });
    mockRefreshCloudPiAgents.mockResolvedValue(ready([agentEntry('app-cloud-pi-0001', 'A')]));
    const tree = await renderScreen();
    const change = appStateSpy.mock.calls[0][1];
    await act(async () => {
      change('background');
      change('active');
    });
    expect(mockListSessions).toHaveBeenCalledTimes(2);
    expect(mockListMemory).not.toHaveBeenCalled();
    expect(collectText(tree)).not.toContain('跨会话记忆');
    await act(async () => tree.unmount());
  });

  it('rejects another account route before calling the directory', async () => {
    mockRouteParams.accountId = 'account-b';
    const tree = await renderScreen();
    expect(mockRefreshCloudPiAgents).not.toHaveBeenCalled();
    expect(mockListSessions).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  it('falls back to a neutral name when catalog metadata is missing', async () => {
    mockRouteParams = routeFor('app-cloud-pi-0001');
    mockRefreshCloudPiAgents.mockResolvedValue(
      ready([agentEntry('app-cloud-pi-0001', null)]),
    );

    const tree = await renderScreen();
    expect(collectText(tree)).toContain(CLOUD_APP_ENTRY_FALLBACK_NAME);
    await act(async () => tree.unmount());
  });
});
