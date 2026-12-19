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

/**
 * Mira Cloud Pi conversation + memory service (AGT-117 / MOB-128).
 *
 * The service is declared by cloud-pi as a non-MCP HTTP service:
 * `serviceId=conversation`, `resource=<origin>/v1`, `scope=conversation`.
 * Credentials are short-lived Mira ID instance tickets, never the Cloud
 * Session. Every new run must acquire a fresh ticket, so this module deliberately
 * keeps no credential cache.
 */
export const CLOUD_PI_PUBLIC_ORIGIN = 'https://pi.6260381.xyz';
export const CLOUD_PI_BASE_URL = `${CLOUD_PI_PUBLIC_ORIGIN}/v1`;
/**
 * Registered application id from cloud-pi's public manifest
 * (`/.well-known/mira-application`). This is NOT the OAuth client id
 * (`cloud-pi-6260381`): Mira ID catalogs grant the manifest appId.
 */
export const CLOUD_PI_APP_ID = 'app-cloud-pi-6260381';
export const CLOUD_PI_SERVICE_ID = 'conversation';
export const CLOUD_PI_SCOPE = 'conversation';
export const CLOUD_PI_RESOURCE = `${CLOUD_PI_PUBLIC_ORIGIN}/v1`;
export const CLOUD_PI_ENDPOINT = `${CLOUD_PI_PUBLIC_ORIGIN}/v1/conversations`;
/** Mira ID application authorization page opened from the Mira Cloud account screen. */
export const CLOUD_PI_BINDING_URL = `${CLOUD_PI_PUBLIC_ORIGIN}/oauth/start`;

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

/** An access problem the drawer/list should treat as "no Pi sessions". */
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

