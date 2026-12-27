import type { ConnectionStatus } from '../types';
import {
  DEFAULT_GENERAL_SETTINGS,
  type GeneralSettings,
} from '../settings/generalSettings';
import type { LastOpenedSession } from '../session/lastOpenedSession';
import { classifyAvailableUpdate, type AppRelease } from '../update/appUpdate';
import type { SemverVersion } from '../update/semver';
import { resolveLocalRestoreVerdict } from './restoreTarget';

/** Local launch intent is independent of Desktop availability. */
export interface AppBootstrapResult {
  settings: GeneralSettings;
  restoreTarget: LastOpenedSession | null;
  pendingRemoteRestore: LastOpenedSession | null;
  pendingCloudAgentRestore?: LastOpenedSession;
}

export interface AppBootstrapDeps {
  loadGeneralSettings(): Promise<GeneralSettings>;
  loadLastOpenedSession(): Promise<LastOpenedSession | null>;
  listLocalSessions(): Promise<{ id: string }[]>;
}

/** Only local storage participates in preparing the initial navigation intent. */
export const runAppBootstrap = async (
  deps: AppBootstrapDeps,
  isCancelled: () => boolean = () => false,
): Promise<AppBootstrapResult> => {
  const settings = await deps.loadGeneralSettings().catch(() => DEFAULT_GENERAL_SETTINGS);
  const result: AppBootstrapResult = {
    settings,
    restoreTarget: null,
    pendingRemoteRestore: null,
  };
  if (isCancelled() || settings.launchBehavior !== 'last-session') return result;

  const target = await deps.loadLastOpenedSession().catch(() => null);
  if (isCancelled() || !target) return result;
  if (target.source === 'cloud-pi' && target.cloudAccountId) {
    return { ...result, pendingCloudAgentRestore: target };
  }
  if (target.source === 'remote-host') {
    // The existing Direct restore contract needs the owning transport's
    // authorization and session list. Never put those requests on the UI path.
    return { ...result, pendingRemoteRestore: target };
  }
  if (target.source !== 'local-provider') return result;
  const verdict = await resolveLocalRestoreVerdict(target, deps);
  if (!isCancelled() && verdict === 'restore') {
    return { ...result, restoreTarget: target };
  }
  return result;
};

export interface StartupConnectionDeps {
  restoreIntent(): Promise<void>;
  connectionKey(): string | null;
  setConnectionStatus(status: ConnectionStatus): void;
  reconnect(): Promise<unknown | null>;
}

/** Restore the selected transport in the background, using the existing
 * connection authority and generation. No new connection registry. */
export const restoreStartupConnection = async (
  deps: StartupConnectionDeps,
  isCancelled: () => boolean = () => false,
): Promise<string | null> => {
  try {
    await deps.restoreIntent();
  } catch {
    return null;
  }
  const key = deps.connectionKey();
  if (!key || isCancelled()) return null;
  const ownsResult = () => !isCancelled() && deps.connectionKey() === key;
  deps.setConnectionStatus('connecting');
  try {
    const restored = await deps.reconnect();
    if (!ownsResult()) return null;
    deps.setConnectionStatus(restored != null ? 'connected' : 'disconnected');
  } catch {
    if (!ownsResult()) return null;
    deps.setConnectionStatus('reconnecting');
  }
  return ownsResult() ? key : null;
};

export interface StartupUpdateDeps {
  fetchLatestRelease(): Promise<AppRelease | null>;
  parseCurrentVersion(): SemverVersion | null;
  presentUpdatePrompt(latest: AppRelease): void;
}

/** A release check is independent of connectivity and navigation. */
export const checkStartupUpdate = async (
  deps: StartupUpdateDeps,
  enabled: boolean,
  isCancelled: () => boolean = () => false,
): Promise<void> => {
  if (!enabled || isCancelled()) return;
  const latest = await deps.fetchLatestRelease().catch(() => null);
  if (isCancelled() || !latest) return;
  const current = deps.parseCurrentVersion();
  if (!current) return;
  const level = classifyAvailableUpdate(current, latest);
  if (level === 'major' || level === 'minor') deps.presentUpdatePrompt(latest);
};
