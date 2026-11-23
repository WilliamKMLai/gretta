/**
 * Live selection figure registration when `Context: Selection` is active
 * (DECISIONS.md ADR-035 second amendment).
 *
 * Without live feedback, clicking a figure in Word while `Context: Selection`
 * is chosen leaves the pane completely unchanged until `Generate` is pressed —
 * which reads to the author as "selecting a figure doesn't register". Watching
 * `office.onSelectionChanged` (debounced so rapid cursor movement coalesces)
 * stages selected figures into `AttachmentStrip` immediately and clears
 * `'selection'`-sourced attachments when the selection moves to plain text,
 * without touching `'user'`-sourced uploads, pastes, or pinned figures.
 */
import { useEffect } from 'react';
import { getServices } from '../../app/services';
import { useAttachmentsStore } from './attachments.store';
import { useStreamStore } from './stream.store';
import { scanSelectionFigures } from './useImageAttach';

export const SELECTION_DEBOUNCE_MS = 200;

export function useSelectionFigures(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) {
      const status = useStreamStore.getState().status;
      const isStreaming = status === 'connecting' || status === 'streaming';
      // Keep selection attachments intact while a run is actively streaming so
      // a cancelled or failed run retains its images for Retry (ADR-034); clear
      // them when the user switches Context away from `selection`.
      if (!isStreaming) {
        useAttachmentsStore.getState().clearSelectionImages();
      }
      return;
    }

    let cancelled = false;
    let latestRunId = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const runSync = async (): Promise<void> => {
      latestRunId += 1;
      const runId = latestRunId;
      const isStale = (): boolean => cancelled || runId !== latestRunId;

      const scan = await scanSelectionFigures(isStale);
      if (isStale() || scan.kind !== 'ok') return;
      useAttachmentsStore.getState().setSelectionImages(scan.prepared);
    };

    void runSync();

    const office = getServices().office;
    const unsubscribe =
      typeof office.onSelectionChanged === 'function'
        ? office.onSelectionChanged(() => {
            if (cancelled) return;
            // Invalidate any in-flight scan from the prior selection and lift
            // per-selection `×` dismissals now that the selection moved.
            latestRunId += 1;
            useAttachmentsStore.getState().resetSelectionDismissals();
            clearTimeout(timer);
            timer = setTimeout(() => {
              void runSync();
            }, SELECTION_DEBOUNCE_MS);
          })
        : () => undefined;

    return () => {
      cancelled = true;
      latestRunId += 1;
      clearTimeout(timer);
      unsubscribe();
    };
  }, [enabled]);
}
