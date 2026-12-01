import { cloudSessionStore } from '../cloud/cloudSessionStore';
import { useCloudAccountStore } from '../cloud/cloudAccountStore';
import {
  AccountServiceCatalogCache,
  accountServiceIdentity,
  discoverAccountMcpService,
  type IssuedAccountServiceCredential,
} from './accountServiceRegistry';
import { ToolApprovalRequiredError } from '../tools/toolGatewayClient';

const CAPABILITY_RESOURCE_URI = 'mira://service/member-mail/capabilities';
const APP_ID = 'app-member-mail-fixture';
const SERVICE_ID = 'member-mail';
const MCP_URL = 'https://member-mail.example.test/mcp';
const CLOUD_AUTH_URL = 'https://cloud-auth.example.test';
const SESSION = 'mcs_v1.session.secret';
const ACCOUNT = 'account-1';
const SCOPES = ['member.read'];

const credential: IssuedAccountServiceCredential = {
  token: 'member-read-token',
  tokenType: 'Bearer',
  appId: APP_ID, resource: MCP_URL,
  serviceId: SERVICE_ID,
  revision: 1,
  expiresAt: '2099-01-01T00:00:00.000Z',
  claims: {
    accountId: ACCOUNT,
    deviceId: 'device-1',
    scopes: SCOPES,
    expiresAt: '2099-01-01T00:00:00.000Z',
  },
};

const tool = (
  name: string,
  properties: Record<string, unknown>,
  required: string[] = [],
) => ({
  name,
  description: name + ' description',
  inputSchema: {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  },
});

const tools = [
  tool('member_list', {}),
  tool('member_search', { query: { type: 'string' } }),
  tool('member_get', { messageId: { type: 'string' } }, ['messageId']),
];

const toolsWithWrite = [
  ...tools,
  tool('member_send', { draftId: { type: 'string' } }),
];

const capability = (
  id: string,
  access: 'read' | 'write' | 'send' | 'destructive',
  toolNames: string[],
  confirmation = 'none',
) => ({
  id,
  title: id,
  description: id + ' description',
  access,
  requiredScopes: access === 'read' ? SCOPES : [...SCOPES, 'member.write'],
  confirmation,
  tools: toolNames,
});

const manifest = {
  schema: 'mira.service-capabilities/v1',
  version: '1.0.0',
  service: {
    id: SERVICE_ID,
    name: 'Member Mail',
    description: 'Member Mail service',
    documentation: 'https://example.test/member-mail',
    mcp: {
      serverName: 'member-mail',
      serverVersion: '0.1.0',
      sdk: '@modelcontextprotocol/server@2.4.0',
      protocolVersions: ['2026-07-28'],
    },
  },
  capabilities: [
    capability('member-mail.read', 'read', [
      'member_list',
      'member_search',
      'member_get',
    ]),
  ],
  fallback: {
    unknownSchema: 'Ignore this resource.',
    unclassifiedTools: 'Keep every tools/list entry visible.',
  },
};

const governance = [
  { toolRef: 'member_search', riskHints: ['sensitive-data-read'] },
  { toolRef: 'member_get', riskHints: ['sensitive-data-read'] },
];

const catalogEntry = (overrides: Record<string, unknown> = {}) => ({
  appId: APP_ID,
  serviceId: SERVICE_ID,
  projectId: 'member-mail',
  appName: 'Fixture Member Application',
  name: 'Member Mail',
  type: 'mcp',
  protocol: { name: 'mcp', version: '2026-07-28', endpoint: MCP_URL },
  resource: MCP_URL,
  scopes: SCOPES,
  capabilities: manifest.capabilities.map(({ id, title, description, tools: toolRefs }) => ({
    id,
    title,
    description,
    toolRefs,
  })),
  toolGovernance: governance,
  revision: 1,
  manifestRevision: 1,
  ...overrides,
});

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const rpc = (id: unknown, result: unknown): Response =>
  json(200, { jsonrpc: '2.0', id, result });

