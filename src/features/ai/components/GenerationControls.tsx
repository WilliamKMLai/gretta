/**
 * Generate / Stop / Clear (ARCHITECTURE.md §10), enable/disable driven by the
 * §9 machine: Generate only from idle/terminal states, Stop only while
 * active, Clear only when a terminal state has something to clear.
 */
import { useEffect, useRef } from 'react';
import type { ReactElement } from 'react';
import { Button, Toolbar, Tooltip, makeStyles, tokens } from '@fluentui/react-components';
import { DismissRegular, SendRegular, StopRegular } from '@fluentui/react-icons';
import { useStreamStore } from '../stream.store';

const useStyles = makeStyles({
  root: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spacingHorizontalS,
    padding: 0,
    '@media (max-width: 345px)': {
      gap: tokens.spacingHorizontalXS,
    },
  },
  button: {
    minWidth: 'auto',
    '@media (max-width: 345px)': {
      paddingInline: tokens.spacingHorizontalS,
    },
  },
});

export interface GenerationControlsProps {
  onGenerate: () => void;
  compact?: boolean;
  /**
   * Phase 7: Stop must abort the in-flight request (useGeneration.stop), not
   * just flip the machine — falling back to the store's `cancel` keeps the
   * component usable standalone.
   */
  onStop?: (() => void) | undefined;
  /** Extra veto beyond machine state (no model picked, empty prompt, …). */
  generateDisabledReason?: string | undefined;
}

export function GenerationControls({
  onGenerate,
  compact = false,
  onStop,
  generateDisabledReason,
}: GenerationControlsProps): ReactElement {
  const styles = useStyles();
  const status = useStreamStore((state) => state.status);
  const hasOutput = useStreamStore((state) => state.text !== '' || state.error !== null);
  const cancel = useStreamStore((state) => state.cancel);
  const reset = useStreamStore((state) => state.reset);

  const active = status === 'connecting' || status === 'streaming';
  const vetoed = !active && generateDisabledReason !== undefined;

  const toolbarRef = useRef<HTMLDivElement>(null);
  const generateRef = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const focusPendingRef = useRef(false);
  const prevActiveRef = useRef(active);

  useEffect(() => {
    return useStreamStore.subscribe((next, prev) => {
      const nextActive = next.status === 'connecting' || next.status === 'streaming';
      const prevActive = prev.status === 'connecting' || prev.status === 'streaming';
      if (nextActive !== prevActive && toolbarRef.current?.contains(document.activeElement)) {
        focusPendingRef.current = true;
      }
    });
  }, []);

  useEffect(() => {
    if (prevActiveRef.current === active) return;
    prevActiveRef.current = active;
    if (!focusPendingRef.current && !toolbarRef.current?.contains(document.activeElement)) {
      return;
    }
    focusPendingRef.current = false;
    if (active) {
      stopRef.current?.focus();
    } else {
      generateRef.current?.focus();
    }
  }, [active]);

  const size = compact ? 'small' : 'medium';
  const generateTooltip = vetoed ? generateDisabledReason : 'Generate response (⌘/Ctrl+Enter)';

  return (
    <Toolbar
      ref={(node: HTMLDivElement | null) => {
        toolbarRef.current = node;
      }}
      className={styles.root}
      aria-label="Generation"
    >
      <Tooltip content={generateTooltip} relationship="description" withArrow>
        <Button
          ref={(node: HTMLButtonElement | null) => {
            generateRef.current = node;
          }}
          className={styles.button}
          size={size}
          appearance="primary"
          icon={<SendRegular />}
          disabled={active}
          disabledFocusable={vetoed}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          onClick={() => {
            if (active || vetoed) return;
            if (toolbarRef.current?.contains(document.activeElement)) {
              focusPendingRef.current = true;
            }
            onGenerate();
          }}
        >
          Generate
        </Button>
      </Tooltip>
      <Tooltip content="Stop generating (Esc)" relationship="description" withArrow>
        <Button
          ref={(node: HTMLButtonElement | null) => {
            stopRef.current = node;
          }}
          className={styles.button}
          size={size}
          icon={<StopRegular />}
          disabled={!active}
          aria-keyshortcuts="Escape"
          onClick={() => {
            if (toolbarRef.current?.contains(document.activeElement)) {
              focusPendingRef.current = true;
            }
            (onStop ?? cancel)();
          }}
        >
          Stop
        </Button>
      </Tooltip>
      <Button
        className={styles.button}
        size={size}
        appearance="subtle"
        icon={<DismissRegular />}
        disabled={active || !hasOutput}
        onClick={reset}
      >
        Clear
      </Button>
    </Toolbar>
  );
}
