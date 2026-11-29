import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useTheme } from '../theme/ThemeContext';
import { radius, spacing } from '../theme/tokens';

export function ThinkingIndicator({ color }: { color: string }) {
  const dots = useRef([
    new Animated.Value(0.35),
    new Animated.Value(0.35),
    new Animated.Value(0.35),
  ]).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.stagger(
        140,
        dots.map((dot) =>
          Animated.sequence([
            Animated.timing(dot, {
              toValue: 1,
              duration: 280,
              easing: Easing.out(Easing.ease),
              useNativeDriver: true,
            }),
            Animated.timing(dot, {
              toValue: 0.35,
              duration: 420,
              easing: Easing.in(Easing.ease),
              useNativeDriver: true,
            }),
          ]),
        ),
      ),
    );
    animation.start();
    return () => animation.stop();
  }, [dots]);

  return (
    <View style={styles.thinkingIndicator} accessibilityLabel="Mira 正在回复">
      {dots.map((opacity, index) => (
        <Animated.View
          key={index}
          style={[styles.thinkingDot, { backgroundColor: color, opacity }]}
        />
      ))}
    </View>
  );
}

export function MessageHistorySkeleton({
  colors,
}: {
  colors: ReturnType<typeof useTheme>['colors'];
}) {
  const opacity = useRef(new Animated.Value(0.55)).current;
  const { height } = useWindowDimensions();

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 1,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0.55,
          duration: 700,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [opacity]);

  return (
    <View
      style={[
        styles.historySkeleton,
        { minHeight: Math.max(460, height * 0.62) },
      ]}
      accessibilityLabel="正在加载聊天记录"
      accessibilityRole="progressbar"
    >
      <Animated.View
        style={[
          styles.skeletonHeader,
          { backgroundColor: colors.bg.bubble, opacity },
        ]}
      >
        <View style={[styles.skeletonLine, { backgroundColor: colors.border.default, width: '38%' }]} />
        <View style={[styles.skeletonLine, styles.skeletonTitleLine, { backgroundColor: colors.border.default, width: '72%' }]} />
        <View style={[styles.skeletonLine, { backgroundColor: colors.border.default, width: '52%' }]} />
      </Animated.View>
      <Animated.View
        style={[
          styles.skeletonSection,
          { backgroundColor: colors.bg.soft, opacity },
        ]}
      >
        <View style={styles.skeletonSectionHeader}>
          <View style={[styles.skeletonLine, { backgroundColor: colors.border.default, width: '30%' }]} />
          <View style={[styles.skeletonLine, { backgroundColor: colors.border.default, width: '16%' }]} />
        </View>
        <View style={styles.skeletonRow}>
          <View style={[styles.skeletonIcon, { backgroundColor: colors.border.default }]} />
          <View style={styles.skeletonRowContent}>
            <View style={[styles.skeletonLine, { backgroundColor: colors.border.default, width: '68%' }]} />
            <View style={[styles.skeletonLine, { backgroundColor: colors.border.default, width: '88%' }]} />
          </View>
        </View>
        <View style={styles.skeletonRow}>
          <View style={[styles.skeletonIcon, { backgroundColor: colors.border.default }]} />
          <View style={styles.skeletonRowContent}>
            <View style={[styles.skeletonLine, { backgroundColor: colors.border.default, width: '54%' }]} />
            <View style={[styles.skeletonLine, { backgroundColor: colors.border.default, width: '76%' }]} />
          </View>
        </View>
      </Animated.View>
      <Animated.View
        style={[
          styles.skeletonBody,
          { backgroundColor: colors.bg.bubble, opacity },
        ]}
      >
        <View style={[styles.skeletonLine, { backgroundColor: colors.border.default, width: '34%' }]} />
        <View style={[styles.skeletonLine, styles.skeletonTitleLine, { backgroundColor: colors.border.default, width: '58%' }]} />
        <View style={[styles.skeletonParagraphLine, { backgroundColor: colors.border.default, width: '100%' }]} />
        <View style={[styles.skeletonParagraphLine, { backgroundColor: colors.border.default, width: '92%' }]} />
        <View style={[styles.skeletonParagraphLine, { backgroundColor: colors.border.default, width: '67%' }]} />
      </Animated.View>
      <View style={[styles.skeletonSpacer, { minHeight: Math.max(0, height * 0.12) }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  historySkeleton: {
    justifyContent: 'flex-start',
    gap: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xl,
  },
  skeletonHeader: {
    minHeight: 112,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  skeletonSection: {
    minHeight: 176,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.md,
  },
  skeletonSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  skeletonRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  skeletonIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
  },
  skeletonRowContent: {
    flex: 1,
    gap: spacing.sm,
  },
  skeletonBody: {
    minHeight: 150,
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  skeletonSpacer: { flex: 1 },
  skeletonLine: { height: 10, borderRadius: radius.full },
  skeletonTitleLine: { height: 16 },
  skeletonParagraphLine: { height: 12, borderRadius: radius.full },
  thinkingIndicator: {
    minHeight: 28,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  thinkingDot: { width: 6, height: 6, borderRadius: 3 },
});
