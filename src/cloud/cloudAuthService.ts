import { Linking } from 'react-native';
import {
  CloudAuthApi,
  CloudAuthRequestError,
  type CloudAccountIdentity,
  type CloudAuthApiLike,
  type IssuedBrowserHandoff,
  type IssuedCloudSession,
  type MiraDevice,
} from './cloudAuthApi';
import {
  buildCloudAuthorizationUrl,
  cloudAccountPortalHandoffUrl,
  resolveCloudAuthBaseUrl,
} from './cloudAuthConfig';
import {
  MiraCloudInstallationIdentity,
  type CloudInstallationIdentity,
} from './cloudInstallationIdentity';
import {
  NativeCloudOAuthPendingStore,
  type CloudOAuthPendingStore,
} from './cloudOAuthPendingStore';
import {
  CloudSessionStoreError,
  cloudSessionStore,
  type CloudSessionStore,
  type StoredCloudSession,
} from './cloudSessionStore';
import {
  codeChallengeForVerifier,
  createOAuthState,
  createPkcePair,
  isValidAuthorizationCode,
  isValidCodeVerifier,
  isValidOAuthState,
} from './pkce';
import { requireNativeSecureRandom } from './secureStorage';
import { getCloudDeviceMetadata } from './cloudDeviceMetadata';

export interface OAuthCallbackParams {
  code?: string;
  state?: string;
  error?: string;
}

export type CloudAuthSessionState =
  | { status: 'signed_out' }
  | {
      status: 'signed_in';
      account: CloudAccountIdentity;
      expiresAt: string;
    }
  | {
      status: 'cloud_unavailable';
      account: CloudAccountIdentity | null;
      expiresAt: string | null;
    }
  | { status: 'session_rejected'; message?: string }
  | { status: 'device_revoked' };

const OAUTH_CALLBACK_ERRORS = new Set([
  'invalid_request',
  'unauthorized_client',
  'unsupported_response_type',
  'access_denied',
  'server_error',
]);

export type CloudAuthServiceErrorKind =
  | 'network'
  | 'unavailable'
  | 'rejected'
  | 'invalid_response'
  | 'invalid_state'
  | 'cancelled'
  | 'storage'
  | 'browser'
  | 'device_revoked';

export class CloudAuthServiceError extends Error {
  constructor(
    readonly kind: CloudAuthServiceErrorKind,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'CloudAuthServiceError';
  }
}

export interface CloudLogoutResult {
  remote: 'revoked' | 'already_revoked' | 'already_signed_out' | 'failed';
  cleared: boolean;
  message: string | null;
}

export type CloudDeviceListResult =
  | { status: 'listed'; devices: MiraDevice[]; currentDeviceId?: string | null }
  | { status: 'signed_out' }
  | { status: 'rejected'; message: string }
  | {
      status: 'unavailable';
      reason: 'network' | 'unavailable' | 'invalid_response' | 'storage';
      message: string;
    };

export type CloudDeviceRevokeResult =
  | {
      status: 'revoked';
      device: MiraDevice;
      session: CloudAuthSessionState;
    }
  | { status: 'signed_out' }
  | { status: 'rejected'; message: string }
  | {
      status: 'failed';
      reason:
        | 'network'
        | 'unavailable'
        | 'invalid_response'
        | 'not_found'
        | 'storage';
      message: string;
    };

type DeviceRevokeRemoteResult =
  | {
      status: 'revoked';
      device: MiraDevice;
      account: CloudAccountIdentity;
      expiresAt: string;
    }
  | Exclude<CloudDeviceRevokeResult, { status: 'revoked' }>;

type DeviceFailureReason = 'network' | 'unavailable' | 'invalid_response';

interface CloudAuthServiceOptions {
  sessionStore?: CloudSessionStore;
  installationIdentity?: CloudInstallationIdentity;
  pendingStore?: CloudOAuthPendingStore;
  api?: CloudAuthApiLike;
  openBrowser?: (url: string) => Promise<void>;
  now?: () => Date;
  randomBytes?: (length: number) => Promise<string>;
  baseUrl?: string;
}

