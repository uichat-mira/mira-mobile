import type { AgentEvent } from '@earendil-works/pi-agent-core';
import type { RuntimeEvent } from './conversationRuntime';
import { EventStream } from '@earendil-works/pi-ai';
import type { ToolManifest } from '../tools/toolGatewayClient';

// Pi's generic EventStream transports Mira's additional approval/notice events.
export const createPiRuntimeEventStream = () =>
  new EventStream<RuntimeEvent, null>(() => false, () => null);

const resultText = (result: unknown): string => {
  if (!result || typeof result !== 'object') return '';
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  return content.flatMap((block) => {
    if (!block || typeof block !== 'object') return [];
    const text = (block as { text?: unknown }).text;
    return typeof text === 'string' ? [text] : [];
  }).join('');
};

export const projectPiProgressEvent = (
  event: AgentEvent,
  stopped: boolean,
): RuntimeEvent | undefined => {
  if (event.type === 'message_update') {
    const update = event.assistantMessageEvent;
    if (update.type === 'text_delta') return { type: 'text-delta', delta: update.delta };
    if (update.type === 'toolcall_end') return {
      type: 'tool-call', callId: update.toolCall.id,
      name: update.toolCall.name, arguments: JSON.stringify(update.toolCall.arguments),
    };
  }
  if (event.type === 'tool_execution_start' && !stopped) {
    return { type: 'tool-running', callId: event.toolCallId, name: event.toolName };
  }
  return undefined;
};

/** Project an actual Pi result. The caller decides whether a terminal run should suppress it. */
export const projectPiToolResult = (
  event: Extract<AgentEvent, { type: 'tool_execution_end' }>,
  blockedCode: string | undefined,
  dataDisclosure: ToolManifest['sensitiveResult'] | null,
  fatal: boolean,
): RuntimeEvent | undefined => {
  const details = event.result?.details;
  const truncated = typeof details === 'object' && details !== null && details.truncated === true;
  const errorCode = blockedCode ?? (
    typeof details === 'object' && details !== null && typeof details.errorCode === 'string'
      ? details.errorCode : undefined
  );
  if (event.isError) {
    if (fatal && !errorCode) return undefined;
    return {
      type: 'tool-result', callId: event.toolCallId, name: event.toolName,
      content: resultText(event.result) || 'Tool failed: ' + event.toolName,
      failed: true, ...(errorCode ? { errorCode } : {}),
      ...(truncated ? { truncated: true } : {}),
      ...(dataDisclosure ? { dataDisclosure } : {}),
    };
  }
  return {
    type: 'tool-result', callId: event.toolCallId, name: event.toolName,
    content: resultText(event.result),
    ...(truncated ? { truncated: true } : {}),
    ...(dataDisclosure ? { dataDisclosure } : {}),
  };
};