export type CloudPiBindingState =
  | { status: 'signed_out'; message: string }
  | { status: 'not_bound'; message: string }
  | {
      status: 'bound';
      entry: AccountServiceEntry;
      accountId: string;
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

const signedOutMessage = '请先登录 Mira Cloud 账号后再使用烤派。';
const notBoundMessage =
  '当前 Mira ID 账号尚未授权烤派，请在 Mira Cloud 中完成授权。';
const catalogUnavailableMessage =
  '暂时无法确认烤派授权状态，请检查网络或稍后重试。';
const revokedMessage = '烤派授权已失效，请重新完成授权。';

const isConversationEntry = (entry: AccountServiceEntry): boolean => {
  const definition = entry.definition;
  return (
    definition.appId === CLOUD_PI_APP_ID &&
    definition.serviceId === CLOUD_PI_SERVICE_ID &&
    definition.type !== 'mcp' &&
    (definition.protocol.name === 'http' ||
      definition.protocol.name === 'agent') &&
    definition.resource === CLOUD_PI_RESOURCE &&
    definition.protocol.endpoint === CLOUD_PI_ENDPOINT &&
    definition.scopes.includes(CLOUD_PI_SCOPE) &&
    (definition.targets === undefined ||
      definition.targets.includes('mobile'))
  );
};

const errorStatus = (error: unknown): number | undefined =>
  error instanceof McpProtocolError ? error.status : undefined;

const rejectCatalogError = (error: unknown): never => {
  if (error instanceof McpProtocolError) {
    if (
      error.kind === 'unauthorized' ||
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
 * Owns Mira ID account/session validation, the declared conversation service
 * lookup and one fresh instance ticket per call. The runtime and the binding UI
 * share this boundary instead of each reading the directory or ticket routes.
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
      });
    this.credentialRequester =
      options.credentialRequester ?? requestAccountServiceCredential;
  }

  invalidateCatalog(): void {
    this.catalog.invalidate();
  }

  private async sessionAuthority(): Promise<SessionAuthority> {
    const cloud = this.currentCloud();
    if (cloud.status === 'loading' || cloud.status === 'authorizing') {
      throw new CloudPiCredentialError(
        'CLOUD_PI_CATALOG_UNAVAILABLE',
        '正在读取 Mira Cloud 登录状态，请稍后重试。',
        true,
      );
    }
    if (cloud.status !== 'signed_in' || !cloud.accountId) {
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
    return {
      session,
      accountId: cloud.accountId,
      deviceId: cloud.deviceId ?? null,
    };
  }

  private async entryFor(
    authority: SessionAuthority,
    force: boolean,
  ): Promise<AccountServiceEntry> {
    let entries: readonly AccountServiceEntry[];
    try {
      entries = await this.catalog.load({
        accountId: authority.accountId,
        sessionToken: authority.session.sessionToken,
        ...(force ? { force: true } : {}),
      });
    } catch (error) {
      throw rejectCatalogError(error);
    }
    const entry = entries.find(isConversationEntry);
    if (!entry) {
      throw new CloudPiCredentialError(
        'CLOUD_PI_NOT_BOUND',
        notBoundMessage,
      );
    }
    return entry;
  }

  private credentialOptions(
    options: Pick<RequestAccountServiceCredentialOptions, 'signal'> = {},
  ): RequestAccountServiceCredentialOptions {
    return {
      baseUrl: this.authBaseUrl,
      fetchImpl: this.fetchImpl,
      now: this.now,
      timeoutMs: this.timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
    };
  }

  /** UI-facing state. Catalog failures stay explicit instead of pretending success. */
  async resolveBinding(force = false): Promise<CloudPiBindingState> {
    try {
      const authority = await this.sessionAuthority();
      const entry = await this.entryFor(authority, force);
      return { status: 'bound', entry, accountId: authority.accountId };
    } catch (error) {
      if (error instanceof CloudPiCredentialError) {
        if (error.code === 'CLOUD_PI_SIGNED_OUT') {
          return { status: 'signed_out', message: error.message };
        }
        if (error.code === 'CLOUD_PI_NOT_BOUND') {
          return { status: 'not_bound', message: error.message };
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

  /**
   * Returns a ticket issued for this exact catalog revision. The caller must
   * discard it after the run; a cached ticket is never reused across runs.
   */
  async acquire(signal?: AbortSignal): Promise<CloudPiIssuedCredential> {
    const authority = await this.sessionAuthority();
    let entry: AccountServiceEntry;
    try {
      entry = await this.entryFor(authority, false);
    } catch (error) {
      if (
        error instanceof CloudPiCredentialError &&
        error.code === 'CLOUD_PI_NOT_BOUND'
      ) {
        // The directory may have changed after the 5-minute catalog window.
        entry = await this.entryFor(authority, true);
      } else {
        throw error;
      }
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
        this.credentialOptions({ ...(signal ? { signal } : {}) }),
      );
    } catch (error) {
      const status = errorStatus(error);
      if (status === 401 || status === 403 || status === 404) {
        this.catalog.invalidate();
        throw new CloudPiCredentialError(
          'CLOUD_PI_AUTHORIZATION_REVOKED',
          revokedMessage,
        );
      }
      if (
        status === 409 ||
        (error instanceof McpProtocolError &&
          error.code === 'APPLICATION_SERVICE_CHANGED')
      ) {
        // The cached revision is stale; the next retry must reload metadata.
        this.catalog.invalidate();
      }
      if (error instanceof McpProtocolError) {
        throw new CloudPiCredentialError(
          'CLOUD_PI_CATALOG_UNAVAILABLE',
          '暂时无法获取烤派授权凭证，请稍后重试。',
          error.kind === 'network' || error.kind === 'unavailable',
        );
      }
      throw new CloudPiCredentialError(
        'CLOUD_PI_CREDENTIAL_INVALID',
        '烤派授权凭证无效，请重新授权。',
      );
    }

    const currentDevice = this.currentCloud().deviceId;
    if (
      credential.token.length === 0 ||
      credential.appId !== entry.definition.appId ||
      credential.serviceId !== entry.definition.serviceId ||
      credential.revision !== entry.revision ||
      credential.resource !== entry.definition.resource ||
      credential.claims.accountId !== authority.accountId ||
      (authority.deviceId !== null &&
        credential.claims.deviceId !== authority.deviceId) ||
      (currentDevice !== undefined &&
        currentDevice !== null &&
        credential.claims.deviceId !== currentDevice) ||
      !credential.claims.scopes.includes(CLOUD_PI_SCOPE) ||
      !(Date.parse(credential.expiresAt) > this.now())
    ) {
      throw new CloudPiCredentialError(
        'CLOUD_PI_CREDENTIAL_INVALID',
        '烤派授权凭证与当前账号或设备不匹配，请重新授权。',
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
}

export const cloudPiCredentialBroker = new CloudPiCredentialBroker();
