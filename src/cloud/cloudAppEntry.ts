import type { AccountServiceEntry } from '../mcp/accountServiceRegistry';

export const CLOUD_APP_ENTRY_FALLBACK_NAME = '云端应用';

export interface CloudAppEntryProjection {
  readonly appId: string;
  readonly title: string;
  readonly iconUrl: string | null;
}

export const projectCloudAgentEntry = (
  entry: AccountServiceEntry,
): CloudAppEntryProjection => ({
  appId: entry.definition.appId,
  title: entry.appName?.trim() || CLOUD_APP_ENTRY_FALLBACK_NAME,
  iconUrl: entry.appIconUrl ?? null,
});
