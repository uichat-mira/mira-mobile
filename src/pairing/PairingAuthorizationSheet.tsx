import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { KeyRound, ShieldCheck } from 'lucide-react-native';
import type { useTheme } from '../theme/ThemeContext';
import { fontSize, radius, sizing, spacing } from '../theme/tokens';

interface PairingAuthorizationSheetProps {
  visible: boolean;
  busy: boolean;
  title: string;
  message: string;
  primaryVisible: boolean;
  primaryDisabled: boolean;
  primaryLabel: string;
  dismissText: string;
  dismissAccessibilityLabel: string;
  colors: ReturnType<typeof useTheme>['colors'];
  onStart: () => void;
  onClose: () => void;
}

/**
 * Presentational only: pairing state, claim authority, retry eligibility and
 * credentials stay with HostConfigScreen/useRemotePairing.
 */
export function PairingAuthorizationSheet({
  visible,
  busy,
  title,
  message,
  primaryVisible,
  primaryDisabled,
  primaryLabel,
  dismissText,
  dismissAccessibilityLabel,
  colors,
  onStart,
  onClose,
}: PairingAuthorizationSheetProps) {
  return (
        <Modal
          visible={visible}
          transparent
          animationType="slide"
          statusBarTranslucent
          onRequestClose={onClose}
        >
          <View style={styles.sheetRoot}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭 Mira 授权"
              disabled={busy}
              onPress={onClose}
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: colors.overlay },
              ]}
            />
            <SafeAreaView
              edges={['bottom']}
              style={[
                styles.authorizationSheet,
                { backgroundColor: colors.bg.elevated },
              ]}
            >
              <View style={[styles.sheetHandle, { backgroundColor: colors.border.default }]} />
              <View style={styles.sheetHeading}>
                <View
                  style={[
                    styles.sheetIcon,
                    { backgroundColor: colors.bg.soft },
                  ]}
                >
                  <ShieldCheck size={22} color={colors.primary} />
                </View>
                <View style={styles.sheetHeadingText}>
                  <Text style={[styles.sheetTitle, { color: colors.text.ink }]}>Mira 授权</Text>
                  <Text style={[styles.sheetStatus, { color: colors.text.muted }]}> 
                    {title}
                  </Text>
                </View>
              </View>
  
              <Text style={[styles.sheetMessage, { color: colors.text.base }]}> 
                {message}
              </Text>
  
              {primaryVisible ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={primaryLabel}
                  disabled={primaryDisabled}
                  onPress={onStart}
                  style={({ pressed }) => [
                    styles.authorizationPrimaryBtn,
                    {
                      backgroundColor: primaryDisabled
                        ? colors.primaryDisabled
                        : colors.primary,
                    },
                    pressed && !primaryDisabled
                      ? { backgroundColor: colors.primaryActive }
                      : null,
                  ]}
                >
                  {busy ? (
                    <ActivityIndicator size="small" color={colors.onPrimary} />
                  ) : (
                    <KeyRound size={18} color={colors.onPrimary} />
                  )}
                  <Text
                    style={[
                      styles.authorizationPrimaryText,
                      { color: colors.onPrimary },
                    ]}
                  >
                    {primaryLabel}
                  </Text>
                </Pressable>
              ) : null}
  
              {!busy ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={dismissAccessibilityLabel}
                  onPress={onClose}
                  style={({ pressed }) => [
                    styles.authorizationCancelBtn,
                    pressed && { backgroundColor: colors.bg.soft },
                  ]}
                >
                  <Text style={[styles.authorizationCancelText, { color: colors.text.muted }]}> 
                    {dismissText}
                  </Text>
                </Pressable>
              ) : null}
            </SafeAreaView>
          </View>
        </Modal>
  );
}

const styles = StyleSheet.create({
  sheetRoot: { flex: 1, justifyContent: 'flex-end' },
  authorizationSheet: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
  },
  sheetHandle: {
    width: 36,
    height: 4,
    borderRadius: radius.full,
    alignSelf: 'center',
    marginBottom: spacing.xl,
  },
  sheetHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  sheetIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetHeadingText: { flex: 1 },
  sheetTitle: { fontSize: fontSize.titleLg, fontWeight: '700' },
  sheetStatus: {
    fontSize: fontSize.caption,
    lineHeight: 18,
    marginTop: spacing.xs,
  },
  sheetMessage: {
    fontSize: fontSize.md,
    lineHeight: 23,
    marginTop: spacing.lg,
  },
  authorizationPrimaryBtn: {
    minHeight: 50,
    marginTop: spacing.xl,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  authorizationPrimaryText: { fontSize: fontSize.md, fontWeight: '700' },
  authorizationCancelBtn: {
    minHeight: sizing.touchTarget,
    marginTop: spacing.sm,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  authorizationCancelText: { fontSize: fontSize.button, fontWeight: '600' },
});
