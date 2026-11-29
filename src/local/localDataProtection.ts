import type { ChatMessage } from '../types';

// Canonical on-device protection marker for private tool results.
//
// Such an answer stays visible in local history but is never re-sent to a
// Provider or folded into persistent memory. The marker describes the data,
// not the service or business tool that produced it.

export const LOCAL_SENSITIVE_DATA_METADATA_KEY = 'localSensitiveData';

/** Legacy marker written by the first private-mail slice. Read-only migration. */
const LEGACY_LOCAL_MAIL_PRIVATE_METADATA_KEY = 'localMailPrivate';

export const localSensitiveDataMetadata = (): Record<string, unknown> => ({
  [LOCAL_SENSITIVE_DATA_METADATA_KEY]: true,
});

export const hasLocalSensitiveData = (message: ChatMessage): boolean =>
  message.metadata?.[LOCAL_SENSITIVE_DATA_METADATA_KEY] === true ||
  message.metadata?.[LEGACY_LOCAL_MAIL_PRIVATE_METADATA_KEY] === true;
