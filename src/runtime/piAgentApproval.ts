import type { ApprovalDecisionRecord, RuntimeEvent } from './conversationRuntime';
import { abortError, PiApprovalRejectedError, isUncertainToolExecution } from './piAgentErrors';
import {
  ToolApprovalRequiredError,
  RecoverableToolCallError,
  type ToolApprovalDecision,
  type ToolApprovalRequest,
  type ToolCallResult,
  type ToolGatewayClient,
  type ToolManifest,
} from '../tools/toolGatewayClient';
import { isSensitiveResultPolicy, sensitiveResultIdentity } from '../tools/dataDisclosure';
import { loadToolAutoApprovalPolicy } from '../settings/generalSettings';

interface ApprovalExecutorOptions {
  gateway: ToolGatewayClient;
  beforeDispatch?: (signal?: AbortSignal) => Promise<void>;
  approvalRecipient?: string;
  requestApproval?: (approval: ToolApprovalRequest) => Promise<ToolApprovalDecision>;
  emit: (event: RuntimeEvent) => void;
  beginApprovalWait: () => void;
  endApprovalWait: () => void;
  onRejected: () => void;
  recordError: (error: unknown) => void;
}

/** Only an explicitly delegable local request with a live, trusted risk can
 * skip human waiting. Privacy consent and remote approvals are separate. */
const automaticDecision = async (
  gateway: ToolGatewayClient,
  manifest: ToolManifest,
  approval: ToolApprovalRequest,
  request: { callId: string; name: string; arguments: string },
  signal?: AbortSignal,
): Promise<Extract<ApprovalDecisionRecord, { source: 'automatic' }> | null> => {
  if (approval.autoApprovalEligible !== true || manifest.sensitiveResult ||
      approval.dataDisclosure !== undefined || approval.recipient !== undefined ||
      approval.callId !== request.callId || approval.name !== request.name ||
      approval.arguments !== request.arguments || !gateway.assessToolRisk) return null;
  const risk = await gateway.assessToolRisk(manifest);
  if (signal?.aborted) throw abortError();
  if (risk.level === 'unknown' || !risk.source) return null;
  // Read the latest persisted policy, not the value at run start.
  const policy = await loadToolAutoApprovalPolicy();
  if (signal?.aborted) throw abortError();
  if (!policy.autoApproves(risk.level)) return null;
  return {
    source: 'automatic',
    riskLevel: risk.level,
    reason: risk.reason,
    threshold: policy.threshold,
  };
};

/** Binds the existing approval to the exact invocation and recipient. */
export const createPiApprovalExecutor = ({
  gateway, approvalRecipient, requestApproval, beforeDispatch, emit,
  beginApprovalWait, endApprovalWait, onRejected, recordError,
}: ApprovalExecutorOptions) => {
  const requestGatewayTool = async (
    manifest: ToolManifest,
    request: { callId: string; name: string; arguments: string },
    signal?: AbortSignal,
  ): Promise<ToolCallResult> => {
    // The recipient is part of a sensitive-data disclosure permit. It is
    // taken from trusted run configuration, never from model text.
    const disclosureRecipient = manifest.sensitiveResult
      ? approvalRecipient?.trim() || '当前 Local Provider'
      : null;
    const callOptions = {
      ...(signal ? { signal } : {}),
      ...(disclosureRecipient ? { disclosureRecipient } : {}),
    };
    try {
      const result = await gateway.callTool(request, callOptions);
      if (manifest.sensitiveResult) {
        // A declaration is a data boundary, not an optional adapter hint.
        // Never return a protected result that bypassed explicit approval.
        throw new RecoverableToolCallError(
          'TOOL_DISCLOSURE_REQUIRED',
          'Protected tool result withheld: explicit disclosure approval is required',
        );
      }
      return result;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (
        error instanceof ToolApprovalRequiredError &&
        requestApproval &&
        gateway.resolveApproval
      ) {
        const approval = error.approval;
        if (manifest.sensitiveResult &&
            (!isSensitiveResultPolicy(approval.dataDisclosure) ||
             sensitiveResultIdentity(approval.dataDisclosure) !==
               sensitiveResultIdentity(manifest.sensitiveResult) ||
             approval.callId !== request.callId ||
             approval.name !== request.name ||
             approval.arguments !== request.arguments ||
             approval.recipient !== disclosureRecipient)) {
          const mismatch = new RecoverableToolCallError(
            'TOOL_DISCLOSURE_APPROVAL_MISMATCH',
            'Protected tool result withheld: disclosure approval does not match the current call and recipient',
          );
          throw mismatch;
        }
        const boundApproval = disclosureRecipient
          ? { ...approval, recipient: disclosureRecipient }
          : approval;
        const automatic = await automaticDecision(gateway, manifest, approval, request, signal);
        let decision: ToolApprovalDecision = 'approved';
        if (!automatic) {
          emit({
            type: 'approval-required',
            invocationId: boundApproval.invocationId,
            callId: boundApproval.callId,
            name: boundApproval.name,
            message: manifest.sensitiveResult
              ? `${boundApproval.message}\n接收方：${disclosureRecipient ?? '当前 Local Provider'}。仅在本次明确批准后发送结果给模型；回复保留在手机聊天记录，后续不会自动再次传给模型。`
              : boundApproval.message,
            ...(boundApproval.scope ? { scope: boundApproval.scope } : {}),
          });
          beginApprovalWait();
          try {
            decision = await new Promise<ToolApprovalDecision>((resolve, reject) => {
              if (signal?.aborted) {
                reject(abortError());
                return;
              }
              const onAbort = () => reject(abortError());
              signal?.addEventListener('abort', onAbort, { once: true });
              requestApproval(boundApproval).then(
                (value) => {
                  signal?.removeEventListener('abort', onAbort);
                  resolve(value);
                },
                (rejection: unknown) => {
                  signal?.removeEventListener('abort', onAbort);
                  reject(rejection);
                },
              );
            });
          } catch (approvalError) {
            if (!signal?.aborted) recordError(approvalError);
            throw approvalError;
          } finally {
            endApprovalWait();
          }
        }
        if (signal?.aborted) throw abortError();
        // Record the actual decision source before dispatch so a
        // later execution error is reported as a failed tool result rather
        // than leaving the UI waiting for an approval that already ended.
        emit({
          type: 'approval-resolved',
          invocationId: approval.invocationId,
          callId: approval.callId,
          name: approval.name,
          decision,
          decisionRecord: automatic ?? { source: 'manual' },
        });
        let resolution;
        try {
          if (decision === 'approved' && beforeDispatch) await beforeDispatch(signal);
          if (signal?.aborted) throw abortError();
          resolution = await gateway.resolveApproval(
            boundApproval,
            decision,
            automatic ? { ...callOptions, autoApprovalManifest: manifest } : callOptions,
          );
        } catch (resolveError) {
          // A user rejection is already the authoritative decision even if
          // the Host cannot confirm the cancellation. Never convert it into
          // a model-retryable tool failure.
          if (decision === 'rejected') {
            onRejected();
            throw new PiApprovalRejectedError();
          }
          // The Host may already have executed the approved side effect.
          // Never misclassify this uncertainty as a harmless cancellation
          // or encourage the caller to retry automatically.
          if (isUncertainToolExecution(resolveError)) {
            recordError(resolveError);
          }
          throw resolveError;
        }
        if (decision === 'rejected' || resolution.status === 'rejected') {
          onRejected();
          throw new PiApprovalRejectedError();
        }
        return resolution.result;
      }
      throw error;
    }
  };

  return requestGatewayTool;
};
