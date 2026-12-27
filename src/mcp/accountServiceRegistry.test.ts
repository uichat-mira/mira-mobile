import type { StoredCloudSession } from '../cloud/cloudSessionStore';
import type { OpenAiMessage, OpenAiTool } from '../provider/openAiStandardClient';
import { PiCoreAgentLoop } from '../runtime/piAgentLoop';
import {
  TOOL_DISCLOSURE_TOOL,
  ToolApprovalRequiredError,
  type ToolGatewayClient,
  type ToolCallRequest,
  type ToolCallResult,
  type ToolManifest,
} from '../tools/toolGatewayClient';
import { LocalAgentToolGateway } from '../tools/localAgentToolGateway';
import {
  accountServiceIdentity,
  AccountMcpServiceDirectory,
  AccountServiceCatalogCache,
  parseAccountServiceCatalog,
  parseCloudAgentCatalog,
  parseIssuedAccountServiceCredential,
  requestAccountServiceCredential,
} from './accountServiceRegistry';
import { MCP_PROTOCOL_VERSION } from './mcpProtocolClient';

// Simulates a user decision on the actual gateway approval, not a bypass.
const approvedCall = async (gateway: ToolGatewayClient, request: ToolCallRequest): Promise<ToolCallResult> => {
  const options = { disclosureRecipient: 'fixture model' };
  try {
    await gateway.callTool(request, options);
    throw new Error('Expected explicit account-service disclosure approval');
  } catch (error) {
    if (!(error instanceof ToolApprovalRequiredError) || !gateway.resolveApproval) throw error;
    expect(error.approval.recipient).toBe(options.disclosureRecipient);
    const resolution = await gateway.resolveApproval(error.approval, 'approved', options);
    if (resolution.status !== 'completed') throw new Error('Approval did not complete');
    return resolution.result;
  }
};

const NOW = Date.parse('2026-11-24T10:00:00Z');
const BASE_URL = 'https://cloud.test';
const ACCOUNT_ID = 'account-a';
const SESSION_TOKEN = 'session-token-a';

const b64url = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

const identity = (serviceId: string, appId = 'app-fixture-' + serviceId, resource = 'https://' + serviceId + '.example/mcp') => ({ appId, serviceId, resource });
const localId = (serviceId: string) => accountServiceIdentity(identity(serviceId));

const credentialToken = (input: {
  accountId?: string;
  serviceId: string;
  appId?: string;
  resource?: string;
  audience?: string;
  scopes: string[];
  deviceId?: string;
  expiresInSeconds?: number;
  suffix?: string;
}): string => {
  const nowSeconds = Math.floor(NOW / 1000);
  return [
    b64url({ alg: 'EdDSA', typ: 'JWT', kid: 'fixture-key' }),
    b64url({
      iss: 'mira:cloud-auth',
      sub: input.accountId ?? ACCOUNT_ID,
      aud: input.audience ?? input.resource ?? identity(input.serviceId).resource,
      app_id: input.appId ?? identity(input.serviceId).appId,
      service_id: input.serviceId,
      resource: input.resource ?? identity(input.serviceId).resource,
      device_id: input.deviceId ?? 'device-a',
      scope: input.scopes,
      iat: nowSeconds,
      nbf: nowSeconds,
      exp: nowSeconds + (input.expiresInSeconds ?? 600),
    }),
    input.suffix ?? 'signature',
  ].join('.');
};

const canonical = (id: string) => {
  if (id === 'cloud-guanlan') return { audience: 'mira:cloud-guanlan', scopes: ['guanlan.read'] };
  if (id === 'cloud-shiyan') return { audience: 'mira:cloud-shiyan', scopes: ['shiyan:authenticate'] };
  if (id === 'who-you') return { audience: 'mira:who-you', scopes: ['whoyou.read'] };
  return undefined;
};

const definition = (input: {
  serviceId: string;
  appId?: string;
  resource?: string;
  displayName?: string;
  protocolName?: string;
  protocolVersion?: string;
  endpoint?: string;
  scopes?: string[];
  capabilities?: Array<{ id: string; title: string; description?: string; toolRefs: string[] }>;
  toolGovernance?: Array<{ toolRef: string; riskHints?: string[]; confirmationHint?: 'recommended' }>;
}) => {
  const serviceId = input.serviceId;
  return {
    ...identity(serviceId, input.appId, input.resource ?? input.endpoint),
    projectId: canonical(serviceId) ? serviceId : 'fixture-project',
    name: input.displayName ?? serviceId,
    appName: "Fixture application " + (input.appId ?? serviceId),
    type: 'mcp',
    protocol: {
      name: input.protocolName ?? 'mcp',
      version: input.protocolVersion ?? MCP_PROTOCOL_VERSION,
      endpoint: input.endpoint ?? `https://${serviceId}.example/mcp`,
    },
    scopes: input.scopes ?? canonical(serviceId)?.scopes ?? [`service:${serviceId}:read`],
    ...(input.capabilities ? { capabilities: input.capabilities } : {}),
    ...(input.toolGovernance ? { toolGovernance: input.toolGovernance } : {}),
  };
};

const catalogBody = (services: Array<{
  serviceId: string;
  appId?: string;
  resource?: string;
  displayName?: string;
  protocolName?: string;
  protocolVersion?: string;
  endpoint?: string;
  scopes?: string[];
  capabilities?: Array<{ id: string; title: string; description?: string; toolRefs: string[] }>;
  toolGovernance?: Array<{ toolRef: string; riskHints?: string[]; confirmationHint?: 'recommended' }>;
  appIconUrl?: string;
  revision?: number;
}>) => ({
  services: services.map((entry) => ({
    ...definition(entry),
    ...(entry.appIconUrl ? { appIconUrl: entry.appIconUrl } : {}),
    revision: entry.revision ?? 1,
    manifestRevision: 1,
  })),
});

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const mcpRpc = (id: unknown, result: unknown): Response =>
  json(200, { jsonrpc: '2.0', id, result });

const parseRequest = (init?: RequestInit): {
  id?: number;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
} => JSON.parse(String(init?.body)) as {
  id?: number;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
};

interface FetchFixture {
  fetchImpl: typeof fetch;
  catalogCalls: () => number;
  credentialCalls: Array<{ serviceId: string; expectedRevision: number }>;
  mcpCalls: Array<{ endpoint: string; tool: string; arguments: Record<string, unknown> }>;
}

const fetchFixture = (input: {
  catalog: () => unknown;
  toolsFor: (serviceId: string) => Array<Record<string, unknown>>;
  credential?: (serviceId: string, expectedRevision: number) => Response;
  tokenScopes?: (serviceId: string) => string[];
  resultFor?: (
    serviceId: string,
    tool: string,
    args: Record<string, unknown>,
  ) => Record<string, unknown> | undefined;
}): FetchFixture => {
  let catalogCount = 0;
  const credentialCalls: FetchFixture['credentialCalls'] = [];
  const mcpCalls: FetchFixture['mcpCalls'] = [];
  const fetchImpl = jest.fn(async (inputUrl: unknown, init?: RequestInit) => {
    const url = String(inputUrl);
    if (url === `${BASE_URL}/v1/application-services`) {
      catalogCount += 1;
      return json(200, input.catalog());
    }
    const credentialMatch = url.match(/^https:\/\/cloud\.test\/v1\/application-services\/([^/]+)\/([^/]+)\/credential$/u);
    if (credentialMatch) {
      const appId = decodeURIComponent(credentialMatch[1]);
      const serviceId = decodeURIComponent(credentialMatch[2]);
      const body = JSON.parse(String(init?.body)) as { expectedRevision: number; resource: string };
      credentialCalls.push({ serviceId, expectedRevision: body.expectedRevision });
      const record = (input.catalog() as { services: ReturnType<typeof definition>[] }).services.find(e => e.appId === appId && e.serviceId === serviceId);
      expect(record?.resource).toBe(body.resource);
      if (input.credential) return input.credential(serviceId, body.expectedRevision);
      return json(200, {
        token: credentialToken({
          serviceId,
          appId, resource: body.resource,
          scopes: input.tokenScopes?.(serviceId) ?? canonical(serviceId)?.scopes ?? [`service:${serviceId}:read`],
        }),
        tokenType: 'Bearer',
        appId, resource: body.resource,
        scopes: input.tokenScopes?.(serviceId) ?? canonical(serviceId)?.scopes ?? ['service:' + serviceId + ':read'],
        expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
        serviceId,
        revision: body.expectedRevision,
      });
    }
    const serviceId = new URL(url).hostname.split('.')[0];
    const request = parseRequest(init);
    if (request.method === 'server/discover') {
      return mcpRpc(request.id, {
        supportedVersions: [MCP_PROTOCOL_VERSION],
        capabilities: { tools: {} },
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: serviceId + '-server', version: '1.0.0' } },
      });
    }
    if (request.method === 'tools/list') {
      return mcpRpc(request.id, { tools: input.toolsFor(serviceId) });
    }
    if (request.method === 'tools/call') {
      mcpCalls.push({
        endpoint: url,
        tool: request.params?.name ?? '',
        arguments: request.params?.arguments ?? {},
      });
      if (serviceId === 'who-you') {
        return mcpRpc(request.id, {
          content: [{ type: 'text', text: '# Who You · mail search\n- coverage: fixture' }],
          structuredContent: {
            messages: [],
            nextCursor: 'page-two-fixture',
            coverage: { mailboxes: [], partial: false },
          },
        });
      }
      const custom = input.resultFor?.(
        serviceId,
        request.params?.name ?? '',
        request.params?.arguments ?? {},
      );
      if (custom) return mcpRpc(request.id, custom);
      return mcpRpc(request.id, {
        content: [{ type: 'text', text: `${serviceId}:${request.params?.name}` }],
      });
    }
    return mcpRpc(request.id, { isError: true });
  }) as unknown as typeof fetch;
  return {
    fetchImpl,
    catalogCalls: () => catalogCount,
    credentialCalls,
    mcpCalls,
  };
};

