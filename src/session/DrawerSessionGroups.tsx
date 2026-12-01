import React, { useCallback } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { FolderOpen } from 'lucide-react-native';
import type { RoleNameMap } from '../api/roleApi';
import type { Session } from '../types';
import type { ThreadPinMap } from '../store/threadPinning';
import type { ThreadReadMap } from '../store/threadReadState';
import type { useTheme } from '../theme/ThemeContext';
import { fontSize, radius, sizing, spacing } from '../theme/tokens';
import { getSessionVisualKindLabel, SessionKindIcon } from './SessionKindIcon';
import {
  buildSessionRowAccessibilityLabel,
  projectSessionRow,
} from './sessionProjection';

interface DrawerSessionGroupsProps {
  pinnedSessions: readonly Session[];
  recentSessions: readonly Session[];
  pinnedAtByThreadId: ThreadPinMap;
  progressByThreadId: ThreadReadMap;
  roleNames: RoleNameMap;
  colors: ReturnType<typeof useTheme>['colors'];
  onOpenSession: (session: Session) => void;
}

/**
 * Drawer-only presentation. Collection ownership, pin ordering, unread
 * observation and all navigation decisions remain in CustomDrawer.
 */
export function DrawerSessionGroups({
  pinnedSessions,
  recentSessions,
  pinnedAtByThreadId,
  progressByThreadId,
  roleNames,
  colors,
  onOpenSession,
}: DrawerSessionGroupsProps) {
  const renderDrawerSession = useCallback(
    ({ item }: { item: Session }) => {
      const projection = projectSessionRow(
        item,
        pinnedAtByThreadId,
        progressByThreadId,
        roleNames,
      );
      const { belongsToWorkspace, unread, roleName } = projection;
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={buildSessionRowAccessibilityLabel(
            item,
            projection,
            getSessionVisualKindLabel(item),
          )}
          style={({ pressed }) => [
            styles.recentItem,
            pressed && { backgroundColor: colors.bg.soft },
          ]}
          onPress={() => onOpenSession(item)}
        >
          <SessionKindIcon
            session={item}
            size={18}
            strokeWidth={1.8}
            color={colors.text.muted}
          />
          <View style={styles.recentText}>
            <Text
              style={[styles.recentLabel, { color: colors.text.base }]}
              numberOfLines={1}
            >
              {item.title}
            </Text>
            {roleName ? (
              <Text
                style={[styles.recentRole, { color: colors.text.soft }]}
                numberOfLines={1}
              >
                {roleName}
              </Text>
            ) : null}
          </View>
          {unread ? (
            <View
              accessibilityElementsHidden
              style={[styles.unreadDot, { backgroundColor: colors.primary }]}
            />
          ) : null}
          {belongsToWorkspace ? (
            <FolderOpen size={16} color={colors.text.soft} strokeWidth={1.7} />
          ) : null}
        </Pressable>
      );
    },
    [colors, onOpenSession, pinnedAtByThreadId, progressByThreadId, roleNames],
  );

  const listSeparator = useCallback(
    () => (
      <View
        style={[
          styles.separator,
          { backgroundColor: colors.border.soft },
        ]}
      />
    ),
    [colors],
  );

  return (
    <>
      {pinnedSessions.length > 0 ? (
        <>
          <Text style={[styles.sectionLabel, { color: colors.text.soft }]}>置顶</Text>
          <FlatList
            data={pinnedSessions}
            keyExtractor={(item) => (item.source ?? 'remote-host') + ':' + item.id}
            scrollEnabled={false}
            renderItem={renderDrawerSession}
            ItemSeparatorComponent={listSeparator}
          />
        </>
      ) : null}
      {recentSessions.length > 0 ? (
        <>
          <Text style={[styles.sectionLabel, { color: colors.text.soft }]}>最近</Text>
          <FlatList
            data={recentSessions}
            keyExtractor={(item) => (item.source ?? 'remote-host') + ':' + item.id}
            scrollEnabled={false}
            renderItem={renderDrawerSession}
            ItemSeparatorComponent={listSeparator}
          />
        </>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  sectionLabel: {
    fontSize: 13,
    fontWeight: '600',
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 6,
  },
  recentItem: {
    minHeight: sizing.touchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  recentText: { flex: 1, minWidth: 0 },
  recentLabel: { fontSize: 15 },
  recentRole: { marginTop: 2, fontSize: fontSize.xs },
  unreadDot: {
    width: 7,
    height: 7,
    borderRadius: radius.full,
  },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: 46 },
});
