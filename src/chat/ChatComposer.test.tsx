import React, { useState } from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import {
  DeviceEventEmitter,
  Platform,
  StyleSheet,
  TextInput,
} from 'react-native';
import { launchImageLibrary } from 'react-native-image-picker';
import { themePresets } from '../theme/palette';
import Slider from '@react-native-community/slider';
import { ChatComposer } from './ChatComposer';
import type { ChatAttachment } from './chatAttachment';
import { useComposerControls } from './useComposerControls';
import { LocalProviderRuntime } from '../runtime/localProviderRuntime';
import { LocalSessionRepository } from '../local/localSessionRepository';
import { ProviderConfigStore } from '../provider/providerConfigStore';
import { MemoryProviderCredentialStore } from '../security/providerCredentialStore';
import { MemoryLocalKeyValueStore } from '../storage/localKeyValueStore';
import { OpenAiStandardClient } from '../provider/openAiStandardClient';
import { FakeXhr, sse } from '../provider/openAiStandardClientTestSupport';

jest.mock('lucide-react-native', () => ({
  ArrowUp: () => null,
  Camera: () => null,
  Check: () => null,
  File: () => null,
  Gauge: () => null,
  Image: () => null,
  Layers: () => null,
  Plus: () => null,
  Square: () => null,
  X: () => null,
}));
jest.mock('@react-native-community/slider', () => 'MockSlider');
// The native pickers are not available under Jest. Selection behaviour is
// covered in chatAttachmentPicker.test.ts against these module boundaries.
jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(async () => ({ didCancel: true })),
  launchCamera: jest.fn(async () => ({ didCancel: true })),
}));
jest.mock('@react-native-documents/picker', () => ({
  pick: jest.fn(),
  types: {},
  errorCodes: { OPERATION_CANCELED: 'OPERATION_CANCELED' },
  isErrorWithCode: (error: unknown) =>
    Boolean(error && typeof error === 'object' && 'code' in error),
}));
jest.mock('react-native-blob-util', () => ({
  __esModule: true,
  default: { fs: { readFile: jest.fn() } },
}));
jest.mock('react-native-permissions', () => ({
  check: jest.fn(async () => 'granted'),
  request: jest.fn(async () => 'granted'),
  RESULTS: {
    UNAVAILABLE: 'unavailable',
    DENIED: 'denied',
    BLOCKED: 'blocked',
    GRANTED: 'granted',
    LIMITED: 'limited',
  },
  PERMISSIONS: {
    IOS: { CAMERA: 'ios.permission.CAMERA' },
    ANDROID: { CAMERA: 'android.permission.CAMERA' },
  },
}));
let mockDarkTheme = false;
jest.mock('../theme/ThemeContext', () => ({
  useTheme: () => ({
    colors:
      require('../theme/palette').themePresets.default[
        mockDarkTheme ? 'dark' : 'light'
      ],
  }),
}));

const button = (tree: ReactTestRenderer.ReactTestRenderer, label: string) =>
  tree.root.findAll(
    node =>
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0]!;
const press = async (
  tree: ReactTestRenderer.ReactTestRenderer,
  label: string,
) => {
  const target = button(tree, label);
  expect(target).toBeDefined();
  expect(target.props.disabled).not.toBe(true);
  await act(async () => {
    target.props.onPress();
  });
};
const focus = async (tree: ReactTestRenderer.ReactTestRenderer) => {
  await act(async () => {
    tree.root.findByType(TextInput).props.onFocus();
  });
};
const createRuntime = async () => {
  const store = new MemoryLocalKeyValueStore();
  const configStore = new ProviderConfigStore(store);
  await configStore.save([
    {
      id: 'a',
      name: 'Provider A',
      model: 'model-a',
      baseUrl: 'https://a.example.com/v1',
      protocol: 'openai-chat-completions',
    },
    {
      id: 'b',
      name: 'Provider B',
      model: 'model-b',
      baseUrl: 'https://b.example.com/v1',
      protocol: 'openai-chat-completions',
    },
  ]);
  const credentialStore = new MemoryProviderCredentialStore();
  await credentialStore.save('a', 'fixture-a');
  await credentialStore.save('b', 'fixture-b');
  const repository = new LocalSessionRepository(store);
  const requests: FakeXhr[] = [];
  const runtime = new LocalProviderRuntime({
    configStore,
    credentialStore,
    sessionRepository: repository,
    loadGlobalAgentStrength: async () => 'light',
    toolGateway: {
      listTools: async () => [],
      callTool: async () => ({ content: 'ok' }),
    },
    clientFactory: (config, apiKey) =>
      new OpenAiStandardClient({
        baseUrl: config.baseUrl,
        protocol: config.protocol,
        apiKey,
        xhrFactory: () => {
          const xhr = new FakeXhr(
            sse(
              { choices: [{ delta: { content: 'done' } }] },
              { choices: [{ delta: {}, finish_reason: 'stop' }] },
              '[DONE]',
            ),
          );
          requests.push(xhr);
          return xhr as unknown as XMLHttpRequest;
        },
      }),
  });
  const session = await runtime.createSession('Test', 'a');
  return { runtime, repository, session, requests };
};

