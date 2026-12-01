/**
 * The main pane view (ARCHITECTURE.md §10): connection banner, prompt input
 * with context chip, machine-driven controls, the streaming response region,
 * and the result actions bar. Generate/Stop/Retry and Esc all drive
 * `useGeneration` (§11.1), which owns context capture, vision routing, and the
 * `AbortController`.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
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
  useAttachmentsStore,
  useGeneration,
  useImageAttach,
  useSelectionFigures,
  useStreamStore,
} from '../../features/ai';
import { useHistoryStore } from '../../features/history';
import { ContextSourcePicker, ResultActionsBar, useDocumentActions } from '../../features/document';
import { KbBindingChip } from '../../features/knowledgebase';
import { neededVars, useSelectedPrompt } from '../../features/prompts';
import { useSettingsStore } from '../../features/settings';
import { useKeyboardShortcuts } from '../../hooks/useKeyboardShortcuts';
import type { HostInfo } from '../../services/office';
import type { ContextSource, PromptContextVar } from '../../types/domain';
import { usePaneLayout } from '../../hooks/usePaneLayout';
import { markdownToPlainText } from '../../utils/markdown';
import { formatRelativeTime } from '../../utils/time';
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
  controls: { flexShrink: 0 },
  stickyControls: {
    position: 'sticky',
    bottom: 0,
    zIndex: 1,
    paddingBlock: tokens.spacingVerticalXS,
    backgroundColor: tokens.colorNeutralBackground2,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  inputArea: {
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    gap: tokens.spacingVerticalXS,
    padding: tokens.spacingHorizontalS,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusLarge,
  },
  promptDescription: { color: tokens.colorNeutralForeground3 },
  chipRow: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    columnGap: tokens.spacingHorizontalXXS,
  },
  /** Drop feedback: the prompt box itself is the target, so it says so. */
  dropTarget: {
    outline: `2px dashed ${tokens.colorBrandStroke1}`,
    outlineOffset: '2px',
    borderRadius: tokens.borderRadiusMedium,
  },
  response: { flexGrow: 1, minHeight: 0 },
  resultActions: { flexShrink: 0 },
});

export interface ChatViewProps {
  hostInfo: HostInfo;
}

export function ChatView({ hostInfo }: ChatViewProps): ReactElement {
  const styles = useStyles();
  const toasts = useAppToasts();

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
  const { attachFromTransfer } = useImageAttach();
  const [dragging, setDragging] = useState(false);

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
   * Opening a saved result restores the prompt that produced it, keyed on the
   * record id so subsequent user edits are not overwritten on re-render.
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

  const handleGenerate = async (): Promise<void> => {
    if (active) return;
    if (generateDisabledReason !== undefined || model === null) {
      if (generateDisabledReason !== undefined) toasts.info(generateDisabledReason);
      return;
    }
    const prevRequest = useStreamStore.getState().request;
    await generation.generate({
      template: selectedPrompt,
      draft,
      contextSource,
      model,
    });
    const nextRequest = useStreamStore.getState().request;
    if (nextRequest !== null && nextRequest !== prevRequest) {
      lastSubmittedDraft.current = draft;
    }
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
    const prevRequest = useStreamStore.getState().request;
    await generation.generate({
      template: selectedPrompt,
      draft,
      contextSource,
      model,
      priorResult: streamText,
    });
    const nextRequest = useStreamStore.getState().request;
    if (nextRequest !== null && nextRequest !== prevRequest) {
      lastSubmittedDraft.current = draft;
    }
  };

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
      <div className={mergeClasses(styles.controls, compact && styles.stickyControls)}>
        <GenerationControls
          compact={compact}
          onGenerate={startGenerate}
          onStop={generation.stop}
          generateDisabledReason={generateDisabledReason}
        />
      </div>
      <div className={mergeClasses(styles.response, compact && styles.responseCompact)}>
        <ResponseView onRetry={generation.retry} compact={compact} />
      </div>
      {streamText !== '' ? (
        <div className={styles.resultActions}>
          <ResultActionsBar
            text={streamText}
            record={activeRecord}
            onRefine={startRefine}
            refineDisabled={active}
            compact={compact}
          />
        </div>
      ) : null}
    </div>
  );
}
