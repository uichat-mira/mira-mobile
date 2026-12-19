import { AccountServiceCatalogCache } from '../mcp/accountServiceRegistry';
import { McpProtocolError } from '../mcp/mcpProtocolClient';
import type { StoredCloudSession } from './cloudSessionStore';
import {
  CLOUD_PI_ENDPOINT,
  CLOUD_PI_RESOURCE,
  CloudPiCredentialBroker,
  CloudPiCredentialError,
  isCloudPiAccessError,
  isCloudPiConversationEntry,
  type CloudPiCredentialBrokerOptions,
} from './cloudPiCredentials';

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
  appId: 'app-cloud-pi-6260381',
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
    protocol: {
      name: 'agent',
      version: '1',
      endpoint: 'https://pi2.example/v1/conversations',
    },
    resource: 'https://pi2.example/v1',
  });

const askEntry = () =>
  catalogEntry({
    appId: 'app-cloud-pi-6260381',
    serviceId: 'ask',
    type: 'mcp',
    protocol: {
      name: 'mcp',
      version: '2026-07-28',
      endpoint: 'https://pi.6260381.xyz/mcp',
    },
    resource: 'https://pi.6260381.xyz/mcp',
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
    appId: input.appId ?? 'app-cloud-pi-6260381',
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
  it('discovers every connected cloud-pi server without an app authorization step', async () => {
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
        appId: 'app-cloud-pi-6260381',
        serviceId: 'conversation',
        protocol: 'http',
        resource: CLOUD_PI_RESOURCE,
      },
      {
        appId: 'app-cloud-pi-0002',
        serviceId: 'conversation',
        protocol: 'agent',
        resource: 'https://pi2.example/v1',
      },
    ]);
  });

  it('returns empty when no cloud-pi server has joined and never confuses MCP ask with a cloud agent', async () => {
    await expect(broker({ agents: [] }).resolveAgents(true)).resolves.toEqual({
      status: 'empty',
    });
    await expect(
      broker({ agents: [askEntry()] }).resolveAgents(true),
    ).resolves.toEqual({ status: 'empty' });
    expect(
      isCloudPiConversationEntry({
        definition: {
          serviceId: 'ask',
          type: 'mcp',
          protocol: { name: 'mcp', version: '2026-07-28', endpoint: 'https://pi.example/mcp' },
          resource: 'https://pi.example/mcp',
          scopes: [],
          targets: ['mobile'],
        },
      } as never),
    ).toBe(false);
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
      credentialRequester: requester as never,
    });

    const first = await subject.acquireForAgent('app-cloud-pi-0002');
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
    await subject.acquireForAgent('app-cloud-pi-0002');
    expect(requester).toHaveBeenCalledTimes(2);
  });

  it('reports a missing selected server as not connected and reloads the directory', async () => {
    const fetchImpl = catalogFetch([catalogEntry()]);
    const subject = broker({ fetchImpl });

    await expect(subject.acquireForAgent('app-gone-0001')).rejects.toMatchObject({
      code: 'CLOUD_PI_NOT_BOUND',
    });
    expect(fetchImpl as unknown as jest.Mock).toHaveBeenCalledTimes(2);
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

  it('maps a denied renewal to an explicit credential error', async () => {
    const subject = broker({
      credentialRequester: (async () => {
        throw new McpProtocolError(
          'rejected',
          'revoked',
          'APPLICATION_SERVICE_NOT_FOUND',
          404,
        );
      }) as never,
    });

    await expect(subject.acquireForAgent('app-cloud-pi-6260381')).rejects.toMatchObject({
      code: 'CLOUD_PI_AUTHORIZATION_REVOKED',
    });
    expect(
      isCloudPiAccessError(
        new CloudPiCredentialError('CLOUD_PI_NOT_BOUND', 'not bound'),
      ),
    ).toBe(true);
  });

  it('rejects a ticket for another device instead of sending it to the service', async () => {
    const subject = broker({
      credentialRequester: (async () =>
        issuedCredential('ticket-1', { deviceId: 'another-device' })) as never,
    });

    await expect(subject.acquireForAgent('app-cloud-pi-6260381')).rejects.toMatchObject({
      code: 'CLOUD_PI_CREDENTIAL_INVALID',
    });
  });
});
