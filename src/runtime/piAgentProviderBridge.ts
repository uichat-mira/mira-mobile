import type { AgentMessage, StreamFn } from '@earendil-works/pi-agent-core';
import { contentText, createAssistantMessageEventStream, getCurrentTools, getSystemMessageText } from '@earendil-works/pi-ai';
import type { AssistantMessage, ImageContent, JsonObject, Message, Model, ToolCall, Usage } from '@earendil-works/pi-ai';
import type { OpenAiContentPart, OpenAiMessage, OpenAiTool } from '../provider/openAiStandardClient';

import type { RuntimeEvent } from './conversationRuntime';
import { abortError } from './piAgentErrors';
import { RemoteHostError } from '../api/remoteHttp';

export type AgentModelCall = (
  messages: readonly OpenAiMessage[],
  tools: readonly OpenAiTool[],
  signal?: AbortSignal,
) => Promise<AsyncIterable<RuntimeEvent>>;

const createUsage = (): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

export const PI_MODEL: Model<'mira-local-provider'> = {
  id: 'mira-local-provider',
  name: 'Mira Local Provider',
  api: 'mira-local-provider',
  provider: 'mira',
  baseUrl: '',
  reasoning: false,
  input: ['text', 'image'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 0,
  maxTokens: 0,
};

// Some Host tools dispatch by operation and declare root oneOf object variants.
// The Local Provider Chat Completions function contract requires an object root;
// adding the redundant type preserves the JSON Schema accepted argument set.
const toProviderParameters = (
  parameters: object,
): Record<string, unknown> => {
  const schema: Record<string, unknown> = { ...parameters };
  const variants = schema.oneOf;
  if (
    schema.type !== undefined ||
    !Array.isArray(variants) ||
    variants.length === 0 ||
    !variants.every(
      (variant: unknown) => variant !== null &&
        typeof variant === 'object' &&
        !Array.isArray(variant) &&
        (variant as Record<string, unknown>).type === 'object',
    )
  ) {
    return schema;
  }
  return { ...schema, type: 'object' };
};

const toTool = (manifest: { name: string; description?: string; parameters: object }): OpenAiTool => ({
  type: 'function',
  function: {
    name: manifest.name,
    ...(manifest.description ? { description: manifest.description } : {}),
    parameters: toProviderParameters(manifest.parameters),
  },
});

const toAssistantMessage = (
  content: string,
  timestamp: number,
): AssistantMessage => ({
  role: 'assistant',
  content: content ? [{ type: 'text', text: content }] : [],
  api: PI_MODEL.api,
  provider: PI_MODEL.provider,
  model: PI_MODEL.id,
  usage: createUsage(),
  stopReason: 'stop',
  timestamp,
});

const toPiImage = (url: string): ImageContent => {
  const match = /^data:([^;,]+);base64,(.+)$/su.exec(url);
  if (!match?.[1] || !match[2]) {
    throw new Error('Local Agent image content must be an inline base64 data URL');
  }
  return {
    type: 'image',
    mimeType: match[1],
    data: match[2],
  };
};

const toAgentUserContent = (
  message: OpenAiMessage,
): string | Array<{ type: 'text'; text: string } | ImageContent> => {
  if (!message.parts || message.parts.length === 0) {
    return message.content ?? '';
  }
  return message.parts.map(part =>
    part.type === 'text'
      ? { type: 'text' as const, text: part.text }
      : toPiImage(part.image_url.url),
  );
};

export const toAgentMessages = (
  messages: readonly OpenAiMessage[],
): AgentMessage[] => {
  const timestamp = Date.now();
  return messages.flatMap<AgentMessage>((message) => {
    if (message.role === 'system') {
      return [{
        role: 'system',
        content: message.content ?? '',
        timestamp,
      }];
    }
    if (message.role === 'tool') {
      return [{
        role: 'toolResult',
        toolCallId: message.tool_call_id ?? '',
        toolName: '',
        content: [{ type: 'text', text: message.content ?? '' }],
        isError: false,
        timestamp,
      }];
    }
    if (message.role === 'assistant') {
      const toolCalls: ToolCall[] = (message.tool_calls ?? []).flatMap((call) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(call.function.arguments || '{}');
        } catch {
          parsed = {};
        }
        return [{
          type: 'toolCall',
          id: call.id,
          name: call.function.name,
          arguments:
            parsed && typeof parsed === 'object' && !Array.isArray(parsed)
              ? (parsed as JsonObject)
              : ({} as JsonObject),
        }];
      });
      return [{
        ...toAssistantMessage(message.content ?? '', timestamp),
        content: [
          ...(message.content ? [{ type: 'text' as const, text: message.content }] : []),
          ...toolCalls,
        ],
      }];
    }
    return [{
      role: 'user',
      content: toAgentUserContent(message),
      timestamp,
    }];
  });
};

