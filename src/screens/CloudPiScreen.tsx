import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Cloud, LogIn, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react-native';
import type { Session } from '../types';
import type { RootStackParamList } from '../types/navigation';
import type { CloudPiMemoryEntry } from '../cloud/cloudPiRuntime';
import {
  CLOUD_PI_BINDING_URL,
  cloudPiCredentialBroker,
  isCloudPiAccessError,
  type CloudPiBindingState,
} from '../cloud/cloudPiCredentials';
import { runtimeRegistry } from '../runtime/runtimeRegistry';
import { SettingsPageHeader } from '../settings/SettingsPageHeader';
import { useTheme } from '../theme/ThemeContext';
import { fontSize, radius, sizing, spacing } from '../theme/tokens';

type Navigate = NativeStackNavigationProp<RootStackParamList>;

const formatTimestamp = (value: Date): string => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString();
};

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

const errorCode = (error: unknown): string | null =>
  error && typeof error === 'object' && 'code' in error &&
  typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : null;

/**
 * MOB-128 Pi-specific entry. Binding is scheme A: the user authorizes in the
 * system browser, returns to the app, and this screen re-reads the Mira ID
 * directory. A local flag is never used to claim the binding succeeded.
 */
export function CloudPiScreen() {
  const navigation = useNavigation<Navigate>();
  const { colors } = useTheme();
  const [binding, setBinding] = useState<CloudPiBindingState | null>(null);
  const [bindingLoading, setBindingLoading] = useState(true);
  const [bindingMessage, setBindingMessage] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [memory, setMemory] = useState<CloudPiMemoryEntry[]>([]);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'create' | 'delete' | null>(null);
  const appStateRef = useRef(AppState.currentState);
  const authorizationAttemptedRef = useRef(false);

  const loadBoundData = useCallback(async () => {
    setSessionsLoading(true);
    setMemoryLoading(true);
    setSessionsError(null);
    setMemoryError(null);
    const [sessionResult, memoryResult] = await Promise.allSettled([
      runtimeRegistry.cloudPi.listSessions(),
      runtimeRegistry.cloudPi.listMemory(100),
    ]);
    const accessFailure = [sessionResult, memoryResult].find(
      (result): result is PromiseRejectedResult =>
        result.status === 'rejected' && isCloudPiAccessError(result.reason),
    );
    if (accessFailure) {
      const message = errorMessage(
        accessFailure.reason,
        '云 Pi 授权已失效，请重新完成授权。',
      );
      const code = errorCode(accessFailure.reason);
      setSessions([]);
      setMemory([]);
      setSessionsError(null);
      setMemoryError(null);
      if (code === 'CLOUD_PI_SIGNED_OUT') {
        setBinding({ status: 'signed_out', message });
      } else if (code === 'CLOUD_PI_NOT_BOUND') {
        setBinding({ status: 'not_bound', message });
      } else {
        setBinding({ status: 'unavailable', message, retryable: false });
      }
      setSessionsLoading(false);
      setMemoryLoading(false);
      return;
    }
    if (sessionResult.status === 'fulfilled') {
      setSessions(sessionResult.value);
    } else {
      setSessions([]);
      setSessionsError(
        errorMessage(sessionResult.reason, '无法加载云 Pi 会话，请稍后重试。'),
      );
    }
    if (memoryResult.status === 'fulfilled') {
      setMemory(memoryResult.value);
    } else {
      setMemory([]);
      setMemoryError(
        errorMessage(memoryResult.reason, '无法加载云 Pi 记忆，请稍后重试。'),
      );
    }
    setSessionsLoading(false);
    setMemoryLoading(false);
  }, []);

  const refreshBinding = useCallback(
    async (force = false) => {
      setBindingLoading(true);
      setBindingMessage(null);
      try {
        const next = await cloudPiCredentialBroker.resolveBinding(force);
        setBinding(next);
        if (next.status === 'bound') {
          authorizationAttemptedRef.current = false;
          await loadBoundData();
        } else {
          setSessions([]);
          setMemory([]);
          setSessionsError(null);
          setMemoryError(null);
          if (force && authorizationAttemptedRef.current) {
            setBindingMessage(
              '授权未完成，请确认已在浏览器中同意授权，然后重新检查。',
            );
          }
        }
      } catch (error) {
        setBinding({
          status: 'unavailable',
          message: errorMessage(error, '无法确认云 Pi 授权状态，请稍后重试。'),
          retryable: true,
        });
        setSessions([]);
        setMemory([]);
      } finally {
        setBindingLoading(false);
      }
    },
    [loadBoundData],
  );

  useFocusEffect(
    useCallback(() => {
      void refreshBinding(false);
    }, [refreshBinding]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextState => {
      const previous = appStateRef.current;
      appStateRef.current = nextState;
      if (nextState === 'active' && previous !== 'active') {
        // Scheme A intentionally has no native callback. The authoritative
        // directory check happens only after the app actually returns.
        setBindingMessage('已返回 Mira，正在重新检查云 Pi 授权…');
        void refreshBinding(true);
      }
    });
    return () => subscription.remove();
  }, [refreshBinding]);

  const handleLogin = useCallback(() => {
    navigation.navigate('CloudAccount');
  }, [navigation]);

  const handleAuthorize = useCallback(async () => {
    authorizationAttemptedRef.current = true;
    setBindingMessage('已在系统浏览器打开授权页；完成授权后返回 Mira，会自动复查。');
    try {
      await Linking.openURL(CLOUD_PI_BINDING_URL);
    } catch (error) {
      setBindingMessage(
        errorMessage(error, '无法打开云 Pi 授权页面，请稍后重试。'),
      );
    }
  }, []);

  const handleCreateConversation = useCallback(async () => {
    if (busyAction !== null) return;
    setBusyAction('create');
    try {
      const session = await runtimeRegistry.createCloudPiSession();
      setSessions(previous => [session, ...previous]);
      navigation.navigate('Chat', {
        sessionId: session.id,
        title: session.title,
        source: 'cloud-pi',
      });
    } catch (error) {
      Alert.alert(
        '无法新建云 Pi 对话',
        errorMessage(error, '请检查云 Pi 授权和网络后重试。'),
      );
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, navigation]);

  const openConversation = useCallback(
    (session: Session) => {
      navigation.navigate('Chat', {
        sessionId: session.id,
        title: session.title,
        source: 'cloud-pi',
      });
    },
    [navigation],
  );

  const deleteConversation = useCallback(
    (session: Session) => {
      Alert.alert(
        '删除云 Pi 会话？',
        `确定删除“${session.title}”吗？此操作会删除云端会话与消息，无法恢复。`,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: () => {
              setBusyAction('delete');
              void runtimeRegistry.cloudPi
                .deleteSession(session.id)
                .then(() => {
                  setSessions(previous =>
                    previous.filter(item => item.id !== session.id),
                  );
                })
                .catch(error => {
                  Alert.alert(
                    '删除失败',
                    errorMessage(error, '无法删除云 Pi 会话，请稍后重试。'),
                  );
                })
                .finally(() => setBusyAction(null));
            },
          },
        ],
      );
    },
    [],
  );

  const deleteMemory = useCallback((entry: CloudPiMemoryEntry) => {
    Alert.alert(
      '删除云 Pi 记忆？',
      '删除后，后续云 Pi 对话不再召回这条记忆；已有回答不会改写。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            setBusyAction('delete');
            void runtimeRegistry.cloudPi
              .deleteMemory(entry.memoryId)
              .then(() => {
                setMemory(previous =>
                  previous.filter(item => item.memoryId !== entry.memoryId),
                );
              })
              .catch(error => {
                Alert.alert(
                  '删除失败',
                  errorMessage(error, '无法删除云 Pi 记忆，请稍后重试。'),
                );
              })
              .finally(() => setBusyAction(null));
          },
        },
      ],
    );
  }, []);

  const renderBindingState = () => {
    if (bindingLoading && binding === null) {
      return (
        <View style={styles.stateBox}>
          <ActivityIndicator color={colors.primary} />
          <Text style={[styles.stateBody, { color: colors.text.soft }]}>
            正在检查云 Pi 授权…
          </Text>
        </View>
      );
    }
    if (binding?.status === 'signed_out') {
      return (
        <View style={[styles.card, { backgroundColor: colors.bg.card }]}>
          <View style={styles.cardTitleRow}>
            <LogIn size={22} color={colors.primary} strokeWidth={1.9} />
            <Text style={[styles.cardTitle, { color: colors.text.ink }]}>
              登录 Mira Cloud
            </Text>
          </View>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            云 Pi 使用 Mira ID 身份授权对话与记忆访问。请先登录 Mira Cloud，再回到这里完成云 Pi 绑定。
          </Text>
          <PrimaryButton
            label="登录 Mira Cloud"
            accessibilityLabel="登录 Mira Cloud"
            onPress={handleLogin}
            colors={colors}
          />
        </View>
      );
    }
    if (binding?.status === 'not_bound') {
      return (
        <View style={[styles.card, { backgroundColor: colors.bg.card }]}>
          <View style={styles.cardTitleRow}>
            <Cloud size={22} color={colors.primary} strokeWidth={1.9} />
            <Text style={[styles.cardTitle, { color: colors.text.ink }]}>
              绑定云 Pi
            </Text>
          </View>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            尚未授权云 Pi 对话服务。授权页会在系统浏览器中打开；完成后切回 Mira，本页会自动复查 Mira ID 目录。
          </Text>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            多轮对话与跨会话记忆只保存在云 Pi 账号下。
          </Text>
          {bindingMessage ? (
            <Text style={[styles.message, { color: colors.status.warning }]}>
              {bindingMessage}
            </Text>
          ) : null}
          <PrimaryButton
            label="去授权云 Pi"
            accessibilityLabel="去授权云 Pi"
            onPress={() => void handleAuthorize()}
            colors={colors}
          />
          <SecondaryButton
            label="重新检查授权"
            accessibilityLabel="重新检查云 Pi 授权"
            onPress={() => void refreshBinding(true)}
            colors={colors}
          />
        </View>
      );
    }
    if (binding?.status === 'unavailable') {
      return (
        <View style={[styles.card, { backgroundColor: colors.bg.card }]}>
          <Text style={[styles.cardTitle, { color: colors.status.error }]}>
            无法确认云 Pi 授权
          </Text>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            {binding.message}
          </Text>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            这不是已绑定状态；请检查网络或稍后重试，或重新完成云 Pi 授权。
          </Text>
          {binding.retryable ? (
            <PrimaryButton
              label="重试"
              accessibilityLabel="重试检查云 Pi 授权"
              onPress={() => void refreshBinding(true)}
              colors={colors}
            />
          ) : null}
          <SecondaryButton
            label="重新授权"
            accessibilityLabel="重新授权云 Pi"
            onPress={() => void handleAuthorize()}
            colors={colors}
          />
        </View>
      );
    }
    if (binding?.status !== 'bound') return null;

    return (
      <View style={styles.boundContent}>
        <View style={[styles.card, { backgroundColor: colors.bg.card }]}>
          <View style={styles.cardTitleRow}>
            <ShieldCheck size={22} color={colors.status.success} strokeWidth={1.9} />
            <Text style={[styles.cardTitle, { color: colors.text.ink }]}>
              已连接云 Pi
            </Text>
          </View>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            多轮对话由云 Pi 保存上下文，跨会话长期记忆可在下方查看和删除。
          </Text>
          <PrimaryButton
            label={busyAction === 'create' ? '正在新建…' : '新建云 Pi 对话'}
            accessibilityLabel="新建云 Pi 对话"
            disabled={busyAction !== null}
            onPress={() => void handleCreateConversation()}
            colors={colors}
            icon={<Plus size={18} color={colors.onPrimary} strokeWidth={2.2} />}
          />
          {bindingMessage ? (
            <Text style={[styles.message, { color: colors.text.soft }]}>
              {bindingMessage}
            </Text>
          ) : null}
        </View>

        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: colors.text.ink }]}>
            最近会话
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新云 Pi 会话"
            onPress={() => void refreshBinding(true)}
            style={({ pressed }) => [styles.iconButton, pressed && { opacity: 0.7 }]}
          >
            <RefreshCw size={18} color={colors.text.muted} strokeWidth={1.9} />
          </Pressable>
        </View>
        {sessionsLoading ? (
          <View style={styles.stateBox}>
            <ActivityIndicator color={colors.primary} />
            <Text style={[styles.stateBody, { color: colors.text.soft }]}>
              正在加载云 Pi 会话…
            </Text>
          </View>
        ) : sessionsError ? (
          <View style={[styles.inlineError, { backgroundColor: colors.status.errorBg }]}>
            <Text style={[styles.cardBody, { color: colors.status.error }]}>
              {sessionsError}
            </Text>
            <SecondaryButton
              label="重试"
              accessibilityLabel="重试加载云 Pi 会话"
              onPress={() => void refreshBinding(true)}
              colors={colors}
            />
          </View>
        ) : sessions.length === 0 ? (
          <Text style={[styles.emptyText, { color: colors.text.soft }]}>
            还没有云 Pi 会话，新建一个开始多轮对话。
          </Text>
        ) : (
          sessions.map(session => (
            <Pressable
              key={session.id}
              accessibilityRole="button"
              accessibilityLabel={`打开云 Pi 会话：${session.title}`}
              onPress={() => openConversation(session)}
              style={({ pressed }) => [
                styles.listRow,
                { backgroundColor: colors.bg.card },
                pressed && { backgroundColor: colors.bg.soft },
              ]}
            >
              <View style={styles.rowText}>
                <Text
                  style={[styles.rowTitle, { color: colors.text.base }]}
                  numberOfLines={1}
                >
                  {session.title}
                </Text>
                <Text style={[styles.rowDetail, { color: colors.text.soft }]}>
                  {formatTimestamp(session.updatedAt)}
                  {typeof session.messageCount === 'number' &&
                  session.messageCount > 0
                    ? ` · ${Math.ceil(session.messageCount / 2)} 轮`
                    : ''}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`删除云 Pi 会话：${session.title}`}
                disabled={busyAction !== null}
                onPress={() => deleteConversation(session)}
                style={styles.deleteButton}
              >
                <Trash2 size={18} color={colors.status.error} strokeWidth={1.9} />
              </Pressable>
            </Pressable>
          ))
        )}

        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: colors.text.ink }]}>
            跨会话记忆
          </Text>
        </View>
        <Text style={[styles.sectionHint, { color: colors.text.soft }]}>
          云 Pi 会在后续对话中按需召回这些记忆。删除后不再召回。
        </Text>
        {memoryLoading ? (
          <View style={styles.stateBox}>
            <ActivityIndicator color={colors.primary} />
            <Text style={[styles.stateBody, { color: colors.text.soft }]}>
              正在加载云 Pi 记忆…
            </Text>
          </View>
        ) : memoryError ? (
          <View style={[styles.inlineError, { backgroundColor: colors.status.errorBg }]}>
            <Text style={[styles.cardBody, { color: colors.status.error }]}>
              {memoryError}
            </Text>
            <SecondaryButton
              label="重试"
              accessibilityLabel="重试加载云 Pi 记忆"
              onPress={() => void refreshBinding(true)}
              colors={colors}
            />
          </View>
        ) : memory.length === 0 ? (
          <Text style={[styles.emptyText, { color: colors.text.soft }]}>
            还没有可查看的云 Pi 记忆。
          </Text>
        ) : (
          memory.map(entry => (
            <View
              key={entry.memoryId}
              style={[styles.memoryRow, { backgroundColor: colors.bg.card }]}
            >
              <View style={styles.rowText}>
                <Text style={[styles.rowTitle, { color: colors.text.base }]}>
                  {entry.content}
                </Text>
                {entry.tags.length > 0 ? (
                  <Text style={[styles.rowDetail, { color: colors.text.soft }]}>
                    {entry.tags.join(' · ')}
                  </Text>
                ) : null}
                <Text style={[styles.rowDetail, { color: colors.text.soft }]}>
                  最近使用：{formatTimestamp(entry.lastUsedAt)}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="删除这条云 Pi 记忆"
                disabled={busyAction !== null}
                onPress={() => deleteMemory(entry)}
                style={styles.deleteButton}
              >
                <Trash2 size={18} color={colors.status.error} strokeWidth={1.9} />
              </Pressable>
            </View>
          ))
        )}
      </View>
    );
  };

  return (
    <SafeAreaView
      style={[styles.screen, { backgroundColor: colors.bg.canvas }]}
      edges={['top', 'bottom']}
    >
      <SettingsPageHeader title="云 Pi" />
      <ScrollView contentContainerStyle={styles.content}>
        {renderBindingState()}
      </ScrollView>
    </SafeAreaView>
  );
}

