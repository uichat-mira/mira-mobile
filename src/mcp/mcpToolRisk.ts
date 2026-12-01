/** Standard MCP hints are declarations, not execution or disclosure permission. */
export const MCP_RISK_HINTS = [
  'readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint',
] as const;
export type McpRiskHint = typeof MCP_RISK_HINTS[number];
export type McpToolAnnotations = Readonly<Partial<Record<McpRiskHint, boolean>>>;

export interface McpAnnotationEvidence {
  readonly hints: McpToolAnnotations;
  /** Invalid standard fields are retained as diagnostics, not coerced. */
  readonly invalidFields: readonly (McpRiskHint | 'annotations')[];
}

/** Only the four standard booleans are relevant to this engine.
 * Undefined means absent; an empty object is an explicit but incomplete declaration.
 */
export const parseMcpAnnotations = (value: unknown): McpAnnotationEvidence | undefined => {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { hints: {}, invalidFields: ['annotations'] };
  }
  const input = value as Record<string, unknown>;
  const hints: Partial<Record<McpRiskHint, boolean>> = {};
  const invalidFields: (McpRiskHint | 'annotations')[] = [];
  for (const key of MCP_RISK_HINTS) {
    if (!Object.hasOwn(input, key)) continue;
    if (typeof input[key] === 'boolean') hints[key] = input[key];
    else invalidFields.push(key);
  }
  return { hints, invalidFields };
};

export type ToolRiskLevel = 'low' | 'medium' | 'high' | 'unknown';
export type ToolRiskReason =
  | 'read-only'
  | 'closed-additive-write'
  | 'destructive-write'
  | 'open-world-write'
  | 'missing-annotations'
  | 'invalid-annotations'
  | 'untrusted-annotations'
  | 'missing-read-only'
  | 'missing-write-hints'
  | 'binding-stale'
  | 'not-current-tool';

export interface McpToolRiskAssessment {
  readonly level: ToolRiskLevel;
  readonly reason: ToolRiskReason;
  readonly evidence: McpAnnotationEvidence | undefined;
  /** Present only when the assessment belongs to a currently bound definition. */
  readonly source?: {
    readonly serviceId: string;
    readonly toolName: string;
    readonly catalogRevision: string;
    /** Internal opaque identity; not model-visible or approval-log content. */
    readonly bindingKey?: string;
  };
}

export const unknownMcpToolRisk = (
  evidence: McpAnnotationEvidence | undefined,
  reason: ToolRiskReason,
): McpToolRiskAssessment => ({ level: 'unknown', reason, evidence });

/**
 * Rate declared side effects, not data sensitivity or actual service behavior.
 * Trust is a caller-owned decision separate from authenticated identity.
 * MCP's protocol defaults must not synthesize evidence for an approval policy.
 */
export const assessMcpAnnotations = (
  evidence: McpAnnotationEvidence | undefined,
  trusted: boolean,
): McpToolRiskAssessment => {
  if (!evidence) return unknownMcpToolRisk(evidence, 'missing-annotations');
  if (evidence.invalidFields.length > 0) return unknownMcpToolRisk(evidence, 'invalid-annotations');
  if (!trusted) return unknownMcpToolRisk(evidence, 'untrusted-annotations');
  const { readOnlyHint, destructiveHint, openWorldHint } = evidence.hints;
  if (readOnlyHint === true) return { level: 'low', reason: 'read-only', evidence };
  if (readOnlyHint !== false) return unknownMcpToolRisk(evidence, 'missing-read-only');
  if (destructiveHint === true) return { level: 'high', reason: 'destructive-write', evidence };
  if (openWorldHint === true) return { level: 'high', reason: 'open-world-write', evidence };
  if (destructiveHint === false && openWorldHint === false) {
    return { level: 'medium', reason: 'closed-additive-write', evidence };
  }
  return unknownMcpToolRisk(evidence, 'missing-write-hints');
};
