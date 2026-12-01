import { parseMcpAnnotations } from './mcpToolRisk';
import { McpServiceBinding } from './mcpServiceBinding';
import type { ToolGatewayClient } from '../tools/toolGatewayClient';
import type { McpServiceDiscovery } from './mcpServiceBinding';

const executor = (): ToolGatewayClient => ({
  listTools: jest.fn(async () => []),
  callTool: jest.fn(async () => ({ content: 'ok' })),
});

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  service: {
    id: 'fixture-svc',
    name: 'Fixture',
    toolNames: ['fixture_read'],
  },
  tools: [{
    name: 'fixture_read',
    description: 'Read fixture',
    parameters: { type: 'object' },
  }],
  catalogRevision: 'rev-1',
  degradation: 'none' as const,
  accountId: 'account-a',
  initialToolNames: ['fixture_read'],
  expiresAt: 1_000_000,
  bindingKey: 'account-a:instance-1',
  executionGateway: executor(),
  assertCurrent: () => undefined,
  ...overrides,
});

const discovery = (
  snapshots: ReturnType<typeof snapshot>[] = [snapshot()],
): McpServiceDiscovery & { discover: jest.Mock } => {
  let index = 0;
  return {
    discover: jest.fn(async () => {
      const value = snapshots[Math.min(index, snapshots.length - 1)];
      index += 1;
      return value;
    }),
  } as McpServiceDiscovery & { discover: jest.Mock };
};

