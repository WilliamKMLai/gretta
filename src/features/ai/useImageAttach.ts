/**
 * The one way an image gets staged (ADR-034 / ADR-035).
 *
 * Four doors — attach, paste, drop, and the Word document — but one path behind
 * them. Each door only has to produce `File`/`Blob` objects; the ceiling, the
 * downscale, the re-encode, and the error reporting all happen here.
 * Duplicating that per door is how one of them ends up quietly skipping the
 * size cap.
 *
 * Rejections are reported per batch rather than per file: dropping a folder of
 * twelve PDFs onto the prompt box should say one thing, not twelve.
 */
import { useCallback, useState } from 'react';
import { useAppToasts } from '../../components/toaster';
import { getServices } from '../../app/services';
import {
  describeUndecodable,
  type DocumentImage,
  type SelectedImages,
} from '../../services/office';
import { stripWordControlChars } from '../../utils/wordText';
import { MAX_ATTACHMENTS, useAttachmentsStore } from './attachments.store';
import { base64ToBlob, prepareImage, type PreparedImage } from './images';

/**
 * Maximum selection text length for which the automatic `Context: Selection`
 * path falls back to `office.getSelectedImages()` (OOXML) when
 * `getSelectedInlinePictures()` finds nothing. Above this threshold a selection
 * is multi-page prose rather than a figure/caption, so skipping OOXML avoids
 * moving a whole-document XML package across the Office bridge (ADR-035).
 */
export const MAX_SELECTION_OOXML_CHARS = 4_000;

export type SelectionFigureOutcome = 'attached' | 'undecodable' | 'none';

export interface UseImageAttachResult {
  /** Stages image files, reporting anything refused. Ignores non-images. */
  attach: (files: readonly File[] | FileList | null) => Promise<void>;
  /** Stages images found on a paste/drop DataTransfer, if any. */
  attachFromTransfer: (data: DataTransfer | null) => Promise<boolean>;
  /** Stages the picture(s) in the Word selection (ADR-035). */
  attachFromDocument: () => Promise<void>;
  /**
   * Automatic path for `Context: Selection`: tries cheap inline pictures first,
   * falls back to bounded OOXML (`<= 4,000` chars) for floating/wrapped
   * figures, and surfaces the metafile workaround toast when a figure-only
   * selection holds an undecodable EMF/WMF chart.
   */
  attachSelectionFigures: () => Promise<SelectionFigureOutcome>;
  /** True while decoding — the affordance shows a spinner rather than freezing. */
  isPreparing: boolean;
}

function imageFilesOf(data: DataTransfer): File[] {
  return Array.from(data.files).filter((file) => file.type.startsWith('image/'));
}

function displayFigureName(rawName: string, index: number): string {
  const trimmed = rawName.trim();
  if (trimmed === '' || trimmed.startsWith('/')) {
    return `Figure ${String(index + 1)}`;
  }
  return trimmed;
}

export type SelectionFigureScan =
  | { kind: 'cancelled' }
  | { kind: 'error' }
  | {
      kind: 'ok';
      prepared: PreparedImage[];
      undecodable: string[];
      selectionTextEmpty: boolean;
    };

async function decodeSelectionImages(
  images: readonly DocumentImage[],
  isCancelled?: () => boolean,
): Promise<PreparedImage[] | null> {
  const prepared: PreparedImage[] = [];
  for (const [index, image] of images.entries()) {
    if (isCancelled?.() === true) return null;
    const blob = base64ToBlob(image.dataBase64, image.mediaType);
    if (blob === null) continue;
    const result = await prepareImage(blob, displayFigureName(image.name, index));
    if (isCancelled?.() === true) return null;
    if (result.ok) {
      prepared.push({ ...result.image, source: 'selection' });
    }
  }
  return prepared;
}

/**
 * Shared selection-figure reader used by both live `useSelectionFigures` and
 * explicit `attachSelectionFigures` on Generate/Refine:
 *  1. Fast path: `office.getSelectedInlinePictures()` (`Word.run`).
 *  2. Bounded fallback: when inline pictures are empty and selection text is
 *     `<= 4,000` characters, `office.getSelectedImages()` (OOXML) catches
 *     floating/wrapped `<wp:anchor>` figures, canvases, and object selections.
 */
