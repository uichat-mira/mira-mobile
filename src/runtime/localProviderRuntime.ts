import type { ChatMessage, Session } from '../types';
import { LocalRetryError } from '../local/localAttachmentStore';
import { matchesTarget } from '../local/localRequestOrigin';
import { OpenAiStandardClient } from '../provider/openAiStandardClient';
import {
  ProviderConfigStore,
  type LocalProviderConfig,
} from '../provider/providerConfigStore';
import {
  providerCredentialStore,
  type ProviderCredentialStore,
} from '../security/providerCredentialStore';
import {
  LocalProviderSessionRollbackIncompleteError,
  LocalProviderSessionSetChangedError,
  LocalSessionRepository,
} from '../local/localSessionRepository';
import {
  loadPersonalizationSettings,
  type PersonalizationSettings,
} from '../settings/personalizationSettings';
import { loadGeneralSettings } from '../settings/generalSettings';
import type { ConversationRuntime, ConversationSendOptions, RuntimeEvent } from './conversationRuntime';
import { getLocalMemoryService, type LocalMemoryService } from '../memory';
import { assembleLocalRequestContext } from './localRequestContext';
import {
  createLocalProviderExecutor,
  LocalProviderExecutionController,
} from './localProviderExecution';
import {
  LocalAgentExecutionStrengthUnavailableError,
  LocalAgentRunController,
  type LocalAgentToolGatewaySource,
} from './localAgentRunController';
import { createMessageId, executeLocalConversationTurn } from './localConversationExecution';
import type { ToolApprovalDecision } from '../tools/toolGatewayClient';
import {
  stageLocalSessionReferenceRemoval,
  type StagedLocalSessionReferenceRemoval,
} from '../session/localSessionReferenceCleanup';
import {
  buildLocalProviderModelOptions,
  LocalProviderModelSelectionError,
  type LocalProviderModelOption,
} from './localProviderModelSelection';
import {
  DEFAULT_AGENT_EXECUTION_STRENGTH,
  resolveAgentExecutionStrength,
  type AgentExecutionStrengthId,
} from '../settings/agentExecutionStrength';

export interface LocalProviderDeletionImpact {
  providerId: string;
  sessionCount: number;
}

export interface LocalProviderDeletionResult extends LocalProviderDeletionImpact {
  deletedSessionIds: string[];
}

export class LocalProviderDeletionScopeChangedError extends Error {
  readonly code = 'LOCAL_PROVIDER_DELETION_SCOPE_CHANGED';

  constructor(readonly actualSessionCount: number) {
    super('关联本地对话数量已变化，请重新确认删除范围。');
    this.name = 'LocalProviderDeletionScopeChangedError';
  }
}

export class LocalProviderDeletionRollbackIncompleteError extends Error {
  readonly code = 'LOCAL_PROVIDER_DELETION_ROLLBACK_INCOMPLETE';

  constructor(
    readonly originalError: unknown,
    readonly reason: 'canonical-sessions' | 'rollback' = 'rollback',
  ) {
    super(
      reason === 'canonical-sessions'
        ? '本地对话存储未能完整恢复；关联会话引用已保持清理状态。'
        : '删除 Local Provider 失败，且本地回滚未完整完成；请重新打开设置检查当前状态。',
    );
    this.name = 'LocalProviderDeletionRollbackIncompleteError';
  }
}

export class LocalProviderConfigReviewRequiredError extends Error {
  readonly code = 'LOCAL_PROVIDER_CONFIG_REVIEW_REQUIRED';

  constructor() {
    super(
      '此 Local Provider 来自旧版非标准兼容配置，请先在设置中修正 Base URL 和协议后保存。',
    );
    this.name = 'LocalProviderConfigReviewRequiredError';
  }
}

export class LocalProviderSendUnavailableError extends Error {
  readonly code = 'LOCAL_PROVIDER_SEND_UNAVAILABLE';

