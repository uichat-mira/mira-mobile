import type { AccountServiceEntry } from '../mcp/accountServiceRegistry';

/** Product label used when Mira ID has no custom cloud-agent display name. */
export const CLOUD_APP_ENTRY_FALLBACK_NAME = '烤派';

export interface CloudAppEntryProjection {
  readonly appId: string;
  readonly title: string;
  readonly iconUrl: string | null;
}

const LEGACY_CLOUD_PI_NAME = /^(mira\s+)?cloud\s*pi$/iu;
const LEGACY_CLOUD_PI_CJK_NAME = /云\s*pi/iu;

/**
 * Projects one connected cloud agent from the Mira ID directory. Every cloud-pi
 * server yields its own entry; legacy "Mira Cloud Pi" manifest names map to the
 * mobile product name while custom server names and icons pass through.
 */
export const projectCloudAgentEntry = (
  entry: AccountServiceEntry,
): CloudAppEntryProjection => {
  const name = entry.appName?.trim();
  const legacyName =
    !name ||
    LEGACY_CLOUD_PI_NAME.test(name) ||
    LEGACY_CLOUD_PI_CJK_NAME.test(name);
  return {
    appId: entry.definition.appId,
    title: legacyName ? CLOUD_APP_ENTRY_FALLBACK_NAME : name,
    iconUrl: entry.appIconUrl ?? null,
  };
};
