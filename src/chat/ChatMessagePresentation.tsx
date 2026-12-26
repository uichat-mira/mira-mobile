import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ChatMessage } from '../types';
import { describeRemoteDurableActivity, isRemoteDurableMessage } from '../protocol/remoteHostV1';
import type { useTheme } from '../theme/ThemeContext';
import { fontSize, radius, spacing } from '../theme/tokens';
import { AssistantMarkdown } from './AssistantMarkdown';
import { MessageAttachments, TransientMessageAttachments } from './MessageAttachments';
import { ThinkingIndicator } from './ChatLoadingIndicators';

interface ChatMessageRowProps {
  item: ChatMessage;
  colors: ReturnType<typeof useTheme>['colors'];
  threadId: string;
  showAttachments: boolean;
  failureMessage?: string;
  searchFocused: boolean;
  onRetry: (message: ChatMessage) => void;
}

export function ChatMessageRow({
  item,
  colors,
  threadId,
  showAttachments,
  failureMessage,
  searchFocused,
  onRetry,
}: ChatMessageRowProps) {
  const isUser = item.role === 'user';
  const isFailed = isUser && failureMessage !== undefined;
  const durableParts = !isUser && isRemoteDurableMessage(item.metadata) ? item.parts ?? [] : [];
  const hasActivity = durableParts.some(part => describeRemoteDurableActivity(part) !== null);

  return (
    <View
      style={[
        styles.messageRow,
        isUser ? styles.messageRowRight : styles.messageRowLeft,
        searchFocused && [
          styles.searchFocusedRow,
          { backgroundColor: colors.bg.soft },
        ],
      ]}
    >
      <View>
        <View
          style={[
            styles.bubble,
            isUser ? styles.userBubble : styles.assistantBubble,
            isUser && { backgroundColor: colors.text.ink },
          ]}
        >
          {item.localIncomplete ? (
            <Text style={[styles.activity, { color: colors.text.muted }]}>未完成的回答</Text>
          ) : null}
          {isUser ? (
            <Text style={[styles.bubbleText, { color: colors.bg.elevated }]}>
              {item.content}
            </Text>
          ) : (
            hasActivity ? (
              <>
                {durableParts.map((part, index) => {
                  if (part.type === 'text') {
                    return <AssistantMarkdown key={part.id ?? index} content={part.text} />;
                  }
                  const label = describeRemoteDurableActivity(part);
                  return label ? <Text key={index} style={[styles.activity, { color: colors.text.muted }]}>{label}</Text> : null;
                })}
                {!durableParts.some(part => part.type === 'text') && item.content
                  ? <AssistantMarkdown content={item.content} /> : null}
              </>
            ) : <AssistantMarkdown content={item.content} />
          )}
          {showAttachments ? (
            <MessageAttachments threadId={threadId} parts={item.parts} localDocuments={Boolean(item.localRequest)} />
          ) : null}
          {isUser ? (
            <TransientMessageAttachments
              attachments={item.transientAttachments}
            />
          ) : null}
        </View>
        {isFailed ? (
          <>
            <Text
              style={[styles.failureText, { color: colors.status.error }]}
            >
              {failureMessage}
            </Text>
            {item.localTurn?.outcome !== 'tool-uncertain' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="点击重试"
                style={({ pressed }) => [
                  styles.retryBtn,
                  pressed && { opacity: 0.6 },
                ]}
                onPress={() => onRetry(item)}
              >
                <Text
                  style={[styles.retryText, { color: colors.status.error }]}
                >
                  点击重试
                </Text>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </View>
    </View>
  );
}

export function ChatStreamingBubble({
  streamingText,
  thinkingColor,
}: {
  streamingText: string;
  thinkingColor: string;
}) {
  return (
    <View style={[styles.messageRow, styles.messageRowLeft]}>
      <View style={[styles.bubble, styles.assistantBubble]}>
        {streamingText ? (
          <AssistantMarkdown content={streamingText} />
        ) : (
          <ThinkingIndicator color={thinkingColor} />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  messageRow: { marginBottom: spacing.lg, flexDirection: 'row' },
  messageRowLeft: { justifyContent: 'flex-start' },
  messageRowRight: { justifyContent: 'flex-end' },
  searchFocusedRow: { borderRadius: radius.sm },
  bubble: { flexShrink: 1 },
  userBubble: {
    maxWidth: 272,
    paddingHorizontal: 14,
    paddingVertical: spacing.md,
    borderRadius: 18,
    borderBottomRightRadius: 6,
  },
  assistantBubble: {
    maxWidth: '100%',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
  },
  bubbleText: { fontSize: fontSize.md, lineHeight: 24 },
  activity: { fontSize: fontSize.sm, marginVertical: spacing.xs },
  retryBtn: {
    marginTop: 4,
    alignSelf: 'flex-end',
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  retryText: { fontSize: fontSize.sm },
  failureText: { fontSize: fontSize.sm, lineHeight: 18, marginTop: 6 },
});
