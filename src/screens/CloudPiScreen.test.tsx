import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { Alert, AppState, Linking } from 'react-native';

import { CloudPiScreen } from './CloudPiScreen';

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
  CLOUD_PI_BINDING_URL: 'https://pi.6260381.xyz/oauth/start',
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

  it('guides a signed-out user to Mira Cloud login', async () => {
    mockResolveBinding.mockResolvedValue({
      status: 'signed_out',
      message: '请先登录 Mira Cloud 账号后再使用云 Pi。',
    });

    const tree = await renderScreen();

    expect(collectText(tree)).toContain('登录 Mira Cloud');
    await pressByLabel(tree, '登录 Mira Cloud');
    expect(mockNavigate).toHaveBeenCalledWith('CloudAccount');
    await act(async () => tree.unmount());
  });

  it('opens the scheme-A browser authorization and never fakes a bound state', async () => {
    mockResolveBinding.mockResolvedValue({
      status: 'not_bound',
      message: '当前 Mira ID 账号尚未授权云 Pi 对话服务，请先完成云 Pi 授权。',
    });
    const openUrl = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);

    const tree = await renderScreen();
    expect(collectText(tree)).toContain('绑定云 Pi');
    expect(collectText(tree)).not.toContain('已连接云 Pi');

    await pressByLabel(tree, '去授权云 Pi');

    expect(openUrl).toHaveBeenCalledWith(
      'https://pi.6260381.xyz/oauth/start',
    );
    expect(collectText(tree)).toContain(
      '已在系统浏览器打开授权页；完成授权后返回 Mira，会自动复查。',
    );
    openUrl.mockRestore();
    await act(async () => tree.unmount());
  });

  it('rechecks the directory when the user returns from browser authorization', async () => {
    mockResolveBinding.mockResolvedValue({
      status: 'not_bound',
      message: '当前 Mira ID 账号尚未授权云 Pi 对话服务，请先完成云 Pi 授权。',
    });
    const listeners: Array<(state: string) => void> = [];
    appStateSpy.mockImplementation((event, listener) => {
      if (event === 'change') {
        listeners.push(listener as (state: string) => void);
      }
      return { remove: jest.fn() };
    });

    const tree = await renderScreen();
    expect(collectText(tree)).toContain('绑定云 Pi');
    expect(mockResolveBinding).toHaveBeenCalledTimes(1);

    mockResolveBinding.mockResolvedValue({
      status: 'bound',
      accountId: 'account-a',
      entry: { definition: { serviceId: 'conversation' } },
    });
    await act(async () => {
      listeners[0]?.('background');
      listeners[0]?.('active');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockResolveBinding).toHaveBeenLastCalledWith(true);
    expect(collectText(tree)).toContain('已连接云 Pi');
    await act(async () => tree.unmount());
  });

  it('states that authorization is still incomplete when the foreground recheck stays unbound', async () => {
    mockResolveBinding.mockResolvedValue({
      status: 'not_bound',
      message: '当前 Mira ID 账号尚未授权云 Pi 对话服务，请先完成云 Pi 授权。',
    });
    const listeners: Array<(state: string) => void> = [];
    appStateSpy.mockImplementation((event, listener) => {
      if (event === 'change') {
        listeners.push(listener as (state: string) => void);
      }
      return { remove: jest.fn() };
    });
    const openUrl = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);

    const tree = await renderScreen();
    await pressByLabel(tree, '去授权云 Pi');
    await act(async () => {
      listeners[0]?.('background');
      listeners[0]?.('active');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(collectText(tree)).toContain(
      '授权未完成，请确认已在浏览器中同意授权，然后重新检查。',
    );
    expect(collectText(tree)).not.toContain('已连接云 Pi');
    openUrl.mockRestore();
    await act(async () => tree.unmount());
  });

  it('shows bound conversations and removes a deleted memory after confirmation', async () => {
    mockResolveBinding.mockResolvedValue({
      status: 'bound',
      accountId: 'account-a',
      entry: { definition: { serviceId: 'conversation' } },
    });
    mockListSessions.mockResolvedValue([
      {
        id: 'c-20261212T031501-a1b2c3',
        title: '云 Pi 多轮会话',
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

    expect(collectText(tree)).toContain('已连接云 Pi');
    expect(collectText(tree)).toContain('云 Pi 多轮会话');
    expect(collectText(tree)).toContain('用户偏好简洁回答');

    await pressByLabel(tree, '删除这条云 Pi 记忆');

    expect(alert).toHaveBeenCalledWith(
      '删除云 Pi 记忆？',
      '删除后，后续云 Pi 对话不再召回这条记忆；已有回答不会改写。',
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
});
