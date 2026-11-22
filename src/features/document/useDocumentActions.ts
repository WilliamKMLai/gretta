/**
 * Result → document/clipboard actions (ARCHITECTURE.md §5.3, §10). The only
 * place the UI touches office/clipboard services; every action resolves to a
 * toast (success or friendly failure) and never throws into React.
 */
import { useMemo } from 'react';
import { useAppToasts } from '../../components/toaster';
import { getServices } from '../../app/services';
import { WORD_API_COMMENTS, WORD_API_TRACKED_CHANGES } from '../../services/office';

export interface DocumentActions {
  copy: (text: string) => Promise<boolean>;
  replaceSelection: (text: string) => Promise<boolean>;
  replaceSelectionTracked: (text: string) => Promise<boolean>;
  insertAtCursor: (text: string) => Promise<boolean>;
  appendText: (text: string) => Promise<boolean>;
  comment: (text: string) => Promise<boolean>;
  /** Runtime WordApi 1.4 gate for the Comment action. */
  commentsSupported: boolean;
  /** Runtime WordApi 1.4 gate for Tracked-Changes replacement. */
  trackedChangesSupported: boolean;
}

export function useDocumentActions(): DocumentActions {
  const toasts = useAppToasts();

  return useMemo(() => {
    const attempt = async (success: string, run: () => Promise<void>): Promise<boolean> => {
      try {
        await run();
        toasts.success(success);
        return true;
      } catch (error) {
        toasts.error(error instanceof Error ? error.message : 'The action failed — try again.');
        return false;
      }
    };

    const office = getServices().office;
    const isSupported =
      typeof office.isApiSupported === 'function'
        ? office.isApiSupported.bind(office)
        : () => false;
    return {
      copy: (text) => attempt('Copied to clipboard', () => getServices().clipboard.copy(text)),
      replaceSelection: (text) =>
        attempt('Selection replaced', () => getServices().office.replaceSelection(text)),
      replaceSelectionTracked: (text) =>
        attempt('Selection replaced (tracked change)', () =>
          getServices().office.replaceSelectionTracked(text),
        ),
      insertAtCursor: (text) =>
        attempt('Inserted at cursor', () => getServices().office.insertAtCursor(text)),
      appendText: (text) =>
        attempt('Appended to document', () => getServices().office.appendText(text)),
      comment: (text) =>
        attempt('Comment added to selection', () => getServices().office.createComment(text)),
      commentsSupported: isSupported('WordApi', WORD_API_COMMENTS),
      trackedChangesSupported: isSupported('WordApi', WORD_API_TRACKED_CHANGES),
    };
  }, [toasts]);
}
