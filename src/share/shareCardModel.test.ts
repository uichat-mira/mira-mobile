import type { ChatMessage } from '../types';
import { buildShareCardModel, type ShareCardModel } from './shareCardModel';

const message = (
  id: string,
  role: ChatMessage['role'],
  content: string,
): ChatMessage => ({
  id,
  role,
  content,
  timestamp: new Date('2026-09-08T08:00:00Z'),
});

const pageMessages = (model: ShareCardModel) =>
  model.pages.flatMap((page) => page.messages);

describe('buildShareCardModel', () => {
  it('keeps user and assistant order while filtering system and empty messages', () => {
    const model = buildShareCardModel(
      [
        message('system-1', 'system', 'internal'),
        message('user-1', 'user', '  帮我写快速排序  '),
        message('assistant-1', 'assistant', '核心是分区'),
        message('system-2', 'system', 'tool output'),
        message('user-empty', 'user', '   '),
      ],
      '算法对话',
      new Date('2026-09-08T08:00:00Z'),
    );

    expect(model?.title).toBe('算法对话');
    expect(model?.date).toBe('2026.09.08');
    expect(model?.messages).toEqual([
      { id: 'user-1', role: 'user', content: '帮我写快速排序' },
      { id: 'assistant-1', role: 'assistant', content: '核心是分区' },
    ]);
    expect(model?.totalCount).toBe(2);
    expect(model?.pages).toHaveLength(1);
    expect(model?.pages[0]?.messages).toEqual([
      {
        id: 'user-1',
        role: 'user',
        content: '帮我写快速排序',
        continuedFromPrevious: false,
        continuesNext: false,
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        content: '核心是分区',
        continuedFromPrevious: false,
        continuesNext: false,
      },
    ]);
  });

  it('falls back to assistant text parts when canonical content is empty', () => {
    const assistant: ChatMessage = {
      ...message('assistant-1', 'assistant', '   '),
      parts: [
        { type: 'text', text: '  第一段  ' },
        { type: 'text', text: '第二段' },
      ],
    };

    const model = buildShareCardModel(
      [message('user-1', 'user', '问题'), assistant],
      undefined,
      new Date('2026-09-08T08:00:00Z'),
    );

    expect(model?.messages).toEqual([
      { id: 'user-1', role: 'user', content: '问题' },
      { id: 'assistant-1', role: 'assistant', content: '第一段  \n第二段' },
    ]);
  });

  it('returns null when there is nothing shareable', () => {
    expect(
      buildShareCardModel([message('system-1', 'system', 'internal')], '标题'),
    ).toBeNull();
    expect(buildShareCardModel([], '标题')).toBeNull();
  });

  it('derives the title from the first user message when no title is given', () => {
    const model = buildShareCardModel(
      [
        message('assistant-1', 'assistant', '你好'),
        message('user-1', 'user', '  帮我写一个\n快速排序算法，并解释复杂度  '),
      ],
      undefined,
      new Date('2026-09-08T08:00:00Z'),
    );

    expect(model?.title).toBe('帮我写一个 快速排序算法，并解释复杂度');
  });

  it('keeps a message longer than the old 800-character cap in full', () => {
    const content = '长'.repeat(1200);
    const model = buildShareCardModel(
      [message('user-1', 'user', content)],
      '长消息',
      new Date('2026-09-08T08:00:00Z'),
    );

    expect(model?.messages[0]?.content).toBe(content);
    expect((model ? pageMessages(model) : []).map((entry) => entry.content).join('')).toBe(
      content,
    );
    expect(model?.pages.length).toBeGreaterThan(1);
  });

  it('preserves more than the old 50-message cap without truncation', () => {
    const messages = Array.from({ length: 70 }, (_, index) =>
      message(`m-${index}`, index % 2 === 0 ? 'user' : 'assistant', `消息 ${index}`),
    );

    const model = buildShareCardModel(
      messages,
      undefined,
      new Date('2026-09-08T08:00:00Z'),
    );

    expect(model?.messages).toHaveLength(70);
    expect(model?.totalCount).toBe(70);
    expect(model?.pages.length).toBeGreaterThan(1);
    const idOrder = pageMessages(model as ShareCardModel)
      .map((entry) => entry.id)
      .filter((id, index, ids) => ids.indexOf(id) === index);
    expect(idOrder).toEqual(messages.map((entry) => entry.id));
  });

  it('splits an oversized message into ordered pages with continuation markers', () => {
    const content = Array.from({ length: 120 }, (_, index) => `第 ${index} 行内容`).join('\n');
    const model = buildShareCardModel(
      [message('assistant-1', 'assistant', content)],
      '续页',
      new Date('2026-09-08T08:00:00Z'),
    );

    expect(model).not.toBeNull();
    const pages = model?.pages ?? [];
    expect(pages.length).toBeGreaterThan(1);
    pages.forEach((page, index) => {
      expect(page.part).toBe(index + 1);
      expect(page.pageCount).toBe(pages.length);
      expect(page.messages).toHaveLength(1);
      const entry = page.messages[0];
      expect(entry.id).toBe('assistant-1');
      expect(entry.continuedFromPrevious).toBe(index > 0);
      expect(entry.continuesNext).toBe(index < pages.length - 1);
    });
    expect(pages.flatMap((page) => page.messages.map((entry) => entry.content)).join('\n')).toBe(
      content,
    );
  });

  it('splits long fenced code across pages while keeping every page valid markdown', () => {
    const codeLines = Array.from(
      { length: 160 },
      (_, index) => `console.log(${index}, 'line ${index}');`,
    );
    const content = ['说明：', '```ts', ...codeLines, '```'].join('\n');
    const model = buildShareCardModel(
      [message('assistant-1', 'assistant', content)],
      '代码',
      new Date('2026-09-08T08:00:00Z'),
    );

    const pages = model?.pages ?? [];
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      const entry = page.messages[0];
      const fences = entry?.content.match(/```/gu) ?? [];
      expect(fences.length % 2).toBe(0);
    }

    const emitted = pages
      .flatMap((page) => page.messages.map((entry) => entry.content))
      .join('\n')
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.trim().startsWith('```'));
    expect(emitted).toEqual(['说明：', ...codeLines]);
  });

  it('repeats table headers when a long table crosses pages', () => {
    const rows = Array.from({ length: 120 }, (_, index) => `| ${index} | 值 ${index} |`);
    const content = ['| 序号 | 内容 |', '| --- | --- |', ...rows].join('\n');
    const model = buildShareCardModel(
      [message('assistant-1', 'assistant', content)],
      '表格',
      new Date('2026-09-08T08:00:00Z'),
    );

    const pages = model?.pages ?? [];
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(page.messages[0]?.content).toContain('| 序号 | 内容 |');
    }
    const rowLines = pages
      .flatMap((page) => page.messages.map((entry) => entry.content.split('\n')))
      .flat()
      .filter((line) => /^\|\s*\d+\s*\|/u.test(line.trim()));
    expect(rowLines).toHaveLength(120);
    expect(rowLines[0]?.trim()).toBe('| 0 | 值 0 |');
    expect(rowLines[119]?.trim()).toBe('| 119 | 值 119 |');
  });

  it('splits an oversized table cell without moving its content into other columns', () => {
    const value = '长'.repeat(1500);
    const content = ['| 名称 | 详情 | 状态 |', '| --- | --- | --- |',
      '| 项目 | ' + value + ' | 完成 |'].join('\n');
    const model = buildShareCardModel([message('a', 'assistant', content)]);
    const pages = model?.pages ?? [];
    expect(pages.length).toBeGreaterThan(1);
    const rows = pages.flatMap(page =>
      page.messages.flatMap(entry => entry.content.split('\n').slice(2)),
    );
    const cells = rows.map(row => {
      expect(row.startsWith('|')).toBe(true);
      expect(row.endsWith('|')).toBe(true);
      const columns = row.slice(1, -1).split('|').map(cell => cell.trim());
      expect(columns).toHaveLength(3);
      return columns;
    });
    expect(cells.map(row => row[0]).join('')).toBe('项目');
    expect(cells.map(row => row[1]).join('')).toBe(value);
    expect(cells.map(row => row[2]).join('')).toBe('完成');
  });

  it('preserves emoji and long unbroken lines across pages', () => {
    const content = `${'😀'.repeat(600)}结尾`;
    const model = buildShareCardModel(
      [message('user-1', 'user', content)],
      '表情',
      new Date('2026-09-08T08:00:00Z'),
    );

    const flattened = (model?.pages ?? [])
      .flatMap((page) => page.messages.map((entry) => entry.content))
      .join('');
    expect(flattened).toBe(content);
    expect(flattened).not.toContain('\uFFFD');
  });

  it('keeps the complete mixed selection content in conversation order', () => {
    const messages = [
      message('u-1', 'user', '请解释下面的代码'),
      message(
        'a-1',
        'assistant',
        ['## 标题', '', '- 第一项', '- 第二项', '', '> 引用内容', '', '```js', 'const a = 1;', '```'].join(
          '\n',
        ),
      ),
      message('u-2', 'user', '谢谢'),
    ];
    const model = buildShareCardModel(
      messages,
      '混合内容',
      new Date('2026-09-08T08:00:00Z'),
    );

    const flattened = (model?.pages ?? [])
      .flatMap((page) => page.messages.map((entry) => entry.content))
      .join('\n');
    expect(flattened).toBe(messages.map((entry) => entry.content).join('\n'));
  });

  it('truncates a long explicit title within thirty characters without splitting emoji', () => {
    const prefix = '标'.repeat(28);
    const model = buildShareCardModel(
      [message('user-1', 'user', 'hello')],
      `${prefix}😀后续标题`,
      new Date('2026-09-08T08:00:00Z'),
    );

    expect(model?.title).toBe(`${prefix}😀…`);
    expect(Array.from(model?.title ?? '')).toHaveLength(30);
  });
});
