import { NativeModules, Platform } from 'react-native';

interface NativeImageShareModule {
  shareImages: (fileUris: string[], title: string) => Promise<void>;
}

export interface SystemShareDependencies {
  platform?: string;
  nativeShare?: (fileUris: string[], title: string) => Promise<void>;
}

export const normalizeLocalFileUri = (uri: string): string => {
  const normalized = uri.trim();
  if (!normalized) throw new Error('Share image URI is empty');
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(normalized)) return normalized;
  return `file://${normalized}`;
};

/**
 * Open the native platform share sheet for PNG files created by
 * ShareCardCapture. Both platforms use MiraImageShare so a multi-page export
 * arrives as one ordered set of images instead of repeated share sheets:
 * Android via ACTION_SEND_MULTIPLE and FileProvider, iOS via
 * UIActivityViewController. Android never exposes a raw tmpfile path.
 */
export async function sharePngFiles(
  uris: readonly string[],
  title: string,
  dependencies: SystemShareDependencies = {},
): Promise<void> {
  const fileUris = uris.map(normalizeLocalFileUri);
  if (fileUris.length === 0) {
    throw new Error('Share image URI list is empty');
  }

  const platform = dependencies.platform ?? Platform.OS;
  if (platform !== 'ios' && platform !== 'android') {
    throw new Error(`Conversation image sharing is unsupported on ${platform}`);
  }

  const nativeModule = NativeModules.MiraImageShare as
    | NativeImageShareModule
    | undefined;
  const nativeShare =
    dependencies.nativeShare ?? nativeModule?.shareImages?.bind(nativeModule);
  if (!nativeShare) {
    throw new Error(`Image share bridge is unavailable on ${platform}`);
  }

  await nativeShare(fileUris, title);
}
