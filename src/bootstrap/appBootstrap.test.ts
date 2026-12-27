import { DEFAULT_GENERAL_SETTINGS } from '../settings/generalSettings';
import type { LastOpenedSession } from '../session/lastOpenedSession';
import type { AppRelease } from '../update/appUpdate';
import {
  runAppBootstrap,
  restoreStartupConnection,
  checkStartupUpdate,
  type AppBootstrapDeps,
  type StartupConnectionDeps,
  type StartupUpdateDeps,
} from './appBootstrap';

const remoteTarget: LastOpenedSession = {
  sessionId: 'thread-1', title: '会话', source: 'remote-host',
  providerName: null, providerModel: null,
};
const localTarget: LastOpenedSession = {
  ...remoteTarget, sessionId: 'local-1', source: 'local-provider',
};
const localDeps = (overrides: Partial<AppBootstrapDeps> = {}): AppBootstrapDeps => ({
  loadGeneralSettings: async () => ({ ...DEFAULT_GENERAL_SETTINGS, autoCheckUpdates: false }),
  loadLastOpenedSession: jest.fn(async () => localTarget),
  listLocalSessions: jest.fn(async () => [{ id: localTarget.sessionId }]),
  ...overrides,
});
const lastSession = { ...DEFAULT_GENERAL_SETTINGS, launchBehavior: 'last-session' as const };
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

describe('local startup preparation', () => {
  it('reads settings first and does not read the last session for home launch', async () => {
    const deps = localDeps();
    const result = await runAppBootstrap(deps);
    expect(result.restoreTarget).toBeNull();
    expect(result.pendingRemoteRestore).toBeNull();
    expect(deps.loadLastOpenedSession).not.toHaveBeenCalled();
    expect(deps.listLocalSessions).not.toHaveBeenCalled();
  });

  it('restores a real local session without Desktop or R2 dependencies', async () => {
    const result = await runAppBootstrap(localDeps({ loadGeneralSettings: async () => lastSession }));
    expect(result.restoreTarget).toEqual(localTarget);
  });

  it('drops a deleted local session and isolates storage failures', async () => {
    const deps = localDeps({ loadGeneralSettings: async () => lastSession, listLocalSessions: async () => [] });
    expect((await runAppBootstrap(deps)).restoreTarget).toBeNull();
    expect((await runAppBootstrap({ ...deps, listLocalSessions: async () => { throw new Error('disk'); } })).restoreTarget).toBeNull();
    expect((await runAppBootstrap({ ...deps, loadLastOpenedSession: async () => { throw new Error('disk'); } })).restoreTarget).toBeNull();
    expect((await runAppBootstrap({ ...deps, loadGeneralSettings: async () => { throw new Error('disk'); } })).settings).toEqual(DEFAULT_GENERAL_SETTINGS);
  });

  it('preserves a remote launch intent without listing the Host or waiting for its connection', async () => {
    const deps = localDeps({ loadGeneralSettings: async () => lastSession, loadLastOpenedSession: async () => remoteTarget });
    const result = await runAppBootstrap(deps);
    expect(result.restoreTarget).toBeNull();
    expect(result.pendingRemoteRestore).toEqual(remoteTarget);
    expect(deps.listLocalSessions).not.toHaveBeenCalled();
  });

  it('defers a scoped cloud thread until account and selection checks, without consulting Desktop', async () => {
    const cloud = { ...remoteTarget, source: 'cloud-pi' as const, cloudAccountId: 'account-a' };
    const deps = localDeps({ loadGeneralSettings: async () => lastSession, loadLastOpenedSession: async () => cloud });
    const result = await runAppBootstrap(deps);
    expect(result.restoreTarget).toBeNull();
    expect(result.pendingRemoteRestore).toBeNull();
    expect(result.pendingCloudAgentRestore).toEqual(cloud);
    expect(deps.listLocalSessions).not.toHaveBeenCalled();
    const legacy = await runAppBootstrap({
      ...deps, loadLastOpenedSession: async () => ({ ...remoteTarget, source: 'cloud-pi' }),
    });
    expect(legacy.pendingCloudAgentRestore).toBeUndefined();
  });

  it('retains the existing Direct-only remote restore boundary', async () => {
    const result = await runAppBootstrap(localDeps({
      loadGeneralSettings: async () => lastSession,
      loadLastOpenedSession: async () => ({ ...remoteTarget, source: 'cloud-host' }),
    }));
    expect(result.restoreTarget).toBeNull();
    expect(result.pendingRemoteRestore).toBeNull();
  });

  it('does not commit a late local restore after cancellation', async () => {
    const listing = deferred<{ id: string }[]>();
    let cancelled = false;
    const result = runAppBootstrap(localDeps({
      loadGeneralSettings: async () => lastSession,
      listLocalSessions: () => listing.promise,
    }), () => cancelled);
    cancelled = true;
    listing.resolve([{ id: localTarget.sessionId }]);
    expect((await result).restoreTarget).toBeNull();
  });
});

