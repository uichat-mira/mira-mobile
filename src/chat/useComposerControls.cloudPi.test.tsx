import React from 'react';
import ReactTestRenderer, { act, type ReactTestRenderer as Renderer } from 'react-test-renderer';

import type { ConversationRuntime } from '../runtime/conversationRuntime';
import { useComposerControls } from './useComposerControls';

const SESSION_ID = 'c-20261213T060000-a1b2c3';
const withModels = {
  models: true, memory: false, attachments: false, maxImages: 0, maxFileBytes: 0,
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('useComposerControls cloud Pi model selection', () => {
  it('never requests optional controls on a chat-only runtime, including repeated focus refreshes', async () => {
    const runtime = {
      kind: 'cloud-pi',
      mobileAdapter: { ...withModels, models: false },
      listConversationModels: jest.fn(),
      selectConversationModel: jest.fn(),
      uploadAttachment: jest.fn(),
      listLocalProviderModels: jest.fn(),
    } as unknown as ConversationRuntime;
    let controls!: ReturnType<typeof useComposerControls>;
    function Harness() {
      controls = useComposerControls(runtime, SESSION_ID);
      return null;
    }
    let tree!: Renderer;
    await act(async () => { tree = ReactTestRenderer.create(<Harness />); });
    await act(async () => {
      await controls.refresh();
      await controls.refresh();
      expect(await controls.chooseModel('not-available')).toBe(false);
    });
    expect(controls.supportsModels).toBe(false);
    expect(controls.modelsReady).toBe(false);
    expect(controls.supportsStrength).toBe(false);
    expect(runtime.listConversationModels).not.toHaveBeenCalled();
    expect(runtime.listLocalProviderModels).not.toHaveBeenCalled();
    expect(runtime.selectConversationModel).not.toHaveBeenCalled();
    expect(runtime.uploadAttachment).not.toHaveBeenCalled();
    await act(async () => { tree.unmount(); });
  });

  it('drops an old model mutation after the user opens a different thread', async () => {
    let finish!: () => void;
    const changing = new Promise<void>(resolve => { finish = resolve; });
    const runtime = {
      kind: 'cloud-pi',
      mobileAdapter: withModels,
      listConversationModels: jest.fn(async () => []),
      selectConversationModel: jest.fn(() => changing),
    } as unknown as ConversationRuntime;
    let controls!: ReturnType<typeof useComposerControls>;
    function Harness({ id }: { id: string }) {
      controls = useComposerControls(runtime, id);
      return null;
    }
    let tree!: Renderer;
    await act(async () => { tree = ReactTestRenderer.create(<Harness id={SESSION_ID} />); });
    let selection!: Promise<boolean>;
    await act(async () => { selection = controls.chooseModel('model-a'); });
    await act(async () => { tree.update(<Harness id="thread-b" />); });
    await act(async () => {
      finish();
      expect(await selection).toBe(false);
    });
    expect(controls.saving).toBe(false);
    expect(controls.models).toEqual([]);
    await act(async () => { tree.unmount(); });
  });

  it('loads the server model list and persists a switch for later runs', async () => {
    const selectConversationModel = jest.fn(async () => undefined);
    const runtime = {
      kind: 'cloud-pi',
      mobileAdapter: withModels,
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
      mobileAdapter: withModels,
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
