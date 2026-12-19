import { AccountServiceCatalogCache } from '../mcp/accountServiceRegistry';
import { McpProtocolError } from '../mcp/mcpProtocolClient';
import type { StoredCloudSession } from './cloudSessionStore';
import {
  CLOUD_PI_ENDPOINT,
  CLOUD_PI_RESOURCE,
  CloudPiCredentialBroker,
  CloudPiCredentialError,
  isCloudPiAccessError,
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
  capabilities: [
    {
      id: 'conversation',
      title: '多轮对话与长期记忆',
      endpoints: [{ method: 'GET', path: '/v1/conversations' }],
    },
  ],
  revision: 1,
  manifestRevision: 2,
  ...overrides,
});

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const catalogFetch = (services: unknown[]) => {
  const fetchMock = jest.fn(async (input: unknown) => {
    const url = String(input);
    if (url === `${AUTH_BASE}/v1/application-services`) {
      return json(200, { services });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  return fetchMock as unknown as typeof fetch & { mock: jest.Mock };
};

const issuedCredential = (token: string, revision = 1) => ({
  token,
  tokenType: 'Bearer' as const,
  appId: 'app-cloud-pi-6260381',
  resource: CLOUD_PI_RESOURCE,
  expiresAt: new Date(NOW + 5 * 60_000).toISOString(),
  serviceId: 'conversation',
  revision,
  claims: {
    accountId: ACCOUNT_ID,
    deviceId: DEVICE_ID,
    scopes: ['conversation'],
    expiresAt: new Date(NOW + 5 * 60_000).toISOString(),
  },
});

const broker = (
  input: {
    services?: unknown[];
    fetchImpl?: typeof fetch;
    credentialRequester?: CloudPiCredentialBrokerOptions['credentialRequester'];
    currentCloud?: CloudPiCredentialBrokerOptions['currentCloud'];
  } = {},
) => {
  const fetchImpl = input.fetchImpl ?? catalogFetch(input.services ?? [catalogEntry()]);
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
    }),
    authBaseUrl: AUTH_BASE,
    fetchImpl,
    now: () => NOW,
    credentialRequester:
      input.credentialRequester ??
      (async (_session, _request, _options) => issuedCredential('ticket-1')),
  });
};

describe('CloudPiCredentialBroker', () => {
  it('makes the declared non-MCP conversation service resolvable as bound', async () => {
    const subject = broker();

    const binding = await subject.resolveBinding(true);

    expect(binding).toMatchObject({
      status: 'bound',
      accountId: ACCOUNT_ID,
      entry: {
        definition: {
          type: 'http',
          serviceId: 'conversation',
          resource: CLOUD_PI_RESOURCE,
        },
      },
    });
  });

  it('requests a fresh conversation-scoped ticket for every run', async () => {
    let calls = 0;
    const requests: unknown[] = [];
    const subject = broker({
      credentialRequester: async (session, request) => {
        calls += 1;
        requests.push({ session, request });
        return issuedCredential(`ticket-${calls}`);
      },
    });

    const first = await subject.acquire();
    const second = await subject.acquire();

    expect([first.token, second.token]).toEqual(['ticket-1', 'ticket-2']);
    expect(calls).toBe(2);
    expect(requests[0]).toMatchObject({
      session: 'mcs_v1.session.secret',
      request: {
        accountId: ACCOUNT_ID,
        appId: 'app-cloud-pi-6260381',
        serviceId: 'conversation',
        resource: CLOUD_PI_RESOURCE,
        expectedRevision: 1,
      },
    });
  });

  it('keeps the directory gap explicit instead of pretending the account is bound', async () => {
    const subject = broker({ services: [] });

    await expect(subject.resolveBinding(true)).resolves.toMatchObject({
      status: 'not_bound',
    });
    await expect(subject.acquire()).rejects.toMatchObject({
      code: 'CLOUD_PI_NOT_BOUND',
    });
    expect(isCloudPiAccessError(
      new CloudPiCredentialError('CLOUD_PI_NOT_BOUND', 'not bound'),
    )).toBe(true);
  });

  it('returns signed_out without touching the directory when Mira ID is absent', async () => {
    const fetchImpl = catalogFetch([catalogEntry()]);
    const subject = broker({
      fetchImpl,
      currentCloud: () => ({ status: 'signed_out', accountId: null }),
    });

    await expect(subject.resolveBinding(true)).resolves.toMatchObject({
      status: 'signed_out',
    });
    expect((fetchImpl as unknown as jest.Mock)).not.toHaveBeenCalled();
  });

  it('does not confuse an MCP ask declaration with the conversation service', async () => {
    const subject = broker({
      services: [
        catalogEntry({
          serviceId: 'ask',
          type: 'mcp',
          protocol: {
            name: 'mcp',
            version: '2026-07-28',
            endpoint: 'https://pi.6260381.xyz/mcp',
          },
          resource: 'https://pi.6260381.xyz/mcp',
          scopes: ['ask'],
        }),
      ],
    });

    await expect(subject.resolveBinding(true)).resolves.toMatchObject({
      status: 'not_bound',
    });
  });

  it('maps a denied renewal to an explicit re-authorization error', async () => {
    const subject = broker({
      credentialRequester: async () => {
        throw new McpProtocolError(
          'unauthorized',
          'service credential denied',
          'SERVICE_REGISTRY_UNAUTHORIZED',
          401,
        );
      },
    });

    await expect(subject.acquire()).rejects.toMatchObject({
      code: 'CLOUD_PI_AUTHORIZATION_REVOKED',
      message: '烤派授权已失效，请重新完成授权。',
    });
  });

  it('rejects a ticket for another device instead of sending it to the service', async () => {
    const subject = broker({
      credentialRequester: async () => ({
        ...issuedCredential('ticket-other-device'),
        claims: {
          ...issuedCredential('ticket-other-device').claims,
          deviceId: 'another-device',
        },
      }),
    });

    await expect(subject.acquire()).rejects.toMatchObject({
      code: 'CLOUD_PI_CREDENTIAL_INVALID',
    });
  });
});
