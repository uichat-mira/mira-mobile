import { RemoteHostError } from '../api/remoteHttp';
import { RecoverableToolCallError, ToolGatewayError } from '../tools/toolGatewayClient';

export const abortError = (): Error => {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
};

export class PiApprovalRejectedError extends Error {
  constructor() {
    super('Tool approval was rejected');
    this.name = 'PiApprovalRejectedError';
  }
}

export const isDegradableToolChannelError = (error: unknown): boolean =>
  error instanceof ToolGatewayError &&
  error.code === 'TOOL_CHANNEL_UNAVAILABLE';

/**
 * Failures that make the whole run unsafe or undecidable. Every other
 * ToolGatewayError is a completed (or safely refused) tool call failure that
 * must reach the model as a failed tool result.
 */
const FATAL_TOOL_GATEWAY_CODES = new Set([
  'TOOL_APPROVAL_UNCERTAIN',
  'TOOL_EXECUTION_UNCERTAIN',
  'TOOL_CHANNEL_UNAVAILABLE',
  'TOOL_DISCLOSURE_DENIED',
  'TOOL_DISCLOSURE_POLICY_INVALID',
  'TOOL_DISCLOSURE_POLICY_MISSING',
  'TOOL_DISCLOSURE_UNSUPPORTED',
  'TOOL_NAME_COLLISION',
  'TOOL_APPROVAL_UNSUPPORTED',
  'TOOL_STREAM_INCOMPLETE',
]);

export const isUncertainToolExecution = (error: unknown): boolean =>
  error instanceof ToolGatewayError &&
  (error.code === 'TOOL_APPROVAL_UNCERTAIN' ||
   error.code === 'TOOL_EXECUTION_UNCERTAIN');

export const isRecoverableToolCallError = (
  error: unknown,
): error is ToolGatewayError | RemoteHostError =>
  !isUncertainToolExecution(error) && (
  error instanceof RecoverableToolCallError ||
  (error instanceof ToolGatewayError &&
    !FATAL_TOOL_GATEWAY_CODES.has(error.code)) ||
  (error instanceof RemoteHostError &&
    !FATAL_TOOL_GATEWAY_CODES.has(error.code)));
