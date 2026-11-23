/**
 * Images staged for the next run (ADR-034; colocated store per ADR-005).
 *
 * Deliberately NOT persisted. Every other store in this feature survives a
 * reload; this one must not. An attachment is part of one question, and a
 * stale image silently riding along on tomorrow's unrelated prompt is both a
 * confusing answer and a privacy surprise — the pane would be sending a picture
 * the user has forgotten is there. Local storage is also the wrong size of box
 * for a few megabytes of base64.
 *
 * Cleared on a completed run rather than at submit, so a cancelled or failed
 * generation leaves the attachments in place to retry with.
 */
import { create } from 'zustand';
import type { PreparedImage } from './images';

/** Hard cap on staged images. */
export const MAX_ATTACHMENTS = 4;

export interface AttachmentsState {
  images: PreparedImage[];
  /**
   * Base64 payloads of `'selection'`-sourced figures manually dismissed (`×`)
   * during the current selection, so neither re-renders nor `Generate`
   * immediately re-stages what the user just removed until the selection moves.
   */
  dismissedSelection: string[];
  /** Appends up to the cap; returns what was refused, for the caller to report. */
  add: (images: PreparedImage[]) => { rejected: number };
  /**
   * Replaces `'selection'`-sourced images while keeping `'user'`-sourced
   * uploads, pastes, drops, and `DocumentFigureButton` pins untouched.
   */
  setSelectionImages: (images: PreparedImage[]) => void;
  /** Clears `'selection'`-sourced images and dismissals (leaving `'user'` attachments). */
  clearSelectionImages: () => void;
  /** Clears dismissed `'selection'` payloads when the document selection changes. */
  resetSelectionDismissals: () => void;
  remove: (id: string) => void;
  clear: () => void;
}

function sameArray<T>(left: readonly T[], right: readonly T[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

export const useAttachmentsStore = create<AttachmentsState>()((set, get) => ({
  images: [],
  dismissedSelection: [],

  add: (incoming) => {
    /*
     * Identical bytes are treated as already staged.
     *
     * Explicit user actions (upload, paste, drop, `DocumentFigureButton`) tag
     * images with `source: 'user'` — and if the same figure was already
     * auto-staged as `'selection'`, promote it to `'user'` so changing the
     * document selection later does not clear an explicitly pinned figure.
     */
    const tagged = incoming.map((image) => ({
      ...image,
      source: image.source ?? ('user' as const),
    }));
    const incomingUserBase64 = new Set(
      tagged.filter((image) => image.source !== 'selection').map((image) => image.dataBase64),
    );
    const current = get();
    const promotedCurrent = current.images.map((existing) =>
      existing.source === 'selection' && incomingUserBase64.has(existing.dataBase64)
        ? { ...existing, source: 'user' as const }
        : existing,
    );
    const nextDismissed = current.dismissedSelection.filter((b64) => !incomingUserBase64.has(b64));

    const existing = new Set(promotedCurrent.map((image) => image.dataBase64));
    const fresh = tagged.filter((image) => !existing.has(image.dataBase64));
    const duplicates = tagged.length - fresh.length;

    const room = MAX_ATTACHMENTS - promotedCurrent.length;
    if (room <= 0) {
      if (
        !sameArray(promotedCurrent, current.images) ||
        !sameArray(nextDismissed, current.dismissedSelection)
      ) {
        set({ images: promotedCurrent, dismissedSelection: nextDismissed });
      }
      return { rejected: fresh.length };
    }
    const accepted = fresh.slice(0, room);
    const nextImages = accepted.length > 0 ? [...promotedCurrent, ...accepted] : promotedCurrent;
    if (
      !sameArray(nextImages, current.images) ||
      !sameArray(nextDismissed, current.dismissedSelection)
    ) {
      set({ images: nextImages, dismissedSelection: nextDismissed });
    }
    // Duplicates are not "rejected" in the sense worth reporting — the image
    // the user wanted attached is attached.
    return { rejected: tagged.length - accepted.length - duplicates };
  },

  setSelectionImages: (incoming) => {
    const seenIncoming = new Set<string>();
    const dedupedIncoming: PreparedImage[] = [];
    for (const image of incoming) {
      if (seenIncoming.has(image.dataBase64)) continue;
      seenIncoming.add(image.dataBase64);
      dedupedIncoming.push(image);
    }

    const state = get();
    // Forget dismissals for figures no longer in the selection so re-selecting
    // them later works naturally even if a selection event was coalesced.
    const nextDismissed = state.dismissedSelection.filter((b64) => seenIncoming.has(b64));
    const dismissedSet = new Set(nextDismissed);

    const userImages = state.images.filter((image) => image.source !== 'selection');
    const userBase64 = new Set(userImages.map((image) => image.dataBase64));
    const existingSelectionByBase64 = new Map(
      state.images
        .filter((image) => image.source === 'selection')
        .map((image) => [image.dataBase64, image]),
    );

    const room = Math.max(0, MAX_ATTACHMENTS - userImages.length);
    const selectionImages = dedupedIncoming
      .filter((image) => !dismissedSet.has(image.dataBase64) && !userBase64.has(image.dataBase64))
      .slice(0, room)
      .map(
        (image) =>
          existingSelectionByBase64.get(image.dataBase64) ?? {
            ...image,
            source: 'selection' as const,
          },
      );

    const nextImages = [...userImages, ...selectionImages];
    if (sameArray(nextImages, state.images) && sameArray(nextDismissed, state.dismissedSelection)) {
      return;
    }
    set({ images: nextImages, dismissedSelection: nextDismissed });
  },

  clearSelectionImages: () => {
    const state = get();
    const nextImages = state.images.filter((image) => image.source !== 'selection');
    if (nextImages.length === state.images.length && state.dismissedSelection.length === 0) {
      return;
    }
    set({ images: nextImages, dismissedSelection: [] });
  },

  resetSelectionDismissals: () => {
    if (get().dismissedSelection.length > 0) {
      set({ dismissedSelection: [] });
    }
  },

  remove: (id) => {
    set((state) => {
      const target = state.images.find((image) => image.id === id);
      if (target === undefined) return state;
      const nextDismissed =
        target.source === 'selection' && !state.dismissedSelection.includes(target.dataBase64)
          ? [...state.dismissedSelection, target.dataBase64]
          : state.dismissedSelection;
      return {
        images: state.images.filter((image) => image.id !== id),
        dismissedSelection: nextDismissed,
      };
    });
  },

  clear: () => {
    set({ images: [], dismissedSelection: [] });
  },
}));