  constructor(
    readonly reason: 'provider-deleting' | 'provider-missing',
  ) {
    super(
      reason === 'provider-deleting'
        ? '当前 Provider 正在删除，请稍后重试。'
        : 'Local Provider configuration was not found',
    );
    this.name = 'LocalProviderSendUnavailableError';
  }
}

export type StageLocalSessionReferenceRemoval = (
  sessionIds: readonly string[],
) => Promise<StagedLocalSessionReferenceRemoval>;

interface ActiveProviderSend {
  providerId: string;
  sessionId: string;
  attemptId: string;
  messageId?: string;
  interruption?: 'app-suspended' | 'cancelled';
  controller: AbortController;
  cancelProviderRun: (() => void) | null;
  close: (() => Promise<void>) | null;
}

export interface LocalProviderRuntimeOptions {
  configStore?: ProviderConfigStore;
  credentialStore?: ProviderCredentialStore;
  sessionRepository?: LocalSessionRepository;
  clientFactory?: (
    config: LocalProviderConfig,
    apiKey: string,
  ) => OpenAiStandardClient;
  toolGateway?: LocalAgentToolGatewaySource;
  /** Injected only for deterministic tests; production reads General settings per run. */
  loadGlobalAgentStrength?: () => Promise<AgentExecutionStrengthId>;
  loadPersonalization?: () => Promise<PersonalizationSettings>;
  memoryService?: LocalMemoryService;
  stageSessionReferenceRemoval?: StageLocalSessionReferenceRemoval;
}

/**
 * Stable ConversationRuntime facade for Local Provider.
 *
 * This class resolves Local session / Provider / credential facts and delegates
 * the actual turn to explicit internal owners:
 * - localRequestContext: Local-only request context;
 * - localProviderExecution: Provider IO + current execution cancellation;
 * - localConversationExecution: canonical user/Assistant turn lifecycle;
 * - localAgentRunController: Agent-specific token / approval / abort lifecycle;
 * - localTurnConsolidation: completed-turn Memory side effect.
 */
export class LocalProviderRuntime implements ConversationRuntime {
  readonly kind = 'local-provider' as const;
  readonly supportsAgent: boolean;

  private readonly configStore: ProviderConfigStore;
  private readonly credentialStore: ProviderCredentialStore;
  private readonly sessionRepository: LocalSessionRepository;
  private readonly clientFactory: (
    config: LocalProviderConfig,
    apiKey: string,
  ) => OpenAiStandardClient;
  private readonly loadPersonalization: () => Promise<PersonalizationSettings>;
  private readonly loadGlobalAgentStrength: () => Promise<AgentExecutionStrengthId>;
  private readonly memoryService: LocalMemoryService;
  private readonly stageSessionReferenceRemoval: StageLocalSessionReferenceRemoval;
  private readonly providerExecution = new LocalProviderExecutionController();
  private readonly agentRun: LocalAgentRunController | null;
  private readonly activeProviderMutations = new Map<string, number>();
  private readonly providerMutationWaiters = new Map<string, Set<() => void>>();
  private readonly providerSendWaiters = new Map<string, Set<() => void>>();
  private readonly deletingProviderIds = new Set<string>();
  private readonly activeProviderSends = new Set<ActiveProviderSend>();
  private readonly pendingProviderSends = new Set<ActiveProviderSend>();
  private readonly sessionOperationQueues = new Map<string, Promise<void>>();
  private currentProviderSend: ActiveProviderSend | null = null;
  private sendOrder = 0;

