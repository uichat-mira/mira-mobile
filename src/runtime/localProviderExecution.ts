import type {
  OpenAiMessage,
  OpenAiStandardClient,
  OpenAiTool,
} from '../provider/openAiStandardClient';
import type { LocalProviderConfig } from '../provider/providerConfigStore';
import { abortError } from './piAgentErrors';
import type { RuntimeEvent } from './conversationRuntime';

// Provider execution for the Local Provider runtime.
//
// Every send owns its executor and abort signal. AppState gates *new*
// effects, independently of the in-flight request and its terminal result.

export interface LocalProviderExecutor {
  readonly client: OpenAiStandardClient;
  streamMessages(
    messages: readonly OpenAiMessage[],
    tools?: readonly OpenAiTool[],
    signal?: AbortSignal,
  ): Promise<AsyncIterable<RuntimeEvent>>;
}

export class LocalProviderExecutionController {
  private foreground = true;
  private readonly waiting = new Set<() => void>();
  private suspended = false;

  get canStartRequest(): boolean {
    return this.foreground && !this.suspended;
  }

  get executionSuspended(): boolean {
    return this.suspended;
  }

  setExecutionSuspended(suspended: boolean): void {
    this.suspended = suspended;
  }

  setAppState(state: string): void {
    this.foreground = state === 'active';
    if (this.foreground) this.waiting.forEach(resume => resume());
  }

  // Mobile AppState cannot prove a transport was suspended. Leave live I/O
  // alone and hold the next effect inside the existing Pi timeout/abort scope.
  async waitForForeground(signal?: AbortSignal): Promise<void> {
    while (!this.foreground && !signal?.aborted) {
      await new Promise<void>(resolve => {
        const resume = () => {
          this.waiting.delete(resume);
          signal?.removeEventListener('abort', resume);
          resolve();
        };
        this.waiting.add(resume);
        signal?.addEventListener('abort', resume, { once: true });
      });
    }
    if (signal?.aborted) throw abortError();
  }
}

export function createLocalProviderExecutor(
  client: OpenAiStandardClient,
  config: LocalProviderConfig,
): LocalProviderExecutor {
  return {
    client,
    async streamMessages(messages, tools, signal) {
      return client.streamMessages(
        tools === undefined
          ? { model: config.model, messages: [...messages] }
          : { model: config.model, messages: [...messages], tools: [...tools] },
        signal,
      );
    },
  };
}
