import { ConversationOrchestrator, type ConversationLifecycleEvent } from '../chat/conversationOrchestration';
import { localTurnMessage } from '../chat/chatSessionState';
import { LocalSessionRepository } from '../local/localSessionRepository';
import { sse } from '../provider/openAiStandardClientTestSupport';
import { createEndpointRuntime, reply, startEndpoint } from '../test/localProviderEndpoint';

describe.each([false, true])('Local history over HTTP, Pi enabled: %s', agent => {
  it('matches an interleaved failure to the exact attempt after reopening and never completes length/EOF', async () => {
    let requests = 0;
    const protocol = 'openai-chat-completions';
    const server = await startEndpoint(response => {
      requests++;
      if (requests === 1 || requests === 3) {
        response.writeHead(429);
        response.end('DO_NOT_STORE');
      } else if (requests === 2) {
        response.end(reply(protocol));
      } else {
        response.end(sse({ choices: [{ delta: { content: 'fragment' }, finish_reason: requests === 4 ? 'length' : null }] }));
      }
    });
    try {
      const { runtime, config, store, consolidate } = await createEndpointRuntime(server.baseUrl, protocol, agent);
      const session = await runtime.createSession('fixture', config.id);
      const reload = () => new LocalSessionRepository(store).getMessages(session.id);
      const events: ConversationLifecycleEvent[] = [];
      const dispatch = async (messageId: string, attempt: string) => {
        events.length = 0;
        const chat = new ConversationOrchestrator(
          { runtime, loadCanonicalMessages: reload, refreshSessionTitle: jest.fn() },
          input => runtime.sendMessage(session.id, input.content, input),
        );
        return chat.dispatchTurn(
          { content: messageId, messageId, userTimestamp: 1, agentEnabled: agent },
          { emit: event => events.push(event) },
          () => attempt,
        );
      };
      expect((await dispatch('A', 'a1')).failed).toBe(true);
      const [first] = await reload();
      expect(first.localTurn).toEqual({ attemptId: 'a1', outcome: 'provider-error', httpStatus: 429 });
      expect(localTurnMessage(first.localTurn)).toContain('频繁');
      expect((await dispatch('B', 'b1')).failed).toBe(false);
      const afterB = await reload();
      expect(afterB[0]).toEqual(first);
      expect((await dispatch('A', 'a2')).failed).toBe(true);
      const afterRetry = await reload();
      expect(afterRetry[0].localTurn?.attemptId).toBe('a2');
      expect(afterRetry.slice(1)).toEqual(afterB.slice(1));
      expect(events).toContainEqual(expect.objectContaining({ type: 'failure', messageId: 'A' }));
      for (const [id, outcome] of [['C', 'truncated'], ['D', 'interrupted']]) {
        expect((await dispatch(id, id + '-reply')).failed).toBe(true);
        const history = await reload();
        expect(history.at(-2)?.localTurn?.outcome).toBe(outcome);
        expect(history.at(-1)).toMatchObject({ localIncomplete: true, content: 'fragment', localReplyTo: id });
        expect(events).not.toContainEqual({ type: 'phase', phase: 'completed' });
      }
      expect(consolidate).toHaveBeenCalledTimes(1);
      expect(requests).toBe(5);
      expect(await store.get('mira.local-provider.sessions.v1')).not.toContain('DO_NOT_STORE');
    } finally {
      await server.close();
    }
  });
});
