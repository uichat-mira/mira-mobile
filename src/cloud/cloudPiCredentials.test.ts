import { AccountServiceCatalogCache, parseCloudAgentCatalog } from '../mcp/accountServiceRegistry';
import { McpProtocolError } from '../mcp/mcpProtocolClient';
import type { StoredCloudSession } from './cloudSessionStore';
import {
  CloudPiCredentialBroker,
  CloudPiCredentialError,
  isCloudPiAccessError,
  subscribeCloudAgentInvalidation,
  type CloudPiCredentialBrokerOptions,
} from './cloudPiCredentials';
import { mobileAgentKey } from './mobileAgentAdapter';

const CLOUD_PI_RESOURCE = 'https://primary.example/v1';
const CLOUD_PI_ENDPOINT = CLOUD_PI_RESOURCE + '/conversations';
const AUTH_BASE = 'https://cloud-auth.test';
const ACCOUNT_ID = 'account-a';
const DEVICE_ID = 'device-a';
const NOW = Date.parse('2026-12-12T03:15:00Z');

const storedSession = (): StoredCloudSession => ({
  schemaVersion: 1,
  sessionToken: 'mcs_v1.session.secret',
  account: { id: ACCOUNT_ID, username: 'alice' },
  expiresAt: new Date(NOW + 60 * 60_000).toISOString(),
  savedAt: new Date(NOW).toISOString(),
});

const catalogEntry = (overrides: Record<string, unknown> = {}) => ({
  appId: 'app-fixture-primary',
  serviceId: 'conversation',
  projectId: 'cloud-pi',
  name: '对话服务',
  appName: 'Mira Cloud Pi',
  type: 'http',
  protocol: {
    name: 'http',
    version: '1',
    endpoint: CLOUD_PI_ENDPOINT,
  },
  resource: CLOUD_PI_RESOURCE,
  scopes: ['conversation'],
  targets: ['mobile'],
  revision: 1,
  manifestRevision: 2,
  ...overrides,
});

const secondEntry = () =>
  catalogEntry({
    appId: 'app-cloud-pi-0002',
    name: '云端对话二号',
    appName: 'Mira Cloud Pi 2',
    type: 'agent',
    protocol: {
      name: 'conversation',
      version: '1',
      endpoint: 'https://pi2.example/v1/conversations',
    },
    resource: 'https://pi2.example/v1',
  });

const askEntry = () =>
  catalogEntry({
    appId: 'app-fixture-primary',
    serviceId: 'ask',
    type: 'mcp',
    protocol: {
      name: 'mcp',
      version: '2026-07-28',
      endpoint: 'https://primary.example/mcp',
    },
    resource: 'https://primary.example/mcp',
    scopes: ['ask.read'],
  });

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const catalogFetch = (agents: unknown[]) => {
  const fetchMock = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url === `${AUTH_BASE}/v1/cloud-agents`) {
      return json(200, { agents });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  return fetchMock as unknown as typeof fetch & { mock: jest.Mock };
};

const issuedCredential = (
  token: string,
  input: {
    appId?: string;
    resource?: string;
    serviceId?: string;
    revision?: number;
    deviceId?: string;
    scopes?: string[];
    expiresAt?: string;
  } = {},
) => {
  const expiresAt = input.expiresAt ?? new Date(NOW + 5 * 60_000).toISOString();
  return {
    token,
    tokenType: 'Bearer' as const,
    appId: input.appId ?? 'app-fixture-primary',
    resource: input.resource ?? CLOUD_PI_RESOURCE,
    expiresAt,
    serviceId: input.serviceId ?? 'conversation',
    revision: input.revision ?? 1,
    claims: {
      accountId: ACCOUNT_ID,
      deviceId: input.deviceId ?? DEVICE_ID,
      scopes: input.scopes ?? ['conversation'],
      expiresAt,
    },
  };
};

