import { discoverPiToolCatalog } from './piAgentToolCatalog';
import { PiCoreAgentLoop } from './piAgentLoop';
import type { RuntimeEvent } from './conversationRuntime';
import type { OpenAiMessage, OpenAiTool } from '../provider/openAiStandardClient';
import {
  TOOL_DISCLOSURE_TOOL, ToolApprovalRequiredError,
  type ToolGatewayClient, type ToolManifest, type ToolServiceDescriptor,
} from '../tools/toolGatewayClient';

const tool = (name: string): ToolManifest => ({
  name, parameters: { type: 'object' },
});
const service = (id: string, names: string[]): ToolServiceDescriptor => ({
  id, name: id, toolNames: names,
});
const oldService = service('old-service', ['refresh', 'old_lookup']);
const nextService = service('new-service', ['new_lookup']);

describe('MOB-115 atomic catalog refresh', () => {
  it('retains the complete previous snapshot when privacy validation fails', async () => {
    const discloseTools = jest.fn(async () => ({ tools: [tool('old_lookup')], catalogRevision: 'old-rev' }));
    const catalog = await discoverPiToolCatalog({
      listTools: async () => [],
      discoverTools: async () => ({
        tools: [tool('refresh')], services: [oldService], catalogRevision: 'old-rev', notices: [],
      }),
      discloseTools,
      callTool: async () => ({ content: 'unused' }),
    });
    const previous = catalog.manifests;
    const context = catalog.serviceContext;
    expect(() => catalog.applyRefresh({
      content: 'invalid refresh',
      refreshedTools: [{
        ...tool('new_lookup'),
        sensitiveResult: { serviceId: 'missing', toolName: 'new_lookup', kind: 'sensitive-data-read' },
      }],
      refreshedServices: [nextService],
      refreshedCatalogRevision: 'new-rev',
    })).toThrow(expect.objectContaining({ code: 'TOOL_DISCLOSURE_POLICY_INVALID' }));
    expect(catalog.manifests).toBe(previous);
    expect(catalog.serviceContext).toBe(context);
    await catalog.executeDisclosure({ serviceId: oldService.id, toolNames: ['old_lookup'] });
    expect(discloseTools).toHaveBeenCalledWith(expect.objectContaining({
      serviceId: oldService.id, catalogRevision: 'old-rev',
    }), expect.anything());
  });

  it('keeps the previous snapshot when a candidate requires unsupported disclosure', async () => {
    const catalog = await discoverPiToolCatalog({
      listTools: async () => [],
      discoverTools: async () => ({
        tools: [tool('refresh')], services: [service('old-service', ['refresh'])], notices: [],
      }),
      callTool: async () => ({ content: 'unused' }),
    });
    const previous = catalog.manifests;
    expect(() => catalog.applyRefresh({
      content: 'invalid refresh', refreshedTools: [],
      refreshedServices: [nextService], refreshedCatalogRevision: 'new-rev',
    })).toThrow(expect.objectContaining({ code: 'TOOL_DISCLOSURE_UNSUPPORTED' }));
    expect(catalog.manifests).toBe(previous);
    expect(catalog.serviceContext).toContain('old-service');
  });

  it('refreshes model service context, native Pi tools and actual call routing together', async () => {
    const callTool = jest.fn(async (request: { name: string }) =>
      request.name === 'refresh'
        ? { content: 'refreshed', refreshedTools: [tool('new_lookup')], refreshedServices: [nextService], refreshedCatalogRevision: 'new-rev' }
        : { content: 'new result' });
    const gateway: ToolGatewayClient = {
      listTools: async () => [],
      discoverTools: async () => ({
        tools: [tool('refresh')], services: [service('old-service', ['refresh'])], catalogRevision: 'old-rev', notices: [],
      }),
      callTool,
    };
    const snapshots: Array<{ context: string; names: string[] }> = [];
    const modelCall = async (messages: readonly OpenAiMessage[], tools: readonly OpenAiTool[]) => {
      snapshots.push({
        context: messages.filter(message => message.role === 'system').map(message => message.content).join('\n'),
        names: tools.map(item => item.function.name),
      });
      const round = snapshots.length;
      return (async function* () {
        if (round <= 2) {
          yield { type: 'tool-call' as const, callId: 'c' + round, name: round === 1 ? 'refresh' : 'new_lookup', arguments: '{}' };
          yield { type: 'finish' as const, reason: 'tool_calls' };
        } else {
          yield { type: 'text-delta' as const, delta: 'done' };
          yield { type: 'finish' as const, reason: 'stop' };
        }
      })();
    };
    const stream = await new PiCoreAgentLoop(gateway).run([
      { role: 'system', content: 'Original personalization' },
      { role: 'user', content: 'fixture' },
    ], modelCall);
    for await (const event of stream) {
      expect(event).toBeDefined();
    }
    expect(snapshots.map(item => item.names)).toEqual([['refresh'], ['new_lookup'], ['new_lookup']]);
    expect(snapshots[0].context).toContain('old-service');
    for (const snapshot of snapshots.slice(1)) {
      expect(snapshot.context).toContain('new-service');
      expect(snapshot.context).not.toContain('old-service');
      expect(snapshot.context).toContain('Original personalization');
      expect(snapshot.context.match(/Trusted tool services for this run/g)).toHaveLength(1);
    }
    expect(callTool.mock.calls.map(([request]) => request.name)).toEqual(['refresh', 'new_lookup']);
  });

  it('retains the executed private result identity even when its tool is removed by refresh', async () => {
    const policy = { serviceId: 'private-service', toolName: 'read', kind: 'sensitive-data-read' };
    const manifest = { ...tool('read'), sensitiveResult: policy };
    const gateway: ToolGatewayClient = {
      listTools: async () => [manifest],
      discoverTools: async () => ({
        tools: [manifest], services: [service('private-service', ['read'])], notices: [],
      }),
      callTool: async (request, options) => {
        throw new ToolApprovalRequiredError({
          invocationId: 'private-invocation', ...request, message: 'fixture approval',
          dataDisclosure: policy, recipient: options?.disclosureRecipient,
        });
      },
      resolveApproval: async () => ({
        status: 'completed', result: {
          content: 'private fixture result', refreshedTools: [], refreshedServices: [],
        },
      }),
    };
    let rounds = 0;
    const approval = jest.fn(async () => 'approved' as const);
    const events: RuntimeEvent[] = [];
    const stream = await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'fixture' }],
      async (messages, tools) => {
        const round = ++rounds;
        if (round === 2) {
          expect(tools).toHaveLength(0);
          expect(messages.filter(item => item.role === 'system').map(item => item.content).join(' '))
            .not.toContain('private-service');
          expect(messages).toContainEqual(expect.objectContaining({
            role: 'tool', content: 'private fixture result',
          }));
        }
        return (async function* () {
          if (round === 1) {
            yield { type: 'tool-call' as const, callId: 'private-call', name: 'read', arguments: '{}' };
            yield { type: 'finish' as const, reason: 'tool_calls' };
          } else {
            yield { type: 'text-delta' as const, delta: 'done' };
            yield { type: 'finish' as const, reason: 'stop' };
          }
        })();
      },
      { requestApproval: approval },
    );
    for await (const event of stream) events.push(event);
    expect(approval).toHaveBeenCalledTimes(1);
    expect(rounds).toBe(2);
    expect(events).toContainEqual(expect.objectContaining({
      type: 'tool-result', callId: 'private-call',
      content: 'private fixture result', dataDisclosure: policy,
    }));
  });

  it('rejects an in-flight disclosure from a replaced snapshot', async () => {
    let release!: (value: { tools: ToolManifest[]; catalogRevision: string }) => void;
    const response = new Promise<{ tools: ToolManifest[]; catalogRevision: string }>(resolve => { release = resolve; });
    const discloseTools = jest.fn(() => response);
    const catalog = await discoverPiToolCatalog({
      listTools: async () => [],
      discoverTools: async () => ({
        tools: [tool('refresh')], services: [oldService], catalogRevision: 'old-rev', notices: [],
      }),
      discloseTools,
      callTool: async () => ({ content: 'unused' }),
    });
    const pending = catalog.executeDisclosure({ serviceId: oldService.id, toolNames: ['old_lookup'] });
    catalog.applyRefresh({
      content: 'refreshed', refreshedTools: [tool('new_lookup')],
      refreshedServices: [nextService], refreshedCatalogRevision: 'new-rev',
    });
    release({ tools: [tool('old_lookup')], catalogRevision: 'old-rev' });
    await expect(pending).rejects.toMatchObject({ code: 'TOOL_DISCLOSURE_STALE' });
    expect(catalog.manifests.map(item => item.name)).toEqual(['new_lookup']);
    expect(catalog.serviceContext).toContain('new-service');
  });

  it('uses the committed revision and new disclosure entry after a valid refresh', async () => {
    const discloseTools = jest.fn(async () => ({ tools: [tool('new_lookup')], catalogRevision: 'new-rev' }));
    const catalog = await discoverPiToolCatalog({
      listTools: async () => [],
      discoverTools: async () => ({
        tools: [tool('refresh')], services: [oldService], catalogRevision: 'old-rev', notices: [],
      }),
      discloseTools,
      callTool: async () => ({ content: 'unused' }),
    });
    catalog.applyRefresh({
      content: 'refreshed', refreshedTools: [], refreshedServices: [nextService], refreshedCatalogRevision: 'new-rev',
    });
    expect(catalog.serviceContext).toContain('new-service');
    expect(catalog.serviceContext).not.toContain('old-service');
    expect(catalog.manifests.map(item => item.name)).toEqual([TOOL_DISCLOSURE_TOOL]);
    const result = await catalog.executeDisclosure({ serviceId: nextService.id });
    expect(discloseTools).toHaveBeenCalledWith(expect.objectContaining({
      serviceId: nextService.id, catalogRevision: 'new-rev',
    }), expect.anything());
    catalog.applyRefresh(result);
    expect(catalog.manifests.map(item => item.name)).toEqual(['new_lookup']);
  });
});