describe('MOB-104 ChatComposer', () => {
  it('uses one input across focus, preserves draft and exposes the three attachment entries', async () => {
    const send = jest.fn();
    const stop = jest.fn();
    function Harness({ running = false }: { running?: boolean }) {
      const [value, setValue] = useState('draft');
      return (
        <ChatComposer
          value={value}
          onChangeText={setValue}
          placeholder="给 Mira 发消息"
          editable={!running}
          running={running}
          onSend={send}
          onStop={stop}
          followsGlobal
          strengthReady={false}
          modelsReady={false}
          busy={false}
          error={null}
          onRefresh={jest.fn()}
          onStrength={jest.fn()}
          onModel={jest.fn()}
        />
      );
    }
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(<Harness />);
    });
    expect(
      tree.root.findAllByProps({ testID: 'composer-compact' }).length,
    ).toBeGreaterThan(0);
    await focus(tree);
    expect(
      tree.root.findAllByProps({ testID: 'composer-expanded' }).length,
    ).toBeGreaterThan(0);
    await act(async () => {
      tree.root
        .findByType(TextInput)
        .props.onChangeText('long draft\nsecond line');
    });
    await press(tree, '添加附件');
    const menu = tree.root.findAllByProps({
      testID: 'composer-popup-attachments',
    })[0];
    expect([
      ...new Set(
        menu
          .findAll(
            node =>
              node.props.accessibilityRole === 'button' &&
              typeof node.props.onPress === 'function',
          )
          .map(node => node.props.accessibilityLabel),
      ),
    ]).toEqual(['图片', '拍照', '文件']);
    await press(tree, '关闭输入框菜单');
    expect(
      tree.root.findAllByProps({ testID: 'composer-popup-attachments' }),
    ).toHaveLength(0);
    await press(tree, '添加附件');
    await press(tree, '图片');
    expect(
      tree.root.findAllByProps({ testID: 'composer-popup-attachments' }),
    ).toHaveLength(0);
    await act(async () => {
      tree.root.findByType(TextInput).props.onBlur();
    });
    expect(tree.root.findByType(TextInput).props.value).toBe(
      'long draft\nsecond line',
    );
    expect(button(tree, '选择模型：未选择')).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    const sendTarget = button(tree, '发送消息');
    expect(StyleSheet.flatten(sendTarget.props.style)).toMatchObject({
      width: 44,
      height: 44,
    });
    expect(
      StyleSheet.flatten(
        tree.root.findAllByProps({ testID: 'composer-send-face' })[0].props
          .style,
      ),
    ).toMatchObject({ width: 32, height: 32 });
    await press(tree, '发送消息');
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => {
      tree.update(<Harness running />);
    });
    await press(tree, '停止生成');
    expect(stop).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });

  it('uses the dark theme, exposes empty model state and prevents sending while settings are busy', async () => {
    const send = jest.fn();
    const model = jest.fn();
    const render = (busy: boolean) => (
      <ChatComposer
        value="draft"
        onChangeText={jest.fn()}
        placeholder="给 Mira 发消息"
        editable
        running={false}
        onSend={send}
        onStop={jest.fn()}
        strength="standard"
        followsGlobal
        strengthReady
        models={[]}
        modelsReady
        busy={busy}
        error={null}
        onRefresh={jest.fn()}
        onStrength={jest.fn()}
        onModel={model}
      />
    );
    mockDarkTheme = true;
    let tree!: ReactTestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        tree = ReactTestRenderer.create(render(false));
      });
      const shell = tree.root.findAllByProps({ testID: 'composer-compact' })[0];
      expect(StyleSheet.flatten(shell.props.style).backgroundColor).toBe(
        themePresets.default.dark.bg.input,
      );
      await press(tree, '选择模型：未选择');
      expect(
        tree.root.findAllByProps({ testID: 'composer-expanded' }).length,
      ).toBeGreaterThan(0);
      expect(
        tree.root.findAll(node => node.props.children === '暂无可用模型')
          .length,
      ).toBeGreaterThan(0);
      await press(tree, '关闭输入框菜单');
      expect(
        tree.root.findAllByProps({ testID: 'composer-compact' }).length,
      ).toBeGreaterThan(0);
      await act(async () => tree.update(render(true)));
      expect(button(tree, '发送消息').props.disabled).toBe(true);
      expect(button(tree, '选择模型：未选择').props.disabled).toBe(true);
      expect(model).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    } finally {
      mockDarkTheme = false;
      if (tree) await act(async () => tree.unmount());
    }
  });

  it('persists slider and model changes independently through the actual runtime and sends with the chosen model', async () => {
    const { runtime, repository, session, requests } = await createRuntime();
    const sent: Promise<void>[] = [];
    function Harness() {
      const controls = useComposerControls(runtime, session.id);
      const [value, setValue] = useState('preserved draft');
      return (
        <ChatComposer
          value={value}
          onChangeText={setValue}
          placeholder="给 Mira 发消息"
          editable
          running={false}
          onSend={() => {
            sent.push(
              (async () => {
                const stream = await runtime.sendMessage(session.id, value);
                const events = [];
                for await (const event of stream) events.push(event);
                expect(events).toContainEqual({
                  type: 'finish',
                  reason: 'stop',
                });
              })(),
            );
          }}
          onStop={jest.fn()}
          strength={controls.strength}
          followsGlobal={controls.override === null}
          strengthReady={controls.strengthReady}
          models={controls.models}
          modelsReady={controls.modelsReady}
          busy={controls.loading || controls.saving}
          error={controls.error}
          onRefresh={() => {
            void controls.refresh();
          }}
          onStrength={next => {
            void controls.chooseStrength(next);
          }}
          onModel={id => {
            void controls.chooseModel(id);
          }}
        />
      );
    }
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(<Harness />);
    });
    await focus(tree);
    await press(tree, '执行强度：轻量');
    // The IME can hide without the input losing focus. Keyboard visibility is
    // not a native blur signal, so the open popup and expanded anchor stay put.
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidHide', {
        endCoordinates: { screenX: 0, screenY: 800, width: 360, height: 0 },
        duration: 0,
        easing: 'keyboard',
      });
    });
    expect(
      tree.root.findAllByProps({ testID: 'composer-popup-strength' }).length,
    ).toBeGreaterThan(0);
    expect(
      tree.root.findAllByProps({ testID: 'composer-expanded' }).length,
    ).toBeGreaterThan(0);
    const slider = tree.root.findByType(Slider);
    expect(slider.props.maximumValue).toBe(4);
    await act(async () => {
      slider.props.onSlidingComplete(4);
    });
    await expect(repository.getAgentStrengthOverride(session.id)).resolves.toBe(
      'deep',
    );
    await press(tree, '关闭输入框菜单');
    await press(tree, '选择模型：model-a');
    await press(tree, 'model-b，Provider B');
    await expect(repository.getProviderId(session.id)).resolves.toBe('b');
    await expect(repository.getAgentStrengthOverride(session.id)).resolves.toBe(
      'deep',
    );
    expect(tree.root.findByType(TextInput).props.value).toBe('preserved draft');
    await press(tree, '关闭输入框菜单');
    expect(
      tree.root.findAllByProps({ testID: 'composer-expanded' }).length,
    ).toBeGreaterThan(0);
    await press(tree, '执行强度：深度');
    await press(tree, '跟随全局');
    await expect(
      repository.getAgentStrengthOverride(session.id),
    ).resolves.toBeNull();
    await expect(runtime.getEffectiveAgentStrength(session.id)).resolves.toBe(
      'light',
    );
    await press(tree, '关闭输入框菜单');
    await press(tree, '发送消息');
    await Promise.all(sent);
    expect(requests[0].requestUrl).toBe(
      'https://b.example.com/v1/chat/completions',
    );
    expect(JSON.parse(requests[0].requestBody ?? '{}')).toMatchObject({
      model: 'model-b',
    });
    expect(requests[0].headers.Authorization).toBe('Bearer fixture-b');
    await act(async () => tree.unmount());
  });

  it('keeps the focused draft and expanded anchor across all three menus and IME hide', async () => {
    const strength = jest.fn();
    const model = jest.fn();
    function Harness() {
      const [value, setValue] = useState('draft\nsecond line');
      return (
        <ChatComposer
          value={value}
          onChangeText={setValue}
          placeholder="给 Mira 发消息"
          editable
          running={false}
          onSend={jest.fn()}
          onStop={jest.fn()}
          strength="standard"
          followsGlobal
          strengthReady
          models={[
            {
              providerId: 'a',
              providerName: 'Provider A',
              providerHost: 'a.example.com',
              model: 'model-a',
              selected: true,
            },
            {
              providerId: 'b',
              providerName: 'Provider B',
              providerHost: 'b.example.com',
              model: 'model-b',
              selected: false,
            },
          ]}
          modelsReady
          busy={false}
          error={null}
          onRefresh={jest.fn()}
          onStrength={strength}
          onModel={model}
        />
      );
    }
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(<Harness />);
    });
    const hideKeyboard = async () => {
      await act(async () => {
        DeviceEventEmitter.emit('keyboardDidHide', {
          endCoordinates: { screenX: 0, screenY: 800, width: 360, height: 0 },
          duration: 0,
          easing: 'keyboard',
        });
      });
    };
    const expectExpanded = () => {
      expect(
        tree.root.findAllByProps({ testID: 'composer-expanded' }).length,
      ).toBeGreaterThan(0);
      expect(
        tree.root.findAllByProps({ testID: 'composer-compact' }),
      ).toHaveLength(0);
      expect(tree.root.findByType(TextInput).props.value).toBe(
        'draft\nsecond line',
      );
    };

    await focus(tree);
    expectExpanded();

    await press(tree, '添加附件');
    expect(
      tree.root.findByProps({ testID: 'composer-container' }).props
        .importantForAccessibility,
    ).not.toBe('no-hide-descendants');
    expect(
      tree.root.findByProps({ testID: 'composer-actions' }).props
        .importantForAccessibility,
    ).toBe('no-hide-descendants');
    expect(
      tree.root.findByProps({ testID: 'composer-plus' }).props
        .importantForAccessibility,
    ).toBe('no-hide-descendants');
    expect(
      tree.root.findByProps({ testID: 'composer-overlay' }).props
        .accessibilityViewIsModal,
    ).toBe(Platform.OS === 'ios' ? true : undefined);
    await hideKeyboard();
    expect(
      tree.root.findAllByProps({ testID: 'composer-popup-attachments' }).length,
    ).toBeGreaterThan(0);
    expectExpanded();
    await press(tree, '图片');
    expect(
      tree.root.findAllByProps({ testID: 'composer-popup-attachments' }),
    ).toHaveLength(0);
    expectExpanded();

    await press(tree, '执行强度：标准');
    await hideKeyboard();
    expect(
      tree.root.findAllByProps({ testID: 'composer-popup-strength' }).length,
    ).toBeGreaterThan(0);
    expectExpanded();
    await act(async () => {
      tree.root.findByType(Slider).props.onSlidingComplete(1);
    });
    expect(strength).toHaveBeenLastCalledWith('light');
    await press(tree, '关闭输入框菜单');
    expectExpanded();

    await press(tree, '选择模型：model-a');
    await hideKeyboard();
    expect(
      tree.root.findAllByProps({ testID: 'composer-popup-models' }).length,
    ).toBeGreaterThan(0);
    expectExpanded();
    await press(tree, 'model-b，Provider B · b.example.com');
    expect(model).toHaveBeenLastCalledWith('b');
    await press(tree, '关闭输入框菜单');
    expectExpanded();

    // A real focus loss while a menu is open must not dismiss the menu or move
    // its anchor. Closing the menu then returns to the compact composer.
    await press(tree, '添加附件');
    await act(async () => {
      tree.root.findByType(TextInput).props.onBlur();
    });
    expect(
      tree.root.findAllByProps({ testID: 'composer-popup-attachments' }).length,
    ).toBeGreaterThan(0);
    expect(
      tree.root.findAllByProps({ testID: 'composer-expanded' }).length,
    ).toBeGreaterThan(0);
    await press(tree, '关闭输入框菜单');
    expect(
      tree.root.findAllByProps({ testID: 'composer-compact' }).length,
    ).toBeGreaterThan(0);
    expect(tree.root.findByType(TextInput).props.value).toBe(
      'draft\nsecond line',
    );

    await focus(tree);
    expectExpanded();
    // Android can hide the IME on Back without emitting TextInput onBlur.
    // Outside a menu this must still return to the compact composer.
    await hideKeyboard();
    expect(
      tree.root.findAllByProps({ testID: 'composer-compact' }).length,
    ).toBeGreaterThan(0);
    await act(async () => tree.unmount());
  });

  it('adds, renders and removes attachments and allows an attachment-only send', async () => {
    const send = jest.fn();
    const addAttachment = jest.fn();
    const removeAttachment = jest.fn();
    const image: ChatAttachment = {
      id: 'a1',
      kind: 'image',
      name: 'photo.jpg',
      mimeType: 'image/jpeg',
      size: 2048,
      dataUrl: 'data:image/jpeg;base64,AAAA',
    };
    function Harness({
      attachments,
    }: {
      attachments?: readonly ChatAttachment[];
    }) {
      const [value, setValue] = useState('');
      return (
        <ChatComposer
          value={value}
          onChangeText={setValue}
          placeholder="给 Mira 发消息"
          editable
          running={false}
          onSend={send}
          onStop={jest.fn()}
          followsGlobal
          strengthReady={false}
          modelsReady={false}
          busy={false}
          error={null}
          onRefresh={jest.fn()}
          onStrength={jest.fn()}
          onModel={jest.fn()}
          attachments={attachments}
          onAddAttachment={addAttachment}
          onRemoveAttachment={removeAttachment}
        />
      );
    }
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(<Harness />);
    });
    // An empty composer with no attachments cannot send.
    expect(button(tree, '发送消息').props.disabled).toBe(true);

    await press(tree, '添加附件');
    // A cancelled system picker must not surface an error.
    await press(tree, '图片');
    expect(addAttachment).not.toHaveBeenCalled();
    expect(
      tree.root.findAll(node => node.props.accessibilityRole === 'alert'),
    ).toHaveLength(0);

    await act(async () => {
      tree.update(<Harness attachments={[image]} />);
    });
    expect(button(tree, '移除附件 photo.jpg')).toBeDefined();
    expect(
      tree.root.findAll(
        node => node.props.children === 'photo.jpg',
      ).length,
    ).toBeGreaterThan(0);
    expect(button(tree, '发送消息').props.disabled).toBe(false);
    await press(tree, '移除附件 photo.jpg');
    expect(removeAttachment).toHaveBeenCalledWith('a1');
    await act(async () => tree.unmount());
  });

  it('surfaces the per-message attachment limit instead of silently dropping a pick', async () => {
    const addAttachment = jest.fn();
    const existing: ChatAttachment[] = Array.from({ length: 5 }, (_, index) => ({
      id: `existing-${index}`,
      kind: 'image',
      name: `existing-${index}.png`,
      mimeType: 'image/png',
      size: 4,
      dataUrl: 'data:image/png;base64,AAAA',
    }));
    (launchImageLibrary as jest.MockedFunction<typeof launchImageLibrary>)
      .mockResolvedValueOnce({
        assets: [{
          base64: 'AAAA',
          fileName: 'sixth.png',
          type: 'image/png',
          fileSize: 4,
        }],
      });

    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <ChatComposer
          value=""
          onChangeText={jest.fn()}
          placeholder="给 Mira 发消息"
          editable
          running={false}
          onSend={jest.fn()}
          onStop={jest.fn()}
          followsGlobal
          strengthReady={false}
          modelsReady={false}
          busy={false}
          error={null}
          onRefresh={jest.fn()}
          onStrength={jest.fn()}
          onModel={jest.fn()}
          attachments={existing}
          onAddAttachment={addAttachment}
        />,
      );
    });

    await press(tree, '添加附件');
    await press(tree, '图片');

    expect(addAttachment).not.toHaveBeenCalled();
    expect(
      tree.root.findAll(node =>
        node.props.accessibilityRole === 'alert' &&
        node.props.children === '每条消息最多 5 个附件',
      ).length,
    ).toBeGreaterThan(0);
    await act(async () => tree.unmount());
  });


  it('disables image entries for a text-only model and exposes upload progress with retry', async () => {
    const retry = jest.fn();
    const attachment: ChatAttachment = {
      id: 'uploading-1',
      kind: 'image',
      name: 'photo.png',
      mimeType: 'image/png',
      size: 4,
      dataUrl: 'data:image/png;base64,AAAA',
    };
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <ChatComposer
          value=""
          onChangeText={jest.fn()}
          placeholder="给 Mira 发消息"
          editable
          running={false}
          onSend={jest.fn()}
          onStop={jest.fn()}
          followsGlobal
          strengthReady={false}
          modelsReady={false}
          busy={false}
          error={null}
          onRefresh={jest.fn()}
          onStrength={jest.fn()}
          onModel={jest.fn()}
          attachments={[attachment]}
          attachmentUploads={[
            {
              attachmentId: attachment.id,
              status: 'failed',
              progress: 0,
              error: '上传失败，请检查网络后重试',
            },
          ]}
          onRetryAttachment={retry}
          imageAttachmentEnabled={false}
          imageAttachmentDisabledReason="当前模型不支持图片，请切换到支持视觉的模型"
          fileAttachmentEnabled
        />,
      );
    });

    expect(button(tree, '发送消息').props.disabled).toBe(true);
    expect(
      tree.root.findAll(
        node => node.props.children === '上传失败，请检查网络后重试',
      ).length,
    ).toBeGreaterThan(0);
    await press(tree, '重试上传附件 photo.png');
    expect(retry).toHaveBeenCalledWith(attachment.id);

    await press(tree, '添加附件');
    expect(button(tree, '图片').props.disabled).toBe(true);
    expect(button(tree, '拍照').props.disabled).toBe(true);
    expect(button(tree, '文件').props.disabled).not.toBe(true);
    expect(button(tree, '图片').props.accessibilityHint).toBe(
      '当前模型不支持图片，请切换到支持视觉的模型',
    );
    await act(async () => tree.unmount());
  });

  it('shows numeric upload progress and blocks sending until it completes', async () => {
    const attachment: ChatAttachment = {
      id: 'uploading-2',
      kind: 'file',
      name: 'notes.txt',
      mimeType: 'text/plain',
      size: 5,
      text: 'hello',
    };
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <ChatComposer
          value="总结"
          onChangeText={jest.fn()}
          placeholder="给 Mira 发消息"
          editable
          running={false}
          onSend={jest.fn()}
          onStop={jest.fn()}
          followsGlobal
          strengthReady={false}
          modelsReady={false}
          busy={false}
          error={null}
          onRefresh={jest.fn()}
          onStrength={jest.fn()}
          onModel={jest.fn()}
          attachments={[attachment]}
          attachmentUploads={[
            {
              attachmentId: attachment.id,
              status: 'uploading',
              progress: 0.42,
            },
          ]}
        />,
      );
    });

    expect(button(tree, '发送消息').props.disabled).toBe(true);
    expect(
      tree.root.findAll(node => node.props.children === '上传中 42%').length,
    ).toBeGreaterThan(0);
    await act(async () => tree.unmount());
  });

  it('disables the file entry when the runtime cannot carry text files', async () => {
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = ReactTestRenderer.create(
        <ChatComposer
          value=""
          onChangeText={jest.fn()}
          placeholder="给 Mira 发消息"
          editable
          running={false}
          onSend={jest.fn()}
          onStop={jest.fn()}
          followsGlobal
          strengthReady={false}
          modelsReady={false}
          busy={false}
          error={null}
          onRefresh={jest.fn()}
          onStrength={jest.fn()}
          onModel={jest.fn()}
          fileAttachmentEnabled={false}
        />,
      );
    });
    await press(tree, '添加附件');
    expect(button(tree, '文件').props.disabled).toBe(true);
    expect(button(tree, '图片').props.disabled).not.toBe(true);
    await act(async () => tree.unmount());
  });
});