describe('background connection restore', () => {
  const connectionDeps = (overrides: Partial<StartupConnectionDeps> = {}): StartupConnectionDeps => ({
    restoreIntent: jest.fn(async () => undefined),
    connectionKey: () => 'direct:1',
    setConnectionStatus: jest.fn(),
    reconnect: jest.fn(async () => ({ manifest: {} })),
    ...overrides,
  });

  it('does not connect without a selected authorized mode', async () => {
    const deps = connectionDeps({ connectionKey: () => null });
    expect(await restoreStartupConnection(deps)).toBeNull();
    expect(deps.reconnect).not.toHaveBeenCalled();
    expect(deps.setConnectionStatus).not.toHaveBeenCalled();
  });

  it('does not connect when intent restoration fails', async () => {
    const deps = connectionDeps({ restoreIntent: async () => { throw new Error('storage'); } });
    expect(await restoreStartupConnection(deps)).toBeNull();
    expect(deps.reconnect).not.toHaveBeenCalled();
  });

  it.each([
    ['connected', { manifest: {} }],
    ['disconnected', null],
  ])('reports %s only after the selected authority resolves', async (status, value) => {
    const deps = connectionDeps({ reconnect: async () => value });
    expect(await restoreStartupConnection(deps)).toBe('direct:1');
    expect(deps.setConnectionStatus).toHaveBeenNthCalledWith(1, 'connecting');
    expect(deps.setConnectionStatus).toHaveBeenLastCalledWith(status);
  });

  it('reports reconnecting on a transient failure', async () => {
    const deps = connectionDeps({ reconnect: async () => { throw new Error('host unreachable'); } });
    expect(await restoreStartupConnection(deps)).toBe('direct:1');
    expect(deps.setConnectionStatus).toHaveBeenLastCalledWith('reconnecting');
  });

  it('does not commit a stale completion after transport generation changes', async () => {
    const pending = deferred<unknown>();
    let key = 'direct:1';
    const deps = connectionDeps({ connectionKey: () => key, reconnect: () => pending.promise });
    const result = restoreStartupConnection(deps);
    await Promise.resolve();
    expect(deps.setConnectionStatus).toHaveBeenCalledWith('connecting');
    key = 'cloud:2';
    pending.resolve({ manifest: {} });
    expect(await result).toBeNull();
    expect(deps.setConnectionStatus).toHaveBeenCalledTimes(1);
  });

  it('does not commit a late completion after cancellation', async () => {
    const pending = deferred<unknown>();
    let cancelled = false;
    const deps = connectionDeps({ reconnect: () => pending.promise });
    const result = restoreStartupConnection(deps, () => cancelled);
    await Promise.resolve();
    cancelled = true;
    pending.resolve({ manifest: {} });
    expect(await result).toBeNull();
    expect(deps.setConnectionStatus).toHaveBeenCalledTimes(1);
  });
});

describe('background update check', () => {
  const release = (major: number, minor: number, patch: number): AppRelease => ({
    version: { major, minor, patch }, displayVersion: `${major}.${minor}.${patch}`,
    notes: null, apkUrl: 'https://assets.tomz.io/apk', sha256: 'a'.repeat(64),
  });
  const updateDeps = (overrides: Partial<StartupUpdateDeps> = {}): StartupUpdateDeps => ({
    fetchLatestRelease: jest.fn(async () => release(0, 4, 0)),
    parseCurrentVersion: () => ({ major: 0, minor: 3, patch: 11 }),
    presentUpdatePrompt: jest.fn(),
    ...overrides,
  });

  it('does not request updates when disabled', async () => {
    const deps = updateDeps();
    await checkStartupUpdate(deps, false);
    expect(deps.fetchLatestRelease).not.toHaveBeenCalled();
  });
  it.each([
    ['major', release(1, 0, 0), true],
    ['minor', release(0, 4, 0), true],
    ['patch', release(0, 3, 12), false],
    ['equal', release(0, 3, 11), false],
  ])('keeps the existing %s prompt policy', async (_level, latest, prompts) => {
    const deps = updateDeps({ fetchLatestRelease: async () => latest });
    await checkStartupUpdate(deps, true);
    expect(deps.presentUpdatePrompt).toHaveBeenCalledTimes(prompts ? 1 : 0);
    if (prompts) expect(deps.presentUpdatePrompt).toHaveBeenCalledWith(latest);
  });
  it('isolates network errors and invalid installed versions', async () => {
    const failed = updateDeps({ fetchLatestRelease: async () => { throw new Error('network down'); } });
    await checkStartupUpdate(failed, true);
    expect(failed.presentUpdatePrompt).not.toHaveBeenCalled();
    const invalid = updateDeps({ parseCurrentVersion: () => null });
    await checkStartupUpdate(invalid, true);
    expect(invalid.presentUpdatePrompt).not.toHaveBeenCalled();
  });
  it('does not show a late prompt after unmount', async () => {
    const pending = deferred<AppRelease>();
    let cancelled = false;
    const deps = updateDeps({ fetchLatestRelease: () => pending.promise });
    const result = checkStartupUpdate(deps, true, () => cancelled);
    cancelled = true;
    pending.resolve(release(1, 0, 0));
    await result;
    expect(deps.presentUpdatePrompt).not.toHaveBeenCalled();
  });
});