  constructor(options: LocalProviderRuntimeOptions = {}) {
    this.configStore = options.configStore ?? new ProviderConfigStore();
    this.credentialStore =
      options.credentialStore ?? providerCredentialStore;
    this.sessionRepository =
      options.sessionRepository ?? new LocalSessionRepository();
    this.clientFactory =
      options.clientFactory ??
      ((config, apiKey) =>
        new OpenAiStandardClient({
          baseUrl: config.baseUrl,
          apiKey,
          protocol: config.protocol,
        }));
    this.loadPersonalization =
      options.loadPersonalization ?? loadPersonalizationSettings;
    this.loadGlobalAgentStrength =
      options.loadGlobalAgentStrength ??
      (async () => (await loadGeneralSettings()).agentExecutionStrength);
    this.memoryService = options.memoryService ?? getLocalMemoryService();
    this.stageSessionReferenceRemoval =
      options.stageSessionReferenceRemoval ?? stageLocalSessionReferenceRemoval;
    this.agentRun = options.toolGateway
      ? new LocalAgentRunController(options.toolGateway)
      : null;
    this.supportsAgent = Boolean(options.toolGateway);
  }

  private requireProviderId(providerId: string): string {
    if (!providerId.trim()) {
      throw new Error('Local Provider id is required');
    }
    return providerId;
  }