const requestError = (error: unknown): CloudAuthServiceError => {
  if (error instanceof CloudAuthRequestError) {
    switch (error.kind) {
      case 'network': {
        // Show only our fixed local diagnostic code. Never display the native
        // exception, authorization URL, verifier, or one-use OAuth code.
        const diagnostic = error.code;
        if (
          diagnostic &&
          /^MOB081_(FETCH|TIMEOUT)_HEALTH_(OK|HTTP|NETWORK|TIMEOUT)$/.test(diagnostic)
        ) {
          const health = diagnostic.split('_').pop();
          const hint =
            health === 'OK'
              ? 'App 可以读取健康接口，但令牌兑换请求失败。'
              : health === 'HTTP'
                ? 'App 读到健康接口的异常 HTTP 响应。'
                : 'App 自身也无法读取健康接口（手机浏览器结果不代表 App 网络）。';
          // Never expose native exception messages or a forged diagnostic.
          const safeDetail = error.detail &&
            /^(?:Android OkHttp: (?:HTTP [1-5][0-9]{2}|NETWORK (?:[A-Za-z][A-Za-z0-9]{0,48}(?:Exception|Error))(?:>[A-Za-z][A-Za-z0-9]{0,48}(?:Exception|Error)){0,2} \((?:CERTIFICATE_REJECTED|DNS_FAILURE|CONNECTION_RESET|NETWORK_UNREACHABLE|CONNECTION_REFUSED|TIMEOUT|TLS_HANDSHAKE|CONNECT_FAILED|EARLY_EOF|UNCLASSIFIED)\)|UNAVAILABLE|PROBE_FAILED))$/.test(error.detail)
            ? '\n错误详情：' + error.detail
            : '';
          return new CloudAuthServiceError(
            'network',
            `Mira Cloud 登录网络诊断 ${diagnostic}：${hint}请截图反馈。` + safeDetail,
            diagnostic,
          );
        }
        return new CloudAuthServiceError(
          'network',
          '无法连接 Mira Cloud，请检查网络后重试。',
          error.code,
        );
      }
      case 'unavailable':
        return new CloudAuthServiceError(
          'unavailable',
          'Mira Cloud 暂时不可用，请稍后重试。',
          error.code,
        );
      case 'rejected':
        return new CloudAuthServiceError(
          'rejected',
          'Mira Cloud 未接受本次登录，请重新登录。',
          error.code,
        );
      default:
        return new CloudAuthServiceError(
          'invalid_response',
          'Mira Cloud 返回了无法识别的响应，请稍后重试。',
          error.code,
        );
    }
  }
  return new CloudAuthServiceError(
    'unavailable',
    'Mira Cloud 暂时不可用，请稍后重试。',
  );
};

const storageError = (): CloudAuthServiceError =>
  new CloudAuthServiceError('storage', '无法访问设备安全存储，请稍后重试。');

const deviceFailureReason = (error: unknown): DeviceFailureReason => {
  if (error instanceof CloudAuthRequestError) {
    if (error.kind === 'network') return 'network';
    if (error.kind === 'unavailable') return 'unavailable';
  }
  return 'invalid_response';
};

const deviceListFailureMessage = (
  reason: 'network' | 'unavailable' | 'invalid_response' | 'storage',
): string => {
  switch (reason) {
    case 'network':
      return '无法连接 Mira Cloud，暂时无法读取设备列表。';
    case 'unavailable':
      return 'Mira Cloud 暂时不可用，暂时无法读取设备列表。';
    case 'storage':
      return '无法读取本机 Mira Cloud 登录状态，暂时无法读取设备列表。';
    default:
      return 'Mira Cloud 返回了无法识别的设备列表。';
  }
};

