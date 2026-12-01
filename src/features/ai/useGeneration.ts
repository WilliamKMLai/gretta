/**
 * The core generation hook (ARCHITECTURE.md §11.1; ADR-007/008/011/034/035/036).
 *
 * One `generate()` call walks the whole flow: capture document context ONCE
 * (only the variables the prompt actually needs, BEFORE the machine starts —
 * unmet requirements surface as typed OfficeErrors via toast and never enter
 * the stream store) → stage `Context: Selection` figures and resolve vision
 * model routing against `/api/show` → retrieve optional knowledge-base chunks
 * → allocate token budget → build the ChatRequest (pure, in ./request.ts) →
 * drive the §9 machine from the client's event stream, batching token appends
 * through a single rAF per frame → finalize the active record on EVERY terminal
 * branch → run autoCopy/autoInsert on completion.
 */
import { useCallback, useContext, useMemo } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { useAppToasts } from '../../components/toaster';
import { getServices } from '../../app/services';
import {
  describeUndecodable,
  type DocumentImage,
  type SelectedImages,
} from '../../services/office';
import type { ChatRequest } from '../../services/ollama';
import type { GenerationOutcome, GenerationStats, PromptContextVar } from '../../types/domain';
import { OfficeError, StreamError, toAppError } from '../../types/errors';
import { markdownToPlainText } from '../../utils/markdown';
import { stripWordControlChars } from '../../utils/wordText';
import { toContextExcerpt, useHistoryStore } from '../history';
import {
  applyTemplate,
  assertRequiredContext,
  neededVars,
  requiredVars,
  type PromptVars,
} from '../prompts';
import { useSettingsStore } from '../settings';
import { ensureDocumentBinding, useKnowledgeBaseStore } from '../knowledgebase';
import { allocateBudget, describeBudget } from './context/budget';
import { MAX_RUN_FIGURES, fetchRunFigures } from './context/figures';
import { retrieveKnowledgeBaseChunks } from './context/knowledgeBaseProvider';
import { useCalibrationStore } from './calibration.store';
import { base64ToBlob, prepareImage, type PreparedImage } from './images';
import { buildChatRequest, type GenerationInput, type RetrievedContext } from './request';
import { useStreamStore } from './stream.store';
import { useAttachmentsStore } from './attachments.store';
import { MAX_SELECTION_OOXML_CHARS, type SelectionFigureOutcome } from './useImageAttach';
import { describeSkippedImages, resolveVisionForRun } from './useVisionModel';

export interface UseGenerationResult {
  generate: (input: GenerationInput) => Promise<void>;
  /** Aborts the in-flight request; the machine lands in `cancelled`. */
  stop: () => void;
  /** Re-runs the last `generate()` input (the interruption Retry UX). */
  retry: () => void;
  isActive: boolean;
}

async function captureVars(needed: Set<PromptContextVar>, draft: string): Promise<PromptVars> {
  const office = getServices().office;
  const vars: PromptVars = {};
  if (needed.has('input')) vars.input = draft;
  if (needed.has('selection')) {
    vars.selection = stripWordControlChars((await office.getSelection()).text);
  }
  if (needed.has('paragraph')) vars.paragraph = await office.getParagraph();
  if (needed.has('document')) vars.document = await office.getDocument();
  return vars;
}

function displayFigureName(rawName: string, index: number): string {
  const trimmed = rawName.trim();
  if (trimmed === '' || trimmed.startsWith('/')) {
    return `Figure ${String(index + 1)}`;
  }
  return trimmed;
}

async function decodeSelectionImages(images: readonly DocumentImage[]): Promise<PreparedImage[]> {
  const prepared: PreparedImage[] = [];
  for (const [index, image] of images.entries()) {
    const blob = base64ToBlob(image.dataBase64, image.mediaType);
    if (blob === null) continue;
    const result = await prepareImage(blob, displayFigureName(image.name, index));
    if (result.ok) {
      prepared.push({ ...result.image, source: 'selection' });
    }
  }
  return prepared;
}

/**
 * Stages `Context: Selection` figures using the ALREADY-captured `selectionText`
 * so `office.getSelection()` is never called a second time during pre-flight.
 */
