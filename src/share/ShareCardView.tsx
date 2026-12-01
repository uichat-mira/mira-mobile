import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme/tokens';
import {
  SHARE_CARD_MESSAGE_GAP,
  SHARE_CARD_PADDING_X,
  SHARE_CARD_TITLE_FONT_SIZE,
  SHARE_CARD_TITLE_LINE_HEIGHT,
  SHARE_CARD_USER_MAX_WIDTH,
  SHARE_CARD_USER_PADDING_X,
  SHARE_CARD_USER_PADDING_Y,
  SHARE_CARD_WIDTH,
} from './shareCardLayout';
import type { ShareCardModel, ShareCardPage } from './shareCardModel';

type AssistantMarkdownComponent =
  typeof import('../chat/AssistantMarkdown').AssistantMarkdown;

let markdownComponent: AssistantMarkdownComponent | null = null;

// The markdown pipeline pulls in the chat renderer and its native syntax/math
// dependencies. The share card is the only reason this screen needs it, so keep
// it behind a lazy runtime boundary instead of loading it from the app shell.
const loadAssistantMarkdown = (): AssistantMarkdownComponent => {
  if (!markdownComponent) {
    markdownComponent = require('../chat/AssistantMarkdown')
      .AssistantMarkdown as AssistantMarkdownComponent;
  }
  return markdownComponent;
};

const miraLogo = require('../../assets/branding/mira-logo-square.png');

/**
 * The share card is an exported artifact, not app UI: it always uses the
 * fixed brand palette from the design tokens and never follows the user's
 * runtime theme preset (DESIGN.md keeps the logo canvas fixed as well).
 * The assistant body uses the same markdown pipeline as the chat transcript
 * through AssistantMarkdown's export variant, while the user question stays an
 * ordinary right-aligned bubble.
 */
const styles = StyleSheet.create({
  card: {
    width: SHARE_CARD_WIDTH,
    backgroundColor: colors.bg.canvas,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingHorizontal: SHARE_CARD_PADDING_X,
    paddingTop: 30,
    paddingBottom: 18,
  },
  logo: { width: 50, height: 50, borderRadius: 12 },
  headerText: { flex: 1, minWidth: 0 },
  brandName: { fontSize: 20, lineHeight: 26, fontWeight: '600', color: colors.text.ink },
  brandTag: { fontSize: 16, lineHeight: 22, color: colors.text.soft },
  date: { fontSize: 16, lineHeight: 22, color: colors.text.soft },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: SHARE_CARD_PADDING_X,
    backgroundColor: 'rgba(20,20,19,0.10)',
  },
  title: {
    paddingHorizontal: SHARE_CARD_PADDING_X,
    paddingTop: 18,
    paddingBottom: 6,
    fontSize: SHARE_CARD_TITLE_FONT_SIZE,
    lineHeight: SHARE_CARD_TITLE_LINE_HEIGHT,
    fontWeight: '700',
    color: colors.text.ink,
  },
  messages: {
    paddingHorizontal: SHARE_CARD_PADDING_X,
    paddingVertical: 20,
    gap: SHARE_CARD_MESSAGE_GAP,
  },
  message: { width: '100%' },
  userRow: { alignItems: 'flex-end' },
  userBubble: {
    maxWidth: SHARE_CARD_USER_MAX_WIDTH,
    borderRadius: 16,
    borderBottomRightRadius: 6,
    paddingHorizontal: SHARE_CARD_USER_PADDING_X,
    paddingVertical: SHARE_CARD_USER_PADDING_Y,
    backgroundColor: colors.text.ink,
  },
  userText: { fontSize: 18, lineHeight: 28, color: colors.onPrimary },
  assistantBlock: { width: '100%' },
  assistantLabel: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '700',
    color: colors.primary,
    marginBottom: 6,
  },
  continuation: { fontSize: 12, lineHeight: 16, color: colors.text.soft, marginVertical: 4 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
    paddingHorizontal: SHARE_CARD_PADDING_X,
    paddingTop: 16,
    paddingBottom: 26,
  },
  footerBrand: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  footerLogo: { width: 20, height: 20, borderRadius: 5 },
  footerName: { fontSize: 14, lineHeight: 20, fontWeight: '500', color: colors.text.muted },
  footerMeta: { flexShrink: 1, textAlign: 'right', fontSize: 14, lineHeight: 20, color: colors.text.soft },
  brandBar: { height: 6, backgroundColor: colors.primary },
});

export function ShareCardView({
  model,
  page,
  onLogoLoad,
}: {
  model: ShareCardModel;
  page: ShareCardPage;
  onLogoLoad?: () => void;
}) {
  const AssistantMarkdown = loadAssistantMarkdown();
  const meta =
    page.pageCount > 1
      ? `第 ${page.part} / ${page.pageCount} 页 · 共 ${model.totalCount} 条`
      : `共 ${model.totalCount} 条消息`;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Image source={miraLogo} style={styles.logo} onLoad={onLogoLoad} />
        <View style={styles.headerText}>
          <Text style={styles.brandName}>UIChat Mira</Text>
          <Text style={styles.brandTag}>对话分享</Text>
        </View>
        <Text style={styles.date}>{model.date}</Text>
      </View>
      <View style={styles.divider} />
      <Text style={styles.title} numberOfLines={2}>
        {model.title}
      </Text>
      <View style={styles.messages}>
        {page.messages.map((message, index) => (
          <View key={`${message.id}-${index}`} style={styles.message}>
            {message.continuedFromPrevious ? (
              <Text style={styles.continuation}>接上页</Text>
            ) : null}
            {message.role === 'user' ? (
              <View style={styles.userRow}>
                <View style={styles.userBubble}>
                  <Text style={styles.userText}>{message.content}</Text>
                </View>
              </View>
            ) : (
              <View style={styles.assistantBlock}>
                <Text style={styles.assistantLabel}>Mira</Text>
                <AssistantMarkdown content={message.content} variant="export" />
              </View>
            )}
            {message.continuesNext ? (
              <Text style={styles.continuation}>续下页</Text>
            ) : null}
          </View>
        ))}
      </View>
      <View style={styles.divider} />
      <View style={styles.footer}>
        <View style={styles.footerBrand}>
          <Image source={miraLogo} style={styles.footerLogo} onLoad={onLogoLoad} />
          <Text style={styles.footerName}>UIChat Mira</Text>
        </View>
        <Text style={styles.footerMeta}>{meta}</Text>
      </View>
      <View style={styles.brandBar} />
    </View>
  );
}
