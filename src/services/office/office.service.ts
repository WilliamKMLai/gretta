/**
 * Word-backed OfficeService (ARCHITECTURE.md §7.1) — the only file that calls
 * the Word JavaScript API. Every operation:
 *  - runs inside a single `Word.run` batch with explicit `load()`/`sync()`;
 *  - inserts text via `insertText` exclusively — never `insertHtml` (ADR-007);
 *  - normalizes every failure into a typed `OfficeError` (§12.1) — raw
 *    `OfficeExtension.Error`s never escape this file.
 *
 * Requirement sets: every member used here is WordApi 1.1 except
 * `Range.insertComment` and `Document.changeTrackingMode` (1.4, runtime-gated);
 * the manifest floor is 1.3 for the table-paragraphs reason documented in
 * ./requirements.ts.
 */
import { OfficeError, toAppError } from '../../types/errors';
import { stripWordControlChars } from '../../utils/wordText';
import type {
  HighlightColor,
  HostInfo,
  OfficeService,
  DocumentImage,
  OfficeThemeKind,
  SelectedImages,
  SelectionInfo,
} from './office.types';
import { WORD_API_COMMENTS, WORD_API_TRACKED_CHANGES } from './requirements';
import { imagesFromOoxml } from './ooxml';

/** Word's classic highlighter palette for our semantic colors. */
const HIGHLIGHT_HEX: Record<Exclude<HighlightColor, 'none'>, string> = {
  yellow: '#FFFF00',
  green: '#00FF00',
  pink: '#FF00FF',
};

/**
 * office.js clears a highlight when `font.highlightColor` is set to null
 * (documented behavior), but the typings declare the property as `string` —
 * hence this single, contained assertion.
 */
const CLEAR_HIGHLIGHT = null as unknown as string;

function isOfficeExtensionErrorLike(value: unknown): value is { code: string; message: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    typeof value.code === 'string' &&
    'message' in value &&
    typeof value.message === 'string'
  );
}

function sniffBareBase64MediaType(dataBase64: string): string {
  // `<svg` (`PHN2Z` / `PHN2Zy`) or `<?xml` (`PD94bWw`) — `<img>` rejects SVG
  // bytes wrapped in an `image/png` Blob, so bare SVG payloads need the real
  // vector MIME type.
  if (dataBase64.startsWith('PHN2Z') || dataBase64.startsWith('PD94bWw')) {
    return 'image/svg+xml';
  }
  // Little-endian (`II*\0` → `SUkq`) and big-endian (`MM\0*` → `TU0A`) TIFF.
  if (dataBase64.startsWith('SUkq') || dataBase64.startsWith('TU0A')) {
    return 'image/tiff';
  }
  return 'image/png';
}

/**
 * Normalizes what `getBase64ImageSrc()` returns.
 *
 * Word is documented as returning "the base64 encoded image", and hosts differ
 * on whether that carries a `data:` prefix. Both shapes are accepted; when the
 * prefix is absent, SVG and TIFF magic headers are sniffed before defaulting to
 * `image/png`.
 */
export function splitBase64Image(source: string): { mediaType: string; dataBase64: string } {
  const trimmed = source.trim();
  const match = /^data:([^;,]+)[^,]*,(.*)$/su.exec(trimmed);
  if (match !== null) {
    return {
      mediaType: (match[1] ?? 'image/png').toLowerCase(),
      dataBase64: (match[2] ?? '').trim(),
    };
  }
  return { mediaType: sniffBareBase64MediaType(trimmed), dataBase64: trimmed };
}

function wrapOfficeFailure(operation: string, cause: unknown): OfficeError {
  if (isOfficeExtensionErrorLike(cause)) {
    return new OfficeError(
      'office-failed',
      `Word couldn't complete "${operation}" (${cause.code}). ${cause.message}`,
      { code: cause.code, cause },
    );
  }
  return new OfficeError('office-failed', `Word couldn't complete "${operation}".`, { cause });
}

export class WordOfficeService implements OfficeService {
  private readonly hostInfo: HostInfo;
  private nextHandlerId = 0;

  constructor(hostInfo: HostInfo) {
    this.hostInfo = hostInfo;
  }