const deviceRevokeFailureMessage = (
  reason: DeviceFailureReason | 'not_found' | 'storage',
): string => {
  switch (reason) {
    case 'network':
      return '无法连接 Mira Cloud，设备撤销未确认；本机登录状态保持不变。';
    case 'unavailable':
      return 'Mira Cloud 暂时不可用，设备撤销未确认；本机登录状态保持不变。';
    case 'not_found':
      return 'Mira Cloud 未找到这台设备，撤销未确认；设备列表可能已过期。';
    case 'storage':
      return '无法读取本机 Mira Cloud 登录状态，设备撤销未执行。';
    default:
      return 'Mira Cloud 返回了无法识别的撤销结果，设备撤销未确认。';
  }
};

const clearSessionQuietly = async (
  store: CloudSessionStore,
): Promise<boolean> => {
  try {
    await store.clear();
    return true;
  } catch {
    return false;
  }
};

const shouldRenewSession = (
  stored: StoredCloudSession,
  serverExpiresAt: string,
  now: number,
): boolean => {
  const expiry = Date.parse(serverExpiresAt);
  const lifetime = expiry - Date.parse(stored.savedAt);
  if (!Number.isFinite(lifetime) || lifetime <= 0) return false;
  // Relative to the actual session lifetime, capped at 24 hours. Avoid
  // rotating on each account-screen focus, especially with short server TTLs.
  const windowMs = Math.min(24 * 60 * 60 * 1000, lifetime / 10);
  return expiry - now <= windowMs;
};

const clearPendingQuietly = async (
  store: CloudOAuthPendingStore,
): Promise<void> => {
  try {
    await store.clear();
  } catch {
    // Pending OAuth state can be overwritten by the next sign-in attempt.
  }
};

export class MiraCloudAuthService {
  private readonly store: CloudSessionStore;
  private readonly installationIdentity: CloudInstallationIdentity;
  private readonly pendingStore: CloudOAuthPendingStore;
  private readonly api: CloudAuthApiLike;
  private readonly openBrowser: (url: string) => Promise<void>;
  private readonly now: () => Date;
  private readonly randomBytes: (length: number) => Promise<string>;
  private readonly baseUrl: string;
  private pendingRestore: Promise<CloudAuthSessionState> | null = null;
  private pendingExchange: Promise<CloudAuthSessionState> | null = null;
  private sessionQueue: Promise<void> = Promise.resolve();

  // Token rotation, restore, code exchange and logout must never write or
  // clear the same secure record out of order.
  private serializeSession<T>(operation: () => Promise<T>): Promise<T> {
    const scheduled = this.sessionQueue.then(operation, operation);
    this.sessionQueue = scheduled.then(
      () => undefined,
      () => undefined,
    );
    return scheduled;
  }

  constructor(options: CloudAuthServiceOptions = {}) {
    this.store = options.sessionStore ?? cloudSessionStore;
    this.installationIdentity =
      options.installationIdentity ?? new MiraCloudInstallationIdentity();
    this.pendingStore =
      options.pendingStore ?? new NativeCloudOAuthPendingStore();
    this.baseUrl = options.baseUrl ?? resolveCloudAuthBaseUrl();
    this.api = options.api ?? new CloudAuthApi(this.baseUrl);
    this.openBrowser =
      options.openBrowser ??
      (async (url: string) => {
        await Linking.openURL(url);
      });
    this.now = options.now ?? (() => new Date());
    this.randomBytes =
      options.randomBytes ??
      ((length: number) => requireNativeSecureRandom().randomBytes(length));
  }

  /**
   * Opens the Mira ID account portal in the browser and signs it in as the
   * current account via a short-lived single-use handoff code. The code never
   * exposes the Cloud Session itself; the portal exchanges it for its own
   * same-origin browser identity session.
   */
  async openAccountPortal(): Promise<void> {
    let stored: StoredCloudSession | null;
    try {
      stored = await this.store.load();
    } catch {
      throw storageError();
    }
    if (
      !stored ||
      !stored.sessionToken ||
      Date.parse(stored.expiresAt) <= this.now().getTime()
    ) {
      throw new CloudAuthServiceError(
        'invalid_state',
        '请先登录 Mira Cloud 后再添加设备。',
      );
    }
    let issued: IssuedBrowserHandoff;
    try {
      if (typeof this.api.createBrowserHandoff !== 'function') {
        throw new CloudAuthServiceError(
          'unavailable',
          '当前版本暂不支持添加设备，请稍后重试。',
        );
      }
      issued = await this.api.createBrowserHandoff(stored.sessionToken);
    } catch (error) {
      if (error instanceof CloudAuthServiceError) throw error;
      throw requestError(error);
    }
    try {
      await this.openBrowser(
        cloudAccountPortalHandoffUrl(this.baseUrl, issued.code),
      );
    } catch {
      throw new CloudAuthServiceError(
        'browser',
        '无法打开浏览器，请稍后重试。',
      );
    }
  }

