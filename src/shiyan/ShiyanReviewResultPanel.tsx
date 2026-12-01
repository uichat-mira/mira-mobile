import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ThemeColors } from '../theme/palette';
import { fontSize, radius, spacing } from '../theme/tokens';
import type { ShiyanReviewResult } from './taskReviewPresentation';

export type ShiyanReviewTab = 'organized' | 'transcript';

interface ShiyanReviewResultPanelProps {
  contentTab: ShiyanReviewTab;
  reviewResult: ShiyanReviewResult | null;
  contentUnavailable: boolean;
  colors: ThemeColors;
  onSelectTab: (tab: ShiyanReviewTab) => void;
}

/** Result priority is owned by selectShiyanReviewResult, not this view. */
export function ShiyanReviewResultPanel({
  contentTab, reviewResult, contentUnavailable, colors, onSelectTab,
}: ShiyanReviewResultPanelProps) {
  return (
    <>
      <View style={[styles.tabBar, { borderBottomColor: colors.border.default }]}>
        {(['organized', 'transcript'] as const).map((tab) => (
          <Pressable key={tab} onPress={() => onSelectTab(tab)} style={[styles.tab, contentTab === tab && { borderBottomColor: colors.primary }]}>
            <Text style={[styles.tabText, { color: contentTab === tab ? colors.primary : colors.text.soft }]}>{tab === 'organized' ? '整理稿' : '原文'}</Text>
          </Pressable>
        ))}
      </View>

      {contentTab === 'organized' && reviewResult ? (
        <View
          style={[
            styles.resultCard,
            { backgroundColor: colors.bg.card, borderColor: colors.border.default },
          ]}
        >
          <Text selectable style={[styles.resultText, { color: colors.text.base }]}>
            {reviewResult.markdown}
          </Text>
          <Text style={[styles.resultMeta, { color: colors.text.soft }]}>
            {reviewResult.supportingText}
          </Text>
        </View>
      ) : contentTab === 'organized' ? (
        <View
          style={[
            styles.pendingResult,
            { backgroundColor: colors.bg.card, borderColor: colors.border.default },
          ]}
        >
          <Text style={[styles.stageTitle, { color: colors.text.ink }]}>整理稿尚未生成</Text>
          <Text style={[styles.muted, { color: colors.text.soft }]}>
            {contentUnavailable
              ? '整理内容暂时读取失败；已有原文和任务状态仍可继续查看。'
              : '处理完成后会在这里显示整理结果。'}
          </Text>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  tabBar: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, alignItems: 'center', paddingVertical: spacing.sm, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  tabText: { fontSize: fontSize.button, fontWeight: '600' },
  resultCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.md,
  },
  resultText: { fontSize: fontSize.md, lineHeight: 24 },
  resultMeta: { fontSize: fontSize.captionUppercase, lineHeight: 18 },
  pendingResult: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  stageTitle: { fontSize: fontSize.button, fontWeight: '600' },
  muted: { fontSize: fontSize.caption, lineHeight: 19 },
});
