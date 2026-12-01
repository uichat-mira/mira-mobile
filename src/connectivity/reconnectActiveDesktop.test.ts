import { requestDesktopConnection, useDesktopConnectionStore, type DesktopConnectionMode } from './desktopConnectionAuthority';
import { demandedDesktopConnectionKey, reconnectActiveDesktop } from './reconnectActiveDesktop';

describe('selected Desktop transport recovery', () => {
  beforeEach(() => useDesktopConnectionStore.setState({ mode: 'none', generation: 0, transitioning: false }));
  afterEach(() => useDesktopConnectionStore.setState({ mode: 'none', transitioning: false }));

  it.each(['direct', 'cloud', 'none'] as const)('recovers only %s', async (mode: DesktopConnectionMode) => {
    useDesktopConnectionStore.setState({ mode });
    const direct = jest.fn(async () => 'direct-ready');
    const cloud = jest.fn(async () => 'cloud-ready');
    await expect(reconnectActiveDesktop({ direct, cloud })).resolves.toBe(mode === 'none' ? null : mode + '-ready');
    expect(direct).toHaveBeenCalledTimes(mode === 'direct' ? 1 : 0);
    expect(cloud).toHaveBeenCalledTimes(mode === 'cloud' ? 1 : 0);
  });

  it('does not consider retained intent a recovery demand and deduplicates actual recovery', async () => {
    useDesktopConnectionStore.setState({ mode: 'direct', generation: 10, demandedGeneration: null });
    expect(demandedDesktopConnectionKey()).toBeNull();
    expect(requestDesktopConnection('cloud')).toBe(false);
    expect(requestDesktopConnection('direct')).toBe(true);
    expect(demandedDesktopConnectionKey()).toBe('direct:10');
    let finish!: (value: string) => void;
    const direct = jest.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    const cloud = jest.fn(async () => 'cloud');
    const a = reconnectActiveDesktop({ direct, cloud });
    const b = reconnectActiveDesktop({ direct, cloud });
    expect(direct).toHaveBeenCalledTimes(1);
    finish('ready');
    await expect(Promise.all([a, b])).resolves.toEqual(['ready', 'ready']);
    useDesktopConnectionStore.setState({ mode: 'cloud', generation: 11 });
    expect(demandedDesktopConnectionKey()).toBeNull();
  });

  it('discards late recovery after a switch and never falls back', async () => {
    useDesktopConnectionStore.setState({ mode: 'direct', generation: 1 });
    let finish!: (value: string) => void;
    const direct = jest.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    const cloud = jest.fn(async () => 'cloud-ready');
    const pending = reconnectActiveDesktop({ direct, cloud });
    useDesktopConnectionStore.setState({ mode: 'cloud', generation: 2 });
    finish('direct-ready');
    await expect(pending).resolves.toBeNull();
    expect(cloud).not.toHaveBeenCalled();
    await expect(reconnectActiveDesktop({ direct, cloud })).resolves.toBe('cloud-ready');
  });
});