  restoreSession(): Promise<CloudAuthSessionState> {
    // Keep restores and OAuth callback completion from racing over one token.
    if (this.pendingExchange) {
      // A failed/invalid callback does not invalidate a saved Cloud Session.
      // Wait for exchange to finish before reading the authoritative record.
      return this.pendingExchange.catch(() =>
        this.serializeSession(() => this.restoreSessionOnce()),
      );
    }
    if (this.pendingRestore) return this.pendingRestore;

    const operation = this.serializeSession(() => this.restoreSessionOnce());
    this.pendingRestore = operation;
    const release = () => {
      if (this.pendingRestore === operation) this.pendingRestore = null;
    };
    operation.then(release, release);
    return operation;
  }

  private async restoreSessionOnce(): Promise<CloudAuthSessionState> {
    let stored: StoredCloudSession | null;
    try {
      stored = await this.store.load();
    } catch (error) {
      if (
        error instanceof CloudSessionStoreError &&
        error.reason === 'corrupt'
      ) {
        await clearSessionQuietly(this.store);
        return { status: 'session_rejected' };
      }
      return {
        status: 'cloud_unavailable',
        account: null,
        expiresAt: null,
      };
    }

    if (!stored) {
      try {
        return { status: (await this.installationIdentity.isRevoked()) ? 'device_revoked' : 'signed_out' };
      } catch {
        return { status: 'cloud_unavailable', account: null, expiresAt: null };
      }
    }

    if (Date.parse(stored.expiresAt) <= this.now().getTime()) {
      await clearSessionQuietly(this.store);
      return { status: 'session_rejected' };
    }

    try {
      const session = await this.api.getSession(stored.sessionToken);
      if (session.account.id !== stored.account.id) {
        await clearSessionQuietly(this.store);
        return { status: 'session_rejected' };
      }

      if (shouldRenewSession(stored, session.expiresAt, this.now().getTime())) {
        let renewed: IssuedCloudSession;
        try {
          renewed = await this.api.renewSession(stored.sessionToken);
        } catch (error) {
          if (error instanceof CloudAuthRequestError && error.kind === 'rejected') {
            await clearSessionQuietly(this.store);
            return { status: 'session_rejected' };
          }
          // A timeout may have happened after the server rotated the secret.
          // Keep the old record for later validation, but don't claim renewed
          // authority or blindly retry the non-idempotent renewal.
          return {
            status: 'cloud_unavailable',
            account: stored.account,
            expiresAt: stored.expiresAt,
          };
        }

        if (renewed.account.id !== stored.account.id) {
          await clearSessionQuietly(this.store);
          return { status: 'session_rejected' };
        }
        try {
          await this.store.save({
            schemaVersion: 1,
            sessionToken: renewed.sessionToken,
            account: renewed.account,
            expiresAt: renewed.expiresAt,
            savedAt: this.now().toISOString(),
          });
        } catch {
          // Server rotation already invalidated the old token. No cross-device
          // atomic commit exists: fail closed and ask for reauthentication.
          await clearSessionQuietly(this.store);
          return {
            status: 'session_rejected',
            message: '无法保存已续期的 Mira Cloud 登录状态，请重新登录。',
          };
        }
        return {
          status: 'signed_in',
          account: renewed.account,
          expiresAt: renewed.expiresAt,
        };
      }

      return {
        status: 'signed_in',
        account: session.account,
        expiresAt: session.expiresAt,
      };
    } catch (error) {
      if (error instanceof CloudAuthRequestError && error.kind === 'rejected') {
        await clearSessionQuietly(this.store);
        return { status: 'session_rejected' };
      }
      return {
        status: 'cloud_unavailable',
        account: stored.account,
        expiresAt: stored.expiresAt,
      };
    }
  }