async function stageSelectionFiguresForRun(
  capturedSelection: string | undefined,
  onUndecodableToast: (message: string) => void,
): Promise<SelectionFigureOutcome> {
  const office = getServices().office;
  if (
    typeof office.getSelectedInlinePictures !== 'function' &&
    typeof office.getSelectedImages !== 'function'
  ) {
    return 'none';
  }

  let inline: DocumentImage[] = [];
  let inlineFailed = false;
  if (typeof office.getSelectedInlinePictures === 'function') {
    try {
      inline = await office.getSelectedInlinePictures();
    } catch {
      inline = [];
      inlineFailed = true;
    }
  }

  if (inline.length > 0) {
    const prepared = await decodeSelectionImages(inline);
    if (prepared.length > 0) {
      useAttachmentsStore.getState().setSelectionImages(prepared);
      return 'attached';
    }
  }

  let selectionText = capturedSelection;
  if (selectionText === undefined) {
    try {
      selectionText = stripWordControlChars((await office.getSelection()).text);
    } catch {
      selectionText = '';
    }
  }

  const selectionTextEmpty = selectionText.trim() === '';
  if (selectionText.length > MAX_SELECTION_OOXML_CHARS) {
    useAttachmentsStore.getState().setSelectionImages([]);
    return 'none';
  }

  if (typeof office.getSelectedImages !== 'function') {
    if (!inlineFailed) useAttachmentsStore.getState().setSelectionImages([]);
    return 'none';
  }

  let selected: SelectedImages;
  try {
    selected = await office.getSelectedImages();
  } catch {
    return 'none';
  }

  const prepared = await decodeSelectionImages(selected.images);
  useAttachmentsStore.getState().setSelectionImages(prepared);

  if (selectionTextEmpty && prepared.length === 0 && selected.undecodable.length > 0) {
    onUndecodableToast(describeUndecodable(selected.undecodable));
    return 'undecodable';
  }

  return prepared.length > 0 ? 'attached' : 'none';
}

/**
 * Module-scoped lifecycle (same one-store, one-controller rule as
 * `literature/searchRun.ts`): switching views unmounts `ChatView`, so holding
 * these in hook `useRef`s stranded Stop/Esc/Retry and let "New prompt" reset
 * the store while leaving the Ollama stream running in the background.
 */
let activeController: AbortController | null = null;
let streamOwner: AbortController | null = null;
let lastInput: GenerationInput | null = null;

const VISION_UNSUPPORTED_PATTERN =
  /does not support image|missing data required for image|image input|multimodal|mmproj/i;

function isVisionUnsupportedError(cause: unknown): boolean {
  return cause instanceof Error && VISION_UNSUPPORTED_PATTERN.test(cause.message);
}

function stripRequestImages(request: ChatRequest): ChatRequest {
  return {
    ...request,
    messages: request.messages.map(({ role, content }) => ({ role, content })),
  };
}

/** Aborts any in-flight generation (context retrieval, figures, or chat stream). */
export function abortActiveGeneration(): void {
  activeController?.abort();
  activeController = null;
}

