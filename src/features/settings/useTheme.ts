/**
 * Resolves the ThemePreference into a Fluent theme (ARCHITECTURE.md §10,
 * ADR-013b). Lives in features/settings rather than src/hooks: the layer
 * matrix bars hooks/ from features and the composition root, and this hook
 * needs the settings store and the office service.
 *
 * 'office' asks the host (null in browser dev mode → falls back to system);
 * 'system' tracks prefers-color-scheme live.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Theme } from '@fluentui/react-components';
import { teamsHighContrastTheme, webDarkTheme, webLightTheme } from '@fluentui/react-components';
import { getServices } from '../../app/services';
import { useSettingsStore } from './settings.store';

const DARK_QUERY = '(prefers-color-scheme: dark)';
const FORCED_COLORS_QUERY = '(forced-colors: active)';

/** jsdom (and some old webviews) lack matchMedia — treat it as optional. */
function queryList(query: string): MediaQueryList | null {
  const matchMedia = (window as { matchMedia?: typeof window.matchMedia }).matchMedia;
  return matchMedia === undefined ? null : matchMedia(query);
}

export function useTheme(): Theme {
  const preference = useSettingsStore((state) => state.theme);
  const [systemDark, setSystemDark] = useState(() => queryList(DARK_QUERY)?.matches ?? false);
  const [forcedColors, setForcedColors] = useState(
    () => queryList(FORCED_COLORS_QUERY)?.matches ?? false,
  );

  useEffect(() => {
    const darkList = queryList(DARK_QUERY);
    const forcedList = queryList(FORCED_COLORS_QUERY);
    const onDarkChange = (event: MediaQueryListEvent): void => {
      setSystemDark(event.matches);
    };
    const onForcedChange = (event: MediaQueryListEvent): void => {
      setForcedColors(event.matches);
    };
    darkList?.addEventListener('change', onDarkChange);
    forcedList?.addEventListener('change', onForcedChange);
    return () => {
      darkList?.removeEventListener('change', onDarkChange);
      forcedList?.removeEventListener('change', onForcedChange);
    };
  }, []);

  return useMemo(() => {
    if (forcedColors) return teamsHighContrastTheme;
    const officeTheme = preference === 'office' ? getServices().office.getOfficeTheme() : null;
    const dark =
      preference === 'dark' ||
      (preference === 'system' && systemDark) ||
      (preference === 'office' && (officeTheme ?? (systemDark ? 'dark' : 'light')) === 'dark');
    return dark ? webDarkTheme : webLightTheme;
  }, [forcedColors, preference, systemDark]);
}
