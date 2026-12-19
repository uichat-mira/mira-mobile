import {
  CloudPiRuntime,
  encodeCloudPiSessionId,
  parseCloudPiSessionId,
} from './cloudPiRuntime';

const CONVERSATION_ID = 'c-20261212T031501-a1b2c3';
const APP_ID = 'app-cloud-pi-0002';
const BASE_URL = 'https://pi2.example/v1';

describe('cloud-pi multi server session scope', () => {
  it('encodes and parses the server appId, resource and conversation id', () => {
    const sessionId = encodeCloudPiSessionId(APP_ID, BASE_URL, CONVERSATION_ID);
    expect(sessionId).not.toBe(CONVERSATION_ID);
    expect(parseCloudPiSessionId(sessionId)).toEqual({
      appId: APP_ID,
      baseUrl: BASE_URL,
      conversationId: CONVERSATION_ID,
    });
    expect(parseCloudPiSessionId(CONVERSATION_ID)).toBeNull();
  });

  it('strips the server scope from API paths and rejects another server session', async () => {
    const fetchMock = jest.fn(async () => new Response(null, { status: 204 }));
    const runtime = new CloudPiRuntime({
      baseUrl: BASE_URL,
      agentAppId: APP_ID,
      credentials: {
        acquire: jest.fn(async () => ({
          token: 'ticket-1',
          expiresAt: '2099-01-01T00:00:00.000Z',
          accountId: 'account-a',
          resource: BASE_URL,
        })),
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    const sessionId = encodeCloudPiSessionId(APP_ID, BASE_URL, CONVERSATION_ID);

    await runtime.deleteSession(sessionId);

    expect(fetchMock).toHaveBeenCalledWith(
      `${BASE_URL}/conversations/${CONVERSATION_ID}`,
      expect.objectContaining({ method: 'DELETE' }),
    );
    await expect(
      runtime.deleteSession(
        encodeCloudPiSessionId('app-cloud-pi-9999', BASE_URL, CONVERSATION_ID),
      ),
    ).rejects.toMatchObject({ code: 'CLOUD_PI_INVALID_CONVERSATION' });
  });
});
