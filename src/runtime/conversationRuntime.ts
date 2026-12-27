import type { ChatMessage, Session } from '../types';
import type { MobileAgentAdapter } from '../cloud/mobileAgentAdapter';
import type { ToolApprovalDecision, ToolSensitiveResultPolicy } from '../tools/toolGatewayClient';
import type { ChatAttachment } from '../chat/chatAttachment';
import type { LocalProviderModelOption } from './localProviderModelSelection';
import type { ConversationModelOption } from './conversationModelSelection';

import type { ToolRiskLevel, ToolRiskReason } from '../mcp/mcpToolRisk';
import type { ToolAutoApprovalThreshold } from '../settings/toolAutoApproval';

export type RuntimeKind = 'remote-host' | 'local-provider' | 'cloud-pi';

export type ApprovalDecisionRecord =
  | { source: 'manual' }
  | {
      source: 'automatic';
      riskLevel: Exclude<ToolRiskLevel, 'unknown'>;
      reason: ToolRiskReason;
      threshold: ToolAutoApprovalThreshold;
    };

export type RuntimeEvent =
  | { type: 'text-delta'; delta: string }
  | {
      type: 'tool-call';
      callId: string;
      name: string;
      arguments: string;
    }
  | { type: 'finish'; reason: string | null }
  | { type: 'tool-running'; callId: string; name: string }
  | {
      type: 'tool-result';
      callId: string;
      name: string;
      content: string;
      truncated?: boolean;
      failed?: boolean;
      /** Stable diagnostic code for a failed tool result. */
      errorCode?: string;
      /**
       * Trusted service/canonical-tool identity for a private result. Consumers
       * must use this marker instead of recognizing business tool names.
       */
      dataDisclosure?: ToolSensitiveResultPolicy;
    }
  | {
      type: 'approval-required';
      invocationId: string;
      callId: string;
      name: string;
      message: string;
      scope?: string;
    }
  | {
      type: 'approval-resolved';
      invocationId: string;
      callId: string;
      name: string;
      decision: ToolApprovalDecision;
      decisionRecord?: ApprovalDecisionRecord;
    }
  | {
      type: 'run-paused';
      reason: 'interrupted' | 'app-suspended' | 'timeout' | 'cancelled' | 'approval-rejected' | 'approval-expired' | 'budget-exhausted';
    }
  /**
   * Non-error, user-visible signal that does not stop the turn. Emitted, for
   * example, when Agent mode proceeds without tools because the approved tool
   * channel is unreachable; the UI must surface it so the skipped tooling is
   * never hidden from the user.
   */
  | {
      type: 'notice';
      code:
        | 'tool-channel-unavailable'
        | 'toolset-degraded'
        | 'cloud-tools-unavailable'
        | 'cloud-tools-unauthorized'
        | 'cloud-tools-session-invalid'
        | 'cloud-tools-host-ambiguous'
        | 'mcp-service-degraded';
    }
  | { type: 'error'; message: string };

export interface RuntimeAttachmentUploadOptions {
  signal?: AbortSignal;
  /** Uploaded fraction in the range 0..1. */
  onProgress?: (fraction: number) => void;
}

export interface RuntimeUploadedAttachment {
  attachmentId: string;
  mimeType: string;
  kind: 'image' | 'text';
  size: number;
  filename: string | null;
  createdAt: string;
}

export interface ConversationSendOptions {
  messageId?: string;
  localAttemptId?: string;
  localRetry?: import('./localTurnRetry').LocalRetryInteraction;
  attachments?: readonly ChatAttachment[];
}

export interface ConversationRuntime {
  readonly kind: RuntimeKind;
  readonly mobileAdapter?: MobileAgentAdapter;
  /** True only when the runtime has a confirmed tool gateway implementation. */
  readonly supportsAgent?: boolean;
  listSessions(): Promise<Session[]>;
  deleteSession(sessionId: string): Promise<void>;
  getMessages(sessionId: string): Promise<ChatMessage[]>;
  /** Snapshot read used for canonical UI state such as the session title. */
  getSession?(sessionId: string): Promise<Session>;
  /** Server-confirmed message write permission (Cloud Host pilot). */
  canSendMessage?(sessionId?: string): Promise<boolean>;
  sendMessage(
    sessionId: string,
    input: string,
    options?: ConversationSendOptions,
  ): Promise<AsyncIterable<RuntimeEvent>>;
  cancelActiveRun(localAttemptId?: string): void;
  /** Local Provider thread-level execution-strength APIs. */
  getAgentStrengthOverride?(
    sessionId: string,
  ): Promise<import('../settings/agentExecutionStrength').AgentExecutionStrengthId | null>;
  setAgentStrength?(
    sessionId: string,
    strength: import('../settings/agentExecutionStrength').AgentExecutionStrengthId,
  ): Promise<void>;
  resetAgentStrength?(sessionId: string): Promise<void>;
  getEffectiveAgentStrength?(
    sessionId: string,
  ): Promise<import('../settings/agentExecutionStrength').AgentExecutionStrengthId>;
  /**
   * Local Provider model selection for the conversation composer. Options come
   * only from the user's configured Providers; `selected` reflects the
   * persisted session selection. Selecting persists the Provider/model pair for
   * the next send without recreating the conversation.
   */
  listLocalProviderModels?(
    sessionId: string,
  ): Promise<LocalProviderModelOption[]>;
  getSelectedLocalProviderModel?(
    sessionId: string,
  ): Promise<LocalProviderModelOption | null>;
  selectLocalProviderModel?(
    sessionId: string,
    providerId: string,
  ): Promise<LocalProviderModelOption>;
  /**
   * Conversation-level model selection for runtimes that own a server-side
   * model registry (cloud Pi). Selection persists for later runs; it does not
   * rewrite history.
   */
  listConversationModels?(
    sessionId: string,
  ): Promise<ConversationModelOption[]>;
  selectConversationModel?(sessionId: string, modelId: string): Promise<void>;
  /**
   * Pre-upload one composer attachment and return its runtime reference.
   * Cloud Pi uploads before sending so uploads can show progress, be cancelled
   * and be retried without creating an empty message bubble.
   */
  uploadAttachment?(
    sessionId: string,
    attachment: ChatAttachment,
    options?: RuntimeAttachmentUploadOptions,
  ): Promise<RuntimeUploadedAttachment>;
  resolveToolApproval?(
    invocationId: string,
    decision: ToolApprovalDecision,
    localAttemptId?: string,
  ): void;
  setExecutionSuspended?(suspended: boolean): void;
}
