import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import type { ShiyanCaptureStageView, ShiyanCaptureTaskView } from './client/contracts';
import type { useTheme } from '../theme/ThemeContext';
import { fontSize, radius, spacing } from '../theme/tokens';
import {
  retryActionForStage,
  shiyanStageLabel,
  shiyanStageStatusLabel,
  shiyanTaskStatusText,
  stageFailureText,
} from './taskPresentation';

interface ShiyanProcessingProgressProps {
  task: ShiyanCaptureTaskView;
  colors: ReturnType<typeof useTheme>['colors'];
  expanded: boolean;
  retryBusy: boolean;
  onToggle: () => void;
  onRetryStage: (stage: ShiyanCaptureStageView) => void;
}

/** Presentation only: the owning screen/orchestrator retains retry authority. */
export function ShiyanProcessingProgress({
  task,
  colors,
  expanded,
  retryBusy,
  onToggle,
  onRetryStage,
}: ShiyanProcessingProgressProps) {
  const processingComplete = task.stages.every(
    (stage) => stage.status === 'succeeded' || stage.status === 'skipped',
  );

  return (
    <>
    <Pressable
      accessibilityRole="button"
      onPress={() => onToggle()}
      style={[styles.processingSummary, { borderColor: colors.border.default }]}
    >
      <View style={styles.processingCopy}>
        <Text style={[styles.sectionTitle, { color: colors.text.ink }]}>处理进度</Text>
        <Text style={[styles.muted, { color: processingComplete ? colors.text.soft : colors.primary }]}>
          {processingComplete ? '这条记录已经完成处理' : shiyanTaskStatusText(task)}
        </Text>
      </View>
      {expanded ? <ChevronUp size={18} color={colors.text.soft} /> : <ChevronDown size={18} color={colors.text.soft} />}
    </Pressable>

    {expanded ? (
      <View style={styles.stepper}>
        {task.stages.map((stage, index) => {
          const failed = stage.status === 'failed';
          const completed = stage.status === 'succeeded' || stage.status === 'skipped';
          const current = stage.status === 'running';
          const retryAction = retryActionForStage(stage);
          return (
            <View key={stage.stage} style={styles.stepItem}>
              <View style={styles.stepRail}>
                <View style={[styles.stepDot, { backgroundColor: failed ? colors.status.error : completed ? colors.primary : current ? colors.primary : colors.border.default }]} />
                {index < task.stages.length - 1 ? <View style={[styles.stepLine, { backgroundColor: completed ? colors.primary : colors.border.default }]} /> : null}
              </View>
              <View style={styles.stepBody}>
                <Text style={[styles.stageTitle, { color: failed ? colors.status.error : colors.text.ink }]}>{shiyanStageLabel(stage.stage)}</Text>
                <Text style={[styles.muted, { color: failed ? colors.status.error : current ? colors.primary : colors.text.soft }]}>
                  {shiyanStageStatusLabel(stage.status)}{stage.retryCount > 0 ? ` · 已重试 ${stage.retryCount} 次` : ''}
                </Text>
                {failed && stageFailureText(stage) ? <Text style={[styles.failureText, { color: colors.status.error }]}>{stageFailureText(stage)}</Text> : null}
                {retryAction === 'transcribe' || retryAction === 'organize' ? (
                  <Pressable accessibilityRole="button" disabled={retryBusy} accessibilityState={{ disabled: retryBusy }} onPress={() => onRetryStage(stage)} style={styles.compactButton}>
                    <Text style={[styles.buttonText, { color: colors.primary }]}>{retryAction === 'transcribe' ? '重试转写' : '重试整理'}</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          );
        })}
      </View>
    ) : null}


    </>
  );
}

const styles = StyleSheet.create({
  processingSummary: {
    minHeight: 64,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.sm,
  },
  processingCopy: { flex: 1, gap: 2 },
  stepper: { gap: spacing.sm },
  stepItem: { flexDirection: 'row', minHeight: 58 },
  stepRail: { width: 24, alignItems: 'center' },
  stepDot: { width: 10, height: 10, borderRadius: radius.full, marginTop: 4 },
  stepLine: { width: 2, flex: 1, marginVertical: 3 },
  stepBody: { flex: 1, gap: 2, paddingBottom: spacing.sm },
  sectionTitle: { fontSize: fontSize.bodyMd, fontWeight: '700' },
  muted: { fontSize: fontSize.caption, lineHeight: 19 },
  buttonText: { fontSize: fontSize.button, fontWeight: '600' },
  stageTitle: { fontSize: fontSize.button, fontWeight: '600' },
  failureText: { fontSize: fontSize.caption, lineHeight: 19 },
  compactButton: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
});
