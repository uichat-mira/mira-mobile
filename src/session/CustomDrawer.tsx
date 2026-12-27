import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import {
  Clock,
  Cloud,
  FolderKanban,
  FolderOpen,
  Grid3x3,
  Image as ImageIcon,
  Monitor,
  Search,
  Smartphone,
  SquarePen,
  User as UserIcon,
} from 'lucide-react-native';
import type { RootStackParamList } from '../types/navigation';
import type { Session } from '../types';
import { useTheme } from '../theme/ThemeContext';
import { miraHostClient } from '../api/miraHostClient';
import { cloudRemoteBusinessClient } from '../cloud/cloudRemoteBusiness';
import { requestDesktopConnection, useDesktopConnectionStore } from '../connectivity/desktopConnectionAuthority';
import { runtimeRegistry } from '../runtime/runtimeRegistry';
import { useRoleNameMap } from '../hooks/useRoleNameMap';
import { fontSize, radius, sizing, spacing } from '../theme/tokens';
import { useThreadPinStore } from '../store/threadPinStore';
import { splitSessionsByLocalPin } from '../store/threadPinning';
import {
  useThreadReadStore,
} from '../store/threadReadStore';
import { DEFAULT_GENERAL_SETTINGS, loadGeneralSettings } from '../settings/generalSettings';
import { SettingsChoiceModal } from '../settings/SettingsChoiceModal';
import { useCloudAccountStore } from '../cloud/cloudAccountStore';
import { useCloudAppEntry } from '../cloud/useCloudAppEntry';
import { chooseCloudAgent } from '../cloud/cloudAgentSelection';
import { projectCloudAgentEntry } from '../cloud/cloudAppEntry';
import { mobileAgentKey } from '../cloud/mobileAgentAdapter';
import { loadPluginBrandIcon } from '../screens/pluginBrandIcon';
import { projectDrawerAccountEntry } from './drawerAccountEntry';
import { RemoteDiagnosticNotice } from '../connectivity/RemoteDiagnosticNotice';
import type {
  RemoteConnectionDiagnosticAction,
} from '../connectivity/remoteConnectionDiagnostics';
import { useSessionCollection } from './useSessionCollection';
import { resolveSessionCollectionState } from './sessionCollection';
import { resolveSessionOpenTarget } from './sessionNavigation';
import { DrawerSessionGroups } from './DrawerSessionGroups';

type NavProp = NativeStackNavigationProp<RootStackParamList>;
const miraLogo = require('../../assets/branding/mira-logo-square.png');

interface CategoryItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ size?: number; color?: string }>;
  interactive?: boolean;
  accessibilityLabel?: string;
  onPress?: () => void;
  iconUrl?: string | null;
}

const categories: CategoryItem[] = [
  { id: 'images', label: '图片', icon: ImageIcon },
  { id: 'files', label: '文件库', icon: FolderKanban },
  // Product term “项目” maps to the Desktop Host Chat Workspace domain.
  { id: 'workspaces', label: '项目', icon: FolderOpen },
  { id: 'remote', label: '远程连接', icon: Monitor },
  { id: 'local-provider', label: '本地连接', icon: Smartphone },
  { id: 'planned', label: '已计划', icon: Clock },
  { id: 'plugins', label: '插件', icon: Grid3x3 },
];

function CloudAppIcon({ iconUrl, color }: { iconUrl: string | null; color: string }) {
  const [brandIcon, setBrandIcon] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setBrandIcon(null);
    if (!iconUrl) return () => { active = false; };
    loadPluginBrandIcon(iconUrl).then(value => {
      if (active) setBrandIcon(value);
    }, () => {
      if (active) setBrandIcon(null);
    });
    return () => { active = false; };
  }, [iconUrl]);

  if (brandIcon) {
    return (
      <Image
        source={{ uri: brandIcon }}
        style={styles.cloudAppAvatar}
        resizeMode="contain"
        onError={() => setBrandIcon(null)}
      />
    );
  }
  return <Cloud size={22} color={color} />;
}

const RECENT_THREAD_LIMIT = 20;

interface CustomDrawerProps {
  onClose: () => void;
}

