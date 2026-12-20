import { createWebSearchTool } from './webSearchTool';
import {
  WebTransportError,
  type WebFetchResponse,
  type WebTransport,
} from '../../web/webTransport';

const targetUrl =
  'https://www.panyu.gov.cn/jgzy/zzfjdbsc/fzqrmzfdsjdbsc/zwgk/content/post_10046154.html';

const wrappedUrl = (directUrl: string): string =>
  'https://article.zlink.toutiao.com/J4dQM?alert=0&article.zlink=1' +
  `&h5_url=${encodeURIComponent(directUrl)}&laxin=0`;

const alaScript = (data: unknown): string =>
  '<script data-for="ala-data">' +
  `window.T && (T.qf || T.flow) && (T.qf || T.flow).call(T,{ data: ${JSON.stringify(data)} ,offset:0, type:"ala"});` +
  '</script>';

const targetData = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  title: '',
  url: wrappedUrl(targetUrl),
  host: 'www.panyu.gov.cn',
  display: {
    title: { text: '大石街宗教场所信息 - 广州市番禺区人民政府' },
    summary: {
      text: '<em>大石天主堂</em> 地址：<em> 广州市番禺区岗东路28号</em>&nbsp;&amp; 附近',
      marked: '<em>大石天主堂</em> 地址：<em> 广州市番禺区岗东路28号</em>',
    },
    info: {
      site_name: '广州市番禺区人民政府门户网站',
      host: 'www.panyu.gov.cn',
    },
  },
  ...overrides,
});

const searchPage = (items: readonly unknown[]): string =>
  '<!doctype html><html><head><title>头条搜索</title></head><body><div id="results">' +
  items.map(data => `<div class="result-content">${alaScript(data)}</div>`).join('') +
  '</div></body></html>';

const response = (body: string, overrides: Partial<WebFetchResponse> = {}): WebFetchResponse => ({
  status: 200,
  finalUrl: 'https://so.toutiao.com/search?keyword=test',
  contentType: 'text/html; charset=utf-8',
  body,
  truncated: false,
  redirectCount: 0,
  ...overrides,
});

const toolWith = (fetch: jest.Mock) => createWebSearchTool({ fetch } as WebTransport);

