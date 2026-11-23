/**
 * The main pane view (ARCHITECTURE.md §10): connection banner, prompt input
 * with context chip, machine-driven controls, the streaming response region,
 * and the result actions bar. Phase 7: Generate/Stop/Retry and Esc all drive
 * useGeneration (§11.1) — the hook owns the AbortController; the store's
 * `cancel` is only its terminal-state bookkeeping, never called from here.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Caption1,
  MessageBar,
  MessageBarBody,
  Textarea,
  makeStyles,
  mergeClasses,
  tokens,
} from '@fluentui/react-components';
import { useAppToasts } from '../../components/toaster';
import {
  AttachmentStrip,
  ConnectionBanner,
  DocumentFigureButton,
  GenerationControls,
  ImageAttachButton,
  ResponseView,
  VISION_CAPABILITY,
  describeSkippedImages,
  describeVisionProblem,
  useAttachmentsStore,
  useGeneration,
  useImageAttach,
  useSelectionFigures,
  useStreamStore,
  useVisionModel,
  type GenerationInput,
  type SelectionFigureOutcome,
} from '../../features/ai';
import { useHistoryStore } from '../../features/history';
import { ContextSourcePicker, ResultActionsBar, useDocumentActions } from '../../features/document';
import { KbBindingChip } from '../../features/knowledgebase';
import { neededVars, useSelectedPrompt } from '../../features/prompts';
import { useSettingsStore } from '../../features/settings';
import { useKeyboardShortcuts } from '../../hooks/useKeyboardShortcuts';
import { ollamaKeys } from '../../hooks/useOllamaQueries';
import type { HostInfo } from '../../services/office';
import type { OllamaModelDetails } from '../../services/ollama';
import type { ContextSource, PromptContextVar } from '../../types/domain';
import { usePaneLayout } from '../../hooks/usePaneLayout';
import { markdownToPlainText } from '../../utils/markdown';
import { formatRelativeTime } from '../../utils/time';
import { stripWordControlChars } from '../../utils/wordText';
import { getServices } from '../services';
import { useUiStore } from '../ui.store';

const ALL_SOURCES: readonly ContextSource[] = ['none', 'selection', 'paragraph', 'document'];

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalS,
    height: '100%',
    minHeight: 0, // load-bearing: lets ResponseView own the scroll region
  },
  /**
   * Short pane: the view itself scrolls and every region takes its natural
   * height, instead of a dozen fixed rows squeezing the result to nothing
   * (ADR-027). The controls stay pinned so Generate is always reachable.
   */
  rootCompact: {
    height: '100%',
    minHeight: 0,
    overflowY: 'auto',
  },
  responseCompact: {
    flexGrow: 0,
    minHeight: '8rem',
  },
  stickyControls: {
    position: 'sticky',
    bottom: 0,
    zIndex: 1,
    paddingTop: tokens.spacingVerticalXS,
    backgroundColor: tokens.colorNeutralBackground2,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  inputArea: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalXS },
  promptDescription: { color: tokens.colorNeutralForeground3 },
  chipRow: { display: 'flex', alignItems: 'center', flexWrap: 'wrap' },
  /** Drop feedback: the prompt box itself is the target, so it says so. */
  dropTarget: {
    outline: `2px dashed ${tokens.colorBrandStroke1}`,
    outlineOffset: '2px',
    borderRadius: tokens.borderRadiusMedium,
  },
  response: { flexGrow: 1, minHeight: 0 },
});

export interface ChatViewProps {
  hostInfo: HostInfo;
}

