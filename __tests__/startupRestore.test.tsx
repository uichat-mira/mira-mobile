/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { saveGeneralSettings } from '../src/settings/generalSettings';
jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
import { saveLastOpenedSession } from '../src/session/lastOpenedSession';
import { useDesktopConnectionStore } from '../src/connectivity/desktopConnectionAuthority';

type MockRoute = { name: string; params?: Record<string, unknown> };
type MockNavigation = {
  navigate: (name: string, params?: Record<string, unknown>) => void;
  goBack: () => void;
  canGoBack: () => boolean;
};
type MockScreenListenerFactory = (args: {
  navigation: MockNavigation;
}) => { focus?: () => void };

// The navigator mock below keeps an observable route stack. This lets the
// regression distinguish the broken [Chat] root from the required
// [SessionList, Chat] startup topology and exercise the same pop semantics used
// by Chat's back action / Android system back.
const mockInitialRouteNames: string[] = [];
const mockNavigationStacks: MockRoute[][] = [];
const mockNavigations: MockNavigation[] = [];
const mockScreenListeners: Record<string, MockScreenListenerFactory | undefined> = {};
let mockNavigationStateChanged: (() => void) | undefined;
let mockStartupTouch: (() => void) | undefined;

jest.mock('@react-navigation/native', () => {
  const ReactActual = jest.requireActual('react') as typeof import('react');
  const navigationRef = {
    current: null,
    getCurrentRoute: () => mockNavigationStacks[0]?.at(-1),
    navigate: (name: string, params?: Record<string, unknown>) => mockNavigations[0]?.navigate(name, params),
  };
  return {
    useNavigationContainerRef: () => navigationRef,
    NavigationContainer: ({ children, onReady, onStateChange }: {
      children: React.ReactNode;
      onReady?: () => void;
      onStateChange?: () => void;
    }) => {
      mockNavigationStateChanged = onStateChange;
      ReactActual.useEffect(() => { onReady?.(); }, [onReady]);
      return children ?? null;
    },
  };
});

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: ({ children, onTouchStart }: { children: React.ReactNode; onTouchStart?: () => void }) => {
    mockStartupTouch = onTouchStart;
    return children ?? null;
  },
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children ?? null,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 }),
}));

jest.mock('@react-navigation/native-stack', () => {
  const ReactActual = jest.requireActual('react') as typeof import('react');

  return {
    createNativeStackNavigator: () => ({
      Navigator: ({
        initialRouteName,
        children,
      }: {
        initialRouteName?: string;
        children?: React.ReactNode;
      }) => {
        ReactActual.useEffect(() => {
          const stack: MockRoute[] = [{ name: initialRouteName as string }];
          const navigation: MockNavigation = {
            navigate: (name, params) => {
              stack.push({ name, params });
              mockNavigationStateChanged?.();
            },
            goBack: () => {
              if (stack.length > 1) stack.pop();
              mockNavigationStateChanged?.();
            },
            canGoBack: () => stack.length > 1,
          };

          mockInitialRouteNames.push(initialRouteName as string);
          mockNavigationStacks.push(stack);
          mockNavigations.push(navigation);
          const initialListeners = mockScreenListeners[initialRouteName as string]?.({ navigation });
          initialListeners?.focus?.();
        }, [initialRouteName]);

        return children ?? null;
      },
      Screen: ({
        name,
        listeners,
      }: {
        name: string;
        listeners?: MockScreenListenerFactory;
      }) => {
        mockScreenListeners[name] = listeners;
        return null;
      },
    }),
  };
});

// Back the app's key-value store with an in-memory implementation so the test
// can seed the exact instance the app reads. The store must be created inside
// the factory: a module-scope const is not yet initialized when jest executes
// the mock factory during the hoisted import of App.
jest.mock('../src/storage/localKeyValueStore', () => {
  const actual = jest.requireActual('../src/storage/localKeyValueStore');
  return {
    ...actual,
    localKeyValueStore: new actual.MemoryLocalKeyValueStore(),
  };
});

const mockCredential = {
  hostUrl: 'https://host.example',
  scopes: ['chat'],
  relay: null,
};

jest.mock('../src/security/deviceCredentialStore', () => ({
  deviceCredentialStore: {
    load: jest.fn(async () => mockCredential),
    save: jest.fn(async () => undefined),
    clear: jest.fn(async () => undefined),
    isAvailable: () => true,
  },
}));

