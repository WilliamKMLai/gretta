import { act, renderHook } from '@testing-library/react';
import { seedFieldSchema, urlFieldSchema } from './settings.schema';
import { DEFAULT_SETTINGS, useSettingsStore } from './settings.store';
import { useBufferedInput } from './useBufferedInput';

const initial = useSettingsStore.getState();

beforeEach(() => {
  window.localStorage.clear();
  useSettingsStore.setState(initial, true);
});

describe('useBufferedInput', () => {
  it('starts from the formatted store value and commits trimmed valid edits on blur/commit', () => {
    useSettingsStore.getState().setSettings({ seed: 7 });
    const { result } = renderHook(() => {
      const seed = useSettingsStore((state) => state.seed);
      return useBufferedInput({
        storeValue: seed,
        schema: seedFieldSchema,
        onCommit: (next) => {
          useSettingsStore.getState().setSettings({ seed: next });
        },
      });
    });

    expect(result.current.value).toBe('7');

    act(() => {
      result.current.onChange(null, { value: ' 42 ' });
    });
    expect(useSettingsStore.getState().seed).toBe(7);

    act(() => {
      result.current.onBlur();
    });
    expect(useSettingsStore.getState().seed).toBe(42);
    expect(result.current.value).toBe('42');
    expect(result.current.error).toBeNull();
  });

  it('surfaces live validation errors without writing invalid text to the store', () => {
    const { result } = renderHook(() => {
      const ollamaUrl = useSettingsStore((state) => state.ollamaUrl);
      return useBufferedInput({
        storeValue: ollamaUrl,
        schema: urlFieldSchema,
        onCommit: (next) => {
          useSettingsStore.getState().setSettings({ ollamaUrl: next });
        },
      });
    });

    act(() => {
      result.current.onChange(null, { value: 'not-a-url' });
    });
    expect(result.current.error).toMatch(/full URL including http/);

    act(() => {
      result.current.commit();
    });
    expect(useSettingsStore.getState().ollamaUrl).toBe(DEFAULT_SETTINGS.ollamaUrl);
    expect(result.current.value).toBe('not-a-url');
  });

  it('preserves in-progress typing on unrelated store changes and resets on resetSettings()', () => {
    const { result } = renderHook(() => {
      const ollamaUrl = useSettingsStore((state) => state.ollamaUrl);
      return useBufferedInput({
        storeValue: ollamaUrl,
        schema: urlFieldSchema,
        onCommit: (next) => {
          useSettingsStore.getState().setSettings({ ollamaUrl: next });
        },
      });
    });

    act(() => {
      result.current.onChange(null, { value: 'http://half-typed' });
    });
    act(() => {
      useSettingsStore.getState().setSettings({ defaultModel: 'mistral:7b' });
    });
    expect(result.current.value).toBe('http://half-typed');

    act(() => {
      useSettingsStore.getState().resetSettings();
    });
    expect(result.current.value).toBe(DEFAULT_SETTINGS.ollamaUrl);
    expect(result.current.error).toBeNull();
  });
});