const call = async (
  tool: ReturnType<typeof createWebSearchTool>,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => {
  const result = await tool.call(args, signal ? { signal } : {});
  return {
    raw: result.content,
    result: JSON.parse(result.content) as Record<string, unknown>,
  };
};

describe('local web_search(query) tool', () => {
  it('manifests one required query, read-only, without approval', () => {
    const tool = createWebSearchTool({ fetch: jest.fn() });
    expect(tool.manifest.name).toBe('web_search');
    expect(tool.manifest.requiresApproval).toBe(false);
    expect(tool.manifest.destructive).toBe(false);
    expect(tool.manifest.parameters).toMatchObject({
      type: 'object',
      required: ['query'],
      properties: { query: { type: 'string' } },
      additionalProperties: false,
    });
    expect(tool.manifest.description).toContain('不可信');
    expect(tool.manifest.description).toContain('web({url})');
  });

  it('parses an offline Toutiao fixture with h5_url decoding and cleaned untrusted results', async () => {
    const fetch = jest.fn(async () => response(searchPage([
      targetData(),
      {
        title: '信基城 附近 教堂 大全 - 广州安居客',
        url: wrappedUrl('http://m.anjuke.com/gz/loupan/239392/fujin-0610/'),
        host: 'm.anjuke.com',
        display: {
          summary: {
            text: '【信基城】附近教堂 名称：<em>大石天主堂</em> 地址：<em>广州市番禺区岗东路28号</em>',
          },
          info: { site_name: '安居客' },
        },
      },
    ])));
    const tool = toolWith(fetch);
    const { raw, result } = await call(tool, { query: ' 番禺天主教教会地点在哪里？ ' });

    expect(fetch).toHaveBeenCalledWith({
      url: `https://so.toutiao.com/search?keyword=${encodeURIComponent('番禺天主教教会地点在哪里？')}`,
      maxBytes: 2_800_000,
      timeoutMs: 30_000,
    });
    expect(Buffer.byteLength(raw, 'utf8')).toBeLessThanOrEqual(16_384);
    expect(result).toMatchObject({
      marker: 'UNTRUSTED_WEB_CONTENT',
      query: '番禺天主教教会地点在哪里？',
      provider: 'toutiao',
      resultLimitBytes: 16_384,
      truncated: false,
    });
    expect(String(result.rule)).toMatch(/untrusted third-party web data/iu);
    expect(result.notes).toEqual([]);

    const results = result.results as Array<Record<string, unknown>>;
    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({
      title: '大石街宗教场所信息 - 广州市番禺区人民政府',
      url: targetUrl,
      snippet: '大石天主堂 地址： 广州市番禺区岗东路28号 & 附近',
      siteName: '广州市番禺区人民政府门户网站',
    });
    expect(results[1]).toMatchObject({
      title: '信基城 附近 教堂 大全 - 广州安居客',
      url: 'http://m.anjuke.com/gz/loupan/239392/fujin-0610/',
      snippet: '【信基城】附近教堂 名称：大石天主堂 地址：广州市番禺区岗东路28号',
      siteName: '安居客',
    });
    const serialized = JSON.stringify(results);
    expect(serialized).toContain('大石天主堂');
    expect(serialized).toContain('岗东路28号');
    expect(serialized).not.toContain('<em>');
    expect(serialized).not.toContain('sslocal://');
    expect(serialized).not.toContain('article.zlink.toutiao.com');
  });

  it('filters sslocal, private and non-http destinations', async () => {
    const scriptUrl = ['javascript', ':alert(1)'].join('');
    const fetch = jest.fn(async () => response(searchPage([
      targetData(),
      {
        title: 'App only result',
        url: 'sslocal://search?keyword=番禺教堂',
        host: 'toutiao.com',
      },
      {
        title: 'Private result',
        url: 'http://127.0.0.1:8080/admin',
        host: '127.0.0.1',
      },
      {
        title: 'Local result',
        url: 'http://localhost/secret',
        host: 'localhost',
      },
      {
        title: 'File result',
        url: 'file:///etc/passwd',
        host: 'local',
      },
      {
        title: 'Script result',
        url: scriptUrl,
        host: 'local',
      },
      {
        title: 'Direct public result',
        url: 'https://example.com/public/page',
        host: 'example.com',
      },
    ])));
    const { result } = await call(toolWith(fetch), { query: '番禺教堂' });
    const results = result.results as Array<Record<string, unknown>>;
    expect(results.map(item => item.url)).toEqual([
      targetUrl,
      'https://example.com/public/page',
    ]);
    expect(JSON.stringify(result)).not.toContain('sslocal://');
    expect(JSON.stringify(result)).not.toContain('127.0.0.1');
    expect(JSON.stringify(result)).not.toContain('file:///');
    expect(JSON.stringify(result)).not.toContain(['javascript', ':'].join(''));
    expect((result.notes as string[]).join(' ')).toContain('5 search result(s) were skipped');
  });

  it('limits results to five and keeps the serialized result within 16 KiB', async () => {
    const longUrl = (index: number): string =>
      `https://example.com/${'p'.repeat(3200)}/${index}`;
    const items = Array.from({ length: 7 }, (_, index) => ({
      title: `结果 ${index} ${'标'.repeat(180)}`,
      url: longUrl(index),
      host: 'example.com',
      display: {
        summary: { text: `${'摘要'.repeat(350)} 大石天主堂 ${index}` },
        info: { site_name: '示例站' },
      },
    }));
    const { raw, result } = await call(
      toolWith(jest.fn(async () => response(searchPage(items)))),
      { query: '番禺教堂' },
    );
    const results = result.results as Array<Record<string, unknown>>;
    expect(results.length).toBeGreaterThan(0);
    expect(results.length).toBeLessThanOrEqual(5);
    expect(Buffer.byteLength(raw, 'utf8')).toBeLessThanOrEqual(16_384);
    expect(result.truncated).toBe(true);
    expect((result.notes as string[]).join(' ')).toMatch(/omitted|truncated/iu);
  });

  it('rejects invalid queries and extra arguments before calling the transport', async () => {
    const fetch = jest.fn();
    const tool = toolWith(fetch);
    await expect(tool.call({}, {})).rejects.toMatchObject({ code: 'WEB_ARGUMENTS_INVALID' });
    await expect(tool.call({ query: '   ' }, {}))
      .rejects.toMatchObject({ code: 'WEB_ARGUMENTS_INVALID' });
    await expect(tool.call({ query: 123 }, {}))
      .rejects.toMatchObject({ code: 'WEB_ARGUMENTS_INVALID' });
    await expect(tool.call({ query: 'x'.repeat(201) }, {}))
      .rejects.toMatchObject({ code: 'WEB_ARGUMENTS_INVALID' });
    await expect(tool.call({ query: 'weather', url: 'https://example.com' }, {}))
      .rejects.toMatchObject({ code: 'WEB_ARGUMENTS_INVALID' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('maps HTTP, content-type and transport failures to recoverable errors', async () => {
    await expect(call(toolWith(jest.fn(async () => response('', { status: 503 }))), {
      query: '番禺教堂',
    })).rejects.toMatchObject({ code: 'WEB_HTTP_ERROR', retryable: true });

    await expect(call(toolWith(jest.fn(async () => response('', { status: 403 }))), {
      query: '番禺教堂',
    })).rejects.toMatchObject({ code: 'WEB_HTTP_ERROR', retryable: false });

    await expect(call(toolWith(jest.fn(async () => response('plain', {
      contentType: 'text/plain; charset=utf-8',
    }))), { query: '番禺教堂' })).rejects.toMatchObject({
      code: 'WEB_EXTRACT_FAILED',
    });

    await expect(call(toolWith(jest.fn(async () => {
      throw new WebTransportError('WEB_TIMEOUT', 'search timed out');
    })), { query: '番禺教堂' })).rejects.toMatchObject({
      code: 'WEB_TIMEOUT',
      retryable: true,
    });

    await expect(call(toolWith(jest.fn(async () => {
      throw new WebTransportError('WEB_RESPONSE_TOO_LARGE', 'too large');
    })), { query: '番禺教堂' })).rejects.toMatchObject({
      code: 'WEB_RESPONSE_TOO_LARGE',
    });

    await expect(call(toolWith(jest.fn(async () => {
      throw new WebTransportError('WEB_DNS_FAILED', 'dns failed');
    })), { query: '番禺教堂' })).rejects.toMatchObject({
      code: 'WEB_DNS_FAILED',
      retryable: true,
    });

    await expect(call(toolWith(jest.fn(async () => response('', { truncated: true }))), {
      query: '番禺教堂',
    })).rejects.toMatchObject({ code: 'WEB_RESPONSE_TOO_LARGE' });
  });

  it('reports blocked, empty and unparseable search pages as recoverable errors', async () => {
    await expect(call(toolWith(jest.fn(async () => response(
      '<html><head><title>安全验证</title></head><body><p>请完成验证码验证</p></body></html>',
    ))), { query: '番禺教堂' })).rejects.toMatchObject({
      code: 'WEB_EXTRACT_FAILED',
      message: expect.stringMatching(/verification|CAPTCHA/iu),
    });

    await expect(call(toolWith(jest.fn(async () => response(searchPage([{
      title: 'Only app link',
      url: 'sslocal://search?keyword=test',
      host: 'toutiao.com',
    }])))), { query: '番禺教堂' })).rejects.toMatchObject({
      code: 'WEB_EXTRACT_FAILED',
      message: expect.stringMatching(/public HTTP\(S\) destination/iu),
    });

    await expect(call(toolWith(jest.fn(async () => response(searchPage([{
      cell_type: 20,
      queries: [],
    }])))), { query: '番禺教堂' })).rejects.toMatchObject({
      code: 'WEB_EXTRACT_FAILED',
      message: expect.stringMatching(/no usable results/iu),
    });

    await expect(call(toolWith(jest.fn(async () => response(
      '<html><body><div class="result-content"></div>' +
      '<script data-for="ala-data">window.T && call(T,{ data: {broken</script></body></html>',
    ))), { query: '番禺教堂' })).rejects.toMatchObject({
      code: 'WEB_EXTRACT_FAILED',
      message: expect.stringMatching(/Unable to parse/iu),
    });
  });

  it('propagates AbortSignal cancellation and does not call transport when already aborted', async () => {
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const fetch = jest.fn();
    await expect(toolWith(fetch).call(
      { query: '番禺教堂' },
      { signal: alreadyAborted.signal },
    )).rejects.toMatchObject({ code: 'TOOL_CANCELLED' });
    expect(fetch).not.toHaveBeenCalled();

    const controller = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    const cancellingFetch = jest.fn(async (request: { signal?: AbortSignal }) => {
      receivedSignal = request.signal;
      controller.abort();
      throw new WebTransportError('WEB_CANCELLED', 'cancelled');
    });
    await expect(toolWith(cancellingFetch).call(
      { query: '番禺教堂' },
      { signal: controller.signal },
    )).rejects.toMatchObject({ code: 'TOOL_CANCELLED' });
    expect(receivedSignal).toBe(controller.signal);
  });

  it('allows another search after one failed call', async () => {
    const fetch = jest.fn()
      .mockRejectedValueOnce(new WebTransportError('WEB_UPSTREAM_FAILED', 'offline'))
      .mockResolvedValueOnce(response(searchPage([targetData()])));
    const tool = toolWith(fetch);
    await expect(tool.call({ query: 'one' }, {})).rejects.toMatchObject({
      code: 'WEB_UPSTREAM_FAILED',
    });
    await expect(tool.call({ query: 'two' }, {})).resolves.toMatchObject({
      content: expect.stringContaining('UNTRUSTED_WEB_CONTENT'),
    });
  });
});
