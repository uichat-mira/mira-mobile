import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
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
import {
  ChevronLeft,
  MoreVertical,
  Share2,
} from 'lucide-react-native';
import type { RootStackParamList } from '../types/navigation';
import type { ChatMessage } from '../types';
import { isRemoteDurableMessage } from '../protocol/remoteHostV1';
import type { AgentExecutionStrengthId } from '../settings/agentExecutionStrength';
import type { ConversationMatch } from '../chat/conversationTools';
import {
  ConversationOrchestrator,
  type ConversationLifecycleEvent,
} from '../chat/conversationOrchestration';
import { dispatchLocalTurn, observeLocalTurn, type ObservedLocalTurn } from '../chat/localTurnObservation';
import { miraHostClient } from '../api/miraHostClient';
import { useCloudAccountStore } from '../cloud/cloudAccountStore';
import { RemoteHostError } from '../api/remoteHttp';
import {
  desktopThreadWorkspaceService,
  DesktopThreadWorkspaceError,
  type DesktopThreadBinding,
} from '../mcp/desktopThreadWorkspace';
import type { RemoteThreadWorkspaceProjection } from '../protocol/remoteThreadWorkspaceV1';
import { runtimeRegistry } from '../runtime/runtimeRegistry';
import { useThreadReadStore } from '../store/threadReadStore';
import { useThreadPinStore } from '../store/threadPinStore';
import { removeLastOpenedSession } from '../session/lastOpenedSession';
import { useTheme } from '../theme/ThemeContext';
import { fontSize, radius, sizing, spacing } from '../theme/tokens';
import { ConversationMenu } from '../chat/ConversationMenu';
import { localRetryInteraction } from '../chat/localRetryInteraction';
import { ChatComposer, type HoldDraftSelection } from '../chat/ChatComposer';
import { formatAttachmentSize, type ChatAttachment } from '../chat/chatAttachment';
import type { ComposerAttachmentUpload } from '../chat/attachmentUpload';
import {
  composerModelId,
  composerModelLabel,
  composerModelSupportsVision,
} from '../chat/composerModel';
import {
  toPendingImageAttachment,
  type LocalMessageAttachment,
} from '../local/localAttachmentStore';
import { useComposerControls } from '../chat/useComposerControls';
import { ConversationSearchBar } from '../chat/ConversationSearchBar';
import { ChatMessageRow, ChatStreamingBubble } from '../chat/ChatMessagePresentation';
import { MessageHistorySkeleton } from '../chat/ChatLoadingIndicators';
import {
  LocalAgentRunCard,
  type LocalAgentActivity,
  type LocalAgentApprovalView,
  type LocalAgentNoticeCode,
  type LocalAgentPauseReason,
  type LocalAgentRunPhase,
} from '../agent/LocalAgentRunCard';
import { buildShareCardModel, collectShareableMessages } from '../share/shareCardModel';
import { ConversationShareCoordinator } from '../share/conversationShareCoordinator';
import { SHARE_CARD_MAX_PAGES } from '../share/shareCardLayout';
import { ShareMessageSelector } from '../share/ShareMessageSelector';
import { AssistantMessageHapticsObserver } from '../haptics/newAssistantMessageHaptics';
import { lightImpact } from '../haptics/haptics';
import type { ToolApprovalDecision } from '../tools/toolGatewayClient';
import {
  getChatHistoryErrorMessage,
  getCloudAgentHistoryErrorMessage,
  readCanonicalSessionTitle,
  localTurnMessage,
  readLocalSessionTitle,
} from '../chat/chatSessionState';

