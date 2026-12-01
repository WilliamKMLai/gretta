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

interface ActionSpec {
  id: string;
  label: string;
  compactLabel?: string;
  tooltip: string;
  icon: ReactElement;
  shortcuts?: string;
  inlineInCompact?: boolean;
  disabled?: boolean;
  visible?: boolean;
  onClick: () => void;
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

  const actionSpecs: readonly ActionSpec[] = [
    {
      id: 'copy',
      label: 'Copy',
      tooltip: 'Copy Markdown (⌘/Ctrl+Shift+C)',
      icon: <CopyRegular />,
      shortcuts: COPY_SHORTCUTS,
      inlineInCompact: true,
      onClick: () => {
        void actions.copy(text);
      },
    },
    {
      id: 'replace',
      label: 'Replace',
      compactLabel: 'Replace selection',
      tooltip: 'Replace selected text in Word with plain text',
      icon: <ClipboardTextEditRegular />,
      onClick: () => {
        applyToDocument('replace');
      },
    },
    {
      id: 'replace-tracked',
      label: 'Replace (tracked change)',
      tooltip: 'Replace selected text in Word as a tracked change',
      icon: <TextEditStyleRegular />,
      visible: actions.trackedChangesSupported,
      onClick: () => {
        applyToDocument('replace-tracked');
      },
    },
    {
      id: 'refine',
      label: 'Refine',
      tooltip: 'Write how to change it, then refine — this starts a new generation',
      icon: <ArrowSyncRegular />,
      disabled: refineDisabled,
      onClick: onRefine,
    },
    {
      id: 'insert',
      label: 'Insert',
      tooltip: 'Insert plain text at cursor / after selection (⌘/Ctrl+Shift+I)',
      icon: <InsertRegular />,
      shortcuts: INSERT_SHORTCUTS,
      inlineInCompact: true,
      onClick: () => {
        applyToDocument('insert');
      },
    },
    {
      id: 'append',
      label: 'Append to end of document',
      tooltip: 'Append plain text to the end of the document',
      icon: <DocumentAddRegular />,
      onClick: () => {
        applyToDocument('append');
      },
    },
    {
      id: 'comment',
      label: 'Comment',
      tooltip: 'Add as a Word comment on selection',
      icon: <CommentAddRegular />,
      visible: actions.commentsSupported,
      onClick: () => {
        applyToDocument('comment');
      },
    },
  ];

  const exportItems = [
    {
      id: 'export-md',
      label: 'Markdown (.md)',
      compactLabel: 'Export Markdown (.md)',
      onClick: exportMarkdown,
    },
    {
      id: 'export-json',
      label: 'JSON (.json)',
      compactLabel: 'Export JSON (.json)',
      onClick: exportJson,
    },
  ] as const;

  const visibleActions = actionSpecs.filter((item) => item.visible !== false);

  const renderButton = (item: ActionSpec): ReactElement => (
    <Tooltip key={item.id} content={item.tooltip} relationship="description" withArrow>
      <Button
        size="small"
        icon={item.icon}
        disabled={disabled || item.disabled === true}
        {...(item.shortcuts !== undefined ? { 'aria-keyshortcuts': item.shortcuts } : {})}
        onClick={item.onClick}
      >
        {item.label}
      </Button>
    </Tooltip>
  );

  const renderMenuItem = (item: ActionSpec): ReactElement => (
    <Tooltip key={item.id} content={item.tooltip} relationship="description" withArrow>
      <MenuItem icon={item.icon} disabled={item.disabled === true} onClick={item.onClick}>
        {item.compactLabel ?? item.label}
      </MenuItem>
    </Tooltip>
  );

  // Short pane: keep Copy and Insert inline and collapse secondary actions into More (ADR-027).
  if (compact) {
    const inlineActions = visibleActions.filter((item) => item.inlineInCompact === true);
    const overflowActions = visibleActions.filter((item) => item.inlineInCompact !== true);
    return (
      <Toolbar className={styles.root} size="small" aria-label="Result actions">
        {inlineActions.map(renderButton)}
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <MenuButton size="small" icon={<MoreHorizontalRegular />} disabled={disabled}>
              More
            </MenuButton>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              {overflowActions.map(renderMenuItem)}
              {exportItems.map((item) => (
                <MenuItem key={item.id} icon={<ArrowDownloadRegular />} onClick={item.onClick}>
                  {item.compactLabel}
                </MenuItem>
              ))}
            </MenuList>
          </MenuPopover>
        </Menu>
      </Toolbar>
    );
  }

  return (
    <Toolbar className={styles.root} size="small" aria-label="Result actions">
      {visibleActions.map(renderButton)}
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <MenuButton size="small" icon={<ArrowDownloadRegular />} disabled={disabled}>
            Export
          </MenuButton>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {exportItems.map((item) => (
              <MenuItem key={item.id} onClick={item.onClick}>
                {item.label}
              </MenuItem>
            ))}
          </MenuList>
        </MenuPopover>
      </Menu>
    </Toolbar>
  );
}
