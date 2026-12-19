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
 * Mira Cloud Pi conversation + memory service (AGT-117 / MOB-128 / MOB-130).
 *
 * Cloud agents are discovered from the Mira ID cloud-agent directory
 * (`GET /v1/cloud-agents`). Any signed-in account sees every cloud-pi server
 * that has joined Cloud Auth, with no separate application authorization step.
 * Credentials remain short-lived Mira ID instance tickets, never the Cloud
 * Session. Every new run must acquire a fresh ticket.
 */
export const CLOUD_PI_PUBLIC_ORIGIN = 'https://pi.6260381.xyz';
export const CLOUD_PI_BASE_URL = `${CLOUD_PI_PUBLIC_ORIGIN}/v1`;
export const CLOUD_PI_APP_ID = 'app-cloud-pi-6260381';
export const CLOUD_PI_SERVICE_ID = 'conversation';
export const CLOUD_PI_SCOPE = 'conversation';
export const CLOUD_PI_RESOURCE = `${CLOUD_PI_PUBLIC_ORIGIN}/v1`;
export const CLOUD_PI_ENDPOINT = `${CLOUD_PI_PUBLIC_ORIGIN}/v1/conversations`;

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

export type CloudPiAgentsState =
  | { status: 'signed_out'; message: string }
  | { status: 'empty' }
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

const signedOutMessage = '请先登录 Mira Cloud 账号后再使用烤派。';
const noAgentsMessage = '当前 Mira ID 账号下没有已接入的烤派。';
const catalogUnavailableMessage =
  '暂时无法确认烤派接入状态，请检查网络或稍后重试。';
const revokedMessage = '烤派服务凭据已失效，请稍后重试。';

/**
 * A cloud agent is any non-MCP declaration of the conversation service that
 * targets mobile. The directory returns one entry per connected cloud-pi
 * server; no appId / origin is hardcoded here.
 */
export const isCloudPiConversationEntry = (
  entry: AccountServiceEntry,
): boolean => {
  const definition = entry.definition;
  return (
    definition.serviceId === CLOUD_PI_SERVICE_ID &&
    definition.type !== 'mcp' &&
    (definition.protocol.name === 'http' ||
      definition.protocol.name === 'agent') &&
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
 * Owns Mira ID account/session validation, cloud-agent directory lookup and one
 * fresh instance ticket per call. Multiple cloud-pi servers are supported by
 * addressing the exact `appId` discovered from Mira ID.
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

  private async entriesFor(
    authority: SessionAuthority,
    force: boolean,
  ): Promise<AccountServiceEntry[]> {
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
    return entries.filter(isCloudPiConversationEntry);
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

  /** UI-facing cloud-agent list. Empty when no cloud-pi server has joined. */
  async resolveAgents(force = false): Promise<CloudPiAgentsState> {
    try {
      const authority = await this.sessionAuthority();
      const agents = await this.entriesFor(authority, force);
      if (agents.length === 0) return { status: 'empty' };
      return { status: 'ready', accountId: authority.accountId, agents };
    } catch (error) {
      if (error instanceof CloudPiCredentialError) {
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

  private async entryForAgent(
    authority: SessionAuthority,
    appId: string,
  ): Promise<AccountServiceEntry> {
    let agents = await this.entriesFor(authority, false);
    let entry = agents.find((agent) => agent.definition.appId === appId);
    if (!entry) {
      agents = await this.entriesFor(authority, true);
      entry = agents.find((agent) => agent.definition.appId === appId);
    }
    if (!entry) {
      throw new CloudPiCredentialError('CLOUD_PI_NOT_BOUND', noAgentsMessage);
    }
    return entry;
  }

  private async issue(
    authority: SessionAuthority,
    entry: AccountServiceEntry,
    signal?: AbortSignal,
  ): Promise<CloudPiIssuedCredential> {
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
          '暂时无法获取烤派凭证，请稍后重试。',
          error.kind === 'network' || error.kind === 'unavailable',
        );
      }
      throw new CloudPiCredentialError(
        'CLOUD_PI_CREDENTIAL_INVALID',
        '烤派凭证无效，请稍后重试。',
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
      !entry.definition.scopes.every((scope) =>
        credential.claims.scopes.includes(scope),
      ) ||
      !(Date.parse(credential.expiresAt) > this.now())
    ) {
      throw new CloudPiCredentialError(
        'CLOUD_PI_CREDENTIAL_INVALID',
        '烤派凭证与当前账号或设备不匹配，请稍后重试。',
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

  /** Issues a fresh ticket for one specific discovered cloud-pi server. */
  async acquireForAgent(
    appId: string,
    signal?: AbortSignal,
  ): Promise<CloudPiIssuedCredential> {
    const authority = await this.sessionAuthority();
    const entry = await this.entryForAgent(authority, appId);
    return this.issue(authority, entry, signal);
  }

  /** Compatibility for the single default runtime/tests: first cloud agent. */
  async acquire(signal?: AbortSignal): Promise<CloudPiIssuedCredential> {
    const authority = await this.sessionAuthority();
    let agents = await this.entriesFor(authority, false);
    if (agents.length === 0) agents = await this.entriesFor(authority, true);
    const entry = agents[0];
    if (!entry) {
      throw new CloudPiCredentialError('CLOUD_PI_NOT_BOUND', noAgentsMessage);
    }
    return this.issue(authority, entry, signal);
  }
}

export const cloudPiCredentialBroker = new CloudPiCredentialBroker();
