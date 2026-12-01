jest.mock('mira-release-channel', () => ({ releaseChannel: 'prod' }));

import {
  DEFAULT_TOOL_AUTO_APPROVAL_THRESHOLD,
  TOOL_AUTO_APPROVAL_THRESHOLDS,
  createToolAutoApprovalPolicy,
  isToolAutoApprovalSettingVisible,
  isToolAutoApprovalThreshold,
  toolAutoApprovalCoversRisk,
  type ToolAutoApprovalThreshold,
} from './toolAutoApproval';
import type { ToolRiskLevel } from '../mcp/mcpToolRisk';

const allRiskLevels: readonly ToolRiskLevel[] = ['unknown', 'low', 'medium', 'high'];
const orderedThresholds: readonly ToolAutoApprovalThreshold[] = ['off', 'low', 'medium', 'high'];

describe('toolAutoApproval', () => {
  it('defaults to off and accepts only the four stable thresholds', () => {
    expect(DEFAULT_TOOL_AUTO_APPROVAL_THRESHOLD).toBe('off');
    for (const threshold of orderedThresholds) {
      expect(isToolAutoApprovalThreshold(threshold)).toBe(true);
    }
    for (const invalid of ['minimal', 'critical', '', 0, null, undefined, {}]) {
      expect(isToolAutoApprovalThreshold(invalid)).toBe(false);
    }
  });

  it('cumulatively covers known risks at or below the selected ceiling', () => {
    const expectations: Record<ToolAutoApprovalThreshold, Record<ToolRiskLevel, boolean>> = {
      off: { unknown: false, low: false, medium: false, high: false },
      low: { unknown: false, low: true, medium: false, high: false },
      medium: { unknown: false, low: true, medium: true, high: false },
      high: { unknown: false, low: true, medium: true, high: true },
    };

    for (const threshold of orderedThresholds) {
      for (const level of allRiskLevels) {
        expect(toolAutoApprovalCoversRisk(threshold, level)).toBe(
          expectations[threshold][level],
        );
      }
    }
  });

  it('never lets unknown risk be auto-approved by any threshold', () => {
    for (const threshold of orderedThresholds) {
      expect(createToolAutoApprovalPolicy(threshold).autoApproves('unknown')).toBe(false);
    }
  });

  it('raises authorization monotonically as the threshold increases', () => {
    for (const level of allRiskLevels) {
      let previouslyApproved = false;
      for (const threshold of orderedThresholds) {
        const approved = toolAutoApprovalCoversRisk(threshold, level);
        if (previouslyApproved) expect(approved).toBe(true);
        previouslyApproved = approved;
      }
    }
  });

  it('does not expose an ineffective policy to production users', () => {
    expect(isToolAutoApprovalSettingVisible()).toBe(false);
    expect(TOOL_AUTO_APPROVAL_THRESHOLDS.map((option) => option.id)).toEqual(
      orderedThresholds,
    );
  });
});
