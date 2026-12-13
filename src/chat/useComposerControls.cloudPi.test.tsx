import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';

import type { ConversationRuntime } from '../runtime/conversationRuntime';
import { useComposerControls } from './useComposerControls';

const SESSION_ID = 'c-20261213T060000-a1b2c3';

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('useComposerControls cloud Pi model selection', () => {
  it('loads the server model list and persists a switch for later runs', async () => {
    const selectConversationModel = jest.fn(async () => undefined);
    const runtime = {
      kind: 'cloud-pi',
      listConversationModels: jest.fn(async () => [
        {
          id: 'vision-model',
          label: 'Vision',
          detail: 'primary · 支持图片',
          selected: true,
          supportsVision: true,
        },
        {
          id: 'text-model',
          label: 'Text',
          detail: 'primary · 仅文本',
          selected: false,
          supportsVision: false,
        },
      ]),
      selectConversationModel,
    } as unknown as ConversationRuntime;
    let controls!: ReturnType<typeof useComposerControls>;

    function Harness() {
      controls = useComposerControls(runtime, SESSION_ID);
      return null;
    }

    await act(async () => {
      ReactTestRenderer.create(<Harness />);
    });
    await flush();

    expect(controls.supportsModels).toBe(true);
    expect(controls.modelsReady).toBe(true);
    expect(runtime.listConversationModels).toHaveBeenCalledWith(SESSION_ID);
    expect(controls.models.find(option => option.selected)).toMatchObject({
      id: 'vision-model',
      supportsVision: true,
    });

    let switched = false;
    await act(async () => {
      switched = await controls.chooseModel('text-model');
    });

    expect(switched).toBe(true);
    expect(selectConversationModel).toHaveBeenCalledWith(
      SESSION_ID,
      'text-model',
    );
    expect(controls.models.find(option => option.selected)).toMatchObject({
      id: 'text-model',
      supportsVision: false,
    });
  });

  it('surfaces a rejected model switch instead of pretending it persisted', async () => {
    const runtime = {
      kind: 'cloud-pi',
      listConversationModels: jest.fn(async () => [
        {
          id: 'text-model',
          label: 'Text',
          selected: true,
          supportsVision: false,
        },
      ]),
      selectConversationModel: jest.fn(async () => {
        throw new Error('所选模型已被停用，请选择其他可用模型。');
      }),
    } as unknown as ConversationRuntime;
    let controls!: ReturnType<typeof useComposerControls>;

    function Harness() {
      controls = useComposerControls(runtime, SESSION_ID);
      return null;
    }

    await act(async () => {
      ReactTestRenderer.create(<Harness />);
    });
    await flush();

    let switched = true;
    await act(async () => {
      switched = await controls.chooseModel('retired-model');
    });

    expect(switched).toBe(false);
    expect(controls.error).toBe('所选模型已被停用，请选择其他可用模型。');
    expect(controls.models.find(option => option.selected)).toMatchObject({
      id: 'text-model',
    });
  });
});
