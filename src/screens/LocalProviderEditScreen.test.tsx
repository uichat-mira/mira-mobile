import React from 'react';
import { Text } from 'react-native';
import renderer, {
  act,
  type ReactTestInstance,
  type ReactTestRenderer,
} from 'react-test-renderer';
import { LocalProviderEditScreen } from './LocalProviderEditScreen';
import type { OpenAiStandardModelListResult } from '../provider/openAiStandardModels';

const mockNavigation = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  addListener: jest.fn(() => jest.fn()),
};
const mockRouteParams: { providerId?: string } = {};
const mockLoadConfigs = jest.fn();
const mockUpsert = jest.fn();
const mockLoadStoredKey = jest.fn();
const mockSaveStoredKey = jest.fn();
const mockClearStoredKey = jest.fn();
const mockFetchModels = jest.fn();

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: mockRouteParams.providerId ? { ...mockRouteParams } : undefined }),
}));

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children?: React.ReactNode }) =>
    children ?? null,
}));

jest.mock('lucide-react-native', () => ({
  Check: () => null,
  ChevronDown: () => null,
  ChevronLeft: () => null,
  ChevronUp: () => null,
  KeyRound: () => null,
  Save: () => null,
  Trash2: () => null,
}));

jest.mock('../provider/providerConfigStore', () => ({
  ProviderConfigStore: class {
    load() {
      return mockLoadConfigs();
    }
    upsert(config: unknown) {
      return mockUpsert(config);
    }
  },
}));

jest.mock('../security/providerCredentialStore', () => ({
  providerCredentialStore: {
    isAvailable: () => true,
    load: (...args: unknown[]) => mockLoadStoredKey(...args),
    save: (...args: unknown[]) => mockSaveStoredKey(...args),
    clear: (...args: unknown[]) => mockClearStoredKey(...args),
  },
}));

jest.mock('../runtime/runtimeRegistry', () => ({
  runtimeRegistry: {
    getLocalProviderDeletionImpact: jest.fn(),
    deleteLocalProvider: jest.fn(),
  },
}));

jest.mock('../runtime/localProviderRuntime', () => ({
  LocalProviderDeletionScopeChangedError: class extends Error {
    actualSessionCount: number;
    constructor(actualSessionCount: number) {
      super('scope changed');
      this.actualSessionCount = actualSessionCount;
    }
  },
  LocalProviderDeletionRollbackIncompleteError: class extends Error {
    originalError: unknown;
    reason: 'canonical-sessions' | 'rollback';
    constructor(
      originalError: unknown,
      reason: 'canonical-sessions' | 'rollback' = 'rollback',
    ) {
      super('rollback incomplete');
      this.originalError = originalError;
      this.reason = reason;
    }
  },
}));

jest.mock('../provider/openAiStandardModels', () => ({
  fetchOpenAiStandardModels: (...args: unknown[]) => mockFetchModels(...args),
}));

jest.mock('../theme/ThemeContext', () => ({
  useTheme: () => ({
    colors: {
      primary: '#c96442',
      onPrimary: '#fff',
      bg: { canvas: '#faf8f5', card: '#fff', soft: '#eee' },
      text: {
        ink: '#111',
        base: '#333',
        soft: '#777',
        placeholder: '#999',
      },
      border: { default: '#ddd', soft: '#eee' },
      status: { success: '#1a1', warning: '#d4a017', error: '#c00' },
    },
  }),
}));

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(resolvePromise => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const flush = async () => {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const renderScreen = async () => {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<LocalProviderEditScreen />);
  });
  await flush();
  return tree;
};

const findInput = (tree: ReactTestRenderer, placeholder: string) =>
  tree.root.find(
    node =>
      node.props.placeholder === placeholder &&
      typeof node.props.onChangeText === 'function',
  );

const findButton = (tree: ReactTestRenderer, accessibilityLabel: string) =>
  tree.root.find(
    node =>
      node.props.accessibilityLabel === accessibilityLabel &&
      typeof node.props.onPress === 'function',
  );

const changeText = async (node: ReactTestInstance, value: string) => {
  await act(async () => {
    node.props.onChangeText(value);
  });
};

const press = async (node: ReactTestInstance) => {
  await act(async () => {
    node.props.onPress();
  });
};

const renderedText = (tree: ReactTestRenderer): string =>
  tree.root
    .findAllByType(Text)
    .map(node => {
      const flatten = (value: unknown): string => {
        if (Array.isArray(value)) return value.map(flatten).join('');
        if (typeof value === 'string' || typeof value === 'number') {
          return String(value);
        }
        return '';
      };
      return flatten(node.props.children);
    })
    .join('\n');

const existingConfig = {
  id: 'provider-1',
  name: '工作服务',
  baseUrl: 'https://api.example.com/v1',
  model: 'stored-model',
  protocol: 'openai-chat-completions' as const,
};

