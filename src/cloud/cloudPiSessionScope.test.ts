import {
  CloudPiRuntime,
  encodeCloudPiSessionId,
  parseCloudPiSessionId,
} from './cloudPiRuntime';

const binding = { accountId: 'account-a', appId: 'app::cloud/测试', serviceId: 'ask' };
const baseUrl = 'https://service.example/v1';
const conversationId = 'c-20261212T031501-a1b2c3';
const scope = { ...binding, baseUrl, conversationId };
const sessionId = encodeCloudPiSessionId(scope);
const legacyId = ['cloud-pi', encodeURIComponent(binding.appId), encodeURIComponent(baseUrl), conversationId].join('::');

const makeRuntime = (accountId = binding.accountId) => {
  const fetchMock = jest.fn(async () => new Response(null, { status: 204 }));
  const acquire = jest.fn(async () => ({
    token: 'ticket-1',
    expiresAt: '2099-01-01T00:00:00.000Z',
    accountId,
    resource: baseUrl,
  }));
  const runtime = new CloudPiRuntime({
    baseUrl,
    binding,
    mobileAdapter: { models: false, memory: false, attachments: false, maxImages: 0, maxFileBytes: 0 },
    credentials: { acquire },
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { runtime, fetchMock, acquire };
};

describe('cloud conversation scope', () => {
  it('round-trips the complete binding and rejects ambiguous or malformed records', () => {
    expect(parseCloudPiSessionId(sessionId)).toEqual(scope);
    for (const id of [conversationId, legacyId, sessionId + '::extra',
      sessionId.replace('account-a', '%'), sessionId.replace(conversationId, '../messages')]) {
      expect(parseCloudPiSessionId(id)).toBeNull();
    }
  });

  it('uses only the server conversation ID in request paths', async () => {
    const { runtime, fetchMock } = makeRuntime();
    await runtime.deleteSession(sessionId);
    expect(fetchMock).toHaveBeenCalledWith(
      baseUrl + '/conversations/' + conversationId,
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('requires a matching account, app, service and resource before asking for a ticket', async () => {
    const { runtime, acquire, fetchMock } = makeRuntime();
    for (const id of [
      conversationId,
      legacyId,
      ...[{ accountId: 'account-b' }, { appId: 'another-app' }, { serviceId: 'another-service' },
        { baseUrl: 'https://other.example/v1' }, { baseUrl: baseUrl + '/' },
      ].map(change => encodeCloudPiSessionId({ ...scope, ...change })),
    ]) {
      expect(runtime.ownsSession(id)).toBe(false);
      await expect(runtime.deleteSession(id)).rejects.toMatchObject({ code: 'CLOUD_PI_INVALID_CONVERSATION' });
    }
    expect(acquire).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a ticket issued to a different account even at an identical resource', async () => {
    const { runtime, fetchMock } = makeRuntime('account-b');
    await expect(runtime.deleteSession(sessionId)).rejects.toMatchObject({ code: 'CLOUD_PI_CREDENTIAL_INVALID' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