  beginSignIn(reenroll = false): Promise<void> {
    return this.serializeSession(() => this.beginSignInOnce(reenroll));
  }

  private async beginSignInOnce(reenroll: boolean): Promise<void> {
    try {
      if (reenroll) {
        // Never replace an installation while it still has a saved session.
        const restored = await this.restoreSessionOnce();
        if (restored.status !== 'device_revoked' || await this.store.load()) {
          throw new CloudAuthServiceError('invalid_state', '本机尚未确认需要重新注册，请刷新登录状态。');
        }
        await this.pendingStore.clear();
        await this.installationIdentity.reenroll();
      } else if (await this.installationIdentity.isRevoked() && !(await this.store.load())) {
        throw new CloudAuthServiceError('device_revoked', '本机授权已撤销，请重新注册此设备。');
      }
    } catch (error) {
      if (error instanceof CloudAuthServiceError) throw error;
      throw storageError();
    }

    let verifier: string;
    let state: string;
    try {
      const pair = await createPkcePair(this.randomBytes);
      verifier = pair.verifier;
      state = await createOAuthState(this.randomBytes);
      await this.installationIdentity.getOrCreate();
    } catch {
      throw storageError();
    }

    try {
      await this.pendingStore.save({
        schemaVersion: 1,
        state,
        codeVerifier: verifier,
        createdAt: this.now().toISOString(),
      });
    } catch {
      throw storageError();
    }

    let authorizationUrl: string;
    try {
      authorizationUrl = buildCloudAuthorizationUrl(this.baseUrl, {
        state,
        codeChallenge: codeChallengeForVerifier(verifier),
      });
    } catch {
      await clearPendingQuietly(this.pendingStore);
      throw new CloudAuthServiceError(
        'invalid_state',
        '无法生成 Mira Cloud 登录请求，请重试。',
      );
    }

    // The installation identity is created before the browser opens so a
    // successful callback always has a stable device binding to exchange with.
    try {
      await this.openBrowser(authorizationUrl);
    } catch {
      await clearPendingQuietly(this.pendingStore);
      throw new CloudAuthServiceError(
        'browser',
        '无法打开系统浏览器，请稍后重试。',
      );
    }
  }

  completeSignIn(params: OAuthCallbackParams): Promise<CloudAuthSessionState> {
    if (this.pendingExchange) return this.pendingExchange;

    const operation = this.serializeSession(() => this.completeSignInOnce(params));
    this.pendingExchange = operation;
    const release = () => {
      if (this.pendingExchange === operation) this.pendingExchange = null;
    };
    operation.then(release, release);
    return operation;
  }

