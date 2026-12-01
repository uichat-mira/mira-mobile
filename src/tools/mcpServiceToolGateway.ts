import {
  ToolGatewayError,
  ToolApprovalRequiredError,
  type ToolApprovalDecision,
  type ToolApprovalRequest,
  type ToolApprovalResolution,
  type ToolCallRequest,
  type ToolCallResult,
  type ToolCallOptions,
  type ToolDiscoveryResult,
  type ToolDisclosureRequest,
  type ToolDisclosureResult,
  type ToolGatewayClient,
  type ToolManifest,
  type ToolServiceDescriptor,
} from './toolGatewayClient';
import { resolveToolDisclosureTarget } from './toolDisclosure';
import {
  assessMcpAnnotations, unknownMcpToolRisk, type McpToolRiskAssessment,
} from '../mcp/mcpToolRisk';
import { McpProtocolError } from '../mcp/mcpProtocolClient';
import type { McpServiceDegradation } from '../mcp/mcpServiceCapabilities';

export interface McpServiceSnapshot {
  service: ToolServiceDescriptor;
  /** Every real, locally permitted tool with its authoritative schema. */
  tools: readonly ToolManifest[];
  catalogRevision: string;
  /**
   * Tools already visible without disclosure. Defaults to `tools`; pass an
   * empty list to require on-demand disclosure for this service.
   */
  visibleTools?: readonly ToolManifest[];
  degradation?: McpServiceDegradation;
  /** Revalidates the account/credential/identity binding before any use. */
  assertCurrent?: () => void | Promise<void>;
  /** Internal identity of the actual bound account/Host, not a wire field. */
  bindingKey?: string;
  annotationTrust?: boolean;
  assertRiskCurrent?: () => Promise<void>;
}

export interface McpServiceToolGatewayOptions {
  snapshot: McpServiceSnapshot;
  /**
   * Executes an already-authorized tool call. Service-specific approval and
   * untrusted-content policy remain owned by the provider instead of being
   * reimplemented in this generic gateway.
   */
  executeTool(
    request: ToolCallRequest,
    options?: ToolCallOptions,
  ): Promise<ToolCallResult>;
  resolveToolApproval?(
    approval: ToolApprovalRequest,
    decision: ToolApprovalDecision,
    options?: ToolCallOptions,
  ): Promise<ToolApprovalResolution>;
  /**
   * Canonical service tool name -> deterministic model-safe alias. The alias
   * never changes the canonical MCP tool that executes.
   */
  toolAliases?: ReadonlyMap<string, string>;
}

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

const asGatewayError = (error: unknown, executionStarted = false): never => {
  // After a potentially dispatched execution, a lost or malformed response
  // does not establish that the action never happened. Tool annotations are
  // advisory, not proof of replay safety.
  if (executionStarted &&
      ((error instanceof McpProtocolError &&
        error.code !== 'MCP_FETCH_UNAVAILABLE' &&
        (error.kind === 'network' || error.kind === 'unavailable' ||
         error.kind === 'invalid_response')) ||
       (error instanceof ToolGatewayError &&
        error.code === 'DESKTOP_MCP_RESULT_INVALID'))) {
    throw new ToolGatewayError(
      'TOOL_EXECUTION_UNCERTAIN',
      'The service may have executed this call, but its result could not be confirmed. Check its actual state before retrying.',
      false,
    );
  }
  if (error instanceof ToolGatewayError) throw error;
  if (error instanceof ToolApprovalRequiredError) throw error;
  if (error instanceof McpProtocolError) {
    if (error.kind === 'cancelled') {
      throw new ToolGatewayError('TOOL_CANCELLED', 'MCP tool call was cancelled');
    }
    if (error.kind === 'unauthorized') {
      throw new ToolGatewayError(
        'MCP_SERVICE_UNAUTHORIZED',
        error.code
          ? `${error.message} (${error.code})`
          : error.message,
      );
    }
    if (error.kind === 'unavailable' || error.kind === 'network') {
      throw new ToolGatewayError(
        'MCP_SERVICE_UNAVAILABLE',
        error.code
          ? `${error.message} (${error.code})`
          : error.message,
        true,
      );
    }
    throw new ToolGatewayError(
      error.code && error.code !== 'MCP_RPC_ERROR'
        ? error.code
        : 'MCP_SERVICE_REJECTED',
      error.message,
    );
  }
  throw error;
};

const aliasService = (
  service: ToolServiceDescriptor,
  aliases: ReadonlyMap<string, string>,
): ToolServiceDescriptor => {
  if (aliases.size === 0) return service;
  const rename = (name: string): string => aliases.get(name) ?? name;
  return {
    ...service,
    toolNames: service.toolNames.map(rename),
    ...(service.capabilities
      ? {
          capabilities: service.capabilities.map((capability) => ({
            ...capability,
            toolNames: capability.toolNames.map(rename),
          })),
        }
      : {}),
  };
};

