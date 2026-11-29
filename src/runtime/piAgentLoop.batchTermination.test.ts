import { PiCoreAgentLoop } from './piAgentLoop';
import type { RuntimeEvent } from './conversationRuntime';
import {
  ToolGatewayError,
  ToolApprovalRequiredError,
  type ToolGatewayClient,
} from '../tools/toolGatewayClient';

describe('Pi Core batch termination', () => {
  it.each(['fatal', 'rejected', 'uncertain', 'cancelled', 'ordinary'] as const)(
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
            if (mode === 'cancelled') throw new ToolGatewayError('TOOL_CANCELLED', 'fixture cancelled');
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
        } else if (mode === 'cancelled') {
          expect(thrown).toBeUndefined();
          expect(events).toContainEqual({type: 'run-paused', reason: 'cancelled'});
        } else {
          expect(thrown).toBeInstanceOf(ToolGatewayError);
        }
      }
    },
  );
});

it('uses Pi native preparation errors for malformed, unknown and invalid-schema tools without blocking a valid sibling', async () => {
  const calls: string[] = [];
  const gateway: ToolGatewayClient = {
    listTools: async () => [{
      name: 'lookup',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    }],
    callTool: async request => {
      calls.push(request.callId);
      return { content: 'valid result' };
    },
  };
  const events: RuntimeEvent[] = [];
  let rounds = 0;
  for await (const event of await new PiCoreAgentLoop(gateway).run(
    [{ role: 'user', content: 'fixture' }],
    async messages => (async function* () {
      if (++rounds === 1) {
        yield { type: 'tool-call' as const, callId: 'bad-json', name: 'lookup', arguments: '{' };
        yield { type: 'tool-call' as const, callId: 'bad-schema', name: 'lookup', arguments: '{}' };
        yield { type: 'tool-call' as const, callId: 'unknown', name: 'unlisted', arguments: '{}' };
        yield { type: 'tool-call' as const, callId: 'valid', name: 'lookup', arguments: '{"query":"ok"}' };
        yield { type: 'finish' as const, reason: 'tool_calls' as const };
      } else {
        const results = messages.filter(message => message.role === 'tool');
        expect(results).toHaveLength(4);
        expect(results.find(message => message.tool_call_id === 'valid')?.content).toBe('valid result');
        yield { type: 'finish' as const, reason: 'stop' as const };
      }
    })(),
  )) events.push(event);
  expect(calls).toEqual(['valid']);
  expect(rounds).toBe(2);
  expect(events.filter(event => event.type === 'tool-result' && event.failed)).toEqual([
    expect.objectContaining({callId: 'bad-json'}),
    expect.objectContaining({callId: 'bad-schema'}),
    expect.objectContaining({callId: 'unknown'}),
  ]);
  expect(events).toContainEqual({ type: 'finish', reason: 'stop' });
});
