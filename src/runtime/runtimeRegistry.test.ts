import type { Session } from '../types';
import type { ConversationRuntime, RuntimeEvent } from './conversationRuntime';
import { RuntimeRegistry } from './runtimeRegistry';
import { RemoteHostError } from '../api/remoteHttp';
import { useDesktopConnectionStore } from '../connectivity/desktopConnectionAuthority';
import { useCloudAccountStore } from '../cloud/cloudAccountStore';

const session = (id: string, source: Session['source'], updatedAt: string): Session => ({
  id,
  title: id,
  source,
  updatedAt: new Date(updatedAt),
});

const runtime = (kind: ConversationRuntime['kind'], sessions: Session[]): ConversationRuntime => ({
  kind,
  listSessions: async () => sessions,
  deleteSession: async () => undefined,
  getMessages: async () => [],
  sendMessage: async () => (async function* (): AsyncIterable<RuntimeEvent> {})(),
  cancelActiveRun: () => undefined,
});

describe('RuntimeRegistry', () => {
  beforeEach(() => useDesktopConnectionStore.setState({ mode: 'direct', transitioning: false }));
  afterEach(() => useDesktopConnectionStore.setState({ mode: 'none' }));
  it('merges remote and local sessions by updated time', async () => {
    const registry = new RuntimeRegistry(
      runtime('local-provider', [session('local-1', 'local-provider', '2026-09-06T02:00:00.000Z')]) as never,
      runtime('remote-host', [session('remote-1', 'remote-host', '2026-09-06T01:00:00.000Z')]) as never,
    );

    await expect(registry.listSessions()).resolves.toMatchObject([
      { id: 'local-1', source: 'local-provider' },
      { id: 'remote-1', source: 'remote-host' },
    ]);
  });

  it('queries only the requested session source', async () => {
    let localCalls = 0;
    let remoteCalls = 0;
    const local = runtime('local-provider', [session('local-1', 'local-provider', '2026-09-06T02:00:00.000Z')]);
    const remote = runtime('remote-host', [session('remote-1', 'remote-host', '2026-09-06T01:00:00.000Z')]);
    local.listSessions = async () => {
      localCalls += 1;
      return [session('local-1', 'local-provider', '2026-09-06T02:00:00.000Z')];
    };
    remote.listSessions = async () => {
      remoteCalls += 1;
      return [session('remote-1', 'remote-host', '2026-09-06T01:00:00.000Z')];
    };
    const registry = new RuntimeRegistry(local as never, remote as never);

    await expect(registry.listSessions('local-provider')).resolves.toMatchObject([
      { id: 'local-1', source: 'local-provider' },
    ]);
    expect(localCalls).toBe(1);
    expect(remoteCalls).toBe(0);

    await expect(registry.listSessions('remote-host')).resolves.toMatchObject([
      { id: 'remote-1', source: 'remote-host' },
    ]);
    expect(localCalls).toBe(1);
    expect(remoteCalls).toBe(1);
  });

  it('shares concurrent remote list reads for a single generation, not across a switch', async () => {
    useDesktopConnectionStore.setState({ mode: 'direct', generation: 20, demandedGeneration: null });
    const local = runtime('local-provider', []);
    const remote = runtime('remote-host', []);
    let finish!: (value: Session[]) => void;
    const list = jest.spyOn(remote, 'listSessions').mockImplementation(
      () => new Promise(resolve => { finish = resolve; }),
    );
    const registry = new RuntimeRegistry(local as never, remote as never);
    const first = registry.listSessions('remote-host');
    const second = registry.listSessions('remote-host');
    expect(list).toHaveBeenCalledTimes(1);
    useDesktopConnectionStore.setState({ mode: 'none', generation: 21, demandedGeneration: null });
    finish([session('old', 'remote-host', '2026-09-06T02:00:00.000Z')]);
    await expect(Promise.all([first, second])).resolves.toEqual([[], []]);
  });

  it('keeps the explicit Cloud Host source separate from paired Host and Local Provider', async () => {
    const local = runtime('local-provider', []);
    const paired = runtime('remote-host', []);
    const cloud = runtime('remote-host', [
      { ...session('cloud-thread', 'remote-host', '2026-11-16T00:00:00.000Z'), source: 'cloud-host' },
    ]);
    const cloudList = jest.spyOn(cloud, 'listSessions');
    const cloudDelete = jest.spyOn(cloud, 'deleteSession');
    const pairedList = jest.spyOn(paired, 'listSessions');
    const registry = new RuntimeRegistry(local as never, paired as never, cloud as never);

    useDesktopConnectionStore.setState({ mode: 'cloud' });
    await expect(registry.listSessions('cloud-host')).resolves.toMatchObject([
      { id: 'cloud-thread', source: 'cloud-host' },
    ]);
    expect(cloudList).toHaveBeenCalledTimes(1);
    expect(pairedList).not.toHaveBeenCalled();

    await registry.deleteSession('cloud-thread', 'cloud-host');
    expect(cloudDelete).toHaveBeenCalledWith('cloud-thread');
    expect(registry.runtimeForSession('cloud-thread', 'cloud-host')).toBe(cloud);
    await registry.listSessions('all');
    expect(cloudList).toHaveBeenCalledTimes(2);
    expect(pairedList).not.toHaveBeenCalled();
    useDesktopConnectionStore.setState({ mode: 'none' });
    await registry.listSessions('all');
    expect(cloudList).toHaveBeenCalledTimes(2);
    expect(pairedList).not.toHaveBeenCalled();
  });

  it('keeps the Pi source separate and routes it without Desktop authority', async () => {
    const local = runtime('local-provider', []);
    const paired = runtime('remote-host', []);
    const pi = runtime('cloud-pi', [session('c-20261212T031501-a1b2c3', 'cloud-pi', '2026-12-12T03:15:01.000Z')]);
    const piList = jest.spyOn(pi, 'listSessions');
    const piDelete = jest.spyOn(pi, 'deleteSession');
    const registry = new RuntimeRegistry(
      local as never,
      paired as never,
      undefined,
      async (threadId: string) => ({ kind: 'no_remote_work', threadId }),
      pi as never,
    );

    useCloudAccountStore.setState({
      status: 'signed_in',
      account: { id: 'account-a', username: 'alice' },
    });
    useDesktopConnectionStore.setState({ mode: 'none', transitioning: false });

    await expect(registry.listSessions('cloud-pi')).resolves.toMatchObject([
      { id: 'c-20261212T031501-a1b2c3', source: 'cloud-pi' },
    ]);
    await expect(registry.listSessions('all')).resolves.toMatchObject([
      { id: 'c-20261212T031501-a1b2c3', source: 'cloud-pi' },
    ]);
    expect(registry.runtimeForSession('c-20261212T031501-a1b2c3', 'cloud-pi')).toBe(pi);
    await registry.deleteSession('c-20261212T031501-a1b2c3', 'cloud-pi');
    expect(piList).toHaveBeenCalledTimes(2);
    expect(piDelete).toHaveBeenCalledWith('c-20261212T031501-a1b2c3');
    useCloudAccountStore.setState({ status: 'signed_out', account: null });
  });

  it('routes session deletion to the matching runtime only', async () => {
    const localDeletes: string[] = [];
    const remoteDeletes: string[] = [];
    const local = {
      ...runtime('local-provider', []),
      deleteSession: async (sessionId: string) => { localDeletes.push(sessionId); },
    };
    const remote = {
      ...runtime('remote-host', []),
      deleteSession: async (sessionId: string) => { remoteDeletes.push(sessionId); },
    };
    const endedThreads: string[] = [];
    const registry = new RuntimeRegistry(
      local as never,
      remote as never,
      undefined,
      async (threadId: string) => {
        endedThreads.push(threadId);
        return { kind: 'no_remote_work', threadId };
      },
    );

    await registry.deleteSession('local-1', 'local-provider');
    await registry.deleteSession('remote-1', 'remote-host');
    await registry.deleteSession('local-looking-remote', 'remote-host');

    expect(endedThreads).toEqual(['local-1']);
    expect(localDeletes).toEqual(['local-1']);
    expect(remoteDeletes).toEqual(['remote-1', 'local-looking-remote']);
  });

  it('keeps the local thread when its remote end is not confirmed', async () => {
    const localDeletes: string[] = [];
    const local = {
      ...runtime('local-provider', []),
      deleteSession: async (sessionId: string) => { localDeletes.push(sessionId); },
    };
    const registry = new RuntimeRegistry(
      local as never,
      runtime('remote-host', []) as never,
      undefined,
      async () => {
        throw new Error('remote cleanup not confirmed');
      },
    );

    await expect(
      registry.deleteSession('local-1', 'local-provider'),
    ).rejects.toThrow('remote cleanup not confirmed');
    expect(localDeletes).toEqual([]);
  });

  it('shows an empty list instead of a Remote failure with no Desktop pairing', async () => {
    const local = runtime('local-provider', []);
    const remote = runtime('remote-host', []) as ConversationRuntime;
    remote.listSessions = async () => {
      throw new RemoteHostError('PAIRING_REQUIRED', 'Not paired to Desktop');
    };
    const registry = new RuntimeRegistry(local as never, remote as never);

    await expect(registry.listSessions()).resolves.toEqual([]);
    await expect(registry.listSessions('remote-host')).rejects.toMatchObject({
      code: 'PAIRING_REQUIRED',
    });
  });

  it('does not hide genuine Local Provider storage failures when unpaired', async () => {
    const local = runtime('local-provider', []) as ConversationRuntime;
    const remote = runtime('remote-host', []) as ConversationRuntime;
    local.listSessions = async () => { throw new Error('local storage failed'); };
    remote.listSessions = async () => {
      throw new RemoteHostError('PAIRING_REQUIRED', 'Not paired to Desktop');
    };
    const registry = new RuntimeRegistry(local as never, remote as never);

    await expect(registry.listSessions()).rejects.toThrow('local storage failed');
  });

  it('still reports genuine Remote network errors with an empty local list', async () => {
    const local = runtime('local-provider', []);
    const remote = runtime('remote-host', []) as ConversationRuntime;
    remote.listSessions = async () => {
      throw new RemoteHostError('NETWORK_ERROR', 'Host offline');
    };
    const registry = new RuntimeRegistry(local as never, remote as never);

    await expect(registry.listSessions()).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
  });

  it('keeps the available source when the other source fails', async () => {
    const local = runtime('local-provider', [session('local-1', 'local-provider', '2026-09-06T02:00:00.000Z')]);
    const remote = runtime('remote-host', []) as ConversationRuntime;
    remote.listSessions = async () => { throw new Error('Host unavailable'); };
    const registry = new RuntimeRegistry(local as never, remote as never);

    await expect(registry.listSessions()).resolves.toMatchObject([{ id: 'local-1' }]);
  });
});
