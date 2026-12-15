import type { CloudPiBindingState } from './cloudPiCredentials';

/** Neutral label used when the Mira ID catalog has no application display name. */
export const CLOUD_APP_ENTRY_FALLBACK_NAME = '云端应用';

export interface CloudAppEntryProjection {
  readonly title: string;
  readonly iconUrl: string | null;
}

/**
 * Projects the authorized Mira ID application entry once from the catalog
 * binding. The name and icon always come from that same directory entry; the
 * entry stays hidden until Mira ID reports the application as authorized.
 */
export const projectCloudAppEntry = (
  binding: CloudPiBindingState | null | undefined,
): CloudAppEntryProjection | null => {
  if (!binding || binding.status !== 'bound') return null;
  const name = binding.entry.appName?.trim();
  return {
    title: name && name.length > 0 ? name : CLOUD_APP_ENTRY_FALLBACK_NAME,
    iconUrl: binding.entry.appIconUrl ?? null,
  };
};