  private async completeSignInOnce(
    params: OAuthCallbackParams,
  ): Promise<CloudAuthSessionState> {
    let pending;
    try {
      pending = await this.pendingStore.load();
    } catch {
      throw new CloudAuthServiceError(
        'invalid_state',
        '登录回调校验失败，请重新发起登录。',
      );
    }

    if (!pending) {
      throw new CloudAuthServiceError(
        'invalid_state',
        '登录回调校验失败，请重新发起登录。',
      );
    }

    const callbackState =
      typeof params.state === 'string' && isValidOAuthState(params.state)
        ? params.state
        : null;
    if (!callbackState || callbackState !== pending.state) {
      throw new CloudAuthServiceError(
        'invalid_state',
        '登录回调校验失败，请重新发起登录。',
      );
    }

    if (params.error !== undefined) {
      if (!OAUTH_CALLBACK_ERRORS.has(params.error)) {
        throw new CloudAuthServiceError(
          'invalid_state',
          '登录回调校验失败，请重新发起登录。',
        );
      }
      await clearPendingQuietly(this.pendingStore);
      if (params.error === 'access_denied') {
        throw new CloudAuthServiceError(
          'cancelled',
          '已取消 Mira Cloud 登录。',
        );
      }
      throw new CloudAuthServiceError(
        'rejected',
        'Mira Cloud 登录未完成，请重新尝试。',
      );
    }

    if (
      typeof params.code !== 'string' ||
      !isValidAuthorizationCode(params.code) ||
      !isValidCodeVerifier(pending.codeVerifier)
    ) {
      await clearPendingQuietly(this.pendingStore);
      throw new CloudAuthServiceError(
        'invalid_state',
        '登录回调校验失败，请重新发起登录。',
      );
    }

    await clearPendingQuietly(this.pendingStore);

    let installationId: string;
    try {
      installationId = await this.installationIdentity.getOrCreate();
    } catch {
      throw storageError();
    }

    let session: IssuedCloudSession;
    try {
      session = await this.api.exchangeAuthorizationCode({
        code: params.code,
        codeVerifier: pending.codeVerifier,
        installationId,
      });
    } catch (error) {
      if (error instanceof CloudAuthRequestError &&
          error.kind === 'rejected' && error.code === 'OAUTH_DEVICE_REVOKED') {
        try {
          await this.installationIdentity.markRevoked(installationId);
        } catch {
          throw storageError();
        }
        // A separate previously saved account may still have a valid Session.
        // Preserve it rather than rotating its installation implicitly.
        const restored = await this.restoreSessionOnce();
        if (restored.status === 'device_revoked' ||
            (restored.status === 'session_rejected' && !(await this.store.load()))) {
          return { status: 'device_revoked' };
        }
        throw new CloudAuthServiceError('device_revoked', '本机授权已撤销，请退出原账户后重新注册此设备。');
      }
      throw requestError(error);
    }

    const stored: StoredCloudSession = {
      schemaVersion: 1,
      sessionToken: session.sessionToken,
      account: session.account,
      expiresAt: session.expiresAt,
      savedAt: this.now().toISOString(),
    };
    try {
      await this.store.save(stored);
    } catch {
      throw storageError();
    }

    return {
      status: 'signed_in',
      account: session.account,
      expiresAt: session.expiresAt,
    };
  }

  logout(): Promise<CloudLogoutResult> {
    return this.serializeSession(async () => {
    let stored: StoredCloudSession | null;
    try {
      stored = await this.store.load();
    } catch {
      return {
        remote: 'failed',
        cleared: false,
        message: '无法读取设备安全存储，退出登录未完成。',
      };
    }

    if (!stored) {
      return {
        remote: 'already_signed_out',
        cleared: true,
        message: null,
      };
    }

    try {
      await this.api.logout(stored.sessionToken);
      const cleared = await clearSessionQuietly(this.store);
      return cleared
        ? { remote: 'revoked', cleared: true, message: null }
        : {
            remote: 'revoked',
            cleared: false,
            message: 'Mira Cloud 已注销，但无法清除本机安全存储，请重试。',
          };
    } catch (error) {
      if (error instanceof CloudAuthRequestError && error.kind === 'rejected') {
        const cleared = await clearSessionQuietly(this.store);
        return cleared
          ? { remote: 'already_revoked', cleared: true, message: null }
          : {
              remote: 'already_revoked',
              cleared: false,
              message: '登录已失效，但无法清除本机安全存储，请重试。',
            };
      }

      return {
        remote: 'failed',
        cleared: false,
        message:
          '无法连接 Mira Cloud，退出登录未完成；本机保存的登录状态仍然保留。',
      };
    }
    });
  }

  listDevices(): Promise<CloudDeviceListResult> {
    return this.serializeSession(() => this.listDevicesOnce());
  }

