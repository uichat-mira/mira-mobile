import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useCloudAccountStore } from './cloudAccountStore';
import {
  CLOUD_APP_ENTRY_FALLBACK_NAME,
  projectCloudAppEntry,
  type CloudAppEntryProjection,
} from './cloudAppEntry';
import { cloudPiCredentialBroker } from './cloudPiCredentials';

interface LoadedCloudAppEntry {
  accountId: string;
  entry: CloudAppEntryProjection;
}

const FALLBACK_ENTRY: CloudAppEntryProjection = {
  title: CLOUD_APP_ENTRY_FALLBACK_NAME,
  iconUrl: null,
};

/**
 * Keeps the product entry discoverable at all times. Authorized catalog
 * metadata replaces the fallback name and avatar; an unbound account still sees
 * the entry and is guided to Mira ID authorization from the cloud screen.
 */
export function useCloudAppEntry(): CloudAppEntryProjection {
  const status = useCloudAccountStore(state => state.status);
  const accountId = useCloudAccountStore(state => state.account?.id ?? null);
  const expiresAt = useCloudAccountStore(state => state.expiresAt);
  const [loaded, setLoaded] = useState<LoadedCloudAppEntry | null>(null);
  const requestRef = useRef(0);

  useEffect(() => {
    const request = ++requestRef.current;
    if (status !== 'signed_in' || !accountId) {
      setLoaded(null);
      return;
    }

    let active = true;
    let previousState = AppState.currentState;
    const refresh = async () => {
      try {
        const binding = await cloudPiCredentialBroker.resolveBinding(true);
        if (!active || request !== requestRef.current) return;
        const entry =
          binding.status === 'bound' && binding.accountId === accountId
            ? projectCloudAppEntry(binding)
            : null;
        setLoaded(entry ? { accountId, entry } : null);
      } catch {
        if (!active || request !== requestRef.current) return;
        setLoaded(null);
      }
    };

    void refresh();
    const subscription = AppState.addEventListener('change', nextState => {
      const resumed = nextState === 'active' && previousState !== 'active';
      previousState = nextState;
      if (resumed) void refresh();
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, [status, accountId, expiresAt]);

  if (status !== 'signed_in' || !accountId || loaded?.accountId !== accountId) {
    return FALLBACK_ENTRY;
  }
  return loaded.entry;
}