beforeEach(() => {
  delete mockRouteParams.providerId;
  mockNavigation.navigate.mockReset();
  mockNavigation.goBack.mockReset();
  mockNavigation.addListener.mockClear();
  mockLoadConfigs.mockReset().mockResolvedValue([]);
  mockUpsert.mockReset().mockResolvedValue(undefined);
  mockLoadStoredKey.mockReset().mockResolvedValue(null);
  mockSaveStoredKey.mockReset().mockResolvedValue(undefined);
  mockClearStoredKey.mockReset().mockResolvedValue(undefined);
  mockFetchModels.mockReset();
});

test('fetches with an unsaved draft key, selects a model, and still supports manual editing', async () => {
  const tree = await renderScreen();
  await changeText(
    findInput(tree, 'https://api.example.com'),
    'https://api.example.com',
  );
  await changeText(findInput(tree, '请输入 API Key'), 'draft-key');

  mockFetchModels.mockResolvedValueOnce({
    ok: true,
    models: ['model-a', 'model-b'],
  });
  await press(findButton(tree, '获取模型列表'));
  await flush();

  expect(mockFetchModels).toHaveBeenCalledWith(
    expect.objectContaining({
      baseUrl: 'https://api.example.com',
      apiKey: 'draft-key',
    }),
  );
  expect(renderedText(tree)).toContain('已获取 2 个模型');

  await press(findButton(tree, '选择模型 model-b'));
  expect(findInput(tree, '模型 ID').props.value).toBe('model-b');
  expect(tree.root.findAllByProps({ accessibilityLabel: '选择模型 model-b' })).toHaveLength(0);

  await changeText(findInput(tree, '模型 ID'), 'manual-model');
  expect(findInput(tree, '模型 ID').props.value).toBe('manual-model');

  await press(findButton(tree, '保存模型配置'));
  await flush();

  expect(mockUpsert).toHaveBeenCalledWith(
    expect.objectContaining({
      baseUrl: 'https://api.example.com',
      model: 'manual-model',
    }),
  );
  expect(mockSaveStoredKey).toHaveBeenCalledWith(
    expect.any(String),
    'draft-key',
  );
  expect(JSON.stringify(mockUpsert.mock.calls[0][0])).not.toContain('draft-key');
  expect(mockNavigation.goBack).toHaveBeenCalled();

  await act(async () => {
    tree.unmount();
  });
});

test('uses the stored key for an existing provider and prefers a typed replacement draft', async () => {
  mockRouteParams.providerId = 'provider-1';
  mockLoadConfigs.mockResolvedValue([existingConfig]);
  mockLoadStoredKey.mockResolvedValue('stored-key');
  const tree = await renderScreen();

  expect(findInput(tree, '模型 ID').props.value).toBe('stored-model');
  expect(JSON.stringify(tree.toJSON())).not.toContain('stored-key');

  mockFetchModels.mockResolvedValueOnce({
    ok: true,
    models: ['stored-model', 'other-model'],
  });
  await press(findButton(tree, '获取模型列表'));
  await flush();

  expect(mockFetchModels).toHaveBeenLastCalledWith(
    expect.objectContaining({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'stored-key',
    }),
  );
  expect(
    findButton(tree, '选择模型 stored-model').props.accessibilityState,
  ).toMatchObject({ selected: true });

  await changeText(
    findInput(tree, '已保存；输入新 Key 可替换'),
    'replacement-key',
  );
  mockFetchModels.mockResolvedValueOnce({
    ok: true,
    models: ['replacement-model'],
  });
  await press(findButton(tree, '获取模型列表'));
  await flush();

  expect(mockFetchModels).toHaveBeenLastCalledWith(
    expect.objectContaining({ apiKey: 'replacement-key' }),
  );
  expect(renderedText(tree)).not.toContain('stored-key');

  await act(async () => {
    tree.unmount();
  });
});

test('saving an existing provider with a blank key draft keeps the stored key untouched', async () => {
  mockRouteParams.providerId = 'provider-1';
  mockLoadConfigs.mockResolvedValue([existingConfig]);
  mockLoadStoredKey.mockResolvedValue('stored-key');
  const tree = await renderScreen();

  await press(findButton(tree, '保存模型配置'));
  await flush();

  expect(mockUpsert).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'provider-1', model: 'stored-model' }),
  );
  expect(mockSaveStoredKey).not.toHaveBeenCalled();
  expect(mockNavigation.goBack).toHaveBeenCalled();

  await act(async () => {
    tree.unmount();
  });
});

