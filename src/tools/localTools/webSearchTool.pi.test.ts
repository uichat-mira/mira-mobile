import { PiCoreAgentLoop } from '../../runtime/piAgentLoop';
import { LocalToolGatewayClient } from '../localToolGatewayClient';
import { LocalAgentToolGateway } from '../localAgentToolGateway';
import { createWebTool } from './webTool';
import { createWebSearchTool } from './webSearchTool';
import type { WebFetchRequest, WebTransport } from '../../web/webTransport';

const sourceUrl =
  'https://www.panyu.gov.cn/jgzy/zzfjdbsc/fzqrmzfdsjdbsc/zwgk/content/post_10046154.html';

const searchResultData = {
  title: '大石街宗教场所信息 - 广州市番禺区人民政府',
  url:
    'https://article.zlink.toutiao.com/J4dQM?alert=0&article.zlink=1' +
    `&h5_url=${encodeURIComponent(sourceUrl)}&laxin=0`,
  host: 'www.panyu.gov.cn',
  display: {
    summary: {
      text: '<em>大石天主堂</em> 地址：<em>广州市番禺区岗东路28号</em>',
    },
    info: { site_name: '广州市番禺区人民政府门户网站' },
  },
};

const searchFixture =
  '<!doctype html><html><head><title>头条搜索</title></head><body><div id="results">' +
  '<div class="result-content"><script data-for="ala-data">' +
  `window.T && (T.qf || T.flow) && (T.qf || T.flow).call(T,{ data: ${JSON.stringify(searchResultData)} ,offset:0});` +
  '</script></div></div></body></html>';

const sourcePage =
  '<html><head><title>大石街宗教场所信息</title></head><body><main><p>' +
  '大石天主堂位于广州市番禺区岗东路28号，是番禺区公开的宗教活动场所信息。'.repeat(6) +
  '</p></main></body></html>';

const drain = async <T>(stream: AsyncIterable<T>): Promise<T[]> => {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
};

describe('web_search(query) through real Pi Core and Local Tool Gateway', () => {
  it('lets the model search, receive 大石天主堂 details, then read the source with web', async () => {
    const transport: WebTransport = {
      fetch: jest.fn(async (request: WebFetchRequest) => {
        if (request.url.startsWith('https://so.toutiao.com/search?keyword=')) {
          return {
            status: 200,
            finalUrl: request.url,
            contentType: 'text/html; charset=utf-8',
            body: searchFixture,
            truncated: false,
            redirectCount: 0,
          };
        }
        if (request.url === sourceUrl) {
          return {
            status: 200,
            finalUrl: sourceUrl,
            contentType: 'text/html; charset=utf-8',
            body: sourcePage,
            truncated: false,
            redirectCount: 0,
          };
        }
        return {
          status: 404,
          finalUrl: request.url,
          contentType: 'text/html; charset=utf-8',
          body: '<html><body>missing</body></html>',
          truncated: false,
          redirectCount: 0,
        };
      }),
    };
    const gateway = new LocalAgentToolGateway({
      local: new LocalToolGatewayClient([
        createWebTool(transport),
        createWebSearchTool(transport),
      ]),
      mcp: null,
      cloudContext: () => ({ accountId: null, explicitlySignedOut: true, desktopMode: 'none' }),
    });
    const seenTools: string[][] = [];
    let round = 0;
    const loop = new PiCoreAgentLoop(gateway);
    const events = await drain(await loop.run(
      [{ role: 'user', content: '番禺天主教教会地点在哪里？' }],
      async (_messages, tools) => {
        seenTools.push(tools.map(tool => tool.function.name));
        const current = round++;
        if (current === 0) {
          return (async function* () {
            yield {
              type: 'tool-call' as const,
              callId: 'search-1',
              name: 'web_search',
              arguments: JSON.stringify({ query: '番禺天主教教会地点在哪里？' }),
            };
            yield { type: 'finish' as const, reason: 'tool_calls' };
          })();
        }
        if (current === 1) {
          return (async function* () {
            yield {
              type: 'tool-call' as const,
              callId: 'read-2',
              name: 'web',
              arguments: JSON.stringify({ url: sourceUrl }),
            };
            yield { type: 'finish' as const, reason: 'tool_calls' };
          })();
        }
        return (async function* () {
          yield {
            type: 'text-delta' as const,
            delta: '大石天主堂位于广州市番禺区岗东路28号。',
          };
          yield { type: 'finish' as const, reason: 'stop' };
        })();
      },
    ));

    expect(seenTools[0]).toContain('web');
    expect(seenTools[0]).toContain('web_search');
    expect(round).toBe(3);
    expect(transport.fetch).toHaveBeenCalledTimes(2);
    expect(transport.fetch).toHaveBeenNthCalledWith(1, expect.objectContaining({
      url: `https://so.toutiao.com/search?keyword=${encodeURIComponent('番禺天主教教会地点在哪里？')}`,
      maxBytes: 2_800_000,
      timeoutMs: 30_000,
    }));
    expect(transport.fetch).toHaveBeenNthCalledWith(2, expect.objectContaining({
      url: sourceUrl,
      maxBytes: 1_048_576,
      timeoutMs: 30_000,
    }));

    const toolResults = events.filter(event => event.type === 'tool-result');
    expect(toolResults).toHaveLength(2);
    const searchResult = JSON.stringify(toolResults[0]);
    expect(searchResult).toContain('UNTRUSTED_WEB_CONTENT');
    expect(searchResult).toContain('大石天主堂');
    expect(searchResult).toContain('岗东路28号');
    expect(searchResult).toContain(sourceUrl);
    expect(searchResult).not.toContain('sslocal://');
    const readResult = JSON.stringify(toolResults[1]);
    expect(readResult).toContain('UNTRUSTED_WEB_CONTENT');
    expect(readResult).toContain('岗东路28号');
    expect(events).toContainEqual({
      type: 'text-delta',
      delta: '大石天主堂位于广州市番禺区岗东路28号。',
    });
  });
});