const storedSession = (overrides: Partial<StoredCloudSession> = {}): StoredCloudSession => ({
  schemaVersion: 1,
  sessionToken: SESSION_TOKEN,
  account: { id: ACCOUNT_ID, username: 'mira-user' },
  expiresAt: new Date(NOW + 60 * 60_000).toISOString(),
  savedAt: new Date(NOW).toISOString(),
  ...overrides,
});

const directory = (input: {
  fetchImpl: typeof fetch;
  loadSession?: () => Promise<StoredCloudSession | null>;
  currentCloud?: () => { status: string; accountId: string | null };
  now?: () => number;
}): AccountMcpServiceDirectory => {
  const now = input.now ?? (() => NOW);
  const catalog = new AccountServiceCatalogCache({
    baseUrl: BASE_URL,
    fetchImpl: input.fetchImpl,
    now,
  });
  return new AccountMcpServiceDirectory({
    loadSession: input.loadSession ?? (async () => storedSession()),
    currentCloud: input.currentCloud ?? (() => ({
      status: 'signed_in',
      accountId: ACCOUNT_ID,
    })),
    catalog,
    baseUrl: BASE_URL,
    fetchImpl: input.fetchImpl,
    now,
  });
};

const toolsFor = (serviceId: string) => [{
  name: `${serviceId}_lookup`,
  description: `${serviceId} lookup`,
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
}];

