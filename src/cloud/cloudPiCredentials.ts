import {
  AccountServiceCatalogCache,
  requestAccountServiceCredential,
  type AccountServiceEntry,
  type IssuedAccountServiceCredential,
  type RequestAccountServiceCredentialOptions,
} from '../mcp/accountServiceRegistry';
import { McpProtocolError } from '../mcp/mcpProtocolClient';
import { useCloudAccountStore } from './cloudAccountStore';
import { resolveCloudAuthBaseUrl } from './cloudAuthConfig';
import {
  cloudSessionStore,
  type StoredCloudSession,
} from './cloudSessionStore';
import { mobileAgentKey, matchesMobileAgentBinding, resolveMobileAdapter } from './mobileAgentAdapter';

type InvalidationListener = (accountId: string, key: string) => void | Promise<void>;
const invalidationListeners = new Set<InvalidationListener>();

export function subscribeCloudAgentInvalidation(listener: InvalidationListener): () => void {
  invalidationListeners.add(listener);
  return () => { invalidationListeners.delete(listener); };
}

async function invalidateBinding(accountId: string, entry: AccountServiceEntry): Promise<never> {
  const key = mobileAgentKey(entry);
  // Finish clearing the choice before reporting revocation. A failed subscriber
  // must not turn a definitive denial into a retryable credential error.
  await Promise.allSettled(Array.from(invalidationListeners, async listener => listener(accountId, key)));
  throw new CloudPiCredentialError('CLOUD_PI_AUTHORIZATION_REVOKED', revokedMessage);
}

export type CloudPiCredentialErrorCode =
  | 'CLOUD_PI_SIGNED_OUT'
  | 'CLOUD_PI_NOT_BOUND'
  | 'CLOUD_PI_CATALOG_UNAVAILABLE'
  | 'CLOUD_PI_AUTHORIZATION_REVOKED'
  | 'CLOUD_PI_CREDENTIAL_INVALID';

const CLOUD_PI_ACCESS_ERROR_CODES: ReadonlySet<string> = new Set([
  'CLOUD_PI_SIGNED_OUT',
  'CLOUD_PI_NOT_BOUND',
  'CLOUD_PI_CATALOG_UNAVAILABLE',
  'CLOUD_PI_AUTHORIZATION_REVOKED',
  'CLOUD_PI_CREDENTIAL_INVALID',
]);

export class CloudPiCredentialError extends Error {
  constructor(
    readonly code: CloudPiCredentialErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'CloudPiCredentialError';
  }
}

/** An access problem while listing cloud sessions. */
export const isCloudPiAccessError = (error: unknown): boolean => {
  const code =
    error instanceof CloudPiCredentialError
      ? error.code
      : error && typeof error === 'object' && 'code' in error &&
          typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : null;
  if (code !== null && CLOUD_PI_ACCESS_ERROR_CODES.has(code)) return true;
  const status =
    error && typeof error === 'object' && 'status' in error
      ? (error as { status?: unknown }).status
      : undefined;
  return status === 401 || status === 403;
};

export type CloudPiAgentsState =
  | { status: 'signed_out'; message: string }
  | { status: 'empty' }
  | { status: 'incompatible'; message: string }
  | {
      status: 'ready';
      accountId: string;
      agents: AccountServiceEntry[];
    }
  | { status: 'unavailable'; message: string; retryable: boolean };

export interface CloudPiIssuedCredential {
  token: string;
  expiresAt: string;
  accountId: string;
  resource: string;
  entry: AccountServiceEntry;
}

export interface CloudPiCredentialBrokerOptions {
  loadSession?: () => Promise<StoredCloudSession | null>;
  currentCloud?: () => {
    status: string;
    accountId: string | null;
    deviceId?: string | null;
  };
  catalog?: AccountServiceCatalogCache;
  authBaseUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  credentialRequester?: typeof requestAccountServiceCredential;
}

interface SessionAuthority {
  session: StoredCloudSession;
  accountId: string;
  deviceId: string | null;
}

