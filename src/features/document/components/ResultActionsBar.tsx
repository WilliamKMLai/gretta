/**
 * Result actions (ARCHITECTURE.md §10): Copy · Replace · Replace (tracked change)
 * · Insert · Append · Refine · Comment (runtime-gated on WordApi 1.4) · Export ▾
 * (Markdown/JSON). Everything is disabled until there's a result; partial text
 * from cancelled/error runs counts (§9 — partial output stays usable).
 */
import type { ReactElement } from 'react';
import {
  Button,
  Menu,
  MenuButton,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Toolbar,
  Tooltip,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import {
  ArrowDownloadRegular,
  ArrowSyncRegular,
  ClipboardTextEditRegular,
  CommentAddRegular,
  CopyRegular,
  DocumentAddRegular,
  InsertRegular,
  MoreHorizontalRegular,
  TextEditStyleRegular,
} from '@fluentui/react-icons';
import type { GenerationRecord } from '../../../types/domain';
import { downloadTextFile } from '../../../utils/download';
import { markdownToPlainText } from '../../../utils/markdown';
import { exportFilename, recordToJson, recordToMarkdown, useHistoryStore } from '../../history';
import { useDocumentActions } from '../useDocumentActions';

const COPY_SHORTCUTS = 'Control+Shift+C Meta+Shift+C';
const INSERT_SHORTCUTS = 'Control+Shift+I Meta+Shift+I';

const COPY_TOOLTIP = 'Copy Markdown (⌘/Ctrl+Shift+C)';
const INSERT_TOOLTIP = 'Insert plain text at cursor / after selection (⌘/Ctrl+Shift+I)';
const REPLACE_TOOLTIP = 'Replace selected text in Word with plain text';
const REPLACE_TRACKED_TOOLTIP = 'Replace selected text in Word as a tracked change';
const APPEND_TOOLTIP = 'Append plain text to the end of the document';
const COMMENT_TOOLTIP = 'Add as a Word comment on selection';
const REFINE_TOOLTIP = 'Write how to change it, then refine — this starts a new generation';

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spacingHorizontalXS,
    padding: 0,
  },
});

export interface ResultActionsBarProps {
  /** The current result (partial or complete); empty disables everything. */
  text: string;
  /** Record backing the shown result; null when there is nothing to export. */
  record: GenerationRecord | null;
  /** Starts a new run seeded with this result (ADR-021). */
  onRefine: () => void;
  refineDisabled: boolean;
  /** Short pane: collapse the secondary actions into a menu (ADR-027). */
  compact?: boolean;
}