const fixtureFetch = (options: {
  resource?: unknown | null;
  tools?: unknown[];
  resourceFailure?: { method: string; status?: number; wrongTarget?: boolean };
} = {}) =>
  jest.fn(async (url: string, init?: RequestInit): Promise<Response> => {
    if (url !== MCP_URL) throw new Error('unexpected URL ' + url);
    const body = JSON.parse(String(init?.body)) as {
      id?: number;
      method: string;
      params?: { name?: string; uri?: string };
    };
    if (body.method === 'server/discover') {
      return rpc(body.id, {
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: {}, resources: {} },
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'member-mail', version: '0.1.0' } },
      });
    }
    if (body.method === 'tools/list') {
      return rpc(body.id, { tools: options.tools ?? tools });
    }
    if (body.method === options.resourceFailure?.method) {
      if (options.resourceFailure.wrongTarget) {
        const response = json(200, {});
        Object.defineProperty(response, 'url', { value: 'https://other.example.test/mcp' });
        return response;
      }
      if (options.resourceFailure.status) return json(options.resourceFailure.status, { error: 'fixture failure' });
      throw new Error('optional Resource transport unavailable');
    }
    if (body.method === 'resources/list') {
      return rpc(body.id, {
        resources: options.resource === null
          ? []
          : [{
              uri: CAPABILITY_RESOURCE_URI,
              name: 'member-mail-service-capabilities',
              mimeType: 'application/json',
            }],
      });
    }
    if (body.method === 'resources/read') {
      return rpc(body.id, {
        contents: [{
          uri: CAPABILITY_RESOURCE_URI,
          mimeType: 'application/json',
          text: JSON.stringify(options.resource ?? manifest),
        }],
      });
    }
    if (body.method === 'tools/call') {
      return rpc(body.id, {
        content: [{ type: 'text', text: 'first page' }],
        structuredContent: {
          nextCursor: 'page-two-fixture',
          coverage: { partial: false },
        },
      });
    }
    return rpc(body.id, { isError: true });
  });

const discover = (
  fetchImpl: jest.Mock,
  overrides: {
    credential?: IssuedAccountServiceCredential;
    accountId?: string;
    liveSession?: boolean;
    catalogEntry?: Record<string, unknown>;
  } = {},
) => {
  const accountId = overrides.accountId ?? ACCOUNT;
  const stored = {
    schemaVersion: 1 as const,
    account: { id: accountId, username: 'fixture' },
    sessionToken: SESSION,
    expiresAt: '2099-01-01T00:00:00.000Z',
    savedAt: '2026-11-24T00:00:00.000Z',
  };
  const catalogFetch = jest.fn(async () => json(200, {
    services: [catalogEntry(overrides.catalogEntry)],
  })) as unknown as typeof fetch;
  return discoverAccountMcpService(
    {
      accountId,
      serviceId: accountServiceIdentity({ appId: APP_ID, serviceId: SERVICE_ID, resource: MCP_URL }),
    },
    {
      loadSession: overrides.liveSession ? () => cloudSessionStore.load() : async () => stored,
      currentCloud: overrides.liveSession
        ? () => ({
            status: useCloudAccountStore.getState().status,
            accountId: useCloudAccountStore.getState().account?.id ?? null,
          })
        : () => ({ status: 'signed_in', accountId }),
      catalog: new AccountServiceCatalogCache({ baseUrl: CLOUD_AUTH_URL, fetchImpl: catalogFetch }),
      baseUrl: CLOUD_AUTH_URL,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      credentialRequester: jest.fn(async () => overrides.credential ?? credential),
    },
  );
};