const assistantText = (content: readonly { type: string; text?: string }[]): string =>
  content.flatMap((block) =>
    block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
  ).join('');

const toOpenAiMessages = (messages: readonly Message[]): OpenAiMessage[] => {
  const result: OpenAiMessage[] = [];
  for (const message of messages) {
    if (message.role === 'system') {
      const text = getSystemMessageText(message);
      if (text) result.push({ role: 'system', content: text });
      continue;
    }
    if (message.role === 'user') {
      if (typeof message.content === 'string') {
        result.push({ role: 'user', content: message.content });
        continue;
      }
      const parts: OpenAiContentPart[] = message.content.map(block =>
        block.type === 'text'
          ? { type: 'text', text: block.text }
          : {
              type: 'image_url',
              image_url: {
                url: `data:${block.mimeType};base64,${block.data}`,
              },
            },
      );
      result.push({
        role: 'user',
        content: contentText(message.content),
        ...(parts.length > 0 ? { parts } : {}),
      });
      continue;
    }
    if (message.role === 'toolResult') {
      result.push({
        role: 'tool',
        content: contentText(message.content),
        tool_call_id: message.toolCallId,
      });
      continue;
    }
    const toolCalls = message.content.flatMap((block) =>
      block.type === 'toolCall'
        ? [{
            id: block.id,
            type: 'function' as const,
            function: {
              name: block.name,
              arguments: JSON.stringify(block.arguments),
            },
          }]
        : [],
    );
    const text = assistantText(message.content);
    result.push({
      role: 'assistant',
      content: text || null,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    });
  }
  return result;
};

const nextWithAbort = <T>(
  iterator: AsyncIterator<T>,
  signal?: AbortSignal,
): Promise<IteratorResult<T>> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      resolve({ done: true, value: undefined });
      return;
    }
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve({ done: true, value: undefined });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    iterator.next().then(
      (result) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });

