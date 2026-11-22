/**
 * Hook driving user-initiated model downloads via `OllamaClient.pullModel`
 * (ADR-028 amendment).
 *
 * Lives in `hooks/` alongside `useOllamaQueries.ts` (ADR-017) so `ai`,
 * `settings`, and `knowledgebase` can all mount 1-click download controls
 * without cross-feature import cycles.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getServices } from '../app/services';
import type { OllamaModel } from '../services/ollama';
import { ollamaKeys } from './useOllamaQueries';

export interface UseModelPullOptions {
  /** Invoked after a pull finishes and Ollama model caches are invalidated. */
  onSuccess?: (modelName: string) => void;
}

export interface UseModelPullResult {
  isPulling: boolean;
  status: string | null;
  completed: number | null;
  total: number | null;
  /** Determinate `0..1` fraction during byte transfers; `undefined` otherwise. */
  fraction: number | undefined;
  error: string | null;
  startPull: () => void;
  cancelPull: () => void;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function stripLatestTag(name: string): string {
  return name.endsWith(':latest') ? name.slice(0, -':latest'.length) : name;
}

/**
 * Checks whether `target` is present in `installed`, treating an untagged name
 * and `<name>:latest` as equivalent aliases (matching Ollama's own tag rules).
 */
export function isModelInstalled(installed: readonly OllamaModel[], target: string): boolean {
  const trimmed = target.trim();
  if (trimmed === '') return false;
  const allowLatestAlias = !trimmed.includes(':') || trimmed.endsWith(':latest');
  const normalizedTarget = stripLatestTag(trimmed);
  return installed.some((model) => {
    if (model.name === trimmed) return true;
    if (!allowLatestAlias) return false;
    const modelAllowLatest = !model.name.includes(':') || model.name.endsWith(':latest');
    return modelAllowLatest && stripLatestTag(model.name) === normalizedTarget;
  });
}

export function useModelPull(modelName: string, options?: UseModelPullOptions): UseModelPullResult {
  const queryClient = useQueryClient();
  const [isPulling, setIsPulling] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [completed, setCompleted] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [errorState, setErrorState] = useState<{ model: string; message: string } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const onSuccessRef = useRef<UseModelPullOptions['onSuccess']>(options?.onSuccess);

  useEffect(() => {
    onSuccessRef.current = options?.onSuccess;
  }, [options?.onSuccess]);

  useEffect(
    () => () => {
      const active = abortRef.current;
      abortRef.current = null;
      active?.abort();
    },
    [modelName],
  );

  const cancelPull = useCallback(() => {
    const active = abortRef.current;
    if (active === null) return;
    abortRef.current = null;
    active.abort();
    setIsPulling(false);
    setStatus(null);
    setCompleted(null);
    setTotal(null);
    setErrorState(null);
  }, []);

  const startPull = useCallback(() => {
    const target = modelName.trim();
    if (target === '' || abortRef.current !== null) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsPulling(true);
    setStatus('Starting download…');
    setCompleted(null);
    setTotal(null);
    setErrorState(null);

    void (async () => {
      try {
        for await (const event of getServices().ollama.pullModel(target, controller.signal)) {
          if (controller.signal.aborted || abortRef.current !== controller) return;
          setStatus(event.status);
          if (event.total !== undefined && event.completed !== undefined) {
            setTotal(event.total);
            setCompleted(event.completed);
          } else {
            setTotal(null);
            setCompleted(null);
          }
        }
        if (controller.signal.aborted || abortRef.current !== controller) return;

        abortRef.current = null;
        setIsPulling(false);
        setStatus(null);
        setCompleted(null);
        setTotal(null);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ollamaKeys.models }),
          queryClient.invalidateQueries({ queryKey: ollamaKeys.model(target) }),
        ]);
        onSuccessRef.current?.(target);
      } catch (cause) {
        if (controller.signal.aborted || isAbortError(cause)) {
          if (abortRef.current === controller) {
            abortRef.current = null;
            setIsPulling(false);
            setStatus(null);
            setCompleted(null);
            setTotal(null);
          }
          return;
        }
        if (abortRef.current !== controller) return;
        abortRef.current = null;
        setIsPulling(false);
        setStatus(null);
        setCompleted(null);
        setTotal(null);
        const message =
          cause instanceof Error && cause.message !== ''
            ? cause.message
            : 'Failed to download model.';
        setErrorState({ model: target, message });
      }
    })();
  }, [modelName, queryClient]);

  const fraction =
    completed !== null && total !== null && total > 0
      ? Math.min(1, Math.max(0, completed / total))
      : undefined;
  const error = errorState?.model === modelName.trim() ? errorState.message : null;

  return {
    isPulling,
    status,
    completed,
    total,
    fraction,
    error,
    startPull,
    cancelPull,
  };
}
