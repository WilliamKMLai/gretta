/**
 * Generation history view (ADR-021): a flat, searchable list of past runs.
 * Opening one restores its prompt, template, context source, and result in the
 * chat view so every saved run stays independently inspectable and re-runnable.
 */
import { useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Input,
  Subtitle2,
  Text,
  ToggleButton,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import {
  ArrowDownloadRegular,
  CopyRegular,
  DeleteRegular,
  SearchRegular,
} from '@fluentui/react-icons';
import { EmptyState } from '../../components/EmptyState';
import { useAppToasts } from '../../components/toaster';
import { useStreamStore } from '../../features/ai';
import { HistoryList, historyToJson, useHistoryStore } from '../../features/history';
import { usePromptsStore } from '../../features/prompts';
import { downloadTextFile } from '../../utils/download';
import { getServices } from '../services';
import { useUiStore } from '../ui.store';

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalS,
    height: '100%',
    minHeight: 0,
  },
  headerRow: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: tokens.spacingHorizontalXS,
  },
  heading: { margin: 0 },
  spacer: { flexGrow: 1 },
  filterRow: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalXS,
  },
  searchInput: {
    flexGrow: 1,
    minWidth: 0,
  },
  scroll: { flexGrow: 1, minHeight: 0, overflowY: 'auto' },
  muted: { color: tokens.colorNeutralForeground3 },
});

function focusChatAfterOpen(): void {
  const focusTarget = (): boolean => {
    const target =
      document.querySelector<HTMLElement>('main textarea[aria-label="Prompt"]') ??
      document.querySelector<HTMLElement>('textarea[aria-label="Prompt"]') ??
      document.querySelector<HTMLElement>('main h1, main h2');
    if (target === null) return false;
    target.focus();
    return document.activeElement === target;
  };

  queueMicrotask(() => {
    if (!focusTarget()) {
      window.requestAnimationFrame(() => {
        focusTarget();
      });
    }
  });
}

export function HistoryView(): ReactElement {
  const styles = useStyles();
  const toasts = useAppToasts();
  const setView = useUiStore((state) => state.setView);
  const records = useHistoryStore((state) => state.records);
  const setActiveRecord = useHistoryStore((state) => state.setActiveRecord);
  const clearRecords = useHistoryStore((state) => state.clearRecords);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [query, setQuery] = useState('');
  const [appliedOnly, setAppliedOnly] = useState(false);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredRecords = useMemo(
    () =>
      records.filter((record) => {
        if (appliedOnly && record.applied === undefined) return false;
        if (normalizedQuery === '') return true;
        const fields = [
          record.prompt,
          record.response,
          record.templateName ?? '',
          record.model,
          record.contextExcerpt?.text ?? '',
          ...(record.sources?.map((source) => `${source.source} ${source.text}`) ?? []),
        ];
        return fields.some((field) => field.toLowerCase().includes(normalizedQuery));
      }),
    [records, appliedOnly, normalizedQuery],
  );

  const handleExportAll = (): void => {
    const dateStamp = new Date().toISOString().slice(0, 10);
    try {
      downloadTextFile(
        `gretta-history-${dateStamp}.json`,
        historyToJson(records),
        'application/json',
      );
    } catch {
      toasts.error('Download was blocked — use Copy all JSON instead.');
    }
  };

  const handleCopyAll = async (): Promise<void> => {
    try {
      await getServices().clipboard.copy(historyToJson(records));
      toasts.success('Copied history JSON to clipboard.');
    } catch {
      toasts.error('Could not copy history to clipboard.');
    }
  };

  return (
    <div className={styles.root}>
      <div className={styles.headerRow}>
        <Subtitle2 as="h2" className={styles.heading}>
          History
        </Subtitle2>
        <div className={styles.spacer} />
        {records.length === 0 ? null : (
          <>
            <Button
              appearance="subtle"
              size="small"
              icon={<ArrowDownloadRegular />}
              onClick={handleExportAll}
            >
              Export all
            </Button>
            <Button
              appearance="subtle"
              size="small"
              icon={<CopyRegular />}
              onClick={() => {
                void handleCopyAll();
              }}
            >
              Copy all JSON
            </Button>
            <Button
              appearance="subtle"
              size="small"
              icon={<DeleteRegular />}
              onClick={() => {
                setConfirmingClear(true);
              }}
            >
              Clear all
            </Button>
          </>
        )}
      </div>
      {records.length === 0 ? null : (
        <>
          <Text size={200} className={styles.muted}>
            Every generation is saved here — prompt, response, and the sources it used.
          </Text>
          <div className={styles.filterRow}>
            <Input
              className={styles.searchInput}
              type="search"
              size="small"
              aria-label="Search history"
              placeholder="Search prompts, responses, or sources…"
              contentBefore={<SearchRegular />}
              value={query}
              onChange={(_, data) => {
                setQuery(data.value);
              }}
            />
            <ToggleButton
              size="small"
              checked={appliedOnly}
              onClick={() => {
                setAppliedOnly((prev) => !prev);
              }}
            >
              Applied
            </ToggleButton>
          </div>
        </>
      )}
      <div className={styles.scroll}>
        {records.length === 0 ? (
          <EmptyState
            icon="🗂️"
            title="No generations yet"
            body="Each result you generate is saved here automatically, with the excerpts it drew on."
          />
        ) : filteredRecords.length === 0 ? (
          <Text size={200} className={styles.muted}>
            No matching generations.
          </Text>
        ) : (
          <HistoryList
            records={filteredRecords}
            onOpen={(id) => {
              // The response pane renders from the stream store, so opening a
              // record has to load it there — otherwise the pane would keep
              // showing the last live generation instead of what was clicked.
              const record = records.find((candidate) => candidate.id === id);
              if (record === undefined) return;
              setActiveRecord(id);
              useStreamStore.getState().restore(record);
              // Restore template BEFORE contextSource so ChatView's template
              // narrowing effect does not overwrite the saved contextSource.
              usePromptsStore.getState().setSelectedPrompt(record.templateId ?? null);
              useUiStore.getState().setContextSource(record.contextSource ?? 'none');
              setView('chat');
              focusChatAfterOpen();
            }}
          />
        )}
      </div>

      <Dialog
        open={confirmingClear}
        onOpenChange={(_, data) => {
          setConfirmingClear(data.open);
        }}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Clear generation history?</DialogTitle>
            <DialogContent>
              <Text>
                This permanently removes{' '}
                {records.length === 1
                  ? '1 saved generation'
                  : `all ${String(records.length)} saved generations`}{' '}
                from this device. Content already inserted into your document is not affected.
              </Text>
            </DialogContent>
            <DialogActions>
              <Button
                appearance="secondary"
                onClick={() => {
                  setConfirmingClear(false);
                }}
              >
                Cancel
              </Button>
              <Button
                appearance="primary"
                onClick={() => {
                  setConfirmingClear(false);
                  clearRecords();
                }}
              >
                Clear history
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
