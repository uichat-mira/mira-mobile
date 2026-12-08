import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { useFocusEffect, useRoute, type RouteProp } from '@react-navigation/native';
import {
  applyAgentRunAction,
  getAgentRunErrorMessage,
  getStableAgentRunId,
  loadAgentRunForMessages,
  type AgentRunAction,
} from '../agent/remoteAgentApproval';
import { miraHostClient } from '../api/miraHostClient';
import { CloudHostAgentRunClient } from '../cloud/cloudHostAgentRunClient';
import { useCloudAccountStore } from '../cloud/cloudAccountStore';
import { AgentRunApprovalCard } from '../agent/AgentRunApprovalCard';
import { describeRemoteDurableActivity, isRemoteDurableMessage, type RemoteAgentRun } from '../protocol/remoteHostV1';
import {
  DurableHostAgentRuntimeAdapter,
  durableHostAgentRuntime,
} from '../runtime/durableHostAgentRuntime';
import { runtimeRegistry } from '../runtime/runtimeRegistry';
import { spacing } from '../theme/tokens';
import type { ChatMessage } from '../types';
import type { RootStackParamList } from '../types/navigation';
import { ChatScreen } from './ChatScreen';
import { saveLastOpenedSession } from '../session/lastOpenedSession';

const DISCOVERY_POLL_MS = 1_500;
export function AgentChatScreen() {
  const route = useRoute<RouteProp<RootStackParamList, 'Chat'>>();
  const { sessionId, title, source, providerName, providerModel, cloudAccountId: routeCloudAccountId } = route.params;
  const activeCloudAccountId = useCloudAccountStore(state =>
    state.status === 'signed_in' ? state.account?.id ?? null : null);
  // An open Agent thread belongs to its route-selected Cloud account.
  const cloudAuthorityActive = source !== 'cloud-host' ||
    (Boolean(routeCloudAccountId) && routeCloudAccountId === activeCloudAccountId);

  useEffect(() => {
    void saveLastOpenedSession({
      sessionId,
      title,
      source,
      providerName: providerName ?? null,
      providerModel: providerModel ?? null,
    }).catch(() => undefined);
  }, [sessionId, title, source, providerName, providerModel]);

  if (source === 'local-provider' || sessionId.startsWith('local-') ||
      !cloudAuthorityActive) {
    // ChatScreen already prevents wrong-account history reads and sends.
    return <ChatScreen />;
  }

  return <RemoteAgentChatOverlay
    key={source === 'cloud-host' ? `cloud:${routeCloudAccountId}:${sessionId}` : `paired:${sessionId}`}
    sessionId={sessionId}
    source={source === 'cloud-host' ? 'cloud-host' : 'remote-host'}
    cloudAccountId={source === 'cloud-host' ? routeCloudAccountId ?? null : null}
  />;
}

