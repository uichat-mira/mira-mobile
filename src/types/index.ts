import type { RemoteMessagePart } from '../protocol/remoteHostV1';
import type { AgentExecutionStrengthId } from '../settings/agentExecutionStrength';
import type { ChatAttachment } from '../chat/chatAttachment';

export type SessionSource =
  | 'remote-host'
  | 'local-provider'
  | 'cloud-host'
  | 'cloud-pi';

export interface MiraHostConfig {
  hostUrl: string;
  token: string;
}

export interface Session {
  id: string;
  title: string;
  updatedAt: Date;
  source?: SessionSource;
  providerName?: string | null;
  providerModel?: string | null;
  /** Canonical Host ownership metadata. Optional for legacy mock/story sessions. */
  workspaceId?: string | null;
  knowledgeBaseId?: string | null;
  roleId?: string | null;
  agentEnabled?: boolean | null;
  /** Local Provider thread override; null inherits the global strength. */
  agentStrengthOverride?: AgentExecutionStrengthId | null;
  status?: string;
  /** Canonical Remote Thread message count, used only as a change probe. */
  messageCount?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: Date;
  /** Local Provider only. Never projected into Host metadata or model requests. */
  localRequest?: import('../local/localRequestOrigin').LocalRequestOrigin;
  localTurn?: import('../local/localTurn').LocalTurn;
  localReplyTo?: string;
  localIncomplete?: true;
  /** Canonical Host message parts. Mobile renders supported read-only parts only. */
  parts?: RemoteMessagePart[];
  /** Canonical Host metadata. Mobile must not invent or rewrite these fields. */
  metadata?: Record<string, unknown>;
  /**
   * In-memory composer attachments attached to this turn. Runtimes that upload
   * before sending may expose them for the current process only; they are never
   * written to local storage or submitted as history.
   */
  transientAttachments?: readonly ChatAttachment[];
}

export type ConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
}