  ready(): Promise<HostInfo> {
    return Promise.resolve(this.hostInfo);
  }

  isApiSupported(set: 'WordApi', version: string): boolean {
    try {
      return Office.context.requirements.isSetSupported(set, version);
    } catch {
      return false;
    }
  }

  async getSelection(): Promise<SelectionInfo> {
    this.ensureHost('read the selection');
    try {
      return await this.run('read the selection', async (context) => {
        const range = context.document.getSelection();
        range.load('text');
        await context.sync();
        const text = stripWordControlChars(range.text);
        return { text, isEmpty: text.trim().length === 0 };
      });
    } catch {
      // Clicking directly on a floating/wrapped shape, canvas, or grouped
      // figure in Word can cause `context.document.getSelection()` inside
      // `Word.run` to fail on a non-text object selection. Fall back to the
      // Common API text coercion, or an empty selection if none applies.
      return this.readSelectionTextFallback();
    }
  }

  onSelectionChanged(listener: () => void): () => void {
    if (!this.hostInfo.available) return () => undefined;
    let active = true;
    const handler = (): void => {
      if (active) listener();
    };
    this.nextHandlerId += 1;
    Object.defineProperty(handler, 'name', {
      value: `grettaSelectionChanged_${String(this.nextHandlerId)}`,
    });

    try {
      Office.context.document.addHandlerAsync(
        Office.EventType.DocumentSelectionChanged,
        handler,
        () => {
          if (!active) {
            try {
              Office.context.document.removeHandlerAsync(
                Office.EventType.DocumentSelectionChanged,
                { handler },
                () => undefined,
              );
            } catch {
              // Host teardown; nothing left to clean up.
            }
          }
        },
      );
    } catch {
      return () => undefined;
    }

    return () => {
      if (!active) return;
      active = false;
      try {
        Office.context.document.removeHandlerAsync(
          Office.EventType.DocumentSelectionChanged,
          { handler },
          () => undefined,
        );
      } catch {
        // Host teardown; nothing left to clean up.
      }
    };
  }

  /**
   * Pictures in the selection, via the OOXML coercion (ADR-035).
   *
   * Deliberately not inside `Word.run`: this is a Common API on
   * `Office.context.document`, not a member of the Word object model, so there
   * is no `RequestContext` to batch it into and no requirement set to gate it
   * with. It is promisified here because `getSelectedDataAsync` is
   * callback-only.
   *
   * Falls back to `getSelectedInlinePictures()` when the OOXML read returns no
   * media parts (or fails outright while inline pictures are readable), so both
   * Office APIs back each other up across inline and floating selections.
   */
  async getSelectedImages(): Promise<SelectedImages> {
    this.ensureHost('read the selected figure');
    let scan: SelectedImages;
    try {
      const ooxml = await new Promise<string>((resolve, reject) => {
        try {
          Office.context.document.getSelectedDataAsync(
            Office.CoercionType.Ooxml,
            (result: Office.AsyncResult<string>) => {
              if (result.status === Office.AsyncResultStatus.Succeeded) {
                resolve(result.value);
                return;
              }
              reject(wrapOfficeFailure('read the selected figure', result.error));
            },
          );
        } catch (error) {
          reject(
            toAppError(error, (cause) => wrapOfficeFailure('read the selected figure', cause)),
          );
        }
      });
      scan = imagesFromOoxml(ooxml);
    } catch (ooxmlError) {
      try {
        const inline = await this.getSelectedInlinePictures();
        if (inline.length > 0) return { images: inline, undecodable: [] };
      } catch {
        // Preserve the primary OOXML OfficeError below.
      }
      throw ooxmlError;
    }

    if (scan.images.length === 0 && scan.undecodable.length === 0) {
      try {
        const inline = await this.getSelectedInlinePictures();
        if (inline.length > 0) return { images: inline, undecodable: [] };
      } catch {
        // Non-text object selections may reject Word.run; keep the empty scan.
      }
    }
    return scan;
  }

