/**
 * Streaming response area (ARCHITECTURE.md §10). Pre-wrapped plain text with
 * auto-scroll that yields to the user: while they're pinned to the bottom new
 * tokens keep the view pinned; once they scroll up we stop yanking until they
 * return. Screen readers get a debounced polite live region (a snapshot every
 * ~2 s while streaming + a final announcement) — never per-token chatter.
 *
 * When the knowledge base contributed context (ADR-020, ADR-036), the excerpts
 * that were actually sent are listed underneath as interactive Sources
 * disclosures with file + page/paragraph, verbatim chunk text, 1-click excerpt
 * copy, and lazy figure crop previews.
 */
import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  Spinner,
  Text,
  makeStyles,
  mergeClasses,
  tokens,
} from '@fluentui/react-components';
import {
  ArrowClockwiseRegular,
  ChevronDownRegular,
  ChevronRightRegular,
  CopyRegular,
  DocumentTextRegular,
} from '@fluentui/react-icons';
import { getServices } from '../../../app/services';
import { EmptyState } from '../../../components/EmptyState';
import { ErrorBanner } from '../../../components/ErrorBanner';
import { useAppToasts } from '../../../components/toaster';
import type { FigureImage, RetrievedChunk } from '../../../types/knowledgebase';
import { formatChunkCitation } from '../../../utils/citations';
import { describeBudget } from '../context/budget';
import { MarkdownView } from './MarkdownView';
import { useStreamStore } from '../stream.store';

const ANNOUNCE_INTERVAL_MS = 2_000;
const STICK_THRESHOLD_PX = 32;

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0, // load-bearing: lets this flex child shrink so the scroll region engages
    height: '100%',
    gap: tokens.spacingVerticalS,
  },
  scroll: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: tokens.spacingHorizontalM,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  empty: {
    flexGrow: 1,
    borderRadius: tokens.borderRadiusLarge,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  emptyIcon: {
    display: 'grid',
    placeItems: 'center',
    width: '36px',
    height: '36px',
    fontSize: '20px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground2,
  },
  /**
   * Compact pane: the parent scrolls, so this must size to its content and be
   * unable to shrink. Turning off the scroll while leaving `height: 100%` on
   * the root made the text paint outside a still-constrained box and land on
   * top of the Sources list below it (ADR-027).
   */
  rootCompact: {
    height: 'auto',
    flexShrink: 0,
  },
  notice: { flexShrink: 0 },
  scrollCompact: {
    flexGrow: 0,
    flexShrink: 0,
    overflowY: 'visible',
  },
  text: {
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    userSelect: 'text',
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
  },
  statusRow: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalS,
    color: tokens.colorNeutralForeground3,
  },
  sources: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXXS,
    paddingTop: tokens.spacingVerticalXS,
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  sourceItem: {
    color: tokens.colorNeutralForeground3,
    overflowWrap: 'anywhere',
  },
  sourceEntry: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXXS,
  },
  sourceToggle: {
    justifyContent: 'flex-start',
    textAlign: 'left',
    paddingLeft: tokens.spacingHorizontalXS,
    paddingRight: tokens.spacingHorizontalXS,
    color: tokens.colorNeutralForeground3,
    overflowWrap: 'anywhere',
  },
  sourceBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXS,
    padding: tokens.spacingHorizontalS,
    marginLeft: tokens.spacingHorizontalM,
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: tokens.colorNeutralBackground1,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  sourceExcerpt: {
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    userSelect: 'text',
    color: tokens.colorNeutralForeground2,
  },
  sourceActions: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spacingHorizontalXS,
  },
  figurePreview: {
    maxWidth: '100%',
    maxHeight: '14rem',
    objectFit: 'contain',
    borderRadius: tokens.borderRadiusSmall,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    backgroundColor: tokens.colorNeutralBackground2,
  },
  visuallyHidden: {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap',
  },
});

function formatSourceLabel(chunk: RetrievedChunk, index: number): string {
  return `[${String(index + 1)}] ${formatChunkCitation(chunk)}`;
}

interface SourceDisclosureProps {
  chunk: RetrievedChunk;
  index: number;
}

