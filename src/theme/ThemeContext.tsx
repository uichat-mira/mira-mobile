import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useColorScheme, type ColorSchemeName } from 'react-native';
import { themePresets, type ThemeColors } from './palette';
import {
  DEFAULT_DEVICE_THEME_SETTINGS,
  loadDeviceThemeSettings,
  saveAccentColor,
  saveThemeMode,
  type AccentColor,
  type ThemeMode,
} from './deviceThemeSettings';

export type { AccentColor, ThemeMode } from './deviceThemeSettings';

interface ThemeContextValue {
  mode: ThemeMode;
  theme: 'light' | 'dark';
  colors: ThemeColors;
  accentColor: AccentColor;
  persistenceError: string | null;
  setMode: (mode: ThemeMode) => void;
  setAccentColor: (accentColor: AccentColor) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

function resolveEffectiveTheme(
  mode: ThemeMode,
  systemColorScheme: ColorSchemeName,
): 'light' | 'dark' {
  if (mode === 'system') {
    return systemColorScheme === 'dark' ? 'dark' : 'light';
  }
  return mode;
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Unable to persist device appearance settings';

export function ThemeProvider({ children }: { children: ReactNode }) {
  const systemColorScheme = useColorScheme();
  const modeEdited = useRef(false);
  const accentEdited = useRef(false);
  const [mode, setModeState] = useState<ThemeMode>(DEFAULT_DEVICE_THEME_SETTINGS.mode);
  const [accentColor, setAccentColorState] = useState<AccentColor>(
    DEFAULT_DEVICE_THEME_SETTINGS.accentColor,
  );
  const [persistenceError, setPersistenceError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    void loadDeviceThemeSettings()
      .then((settings) => {
        if (cancelled) return;
        if (!modeEdited.current) setModeState(settings.mode);
        if (!accentEdited.current) setAccentColorState(settings.accentColor);
      })
      .catch((error) => {
        if (!cancelled && !modeEdited.current && !accentEdited.current) {
          setPersistenceError(errorMessage(error));
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const theme = resolveEffectiveTheme(mode, systemColorScheme);
  const colors = useMemo(() => {
    const preset = themePresets[accentColor];
    return theme === 'light' ? preset.light : preset.dark;
  }, [accentColor, theme]);

  const setMode = useCallback((next: ThemeMode) => {
    modeEdited.current = true;
    setModeState(next);
    setPersistenceError(null);
    void saveThemeMode(next).catch((error) => {
      setPersistenceError(errorMessage(error));
    });
  }, []);

  const setAccentColor = useCallback((next: AccentColor) => {
    accentEdited.current = true;
    setAccentColorState(next);
    setPersistenceError(null);
    void saveAccentColor(next).catch((error) => {
      setPersistenceError(errorMessage(error));
    });
  }, []);

  const toggleTheme = useCallback(() => {
    modeEdited.current = true;
    setModeState((prev) => {
      const resolved = resolveEffectiveTheme(prev, systemColorScheme);
      const next: ThemeMode = resolved === 'light' ? 'dark' : 'light';
      setPersistenceError(null);
      void saveThemeMode(next).catch((error) => {
        setPersistenceError(errorMessage(error));
      });
      return next;
    });
  }, [systemColorScheme]);

  const value: ThemeContextValue = {
    mode,
    theme,
    colors,
    accentColor,
    persistenceError,
    setMode,
    setAccentColor,
    toggleTheme,
  };

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
