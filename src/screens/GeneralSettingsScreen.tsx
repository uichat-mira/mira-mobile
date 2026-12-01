import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Bot, ChevronDown, History, MessageCircle, ShieldCheck, Type } from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../theme/ThemeContext';
import { fontSize, radius, spacing, type TextScaleId } from '../theme/tokens';
import { SettingsPageHeader } from '../settings/SettingsPageHeader';
import { SettingsChoiceModal, type SettingsChoice } from '../settings/SettingsChoiceModal';
import {
  SettingsGroup,
  SettingsRow,
  SettingsSectionHeader,
} from '../settings/SettingsComponents';
import {
  DEFAULT_GENERAL_SETTINGS,
  HAPTICS_STRENGTH_MAX,
  HAPTICS_STRENGTH_MIN,
  loadGeneralSettings,
  saveGeneralSettings,
  type DefaultSessionSource,
  type GeneralSettings,
  type LaunchBehavior,
} from '../settings/generalSettings';
import { startContinuousVibration, stopContinuousVibration } from '../haptics/haptics';
import {
  AGENT_EXECUTION_STRENGTHS,
  type AgentExecutionStrengthId,
} from '../settings/agentExecutionStrength';
import {
  TOOL_AUTO_APPROVAL_THRESHOLDS,
  isToolAutoApprovalSettingVisible,
  type ToolAutoApprovalThreshold,
} from '../settings/toolAutoApproval';

const defaultSessionSourceOptions: readonly SettingsChoice<DefaultSessionSource>[] = [
  { value: 'ask', label: '每次询问（默认）' },
  { value: 'remote-host', label: '远程连接' },
  { value: 'local-provider', label: '本地连接' },
];

const launchBehaviorOptions: readonly SettingsChoice<LaunchBehavior>[] = [
  { value: 'home', label: '会话列表（默认）' },
  { value: 'last-session', label: '上次的会话' },
];

const textScaleOptions: readonly SettingsChoice<TextScaleId>[] = [
  { value: 'compact', label: '紧凑' },
  { value: 'standard', label: '标准（默认）' },
  { value: 'large', label: '大' },
];

// Names come from the single strength table. Numeric rounds/minutes are
// deliberately internal and never rendered as an editable free-form budget.
const agentStrengthOptions: readonly SettingsChoice<AgentExecutionStrengthId>[] =
  AGENT_EXECUTION_STRENGTHS.map((strength) => ({
    value: strength.id,
    label: strength.label,
    description: strength.description,
  }));

// The same table backs the contract and the single global picker; there is no
// per-tool, per-service or per-session override.
const autoApprovalOptions: readonly SettingsChoice<ToolAutoApprovalThreshold>[] =
  TOOL_AUTO_APPROVAL_THRESHOLDS.map((threshold) => ({
    value: threshold.id,
    label: threshold.label,
    description: threshold.description,
  }));

const errorMessage = (error: unknown) =>
  error instanceof Error && error.message ? error.message : '无法保存常规设置，请稍后重试。';

