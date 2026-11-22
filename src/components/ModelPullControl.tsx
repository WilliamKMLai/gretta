/**
 * Reusable 1-click model download control with live progress, cancellation,
 * retryable error feedback, and explicit ADR-028 outbound-download disclosure.
 *
 * Purely props-driven so `src/components/` stays free of `hooks/`, `services/`,
 * and `features/` imports (ARCHITECTURE.md §5.2).
 */
import { useId } from 'react';
import type { ReactElement } from 'react';
import { Button, Caption1, ProgressBar, makeStyles, tokens } from '@fluentui/react-components';
import { ArrowDownloadRegular } from '@fluentui/react-icons';

/** Approximate weight sizes for common library tags so controls disclose transfer size upfront. */
const KNOWN_MODEL_SIZES: Readonly<Record<string, string>> = {
  'llama3.1:8b': '~4.7 GB',
  'llama3.1': '~4.7 GB',
  'llama3.2:3b': '~2.0 GB',
  'llama3.2': '~2.0 GB',
  'nomic-embed-text:latest': '~274 MB',
  'nomic-embed-text': '~274 MB',
  'mxbai-embed-large:latest': '~670 MB',
  'mxbai-embed-large': '~670 MB',
  'bge-m3:latest': '~1.2 GB',
  'bge-m3': '~1.2 GB',
  'all-minilm:latest': '~46 MB',
  'all-minilm': '~46 MB',
  'llava:7b': '~4.7 GB',
  'llava:latest': '~4.7 GB',
  llava: '~4.7 GB',
  'moondream:latest': '~1.7 GB',
  moondream: '~1.7 GB',
  'qwen2.5vl:7b': '~6.0 GB',
  'qwen2.5vl:latest': '~6.0 GB',
  'qwen2.5vl': '~6.0 GB',
  'llama3.2-vision:11b': '~7.9 GB',
  'llama3.2-vision:latest': '~7.9 GB',
  'llama3.2-vision': '~7.9 GB',
};

export function knownModelSizeHint(modelName: string): string | undefined {
  return KNOWN_MODEL_SIZES[modelName.trim().toLowerCase()];
}

export function formatTransferBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  if (bytes >= 1_000_000) return `${String(Math.round(bytes / 1_000_000))} MB`;
  if (bytes >= 1_000) return `${String(Math.round(bytes / 1_000))} KB`;
  return `${String(Math.max(0, Math.round(bytes)))} B`;
}

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: tokens.spacingVerticalXXS,
    minWidth: 0,
  },
  progressGroup: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalXXS,
    width: '100%',
    minWidth: 0,
  },
  progressRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spacingHorizontalS,
    width: '100%',
    minWidth: 0,
  },
  statusText: {
    color: tokens.colorNeutralForeground2,
    overflowWrap: 'anywhere',
  },
  disclosure: {
    color: tokens.colorNeutralForeground3,
  },
  error: {
    color: tokens.colorPaletteRedForeground1,
    overflowWrap: 'anywhere',
  },
});

export interface ModelPullControlProps {
  /** Exact Ollama model tag to pull, e.g. `llama3.1:8b`. */
  modelName: string;
  /** Optional approximate download size, e.g. `~4.7 GB`. */
  sizeHint?: string;
  isPulling: boolean;
  status: string | null;
  completed: number | null;
  total: number | null;
  fraction: number | undefined;
  error: string | null;
  onStart: () => void;
  onCancel: () => void;
}

export function ModelPullControl({
  modelName,
  sizeHint,
  isPulling,
  status,
  completed,
  total,
  fraction,
  error,
  onStart,
  onCancel,
}: ModelPullControlProps): ReactElement {
  const styles = useStyles();
  const disclosureId = useId();
  const resolvedSize = sizeHint ?? knownModelSizeHint(modelName);
  const modelWithSize =
    resolvedSize !== undefined && resolvedSize !== ''
      ? `${modelName} (${resolvedSize})`
      : modelName;

  const progressSummary =
    fraction !== undefined && completed !== null && total !== null
      ? `${status ?? 'Downloading'} — ${formatTransferBytes(completed)} / ${formatTransferBytes(total)} (${String(Math.round(fraction * 100))}%)`
      : (status ?? `Downloading ${modelName}…`);

  return (
    <div className={styles.root}>
      {isPulling ? (
        <div className={styles.progressGroup}>
          <ProgressBar
            {...(fraction === undefined ? {} : { value: fraction })}
            aria-label={`Downloading ${modelName}`}
          />
          <div className={styles.progressRow}>
            <Caption1 className={styles.statusText} aria-live="polite" aria-atomic="true">
              {progressSummary}
            </Caption1>
            <Button size="small" appearance="subtle" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          {error === null ? null : (
            <Caption1 role="alert" className={styles.error}>
              {error}
            </Caption1>
          )}
          <Button
            size="small"
            appearance="secondary"
            icon={<ArrowDownloadRegular />}
            aria-describedby={disclosureId}
            onClick={onStart}
          >
            {error === null ? `Download ${modelWithSize}` : `Retry download: ${modelWithSize}`}
          </Button>
        </>
      )}
      <Caption1 id={disclosureId} className={styles.disclosure}>
        Downloads model weights from ollama.com via your local Ollama.
      </Caption1>
    </div>
  );
}