const signedOutMessage = '请先登录 Mira ID，再访问云端应用。';
const catalogUnavailableMessage = '暂时无法读取云端应用，请检查网络后重试。';
const revokedMessage = '此云端应用的授权或服务已变更，请重新选择。';
const incompatibleMessage = '当前版本不支持这些云端应用的接入协议。';

export const isCloudPiConversationEntry = (entry: AccountServiceEntry): boolean =>
  resolveMobileAdapter(entry) !== null;

const errorStatus = (error: unknown): number | undefined =>
  error instanceof McpProtocolError ? error.status : undefined;

const rejectCatalogError = (error: unknown): never => {
  if (error instanceof McpProtocolError) {
    if (error.code === 'CLOUD_AGENT_CATALOG_INCOMPATIBLE') {
      throw new CloudPiCredentialError('CLOUD_PI_NOT_BOUND', incompatibleMessage);
    }
    if (
      (error.kind === 'unauthorized' && error.code !== 'SERVICE_CATALOG_SUPERSEDED') ||
      error.status === 401 ||
      error.status === 403
    ) {
      throw new CloudPiCredentialError('CLOUD_PI_SIGNED_OUT', signedOutMessage);
    }
    throw new CloudPiCredentialError(
      'CLOUD_PI_CATALOG_UNAVAILABLE',
      catalogUnavailableMessage,
      error.kind === 'network' || error.kind === 'unavailable',
    );
  }
  throw new CloudPiCredentialError(
    'CLOUD_PI_CATALOG_UNAVAILABLE',
    catalogUnavailableMessage,
    true,
  );
};

/**
 * Owns Mira ID account/session validation, cloud-agent directory lookup and one
 * fresh ticket per call, scoped to the selected account and service.
 */
export class CloudPiCredentialBroker {
  private readonly loadSession: () => Promise<StoredCloudSession | null>;
  private readonly currentCloud: NonNullable<
    CloudPiCredentialBrokerOptions['currentCloud']
  >;
  private readonly catalog: AccountServiceCatalogCache;
  private readonly authBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly credentialRequester: typeof requestAccountServiceCredential;