  /**
   * Inline pictures in the selection, batched into one `Word.run`.
   *
   * `getBase64ImageSrc()` returns a `ClientResult`, so every call is queued
   * first and read after a single `sync()` — one round trip for N pictures
   * rather than N.
   */
  async getSelectedInlinePictures(): Promise<DocumentImage[]> {
    return this.run('read figures in the selection', async (context) => {
      const pictures = context.document.getSelection().inlinePictures;
      pictures.load('items');
      await context.sync();

      const sources = pictures.items.map((picture) => picture.getBase64ImageSrc());
      if (sources.length === 0) return [];
      await context.sync();

      const images: DocumentImage[] = [];
      for (const source of sources) {
        const parsed = splitBase64Image(source.value);
        if (parsed.dataBase64 === '') continue;
        images.push({
          name: `Figure ${String(images.length + 1)}`,
          ...parsed,
        });
      }
      return images;
    });
  }

  /**
   * Text of every paragraph the selection touches (one paragraph when the
   * cursor is collapsed), joined with newlines.
   */
  async getParagraph(): Promise<string> {
    return this.run('read the current paragraph', async (context) => {
      const paragraphs = context.document.getSelection().paragraphs;
      paragraphs.load('text');
      await context.sync();
      return paragraphs.items.map((paragraph) => paragraph.text).join('\n');
    });
  }

  async getDocument(): Promise<string> {
    return this.run('read the document', async (context) => {
      const body = context.document.body;
      body.load('text');
      await context.sync();
      return body.text;
    });
  }

  /** Replaces the selection; leaves the cursor after the inserted text. */
  async replaceSelection(text: string): Promise<void> {
    await this.run('replace the selection', async (context) => {
      const inserted = context.document.getSelection().insertText(text, 'Replace');
      inserted.select('End');
      await context.sync();
    });
  }

  /**
   * Replaces the selection as a Word tracked change (WordApi 1.4).
   *
   * Enables `'TrackAll'` only when `changeTrackingMode` started `'Off'` and
   * restores `'Off'` in `finally` strictly in that case — never disabling
   * Track Changes if the author already had `'TrackAll'` or `'TrackMineOnly'`
   * turned on.
   */
  async replaceSelectionTracked(text: string): Promise<void> {
    if (!this.isApiSupported('WordApi', WORD_API_TRACKED_CHANGES)) {
      throw new OfficeError(
        'api-unsupported',
        `Tracked changes need Word API ${WORD_API_TRACKED_CHANGES}, which this Word version doesn't support.`,
        { code: `WordApi<${WORD_API_TRACKED_CHANGES}` },
      );
    }
    await this.run('replace the selection with tracked changes', async (context) => {
      context.document.load('changeTrackingMode');
      await context.sync();
      const priorMode = context.document.changeTrackingMode;
      const turnedOnTracking = priorMode === 'Off';
      if (turnedOnTracking) {
        context.document.changeTrackingMode = 'TrackAll';
      }
      let replaceFailed = false;
      try {
        const inserted = context.document.getSelection().insertText(text, 'Replace');
        inserted.select('End');
        await context.sync();
      } catch (error) {
        replaceFailed = true;
        throw error;
      } finally {
        if (turnedOnTracking) {
          context.document.changeTrackingMode = 'Off';
          if (replaceFailed) {
            await context.sync().catch(() => undefined);
          } else {
            await context.sync();
          }
        }
      }
    });
  }

  /**
   * Inserts at the cursor (after the selection when one exists) and leaves
   * the cursor after the inserted text.
   */
  async insertAtCursor(text: string): Promise<void> {
    await this.run('insert at the cursor', async (context) => {
      const inserted = context.document.getSelection().insertText(text, 'End');
      inserted.select('End');
      await context.sync();
    });
  }

  /**
   * Appends to the end of the document as new paragraph content. Word turns
   * embedded newlines into paragraph breaks; the leading newline separates
   * the appended text from existing content (on an empty document this
   * leaves one leading empty paragraph — accepted, and noted in the Phase 3
   * real-Word checklist). The viewport is deliberately not scrolled.
   */
  async appendText(text: string): Promise<void> {
    await this.run('append to the document', async (context) => {
      context.document.body.insertText(`\n${text}`, 'End');
      await context.sync();
    });
  }

