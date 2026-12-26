import { Agent } from '@earendil-works/pi-agent-core';
import type { AgentEvent, AgentTool } from '@earendil-works/pi-agent-core';
import type { AssistantMessage, ToolCall } from '@earendil-works/pi-ai';
import type { OpenAiMessage } from '../provider/openAiStandardClient';
import { RemoteHostError } from '../api/remoteHttp';
import type { RuntimeEvent } from './conversationRuntime';
import {
  RecoverableToolCallError, ToolGatewayError, TOOL_DISCLOSURE_TOOL,
  type ToolApprovalDecision, type ToolGatewayClient, type ToolManifest,
} from '../tools/toolGatewayClient';
import { limitToolResult } from '../tools/toolPolicy';
import { hostSelectionPrompt, validateToolBatch } from '../tools/agentToolPolicies';
import { DEFAULT_AGENT_EXECUTION_STRENGTH, getAgentExecutionStrength, type AgentExecutionStrengthId } from '../settings/agentExecutionStrength';
import { abortError, PiApprovalRejectedError, isUncertainToolExecution, isRecoverableToolCallError } from './piAgentErrors';
import { PI_MODEL, toAgentMessages, createPiStreamFn, type AgentModelCall } from './piAgentProviderBridge';
import { withBudgetFacts, createPiRunClock } from './piAgentBudget';
import { createPiApprovalExecutor } from './piAgentApproval';
import { discoverPiToolCatalog } from './piAgentToolCatalog';
import { createPiRuntimeEventStream, projectPiProgressEvent, projectPiToolResult } from './piAgentEvents';

/**
 * Pi Core is the sole Local Agent orchestration engine. Provider IO,
 * Tool Gateway authority and the conversation transcript stay Mira-owned.
 */
export interface PiAgentLoopOptions {
  /** Effective strength used for the run's central limits and model facts. */
  strength?: AgentExecutionStrengthId;
  maxToolRounds?: number;
  overallTimeoutMs?: number;
  maxToolResultBytes?: number;
  waitForForeground?: (signal?: AbortSignal) => Promise<void>;
  shouldPause?: () => boolean;
  signal?: AbortSignal;
  onToolChannelUnavailable?: 'fail' | 'continue-without-tools';
  approvalRecipient?: string;
  requestApproval?: (approval: import('../tools/toolGatewayClient').ToolApprovalRequest) =>
    Promise<ToolApprovalDecision>;
}

export class PiCoreAgentLoop {
  constructor(private readonly gateway: ToolGatewayClient) {}

