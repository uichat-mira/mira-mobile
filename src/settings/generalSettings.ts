import { localKeyValueStore, type LocalKeyValueStore } from '../storage/localKeyValueStore';
import { setTextScale, type TextScaleId } from '../theme/tokens';
import type { SessionSource } from '../types';
import {
  DEFAULT_AGENT_EXECUTION_STRENGTH,
  isAgentExecutionStrengthId,
  migrateLegacyAgentBudgetToStrength,
  type AgentExecutionStrengthId,
} from './agentExecutionStrength';
import {
  DEFAULT_TOOL_AUTO_APPROVAL_THRESHOLD,
  createToolAutoApprovalPolicy,
  isToolAutoApprovalThreshold,
  type ToolAutoApprovalPolicy,
  type ToolAutoApprovalThreshold,
} from './toolAutoApproval';

export type DefaultSessionSource = 'ask' | SessionSource;
export type LaunchBehavior = 'home' | 'last-session';

/**
 * Perceptual haptics strength on a 0–100 scale.
 *
 * 0     => no vibration even when hapticsEnabled is on (user effectively muted)
 * 100   => strongest allowed (maps to the full LIGHT_IMPACT_MS baseline)
 *
 * The numeric scale is intentionally decoupled from the physical vibrator
 * duration so it stays stable across devices and future tuning.
 */
export const HAPTICS_STRENGTH_MIN = 0;
export const HAPTICS_STRENGTH_MAX = 100;
export const HAPTICS_STRENGTH_DEFAULT = 60;

export interface GeneralSettings {
  defaultSessionSource: DefaultSessionSource;
  launchBehavior: LaunchBehavior;
  autoCheckUpdates: boolean;
  textScale: TextScaleId;
  hapticsEnabled: boolean;
  hapticsStrength: number;
  /** Default for threads that inherit the global strength. */
  agentExecutionStrength: AgentExecutionStrengthId;
  /**
   * Global ceiling for approvals Mobile may make on the user's behalf. Stored
   * here but read by E3 only through `loadToolAutoApprovalPolicy`.
   */
  toolAutoApprovalThreshold: ToolAutoApprovalThreshold;
}

export const DEFAULT_GENERAL_SETTINGS: GeneralSettings = {
  defaultSessionSource: 'ask',
  launchBehavior: 'home',
  autoCheckUpdates: true,
  textScale: 'standard',
  hapticsEnabled: true,
  hapticsStrength: HAPTICS_STRENGTH_DEFAULT,
  agentExecutionStrength: DEFAULT_AGENT_EXECUTION_STRENGTH,
  toolAutoApprovalThreshold: DEFAULT_TOOL_AUTO_APPROVAL_THRESHOLD,
};

const GENERAL_SETTINGS_KEY = 'mira.mobile.general.v1';
let pendingSettingsWrites = 0;
let settingsWriteRevision = 0;

const DEFAULT_SESSION_SOURCES: readonly DefaultSessionSource[] = [
  'ask',
  'remote-host',
  'local-provider',
];
const LAUNCH_BEHAVIORS: readonly LaunchBehavior[] = ['home', 'last-session'];
const TEXT_SCALES: readonly TextScaleId[] = ['compact', 'standard', 'large'];

const oneOf = <T extends string>(values: readonly T[], value: unknown, fallback: T): T =>
  values.includes(value as T) ? (value as T) : fallback;

