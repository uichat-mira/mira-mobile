import { useEffect } from 'react';
import { runtimeRegistry } from '../runtime/runtimeRegistry';
import { useCloudAccountStore } from './cloudAccountStore';
import { invalidateCloudAgentSelection } from './cloudAgentSelection';
import { subscribeCloudAgentInvalidation } from './cloudPiCredentials';

export const useCloudAccountBootstrap = (): void => {
  const initialize = useCloudAccountStore(state => state.initialize);
  useEffect(() => {
    const unsubscribe = useCloudAccountStore.subscribe((next, previous) => {
      if (previous.status === 'signed_in' &&
          (next.status !== 'signed_in' || next.account?.id !== previous.account?.id)) {
        runtimeRegistry.clearCloudPiAgents();
      }
    });
    const stop = subscribeCloudAgentInvalidation((accountId, key) => {
      if (useCloudAccountStore.getState().account?.id === accountId &&
          runtimeRegistry.cloudPiRuntimeFor(key)) {
        runtimeRegistry.clearCloudPiAgents();
      }
      return invalidateCloudAgentSelection(accountId, key);
    });
    void initialize();
    return () => {
      unsubscribe();
      stop();
    };
  }, [initialize]);
};
