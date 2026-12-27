import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useFocusEffect,
  useNavigation,
  useRoute,
  type RouteProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { LogIn, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react-native';
import type { Session } from '../types';
import type { RootStackParamList } from '../types/navigation';
import type { CloudPiMemoryEntry, CloudPiRuntime } from '../cloud/cloudPiRuntime';
import {
  isCloudPiAccessError,
  type CloudPiAgentsState,
} from '../cloud/cloudPiCredentials';
import {
  CLOUD_APP_ENTRY_FALLBACK_NAME,
  projectCloudAgentEntry,
} from '../cloud/cloudAppEntry';
import { useCloudAccountStore } from '../cloud/cloudAccountStore';
import { mobileAgentKey } from '../cloud/mobileAgentAdapter';
import { runtimeRegistry } from '../runtime/runtimeRegistry';
import { SettingsPageHeader } from '../settings/SettingsPageHeader';
import { useTheme } from '../theme/ThemeContext';
import { fontSize, radius, sizing, spacing } from '../theme/tokens';

type Navigate = NativeStackNavigationProp<RootStackParamList>;
type CloudPiRoute = RouteProp<RootStackParamList, 'CloudPi'>;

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

export function CloudPiScreen() {
  const { params } = useRoute<CloudPiRoute>();
  const currentAccount = useCloudAccountStore(state =>
    state.status === 'signed_in' ? state.account?.id : undefined,
  );
  return (
    <CloudAppThreads
      key={JSON.stringify([currentAccount, params?.accountId, params?.bindingKey])}
      bindingKey={params?.accountId === currentAccount ? params?.bindingKey : undefined}
      accountId={currentAccount}
    />
  );
}

function CloudAppThreads({ bindingKey, accountId }: {
  bindingKey?: string;
  accountId?: string;
}) {
  const navigation = useNavigation<Navigate>();
  const generation = useRef(0);
  const focused = useRef(false);
  const { colors } = useTheme();
  const [agentsState, setAgentsState] = useState<CloudPiAgentsState | null>(null);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [screenMessage, setScreenMessage] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [memory, setMemory] = useState<CloudPiMemoryEntry[]>([]);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'create' | 'delete' | null>(null);
  const appStateRef = useRef(AppState.currentState);

  const runtime = useSyncExternalStore(
    runtimeRegistry.subscribeCloudPiBinding,
    () => bindingKey ? runtimeRegistry.cloudPiRuntimeFor(bindingKey) : null,
  );
  const selectedAgent = runtime && agentsState?.status === 'ready'
    ? agentsState.agents.find(entry => mobileAgentKey(entry) === bindingKey)
    : undefined;
  const appTitle = selectedAgent
    ? projectCloudAgentEntry(selectedAgent).title
    : CLOUD_APP_ENTRY_FALLBACK_NAME;

  const clearAgentData = useCallback(() => {
    setSessions([]);
    setMemory([]);
    setSessionsError(null);
    setMemoryError(null);
  }, []);

  const loadMemory = useCallback(async (agentRuntime: CloudPiRuntime) => {
    const id = generation.current;
    if (!agentRuntime.mobileAdapter.memory) return;
    setMemoryLoading(true);
    setMemoryError(null);
    try {
      const entries = await agentRuntime.listMemory(200);
      if (generation.current === id) setMemory(entries);
    } catch (error) {
      if (generation.current !== id) return;
      setMemory([]);
      const code = errorCode(error);
      if (code === 'CLOUD_PI_SIGNED_OUT' || code === 'CLOUD_PI_AUTHORIZATION_REVOKED') {
        clearAgentData();
        setAgentsState(code === 'CLOUD_PI_SIGNED_OUT'
          ? { status: 'signed_out', message: '请重新登录 Mira Cloud。' }
          : { status: 'unavailable', message: '请返回侧栏重新选择应用。', retryable: false });
        return;
      }
      setMemoryError('暂时无法读取记忆，请稍后重试。');
    } finally {
      if (generation.current === id) setMemoryLoading(false);
    }
  }, [clearAgentData]);

  const loadAgentData = useCallback(
    async (agentRuntime: CloudPiRuntime, current: () => boolean) => {
      setSessionsLoading(true);
      setSessionsError(null);
      try {
        const threads = await agentRuntime.listSessions();
        if (!current()) return;
        setSessions(threads);
        // Optional memory cannot delay thread navigation or invalidate a successful list.
        if (agentRuntime.mobileAdapter.memory) loadMemory(agentRuntime);
      } catch (error) {
        if (!current()) return;
        clearAgentData();
        const message = errorMessage(error, '无法加载会话，请稍后重试。');
        if (!isCloudPiAccessError(error)) {
          setSessionsError(message);
          return;
        }
        const code = errorCode(error);
        setAgentsState(code === 'CLOUD_PI_SIGNED_OUT'
          ? { status: 'signed_out', message }
          : { status: 'unavailable', message, retryable: code === 'CLOUD_PI_CATALOG_UNAVAILABLE' });
      } finally {
        if (current()) setSessionsLoading(false);
      }
    },
    [clearAgentData, loadMemory],
  );

  const refreshAgents = useCallback(
    async (force = false) => {
      const id = ++generation.current;
      const current = () => generation.current === id;
      if (!bindingKey || !accountId) {
        setAgentsState(accountId
          ? { status: 'unavailable', message: '请返回侧栏重新选择应用。', retryable: false }
          : { status: 'signed_out', message: '请登录 Mira Cloud' });
        setAgentsLoading(false);
        return;
      }
      setAgentsLoading(true);
      setScreenMessage(null);
      try {
        const next = await runtimeRegistry.refreshCloudPiAgents(force);
        if (!current()) return;
        setAgentsState(next);
        if (next.status !== 'ready') {
          clearAgentData();
          return;
        }
        const matches = next.agents.filter(entry => mobileAgentKey(entry) === bindingKey);
        const agentRuntime = runtimeRegistry.cloudPiRuntimeFor(bindingKey);
        if (next.accountId !== accountId || matches.length !== 1 || !agentRuntime) {
          clearAgentData();
          setScreenMessage('应用已变更，请返回侧栏重新选择。');
          return;
        }
        await loadAgentData(agentRuntime, current);
      } catch (error) {
        if (!current()) return;
        setAgentsState({
          status: 'unavailable',
          message: errorMessage(error, '无法读取云端应用列表，请稍后重试。'),
          retryable: true,
        });
        clearAgentData();
      } finally {
        if (current()) setAgentsLoading(false);
      }
    },
    [accountId, bindingKey, clearAgentData, loadAgentData],
  );

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void refreshAgents(true);
      return () => {
        focused.current = false;
        generation.current++;
      };
    }, [refreshAgents]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextState => {
      const previous = appStateRef.current;
      appStateRef.current = nextState;
      if (focused.current && nextState === 'active' && previous !== 'active') {
        void refreshAgents(true);
      }
    });
    return () => subscription.remove();
  }, [refreshAgents]);

  const handleLogin = useCallback(() => {
    navigation.navigate('CloudAccount');
  }, [navigation]);

  const isActive = useCallback(() => Boolean(
    focused.current && bindingKey && runtime && runtimeRegistry.cloudPiRuntimeFor(bindingKey) === runtime,
  ), [bindingKey, runtime]);

  const openConversation = useCallback(
    (session: Session) => {
      if (!isActive()) return;
      navigation.navigate('Chat', {
        sessionId: session.id,
        title: session.title,
        source: 'cloud-pi',
        cloudAccountId: accountId,
        providerName: appTitle,
      });
    },
    [accountId, appTitle, isActive, navigation],
  );

  const handleCreateConversation = useCallback(async () => {
    if (busyAction !== null || !bindingKey || !isActive()) return;
    setBusyAction('create');
    try {
      const session = await runtimeRegistry.createCloudPiSession(bindingKey);
      if (!isActive()) return;
      setSessions(previous => [session, ...previous]);
      openConversation(session);
    } catch (error) {
      if (isActive()) Alert.alert(
        '无法新建对话',
        errorMessage(error, '请检查网络后重试。'),
      );
    } finally {
      setBusyAction(null);
    }
  }, [bindingKey, busyAction, isActive, openConversation]);

  const deleteConversation = useCallback(
    (session: Session) => {
      Alert.alert(
        '删除会话？',
        `确定删除“${session.title}”吗？此操作会删除云端会话与消息，无法恢复。`,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: () => {
              if (!isActive()) return;
              setBusyAction('delete');
              void runtimeRegistry
                .runtimeForSession(session.id, 'cloud-pi')
                .deleteSession(session.id)
                .then(() => {
                  setSessions(previous =>
                    previous.filter(item => item.id !== session.id),
                  );
                })
                .catch(error => {
                  Alert.alert(
                    '删除失败',
                    errorMessage(error, '无法删除会话，请稍后重试。'),
                  );
                })
                .finally(() => setBusyAction(null));
            },
          },
        ],
      );
    },
    [isActive],
  );

  const deleteMemory = useCallback(
    (entry: CloudPiMemoryEntry) => {
      Alert.alert(
        '删除记忆？',
        `删除后，后续 ${appTitle} 对话不再召回这条记忆；已有回答不会改写。`,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: () => {
              if (!isActive() || !runtime?.mobileAdapter.memory) return;
              setBusyAction('delete');
              runtime
                .deleteMemory(entry.memoryId)
                .then(() => {
                  setMemory(previous =>
                    previous.filter(item => item.memoryId !== entry.memoryId),
                  );
                })
                .catch(error => {
                  Alert.alert(
                    '删除失败',
                    errorMessage(error, '无法删除记忆，请稍后重试。'),
                  );
                })
                .finally(() => setBusyAction(null));
            },
          },
        ],
      );
    },
    [appTitle, isActive, runtime],
  );

  const renderState = () => {
    if (agentsLoading && agentsState === null) {
      return (
        <View style={styles.stateBox}>
          <ActivityIndicator color={colors.primary} />
          <Text style={[styles.stateBody, { color: colors.text.soft }]}>
            正在读取云端应用…
          </Text>
        </View>
      );
    }
    if (agentsState?.status === 'signed_out') {
      return (
        <View style={[styles.card, { backgroundColor: colors.bg.card }]}>
          <View style={styles.cardTitleRow}>
            <LogIn size={22} color={colors.primary} strokeWidth={1.9} />
            <Text style={[styles.cardTitle, { color: colors.text.ink }]}>
              登录 Mira Cloud
            </Text>
          </View>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            请登录 Mira Cloud 查看已接入的应用。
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
    if (agentsState?.status === 'empty') {
      return (
        <View style={[styles.card, { backgroundColor: colors.bg.card }]}>
          <Text style={[styles.cardTitle, { color: colors.text.ink }]}>
            尚未接入云端应用
          </Text>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            请返回侧栏查看当前账号可用的应用。
          </Text>
          <SecondaryButton
            label="重新读取"
            accessibilityLabel="重新读取云端应用"
            onPress={() => void refreshAgents(true)}
            colors={colors}
          />
        </View>
      );
    }
    if (agentsState?.status === 'unavailable' || agentsState?.status === 'incompatible') {
      return (
        <View style={[styles.card, { backgroundColor: colors.bg.card }]}>
          <Text style={[styles.cardTitle, { color: colors.status.error }]}>
            无法读取云端应用
          </Text>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            {agentsState.message}
          </Text>
          {agentsState.status === 'incompatible' || agentsState.retryable ? (
            <PrimaryButton
              label="重试"
              accessibilityLabel="重试读取云端应用"
              onPress={() => void refreshAgents(true)}
              colors={colors}
            />
          ) : null}
        </View>
      );
    }
    if (agentsState?.status !== 'ready') return null;
    if (!selectedAgent || !runtime || screenMessage) {
      return (
        <View style={[styles.card, { backgroundColor: colors.bg.card }]}>
          <Text style={[styles.cardTitle, { color: colors.status.error }]}>
            云端应用不可用
          </Text>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            {screenMessage ?? '请返回侧栏重新选择应用。'}
          </Text>
          <SecondaryButton
            label="重新读取"
            accessibilityLabel="重新读取云端应用"
            onPress={() => void refreshAgents(true)}
            colors={colors}
          />
        </View>
      );
    }

    return (
      <View style={styles.boundContent}>
        <View style={[styles.card, { backgroundColor: colors.bg.card }]}>
          <View style={styles.cardTitleRow}>
            <ShieldCheck size={22} color={colors.status.success} strokeWidth={1.9} />
            <Text style={[styles.cardTitle, { color: colors.text.ink }]}>
              {appTitle}
            </Text>
          </View>
          <PrimaryButton
            label={busyAction === 'create' ? '正在新建…' : '新建对话'}
            accessibilityLabel="新建对话"
            disabled={busyAction !== null}
            onPress={() => void handleCreateConversation()}
            colors={colors}
            icon={<Plus size={18} color={colors.onPrimary} strokeWidth={2.2} />}
          />
        </View>

        <View style={styles.sectionHeader}>
          <Text style={[styles.sectionTitle, { color: colors.text.ink }]}>
            最近会话
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新会话"
            onPress={() => void refreshAgents(true)}
            style={({ pressed }) => [styles.iconButton, pressed && { opacity: 0.7 }]}
          >
            <RefreshCw size={18} color={colors.text.muted} strokeWidth={1.9} />
          </Pressable>
        </View>
        {sessionsLoading ? (
          <View style={styles.stateBox}>
            <ActivityIndicator color={colors.primary} />
            <Text style={[styles.stateBody, { color: colors.text.soft }]}>
              正在加载会话…
            </Text>
          </View>
        ) : sessionsError ? (
          <View style={[styles.inlineError, { backgroundColor: colors.status.errorBg }]}>
            <Text style={[styles.cardBody, { color: colors.status.error }]}>
              {sessionsError}
            </Text>
            <SecondaryButton
              label="重试"
              accessibilityLabel="重试加载会话"
              onPress={() => void refreshAgents(true)}
              colors={colors}
            />
          </View>
        ) : sessions.length === 0 ? (
          <Text style={[styles.emptyText, { color: colors.text.soft }]}>
            还没有会话，新建一个开始多轮对话。
          </Text>
        ) : (
          sessions.map(session => (
            <Pressable
              key={session.id}
              accessibilityRole="button"
              accessibilityLabel={`打开会话：${session.title}`}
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
                accessibilityLabel={`删除会话：${session.title}`}
                disabled={busyAction !== null}
                onPress={() => deleteConversation(session)}
                style={styles.deleteButton}
              >
                <Trash2 size={18} color={colors.status.error} strokeWidth={1.9} />
              </Pressable>
            </Pressable>
          ))
        )}

        {runtime.mobileAdapter.memory ? (
          <>
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: colors.text.ink }]}>
                跨会话记忆
              </Text>
            </View>
            <Text style={[styles.sectionHint, { color: colors.text.soft }]}>
              {appTitle} 会在后续对话中按需召回这些记忆。删除后不再召回。
            </Text>
            {memoryLoading ? (
              <View style={styles.stateBox}>
                <ActivityIndicator color={colors.primary} />
                <Text style={[styles.stateBody, { color: colors.text.soft }]}>
                  正在加载记忆…
                </Text>
              </View>
            ) : memoryError ? (
              <View style={[styles.inlineError, { backgroundColor: colors.status.errorBg }]}>
                <Text style={[styles.cardBody, { color: colors.status.error }]}>
                  {memoryError}
                </Text>
                <SecondaryButton
                  label="重试"
                  accessibilityLabel="重试加载记忆"
                  onPress={() => loadMemory(runtime)}
                  colors={colors}
                />
              </View>
            ) : memory.length === 0 ? (
              <Text style={[styles.emptyText, { color: colors.text.soft }]}>
                还没有可查看的记忆。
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
                    accessibilityLabel="删除这条记忆"
                    disabled={busyAction !== null}
                    onPress={() => deleteMemory(entry)}
                    style={styles.deleteButton}
                  >
                    <Trash2 size={18} color={colors.status.error} strokeWidth={1.9} />
                  </Pressable>
                </View>
              ))
            )}
          </>
        ) : null}
      </View>
    );
  };

  return (
    <SafeAreaView
      style={[styles.screen, { backgroundColor: colors.bg.canvas }]}
      edges={['top', 'bottom']}
    >
      <SettingsPageHeader title={appTitle} />
      <ScrollView contentContainerStyle={styles.content}>
        {renderState()}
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
