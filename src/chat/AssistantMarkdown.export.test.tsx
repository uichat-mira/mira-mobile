import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import { AssistantMarkdown } from './AssistantMarkdown';

jest.mock('github-slugger', () => ({
  __esModule: true,
  default: class {
    private next = 0;
    slug(value: string) { return value + '-' + this.next++; }
    reset() { this.next = 0; }
  },
}));
jest.mock('beautiful-mermaid', () => ({
  renderMermaidSVG: jest.fn(),
}), { virtual: true });
jest.mock('react-native-code-highlighter', () => 'CodeHighlighter');
jest.mock('react-native-katex', () => 'Katex');
jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('../theme/ThemeContext', () => ({
  useTheme: () => ({
    colors: require('../theme/palette').lightColors,
    theme: 'light',
  }),
}));

it('keeps all inline Markdown nodes inside their original export table cell', async () => {
  let tree!: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <AssistantMarkdown
        variant="export"
        content={'| **名称** 后缀 | 状态 |\n| --- | --- |\n| 前缀 **重点** 尾部 | 完成 |'}
      />,
    );
  });
  const cells = tree.root.findAll(node => {
    if (node.type !== View) return false;
    const style = StyleSheet.flatten(node.props.style);
    return style?.flex === 1 && style?.padding === 8;
  });
  const textOf = (node: renderer.ReactTestInstance): string =>
    node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('');
  expect(cells).toHaveLength(4);
  expect(cells.map(textOf)).toEqual(['名称 后缀', '状态', '前缀 重点 尾部', '完成']);
  expect(tree.root.findAllByType(Text).length).toBeGreaterThan(0);
  await act(async () => tree.unmount());
});