describe('Trusted MCP service discovery contract', () => {
  it('maps every real tool and the trusted capability resource without a service whitelist', async () => {
    const fetchImpl = fixtureFetch();
    const snapshot = await discover(fetchImpl);
    expect(snapshot.service.name).toBe('Member Mail');
    expect(snapshot.service.id)
      .toBe(accountServiceIdentity({ appId: APP_ID, serviceId: SERVICE_ID, resource: MCP_URL }));
    expect(snapshot.tools.map((entry) => entry.name)).toEqual([
      'member_list',
      'member_search',
      'member_get',
    ]);
    expect(snapshot.tools[1].parameters).toEqual(tools[1].inputSchema);
    expect(snapshot.tools[2].parameters).toEqual(tools[2].inputSchema);
    expect(snapshot.tools[0].sensitiveResult?.kind).toBe('unclassified-account-service-result');
    expect(snapshot.tools[1].sensitiveResult).toEqual({
      serviceId: accountServiceIdentity({ appId: APP_ID, serviceId: SERVICE_ID, resource: MCP_URL }),
      toolName: 'member_search',
      kind: 'sensitive-data-read',
    });
    expect(snapshot.tools[2].sensitiveResult).toEqual({
      serviceId: accountServiceIdentity({ appId: APP_ID, serviceId: SERVICE_ID, resource: MCP_URL }),
      toolName: 'member_get',
      kind: 'sensitive-data-read',
    });
    expect(snapshot.service.capabilities).toEqual([{
      id: 'member-mail.read',
      name: 'member-mail.read',
      description: 'member-mail.read description',
      toolNames: ['member_list', 'member_search', 'member_get'],
    }]);
    expect(snapshot.degradation).toBe('none');
    expect(snapshot.initialToolNames).toEqual([]);

    const mcpCalls = fetchImpl.mock.calls.filter(
      (entry: [string, RequestInit?]) => entry[0] === MCP_URL,
    );
    expect(mcpCalls.length).toBeGreaterThan(0);
    for (const [, init] of mcpCalls as [string, RequestInit][]) {
      expect((init.headers as Record<string, string>).authorization)
        .toBe('Bearer member-read-token');
      expect(String(init.body)).not.toContain(SESSION);
      expect(String(init.body)).not.toContain('member-read-token');
    }
    expect(mcpCalls.some(([, init]) => String(init?.body).includes('whoami')))
      .toBe(false);
    expect(snapshot.tools.map((entry) => entry.name))
      .not.toContain('member_send');
  });

  it('degrades flat for a missing or unknown resource without dropping ordinary tools', async () => {
    for (const [resource, degradation] of [
      [null, 'no-resource'],
      [{ schema: 'mira.service-capabilities/v9' }, 'unknown-schema'],
      [{ ...manifest, service: { ...manifest.service, id: 'other' } }, 'identity-mismatch'],
    ] as const) {
      const snapshot = await discover(fixtureFetch({ resource }));
      expect(snapshot.degradation).toBe(degradation);
      expect(snapshot.tools.map((entry) => entry.name)).toEqual([
        'member_list',
        'member_search',
        'member_get',
      ]);
      expect(snapshot.tools[1].sensitiveResult).toBeDefined();
    }
  });

  it('rejects a credential bound to another account or scope', async () => {
    await expect(discover(fixtureFetch(), {
      credential: {
        ...credential,
        claims: { ...credential.claims, accountId: 'another' },
      },
    })).rejects.toMatchObject({ code: 'SERVICE_CREDENTIAL_IDENTITY_MISMATCH' });

    await expect(discover(fixtureFetch(), {
      credential: {
        ...credential,
        claims: {
          ...credential.claims,
          scopes: [...SCOPES, 'member.write'] as unknown as
            IssuedAccountServiceCredential['claims']['scopes'],
        },
      },
    })).rejects.toMatchObject({ code: 'SERVICE_CREDENTIAL_SCOPE_MISMATCH' });
  });

  it.each(['resources/list', 'resources/read'])('keeps authorized tools available if optional %s loses transport', async method => {
    const fetchImpl = fixtureFetch({ resourceFailure: { method } });
    const snapshot = await discover(fetchImpl, { catalogEntry: { capabilities: undefined } });
    expect(snapshot.service.toolNames).toEqual(tools.map(entry => entry.name));
    expect(snapshot.service.capabilities).toBeUndefined();
    expect(snapshot.degradation).toBe('resource-unavailable');
    const gateway = snapshot.executionGateway;
    if (!gateway?.resolveApproval) throw new Error('missing disclosure executor');
    const options = { disclosureRecipient: 'fixture model' };
    try {
      await gateway.callTool({ callId: 'fallback', name: 'member_search', arguments: '{}' }, options);
      throw new Error('approval required');
    } catch (error) {
      if (!(error instanceof ToolApprovalRequiredError)) throw error;
      expect((await gateway.resolveApproval(error.approval, 'approved', options)).status).toBe('completed');
    }
  });

  it('does not degrade an authorization failure into a usable catalog', async () => {
    await expect(discover(fixtureFetch({ resourceFailure: { method: 'resources/read', status: 401 } })))
      .rejects.toMatchObject({ kind: 'unauthorized' });
  });

  it('does not treat a changed response endpoint as optional metadata failure', async () => {
    await expect(discover(fixtureFetch({ resourceFailure: { method: 'resources/read', wrongTarget: true } })))
      .rejects.toMatchObject({ code: 'MCP_RESPONSE_TARGET_CHANGED' });
  });

  it('does not remove authorized tools when optional governance is absent', async () => {
    for (const toolGovernance of [undefined, []]) {
      const fetchImpl = fixtureFetch();
      const snapshot = await discover(fetchImpl, { catalogEntry: { toolGovernance } });
      expect(snapshot.service.toolNames).toEqual(tools.map(entry => entry.name));
      expect(snapshot.tools.every(entry => entry.sensitiveResult?.kind === 'unclassified-account-service-result')).toBe(true);
      await expect(snapshot.executionGateway?.callTool({
        callId: 'unknown', name: 'member_search', arguments: '{}',
      })).rejects.toBeInstanceOf(ToolApprovalRequiredError);
      expect(fetchImpl.mock.calls.some(([, init]) =>
        String(init?.body).includes('"method":"tools/call"'))).toBe(false);
    }
  });

  it('rejects a legacy service whose real list contradicts its explicit scope contract', async () => {
    const resource = {
      ...manifest,
      capabilities: [...manifest.capabilities, capability('member-mail.send', 'send', ['member_send'])],
    };
    const fetchImpl = fixtureFetch({ resource, tools: toolsWithWrite });
    await expect(discover(fetchImpl)).rejects.toMatchObject({ code: 'SERVICE_TOOL_SCOPE_CONTRADICTION' });
    expect(fetchImpl.mock.calls.some(([, init]) =>
      String(init?.body).includes('"method":"tools/call"'))).toBe(false);
  });

  it('forwards raw arguments and preserves the service result structure', async () => {
    const fetchImpl = fixtureFetch();
    const snapshot = await discover(fetchImpl);
    const raw = { query: 'mira', folder: 'all', limit: 50, cursor: 'opaque-cursor' };
    let approval: import('../tools/toolGatewayClient').ToolApprovalRequest | null = null;
    try {
      await snapshot.executionGateway?.callTool({
        callId: 'raw-call',
        name: 'member_search',
        arguments: JSON.stringify(raw),
      });
    } catch (error) {
      if (error instanceof ToolApprovalRequiredError) approval = error.approval;
      else throw error;
    }
    expect(approval).not.toBeNull();
    // The disclosure gate does not execute or rewrite the call before approval.
    expect(fetchImpl.mock.calls.some(([, init]) =>
      String(init?.body).includes('"method":"tools/call"'))).toBe(false);
    if (!approval) throw new Error('missing approval');
    const approved = await snapshot.executionGateway?.resolveApproval?.(approval, 'approved');
    expect(approved?.status).toBe('completed');
    if (approved?.status === 'completed') {
      const result = JSON.parse(approved.result.content) as {
        content?: unknown;
        structuredContent?: { nextCursor?: string; coverage?: unknown };
      };
      expect(result.structuredContent?.nextCursor).toBe('page-two-fixture');
      expect(result.structuredContent?.coverage).toEqual({ partial: false });
      expect(result.content).toEqual([{ type: 'text', text: 'first page' }]);
    }
    const call = fetchImpl.mock.calls.find(([, init]) => {
      const body = JSON.parse(String(init?.body)) as { method?: string };
      return body.method === 'tools/call';
    });
    expect(call).toBeDefined();
    const body = JSON.parse(String(call?.[1]?.body)) as {
      params?: { arguments?: Record<string, unknown> };
    };
    expect(body.params?.arguments).toEqual(raw);
  });

  it('keeps an ordinary standard service available without optional metadata', async () => {
    const snapshot = await discover(fixtureFetch({ resource: null }), {
      catalogEntry: { capabilities: undefined, toolGovernance: undefined },
    });
    expect(snapshot.tools.map((entry) => entry.name)).toEqual([
      'member_list',
      'member_search',
      'member_get',
    ]);
    expect(snapshot.tools.every(entry => entry.sensitiveResult?.kind === 'unclassified-account-service-result')).toBe(true);
    const request = { callId: 'ordinary', name: 'member_search', arguments: '{"query":"mira"}' };
    const gateway = snapshot.executionGateway;
    if (!gateway?.resolveApproval) throw new Error('missing disclosure executor');
    const options = { disclosureRecipient: 'fixture model' };
    try {
      await gateway.callTool(request, options);
      throw new Error('expected disclosure approval');
    } catch (error) {
      if (!(error instanceof ToolApprovalRequiredError)) throw error;
      const approved = await gateway.resolveApproval(error.approval, 'approved', options);
      expect(approved.status).toBe('completed');
    }
  });

  it('omits a stale governance reference from a changed tools/list', async () => {
    const snapshot = await discover(fixtureFetch({
      tools: tools.filter((entry) => entry.name !== 'member_get'),
    }), {
      catalogEntry: {
        toolGovernance: [
          ...governance,
          { toolRef: 'member_removed', riskHints: ['sensitive-data-read'] },
        ],
      },
    });
    expect(snapshot.tools.map((entry) => entry.name)).toEqual([
      'member_list',
      'member_search',
    ]);
    expect(snapshot.tools[1].sensitiveResult).toBeDefined();
  });

  it('rejects an old session after a same-account re-login or account change', async () => {
    const previous = useCloudAccountStore.getState();
    const storeSession = {
      schemaVersion: 1 as const,
      account: { id: ACCOUNT, username: 'fixture' },
      sessionToken: SESSION,
      expiresAt: '2099-01-01T00:00:00.000Z',
      savedAt: '2026-11-24T00:00:00.000Z',
    };
    const load = jest.spyOn(cloudSessionStore, 'load').mockResolvedValue(storeSession);
    useCloudAccountStore.setState({
      status: 'signed_in',
      account: storeSession.account,
    });
    try {
      const snapshot = await discover(fixtureFetch(), { liveSession: true });
      await expect(snapshot.assertCurrent?.()).resolves.toBeUndefined();
      load.mockResolvedValue({ ...storeSession, sessionToken: 'new-session-same-account' });
      await expect(snapshot.assertCurrent?.()).rejects.toMatchObject({
        code: 'SERVICE_REGISTRY_SESSION_CHANGED',
      });
      load.mockResolvedValue({ ...storeSession, expiresAt: '2020-01-01T00:00:00.000Z' });
      await expect(snapshot.assertCurrent?.()).rejects.toMatchObject({
        code: 'SERVICE_REGISTRY_SESSION_EXPIRED',
      });
      load.mockResolvedValue(storeSession);
      useCloudAccountStore.setState({ account: { id: 'account-2', username: 'other' } });
      await expect(snapshot.assertCurrent?.()).rejects.toMatchObject({
        code: 'SERVICE_REGISTRY_ACCOUNT_CHANGED',
      });
    } finally {
      load.mockRestore();
      useCloudAccountStore.setState(previous);
    }
  });
});