/**
 * MOB-094 Tool Gateway adapter for one trusted MCP service.
 *
 * Discovery and schema authority come from the real MCP `tools/list`; the
 * optional capability resource only groups already-permitted real tools. A
 * call is rechecked against the bound account/credential and can only target a
 * tool that this adapter declared. It never fabricates a tool from model text
 * or a description.
 */
export class McpServiceToolGateway implements ToolGatewayClient {
  private readonly snapshot: McpServiceSnapshot;
  private readonly executeTool: McpServiceToolGatewayOptions['executeTool'];
  private readonly resolveToolApproval?: McpServiceToolGatewayOptions['resolveToolApproval'];
  private readonly aliases: ReadonlyMap<string, string>;
  private readonly canonicalByAlias: ReadonlyMap<string, string>;
  private readonly serviceDescriptor: ToolServiceDescriptor;
  private readonly byAlias: ReadonlyMap<string, ToolManifest>;
  private readonly visibleAliases: readonly ToolManifest[];
  private readonly callableCanonical: ReadonlySet<string>;

  constructor(options: McpServiceToolGatewayOptions) {
    this.snapshot = options.snapshot;
    this.executeTool = options.executeTool;
    this.resolveToolApproval = options.resolveToolApproval;
    this.aliases = options.toolAliases ?? new Map();
    this.canonicalByAlias = new Map(
      [...this.aliases.entries()].map(([canonical, alias]) => [alias, canonical]),
    );
    this.serviceDescriptor = aliasService(options.snapshot.service, this.aliases);
    const rename = (tool: ToolManifest): ToolManifest => {
      const alias = this.aliases.get(tool.name);
      return { ...tool, name: alias ?? tool.name };
    };
    this.byAlias = new Map(options.snapshot.tools.map((tool) => {
      const renamed = rename(tool);
      return [renamed.name, renamed];
    }));
    this.visibleAliases = (options.snapshot.visibleTools ?? options.snapshot.tools)
      .map(tool => this.byAlias.get(this.aliasFor(tool.name)) ?? rename(tool));
    this.callableCanonical = new Set(options.snapshot.service.toolNames);
  }

  /**
   * Returns a gateway with deterministic aliases for colliding services. The
   * execution adapter, authority and revision stay owned by this binding.
   */
  withToolAliases(aliases: ReadonlyMap<string, string>): McpServiceToolGateway {
    if (aliases.size === 0) return this;
    const merged = new Map(this.aliases);
    for (const [canonical, alias] of aliases) merged.set(canonical, alias);
    return new McpServiceToolGateway({
      snapshot: this.snapshot,
      executeTool: this.executeTool,
      ...(this.resolveToolApproval
        ? { resolveToolApproval: this.resolveToolApproval }
        : {}),
      toolAliases: merged,
    });
  }

  get serviceId(): string {
    return this.serviceDescriptor.id;
  }

  get service(): ToolServiceDescriptor {
    return this.serviceDescriptor;
  }

  get catalogRevision(): string {
    return this.snapshot.catalogRevision;
  }

  get ownedToolNames(): ReadonlySet<string> {
    return new Set(this.serviceDescriptor.toolNames);
  }

  private canonicalFor(alias: string): string {
    return this.canonicalByAlias.get(alias) ?? alias;
  }

  private aliasFor(canonical: string): string {
    return this.aliases.get(canonical) ?? canonical;
  }

  private async assertCurrent(): Promise<void> {
    await this.snapshot.assertCurrent?.();
  }

  async assessToolRisk(manifest: ToolManifest): Promise<McpToolRiskAssessment> {
    const current = this.byAlias.get(manifest.name);
    if (current !== manifest || !this.callableCanonical.has(this.canonicalFor(manifest.name))) {
      return unknownMcpToolRisk(manifest.mcpAnnotations, 'not-current-tool');
    }
    if (!this.snapshot.assertRiskCurrent) {
      return unknownMcpToolRisk(current.mcpAnnotations, 'untrusted-annotations');
    }
    try {
      await this.snapshot.assertRiskCurrent();
    } catch {
      // Assessment failure must not create a grant or change normal call behavior.
      return unknownMcpToolRisk(current.mcpAnnotations, 'binding-stale');
    }
    return {
      ...assessMcpAnnotations(current.mcpAnnotations, this.snapshot.annotationTrust === true),
      source: {
        serviceId: this.serviceId,
        toolName: this.canonicalFor(manifest.name),
        catalogRevision: this.catalogRevision,
        ...(this.snapshot.bindingKey !== undefined ? { bindingKey: this.snapshot.bindingKey } : {}),
      },
    };
  }

  async listTools(): Promise<readonly ToolManifest[]> {
    await this.assertCurrent();
    return this.visibleAliases;
  }

