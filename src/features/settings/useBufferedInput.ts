/**
 * Validated local text-buffer hook for blur/Enter-committed settings inputs
 * (ADR-016).
 *
 * Validates on every keystroke so error guidance appears immediately, holds
 * half-typed text out of `useSettingsStore` until blur or Enter, and re-syncs
 * automatically when the underlying field changes externally or when
 * `resetSettings()` runs.
 */
import { useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent } from 'react';
import type { ZodType } from 'zod';
import { getSettingsResetEpoch, subscribeSettingsReset } from './settings.store';

export interface UseBufferedInputOptions<TValue> {
  storeValue: TValue;
  schema: ZodType<TValue, string>;
  onCommit: (value: TValue) => void;
  format?: (value: TValue) => string;
}

export interface UseBufferedInputResult {
  value: string;
  error: string | null;
  onChange: (_event: unknown, data: { value: string }) => void;
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  commit: () => void;
}

function defaultFormat(value: unknown): string {
  return value === null || value === undefined
    ? ''
    : typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint'
        ? String(value)
        : '';
}

export function useBufferedInput<TValue>({
  storeValue,
  schema,
  onCommit,
  format = defaultFormat,
}: UseBufferedInputOptions<TValue>): UseBufferedInputResult {
  const epoch = useSyncExternalStore(subscribeSettingsReset, getSettingsResetEpoch);
  const [prev, setPrev] = useState<{ storeValue: TValue; epoch: number }>({
    storeValue,
    epoch,
  });
  const [value, setValue] = useState<string>(() => format(storeValue));
  const [error, setError] = useState<string | null>(null);

  if (!Object.is(prev.storeValue, storeValue) || prev.epoch !== epoch) {
    setPrev({ storeValue, epoch });
    setValue(format(storeValue));
    setError(null);
  }

  const commit = (): void => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Invalid value.');
      return;
    }
    setValue(format(parsed.data));
    setError(null);
    onCommit(parsed.data);
  };

  return {
    value,
    error,
    onChange: (_event, data) => {
      setValue(data.value);
      const parsed = schema.safeParse(data.value);
      setError(parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Invalid value.'));
    },
    onBlur: commit,
    onKeyDown: (event) => {
      if (event.key === 'Enter') commit();
    },
    commit,
  };
}
