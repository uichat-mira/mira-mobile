import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { useDesktopConnectionStore, requestDesktopConnection } from './desktopConnectionAuthority';
import { useHostStore } from '../store/hostStore';
import { useTailscaleConnectivityStore } from '../store/tailscaleConnectivityStore';
import { remoteMiraHostClient } from '../api/remoteMiraHost';
import { cloudRemoteBusinessClient } from '../cloud/cloudRemoteBusiness';
import { TailscaleConnectivityLifecycle } from './TailscaleConnectivityLifecycle';

let mockNetworkChange: (() => void) | undefined;
jest.mock('./systemNetworkMonitor', () => ({
  subscribeToSystemNetworkChanges: (callback: () => void) => {
    mockNetworkChange = callback;
    return () => { mockNetworkChange = undefined; };
  },
}));

const target = 'https://desktop.example.ts.net';

describe('Desktop demand lifecycle', () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  let probe: jest.MockedFunction<ReturnType<typeof useTailscaleConnectivityStore.getState>['probe']>;
  beforeEach(() => {
    jest.useFakeTimers();
    useDesktopConnectionStore.setState({ mode: 'direct', generation: 100, demandedGeneration: null, hydrated: true, transitioning: false });
    useHostStore.setState({ config: { hostUrl: target, token: '' }, connectionStatus: 'disconnected' });
    useTailscaleConnectivityStore.getState().reset();
    const original = useTailscaleConnectivityStore.getState().probe;
    probe = jest.fn(async () => null);
    useTailscaleConnectivityStore.setState({ probe });
    jest.spyOn(remoteMiraHostClient, 'restoreConnection').mockResolvedValue(null);
    jest.spyOn(cloudRemoteBusinessClient, 'getManifest').mockRejectedValue(new Error('offline'));
    restoreProbe = () => useTailscaleConnectivityStore.setState({ probe: original });
  });
  let restoreProbe: () => void;
  afterEach(async () => {
    await ReactTestRenderer.act(async () => { renderer?.unmount(); });
    renderer = undefined;
    restoreProbe();
    useDesktopConnectionStore.setState({ mode: 'none', generation: 0, demandedGeneration: null, hydrated: false });
    useHostStore.getState().clearConfig();
    useTailscaleConnectivityStore.getState().reset();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });
  const mount = async () => {
    await ReactTestRenderer.act(async () => {
      renderer = ReactTestRenderer.create(<TailscaleConnectivityLifecycle />);
    });
  };
  const network = async () => {
    await ReactTestRenderer.act(async () => {
      mockNetworkChange?.();
      jest.advanceTimersByTime(901);
    });
  };
  it('does not probe retained Direct intent until explicit demand, then recovers on network change', async () => {
    await mount();
    await network();
    expect(probe).not.toHaveBeenCalled();
    await ReactTestRenderer.act(async () => { requestDesktopConnection('direct'); });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(target, 'startup');
    await network();
    expect(probe).toHaveBeenCalledWith(target, 'network-recovery');
    await ReactTestRenderer.act(async () => {
      useDesktopConnectionStore.setState({ mode: 'none', generation: 101, demandedGeneration: null });
    });
    await network();
    expect(probe).toHaveBeenCalledTimes(2);
  });
  it('does not discover Relay on a network event before Cloud has been used', async () => {
    useDesktopConnectionStore.setState({ mode: 'cloud', generation: 200, demandedGeneration: null });
    await mount();
    await network();
    expect(cloudRemoteBusinessClient.getManifest).not.toHaveBeenCalled();
    await ReactTestRenderer.act(async () => { requestDesktopConnection('cloud'); });
    await network();
    expect(cloudRemoteBusinessClient.getManifest).toHaveBeenCalledTimes(1);
    expect(useDesktopConnectionStore.getState().cloudConnectionStatus).toBe('reconnecting');
  });
});
