import React from 'react';
import { Image, StyleSheet, Text } from 'react-native';
import type { ReactTestRenderer } from 'react-test-renderer';
import renderer, { act } from 'react-test-renderer';
import { ShareCardView } from './ShareCardView';
import type { ShareCardModel, ShareCardPage } from './shareCardModel';

jest.mock('../chat/AssistantMarkdown', () => {
  const mockReact = require('react');
  return {
    AssistantMarkdown: (props: { content: string; variant: string }) =>
      mockReact.createElement('AssistantMarkdown', props),
  };
});

const page: ShareCardPage = {
  part: 1,
  pageCount: 1,
  messages: [
    {
      id: 'user-1',
      role: 'user',
      content: '帮我整理一下',
      continuedFromPrevious: false,
      continuesNext: false,
    },
    {
      id: 'assistant-1',
      role: 'assistant',
      content: '## 可以\n\n- 第一部分\n- 第二部分',
      continuedFromPrevious: false,
      continuesNext: false,
    },
  ],
};

const model: ShareCardModel = {
  title: '一次关于 Mira 的对话',
  date: '2026.09.15',
  messages: page.messages,
  totalCount: 2,
  pages: [page],
};

const renderCard = (
  cardModel: ShareCardModel,
  cardPage: ShareCardPage,
): ReactTestRenderer => {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = renderer.create(<ShareCardView model={cardModel} page={cardPage} />);
  });
  return tree;
};

describe('ShareCardView', () => {
  it('renders fixed brand header, full-width assistant markdown, user bubble, and footer', () => {
    const tree = renderCard(model, page);
    const texts = tree.root.findAllByType(Text);
    const values = texts.map((node) => node.props.children);

    expect(values).toEqual(
      expect.arrayContaining([
        'UIChat Mira',
        '对话分享',
        '2026.09.15',
        '一次关于 Mira 的对话',
        '帮我整理一下',
        '共 2 条消息',
      ]),
    );
    expect(values.filter((value) => value === 'UIChat Mira')).toHaveLength(2);
    expect(tree.root.findAllByType(Image)).toHaveLength(2);

    // The assistant body reuses the markdown pipeline in export mode and the
    // container spans the full content width instead of a narrow chat bubble.
    const markdown = tree.root.findByProps({ variant: 'export' });
    expect(markdown.props.content).toBe('## 可以\n\n- 第一部分\n- 第二部分');
    expect(StyleSheet.flatten(markdown.parent?.props.style)).toMatchObject({
      width: '100%',
    });

    const userText = texts.find((node) => node.props.children === '帮我整理一下');
    expect(StyleSheet.flatten(userText?.props.style)).toMatchObject({
      fontSize: 18,
      lineHeight: 28,
    });

    act(() => tree.unmount());
  });

  it('renders page metadata and continuation hints instead of silent truncation', () => {
    const continuedPage: ShareCardPage = {
      part: 2,
      pageCount: 3,
      messages: [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: '继续的内容',
          continuedFromPrevious: true,
          continuesNext: true,
        },
      ],
    };
    const continuedModel: ShareCardModel = {
      ...model,
      totalCount: 7,
      pages: [page, continuedPage],
    };
    const tree = renderCard(continuedModel, continuedPage);
    const values = tree.root.findAllByType(Text).map((node) => node.props.children);

    expect(values).toContain('第 2 / 3 页 · 共 7 条');
    expect(values).toContain('接上页');
    expect(values).toContain('续下页');
    expect(values).not.toContain('已截取');

    act(() => tree.unmount());
  });
});
