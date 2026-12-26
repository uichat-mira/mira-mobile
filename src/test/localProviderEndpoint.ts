import { createServer, request, type ClientRequest, type ServerResponse } from 'node:http';
import { Buffer } from 'node:buffer';
import { LocalSessionRepository } from '../local/localSessionRepository';
import { LocalMemoryRepository, LocalMemoryService, LocalMemoryTurnLedger } from '../memory';
import { OpenAiStandardClient } from '../provider/openAiStandardClient';
import { FakeXhr, sse, completedResponse } from '../provider/openAiStandardClientTestSupport';
import { ProviderConfigStore, type LocalProviderConfig } from '../provider/providerConfigStore';
import { MemoryProviderCredentialStore } from '../security/providerCredentialStore';
import { DEFAULT_PERSONALIZATION_SETTINGS } from '../settings/personalizationSettings';
import { MemoryLocalKeyValueStore } from '../storage/localKeyValueStore';
import { LocalProviderRuntime, type LocalProviderRuntimeOptions } from '../runtime/localProviderRuntime';

type Protocol = LocalProviderConfig['protocol'];

// A real loopback socket replaces the platform XHR binding only. Never route a
// fixture to a non-loopback address, even if a model-selection test regresses.
class LoopbackXhr extends FakeXhr {
  private client?: ClientRequest;

  constructor(private readonly origin: string, private readonly onCancel: () => void) {
    super('');
  }

  send(body: string) {
    const url = new URL(this.requestUrl ?? '');
    if (url.origin !== this.origin) throw new Error('Non-fixture endpoint');
    this.client = request(url.href, { method: 'POST', headers: this.headers }, response => {
      this.status = response.statusCode ?? 0;
      response.setEncoding('utf8');
      response.on('data', chunk => {
        this.responseText += chunk;
        this.onprogress?.();
      });
      response.on('end', () => this.onload?.());
      response.on('error', () => this.onerror?.());
    });
    this.client.on('error', () => this.onerror?.());
    this.client.end(body);
  }

  abort() {
    this.onCancel();
    this.client?.destroy();
    super.abort();
  }
}

export interface WireMessage {
  role: string;
  content: string | { type: string; text?: string; image_url?: string | { url: string } }[];
}

interface WireBody {
  model: string;
  messages?: WireMessage[];
  input?: WireMessage[];
}

/** Synthetic data only. Inspect bytes in memory and never log request bodies. */
export async function startEndpoint(
  respond: (response: ServerResponse, body: WireBody, bytes: number, path: string) => void,
) {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks);
    respond(res, JSON.parse(data.toString('utf8')), data.length, req.url ?? '');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No loopback port');
  const baseUrl = 'http://127.0.0.1:' + address.port;
  return {
    baseUrl,
    close: () => new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

export function reply(protocol: Protocol, content = 'fixture') {
  return protocol === 'openai-responses'
    ? sse({ type: 'response.output_text.delta', delta: content }, completedResponse())
    : sse({ choices: [{ delta: { content }, finish_reason: 'stop' }] });
}

export async function createEndpointRuntime(
  baseUrl: string,
  protocol: Protocol,
  agent: boolean,
  options: {
    store?: MemoryLocalKeyValueStore;
    toolGateway?: LocalProviderRuntimeOptions['toolGateway'];
    requestTimeoutMs?: number;
  } = {},
) {
  const store = options.store ?? new MemoryLocalKeyValueStore();
  const config: LocalProviderConfig = { id: 'fixture', name: 'Loopback', model: 'synthetic', baseUrl, protocol };
  const configStore = new ProviderConfigStore(store);
  await configStore.save([config]);
  const credentialStore = new MemoryProviderCredentialStore();
  await credentialStore.save(config.id, 'fixture');
  const repository = new LocalSessionRepository(store);
  const memoryService = new LocalMemoryService(new LocalMemoryRepository(store), new LocalMemoryTurnLedger(store));
  // Count consolidation separately from the one user-initiated request.
  const consolidate = jest.spyOn(memoryService, 'isProcessed').mockResolvedValue(true);
  const aborted = jest.fn();
  const runtime = new LocalProviderRuntime({
    configStore, credentialStore, sessionRepository: repository, memoryService,
    loadGlobalAgentStrength: async () => agent ? 'standard' : 'plain',
    loadPersonalization: async () => DEFAULT_PERSONALIZATION_SETTINGS,
    toolGateway: options.toolGateway ?? { listTools: async () => [], callTool: async () => { throw new Error('Unexpected tool'); } },
    clientFactory: (target, apiKey) => new OpenAiStandardClient({
      ...target, apiKey, requestTimeoutMs: options.requestTimeoutMs,
      xhrFactory: () => new LoopbackXhr(baseUrl, aborted) as unknown as XMLHttpRequest,
    }),
  });
  return { store, runtime, repository, config, configStore, credentialStore, consolidate, aborted };
}
