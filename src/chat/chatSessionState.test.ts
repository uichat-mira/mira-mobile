import { RemoteHostError } from '../api/remoteHttp';
import { ToolGatewayError } from '../tools/toolGatewayClient';
import {
  getChatHistoryErrorMessage,
  getChatSendErrorMessage,
  readCanonicalSessionTitle,
  readLocalSessionTitle,
} from './chatSessionState';

describe('chatSessionState', () => {
  it('reads the canonical title from the Host session', async () => {
    const getSession = jest.fn().mockResolvedValue({
      id: 'thread-1',
      title: 'Host 最新标题',
      updatedAt: new Date(),
    });

    await expect(
      readCanonicalSessionTitle({ getSession }, 'thread-1'),
    ).resolves.toBe('Host 最新标题');
    expect(getSession).toHaveBeenCalledWith('thread-1');
  });

  it('keeps the existing UI title when the canonical session cannot be read', async () => {
    const getSession = jest.fn().mockRejectedValue(new Error('offline'));

    await expect(
      readCanonicalSessionTitle({ getSession }, 'thread-1'),
    ).resolves.toBeNull();
  });

  it('reads the canonical title from the local runtime session', async () => {
    const getSession = jest.fn().mockResolvedValue({
      title: '本地会话标题',
    });

    await expect(
      readLocalSessionTitle({ getSession }, 'local-1'),
    ).resolves.toBe('本地会话标题');
    expect(getSession).toHaveBeenCalledWith('local-1');
  });

  it('keeps the route title when the local runtime cannot provide a session', async () => {
    const getSession = jest.fn().mockRejectedValue(new Error('missing'));

    await expect(
      readLocalSessionTitle({ getSession }, 'local-1'),
    ).resolves.toBeNull();
    await expect(readLocalSessionTitle({}, 'local-1')).resolves.toBeNull();
  });

  it('distinguishes authorization, missing-thread and network history errors', () => {
    expect(
      getChatHistoryErrorMessage(
        new RemoteHostError('HTTP_401', 'unauthorized', 401),
      ),
    ).toContain('认证');
    expect(
      getChatHistoryErrorMessage(
        new RemoteHostError('HTTP_403', 'forbidden', 403),
      ),
    ).toContain('权限');
    expect(
      getChatHistoryErrorMessage(
        new RemoteHostError('HTTP_404', 'missing', 404),
      ),
    ).toContain('不存在');
    expect(
      getChatHistoryErrorMessage(new RemoteHostError('NETWORK_ERROR', 'offline')),
    ).toContain('网络');
  });

  it('distinguishes local Agent Gateway failures from Provider credential failures', () => {
    expect(
      getChatSendErrorMessage(
        new RemoteHostError('REMOTE_SCOPE_REQUIRED', 'scope required', 403),
        'local-provider',
      ),
    ).toContain('工具权限');

    expect(
      getChatSendErrorMessage(
        new ToolGatewayError(
          'TOOL_APPROVAL_UNCERTAIN',
          'approval uncertain',
        ),
        'local-provider',
      ),
    ).toContain('审批结果暂时无法确认');


  });

  it('maps provider migration review to a settings action', () => {
    expect(
      getChatSendErrorMessage(
        Object.assign(new Error('review required'), {
          code: 'LOCAL_PROVIDER_CONFIG_REVIEW_REQUIRED',
        }),
        'local-provider',
      ),
    ).toContain('Local Provider 设置');
  });

  it('maps local Provider send failures to actionable messages', () => {
    expect(
      getChatSendErrorMessage(
        new RemoteHostError('PROVIDER_TIMEOUT', 'timeout'),
        'local-provider',
      ),
    ).toContain('超时');
    expect(
      getChatSendErrorMessage(
        new RemoteHostError('PROVIDER_REQUEST_FAILED', 'unauthorized', 401),
        'local-provider',
      ),
    ).toContain('API Key');
    expect(
      getChatSendErrorMessage(
        new RemoteHostError('NETWORK_ERROR', 'offline'),
        'local-provider',
      ),
    ).toContain('Provider');
    expect(
      getChatSendErrorMessage(
        new RemoteHostError('PROVIDER_REQUEST_FAILED', 'rate limited', 429),
        'local-provider',
      ),
    ).toContain('频繁');
  });

  it('maps an unavailable remote tool channel to an actionable message', () => {
    expect(
      getChatSendErrorMessage(
        new RemoteHostError('REMOTE_ENDPOINT_UNAVAILABLE', 'no endpoint'),
        'local-provider',
      ),
    ).toContain('远程工具通道');
  });

  it('maps a tool attempt on an unavailable channel to an actionable message', () => {
    expect(
      getChatSendErrorMessage(
        new ToolGatewayError(
          'TOOL_CHANNEL_UNAVAILABLE',
          'model requested tools while the channel was down',
        ),
        'local-provider',
      ),
    ).toContain('工具通道');
    expect(
      getChatSendErrorMessage(
        new ToolGatewayError(
          'TOOL_CHANNEL_UNAVAILABLE',
          'model requested tools while the channel was down',
        ),
        'local-provider',
      ),
    ).toContain('未能执行');
  });

  it('localizes built-in web tool failures and prefers the suggested action', () => {
    expect(
      getChatSendErrorMessage(
        new ToolGatewayError('WEB_URL_FORBIDDEN', 'url not allowed'),
        'local-provider',
      ),
    ).toContain('公开互联网');

    expect(
      getChatSendErrorMessage(
        new ToolGatewayError(
          'WEB_UPSTREAM_FAILED',
          'upstream failed',
          true,
          '网页服务正在维护，请稍后再试',
        ),
        'local-provider',
      ),
    ).toBe('网页服务正在维护，请稍后再试');
  });

  it('distinguishes Cloud Host grant denial from Relay protocol corruption', () => {
    const grantError = getChatSendErrorMessage(
      new RemoteHostError('RELAY_CLOUD_GRANT_REQUIRED', 'Host denied'),
      'local-provider',
    );
    expect(grantError).toContain('工具权限');
    expect(grantError).not.toContain('API Key');

    const protocolError = getChatSendErrorMessage(
      new RemoteHostError('RELAY_NO_RESPONSE_STATUS', 'missing frame'),
      'local-provider',
    );
    expect(protocolError).toContain('协议');
    expect(protocolError).not.toContain('API Key');
  });

  it('keeps an unrecognized local Host send failure code-free and user-appropriate', () => {
    const message = getChatSendErrorMessage(
      new RemoteHostError('UNRECOGNIZED_HOST_FAILURE', 'boom'),
      'local-provider',
    );
    expect(message).not.toContain('UNRECOGNIZED_HOST_FAILURE');
    expect(message).toBe('本地对话暂时无法连接所需服务，请稍后重试');
  });
});

describe('Local provider rejections', () => {
  it.each([400, 422, 418])('reports HTTP %d without attributing the rejection to a specific limit', status => {
    const copy = getChatSendErrorMessage(new RemoteHostError('PROVIDER_REQUEST_FAILED', 'UNTRUSTED', status), 'local-provider');
    expect(copy).toContain(String(status));
    expect(copy).not.toMatch(/UNTRUSTED|过大|只支持一张|无法连接/);
  });

  it('reports explicit payload limits separately from a reasonless error event', () => {
    const copy = (status?: number) => getChatSendErrorMessage(
      new RemoteHostError('PROVIDER_REQUEST_FAILED', 'UNTRUSTED', status), 'local-provider',
    );
    expect(copy(413)).toMatch(/过大/);
    expect(copy()).toContain('未说明');
    expect(copy()).not.toMatch(/UNTRUSTED|过大|无法连接/);
  });
});