export function ResultActionsBar({
  text,
  record,
  onRefine,
  refineDisabled,
  compact = false,
}: ResultActionsBarProps): ReactElement {
  const styles = useStyles();
  const actions = useDocumentActions();
  const disabled = text === '';
  const date = new Date().toISOString().slice(0, 10);

  const exportMarkdown = (): void => {
    if (record === null) {
      downloadTextFile(`gretta-result-${date}.md`, `${text}\n`, 'text/markdown');
      return;
    }
    downloadTextFile(exportFilename(record, 'md'), recordToMarkdown(record), 'text/markdown');
  };

  const exportJson = (): void => {
    if (record === null) {
      downloadTextFile(
        `gretta-result-${date}.json`,
        `${JSON.stringify({ text, exportedAt: new Date().toISOString() }, null, 2)}\n`,
        'application/json',
      );
    } else {
      downloadTextFile(exportFilename(record, 'json'), recordToJson(record), 'application/json');
    }
  };

  /**
   * Applying a result to the document is worth remembering: history then shows
   * what actually made it into the file, not just what was generated (ADR-021).
   */
  const applyToDocument = (
    kind: 'insert' | 'replace' | 'replace-tracked' | 'append' | 'comment',
  ): void => {
    // Word receives plain text (§13.1), so Markdown syntax is resolved to
    // readable prose first — otherwise a manuscript gets literal `**bold**`
    // and `## Heading` (ADR-026).
    const forDocument = markdownToPlainText(text);
    const run =
      kind === 'replace'
        ? actions.replaceSelection(forDocument)
        : kind === 'replace-tracked'
          ? actions.replaceSelectionTracked(forDocument)
          : kind === 'comment'
            ? actions.comment(forDocument)
            : kind === 'append'
              ? actions.appendText(forDocument)
              : actions.insertAtCursor(forDocument);
    const appliedKind = kind === 'replace-tracked' ? 'replace' : kind;
    void run.then((ok) => {
      if (ok && record !== null) useHistoryStore.getState().markApplied(record.id, appliedKind);
    });
  };

  /**
   * Short pane: six+ buttons wrap onto multiple rows and cost vertical space
   * that the result needs more (ADR-027). Copy and Insert stay inline — they
   * are the ones people reach for — and the rest move into a menu.
   */
  if (compact) {
    return (
      <Toolbar className={styles.root} size="small" aria-label="Result actions">
        <Tooltip content={COPY_TOOLTIP} relationship="description" withArrow>
          <Button
            size="small"
            icon={<CopyRegular />}
            disabled={disabled}
            aria-keyshortcuts={COPY_SHORTCUTS}
            onClick={() => {
              void actions.copy(text);
            }}
          >
            Copy
          </Button>
        </Tooltip>
        <Tooltip content={INSERT_TOOLTIP} relationship="description" withArrow>
          <Button
            size="small"
            icon={<InsertRegular />}
            disabled={disabled}
            aria-keyshortcuts={INSERT_SHORTCUTS}
            onClick={() => {
              applyToDocument('insert');
            }}
          >
            Insert
          </Button>
        </Tooltip>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <MenuButton size="small" icon={<MoreHorizontalRegular />} disabled={disabled}>
              More
            </MenuButton>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <Tooltip content={REPLACE_TOOLTIP} relationship="description" withArrow>
                <MenuItem
                  icon={<ClipboardTextEditRegular />}
                  onClick={() => {
                    applyToDocument('replace');
                  }}
                >
                  Replace selection
                </MenuItem>
              </Tooltip>
              {actions.trackedChangesSupported ? (
                <Tooltip content={REPLACE_TRACKED_TOOLTIP} relationship="description" withArrow>
                  <MenuItem
                    icon={<TextEditStyleRegular />}
                    onClick={() => {
                      applyToDocument('replace-tracked');
                    }}
                  >
                    Replace (tracked change)
                  </MenuItem>
                </Tooltip>
              ) : null}
              <Tooltip content={APPEND_TOOLTIP} relationship="description" withArrow>
                <MenuItem
                  icon={<DocumentAddRegular />}
                  onClick={() => {
                    applyToDocument('append');
                  }}
                >
                  Append to end of document
                </MenuItem>
              </Tooltip>
              <Tooltip content={REFINE_TOOLTIP} relationship="description" withArrow>
                <MenuItem icon={<ArrowSyncRegular />} disabled={refineDisabled} onClick={onRefine}>
                  Refine
                </MenuItem>
              </Tooltip>
              {actions.commentsSupported ? (
                <Tooltip content={COMMENT_TOOLTIP} relationship="description" withArrow>
                  <MenuItem
                    icon={<CommentAddRegular />}
                    onClick={() => {
                      applyToDocument('comment');
                    }}
                  >
                    Comment
                  </MenuItem>
                </Tooltip>
              ) : null}
              <MenuItem icon={<ArrowDownloadRegular />} onClick={exportMarkdown}>
                Export Markdown (.md)
              </MenuItem>
              <MenuItem icon={<ArrowDownloadRegular />} onClick={exportJson}>
                Export JSON (.json)
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </Toolbar>
    );
  }

  return (
    <Toolbar className={styles.root} size="small" aria-label="Result actions">
      <Tooltip content={COPY_TOOLTIP} relationship="description" withArrow>
        <Button
          size="small"
          icon={<CopyRegular />}
          disabled={disabled}
          aria-keyshortcuts={COPY_SHORTCUTS}
          onClick={() => {
            void actions.copy(text);
          }}
        >
          Copy
        </Button>
      </Tooltip>
      <Tooltip content={REPLACE_TOOLTIP} relationship="description" withArrow>
        <Button
          size="small"
          icon={<ClipboardTextEditRegular />}
          disabled={disabled}
          onClick={() => {
            applyToDocument('replace');
          }}
        >
          Replace
        </Button>
      </Tooltip>
      {actions.trackedChangesSupported ? (
        <Tooltip content={REPLACE_TRACKED_TOOLTIP} relationship="description" withArrow>
          <Button
            size="small"
            icon={<TextEditStyleRegular />}
            disabled={disabled}
            onClick={() => {
              applyToDocument('replace-tracked');
            }}
          >
            Replace (tracked change)
          </Button>
        </Tooltip>
      ) : null}
      <Tooltip content={REFINE_TOOLTIP} relationship="description" withArrow>
        <Button
          size="small"
          icon={<ArrowSyncRegular />}
          disabled={disabled || refineDisabled}
          onClick={onRefine}
        >
          Refine
        </Button>
      </Tooltip>
      <Tooltip content={INSERT_TOOLTIP} relationship="description" withArrow>
        <Button
          size="small"
          icon={<InsertRegular />}
          disabled={disabled}
          aria-keyshortcuts={INSERT_SHORTCUTS}
          onClick={() => {
            applyToDocument('insert');
          }}
        >
          Insert
        </Button>
      </Tooltip>
      <Tooltip content={APPEND_TOOLTIP} relationship="description" withArrow>
        <Button
          size="small"
          icon={<DocumentAddRegular />}
          disabled={disabled}
          onClick={() => {
            applyToDocument('append');
          }}
        >
          Append to end of document
        </Button>
      </Tooltip>
      {actions.commentsSupported ? (
        <Tooltip content={COMMENT_TOOLTIP} relationship="description" withArrow>
          <Button
            size="small"
            icon={<CommentAddRegular />}
            disabled={disabled}
            onClick={() => {
              applyToDocument('comment');
            }}
          >
            Comment
          </Button>
        </Tooltip>
      ) : null}
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <MenuButton size="small" icon={<ArrowDownloadRegular />} disabled={disabled}>
            Export
          </MenuButton>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            <MenuItem onClick={exportMarkdown}>Markdown (.md)</MenuItem>
            <MenuItem onClick={exportJson}>JSON (.json)</MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>
    </Toolbar>
  );
}
