import type { AccountServiceEntry } from '../mcp/accountServiceRegistry';
import {
  CLOUD_APP_ENTRY_FALLBACK_NAME,
  projectCloudAppEntry,
} from './cloudAppEntry';

const entry = (
  overrides: Partial<AccountServiceEntry> = {},
): AccountServiceEntry => ({
  definition: {
    appId: 'app-cloud-pi-6260381',
    serviceId: 'conversation',
    projectId: 'cloud-pi',
    displayName: '对话服务',
    type: 'http',
    protocol: {
      name: 'http',
      version: '1',
      endpoint: 'https://app.example/v1/conversations',
    },
    resource: 'https://app.example/v1',
    scopes: ['conversation'],
    targets: ['mobile'],
  },
  appName: '烤派',
  appIconUrl: 'https://app.example/icon.png',
  revision: 1,
  manifestRevision: 1,
  ...overrides,
});

describe('projectCloudAppEntry', () => {
  it('projects the authorized application name and avatar from the same directory entry', () => {
    const binding = {
      status: 'bound' as const,
      accountId: 'account-a',
      entry: entry(),
    };

    expect(projectCloudAppEntry(binding)).toEqual({
      title: '烤派',
      iconUrl: 'https://app.example/icon.png',
    });
  });

  it('falls back to the product name when the directory omits name and icon', () => {
    expect(projectCloudAppEntry({
      status: 'bound',
      accountId: 'account-a',
      entry: entry({ appName: null, appIconUrl: null }),
    })).toEqual({
      title: CLOUD_APP_ENTRY_FALLBACK_NAME,
      iconUrl: null,
    });
    expect(projectCloudAppEntry({
      status: 'bound',
      accountId: 'account-a',
      entry: entry({ appName: '   ', appIconUrl: null }),
    })).toEqual({
      title: CLOUD_APP_ENTRY_FALLBACK_NAME,
      iconUrl: null,
    });
  });

  it('hides the entry whenever Mira ID does not report an authorized binding', () => {
    expect(projectCloudAppEntry(null)).toBeNull();
    expect(projectCloudAppEntry({
      status: 'signed_out',
      message: 'signed out',
    })).toBeNull();
    expect(projectCloudAppEntry({
      status: 'not_bound',
      message: 'not bound',
    })).toBeNull();
    expect(projectCloudAppEntry({
      status: 'unavailable',
      message: 'unavailable',
      retryable: true,
    })).toBeNull();
  });
});
