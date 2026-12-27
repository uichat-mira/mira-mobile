import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { AccountServiceEntry } from '../mcp/accountServiceRegistry';
import { useCloudAccountStore } from './cloudAccountStore';
import { subscribeCloudAgentSelection } from './cloudAgentSelection';
import { mobileAgentKey } from './mobileAgentAdapter';
import { runtimeRegistry } from '../runtime/runtimeRegistry';

type Slot = {
  accountId: string;
  entries: readonly AccountServiceEntry[];
  selected: AccountServiceEntry | null;
  problem?: 'unavailable' | 'incompatible';
};

export function useCloudAppEntry() {
  const accountId = useCloudAccountStore(state =>
    state.status === 'signed_in' ? state.account?.id : undefined,
  );
  const expiresAt = useCloudAccountStore(state => state.expiresAt);
  const [loaded, setLoaded] = useState<Slot | null>(null);
  const requestRef = useRef<symbol | null>(null);

  const refresh = useCallback(async () => {
    if (!accountId) return;
    const request = Symbol();
    requestRef.current = request;
    const current = () => request === requestRef.current;
    const empty = { accountId, entries: [], selected: null };
    try {
      const state = await runtimeRegistry.refreshCloudPiAgents(true);
      if (!current()) return;
      if (state.status === 'ready' && state.accountId === accountId) {
        const selected = state.agents.find(entry => runtimeRegistry.cloudPiRuntimeFor(mobileAgentKey(entry))) ?? null;
        setLoaded({ accountId, entries: state.agents, selected });
      } else if (state.status === 'unavailable' || state.status === 'incompatible') {
        setLoaded({ ...empty, problem: state.status });
      } else {
        setLoaded(null);
      }
    } catch {
      if (current()) setLoaded({ ...empty, problem: 'unavailable' });
    }
  }, [accountId]);

  useEffect(() => {
    setLoaded(null);
    if (!accountId) return;
    let previous = AppState.currentState;
    void refresh();
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active' && previous !== 'active') refresh();
      previous = next;
    });
    const unsubscribe = subscribeCloudAgentSelection(changed => {
      if (changed !== accountId) return;
      setLoaded(null);
      refresh();
    });
    return () => {
      requestRef.current = null;
      subscription.remove();
      unsubscribe();
    };
  }, [accountId, expiresAt, refresh]);

  return { slot: loaded?.accountId === accountId ? loaded : null, refresh };
}
