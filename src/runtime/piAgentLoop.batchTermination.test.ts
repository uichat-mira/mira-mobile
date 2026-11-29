import { PiCoreAgentLoop } from './piAgentLoop';
import type { RuntimeEvent } from './conversationRuntime';
import {
  ToolGatewayError,
  ToolApprovalRequiredError,
  type ToolGatewayClient,
} from '../tools/toolGatewayClient';

describe('Pi Core batch termination', () => {
  it.each(['fatal', 'rejected', 'uncertain', 'ordinary'] as const)(
    'preserves completed results and respects %s termination semantics',
    async mode => {
      const called: string[] = [];
      const events: RuntimeEvent[] = [];
      const gateway: ToolGatewayClient = {
        listTools: async () => ['completed', 'first', 'second'].map(name => ({
          name, parameters: { type: 'object' },
        })),
        callTool: async request => {
          called.push(request.name);
          if (request.name === 'first') {
            if (mode === 'fatal') throw new ToolGatewayError('TOOL_DISCLOSURE_POLICY_INVALID', 'fixture fatal');
            if (mode === 'uncertain') throw new ToolGatewayError('TOOL_EXECUTION_UNCERTAIN', 'fixture uncertain');
            if (mode === 'ordinary') throw new ToolGatewayError('UPSTREAM_RATE_LIMITED', 'fixture ordinary');
            throw new ToolApprovalRequiredError({
              invocationId: 'i1', callId: 'c1', name: 'first', arguments: '{}', message: 'fixture approval',
            });
          }
          return { content: request.name + ' executed' };
        },
        resolveApproval: async () => ({ status: 'rejected' }),
      };
      let thrown: unknown;
      let rounds = 0;
      try {
        for await (const event of await new PiCoreAgentLoop(gateway).run(
          [{ role: 'user', content: 'audit fixture' }],
          async () => (async function* () {
            if (++rounds === 1) {
              yield { type: 'tool-call' as const, callId: 'c0', name: 'completed', arguments: '{}' };
              yield { type: 'tool-call' as const, callId: 'c1', name: 'first', arguments: '{}' };
              yield { type: 'tool-call' as const, callId: 'c2', name: 'second', arguments: '{}' };
              yield { type: 'finish' as const, reason: 'tool_calls' as const };
            } else {
              yield { type: 'text-delta' as const, delta: 'done' };
              yield { type: 'finish' as const, reason: 'stop' as const };
            }
          })(),
          { requestApproval: async () => 'rejected' },
        )) events.push(event);
      } catch (error) { thrown = error; }
      expect(called).toEqual(mode === 'ordinary' ? ['completed', 'first', 'second'] : ['completed', 'first']);
      expect(events).toContainEqual(expect.objectContaining({type: 'tool-result', callId: 'c0', content: 'completed executed'}));
      if (mode === 'ordinary') {
        expect(thrown).toBeUndefined();
        expect(rounds).toBe(2);
        expect(events).toContainEqual(expect.objectContaining({type: 'tool-result', callId: 'c2', content: 'second executed'}));
      } else {
        expect(rounds).toBe(1);
        expect(events).not.toContainEqual(expect.objectContaining({type: 'tool-running', callId: 'c2'}));
        if (mode === 'rejected') {
          expect(thrown).toBeUndefined();
          expect(events).toContainEqual({type: 'run-paused', reason: 'approval-rejected'});
        } else {
          expect(thrown).toBeInstanceOf(ToolGatewayError);
        }
      }
    },
  );
});