const broker = (
  input: {
    agents?: unknown[];
    fetchImpl?: typeof fetch;
    credentialRequester?: CloudPiCredentialBrokerOptions['credentialRequester'];
    currentCloud?: CloudPiCredentialBrokerOptions['currentCloud'];
  } = {},
) => {
  const fetchImpl = input.fetchImpl ?? catalogFetch(input.agents ?? [catalogEntry()]);
  return new CloudPiCredentialBroker({
    loadSession: async () => storedSession(),
    currentCloud:
      input.currentCloud ??
      (() => ({
        status: 'signed_in',
        accountId: ACCOUNT_ID,
        deviceId: DEVICE_ID,
      })),
    catalog: new AccountServiceCatalogCache({
      baseUrl: AUTH_BASE,
      fetchImpl,
      now: () => NOW,
      catalogKind: 'cloud-agents',
    }),
    authBaseUrl: AUTH_BASE,
    fetchImpl,
    now: () => NOW,
    credentialRequester:
      input.credentialRequester ??
      (async (_session, request, _options) =>
        issuedCredential('ticket-1', {
          appId: request.appId,
          resource: request.resource,
          serviceId: request.serviceId,
          revision: request.expectedRevision,
        })),
  });
};

describe('CloudPiCredentialBroker', () => {
  it('discovers compatible account services without probing the providers', async () => {
    const subject = broker({ agents: [askEntry(), catalogEntry(), secondEntry()] });

    const state = await subject.resolveAgents(true);

    expect(state).toMatchObject({
      status: 'ready',
      accountId: ACCOUNT_ID,
    });
    if (state.status !== 'ready') throw new Error('expected ready');
    expect(
      state.agents.map(agent => ({
        appId: agent.definition.appId,
        serviceId: agent.definition.serviceId,
        protocol: agent.definition.protocol.name,
        resource: agent.definition.resource,
      })),
    ).toEqual([
      {
        appId: 'app-fixture-primary',
        serviceId: 'conversation',
        protocol: 'http',
        resource: CLOUD_PI_RESOURCE,
      },
      {
        appId: 'app-cloud-pi-0002',
        serviceId: 'conversation',
        protocol: 'conversation',
        resource: 'https://pi2.example/v1',
      },
    ]);
  });

  it('keeps empty separate from unsupported declarations and never probes an adapter', async () => {
    await expect(broker({ agents: [] }).resolveAgents(true)).resolves.toEqual({
      status: 'empty',
    });
    const requester = jest.fn();
    const service = secondEntry();
    for (const unsupported of [
      askEntry(),
      { ...service, protocol: { ...service.protocol, name: 'dialog' } },
      { ...service, protocol: { ...service.protocol, version: '2' } },
      { ...service, protocol: { ...service.protocol, endpoint: 'https://pi2.example/v1/messages' } },
      { ...service, protocol: { ...service.protocol, endpoint: 'https://other.example/v1/conversations' } },
      { ...service, targets: undefined },
      { ...service, scopes: ['conversation', 'admin'] },
    ]) {
      const subject = broker({ agents: [unsupported], credentialRequester: requester });
      await expect(subject.resolveAgents(true)).resolves.toMatchObject({ status: 'incompatible' });
      const [known] = parseCloudAgentCatalog({ agents: [service] });
      await expect(subject.acquireForBinding(ACCOUNT_ID, known)).rejects.toMatchObject({
        code: 'CLOUD_PI_AUTHORIZATION_REVOKED',
      });
    }
    expect(requester).not.toHaveBeenCalled();
  });

  it('requests a fresh ticket for the selected server and validates its claims', async () => {
    const requester = jest.fn(
      async (_session: string, request: {
        accountId: string;
        appId: string;
        serviceId: string;
        resource: string;
        expectedRevision: number;
      }) =>
        issuedCredential('ticket-' + request.appId, {
          appId: request.appId,
          resource: request.resource,
          serviceId: request.serviceId,
          revision: request.expectedRevision,
        }),
    );
    const subject = broker({
      agents: [catalogEntry(), secondEntry()],
      credentialRequester: requester,
    });

    const [selected] = parseCloudAgentCatalog({ agents: [secondEntry()] });
    const first = await subject.acquireForBinding(ACCOUNT_ID, selected);
    expect(first).toMatchObject({
      token: 'ticket-app-cloud-pi-0002',
      resource: 'https://pi2.example/v1',
      accountId: ACCOUNT_ID,
    });
    expect(requester).toHaveBeenCalledWith(
      'mcs_v1.session.secret',
      {
        accountId: ACCOUNT_ID,
        appId: 'app-cloud-pi-0002',
        serviceId: 'conversation',
        resource: 'https://pi2.example/v1',
        expectedRevision: 1,
      },
      expect.objectContaining({ baseUrl: AUTH_BASE }),
    );
    await subject.acquireForBinding(ACCOUNT_ID, selected);
    expect(requester).toHaveBeenCalledTimes(2);
  });

  it('revokes a missing selected service without attempting a fallback', async () => {
    const fetchImpl = catalogFetch([catalogEntry()]);
    const subject = broker({ fetchImpl });

    const [missing] = parseCloudAgentCatalog({ agents: [secondEntry()] });
    await expect(subject.acquireForBinding(ACCOUNT_ID, missing)).rejects.toMatchObject({
      code: 'CLOUD_PI_AUTHORIZATION_REVOKED',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('returns signed_out without touching the directory when Mira ID is absent', async () => {
    const fetchImpl = jest.fn();
    const subject = broker({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      currentCloud: () => ({ status: 'signed_out', accountId: null }),
    });

    await expect(subject.resolveAgents(true)).resolves.toMatchObject({
      status: 'signed_out',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps directory failures explicit as retryable unavailable', async () => {
    const subject = broker({
      fetchImpl: (async () => {
        throw new TypeError('network down');
      }) as unknown as typeof fetch,
    });

    await expect(subject.resolveAgents(true)).resolves.toMatchObject({
      status: 'unavailable',
      retryable: true,
    });
  });

  it('keeps a denied renewal explicit even if a selection subscriber fails', async () => {
    const subject = broker({
      credentialRequester: async () => {
        throw new McpProtocolError(
          'rejected',
          'revoked',
          'APPLICATION_SERVICE_NOT_FOUND',
          404,
        );
      },
    });

    const listener = jest.fn().mockRejectedValue(new Error('storage unavailable'));
    const unsubscribe = subscribeCloudAgentInvalidation(listener);
    const [entry] = parseCloudAgentCatalog({ agents: [catalogEntry()] });
    try {
      await expect(subject.acquireForBinding(ACCOUNT_ID, entry)).rejects.toMatchObject({
        code: 'CLOUD_PI_AUTHORIZATION_REVOKED',
      });
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith(ACCOUNT_ID, mobileAgentKey(entry));
    } finally {
      unsubscribe();
    }
    expect(
      isCloudPiAccessError(
        new CloudPiCredentialError('CLOUD_PI_NOT_BOUND', 'not bound'),
      ),
    ).toBe(true);
  });

  it('rejects a ticket for another device instead of sending it to the service', async () => {
    const subject = broker({
      credentialRequester: async () =>
        issuedCredential('ticket-1', { deviceId: 'another-device' }),
    });

    const [known] = parseCloudAgentCatalog({ agents: [catalogEntry()] });
    await expect(subject.acquireForBinding(ACCOUNT_ID, known)).rejects.toMatchObject({
      code: 'CLOUD_PI_CREDENTIAL_INVALID',
    });
  });
});

describe('mobile agent binding', () => {
  const [entry] = parseCloudAgentCatalog({ agents: [catalogEntry()] });

  it('selects the exact service in the same app', async () => {
    const agents = [secondEntry(), { ...secondEntry(), serviceId: 'other' }];
    const subject = broker({ agents });
    const [, selected] = parseCloudAgentCatalog({ agents });
    await expect(subject.acquireForBinding(ACCOUNT_ID, selected)).resolves.toMatchObject({
      entry: { definition: { serviceId: 'other' } },
    });
  });

  it('stops before requesting a ticket for a different account or a replaced resource', async () => {
    const requester = jest.fn();
    const fetchImpl = catalogFetch([catalogEntry({
      resource: 'https://replacement.example/v1',
      protocol: { name: 'http', version: '1', endpoint: 'https://replacement.example/v1/conversations' },
    })]);
    const subject = broker({ fetchImpl, credentialRequester: requester });
    await expect(subject.acquireForBinding('another-account', entry)).rejects.toMatchObject({
      code: 'CLOUD_PI_SIGNED_OUT',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(subject.acquireForBinding(ACCOUNT_ID, entry)).rejects.toMatchObject({
      code: 'CLOUD_PI_AUTHORIZATION_REVOKED',
    });
    expect(requester).not.toHaveBeenCalled();
  });

  it('discards a ticket if the user switches account during issuance', async () => {
    let accountId = ACCOUNT_ID;
    const subject = broker({
      currentCloud: () => ({ status: 'signed_in', accountId, deviceId: DEVICE_ID }),
      credentialRequester: async () => {
        accountId = 'another-account';
        return issuedCredential('late');
      },
    });
    await expect(subject.acquireForBinding(ACCOUNT_ID, entry)).rejects.toMatchObject({
      code: 'CLOUD_PI_SIGNED_OUT',
    });
  });

  it('keeps the service choice when only the Mira ID session expires', async () => {
    const subject = broker({
      credentialRequester: async () => {
        throw new McpProtocolError('unauthorized', 'signed out', 'SESSION_EXPIRED', 401);
      },
    });
    const listener = jest.fn();
    const unsubscribe = subscribeCloudAgentInvalidation(listener);
    try {
      await expect(subject.acquireForBinding(ACCOUNT_ID, entry)).rejects.toMatchObject({
        code: 'CLOUD_PI_SIGNED_OUT',
      });
      expect(listener).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it('discards a late ticket after the tracked catalog was invalidated', async () => {
    const subject = broker({
      credentialRequester: async () => {
        subject.invalidateCatalog();
        return issuedCredential('late');
      },
    });
    await expect(subject.acquireForBinding(ACCOUNT_ID, entry)).rejects.toMatchObject({
      code: 'CLOUD_PI_CREDENTIAL_INVALID',
    });
  });

  it('rejects scope escalation even if the expected scope is still present', async () => {
    const subject = broker({
      credentialRequester: async () => issuedCredential('wide', { scopes: ['conversation', 'other'] }),
    });
    await expect(subject.acquireForBinding(ACCOUNT_ID, entry)).rejects.toMatchObject({
      code: 'CLOUD_PI_CREDENTIAL_INVALID',
    });
  });

  it('refreshes a stale revision without issuing again until the next explicit action', async () => {
    const agents = [catalogEntry()];
    const fetchImpl = catalogFetch(agents);
    const requester = jest.fn(async (_session: string, input: { expectedRevision: number }) => {
      if (input.expectedRevision === 1) {
        agents[0] = catalogEntry({ revision: 2, manifestRevision: 3, appName: 'Renamed' });
        throw new McpProtocolError('unavailable', 'stale', 'APPLICATION_SERVICE_CHANGED', 409);
      }
      return issuedCredential('fresh', { revision: input.expectedRevision });
    });
    const subject = broker({ fetchImpl, credentialRequester: requester });
    await expect(subject.acquireForBinding(ACCOUNT_ID, entry)).rejects.toMatchObject({
      code: 'CLOUD_PI_CATALOG_UNAVAILABLE', retryable: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(requester).toHaveBeenCalledTimes(1);
    await expect(subject.acquireForBinding(ACCOUNT_ID, entry)).resolves.toMatchObject({
      token: 'fresh', entry: { revision: 2, appName: 'Renamed' },
    });
    expect(requester).toHaveBeenCalledTimes(2);
  });

  it('invalidates the old service if a 409 refresh only finds another instance', async () => {
    const agents = [catalogEntry()];
    const requester = jest.fn(async () => {
      agents[0] = secondEntry();
      throw new McpProtocolError('unavailable', 'stale', 'APPLICATION_SERVICE_DECLARATION_CHANGED', 409);
    });
    const subject = broker({ agents, credentialRequester: requester });
    const listener = jest.fn();
    const unsubscribe = subscribeCloudAgentInvalidation(listener);
    try {
      await expect(subject.acquireForBinding(ACCOUNT_ID, entry)).rejects.toMatchObject({
        code: 'CLOUD_PI_AUTHORIZATION_REVOKED',
      });
      expect(requester).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith(ACCOUNT_ID, mobileAgentKey(entry));
    } finally {
      unsubscribe();
    }
  });
});