const createLocalMessageId = () =>
  `mobile-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export function ChatScreen({ hostMessages }: { hostMessages?: ChatMessage[] } = {}) {
  const { params } = useRoute<RouteProp<RootStackParamList, 'Chat'>>();
  // React Navigation may reuse the route for a different thread. Keep async
  // UI callbacks, draft refs and the stop control bound to their own screen.
  return <ChatSession key={params.source + '/' + params.sessionId} params={params} hostMessages={hostMessages} />;
}

function ChatSession({ params, hostMessages }: {
  params: RootStackParamList['Chat'];
  hostMessages?: ChatMessage[];
}) {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { sessionId, title: routeTitle, source, providerName, providerModel, cloudAccountId } = params;
  const activeCloudAccountId = useCloudAccountStore(state => state.account?.id);
  const cloudAccountStatus = useCloudAccountStore(state => state.status);
  const { colors } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const markThreadRead = useThreadReadStore((state) => state.markThreadRead);
  const clearThreadRead = useThreadReadStore((state) => state.clearThread);
  const [sessionTitle, setSessionTitle] = useState(routeTitle);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [inputText, setInputText] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<
    ChatAttachment[]
  >([]);
  const [attachmentUploads, setAttachmentUploads] = useState<
    Record<string, ComposerAttachmentUpload>
  >({});
  const [composerError, setComposerError] = useState<string | null>(null);
  const [modelNotice, setModelNotice] = useState<string | null>(null);
  const uploadControllers = useRef(new Map<string, AbortController>());
  const lastOptimisticMessage = useRef<ChatMessage | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [observedTurn, setObservedTurn] = useState<ObservedLocalTurn | null>(null);
  const historyRead = useRef(0);
  const [preparingSend, setPreparingSend] = useState(false);
  const sendingRef = useRef(false);
  const holdDraftSelection = useRef<HoldDraftSelection>(null);
  const [streamingText, setStreamingText] = useState('');
  const [cloudCanSend, setCloudCanSend] = useState(false);
  const [agentPhase, setAgentPhase] = useState<LocalAgentRunPhase>('idle');
  const [agentActivities, setAgentActivities] = useState<LocalAgentActivity[]>([]);
  const [agentPauseReason, setAgentPauseReason] =
    useState<LocalAgentPauseReason | null>(null);
  const [pendingAgentApproval, setPendingAgentApproval] =
    useState<LocalAgentApprovalView | null>(null);
  const [approvalAction, setApprovalAction] =
    useState<ToolApprovalDecision | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentNotice, setAgentNotice] = useState<LocalAgentNoticeCode | null>(
    null,
  );
  const [isMenuVisible, setIsMenuVisible] = useState(false);
  const [isSearchVisible, setIsSearchVisible] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [isShareSelecting, setIsShareSelecting] = useState(false);
  // Frozen when the selector opens, so the confirm path builds the very same
  // message snapshot the user selected from.
  const [shareSnapshot, setShareSnapshot] = useState<readonly ChatMessage[]>([]);
  const [searchFocusMessageId, setSearchFocusMessageId] = useState<string | null>(
    null,
  );
  const [menuAnchor, setMenuAnchor] = useState<{
    top: number;
    right: number;
  }>({ top: 0, right: spacing.sm });
  const [desktopThreadBinding, setDesktopThreadBinding] =
    useState<DesktopThreadBinding | null>(null);
  const [threadWorkspace, setThreadWorkspace] =
    useState<RemoteThreadWorkspaceProjection | null>(null);
  const [isLoadingThreadWorkspace, setIsLoadingThreadWorkspace] =
    useState(false);
  const [isEndingThread, setIsEndingThread] = useState(false);
  const [failedMessages, setFailedMessages] = useState<Map<string, string>>(
    new Map(),
  );
  const flatListRef = useRef<FlatList<ChatMessage>>(null);
  const menuButtonRef = useRef<View>(null);
  const orchestratorRef = useRef<ConversationOrchestrator | null>(null);
  const assistantHapticsRef = useRef<AssistantMessageHapticsObserver | null>(null);
  if (assistantHapticsRef.current === null) {
    assistantHapticsRef.current = new AssistantMessageHapticsObserver();
  }
  const shareCoordinator = useMemo(() => new ConversationShareCoordinator(), []);
  const runtime = useMemo(
    () => runtimeRegistry.runtimeForSession(sessionId, source),
    [sessionId, source],
  );
  const isLocalProvider = runtime.kind === 'local-provider';
  const isCloudHost = source === 'cloud-host';
  const isCloudPi = source === 'cloud-pi';
  const cloudAuthorityActive = !isCloudHost || (
    cloudAccountStatus === 'signed_in' &&
    Boolean(cloudAccountId) && cloudAccountId === activeCloudAccountId
  );
  // Navigation can unmount a thread while a picker, upload or stream is in flight.
  // An old callback must never act on the next account's binding.
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const ownsCloudThread = useCallback(() => {
    if (!isCloudPi) return true;
    const current = useCloudAccountStore.getState();
    return mounted.current && current.status === 'signed_in' &&
      !!cloudAccountId && current.account?.id === cloudAccountId &&
      runtimeRegistry.runtimeForSession(sessionId, 'cloud-pi') === runtime;
  }, [cloudAccountId, isCloudPi, runtime, sessionId]);
  const supportsLocalAgent = isLocalProvider && runtime.supportsAgent === true;
  const controls = useComposerControls(runtime, sessionId);
  const { strength: agentStrength, setStrength: setAgentStrength, refresh: refreshComposer, mutationPending: composerMutationPending } = controls;
  const agentModeLoading = controls.loading || controls.saving;
  const selectedModel = controls.models.find(option => option.selected);
  const selectedLocalModel =
    selectedModel && !('id' in selectedModel) ? selectedModel : null;
  const adapter = isCloudPi ? runtime.mobileAdapter : undefined;
  const canUpload = adapter?.attachments === true && !!runtime.uploadAttachment;
  const imageAttachmentEnabled =
    !isCloudPi || (canUpload && controls.modelsReady &&
      composerModelSupportsVision(selectedModel) === true);
  const imageAttachmentDisabledReason = !isCloudPi
    ? null
    : !controls.supportsModels
      ? '此应用未提供图片能力'
      : !controls.modelsReady
        ? '暂时无法确认当前模型是否支持图片，请先刷新模型'
        : !selectedModel
          ? '当前会话模型不在可用列表中，请重新选择模型'
          : '当前模型不支持图片，请切换到支持视觉的模型';
  useFocusEffect(useCallback(() => { void refreshComposer(); }, [refreshComposer]));

  const clearUpload = useCallback((attachmentId: string) => {
    uploadControllers.current.get(attachmentId)?.abort();
    uploadControllers.current.delete(attachmentId);
    setAttachmentUploads(previous => {
      if (!previous[attachmentId]) return previous;
      const next = { ...previous };
      delete next[attachmentId];
      return next;
    });
  }, []);

  const startAttachmentUpload = useCallback(
    (attachment: ChatAttachment) => {
      if (!canUpload || !runtime.uploadAttachment || !ownsCloudThread()) return;
      uploadControllers.current.get(attachment.id)?.abort();
      const controller = new AbortController();
      uploadControllers.current.set(attachment.id, controller);
      setAttachmentUploads(previous => ({
        ...previous,
        [attachment.id]: {
          attachmentId: attachment.id,
          status: 'uploading',
          progress: 0,
        },
      }));
      void runtime
        .uploadAttachment(sessionId, attachment, {
          signal: controller.signal,
          onProgress: fraction => {
            if (controller.signal.aborted) return;
            setAttachmentUploads(previous =>
              previous[attachment.id]?.status === 'uploading'
                ? {
                    ...previous,
                    [attachment.id]: {
                      ...previous[attachment.id],
                      progress: Math.max(0, Math.min(1, fraction)),
                    },
                  }
                : previous,
            );
          },
        })
        .then(uploaded => {
          if (controller.signal.aborted) return;
          setPendingAttachments(previous =>
            previous.map(item =>
              item.id === attachment.id
                ? { ...item, remoteId: uploaded.attachmentId }
                : item,
            ),
          );
          setAttachmentUploads(previous =>
            previous[attachment.id]
              ? {
                  ...previous,
                  [attachment.id]: {
                    attachmentId: attachment.id,
                    status: 'uploaded',
                    progress: 1,
                  },
                }
              : previous,
          );
          setComposerError(null);
        })
        .catch(error => {
          if (controller.signal.aborted) return;
          setAttachmentUploads(previous =>
            previous[attachment.id]
              ? {
                  ...previous,
                  [attachment.id]: {
                    attachmentId: attachment.id,
                    status: 'failed',
                    progress: 0,
                    error:
                      error instanceof Error && error.message
                        ? error.message
                        : '附件上传失败，请检查网络后重试',
                  },
                }
              : previous,
          );
        })
        .finally(() => {
          if (uploadControllers.current.get(attachment.id) === controller) {
            uploadControllers.current.delete(attachment.id);
          }
        });
    },
    [canUpload, ownsCloudThread, runtime, sessionId],
  );

  const removeAttachment = useCallback(
    (attachmentId: string) => {
      clearUpload(attachmentId);
      setPendingAttachments(previous =>
        previous.filter(item => item.id !== attachmentId),
      );
    },
    [clearUpload],
  );

  useEffect(() => {
    setModelNotice(null);
    setComposerError(null);
    lastOptimisticMessage.current = null;
    setPendingAttachments([]);
    setAttachmentUploads({});
    const controllers = uploadControllers.current;
    return () => {
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
    };
  }, [sessionId]);
  const shareDisabled =
    isSharing || isLoading || isLoadingHistory || historyError !== null;
  const shareAccessibilityLabel = isSharing
    ? '正在准备分享图片'
    : isLoading
      ? '分享会话，当前回复完成后可用'
      : isLoadingHistory
        ? '分享会话，聊天记录加载完成后可用'
        : historyError
          ? '分享会话，聊天记录重新加载后可用'
          : '分享会话';

  useEffect(() => {
    if (!isCloudHost) return;
    if (!cloudAuthorityActive) {
      runtime.cancelActiveRun();
      setMessages([]);
      setInputText('');
      setCloudCanSend(false);
      return;
    }
    let active = true;
    setCloudCanSend(false);
    void runtime.canSendMessage?.(sessionId).then(allowed => {
      if (active) setCloudCanSend(allowed);
    }).catch(() => { if (active) setCloudCanSend(false); });
    return () => { active = false; };
  }, [cloudAuthorityActive, isCloudHost, runtime, sessionId]);

  useEffect(() => {
    setIsSearchVisible(false);
    setSearchFocusMessageId(null);
  }, [sessionId]);

  useEffect(() => {
    // A new session re-establishes the baseline: opening a session must read
    // its existing history without firing the "new reply" reminder.
    assistantHapticsRef.current?.reset();
  }, [sessionId]);

  useEffect(() => {
    // Remote canonical messages arrive through the Host snapshot feed (published
    // by every canonical read, including the Agent discovery poll and run
    // observation). Feeding the same observer here means a Remote Assistant
    // reply that lands while foregrounded triggers the identical reminder as a
    // Local one, without inventing a second trigger path.
    if (isLocalProvider || isCloudHost || isCloudPi) return undefined;
    return miraHostClient.subscribeMessageSnapshots((snapshot) => {
      if (snapshot.sessionId !== sessionId) return;
      assistantHapticsRef.current?.observe(snapshot.messages);
    });
  }, [isCloudHost, isCloudPi, isLocalProvider, sessionId]);

  useEffect(() => {
    setAgentActivities([]);
    setPendingAgentApproval(null);
    setApprovalAction(null);
    setAgentPhase('idle');
    setAgentPauseReason(null);
    setAgentError(null);
    setAgentNotice(null);
    setPendingAttachments([]);
    setDesktopThreadBinding(null);
    setThreadWorkspace(null);
    setIsLoadingThreadWorkspace(false);
    setIsEndingThread(false);
  }, [runtime, sessionId]);

  const refreshSessionTitle = useCallback(async () => {
    if (!ownsCloudThread()) return;
    if (isLocalProvider || isCloudPi) {
      const localTitle = await readLocalSessionTitle(runtime, sessionId);
      if (localTitle !== null && ownsCloudThread()) {
        setSessionTitle(localTitle);
      }
      return;
    }
    const canonicalTitle = isCloudHost
      ? await readLocalSessionTitle(runtime, sessionId)
      : await readCanonicalSessionTitle(miraHostClient, sessionId);
    if (canonicalTitle !== null) {
      setSessionTitle(canonicalTitle);
    }
  }, [isCloudHost, isCloudPi, isLocalProvider, ownsCloudThread, runtime, sessionId]);

  const refreshDesktopThreadBinding = useCallback(async () => {
    if (!isLocalProvider) {
      setDesktopThreadBinding(null);
      setThreadWorkspace(null);
      return;
    }
    try {
      setDesktopThreadBinding(
        await desktopThreadWorkspaceService.getBinding(sessionId),
      );
    } catch {
      // A local storage read failure must not fabricate a remote workspace or
      // block ordinary Local chat.
      setDesktopThreadBinding(null);
    }
  }, [isLocalProvider, sessionId]);

  const loadMessages = useCallback(async (): Promise<ChatMessage[] | null> => {
    if (!ownsCloudThread()) return null;
    const read = ++historyRead.current;
    setHistoryError(null);
    try {
      if (!cloudAuthorityActive) {
        throw new RemoteHostError('CLOUD_RELAY_SESSION_REJECTED',
          '当前云账号已发生变化，请重新选择会话');
      }
      const canonicalMessages = await runtime.getMessages(sessionId);
      if (!ownsCloudThread() || ((isLocalProvider || isCloudPi) && read !== historyRead.current)) return null;
      setMessages(canonicalMessages);
      assistantHapticsRef.current?.observe(canonicalMessages);
      try {
        await markThreadRead(
          sessionId,
          canonicalMessages,
          canonicalMessages.length,
        );
      } catch {
        // A local persistence failure must not turn a valid Host history read
        // into a fake chat error or falsely clear the unread state.
      }
      return canonicalMessages;
    } catch (error) {
      if (!ownsCloudThread() || ((isLocalProvider || isCloudPi) && read !== historyRead.current)) return null;
      if (error instanceof RemoteHostError && error.status === 404) {
        void clearThreadRead(sessionId).catch(() => undefined);
      }
      setHistoryError(
        isCloudPi
          ? getCloudAgentHistoryErrorMessage(error)
          : getChatHistoryErrorMessage(error),
      );
      return null;
    }
  }, [clearThreadRead, cloudAuthorityActive, isCloudPi, isLocalProvider, markThreadRead, ownsCloudThread, runtime, sessionId]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setIsLoadingHistory(true);
      void Promise.all([
        loadMessages(),
        refreshSessionTitle(),
        refreshDesktopThreadBinding(),
      ]).finally(() => {
        if (active) setIsLoadingHistory(false);
      });
      return () => {
        active = false;
        historyRead.current++;
      };
    }, [loadMessages, refreshDesktopThreadBinding, refreshSessionTitle]),
  );

  useEffect(() => {
    if (!hostMessages || isLocalProvider || !cloudAuthorityActive || isLoading || preparingSend) return;
    setMessages(previous => {
      const last = previous.at(-1);
      if (last && !hostMessages.some(message => message.id === last.id)) return previous;
      const incoming = hostMessages.at(-1);
      // A poll begun before settlement can arrive after the chat's final
      // canonical read. It may not replace a settled version of that message.
      if (last && incoming?.id === last.id && isRemoteDurableMessage(last.metadata)) {
        const settled = (message: ChatMessage) => {
          const agent = message.metadata?.agent as { status?: string } | undefined;
          return ['completed', 'failed', 'blocked', 'cancelled'].includes(agent?.status ?? '');
        };
        if (settled(last) && !settled(incoming)) return previous;
      }
      return hostMessages;
    });
    assistantHapticsRef.current?.observe(hostMessages);
  }, [hostMessages, isLocalProvider, cloudAuthorityActive, isLoading, preparingSend]);

  const retryHistory = useCallback(() => {
    setIsLoadingHistory(true);
    void Promise.all([loadMessages(), refreshSessionTitle()]).finally(() => {
      setIsLoadingHistory(false);
    });
  }, [loadMessages, refreshSessionTitle]);

  const scrollToBottom = useCallback(() => {
    if (isSearchVisible) return;
    flatListRef.current?.scrollToEnd({ animated: true });
  }, [isSearchVisible]);

  // The share button no longer shares immediately: it opens the selection mode
  // so the user decides which questions and replies end up in the card.
  const handleShare = useCallback(() => {
    if (shareCoordinator.isActive || isSharing) return;
    if (isLoadingHistory || isLoading || historyError) return;

    const snapshot = collectShareableMessages(messages);
    if (snapshot.length === 0) {
      Alert.alert('暂无可分享内容', '当前会话还没有可分享的消息。');
      return;
    }

    setShareSnapshot(snapshot);
    setIsShareSelecting(true);
  }, [
    historyError,
    isLoading,
    isLoadingHistory,
    isSharing,
    messages,
    shareCoordinator,
  ]);

  const handleConfirmShare = useCallback(
    async (selectedIds: string[]) => {
      if (shareCoordinator.isActive || isSharing) return;

      const selected = new Set(selectedIds);
      // Build from the frozen snapshot the selector displayed, so messages that
      // streamed in while it was open can neither leak in nor shift order.
      const selectedMessages = shareSnapshot.filter((message) => selected.has(message.id));
      const model = buildShareCardModel(selectedMessages, sessionTitle);
      if (!model) {
        Alert.alert('暂无可分享内容', '请至少选择一条要分享的消息。');
        return;
      }
      if (model.pages.length > SHARE_CARD_MAX_PAGES) {
        // The selector already disables this case; keep the guard for any
        // path that builds a model outside the selector.
        Alert.alert(
          '内容过多',
          '所选内容需要超过 ' +
            SHARE_CARD_MAX_PAGES +
            ' 张图片。请减少选择，分段分享；当前选区会保留。',
        );
        return;
      }

      setIsSharing(true);
      try {
        await shareCoordinator.share(model);
        // Only close the selector after the share sheet has been opened or
        // dismissed; a failure keeps the frozen snapshot and the user's
        // selection so the same export can be retried immediately.
        setIsShareSelecting(false);
        setShareSnapshot([]);
      } catch {
        Alert.alert(
          '分享失败',
          '未能生成分享图片或打开系统分享，请重试。当前选区已保留。',
        );
      } finally {
        setIsSharing(false);
      }
    },
    [isSharing, sessionTitle, shareCoordinator, shareSnapshot],
  );

  const closeSearch = useCallback(() => {
    setIsSearchVisible(false);
    setSearchFocusMessageId(null);
  }, []);

  const openSearch = useCallback(() => {
    setIsSearchVisible(true);
  }, []);

  const clearSearchFocus = useCallback(() => {
    setSearchFocusMessageId(null);
  }, []);

  const removePinnedThread = useThreadPinStore((state) => state.unpinThread);
  const [canDelete, setCanDelete] = useState(isLocalProvider);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    let active = true;
    if (isLocalProvider || isCloudPi) {
      setCanDelete(true);
      return () => {
        active = false;
      };
    }
    // Deletion is a Host-authorized mutation, so the menu must reflect the
    // current manifest grant instead of always offering a dead action.
    const check = isCloudHost
      ? runtimeRegistry.cloud.canDeleteSession()
      : miraHostClient.canDeleteSession();
    void check
      .then((allowed) => {
        if (active) setCanDelete(allowed);
      })
      .catch(() => {
        if (active) setCanDelete(false);
      });
    return () => {
      active = false;
    };
  }, [isCloudHost, isCloudPi, isLocalProvider]);

  const handleDelete = useCallback(() => {
    if (isDeleting || !canDelete) return;
    const message = isLocalProvider
      ? `确定删除“${sessionTitle}”吗？会先结束该线程在 Mira Desktop 上的远程任务（若有），已有文件保留；随后仅删除当前设备上的本地对话。`
      : isCloudPi
        ? `确定删除“${sessionTitle}”吗？此操作会删除云端会话及其消息，无法恢复。`
        : `确定删除“${sessionTitle}”吗？此操作会同步删除桌面端线程。`;
    Alert.alert('删除会话', message, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          if (!ownsCloudThread()) return;
          setIsDeleting(true);
          void (async () => {
            try {
              await runtimeRegistry.deleteSession(sessionId, source);
              setDesktopThreadBinding(null);
              setThreadWorkspace(null);
              void removeLastOpenedSession(sessionId).catch(() => undefined);
              const cleanup = await Promise.allSettled([
                removePinnedThread(sessionId),
                clearThreadRead(sessionId),
              ]);
              if (cleanup.some((result) => result.status === 'rejected')) {
                Alert.alert(
                  '会话已删除',
                  '会话已删除，但本机置顶或未读状态清理未完成，请重新打开应用后检查。',
                );
              }
              if (ownsCloudThread()) navigation.goBack();
            } catch (error) {
              if (error instanceof DesktopThreadWorkspaceError) {
                Alert.alert(
                  '无法确认远程线程已结束',
                  `${error.message} 本机会话未删除；请检查 Mira Desktop 连接后重试。`,
                );
              } else {
                const failure =
                  error instanceof Error && error.message
                    ? error.message
                    : '无法删除该会话，请重试。';
                Alert.alert('删除失败', failure);
              }
            } finally {
              setIsDeleting(false);
            }
          })();
        },
      },
    ]);
  }, [
    canDelete,
    clearThreadRead,
    isCloudPi,
    isDeleting,
    isLocalProvider,
    navigation,
    ownsCloudThread,
    removePinnedThread,
    sessionId,
    sessionTitle,
    source,
  ]);

  const upsertAgentActivity = useCallback(
    (
      callId: string,
      name: string,
      status: LocalAgentActivity['status'],
      detail?: string,
      approvalDecision?: LocalAgentActivity['approvalDecision'],
    ) => {
      setAgentActivities(prev => {
        const index = prev.findIndex(item => item.callId === callId);
        const next: LocalAgentActivity = {
          callId,
          name,
          status,
          ...(detail ? { detail } : {}),
          ...(approvalDecision ? { approvalDecision } : {}),
        };
        if (index < 0) return [...prev, next];
        return [
          ...prev.slice(0, index),
          { ...prev[index], ...next },
          ...prev.slice(index + 1),
        ];
      });
    },
    [],
  );

  const agentEnabled = observedTurn?.agentEnabled ?? (agentStrength !== 'plain');

  const handleAgentApproval = useCallback(
    (decision: ToolApprovalDecision) => {
      if (
        !pendingAgentApproval ||
        (isLocalProvider && !observedTurn) ||
        approvalAction ||
        !runtime.resolveToolApproval
      ) {
        return;
      }
      setApprovalAction(decision);
      runtime.resolveToolApproval(
        pendingAgentApproval.invocationId,
        decision,
        observedTurn?.attemptId,
      );
    },
    [approvalAction, isLocalProvider, observedTurn, pendingAgentApproval, runtime],
  );

  const focusSearchMatch = useCallback((match: ConversationMatch) => {
    setSearchFocusMessageId(match.messageId);
    flatListRef.current?.scrollToIndex({
      index: match.messageIndex,
      animated: true,
      viewPosition: 0.45,
    });
  }, []);

  const handleLifecycleEvent = useCallback(
    (event: ConversationLifecycleEvent) => {
      if (!ownsCloudThread()) return;
      switch (event.type) {
        case 'turn-started':
          setFailedMessages((prev) => {
            if (!prev.has(event.messageId)) return prev;
            const next = new Map(prev);
            next.delete(event.messageId);
            return next;
          });
          if (!isLocalProvider) setInputText('');
          setIsLoading(true);
          setPreparingSend(false);
          setStreamingText('');
          break;
        case 'agent-reset':
          setAgentActivities([]);
          setPendingAgentApproval(null);
          setApprovalAction(null);
          setAgentPauseReason(null);
          setAgentError(null);
          setAgentNotice(null);
          break;
        case 'clear-approval-action':
          setApprovalAction(null);
          break;
        case 'clear-approval':
          setPendingAgentApproval(null);
          setApprovalAction(null);
          break;
        case 'text':
          setStreamingText(event.text);
          scrollToBottom();
          break;
        case 'activity':
          upsertAgentActivity(
            event.callId,
            event.name,
            event.status,
            event.detail,
            event.approvalDecision,
          );
          break;
        case 'approval-required':
          setPendingAgentApproval({
            invocationId: event.approval.invocationId,
            callId: event.approval.callId,
            name: event.approval.name,
            message: event.approval.message,
            ...(event.approval.scope ? { scope: event.approval.scope } : {}),
          });
          break;
        case 'notice':
          setAgentNotice(event.code);
          break;
        case 'phase':
          setAgentPhase(event.phase);
          break;
        case 'pause':
          setAgentPauseReason(event.reason);
          break;
        case 'canonical-read-failed':
          setHistoryError(getChatHistoryErrorMessage(event.error));
          break;
        case 'canonical-reload':
          if (isLocalProvider) {
            historyRead.current++;
            setHistoryError(null);
            const optimistic = lastOptimisticMessage.current;
            if (optimistic && event.messages.some(message => message.id === optimistic.id)) {
              lastOptimisticMessage.current = null;
            } else if (optimistic) {
              // Preflight failed before a canonical user turn existed. Keep
              // every unsent part in the composer, including text documents.
              setInputText(optimistic.content);
              setPendingAttachments([...(optimistic.transientAttachments ?? [])]);
            }
            markThreadRead(sessionId, event.messages, event.messages.length).catch(() => undefined);
            refreshSessionTitle().catch(() => undefined);
          }
          setMessages(event.messages);
          assistantHapticsRef.current?.observe(event.messages);
          break;
        case 'failure':
          // A user cancel is never reported as an ordinary failure.
          if (event.kind !== 'cancelled') {
            if (event.beforeRetry) {
              // No new attempt was recorded. A declined picker or a changed
              // target must not overwrite the original durable outcome.
              setComposerError(event.message);
              break;
            }
            if (isLocalProvider && lastOptimisticMessage.current?.id === event.messageId) {
              lastOptimisticMessage.current = null;
              setComposerError(event.message);
              if (agentEnabled) setAgentError(event.message);
              break;
            }
            setFailedMessages((prev) =>
              new Map(prev).set(event.messageId, event.message),
            );
            const optimistic = lastOptimisticMessage.current;
            if (optimistic && optimistic.id === event.messageId) {
              // The server rejected the turn before writing the user message.
              // Keep the local bubble so the actionable failure and retry stay
              // attached to what the user actually sent.
              setMessages(prev =>
                prev.some(
                  message =>
                    message.id === optimistic.id ||
                    (message.role === 'user' &&
                      message.content === optimistic.content),
                )
                  ? prev
                  : [...prev, optimistic],
              );
            }
            if (supportsLocalAgent && agentEnabled) {
              setAgentPauseReason(null);
              setAgentError(event.message);
            }
          }
          break;
        default:
          break;
      }
    },
    [
      agentEnabled,
      isLocalProvider,
      markThreadRead,
      ownsCloudThread,
      refreshSessionTitle,
      sessionId,
      scrollToBottom,
      supportsLocalAgent,
      upsertAgentActivity,
    ],
  );

  useFocusEffect(
    useCallback(() => {
      if (!isLocalProvider) return;
      handleLifecycleEvent({ type: 'agent-reset' });
      setAgentPhase('idle');
      return observeLocalTurn(runtime, sessionId, {
        emit: handleLifecycleEvent,
        onChange: turn => {
          setObservedTurn(turn);
          setIsLoading(Boolean(turn));
          if (!turn) setStreamingText('');
        },
      });
    }, [handleLifecycleEvent, isLocalProvider, runtime, sessionId]),
  );

  const getOrchestrator = useCallback(
    (): ConversationOrchestrator =>
      new ConversationOrchestrator(
        {
          runtime,
          loadCanonicalMessages: loadMessages,
          refreshSessionTitle: () => {
            void refreshSessionTitle();
          },
        },
        (input) =>
          runtime.sendMessage(sessionId, input.content, {
            messageId: input.messageId,
            ...(input.attachments ? { attachments: input.attachments } : {}),
          }),
      ),
    [loadMessages, refreshSessionTitle, runtime, sessionId],
  );

  const runTurn = useCallback(
    async (
      content: string,
      messageId: string,
      userTimestamp: number,
      useLocalAgent: boolean,
      attachments: readonly ChatAttachment[],
      retryAttemptId?: string,
    ) => {
      if (isLocalProvider) {
        return dispatchLocalTurn(runtime, sessionId, {
          content, messageId, userTimestamp, agentEnabled: useLocalAgent, attachments,
          localRetry: retryAttemptId ? localRetryInteraction(retryAttemptId, holdDraftSelection.current) : undefined,
        }, createLocalMessageId);
      }
      const orchestrator = getOrchestrator();
      orchestratorRef.current = orchestrator;
      try {
        await orchestrator.dispatchTurn(
          {
            content,
            messageId,
            agentEnabled: useLocalAgent,
            userTimestamp,
            ...(attachments.length > 0 ? { attachments } : {}),
          },
          { emit: handleLifecycleEvent },
          createLocalMessageId,
        );
      } finally {
        orchestratorRef.current = null;
        setStreamingText('');
        setIsLoading(false);
      }
    },
    [getOrchestrator, handleLifecycleEvent, isLocalProvider, runtime, sessionId],
  );

  const sendMessage = useCallback(
    async (text?: string, existingMessage?: ChatMessage) => {
      // A retry resends the already-persisted turn and must not attach the new
      // composer selection again. A cloud agent reuses the attachment references
      // already uploaded for the original turn.
      const attachments = existingMessage
        ? isCloudPi
          ? existingMessage.transientAttachments ?? []
          : []
        : pendingAttachments;
      const content = (text ?? existingMessage?.content ?? inputText).trim();
      if (
        (!content && attachments.length === 0 && !(isLocalProvider && existingMessage?.localTurn)) ||
        !ownsCloudThread() ||
        sendingRef.current ||
        isLoading ||
        (isCloudHost && (!cloudAuthorityActive || !cloudCanSend)) ||
        (isLocalProvider && (agentModeLoading || composerMutationPending()))
      ) {
        return;
      }
      if (isCloudPi && !content) {
        setComposerError('请先输入消息文字，附件需要随文字一起发送');
        return;
      }
      // Cloud uploads finish before sending. Never create a message bubble while an
      // attachment is still missing its server reference.
      if (isCloudPi && attachments.length > 0 && !canUpload) {
        setComposerError('此应用不支持发送附件');
        return;
      }
      if (isCloudPi && attachments.some(item => !item.remoteId)) {
        return;
      }
      if (
        isCloudPi &&
        !imageAttachmentEnabled &&
        attachments.some(item => item.kind === 'image')
      ) {
        setComposerError(
          '当前模型不支持图片，请移除图片或切换到支持视觉的模型',
        );
        return;
      }
      // Text files have no Host-side representation in Remote V1; refuse rather
      // than silently dropping the user's attachment.
      if (
        !isLocalProvider &&
        !isCloudPi &&
        attachments.some(item => item.kind === 'file')
      ) {
        return;
      }

      sendingRef.current = true;
      setPreparingSend(true);
      setComposerError(null);
      setModelNotice(null);
      try {
        let effectiveStrength: AgentExecutionStrengthId = 'plain';
        if (supportsLocalAgent && runtime.getEffectiveAgentStrength) {
          try {
            effectiveStrength = await runtime.getEffectiveAgentStrength(sessionId);
            setAgentStrength(effectiveStrength);
          } catch {
            // Let the runtime send surface the fail-closed strength error instead
            // of silently downgrading this turn to plain chat.
            effectiveStrength = agentStrength;
          }
        }
        const useLocalAgent = supportsLocalAgent && effectiveStrength !== 'plain';
        // Retry reuses the same user message id so an uncertain reconnect cannot
        // duplicate the user message (Remote Host V1 requires a stable messageId).
        const userMsg: ChatMessage = existingMessage ?? {
          id: createLocalMessageId(),
          role: 'user',
          content,
          timestamp: new Date(),
          // Show the picked image immediately. The canonical reload that follows
          // the turn replaces this with the durable `file://` copy.
          ...(isLocalProvider
            ? {
                parts: attachments
                  .map(toPendingImageAttachment)
                  .filter((item): item is LocalMessageAttachment => item !== null)
                  .map(item => ({
                    type: 'image' as const,
                    image: item.uri,
                    filename: item.name,
                    mediaType: item.mimeType,
                  })),
              }
            : {}),
          ...(isCloudPi && attachments.length > 0
            ? { transientAttachments: attachments }
            : {}),
        };
        lastOptimisticMessage.current = existingMessage ? null :
          isLocalProvider ? { ...userMsg, transientAttachments: attachments } : userMsg;
        if (!existingMessage) {
          setMessages((prev) => [...prev, userMsg]);
          if (isLocalProvider) setInputText('');
          setPendingAttachments([]);
          for (const attachment of attachments) {
            clearUpload(attachment.id);
          }
        }

        // Haptic feedback fires for every user-initiated send (including retries)
        // so the interaction contract "my question was delivered" matches what
        // users feel. It runs in parallel with runTurn — no await, the network
        // path must never wait on the vibrator.
        void lightImpact();

        await runTurn(
          content,
          userMsg.id,
          userMsg.timestamp.getTime(),
          useLocalAgent,
          attachments,
          existingMessage?.localTurn?.attemptId,
        );
      } finally {
        sendingRef.current = false;
        setPreparingSend(false);
      }
    },
    [
      agentModeLoading,
      agentStrength,
      clearUpload,
      composerMutationPending,
      cloudAuthorityActive,
      cloudCanSend,
      canUpload,
      imageAttachmentEnabled,
      ownsCloudThread,
      isCloudHost,
      isCloudPi,
      isLocalProvider,
      inputText,
      isLoading,
      pendingAttachments,
      runTurn,
      runtime,
      sessionId,
      setAgentStrength,
      supportsLocalAgent,
    ],
  );

  const handleStop = useCallback(() => {
    if (!ownsCloudThread()) return;
    const orchestrator = isLocalProvider ? observedTurn?.orchestrator : orchestratorRef.current;
    if (isLocalProvider && !orchestrator) return;
    if (orchestrator) {
      orchestrator.cancel();
    } else {
      runtime.cancelActiveRun();
    }
    if (supportsLocalAgent && agentEnabled) {
      setPendingAgentApproval(null);
      setApprovalAction(null);
      setAgentPauseReason('cancelled');
      setAgentPhase('paused');
    }
  }, [agentEnabled, isLocalProvider, observedTurn, ownsCloudThread, runtime, supportsLocalAgent]);

  const showDesktopThreadWorkspace = useCallback(() => {
    if (!isLocalProvider || isLoadingThreadWorkspace) return;
    setIsLoadingThreadWorkspace(true);
    void (async () => {
      try {
        const projection =
          await desktopThreadWorkspaceService.getWorkspace(sessionId);
        setThreadWorkspace(projection);
        if (projection.status === 'active' && projection.workspace) {
          Alert.alert(
            '远程工作空间',
            [
              'Mira Desktop 已为当前线程创建私有工作空间。',
              `引用：${projection.workspace.ref}`,
              `目录当前可用：${projection.workspace.available ? '是' : '否'}`,
              '成果文件保留在 Mira Desktop；手机端不会虚构本机目录。',
            ].join('\n'),
          );
          return;
        }
        if (projection.status === 'ended') {
          // A discovery read can show `ended` while an earlier end request was
          // never confirmed. Do not present that as proven cleanup success.
          Alert.alert(
            '远程线程已标记结束',
            projection.workspace
              ? ['Mira Desktop 已把该线程标记为结束，已有文件仍保留。', `引用：${projection.workspace.ref}`, desktopThreadBinding?.endState === 'confirmed' ? '清理已确认。' : '清理尚未确认，可重试结束。'].join('\n')
              : 'Mira Desktop 已把该线程标记为结束，没有已生成的远程工作空间。可使用「重试结束远程线程」再次确认清理结果。',
          );
          return;
        }
        Alert.alert(
          '尚无远程工作空间',
          '当前线程还没有实际执行需要 Mira Desktop 工作空间的工具，因此没有生成目录。',
        );
      } catch (error) {
        if (error instanceof DesktopThreadWorkspaceError) {
          Alert.alert(
            '无法读取远程工作空间',
            `${error.message}${error.retryable ? ' 请检查连接后重试。' : ''}`,
          );
          return;
        }
        Alert.alert('无法读取远程工作空间', '请检查 Mira Desktop 连接后重试。');
      } finally {
        setIsLoadingThreadWorkspace(false);
      }
    })();
  }, [desktopThreadBinding, isLoadingThreadWorkspace, isLocalProvider, sessionId]);

  const endDesktopThread = useCallback(() => {
    if (!isLocalProvider || isEndingThread) return;
    Alert.alert(
      '结束远程线程',
      '这会停止该线程在 Mira Desktop 上仍在运行的远程任务和终端会话。已有文件与成果会保留，不会删除本机聊天。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '结束',
          style: 'destructive',
          onPress: () => {
            setIsEndingThread(true);
            void (async () => {
              try {
                const result =
                  await desktopThreadWorkspaceService.endThread(sessionId);
                if (result.kind === 'no_remote_work') {
                  setDesktopThreadBinding(null);
                  setThreadWorkspace(null);
                  Alert.alert(
                    '无需结束',
                    '当前线程还没有绑定 Mira Desktop 的远程工作。',
                  );
                  return;
                }
                setThreadWorkspace(result.projection);
                await refreshDesktopThreadBinding();
                Alert.alert(
                  '远程线程已结束',
                  [
                    'Mira Desktop 已确认该线程结束。',
                    `停止进行中的调用：${result.projection.stoppedInvocations ?? '未提供'}；停止终端会话：${result.projection.stoppedTerminalSessions ?? '未提供'}。`,
                    '已有文件与成果仍保留。',
                    ...(result.localEndRecorded === false
                      ? ['本机结束状态未能保存，后续可能需要再次确认结束。']
                      : []),
                  ].join('\n'),
                );
              } catch (error) {
                const message = error instanceof DesktopThreadWorkspaceError
                  ? error.message
                  : '无法确认 Mira Desktop 已结束该线程。';
                Alert.alert(
                  '结束未确认',
                  `${message} 本机聊天未被删除；请检查连接后重试。`,
                );
              } finally {
                setIsEndingThread(false);
              }
            })();
          },
        },
      ],
    );
  }, [isEndingThread, isLocalProvider, refreshDesktopThreadBinding, sessionId]);

  const openMenu = useCallback(() => {
    void refreshDesktopThreadBinding();
    menuButtonRef.current?.measureInWindow((x, y, width, height) => {
      setMenuAnchor({
        top: y + height + spacing.xs,
        right: Math.max(spacing.sm, windowWidth - x - width),
      });
      setIsMenuVisible(true);
    });
  }, [refreshDesktopThreadBinding, windowWidth]);

  const handleRetry = useCallback(
    (msg: ChatMessage) => {
      void sendMessage(undefined, msg);
    },
    [sendMessage],
  );

  const renderItem = useCallback(
    ({ item }: { item: ChatMessage }) => (
      <ChatMessageRow
        item={item}
        colors={colors}
        threadId={sessionId}
        showAttachments={!isCloudHost && !isCloudPi}
        failureMessage={item.role === 'user' && item.id !== observedTurn?.messageId &&
          item.localTurn?.outcome !== 'completed'
          ? failedMessages.get(item.id) ?? localTurnMessage(item.localTurn)
          : undefined}
        searchFocused={item.id === searchFocusMessageId}
        onRetry={handleRetry}
      />
    ),
    [colors, failedMessages, handleRetry, isCloudHost, isCloudPi, observedTurn, searchFocusMessageId, sessionId],
  );

  const renderFooter = useCallback(() => {
    const showAgentState =
      supportsLocalAgent &&
      agentEnabled &&
      (agentPhase !== 'idle' ||
        agentActivities.length > 0 ||
        pendingAgentApproval !== null ||
        agentNotice !== null ||
        agentError !== null);
    if (!streamingText && !isLoading && !showAgentState) return null;

    return (
      <View>
        {showAgentState ? (
          <LocalAgentRunCard
            phase={agentPhase}
            pauseReason={agentPauseReason}
            activities={agentActivities}
            approval={pendingAgentApproval}
            approvalAction={approvalAction}
            notice={agentNotice}
            error={agentError}
            onApproval={handleAgentApproval}
          />
        ) : null}
        {streamingText || isLoading ? (
          <ChatStreamingBubble
            streamingText={streamingText}
            thinkingColor={colors.text.soft}
          />
        ) : null}
      </View>
    );
  }, [
    agentActivities,
    agentEnabled,
    agentError,
    agentNotice,
    agentPauseReason,
    agentPhase,
    approvalAction,
    colors.text.soft,
    handleAgentApproval,
    isLoading,
    pendingAgentApproval,
    streamingText,
    supportsLocalAgent,
  ]);

  return (
    <SafeAreaView
      style={[styles.safeArea, { backgroundColor: colors.bg.canvas }]}
      edges={['top', 'bottom']}
    >
      <View
        style={[
          styles.header,
          {
            borderBottomColor: colors.border.soft,
            backgroundColor: colors.bg.canvas,
          },
        ]}
      >
        <View style={styles.headerLeading}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回"
            hitSlop={8}
            onPress={() => navigation.goBack()}
            style={({ pressed }) => [
              styles.iconButton,
              pressed && { backgroundColor: colors.bg.soft },
            ]}
          >
            <ChevronLeft size={24} color={colors.text.ink} />
          </Pressable>
        </View>
        <View style={styles.headerTitleGroup}>
          <Text style={[styles.headerTitle, { color: colors.text.ink }]} numberOfLines={1}>
            {sessionTitle}
          </Text>
          <Text style={[styles.headerSource, { color: colors.text.soft }]} numberOfLines={1}>
            {isLocalProvider
              ? (selectedLocalModel ? `${selectedLocalModel.providerName} · ${selectedLocalModel.model}` : controls.supportsModels ? 'Local Provider' : `${providerName || 'Local Provider'}${providerModel ? ` · ${providerModel}` : ''}`)
              : isCloudPi
                ? [providerName || '云端应用', selectedModel && composerModelLabel(selectedModel)].filter(Boolean).join(' · ')
                : 'Remote Host'}
          </Text>
        </View>
        <View
          style={[
            styles.headerActionGroup,
            {
              backgroundColor: colors.bg.card,
              borderColor: colors.border.default,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={shareAccessibilityLabel}
            accessibilityState={{ disabled: shareDisabled, busy: isSharing }}
            disabled={shareDisabled}
            onPress={() => void handleShare()}
            style={({ pressed }) => [
              styles.groupButton,
              pressed && !shareDisabled && { backgroundColor: colors.bg.soft },
              shareDisabled && { opacity: 0.5 },
            ]}
          >
            {isSharing ? (
              <ActivityIndicator size="small" color={colors.text.ink} />
            ) : (
              <Share2 size={19} color={colors.text.ink} strokeWidth={2} />
            )}
          </Pressable>
          <View
            style={[
              styles.groupDivider,
              { backgroundColor: colors.border.default },
            ]}
          />
          <Pressable
            ref={menuButtonRef}
            collapsable={false}
            accessibilityRole="button"
            accessibilityLabel="打开会话菜单"
            onPress={openMenu}
            style={({ pressed }) => [
              styles.groupButton,
              pressed && { backgroundColor: colors.bg.soft },
            ]}
          >
            <MoreVertical size={20} color={colors.text.ink} strokeWidth={2.2} />
          </Pressable>
        </View>
      </View>

      <ConversationMenu
        visible={isMenuVisible}
        title={sessionTitle}
        anchor={menuAnchor}
        onClose={() => setIsMenuVisible(false)}
        onShare={() => void handleShare()}
        shareDisabled={shareDisabled}
        shareDisabledAccessibilityLabel={shareAccessibilityLabel}
        {...(isLocalProvider && desktopThreadBinding
          ? {
              onViewWorkspace: showDesktopThreadWorkspace,
              viewWorkspaceDisabled: isLoadingThreadWorkspace,
              viewWorkspaceDisabledAccessibilityLabel:
                '查看远程工作空间，正在读取',
              onEndThread: endDesktopThread,
              endThreadDisabled: isEndingThread || desktopThreadBinding.endState === 'confirmed',
              endThreadDisabledAccessibilityLabel:
                '结束远程线程，正在处理',
              endThreadLabel:
                desktopThreadBinding.endState === 'confirmed'
                  ? '结束远程线程'
                  : desktopThreadBinding.endState === 'pending' || threadWorkspace?.status === 'ended'
                  ? '重试结束远程线程'
                  : '结束远程线程',
            }
          : {})}
        onFindInChat={openSearch}
        onDelete={handleDelete}
        deleteDisabled={isDeleting || !canDelete}
        deleteDisabledAccessibilityLabel={
          isDeleting
            ? '删除会话，正在删除'
            : '删除会话，当前 Mira Host 未授权删除'
        }
      />

      <ShareMessageSelector
        visible={isShareSelecting}
        messages={shareSnapshot}
        busy={isSharing}
        onCancel={() => {
          setIsShareSelecting(false);
          setShareSnapshot([]);
        }}
        onConfirm={(selectedIds) => void handleConfirmShare(selectedIds)}
      />

      {isSearchVisible ? (
        <ConversationSearchBar
          messages={messages}
          onFocusMatch={focusSearchMatch}
          onClearFocus={clearSearchFocus}
          onClose={closeSearch}
        />
      ) : null}

      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
      >
        <ChatComposer
          key={sessionId}
          holdDraftSelectionRef={isLocalProvider ? holdDraftSelection : undefined}
          value={inputText}
          onChangeText={text => {
            setInputText(text);
            if (composerError) setComposerError(null);
          }}
          placeholder={isCloudHost && !cloudCanSend ? '当前 Cloud Host 尚未授予消息发送权限' : isCloudPi ? '输入消息...' : '给 Mira 发消息...'}
          editable={cloudAuthorityActive && (!isCloudHost || cloudCanSend) &&
            (!isLoading || observedTurn?.retrying === true)}
          running={isLoading}
          onSend={() => void sendMessage()}
          onStop={handleStop}
          stopLabel={hostMessages ? '停止接收（Host 继续运行）' : undefined}
          strength={controls.supportsStrength ? agentStrength : undefined}
          followsGlobal={controls.override === null}
          strengthReady={controls.strengthReady}
          models={controls.supportsModels ? controls.models : undefined}
          modelsReady={controls.modelsReady}
          busy={preparingSend || (isLocalProvider && agentModeLoading)}
          error={controls.error}
          onRefresh={() => void refreshComposer()}
          onStrength={value => { if (!sendingRef.current) void controls.chooseStrength(value); }}
          onModel={modelId => {
            if (sendingRef.current || !ownsCloudThread()) return;
            const option = controls.models.find(
              item => composerModelId(item) === modelId,
            );
            void controls.chooseModel(modelId).then(selected => {
              if (selected && option && ownsCloudThread()) {
                setModelNotice(
                  `已切换到 ${composerModelLabel(option)}，下一条消息生效`,
                );
              }
            });
          }}
          modelNotice={modelNotice}
          attachments={pendingAttachments}
          attachmentUploads={Object.values(attachmentUploads)}
          onRetryAttachment={attachmentId => {
            const attachment = pendingAttachments.find(
              item => item.id === attachmentId,
            );
            if (attachment) startAttachmentUpload(attachment);
          }}
          fileAttachmentEnabled={isLocalProvider || canUpload}
          imageAttachmentEnabled={imageAttachmentEnabled}
          imageAttachmentDisabledReason={imageAttachmentDisabledReason}
          attachmentsEnabled={!isCloudHost && (!isCloudPi || canUpload)}
          attachmentError={composerError}
          onAddAttachment={attachment => {
            if (!ownsCloudThread() || (isCloudPi && !canUpload)) return;
            if (adapter && attachment.kind === 'image') {
              const images = pendingAttachments.filter(
                item => item.kind === 'image',
              );
              if (images.length >= adapter.maxImages) {
                setComposerError(`每条消息最多发送 ${adapter.maxImages} 张图片`);
                return;
              }
              const totalBytes =
                images.reduce((total, item) => total + item.size, 0) +
                attachment.size;
              if (totalBytes > adapter.maxFileBytes) {
                setComposerError(`图片总大小超过 ${formatAttachmentSize(adapter.maxFileBytes)}，请减少图片后重试`);
                return;
              }
            }
            setComposerError(null);
            setPendingAttachments(prev => [...prev, attachment]);
            startAttachmentUpload(attachment);
          }}
          onRemoveAttachment={removeAttachment}
        >
        <FlatList
          ref={flatListRef}
          data={messages}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.messageList}
          onContentSizeChange={scrollToBottom}
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            flatListRef.current?.scrollToOffset({
              offset: Math.max(0, averageItemLength * index),
              animated: true,
            });
          }}
          ListEmptyComponent={
            isLoadingHistory ? (
              <MessageHistorySkeleton colors={colors} />
            ) : historyError ? (
              <View style={styles.historyErrorState}>
                <Text
                  style={[styles.historyErrorText, { color: colors.text.muted }]}
                >
                  {historyError}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="重新加载聊天记录"
                  onPress={retryHistory}
                  style={({ pressed }) => [
                    styles.historyRetryButton,
                    {
                      backgroundColor: pressed
                        ? colors.primaryActive
                        : colors.primary,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.historyRetryText,
                      { color: colors.onPrimary },
                    ]}
                  >
                    重试
                  </Text>
                </Pressable>
              </View>
            ) : null
          }
          ListFooterComponent={renderFooter}
        />

        </ChatComposer>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  header: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconButton: {
    width: sizing.touchTarget,
    height: sizing.touchTarget,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerLeading: {
    width: sizing.touchTarget * 2,
    alignItems: 'flex-start',
  },
  headerActionGroup: {
    width: sizing.touchTarget * 2,
    height: sizing.buttonHeight,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.full,
    overflow: 'hidden',
  },
  groupButton: {
    flex: 1,
    height: sizing.buttonHeight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupDivider: { width: StyleSheet.hairlineWidth, height: 20 },
  headerTitle: {
    fontFamily: Platform.select({ ios: 'Georgia', android: 'serif' }),
    fontSize: fontSize.xl,
    fontWeight: '600',
    textAlign: 'center',
  },
  headerTitleGroup: { flex: 1, minWidth: 0, alignItems: 'center' },
  headerSource: { fontSize: fontSize.xs, marginTop: 1 },
  container: { flex: 1 },
  messageList: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm,
  },
  historyErrorState: {
    flex: 1,
    minHeight: 300,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    gap: spacing.md,
  },
  historyErrorText: {
    maxWidth: 320,
    textAlign: 'center',
    fontSize: fontSize.bodyMd,
    lineHeight: 22,
  },
  historyRetryButton: {
    minWidth: 96,
    height: sizing.touchTarget,
    borderRadius: radius.full,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyRetryText: { fontSize: fontSize.button, fontWeight: '600' },
});
