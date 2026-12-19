import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useCloudAccountStore } from './cloudAccountStore';
import { projectCloudAppEntry, type CloudAppEntryProjection } from './cloudAppEntry';
import { cloudPiCredentialBroker } from './cloudPiCredentials';

interface LoadedCloudAppEntry {
  accountId: string;
  entry: CloudAppEntryProjection;
}

/**
 * Resolves whether the current Mira ID account authorizes the cloud
 * application. The catalog is forced on mount and on foreground return so an
 * authorization completed in Mira ID can appear without waiting for the
 * catalog cache window.
 */
export function useCloudAppEntry(): CloudAppEntryProjection | null {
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
    return null;
  }
  return loaded.entry;
}
