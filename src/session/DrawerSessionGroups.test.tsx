import React from 'react';
import renderer, { act } from 'react-test-renderer';
import type { ReactTestRenderer } from 'react-test-renderer';
import type { Session } from '../types';
import { themePresets } from '../theme/palette';
import { DrawerSessionGroups } from './DrawerSessionGroups';

jest.mock('lucide-react-native', () => ({ FolderOpen: () => null }));
jest.mock('./SessionKindIcon', () => ({
  SessionKindIcon: () => null,
  getSessionVisualKindLabel: () => '普通对话',
}));
// Keep the real unread selector's rules; isolate only the unrelated Zustand store.
jest.mock('../store/threadReadStore', () => ({
  selectThreadUnread: (readMap: Record<string, unknown>, threadId: string) =>
    jest.requireActual('../store/threadReadState').isThreadUnread(readMap[threadId]),
}));

const pinned: Session = {
  id: 'pinned-1',
  title: '置顶任务',
  updatedAt: new Date('2026-10-01T12:00:00Z'),
  source: 'remote-host',
  workspaceId: 'workspace-1',
  roleId: 'role-one',
};
const recent: Session = {
  id: 'recent-1',
  title: '最近任务',
  updatedAt: new Date('2026-10-02T12:00:00Z'),
  source: 'remote-host',
};
const pins = { 'pinned-1': '2026-10-03T12:00:00Z' };
const unread = {
  'pinned-1': {
    observedMessageCount: 2,
    latestContentMessageId: 'msg-2',
    latestContentAt: '2026-10-03T12:00:00Z',
  },
};

const renderGroups = (
  onOpenSession = jest.fn(),
  progressByThreadId: typeof unread | {} = unread,
) => (
  <DrawerSessionGroups
    pinnedSessions={[pinned]}
    recentSessions={[recent]}
    pinnedAtByThreadId={pins}
    progressByThreadId={progressByThreadId}
    roleNames={{ 'role-one': '产品经理' }}
    colors={themePresets.default.light}
    onOpenSession={onOpenSession}
  />
);

describe('DrawerSessionGroups presentation', () => {
  it('renders pinned before recent, retains Host role/workspace and device-local unread semantics', async () => {
    const onOpenSession = jest.fn();
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(renderGroups(onOpenSession));
    });
    const textNodes = tree.root.findAll(node => String(node.type) === 'Text');
    const text = textNodes.flatMap(node => node.children.filter(child => typeof child === 'string'));
    expect(text.indexOf('置顶')).toBeLessThan(text.indexOf('最近'));
    expect(text).toContain('置顶任务');
    expect(text).toContain('最近任务');
    expect(text).toContain('产品经理');

    const pinnedRow = tree.root.findAll(node =>
      typeof node.props.onPress === 'function' &&
      typeof node.props.accessibilityLabel === 'string' &&
      node.props.accessibilityLabel.includes('置顶任务'),
    )[0];
    expect(pinnedRow).toBeDefined();
    expect(pinnedRow.props.accessibilityLabel).toContain('角色产品经理');
    expect(pinnedRow.props.accessibilityLabel).toContain('项目会话');
    expect(pinnedRow.props.accessibilityLabel).toContain('已在本机置顶');
    expect(pinnedRow.props.accessibilityLabel).toContain('未读');
    await act(async () => {
      pinnedRow.props.onPress();
    });
    expect(onOpenSession).toHaveBeenCalledTimes(1);
    expect(onOpenSession).toHaveBeenCalledWith(pinned);
    await act(async () => tree.unmount());
  });

  it('refreshes read status from provided projections without remounting or mutating input', async () => {
    const onOpenSession = jest.fn();
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(renderGroups(onOpenSession, {}));
    });
    const labels = () => tree.root.findAll(node =>
      typeof node.props.accessibilityLabel === 'string' &&
      node.props.accessibilityLabel.includes('置顶任务'),
    ).map(node => node.props.accessibilityLabel as string);
    expect(labels()[0]).not.toContain('未读');
    await act(async () => {
      tree.update(renderGroups(onOpenSession, unread));
    });
    expect(labels()[0]).toContain('未读');
    expect(onOpenSession).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });
});
