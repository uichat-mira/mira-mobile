import type { AccountServiceEntry } from '../mcp/accountServiceRegistry';
import { bytesToBase64Url, sha256, utf8Bytes } from './pkce';
import { requireNativeSecureCredentialModule } from './secureStorage';
import { mobileAgentKey } from './mobileAgentAdapter';

const keyFor = (accountId: string) =>
  `io.tomz.mira.mobile.cloud-agent.v1.${bytesToBase64Url(sha256(utf8Bytes(accountId)))}`;
const reselect = 'reselect';
// A failed secure-store write must not resurrect a revoked choice on the next refresh.
const pendingReselections = new Map<string, string>();
const listeners = new Set<(accountId: string) => void>();

export function subscribeCloudAgentSelection(listener: (accountId: string) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Drawer, session restoration and foreground refresh can all resolve concurrently.
// Serialize the read/decide/write so a late initial pick cannot overwrite a user choice.
let pending = Promise.resolve();
function ordered<T>(work: () => Promise<T>): Promise<T> {
  const result = pending.then(work);
  pending = result.then(() => undefined, () => undefined);
  return result;
}

export function getSelectedCloudAgent(
  accountId: string,
  entries: readonly AccountServiceEntry[],
): Promise<AccountServiceEntry | null> {
  return ordered(async () => {
    const store = requireNativeSecureCredentialModule();
    const key = keyFor(accountId);
    const stored = await store.get(key);
    if (pendingReselections.get(key) === stored) {
      await store.set(key, reselect);
      pendingReselections.delete(key);
      return null;
    }
    if (stored === null && entries.length === 1) {
      const only = entries[0];
      await store.set(key, mobileAgentKey(only));
      return only;
    }
    if (stored === null || stored === reselect) return null;
    const matches = entries.filter(entry => mobileAgentKey(entry) === stored);
    if (matches.length === 1) return matches[0];
    // Losing a previous choice is different from opening the drawer for the first time.
    pendingReselections.set(key, stored);
    await store.set(key, reselect);
    pendingReselections.delete(key);
    return null;
  });
}

export function chooseCloudAgent(accountId: string, entry: AccountServiceEntry) {
  return ordered(async () => {
    const store = requireNativeSecureCredentialModule();
    const key = keyFor(accountId);
    const next = mobileAgentKey(entry);
    if (!pendingReselections.has(key) && await store.get(key) === next) return;
    await store.set(key, next);
    pendingReselections.delete(key);
    listeners.forEach(listener => listener(accountId));
  });
}

export function invalidateCloudAgentSelection(accountId: string, bindingKey: string) {
  return ordered(async () => {
    const key = keyFor(accountId);
    try {
      const store = requireNativeSecureCredentialModule();
      if (await store.get(key) !== bindingKey) return;
      await store.set(key, reselect);
      pendingReselections.delete(key);
    } catch {
      pendingReselections.set(key, bindingKey);
    }
    listeners.forEach(listener => listener(accountId));
  });
}