  async discoverTools(): Promise<ToolDiscoveryResult> {
    await this.assertCurrent();
    const degraded = this.snapshot.degradation !== undefined &&
      this.snapshot.degradation !== 'none' &&
      this.snapshot.degradation !== 'no-resource';
    return {
      tools: this.visibleAliases,
      services: [this.serviceDescriptor],
      notices: degraded ? [{ code: 'mcp-service-degraded' }] : [],
      catalogRevision: this.snapshot.catalogRevision,
    };
  }

  async discloseTools(
    request: ToolDisclosureRequest,
    options?: ToolCallOptions,
  ): Promise<ToolDisclosureResult> {
    try {
      await this.assertCurrent();
      if (options?.signal?.aborted) {
        throw new ToolGatewayError('TOOL_CANCELLED', 'MCP disclosure was cancelled');
      }
      if (request.catalogRevision !== undefined &&
          request.catalogRevision !== this.snapshot.catalogRevision) {
        throw new ToolGatewayError(
          'TOOL_DISCLOSURE_STALE',
          'The trusted MCP catalog changed before disclosure',
        );
      }
      const target = resolveToolDisclosureTarget([this.serviceDescriptor], request);
      const tools = target.toolNames.map((name) => {
        const tool = this.byAlias.get(name);
        if (!tool) {
          throw new ToolGatewayError(
            'TOOL_DISCLOSURE_NOT_AVAILABLE',
            'A declared MCP tool schema is no longer available',
          );
        }
        return tool;
      });
      return { tools, catalogRevision: this.snapshot.catalogRevision };
    } catch (error) {
      return asGatewayError(error);
    }
  }

  async callTool(
    request: ToolCallRequest,
    options?: ToolCallOptions,
  ): Promise<ToolCallResult> {
    try {
      await this.assertCurrent();
      const canonical = this.canonicalFor(request.name);
      if (!this.callableCanonical.has(canonical)) {
        throw new ToolGatewayError(
          'TOOL_NOT_DECLARED',
          `MCP tool is not declared for this run: ${request.name}`,
        );
      }
      const args = parseArguments(request.arguments);
      try {
        const result = await this.executeTool(
          { ...request, name: canonical, arguments: JSON.stringify(args) },
          options,
        );
        await this.assertCurrent();
        return result;
      } catch (error) {
        if (error instanceof ToolApprovalRequiredError &&
            error.approval.autoApprovalEligible === true &&
            error.approval.name !== canonical) {
          throw new ToolGatewayError('TOOL_APPROVAL_STALE', 'The approval does not belong to the current tool');
        }
        if (error instanceof ToolApprovalRequiredError &&
            error.approval.name !== request.name) {
          throw new ToolApprovalRequiredError({
            ...error.approval,
            name: this.aliasFor(canonical),
          });
        }
        return asGatewayError(error, true);
      }
    } catch (error) {
      return asGatewayError(error);
    }
  }

  async resolveApproval(
    approval: ToolApprovalRequest,
    decision: ToolApprovalDecision,
    options?: ToolCallOptions,
  ): Promise<ToolApprovalResolution> {
    try {
      const automaticManifest = options?.autoApprovalManifest;
      if (automaticManifest) {
        if (decision !== 'approved' || approval.autoApprovalEligible !== true ||
            this.byAlias.get(approval.name) !== automaticManifest ||
            automaticManifest.sensitiveResult || approval.dataDisclosure !== undefined ||
            approval.recipient !== undefined || !this.snapshot.assertRiskCurrent ||
            this.snapshot.annotationTrust !== true) {
          throw new ToolGatewayError('TOOL_APPROVAL_STALE', 'The automatic approval binding is no longer current');
        }
        await this.snapshot.assertRiskCurrent();
      } else {
        await this.assertCurrent();
      }
      if (options?.signal?.aborted) {
        throw new ToolGatewayError('TOOL_CANCELLED', 'MCP approval was cancelled');
      }
      if (!this.resolveToolApproval) {
        throw new ToolGatewayError(
          'TOOL_APPROVAL_UNSUPPORTED',
          'The MCP service gateway does not own this approval',
        );
      }
      const canonical = this.canonicalFor(approval.name);
      if (!this.callableCanonical.has(canonical)) {
        throw new ToolGatewayError(
          'TOOL_APPROVAL_STALE',
          'This approval does not belong to the MCP service binding',
        );
      }
      try {
        const result = await this.resolveToolApproval(
          { ...approval, name: canonical },
          decision,
          automaticManifest ? { signal: options?.signal } : options,
        );
        await this.assertCurrent();
        return result;
      } catch (error) {
        return asGatewayError(error, decision === 'approved');
      }
    } catch (error) {
      return asGatewayError(error);
    }
  }
}