  /** Requires WordApi 1.4 — checked up front so the failure is instant and clear. */
  async createComment(text: string): Promise<void> {
    if (!this.isApiSupported('WordApi', WORD_API_COMMENTS)) {
      throw new OfficeError(
        'api-unsupported',
        `Comments need Word API ${WORD_API_COMMENTS}, which this Word version doesn't support.`,
        { code: `WordApi<${WORD_API_COMMENTS}` },
      );
    }
    await this.run('add a comment', async (context) => {
      context.document.getSelection().insertComment(text);
      await context.sync();
    });
  }

  async highlightSelection(color: HighlightColor = 'yellow'): Promise<void> {
    await this.run('highlight the selection', async (context) => {
      const font = context.document.getSelection().font;
      font.highlightColor = color === 'none' ? CLEAR_HIGHLIGHT : HIGHLIGHT_HEX[color];
      await context.sync();
    });
  }

  getOfficeTheme(): OfficeThemeKind | null {
    if (!this.hostInfo.available) return null;
    try {
      const context = Office.context as {
        officeTheme?: { isDarkTheme?: boolean; bodyBackgroundColor?: string };
      };
      const theme = context.officeTheme;
      if (theme === undefined) return null;
      if (typeof theme.isDarkTheme === 'boolean') return theme.isDarkTheme ? 'dark' : 'light';
      const luminance = hexLuminance(theme.bodyBackgroundColor);
      if (luminance === null) return null;
      return luminance < 0.5 ? 'dark' : 'light';
    } catch {
      return null;
    }
  }

  getDocumentSetting(key: string): Promise<string | null> {
    if (!this.hostInfo.available) return Promise.resolve(null);
    try {
      const value: unknown = Office.context.document.settings.get(key);
      return Promise.resolve(typeof value === 'string' ? value : null);
    } catch {
      return Promise.resolve(null);
    }
  }

  async setDocumentSetting(key: string, value: string | null): Promise<void> {
    if (!this.hostInfo.available) return;
    const settings = Office.context.document.settings;
    if (value === null) settings.remove(key);
    else settings.set(key, value);
    // saveAsync persists into the document part; without it the value is lost
    // on close. Failures are non-fatal: the binding simply won't persist.
    await new Promise<void>((resolve) => {
      try {
        settings.saveAsync(() => {
          resolve();
        });
      } catch {
        resolve();
      }
    });
  }

  private readSelectionTextFallback(): Promise<SelectionInfo> {
    return new Promise<SelectionInfo>((resolve) => {
      try {
        const doc = Office.context.document as Partial<Office.Document> | undefined;
        if (doc === undefined || typeof doc.getSelectedDataAsync !== 'function') {
          resolve({ text: '', isEmpty: true });
          return;
        }
        doc.getSelectedDataAsync(Office.CoercionType.Text, (result: Office.AsyncResult<string>) => {
          if (
            result.status === Office.AsyncResultStatus.Succeeded &&
            typeof result.value === 'string'
          ) {
            const text = stripWordControlChars(result.value);
            resolve({ text, isEmpty: text.trim().length === 0 });
            return;
          }
          resolve({ text: '', isEmpty: true });
        });
      } catch {
        resolve({ text: '', isEmpty: true });
      }
    });
  }

  private ensureHost(operation: string): void {
    if (!this.hostInfo.available) {
      throw new OfficeError(
        'host-unavailable',
        `Can't ${operation} — GRETTA isn't running inside Word.`,
      );
    }
  }

  private async run<T>(
    operation: string,
    batch: (context: Word.RequestContext) => Promise<T>,
  ): Promise<T> {
    this.ensureHost(operation);
    try {
      return await Word.run(batch);
    } catch (error) {
      throw toAppError(error, (cause) => wrapOfficeFailure(operation, cause));
    }
  }
}

/** Perceived luminance (0–1) of a `#rrggbb` color; `null` when unparsable. */
export function hexLuminance(hex: string | undefined): number | null {
  if (hex === undefined) return null;
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (match === null) return null;
  const value = match[1] ?? '';
  const r = parseInt(value.slice(0, 2), 16) / 255;
  const g = parseInt(value.slice(2, 4), 16) / 255;
  const b = parseInt(value.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