jest.mock('../src/api/remoteMiraHost', () => ({
  remoteMiraHostClient: {
    isSecureStorageAvailable: () => true,
    restoreConnection: jest.fn(async () => ({ hostUrl: 'https://host.example' })),
    refreshRelayConnection: jest.fn(),
    getStoredHostUrl: jest.fn(async () => 'https://host.example'),
  },
}));

// Push registration lifecycle is orthogonal to startup route restoration.
// Keep this regression focused on bootstrap + navigator semantics.
jest.mock('../src/push/pushBindingService', () => ({
  pushBindingService: {
    refreshProviderRegistrationIfBound: jest.fn(async () => 'unbound'),
    reconcileWithPairedDevice: jest.fn(async () => 'unchanged'),
  },
}));

jest.mock('../src/push/providerToken', () => ({
  subscribePushProviderRegistration: jest.fn(() => ({
    remove: jest.fn(),
  })),
}));

const mockListedSessions = [
  {
    id: 'thread-42',
    title: '需求评审',
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    source: 'remote-host' as const,
  },
];

jest.mock('../src/api/miraHostClient', () => ({
  miraHostClient: {
    listSessions: jest.fn(async () => mockListedSessions),
  },
}));

jest.mock('../src/update/appUpdate', () => ({
  ...jest.requireActual('../src/update/appUpdate'),
  fetchLatestRelease: jest.fn(async () => null),
}));

jest.mock('../src/update/updatePrompt', () => ({
  presentUpdatePrompt: jest.fn(),
}));

// Tailscale connectivity probing is unrelated to startup routing and otherwise
// schedules async store updates that trip act() warnings.
jest.mock('../src/connectivity/TailscaleConnectivityLifecycle', () => ({
  TailscaleConnectivityLifecycle: () => null,
}));

// The full screen tree pulls in heavyweight, ESM-only renderers that are
// irrelevant to startup routing. Replace every screen with an inert component so
// the test exercises only bootstrap + navigator wiring.
jest.mock('../src/screens/BootstrapScreen', () => ({ BootstrapScreen: 'BootstrapScreen' }));
jest.mock('../src/screens/SessionListScreen', () => ({ SessionListScreen: 'SessionListScreen' }));
jest.mock('../src/screens/AgentChatScreen', () => ({ AgentChatScreen: 'AgentChatScreen' }));
jest.mock('../src/screens/WorkspaceListScreen', () => ({
  WorkspaceListScreen: 'WorkspaceListScreen',
}));
jest.mock('../src/screens/WorkspaceDetailScreen', () => ({
  WorkspaceDetailScreen: 'WorkspaceDetailScreen',
}));
jest.mock('../src/screens/HostConfigScreen', () => ({ HostConfigScreen: 'HostConfigScreen' }));
jest.mock('../src/screens/SettingsScreen', () => ({ SettingsScreen: 'SettingsScreen' }));
jest.mock('../src/screens/LocalProviderListScreen', () => ({
  LocalProviderListScreen: 'LocalProviderListScreen',
}));
jest.mock('../src/screens/LocalProviderEditScreen', () => ({
  LocalProviderEditScreen: 'LocalProviderEditScreen',
}));
jest.mock('../src/screens/SearchScreen', () => ({ SearchScreen: 'SearchScreen' }));
jest.mock('../src/screens/PersonalizationScreen', () => ({
  PersonalizationScreen: 'PersonalizationScreen',
}));
jest.mock('../src/screens/MemoryScreen', () => ({ MemoryScreen: 'MemoryScreen' }));
jest.mock('../src/screens/StorageScreen', () => ({ StorageScreen: 'StorageScreen' }));
jest.mock('../src/screens/GeneralSettingsScreen', () => ({
  GeneralSettingsScreen: 'GeneralSettingsScreen',
}));
jest.mock('../src/screens/NotificationSettingsScreen', () => ({
  NotificationSettingsScreen: 'NotificationSettingsScreen',
}));
jest.mock('../src/screens/ReportErrorScreen', () => ({ ReportErrorScreen: 'ReportErrorScreen' }));
jest.mock('../src/screens/AboutScreen', () => ({ AboutScreen: 'AboutScreen' }));
jest.mock('../src/screens/LicenseScreen', () => ({ LicenseScreen: 'LicenseScreen' }));
jest.mock('../src/screens/SecurityScreen', () => ({ SecurityScreen: 'SecurityScreen' }));
jest.mock('../src/screens/PluginsScreen', () => ({ PluginsScreen: 'PluginsScreen' }));
jest.mock('../src/shiyan/ShiyanScreens', () => ({
  ShiyanSceneConfigScreen: 'ShiyanSceneConfigScreen',
}));
jest.mock('../src/shiyan/ShiyanHomeScreen', () => ({
  ShiyanHomeScreen: 'ShiyanHomeScreen',
}));
jest.mock('../src/shiyan/ShiyanSceneSelectScreen', () => ({
  ShiyanSceneSelectScreen: 'ShiyanSceneSelectScreen',
}));
jest.mock('../src/shiyan/ShiyanRecordScreen', () => ({
  ShiyanRecordScreen: 'ShiyanRecordScreen',
}));
jest.mock('../src/shiyan/ShiyanLocalDraftsScreen', () => ({
  ShiyanLocalDraftsScreen: 'ShiyanLocalDraftsScreen',
}));
jest.mock('../src/shiyan/ShiyanCaptureSubmitScreen', () => ({
  ShiyanCaptureSubmitScreen: 'ShiyanCaptureSubmitScreen',
}));
jest.mock('../src/shiyan/ShiyanCloudConfigScreen', () => ({
  ShiyanCloudConfigScreen: 'ShiyanCloudConfigScreen',
}));
jest.mock('../src/shiyan/ShiyanHistoryScreen', () => ({
  ShiyanHistoryScreen: 'ShiyanHistoryScreen',
}));
jest.mock('../src/shiyan/ShiyanOrganizeRulesScreen', () => ({
  ShiyanOrganizeRulesScreen: 'ShiyanOrganizeRulesScreen',
}));
jest.mock('../src/shiyan/ShiyanTaskDetailWithDeliveryScreen', () => ({
  ShiyanTaskDetailWithDeliveryScreen: 'ShiyanTaskDetailWithDeliveryScreen',
}));