  private acquireProviderMutation(providerId: string): () => void {
    const providerKey = this.requireProviderId(providerId);
    if (this.deletingProviderIds.has(providerKey)) {
      throw new Error('当前 Provider 正在删除，请稍后重试。');
    }

    this.activeProviderMutations.set(
      providerKey,
      (this.activeProviderMutations.get(providerKey) ?? 0) + 1,
    );

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next =
        (this.activeProviderMutations.get(providerKey) ?? 1) - 1;
      if (next <= 0) {
        this.activeProviderMutations.delete(providerKey);
        const waiters = this.providerMutationWaiters.get(providerKey);
        this.providerMutationWaiters.delete(providerKey);
        waiters?.forEach((resolve) => resolve());
      } else {
        this.activeProviderMutations.set(providerKey, next);
      }
    };
  }

  private waitForProviderMutations(providerId: string): Promise<void> {
    if ((this.activeProviderMutations.get(providerId) ?? 0) === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const waiters =
        this.providerMutationWaiters.get(providerId) ?? new Set<() => void>();
      waiters.add(resolve);
      this.providerMutationWaiters.set(providerId, waiters);
    });
  }

  private acquireProviderMutations(providerIds: readonly string[]): () => void {
    const releases: Array<() => void> = [];
    try {
      for (const providerId of [...new Set(providerIds)].sort()) {
        releases.push(this.acquireProviderMutation(providerId));
      }
    } catch (error) {
      releases.forEach((release) => release());
      throw error;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      releases.forEach((release) => release());
    };
  }

  /**
   * Serializes send preflight with model selection for the same conversation.
   * The actual stream keeps running after preflight; selection then sees the
   * registered send and refuses to change the provider under an active run.
   */
  private enqueueSessionOperation<T>(
    sessionId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous =
      this.sessionOperationQueues.get(sessionId) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(operation);
    const tail = result.then(() => undefined, () => undefined);
    this.sessionOperationQueues.set(sessionId, tail);
    tail
      .then(() => {
        if (this.sessionOperationQueues.get(sessionId) === tail) {
          this.sessionOperationQueues.delete(sessionId);
        }
      })
      .catch(() => undefined);
    return result;
  }

  private hasProviderSend(providerId: string): boolean {
    return [...this.activeProviderSends].some(
      (send) => send.providerId === providerId,
    );
  }

  private hasSessionSend(sessionId: string): boolean {
    return [...this.activeProviderSends, ...this.pendingProviderSends].some(
      (send) => send.sessionId === sessionId,
    );
  }

  private waitForProviderSends(providerId: string): Promise<void> {
    if (!this.hasProviderSend(providerId)) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const waiters =
        this.providerSendWaiters.get(providerId) ?? new Set<() => void>();
      waiters.add(resolve);
      this.providerSendWaiters.set(providerId, waiters);
    });
  }

  private prepareProviderSend(
    providerId: string,
    sessionId: string,
    attemptId: string,
    messageId?: string,
  ): ActiveProviderSend {
    for (const current of [...this.pendingProviderSends, ...this.activeProviderSends]) {
      if (current.attemptId === attemptId ||
          (messageId && current.sessionId === sessionId && current.messageId === messageId)) {
        throw new LocalRetryError('这条消息正在发送，请勿重复提交。');
      }
    }
    const send: ActiveProviderSend = {
      messageId,
      providerId: this.requireProviderId(providerId),
      sessionId,
      attemptId,
      controller: new AbortController(),
      cancelProviderRun: null,
      close: null,
    };
    this.pendingProviderSends.add(send);
    return send;
  }

  private activateProviderSend(send: ActiveProviderSend): void {
    this.pendingProviderSends.delete(send);
    if (send.interruption) {
      throw new Error('Local Provider request was cancelled');
    }
    if (this.deletingProviderIds.has(send.providerId)) {
      throw new LocalProviderSendUnavailableError('provider-deleting');
    }

    this.activeProviderSends.add(send);
    this.currentProviderSend = send;
  }

  private finishProviderSend(send: ActiveProviderSend): void {
    if (this.currentProviderSend === send) {
      this.currentProviderSend = null;
    }
    if (!this.activeProviderSends.delete(send)) return;
    if (!this.hasProviderSend(send.providerId)) {
      const waiters = this.providerSendWaiters.get(send.providerId);
      this.providerSendWaiters.delete(send.providerId);
      waiters?.forEach((resolve) => resolve());
    }
  }

  private stopSend(send: ActiveProviderSend, reason: 'app-suspended' | 'cancelled'): void {
    if (send.interruption) return;
    // Latch the cause before aborting. AppState can change again while the
    // discovery, approval, or model promise is still unwinding.
    send.interruption = reason;
    this.pendingProviderSends.delete(send);
    this.agentRun?.cancelActiveRun(send.attemptId);
    send.controller.abort();
    send.cancelProviderRun?.();
  }

  private async cancelProviderSends(providerId: string): Promise<void> {
    const providerKey = this.requireProviderId(providerId);
    const closes: Promise<void>[] = [];

    for (const send of [...this.pendingProviderSends]) {
      if (send.providerId !== providerKey) continue;
      this.stopSend(send, 'cancelled');
    }

    for (const send of [...this.activeProviderSends]) {
      if (send.providerId !== providerKey) continue;
      this.stopSend(send, 'cancelled');
      if (send.close) {
        closes.push(send.close());
      }
    }

    await Promise.allSettled(closes);
  }

  async listSessions(): Promise<Session[]> {
    const configs = await this.configStore.load();
    // The list icon is a projection of the same effective strength used by a
    // send. A settings read failure must not prevent listing local threads.
    const globalStrength = await this.loadGlobalAgentStrength().catch(
      () => DEFAULT_AGENT_EXECUTION_STRENGTH,
    );
    const sessions = await Promise.all(
      configs.map(async (config) =>
        (await this.sessionRepository.list(config.id)).map((session) => {
          const effectiveStrength = resolveAgentExecutionStrength(
            session.agentStrengthOverride,
            globalStrength,
          );
          return {
            ...session,
            providerName: config.name,
            providerModel: config.model,
            agentEnabled: effectiveStrength !== 'plain',
          };
        }),
      ),
    );
    return sessions
      .flat()
      .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime());
  }

  async createSession(title?: string, providerId?: string): Promise<Session> {
    const configs = await this.configStore.load();
    const config = providerId
      ? configs.find((item) => item.id === providerId)
      : configs[0];
    if (!config) throw new Error('请先配置 Local Provider');
    if (config.requiresStandardProtocolReview) {
      throw new LocalProviderConfigReviewRequiredError();
    }

    const release = this.acquireProviderMutation(config.id);
    try {
      return await this.sessionRepository.create(config.id, title);
    } finally {
      release();
    }
  }

  private providerConfigsEqual(
    left: LocalProviderConfig,
    right: LocalProviderConfig,
  ): boolean {
    return (
      left.id === right.id &&
      left.name === right.name &&
      left.baseUrl === right.baseUrl &&
      left.model === right.model &&
      left.protocol === right.protocol &&
      left.toolGatewayId === right.toolGatewayId &&
      left.requiresStandardProtocolReview ===
        right.requiresStandardProtocolReview &&
      left.legacyReasoningBehaviorChanged ===
        right.legacyReasoningBehaviorChanged
    );
  }

  async getProviderDeletionImpact(providerId: string): Promise<LocalProviderDeletionImpact> {
    const providerKey = this.requireProviderId(providerId);
    const sessions = await this.sessionRepository.list(providerKey);
    return { providerId: providerKey, sessionCount: sessions.length };
  }

  async deleteProvider(
    providerId: string,
    expectedSessionCount?: number,
  ): Promise<LocalProviderDeletionResult> {
    const providerKey = this.requireProviderId(providerId);
    if (this.deletingProviderIds.has(providerKey)) {
      throw new Error('当前 Provider 正在删除，请稍后重试。');
    }
    this.deletingProviderIds.add(providerKey);
    let configToRestore: LocalProviderConfig | null = null;
    let credentialToRestore: string | null = null;
    let stagedSessionReferences: StagedLocalSessionReferenceRemoval | null = null;
    let credentialCleared = false;
    let configRemoved = false;

    try {
      await this.cancelProviderSends(providerKey);
      await this.waitForProviderSends(providerKey);
      await this.waitForProviderMutations(providerKey);
      const configs = await this.configStore.load();
      configToRestore =
        configs.find((item) => item.id === providerKey) ?? null;

      const sessions = await this.sessionRepository.list(providerKey);
      if (
        expectedSessionCount !== undefined &&
        sessions.length !== expectedSessionCount
      ) {
        throw new LocalProviderDeletionScopeChangedError(sessions.length);
      }

      credentialToRestore =
        await this.credentialStore.load(providerKey);
      const sessionIds = sessions.map((session) => session.id);
      stagedSessionReferences =
        await this.stageSessionReferenceRemoval(sessionIds);

      if (credentialToRestore !== null) {
        await this.credentialStore.clear(providerKey);
        credentialCleared = true;
      }

      if (configToRestore) {
        await this.configStore.remove(providerKey);
        configRemoved = true;
      }

      const deletedSessionIds =
        await this.sessionRepository.deleteByProvider(
          providerKey,
          sessionIds,
        );
      const result: LocalProviderDeletionResult = {
        providerId: providerKey,
        sessionCount: deletedSessionIds.length,
        deletedSessionIds,
      };
      stagedSessionReferences.commit();
      return result;
    } catch (error) {
      const rollback: Promise<unknown>[] = [];
      if (configRemoved && configToRestore) {
        rollback.push(this.configStore.upsert(configToRestore));
      }
      if (credentialCleared && credentialToRestore) {
        rollback.push(
          this.credentialStore.save(providerKey, credentialToRestore),
        );
      }
      const canonicalSessionsIncomplete =
        error instanceof LocalProviderSessionRollbackIncompleteError;
      if (stagedSessionReferences) {
        if (canonicalSessionsIncomplete) {
          stagedSessionReferences.commit();
        } else {
          rollback.push(stagedSessionReferences.rollback());
        }
      }

      const rollbackResults = await Promise.allSettled(rollback);
      let rollbackComplete =
        !rollbackResults.some((result) => result.status === 'rejected');

      if (rollbackComplete && configRemoved && configToRestore) {
        const restoredConfig = (await this.configStore.load())
          .find((item) => item.id === providerKey);
        rollbackComplete =
          restoredConfig !== undefined &&
          this.providerConfigsEqual(restoredConfig, configToRestore);
      }
      if (rollbackComplete && credentialCleared) {
        const restoredCredential =
          await this.credentialStore.load(providerKey);
        rollbackComplete = restoredCredential === credentialToRestore;
      }

      if (!rollbackComplete) {
        throw new LocalProviderDeletionRollbackIncompleteError(error);
      }
      if (error instanceof LocalProviderSessionRollbackIncompleteError) {
        throw new LocalProviderDeletionRollbackIncompleteError(
          error,
          'canonical-sessions',
        );
      }
      if (error instanceof LocalProviderSessionSetChangedError) {
        throw new LocalProviderDeletionScopeChangedError(
          error.actualSessionIds.length,
        );
      }
      throw error;
    } finally {
      this.deletingProviderIds.delete(providerKey);
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    const providerId = await this.sessionRepository.getProviderId(sessionId);
    const release = this.acquireProviderMutation(providerId);
    try {
      for (const send of [...this.pendingProviderSends, ...this.activeProviderSends]) {
        if (send.sessionId === sessionId) this.stopSend(send, 'cancelled');
      }
      await this.sessionRepository.delete(sessionId);
    } finally {
      release();
    }
  }

  getSession(sessionId: string): Promise<Session> {
    return this.sessionRepository.get(sessionId);
  }

  getMessages(sessionId: string): Promise<ChatMessage[]> {
    return this.sessionRepository.getMessages(sessionId);
  }

  sendMessage(
    sessionId: string,
    input: string,
    options?: ConversationSendOptions,
  ): Promise<AsyncIterable<RuntimeEvent>> {
    const sendOrder = ++this.sendOrder;
    return this.enqueueSessionOperation(sessionId, () =>
      this.prepareMessageSend(sessionId, input, sendOrder, options),
    );
  }

  private async prepareMessageSend(
    sessionId: string,
    input: string,
    sendOrder: number,
    options?: ConversationSendOptions,
  ): Promise<AsyncIterable<RuntimeEvent>> {
    const providerId = await this.sessionRepository.getProviderId(sessionId);
    if (this.deletingProviderIds.has(providerId)) {
      throw new LocalProviderSendUnavailableError('provider-deleting');
    }

    // Preserve the established call-time error surface for clearly invalid
    // Local sends. The stream body re-reads these facts before any write so a
    // later Provider deletion/config change cannot reuse this preflight state.
    const preflightConfigs = await this.configStore.load();
    const preflightConfig = preflightConfigs.find(
      (item) => item.id === providerId,
    );
    if (!preflightConfig) {
      throw new LocalProviderSendUnavailableError('provider-missing');
    }
    const preflightApiKey = await this.credentialStore.load(providerId);
    if (!preflightApiKey) {
      throw new Error('Local Provider API key is not configured');
    }
    if (this.deletingProviderIds.has(providerId)) {
      throw new LocalProviderSendUnavailableError('provider-deleting');
    }

    const runtime = this;
    const preparedSend = this.prepareProviderSend(
      providerId, sessionId, options?.localAttemptId ?? createMessageId(), options?.messageId?.trim(),
    );
    let generator: AsyncGenerator<RuntimeEvent, void, unknown>;

    generator = (async function* () {
      if (runtime.providerExecution.executionSuspended || preparedSend.interruption) {
        throw new Error('Local Provider request was cancelled');
      }
      runtime.activateProviderSend(preparedSend);
      const activeSend = preparedSend;
      let closeRequested = false;
      activeSend.close = async () => {
        if (closeRequested) return;
        closeRequested = true;
        await generator.return(undefined).then(
          () => undefined,
          () => undefined,
        );
      };

      try {
        const configs = await runtime.configStore.load();
        if (activeSend.interruption) {
          throw new Error('Local Provider request was cancelled');
        }
        const config = configs.find((item) => item.id === providerId);
        if (!config) {
          throw new LocalProviderSendUnavailableError('provider-missing');
        }
        if (config.requiresStandardProtocolReview) {
          throw new LocalProviderConfigReviewRequiredError();
        }

        const session = await runtime.sessionRepository.get(sessionId);
        const currentProviderId =
          await runtime.sessionRepository.getProviderId(sessionId);
        if (currentProviderId !== providerId) {
          throw new Error('Local Provider session ownership changed');
        }
        if (activeSend.interruption) {
          throw new Error('Local Provider request was cancelled');
        }

        const apiKey = await runtime.credentialStore.load(config.id);
        if (!apiKey) {
          throw new Error('Local Provider API key is not configured');
        }
        if (activeSend.interruption) {
          throw new Error('Local Provider request was cancelled');
        }

        // The Provider client is scoped to this outer send. Agent model rounds
        // reuse this executor, while a later conversation turn gets a fresh client,
        // so Responses continuation state cannot leak across user turns.
        const executor = createLocalProviderExecutor(
          runtime.clientFactory(config, apiKey),
          config,
        );
        activeSend.cancelProviderRun = () => executor.client.cancelActiveRun();
        if (activeSend.interruption) {
          activeSend.cancelProviderRun();
          throw new Error('Local Provider request was cancelled');
        }

        const stream = await executeLocalConversationTurn(
          {
            session,
            input,
            messageId: options?.messageId,
            localAttemptId: activeSend.attemptId,
            localRetry: options?.localRetry,
            attachments: options?.attachments,
          },
          {
            repository: runtime.sessionRepository,
            executor,
            providerExecution: runtime.providerExecution,
            interruption: () => activeSend.interruption,
            signal: activeSend.controller.signal,
            sendOrder,
            verifyRetryTarget: async origin => {
              const current = (await runtime.configStore.load()).find(item => item.id === providerId);
              if (!current || current.requiresStandardProtocolReview || !matchesTarget(origin, current) ||
                  await runtime.sessionRepository.getProviderId(sessionId) !== providerId ||
                  await runtime.credentialStore.load(providerId) !== apiKey) {
                throw new LocalRetryError('确认期间原服务、模型或凭据已变化，请核对后再重试。');
              }
            },
            agentRun: runtime.agentRun,
            resolveAgentStrength: (targetSessionId) =>
              runtime.getEffectiveAgentStrength(targetSessionId),
            assembleRequest: (canonicalMessages, attachments) =>
              assembleLocalRequestContext(
                canonicalMessages,
                {
                  loadPersonalization: runtime.loadPersonalization,
                  memoryService: runtime.memoryService,
                },
                attachments,
              ),
            memoryService: runtime.memoryService,
            config,
          },
        );

        for await (const event of stream) {
          yield event;
        }
      } finally {
        activeSend.cancelProviderRun = null;
        activeSend.close = null;
        runtime.finishProviderSend(activeSend);
      }
    })();

    return generator;
  }

  getAgentStrengthOverride(
    sessionId: string,
  ): Promise<AgentExecutionStrengthId | null> {
    return this.sessionRepository.getAgentStrengthOverride(sessionId);
  }

  async getEffectiveAgentStrength(
    sessionId: string,
  ): Promise<AgentExecutionStrengthId> {
    let override: AgentExecutionStrengthId | null;
    try {
      override = await this.sessionRepository.getAgentStrengthOverride(sessionId);
    } catch {
      throw new LocalAgentExecutionStrengthUnavailableError();
    }
    // An explicit thread choice does not depend on the global setting document.
    if (override !== null) return override;

    let global: AgentExecutionStrengthId;
    try {
      global = await this.loadGlobalAgentStrength();
    } catch {
      throw new LocalAgentExecutionStrengthUnavailableError();
    }
    return resolveAgentExecutionStrength(override, global);
  }

  async setAgentStrength(
    sessionId: string,
    strength: AgentExecutionStrengthId,
  ): Promise<void> {
    const providerId = await this.sessionRepository.getProviderId(sessionId);
    const release = this.acquireProviderMutation(providerId);
    try {
      await this.sessionRepository.setAgentStrengthOverride(sessionId, strength);
    } finally {
      release();
    }
  }

  async resetAgentStrength(sessionId: string): Promise<void> {
    const providerId = await this.sessionRepository.getProviderId(sessionId);
    const release = this.acquireProviderMutation(providerId);
    try {
      await this.sessionRepository.resetAgentStrength(sessionId);
    } finally {
      release();
    }
  }

  async listLocalProviderModels(
    sessionId: string,
  ): Promise<LocalProviderModelOption[]> {
    const providerId = await this.sessionRepository.getProviderId(sessionId);
    const configs = await this.configStore.load();
    return buildLocalProviderModelOptions(configs, providerId);
  }

  async getSelectedLocalProviderModel(
    sessionId: string,
  ): Promise<LocalProviderModelOption | null> {
    const options = await this.listLocalProviderModels(sessionId);
    return options.find((option) => option.selected) ?? null;
  }

  /**
   * Switches this conversation to another already-configured Provider/model.
   *
   * The session's `providerId` is the single source of truth, so the next send
   * (ordinary chat or Pi Core Agent) resolves endpoint, model and credential
   * from the selected configuration. An active or prepared run is never
   * re-identified; the selection is explicitly refused until it finishes.
   */
  async selectLocalProviderModel(
    sessionId: string,
    providerId: string,
  ): Promise<LocalProviderModelOption> {
    const targetProviderId = this.requireProviderId(providerId);
    return this.enqueueSessionOperation(sessionId, async () => {
      const currentProviderId =
        await this.sessionRepository.getProviderId(sessionId);
      const release = this.acquireProviderMutations([
        currentProviderId,
        targetProviderId,
      ]);
      try {
        if (this.hasSessionSend(sessionId)) {
          throw new LocalProviderModelSelectionError(
            'run-active',
            targetProviderId,
          );
        }

        const configs = await this.configStore.load();
        const target = configs.find(
          (config) => config.id === targetProviderId,
        );
        if (!target) {
          throw new LocalProviderModelSelectionError(
            'provider-missing',
            targetProviderId,
          );
        }
        if (target.requiresStandardProtocolReview) {
          throw new LocalProviderModelSelectionError(
            'provider-unavailable',
            targetProviderId,
          );
        }
        const apiKey = await this.credentialStore.load(target.id);
        if (!apiKey) {
          throw new LocalProviderModelSelectionError(
            'credential-missing',
            targetProviderId,
          );
        }

        if (currentProviderId !== target.id) {
          await this.sessionRepository.setProviderId(sessionId, target.id);
        }
        const selected = buildLocalProviderModelOptions(
          configs,
          target.id,
        ).find((option) => option.providerId === target.id);
        if (!selected) {
          throw new LocalProviderModelSelectionError(
            'provider-missing',
            targetProviderId,
          );
        }
        return selected;
      } finally {
        release();
      }
    });
  }

  resolveToolApproval(
    invocationId: string,
    decision: ToolApprovalDecision,
    localAttemptId?: string,
  ): void {
    this.agentRun?.resolveToolApproval(invocationId, decision, localAttemptId);
  }

  cancelActiveRun(localAttemptId?: string): void {
    if (localAttemptId !== undefined) {
      const send = [...this.pendingProviderSends, ...this.activeProviderSends]
        .find(item => item.attemptId === localAttemptId);
      if (send) this.stopSend(send, 'cancelled');
    } else if (this.currentProviderSend) {
      this.stopSend(this.currentProviderSend, 'cancelled');
    } else {
      for (const send of this.pendingProviderSends) this.stopSend(send, 'cancelled');
    }
  }

  setAppState(state: string): void {
    this.providerExecution.setAppState(state);
  }

  // Reserved for a confirmed execution interruption. Navigation, inactive
  // and background notifications alone do not imply this.
  setExecutionSuspended(suspended: boolean): void {
    this.providerExecution.setExecutionSuspended(suspended);
    if (suspended) {
      for (const send of [...this.pendingProviderSends, ...this.activeProviderSends]) {
        this.stopSend(send, 'app-suspended');
      }
    }
  }
}
