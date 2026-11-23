/**
 * Which model reads images, and whether it actually can (DECISIONS.md ADR-034).
 *
 * One resolver, consumed by both ChatView (to decide what to tell the user when
 * they attach something) and useGeneration (to decide where to send the run).
 * Two callers answering this question separately is how they end up disagreeing:
 * a pane that says the image will be sent and a request that quietly drops it.
 *
 * `visionModel` is null for most people, meaning "use the general model", so the
 * usual resolution is a single `/api/show` on the model already selected. When
 * `visionModel === null` and `defaultModel` is confirmed text-only, we check the
 * installed model list for a vision-capable candidate (`qwen2.5vl`, `llava`, …)
 * and probe it once so image runs transparently route to an installed vision
 * model while text runs stay on `defaultModel`.
 *
 * `canSendImages` is strictly `false` until `/api/show` positively confirms the
 * `'vision'` capability: sending `images` unverified while `/api/show` is still
 * in flight or timed out crashes Ollama with HTTP 400/500 on text-only models.
 */
import { useSettingsStore } from '../settings';
import { useModelDetails, useModels } from '../../hooks/useOllamaQueries';
import type { OllamaModel } from '../../services/ollama';

/** Capability flag Ollama reports for models that accept images. */
export const VISION_CAPABILITY = 'vision';

/**
 * Vision-capable model families in preference order for automatic fallback when
 * `visionModel === null` and `defaultModel` lacks `'vision'`.
 */
export const VISION_FALLBACK_FAMILIES = [
  'qwen2.5vl',
  'llama3.2-vision',
  'gemma3',
  'llava',
  'minicpm-v',
  'pixtral',
  'moondream',
  'bakllava',
] as const;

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

/**
 * Picks the highest-priority installed vision-named candidate other than
 * `excludeModel`, or `null` when none is installed.
 */
export function findVisionFallbackCandidate(
  installed: readonly OllamaModel[],
  excludeModel: string | null,
): string | null {
  const candidates = installed.filter((model) => model.name !== excludeModel);
  for (const family of VISION_FALLBACK_FAMILIES) {
    const match = candidates.find((model) => {
      const lower = model.name.toLowerCase();
      if (family === 'llava') {
        return lower.includes('llava') && !lower.includes('bakllava');
      }
      return lower.includes(family);
    });
    if (match !== undefined) return match.name;
  }
  const genericMatch = candidates.find((model) => {
    const lower = model.name.toLowerCase();
    return lower.includes('vision') || lower.includes('-vl');
  });
  return genericMatch?.name ?? null;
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
  // "GRETTA thinks your model can't see" invites an argument; "Ollama reports"
  // points at the thing that would actually reject the request.
  return `Ollama reports that ${state.model} can't read images. Pick a vision model in Settings to send this.`;
}

export function useVisionModel(): VisionModelState {
  const defaultModel = useSettingsStore((state) => state.defaultModel);
  const visionModel = useSettingsStore((state) => state.visionModel);
  const models = useModels();

  const primaryModel = visionModel ?? defaultModel;
  const primaryDetails = useModelDetails(primaryModel);
  const primarySupportsVision =
    primaryDetails.data?.capabilities.includes(VISION_CAPABILITY) ?? false;

  const primaryConfirmedNonVision =
    visionModel === null &&
    primaryModel !== null &&
    primaryDetails.isSuccess &&
    !primarySupportsVision;

  const fallbackCandidate = primaryConfirmedNonVision
    ? findVisionFallbackCandidate(models.data ?? [], primaryModel)
    : null;
  const fallbackDetails = useModelDetails(fallbackCandidate);
  const fallbackSupportsVision =
    fallbackCandidate !== null &&
    fallbackDetails.isSuccess &&
    fallbackDetails.data.capabilities.includes(VISION_CAPABILITY);
  const fallbackPending = fallbackCandidate !== null && fallbackDetails.isPending;

  if (fallbackSupportsVision) {
    return {
      model: fallbackCandidate,
      supportsVision: true,
      canSendImages: true,
      isResolving: false,
      isSeparateModel: fallbackCandidate !== defaultModel,
      reason: null,
    };
  }

  if (fallbackPending) {
    return {
      model: fallbackCandidate,
      supportsVision: false,
      canSendImages: false,
      isResolving: true,
      isSeparateModel: fallbackCandidate !== defaultModel,
      reason: null,
    };
  }

  const isResolving = primaryModel !== null && primaryDetails.isPending;
  const supportsVision = primaryModel !== null && primaryDetails.isSuccess && primarySupportsVision;
  const canSendImages = supportsVision;

  return {
    model: primaryModel,
    supportsVision,
    canSendImages,
    isResolving,
    isSeparateModel: visionModel !== null && visionModel !== defaultModel,
    reason: describeVisionProblem({
      model: primaryModel,
      supportsVision,
      isResolving,
      failed: primaryDetails.isError,
    }),
  };
}
