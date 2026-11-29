import React from 'react';
import { Text } from 'react-native';
import type { ReactTestRenderer } from 'react-test-renderer';
import renderer, { act } from 'react-test-renderer';
import { themePresets } from '../theme/palette';
import { PairingAuthorizationSheet } from './PairingAuthorizationSheet';

jest.mock('lucide-react-native', () => ({
  KeyRound: () => null,
  ShieldCheck: () => null,
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children?: React.ReactNode }) =>
    children ?? null,
}));

const colors = themePresets.default.light;

const renderSheet = async (overrides: Partial<React.ComponentProps<typeof PairingAuthorizationSheet>> = {}) => {
  const props: React.ComponentProps<typeof PairingAuthorizationSheet> = {
    visible: true,
    busy: false,
    title: '已识别配对请求',
    message: '提交后，请在桌面端确认此设备。',
    primaryVisible: true,
    primaryDisabled: false,
    primaryLabel: '提交配对申请',
    dismissText: '取消',
    dismissAccessibilityLabel: '取消授权',
    colors,
    onStart: jest.fn(),
    onClose: jest.fn(),
    ...overrides,
  };
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<PairingAuthorizationSheet {...props} />);
  });
  return { tree, props };
};

const findAction = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAll(node =>
    node.props.accessibilityLabel === label &&
    typeof node.props.onPress === 'function',
  )[0];

const texts = (tree: ReactTestRenderer) =>
  tree.root.findAllByType(Text).flatMap(node =>
    Array.isArray(node.props.children) ? node.props.children : [node.props.children],
  ).filter((x): x is string => typeof x === 'string');

describe('PairingAuthorizationSheet presentation', () => {
  it('shows idle title/message and delegates one submit and explicit cancel', async () => {
    const { tree, props } = await renderSheet();
    expect(texts(tree)).toContain('已识别配对请求');
    expect(texts(tree)).toContain('提交后，请在桌面端确认此设备。');
    const primary = findAction(tree, '提交配对申请');
    expect(primary).toBeDefined();
    expect(primary.props.disabled).toBe(false);
    await act(async () => primary.props.onPress());
    expect(props.onStart).toHaveBeenCalledTimes(1);

    const dismiss = findAction(tree, '取消授权');
    expect(dismiss).toBeDefined();
    await act(async () => dismiss.props.onPress());
    expect(props.onClose).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });

  it('blocks dismissal during an in-flight claim and disables its primary action', async () => {
    const { tree, props } = await renderSheet({
      busy: true,
      primaryDisabled: true,
      primaryLabel: '等待桌面确认',
    });
    expect(findAction(tree, '等待桌面确认').props.disabled).toBe(true);
    expect(findAction(tree, '关闭 Mira 授权').props.disabled).toBe(true);
    expect(findAction(tree, '取消授权')).toBeUndefined();
    expect(props.onClose).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  it('preserves retry and failure presentations without creating a second claim policy', async () => {
    const { tree, props } = await renderSheet({
      title: '配对未完成',
      message: '请检查 Tailscale 直连和 Mira Desktop 后重试。',
      primaryLabel: '重试配对',
      dismissText: '关闭',
      dismissAccessibilityLabel: '关闭授权',
    });
    expect(texts(tree)).toContain('配对未完成');
    const retry = findAction(tree, '重试配对');
    expect(retry).toBeDefined();
    await act(async () => retry.props.onPress());
    expect(props.onStart).toHaveBeenCalledTimes(1);
    expect(findAction(tree, '关闭授权')).toBeDefined();
    await act(async () => tree.unmount());
  });

  it('does not show a submit action when the parent reports it unavailable', async () => {
    const { tree } = await renderSheet({
      primaryVisible: false,
      dismissText: '关闭',
      dismissAccessibilityLabel: '关闭授权',
    });
    expect(findAction(tree, '提交配对申请')).toBeUndefined();
    expect(findAction(tree, '关闭授权')).toBeDefined();
    await act(async () => tree.unmount());
  });
});
