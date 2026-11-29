import {
  ToolGatewayError,
  ToolApprovalRequiredError,
  type ToolApprovalRequest,
  type ToolApprovalDecision,
  type ToolApprovalResolution,
  type ToolCallRequest,
  type ToolCallResult,
  type ToolCallOptions,
  type ToolGatewayClient,
  type ToolManifest,
} from './toolGatewayClient';
import {
  sensitiveResultIdentity,
  validateSensitiveResultPolicy,
} from './dataDisclosure';
import { webToolDefinition } from './localTools/webTool';

export interface LocalToolContext {
  signal?: AbortSignal;
}

export interface LocalToolDefinition {
  manifest: ToolManifest;
  /** Consent to send this tool's private result to the user's Local Provider. */
  disclosure?: {
    message: string;
    scope: string;
    /** Trusted per-tool argument policy and exact approval rendering. */
    normalizeArguments?: (args: Record<string, unknown>) => {
      args: Record<string, unknown>;
      detail: string;
    };
  };
  call: (
    args: Record<string, unknown>,
    context: LocalToolContext,
  ) => Promise<ToolCallResult>;
}

// Consent text is trusted UI. Never interpolate raw model-controlled strings
// as extra lines or display a truncated value different from the executed one.
const disclosureArguments = (
  tool: LocalToolDefinition,
  args: Record<string, unknown>,
): { args: Record<string, unknown>; detail: string } => {
  if (tool.disclosure?.normalizeArguments) {
    return tool.disclosure.normalizeArguments(args);
  }
  if (tool.manifest.name === 'whoyou_mail_search') {
    if (Object.keys(args).some(key => key !== 'query') ||
        (args.query !== undefined && typeof args.query !== 'string')) {
      throw new ToolGatewayError('WHOYOU_ARGUMENT_INVALID', '搜索参数无效');
    }
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (query.length > 200) {
      throw new ToolGatewayError('WHOYOU_ARGUMENT_INVALID', '搜索词过长');
    }
    const safe = JSON.stringify(query || '最近已同步邮件')
      .replace(/[\u2028\u2029]/gu, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
    return { args: query ? { query } : {}, detail: `\n搜索词：${safe}` };
  }
  if (tool.manifest.name === 'whoyou_mail_message_get') {
    if (Object.keys(args).some(key => key !== 'messageId') ||
        typeof args.messageId !== 'string') {
      throw new ToolGatewayError('WHOYOU_ARGUMENT_INVALID', '邮件标识无效');
    }
    const messageId = args.messageId.trim();
    if (!messageId || messageId.length > 80) {
      throw new ToolGatewayError('WHOYOU_ARGUMENT_INVALID', '邮件标识无效');
    }
    const safe = JSON.stringify(messageId)
      .replace(/[\u2028\u2029]/gu, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
    return { args: { messageId }, detail: `\n邮件标识：${safe}` };
  }
  return { args, detail: '' };
};

const parseArguments = (value: string): Record<string, unknown> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value || '{}') as unknown;
  } catch {
    throw new ToolGatewayError(
      'TOOL_ARGUMENTS_INVALID',
      'Tool arguments are not valid JSON',
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ToolGatewayError(
      'TOOL_ARGUMENTS_INVALID',
      'Tool arguments must be a JSON object',
    );
  }
  return parsed as Record<string, unknown>;
};

/**
 * Executes a bounded allowlist of tools inside the Mobile app process. It is
 * intentionally not a shell, script runner or MCP host: every tool must be
 * compiled into the app and registered explicitly.
 */
export class LocalToolGatewayClient implements ToolGatewayClient {
  private readonly toolsByName: ReadonlyMap<string, LocalToolDefinition>;
  private nextApprovalId = 0;
  private pendingApproval: {
    approval: ToolApprovalRequest;
    disclosureIdentity: string | null;
    recipient: string | null;
    tool: LocalToolDefinition;
    args: Record<string, unknown>;
    expiresAt: number;
  } | null = null;

