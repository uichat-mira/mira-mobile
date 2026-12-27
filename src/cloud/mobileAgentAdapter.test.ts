import type { AccountServiceDefinition, AccountServiceEntry } from '../mcp/accountServiceRegistry';
import { mobileAgentKey, resolveMobileAdapter } from './mobileAgentAdapter';

const resource = 'https://provider.example/v1';
const protocol = { name: 'conversation', version: '1', endpoint: resource + '/conversations' };
const entry = (overrides: Partial<AccountServiceDefinition> = {}): AccountServiceEntry => ({
  appName: 'Provider',
  appIconUrl: null,
  revision: 2,
  manifestRevision: 4,
  definition: {
    appId: 'app-test-1',
    serviceId: 'inbox',
    projectId: 'team',
    displayName: 'Inbox',
    type: 'agent',
    targets: ['mobile'],
    resource,
    protocol,
    scopes: ['conversation'],
    ...overrides,
  },
});

describe('installed mobile conversation adapter', () => {
  it('keeps identity independent of presentation metadata and grant revision', () => {
    const key = mobileAgentKey(entry());
    expect(mobileAgentKey({ ...entry(), revision: 3, appName: 'Renamed' })).toBe(key);
    expect(mobileAgentKey(entry({ appId: 'app-test-2' }))).not.toBe(key);
    expect(mobileAgentKey(entry({ serviceId: 'other' }))).not.toBe(key);
    expect(mobileAgentKey(entry({ resource: 'https://another.example/v1' }))).not.toBe(key);
  });

  it('allows a different local service ID and defaults to conversation only', () => {
    expect(resolveMobileAdapter(entry())).toEqual({
      models: false, memory: false, attachments: false, maxImages: 0, maxFileBytes: 0,
    });
  });

  it('preserves the approved legacy HTTP contract without hardcoding its origin or app', () => {
    const http = { ...protocol, name: 'http' };
    expect(resolveMobileAdapter(entry({
      type: 'http', protocol: http, serviceId: 'conversation',
    }))).toEqual({
      models: true, memory: true, attachments: true, maxImages: 4, maxFileBytes: 16 * 1024 * 1024,
    });
    expect(resolveMobileAdapter(entry({ type: 'http', protocol: http }))).toBeNull();
    expect(resolveMobileAdapter(entry({ protocol: http }))).toBeNull();
  });

  it('enables only supported operations and ignores paths outside the installed adapter', () => {
    const capabilities = [{
      id: 'features', title: 'Features', toolRefs: [],
      endpoints: [
        { method: 'GET', path: '/v1/models' },
        { method: 'GET', path: '/v1/memory' },
        { method: 'DELETE', path: '/v1/memory/:memoryId' },
        { method: 'POST', path: 'https://external.example/attachments' },
      ],
    }];
    expect(resolveMobileAdapter(entry({ capabilities }))).toMatchObject({
      models: false, memory: true, attachments: false,
    });
    capabilities[0].endpoints.push(
      { method: 'PATCH', path: '/v1/conversations/:conversationId' },
      { method: 'POST', path: '/v1/conversations/:conversationId/attachments' },
    );
    expect(resolveMobileAdapter(entry({ capabilities }))).toMatchObject({
      models: true, memory: true, attachments: true,
    });
  });

  it('rejects unknown protocols, unauthorized target or scope, and non-exact endpoints', () => {
    for (const service of [
      entry({ protocol: { ...protocol, name: 'dialog' } }),
      entry({ protocol: { ...protocol, version: '2' } }),
      entry({ targets: ['desktop'] }),
      entry({ targets: [] }),
      entry({ scopes: ['conversation', 'other'] }),
      entry({ scopes: [] }),
      entry({ protocol: { ...protocol, endpoint: 'https://another.example/v1/conversations' } }),
      entry({ protocol: { ...protocol, endpoint: protocol.endpoint + '?next=1' } }),
      ...['http://provider.example/v1', 'https://provider.example/v1/',
        'https://provider.example/other/../v1', 'https://provider.example/api',
        'https://user@provider.example/v1', 'invalid'].map(base => entry({
        resource: base, protocol: { ...protocol, endpoint: base + '/conversations' },
      })),
    ]) {
      expect(resolveMobileAdapter(service)).toBeNull();
    }
  });
});