export function CustomDrawer({ onClose }: CustomDrawerProps) {
  const navigation = useNavigation<NavProp>();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const roleNames = useRoleNameMap();
  const pinnedAtByThreadId = useThreadPinStore((state) => state.pinnedAtByThreadId);
  const hydratePins = useThreadPinStore((state) => state.hydrate);
  const progressByThreadId = useThreadReadStore((state) => state.progressByThreadId);
  const hydrateReads = useThreadReadStore((state) => state.hydrate);
  const syncUnreadSessions = useThreadReadStore((state) => state.syncSessions);
  const cloudStatus = useCloudAccountStore((state) => state.status);
  const cloudAccount = useCloudAccountStore((state) => state.account);
  const connectionGeneration = useDesktopConnectionStore((state) => state.generation);
  const desktopMode = useDesktopConnectionStore(state => state.mode);
  const remoteDemanded = useDesktopConnectionStore(state => state.demandedGeneration === state.generation && !state.transitioning);
  const activateDirect = useDesktopConnectionStore((state) => state.activateDirect);
  const activateCloud = useDesktopConnectionStore((state) => state.activateCloud);
  const [creatingChat, setCreatingChat] = useState(false);
  const creatingChatRef = useRef(false);
  const [sourcePickerVisible, setSourcePickerVisible] = useState(false);
  const [connectionPickerVisible, setConnectionPickerVisible] = useState(false);
  const { slot, refresh: refreshCloudEntry } = useCloudAppEntry();
  const [choosingFor, setChoosingFor] = useState<string | null>(null);

  const hydrateLocalState = useCallback(
    () =>
      Promise.allSettled([
        Promise.resolve().then(hydratePins),
        Promise.resolve().then(hydrateReads),
      ]).then(() => undefined),
    [hydratePins, hydrateReads],
  );

  // The drawer only needs a bounded first page of unread observation; pinned
  // threads beyond the Recent cap are observed separately below.
  const syncCappedUnread = useCallback(
    (items: Session[]) =>
      syncUnreadSessions(
        items
          .filter((session) => session.source !== 'local-provider' && session.source !== 'cloud-pi')
          .slice(0, RECENT_THREAD_LIMIT),
      ),
    [syncUnreadSessions],
  );

  const {
    sessions,
    loading,
    diagnostic: loadDiagnostic,
    reload: loadSessions,
  } = useSessionCollection({
    listSessions: (filter) => runtimeRegistry.listSessions(filter),
    syncUnreadSessions: syncCappedUnread,
    hydrateLocalState,
    filter: 'all',
    connectionGeneration,
    // Each cloud application owns its thread list behind the single drawer entry.
    remoteSource: remoteDemanded ? desktopMode === 'direct' ? 'remote-host' : desktopMode === 'cloud' ? 'cloud-host' : null : null,
  });

  // Group by device-local pin state first, then apply the Recent display cap.
  // A pinned thread that falls outside the Recent cap must stay visible in the
  // pinned group instead of disappearing from the drawer.
  const { pinned: pinnedSessions, recent: recentSessions } = React.useMemo(
    () => splitSessionsByLocalPin(sessions, pinnedAtByThreadId, RECENT_THREAD_LIMIT),
    [pinnedAtByThreadId, sessions],
  );

  // Pinned threads beyond the Recent cap still need unread observation.
  React.useEffect(() => {
    if (pinnedSessions.length === 0) return;
    void syncUnreadSessions(
      pinnedSessions.filter((session) => session.source !== 'local-provider' && session.source !== 'cloud-pi'),
    ).catch(() => undefined);
  }, [pinnedSessions, syncUnreadSessions]);

  const collectionState = resolveSessionCollectionState(
    loading,
    loadDiagnostic?.title ?? null,
    sessions.length,
  );

  const handleOpenSession = useCallback((session: Session) => {
    const target = resolveSessionOpenTarget(session);
    onClose();

    if (target.kind === 'workspace-list') {
      navigation.navigate('WorkspaceList');
      return;
    }
    if (target.kind === 'contract-error') {
      Alert.alert('无法打开会话', target.message);
      return;
    }
    navigation.navigate('Chat', {
      sessionId: session.id,
      title: session.title,
      source: session.source,
      ...(session.source === 'cloud-host' || session.source === 'cloud-pi' ? { cloudAccountId: useCloudAccountStore.getState().account?.id } : {}),
      providerName: session.providerName,
      providerModel: session.providerModel,
    });
  }, [navigation, onClose]);

  const handleOpenWorkspaces = () => {
    onClose();
    navigation.navigate('WorkspaceList');
  };

  const handleOpenRemoteConnection = useCallback(() => {
    onClose();
    navigation.navigate('HostConfig');
  }, [navigation, onClose]);

  const handleOpenLocalProvider = useCallback((forChat = false) => {
    onClose();
    navigation.navigate('LocalProviderList', forChat ? { mode: 'create' } : undefined);
  }, [navigation, onClose]);

  const handleOpenPlugins = () => {
    onClose();
    navigation.navigate('Plugins');
  };

  const openCloudApp = (bindingKey: string) => {
    if (!slot || slot.accountId !== useCloudAccountStore.getState().account?.id) return;
    onClose();
    navigation.navigate('CloudPi', { accountId: slot.accountId, bindingKey });
  };

  const selectCloudApp = async (key: string) => {
    if (!slot || choosingFor !== slot.accountId) return;
    const matches = slot.entries.filter(entry => mobileAgentKey(entry) === key);
    if (matches.length !== 1) return;
    try {
      if (!slot.selected || mobileAgentKey(slot.selected) !== key) {
        runtimeRegistry.clearCloudPiAgents();
        await chooseCloudAgent(slot.accountId, matches[0]);
      }
      openCloudApp(key);
    } catch {
      Alert.alert('无法保存云端应用选择', '请重新选择后再试。');
    }
  };

  const handleOpenCloudAccount = useCallback(() => {
    onClose();
    navigation.navigate('CloudAccount');
  }, [navigation, onClose]);

  const accountEntry = projectDrawerAccountEntry(cloudStatus, cloudAccount);

  const baseCategoryItems: CategoryItem[] = categories.map(category => {
    if (category.id === 'remote') {
      return {
        ...category,
        interactive: true,
        accessibilityLabel: '远程连接',
        onPress: handleOpenRemoteConnection,
      };
    }
    if (category.id === 'local-provider') {
      return {
        ...category,
        interactive: true,
        accessibilityLabel: '本地连接',
        onPress: () => handleOpenLocalProvider(),
      };
    }
    if (category.id === 'workspaces') {
      return {
        ...category,
        interactive: true,
        accessibilityLabel: '项目',
        onPress: handleOpenWorkspaces,
      };
    }
    if (category.id === 'plugins') {
      return {
        ...category,
        interactive: true,
        accessibilityLabel: '插件',
        onPress: handleOpenPlugins,
      };
    }
    return category;
  });
  const currentApp = slot?.selected ? projectCloudAgentEntry(slot.selected) : null;
  const openSlot = () => {
    if (!slot) return;
    if (slot.problem) {
      refreshCloudEntry();
    } else if (slot.selected) {
      openCloudApp(mobileAgentKey(slot.selected));
    } else {
      setChoosingFor(slot.accountId);
    }
  };
  const categoryItems = [...baseCategoryItems];
  if (slot) {
    const label = slot.problem === 'incompatible' ? '云端应用协议不兼容，重试'
      : slot.problem === 'unavailable' ? '云端应用加载失败，重试'
      : currentApp?.title ?? '选择云端应用';
    categoryItems.splice(3, 0, {
      id: 'cloud-app', label, accessibilityLabel: label, icon: Cloud,
      iconUrl: currentApp?.iconUrl, interactive: true, onPress: openSlot,
    });
  }

  const handleDiagnosticAction = useCallback(
    (action: RemoteConnectionDiagnosticAction) => {
      if (action === 'retry') {
        void loadSessions();
        return;
      }
      handleOpenRemoteConnection();
    },
    [handleOpenRemoteConnection, loadSessions],
  );

  const createRemoteChat = useCallback(async () => {
    if (creatingChatRef.current) return;
    const authority = useDesktopConnectionStore.getState();
    if (authority.mode === 'none') {
      // Never create a Desktop thread without an active transport.
      setConnectionPickerVisible(true);
      return;
    }

    requestDesktopConnection(authority.mode);
    creatingChatRef.current = true;
    setCreatingChat(true);
    try {
      if (authority.mode === 'direct') {
        // Desktop's current canonical conversation is an Agent thread. Creating
        // a legacy non-Agent thread here produced conversations the Desktop UI
        // no longer defaults to, so a new Direct chat asks for Agent explicitly.
        const session = await miraHostClient.createSession(undefined, {
          agentEnabled: true,
        });
        const current = useDesktopConnectionStore.getState();
        if (current.mode !== 'direct' ||
            current.generation !== authority.generation) {
          // The transport changed while the mutation was in flight. The Host
          // owns the created thread; do not navigate a stale result or replay.
          return;
        }
        onClose();
        navigation.navigate('Chat', {
          sessionId: session.id,
          title: session.title,
          source: 'remote-host',
        });
        return;
      }

      const initiatingAccountId = useCloudAccountStore.getState().account?.id;
      if (!initiatingAccountId) {
        throw new Error('Mira Cloud 登录状态已改变，请重新选择连接。');
      }
      const thread = await cloudRemoteBusinessClient.createThread(undefined, {
        agentEnabled: true,
      });
      const current = useDesktopConnectionStore.getState();
      const currentAccountId = useCloudAccountStore.getState().account?.id;
      if (current.mode !== 'cloud' ||
          current.generation !== authority.generation ||
          currentAccountId !== initiatingAccountId) {
        // Do not navigate a thread created under a replaced mode or account.
        return;
      }
      onClose();
      navigation.navigate('Chat', {
        sessionId: thread.id,
        title: thread.title,
        source: 'cloud-host',
        cloudAccountId: initiatingAccountId,
      });
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : '无法新建远程会话，请稍后重试。';
      Alert.alert('无法新建远程会话', message);
    } finally {
      creatingChatRef.current = false;
      setCreatingChat(false);
    }
  }, [navigation, onClose]);

  const chooseConnection = useCallback(
    async (source: 'direct' | 'cloud') => {
      setConnectionPickerVisible(false);
      if (source === 'direct') {
        if (await activateDirect()) {
          void createRemoteChat();
          return;
        }
        onClose();
        navigation.navigate('HostConfig');
        return;
      }
      if (useCloudAccountStore.getState().status !== 'signed_in') {
        onClose();
        navigation.navigate('CloudAccount');
        return;
      }
      if (await activateCloud()) {
        void createRemoteChat();
        return;
      }
      onClose();
      navigation.navigate('CloudAccount');
    },
    [activateCloud, activateDirect, createRemoteChat, navigation, onClose],
  );

  const handleCreateChat = useCallback(async () => {
    if (creatingChat) return;
    const settings = await loadGeneralSettings().catch(() => DEFAULT_GENERAL_SETTINGS);
    if (settings.defaultSessionSource === 'remote-host') {
      void createRemoteChat();
      return;
    }
    if (settings.defaultSessionSource === 'local-provider') {
      handleOpenLocalProvider(true);
      return;
    }
    setSourcePickerVisible(true);
  }, [creatingChat, createRemoteChat, handleOpenLocalProvider]);

  const handleChooseSource = useCallback((source: 'remote' | 'local') => {
    setSourcePickerVisible(false);
    if (source === 'local') {
      handleOpenLocalProvider(true);
    } else {
      void createRemoteChat();
    }
  }, [createRemoteChat, handleOpenLocalProvider]);

  return (
    <View
      style={[
        styles.drawer,
        {
          backgroundColor: colors.bg.canvas,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      <View style={styles.header}>
        <View style={styles.brandMark}>
          <Image source={miraLogo} style={styles.brandLogo} />
          <Text
            style={[styles.brandTitle, { color: colors.text.ink }]}
            numberOfLines={1}
          >
            UIChat Mira
          </Text>
        </View>
        <View style={styles.headerActions}>
          <Pressable
            style={styles.headerBtn}
            onPress={() => navigation.navigate('Search')}
            accessibilityRole="button"
            accessibilityLabel="搜索会话"
          >
            <Search size={22} color={colors.text.muted} />
          </Pressable>
        </View>
      </View>

      <ScrollView style={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.categories}>
          {categoryItems.map((cat) => (
            <View key={cat.id} style={styles.categoryLine}>
              <Pressable
                style={({ pressed }) => [
                  styles.categoryItem,
                  pressed && cat.interactive && { backgroundColor: colors.bg.soft },
                ]}
                onPress={cat.onPress}
                accessibilityRole={cat.interactive ? 'button' : undefined}
                accessibilityLabel={cat.accessibilityLabel}
              >
                {cat.id === 'cloud-app' ? (
                  <CloudAppIcon key={cat.iconUrl ?? cat.id} iconUrl={cat.iconUrl ?? null} color={colors.text.muted} />
                ) : (
                  <cat.icon size={22} color={colors.text.muted} />
                )}
                <Text numberOfLines={1} style={[styles.categoryLabel, { color: colors.text.base }]}>
                  {cat.label}
                </Text>
              </Pressable>
              {cat.id === 'cloud-app' && slot?.selected && slot.entries.length > 1 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="切换云端应用"
                  onPress={() => setChoosingFor(slot.accountId)}
                  style={styles.switchApp}
                >
                  <Text style={{ color: colors.text.soft }}>切换</Text>
                </Pressable>
              ) : null}
            </View>
          ))}
        </View>

        {desktopMode !== 'none' && !remoteDemanded ? (
          <Pressable accessibilityRole="button" onPress={() => requestDesktopConnection()}>
            <Text style={[styles.emptyHint, { color: colors.text.soft }]}>加载远程会话</Text>
          </Pressable>
        ) : null}

        {collectionState === 'data' && loading ? (
          <Text style={[styles.emptyHint, { color: colors.text.soft }]}>正在加载远程会话…</Text>
        ) : null}

        {collectionState === 'data' && loadDiagnostic ? (
          <View style={styles.diagnosticWrap}>
            <RemoteDiagnosticNotice
              diagnostic={loadDiagnostic}
              compact
              onAction={handleDiagnosticAction}
            />
          </View>
        ) : null}

        {collectionState === 'data' ? (
          <DrawerSessionGroups
            pinnedSessions={pinnedSessions}
            recentSessions={recentSessions}
            pinnedAtByThreadId={pinnedAtByThreadId}
            progressByThreadId={progressByThreadId}
            roleNames={roleNames}
            colors={colors}
            onOpenSession={handleOpenSession}
          />
        ) : null}

        {collectionState === 'loading' ? (
          <Text style={[styles.emptyHint, { color: colors.text.soft }]}>加载中...</Text>
        ) : null}

        {collectionState === 'empty' ? (
          <Text style={[styles.emptyHint, { color: colors.text.soft }]}>{desktopMode !== 'none' && !remoteDemanded ? '暂无本地会话' : '暂无会话'}</Text>
        ) : null}

        {collectionState === 'error' && loadDiagnostic ? (
          <View style={styles.errorState}>
            <RemoteDiagnosticNotice
              diagnostic={loadDiagnostic}
              onAction={handleDiagnosticAction}
            />
          </View>
        ) : null}
      </ScrollView>

      <View
        style={[styles.bottomBar, { borderTopColor: colors.border.soft }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={creatingChat ? '正在新建聊天' : '聊天'}
          accessibilityState={{ disabled: creatingChat }}
          disabled={creatingChat}
          onPress={() => void handleCreateChat()}
          style={({ pressed }) => [
            styles.chatButton,
            {
              backgroundColor: pressed ? colors.primaryActive : colors.primary,
            },
            creatingChat && { opacity: 0.7 },
          ]}
        >
          <SquarePen size={20} color={colors.onPrimary} strokeWidth={2.2} />
          <Text
            style={[styles.chatButtonLabel, { color: colors.onPrimary }]}
          >
            {creatingChat ? '新建中…' : '聊天'}
          </Text>
        </Pressable>
        <Pressable
          testID="drawer-account-entry"
          accessibilityRole="button"
          accessibilityLabel={accountEntry.accessibilityLabel}
          onPress={handleOpenCloudAccount}
          style={({ pressed }) => [
            styles.accountEntry,
            pressed && { backgroundColor: colors.bg.soft },
          ]}
        >
          <View
            style={[
              styles.accountAvatar,
              {
                backgroundColor: colors.bg.card,
                borderColor:
                  accountEntry.tone === 'error'
                    ? colors.status.error
                    : colors.border.default,
              },
            ]}
          >
            {accountEntry.initial ? (
              <Text
                style={[
                  styles.accountInitial,
                  {
                    color:
                      accountEntry.tone === 'warning'
                        ? colors.status.warning
                        : colors.primary,
                  },
                ]}
              >
                {accountEntry.initial}
              </Text>
            ) : (
              <UserIcon
                size={18}
                strokeWidth={1.9}
                color={
                  accountEntry.tone === 'error'
                    ? colors.status.error
                    : colors.text.soft
                }
              />
            )}
          </View>
          <View style={styles.accountText}>
            <Text
              style={[
                styles.accountLabel,
                {
                  color:
                    accountEntry.tone === 'error'
                      ? colors.status.error
                      : colors.text.base,
                },
              ]}
              numberOfLines={1}
            >
              {accountEntry.label}
            </Text>
            {accountEntry.detail ? (
              <Text
                style={[
                  styles.accountDetail,
                  {
                    color:
                      accountEntry.tone === 'warning'
                        ? colors.status.warning
                        : colors.text.soft,
                  },
                ]}
                numberOfLines={1}
              >
                {accountEntry.detail}
              </Text>
            ) : null}
          </View>
        </Pressable>
      </View>
      {slot && !slot.problem && choosingFor === slot.accountId ? (
        <SettingsChoiceModal
          withinModal
          title="选择云端应用"
          visible
          value={slot.selected ? mobileAgentKey(slot.selected) : ''}
          options={slot.entries.map(entry => ({
            value: mobileAgentKey(entry),
            label: projectCloudAgentEntry(entry).title,
            description: `${new URL(entry.definition.resource).host} · ${entry.definition.serviceId}`,
          }))}
          onChange={key => { selectCloudApp(key); }}
          onClose={() => setChoosingFor(null)}
        />
      ) : null}
      <SettingsChoiceModal
        withinModal
        title="选择聊天方式"
        visible={sourcePickerVisible}
        value="remote"
        options={[
          {
            value: 'remote', label: '远程连接',
            description: 'Mira Desktop / Tailscale',
          },
          { value: 'local', label: '本地连接', description: '手机直连模型服务' },
        ]}
        onChange={handleChooseSource}
        onClose={() => setSourcePickerVisible(false)}
      />
      <SettingsChoiceModal
        withinModal
        title="连接 Mira Desktop"
        visible={connectionPickerVisible}
        value="direct"
        options={[
          {
            value: 'direct',
            label: 'Tailscale 直连',
            description: '连接已配对的 Mira Desktop',
          },
          {
            value: 'cloud',
            label: 'Mira Cloud',
            description: '使用云账号和官方 Relay 连接桌面',
          },
        ]}
        onChange={(source) => void chooseConnection(source)}
        onClose={() => setConnectionPickerVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  drawer: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
    gap: 12,
  },
  brandMark: {
    minWidth: 0,
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  brandLogo: { width: 28, height: 28, borderRadius: 14 },
  brandTitle: {
    flexShrink: 1,
    fontFamily: Platform.select({
      ios: 'Georgia',
      android: 'serif',
      default: 'serif',
    }),
    fontSize: 20,
    fontWeight: '600',
    letterSpacing: 0,
  },
  headerActions: { flexDirection: 'row', flexShrink: 0, gap: 4 },
  headerBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    justifyContent: 'center',
    alignItems: 'center',
  },
  content: { flex: 1 },
  categories: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 4,
  },
  categoryLine: { flexDirection: 'row', alignItems: 'center' },
  switchApp: { minHeight: 44, minWidth: 52, alignItems: 'center', justifyContent: 'center' },
  categoryItem: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 8,
    gap: 14,
    borderRadius: 10,
  },
  categoryLabel: { flexShrink: 1, fontSize: 16, fontWeight: '500' },
  cloudAppAvatar: { width: 22, height: 22, borderRadius: 11 },
  diagnosticWrap: { paddingHorizontal: spacing.lg },
  emptyHint: { textAlign: 'center', marginTop: 40, fontSize: 14 },
  errorState: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.section,
  },
  bottomBar: {
    minHeight: 72,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    gap: spacing.md,
  },
  chatButton: {
    minWidth: 136,
    height: sizing.touchTarget,
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    borderRadius: radius.full,
    gap: spacing.sm,
  },
  chatButtonLabel: { fontSize: fontSize.bodyMd, fontWeight: '600' },
  accountEntry: {
    minWidth: 0,
    minHeight: sizing.touchTarget,
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    paddingHorizontal: spacing.xs,
    borderRadius: radius.md,
  },
  accountAvatar: {
    width: 34,
    height: 34,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountInitial: { fontSize: fontSize.button, fontWeight: '700' },
  accountText: { flexShrink: 1, minWidth: 0 },
  accountLabel: { fontSize: fontSize.caption, fontWeight: '600' },
  accountDetail: { marginTop: 1, fontSize: fontSize.captionUppercase },
});
