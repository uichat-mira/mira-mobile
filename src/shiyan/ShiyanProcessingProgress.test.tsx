import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { Pressable, Text } from 'react-native';
import type { ShiyanCaptureStageView, ShiyanCaptureTaskView } from './client/contracts';
import { ShiyanProcessingProgress } from './ShiyanProcessingProgress';
import { themePresets } from '../theme/palette';

jest.mock('lucide-react-native', () => ({
  ChevronDown: () => null,
  ChevronUp: () => null,
}));

const failure: ShiyanCaptureStageView = {
  stage: 'transcribe',
  status: 'failed',
  retryable: true,
  retryCount: 1,
  errorCode: 'TEST_FAILURE',
  errorMessage: 'Temporary failure',
  startedAt: null,
  finishedAt: null,
  updatedAt: '2026-10-05T00:00:00Z',
};

const task: ShiyanCaptureTaskView = {
  id: 'task-test',
  deviceId: 'device-test',
  userId: null,
  title: 'Test Shiyan task',
  sceneId: 'meeting',
  lifecycle: 'active',
  currentStage: 'transcribe',
  createdAt: '2026-10-05T00:00:00Z',
  updatedAt: '2026-10-05T00:00:00Z',
  stages: [failure],
};

describe('Shiyan processing stage presentation', () => {
  it('keeps collapse/expand delegated to the parent without dispatching retries', async () => {
    const onToggle = jest.fn();
    const onRetryStage = jest.fn();
    let view!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      view = ReactTestRenderer.create(
      <ShiyanProcessingProgress
        task={task}
        colors={themePresets.default.light}
        expanded={false}
        retryBusy={false}
        onToggle={onToggle}
        onRetryStage={onRetryStage}
      />,
      );
    });
    expect(view.root.findAllByType(Text).some(t => t.props.children === '处理进度')).toBe(true);
    const pressables = view.root.findAllByType(Pressable);
    expect(pressables).toHaveLength(1);
    await act(async () => pressables[0].props.onPress());
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onRetryStage).not.toHaveBeenCalled();
    await act(async () => {
      view.unmount();
    });
  });

  it('renders retry for failed retryable stages and prevents it while busy', async () => {
    const onRetryStage = jest.fn();
    let view!: ReactTestRenderer.ReactTestRenderer;
    const render = (retryBusy: boolean) => (
      <ShiyanProcessingProgress
        task={task}
        colors={themePresets.default.light}
        expanded
        retryBusy={retryBusy}
        onToggle={jest.fn()}
        onRetryStage={onRetryStage}
      />
    );
    await act(async () => {
      view = ReactTestRenderer.create(render(false)));
    expect(view.root.findAllByType(Text).some(t => t.props.children === '重试转写')).toBe(true);
    const retry = view.root.findAllByType(Pressable)[1];
    expect(retry.props.disabled).toBe(false);
    await act(async () => retry.props.onPress());
    expect(onRetryStage).toHaveBeenCalledTimes(1);
    expect(onRetryStage).toHaveBeenCalledWith(failure);
    await act(async () => {
      view.update(render(true));
    });
    expect(view.root.findAllByType(Pressable)[1].props.disabled).toBe(true);
    await act(async () => {
      view.unmount();
    });
  });

  it('does not show retry for a non-retryable failure', async () => {
    let view!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      view = ReactTestRenderer.create(
      <ShiyanProcessingProgress
        task={{ ...task, stages: [{ ...failure, retryable: false }] }}
        colors={themePresets.default.light}
        expanded
        retryBusy={false}
        onToggle={jest.fn()}
        onRetryStage={jest.fn()}
      />,
      );
    });
    expect(view.root.findAllByType(Pressable)).toHaveLength(1);
    await act(async () => {
      view.unmount();
    });
  });
});
