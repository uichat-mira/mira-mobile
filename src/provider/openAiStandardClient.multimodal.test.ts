import { getChatSendErrorMessage, localTurnMessage } from '../chat/chatSessionState';
import { createEndpointRuntime, reply, startEndpoint } from '../test/localProviderEndpoint';
import { matchesImages, syntheticImage } from '../test/localProviderImages';
import { collect } from './openAiStandardClientTestSupport';
import type { ChatAttachment } from '../chat/chatAttachment';

const red = [255, 0, 0];
const blue = [0, 0, 255];
const small = [syntheticImage('red', red), syntheticImage('blue', blue)];
const large = [syntheticImage('large-red', red, 768), syntheticImage('large-blue', blue, 768)];
const cases = [
  small.slice(0, 1), small,
  large.slice(0, 1), large,
  [syntheticImage('wide', red, 1536, 768)],
  [...small, syntheticImage('green', [0, 255, 0]), syntheticImage('black', [0, 0, 0]), syntheticImage('white', [255, 255, 255])],
];

describe.each(['openai-chat-completions', 'openai-responses'] as const)('%s over loopback HTTP', protocol => {
  describe.each([false, true])('Pi enabled: %s', agent => {
    it.each(['', 'fixture 文'])('transmits each original image exactly once, text: "%s"', async text => {
      const sizes: number[] = [];
      const valid: boolean[] = [];
      let expected: ChatAttachment[] = [];
      const server = await startEndpoint((response, body, bytes, path) => {
        sizes.push(bytes);
        const responses = protocol === 'openai-responses';
        const users = (responses ? body.input : body.messages)?.filter(m => m.role === 'user') ?? [];
        valid.push(body.model === 'synthetic' && path === (responses ? '/v1/responses' : '/v1/chat/completions') &&
          users.length === 1 && matchesImages(users[0], protocol, expected) &&
          Array.isArray(users[0].content) && users[0].content.length === expected.length + Number(Boolean(text)) &&
          (!text || users[0].content[0].text === text));
        response.end(reply(protocol));
      });
      try {
        const { runtime, config, aborted } = await createEndpointRuntime(server.baseUrl, protocol, agent);
        for (const images of cases) {
          expected = images;
          const session = await runtime.createSession('fixture', config.id);
          const events = await collect(await runtime.sendMessage(session.id, text, { attachments: images }));
          expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' });
        }
        expect(valid).toEqual(cases.map(() => true));
        expect(sizes[1]).toBeGreaterThan(sizes[0]);
        expect(sizes[3]).toBeGreaterThan(sizes[2]);
        expect(Math.abs(sizes[3] - sizes[4]) / sizes[3]).toBeLessThan(0.001);
        // Responses closes the socket on its explicit terminal event.
        expect(aborted).toHaveBeenCalledTimes(protocol === 'openai-responses' ? cases.length : 0);
      } finally {
        await server.close();
      }
    }, 20000);

    it.each([400, 413, 422])('retains HTTP %s without echoing untrusted content or retrying', async status => {
      let count = 0;
      const server = await startEndpoint((response, body) => {
        count += 1;
        const user = (body.input ?? body.messages)?.find(m => m.role === 'user');
        response.writeHead(user && matchesImages(user, protocol, small) ? status : 500);
        response.end(JSON.stringify({ error: { message: 'UNTRUSTED' } }));
      });
      try {
        const { runtime, config } = await createEndpointRuntime(server.baseUrl, protocol, agent);
        const session = await runtime.createSession('fixture', config.id);
        const error = await collect(await runtime.sendMessage(session.id, '', { attachments: small })).catch(e => e);
        expect(count).toBe(1);
        expect(error).toMatchObject({ code: 'PROVIDER_REQUEST_FAILED', status });
        expect(getChatSendErrorMessage(error, 'local-provider')).toContain(String(status));
        expect(String(error)).not.toContain('UNTRUSTED');
        const [user] = await runtime.getMessages(session.id);
        expect(localTurnMessage(user.localTurn)).toBe(getChatSendErrorMessage(error, 'local-provider'));
        expect(localTurnMessage(user.localTurn)).not.toContain('无法连接');
      } finally {
        await server.close();
      }
    });

    it('preserves a confirmed image count rejection without guessing from bytes or text', async () => {
      let count = 0;
      const server = await startEndpoint((response, body) => {
        count++;
        const user = (body.input ?? body.messages)?.find(m => m.role === 'user');
        if (user && Array.isArray(user.content) && user.content.length > 1) {
          response.writeHead(400);
          response.end(JSON.stringify({ error: { code: 'too_many_images', message: 'UNTRUSTED' } }));
        } else {
          response.end(reply(protocol));
        }
      });
      try {
        const { runtime, config, store } = await createEndpointRuntime(server.baseUrl, protocol, agent);
        const session = await runtime.createSession('fixture', config.id);
        const failed = await runtime.sendMessage(session.id, '', { attachments: large });
        await expect(collect(failed)).rejects.toMatchObject({ status: 400 });
        const [user] = await runtime.getMessages(session.id);
        expect(localTurnMessage(user.localTurn)).toContain('图片数量');
        expect(await store.get('mira.local-provider.sessions.v1')).not.toContain('UNTRUSTED');
        const single = await runtime.createSession('fixture', config.id);
        const events = await collect(await runtime.sendMessage(single.id, '', { attachments: cases[4] }));
        expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' });
        expect(count).toBe(2);
      } finally {
        await server.close();
      }
    });

    it('detects a byte cap independently of image count', async () => {
      const statuses: number[] = [];
      const server = await startEndpoint((response, _body, bytes) => {
        const status = bytes > 3000000 ? 413 : 200;
        statuses.push(status);
        response.writeHead(status);
        response.end(status === 200 ? reply(protocol) : '<html>UNTRUSTED</html>');
      });
      try {
        const { runtime, config } = await createEndpointRuntime(server.baseUrl, protocol, agent);
        for (const images of [small, cases[2], large, cases[4]]) {
          const session = await runtime.createSession('fixture', config.id);
          const run = collect(await runtime.sendMessage(session.id, '', { attachments: images }));
          if (images === small || images === cases[2]) {
            expect((await run).at(-1)).toEqual({ type: 'finish', reason: 'stop' });
          } else {
            await expect(run).rejects.toMatchObject({ status: 413 });
            const [user] = await runtime.getMessages(session.id);
            expect(localTurnMessage(user.localTurn)).toContain('请求体过大');
          }
        }
        expect(statuses).toEqual([200, 200, 413, 413]);
      } finally {
        await server.close();
      }
    });

    it('distinguishes delivery timeout and a closed loopback port without resending', async () => {
      let count = 0;
      const server = await startEndpoint(() => { count++; });
      try {
        const { runtime, config } = await createEndpointRuntime(server.baseUrl, protocol, agent, { requestTimeoutMs: 200 });
        const session = await runtime.createSession('fixture', config.id);
        await expect(collect(await runtime.sendMessage(session.id, '', { attachments: small })))
          .rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT' });
        expect((await runtime.getMessages(session.id))[0].localTurn?.outcome).toBe('timeout');
        expect(count).toBe(1);
      } finally {
        await server.close();
      }
      const { runtime, config } = await createEndpointRuntime(server.baseUrl, protocol, agent);
      const offline = await runtime.createSession('fixture', config.id);
      await expect(collect(await runtime.sendMessage(offline.id, '', { attachments: small })))
        .rejects.toMatchObject({ code: 'NETWORK_ERROR' });
      expect((await runtime.getMessages(offline.id))[0].localTurn?.outcome).toBe('network');
    });
  });
});
