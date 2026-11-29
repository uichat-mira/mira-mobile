import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { ThemeColors } from '../theme/palette';
import { fontSize, radius, sizing, spacing } from '../theme/tokens';

interface ShiyanFinalDraftEditorProps {
  markdown: string;
  saving: boolean;
  colors: ThemeColors;
  onChangeMarkdown: (value: string) => void;
  onClose: () => void;
  onSave: () => void;
}

/**
 * Presentation only. Seed, dirty state, pending save, candidate adoption,
 * confirmation and navigation guards remain owned by orchestration/screen.
 */
export function ShiyanFinalDraftEditor({
  markdown, saving, colors, onChangeMarkdown, onClose, onSave,
}: ShiyanFinalDraftEditorProps) {
  return (
      <View
        style={[
          styles.editorPanel,
          { backgroundColor: colors.bg.card, borderColor: colors.border.default },
        ]}
      >
        <View style={styles.sectionHeaderRow}>
          <View>
            <Text style={[styles.sectionTitle, { color: colors.text.ink }]}>最终编辑</Text>
            <Text style={[styles.muted, { color: colors.text.soft }]}>保存后立即成为当前最终稿</Text>
          </View>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.compactButton}>
            <Text style={[styles.buttonText, { color: colors.text.soft }]}>关闭</Text>
          </Pressable>
        </View>
        <TextInput
          value={markdown}
          onChangeText={onChangeMarkdown}
          multiline
          textAlignVertical="top"
          placeholder="在这里完成最终人工编辑"
          placeholderTextColor={colors.text.soft}
          style={[
            styles.finalInput,
            {
              color: colors.text.ink,
              backgroundColor: colors.bg.canvas,
              borderColor: colors.border.default,
            },
          ]}
        />
        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={onSave}
          style={({ pressed }) => [
            styles.primaryButton,
            {
              backgroundColor: pressed ? colors.primaryActive : colors.primary,
              opacity: saving ? 0.6 : 1,
            },
          ]}
        >
          <Text style={[styles.buttonText, { color: colors.onPrimary }]}>
            {saving ? '正在保存' : '保存最终稿'}
          </Text>
        </Pressable>
      </View>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontSize: fontSize.bodyMd, fontWeight: '700' },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  editorPanel: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.md,
  },
  finalInput: {
    minHeight: 240,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    padding: spacing.md,
    fontSize: fontSize.button,
    lineHeight: 22,
  },
  primaryButton: {
    minHeight: 48,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  muted: { fontSize: fontSize.caption, lineHeight: 19 },
  buttonText: { fontSize: fontSize.button, fontWeight: '600' },
  compactButton: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
});