  constructor(tools: readonly LocalToolDefinition[]) {
    const toolsByName = new Map<string, LocalToolDefinition>();
    for (const tool of tools) {
      if (toolsByName.has(tool.manifest.name)) {
        throw new Error(`Duplicate local tool name: ${tool.manifest.name}`);
      }
      toolsByName.set(tool.manifest.name, tool);
    }
    this.toolsByName = toolsByName;
  }

  async listTools(): Promise<readonly ToolManifest[]> {
    return Array.from(this.toolsByName.values(), (tool) => tool.manifest);
  }

  async callTool(
    request: ToolCallRequest,
    options?: ToolCallOptions,
  ): Promise<ToolCallResult> {
    const tool = this.toolsByName.get(request.name);
    if (!tool) {
      throw new ToolGatewayError(
        'TOOL_NOT_FOUND',
        `Local tool is not registered: ${request.name}`,
      );
    }

    const args = parseArguments(request.arguments);
    const disclosure = validateSensitiveResultPolicy(tool.manifest);
    if (disclosure && !tool.disclosure) {
      throw new ToolGatewayError(
        'TOOL_DISCLOSURE_REQUIRED',
        'Protected tool result requires an explicit disclosure approval',
      );
    }
    if (tool.disclosure) {
      // A per-call gate and the trusted result policy must agree in both directions.
      if (!disclosure) {
        throw new ToolGatewayError(
          'TOOL_DISCLOSURE_POLICY_MISSING',
          `Local tool ${tool.manifest.name} requires disclosure but declares no trusted data policy`,
        );
      }
      const display = disclosureArguments(tool, args);
      const recipient = options?.disclosureRecipient?.trim() || null;
      const approval: ToolApprovalRequest = {
        invocationId: `local-disclosure-${++this.nextApprovalId}`,
        callId: request.callId,
        name: request.name,
        arguments: request.arguments,
        message: tool.disclosure.message + display.detail,
        scope: tool.disclosure.scope,
        dataDisclosure: disclosure,
        ...(recipient ? { recipient } : {}),
      };
      // Only one outstanding Local Agent invocation exists per run. A later
      // request revokes the old permission; stale decisions are never reused.
      this.pendingApproval = {
        approval,
        disclosureIdentity: sensitiveResultIdentity(disclosure),
        recipient,
        tool,
        args: display.args,
        expiresAt: Date.now() + 5 * 60 * 1000,
      };
      throw new ToolApprovalRequiredError(approval);
    }
    return tool.call(args, {
      ...(options?.signal ? { signal: options.signal } : {}),
    });
  }

  async resolveApproval(
    approval: ToolApprovalRequest,
    decision: ToolApprovalDecision,
    options?: ToolCallOptions,
  ): Promise<ToolApprovalResolution> {
    const pending = this.pendingApproval;
    this.pendingApproval = null;
    const suppliedIdentity = approval.dataDisclosure
      ? sensitiveResultIdentity(approval.dataDisclosure)
      : null;
    const suppliedRecipient = approval.recipient?.trim() || null;
    if (!pending ||
        pending.expiresAt <= Date.now() ||
        pending.approval.invocationId !== approval.invocationId ||
        pending.approval.callId !== approval.callId ||
        pending.approval.name !== approval.name ||
        pending.approval.arguments !== approval.arguments ||
        pending.disclosureIdentity !== suppliedIdentity ||
        pending.recipient !== suppliedRecipient ||
        pending.recipient !== (options?.disclosureRecipient?.trim() || null)) {
      throw new ToolGatewayError('TOOL_APPROVAL_STALE', '本次数据披露授权已失效，请重新请求。');
    }
    if (decision === 'rejected') return { status: 'rejected' };
    if (options?.signal?.aborted) {
      throw new ToolGatewayError('TOOL_CANCELLED', '数据读取已取消。');
    }
    const result = await pending.tool.call(pending.args, {
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    if (options?.signal?.aborted) {
      throw new ToolGatewayError('TOOL_CANCELLED', '数据读取已取消。');
    }
    return { status: 'completed', result };
  }
}

export const localToolGatewayClient = new LocalToolGatewayClient([
  webToolDefinition,
]);
