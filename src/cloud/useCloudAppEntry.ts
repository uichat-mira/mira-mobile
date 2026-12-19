import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useCloudAccountStore } from './cloudAccountStore';
import {
  projectCloudAgentEntry,
  type CloudAppEntryProjection,
} from './cloudAppEntry';
import { cloudPiCredentialBroker } from './cloudPiCredentials';

interface LoadedCloudAgents {
  accountId: string;
  entries: CloudAppEntryProjection[];
}

/**
 * Discovers every cloud-pi server connected to Cloud Auth after Mira ID sign-in.
 * No independent authorization is required: zero agents hides the drawer entry,
 * one or more agents each produce one product entry above 远程连接.
 */
export function useCloudAppEntries(): CloudAppEntryProjection[] {
  const status = useCloudAccountStore(state => state.status);
  const accountId = useCloudAccountStore(state => state.account?.id ?? null);
  const expiresAt = useCloudAccountStore(state => state.expiresAt);
  const [loaded, setLoaded] = useState<LoadedCloudAgents | null>(null);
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
        const state = await cloudPiCredentialBroker.resolveAgents(true);
        if (!active || request !== requestRef.current) return;
        if (state.status === 'ready' && state.accountId === accountId) {
          setLoaded({
            accountId,
            entries: state.agents.map(projectCloudAgentEntry),
          });
        } else {
          setLoaded(null);
        }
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
    return [];
  }
  return loaded.entries;
}
