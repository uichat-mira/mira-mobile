import React, { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Image,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Slider from '@react-native-community/slider';
import {
  ArrowUp,
  Camera,
  Check,
  File,
  Gauge,
  Image as ImageIcon,
  Layers,
  Plus,
  Square,
  X,
} from 'lucide-react-native';
import { useTheme } from '../theme/ThemeContext';
import { fontSize, radius, shadows, sizing, spacing } from '../theme/tokens';
import {
  AGENT_EXECUTION_STRENGTHS,
  type AgentExecutionStrengthId,
} from '../settings/agentExecutionStrength';
import {
  attachmentRejectionReason,
  formatAttachmentSize,
  type ChatAttachment,
} from './chatAttachment';
import type { ComposerAttachmentUpload } from './attachmentUpload';
import {
  composerModelDetail,
  composerModelId,
  composerModelLabel,
  type ComposerModelCandidate,
} from './composerModel';
import {
  AttachmentSelectionError,
  captureImageAttachment,
  pickFileAttachment,
  pickImageAttachment,
} from './chatAttachmentPicker';

type Popup = 'attachments' | 'strength' | 'models';
type AttachmentSource = 'image' | 'camera' | 'file';
export type HoldDraftSelection = () => (() => void) | undefined;

interface Props {
  holdDraftSelectionRef?: React.Ref<HoldDraftSelection>;
  children?: ReactNode;
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  editable: boolean;
  running: boolean;
  onSend: () => void;
  onStop: () => void;
  stopLabel?: string;
  strength?: AgentExecutionStrengthId;
  followsGlobal: boolean;
  strengthReady: boolean;
  models?: readonly ComposerModelCandidate[];
  modelsReady: boolean;
  busy: boolean;
  error: string | null;
  onRefresh: () => void;
  onStrength: (strength: AgentExecutionStrengthId | null) => void;
  onModel: (modelId: string) => void;
  /** Post-switch confirmation, shown outside the model menu. */
  modelNotice?: string | null;
  attachments?: readonly ChatAttachment[];
  onAddAttachment?: (attachment: ChatAttachment) => void;
  onRemoveAttachment?: (attachmentId: string) => void;
  /** Upload state for runtimes that pre-upload before sending. */
  attachmentUploads?: readonly ComposerAttachmentUpload[];
  onRetryAttachment?: (attachmentId: string) => void;
  /** Text files only work on runtimes with a text attachment protocol. */
  fileAttachmentEnabled?: boolean;
  /** Cloud Pi disables images for a model that does not declare vision. */
  imageAttachmentEnabled?: boolean;
  imageAttachmentDisabledReason?: string | null;
  /** Pi text conversations have no attachment protocol; hide the picker entirely. */
  attachmentsEnabled?: boolean;
  attachmentError?: string | null;
}
const attachmentEntries: Array<{
  source: AttachmentSource;
  label: string;
  Icon: typeof ImageIcon;
  hint: string;
}> = [
  { source: 'image', label: '图片', Icon: ImageIcon, hint: '从相册选择一张图片' },
  { source: 'camera', label: '拍照', Icon: Camera, hint: '使用相机拍摄一张照片' },
  { source: 'file', label: '文件', Icon: File, hint: '选择一个文本类文件' },
];

const selectionMessage = (error: unknown): string => {
  if (error instanceof AttachmentSelectionError) return error.message;
  return '无法读取所选附件';
};

export function ChatComposer(props: Props) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [selecting, setSelecting] = useState<AttachmentSource | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const activePopup = useRef<Popup | null>(null);
  const updatePopup = useCallback((next: Popup | null) => {
    activePopup.current = next;
    setPopup(next);
  }, []);
  // An open menu owns its expanded anchor independently of native focus.
  const expanded = focused || popup !== null;
  const [composerHeight, setComposerHeight] = useState(60);
  const [availableHeight, setAvailableHeight] = useState(400);
  const [preview, setPreview] = useState<number | null>(null);
  const input = useRef<TextInput>(null);
  const selection = useRef<{ start: number; end: number } | undefined>(undefined);
  const promptOpen = useRef(false);
  useImperativeHandle(props.holdDraftSelectionRef, () => () => {
    const editor = input.current;
    if (!editor?.isFocused()) return undefined;
    const range = selection.current;
    promptOpen.current = true;
    return () => {
      promptOpen.current = false;
      // Only the native dialog was borrowing focus. Never move the cursor
      // on a different screen or when a later network response arrives.
      if (input.current !== editor || AppState.currentState !== 'active') return;
      editor.focus();
      if (range) editor.setSelection(range.start, range.end);
    };
  }, []);
  const selected = props.models?.find(option => option.selected);
  const selectedLabel = selected ? composerModelLabel(selected) : '未选择';
  const strengthIndex = Math.max(
    0,
    AGENT_EXECUTION_STRENGTHS.findIndex(item => item.id === props.strength),
  );
  const currentStrength = AGENT_EXECUTION_STRENGTHS[preview ?? strengthIndex];
  const disabled = props.running || props.busy;
  const attachments = props.attachments ?? [];
  const uploads = props.attachmentUploads ?? [];
  const uploadFor = (attachmentId: string) =>
    uploads.find(upload => upload.attachmentId === attachmentId);
  const uploadsPending = attachments.some(attachment => {
    const upload = uploadFor(attachment.id);
    return upload !== undefined && upload.status !== 'uploaded';
  });
  const sendDisabled =
    (!props.editable ||
      props.busy ||
      uploadsPending ||
      (!props.value.trim() && attachments.length === 0));
  const fileAttachmentEnabled = props.fileAttachmentEnabled !== false;
  const imageAttachmentEnabled = props.imageAttachmentEnabled !== false;
  const imageAttachmentDisabledReason =
    props.imageAttachmentDisabledReason ?? '当前模型不支持图片';
  const attachmentsEnabled = props.attachmentsEnabled !== false;
  const attachmentError = localError ?? props.attachmentError ?? null;
  const close = () => {
    updatePopup(null);
    setPreview(null);
  };
  useEffect(() => {
    const listener = Keyboard.addListener('keyboardDidHide', () => {
      // Toolbar interaction can hide the IME without ending editing.
      // Outside a menu, preserve normal Back/dismiss behavior even if
      // Android does not send a separate TextInput blur event.
      if (activePopup.current !== null || promptOpen.current) return;
      input.current?.blur();
      setFocused(false);
    });
    return () => listener.remove();
  }, []);
  useEffect(() => {
    if (!popup) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      updatePopup(null);
      setPreview(null);
      return true;
    });
    return () => listener.remove();
  }, [popup, updatePopup]);
  useEffect(() => {
    if (props.running) {
      updatePopup(null);
      setPreview(null);
    }
  }, [props.running, updatePopup]);
  const open = (next: Popup) => {
    if (popup === next) {
      close();
      return;
    }
    setPreview(null);
    setLocalError(null);
    updatePopup(next);
    if (next !== 'attachments') props.onRefresh();
  };
  const selectAttachment = async (source: AttachmentSource) => {
    if (selecting) return;
    close();
    setLocalError(null);
    setSelecting(source);
    try {
      const picked =
        source === 'image'
          ? await pickImageAttachment()
          : source === 'camera'
          ? await captureImageAttachment()
          : await pickFileAttachment();
      const rejection = attachmentRejectionReason(attachments, picked);
      if (rejection) {
        setLocalError(rejection);
        return;
      }
      props.onAddAttachment?.(picked);
    } catch (error) {
      if (
        error instanceof AttachmentSelectionError &&
        error.code === 'cancelled'
      ) {
        return;
      }
      setLocalError(selectionMessage(error));
    } finally {
      setSelecting(null);
    }
  };
  const control = (
    label: string,
    icon: ReactNode,
    action: () => void,
    unavailable = false,
    active = false,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: unavailable, expanded: active }}
      disabled={unavailable}
      onPress={action}
      style={({ pressed }) => [
        styles.control,
        (pressed || active) && { backgroundColor: colors.bg.soft },
        unavailable && styles.dim,
      ]}
    >
      {icon}
    </Pressable>
  );
  const menuRow = (
    label: string,
    onPress: () => void,
    icon?: ReactNode,
    inactive = false,
    detail?: string,
    checked?: boolean,
    key?: string,
    hint?: string,
  ) => (
    <Pressable
      key={key ?? label}
      accessibilityRole="button"
      accessibilityLabel={detail ? `${label}，${detail}` : label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: inactive, selected: checked }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.menuRow,
        pressed && { backgroundColor: colors.bg.soft },
        inactive && styles.dim,
      ]}
    >
      {icon}
      <View style={styles.rowText}>
        <Text style={[styles.menuText, { color: colors.text.ink }]}>
          {label}
        </Text>
        {detail ? (
          <Text style={[styles.detail, { color: colors.text.muted }]}>
            {detail}
          </Text>
        ) : null}
      </View>
      {checked ? <Check size={18} color={colors.primary} /> : null}
    </Pressable>
  );
  return (
    <View
      style={styles.root}
      onLayout={event => setAvailableHeight(event.nativeEvent.layout.height)}
    >
      <View
        style={styles.root}
        importantForAccessibility={popup ? 'no-hide-descendants' : 'auto'}
      >
        {props.children}
      </View>
      <View
        testID="composer-container"
        onLayout={event => setComposerHeight(event.nativeEvent.layout.height)}
        style={[styles.bar, { backgroundColor: colors.bg.canvas }]}
      >
        {attachments.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.attachmentStrip}
            keyboardShouldPersistTaps="always"
          >
            {attachments.map(attachment => {
              const upload = uploadFor(attachment.id);
              const uploadFailed = upload?.status === 'failed';
              return (
                <View
                  key={attachment.id}
                  testID={`composer-attachment-${attachment.id}`}
                  style={[
                    styles.attachmentChip,
                    {
                      backgroundColor: colors.bg.soft,
                      borderColor: uploadFailed
                        ? colors.status.error
                        : colors.border.default,
                    },
                  ]}
                >
                  {attachment.kind === 'image' && attachment.dataUrl ? (
                    <Image
                      source={{ uri: attachment.dataUrl }}
                      style={styles.attachmentThumb}
                    />
                  ) : (
                    <File size={16} color={colors.text.muted} />
                  )}
                  <View style={styles.attachmentText}>
                    <Text
                      numberOfLines={1}
                      style={[styles.attachmentName, { color: colors.text.ink }]}
                    >
                      {attachment.name}
                    </Text>
                    <Text
                      style={[
                        styles.attachmentMeta,
                        {
                          color: uploadFailed
                            ? colors.status.error
                            : colors.text.muted,
                        },
                      ]}
                    >
                      {upload?.status === 'uploading'
                        ? `上传中 ${Math.round(upload.progress * 100)}%`
                        : uploadFailed
                          ? upload.error ?? '上传失败，请重试'
                          : `${attachment.kind === 'image' ? '图片' : '文件'} · ${formatAttachmentSize(
                              attachment.size,
                            )}${attachment.truncated ? ' · 内容超长已截断' : ''}`}
                    </Text>
                    {upload?.status === 'uploading' ? (
                      <View
                        style={[
                          styles.uploadTrack,
                          { backgroundColor: colors.border.default },
                        ]}
                      >
                        <View
                          style={[
                            styles.uploadFill,
                            {
                              backgroundColor: colors.primary,
                              width: `${Math.round(upload.progress * 100)}%`,
                            },
                          ]}
                        />
                      </View>
                    ) : null}
                    {uploadFailed && props.onRetryAttachment ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`重试上传附件 ${attachment.name}`}
                        onPress={() => props.onRetryAttachment?.(attachment.id)}
                        style={styles.attachmentRetry}
                      >
                        <Text
                          style={[
                            styles.attachmentRetryText,
                            { color: colors.status.error },
                          ]}
                        >
                          重试上传
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`移除附件 ${attachment.name}`}
                    hitSlop={8}
                    onPress={() => props.onRemoveAttachment?.(attachment.id)}
                    style={styles.attachmentRemove}
                  >
                    <X size={14} color={colors.text.muted} />
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
        ) : null}
        {attachmentError ? (
          <Text
            accessibilityRole="alert"
            style={[styles.attachmentError, { color: colors.status.error }]}
          >
            {attachmentError}
          </Text>
        ) : null}
        {props.modelNotice ? (
          <Text
            accessibilityRole="alert"
            style={[styles.attachmentError, { color: colors.primary }]}
          >
            {props.modelNotice}
          </Text>
        ) : null}
        <View
          testID={expanded ? 'composer-expanded' : 'composer-compact'}
          style={[
            styles.shell,
            expanded ? styles.expanded : styles.compact,
            {
              backgroundColor: colors.bg.input,
              borderColor: colors.border.default,
            },
          ]}
        >
          <TextInput
            ref={input}
            testID="composer-input"
            accessibilityLabel="消息输入框"
            value={props.value}
            onChangeText={props.onChangeText}
            onSelectionChange={props.holdDraftSelectionRef ? event => {
              selection.current = event.nativeEvent.selection;
            } : undefined}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={props.placeholder}
            placeholderTextColor={colors.text.placeholder}
            editable={props.editable}
            multiline
            maxLength={500}
            submitBehavior="newline"
            style={[
              styles.input,
              expanded ? styles.inputExpanded : styles.inputCompact,
              { color: colors.text.ink },
            ]}
          />
          <View
            testID="composer-actions"
            importantForAccessibility={popup ? 'no-hide-descendants' : 'auto'}
            style={styles.actions}
          >
            {expanded && props.strength !== undefined
              ? control(
                  `执行强度：${
                    props.strengthReady
                      ? AGENT_EXECUTION_STRENGTHS[strengthIndex].label
                      : '未读取'
                  }`,
                  <Gauge
                    size={22}
                    color={
                      props.strength !== 'plain' && props.strengthReady
                        ? colors.primary
                        : colors.text.muted
                    }
                  />,
                  () => open('strength'),
                  disabled,
                  popup === 'strength',
                )
              : null}
            {props.models !== undefined
              ? control(
                  `选择模型：${selectedLabel}`,
                  <Layers size={21} color={colors.text.ink} />,
                  () => open('models'),
                  disabled,
                  popup === 'models',
                )
              : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={props.running ? (props.stopLabel ?? '停止生成') : '发送消息'}
              accessibilityState={{ disabled: !props.running && sendDisabled }}
              disabled={!props.running && sendDisabled}
              onPress={props.running ? props.onStop : props.onSend}
              style={styles.control}
            >
              {({ pressed }) => (
                <View
                  testID="composer-send-face"
                  pointerEvents="none"
                  style={[
                    styles.sendFace,
                    {
                      backgroundColor: props.running
                        ? colors.text.ink
                        : sendDisabled
                        ? colors.primaryDisabled
                        : pressed
                        ? colors.primaryActive
                        : colors.primary,
                    },
                  ]}
                >
                  {props.running ? (
                    <Square
                      size={13}
                      color={colors.bg.elevated}
                      fill={colors.bg.elevated}
                    />
                  ) : (
                    <ArrowUp
                      size={20}
                      strokeWidth={2.2}
                      color={colors.onPrimary}
                    />
                  )}
                </View>
              )}
            </Pressable>
          </View>
          {attachmentsEnabled ? (
            <View
              testID="composer-plus"
              importantForAccessibility={popup ? 'no-hide-descendants' : 'auto'}
              style={styles.plus}
            >
              {control(
                '添加附件',
                <Plus size={23} color={colors.text.ink} />,
                () => open('attachments'),
                false,
                popup === 'attachments',
              )}
            </View>
          ) : null}
        </View>
      </View>
      {popup ? (
        <View
          testID="composer-overlay"
          style={styles.overlay}
          accessibilityViewIsModal={Platform.OS === 'ios' ? true : undefined}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            accessibilityRole="button"
            accessibilityLabel="关闭输入框菜单"
            onPress={close}
          />
          <View
            testID={`composer-popup-${popup}`}
            style={[
              styles.popup,
              popup === 'attachments'
                ? styles.leftPopup
                : popup === 'models'
                ? styles.modelPopup
                : styles.rightPopup,
              {
                bottom: composerHeight + spacing.xs,
                maxHeight: Math.max(
                  sizing.touchTarget,
                  availableHeight - composerHeight - spacing.sm,
                ),
                backgroundColor: colors.bg.card,
                borderColor: colors.border.default,
              },
            ]}
          >
            <ScrollView keyboardShouldPersistTaps="always" bounces={false}>
              {popup === 'attachments'
                ? attachmentEntries.map(({ source, label, Icon, hint }) => {
                    const imageEntry =
                      source === 'image' || source === 'camera';
                    const unavailableByModel =
                      imageEntry && !imageAttachmentEnabled;
                    const unavailableByProtocol =
                      source === 'file' && !fileAttachmentEnabled;
                    const unavailable =
                      disabled || unavailableByModel || unavailableByProtocol;
                    const unavailableHint = unavailableByModel
                      ? imageAttachmentDisabledReason
                      : unavailableByProtocol
                        ? '当前连接不支持发送文件'
                        : null;
                    return (
                      <Pressable
                        key={source}
                        accessibilityRole="button"
                        accessibilityLabel={label}
                        accessibilityHint={unavailableHint ?? hint}
                        accessibilityState={{
                          disabled: unavailable,
                          busy: selecting === source,
                        }}
                        disabled={unavailable}
                        onPress={() => {
                          void selectAttachment(source);
                        }}
                        style={({ pressed }) => [
                          styles.menuRow,
                          pressed && { backgroundColor: colors.bg.soft },
                          unavailable && styles.dim,
                        ]}
                      >
                        {selecting === source ? (
                          <ActivityIndicator size="small" color={colors.text.muted} />
                        ) : (
                          <Icon size={21} color={colors.text.ink} />
                        )}
                        <View style={styles.rowText}>
                          <Text
                            style={[styles.menuText, { color: colors.text.ink }]}
                          >
                            {label}
                          </Text>
                          {unavailableHint ? (
                            <Text
                              style={[styles.detail, { color: colors.text.muted }]}
                            >
                              {unavailableHint}
                            </Text>
                          ) : null}
                        </View>
                      </Pressable>
                    );
                  })
                : null}
              {popup === 'strength' ? (
                <View style={styles.strengthContent}>
                  <Text style={[styles.menuText, { color: colors.text.ink }]}>
                    强度：
                    {props.strengthReady ? currentStrength.label : '未读取'}
                  </Text>
                  <Slider
                    testID="composer-strength-slider"
                    accessibilityLabel="线程执行强度"
                    accessibilityValue={{ text: currentStrength.label }}
                    minimumValue={0}
                    maximumValue={4}
                    step={1}
                    value={preview ?? strengthIndex}
                    disabled={disabled || !props.strengthReady}
                    minimumTrackTintColor={colors.primary}
                    maximumTrackTintColor={colors.border.default}
                    thumbTintColor={colors.primary}
                    onValueChange={value =>
                      setPreview(Math.max(0, Math.min(4, Math.round(value))))
                    }
                    onSlidingComplete={value => {
                      setPreview(null);
                      if (!disabled && props.strengthReady)
                        props.onStrength(
                          AGENT_EXECUTION_STRENGTHS[
                            Math.max(0, Math.min(4, Math.round(value)))
                          ].id,
                        );
                    }}
                  />
                  <View style={styles.ticks}>
                    {AGENT_EXECUTION_STRENGTHS.map(item => (
                      <Pressable
                        key={item.id}
                        accessibilityRole="button"
                        accessibilityLabel={item.label}
                        accessibilityState={{
                          selected: currentStrength.id === item.id,
                          disabled: disabled || !props.strengthReady,
                        }}
                        disabled={disabled || !props.strengthReady}
                        onPress={() => props.onStrength(item.id)}
                        style={styles.tick}
                      >
                        <Text
                          style={[
                            styles.tickText,
                            {
                              color:
                                currentStrength.id === item.id
                                  ? colors.primary
                                  : colors.text.muted,
                            },
                          ]}
                        >
                          {item.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  {menuRow(
                    '跟随全局',
                    () => props.onStrength(null),
                    undefined,
                    disabled || !props.strengthReady,
                    undefined,
                    props.strengthReady && props.followsGlobal,
                  )}
                </View>
              ) : null}
              {popup === 'models' ? (
                props.models?.length ? (
                  props.models.map(option =>
                    menuRow(
                      composerModelLabel(option),
                      () => props.onModel(composerModelId(option)),
                      undefined,
                      disabled || !props.modelsReady,
                      composerModelDetail(option),
                      option.selected,
                      composerModelId(option),
                    ),
                  )
                ) : (
                  <Text style={[styles.empty, { color: colors.text.muted }]}>
                    {props.busy
                      ? '正在读取模型…'
                      : props.modelsReady
                      ? '暂无可用模型'
                      : '无法读取模型'}
                  </Text>
                )
              ) : null}
              {popup !== 'attachments' && props.error ? (
                <Text
                  accessibilityRole="alert"
                  style={[styles.empty, { color: colors.status.error }]}
                >
                  {props.error}
                </Text>
              ) : null}
            </ScrollView>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  bar: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  attachmentStrip: { marginBottom: spacing.xs },
  attachmentChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
    marginRight: spacing.sm,
    maxWidth: 220,
  },
  attachmentThumb: { width: 28, height: 28, borderRadius: radius.sm },
  attachmentText: { flexShrink: 1, minWidth: 0 },
  attachmentName: { fontSize: fontSize.caption, fontWeight: '500' },
  attachmentMeta: { fontSize: fontSize.xs, marginTop: 1 },
  attachmentRemove: { padding: 2 },
  uploadTrack: {
    height: 3,
    borderRadius: 2,
    overflow: 'hidden',
    marginTop: 4,
    minWidth: 68,
  },
  uploadFill: { height: 3 },
  attachmentRetry: { marginTop: 4, alignSelf: 'flex-start' },
  attachmentRetryText: { fontSize: fontSize.xs, fontWeight: '600' },
  attachmentError: {
    fontSize: fontSize.caption,
    marginBottom: spacing.xs,
    paddingHorizontal: spacing.xs,
  },
  shell: {
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.xs,
    ...shadows.composer,
  },
  compact: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    borderRadius: radius.full,
  },
  expanded: { borderRadius: radius.xl },
  input: {
    minHeight: sizing.touchTarget,
    fontSize: fontSize.md,
    lineHeight: 22,
    paddingVertical: 10,
    paddingHorizontal: spacing.sm,
  },
  inputCompact: {
    flex: 1,
    minWidth: 0,
    maxHeight: sizing.touchTarget,
    marginLeft: sizing.touchTarget,
  },
  inputExpanded: { maxHeight: 112 },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    minHeight: sizing.touchTarget,
  },
  plus: { position: 'absolute', bottom: spacing.xs, left: spacing.xs },
  control: {
    width: sizing.touchTarget,
    height: sizing.touchTarget,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // The visible CTA is smaller than its accessible touch area.
  sendFace: {
    width: spacing.section,
    height: spacing.section,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dim: { opacity: 0.45 },
  overlay: { ...StyleSheet.absoluteFill, zIndex: 20 },
  popup: {
    position: 'absolute',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingVertical: spacing.xs,
    ...shadows.composer,
  },
  leftPopup: { left: spacing.md, width: 168 },
  rightPopup: { right: spacing.md, left: spacing.md },
  modelPopup: { right: spacing.md, width: 292, maxWidth: '92%' },
  menuRow: {
    minHeight: sizing.touchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  rowText: { flex: 1, minWidth: 0 },
  menuText: { fontSize: fontSize.bodyMd, fontWeight: '500' },
  detail: { fontSize: fontSize.caption, marginTop: spacing.xs },
  empty: { padding: spacing.md, fontSize: fontSize.caption },
  strengthContent: { paddingHorizontal: spacing.md, paddingTop: spacing.sm },
  ticks: { flexDirection: 'row', justifyContent: 'space-between' },
  tick: {
    flex: 1,
    minHeight: sizing.touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tickText: { fontSize: fontSize.xs },
});