  private async listDevicesOnce(): Promise<CloudDeviceListResult> {
    let stored: StoredCloudSession | null;
    try {
      stored = await this.store.load();
    } catch {
      return {
        status: 'unavailable',
        reason: 'storage',
        message: deviceListFailureMessage('storage'),
      };
    }
    if (!stored) return { status: 'signed_out' };

    try {
      // The Session owns current-device identity; names and list ordering do not.
      const session = await this.api.getSession(stored.sessionToken);
      if (session.account.id !== stored.account.id) {
        throw new CloudAuthRequestError('rejected', 'Mira Cloud session account changed');
      }
      let currentDeviceId = session.deviceId;
      if (session.deviceId && this.api.registerDevice) {
        // Metadata is optional enrichment, never a gate for the active-device
        // list. Only a real 401 invalidates Cloud Session authority.
        try {
          const installationId = await this.installationIdentity.getOrCreate();
          const registered = await this.api.registerDevice(
            stored.sessionToken,
            installationId,
            getCloudDeviceMetadata(),
          );
          if (registered.id !== session.deviceId) {
            throw new CloudAuthRequestError('invalid_response', 'Mira Cloud device identity mismatch');
          }
        } catch (error) {
          if (error instanceof CloudAuthRequestError && error.kind === 'rejected') {
            throw error;
          }
          // Failed registration does not prove which installation owns the
          // Session. Hide the "this device" marker, but retain the verified
          // Session and independently query server-authoritative devices.
          currentDeviceId = null;
        }
      }
      const devices = await this.api.listDevices(stored.sessionToken);
      return {
        status: 'listed',
        devices,
        ...(currentDeviceId === undefined ? {} : { currentDeviceId }),
      };
    } catch (error) {
      if (error instanceof CloudAuthRequestError && error.kind === 'rejected') {
        await clearSessionQuietly(this.store);
        return {
          status: 'rejected',
          message: 'Mira Cloud 登录已失效，请重新登录。',
        };
      }
      const reason = deviceFailureReason(error);
      return {
        status: 'unavailable',
        reason,
        message: deviceListFailureMessage(reason),
      };
    }
  }

  async revokeDevice(deviceId: string): Promise<CloudDeviceRevokeResult> {
    const remote = await this.serializeSession(() =>
      this.revokeDeviceOnce(deviceId),
    );
    if (remote.status !== 'revoked') return remote;

    let session: CloudAuthSessionState;
    try {
      // A revoke can invalidate this installation's session. Validate against
      // the server after the confirmed DELETE instead of joining a restore
      // that may have started before the revoke.
      session = await this.serializeSession(() => this.restoreSessionOnce());
    } catch {
      session = {
        status: 'cloud_unavailable',
        account: remote.account,
        expiresAt: remote.expiresAt,
      };
    }
    return { status: 'revoked', device: remote.device, session };
  }

  private async revokeDeviceOnce(
    deviceId: string,
  ): Promise<DeviceRevokeRemoteResult> {
    let stored: StoredCloudSession | null;
    try {
      stored = await this.store.load();
    } catch {
      return {
        status: 'failed',
        reason: 'storage',
        message: deviceRevokeFailureMessage('storage'),
      };
    }
    if (!stored) return { status: 'signed_out' };

    try {
      const device = await this.api.revokeDevice(stored.sessionToken, deviceId);
      return {
        status: 'revoked',
        device,
        account: stored.account,
        expiresAt: stored.expiresAt,
      };
    } catch (error) {
      if (error instanceof CloudAuthRequestError && error.kind === 'rejected') {
        await clearSessionQuietly(this.store);
        return {
          status: 'rejected',
          message: 'Mira Cloud 登录已失效，设备撤销未执行，请重新登录。',
        };
      }
      if (error instanceof CloudAuthRequestError && error.kind === 'not_found') {
        return {
          status: 'failed',
          reason: 'not_found',
          message: deviceRevokeFailureMessage('not_found'),
        };
      }
      const reason = deviceFailureReason(error);
      return {
        status: 'failed',
        reason,
        message: deviceRevokeFailureMessage(reason),
      };
    }
  }

  cancelPendingSignIn(): Promise<void> {
    return this.serializeSession(async () => {
      try {
        await this.pendingStore.clear();
      } catch {
        throw storageError();
      }
    });
  }
}

export const cloudAuthService = new MiraCloudAuthService();
