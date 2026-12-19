import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Cloud, RefreshCw, ShieldCheck } from 'lucide-react-native';
import {
  CLOUD_APP_ENTRY_FALLBACK_NAME,
  projectCloudAppEntry,
} from '../cloud/cloudAppEntry';
import { useCloudAccountStore } from '../cloud/cloudAccountStore';
import {
  CLOUD_PI_BINDING_URL,
  cloudPiCredentialBroker,
  type CloudPiBindingState,
} from '../cloud/cloudPiCredentials';
import { useTheme } from '../theme/ThemeContext';
import { fontSize, radius, spacing } from '../theme/tokens';
import { CloudActionButton } from './CloudAccountUi';

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

/**
 * The single Mira ID (Mira Cloud) authorization entry for the cloud
 * application. The drawer entry stays visible; this section owns the browser
 * authorization handoff and re-reads the authoritative directory on return.
 */
export function CloudAppAuthorizationSection() {
  const { colors } = useTheme();
  const status = useCloudAccountStore(state => state.status);
  const accountId = useCloudAccountStore(state => state.account?.id ?? null);
  const [binding, setBinding] = useState<CloudPiBindingState | null>(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const appStateRef = useRef(AppState.currentState);
  const authorizationAttemptedRef = useRef(false);

  const checkBinding = useCallback(async (force: boolean) => {
    setChecking(true);
    try {
      const next = await cloudPiCredentialBroker.resolveBinding(force);
      setBinding(next);
      if (next.status === 'bound') {
        authorizationAttemptedRef.current = false;
        setMessage(null);
      } else if (
        force &&
        authorizationAttemptedRef.current &&
        next.status === 'not_bound'
      ) {
        setMessage('授权未完成，请确认已在浏览器中同意授权，然后重新检查。');
      } else if (next.status !== 'not_bound') {
        setMessage(null);
      }
    } catch (error) {
      setBinding({
        status: 'unavailable',
        message: errorMessage(
          error,
          '暂时无法确认烤派授权状态，请检查网络或稍后重试。',
        ),
        retryable: true,
      });
    } finally {
      setChecking(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (status !== 'signed_in' || !accountId) return;
      void checkBinding(true);
    }, [accountId, checkBinding, status]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextState => {
      const previous = appStateRef.current;
      appStateRef.current = nextState;
      if (
        nextState === 'active' &&
        previous !== 'active' &&
        useCloudAccountStore.getState().status === 'signed_in'
      ) {
        void checkBinding(true);
      }
    });
    return () => subscription.remove();
  }, [checkBinding]);

  const handleAuthorize = useCallback(async () => {
    authorizationAttemptedRef.current = true;
    setMessage('已在系统浏览器打开 Mira ID 授权页；完成授权后返回 Mira，会自动复查。');
    try {
      await Linking.openURL(CLOUD_PI_BINDING_URL);
    } catch (error) {
      setMessage(errorMessage(error, '无法打开 Mira ID 授权页面，请稍后重试。'));
    }
  }, []);

  if (status !== 'signed_in' || !accountId) return null;

  const bound = binding?.status === 'bound';
  const appTitle =
    (bound ? projectCloudAppEntry(binding)?.title : null) ??
    CLOUD_APP_ENTRY_FALLBACK_NAME;
  const statusLabel =
    checking && binding === null
      ? '正在检查授权…'
      : bound
        ? '已授权'
        : binding?.status === 'unavailable'
          ? '暂时无法确认'
          : '未授权';

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={[styles.sectionTitle, { color: colors.text.ink }]}>
          云端应用
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="刷新烤派授权"
          onPress={() => void checkBinding(true)}
          style={({ pressed }) => [styles.iconButton, pressed && { opacity: 0.7 }]}
        >
          <RefreshCw size={18} color={colors.text.muted} strokeWidth={1.9} />
        </Pressable>
      </View>
      <View
        style={[
          styles.card,
          { backgroundColor: colors.bg.card, borderColor: colors.border.default },
        ]}
      >
        <View style={styles.cardTitleRow}>
          <View style={[styles.avatar, { backgroundColor: colors.bg.soft }]}>
            {bound ? (
              <ShieldCheck size={22} color={colors.status.success} strokeWidth={1.9} />
            ) : (
              <Cloud size={22} color={colors.primary} strokeWidth={1.9} />
            )}
          </View>
          <View style={styles.cardText}>
            <Text style={[styles.appTitle, { color: colors.text.ink }]}>
              {appTitle}
            </Text>
            <Text
              style={[
                styles.statusText,
                { color: bound ? colors.status.success : colors.text.muted },
              ]}
            >
              {statusLabel}
            </Text>
          </View>
        </View>
        <Text style={[styles.description, { color: colors.text.soft }]}>
          {bound
            ? '已通过 Mira ID 授权，侧边抽屉会显示烤派入口。'
            : '使用 Mira ID 账号授权烤派访问多轮对话与跨设备记忆。'}
        </Text>
        {binding?.status === 'unavailable' ? (
          <Text style={[styles.description, { color: colors.status.warning }]}>
            {binding.message}
          </Text>
        ) : null}
        {message ? (
          <Text style={[styles.description, { color: colors.status.warning }]}>
            {message}
          </Text>
        ) : null}
        {checking && binding === null ? (
          <ActivityIndicator color={colors.primary} />
        ) : null}
        {binding?.status === 'not_bound' ? (
          <CloudActionButton
            icon={ShieldCheck}
            label="去 Mira ID 授权烤派"
            onPress={() => void handleAuthorize()}
            disabled={checking}
          />
        ) : null}
        {binding?.status === 'unavailable' && binding.retryable ? (
          <CloudActionButton
            icon={RefreshCw}
            label="重试检查烤派授权"
            tone="secondary"
            onPress={() => void checkBinding(true)}
            disabled={checking}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.md },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: { fontSize: fontSize.titleMd, fontWeight: '700' },
  iconButton: { padding: spacing.xs },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.md,
  },
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardText: { flex: 1, gap: spacing.xs },
  appTitle: { fontSize: fontSize.titleMd, fontWeight: '700' },
  statusText: { fontSize: fontSize.caption, fontWeight: '600' },
  description: { fontSize: fontSize.button, lineHeight: 21 },
});