const sanitizeGeneralSettings = (value: unknown): GeneralSettings => {
  if (typeof value !== 'object' || value === null) {
    return { ...DEFAULT_GENERAL_SETTINGS };
  }
  const candidate = value as Record<string, unknown>;
  return {
    defaultSessionSource: oneOf(
      DEFAULT_SESSION_SOURCES,
      candidate.defaultSessionSource,
      DEFAULT_GENERAL_SETTINGS.defaultSessionSource,
    ),
    launchBehavior: oneOf(
      LAUNCH_BEHAVIORS,
      candidate.launchBehavior,
      DEFAULT_GENERAL_SETTINGS.launchBehavior,
    ),
    autoCheckUpdates:
      typeof candidate.autoCheckUpdates === 'boolean'
        ? candidate.autoCheckUpdates
        : DEFAULT_GENERAL_SETTINGS.autoCheckUpdates,
    textScale: oneOf(TEXT_SCALES, candidate.textScale, DEFAULT_GENERAL_SETTINGS.textScale),
    hapticsEnabled:
      typeof candidate.hapticsEnabled === 'boolean'
        ? candidate.hapticsEnabled
        : DEFAULT_GENERAL_SETTINGS.hapticsEnabled,
    agentExecutionStrength: isAgentExecutionStrengthId(
      candidate.agentExecutionStrength,
    )
      ? candidate.agentExecutionStrength
      : candidate.agentBudget !== undefined
        // Read-only migration of the removed free-form budget. New writes never
        // persist agentBudget again.
        ? migrateLegacyAgentBudgetToStrength(candidate.agentBudget)
        : DEFAULT_GENERAL_SETTINGS.agentExecutionStrength,
    hapticsStrength:
      typeof candidate.hapticsStrength === 'number' &&
      Number.isFinite(candidate.hapticsStrength)
        ? Math.min(
            HAPTICS_STRENGTH_MAX,
            Math.max(HAPTICS_STRENGTH_MIN, Math.round(candidate.hapticsStrength)),
          )
        : DEFAULT_GENERAL_SETTINGS.hapticsStrength,
    // Missing (pre-E2) or invalid values fail closed to off; never infer a
    // broader threshold from another setting or an unknown string.
    toolAutoApprovalThreshold: isToolAutoApprovalThreshold(
      candidate.toolAutoApprovalThreshold,
    )
      ? candidate.toolAutoApprovalThreshold
      : DEFAULT_GENERAL_SETTINGS.toolAutoApprovalThreshold,
  };
};

export async function loadGeneralSettings(
  store: LocalKeyValueStore = localKeyValueStore,
): Promise<GeneralSettings> {
  const raw = await store.get(GENERAL_SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_GENERAL_SETTINGS };

  try {
    return sanitizeGeneralSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_GENERAL_SETTINGS };
  }
}

/**
 * The single read entry for E3. Call it when deciding one tool call so the
 * current threshold applies to the next decision; a previous decision is never
 * revoked. Do not read or cache the threshold elsewhere.
 */
export async function loadToolAutoApprovalPolicy(
  store: LocalKeyValueStore = localKeyValueStore,
): Promise<ToolAutoApprovalPolicy> {
  try {
    const revision = settingsWriteRevision;
    if (pendingSettingsWrites > 0) return createToolAutoApprovalPolicy(DEFAULT_TOOL_AUTO_APPROVAL_THRESHOLD);
    const settings = await loadGeneralSettings(store);
    // A completed write can race a read that captured the previous threshold.
    return createToolAutoApprovalPolicy(pendingSettingsWrites > 0 || revision !== settingsWriteRevision
      ? DEFAULT_TOOL_AUTO_APPROVAL_THRESHOLD : settings.toolAutoApprovalThreshold);
  } catch {
    // A decision cannot wait on a broken settings read. Manual approval stays
    // safe, so an unreadable threshold must behave exactly like off.
    return createToolAutoApprovalPolicy(DEFAULT_TOOL_AUTO_APPROVAL_THRESHOLD);
  }
}

export async function saveGeneralSettings(
  settings: GeneralSettings,
  store: LocalKeyValueStore = localKeyValueStore,
): Promise<void> {
  settingsWriteRevision += 1;
  pendingSettingsWrites += 1;
  try {
    await store.set(GENERAL_SETTINGS_KEY, JSON.stringify(settings));
  } finally {
    pendingSettingsWrites -= 1;
  }
}

export async function applyStartupTextScale(
  store: LocalKeyValueStore = localKeyValueStore,
): Promise<void> {
  try {
    const settings = await loadGeneralSettings(store);
    setTextScale(settings.textScale);
  } catch {
    setTextScale(DEFAULT_GENERAL_SETTINGS.textScale);
  }
}