  async run(
    initialMessages: readonly OpenAiMessage[],
    modelCall: AgentModelCall,
    options: PiAgentLoopOptions = {},
  ): Promise<AsyncIterable<RuntimeEvent>> {
    const gateway = this.gateway;
    const strengthId = options.strength ?? DEFAULT_AGENT_EXECUTION_STRENGTH;
    const strength = getAgentExecutionStrength(strengthId);
    const maxToolRounds = options.maxToolRounds ?? strength.maxToolRounds;
    const maxToolResultBytes = options.maxToolResultBytes;
    const timeoutMs = options.overallTimeoutMs ??
      (strength.maxDurationMinutes === null
        ? undefined
        : strength.maxDurationMinutes * 60_000);
    const initialDeadline = timeoutMs === undefined
      ? Number.POSITIVE_INFINITY
      : Date.now() + timeoutMs;
    let pauseAtAbort: boolean | undefined;
    const shouldPause = () => pauseAtAbort ?? options.shouldPause?.() ?? false;
    const externalSignal = options.signal;
    return (async function* () {
      if (externalSignal?.aborted) {
        yield {
          type: 'run-paused',
          reason: shouldPause() ? 'app-suspended' : 'cancelled',
        };
        return;
      }
      if (shouldPause()) {
        yield { type: 'run-paused', reason: 'app-suspended' };
        return;
      }
      if (Date.now() >= initialDeadline) {
        yield { type: 'run-paused', reason: 'timeout' };
        return;
      }

      let cancelled = false;
      let approvalRejected = false;
      let fatalError: string | null = null;
      let originalError: unknown = null;
      const recordError = (error: unknown): void => {
        if (originalError === null) originalError = error;
        fatalError = error instanceof Error ? error.message : String(error);
      };
      let limitReached = false;
      let toolRounds = 0;
      // beforeToolCall can supply a reason but not result details; retain only its diagnostic code.
      const blockedCallCodes = new Map<string, string>();
      let lastStopReason: AssistantMessage['stopReason'] | null = null;
      let terminalEmitted = false;
      let agent: Agent | null = null;
      let hostSelectionReply: string | null = null;
      let unsubscribe = () => {};

      const discoveryController = new AbortController();
      const abortRun = () => {
        discoveryController.abort();
        agent?.abort();
      };
      const onExternalAbort = () => {
        pauseAtAbort = shouldPause();
        cancelled = true;
        abortRun();
      };
      externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
      const clock = createPiRunClock(initialDeadline, abortRun);
      const queue = createPiRuntimeEventStream();
      const beforeDispatch = async (signal?: AbortSignal) => {
        await options.waitForForeground?.(signal ?? discoveryController.signal);
        clock.checkDeadline();
        if (signal?.aborted || discoveryController.signal.aborted) throw abortError();
      };
      try {
        if (options.waitForForeground) await beforeDispatch();
        const catalog = await discoverPiToolCatalog(
          gateway, options.onToolChannelUnavailable, discoveryController.signal,
        );
        const { notices } = catalog;
        for (const notice of notices) yield notice;
        const discoveryTimedOut = clock.timedOut || Date.now() >= clock.deadline;
        if (discoveryController.signal.aborted || shouldPause() || discoveryTimedOut) {
          yield {
            type: 'run-paused',
            reason: discoveryTimedOut ? 'timeout' : shouldPause() ? 'app-suspended' : 'cancelled',
          };
          return;
        }
        const requestGatewayTool = createPiApprovalExecutor({
          gateway,
          approvalRecipient: options.approvalRecipient,
          requestApproval: options.requestApproval,
          beforeDispatch,
          emit: event => queue.push(event),
          beginApprovalWait: clock.beginApprovalWait,
          endApprovalWait: clock.endApprovalWait,
          onRejected: () => { approvalRejected = true; },
          recordError,
        });

        const executeTool = async (
          manifest: ToolManifest,
          callId: string,
          params: unknown,
          signal?: AbortSignal,
        ): Promise<AgentToolResult> => {
          try {
            const request = {
              callId,
              name: manifest.name,
              arguments: JSON.stringify(params ?? {}),
            };
            await beforeDispatch(signal);
            const result = manifest.name === TOOL_DISCLOSURE_TOOL
              ? await catalog.executeDisclosure(params, signal)
              : await requestGatewayTool(manifest, request, signal);
            if (signal?.aborted) throw abortError();
            catalog.applyRefresh(result);
            if (result.hostSelectionRequired) {
              const candidates = result.hostCandidates ?? catalog.hostCandidates;
              if (candidates.length < 2) {
                throw new ToolGatewayError(
                  'CLOUD_HOST_SELECTION_STALE',
                  'Desktop selection list is no longer valid',
                );
              }
              hostSelectionReply = hostSelectionPrompt(candidates);
            }
            const limited = limitToolResult(result.content, maxToolResultBytes);
            const isError = result.isError === true;
            // The model owns semantic decisions over tool results. `sensitiveResult`
            // only identifies the existing explicit disclosure/privacy contract;
            // it never narrows the authorized tool set for later model rounds.
            return {
              content: [{ type: 'text', text: limited }],
              details: { truncated: limited !== result.content },
              ...(isError ? { isError: true } : {}),
            };
          } catch (error) {
            if (error instanceof ToolGatewayError && isUncertainToolExecution(error)) {
              recordError(error);
              queue.push({
                type: 'tool-result',
                callId,
                name: manifest.name,
                content: error.message,
                failed: true,
                errorCode: error.code,
                ...(manifest.sensitiveResult ? { dataDisclosure: manifest.sensitiveResult } : {}),
              });
              throw error;
            }
            if (signal?.aborted) throw error;
            if (error instanceof PiApprovalRejectedError) throw error;
            if (error instanceof ToolGatewayError &&
                error.code === 'TOOL_CANCELLED') {
              cancelled = true;
              throw error;
            }
            if (error instanceof RemoteHostError &&
                error.code === 'REQUEST_ABORTED') {
              cancelled = true;
              throw error;
            }
            if (isRecoverableToolCallError(error)) {
              const failure = error instanceof RecoverableToolCallError
                ? error
                : new RecoverableToolCallError(
                    error.code,
                    error.message,
                    error instanceof ToolGatewayError ? error.retryable : undefined,
                    error instanceof ToolGatewayError ? error.suggestedAction : undefined,
                  );
              // Return a Pi error result with the diagnostic code in the actual
              // model-facing content. Throwing here would let Pi replace the
              // content with the bare message and lose the stable code.
              const content = `${failure.code}: ${failure.message}`;
              const limited = limitToolResult(content, maxToolResultBytes);
              return {
                content: [{ type: 'text', text: limited }],
                details: { truncated: limited !== content, errorCode: failure.code },
                isError: true,
              };
            }
            recordError(error);
            throw error;
          }
        };

        const buildAgentTools = (items: readonly ToolManifest[]): AgentTool[] => items.map((manifest) => ({
          name: manifest.name,
          description: manifest.description ?? '',
          parameters: manifest.parameters,
          label: manifest.name,
          execute: async (callId, params, signal) =>
            executeTool(manifest, callId, params, signal),
        }));

        const preflightCalls = (calls: readonly ToolCall[]): void => {
          if (notices.some((item) =>
            item.type === 'notice' && item.code === 'tool-channel-unavailable'
          ) && calls.length > 0) {
            throw new ToolGatewayError(
              'TOOL_CHANNEL_UNAVAILABLE',
              'The model requested tools while the tool channel was unavailable',
            );
          }
        };
        // Each Pi round projects one committed catalog. Keep its execution
        // identity for results even if a trusted call replaces the catalog.
        let roundManifests = catalog.manifests;
        let roundServiceContext = catalog.serviceContext;
        const streamFn = createPiStreamFn(
          async (messages, tools, signal) => {
            await beforeDispatch(signal);
            return modelCall(messages, tools, signal);
          },
          (messages) => withBudgetFacts(roundServiceContext
            ? [{ role: 'system', content: roundServiceContext }, ...messages]
            : messages, {
            strength: strength.id,
            remainingToolRounds: maxToolRounds - toolRounds,
            remainingTimeMs: clock.deadline - Date.now(),
          }),
          () => toolRounds >= maxToolRounds,
          preflightCalls,
          recordError,
        );

        const disclosureFor = (toolName: string) =>
          roundManifests.find(item => item.name === toolName)?.sensitiveResult ?? null;

        // Pi emits tool_execution_start before beforeToolCall and calls finishTurn
        // only after the entire sequential batch. A terminal run must not dispatch
        // a sibling tool or present that skipped tool as running.
        const runStopped = (): boolean =>
          cancelled || approvalRejected || clock.approvalExpired || clock.timedOut ||
          limitReached || fatalError !== null || hostSelectionReply !== null;

        const handleEvent = (event: AgentEvent): void => {
          const progress = projectPiProgressEvent(event, runStopped());
          if (progress) queue.push(progress);
          if (event.type === 'tool_execution_end') {
            if (approvalRejected || limitReached || clock.approvalExpired || clock.timedOut || cancelled) return;
            const blockedCode = blockedCallCodes.get(event.toolCallId);
            blockedCallCodes.delete(event.toolCallId);
            const result = projectPiToolResult(event, blockedCode, disclosureFor(event.toolName), fatalError !== null);
            if (result) queue.push(result);
            return;
          }
          if (event.type === 'message_end' && event.message.role === 'assistant') {
            const message = event.message as AssistantMessage;
            lastStopReason = message.stopReason;
            if (message.stopReason === 'aborted') {
              terminalEmitted = true;
              if (clock.approvalExpired) {
                queue.push({ type: 'run-paused', reason: 'approval-expired' });
              } else if (!clock.timedOut) {
                queue.push({
                  type: 'run-paused',
                  reason: shouldPause() ? 'app-suspended' : 'cancelled',
                });
              }
            } else if (message.stopReason === 'error') {
              terminalEmitted = true;
              if (!fatalError) recordError(new Error(
                message.errorMessage ?? 'Pi Agent request failed',
              ));
            } else if (toolRounds >= maxToolRounds && message.stopReason === 'length') {
              // The one tool-less final request did not complete. Preserve text
              // without presenting a successful run or initiating another request.
              terminalEmitted = true;
              if (!clock.timedOut && !cancelled) {
                queue.push({ type: 'run-paused', reason: 'budget-exhausted' });
              }
            } else {
              queue.push({
                type: 'finish',
                reason: message.stopReason === 'toolUse'
                  ? 'tool_calls'
                  : message.stopReason === 'length' ? 'length' : 'stop',
              });
            }
          }
        };

        agent = new Agent({
          initialState: {
            model: PI_MODEL,
            messages: toAgentMessages(initialMessages),
            tools: maxToolRounds === 0 ? [] : buildAgentTools(catalog.manifests),
          },
          streamFn,
          toolExecution: 'sequential',
          // Pi declares this executable tool set in its transcript before each
          // request. The Provider bridge consumes that same native declaration,
          // including the tool-less final summary, not a separate manifest list.
          prepareNextTurnWithContext: ({ context }) => {
            roundManifests = catalog.manifests;
            roundServiceContext = catalog.serviceContext;
            return {
              context: {
                ...context,
                tools: toolRounds >= maxToolRounds ? [] : buildAgentTools(roundManifests),
              },
            };
          },
          beforeToolCall: async ({ assistantMessage, toolCall }) => {
            if (runStopped()) {
              return {
                block: true,
                terminate: true,
                reason: isUncertainToolExecution(originalError)
                  ? 'Execution result unknown'
                  : 'Run has stopped; remaining tool calls were not executed',
              };
            }
            try {
              const allCalls = assistantMessage.content.filter(
                (block): block is ToolCall => block.type === 'toolCall',
              );
              // Pi has already looked up the tool and validated the Schema.
              validateToolBatch(allCalls);
            } catch (error) {
              if (error instanceof ToolGatewayError) {
                // The batch/tool was not executed. Tell the model precisely
                // what was rejected so it can re-issue a valid call instead of
                // ending the whole run.
                blockedCallCodes.set(toolCall.id, error.code);
                return {
                  block: true,
                  terminate: false,
                  reason: `${error.code}: ${error.message}`,
                };
              }
              recordError(error);
              return { block: true, terminate: true, reason: fatalError ?? 'Tool policy rejected' };
            }
            if (toolRounds >= maxToolRounds) {
              limitReached = true;
              return {
                block: true,
                terminate: true,
                reason: `Tool round limit reached (${maxToolRounds})`,
              };
            }
            return undefined;
          },
          finishTurn: (turn) => {
            if (runStopped()) {
              return { action: 'end' };
            }
            if (
              turn.message.role === 'assistant' &&
              turn.message.stopReason === 'toolUse' &&
              turn.toolResults.length > 0
            ) {
              toolRounds += 1;
            }
            return undefined;
          },
        });
        unsubscribe = agent.subscribe(handleEvent);
        // continue() settles after Pi's awaited listeners, unlike agent_end.
        // Do not discard a rejected continuation or close the stream early.
        const run = agent.continue()
          .catch(recordError)
          .finally(() => queue.end(null));
        for await (const event of queue) yield event;
        await run;
      } catch (error) {
        if (!discoveryController.signal.aborted) throw error;
        if (!clock.timedOut && !clock.approvalExpired && !cancelled) throw error;
        // Discovery cancellation has no Pi event stream; emit the run's own
        // terminal outcome below. A genuine uncertain execution still wins.
        if (isUncertainToolExecution(error)) recordError(error);
      } finally {
        queue.end(null);
        clock.dispose();
        externalSignal?.removeEventListener('abort', onExternalAbort);
        unsubscribe();
        agent?.abort();
      }

      if (hostSelectionReply && !clock.timedOut && !cancelled && !fatalError) {
        // This is a deterministic clarification from verified Host directory
        // metadata. No second model request may run until the user chooses.
        yield { type: 'text-delta', delta: hostSelectionReply };
        yield { type: 'finish', reason: 'stop' };
        return;
      }
      if (isUncertainToolExecution(originalError)) throw originalError;
      if (clock.approvalExpired) {
        yield { type: 'run-paused', reason: 'approval-expired' };
        return;
      }
      if (clock.timedOut) {
        yield { type: 'run-paused', reason: 'timeout' };
        return;
      }
      if (cancelled && !terminalEmitted) {
        yield {
          type: 'run-paused',
          reason: shouldPause() ? 'app-suspended' : 'cancelled',
        };
        return;
      }
      if (approvalRejected) {
        yield { type: 'run-paused', reason: 'approval-rejected' };
        return;
      }
      if (limitReached) {
        if (!Number.isFinite(clock.deadline) || Date.now() >= clock.deadline) {
          yield { type: 'run-paused', reason: 'timeout' };
          return;
        }
        throw new Error(
          'Local Agent reached its tool-round limit without a final summary',
        );
      }
      if (fatalError) {
        // Reject failed Provider/tool runs so partial answers are never
        // persisted as successfully completed turns.
        throw originalError ?? new Error(fatalError);
      }
      if (!terminalEmitted && lastStopReason === 'toolUse') {
        throw new Error('Pi Agent stopped without completing the tool round');
      } else if (!terminalEmitted && lastStopReason === null) {
        throw new Error('Pi Agent run ended without a response');
      }
    })();
  }
}

interface AgentToolResult {
  content: Array<{ type: 'text'; text: string }>;
  details: { truncated: boolean; errorCode?: string };
  /** Pi's own error marker keeps the model loop alive with a failed result. */
  isError?: boolean;
}