describe('McpServiceBinding', () => {
  it('binds risk to the exact live definition and explicit trust; invalidation does not leave a low rating', async () => {
    let now = 1000;
    let authorized = true;
    const firstTool = { ...snapshot().tools[0], mcpAnnotations: parseMcpAnnotations({ readOnlyHint: true }) };
    const secondTool = { ...firstTool, mcpAnnotations: parseMcpAnnotations({ readOnlyHint: false, destructiveHint: true }) };
    const adapter = discovery([
      snapshot({ tools: [firstTool], annotationTrust: 'trusted', assertCurrent: () => {
        if (!authorized) throw new Error('revoked');
      } }),
      snapshot({ tools: [secondTool], catalogRevision: 'rev-2', annotationTrust: 'trusted' }),
      snapshot({ tools: [firstTool], catalogRevision: 'rev-3' }),
    ]);
    const binding = new McpServiceBinding({ discovery: adapter, now: () => now, maxAgeMs: 500 });
    const first = await binding.discover({ accountId: 'account-a' });
    if (first.status !== 'ready') throw new Error('discovery failed');
    const [manifest] = await first.gateway.listTools();
    expect(await first.gateway.assessToolRisk(manifest)).toMatchObject({
      level: 'low', source: { serviceId: 'fixture-svc', toolName: 'fixture_read', catalogRevision: 'rev-1' },
    });
    expect(await first.gateway.assessToolRisk({ ...manifest })).toMatchObject({ level: 'unknown', reason: 'not-current-tool' });
    authorized = false;
    expect(await first.gateway.assessToolRisk(manifest)).toMatchObject({ level: 'unknown', reason: 'binding-stale' });
    authorized = true;
    now += 501;
    expect(await first.gateway.assessToolRisk(manifest)).toMatchObject({ level: 'unknown', reason: 'binding-stale' });
    const second = await binding.discover({ accountId: 'account-a' });
    if (second.status !== 'ready') throw new Error('refresh failed');
    const [updated] = await second.gateway.listTools();
    expect(await second.gateway.assessToolRisk(updated)).toMatchObject({ level: 'high' });
    expect(await second.gateway.assessToolRisk(manifest)).toMatchObject({ level: 'unknown' });
    expect(await first.gateway.assessToolRisk(manifest)).toMatchObject({ level: 'unknown' });
    binding.invalidate();
    expect(await second.gateway.assessToolRisk(updated)).toMatchObject({ level: 'unknown', reason: 'binding-stale' });
    const third = await binding.discover({ accountId: 'account-b' });
    if (third.status !== 'ready') throw new Error('discovery failed');
    const [untrusted] = await third.gateway.listTools();
    expect(await third.gateway.assessToolRisk(untrusted)).toMatchObject({ level: 'unknown', reason: 'untrusted-annotations' });
    expect(await third.gateway.assessToolRisk(manifest)).toMatchObject({ level: 'unknown', reason: 'not-current-tool' });
  });

  it('keeps alias ownership when the same canonical name belongs to different bindings', async () => {
    const make = (id: string, readOnlyHint: boolean) => new McpServiceBinding({
      discovery: discovery([snapshot({
        service: { id, name: id, toolNames: ['fixture_read'] },
        tools: [{ ...snapshot().tools[0], mcpAnnotations: parseMcpAnnotations({
          readOnlyHint, destructiveHint: !readOnlyHint,
        }) }],
        annotationTrust: 'trusted',
        bindingKey: id,
        expiresAt: Number.POSITIVE_INFINITY,
      })]),
    });
    const a = await make('service-a', true).discover({ accountId: 'account-a' });
    const b = await make('service-b', false).discover({ accountId: 'account-a' });
    if (a.status !== 'ready' || b.status !== 'ready') throw new Error('discovery failed');
    const ga = a.gateway.withToolAliases(new Map([['fixture_read', 'alias_a']]));
    const gb = b.gateway.withToolAliases(new Map([['fixture_read', 'alias_b']]));
    const [ma] = await ga.listTools();
    const [mb] = await gb.listTools();
    expect(await ga.assessToolRisk(ma)).toMatchObject({ level: 'low', source: { serviceId: 'service-a', toolName: 'fixture_read' } });
    expect(await gb.assessToolRisk(mb)).toMatchObject({ level: 'high', source: { serviceId: 'service-b', toolName: 'fixture_read' } });
    expect(await ga.assessToolRisk(mb)).toMatchObject({ level: 'unknown', reason: 'not-current-tool' });
  });

  it('reuses valid metadata within the bounded window and refreshes after it', async () => {
    let now = 1_000;
    const adapter = discovery();
    const binding = new McpServiceBinding({
      serviceTypeId: 'fixture-svc',
      discovery: adapter,
      maxAgeMs: 500,
      now: () => now,
    });

    const first = await binding.discover({ accountId: 'account-a' });
    const second = await binding.discover({ accountId: 'account-a' });
    expect(first.status).toBe('ready');
    expect(second.status).toBe('ready');
    if (first.status !== 'ready' || second.status !== 'ready') return;
    expect(second.fromCache).toBe(true);
    expect(second.gateway).toBe(first.gateway);
    expect(adapter.discover).toHaveBeenCalledTimes(1);
    expect(binding.discoveryMetrics).toEqual({ discoveryCount: 1, cacheHits: 1 });

    now += 501;
    const refreshed = await binding.discover({ accountId: 'account-a' });
    expect(refreshed.status).toBe('ready');
    if (refreshed.status !== 'ready') return;
    expect(refreshed.gateway).not.toBe(first.gateway);
    expect(adapter.discover).toHaveBeenCalledTimes(2);
    // The replaced generation cannot execute a previously disclosed tool.
    await expect(first.gateway.callTool({
      callId: 'stale',
      name: 'fixture_read',
      arguments: '{}',
    })).rejects.toMatchObject({ code: 'MCP_SERVICE_UNAUTHORIZED' });
  });

  it('never reuses metadata past its credential/snapshot expiry or account change', async () => {
    let now = 1_000;
    const adapter = discovery([
      snapshot({ expiresAt: 1_100 }),
      snapshot({ expiresAt: 2_000 }),
      snapshot({ expiresAt: 2_000 }),
    ]);
    const binding = new McpServiceBinding({
      serviceTypeId: 'fixture-svc',
      discovery: adapter,
      maxAgeMs: 10_000,
      now: () => now,
    });

    await binding.discover({ accountId: 'account-a' });
    now = 1_101;
    const expired = await binding.discover({ accountId: 'account-a' });
    expect(expired.status).toBe('ready');
    expect(adapter.discover).toHaveBeenCalledTimes(2);

    const otherAccount = await binding.discover({ accountId: 'account-b' });
    expect(otherAccount.status).toBe('ready');
    expect(adapter.discover).toHaveBeenCalledTimes(3);
  });

  it('rejects a binding whose discovered service type does not match its stable type', async () => {
    const binding = new McpServiceBinding({
      serviceTypeId: 'fixture-svc',
      discovery: discovery([snapshot({
        service: {
          id: 'different-service',
          name: 'Different',
          toolNames: ['fixture_read'],
        },
      })]),
    });
    await expect(binding.discover({ accountId: 'account-a' })).resolves.toMatchObject({
      status: 'degraded',
      serviceTypeId: 'fixture-svc',
      notice: 'mcp-service-degraded',
      error: expect.objectContaining({
        code: 'MCP_SERVICE_IDENTITY_CHANGED',
      }),
    });
  });

  it('rejects a cancelled disclosure without touching the execution adapter', async () => {
    const binding = new McpServiceBinding({
      serviceTypeId: 'fixture-svc',
      discovery: discovery(),
    });
    const ready = await binding.discover({ accountId: 'account-a' });
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') return;
    const controller = new AbortController();
    controller.abort();
    await expect(ready.gateway.discloseTools({
      serviceId: 'fixture-svc',
    }, { signal: controller.signal })).rejects.toMatchObject({
      code: 'TOOL_CANCELLED',
    });
    expect(ready.snapshot.executionGateway?.callTool).not.toHaveBeenCalled();
  });

  it('drops only itself when its credential binding no longer validates', async () => {
    let valid = true;
    const adapter = discovery([
      snapshot({
        assertCurrent: () => {
          if (!valid) throw new Error('credential changed');
        },
      }),
    ]);
    const binding = new McpServiceBinding({
      serviceTypeId: 'fixture-svc',
      discovery: adapter,
    });
    const first = await binding.discover({ accountId: 'account-a' });
    expect(first.status).toBe('ready');
    if (first.status !== 'ready') return;

    valid = false;
    // A cached snapshot that no longer validates is dropped, not reused.
    await expect(binding.discover({ accountId: 'account-a' })).resolves.toMatchObject({
      status: 'degraded',
    });
    await expect(first.gateway.callTool({
      callId: 'after-revoke',
      name: 'fixture_read',
      arguments: '{}',
    })).rejects.toMatchObject({ code: 'MCP_SERVICE_UNAUTHORIZED' });
  });
});
