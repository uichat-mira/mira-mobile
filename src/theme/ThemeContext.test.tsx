import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Text } from 'react-native';
import { ThemeProvider, useTheme } from './ThemeContext';
import {
  DEFAULT_DEVICE_THEME_SETTINGS,
  loadDeviceThemeSettings,
  saveThemeMode,
  type DeviceThemeSettings,
} from './deviceThemeSettings';

jest.mock('./deviceThemeSettings', () => ({
  ...jest.requireActual('./deviceThemeSettings'),
  loadDeviceThemeSettings: jest.fn(),
  saveThemeMode: jest.fn(async () => undefined),
}));

const pendingTheme = () => {
  let resolve!: (settings: DeviceThemeSettings) => void;
  const promise = new Promise<DeviceThemeSettings>(done => { resolve = done; });
  jest.mocked(loadDeviceThemeSettings).mockReturnValue(promise);
  return resolve;
};

describe('startup theme hydration', () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  let context: ReturnType<typeof useTheme> | undefined;
  const Probe = () => {
    context = useTheme();
    return <Text testID="theme">{context.mode}</Text>;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    context = undefined;
  });

  afterEach(async () => {
    await ReactTestRenderer.act(async () => { renderer?.unmount(); });
    renderer = undefined;
  });

  const mount = async () => {
    await ReactTestRenderer.act(async () => {
      renderer = ReactTestRenderer.create(
        <ThemeProvider><Probe /></ThemeProvider>,
      );
    });
  };

  it('renders the safe default while local settings are still loading', async () => {
    const resolve = pendingTheme();
    await mount();
    expect(renderer?.root.findByProps({ testID: 'theme' })).toBeDefined();
    expect(context?.mode).toBe(DEFAULT_DEVICE_THEME_SETTINGS.mode);
    await ReactTestRenderer.act(async () => {
      resolve({ ...DEFAULT_DEVICE_THEME_SETTINGS, mode: 'dark' });
    });
    expect(context?.mode).toBe('dark');
  });

  it('does not overwrite a user change with a late startup read', async () => {
    const resolve = pendingTheme();
    await mount();
    await ReactTestRenderer.act(async () => { context?.setMode('light'); });
    await ReactTestRenderer.act(async () => {
      resolve({ ...DEFAULT_DEVICE_THEME_SETTINGS, mode: 'dark' });
    });
    expect(context?.mode).toBe('light');
    expect(saveThemeMode).toHaveBeenCalledWith('light');
  });
});
