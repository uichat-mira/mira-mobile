import type { McpAnnotationEvidence, McpToolRiskAssessment } from '../mcp/mcpToolRisk';

/**
 * Trusted declaration that a tool result contains data owned by a real service
 * instance. It binds the existing per-call disclosure approval and history
 * protection to that trusted origin plus the canonical service tool, so a
 * Mobile alias cannot change the protection. It is never derived from model
 * text, tool-name prefixes or result content.
 */
export interface ToolSensitiveResultPolicy {
  /** Opaque identity of the trusted service instance that owns the result. */
  serviceId: string;
  /** Canonical service tool name; a model-visible alias never replaces it. */
  toolName: string;
  /** Display-only data kind used in approval copy, never for access decisions. */
  kind: string;
}

export interface ToolManifest {
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
  /** Standard wire hints, never a grant, approval or cached risk decision. */
  readonly mcpAnnotations?: McpAnnotationEvidence;
  destructive?: boolean;
  requiresApproval?: boolean;
  /**
   * Private data that requires the existing explicit disclosure approval before
   * results reach a model or persistent memory. It never filters tools or
   * authorizes later calls.
   */
  sensitiveResult?: ToolSensitiveResultPolicy;
}

/**
 * A trusted adapter's semantic grouping of real tools. Mobile display code must
 * not invent these groups for a service that did not declare them.
 */
export interface ToolCapabilityDescriptor {
  /** Stable within its service. */
  id: string;
  name: string;
  description?: string;
  /** Real tool names declared by the owning service. */
  toolNames: readonly string[];
}

/**
 * A trusted service/environment declaration. `toolNames` may include tools
 * whose schemas are still deferred; disclosure only changes what Pi can see,
 * never execution authority or approval.
 */
export interface ToolServiceDescriptor {
  /** Stable source identity for this run; do not derive it from model text. */
  id: string;
  name: string;
  description?: string;
  toolNames: readonly string[];
  /** Absent or empty means the adapter has no semantic capability grouping. */
  capabilities?: readonly ToolCapabilityDescriptor[];
}

export interface ToolCallRequest {
  callId: string;
  name: string;
  arguments: string;
}

export interface ToolCallResult {
  content: string;
  /**
   * The tool ran and returned a failure result. This is the standard MCP
   * `isError` marker: the model sees `content` as an error result and may fix
   * arguments, choose another tool or summarize partial success. It never means
   * the call succeeded, and it does not by itself end the Agent run.
   */
  isError?: boolean;
  /** An Agent-requested Host discovery is shown as a deterministic clarification. */
  hostSelectionRequired?: boolean;
  /** Fresh, authorized candidates, re-checked when the model requests discovery. */
  hostCandidates?: readonly ToolDiscoveryHostCandidate[];
  /** Verified run-bound tools exposed only after the model explicitly discovers a single Host. */
  refreshedTools?: readonly ToolManifest[];
  /** Trusted service/capability catalog for `refreshedTools`, when it changed. */
  refreshedServices?: readonly ToolServiceDescriptor[];
  /** Opaque adapter revision that must be echoed by later disclosures. */
  refreshedCatalogRevision?: string;
}

/** Model-visible, read-only entry for finding an authorized Mira Desktop. */
export const DESKTOP_HOST_DISCOVERY_TOOL = 'mira_desktop_hosts';

/**
 * Mobile-owned, read-only entry for loading real tool definitions from a
 * trusted service/capability catalog. It cannot execute a tool or grant access.
 */
export const TOOL_DISCLOSURE_TOOL = 'mira_tools_disclose';

export interface ToolDisclosureRequest {
  serviceId: string;
  capabilityId?: string;
  toolNames?: readonly string[];
  /** Must equal the catalog revision supplied with the current discovery. */
  catalogRevision?: string;
}

export interface ToolDisclosureResult {
  tools: readonly ToolManifest[];
  /** Adapter revision after disclosure; omitted when unchanged. */
  catalogRevision?: string;
}

export interface ToolCallOptions {
  signal?: AbortSignal;
  /**
   * Trusted model recipient for a sensitive-result disclosure. It comes from
   * run configuration, never from the model, and is part of the per-call
   * disclosure permit.
   */
  disclosureRecipient?: string;
  /** Internal exact manifest of a policy-approved call; recheck its binding at resolution. */
  autoApprovalManifest?: ToolManifest;
}

