import type { AccountServiceEntry } from '../mcp/accountServiceRegistry';
import {
  CLOUD_APP_ENTRY_FALLBACK_NAME,
  projectCloudAgentEntry,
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

describe('projectCloudAgentEntry', () => {
  it('projects a connected cloud agent name and avatar from the same directory entry', () => {
    expect(projectCloudAgentEntry(entry())).toEqual({
      appId: 'app-cloud-pi-6260381',
      title: '烤派',
      iconUrl: 'https://app.example/icon.png',
    });
  });

  it('maps legacy Cloud Pi manifest names to 烤派 and falls back when name or icon is missing', () => {
    expect(projectCloudAgentEntry(entry({ appName: 'Mira Cloud Pi' }))).toEqual({
      appId: 'app-cloud-pi-6260381',
      title: CLOUD_APP_ENTRY_FALLBACK_NAME,
      iconUrl: 'https://app.example/icon.png',
    });
    expect(projectCloudAgentEntry(entry({ appName: '云 Pi' }))).toMatchObject({
      title: CLOUD_APP_ENTRY_FALLBACK_NAME,
    });
    expect(
      projectCloudAgentEntry(entry({ appName: null, appIconUrl: null })),
    ).toEqual({
      appId: 'app-cloud-pi-6260381',
      title: CLOUD_APP_ENTRY_FALLBACK_NAME,
      iconUrl: null,
    });
    expect(
      projectCloudAgentEntry(entry({ appName: '   ', appIconUrl: null })),
    ).toEqual({
      appId: 'app-cloud-pi-6260381',
      title: CLOUD_APP_ENTRY_FALLBACK_NAME,
      iconUrl: null,
    });
  });

  it('keeps custom server names and distinct appIds for multiple connected servers', () => {
    const second = entry({
      definition: { ...entry().definition, appId: 'app-cloud-pi-0002' },
      appName: '烤派二号',
      appIconUrl: null,
    });
    expect(projectCloudAgentEntry(entry({ appName: '烤派 A' }))).toEqual({
      appId: 'app-cloud-pi-6260381',
      title: '烤派 A',
      iconUrl: 'https://app.example/icon.png',
    });
    expect(projectCloudAgentEntry(second)).toEqual({
      appId: 'app-cloud-pi-0002',
      title: '烤派二号',
      iconUrl: null,
    });
  });
});