test('does not request models without a usable key or a standard base URL', async () => {
  const tree = await renderScreen();
  await changeText(
    findInput(tree, 'https://api.example.com'),
    'https://api.example.com',
  );

  await press(findButton(tree, '获取模型列表'));
  expect(mockFetchModels).not.toHaveBeenCalled();
  expect(renderedText(tree)).toContain('请先填写 API Key');

  await changeText(findInput(tree, '请输入 API Key'), 'draft-key');
  await changeText(
    findInput(tree, 'https://api.example.com'),
    'https://api.example.com/custom',
  );
  await press(findButton(tree, '获取模型列表'));
  expect(mockFetchModels).not.toHaveBeenCalled();
  expect(renderedText(tree)).toContain('Base URL 不是标准 API 地址');

  await changeText(findInput(tree, 'https://api.example.com'), '');
  await press(findButton(tree, '获取模型列表'));
  expect(mockFetchModels).not.toHaveBeenCalled();
  expect(renderedText(tree)).toContain('请先填写 API 地址');

  await act(async () => {
    tree.unmount();
  });
});

test('shows actionable failure and empty states without blocking manual input', async () => {
  const tree = await renderScreen();
  await changeText(
    findInput(tree, 'https://api.example.com'),
    'https://api.example.com',
  );
  await changeText(findInput(tree, '请输入 API Key'), 'draft-key');

  mockFetchModels.mockResolvedValueOnce({
    ok: false,
    code: 'HTTP_ERROR',
    status: 401,
    message: 'denied',
  });
  await press(findButton(tree, '获取模型列表'));
  await flush();

  expect(renderedText(tree)).toContain('模型服务拒绝访问（HTTP 401）');
  expect(renderedText(tree)).toContain('仍可手动填写模型名称');
  expect(renderedText(tree)).not.toContain('draft-key');
  expect(
    tree.root.findAllByProps({ accessibilityLabel: '选择模型 model-a' }),
  ).toHaveLength(0);

  mockFetchModels.mockResolvedValueOnce({ ok: true, models: [] });
  await press(findButton(tree, '获取模型列表'));
  await flush();

  expect(renderedText(tree)).toContain('模型列表为空');
  expect(renderedText(tree)).toContain('仍可手动填写模型名称');

  await changeText(findInput(tree, '模型 ID'), 'manual-model');
  expect(findInput(tree, '模型 ID').props.value).toBe('manual-model');

  await act(async () => {
    tree.unmount();
  });
});

test('clears old lists and cancels in-flight retrieval when URL or key changes', async () => {
  const tree = await renderScreen();
  await changeText(
    findInput(tree, 'https://api.example.com'),
    'https://api.example.com',
  );
  await changeText(findInput(tree, '请输入 API Key'), 'draft-key');

  mockFetchModels.mockResolvedValueOnce({
    ok: true,
    models: ['old-model'],
  });
  await press(findButton(tree, '获取模型列表'));
  await flush();
  expect(findButton(tree, '选择模型 old-model')).toBeDefined();

  await changeText(
    findInput(tree, 'https://api.example.com'),
    'https://next.example.com',
  );
  expect(
    tree.root.findAllByProps({ accessibilityLabel: '选择模型 old-model' }),
  ).toHaveLength(0);

  const pending = deferred<OpenAiStandardModelListResult>();
  mockFetchModels.mockReturnValueOnce(pending.promise);
  await press(findButton(tree, '获取模型列表'));
  const signal = mockFetchModels.mock.calls[1][0].signal as AbortSignal;
  expect(signal.aborted).toBe(false);

  await changeText(findInput(tree, '请输入 API Key'), 'next-key');
  expect(signal.aborted).toBe(true);

  await act(async () => {
    pending.resolve({ ok: true, models: ['stale-model'] });
    await pending.promise;
  });
  await flush();

  expect(renderedText(tree)).not.toContain('stale-model');
  expect(
    tree.root.findAllByProps({ accessibilityLabel: '选择模型 stale-model' }),
  ).toHaveLength(0);

  await act(async () => {
    tree.unmount();
  });
});

test('prevents duplicate in-flight requests and ignores results after unmount', async () => {
  const tree = await renderScreen();
  await changeText(
    findInput(tree, 'https://api.example.com'),
    'https://api.example.com',
  );
  await changeText(findInput(tree, '请输入 API Key'), 'draft-key');

  const pending = deferred<OpenAiStandardModelListResult>();
  mockFetchModels.mockReturnValueOnce(pending.promise);
  const fetchButton = findButton(tree, '获取模型列表');
  await act(async () => {
    fetchButton.props.onPress();
    fetchButton.props.onPress();
  });
  expect(mockFetchModels).toHaveBeenCalledTimes(1);
  const signal = mockFetchModels.mock.calls[0][0].signal as AbortSignal;

  await act(async () => {
    tree.unmount();
  });
  expect(signal.aborted).toBe(true);

  await act(async () => {
    pending.resolve({ ok: true, models: ['late-model'] });
    await pending.promise;
  });
  await flush();
});
