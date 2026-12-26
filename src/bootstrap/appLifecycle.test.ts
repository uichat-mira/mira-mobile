import type { ConnectionStatus } from '../types';
import {
  createAppLifecycleController,
  type AppLifecycleDeps,
} from './appLifecycle';

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

const createHarness = (
  restoreConnection: AppLifecycleDeps['restoreConnection'] = async () => ({
    connected: true,
  }),
) => {
  let connectionStatus: ConnectionStatus = 'connected';
  const setLocalAppState = jest.fn();
  const setConnectionStatus = jest.fn((status: ConnectionStatus) => {
    connectionStatus = status;
  });
  const restore = jest.fn(restoreConnection);

  const controller = createAppLifecycleController('active', {
    setLocalAppState,
    getConnectionStatus: () => connectionStatus,
    setConnectionStatus,
    restoreConnection: restore,
  });

  return {
    controller,
    setLocalAppState,
    setConnectionStatus,
    restore,
    getConnectionStatus: () => connectionStatus,
  };
};

describe('app lifecycle owner', () => {
  it('invalidates the account catalog only on resume, before local execution resumes', () => {
    const order: string[] = [];
    const controller = createAppLifecycleController('active', {
      invalidateAccountServices: () => order.push('catalog'),
      setLocalAppState: state => order.push(state),
      getConnectionStatus: () => 'disconnected',
      setConnectionStatus: jest.fn(),
      restoreConnection: jest.fn(),
    });
    controller.handleStateChange('background');
    controller.handleStateChange('inactive');
    controller.handleStateChange('active');
    controller.handleStateChange('active');
    expect(order).toEqual(['background', 'inactive', 'catalog', 'active', 'active']);
  });

  it('forwards background and active separately from the Desktop reconnect', async () => {
    const harness = createHarness();

    harness.controller.handleStateChange('background');
    expect(harness.setLocalAppState).toHaveBeenLastCalledWith('background');

    harness.controller.handleStateChange('active');
    expect(harness.setLocalAppState).toHaveBeenLastCalledWith('active');
    expect(harness.setConnectionStatus).toHaveBeenCalledWith('reconnecting');

    await flush();

    expect(harness.restore).toHaveBeenCalledTimes(1);
    expect(harness.getConnectionStatus()).toBe('connected');
  });

  it('ignores a stale resume completion after the app backgrounds again', async () => {
    const first = deferred<unknown | null>();
    const second = deferred<unknown | null>();
    const restoreConnection = jest
      .fn<Promise<unknown | null>, []>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const harness = createHarness(restoreConnection);

    harness.controller.handleStateChange('background');
    harness.controller.handleStateChange('active');
    expect(harness.getConnectionStatus()).toBe('reconnecting');

    harness.controller.handleStateChange('background');
    first.resolve({ connected: true });
    await flush();

    expect(harness.getConnectionStatus()).toBe('reconnecting');

    harness.controller.handleStateChange('active');
    expect(restoreConnection).toHaveBeenCalledTimes(2);

    second.resolve({ connected: true });
    await flush();

    expect(harness.getConnectionStatus()).toBe('connected');
  });

  it('drops an in-flight resume completion after dispose', async () => {
    const pending = deferred<unknown | null>();
    const harness = createHarness(() => pending.promise);

    harness.controller.handleStateChange('background');
    harness.controller.handleStateChange('active');
    harness.controller.dispose();

    pending.resolve({ connected: true });
    await flush();

    expect(harness.getConnectionStatus()).toBe('reconnecting');
  });

  it('keeps a failed active resume reconnecting', async () => {
    const harness = createHarness(async () => {
      throw new Error('host unavailable');
    });

    harness.controller.handleStateChange('background');
    harness.controller.handleStateChange('active');
    await flush();

    expect(harness.getConnectionStatus()).toBe('reconnecting');
  });
});
