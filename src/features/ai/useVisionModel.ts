/**
 * Which model reads images, and whether it actually can (DECISIONS.md ADR-034).
 *
 * One resolver, consumed by both `AttachmentStrip` (to decide what to tell the
 * user when they attach something) and `useGeneration` (to decide where to send
 * the run at click time). Two callers answering this question separately is how
 * they end up disagreeing: a pane that says the image will be sent and a
 * request that quietly drops it.
 *
 * User choice is strictly honored: `useVisionModel` and `resolveVisionForRun`
 * inspect ONLY `visionModel ?? defaultModel` and never silently switch to
 * another installed model. When `visionModel === null`, image capability is
 * checked on `defaultModel` alone; if that model is text-only, runs fall back
 * gracefully to text-only on the user's chosen model with an explicit notice.
 *
 * `canSendImages` is strictly `false` until `/api/show` positively confirms the
 * `'vision'` capability: sending `images` unverified while `/api/show` is still
 * in flight or timed out crashes Ollama with HTTP 400/500 on text-only models.
 */
import type { QueryClient } from '@tanstack/react-query';
import { getServices } from '../../app/services';
import { ollamaKeys, useModelDetails } from '../../hooks/useOllamaQueries';
import type { OllamaModelDetails } from '../../services/ollama';
import { useSettingsStore } from '../settings';

/** Capability flag Ollama reports for models that accept images. */
export const VISION_CAPABILITY = 'vision';

export interface VisionModelState {
  /** The model a run carrying images should go to; null when none is chosen. */
  model: string | null;
  /** True only when the probe came back and said so. */
  supportsVision: boolean;
  /**
   * True only when `model !== null` and `/api/show` positively confirmed
   * `'vision'`. Strictly `false` while `isResolving`, `failed`, or `!supportsVision`.
   */
  canSendImages: boolean;
  /** The probe hasn't answered yet — neither `supportsVision` nor its negation. */
  isResolving: boolean;
  /**
   * True when the vision model differs from the general one, so an image run
   * will make Ollama swap models. Callers surface this as a latency warning
   * rather than a problem.
   */
  isSeparateModel: boolean;
  /** Why images can't be sent, or null when they can (or are still resolving). */
  reason: string | null;
}

export interface ResolvedVision {
  model: string | null;
  canSendImages: boolean;
  reason: string | null;
}

/**
 * Calm, explicit notice rendered on text-only runs where staged or retrieved
 * figures were omitted because no vision-capable model is selected.
 */
export function describeSkippedImages(effectiveModel: string): string {
  return `Images were not read because no vision model is selected (${effectiveModel} is text-only). Select a vision model in Settings to include figures.`;
}

export function describeVisionProblem(state: {
  model: string | null;
  supportsVision: boolean;
  isResolving: boolean;
  failed: boolean;
}): string | null {
  if (state.model === null) return 'Pick a model first.';
  // Avoid flashing a false "can't read images" warning during a 200ms probe or
  // while the daemon is unreachable; `canSendImages` still stays strictly false
  // so unverified `images` payloads never reach a text-only model.
  if (state.isResolving || state.failed) return null;
  if (state.supportsVision) return null;
  // Attributed to Ollama on purpose. A model family being multimodal says
  // nothing about whether the local build is — a converted build commonly
  // arrives without the vision tower, and Ollama refuses the image itself.
  return `Ollama reports that ${state.model} can't read images. Pick a vision model in Settings to send this.`;
}

async function fetchModelDetailsForRun(
  queryClient: QueryClient | null,
  name: string,
): Promise<OllamaModelDetails | null> {
  if (queryClient !== null) {
    const key = ollamaKeys.model(name);
    const cached = queryClient.getQueryData<OllamaModelDetails>(key);
    if (cached !== undefined) return cached;

    const queryState = queryClient.getQueryState(key);
    if (queryState?.status === 'error' || (queryState?.fetchFailureCount ?? 0) > 0) {
      return null;
    }
    try {
      return await queryClient.fetchQuery({
        queryKey: key,
        queryFn: ({ signal }) => getServices().ollama.showModel(name, signal),
        staleTime: Infinity,
        retry: false,
      });
    } catch {
      return null;
    }
  }

  const ollama = getServices().ollama;
  if (typeof ollama.showModel !== 'function') return null;
  try {
    return await ollama.showModel(name);
  } catch {
    return null;
  }
}

/**
 * Resolves vision capability at generation time so fast clicks never race an
 * in-flight `/api/show` probe and never send unverified `images` to a
 * text-only model. Reads directly from TanStack Query's `/api/show` cache when
 * already warm and suppresses duplicate retries when a prior probe errored.
 */
export async function resolveVisionForRun(
  queryClient: QueryClient | null,
  fallbackModel?: string | null,
): Promise<ResolvedVision> {
  const { defaultModel, visionModel: configuredVision } = useSettingsStore.getState();
  const primary = configuredVision ?? defaultModel ?? fallbackModel ?? null;
  if (primary === null) {
    return { model: null, canSendImages: false, reason: 'Pick a model first.' };
  }

  const primaryInfo = await fetchModelDetailsForRun(queryClient, primary);
  if (primaryInfo?.capabilities.includes(VISION_CAPABILITY) === true) {
    return { model: primary, canSendImages: true, reason: null };
  }

  return {
    model: primary,
    canSendImages: false,
    reason: describeVisionProblem({
      model: primary,
      supportsVision: false,
      isResolving: false,
      failed: primaryInfo === null,
    }),
  };
}

export function useVisionModel(): VisionModelState {
  const defaultModel = useSettingsStore((state) => state.defaultModel);
  const visionModel = useSettingsStore((state) => state.visionModel);

  const model = visionModel ?? defaultModel;
  const details = useModelDetails(model);

  const isResolving = model !== null && details.isPending;
  const supportsVision =
    model !== null && details.isSuccess && details.data.capabilities.includes(VISION_CAPABILITY);
  const canSendImages = supportsVision;

  return {
    model,
    supportsVision,
    canSendImages,
    isResolving,
    isSeparateModel: visionModel !== null && visionModel !== defaultModel,
    reason: describeVisionProblem({
      model,
      supportsVision,
      isResolving,
      failed: details.isError,
    }),
  };
}
