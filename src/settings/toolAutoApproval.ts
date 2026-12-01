import { releaseChannel } from 'mira-release-channel';
import type { ToolRiskLevel } from '../mcp/mcpToolRisk';

/**
 * Global ceiling for Mobile-owned tool approvals.
 *
 * Each level cumulatively covers known risks at or below its rank. `unknown` is
 * never included: missing or untrusted risk evidence still needs the user.
 * This only decides whether Mobile may skip its own confirmation; it never
 * grants a tool, widens disclosure, or changes Host/Gateway authority.
 */
export type ToolAutoApprovalThreshold = 'off' | 'low' | 'medium' | 'high';

export interface ToolAutoApprovalThresholdOption {
  id: ToolAutoApprovalThreshold;
  label: string;
  description: string;
}

export const TOOL_AUTO_APPROVAL_THRESHOLDS: readonly ToolAutoApprovalThresholdOption[] = [
  {
    id: 'off',
    label: '关闭（默认）',
    description: '需要审批的操作仍由你确认。',
  },
  {
    id: 'low',
    label: '低风险',
    description: '仅自动通过低风险操作。',
  },
  {
    id: 'medium',
    label: '中风险',
    description: '自动通过中风险及低风险操作。',
  },
  {
    id: 'high',
    label: '高风险',
    description: '自动通过高风险及以下操作。',
  },
];

export const DEFAULT_TOOL_AUTO_APPROVAL_THRESHOLD: ToolAutoApprovalThreshold = 'off';

export const isToolAutoApprovalThreshold = (
  value: unknown,
): value is ToolAutoApprovalThreshold =>
  typeof value === 'string' &&
  TOOL_AUTO_APPROVAL_THRESHOLDS.some((option) => option.id === value);

/**
 * Whether the selected ceiling covers a known risk level. Higher thresholds can
 * only add levels, so off -> low -> medium -> high is monotonic.
 */
export const toolAutoApprovalCoversRisk = (
  threshold: ToolAutoApprovalThreshold,
  level: ToolRiskLevel,
): boolean => {
  const riskRank = TOOL_AUTO_APPROVAL_THRESHOLDS.findIndex(option => option.id === level);
  return riskRank > 0 && riskRank <= TOOL_AUTO_APPROVAL_THRESHOLDS.findIndex(option => option.id === threshold);
};

export interface ToolAutoApprovalPolicy {
  readonly threshold: ToolAutoApprovalThreshold;
  /**
   * E3 decision input. True only when Mobile may skip its own approval for this
   * exact risk result; false always includes `unknown`, `off`, and narrower
   * thresholds.
   */
  readonly autoApproves: (level: ToolRiskLevel) => boolean;
}

export const createToolAutoApprovalPolicy = (
  threshold: ToolAutoApprovalThreshold,
): ToolAutoApprovalPolicy => ({
  threshold,
  autoApproves: (level) => toolAutoApprovalCoversRisk(threshold, level),
});

/**
 * No production adapter currently owns an explicitly delegable approval with
 * trusted risk evidence. Keep this internal until a real eligible path exists.
 */
export const isToolAutoApprovalSettingVisible = (): boolean => releaseChannel !== 'prod';
