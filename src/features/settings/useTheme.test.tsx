import { act, renderHook } from '@testing-library/react';
import { teamsHighContrastTheme, webDarkTheme, webLightTheme } from '@fluentui/react-components';
import { getServices, initServices } from '../../app/services';
import type { HostInfo } from '../../services/office';
import { useSettingsStore } from './settings.store';
import { useTheme } from './useTheme';

const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };
const initial = useSettingsStore.getState();

beforeEach(() => {
  window.localStorage.clear();
  useSettingsStore.setState(initial, true);
  initServices(BROWSER_HOST);
});

describe('useTheme', () => {
  it('maps system (jsdom: no matchMedia → light) to the light theme', () => {
    const { result } = renderHook(() => useTheme());
    expect(result.current).toBe(webLightTheme);
  });

  it('follows an explicit dark preference', () => {
    useSettingsStore.getState().setSettings({ theme: 'dark' });
    const { result } = renderHook(() => useTheme());
    expect(result.current).toBe(webDarkTheme);
  });

  it("asks the office service for the 'office' preference", () => {
    useSettingsStore.getState().setSettings({ theme: 'office' });
    vi.spyOn(getServices().office, 'getOfficeTheme').mockReturnValue('dark');
    const { result } = renderHook(() => useTheme());
    expect(result.current).toBe(webDarkTheme);
  });

  it('returns teamsHighContrastTheme when forced-colors: active matches and updates live', () => {
    const originalMatchMedia = window.matchMedia;
    let forcedListener: ((event: MediaQueryListEvent) => void) | null = null;
    let forcedMatches = true;

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query === '(forced-colors: active)' ? forcedMatches : false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
          if (query === '(forced-colors: active)') forcedListener = listener;
        },
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });

    try {
      const { result } = renderHook(() => useTheme());
      expect(result.current).toBe(teamsHighContrastTheme);

      act(() => {
        forcedMatches = false;
        forcedListener?.({ matches: false } as MediaQueryListEvent);
      });
      expect(result.current).toBe(webLightTheme);
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });
});
