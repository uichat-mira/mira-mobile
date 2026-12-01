import type { OpenAiMessage } from '../provider/openAiStandardClient';
import type { RuntimeEvent } from './conversationRuntime';
import { PiCoreAgentLoop } from './piAgentLoop';
import {
  ToolApprovalRequiredError,
  ToolGatewayError,
  type ToolApprovalRequest,
  type ToolCallRequest,
  type ToolGatewayClient,
} from '../tools/toolGatewayClient';
import { RemoteHostError } from '../api/remoteHttp';

const collect = async (stream: AsyncIterable<RuntimeEvent>) => {
  const events: RuntimeEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
};

const manifest = { name: 'lookup', parameters: { type: 'object' } };

describe('Pi Core tool failure recovery', () => {
  it('keeps one run alive across 22 sequential calls with a failure, correction and repeated approvals', async () => {
    const approvals: ToolApprovalRequest[] = [];
    const called: ToolCallRequest[] = [];
    const gateway: ToolGatewayClient = {
      listTools: async () => [manifest],
      callTool: async (request) => {
        called.push(request);
        const step = (JSON.parse(request.arguments) as { step?: number }).step;
        if (step === 6) {
          throw new ToolGatewayError(
            'UPSTREAM_RATE_LIMITED',
            'The service asked the client to retry with a narrower query',
            true,
          );
        }
        if (step !== undefined && step % 5 === 0) {
          throw new ToolApprovalRequiredError({
            invocationId: `inv-${request.callId}`,
            callId: request.callId,
            name: request.name,
            arguments: request.arguments,
            message: 'Approve this call',
          });
        }
        return { content: `ok:${step}` };
      },
      resolveApproval: async (approval) => ({
        status: 'completed',
        result: { content: `approved:${approval.callId}` },
      }),
    };

    let round = 0;
    const events = await collect(await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'run many sequential calls' }],
      async (_messages: readonly OpenAiMessage[]) => {
        round += 1;
        if (round <= 22) {
          const step = round;
          return (async function* () {
            yield {
              type: 'tool-call' as const,
              callId: `call-${step}`,
              name: 'lookup',
              arguments: JSON.stringify(step === 6 ? { step, fail: true } : { step }),
            };
            yield { type: 'finish' as const, reason: 'tool_calls' };
          })();
        }
        return (async function* () {
          yield { type: 'text-delta' as const, delta: 'all sequential work completed' };
          yield { type: 'finish' as const, reason: 'stop' };
        })();
      },
      {
        maxToolRounds: 32,
        overallTimeoutMs: 60_000,
        requestApproval: async (approval) => {
          approvals.push(approval);
          return 'approved';
        },
      },
    ));

    expect(called).toHaveLength(22);
    expect(approvals).toHaveLength(4);
    const results = events.filter(
      (event): event is Extract<RuntimeEvent, { type: 'tool-result' }> =>
        event.type === 'tool-result',
    );
    expect(results).toHaveLength(22);
    expect(results.filter((event) => event.failed)).toEqual([
      expect.objectContaining({
        callId: 'call-6',
        errorCode: 'UPSTREAM_RATE_LIMITED',
        content: expect.stringContaining('UPSTREAM_RATE_LIMITED'),
      }),
    ]);
    expect(results.find((event) => event.callId === 'call-7'))
      .toMatchObject({ content: 'ok:7', name: 'lookup' });
    expect(events).toEqual(expect.arrayContaining([
      { type: 'text-delta', delta: 'all sequential work completed' },
      { type: 'finish', reason: 'stop' },
    ]));
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });

  it('returns a post-approval execution failure to the model without retrying it', async () => {
    const callIds: string[] = [];
    const gateway: ToolGatewayClient = {
      listTools: async () => [manifest],
      callTool: async (request) => {
        callIds.push(request.callId);
        throw new ToolApprovalRequiredError({
          invocationId: `inv-${request.callId}`,
          callId: request.callId,
          name: request.name,
          arguments: request.arguments,
          message: 'Approve this call',
        });
      },
      resolveApproval: async () => {
        throw new ToolGatewayError(
          'REMOTE_TOOL_FAILED',
          'The approved tool failed after dispatch',
        );
      },
    };
    let round = 0;
    const events = await collect(await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'run once' }],
      async () => {
        round += 1;
        if (round === 1) {
          return (async function* () {
            yield {
              type: 'tool-call' as const,
              callId: 'approved-call',
              name: 'lookup',
              arguments: '{}',
            };
            yield { type: 'finish' as const, reason: 'tool_calls' };
          })();
        }
        return (async function* () {
          yield { type: 'text-delta' as const, delta: 'reported the failed execution' };
          yield { type: 'finish' as const, reason: 'stop' };
        })();
      },
      { requestApproval: async () => 'approved' },
    ));

    expect(callIds).toEqual(['approved-call']);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'approval-resolved',
        callId: 'approved-call',
        decision: 'approved',
        decisionRecord: { source: 'manual' },
      }),
      expect.objectContaining({
        type: 'tool-result',
        callId: 'approved-call',
        failed: true,
        errorCode: 'REMOTE_TOOL_FAILED',
      }),
      { type: 'text-delta', delta: 'reported the failed execution' },
      { type: 'finish', reason: 'stop' },
    ]));
    expect(events.some((event) => event.type === 'run-paused')).toBe(false);
  });

  it('keeps another authorized local tool usable after the remote Host call fails', async () => {
    const gateway: ToolGatewayClient = {
      listTools: async () => [
        { name: 'remote_lookup', parameters: { type: 'object' } },
        { name: 'local_echo', parameters: { type: 'object' } },
      ],
      callTool: async (request) => {
        if (request.name === 'remote_lookup') {
          throw new RemoteHostError(
            'REMOTE_ENDPOINT_UNAVAILABLE',
            'Mira Host is no longer reachable',
          );
        }
        return { content: 'local result' };
      },
    };
    let round = 0;
    const events = await collect(await new PiCoreAgentLoop(gateway).run(
      [{ role: 'user', content: 'use the local fallback' }],
      async () => {
        round += 1;
        if (round === 1) {
          return (async function* () {
            yield {
              type: 'tool-call' as const,
              callId: 'remote-call',
              name: 'remote_lookup',
              arguments: '{}',
            };
            yield { type: 'finish' as const, reason: 'tool_calls' };
          })();
        }
        if (round === 2) {
          return (async function* () {
            yield {
              type: 'tool-call' as const,
              callId: 'local-call',
              name: 'local_echo',
              arguments: '{}',
            };
            yield { type: 'finish' as const, reason: 'tool_calls' };
          })();
        }
        return (async function* () {
          yield { type: 'text-delta' as const, delta: 'used the local tool' };
          yield { type: 'finish' as const, reason: 'stop' };
        })();
      },
    ));

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'tool-result',
        callId: 'remote-call',
        failed: true,
        errorCode: 'REMOTE_ENDPOINT_UNAVAILABLE',
      }),
      expect.objectContaining({
        type: 'tool-result',
        callId: 'local-call',
        content: 'local result',
      }),
      { type: 'finish', reason: 'stop' },
    ]));
  });
});
