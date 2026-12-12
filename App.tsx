import React, { useEffect, useRef, useState } from 'react';
import { StatusBar } from 'react-native';
import {
  NavigationContainer,
  useNavigationContainerRef,
  type NavigationContainerRefWithCurrent,
  type LinkingOptions,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BootstrapScreen } from './src/screens/BootstrapScreen';
import { SessionListScreen } from './src/screens/SessionListScreen';
import { AgentChatScreen } from './src/screens/AgentChatScreen';
import { WorkspaceListScreen } from './src/screens/WorkspaceListScreen';
import { WorkspaceDetailScreen } from './src/screens/WorkspaceDetailScreen';
import { HostConfigScreen } from './src/screens/HostConfigScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { LocalProviderListScreen } from './src/screens/LocalProviderListScreen';
import { LocalProviderEditScreen } from './src/screens/LocalProviderEditScreen';
import { SearchScreen } from './src/screens/SearchScreen';
import { PersonalizationScreen } from './src/screens/PersonalizationScreen';
import { MemoryScreen } from './src/screens/MemoryScreen';
import { StorageScreen } from './src/screens/StorageScreen';
import { GeneralSettingsScreen } from './src/screens/GeneralSettingsScreen';
import { NotificationSettingsScreen } from './src/screens/NotificationSettingsScreen';
import { ReportErrorScreen } from './src/screens/ReportErrorScreen';
import { AboutScreen } from './src/screens/AboutScreen';
import { LicenseScreen } from './src/screens/LicenseScreen';
import { SecurityScreen } from './src/screens/SecurityScreen';
import { CloudAccountScreen } from './src/screens/CloudAccountScreen';
import { CloudAuthCallbackScreen } from './src/screens/CloudAuthCallbackScreen';
import { CloudPiScreen } from './src/screens/CloudPiScreen';
import { PluginsScreen } from './src/screens/PluginsScreen';
import { ShiyanSceneConfigScreen } from './src/shiyan/ShiyanScreens';
import { ShiyanHomeScreen } from './src/shiyan/ShiyanHomeScreen';
import { ShiyanSceneSelectScreen } from './src/shiyan/ShiyanSceneSelectScreen';
import { ShiyanRecordScreen } from './src/shiyan/ShiyanRecordScreen';
import { ShiyanLocalDraftsScreen } from './src/shiyan/ShiyanLocalDraftsScreen';
import { ShiyanCaptureSubmitScreen } from './src/shiyan/ShiyanCaptureSubmitScreen';
import { ShiyanCloudConfigScreen } from './src/shiyan/ShiyanCloudConfigScreen';
import { ShiyanHistoryScreen } from './src/shiyan/ShiyanHistoryScreen';
import { ShiyanOrganizeRulesScreen } from './src/shiyan/ShiyanOrganizeRulesScreen';
import { ShiyanTaskDetailWithDeliveryScreen } from './src/shiyan/ShiyanTaskDetailWithDeliveryScreen';
import { ThemeProvider, useTheme } from './src/theme/ThemeContext';
import { TailscaleConnectivityLifecycle } from './src/connectivity/TailscaleConnectivityLifecycle';
import { useAppBootstrap } from './src/bootstrap/useAppBootstrap';
import { useAppLifecycle } from './src/bootstrap/useAppLifecycle';
import { useCloudAccountBootstrap } from './src/cloud/useCloudAccountBootstrap';
import { ShareCardCaptureRoot } from './src/share/ShareCardCapture';
import { AppUpdateOverlay } from './src/update/AppUpdateOverlay';
import type { RootStackParamList } from './src/types/navigation';

const Stack = createNativeStackNavigator<RootStackParamList>();

const linking: LinkingOptions<RootStackParamList> = {
  prefixes: ['mira://', 'mira-mobile://'],
  config: {
    screens: {
      HostConfig: 'pair',
      CloudAuthCallback: 'oauth/callback',
    },
  },
};

function StatusBarThemed() {
  const { theme, colors } = useTheme();
  useEffect(() => {
    StatusBar.setBarStyle(theme === 'dark' ? 'light-content' : 'dark-content');
    StatusBar.setBackgroundColor(colors.bg.canvas);
  }, [theme, colors]);
  return null;
}

/** Background owners mount after the navigator has had a rendering frame. */
function StartupServices() {
  useAppLifecycle();
  useCloudAccountBootstrap();
  return <TailscaleConnectivityLifecycle />;
}