export interface ToolApprovalRequest {
  invocationId: string;
  callId: string;
  name: string;
  arguments: string;
  message: string;
  scope?: string;
  /** Opt-in only by the trusted local approval owner. Never a server/wire hint.
   * Mandatory Host/server and data disclosure approvals cannot opt in. */
  autoApprovalEligible?: true;
  /**
   * Present only for per-call sensitive-data disclosure. Approval resolution
   * must match this exact trusted service/canonical-tool identity.
   */
  dataDisclosure?: ToolSensitiveResultPolicy;
  /** Trusted recipient shown in the approval copy; never model text. */
  recipient?: string;
}

export type ToolApprovalDecision = 'approved' | 'rejected';

/**
 * Non-fatal findings from tool discovery. These must be user-visible so a
 * partially available toolset is never presented as complete.
 */
export type ToolDiscoveryNoticeCode =
  | 'toolset-degraded'
  | 'cloud-tools-unavailable'
  | 'cloud-tools-unauthorized'
  | 'cloud-tools-session-invalid'
  | 'cloud-tools-host-ambiguous'
  | 'mcp-service-degraded';

export interface ToolDiscoveryNotice {
  code: ToolDiscoveryNoticeCode;
}

/**
 * Real, server-owned Cloud Desktop Host identities exposed to the Local Agent
 * only when a tool run must ask the user to choose a target. Transport rooms,
 * tickets and credentials are never part of this projection.
 */
export interface ToolDiscoveryHostCandidate {
  hostId: string;
  name: string | null;
  toolNames: readonly string[];
}

export interface ToolDiscoveryResult {
  tools: readonly ToolManifest[];
  notices: readonly ToolDiscoveryNotice[];
  /**
   * Present only when multiple usable Hosts remain after real reachability and
   * grant checks. The Local Agent must ask instead of guessing.
   */
  hostCandidates?: readonly ToolDiscoveryHostCandidate[];
  /** Trusted service/capability catalog. Omit when the adapter has none. */
  services?: readonly ToolServiceDescriptor[];
  /** Opaque adapter revision that later disclosures must echo. */
  catalogRevision?: string;
}

export type ToolApprovalResolution =
  | { status: 'completed'; result: ToolCallResult }
  | { status: 'rejected' };

export class ToolApprovalRequiredError extends Error {
  constructor(public readonly approval: ToolApprovalRequest) {
    super(approval.message);
    this.name = 'ToolApprovalRequiredError';
  }
}

export class ToolGatewayError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable?: boolean,
    public readonly suggestedAction?: string | null,
  ) {
    super(message);
    this.name = 'ToolGatewayError';
  }
}

/** A completed, failed read-only operation that leaves the run usable.
 * Only a trusted executor can classify its own expected failures this way. */
export class RecoverableToolCallError extends ToolGatewayError {}

/**
 * Protocol-neutral boundary for approved remote tools. The concrete transport
 * stays behind an adapter; model/provider credentials never enter this contract.
 */
export interface ToolGatewayClient {
  listTools(signal?: AbortSignal): Promise<readonly ToolManifest[]>;
  /** Reassess an exact live MCP manifest via its owning binding, not by name alone. */
  assessToolRisk?(manifest: ToolManifest): Promise<McpToolRiskAssessment>;
  /**
   * Discovery with partial-availability information. Gateways that can degrade
   * (for example local tools staying usable while the Host is unreachable)
   * implement this; callers fall back to `listTools()` when absent.
   */
  discoverTools?(signal?: AbortSignal): Promise<ToolDiscoveryResult>;
  /**
   * Loads schemas for tools already declared by the trusted service catalog.
   * The model may skip this call for tools it already sees. Implementations
   * must reject undeclared names, stale catalog revisions and lost authority;
   * the returned schemas stay owned by the original gateway/adapter.
   */
  discloseTools?(
    request: ToolDisclosureRequest,
    options?: ToolCallOptions,
  ): Promise<ToolDisclosureResult>;
  callTool(
    request: ToolCallRequest,
    options?: ToolCallOptions,
  ): Promise<ToolCallResult>;
  resolveApproval?(
    approval: ToolApprovalRequest,
    decision: ToolApprovalDecision,
    options?: ToolCallOptions,
  ): Promise<ToolApprovalResolution>;
}