import { runtimeRegistry } from '../src/runtime/runtimeRegistry';
import { useHostStore } from '../src/store/hostStore';
import { localKeyValueStore } from '../src/storage/localKeyValueStore';
import App from '../App';

const flushMicrotasks = async (rounds = 12): Promise<void> => {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
};

let mountedApp: ReactTestRenderer.ReactTestRenderer | undefined;
const renderApp = async (advanceFrames = true): Promise<ReactTestRenderer.ReactTestRenderer> => {
  let component: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    component = ReactTestRenderer.create(<App />);
    await flushMicrotasks();
  });
  await ReactTestRenderer.act(async () => {
    if (advanceFrames) jest.advanceTimersByTime(50);
    await flushMicrotasks();
  });
  await ReactTestRenderer.act(async () => {
    await flushMicrotasks();
  });
  mountedApp = component;
  return component!;
};

describe('startup session restore', () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    mockNavigationStateChanged = undefined;
    mockStartupTouch = undefined;
    useDesktopConnectionStore.setState({ mode: 'none', hydrated: false, transitioning: false, demandedGeneration: null });
    await localKeyValueStore.set('mira.mobile.desktopConnection.v1', 'direct');
    mockInitialRouteNames.length = 0;
    mockNavigationStacks.length = 0;
    mockNavigations.length = 0;
    for (const key of Object.keys(mockScreenListeners)) delete mockScreenListeners[key];
    useHostStore.getState().setConnectionStatus('disconnected');
    const remote = jest.requireMock('../src/api/remoteMiraHost').remoteMiraHostClient;
    remote.restoreConnection.mockReset();
    remote.restoreConnection.mockResolvedValue({ hostUrl: 'https://host.example' });
    const host = jest.requireMock('../src/api/miraHostClient').miraHostClient;
    host.listSessions.mockReset();
    host.listSessions.mockResolvedValue(mockListedSessions);
    const update = jest.requireMock('../src/update/appUpdate');
    update.fetchLatestRelease.mockReset();
    update.fetchLatestRelease.mockResolvedValue(null);
    const prompt = jest.requireMock('../src/update/updatePrompt');
    prompt.presentUpdatePrompt.mockClear();
  });

  afterEach(async () => {
    await ReactTestRenderer.act(async () => { mountedApp?.unmount(); });
    mountedApp = undefined;
    jest.useRealTimers();
    jest.restoreAllMocks();
    useHostStore.getState().setConnectionStatus('disconnected');
    await localKeyValueStore.remove('mira.mobile.desktopConnection.v1');
    await localKeyValueStore.remove('mira.mobile.last-opened-session.v1');
    await localKeyValueStore.remove('mira.mobile.general.v1');
  });

  const enableLastSessionLaunch = () =>
    saveGeneralSettings(
      {
        defaultSessionSource: 'ask',
        launchBehavior: 'last-session',
        autoCheckUpdates: false,
        textScale: 'standard',
        hapticsEnabled: true,
        hapticsStrength: 60,
        agentExecutionStrength: 'standard',
        toolAutoApprovalThreshold: 'off',
      },
      localKeyValueStore,
    );

  const enableAutoUpdateCheck = () =>
    saveGeneralSettings(
      {
        defaultSessionSource: 'ask',
        launchBehavior: 'home',
        autoCheckUpdates: true,
        textScale: 'standard',
        hapticsEnabled: true,
        hapticsStrength: 60,
        agentExecutionStrength: 'standard',
        toolAutoApprovalThreshold: 'off',
      },
      localKeyValueStore,
    );

  const nextRelease = (level: 'patch' | 'minor' | 'major') => {
    const { parseSemver } = jest.requireActual('../src/update/semver');
    const { version: installedVersion } = jest.requireActual('../package.json');
    const installed = parseSemver(installedVersion);
    if (!installed) throw new Error(`Invalid installed version: ${installedVersion}`);

    const next =
      level === 'major'
        ? `${installed.major + 1}.0.0`
        : level === 'minor'
          ? `${installed.major}.${installed.minor + 1}.0`
          : `${installed.major}.${installed.minor}.${installed.patch + 1}`;

    return {
      version: parseSemver(next),
      displayVersion: `${next}-dev`,
      notes: null,
      apkUrl: `https://assets.tomz.io/mira/mobile/dev/releases/${next}/uichat-mira-mobile-release.apk`,
      sha256: 'a'.repeat(64),
    };
  };

  it('restores a remote last session above SessionList and can return to the list', async () => {
    await enableLastSessionLaunch();
    await saveLastOpenedSession(
      { sessionId: 'thread-42', title: '需求评审', source: 'remote-host' },
      localKeyValueStore,
    );

    await renderApp();

    expect(mockInitialRouteNames).toEqual(['SessionList']);
    expect(mockNavigationStacks[0]).toEqual([
      { name: 'SessionList' },
      {
        name: 'Chat',
        params: expect.objectContaining({ sessionId: 'thread-42', source: 'remote-host' }),
      },
    ]);
    expect(mockNavigations[0].canGoBack()).toBe(true);

    mockNavigations[0].goBack();

    expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
    expect(mockNavigations[0].canGoBack()).toBe(false);

    // Returning to SessionList fires focus again in the real navigator. The
    // startup restore must already be consumed, otherwise the old Chat would be
    // pushed again and the user would be trapped in the same loop.
    mockScreenListeners.SessionList?.({ navigation: mockNavigations[0] }).focus?.();
    expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
  });

  it('does not reconnect an old paired Desktop without an active mode', async () => {
    await localKeyValueStore.remove('mira.mobile.desktopConnection.v1');
    await enableLastSessionLaunch();
    await saveLastOpenedSession({ sessionId: 'thread-42', source: 'remote-host' }, localKeyValueStore);
    const { remoteMiraHostClient } = jest.requireMock('../src/api/remoteMiraHost');
    await renderApp();
    expect(remoteMiraHostClient.restoreConnection).not.toHaveBeenCalled();
    expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
  });

  it('restores a local-provider last session above SessionList', async () => {
    jest.spyOn(runtimeRegistry.local, 'listSessions').mockResolvedValue([
      {
        id: 'local-42',
        title: '本地会话',
        updatedAt: new Date('2026-10-01T00:00:00Z'),
        source: 'local-provider',
      },
    ]);
    await enableLastSessionLaunch();
    await saveLastOpenedSession(
      { sessionId: 'local-42', title: '本地会话', source: 'local-provider' },
      localKeyValueStore,
    );

    await renderApp();

    expect(mockInitialRouteNames).toEqual(['SessionList']);
    expect(mockNavigationStacks[0]).toEqual([
      { name: 'SessionList' },
      {
        name: 'Chat',
        params: expect.objectContaining({ sessionId: 'local-42', source: 'local-provider' }),
      },
    ]);
  });

  it('falls back to the session list when a connected Host authoritatively lists it as absent', async () => {
    const { miraHostClient } = jest.requireMock('../src/api/miraHostClient');
    miraHostClient.listSessions.mockResolvedValue([]);

    await enableLastSessionLaunch();
    await saveLastOpenedSession(
      { sessionId: 'thread-deleted', title: '已删除', source: 'remote-host' },
      localKeyValueStore,
    );

    await renderApp();

    expect(mockInitialRouteNames).toEqual(['SessionList']);
    expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
  });

  it('restores the remote session into Chat while the Host is unavailable', async () => {
    // restoreConnection rejecting models a temporarily unreachable Host: the
    // credential is kept and connectionStatus becomes "reconnecting".
    const { remoteMiraHostClient } = jest.requireMock('../src/api/remoteMiraHost');
    remoteMiraHostClient.restoreConnection.mockRejectedValueOnce(new Error('host unreachable'));

    await enableLastSessionLaunch();
    await saveLastOpenedSession(
      { sessionId: 'thread-42', title: '需求评审', source: 'remote-host' },
      localKeyValueStore,
    );

    await renderApp();

    expect(useHostStore.getState().connectionStatus).toBe('reconnecting');
    expect(mockInitialRouteNames).toEqual(['SessionList']);
    expect(mockNavigationStacks[0]).toEqual([
      { name: 'SessionList' },
      { name: 'Chat', params: expect.objectContaining({ sessionId: 'thread-42' }) },
    ]);
  });

  it('restores the remote session into Chat when session listing fails', async () => {
    // Host reports connected, but listing sessions errors. An unreachable listing
    // must not be reinterpreted as "the session was deleted".
    const { miraHostClient } = jest.requireMock('../src/api/miraHostClient');
    miraHostClient.listSessions.mockRejectedValue(new Error('list failed'));

    await enableLastSessionLaunch();
    await saveLastOpenedSession(
      { sessionId: 'thread-42', title: '需求评审', source: 'remote-host' },
      localKeyValueStore,
    );

    await renderApp();

    expect(mockInitialRouteNames).toEqual(['SessionList']);
    expect(mockNavigationStacks[0]).toEqual([
      { name: 'SessionList' },
      { name: 'Chat', params: expect.objectContaining({ sessionId: 'thread-42' }) },
    ]);
  });

  it('starts on the session list by default', async () => {
    await saveLastOpenedSession(
      { sessionId: 'thread-42', title: '需求评审', source: 'remote-host' },
      localKeyValueStore,
    );

    await renderApp();

    expect(mockInitialRouteNames).toEqual(['SessionList']);
    expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
  });

  it('mounts SessionList before update checks and does not connect a retained Direct intent on home launch', async () => {
    await enableAutoUpdateCheck();
    const { remoteMiraHostClient } = jest.requireMock('../src/api/remoteMiraHost');
    const { fetchLatestRelease } = jest.requireMock('../src/update/appUpdate');
    remoteMiraHostClient.restoreConnection.mockImplementation(() => new Promise(() => undefined));
    fetchLatestRelease.mockImplementation(() => new Promise(() => undefined));
    await renderApp(false);
    expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
    expect(remoteMiraHostClient.restoreConnection).not.toHaveBeenCalled();
    expect(fetchLatestRelease).not.toHaveBeenCalled();

    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(50);
      await flushMicrotasks();
    });
    expect(remoteMiraHostClient.restoreConnection).not.toHaveBeenCalled();
    expect(fetchLatestRelease).toHaveBeenCalledTimes(1);
    mockNavigations[0].navigate('Settings');
    expect(mockNavigationStacks[0].at(-1)?.name).toBe('Settings');
  });

  it('restores a local session without requesting Desktop recovery', async () => {
    const { remoteMiraHostClient } = jest.requireMock('../src/api/remoteMiraHost');
    remoteMiraHostClient.restoreConnection.mockImplementation(() => new Promise(() => undefined));
    jest.spyOn(runtimeRegistry.local, 'listSessions').mockResolvedValue([
      { id: 'local-42', title: '本地会话', updatedAt: new Date(), source: 'local-provider' },
    ]);
    await enableLastSessionLaunch();
    await saveLastOpenedSession({ sessionId: 'local-42', source: 'local-provider' }, localKeyValueStore);
    await renderApp();
    expect(remoteMiraHostClient.restoreConnection).not.toHaveBeenCalled();
    expect(mockNavigationStacks[0].at(-1)).toEqual({
      name: 'Chat', params: expect.objectContaining({ sessionId: 'local-42' }),
    });
  });

  it.each([false, true])('restores a delayed local session after ordinary touch but not explicit navigation (navigated=%s)', async (navigated) => {
    type LocalSessions = Awaited<ReturnType<typeof runtimeRegistry.local.listSessions>>;
    let finishListing!: (value: LocalSessions) => void;
    jest.spyOn(runtimeRegistry.local, 'listSessions').mockImplementation(
      () => new Promise(resolve => { finishListing = resolve; }),
    );
    await enableLastSessionLaunch();
    await saveLastOpenedSession({ sessionId: 'local-42', source: 'local-provider' }, localKeyValueStore);
    await renderApp(false);
    expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
    expect(mockStartupTouch).toBeDefined();
    mockStartupTouch?.();
    if (navigated) {
      mockNavigations[0].navigate('Settings');
      mockNavigations[0].goBack();
    }
    await ReactTestRenderer.act(async () => {
      finishListing([
        { id: 'local-42', title: '本地会话', updatedAt: new Date(), source: 'local-provider' },
      ]);
      await flushMicrotasks();
    });
    if (navigated) {
      expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
    } else {
      expect(mockNavigationStacks[0]).toEqual([
        { name: 'SessionList' },
        { name: 'Chat', params: expect.objectContaining({ sessionId: 'local-42' }) },
      ]);
    }
  });

  it('does not interrupt list interaction with a delayed remote restore after ordinary touch', async () => {
    const { remoteMiraHostClient } = jest.requireMock('../src/api/remoteMiraHost');
    let finishRestore!: (value: unknown) => void;
    remoteMiraHostClient.restoreConnection.mockImplementation(() => new Promise(resolve => { finishRestore = resolve; }));
    await enableLastSessionLaunch();
    await saveLastOpenedSession({ sessionId: 'thread-42', source: 'remote-host' }, localKeyValueStore);
    await renderApp();
    expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
    expect(mockStartupTouch).toBeDefined();
    mockStartupTouch?.();
    await ReactTestRenderer.act(async () => {
      finishRestore({ hostUrl: 'https://host.example' });
      await flushMicrotasks();
    });
    expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
  });

  it('never pushes a delayed remote restore over a user-selected route, even after returning to the list', async () => {
    const { remoteMiraHostClient } = jest.requireMock('../src/api/remoteMiraHost');
    let finishRestore!: (value: unknown) => void;
    remoteMiraHostClient.restoreConnection.mockImplementation(() => new Promise(resolve => { finishRestore = resolve; }));
    await enableLastSessionLaunch();
    await saveLastOpenedSession({ sessionId: 'thread-42', source: 'remote-host' }, localKeyValueStore);
    await renderApp();
    expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
    mockNavigations[0].navigate('Settings');
    mockNavigations[0].goBack();
    await ReactTestRenderer.act(async () => {
      finishRestore({ hostUrl: 'https://host.example' });
      await flushMicrotasks();
    });
    expect(mockNavigationStacks[0]).toEqual([{ name: 'SessionList' }]);
  });

  it('does not auto-prompt for a patch-only update', async () => {
    const { fetchLatestRelease } = jest.requireMock('../src/update/appUpdate');
    const { presentUpdatePrompt } = jest.requireMock('../src/update/updatePrompt');
    fetchLatestRelease.mockResolvedValue(nextRelease('patch'));
    await enableAutoUpdateCheck();

    await renderApp();

    expect(presentUpdatePrompt).not.toHaveBeenCalled();
  });

  it('auto-prompts for a minor update', async () => {
    const { fetchLatestRelease } = jest.requireMock('../src/update/appUpdate');
    const { presentUpdatePrompt } = jest.requireMock('../src/update/updatePrompt');
    const latest = nextRelease('minor');
    fetchLatestRelease.mockResolvedValue(latest);
    await enableAutoUpdateCheck();

    await renderApp();

    expect(presentUpdatePrompt).toHaveBeenCalledTimes(1);
    expect(presentUpdatePrompt).toHaveBeenCalledWith(latest);
  });

  it('auto-prompts for a major update', async () => {
    const { fetchLatestRelease } = jest.requireMock('../src/update/appUpdate');
    const { presentUpdatePrompt } = jest.requireMock('../src/update/updatePrompt');
    const latest = nextRelease('major');
    fetchLatestRelease.mockResolvedValue(latest);
    await enableAutoUpdateCheck();

    await renderApp();

    expect(presentUpdatePrompt).toHaveBeenCalledTimes(1);
    expect(presentUpdatePrompt).toHaveBeenCalledWith(latest);
  });
});
