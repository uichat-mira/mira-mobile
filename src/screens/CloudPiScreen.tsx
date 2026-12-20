import React, { useCallback, useEffect, useRef, useState } from 'react';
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

/**
 * Cloud-pi screen for one discovered cloud agent. Logging in with Mira ID is
 * enough: connected cloud-pi servers appear in the drawer and this screen reads
 * sessions / memory for the selected server, with no authorization step.
 */
export function CloudPiScreen() {
  const navigation = useNavigation<Navigate>();
  const route = useRoute<CloudPiRoute>();
  const requestedAppId = route.params?.appId;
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

  const selectedAgent =
    agentsState?.status === 'ready'
      ? agentsState.agents.find(
          agent => agent.definition.appId === requestedAppId,
        ) ??
        (requestedAppId === undefined ? agentsState.agents[0] : undefined)
      : undefined;
  const selectedAppId = selectedAgent?.definition.appId;
  const appTitle = selectedAgent
    ? projectCloudAgentEntry(selectedAgent).title
    : CLOUD_APP_ENTRY_FALLBACK_NAME;
  const runtime = selectedAppId
    ? runtimeRegistry.cloudPiRuntimeFor(selectedAppId)
    : null;

  const clearAgentData = useCallback(() => {
    setSessions([]);
    setMemory([]);
    setSessionsError(null);
    setMemoryError(null);
  }, []);

  const loadAgentData = useCallback(
    async (agentRuntime: CloudPiRuntime) => {
      setSessionsLoading(true);
      setMemoryLoading(true);
      setSessionsError(null);
      setMemoryError(null);
      const [sessionResult, memoryResult] = await Promise.allSettled([
        agentRuntime.listSessions(),
        agentRuntime.listMemory(200),
      ]);
      const accessFailure = [sessionResult, memoryResult].find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected' && isCloudPiAccessError(result.reason),
      );
      if (accessFailure) {
        const message = errorMessage(
          accessFailure.reason,
          '无法读取烤派数据，请稍后重试。',
        );
        const code = errorCode(accessFailure.reason);
        clearAgentData();
        if (code === 'CLOUD_PI_SIGNED_OUT') {
          setAgentsState({ status: 'signed_out', message });
        } else {
          setAgentsState({ status: 'unavailable', message, retryable: false });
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
          errorMessage(sessionResult.reason, '无法加载会话，请稍后重试。'),
        );
      }
      if (memoryResult.status === 'fulfilled') {
        setMemory(memoryResult.value);
      } else {
        setMemory([]);
        setMemoryError(
          errorMessage(memoryResult.reason, '无法加载记忆，请稍后重试。'),
        );
      }
      setSessionsLoading(false);
      setMemoryLoading(false);
    },
    [clearAgentData],
  );

  const refreshAgents = useCallback(
    async (force = false) => {
      setAgentsLoading(true);
      setScreenMessage(null);
      try {
        const next = await runtimeRegistry.refreshCloudPiAgents(force);
        setAgentsState(next);
        if (next.status !== 'ready') {
          clearAgentData();
          return;
        }
        const agent =
          next.agents.find(
            entry => entry.definition.appId === requestedAppId,
          ) ??
          (requestedAppId === undefined ? next.agents[0] : undefined);
        if (!agent) {
          clearAgentData();
          setScreenMessage('未找到该烤派，可能已下线；请返回左侧栏重新选择。');
          return;
        }
        const agentRuntime = runtimeRegistry.cloudPiRuntimeFor(
          agent.definition.appId,
        );
        if (!agentRuntime) {
          clearAgentData();
          setAgentsState({
            status: 'unavailable',
            message: '烤派运行时尚未就绪，请稍后重试。',
            retryable: true,
          });
          return;
        }
        await loadAgentData(agentRuntime);
      } catch (error) {
        setAgentsState({
          status: 'unavailable',
          message: errorMessage(error, '无法读取烤派列表，请稍后重试。'),
          retryable: true,
        });
        clearAgentData();
      } finally {
        setAgentsLoading(false);
      }
    },
    [clearAgentData, loadAgentData, requestedAppId],
  );

  useFocusEffect(
    useCallback(() => {
      void refreshAgents(true);
    }, [refreshAgents]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextState => {
      const previous = appStateRef.current;
      appStateRef.current = nextState;
      if (nextState === 'active' && previous !== 'active') {
        void refreshAgents(true);
      }
    });
    return () => subscription.remove();
  }, [refreshAgents]);

  const handleLogin = useCallback(() => {
    navigation.navigate('CloudAccount');
  }, [navigation]);

  const handleCreateConversation = useCallback(async () => {
    if (busyAction !== null || !selectedAppId) return;
    setBusyAction('create');
    try {
      const session = await runtimeRegistry.createCloudPiSession(selectedAppId);
      setSessions(previous => [session, ...previous]);
      navigation.navigate('Chat', {
        sessionId: session.id,
        title: session.title,
        source: 'cloud-pi',
      });
    } catch (error) {
      Alert.alert(
        '无法新建对话',
        errorMessage(error, '请检查烤派连接和网络后重试。'),
      );
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, navigation, selectedAppId]);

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
        '删除会话？',
        `确定删除“${session.title}”吗？此操作会删除云端会话与消息，无法恢复。`,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: () => {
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
    [],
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
              if (!selectedAppId) return;
              const agentRuntime = runtimeRegistry.cloudPiRuntimeFor(selectedAppId);
              if (!agentRuntime) return;
              setBusyAction('delete');
              void agentRuntime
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
    [appTitle, selectedAppId],
  );

  const renderState = () => {
    if (agentsLoading && agentsState === null) {
      return (
        <View style={styles.stateBox}>
          <ActivityIndicator color={colors.primary} />
          <Text style={[styles.stateBody, { color: colors.text.soft }]}>
            正在读取烤派…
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
            {appTitle} 使用 Mira ID 账号自动发现。请先登录 Mira Cloud，登录后会自动识别已接入的烤派。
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
            尚未接入烤派
          </Text>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            当前 Mira ID 账号下没有已接入的烤派。有 cloud-pi 接入 Cloud Auth 后，左侧栏会自动出现烤派入口。
          </Text>
          <SecondaryButton
            label="重新读取"
            accessibilityLabel="重新读取烤派"
            onPress={() => void refreshAgents(true)}
            colors={colors}
          />
        </View>
      );
    }
    if (agentsState?.status === 'unavailable') {
      return (
        <View style={[styles.card, { backgroundColor: colors.bg.card }]}>
          <Text style={[styles.cardTitle, { color: colors.status.error }]}>
            无法读取烤派
          </Text>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            {agentsState.message}
          </Text>
          {agentsState.retryable ? (
            <PrimaryButton
              label="重试"
              accessibilityLabel="重试读取烤派"
              onPress={() => void refreshAgents(true)}
              colors={colors}
            />
          ) : null}
        </View>
      );
    }
    if (agentsState?.status !== 'ready') return null;
    if (!selectedAgent || !selectedAppId || !runtime) {
      return (
        <View style={[styles.card, { backgroundColor: colors.bg.card }]}>
          <Text style={[styles.cardTitle, { color: colors.status.error }]}>
            烤派不可用
          </Text>
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            {screenMessage ?? '未找到该烤派，可能已下线；请返回左侧栏重新选择。'}
          </Text>
          <SecondaryButton
            label="重新读取"
            accessibilityLabel="重新读取烤派"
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
          <Text style={[styles.cardBody, { color: colors.text.soft }]}>
            已通过 Mira ID 自动接入。多轮对话保存上下文，跨会话长期记忆可在下方查看和删除。
          </Text>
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
              onPress={() => void refreshAgents(true)}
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