export function GeneralSettingsScreen() {
  const navigation = useNavigation();
  const { colors } = useTheme();
  const [settings, setSettings] = useState<GeneralSettings>(DEFAULT_GENERAL_SETTINGS);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [launchOpen, setLaunchOpen] = useState(false);
  const [textScaleOpen, setTextScaleOpen] = useState(false);
  const [agentStrengthOpen, setAgentStrengthOpen] = useState(false);
  const [autoApprovalOpen, setAutoApprovalOpen] = useState(false);
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [testingVibration, setTestingVibration] = useState(false);
  // Last value known to be on disk. A failed write rolls back to this instead of
  // leaving the UI on an optimistic value the user can no longer recover from.
  const persistedRef = useRef<GeneralSettings>(DEFAULT_GENERAL_SETTINGS);
  // A slider's completion event can capture an older render. Keep the freshest
  // draft synchronously so editing one budget field never resets its sibling.
  const draftRef = useRef<GeneralSettings>(DEFAULT_GENERAL_SETTINGS);

  const loadSettings = useCallback(() => {
    let cancelled = false;

    void loadGeneralSettings()
      .then((loaded) => {
        if (cancelled) return;
        persistedRef.current = loaded;
        draftRef.current = loaded;
        setSettings(loaded);
        setPersistenceError(null);
        setLoadFailed(false);
      })
      .catch((error) => {
        if (!cancelled) {
          setPersistenceError(errorMessage(error));
          setLoadFailed(true);
        }
      })
      .finally(() => {
        if (!cancelled) setHydrated(true);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => loadSettings(), [loadSettings]);

  // Stop the test vibration when leaving the screen so it never outlives the UI.
  useEffect(() => {
    return () => {
      stopContinuousVibration();
    };
  }, []);

  const applySettings = useCallback((next: GeneralSettings) => {
    if (savingRef.current || loadFailed) return;
    savingRef.current = true;
    draftRef.current = next;
    setSettings(next);
    setPersistenceError(null);
    setSaving(true);
    void saveGeneralSettings(next)
      .then(() => {
        persistedRef.current = next;
      })
      .catch((error) => {
        // Roll back so the screen keeps showing what is actually persisted.
        draftRef.current = persistedRef.current;
        setSettings(persistedRef.current);
        setPersistenceError(errorMessage(error));
      })
      .finally(() => {
        savingRef.current = false;
        setSaving(false);
      });
  }, [loadFailed]);

  const toggleVibrationTest = useCallback(() => {
    if (testingVibration) {
      stopContinuousVibration();
      setTestingVibration(false);
    } else {
      startContinuousVibration();
      setTestingVibration(true);
    }
  }, [testingVibration]);

  const handleAction = useCallback((actionId: string) => {
    if (savingRef.current || loadFailed) return;
    switch (actionId) {
      case 'default-session-source':
        setSourceOpen(true);
        break;
      case 'launch-behavior':
        setLaunchOpen(true);
        break;
      case 'text-scale':
        setTextScaleOpen(true);
        break;
      case 'agent-execution-strength':
        setAgentStrengthOpen(true);
        break;
      case 'tool-auto-approval':
        setAutoApprovalOpen(true);
        break;
    }
  }, [loadFailed]);

  if (!hydrated) return null;

  const sourceLabel =
    defaultSessionSourceOptions.find((option) => option.value === settings.defaultSessionSource)
      ?.label ?? '';
  const launchLabel =
    launchBehaviorOptions.find((option) => option.value === settings.launchBehavior)?.label ?? '';
  const textScaleLabel =
    textScaleOptions.find((option) => option.value === settings.textScale)?.label ?? '';
  const agentStrengthLabel =
    agentStrengthOptions.find(
      (option) => option.value === settings.agentExecutionStrength,
    )?.label ?? '';
  const savedAutoApprovalThreshold = saving
    ? persistedRef.current.toolAutoApprovalThreshold
    : settings.toolAutoApprovalThreshold;
  const autoApprovalLabel =
    autoApprovalOptions.find(
      (option) => option.value === savedAutoApprovalThreshold,
    )?.label ?? '';
  const showAutoApprovalSetting = isToolAutoApprovalSettingVisible();

  return (
    <SafeAreaView
      style={[styles.screen, { backgroundColor: colors.bg.canvas }]}
      edges={['top', 'bottom']}
    >
      <SettingsPageHeader title="常规" onConfirm={() => navigation.goBack()} />
      <ScrollView contentContainerStyle={styles.content}>
        {loadFailed ? (
          <View style={[styles.loadErrorBox, { backgroundColor: colors.status.errorBg }]}>
            <Text style={[styles.help, { color: colors.status.error }]}>
              {`常规设置读取失败：${persistenceError ?? ''}`}
            </Text>
            <Pressable
              onPress={loadSettings}
              style={({ pressed }) => [
                styles.retryButton,
                { backgroundColor: colors.bg.card },
                pressed && { opacity: 0.7 },
              ]}
              accessibilityRole="button"
              accessibilityLabel="重试加载常规设置"
            >
              <Text style={[styles.retryLabel, { color: colors.text.ink }]}>重试</Text>
            </Pressable>
          </View>
        ) : persistenceError ? (
          <Text style={[styles.help, { color: colors.status.error }]}>
            {`常规设置保存失败：${persistenceError}`}
          </Text>
        ) : null}

        <SettingsSectionHeader>启动</SettingsSectionHeader>
        <SettingsGroup onAction={handleAction}>
          <SettingsRow
            icon={MessageCircle}
            title="默认会话来源"
            subtitle={sourceLabel}
            actionId={loadFailed || saving ? undefined : 'default-session-source'}
            isFirst
            isLast={false}
            right={<ChevronDown size={20} color={colors.text.soft} />}
            showChevron={false}
          />
          <SettingsRow
            icon={History}
            title="启动时打开"
            subtitle={launchLabel}
            actionId={loadFailed || saving ? undefined : 'launch-behavior'}
            isLast
            right={<ChevronDown size={20} color={colors.text.soft} />}
            showChevron={false}
          />
        </SettingsGroup>
        <Text style={[styles.help, { color: colors.text.muted }]}>
          新建会话时默认使用的连接来源；选择“每次询问”会在新建时单独确认。
        </Text>

        <SettingsSectionHeader>智能体执行强度</SettingsSectionHeader>
        <SettingsGroup onAction={handleAction}>
          <SettingsRow
            icon={Bot}
            title="默认执行强度"
            subtitle={agentStrengthLabel}
            actionId={loadFailed || saving ? undefined : 'agent-execution-strength'}
            isFirst
            isLast
            right={<ChevronDown size={20} color={colors.text.soft} />}
            showChevron={false}
          />
        </SettingsGroup>
        <Text style={[styles.help, { color: colors.text.muted }]}>
          仅作用于本机 Local Provider 对话。新线程默认跟随此强度，已有线程可继承或单独覆盖；
          修改只影响之后的运行，不限制模型推理档位或费用。
        </Text>

        {showAutoApprovalSetting ? (
          <React.Fragment>
            <SettingsSectionHeader>自动审批</SettingsSectionHeader>
            <SettingsGroup onAction={handleAction}>
              <SettingsRow
                icon={ShieldCheck}
                title="自动审批策略"
                subtitle={autoApprovalLabel}
                actionId={loadFailed || saving ? undefined : 'tool-auto-approval'}
                isFirst
                isLast
                right={<ChevronDown size={20} color={colors.text.soft} />}
                showChevron={false}
              />
            </SettingsGroup>
            <Text style={[styles.help, { color: colors.text.muted }]}>
              仅对本机 Mobile 有权代你确认的操作生效，不会扩大 Agent 的实际权限，也不改变
              Host 或服务端的审批。每档累计覆盖同级及更低风险，未知风险始终由你确认；
              修改只影响之后的操作，不改变已完成的决定。
            </Text>
          </React.Fragment>
        ) : null}

        <SettingsSectionHeader>显示</SettingsSectionHeader>
        <SettingsGroup onAction={handleAction}>
          <SettingsRow
            icon={Type}
            title="文本大小"
            subtitle={textScaleLabel}
            actionId={loadFailed || saving ? undefined : 'text-scale'}
            isFirst
            isLast
            right={<ChevronDown size={20} color={colors.text.soft} />}
            showChevron={false}
          />
        </SettingsGroup>
        <Text style={[styles.help, { color: colors.text.muted }]}>重启应用后完全生效。</Text>
        <View style={[styles.surface, { backgroundColor: colors.bg.card }]}>
          <View style={styles.flex}>
            <Text style={[styles.title, { color: colors.text.ink }]}>触感反馈</Text>
            <Text style={[styles.subtitle, { color: colors.text.muted }]}>
              发送消息、收到 AI 回复时的振动
            </Text>
          </View>
          <Switch
            value={settings.hapticsEnabled}
            onValueChange={(value) => applySettings({ ...settings, hapticsEnabled: value })}
            disabled={loadFailed || saving}
            trackColor={{ false: colors.border.default, true: colors.primary }}
            thumbColor={colors.bg.elevated}
          />
        </View>
        <View
          style={[
            styles.strengthRow,
            { backgroundColor: colors.bg.card, opacity: settings.hapticsEnabled ? 1 : 0.5 },
          ]}
        >
          <Text style={[styles.strengthLabel, { color: colors.text.ink }]}>振动强度</Text>
          <Slider
            style={styles.strengthSlider}
            minimumValue={HAPTICS_STRENGTH_MIN}
            maximumValue={HAPTICS_STRENGTH_MAX}
            step={1}
            value={settings.hapticsStrength}
            minimumTrackTintColor={colors.primary}
            maximumTrackTintColor={colors.border.default}
            thumbTintColor={colors.primary}
            disabled={loadFailed || saving || !settings.hapticsEnabled}
            onValueChange={(value) => {
              // Live-update state so the slider thumb follows the finger
              // smoothly. Persistence is debounced until the user releases,
              // otherwise every drag frame would hit storage.
              const next = { ...draftRef.current, hapticsStrength: Math.round(value) };
              draftRef.current = next;
              setSettings(next);
            }}
            onSlidingComplete={(value) => {
              applySettings({ ...draftRef.current, hapticsStrength: Math.round(value) });
            }}
          />
          <Text style={[styles.strengthValue, { color: colors.text.muted }]}>
            {settings.hapticsStrength}
          </Text>
        </View>
        <Pressable
          onPress={toggleVibrationTest}
          style={({ pressed }) => [
            styles.testButton,
            { backgroundColor: testingVibration ? colors.status.error : colors.primary },
            pressed && { opacity: 0.8 },
          ]}
          accessibilityRole="button"
          accessibilityLabel={testingVibration ? '停止测试震动' : '测试震动'}
        >
          <Text style={[styles.testButtonText, { color: colors.onPrimary }]}>
            {testingVibration ? '停止震动' : '测试震动（持续）'}
          </Text>
        </Pressable>

        <SettingsSectionHeader>更新</SettingsSectionHeader>
        <View style={[styles.surface, { backgroundColor: colors.bg.card }]}>
          <View style={styles.flex}>
            <Text style={[styles.title, { color: colors.text.ink }]}>自动检查更新</Text>
            <Text style={[styles.subtitle, { color: colors.text.muted }]}>
              启动时在后台检查新版本，发现更新时提醒
            </Text>
          </View>
          <Switch
            value={settings.autoCheckUpdates}
            onValueChange={(value) => applySettings({ ...settings, autoCheckUpdates: value })}
            disabled={loadFailed || saving}
            trackColor={{ false: colors.border.default, true: colors.primary }}
            thumbColor={colors.bg.elevated}
          />
        </View>
        <Text style={[styles.help, { color: colors.text.muted }]}>
          关闭后仍可在“关于”页手动检查更新。
        </Text>
      </ScrollView>
      <SettingsChoiceModal
        visible={sourceOpen}
        value={settings.defaultSessionSource}
        options={defaultSessionSourceOptions}
        onChange={(value) => applySettings({ ...settings, defaultSessionSource: value })}
        onClose={() => setSourceOpen(false)}
      />
      <SettingsChoiceModal
        visible={launchOpen}
        value={settings.launchBehavior}
        options={launchBehaviorOptions}
        onChange={(value) => applySettings({ ...settings, launchBehavior: value })}
        onClose={() => setLaunchOpen(false)}
      />
      <SettingsChoiceModal
        visible={textScaleOpen}
        value={settings.textScale}
        options={textScaleOptions}
        onChange={(value) => applySettings({ ...settings, textScale: value })}
        onClose={() => setTextScaleOpen(false)}
      />
      <SettingsChoiceModal
        visible={agentStrengthOpen}
        value={settings.agentExecutionStrength}
        options={agentStrengthOptions}
        onChange={(value) =>
          applySettings({ ...settings, agentExecutionStrength: value })
        }
        onClose={() => setAgentStrengthOpen(false)}
      />
      {showAutoApprovalSetting ? (
        <SettingsChoiceModal
          visible={autoApprovalOpen}
          value={settings.toolAutoApprovalThreshold}
          options={autoApprovalOptions}
          onChange={(value) =>
            applySettings({ ...draftRef.current, toolAutoApprovalThreshold: value })
          }
          onClose={() => setAutoApprovalOpen(false)}
        />
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.section },
  help: { fontSize: fontSize.button, lineHeight: 20, marginBottom: spacing.md },
  surface: {
    minHeight: 62,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.sm,
  },
  flex: { flex: 1 },
  title: { fontSize: fontSize.bodyMd, fontWeight: '500' },
  subtitle: { fontSize: fontSize.button, marginTop: spacing.xs },
  testButton: {
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.full,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  testButtonText: { fontSize: fontSize.button, fontWeight: '600' },
  strengthRow: {
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    marginBottom: spacing.sm,
    gap: spacing.xs,
  },
  strengthLabel: { fontSize: fontSize.button, fontWeight: '500' },
  strengthSlider: { width: '100%', height: 40 },
  strengthValue: { fontSize: fontSize.button, textAlign: 'right' },
  loadErrorBox: {
    borderRadius: radius.lg,
    padding: spacing.lg,
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  retryButton: {
    minHeight: 40,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.full,
    justifyContent: 'center',
    alignItems: 'center',
    alignSelf: 'flex-start',
  },
  retryLabel: { fontSize: fontSize.button, fontWeight: '600' },
});