  constructor(options: CloudPiCredentialBrokerOptions = {}) {
    this.loadSession = options.loadSession ?? (() => cloudSessionStore.load());
    this.currentCloud =
      options.currentCloud ??
      (() => {
        const cloud = useCloudAccountStore.getState();
        return {
          status: cloud.status,
          accountId: cloud.account?.id ?? null,
          deviceId: cloud.currentDeviceId,
        };
      });
    this.authBaseUrl = options.authBaseUrl ?? resolveCloudAuthBaseUrl();
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());
    this.timeoutMs = options.timeoutMs ?? 12_000;
    this.catalog =
      options.catalog ??
      new AccountServiceCatalogCache({
        baseUrl: this.authBaseUrl,
        fetchImpl: this.fetchImpl,
        now: this.now,
        timeoutMs: this.timeoutMs,
        catalogKind: 'cloud-agents',
      });
    this.credentialRequester =
      options.credentialRequester ?? requestAccountServiceCredential;
  }

  invalidateCatalog(): void {
    this.catalog.invalidate();
  }

  private assertCurrent(authority: SessionAuthority): void {
    const cloud = this.currentCloud();
    if (cloud.status !== 'signed_in' || cloud.accountId !== authority.accountId ||
        (authority.deviceId && cloud.deviceId !== authority.deviceId) ||
        !(Date.parse(authority.session.expiresAt) > this.now())) {
      throw new CloudPiCredentialError('CLOUD_PI_SIGNED_OUT', signedOutMessage);
    }
  }

  private async sessionAuthority(expectedAccountId?: string): Promise<SessionAuthority> {
    const cloud = this.currentCloud();
    if (cloud.status === 'loading' || cloud.status === 'authorizing') {
      throw new CloudPiCredentialError(
        'CLOUD_PI_CATALOG_UNAVAILABLE',
        '正在读取 Mira Cloud 登录状态，请稍后重试。',
        true,
      );
    }
    if (cloud.status !== 'signed_in' || !cloud.accountId ||
        (expectedAccountId !== undefined && cloud.accountId !== expectedAccountId)) {
      throw new CloudPiCredentialError('CLOUD_PI_SIGNED_OUT', signedOutMessage);
    }
    let session: StoredCloudSession | null;
    try {
      session = await this.loadSession();
    } catch {
      throw new CloudPiCredentialError(
        'CLOUD_PI_SIGNED_OUT',
        '无法读取 Mira Cloud 登录状态，请重新登录。',
      );
    }
    if (
      !session ||
      session.account.id !== cloud.accountId ||
      !session.sessionToken ||
      !(Date.parse(session.expiresAt) > this.now())
    ) {
      throw new CloudPiCredentialError('CLOUD_PI_SIGNED_OUT', signedOutMessage);
    }
    const authority = { session, accountId: cloud.accountId, deviceId: cloud.deviceId ?? null };
    this.assertCurrent(authority);
    return authority;
  }

  private async entriesFor(
    authority: SessionAuthority,
    force: boolean,
  ): Promise<readonly AccountServiceEntry[]> {
    this.assertCurrent(authority);
    let entries: readonly AccountServiceEntry[];
    try {
      entries = await this.catalog.load({
        accountId: authority.accountId,
        sessionToken: authority.session.sessionToken,
        ...(force ? { force: true } : {}),
      });
    } catch (error) {
      return rejectCatalogError(error);
    }
    this.assertCurrent(authority);
    return entries;
  }

  private credentialOptions(
    signal?: AbortSignal,
  ): RequestAccountServiceCredentialOptions {
    return {
      baseUrl: this.authBaseUrl,
      fetchImpl: this.fetchImpl,
      now: this.now,
      timeoutMs: this.timeoutMs,
      ...(signal ? { signal } : {}),
    };
  }

  /** Directory lookup never requests a service credential. */
  async resolveAgents(force = false): Promise<CloudPiAgentsState> {
    try {
      const authority = await this.sessionAuthority();
      const entries = await this.entriesFor(authority, force);
      if (!entries.length) return { status: 'empty' };
      const agents = entries.filter(isCloudPiConversationEntry);
      if (!agents.length) return { status: 'incompatible', message: incompatibleMessage };
      return { status: 'ready', accountId: authority.accountId, agents };
    } catch (error) {
      if (error instanceof CloudPiCredentialError) {
        if (error.code === 'CLOUD_PI_NOT_BOUND') {
          return { status: 'incompatible', message: incompatibleMessage };
        }
        if (error.code === 'CLOUD_PI_SIGNED_OUT') {
          return { status: 'signed_out', message: error.message };
        }
        return {
          status: 'unavailable',
          message: error.message,
          retryable: error.retryable,
        };
      }
      return {
        status: 'unavailable',
        message: catalogUnavailableMessage,
        retryable: true,
      };
    }
  }

  private async boundEntry(
    authority: SessionAuthority,
    expected: AccountServiceEntry,
    force = false,
  ): Promise<AccountServiceEntry> {
    let entries: readonly AccountServiceEntry[];
    try {
      entries = await this.entriesFor(authority, force);
    } catch (error) {
      if (error instanceof CloudPiCredentialError && error.code === 'CLOUD_PI_NOT_BOUND') {
        return invalidateBinding(authority.accountId, expected);
      }
      throw error;
    }
    const current = entries.find(entry => matchesMobileAgentBinding(expected, entry));
    if (!current) return invalidateBinding(authority.accountId, expected);
    return current;
  }

  private async issue(
    authority: SessionAuthority,
    entry: AccountServiceEntry,
    signal?: AbortSignal,
  ): Promise<CloudPiIssuedCredential> {
    this.assertCurrent(authority);
    if (signal?.aborted) {
      throw new CloudPiCredentialError('CLOUD_PI_CATALOG_UNAVAILABLE', '操作已取消。');
    }
    let credential: IssuedAccountServiceCredential;
    try {
      credential = await this.credentialRequester(
        authority.session.sessionToken,
        {
          accountId: authority.accountId,
          appId: entry.definition.appId,
          serviceId: entry.definition.serviceId,
          resource: entry.definition.resource,
          expectedRevision: entry.revision,
        },
        this.credentialOptions(signal),
      );
    } catch (error) {
      this.assertCurrent(authority);
      const status = errorStatus(error);
      if (status === 401 || status === 403) {
        // A failed Cloud Session does not revoke the account's service choice.
        this.catalog.invalidate();
        throw new CloudPiCredentialError('CLOUD_PI_SIGNED_OUT', signedOutMessage);
      }
      if (status === 404) {
        this.catalog.invalidate();
        return invalidateBinding(authority.accountId, entry);
      }
      if (status === 409 || (error instanceof McpProtocolError &&
          (error.code === 'APPLICATION_SERVICE_CHANGED' ||
            error.code === 'APPLICATION_SERVICE_DECLARATION_CHANGED'))) {
        // Refresh only metadata. A user action must initiate a new request.
        await this.boundEntry(authority, entry, true);
        throw new CloudPiCredentialError(
          'CLOUD_PI_CATALOG_UNAVAILABLE', '云端应用信息已更新，请确认后重试。', true,
        );
      }
      if (error instanceof McpProtocolError) {
        throw new CloudPiCredentialError(
          'CLOUD_PI_CATALOG_UNAVAILABLE',
          '暂时无法获取云端应用凭证，请稍后重试。',
          error.kind === 'network' || error.kind === 'unavailable',
        );
      }
      throw new CloudPiCredentialError(
        'CLOUD_PI_CREDENTIAL_INVALID',
        '云端应用凭证无效，请稍后重试。',
      );
    }

    const latest = await this.sessionAuthority(authority.accountId);
    this.assertCurrent(authority);
    // A concurrent revocation or directory refresh can supersede this ticket.
    const observed = this.catalog.peek({
      accountId: authority.accountId,
      sessionToken: authority.session.sessionToken,
    });
    if (
      signal?.aborted ||
      !observed?.some(current => current.revision === entry.revision &&
        current.manifestRevision === entry.manifestRevision && matchesMobileAgentBinding(entry, current)) ||
      latest.session.sessionToken !== authority.session.sessionToken ||
      credential.token.length === 0 ||
      credential.appId !== entry.definition.appId ||
      credential.serviceId !== entry.definition.serviceId ||
      credential.revision !== entry.revision ||
      credential.resource !== entry.definition.resource ||
      credential.claims.accountId !== authority.accountId ||
      (authority.deviceId !== null &&
        credential.claims.deviceId !== authority.deviceId) ||
      (latest.deviceId !== null && credential.claims.deviceId !== latest.deviceId) ||
      credential.claims.scopes.length !== entry.definition.scopes.length ||
      !entry.definition.scopes.every((scope) =>
        credential.claims.scopes.includes(scope),
      ) ||
      !(Date.parse(credential.expiresAt) > this.now())
    ) {
      throw new CloudPiCredentialError(
        'CLOUD_PI_CREDENTIAL_INVALID',
        '云端应用凭证与当前账号或设备不匹配，请稍后重试。',
      );
    }

    return {
      token: credential.token,
      expiresAt: credential.expiresAt,
      accountId: authority.accountId,
      resource: credential.resource,
      entry,
    };
  }

  async acquireForBinding(
    accountId: string,
    entry: AccountServiceEntry,
    signal?: AbortSignal,
  ): Promise<CloudPiIssuedCredential> {
    if (!isCloudPiConversationEntry(entry)) {
      throw new CloudPiCredentialError('CLOUD_PI_NOT_BOUND', incompatibleMessage);
    }
    const authority = await this.sessionAuthority(accountId);
    const current = await this.boundEntry(authority, entry);
    return this.issue(authority, current, signal);
  }
}

export const cloudPiCredentialBroker = new CloudPiCredentialBroker();