// Production requests receive Pi's signal. The wait also releases the Run
// if an injected executor fails to settle; a late iterator is closed, not used.
const openProviderStream = (
  open: () => Promise<AsyncIterable<RuntimeEvent>>,
  signal?: AbortSignal,
): Promise<AsyncIterable<RuntimeEvent>> => {
  if (!signal) return open();
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve().then(() => {
      if (signal.aborted) throw abortError();
      return open();
    }).then(providerStream => {
      if (signal.aborted) {
        Promise.resolve().then(() => providerStream[Symbol.asyncIterator]().return?.())
          .catch(() => undefined);
        reject(abortError());
      } else {
        resolve(providerStream);
      }
    }, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
};

const invalidCompletion = (message: string) =>
  new RemoteHostError('INVALID_PROVIDER_EVENT', message);

const toStopReason = (reason: string | null | undefined): {
  stopReason: AssistantMessage['stopReason'];
  doneReason: 'stop' | 'length' | 'toolUse';
} => {
  if (reason === 'tool_calls' || reason === 'toolUse') {
    return { stopReason: 'toolUse', doneReason: 'toolUse' };
  }
  if (reason === 'length' || reason === 'content_filter' || reason === 'incomplete') {
    return { stopReason: 'length', doneReason: 'length' };
  }
  if (reason === 'stop') return { stopReason: 'stop', doneReason: 'stop' };
  throw invalidCompletion('Provider stream has no recognized terminal reason');
};

/**
 * Converts one Mira Local Provider model round into a pi-ai assistant stream.
 * Provider output remains owned by LocalProviderExecutor; this function only
 * translates the wire events into Pi's assistant protocol.
 */
export const createPiStreamFn = (
  modelCall: AgentModelCall,
  prepareMessages: (messages: readonly OpenAiMessage[]) => OpenAiMessage[],
  isFinalSummary: () => boolean,
  preflightCalls: (calls: readonly ToolCall[]) => void,
  onProviderError: (error: unknown) => void,
): StreamFn =>
  (model, context, options) => {
    const stream = createAssistantMessageEventStream();
    const output: AssistantMessage = {
      role: 'assistant',
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: createUsage(),
      stopReason: 'pending',
      timestamp: Date.now(),
    };
    const signal = options?.signal;

    (async () => {
      let iterator: AsyncIterator<RuntimeEvent> | null = null;
      let finishReason: string | null | undefined;
      try {
        if (signal?.aborted) throw abortError();
        const finalSummary = isFinalSummary();
        let summaryRequestedTools = false;
        const providerStream = await openProviderStream(() => modelCall(
          prepareMessages(toOpenAiMessages(context.messages)),
          getCurrentTools(context.messages).map(toTool),
          signal,
        ), signal);
        stream.push({ type: 'start', partial: output });
        iterator = providerStream[Symbol.asyncIterator]();
        while (true) {
          const next = await nextWithAbort(iterator, signal);
          if (next.done) break;
          const event = next.value;
          if (finishReason !== undefined &&
              (event.type === 'text-delta' || event.type === 'tool-call')) {
            throw invalidCompletion('Provider emitted content after its terminal event');
          }
          if (event.type === 'text-delta') {
            let block = output.content.find((item) => item.type === 'text');
            if (!block || block.type !== 'text') {
              block = { type: 'text', text: '' };
              output.content.push(block);
              stream.push({
                type: 'text_start',
                contentIndex: output.content.length - 1,
                partial: output,
              });
            }
            block.text += event.delta;
            stream.push({
              type: 'text_delta',
              contentIndex: output.content.indexOf(block),
              delta: event.delta,
              partial: output,
            });
            continue;
          }
          if (event.type === 'tool-call') {
            if (finalSummary) {
              summaryRequestedTools = true;
              continue;
            }
            let parsed: JsonObject = {};
            let argumentsError: string | undefined;
            try {
              const value: unknown = JSON.parse(event.arguments || '{}');
              if (value && typeof value === 'object' && !Array.isArray(value)) {
                parsed = value as JsonObject;
              } else {
                argumentsError = 'Tool arguments must be a JSON object';
              }
            } catch {
              argumentsError = 'Tool arguments are not valid JSON';
            }
            const block: ToolCall = {
              type: 'toolCall',
              id: event.callId,
              name: event.name,
              arguments: parsed,
              ...(argumentsError ? { argumentsError } : {}),
            };
            // Do not expose a runnable tool call until the Provider confirms
            // tool_calls. A malformed stop/error must never leave a phantom
            // invocation in the chat event stream.
            output.content.push(block);
            continue;
          }
          if (event.type === 'finish') {
            if (finishReason !== undefined) throw invalidCompletion('Duplicate Provider terminal event');
            finishReason = event.reason;
            continue;
          }
          if (event.type === 'error') {
            throw new Error(event.message);
          }
        }

        if (signal?.aborted) throw abortError();
        // A tool-less final round cannot request another tool or another
        // summary. Keep partial text, but mark an incomplete response.
        const terminal = toStopReason(finishReason);
        const { stopReason, doneReason } = finalSummary &&
          (summaryRequestedTools || terminal.doneReason === 'toolUse')
          ? toStopReason('length') : terminal;
        output.stopReason = stopReason;
        // The Local Agent only acts on tool calls when the provider explicitly
        // finished with tool_calls. Do not let a malformed round execute tools
        // because it emitted a tool-call event under a normal stop reason.
        if (doneReason !== 'toolUse') {
          output.content = output.content.filter((block) => block.type !== 'toolCall');
        } else {
          // Validate every tool request before Pi executes the first tool.
          const calls = output.content.filter(
            (block): block is ToolCall => block.type === 'toolCall',
          );
          if (calls.length === 0) throw invalidCompletion('Provider confirmed tool calls without a call');
          preflightCalls(calls);
          for (const call of calls) {
            const contentIndex = output.content.indexOf(call);
            stream.push({ type: 'toolcall_start', contentIndex, partial: output });
            stream.push({
              type: 'toolcall_delta',
              contentIndex,
              delta: 'argumentsError' in call ? '' : JSON.stringify(call.arguments),
              partial: output,
            });
            stream.push({
              type: 'toolcall_end',
              contentIndex,
              toolCall: call,
              partial: output,
            });
          }
        }
        stream.push({ type: 'done', reason: doneReason, message: output });
        stream.end();
      } catch (error) {
        if (!signal?.aborted) onProviderError(error);
        output.content = output.content.filter(block => block.type !== 'toolCall');
        output.stopReason = signal?.aborted ? 'aborted' : 'error';
        output.errorMessage =
          error instanceof Error ? error.message : String(error);
        stream.push({
          type: 'error',
          reason: output.stopReason,
          error: output,
        });
        stream.end();
      } finally {
        if (iterator) {
          const closing = iterator.return?.(undefined);
          closing?.catch(() => undefined);
        }
      }
    })().catch(() => undefined);

    return stream;
  };
