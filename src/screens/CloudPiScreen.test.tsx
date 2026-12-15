import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { Alert, AppState } from 'react-native';

import { CloudPiScreen } from './CloudPiScreen';
import { CLOUD_APP_ENTRY_FALLBACK_NAME } from '../cloud/cloudAppEntry';

const mockNavigate = jest.fn();
const mockResolveBinding = jest.fn();
const mockListSessions = jest.fn();
const mockListMemory = jest.fn();
const mockDeleteSession = jest.fn();
const mockDeleteMemory = jest.fn();
const mockCreateSession = jest.fn();

jest.mock('@react-navigation/native', () => {
  const ReactModule = require('react');
  return {
    useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
    useFocusEffect: (callback: () => void) => {
      ReactModule.useEffect(callback, [callback]);
    },
  };
});

jest.mock('../cloud/cloudPiCredentials', () => ({
  isCloudPiAccessError: () => false,
  cloudPiCredentialBroker: {
    resolveBinding: (...args: unknown[]) => mockResolveBinding(...args),
  },
}));

jest.mock('../runtime/runtimeRegistry', () => ({
  runtimeRegistry: {
    cloudPi: {
      listSessions: (...args: unknown[]) => mockListSessions(...args),
      listMemory: (...args: unknown[]) => mockListMemory(...args),
      deleteSession: (...args: unknown[]) => mockDeleteSession(...args),
      deleteMemory: (...args: unknown[]) => mockDeleteMemory(...args),
    },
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

describe('CloudPiScreen binding and memory UI', () => {
  let appStateSpy: jest.SpyInstance;

  beforeEach(() => {
    appStateSpy = jest
      .spyOn(AppState, 'addEventListener')
      .mockImplementation(() => ({ remove: jest.fn() }));
    mockNavigate.mockReset();
    mockResolveBinding.mockReset();
    mockListSessions.mockReset();
    mockListMemory.mockReset();
    mockDeleteSession.mockReset();
    mockDeleteMemory.mockReset();
    mockCreateSession.mockReset();
    mockListSessions.mockResolvedValue([]);
    mockListMemory.mockResolvedValue([]);
  });

  afterEach(() => {
    appStateSpy.mockRestore();
  });

  it('guides a signed-out user to Mira Cloud login without hardcoded branding', async () => {
    mockResolveBinding.mockResolvedValue({
      status: 'signed_out',
      message: '请先登录 Mira Cloud 账号后再使用云端应用。',
    });

    const tree = await renderScreen();
    const texts = collectText(tree);

    expect(texts).toContain('登录 Mira Cloud');
    expect(texts).not.toContain('云 Pi');
    await pressByLabel(tree, '登录 Mira Cloud');
    expect(mockNavigate).toHaveBeenCalledWith('CloudAccount');
    await act(async () => tree.unmount());
  });

  it('routes authorization only through Mira Cloud and never fakes a bound state', async () => {
    mockResolveBinding.mockResolvedValue({
      status: 'not_bound',
      message: '当前 Mira ID 账号尚未授权该云端应用，请在 Mira Cloud 中完成授权。',
    });

    const tree = await renderScreen();
    const texts = collectText(tree);
    expect(texts).toContain('尚未授权');
    expect(texts).toContain(CLOUD_APP_ENTRY_FALLBACK_NAME);
    expect(texts).not.toContain('去授权云 Pi');
    expect(texts).not.toContain('云 Pi');
    expect(texts).not.toContain('已连接');

    await pressByLabel(tree, '前往 Mira Cloud');
    expect(mockNavigate).toHaveBeenCalledWith('CloudAccount');

    await pressByLabel(tree, '重新检查授权');
    expect(mockResolveBinding).toHaveBeenLastCalledWith(true);
    await act(async () => tree.unmount());
  });

  it('rechecks the directory when the user returns from Mira ID authorization', async () => {
    mockResolveBinding.mockResolvedValue({
      status: 'not_bound',
      message: '当前 Mira ID 账号尚未授权该云端应用，请在 Mira Cloud 中完成授权。',
    });
    const listeners: Array<(state: string) => void> = [];
    appStateSpy.mockImplementation((event, listener) => {
      if (event === 'change') {
        listeners.push(listener as (state: string) => void);
      }
      return { remove: jest.fn() };
    });

    const tree = await renderScreen();
    expect(collectText(tree)).toContain('尚未授权');
    expect(mockResolveBinding).toHaveBeenCalledTimes(1);

    mockResolveBinding.mockResolvedValue({
      status: 'bound',
      accountId: 'account-a',
      entry: {
        appName: '烤派',
        appIconUrl: 'https://app.example/icon.png',
        definition: { serviceId: 'conversation' },
      },
    });
    await act(async () => {
      listeners[0]?.('background');
      listeners[0]?.('active');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockResolveBinding).toHaveBeenLastCalledWith(true);
    const texts = collectText(tree);
    expect(texts).toContain('烤派');
    expect(texts).not.toContain('云 Pi');
    await act(async () => tree.unmount());
  });

  it('states that authorization is still incomplete when the foreground recheck stays unbound', async () => {
    mockResolveBinding.mockResolvedValue({
      status: 'not_bound',
      message: '当前 Mira ID 账号尚未授权该云端应用，请在 Mira Cloud 中完成授权。',
    });
    const listeners: Array<(state: string) => void> = [];
    appStateSpy.mockImplementation((event, listener) => {
      if (event === 'change') {
        listeners.push(listener as (state: string) => void);
      }
      return { remove: jest.fn() };
    });

    const tree = await renderScreen();
    await act(async () => {
      listeners[0]?.('background');
      listeners[0]?.('active');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const texts = collectText(tree);
    expect(texts).toContain(
      '尚未检测到 Mira ID 授权，请在 Mira Cloud 完成应用授权后重新检查。',
    );
    expect(texts).not.toContain('已连接');
    await act(async () => tree.unmount());
  });

  it('shows authorized catalog metadata and removes a deleted memory after confirmation', async () => {
    mockResolveBinding.mockResolvedValue({
      status: 'bound',
      accountId: 'account-a',
      entry: {
        appName: '烤派',
        appIconUrl: 'https://app.example/icon.png',
        definition: { serviceId: 'conversation' },
      },
    });
    mockListSessions.mockResolvedValue([
      {
        id: 'c-20261212T031501-a1b2c3',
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
    expect(texts).toContain('烤派');
    expect(texts).toContain('多轮会话');
    expect(texts).toContain('用户偏好简洁回答');
    expect(texts).not.toContain('云 Pi');

    await pressByLabel(tree, '删除这条记忆');

    expect(alert).toHaveBeenCalledWith(
      '删除记忆？',
      '删除后，后续 烤派 对话不再召回这条记忆；已有回答不会改写。',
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

  it('uses neutral fallback text when authorized metadata is missing', async () => {
    mockResolveBinding.mockResolvedValue({
      status: 'bound',
      accountId: 'account-a',
      entry: {
        appName: null,
        appIconUrl: null,
        definition: { serviceId: 'conversation' },
      },
    });

    const tree = await renderScreen();
    const texts = collectText(tree);
    expect(texts).toContain(CLOUD_APP_ENTRY_FALLBACK_NAME);
    expect(texts).not.toContain('云 Pi');
    expect(texts).not.toContain('烤派');
    await act(async () => tree.unmount());
  });
});
