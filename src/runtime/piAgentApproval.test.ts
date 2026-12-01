import { createPiApprovalExecutor } from './piAgentApproval';
import type { RuntimeEvent } from './conversationRuntime';
import { ToolApprovalRequiredError, type ToolApprovalRequest, type ToolGatewayClient, type ToolManifest } from '../tools/toolGatewayClient';
import { DEFAULT_GENERAL_SETTINGS, saveGeneralSettings } from '../settings/generalSettings';
import { localKeyValueStore, MemoryLocalKeyValueStore } from '../storage/localKeyValueStore';

describe('Pi approval decision boundary', () => {
  const manifest: ToolManifest = { name: 'read', parameters: { type: 'object' } };
  const request = { name: manifest.name, callId: 'call-1', arguments: '{}' };
  const approval: ToolApprovalRequest = {
    ...request, invocationId: 'inv-1', message: 'Confirm fixture operation', autoApprovalEligible: true,
  };

  const fixture = () => {
    const events: RuntimeEvent[] = [];
    const beginApprovalWait = jest.fn();
    const endApprovalWait = jest.fn();
    const requestApproval = jest.fn(async () => 'approved' as const);
    const resolveApproval = jest.fn(async () => ({ status: 'completed' as const, result: { content: 'fixture-result' } }));
    const assessToolRisk = jest.fn(async () => ({
      level: 'low' as const, reason: 'read-only' as const, evidence: undefined,
      source: { serviceId: 'fixture', toolName: 'read', catalogRevision: '1' },
    }));
    const gateway: ToolGatewayClient = {
      listTools: async () => [manifest],
      callTool: async () => { throw new ToolApprovalRequiredError(approval); },
      resolveApproval,
      assessToolRisk,
    };
    const execute = createPiApprovalExecutor({
      gateway, requestApproval, emit: event => events.push(event),
      beginApprovalWait, endApprovalWait, onRejected: jest.fn(), recordError: jest.fn(),
    });
    return { execute, events, beginApprovalWait, endApprovalWait, requestApproval, resolveApproval, assessToolRisk };
  };

  beforeEach(async () => {
    const store = new MemoryLocalKeyValueStore();
    jest.spyOn(localKeyValueStore, 'get').mockImplementation(key => store.get(key));
    jest.spyOn(localKeyValueStore, 'set').mockImplementation((key, value) => store.set(key, value));
    await saveGeneralSettings({ ...DEFAULT_GENERAL_SETTINGS, toolAutoApprovalThreshold: 'high' });
  });
  afterEach(() => jest.restoreAllMocks());

  it('does not stop the execution clock for automatic decisions; reads a downgrade on the next decision', async () => {
    const f = fixture();
    await f.execute(manifest, request);
    expect(f.beginApprovalWait).not.toHaveBeenCalled();
    expect(f.endApprovalWait).not.toHaveBeenCalled();
    expect(f.requestApproval).not.toHaveBeenCalled();
    expect(f.resolveApproval).toHaveBeenCalledWith(approval, 'approved', { autoApprovalManifest: manifest });
    expect(f.events).toEqual([expect.objectContaining({
      type: 'approval-resolved', decisionRecord: { source: 'automatic', threshold: 'high', riskLevel: 'low', reason: 'read-only' },
    })]);
    await saveGeneralSettings({ ...DEFAULT_GENERAL_SETTINGS, toolAutoApprovalThreshold: 'off' });
    await f.execute(manifest, request);
    expect(f.requestApproval).toHaveBeenCalledTimes(1);
    expect(f.beginApprovalWait).toHaveBeenCalledTimes(1);
    expect(f.endApprovalWait).toHaveBeenCalledTimes(1);
    expect(f.events.at(-1)).toMatchObject({ type: 'approval-resolved', decisionRecord: { source: 'manual' } });
  });

  it('does not dispatch or emit a decision if the run is cancelled during assessment', async () => {
    const f = fixture();
    const abort = new AbortController();
    const risk = await f.assessToolRisk();
    f.assessToolRisk.mockImplementationOnce(async () => {
      abort.abort();
      return risk;
    });
    await expect(f.execute(manifest, request, abort.signal)).rejects.toThrow();
    expect(f.events).toEqual([]);
    expect(f.resolveApproval).not.toHaveBeenCalled();
    expect(f.requestApproval).not.toHaveBeenCalled();
  });
});