function RemoteAgentChatOverlay({
  sessionId,
  source,
  cloudAccountId,
}: {
  sessionId: string;
  source: 'cloud-host' | 'remote-host';
  cloudAccountId: string | null;
}) {
  const client = source === 'cloud-host' ? runtimeRegistry.cloud : miraHostClient;
  const runRuntime = useMemo(
    () => source === 'cloud-host' && cloudAccountId
      ? new DurableHostAgentRuntimeAdapter(new CloudHostAgentRunClient(cloudAccountId))
      : durableHostAgentRuntime,
    [source, cloudAccountId],
  );
  const [runId, setRunId] = useState<string | null>(null);
  const [nativeRun, setNativeRun] = useState(false);
  const [hostMessages, setHostMessages] = useState<ChatMessage[] | undefined>();
  const snapshotRef = useRef('');
  const [run, setRun] = useState<RemoteAgentRun | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionInFlight, setActionInFlight] = useState<AgentRunAction | null>(null);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const [observationGeneration, setObservationGeneration] = useState(0);
  const observationGenerationRef = useRef(0);
  const requestSequenceRef = useRef(0);
  const actionLockRef = useRef(false);
  const runIdRef = useRef<string | null>(null);
  const runRef = useRef<RemoteAgentRun | null>(null);

  useEffect(() => {
    runIdRef.current = runId;
  }, [runId]);

  useEffect(() => {
    runRef.current = run;
  }, [run]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextState => {
      setAppActive(nextState === 'active');
    });
    return () => subscription.remove();
  }, []);

  const syncAgentRun = useCallback(
    async (messages: readonly ChatMessage[]) => {
      const nextRunId = getStableAgentRunId(messages);
      const latest = [...messages].reverse().find(message => message.role === 'assistant');
      const native = Boolean(nextRunId && isRemoteDurableMessage(latest?.metadata));
      setNativeRun(native);
      // The existing discovery poll already reads the authoritative message.
      // Reuse it for history/Activity rather than build a second event ledger.
      const fingerprint = native ? JSON.stringify(latest) : '';
      if (snapshotRef.current !== fingerprint) {
        snapshotRef.current = fingerprint;
        setHostMessages(native ? [...messages] : undefined);
      }
      const previousRunId = runIdRef.current;
      const existingRun = runRef.current;

      if (!nextRunId) {
        requestSequenceRef.current += 1;
        runIdRef.current = null;
        runRef.current = null;
        setRunId(null);
        setRun(null);
        setError(null);
        setLoading(false);
        return;
      }

      if (nextRunId === previousRunId && existingRun?.id === nextRunId) {
        setError(null);
        setLoading(false);
        return;
      }

      const sequence = requestSequenceRef.current + 1;
      requestSequenceRef.current = sequence;
      runIdRef.current = nextRunId;
      setRunId(nextRunId);
      setLoading(true);
      setError(null);
      try {
        const nextRun = await loadAgentRunForMessages(sessionId, messages, runRuntime);
        if (requestSequenceRef.current !== sequence) return;
        runRef.current = nextRun;
        setRun(nextRun);
        if (nextRunId === previousRunId && !existingRun) {
          observationGenerationRef.current += 1;
          setObservationGeneration(observationGenerationRef.current);
        }
      } catch (syncError) {
        if (requestSequenceRef.current !== sequence) return;
        runRef.current = null;
        setRun(null);
        setError(getAgentRunErrorMessage(syncError));
      } finally {
        if (requestSequenceRef.current === sequence) {
          setLoading(false);
        }
      }
    },
    [sessionId, runRuntime],
  );

  useEffect(() => {
    // Paired Remote V1 already publishes Host snapshots; Cloud has its own
    // independently authorized history read in the discovery loop below.
    if (source === 'cloud-host') return undefined;
    return miraHostClient.subscribeMessageSnapshots(snapshot => {
      if (snapshot.sessionId !== sessionId) return;
      void syncAgentRun(snapshot.messages);
    });
  }, [source, sessionId, syncAgentRun]);

  const refreshCanonicalMessages = useCallback(async () => {
    const messages = await client.getMessages(sessionId);
    if (source === 'cloud-host') await syncAgentRun(messages);
  }, [client, source, sessionId, syncAgentRun]);

  useFocusEffect(
    useCallback(() => {
      if (!appActive) return undefined;

      let active = true;
      let discoveryTimer: ReturnType<typeof setTimeout> | null = null;

      const refreshMessages = async () => {
        try {
          await refreshCanonicalMessages();
        } catch (refreshError) {
          if (!active || !runIdRef.current) return;
          setError(getAgentRunErrorMessage(refreshError));
        }
      };

      const runDiscovery = async () => {
        if (!active) return;
        await refreshMessages();
        if (active) {
          discoveryTimer = setTimeout(() => {
            void runDiscovery();
          }, DISCOVERY_POLL_MS);
        }
      };

      void client
        .getSession(sessionId)
        .then(async session => {
          if (!active || !session.agentEnabled) return;
          await refreshMessages();
          if (active) {
            discoveryTimer = setTimeout(() => {
              void runDiscovery();
            }, DISCOVERY_POLL_MS);
          }
        })
        .catch(focusError => {
          if (!active || !runIdRef.current) return;
          setError(getAgentRunErrorMessage(focusError));
        });

      return () => {
        active = false;
        if (discoveryTimer) clearTimeout(discoveryTimer);
        requestSequenceRef.current += 1;
      };
    }, [appActive, sessionId, client, refreshCanonicalMessages]),
  );

  useFocusEffect(
    useCallback(() => {
      if (!appActive || !runId) return undefined;

      const generation = observationGeneration;
      const controller = new AbortController();
      let active = true;

      void (async () => {
        try {
          for await (const nextRun of runRuntime.observeRun(
            sessionId,
            runId,
            controller.signal,
          )) {
            if (
              !active ||
              generation !== observationGenerationRef.current ||
              runIdRef.current !== runId
            ) return;
            runRef.current = nextRun;
            setRun(nextRun);
            setLoading(false);
            setError(null);
          }

          if (
            active &&
            !controller.signal.aborted &&
            generation === observationGenerationRef.current &&
            runIdRef.current === runId
          ) {
            await refreshCanonicalMessages();
          }
        } catch (observeError) {
          if (!active || controller.signal.aborted || runIdRef.current !== runId) return;
          runRef.current = null;
          setRun(null);
          setError(getAgentRunErrorMessage(observeError));
        }
      })();

      return () => {
        active = false;
        controller.abort();
      };
    }, [appActive, observationGeneration, runId, sessionId, runRuntime, refreshCanonicalMessages]),
  );

  const retry = useCallback(() => {
    setError(null);
    setLoading(true);
    void refreshCanonicalMessages()
      .catch(retryError => {
        setLoading(false);
        if (runIdRef.current) setError(getAgentRunErrorMessage(retryError));
      });
  }, [refreshCanonicalMessages]);

  const handleAction = useCallback(
    async (action: AgentRunAction, approvalId?: string) => {
      if (!run || actionLockRef.current) return;
      actionLockRef.current = true;
      setActionInFlight(action);
      setError(null);
      requestSequenceRef.current += 1;
      observationGenerationRef.current += 1;

      try {
        const updated = await applyAgentRunAction(sessionId, run.id, action, runRuntime, approvalId);
        if (runIdRef.current !== run.id) return;
        runIdRef.current = updated.id;
        runRef.current = updated;
        setRunId(updated.id);
        setRun(updated);

        try {
          await refreshCanonicalMessages();
        } catch (refreshError) {
          setError(getAgentRunErrorMessage(refreshError));
        }
      } catch (actionError) {
        setError(getAgentRunErrorMessage(actionError));
        // Refresh without approving a replacement request or resending chat.
        try {
          const refreshed = await runRuntime.readRun(sessionId, run.id);
          if (runIdRef.current === run.id) { runRef.current = refreshed; setRun(refreshed); }
        } catch { /* retain the action error */ }
      } finally {
        actionLockRef.current = false;
        setActionInFlight(null);
        setObservationGeneration(observationGenerationRef.current);
      }
    },
    [run, sessionId, runRuntime, refreshCanonicalMessages],
  );

  return (
    <View style={styles.container}>
      <ChatScreen hostMessages={hostMessages} />
      <View pointerEvents="box-none" style={styles.overlay}>
        <AgentRunApprovalCard
          runId={runId}
          run={run}
          loading={loading}
          error={error}
          actionInFlight={actionInFlight}
          nativeRun={nativeRun}
          activity={hostMessages?.at(-1)?.parts?.map(describeRemoteDurableActivity).filter(Boolean).at(-1) ?? undefined}
          onAction={(action, approvalId) => void handleAction(action, approvalId)}
          onRetry={retry}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  overlay: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    bottom: 76,
  },
});
