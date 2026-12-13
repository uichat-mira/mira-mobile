import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Text, View } from 'react-native';
import type { ChatMessage } from '../types';
import { AssistantMarkdown } from './AssistantMarkdown';
import { MessageAttachments } from './MessageAttachments';
import { ChatMessageRow, ChatStreamingBubble } from './ChatMessagePresentation';
import { MessageHistorySkeleton } from './ChatLoadingIndicators';
import { themePresets } from '../theme/palette';

jest.mock('./AssistantMarkdown', () => ({
  AssistantMarkdown: () => null,
}));
jest.mock('./MessageAttachments', () => ({
  MessageAttachments: () => null,
  TransientMessageAttachments: () => null,
}));
jest.mock('../theme/ThemeContext', () => ({
  useTheme: () => ({
    colors: require('../theme/palette').themePresets.default.light,
  }),
}));

const userMessage: ChatMessage = {
  id: 'user-1',
  role: 'user',
  content: 'Original question',
  timestamp: new Date('2026-01-02T03:04:05Z'),
};

describe('chat message presentation boundaries', () => {
  it('shows a failed user message and retries using the original canonical message', async () => {
    const onRetry = jest.fn();
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <ChatMessageRow
          item={userMessage}
          colors={themePresets.default.light}
          threadId="thread-1"
          showAttachments
          failureMessage="请求失败"
          searchFocused
          onRetry={onRetry}
        />,
      );
    });
    expect(renderer.root.findAllByType(Text).some(node => node.props.children === 'Original question')).toBe(true);
    expect(renderer.root.findAllByType(Text).some(node => node.props.children === '请求失败')).toBe(true);
    expect(renderer.root.findAllByType(MessageAttachments)).toHaveLength(1);
    const retry = renderer.root.findAll(node => typeof node.props.onPress === 'function')[0];
    expect(retry).toBeDefined();
    await act(async () => retry.props.onPress());
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith(userMessage);
    await act(async () => renderer.unmount());
  });

  it('does not offer user retry for assistant messages or show Cloud Host attachments', async () => {
    const onRetry = jest.fn();
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <ChatMessageRow
          item={{ ...userMessage, id: 'assistant-1', role: 'assistant', content: 'Reply' }}
          colors={themePresets.default.light}
          threadId="thread-1"
          showAttachments={false}
          failureMessage="Not a user failure"
          searchFocused={false}
          onRetry={onRetry}
        />,
      );
    });
    expect(renderer.root.findByType(AssistantMarkdown).props.content).toBe('Reply');
    expect(renderer.root.findAllByType(MessageAttachments)).toHaveLength(0);
    expect(renderer.root.findAll(node => typeof node.props.onPress === 'function')).toHaveLength(0);
    expect(onRetry).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('renders canonical native Activity between real text parts without raw private details', async () => {
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    const item: ChatMessage = {
      ...userMessage, id: 'assistant-1', role: 'assistant', content: 'Before\nAfter',
      metadata: { agent: { runtime: 'durable', runId: 'run-1' } },
      parts: [
        { type: 'text', id: 'one', text: 'Before' },
        { type: 'data', name: 'durable-activity', value: { kind: 'tool', toolId: 'read', status: 'completed', private: 'not-rendered' } },
        { type: 'data', name: 'durable-activity', value: { kind: 'child', status: 'completed' } },
        { type: 'text', id: 'two', text: 'After' },
      ],
    };
    await act(async () => {
      renderer = ReactTestRenderer.create(<ChatMessageRow item={item} colors={themePresets.default.light}
        threadId="thread-1" showAttachments={false} searchFocused={false} onRetry={jest.fn()} />);
    });
    expect(renderer.root.findAllByType(AssistantMarkdown).map(node => node.props.content)).toEqual(['Before', 'After']);
    const text = renderer.root.findAllByType(Text).map(node => node.props.children);
    expect(text).toContain('read · 已完成');
    expect(text).toContain('协作智能体 · 已完成');
    expect(JSON.stringify(text)).not.toContain('not-rendered');
    await act(async () => renderer.unmount());
  });

  it('keeps streaming content and history loading as separate presentational states', async () => {
    let renderer!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <ChatStreamingBubble streamingText="Streaming" thinkingColor="#555" />,
      );
    });
    expect(renderer.root.findByType(AssistantMarkdown).props.content).toBe('Streaming');
    await act(async () => renderer.update(
      <ChatStreamingBubble streamingText="" thinkingColor="#555" />,
    ));
    expect(renderer.root.findAllByType(View).some(node => node.props.accessibilityLabel === 'Mira 正在回复')).toBe(true);
    await act(async () => renderer.update(
      <MessageHistorySkeleton colors={themePresets.default.light} />,
    ));
    expect(renderer.root.findAllByType(View).some(node => node.props.accessibilityRole === 'progressbar')).toBe(true);
    await act(async () => renderer.unmount());
  });
});