export function ChatView({ hostInfo }: ChatViewProps): ReactElement {
  const styles = useStyles();
  const toasts = useAppToasts();
  const queryClient = useQueryClient();

  const draft = useUiStore((state) => state.draft);
  const setDraft = useUiStore((state) => state.setDraft);
  const contextSource = useUiStore((state) => state.contextSource);
  const setContextSource = useUiStore((state) => state.setContextSource);
  const setView = useUiStore((state) => state.setView);

  const model = useSettingsStore((state) => state.defaultModel);
  const kbEnabled = useSettingsStore((state) => state.kbEnabled);
  const selectedPrompt = useSelectedPrompt();

  const streamText = useStreamStore((state) => state.text);
  const generation = useGeneration();

  const records = useHistoryStore((state) => state.records);
  const activeRecordId = useHistoryStore((state) => state.activeRecordId);
  const activeRecord = records.find((record) => record.id === activeRecordId) ?? null;
  const streamStatus = useStreamStore((state) => state.status);
  const { compact } = usePaneLayout();

  /**
   * True when the pane is showing a result loaded from history rather than one
   * just produced. Worth saying out loud: otherwise a restored result is
   * indistinguishable from a live one, and "generate" appears to have done
   * nothing.
   */
  const viewingPast =
    activeRecord !== null && streamStatus !== 'connecting' && streamStatus !== 'streaming'
      ? streamText === activeRecord.response && streamText !== ''
      : false;

  const descId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lastSubmittedDraft = useRef<string | null>(null);

  const actions = useDocumentActions();
  const { attachFromTransfer, attachSelectionFigures } = useImageAttach();
  const [dragging, setDragging] = useState(false);

  /*
   * Resolving images here, not in useGeneration (ADR-034).
   *
   * This view already decides which model a run uses; images are the same kind
   * of decision, and it is also where the attachment strip and its capability
   * warning are rendered. Deciding in one place means the pane cannot promise
   * to send a picture that the request then drops.
   */
  const vision = useVisionModel();

  const fetchModelDetails = async (
    name: string,
    attempted: Map<string, OllamaModelDetails | null>,
  ): Promise<OllamaModelDetails | null> => {
    if (attempted.has(name)) return attempted.get(name) ?? null;
    const key = ollamaKeys.model(name);
    const cached = queryClient.getQueryData<OllamaModelDetails>(key);
    if (cached !== undefined) {
      attempted.set(name, cached);
      return cached;
    }
    const queryState = queryClient.getQueryState(key);
    if (queryState?.status === 'error' || (queryState?.fetchFailureCount ?? 0) > 0) {
      attempted.set(name, null);
      return null;
    }
    try {
      const details = await queryClient.fetchQuery({
        queryKey: key,
        queryFn: ({ signal }) => getServices().ollama.showModel(name, signal),
        staleTime: Infinity,
        retry: false,
      });
      attempted.set(name, details);
      return details;
    } catch {
      attempted.set(name, null);
      return null;
    }
  };

  /**
   * Resolves vision capability at click time so fast clicks never race an
   * in-flight `/api/show` probe and never send unverified `images` to a
   * text-only model.
   */
  const resolveVisionForRun = async (): Promise<{
    model: string | null;
    canSendImages: boolean;
    reason: string | null;
  }> => {
    if (!vision.isResolving && (vision.canSendImages || vision.reason !== null)) {
      return {
        model: vision.model,
        canSendImages: vision.canSendImages,
        reason: vision.reason,
      };
    }

    const attempted = new Map<string, OllamaModelDetails | null>();
    if (vision.isResolving && vision.model !== null) {
      await fetchModelDetails(vision.model, attempted);
    }

    const { defaultModel, visionModel: configuredVision } = useSettingsStore.getState();
    const primary = configuredVision ?? defaultModel;
    if (primary === null) {
      return { model: null, canSendImages: false, reason: 'Pick a model first.' };
    }

    const primaryInfo = await fetchModelDetails(primary, attempted);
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
  };

  const contextOptions = useMemo<readonly ContextSource[]>(() => {
    if (selectedPrompt === null) return ALL_SOURCES;
    const fromTemplate = selectedPrompt.requires.filter(
      (variable): variable is Exclude<PromptContextVar, 'input'> => variable !== 'input',
    );
    return fromTemplate.length === 0 ? ['none'] : fromTemplate;
  }, [selectedPrompt]);

  // Keep the chip legal when the selected template narrows the options.
  useEffect(() => {
    if (!contextOptions.includes(contextSource)) {
      setContextSource(contextOptions[0] ?? 'none');
    }
  }, [contextOptions, contextSource, setContextSource]);

  /*
   * Opening a saved result restores the prompt that produced it.
   *
   * Without this, opening a record showed its response while the textarea kept
   * whatever was last typed — so every entry in history appeared to have the
   * same prompt, and the record looked like a response with no question. The
   * prompt is half of what a record *is*.
   *
   * Keyed on the record id rather than the record, so re-renders do not
   * overwrite edits: once a record is open, the draft is the user's again and
   * they may reword it before regenerating.
   */
  const loadedRecordId = useRef<string | null>(null);
  useEffect(() => {
    if (activeRecordId === null) {
      loadedRecordId.current = null;
      return;
    }
    if (loadedRecordId.current === activeRecordId) return;
    loadedRecordId.current = activeRecordId;
    if (activeRecord !== null) {
      setDraft(activeRecord.prompt);
      lastSubmittedDraft.current = activeRecord.prompt;
    }
  }, [activeRecordId, activeRecord, setDraft]);

  const usesInput =
    selectedPrompt === null || neededVars(selectedPrompt, contextSource).has('input');
  const needsInput = selectedPrompt === null || selectedPrompt.requires.includes('input');
  const promptDescription = selectedPrompt?.description.trim() ?? '';
  const active = generation.isActive;
  useSelectionFigures(contextSource === 'selection' && !active);

  useEffect(() => {
    if (contextSource !== 'selection') {
      useAttachmentsStore.getState().clearSelectionImages();
    }
  }, [contextSource]);

  const generateDisabledReason =
    model === null
      ? 'Pick a model first'
      : needsInput && draft.trim() === ''
        ? 'Write a prompt first'
        : undefined;

  const hasNonEmptyDocumentContext = async (
    needed: ReadonlySet<PromptContextVar>,
  ): Promise<boolean> => {
    const office = getServices().office;
    try {
      if (needed.has('selection')) {
        const selection = await office.getSelection();
        if (stripWordControlChars(selection.text).trim() !== '') return true;
      }
      if (needed.has('paragraph')) {
        const paragraph = await office.getParagraph();
        if (stripWordControlChars(paragraph).trim() !== '') return true;
      }
      if (needed.has('document')) {
        const doc = await office.getDocument();
        if (stripWordControlChars(doc).trim() !== '') return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  /**
   * Stages `Context: Selection` figures and resolves how staged images should
   * be handled for this run (ADR-034 / ADR-035):
   *  - Strictly honors `visionModel ?? defaultModel` — never silently switches
   *    to an unselected model.
   *  - When the selected vision/default model is confirmed vision-capable
   *    (`canSendImages`), sends `images` to that model.
   *  - When `staged.length > 0 && !canSendImages`, runs gracefully as text-only
   *    on `activeModel` (with an explicit notice in `ResponseView` and toast)
   *    whenever there is text to work from (document context, `{{input}}` draft,
   *    or `Refine` `priorResult`).
   *  - Only when there is zero text to send without the figure (e.g. a
   *    selection-only template on an empty-text figure selection) do we toast
   *    and stay cleanly in `idle`.
   */
  const prepareRunOptions = async (
    activeModel: string,
    activeDraft: string,
    options?: { isRefine?: boolean },
  ): Promise<Pick<
    GenerationInput,
    'model' | 'images' | 'visionModel' | 'hasSkippedSelectionImage' | 'imagesSkippedReason'
  > | null> => {
    if (contextSource === 'selection') {
      const outcome: SelectionFigureOutcome = await attachSelectionFigures();
      if (outcome === 'undecodable' && useAttachmentsStore.getState().images.length === 0) {
        return null;
      }
    }

    const staged = useAttachmentsStore.getState().images;
    if (staged.length === 0) {
      if (kbEnabled) {
        const effectiveVision = await resolveVisionForRun();
        return effectiveVision.canSendImages
          ? { model: activeModel, visionModel: effectiveVision.model }
          : { model: activeModel, visionModel: null };
      }
      return vision.canSendImages
        ? { model: activeModel, visionModel: vision.model }
        : { model: activeModel };
    }

    const effectiveVision = await resolveVisionForRun();
    if (effectiveVision.canSendImages) {
      return {
        model: effectiveVision.model ?? activeModel,
        images: staged.map((image) => image.dataBase64),
        visionModel: effectiveVision.model,
      };
    }

    const effectiveModel = effectiveVision.model ?? activeModel;
    const isRefine = options?.isRefine === true;
    const needed = neededVars(selectedPrompt, contextSource);
    const hasInputOrRefineText = (usesInput && activeDraft.trim() !== '') || isRefine;
    const hasDocText = hasInputOrRefineText ? false : await hasNonEmptyDocumentContext(needed);

    if (!hasInputOrRefineText && !hasDocText) {
      toasts.info(
        effectiveVision.reason ??
          `${effectiveModel} can't read images — select a vision model in Settings to include figures.`,
      );
      return null;
    }

    toasts.info(`${activeModel} can't read images — answering without the figure.`);
    return {
      model: activeModel,
      visionModel: null,
      imagesSkippedReason: describeSkippedImages(effectiveModel),
      ...(needed.has('selection') ? { hasSkippedSelectionImage: true } : {}),
    };
  };

  const handleGenerate = async (): Promise<void> => {
    if (active) return;
    if (generateDisabledReason !== undefined || model === null) {
      if (generateDisabledReason !== undefined) toasts.info(generateDisabledReason);
      return;
    }
    const runOptions = await prepareRunOptions(model, draft);
    if (runOptions === null) return;
    lastSubmittedDraft.current = draft;
    await generation.generate({
      template: selectedPrompt,
      draft,
      contextSource,
      ...runOptions,
    });
  };

  /**
   * "Refine" is a NEW single-shot run seeded with the previous output, not an
   * appended chat turn (ADR-021): it produces its own record with its own
   * sources, so provenance never blurs across runs.
   */
  const handleRefine = async (): Promise<void> => {
    if (active || model === null || streamText === '') return;
    if (draft.trim() === '' || draft === lastSubmittedDraft.current) {
      if (draft !== '') {
        setDraft('');
      }
      lastSubmittedDraft.current = null;
      textareaRef.current?.focus();
      textareaRef.current?.select();
      toasts.info('Type how to change the result, then press Refine');
      return;
    }
    const runOptions = await prepareRunOptions(model, draft, { isRefine: true });
    if (runOptions === null) return;
    lastSubmittedDraft.current = draft;
    await generation.generate({
      template: selectedPrompt,
      draft,
      contextSource,
      priorResult: streamText,
      ...runOptions,
    });
  };

  // The handlers are async now (they may read a figure out of the selection
  // first); these call sites all expect a plain void callback.
  const startGenerate = (): void => {
    void handleGenerate();
  };
  const startRefine = (): void => {
    void handleRefine();
  };

  useKeyboardShortcuts({
    onGenerate: startGenerate,
    onStop: generation.stop,
    ...(streamText === ''
      ? {}
      : {
          onCopy: () => {
            void actions.copy(streamText);
          },
          onInsert: () => {
            void actions.insertAtCursor(markdownToPlainText(streamText)).then((ok) => {
              if (ok && activeRecord !== null) {
                useHistoryStore.getState().markApplied(activeRecord.id, 'insert');
              }
            });
          },
        }),
  });

  return (
    <div className={mergeClasses(styles.root, compact && styles.rootCompact)}>
      <ConnectionBanner
        platform={hostInfo.platform}
        onOpenSettings={() => {
          setView('settings');
        }}
      />
      {viewingPast ? (
        <MessageBar intent="info" layout="multiline">
          <MessageBarBody>
            Showing a saved result from {formatRelativeTime(activeRecord?.createdAt ?? '')}.
          </MessageBarBody>
        </MessageBar>
      ) : null}
      <div className={styles.inputArea}>
        {promptDescription !== '' ? (
          <Caption1 id={descId} className={styles.promptDescription}>
            {promptDescription}
          </Caption1>
        ) : null}
        <Textarea
          ref={(node: HTMLTextAreaElement | null) => {
            textareaRef.current = node;
          }}
          className={dragging ? styles.dropTarget : undefined}
          aria-label="Prompt"
          aria-describedby={promptDescription !== '' ? descId : undefined}
          placeholder={
            usesInput
              ? 'Ask anything, or pick a prompt template…'
              : 'Runs directly on your selection/paragraph — or type how to refine an existing result…'
          }
          value={draft}
          rows={compact ? 2 : 3}
          resize="vertical"
          onChange={(_, data) => {
            setDraft(data.value);
          }}
          /*
           * Paste and drop are handled here rather than on the whole pane so
           * they cannot swallow a paste meant for another field. Both defer to
           * the default when the payload holds no image: pasting text into the
           * prompt box must keep working, and `preventDefault` runs only once
           * an image has actually been found.
           */
          onPaste={(event) => {
            const { clipboardData } = event;
            if (Array.from(clipboardData.files).every((file) => !file.type.startsWith('image/'))) {
              return;
            }
            event.preventDefault();
            void attachFromTransfer(clipboardData);
          }}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => {
            setDragging(false);
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            setDragging(false);
            void attachFromTransfer(event.dataTransfer);
          }}
        />
        <AttachmentStrip
          onOpenSettings={() => {
            setView('settings');
          }}
        />
        <div className={styles.chipRow}>
          <ContextSourcePicker
            value={contextSource}
            options={contextOptions}
            onChange={setContextSource}
          />
          {kbEnabled && (
            <KbBindingChip
              onManage={() => {
                setView('knowledge-base');
              }}
            />
          )}
          <ImageAttachButton disabled={active} />
          <DocumentFigureButton available={hostInfo.available} disabled={active} />
        </div>
      </div>
      <div className={compact ? styles.stickyControls : undefined}>
        <GenerationControls
          onGenerate={startGenerate}
          onStop={generation.stop}
          generateDisabledReason={generateDisabledReason}
        />
      </div>
      <div className={mergeClasses(styles.response, compact && styles.responseCompact)}>
        <ResponseView onRetry={generation.retry} compact={compact} />
      </div>
      <ResultActionsBar
        text={streamText}
        record={activeRecord}
        onRefine={startRefine}
        refineDisabled={active}
        compact={compact}
      />
    </div>
  );
}
