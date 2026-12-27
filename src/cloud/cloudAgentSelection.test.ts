import type { AccountServiceEntry } from '../mcp/accountServiceRegistry';
import {
  chooseCloudAgent, getSelectedCloudAgent, invalidateCloudAgentSelection,
} from './cloudAgentSelection';
import { mobileAgentKey } from './mobileAgentAdapter';

const mockValues = new Map<string, string>();
const mockSet = jest.fn(async (key: string, value: string) => { mockValues.set(key, value); });
jest.mock('../cloud/secureStorage', () => ({
  ...jest.requireActual('../cloud/secureStorage'),
  requireNativeSecureCredentialModule: () => ({
    get: async (key: string) => mockValues.get(key) ?? null,
    set: mockSet,
  }),
}));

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

describe('device cloud application choice', () => {
  const a = entry();
  const b = entry({ definition: { ...a.definition, appId: 'b' } });
  beforeEach(() => { mockValues.clear(); });

  it('keeps the same service through a rename, icon change and reorder, scoped by account', async () => {
    expect(await getSelectedCloudAgent('one', [a, b])).toBeNull();
    await chooseCloudAgent('one', b);
    const renamed = { ...b, appName: 'New', appIconUrl: null };
    expect(await getSelectedCloudAgent('one', [renamed, a])).toBe(renamed);
    expect(await getSelectedCloudAgent('two', [a])).toBe(a);
    expect(await getSelectedCloudAgent('one', [a, b])).toBe(b);
  });

  it.each([
    ['empty', []], ['missing', [b]], ['ambiguous', [a, a]],
    ['moved', [entry({ definition: { ...a.definition, resource: 'https://other.example/v1' } })]],
    ['changed', [entry({ definition: { ...a.definition, serviceId: 'other' } })]],
  ] as const)('requires explicit reselection after a %s binding', async (_, changed) => {
    expect(await getSelectedCloudAgent('one', [a])).toBe(a);
    expect(await getSelectedCloudAgent('one', changed)).toBeNull();
    expect(await getSelectedCloudAgent('one', [a])).toBeNull();
    await chooseCloudAgent('one', a);
    expect(await getSelectedCloudAgent('one', [a])).toBe(a);
  });

  it('does not reactivate a revoked choice when the secure store recovers', async () => {
    await chooseCloudAgent('one', a);
    mockSet.mockRejectedValueOnce(new Error('busy'));
    await invalidateCloudAgentSelection('one', mobileAgentKey(a));
    expect(await getSelectedCloudAgent('one', [a])).toBeNull();
    expect(await getSelectedCloudAgent('one', [a])).toBeNull();
  });

  it('serializes a manual choice against initial selection and stale revocation', async () => {
    await Promise.all([
      getSelectedCloudAgent('one', [a]),
      chooseCloudAgent('one', b),
      invalidateCloudAgentSelection('one', mobileAgentKey(a)),
    ]);
    expect(await getSelectedCloudAgent('one', [a, b])).toBe(b);
    await invalidateCloudAgentSelection('one', mobileAgentKey(b));
    expect(await getSelectedCloudAgent('one', [b])).toBeNull();
  });
});