function PrimaryButton({
  label,
  accessibilityLabel,
  onPress,
  colors,
  disabled = false,
  icon,
}: {
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
  colors: ReturnType<typeof useTheme>['colors'];
  disabled?: boolean;
  icon?: React.ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.primaryButton,
        {
          backgroundColor: pressed ? colors.primaryActive : colors.primary,
          opacity: disabled ? 0.65 : 1,
        },
      ]}
    >
      {icon}
      <Text style={[styles.primaryLabel, { color: colors.onPrimary }]}>
        {label}
      </Text>
    </Pressable>
  );
}

function SecondaryButton({
  label,
  accessibilityLabel,
  onPress,
  colors,
}: {
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
  colors: ReturnType<typeof useTheme>['colors'];
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ pressed }) => [
        styles.secondaryButton,
        {
          backgroundColor: pressed ? colors.bg.soft : colors.bg.canvas,
          borderColor: colors.border.default,
        },
      ]}
    >
      <Text style={[styles.secondaryLabel, { color: colors.text.base }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.section,
    gap: spacing.lg,
  },
  boundContent: { gap: spacing.md },
  card: {
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.md,
  },
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  cardTitle: { fontSize: fontSize.titleMd, fontWeight: '700' },
  cardBody: { fontSize: fontSize.bodyMd, lineHeight: 21 },
  message: { fontSize: fontSize.caption, lineHeight: 19 },
  primaryButton: {
    minHeight: sizing.touchTarget,
    borderRadius: radius.full,
    paddingHorizontal: spacing.xl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  primaryLabel: { fontSize: fontSize.button, fontWeight: '700' },
  secondaryButton: {
    minHeight: sizing.touchTarget,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryLabel: { fontSize: fontSize.button, fontWeight: '600' },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.sm,
  },
  sectionTitle: { fontSize: fontSize.titleMd, fontWeight: '700' },
  sectionHint: { fontSize: fontSize.caption, lineHeight: 19 },
  iconButton: {
    width: sizing.iconButton,
    height: sizing.iconButton,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stateBox: {
    paddingVertical: spacing.xl,
    alignItems: 'center',
    gap: spacing.sm,
  },
  stateBody: { fontSize: fontSize.bodyMd },
  emptyText: {
    fontSize: fontSize.bodyMd,
    lineHeight: 20,
    paddingVertical: spacing.md,
  },
  inlineError: {
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.md,
  },
  listRow: {
    minHeight: sizing.touchTarget,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  memoryRow: {
    borderRadius: radius.md,
    padding: spacing.md,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
  },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { fontSize: fontSize.bodyMd, fontWeight: '600' },
  rowDetail: { fontSize: fontSize.caption },
  deleteButton: {
    width: sizing.iconButton,
    height: sizing.iconButton,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