export function useGeneration(): UseGenerationResult {
  const toasts = useAppToasts();
  const queryClient = useContext(QueryClientContext) ?? null;
  const status = useStreamStore((state) => state.status);
  const isActive = status === 'connecting' || status === 'streaming';

  const generate = useCallback(
    async (input: GenerationInput): Promise<void> => {
      const stream = useStreamStore.getState();
      if (stream.status === 'connecting' || stream.status === 'streaming') return;
      lastInput = input;

      // Requirement: a prompt to send (free mode always; templates that use {{input}}).
      const needsInput = requiredVars(input.template, input.contextSource).includes('input');
      if (needsInput && input.draft.trim() === '') {
        toasts.info('Write a prompt first.');
        return;
      }

      const needed = neededVars(input.template, input.contextSource);

      // §11.1: capture document context ONCE before the machine starts.
      let vars: PromptVars;
      try {
        vars = await captureVars(needed, input.draft);
      } catch (cause) {
        const error = toAppError(
          cause,
          (c) => new OfficeError('office-failed', 'Could not read the document.', { cause: c }),
        );
        toasts.error(error.message);
        return;
      }

      // Stage selection figures and resolve vision capability (ADR-034 / ADR-035).
      if (input.contextSource === 'selection' && input.images === undefined) {
        const outcome = await stageSelectionFiguresForRun(vars.selection, (msg) => {
          toasts.info(msg);
        });
        if (outcome === 'undecodable' && useAttachmentsStore.getState().images.length === 0) {
          return;
        }
      }

      const settings = useSettingsStore.getState();
      let activeModel = input.model;
      let runImages: string[] = [];
      let visionModelForKb: string | null = null;
      let preSkippedReason: string | null = null;
      let hasSkippedSelectionImage = false;

      if (input.images !== undefined) {
        runImages = [...input.images];
        if (runImages.length > 0) {
          visionModelForKb = input.model;
        } else if (settings.kbEnabled) {
          const resolved = await resolveVisionForRun(queryClient, input.model);
          visionModelForKb = resolved.canSendImages ? resolved.model : null;
        }
      } else {
        const staged = useAttachmentsStore.getState().images;
        if (staged.length === 0) {
          if (settings.kbEnabled) {
            const resolved = await resolveVisionForRun(queryClient, input.model);
            visionModelForKb = resolved.canSendImages ? resolved.model : null;
          }
        } else {
          const effectiveVision = await resolveVisionForRun(queryClient, input.model);
          if (effectiveVision.canSendImages) {
            activeModel = effectiveVision.model ?? input.model;
            runImages = staged.map((image) => image.dataBase64);
            visionModelForKb = effectiveVision.model;
          } else {
            const effectiveModel = effectiveVision.model ?? input.model;
            const isRefine = input.priorResult !== undefined && input.priorResult.trim() !== '';
            const usesInput = input.template === null || needed.has('input');
            const hasInputOrRefineText = (usesInput && input.draft.trim() !== '') || isRefine;
            const hasDocText = (['selection', 'paragraph', 'document'] as const).some(
              (key) => needed.has(key) && stripWordControlChars(vars[key] ?? '').trim() !== '',
            );

            if (!hasInputOrRefineText && !hasDocText) {
              toasts.info(
                effectiveVision.reason ??
                  `${effectiveModel} can't read images — select a vision model in Settings to include figures.`,
              );
              return;
            }

            toasts.info(`${input.model} can't read images — answering without the figure.`);
            preSkippedReason = describeSkippedImages(effectiveModel);
            hasSkippedSelectionImage = needed.has('selection');
          }
        }
      }

      try {
        const hasOtherTextForSelection =
          (needed.has('input') && input.draft.trim() !== '') ||
          (input.priorResult !== undefined && input.priorResult.trim() !== '') ||
          stripWordControlChars(vars.paragraph ?? '').trim() !== '' ||
          stripWordControlChars(vars.document ?? '').trim() !== '';
        assertRequiredContext(requiredVars(input.template, input.contextSource), vars, {
          hasImages: runImages.length > 0,
          hasSkippedSelectionImage: hasSkippedSelectionImage && hasOtherTextForSelection,
        });
      } catch (cause) {
        const error = toAppError(
          cause,
          (c) => new OfficeError('office-failed', 'Could not read the document.', { cause: c }),
        );
        toasts.error(error.message);
        return;
      }

      // §16 pipeline: gather optional extra context (RAG) before building the
      // request. Shares the run's AbortController so Stop or "New prompt"
      // cancels slow companion requests as well as the chat stream.
      abortActiveGeneration();
      const controller = new AbortController();
      activeController = controller;
      const isAborted = (): boolean => controller.signal.aborted;
      const releaseController = (): void => {
        if (activeController === controller) activeController = null;
      };

      if (settings.kbEnabled && !useKnowledgeBaseStore.getState().bindingLoaded) {
        await ensureDocumentBinding();
        if (isAborted()) {
          releaseController();
          return;
        }
      }

      const rawChunks = await retrieveKnowledgeBaseChunks({
        enabled: settings.kbEnabled,
        collectionIds: useKnowledgeBaseStore.getState().boundCollectionIds,
        query: input.draft,
        vars,
        signal: controller.signal,
      });
      if (isAborted()) {
        releaseController();
        return;
      }

      // Decide what actually fits before building the request (ADR-025).
      const charsPerToken = useCalibrationStore.getState().ratioFor(activeModel);
      const documentContext =
        input.contextSource === 'none' ? null : (vars[input.contextSource] ?? null);
      const nonDocVars: PromptVars =
        input.contextSource === 'none' ? vars : { ...vars, [input.contextSource]: '' };
      const baseInstruction =
        input.template === null
          ? input.draft
          : [
              applyTemplate(input.template.system, nonDocVars).trim(),
              applyTemplate(input.template.user, nonDocVars),
            ]
              .filter((part) => part !== '')
              .join('\n\n');
      const priorBlock =
        input.priorResult === undefined || input.priorResult.trim() === ''
          ? ''
          : `\n\n--- previous result ---\n${input.priorResult.trim()}`;
      const instruction = `${baseInstruction}${priorBlock}`;

      const excerpt = documentContext === null ? null : toContextExcerpt(documentContext);
      const canSeeFigures = visionModelForKb !== null;
      const figuresInPlay = !canSeeFigures
        ? 0
        : Math.min(MAX_RUN_FIGURES, rawChunks.filter((c) => c.figure !== undefined).length);

      const budget = allocateBudget({
        contextLength: settings.contextLength,
        reservePct: settings.responseReservePct,
        instruction,
        documentContext,
        chunks: rawChunks,
        charsPerToken,
        imageCount: runImages.length + figuresInPlay,
      });

      if (budget.overflow) {
        releaseController();
        toasts.error(describeBudget(budget) ?? 'This prompt is too long for the context window.');
        useStreamStore.getState().reset();
        return;
      }

      const sources = budget.chunks;
      const runFigures = !canSeeFigures
        ? []
        : await fetchRunFigures(sources, visionModelForKb, controller.signal);
      if (isAborted()) {
        releaseController();
        return;
      }

      const effectiveModel =
        runFigures.length > 0 && visionModelForKb !== null ? visionModelForKb : activeModel;
      const hasSkippedKbFigures = !canSeeFigures && sources.some((s) => s.figure !== undefined);
      const imagesSkippedReason =
        preSkippedReason ??
        (hasSkippedSelectionImage || hasSkippedKbFigures
          ? describeSkippedImages(effectiveModel)
          : null);
      if (hasSkippedKbFigures && preSkippedReason === null) {
        toasts.info(`${effectiveModel} can't read images — answering without retrieved figures.`);
      }

      const budgetedVars: PromptVars =
        input.contextSource === 'none' || budget.documentContext === documentContext
          ? vars
          : { ...vars, [input.contextSource]: budget.documentContext ?? '' };
      const retrieved: RetrievedContext | null =
        budget.excerptsText === '' ? null : { text: budget.excerptsText };

      const combinedImages = [...runImages, ...runFigures.map((f) => f.dataBase64)];
      const request = buildChatRequest(
        combinedImages.length === 0
          ? {
              ...input,
              model: effectiveModel,
            }
          : {
              ...input,
              model: effectiveModel,
              images: combinedImages,
            },
        budgetedVars,
        {
          temperature: settings.temperature,
          topP: settings.topP,
          topK: settings.topK,
          seed: settings.seed,
          contextLength: settings.contextLength,
          streaming: settings.streaming,
        },
        retrieved,
      );

      streamOwner = controller;
      useStreamStore.getState().start({
        model: effectiveModel,
        promptId: input.template?.id ?? null,
        sources,
        budget,
        ...(imagesSkippedReason === null ? {} : { imagesSkippedReason }),
      });
      const wasReset = (): boolean =>
        streamOwner !== controller || useStreamStore.getState().status === 'idle';

      // rAF token batching: many NDJSON chunks per frame become one append.
      let pendingTokens = '';
      let frameHandle: number | null = null;
      const cancelFrame = (): void => {
        if (frameHandle !== null) {
          window.cancelAnimationFrame(frameHandle);
          frameHandle = null;
        }
        pendingTokens = '';
      };
      const flushTokens = (): void => {
        if (frameHandle !== null) {
          window.cancelAnimationFrame(frameHandle);
          frameHandle = null;
        }
        if (pendingTokens !== '') {
          useStreamStore.getState().appendToken(pendingTokens);
          pendingTokens = '';
        }
      };
      const onToken = (content: string): void => {
        pendingTokens += content;
        frameHandle ??= window.requestAnimationFrame(() => {
          frameHandle = null;
          const batch = pendingTokens;
          pendingTokens = '';
          if (!wasReset()) useStreamStore.getState().appendToken(batch);
        });
      };

      // Every terminal branch records the run exactly once (§11.1, ADR-021).
      let finalized = false;
      const finalize = (
        stats: GenerationStats | null,
        outcome: GenerationOutcome,
      ): string | null => {
        if (finalized) return null;
        finalized = true;
        const text = useStreamStore.getState().text;
        if (text === '' && stats === null && outcome === 'completed') return null;
        return useHistoryStore.getState().addRecord({
          prompt: input.draft,
          response: text,
          model: activeRequest.model,
          outcome,
          ...(input.template === null
            ? {}
            : { templateId: input.template.id, templateName: input.template.name }),
          ...(input.contextSource === 'none' ? {} : { contextSource: input.contextSource }),
          ...(excerpt === null ? {} : { contextExcerpt: excerpt }),
          ...(stats === null ? {} : { stats }),
          ...(sources.length === 0 ? {} : { sources }),
        });
      };

      let activeRequest = request;
      const requestHasImages = activeRequest.messages.some((m) => (m.images?.length ?? 0) > 0);
      let didSendImages = runImages.length > 0;

      const hasPromptText =
        input.draft.trim() !== '' &&
        (input.template === null ||
          neededVars(input.template, input.contextSource).has('input') ||
          input.priorResult !== undefined);
      const hasDocText = (['selection', 'paragraph', 'document'] as const).some(
        (key) => stripWordControlChars(budgetedVars[key] ?? '').trim() !== '',
      );
      const hasRetrievedText = retrieved !== null && retrieved.text.trim() !== '';
      const hasPriorText = (input.priorResult ?? '').trim() !== '';
      const hasFallbackText = hasPromptText || hasDocText || hasRetrievedText || hasPriorText;

      const consumeStream = async (req: ChatRequest): Promise<GenerationStats | null> => {
        let stats: GenerationStats | null = null;
        for await (const event of getServices().ollama.chat(req, controller.signal)) {
          if (event.type === 'token') {
            onToken(event.content);
          } else {
            flushTokens();
            stats = event.stats;
          }
        }
        return stats;
      };

      let doneStats: GenerationStats | null;
      try {
        try {
          doneStats = await consumeStream(activeRequest);
        } catch (cause) {
          if (!requestHasImages || isAborted() || wasReset() || !isVisionUnsupportedError(cause)) {
            throw cause;
          }
          cancelFrame();
          if (!hasFallbackText) {
            releaseController();
            useStreamStore.getState().reset();
            toasts.info(
              `${activeRequest.model} doesn't support image input. Choose or download a vision model to analyze figures.`,
            );
            return;
          }
          const runtimeSkippedReason = describeSkippedImages(activeRequest.model);
          if (useStreamStore.getState().text !== '') {
            useStreamStore.getState().reset();
            useStreamStore.getState().start({
              model: activeRequest.model,
              promptId: input.template?.id ?? null,
              sources,
              budget,
              imagesSkippedReason: runtimeSkippedReason,
            });
          } else {
            useStreamStore.getState().setImagesSkippedReason(runtimeSkippedReason);
          }
          activeRequest = stripRequestImages(activeRequest);
          toasts.info(
            `${activeRequest.model} doesn't support image input — answering from text only.`,
          );
          doneStats = await consumeStream(activeRequest);
          didSendImages = false;
        }
      } catch (cause) {
        releaseController();
        if (wasReset()) {
          cancelFrame();
          return;
        }
        flushTokens();
        if (isAborted()) {
          useStreamStore.getState().cancel();
          finalize(null, 'cancelled');
          return;
        }
        const error = toAppError(
          cause,
          (c) =>
            new StreamError(
              'interrupted',
              'The stream was interrupted.',
              useStreamStore.getState().text,
              c,
            ),
        );
        useStreamStore.getState().fail(error);
        finalize(null, 'error');
        return;
      }
      releaseController();
      if (wasReset()) {
        cancelFrame();
        return;
      }
      flushTokens();

      if (doneStats !== null && !isAborted()) {
        useStreamStore.getState().complete(doneStats);
        useCalibrationStore.getState().observe(
          activeRequest.model,
          activeRequest.messages.reduce((sum, message) => sum + message.content.length, 0),
          doneStats.promptEvalCount,
        );
        const recordId = finalize(doneStats, 'completed');
        if (didSendImages) {
          useAttachmentsStore.getState().clear();
        }
        const text = useStreamStore.getState().text;
        const services = getServices();
        if (settings.autoCopy) {
          try {
            await services.clipboard.copy(text);
          } catch {
            toasts.error('Auto-copy was blocked — this platform needs a tap.', {
              label: 'Copy result',
              onClick: () => {
                void getServices()
                  .clipboard.copy(text)
                  .catch(() => {
                    toasts.error('Copy failed — select the text and copy it manually.');
                  });
              },
            });
          }
        }
        if (settings.autoInsert && !isAborted()) {
          try {
            await services.office.insertAtCursor(markdownToPlainText(text));
            if (recordId !== null) {
              useHistoryStore.getState().markApplied(recordId, 'insert');
            }
          } catch {
            toasts.error('Auto-insert failed — use the Insert button instead.');
          }
        }
        return;
      }

      if (isAborted()) {
        useStreamStore.getState().cancel();
        finalize(null, 'cancelled');
        return;
      }

      useStreamStore
        .getState()
        .fail(
          new StreamError(
            'interrupted',
            'The connection closed before the response finished.',
            useStreamStore.getState().text,
          ),
        );
      finalize(null, 'error');
    },
    [queryClient, toasts],
  );

  const stop = useCallback((): void => {
    abortActiveGeneration();
  }, []);

  const retry = useCallback((): void => {
    if (lastInput !== null) void generate(lastInput);
  }, [generate]);

  return useMemo(() => ({ generate, stop, retry, isActive }), [generate, stop, retry, isActive]);
}