export async function scanSelectionFigures(
  isCancelled?: () => boolean,
): Promise<SelectionFigureScan> {
  const office = getServices().office;

  let inline: DocumentImage[];
  let inlineFailed = false;
  try {
    inline = await office.getSelectedInlinePictures();
  } catch {
    inline = [];
    inlineFailed = true;
  }
  if (isCancelled?.() === true) return { kind: 'cancelled' };

  if (inline.length > 0) {
    const prepared = await decodeSelectionImages(inline, isCancelled);
    if (prepared === null) return { kind: 'cancelled' };
    if (prepared.length > 0) {
      return {
        kind: 'ok',
        prepared,
        undecodable: [],
        selectionTextEmpty: false,
      };
    }
    // Inline picture bytes failed to decode (e.g. an inline WMF/EMF chart or
    // inline SVG whose raster fallback lives in OOXML) — fall through to the
    // bounded OOXML scan below.
  }

  let selectionText: string;
  try {
    selectionText = stripWordControlChars((await office.getSelection()).text);
  } catch {
    selectionText = '';
  }
  if (isCancelled?.() === true) return { kind: 'cancelled' };

  const selectionTextEmpty = selectionText.trim() === '';
  if (selectionText.length > MAX_SELECTION_OOXML_CHARS) {
    return {
      kind: 'ok',
      prepared: [],
      undecodable: [],
      selectionTextEmpty: false,
    };
  }

  if (typeof office.getSelectedImages !== 'function') {
    return inlineFailed
      ? { kind: 'error' }
      : { kind: 'ok', prepared: [], undecodable: [], selectionTextEmpty };
  }

  let selected: SelectedImages;
  try {
    selected = await office.getSelectedImages();
  } catch {
    return { kind: 'error' };
  }
  if (isCancelled?.() === true) return { kind: 'cancelled' };

  const prepared = await decodeSelectionImages(selected.images, isCancelled);
  if (prepared === null) return { kind: 'cancelled' };

  return {
    kind: 'ok',
    prepared,
    undecodable: selected.undecodable,
    selectionTextEmpty,
  };
}

export function useImageAttach(): UseImageAttachResult {
  const toasts = useAppToasts();
  const [isPreparing, setIsPreparing] = useState(false);

  const attach = useCallback(
    async (files: readonly File[] | FileList | null): Promise<void> => {
      const list = files === null ? [] : Array.from(files);
      if (list.length === 0) return;

      setIsPreparing(true);
      try {
        const prepared: PreparedImage[] = [];
        const failures: string[] = [];
        for (const file of list) {
          const result = await prepareImage(file, file.name);
          if (result.ok) prepared.push({ ...result.image, source: 'user' });
          else failures.push(result.reason);
        }

        if (prepared.length > 0) {
          const { rejected } = useAttachmentsStore.getState().add(prepared);
          if (rejected > 0) {
            toasts.info(`Only ${String(MAX_ATTACHMENTS)} images can be attached at once.`);
          }
        }
        // One message for the batch; the first reason is representative and a
        // stack of identical toasts is worse than a count.
        if (failures.length === 1) toasts.error(failures[0] ?? '');
        else if (failures.length > 1) {
          toasts.error(`${String(failures.length)} files could not be attached as images.`);
        }
      } finally {
        setIsPreparing(false);
      }
    },
    [toasts],
  );

  const attachFromTransfer = useCallback(
    async (data: DataTransfer | null): Promise<boolean> => {
      if (data === null) return false;
      const images = imageFilesOf(data);
      if (images.length === 0) return false;
      await attach(images);
      return true;
    },
    [attach],
  );

  /*
   * Three distinct "nothing happened" causes, and only one of them is boring
   * (ADR-035). Selecting text with no picture in it deserves a nudge; a figure
   * stored as a Windows metafile deserves the real explanation, because the
   * user is looking straight at a figure GRETTA just declined to read.
   */
  const attachFromDocument = useCallback(async (): Promise<void> => {
    setIsPreparing(true);
    try {
      const { images, undecodable } = await getServices().office.getSelectedImages();
      if (images.length === 0) {
        toasts.info(
          undecodable.length > 0
            ? describeUndecodable(undecodable)
            : 'Select a figure in the document first.',
        );
        return;
      }

      const prepared: PreparedImage[] = [];
      for (const [index, image] of images.entries()) {
        const blob = base64ToBlob(image.dataBase64, image.mediaType);
        if (blob === null) continue;
        const result = await prepareImage(blob, `Figure ${String(index + 1)}`);
        if (result.ok) prepared.push({ ...result.image, source: 'user' });
      }
      if (prepared.length === 0) {
        toasts.error('That figure could not be read.');
        return;
      }
      const { rejected } = useAttachmentsStore.getState().add(prepared);
      if (rejected > 0) {
        toasts.info(`Only ${String(MAX_ATTACHMENTS)} images can be attached at once.`);
      }
    } catch (error) {
      toasts.error(
        error instanceof Error ? error.message : 'Could not read the figure from the document.',
      );
    } finally {
      setIsPreparing(false);
    }
  }, [toasts]);

  /*
   * The automatic path (ADR-035 amendments).
   *
   * Runs on Generate/Refine when the context chip is "Selection": tries cheap
   * inline pictures first and falls back to OOXML only for bounded selections
   * (`<= 4,000` chars) so floating/wrapped figures work without penalising
   * whole-document prose selections. When the user selected ONLY an undecodable
   * EMF/WMF figure, explains the paste workaround instead of failing with a
   * misleading "Select some text" error.
   */
  const attachSelectionFigures = useCallback(async (): Promise<SelectionFigureOutcome> => {
    const scan = await scanSelectionFigures();
    if (scan.kind !== 'ok') return 'none';

    useAttachmentsStore.getState().setSelectionImages(scan.prepared);

    if (scan.selectionTextEmpty && scan.prepared.length === 0 && scan.undecodable.length > 0) {
      toasts.info(describeUndecodable(scan.undecodable));
      return 'undecodable';
    }

    return scan.prepared.length > 0 ? 'attached' : 'none';
  }, [toasts]);

  return { attach, attachFromTransfer, attachFromDocument, attachSelectionFigures, isPreparing };
}
