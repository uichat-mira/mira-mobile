/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

jest.mock('@react-navigation/native', () => ({
  NavigationContainer: 'NavigationContainer',
  useNavigationContainerRef: () => ({ current: null, getCurrentRoute: () => ({ name: 'SessionList' }), navigate: jest.fn() }),
}));
jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children ?? null,
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children ?? null,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 }),
}));

jest.mock('@react-navigation/native-stack', () => ({
  createNativeStackNavigator: () => ({
    Navigator: 'StackNavigator',
    Screen: 'StackScreen',
  }),
}));

jest.mock('../src/screens/SessionListScreen', () => ({
  SessionListScreen: 'SessionListScreen',
}));

jest.mock('../src/screens/ChatScreen', () => ({
  ChatScreen: 'ChatScreen',
}));

jest.mock('../src/screens/HostConfigScreen', () => ({
  HostConfigScreen: 'HostConfigScreen',
}));

jest.mock('../src/screens/SettingsScreen', () => ({
  SettingsScreen: 'SettingsScreen',
}));

import App from '../App';

describe('App', () => {
  it('renders the application shell without crashing', async () => {
    let component: ReactTestRenderer.ReactTestRenderer | undefined;
    await ReactTestRenderer.act(async () => {
      component = ReactTestRenderer.create(<App />);
    });
    expect(component?.root.findByProps({ initialRouteName: 'SessionList' })).toBeDefined();
    await ReactTestRenderer.act(async () => { component?.unmount(); });
  });
});
