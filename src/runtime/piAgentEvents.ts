import type { AgentEvent } from '@earendil-works/pi-agent-core';
import type { RuntimeEvent } from './conversationRuntime';
import type { RecoverableToolCallError, ToolManifest } from '../tools/toolGatewayClient';

export class RuntimeEventQueue implements AsyncIterable<RuntimeEvent> {
  private readonly values: RuntimeEvent[] = [];
  private readonly waiters: Array<{
    resolve: (result: IteratorResult<RuntimeEvent>) => void;
  }> = [];
  private closed = false;

  push(value: RuntimeEvent): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve({ done: false, value });
      return;
    }
    this.values.push(value);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({ done: true, value: undefined });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<RuntimeEvent> {
    return {
      next: () => {
        const value = this.values.shift();
        if (value !== undefined) {
          return Promise.resolve({ done: false, value });
        }
        if (this.closed) {
          return Promise.resolve({ done: true, value: undefined });
        }
        return new Promise((resolve) => {
          this.waiters.push({ resolve });
        });
      },
      return: () => {
        this.close();
        return Promise.resolve({ done: true, value: undefined });
      },
    };
  }
}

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
  failure: RecoverableToolCallError | undefined,
  dataDisclosure: ToolManifest['sensitiveResult'] | null,
  fatal: boolean,
): RuntimeEvent | undefined => {
  if (event.isError) {
    if (failure) return {
      type: 'tool-result', callId: event.toolCallId, name: event.toolName,
      content: failure.code + ': ' + failure.message,
      failed: true, errorCode: failure.code,
      ...(dataDisclosure ? { dataDisclosure } : {}),
    };
    if (fatal) return undefined;
    return {
      type: 'tool-result', callId: event.toolCallId, name: event.toolName,
      content: resultText(event.result) || 'Tool failed: ' + event.toolName,
      failed: true, ...(dataDisclosure ? { dataDisclosure } : {}),
    };
  }
  const truncated =
    typeof event.result?.details === 'object' &&
    event.result.details !== null && event.result.details.truncated === true;
  return {
    type: 'tool-result', callId: event.toolCallId, name: event.toolName,
    content: resultText(event.result),
    ...(truncated ? { truncated: true } : {}),
    ...(dataDisclosure ? { dataDisclosure } : {}),
  };
};