describe('Mira ID service registry catalog', () => {
  it('parses compatible and unknown entries but isolates malformed registrations', () => {
    const parsed = parseAccountServiceCatalog({
      services: [
        ...catalogBody([{ serviceId: 'notes', appId: 'app-fixture-one', revision: 2 },
          { serviceId: 'notes', appId: 'app-fixture-two', revision: 3 }]).services,
        { ...definition({ serviceId: 'broken' }), resource: 'mira:service:someone-else', revision: 1, manifestRevision: 1 },
        { definition: definition({ serviceId: 'legacy' }), revision: 1 },
        { ...definition({ serviceId: 'tasks' }), revision: 0, manifestRevision: 1 },
      ],
    });
    expect(parsed.map(entry => [entry.definition.appId, entry.definition.serviceId, entry.revision]))
      .toEqual([['app-fixture-one', 'notes', 2], ['app-fixture-two', 'notes', 3]]);
    expect(accountServiceIdentity(parsed[0].definition)).not.toBe(accountServiceIdentity(parsed[1].definition));
    expect(() => parseAccountServiceCatalog({ services: 'no' }))
      .toThrow('Mira ID returned an invalid service catalog');
  });

  it('keeps non-MCP conversation declarations visible to the catalog', () => {
    const base = definition({
      serviceId: 'conversation',
      appId: 'app-cloud-pi-6260381',
      resource: 'https://pi.6260381.xyz/v1',
      endpoint: 'https://pi.6260381.xyz/v1/conversations',
    });
    const parsed = parseAccountServiceCatalog({
      services: [
        {
          ...base,
          type: 'http',
          protocol: { name: 'http', version: '1', endpoint: 'https://pi.6260381.xyz/v1/conversations' },
          resource: 'https://pi.6260381.xyz/v1',
          scopes: ['conversation'],
          targets: ['mobile'],
          revision: 1,
          manifestRevision: 2,
        },
      ],
    });

    expect(parsed).toHaveLength(1);
    expect(parsed[0].definition).toMatchObject({
      serviceId: 'conversation',
      type: 'http',
      resource: 'https://pi.6260381.xyz/v1',
      scopes: ['conversation'],
      targets: ['mobile'],
    });
  });

  it('retains validated non-MCP capability routes for an installed adapter', () => {
    const agent = {
      ...definition({ serviceId: 'conversation' }),
      type: 'agent',
      protocol: { name: 'conversation', version: '1', endpoint: 'https://chat.example/v1/conversations' },
      resource: 'https://chat.example/v1',
      targets: ['mobile'],
      scopes: ['conversation'],
      revision: 2,
      manifestRevision: 3,
      capabilities: [{
        id: 'features', title: 'Features',
        endpoints: [
          { method: 'GET', path: '/v1/memory' },
          { method: 'DELETE', path: '/v1/memory/:memoryId' },
          { method: 'INVALID', path: '/v1/models' },
          { method: 'GET', path: null },
        ],
      }],
    };
    const [service] = parseCloudAgentCatalog({ agents: [agent] });
    expect(service.definition.capabilities).toEqual([{
      id: 'features', title: 'Features', toolRefs: [],
      endpoints: [
        { method: 'GET', path: '/v1/memory' },
        { method: 'DELETE', path: '/v1/memory/:memoryId' },
      ],
    }]);
    const conflicting = { ...agent, resource: 'https://other.example/v1' };
    expect(() => parseCloudAgentCatalog({ agents: [conflicting] })).toThrow('No usable mobile');
    expect(parseCloudAgentCatalog({ agents: [conflicting, agent] })).toEqual([service]);
    expect(parseCloudAgentCatalog({ agents: [] })).toEqual([]);
  });

  it('parses approved tool governance and rejects malformed declarations', () => {
    const parsed = parseAccountServiceCatalog(catalogBody([{
      serviceId: 'records',
      capabilities: [{ id: 'records.read', title: 'Records', toolRefs: ['records_search'] }],
      toolGovernance: [
        { toolRef: 'records_search', riskHints: ['sensitive-data-read', 'future-hint'] },
        { toolRef: 'records_get', confirmationHint: 'recommended' },
      ],
    }]));
    expect(parsed[0]?.definition.toolGovernance).toEqual([
      { toolRef: 'records_search', riskHints: ['sensitive-data-read', 'future-hint'] },
      { toolRef: 'records_get', riskHints: [], confirmationHint: 'recommended' },
    ]);

    for (const invalid of [
      { toolRef: '' },
      { toolRef: 'records_search', riskHints: 'sensitive-data-read' },
      { toolRef: 'records_search', riskHints: ['Not A Hint'] },
      { toolRef: 'records_search', confirmationHint: 'required' },
      { toolRef: 'records_search', unexpected: true },
    ]) {
      expect(parseAccountServiceCatalog(catalogBody([{
        serviceId: 'records',
        toolGovernance: [invalid as { toolRef: string }],
      }]))).toEqual([]);
    }
  });

  it('projects verified manifest app names once per APP_ID, without requesting credentials or changing service identity', async () => {
    let services: unknown[] = [];
    const fixture = fetchFixture({ catalog: () => ({ services }), toolsFor });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    expect(await registry.listAuthorizedApplications({ accountId: ACCOUNT_ID })).toEqual([]);
    const one = { ...definition({ serviceId: 'mail', appId: 'app-fixture-one', displayName: '狐邮邮件服务' }),
      projectId: 'independent-mail', appName: '狐邮 Who You',
      appIconUrl: 'https://mail.example/brand/icon.png', revision: 1, manifestRevision: 1 };
    const archive = { ...definition({ serviceId: 'archive', appId: one.appId, displayName: '归档服务',
      resource: one.resource, endpoint: one.protocol.endpoint }), projectId: one.projectId, appName: one.appName,
      appIconUrl: one.appIconUrl, revision: 2, manifestRevision: 1 };
    const two = { ...one, appId: 'app-fixture-two', appName: 'Another Mail Application',
      resource: 'https://two.example/mcp', protocol: { ...one.protocol, endpoint: 'https://two.example/mcp' },
      appIconUrl: 'https://two.example/icon.png' };
    services = [one, archive, two, { ...one, appId: 'app-fixture-desktop', targets: ['desktop'] },
      { ...one, appId: 'app-fixture-legacy', protocol: { ...one.protocol, version: '2025-06-18' } }];
    const visible = await registry.listAuthorizedApplications({ accountId: ACCOUNT_ID, force: true });
    expect(visible).toEqual([
      { appId: one.appId, name: '狐邮 Who You', iconUrl: one.appIconUrl },
      { appId: two.appId, name: 'Another Mail Application', iconUrl: two.appIconUrl },
    ]);
    expect((await registry.bindings({ accountId: ACCOUNT_ID })).map(binding => binding.serviceTypeId))
      .toEqual([one, archive, two].map(accountServiceIdentity));
    expect(fixture.catalogCalls()).toBe(2);
    expect(fixture.credentialCalls).toEqual([]);
    expect(fixture.mcpCalls).toEqual([]);
    services = [archive, two];
    expect(await registry.listAuthorizedApplications({ accountId: ACCOUNT_ID, force: true })).toEqual(visible);
    expect((await registry.bindings({ accountId: ACCOUNT_ID })).map(binding => binding.serviceTypeId))
      .toEqual([archive, two].map(accountServiceIdentity));
    services = [two];
    expect(await registry.listAuthorizedApplications({ accountId: ACCOUNT_ID, force: true })).toEqual([visible[1]]);
    services = [{ ...two, appIconUrl: undefined }];
    expect(await registry.listAuthorizedApplications({ accountId: ACCOUNT_ID, force: true })).toEqual([
      { appId: two.appId, name: two.appName, iconUrl: null },
    ]);
    expect(fixture.credentialCalls).toEqual([]);
  });

  it('rejects missing or conflicting application metadata without guessing a plugin name', async () => {
    const one = { ...definition({ serviceId: 'mail', appId: 'app-fixture-one' }),
      appIconUrl: 'https://mail.example/icon.png', revision: 1, manifestRevision: 1 };
    const two = { ...definition({ serviceId: 'archive', appId: one.appId, resource: one.resource,
      endpoint: one.protocol.endpoint }), appName: one.appName, appIconUrl: one.appIconUrl,
      revision: 1, manifestRevision: 1 };
    let services: unknown[] = [{ ...one, appName: undefined }];
    const fixture = fetchFixture({ catalog: () => ({ services }), toolsFor });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    await expect(registry.listAuthorizedApplications({ accountId: ACCOUNT_ID, force: true }))
      .rejects.toMatchObject({ code: 'SERVICE_CATALOG_APP_NAME_INVALID' });
    expect((await registry.bindings({ accountId: ACCOUNT_ID })).map(binding => binding.serviceTypeId))
      .toEqual([accountServiceIdentity(one)]);
    services = [one, { ...two, appName: 'Conflicting application' }];
    await expect(registry.listAuthorizedApplications({ accountId: ACCOUNT_ID, force: true }))
      .rejects.toMatchObject({ code: 'SERVICE_CATALOG_APP_NAME_CONFLICT' });
    expect((await registry.bindings({ accountId: ACCOUNT_ID })).map(binding => binding.serviceTypeId))
      .toEqual([one, two].map(accountServiceIdentity));

    services = [one, { ...two, appIconUrl: undefined }];
    await expect(registry.listAuthorizedApplications({ accountId: ACCOUNT_ID, force: true }))
      .rejects.toMatchObject({ code: 'SERVICE_CATALOG_APP_ICON_CONFLICT' });

    for (const appIconUrl of [
      'http://mail.example/icon.png',
      'https://user:pass@mail.example/icon.png',
      'https://mail.example/icon.png#fragment',
      'https://other.example/icon.png',
    ]) {
      services = [{ ...one, appIconUrl }];
      expect(await registry.listAuthorizedApplications({ accountId: ACCOUNT_ID, force: true }))
        .toEqual([{ appId: one.appId, name: one.appName, iconUrl: null }]);
      expect((await registry.bindings({ accountId: ACCOUNT_ID })).map(binding => binding.serviceTypeId))
        .toEqual([accountServiceIdentity(one)]);
    }
  });

  it('invalidates an already discovered binding when a UI refresh observes revocation before TTL', async () => {
    let registrations = [{ serviceId: 'notes' }];
    const fixture = fetchFixture({ catalog: () => catalogBody(registrations), toolsFor });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    const [binding] = await registry.bindings({ accountId: ACCOUNT_ID });
    const ready = await binding.discover({ accountId: ACCOUNT_ID });
    if (ready.status !== 'ready') throw new Error('binding unavailable');
    const before = fixture.mcpCalls.length;
    registrations = [];
    expect(await registry.listAuthorizedApplications({ accountId: ACCOUNT_ID, force: true })).toEqual([]);
    await expect(ready.gateway.callTool({ callId: 'revoked', name: 'notes_lookup', arguments: '{}' }))
      .rejects.toMatchObject({ code: 'MCP_SERVICE_UNAUTHORIZED' });
    expect(fixture.mcpCalls).toHaveLength(before);
  });

  it('does not project an invalid catalog as a legitimate empty response', async () => {
    const fetchImpl = jest.fn(async () => json(200, { services: 'not-an-array' })) as unknown as typeof fetch;
    await expect(directory({ fetchImpl }).listAuthorizedApplications({ accountId: ACCOUNT_ID, force: true }))
      .rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('rejects catalog errors and clears stale authorization after a failed forced refresh', async () => {
    let unavailable = false;
    const fetchImpl = jest.fn(async () => unavailable
      ? json(503, { error: { code: 'UNAVAILABLE' } })
      : json(200, catalogBody([{ serviceId: 'notes' }]))) as unknown as typeof fetch;
    const registry = directory({ fetchImpl });
    expect(await registry.listAuthorizedApplications({ accountId: ACCOUNT_ID })).toHaveLength(1);
    unavailable = true;
    await expect(registry.listAuthorizedApplications({ accountId: ACCOUNT_ID, force: true })).rejects.toBeDefined();
    await expect(registry.bindings({ accountId: ACCOUNT_ID })).rejects.toBeDefined();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('consumes declared compatible services without hardcoded scope or audience mapping', async () => {
    const fixture = fetchFixture({
      catalog: () => catalogBody([
        { serviceId: 'cloud-guanlan' },
        { serviceId: 'cloud-shiyan', protocolName: 'http' },
        { serviceId: 'who-you' },
      ]),
      toolsFor,
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    const bindings = await registry.bindings({ accountId: ACCOUNT_ID });
    expect(bindings.map(b => b.serviceTypeId)).toEqual([localId('cloud-guanlan'), localId('who-you')]);
    const parsed = parseAccountServiceCatalog(catalogBody([{ serviceId: 'cloud-guanlan', scopes: ['guanlan.read', 'guanlan.write'] }]));
    expect(parsed[0]?.definition.scopes).toEqual(['guanlan.read', 'guanlan.write']);
    const credential = await requestAccountServiceCredential(SESSION_TOKEN, {
      accountId: ACCOUNT_ID, ...identity('cloud-guanlan'), expectedRevision: 1,
    }, { baseUrl: BASE_URL, fetchImpl: fixture.fetchImpl, now: () => NOW });
    expect(credential.claims.scopes).toEqual(['guanlan.read']);
  });

  it('maps only generic compatible MCP registrations and reuses one catalog lookup', async () => {
    const catalog = catalogBody([
      { serviceId: 'notes', revision: 2 },
      { serviceId: 'tasks', revision: 4 },
      { serviceId: 'legacy', protocolName: 'custom' },
      { serviceId: 'old', protocolVersion: '2024-01-01' },
      { serviceId: 'who-you', revision: 7 },
    ]);
    const fixture = fetchFixture({
      catalog: () => catalog,
      toolsFor,
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl });

    const bindings = await registry.bindings({ accountId: ACCOUNT_ID });
    expect(bindings.map((binding) => binding.serviceTypeId))
      .toEqual([localId('notes'), localId('tasks'), localId('who-you')]);
    expect(fixture.catalogCalls()).toBe(1);
    const reused = await registry.bindings({ accountId: ACCOUNT_ID });
    expect(reused[0]).toBe(bindings[0]);
    expect(fixture.catalogCalls()).toBe(1);

    const notes = bindings[0];
    const ready = await notes.discover({ accountId: ACCOUNT_ID });
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') return;
    expect(ready.snapshot.service.id).toBe(localId('notes'));
    expect(ready.snapshot.service.toolNames).toEqual(['notes_lookup']);
    expect(ready.snapshot.initialToolNames).toEqual([]);
    expect(ready.snapshot.expiresAt).toBe(NOW + 10 * 60_000);
    expect(fixture.credentialCalls).toEqual([
      { serviceId: 'notes', expectedRevision: 2 },
    ]);
    expect(fixture.catalogCalls()).toBe(1);
    await expect(approvedCall(ready.gateway, {
      callId: 'notes-call',
      name: 'notes_lookup',
      arguments: '{"query":"mira"}',
    })).resolves.toEqual({ content: 'notes:notes_lookup' });
    expect(fixture.mcpCalls).toEqual([{
      endpoint: 'https://notes.example/mcp',
      tool: 'notes_lookup',
      arguments: { query: 'mira' },
    }]);
  });

  it('forwards raw arguments and preserves structured and non-text results for an unclassified service', async () => {
    const result = {
      content: [
        { type: 'text', text: 'first page' },
        { type: 'resource', resource: { uri: 'fixture://next', text: 'resource payload' } },
      ],
      structuredContent: {
        nextCursor: 'cursor-2',
        coverage: { partial: true },
      },
    };
    const fixture = fetchFixture({
      catalog: () => catalogBody([{ serviceId: 'notes', revision: 2 }]),
      toolsFor: () => [{
        name: 'notes_page',
        description: 'notes page',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'integer' },
            folder: { type: 'string' },
            cursor: { type: 'string' },
          },
        },
      }],
      resultFor: () => result,
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    const [binding] = await registry.bindings({ accountId: ACCOUNT_ID });
    const ready = await binding.discover({ accountId: ACCOUNT_ID });
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') return;
    const raw = { limit: 50, folder: 'all', cursor: 'cursor-1' };
    const called = await approvedCall(ready.gateway, {
      callId: 'raw-page',
      name: 'notes_page',
      arguments: JSON.stringify(raw),
    });
    expect(JSON.parse(called.content)).toEqual(result);
    expect(fixture.mcpCalls).toEqual([{
      endpoint: 'https://notes.example/mcp',
      tool: 'notes_page',
      arguments: raw,
    }]);
  });

  it('keeps a standard service callable when optional governance is absent, but does not bypass disclosure', async () => {
    const fixture = fetchFixture({
      catalog: () => catalogBody([{
        serviceId: 'records',
        capabilities: [{ id: 'records.all', title: 'Records', toolRefs: ['records_search', 'records_delete'] }],
        // Optional grouping cannot confer or remove business authorization.
      }]),
      toolsFor: () => [{
        name: 'records_search',
        description: 'Search records',
        inputSchema: { type: 'object' },
      }, {
        name: 'records_delete',
        description: 'Delete records',
        inputSchema: { type: 'object' },
      }],
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    const [binding] = await registry.bindings({ accountId: ACCOUNT_ID });
    const ready = await binding.discover({ accountId: ACCOUNT_ID });
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') return;
    expect(ready.snapshot.service.toolNames).toEqual(['records_search', 'records_delete']);
    expect(ready.snapshot.tools.every(tool => tool.sensitiveResult?.kind === 'unclassified-account-service-result')).toBe(true);
    await expect(ready.gateway.callTool({
      callId: 'unclassified', name: 'records_search', arguments: '{}',
    })).rejects.toBeInstanceOf(ToolApprovalRequiredError);
    expect(fixture.mcpCalls).toEqual([]);
    await expect(approvedCall(ready.gateway, { callId: 'confirmed', name: 'records_search', arguments: '{}' }))
      .resolves.toEqual({ content: 'records:records_search' });
  });

  it('follows dynamic tools/list schemas and ignores stale governance references', async () => {
    let tools: Array<{
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
    }> = [{
      name: 'records_search',
      description: 'Search records',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
    }];
    const fixture = fetchFixture({
      catalog: () => catalogBody([{
        serviceId: 'records',
        capabilities: [{ id: 'records.read', title: 'Records', toolRefs: ['records_search', 'records_get'] }],
        toolGovernance: [
          { toolRef: 'records_search', riskHints: ['sensitive-data-read'] },
          { toolRef: 'records_removed', riskHints: ['sensitive-data-read'] },
        ],
      }]),
      toolsFor: () => tools,
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    const [binding] = await registry.bindings({ accountId: ACCOUNT_ID });
    const first = await binding.discover({ accountId: ACCOUNT_ID });
    expect(first.status).toBe('ready');
    if (first.status !== 'ready') return;
    expect(first.snapshot.tools.map(tool => tool.name)).toEqual(['records_search']);
    expect(first.snapshot.tools[0]?.sensitiveResult?.kind).toBe('sensitive-data-read');

    tools = [{
      name: 'records_get',
      description: 'Read one record',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
    }];
    binding.invalidate();
    const second = await binding.discover({ accountId: ACCOUNT_ID });
    expect(second.status).toBe('ready');
    if (second.status !== 'ready') return;
    expect(second.snapshot.tools.map(tool => tool.name)).toEqual(['records_get']);
    expect(second.snapshot.tools[0]?.parameters).toEqual(tools[0].inputSchema);
    // A changed list without matching privacy metadata cannot bypass consent.
    expect(second.snapshot.tools[0]?.sensitiveResult?.kind).toBe('unclassified-account-service-result');
    await expect(second.gateway.callTool({ callId: 'missing-hint', name: 'records_get', arguments: '{"id":"fixture"}' }))
      .rejects.toBeInstanceOf(ToolApprovalRequiredError);
    expect(fixture.mcpCalls).toEqual([]);
  });

  it('preserves a standard MCP isError result with its code and detail', async () => {
    const failure = {
      content: [{ type: 'text', text: 'E_QUERY_REJECTED: query FAIL is not accepted' }],
      structuredContent: {
        code: 'E_QUERY_REJECTED',
        detail: { field: 'query', max: 50 },
      },
      isError: true,
    };
    const fixture = fetchFixture({
      catalog: () => catalogBody([{ serviceId: 'notes', revision: 2 }]),
      toolsFor,
      resultFor: () => failure,
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    const [binding] = await registry.bindings({ accountId: ACCOUNT_ID });
    const ready = await binding.discover({ accountId: ACCOUNT_ID });
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') return;

    const failed = await approvedCall(ready.gateway, {
      callId: 'bad-query',
      name: 'notes_lookup',
      arguments: '{"query":"FAIL"}',
    });

    expect(failed.isError).toBe(true);
    expect(JSON.parse(failed.content)).toEqual(failure);
    expect(fixture.mcpCalls).toEqual([{
      endpoint: 'https://notes.example/mcp',
      tool: 'notes_lookup',
      arguments: { query: 'FAIL' },
    }]);
  });

  it('isolates identical tool names and service IDs belonging to different application instances', async () => {
    let now = NOW;
    const a = { serviceId: 'notes', appId: 'app-fixture-one', endpoint: 'https://one.example/mcp' };
    const b = { serviceId: 'notes', appId: 'app-fixture-two', endpoint: 'https://two.example/mcp' };
    let registrations = [a, b];
    const fixture = fetchFixture({
      catalog: () => catalogBody(registrations),
      toolsFor: () => toolsFor('notes'),
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl, now: () => now });
    const bindings = await registry.bindings({ accountId: ACCOUNT_ID });
    expect(bindings).toHaveLength(2);
    expect(bindings[0].serviceTypeId).not.toBe(bindings[1].serviceTypeId);
    const left = await bindings[0].discover({ accountId: ACCOUNT_ID });
    const right = await bindings[1].discover({ accountId: ACCOUNT_ID });
    if (left.status !== 'ready' || right.status !== 'ready') throw new Error('both bindings must be ready');
    const call = { callId: 'lookup', name: 'notes_lookup', arguments: '{}' };
    await expect(approvedCall(left.gateway, call)).resolves.toEqual({ content: 'one:notes_lookup' });
    await expect(approvedCall(right.gateway, call)).resolves.toEqual({ content: 'two:notes_lookup' });
    registrations = [b];
    now += 5 * 60_000 + 1;
    expect((await registry.bindings({ accountId: ACCOUNT_ID })).map(binding => binding.serviceTypeId))
      .toEqual([bindings[1].serviceTypeId]);
    await expect(left.gateway.callTool(call)).rejects.toMatchObject({ code: 'MCP_SERVICE_UNAUTHORIZED' });
    await expect(approvedCall(right.gateway, call)).resolves.toEqual({ content: 'two:notes_lookup' });
    expect(fixture.mcpCalls.map(item => item.endpoint)).toEqual([a.endpoint, b.endpoint, b.endpoint]);
  });

  it('routes raw arguments and keeps disclosure bound to a trusted per-tool declaration', async () => {
    let active = true;
    let now = NOW;
    const searchTool = {
      name: 'records_search',
      description: 'Search private records',
      inputSchema: { type: 'object' },
    };
    const getTool = {
      name: 'records_get',
      description: 'Read one private record',
      inputSchema: { type: 'object' },
    };
    const listTool = {
      name: 'records_list',
      description: 'List public record names',
      inputSchema: { type: 'object' },
    };
    const fixture = fetchFixture({
      catalog: () => catalogBody(active ? [{
        serviceId: 'records',
        capabilities: [{
          id: 'records.read',
          title: 'Record reading',
          toolRefs: [searchTool.name, getTool.name, listTool.name],
        }],
        toolGovernance: [
          { toolRef: searchTool.name, riskHints: ['sensitive-data-read'] },
          { toolRef: getTool.name, riskHints: ['sensitive-data-read'] },
          { toolRef: listTool.name, riskHints: ['external-side-effect'] },
        ],
      }] : []),
      toolsFor: () => [searchTool, getTool, listTool],
      resultFor: () => ({
        content: [{ type: 'text', text: 'first page' }],
        structuredContent: {
          nextCursor: 'page-two-fixture',
          coverage: { partial: false },
        },
      }),
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl, now: () => now });
    const bindings = await registry.bindings({ accountId: ACCOUNT_ID });
    expect(bindings.map(b => b.serviceTypeId)).toEqual([localId('records')]);
    const ready = await bindings[0].discover({ accountId: ACCOUNT_ID });
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') return;
    expect(ready.snapshot.tools.map(t => t.name).sort()).toEqual([
      'records_get', 'records_list', 'records_search',
    ]);
    expect(ready.snapshot.tools.find(t => t.name === 'records_search')?.sensitiveResult)
      .toEqual({
        serviceId: localId('records'),
        toolName: 'records_search',
        kind: 'sensitive-data-read',
      });
    expect(ready.snapshot.tools.find(t => t.name === 'records_get')?.sensitiveResult)
      .toBeDefined();
    expect(ready.snapshot.tools.find(t => t.name === 'records_list')?.sensitiveResult?.kind)
      .toBe('unclassified-account-service-result');
    // Discovery exposes the real catalog without probing service identity or
    // pre-fetching private data.
    expect(fixture.mcpCalls).toEqual([]);
    const rawArguments = { query: 'mira', folder: 'archive', limit: 50 };
    const search = { callId: 'page-one', name: 'records_search', arguments: JSON.stringify(rawArguments) };
    let approval;
    try { await ready.gateway.callTool(search); } catch (error) {
      if (error instanceof ToolApprovalRequiredError) approval = error.approval;
      else throw error;
    }
    expect(approval).toBeDefined();
    expect(fixture.mcpCalls).toEqual([]);
    if (!approval) throw new Error('missing approval');
    const approved = await ready.gateway.resolveApproval(approval, 'approved');
    expect(approved.status).toBe('completed');
    if (approved.status === 'completed') {
      const result = JSON.parse(approved.result.content) as {
        structuredContent?: { nextCursor?: string; coverage?: unknown };
      };
      expect(result.structuredContent?.nextCursor).toBe('page-two-fixture');
      expect(result.structuredContent?.coverage).toEqual({ partial: false });
    }
    expect(fixture.mcpCalls).toEqual([{
      endpoint: 'https://records.example/mcp',
      tool: 'records_search',
      arguments: rawArguments,
    }]);
    await expect(ready.gateway.callTool({ ...search, callId: 'page-two', arguments: '{"cursor":"page-two-fixture","limit":50}' })).rejects.toBeInstanceOf(ToolApprovalRequiredError);
    // An unrelated risk hint is not evidence that the result is public.
    const publicList = await approvedCall(ready.gateway, {
      callId: 'public-list',
      name: 'records_list',
      arguments: '{}',
    });
    expect(publicList.isError).toBeUndefined();
    expect(publicList.content).toEqual(expect.any(String));
    await expect(ready.gateway.callTool({ ...search, name: 'records_delete' })).rejects.toMatchObject({ code: 'TOOL_NOT_DECLARED' });
    expect(fixture.credentialCalls.every(c => c.serviceId === 'records')).toBe(true);
    const previousCalls = fixture.mcpCalls.length;
    // Catalog refresh observes revocation while the original offline bearer
    // still has time left. Neither old approvals nor the old binding can bypass it.
    active = false;
    now += 5 * 60_000 + 1;
    expect(await registry.bindings({ accountId: ACCOUNT_ID })).toEqual([]);
    await expect(ready.gateway.callTool(search)).rejects.toBeDefined();
    expect(fixture.mcpCalls).toHaveLength(previousCalls);

  });

  it('refreshes a previously empty catalog after application authorization and revokes an in-flight binding at the catalog deadline', async () => {
    let active = false;
    let now = NOW;
    const fixture = fetchFixture({
      catalog: () => catalogBody(active ? [{ serviceId: 'notes' }] : []),
      toolsFor,
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl, now: () => now });
    expect(await registry.bindings({ accountId: ACCOUNT_ID })).toEqual([]);
    active = true;
    now += 5 * 60_000 + 1;
    const [binding] = await registry.bindings({ accountId: ACCOUNT_ID });
    const ready = await binding.discover({ accountId: ACCOUNT_ID });
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') throw new Error('binding unavailable');
    active = false;
    now += 5 * 60_000 + 1;
    // No other run or settings refresh is needed to invalidate an old gateway.
    const before = fixture.mcpCalls.length;
    await expect(ready.gateway.callTool({callId:'revoked', name:'notes_lookup', arguments:'{}'}))
      .rejects.toMatchObject({code:'MCP_SERVICE_UNAUTHORIZED'});
    expect(fixture.mcpCalls).toHaveLength(before);
  });

  it('does not let an invalidated in-flight catalog restore stale service authorization', async () => {
    let release: (response: Response) => void = () => undefined;
    const first = new Promise<Response>(resolve => { release = resolve; });
    const fetchImpl = jest.fn()
      .mockImplementationOnce(() => first)
      .mockResolvedValueOnce(json(200, catalogBody([]))) as unknown as typeof fetch;
    const cache = new AccountServiceCatalogCache({baseUrl:BASE_URL,fetchImpl,now:()=>NOW});
    const input = {accountId:ACCOUNT_ID,sessionToken:SESSION_TOKEN};
    const pending = cache.load(input);
    const rejected = expect(pending).rejects.toMatchObject({code:'SERVICE_CATALOG_SUPERSEDED'});
    await Promise.resolve();
    cache.invalidate();
    await expect(cache.load(input)).resolves.toEqual([]);
    release(json(200,catalogBody([{serviceId:'who-you'}])));
    await rejected;
    expect(cache.peek(input)).toEqual([]);
  });

  it('starts a fresh catalog request when force is set instead of reusing stale in-flight work', async () => {
    let releaseFirst: (response: Response) => void = () => undefined;
    const first = new Promise<Response>(resolve => { releaseFirst = resolve; });
    const fetchMock = jest.fn()
      .mockImplementationOnce(() => first)
      .mockResolvedValueOnce(json(200, catalogBody([{ serviceId: 'tasks', revision: 2 }])));
    const fetchImpl = fetchMock as unknown as typeof fetch;
    const cache = new AccountServiceCatalogCache({baseUrl:BASE_URL,fetchImpl,now:()=>NOW});
    const input = {accountId:ACCOUNT_ID,sessionToken:SESSION_TOKEN};
    const pending = cache.load(input);
    await Promise.resolve();
    const forced = cache.load({...input, force: true});
    await Promise.resolve();
    const callsBeforeRelease = fetchMock.mock.calls.length;
    releaseFirst(json(200, catalogBody([{ serviceId: 'who-you', revision: 1 }])));
    const [staleResult, forcedResult] = await Promise.allSettled([pending, forced]);

    expect(callsBeforeRelease).toBe(2);
    expect(staleResult).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({code:'SERVICE_CATALOG_SUPERSEDED'}),
    });
    expect(forcedResult).toMatchObject({
      status: 'fulfilled',
      value: [
        expect.objectContaining({
          definition: expect.objectContaining({serviceId:'tasks'}),
          revision: 2,
        }),
      ],
    });
    expect(cache.peek(input)?.map(entry => entry.definition.serviceId)).toEqual(['tasks']);
  });

  it('repairs a stale service revision once from a forced catalog refresh', async () => {
    let revision = 1;
    const fixture = fetchFixture({
      catalog: () => catalogBody([{ serviceId: 'notes', revision }]),
      toolsFor,
      credential: (serviceId, expectedRevision) => {
        if (expectedRevision === 1) {
          revision = 2;
          return json(409, { error: 'APPLICATION_SERVICE_CHANGED' });
        }
        return json(200, {
          token: credentialToken({
            serviceId,
            scopes: ['service:notes:read'],
          }),
          tokenType: 'Bearer',
          appId: identity('notes').appId, resource: identity('notes').resource, scopes: ['service:notes:read'],
          expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
          serviceId,
          revision: expectedRevision,
        });
      },
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    const [binding] = await registry.bindings({ accountId: ACCOUNT_ID });
    const ready = await binding.discover({ accountId: ACCOUNT_ID });
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') return;
    expect(fixture.catalogCalls()).toBe(2);
    expect(fixture.credentialCalls).toEqual([
      { serviceId: 'notes', expectedRevision: 1 },
      { serviceId: 'notes', expectedRevision: 2 },
    ]);
    expect(JSON.parse(ready.snapshot.bindingKey!)).toContain(2);
  });

  it('isolates a revoked sibling and keeps the other authorized service usable', async () => {
    const fixture = fetchFixture({
      catalog: () => catalogBody([
        { serviceId: 'notes', revision: 2 },
        { serviceId: 'tasks', revision: 4 },
      ]),
      toolsFor,
      credential: (serviceId, expectedRevision) => {
        if (serviceId === 'notes') {
          return json(404, { error: 'APPLICATION_SERVICE_NOT_FOUND' });
        }
        return json(200, {
          token: credentialToken({
            serviceId,
            scopes: ['service:tasks:read'],
          }),
          tokenType: 'Bearer',
          appId: identity('tasks').appId, resource: identity('tasks').resource, scopes: ['service:tasks:read'],
          expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
          serviceId,
          revision: expectedRevision,
        });
      },
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    const [notes, tasks] = await registry.bindings({ accountId: ACCOUNT_ID });
    await expect(notes.discover({ accountId: ACCOUNT_ID })).resolves.toMatchObject({
      status: 'degraded',
      serviceTypeId: localId('notes'),
    });
    await expect(tasks.discover({ accountId: ACCOUNT_ID })).resolves.toMatchObject({
      status: 'ready',
      serviceTypeId: localId('tasks'),
    });
  });

  it('invalidates a cached binding on account, session, expiry or observed revision change', async () => {
    let session = storedSession();
    let cloud = { status: 'signed_in', accountId: ACCOUNT_ID };
    let now = NOW;
    let revision = 3;
    const fixture = fetchFixture({
      catalog: () => catalogBody([{ serviceId: 'notes', revision }]),
      toolsFor,
      credential: (serviceId, expectedRevision) => json(200, {
        token: credentialToken({
          serviceId,
          scopes: ['service:notes:read'],
        }),
        tokenType: 'Bearer',
        appId: identity('notes').appId, resource: identity('notes').resource, scopes: ['service:notes:read'],
        expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
        serviceId,
        revision: expectedRevision,
      }),
    });
    const nowFn = () => now;
    const registry = directory({
      fetchImpl: fixture.fetchImpl,
      loadSession: async () => session,
      currentCloud: () => cloud,
      now: nowFn,
    });
    const [binding] = await registry.bindings({ accountId: ACCOUNT_ID });
    const ready = await binding.discover({ accountId: ACCOUNT_ID });
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') return;
    await expect(ready.snapshot.assertCurrent?.()).resolves.toBeUndefined();

    session = storedSession({ sessionToken: 'session-token-b' });
    await expect(ready.snapshot.assertCurrent?.()).rejects.toMatchObject({
      code: 'SERVICE_REGISTRY_SESSION_CHANGED',
    });

    session = storedSession();
    cloud = { status: 'signed_in', accountId: 'account-b' };
    await expect(ready.snapshot.assertCurrent?.()).rejects.toMatchObject({
      code: 'SERVICE_REGISTRY_ACCOUNT_CHANGED',
    });

    cloud = { status: 'signed_in', accountId: ACCOUNT_ID };
    revision = 4;
    // The bounded catalog cache expires before the service credential does;
    // another binding then observes the changed revision.
    now = NOW + 5 * 60_000 + 1;
    await registry.bindings({ accountId: ACCOUNT_ID });
    await expect(ready.snapshot.assertCurrent?.()).rejects.toMatchObject({
      code: 'SERVICE_REGISTRATION_CHANGED',
    });

    now = NOW + 11 * 60_000;
    await expect(ready.snapshot.assertCurrent?.()).rejects.toMatchObject({
      code: 'SERVICE_CREDENTIAL_EXPIRED',
    });
  });

  it('rejects credentials with the wrong service, audience, revision, scope or lifetime', async () => {
    const valid = {
      token: credentialToken({
        serviceId: 'notes',
        scopes: ['service:notes:read'],
      }),
      tokenType: 'Bearer',
      appId: identity('notes').appId, resource: identity('notes').resource, scopes: ['service:notes:read'],
      expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
      serviceId: 'notes',
      revision: 2,
    };
    expect(parseIssuedAccountServiceCredential(valid, {
      accountId: ACCOUNT_ID,
      ...identity('notes'),
      revision: 2,
      nowMs: NOW,
    }).claims.scopes).toEqual(['service:notes:read']);

    for (const invalid of [
      { ...valid, serviceId: 'tasks' },
      { ...valid, resource: identity('tasks').resource },
      { ...valid, appId: identity('tasks').appId },
      { ...valid, revision: 3 },
      { ...valid, expiresAt: new Date(NOW + 20 * 60_000).toISOString() },
      {
        ...valid,
        token: credentialToken({
          serviceId: 'notes',
          scopes: ['service:tasks:read'],
        }),
      },
    ]) {
      expect(() => parseIssuedAccountServiceCredential(invalid, {
        accountId: ACCOUNT_ID,
        ...identity('notes'),
        revision: 2,
        nowMs: NOW,
      })).toThrow('Mira ID returned an invalid service credential');
    }

  });

  it('sends the Cloud Session only to Cloud Auth, never to the service endpoint', async () => {
    const seen: Array<{ url: string; authorization: string | undefined }> = [];
    const fixture = fetchFixture({
      catalog: () => catalogBody([{ serviceId: 'notes' }]),
      toolsFor,
    });
    const wrappedFetch = (async (url: unknown, init?: RequestInit) => {
      seen.push({
        url: String(url),
        authorization: new Headers(init?.headers).get('authorization') ?? undefined,
      });
      return fixture.fetchImpl(url as RequestInfo, init);
    }) as typeof fetch;
    const registry = directory({ fetchImpl: wrappedFetch });
    const [binding] = await registry.bindings({ accountId: ACCOUNT_ID });
    const ready = await binding.discover({ accountId: ACCOUNT_ID });
    expect(ready.status).toBe('ready');
    if (ready.status !== 'ready') return;
    await approvedCall(ready.gateway, {
      callId: 'notes-call',
      name: 'notes_lookup',
      arguments: '{}',
    });
    const cloudCalls = seen.filter((entry) => entry.url.startsWith(BASE_URL));
    const serviceCalls = seen.filter((entry) => entry.url.includes('.example/mcp'));
    expect(cloudCalls.length).toBeGreaterThan(0);
    expect(serviceCalls.length).toBeGreaterThan(0);
    expect(cloudCalls.every((entry) =>
      entry.authorization === `Bearer ${SESSION_TOKEN}`)).toBe(true);
    expect(serviceCalls.every((entry) =>
      entry.authorization !== `Bearer ${SESSION_TOKEN}` &&
      entry.authorization?.startsWith('Bearer ') === true)).toBe(true);
  });

  it('requests a credential with the catalog revision and rejects a mismatched response', async () => {
    const fixture = fetchFixture({
      catalog: () => catalogBody([{ serviceId: 'notes', revision: 5 }]),
      toolsFor,
      credential: (serviceId) => json(200, {
        token: credentialToken({
          serviceId,
          scopes: ['service:notes:read'],
        }),
        tokenType: 'Bearer',
        appId: identity('notes').appId, resource: identity('notes').resource, scopes: ['service:notes:read'],
        expiresAt: new Date(NOW + 10 * 60_000).toISOString(),
        serviceId,
        revision: 4,
      }),
    });
    await expect(requestAccountServiceCredential(
      SESSION_TOKEN,
      {
        accountId: ACCOUNT_ID,
        ...identity('notes'),
        expectedRevision: 5,
      },
      { baseUrl: BASE_URL, fetchImpl: fixture.fetchImpl, now: () => NOW },
    )).rejects.toMatchObject({ code: 'SERVICE_CREDENTIAL_INVALID' });
    expect(fixture.credentialCalls).toEqual([{
      serviceId: 'notes',
      expectedRevision: 5,
    }]);
  });

  it('runs a real Pi Core turn over two newly registered services and hides an incompatible one', async () => {
    const fixture = fetchFixture({
      catalog: () => catalogBody([
        { serviceId: 'notes', displayName: 'Notes', revision: 2 },
        { serviceId: 'tasks', displayName: 'Tasks', revision: 4 },
        { serviceId: 'legacy', protocolName: 'custom' },
      ]),
      toolsFor,
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    const localTool: ToolManifest = {
      name: 'web',
      description: 'Web page',
      parameters: { type: 'object' },
    };
    const localCall = jest.fn(async () => ({ content: 'local-result' }));
    const local: ToolGatewayClient = {
      listTools: async () => [localTool],
      callTool: localCall,
    };
    const gateway = new LocalAgentToolGateway({
      local,
      mcp: [],
      mcpDirectory: registry,
      cloudContext: () => ({
        accountId: ACCOUNT_ID,
        explicitlySignedOut: false,
        desktopMode: 'none',
      }),
    });
    const offered: string[][] = [];
    const toolCall = (
      callId: string,
      name: string,
      args: Record<string, unknown>,
    ) => ({
      type: 'tool-call' as const,
      callId,
      name,
      arguments: JSON.stringify(args),
    });
    const modelCall = jest.fn(async (
      _messages: readonly OpenAiMessage[],
      tools: readonly OpenAiTool[],
    ) => {
      offered.push(tools.map((tool) => tool.function.name));
      if (offered.length === 1) {
        return (async function* () {
          yield toolCall('disclose-notes', TOOL_DISCLOSURE_TOOL, {
            serviceId: localId('notes'),
            toolNames: ['notes_lookup'],
          });
          yield { type: 'finish' as const, reason: 'tool_calls' as const };
        })();
      }
      if (offered.length === 2) {
        return (async function* () {
          yield toolCall('disclose-tasks', TOOL_DISCLOSURE_TOOL, {
            serviceId: localId('tasks'),
            toolNames: ['tasks_lookup'],
          });
          yield { type: 'finish' as const, reason: 'tool_calls' as const };
        })();
      }
      if (offered.length === 3) {
        return (async function* () {
          yield toolCall('call-notes', 'notes_lookup', { query: 'mira' });
          yield toolCall('call-tasks', 'tasks_lookup', { query: 'registry' });
          yield toolCall('call-local', 'web', { url: 'https://example.test' });
          yield { type: 'finish' as const, reason: 'tool_calls' as const };
        })();
      }
      return (async function* () {
        yield { type: 'text-delta' as const, delta: 'both services complete' };
        yield { type: 'finish' as const, reason: 'stop' as const };
      })();
    });
    const events: Array<{ type: string; name?: string; content?: string }> = [];
    for await (const event of await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'use both newly registered services' }],
      modelCall,
      { approvalRecipient: 'fixture model', requestApproval: async () => 'approved' },
    )) {
      events.push(event);
    }

    expect(offered[0]).toEqual(expect.arrayContaining([
      'web',
      TOOL_DISCLOSURE_TOOL,
    ]));
    expect(offered[0]).not.toContain('notes_lookup');
    expect(offered[0]).not.toContain('tasks_lookup');
    expect(offered[2]).toEqual(expect.arrayContaining(['notes_lookup']));
    expect(offered[3]).toEqual(expect.arrayContaining(['tasks_lookup']));
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'tool-result', name: 'notes_lookup' }),
      expect.objectContaining({ type: 'tool-result', name: 'tasks_lookup' }),
      expect.objectContaining({ type: 'tool-result', name: 'web' }),
    ]));
    expect(localCall).toHaveBeenCalledTimes(1);
    expect(fixture.mcpCalls.map((call) => call.endpoint)).toEqual([
      'https://notes.example/mcp',
      'https://tasks.example/mcp',
    ]);
    const discovery = await gateway.discoverTools();
    expect(discovery.services?.map((service) => service.id))
      .toEqual(expect.arrayContaining([localId('notes'), localId('tasks')]));
    expect(discovery.services?.map((service) => service.id))
      .not.toContain(localId('legacy'));
    expect(fixture.catalogCalls()).toBe(1);
  });
});

describe('MOB-122 live MCP annotation consumption', () => {
  it('carries real wire hints through directory, binding, aliases and disclosure without granting trust or bypassing approval', async () => {
    let signedIn = true;
    let changed = false;
    const fixture = fetchFixture({
      catalog: () => catalogBody([{ serviceId: 'risk-alpha' }, { serviceId: 'risk-beta' }]),
      toolsFor: serviceId => [{
        name: 'shared_lookup',
        inputSchema: { type: 'object' },
        annotations: serviceId === 'risk-alpha'
          ? { readOnlyHint: !changed, destructiveHint: changed, openWorldHint: false }
          : { readOnlyHint: true, openWorldHint: 'invalid' },
      }],
    });
    const registry = directory({
      fetchImpl: fixture.fetchImpl,
      currentCloud: () => ({ status: signedIn ? 'signed_in' : 'signed_out', accountId: signedIn ? ACCOUNT_ID : null }),
    });
    const gateway = new LocalAgentToolGateway({
      local: { listTools: async () => [], callTool: async () => { throw new Error('unexpected local call'); } },
      mcp: [], mcpDirectory: registry,
      cloudContext: () => ({ accountId: signedIn ? ACCOUNT_ID : null, explicitlySignedOut: !signedIn, desktopMode: 'none' }),
    });
    const discovery = await gateway.discoverTools();
    const alpha = discovery.services?.find(s => s.id === localId('risk-alpha'));
    const beta = discovery.services?.find(s => s.id === localId('risk-beta'));
    if (!alpha || !beta) throw new Error('missing service');
    const [a] = (await gateway.discloseTools({ serviceId: alpha.id, catalogRevision: discovery.catalogRevision })).tools;
    const [b] = (await gateway.discloseTools({ serviceId: beta.id, catalogRevision: discovery.catalogRevision })).tools;
    expect(a.name).not.toBe(b.name);
    expect(await gateway.assessToolRisk(a)).toMatchObject({
      level: 'unknown', reason: 'untrusted-annotations',
      evidence: { hints: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
      source: { serviceId: alpha.id, toolName: 'shared_lookup' },
    });
    expect(await gateway.assessToolRisk(b)).toMatchObject({
      level: 'unknown', reason: 'invalid-annotations', evidence: { invalidFields: ['openWorldHint'] },
      source: { serviceId: beta.id, toolName: 'shared_lookup' },
    });
    await expect(gateway.callTool({ callId: 'consent', name: a.name, arguments: '{}' }))
      .rejects.toBeInstanceOf(ToolApprovalRequiredError);
    expect(fixture.mcpCalls).toEqual([]);
    changed = true;
    const bindings = await registry.bindings({ accountId: ACCOUNT_ID });
    bindings.forEach(binding => binding.invalidate());
    expect(await gateway.assessToolRisk(a)).toMatchObject({ level: 'unknown', reason: 'binding-stale' });
    const refreshed = await gateway.discoverTools();
    expect(refreshed.catalogRevision).not.toBe(discovery.catalogRevision);
    const [next] = (await gateway.discloseTools({ serviceId: alpha.id, catalogRevision: refreshed.catalogRevision })).tools;
    expect(next.mcpAnnotations?.hints).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(await gateway.assessToolRisk(a)).toMatchObject({ level: 'unknown', reason: 'not-current-tool' });
    signedIn = false;
    expect(await gateway.assessToolRisk(next)).toMatchObject({ level: 'unknown', reason: 'binding-stale' });
  });
});

describe('MOB-111 combined runtime regression', () => {
  it('runs 22 actual MCP RPC calls through two newly registered same-name tools, 22 consent checks and service error recovery', async () => {
    const A = 'audit-alpha', B = 'audit-beta';
    const canonicalName = 'shared_lookup';
    const schema = { type: 'object', properties: { step: { type: 'integer' }, cursor: { type: 'string' }, query: { type: 'string' } }, required: ['step', 'query'], additionalProperties: false };
    const fixture = fetchFixture({
      catalog: () => catalogBody([
        { serviceId: A, capabilities: [{ id: 'lookup.read', title: 'Lookup', toolRefs: [canonicalName] }], toolGovernance: [{ toolRef: canonicalName, riskHints: ['sensitive-data-read'] }] },
        { serviceId: B },
      ]),
      toolsFor: () => [{ name: canonicalName, description: 'Lookup fixture records', inputSchema: schema }],
      resultFor: (service, _tool, args) => args.step === 6 ? {
        content: [{ type: 'text', text: 'E_AUDIT_QUERY: invalid query' }],
        structuredContent: { code: 'E_AUDIT_QUERY', detail: { field: 'query' } }, isError: true,
      } : {
        content: [{ type: 'text', text: 'page ' + args.step }],
        structuredContent: { nextCursor: service + ':cursor:' + args.step, coverage: { partial: false } },
      },
    });
    const registry = directory({ fetchImpl: fixture.fetchImpl });
    const gateway = new LocalAgentToolGateway({
      local: { listTools: async () => [], callTool: async () => { throw new Error('unexpected local tool'); } },
      mcp: [], mcpDirectory: registry,
      cloudContext: () => ({ accountId: ACCOUNT_ID, explicitlySignedOut: false, desktopMode: 'none' }),
    });
    const discovery = await gateway.discoverTools();
    const svcA = discovery.services?.find(s => s.id === localId(A));
    const svcB = discovery.services?.find(s => s.id === localId(B));
    if (!svcA || !svcB) throw new Error('missing service');
    const aliasA = svcA.toolNames[0], aliasB = svcB.toolNames[0];
    expect(aliasA).not.toBe(aliasB);
    const approvals: string[] = [];
    let rounds = 0;
    const seen: Array<{ service: string; step: number; cursor?: string; query: string }> = [];
    const eventFor = (id: string, name: string, args: Record<string, unknown>) => ({
      type: 'tool-call' as const, callId: id, name, arguments: JSON.stringify(args),
    });
    const model = async (messages: readonly OpenAiMessage[], tools: readonly OpenAiTool[]) => {
      rounds += 1;
      if (rounds <= 2) {
        const s = rounds === 1 ? svcA : svcB;
        return (async function* () {
          yield eventFor('disclose-' + rounds, TOOL_DISCLOSURE_TOOL, { serviceId: s.id, toolNames: [s.toolNames[0]] });
          yield { type: 'finish' as const, reason: 'tool_calls' as const };
        })();
      }
      const step = rounds - 2;
      if (step === 7) {
        expect(messages.some(m => m.role === 'tool' && m.content?.includes('E_AUDIT_QUERY'))).toBe(true);
      }
      if (step <= 22) {
        const service = step % 2 ? A : B;
        const alias = step % 2 ? aliasA : aliasB;
        expect(tools.find(t => t.function.name === alias)?.function.parameters).toEqual(schema);
        const previous = step === 8 ? 4 : step - 2;
        const cursor = previous > 0 ? service + ':cursor:' + previous : undefined;
        if (cursor) expect(messages.some(m => m.role === 'tool' && m.content?.includes(cursor))).toBe(true);
        const query = step === 6 ? 'invalid' : step === 8 ? 'corrected' : 'valid';
        const args = { step, query, ...(cursor ? { cursor } : {}) };
        seen.push({ service, ...args });
        return (async function* () {
          yield eventFor('audit-' + step, alias, args);
          yield { type: 'finish' as const, reason: 'tool_calls' as const };
        })();
      }
      return (async function* () {
        yield { type: 'text-delta' as const, delta: 'completed combined audit' };
        yield { type: 'finish' as const, reason: 'stop' as const };
      })();
    };
    const events: Array<{ type: string; callId?: string; failed?: boolean; content?: string }> = [];
    for await (const event of await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'read fixture pages from both services' }], model,
      {
        maxToolRounds: 32, overallTimeoutMs: 60_000, approvalRecipient: 'audit-only synthetic model',
        requestApproval: async approval => {
          const step = Number(approval.callId.replace('audit-', ''));
          expect(approval.recipient).toBe('audit-only synthetic model');
          expect(approval.dataDisclosure?.serviceId).toBe(localId(step % 2 ? A : B));
          expect(approval.dataDisclosure?.toolName).toBe(canonicalName);
          expect(approval.dataDisclosure?.kind).toBe(step % 2 ? 'sensitive-data-read' : 'unclassified-account-service-result');
          expect(fixture.mcpCalls).toHaveLength(approvals.length);
          approvals.push(approval.callId);
          return 'approved';
        },
      },
    )) { events.push(event); }
    expect(approvals).toHaveLength(22);
    expect(fixture.mcpCalls).toHaveLength(22);
    expect(fixture.mcpCalls).toEqual(seen.map(({ service, ...args }) => ({
      endpoint: 'https://' + service + '.example/mcp', tool: canonicalName, arguments: args,
    })));
    const results = events.filter(e => e.type === 'tool-result' && e.callId?.startsWith('audit-'));
    expect(results).toHaveLength(22);
    expect(results.filter(e => e.failed)).toEqual([expect.objectContaining({ callId: 'audit-6', content: expect.stringContaining('E_AUDIT_QUERY') })]);
    expect(events).toContainEqual({ type: 'text-delta', delta: 'completed combined audit' });
    expect(events).toContainEqual({ type: 'finish', reason: 'stop' });
  }, 90_000);
});