function SourceDisclosure({ chunk, index }: SourceDisclosureProps): ReactElement {
  const styles = useStyles();
  const toasts = useAppToasts();
  const [open, setOpen] = useState(false);
  const [figureState, setFigureState] = useState<'idle' | 'loading' | 'loaded'>('idle');
  const [figureImage, setFigureImage] = useState<FigureImage | null>(null);
  const loadedRef = useRef(false);

  const figure = chunk.figure;

  useEffect(() => {
    if (!open || figure === undefined || loadedRef.current) return undefined;
    const controller = new AbortController();
    setFigureState('loading');
    void getServices()
      .kb.getFigure(chunk.collectionId, figure.id, '', controller.signal)
      .then(
        (image) => {
          if (controller.signal.aborted) return;
          loadedRef.current = true;
          setFigureImage(image);
          setFigureState('loaded');
        },
        () => {
          if (controller.signal.aborted) return;
          loadedRef.current = true;
          setFigureImage(null);
          setFigureState('loaded');
        },
      );
    return () => {
      controller.abort();
    };
  }, [open, figure, chunk.collectionId]);

  const handleCopyExcerpt = async (): Promise<void> => {
    try {
      await getServices().clipboard.copy(chunk.text);
      toasts.success('Copied excerpt');
    } catch {
      toasts.error('Could not copy excerpt.');
    }
  };

  const label = formatSourceLabel(chunk, index);

  return (
    <div className={styles.sourceEntry}>
      <Button
        appearance="subtle"
        size="small"
        className={styles.sourceToggle}
        icon={open ? <ChevronDownRegular /> : <ChevronRightRegular />}
        aria-expanded={open}
        onClick={() => {
          setOpen((prev) => !prev);
        }}
      >
        {label}
      </Button>
      {open ? (
        <div className={styles.sourceBody}>
          <Text size={200} className={styles.sourceExcerpt}>
            {chunk.text}
          </Text>
          {figure === undefined ? null : figureState === 'loading' ? (
            <Spinner size="extra-tiny" label="Loading figure…" />
          ) : figureImage !== null ? (
            <img
              className={styles.figurePreview}
              src={`data:${figureImage.mediaType};base64,${figureImage.dataBase64}`}
              alt={figure.caption !== '' ? figure.caption : `Figure from ${chunk.source}`}
            />
          ) : figureState === 'loaded' ? (
            <Caption1 className={styles.sourceItem}>Figure preview unavailable.</Caption1>
          ) : null}
          <div className={styles.sourceActions}>
            <Button
              appearance="subtle"
              size="small"
              icon={<CopyRegular />}
              onClick={() => {
                void handleCopyExcerpt();
              }}
            >
              Copy excerpt
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export interface ResponseViewProps {
  /** Short pane: the parent owns scrolling, so this must not nest its own. */
  compact?: boolean;
  /** Wired to useGeneration.retry — shown on stream interruption (§11.1). */
  onRetry?: (() => void) | undefined;
}

export function ResponseView({ onRetry, compact = false }: ResponseViewProps = {}): ReactElement {
  const styles = useStyles();
  const status = useStreamStore((state) => state.status);
  const text = useStreamStore((state) => state.text);
  const stats = useStreamStore((state) => state.stats);
  const error = useStreamStore((state) => state.error);
  const request = useStreamStore((state) => state.request);
  const sources = useStreamStore((state) => state.sources);
  const budget = useStreamStore((state) => state.budget);
  const imagesSkippedReason = useStreamStore((state) => state.imagesSkippedReason);
  const budgetNote = budget === null ? null : describeBudget(budget);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const textRef = useRef(text);
  textRef.current = text;

  useEffect(() => {
    stickRef.current = true;
  }, [request]);

  useEffect(() => {
    if (status === 'idle' || status === 'connecting') {
      stickRef.current = true;
    }
  }, [status]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el !== null && stickRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [text, request]);

  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (status === 'streaming') {
      const id = window.setInterval(() => {
        setAnnouncement(`Generating — ${String(textRef.current.length)} characters so far.`);
      }, ANNOUNCE_INTERVAL_MS);
      return () => {
        window.clearInterval(id);
      };
    }
    if (status === 'connecting') {
      setAnnouncement('Contacting model…');
    } else if (status === 'completed') {
      setAnnouncement(
        stats === null
          ? 'Response complete.'
          : `Response complete — ${String(stats.evalCount)} tokens.`,
      );
    } else if (status === 'cancelled') {
      setAnnouncement('Generation stopped — partial result kept.');
    } else if (status === 'error') {
      setAnnouncement('Generation failed.');
    } else {
      setAnnouncement('');
    }
    return undefined;
  }, [status, stats]);

  return (
    <div className={mergeClasses(styles.root, status !== 'idle' && compact && styles.rootCompact)}>
      {status === 'idle' ? (
        <div className={styles.empty}>
          <EmptyState
            icon={
              <span className={styles.emptyIcon}>
                <DocumentTextRegular />
              </span>
            }
            title="Ready when you are"
            body="Pick a model, write a prompt, and press ⌘/Ctrl+Enter."
          />
        </div>
      ) : (
        <>
          {status === 'connecting' ? (
            <div className={styles.statusRow}>
              <Spinner size="extra-tiny" />
              <Text size={200}>Contacting model…</Text>
            </div>
          ) : status === 'streaming' ? (
            <div className={styles.statusRow}>
              <Spinner size="extra-tiny" />
              <Text size={200}>Generating…</Text>
            </div>
          ) : status === 'cancelled' ? (
            <Text size={200} className={styles.statusRow}>
              Stopped — partial result kept.
            </Text>
          ) : status === 'completed' && stats !== null ? (
            <Text size={200} className={styles.statusRow}>
              {stats.evalCount} tokens · {stats.tokensPerSecond} tok/s ·{' '}
              {(stats.totalDurationMs / 1000).toFixed(1)} s
            </Text>
          ) : null}
          {status === 'error' ? (
            <>
              <ErrorBanner error={error} title="Generation failed" />
              {onRetry === undefined ? null : (
                <div>
                  <Button size="small" icon={<ArrowClockwiseRegular />} onClick={onRetry}>
                    Retry
                  </Button>
                </div>
              )}
            </>
          ) : null}
          <div
            ref={scrollRef}
            className={mergeClasses(styles.scroll, compact && styles.scrollCompact)}
            onScroll={(event) => {
              const el = event.currentTarget;
              stickRef.current =
                el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
            }}
          >
            {/* While tokens are still arriving the text is mid-syntax, so render
                it raw and format once the run has settled (ADR-026). */}
            {status === 'completed' || status === 'cancelled' ? (
              <MarkdownView text={text} />
            ) : (
              <div className={styles.text}>{text}</div>
            )}
          </div>
          {imagesSkippedReason === null ? null : (
            <MessageBar className={styles.notice} intent="info" layout="multiline">
              <MessageBarBody>{imagesSkippedReason}</MessageBarBody>
            </MessageBar>
          )}
          {budgetNote === null ? null : (
            /*
             * Pinned and multiline. The note names every dropped source, so it runs
             * to several lines; left shrinkable in a column that has run out of
             * room, it clipped its own height and painted over the Sources list
             * beneath — the same defect `rootCompact` above was written to fix,
             * reappearing on a sibling nobody had pinned.
             */
            <MessageBar className={styles.notice} intent="warning" layout="multiline">
              <MessageBarBody>{budgetNote}</MessageBarBody>
            </MessageBar>
          )}
          {budget === null || budgetNote !== null || budget.usagePct < 70 ? null : (
            <Text size={200} className={styles.sourceItem}>
              Context used: about {budget.usagePct}% of the available window.
            </Text>
          )}
          {sources.length === 0 ? null : (
            <div className={styles.sources}>
              <Text size={200} weight="semibold">
                Sources
              </Text>
              {sources.map((chunk, index) => (
                <SourceDisclosure
                  key={`${chunk.collectionId}:${chunk.source}:${String(index)}`}
                  chunk={chunk}
                  index={index}
                />
              ))}
            </div>
          )}
        </>
      )}
      <div aria-live="polite" role="status" className={styles.visuallyHidden}>
        {announcement}
      </div>
    </div>
  );
}
