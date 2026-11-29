import React from 'react';
import { TextInput } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import { themePresets } from '../theme/palette';
import { ShiyanReviewResultPanel } from './ShiyanReviewResultPanel';
import { ShiyanFinalDraftEditor } from './ShiyanFinalDraftEditor';

const colors = themePresets.default.light;
const visibleText = (tree: ReactTestRenderer): string[] =>
  tree.root.findAll(node => String(node.type) === 'Text').flatMap(node => node.children)
    .filter((v): v is string => typeof v === 'string');

describe('ShiyanReviewResultPanel', () => {
  const result = {
    kind: 'final' as const,
    markdown: '# 已确认版本',
    label: '已确认最终稿',
    supportingText: '这是当前已保存的最终版本。',
  };

  it('shows the canonical organized result and delegates tab selection', async () => {
    const onSelectTab = jest.fn();
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(
        <ShiyanReviewResultPanel contentTab="organized" reviewResult={result}
          contentUnavailable={false} colors={colors} onSelectTab={onSelectTab} />,
      );
    });
    expect(visibleText(tree)).toContain('整理稿');
    expect(visibleText(tree)).toContain('原文');
    expect(visibleText(tree)).toContain('# 已确认版本');
    expect(visibleText(tree)).toContain('这是当前已保存的最终版本。');
    const tabs = tree.root.findAll(node => typeof node.props.onPress === 'function');
    expect(tabs).toHaveLength(2);
    await act(async () => tabs[1].props.onPress());
    expect(onSelectTab).toHaveBeenCalledTimes(1);
    expect(onSelectTab).toHaveBeenCalledWith('transcript');
    await act(async () => tree.unmount());
  });

  it('shows unavailable-result guidance and hides it on the transcript tab', async () => {
    const common = { reviewResult: null, contentUnavailable: true, colors, onSelectTab: jest.fn() };
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<ShiyanReviewResultPanel {...common} contentTab="organized" />);
    });
    expect(visibleText(tree)).toContain('整理稿尚未生成');
    expect(visibleText(tree)).toContain('整理内容暂时读取失败；已有原文和任务状态仍可继续查看。');
    await act(async () => {
      tree.update(<ShiyanReviewResultPanel {...common} contentTab="transcript" />);
    });
    expect(visibleText(tree)).not.toContain('整理稿尚未生成');
    await act(async () => tree.unmount());
  });
});

describe('ShiyanFinalDraftEditor', () => {
  it('delegates input, close and save without owning Final Draft state', async () => {
    const onChangeMarkdown = jest.fn(), onClose = jest.fn(), onSave = jest.fn();
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<ShiyanFinalDraftEditor markdown="此前保存的最终稿"
        saving={false} colors={colors} onChangeMarkdown={onChangeMarkdown}
        onClose={onClose} onSave={onSave} />);
    });
    const input = tree.root.findByType(TextInput);
    expect(input.props.value).toBe('此前保存的最终稿');
    await act(async () => input.props.onChangeText('改写后的草稿'));
    expect(onChangeMarkdown).toHaveBeenCalledWith('改写后的草稿');
    const buttons = tree.root.findAll(node => typeof node.props.onPress === 'function');
    expect(buttons).toHaveLength(2);
    await act(async () => buttons[0].props.onPress());
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => buttons[1].props.onPress());
    expect(onSave).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });

  it('disables saving during the in-flight mutation but preserves input', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<ShiyanFinalDraftEditor markdown="未保存的新稿"
        saving colors={colors} onChangeMarkdown={jest.fn()} onClose={jest.fn()}
        onSave={jest.fn()} />);
    });
    expect(tree.root.findByType(TextInput).props.value).toBe('未保存的新稿');
    const buttons = tree.root.findAll(node => typeof node.props.onPress === 'function');
    expect(buttons[1].props.disabled).toBe(true);
    expect(visibleText(tree)).toContain('正在保存');
    await act(async () => tree.unmount());
  });
});