function AppInner({
  navigationRef,
  navigationReady,
  postFrameReady,
  restoreInterrupted,
  startupTouched,
}: {
  navigationRef: NavigationContainerRefWithCurrent<RootStackParamList>;
  navigationReady: boolean;
  postFrameReady: boolean;
  restoreInterrupted: React.RefObject<boolean>;
  startupTouched: React.RefObject<boolean>;
}) {
  const restoreTarget = useAppBootstrap(postFrameReady);
  const startupRestoreHandled = useRef(false);

  useEffect(() => {
    if (!navigationReady || !restoreTarget || startupRestoreHandled.current) return;
    startupRestoreHandled.current = true;
    // Navigation/deep links supersede both restore paths. Ordinary list
    // interaction only supersedes a potentially long-running remote restore.
    if (restoreInterrupted.current || navigationRef.getCurrentRoute()?.name !== 'SessionList') return;
    if (restoreTarget.source !== 'local-provider' && startupTouched.current) return;
    navigationRef.navigate('Chat', restoreTarget);
  }, [navigationReady, restoreTarget, navigationRef, restoreInterrupted, startupTouched]);

  return (
    <>
      {postFrameReady && <StartupServices />}
      <Stack.Navigator
        initialRouteName="SessionList"
        screenOptions={{ headerShown: false }}
      >
        <Stack.Screen name="Bootstrap" component={BootstrapScreen} />
        <Stack.Screen name="SessionList" component={SessionListScreen} />
        <Stack.Screen name="Chat" component={AgentChatScreen} />
        <Stack.Screen name="WorkspaceList" component={WorkspaceListScreen} />
        <Stack.Screen name="WorkspaceDetail" component={WorkspaceDetailScreen} />
        <Stack.Screen name="HostConfig" component={HostConfigScreen} />
        <Stack.Screen name="Settings" component={SettingsScreen} />
        <Stack.Screen name="LocalProviderList" component={LocalProviderListScreen} />
        <Stack.Screen name="LocalProviderEdit" component={LocalProviderEditScreen} />
        <Stack.Screen name="CloudAccount" component={CloudAccountScreen} />
        <Stack.Screen name="CloudAuthCallback" component={CloudAuthCallbackScreen} />
        <Stack.Screen name="CloudPi" component={CloudPiScreen} />
        <Stack.Screen name="Search" component={SearchScreen} options={{ animation: 'none' }} />
        <Stack.Screen name="Personalization" component={PersonalizationScreen} />
        <Stack.Screen name="General" component={GeneralSettingsScreen} />
        <Stack.Screen name="Notifications" component={NotificationSettingsScreen} />
        <Stack.Screen name="Memory" component={MemoryScreen} />
        <Stack.Screen name="Storage" component={StorageScreen} />
        <Stack.Screen name="Plugins" component={PluginsScreen} />
        <Stack.Screen name="ShiyanHome" component={ShiyanHomeScreen} />
        <Stack.Screen name="ShiyanSceneSelect" component={ShiyanSceneSelectScreen} />
        <Stack.Screen name="ShiyanRecord" component={ShiyanRecordScreen} />
        <Stack.Screen name="ShiyanCaptureConfirm" component={ShiyanCaptureSubmitScreen} />
        <Stack.Screen name="ShiyanLocalDrafts" component={ShiyanLocalDraftsScreen} />
        <Stack.Screen name="ShiyanHistory" component={ShiyanHistoryScreen} />
        <Stack.Screen name="ShiyanTaskDetail" component={ShiyanTaskDetailWithDeliveryScreen} />
        <Stack.Screen name="ShiyanCloudConfig" component={ShiyanCloudConfigScreen} />
        <Stack.Screen name="ShiyanSceneConfig" component={ShiyanSceneConfigScreen} />
        <Stack.Screen name="ShiyanOrganizeRules" component={ShiyanOrganizeRulesScreen} />
        <Stack.Screen name="ReportError" component={ReportErrorScreen} />
        <Stack.Screen name="About" component={AboutScreen} />
        <Stack.Screen name="License" component={LicenseScreen} />
        <Stack.Screen name="Security" component={SecurityScreen} />
      </Stack.Navigator>
    </>
  );
}

function App() {
  const navigationRef = useNavigationContainerRef<RootStackParamList>();
  const [navigationReady, setNavigationReady] = useState(false);
  const [postFrameReady, setPostFrameReady] = useState(false);
  const restoreInterrupted = useRef(false);
  const startupTouched = useRef(false);

  useEffect(() => {
    if (!navigationReady) return;
    let secondFrame: number | undefined;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => setPostFrameReady(true));
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      if (secondFrame !== undefined) cancelAnimationFrame(secondFrame);
    };
  }, [navigationReady]);

  return (
    <ThemeProvider>
      <SafeAreaProvider onTouchStart={() => { startupTouched.current = true; }}>
        <ShareCardCaptureRoot />
        <AppUpdateOverlay />
        <NavigationContainer
          linking={linking}
          ref={navigationRef}
          onReady={() => {
            if (navigationRef.getCurrentRoute()?.name !== 'SessionList') {
              restoreInterrupted.current = true;
            }
            setNavigationReady(true);
          }}
          onStateChange={() => {
            if (navigationRef.getCurrentRoute()?.name !== 'SessionList') {
              restoreInterrupted.current = true;
            }
          }}
        >
          <StatusBarThemed />
          <AppInner
            navigationRef={navigationRef}
            navigationReady={navigationReady}
            postFrameReady={postFrameReady}
            restoreInterrupted={restoreInterrupted}
            startupTouched={startupTouched}
          />
        </NavigationContainer>
      </SafeAreaProvider>
    </ThemeProvider>
  );
}

export default App;
