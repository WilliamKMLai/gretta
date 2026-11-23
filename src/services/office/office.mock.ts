/**
 * In-memory OfficeService (ARCHITECTURE.md §7.1, §14) — same contract as the
 * Word-backed service, over a plain-text document with a cursor/selection
 * model. Powers unit tests, Playwright, and `pnpm dev:web`. Behavioral parity
 * notes are on each method (cursor placement, append newline, 1.4 gating) so
 * tests written against the mock stay honest about the real thing. Failures
 * always *reject* (never throw synchronously) — exactly like `Word.run`.
 */
import { OfficeError } from '../../types/errors';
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
import { WORD_API_COMMENTS, WORD_API_TRACKED_CHANGES, isVersionAtLeast } from './requirements';

/** Seed document for browser dev mode — enough structure to exercise every op. */
export const SAMPLE_DOCUMENT_TEXT = [
  'GRETTA browser dev mode uses this in-memory document instead of a real Word file.',
  'Select part of this paragraph, then use the actions above to read or replace it.',
  'Appended text lands after this final paragraph.',
].join('\n');

export interface MockOfficeOptions {
  /** Initial document text; paragraphs separated by "\n". */
  initialText?: string;
  /** What ready() reports; defaults to a Word-like host so features enable. */
  hostInfo?: HostInfo;
  /** Highest supported version per requirement set. Default: WordApi 1.4. */
  supportedSets?: Record<string, string>;
  /** Initial selection offsets into the text (default: collapsed at 0). */
  selection?: { start: number; end: number };
  /**
   * What `getSelectedImages` answers (ADR-035). Defaults to "no pictures",
   * which is the truth for a document modelled as a string.
   */
  selectedImages?: SelectedImages;
  /**
   * Optional override for `getSelectedInlinePictures` (e.g. `[]` to model a
   * floating `<wp:anchor>` figure reachable only via OOXML). When omitted,
   * mirrors `selectedImages.images`.
   */
  inlinePictures?: DocumentImage[] | undefined;
}

export interface MockComment {
  text: string;
  /** Selection text the comment was anchored to. */
  anchor: string;
}

export interface MockHighlight {
  /** null records a "clear highlight" call. */
  color: Exclude<HighlightColor, 'none'> | null;
  /** Selection text the highlight applied to. */
  anchor: string;
}

export interface MockTrackedChange {
  /** Selected text deleted by the tracked replacement. */
  before: string;
  /** Replacement text inserted in its place. */
  after: string;
  /** Character offset where the replacement started. */
  start: number;
}

export interface MockOfficeState {
  text: string;
  selection: { start: number; end: number; text: string };
  hostInfo: HostInfo;
  selectedImages: SelectedImages;
  comments: MockComment[];
  highlights: MockHighlight[];
  trackedChanges: MockTrackedChange[];
  documentSettings: Record<string, string>;
  hasPendingFailure: boolean;
}

export class MockOfficeService implements OfficeService {
  private text: string;
  private selStart: number;
  private selEnd: number;
  private hostInfo: HostInfo;
  private readonly supportedSets: Record<string, string>;
  private readonly comments: MockComment[] = [];
  private readonly highlights: MockHighlight[] = [];
  private readonly trackedChanges: MockTrackedChange[] = [];
  private selectedImages: SelectedImages;
  private inlinePicturesOverride: DocumentImage[] | null;
  private pendingFailure: OfficeError | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(options: MockOfficeOptions = {}) {
    this.text = options.initialText ?? SAMPLE_DOCUMENT_TEXT;
    this.hostInfo = options.hostInfo ?? {
      available: true,
      host: 'Word',
      platform: 'unknown',
    };
    this.supportedSets = options.supportedSets ?? { WordApi: '1.4' };
    this.selectedImages = options.selectedImages ?? { images: [], undecodable: [] };
    this.inlinePicturesOverride =
      options.inlinePictures === undefined ? null : [...options.inlinePictures];
    const selection = options.selection ?? { start: 0, end: 0 };
    this.selStart = this.clamp(selection.start);
    this.selEnd = this.clamp(Math.max(selection.start, selection.end));
  }

  ready(): Promise<HostInfo> {
    return Promise.resolve({ ...this.hostInfo });
  }

  isApiSupported(set: 'WordApi', version: string): boolean {
    const supported = this.supportedSets[set];
    return supported !== undefined && isVersionAtLeast(supported, version);
  }

  /** Browser dev mode has no host theme; useTheme falls back to system. */
  getOfficeTheme(): OfficeThemeKind | null {
    return null;
  }

  /** In-memory stand-in for the document settings part. */
  private readonly documentSettings = new Map<string, string>();

  getDocumentSetting(key: string): Promise<string | null> {
    return Promise.resolve(this.documentSettings.get(key) ?? null);
  }

  setDocumentSetting(key: string, value: string | null): Promise<void> {
    if (value === null) this.documentSettings.delete(key);
    else this.documentSettings.set(key, value);
    this.notify();
    return Promise.resolve();
  }

  getSelection(): Promise<SelectionInfo> {
    const text = stripWordControlChars(this.selectionText());
    return this.takeFailure() ?? Promise.resolve({ text, isEmpty: text.trim().length === 0 });
  }

  onSelectionChanged(listener: () => void): () => void {
    return this.subscribe(listener);
  }

  /**
   * No pictures, always (ADR-035).
   *
   * The mock models a document as a string, and there is no honest way to fake
   * a picture in one. Browser dev mode hides the button for exactly this
   * reason, so the empty answer is only ever reached by a test that asks
   * directly — and "the selection has no figure in it" is the answer it wants.
   * Seed `selectedImages` to exercise the other branches.
   */
  getSelectedImages(): Promise<SelectedImages> {
    const failure = this.takeFailure();
    if (failure) return failure;
    if (
      this.selectedImages.images.length === 0 &&
      this.selectedImages.undecodable.length === 0 &&
      this.inlinePicturesOverride !== null &&
      this.inlinePicturesOverride.length > 0
    ) {
      return Promise.resolve({ images: [...this.inlinePicturesOverride], undecodable: [] });
    }
    return Promise.resolve(this.selectedImages);
  }

  /**
   * The cheap read's stand-in. Answers with the seeded decodable images, since
   * the mock has no inline/floating distinction to model unless `inlinePictures`
   * was overridden explicitly to simulate a floating (`<wp:anchor>`) figure.
   */
  getSelectedInlinePictures(): Promise<DocumentImage[]> {
    return (
      this.takeFailure() ??
      Promise.resolve(this.inlinePicturesOverride ?? this.selectedImages.images)
    );
  }

  /** Paragraphs the selection touches, joined with "\n" — mirrors the real service. */
  getParagraph(): Promise<string> {
    const touched = this.paragraphBounds().filter(
      (p) => this.selStart <= p.end && this.selEnd >= p.start,
    );
    return this.takeFailure() ?? Promise.resolve(touched.map((p) => p.text).join('\n'));
  }

  getDocument(): Promise<string> {
    return this.takeFailure() ?? Promise.resolve(this.text);
  }

  /** Cursor lands after the inserted text — parity with `select('End')`. */
  replaceSelection(text: string): Promise<void> {
    const failure = this.takeFailure();
    if (failure) return failure;
    this.text = this.text.slice(0, this.selStart) + text + this.text.slice(this.selEnd);
    this.selStart = this.selEnd = this.selStart + text.length;
    this.notify();
    return Promise.resolve();
  }

  /** Gated on WordApi 1.4 (`Document.changeTrackingMode`) and logs the redline. */
  replaceSelectionTracked(text: string): Promise<void> {
    if (!this.isApiSupported('WordApi', WORD_API_TRACKED_CHANGES)) {
      return Promise.reject(
        new OfficeError(
          'api-unsupported',
          `Tracked changes need Word API ${WORD_API_TRACKED_CHANGES}, which this Word version doesn't support.`,
          { code: `WordApi<${WORD_API_TRACKED_CHANGES}` },
        ),
      );
    }
    const failure = this.takeFailure();
    if (failure) return failure;
    const before = this.selectionText();
    const start = this.selStart;
    this.trackedChanges.push({ before, after: text, start });
    this.text = this.text.slice(0, this.selStart) + text + this.text.slice(this.selEnd);
    this.selStart = this.selEnd = start + text.length;
    this.notify();
    return Promise.resolve();
  }

  /** Inserts after the selection; cursor lands after the inserted text. */
  insertAtCursor(text: string): Promise<void> {
    const failure = this.takeFailure();
    if (failure) return failure;
    this.text = this.text.slice(0, this.selEnd) + text + this.text.slice(this.selEnd);
    this.selStart = this.selEnd = this.selEnd + text.length;
    this.notify();
    return Promise.resolve();
  }

  /** Parity with the real service: a separating newline precedes the text. */
  appendText(text: string): Promise<void> {
    const failure = this.takeFailure();
    if (failure) return failure;
    this.text = `${this.text}\n${text}`;
    this.notify();
    return Promise.resolve();
  }

  /** Gated exactly like the real service (WordApi 1.4). */
  createComment(text: string): Promise<void> {
    if (!this.isApiSupported('WordApi', WORD_API_COMMENTS)) {
      return Promise.reject(
        new OfficeError(
          'api-unsupported',
          `Comments need Word API ${WORD_API_COMMENTS}, which this Word version doesn't support.`,
          { code: `WordApi<${WORD_API_COMMENTS}` },
        ),
      );
    }
    const failure = this.takeFailure();
    if (failure) return failure;
    this.comments.push({ text, anchor: this.selectionText() });
    this.notify();
    return Promise.resolve();
  }

  highlightSelection(color: HighlightColor = 'yellow'): Promise<void> {
    const failure = this.takeFailure();
    if (failure) return failure;
    this.highlights.push({
      color: color === 'none' ? null : color,
      anchor: this.selectionText(),
    });
    this.notify();
    return Promise.resolve();
  }

  // ---- test & dev-harness helpers (not part of OfficeService) ----

  /** Subscribes to mock state changes; returns an unsubscribe callback. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Immutable snapshot of the document, selection, host, and inspection logs. */
  getState(): MockOfficeState {
    return {
      text: this.text,
      selection: { start: this.selStart, end: this.selEnd, text: this.selectionText() },
      hostInfo: { ...this.hostInfo },
      selectedImages: {
        images: [...this.selectedImages.images],
        undecodable: [...this.selectedImages.undecodable],
      },
      comments: [...this.comments],
      highlights: [...this.highlights],
      trackedChanges: [...this.trackedChanges],
      documentSettings: Object.fromEntries(this.documentSettings.entries()),
      hasPendingFailure: this.pendingFailure !== null,
    };
  }

  setText(text: string, selection?: { start: number; end: number }): void {
    this.text = text;
    if (selection !== undefined) {
      this.selStart = this.clamp(Math.min(selection.start, selection.end));
      this.selEnd = this.clamp(Math.max(selection.start, selection.end));
    } else {
      this.selStart = this.clamp(this.selStart);
      this.selEnd = this.clamp(this.selEnd);
    }
    this.notify();
  }

  setSelection(start: number, end: number): void {
    this.selStart = this.clamp(Math.min(start, end));
    this.selEnd = this.clamp(Math.max(start, end));
    this.notify();
  }

  setSelectedImages(images: SelectedImages, options?: { floatingOnly?: boolean }): void {
    this.selectedImages = {
      images: [...images.images],
      undecodable: [...images.undecodable],
    };
    this.inlinePicturesOverride = options?.floatingOnly === true ? [] : null;
    this.notify();
  }

  setHostAvailable(available: boolean): void {
    this.hostInfo = available
      ? {
          available: true,
          host: 'Word',
          platform: this.hostInfo.platform === 'unknown' ? 'Mac' : this.hostInfo.platform,
        }
      : { available: false, host: 'unknown', platform: 'unknown' };
    this.notify();
  }

  /** Selects the first occurrence of `snippet`; throws if absent (test bug). */
  selectText(snippet: string): void {
    const index = this.text.indexOf(snippet);
    if (index === -1) {
      throw new Error(`MockOfficeService.selectText: "${snippet}" not found in document`);
    }
    this.setSelection(index, index + snippet.length);
  }

  /** Makes the next operation reject — for exercising error paths in the UI. */
  failNextOperation(error?: OfficeError): void {
    this.pendingFailure =
      error ?? new OfficeError('office-failed', 'Mock failure requested by test.');
    this.notify();
  }

  /** Pops the queued failure as a rejection, or null when none is queued. */
  private takeFailure(): Promise<never> | null {
    if (this.pendingFailure === null) return null;
    const failure = this.pendingFailure;
    this.pendingFailure = null;
    this.notify();
    return Promise.reject(failure);
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private selectionText(): string {
    return this.text.slice(this.selStart, this.selEnd);
  }

  private clamp(offset: number): number {
    return Math.min(Math.max(offset, 0), this.text.length);
  }

  private paragraphBounds(): { start: number; end: number; text: string }[] {
    const bounds: { start: number; end: number; text: string }[] = [];
    let offset = 0;
    for (const paragraph of this.text.split('\n')) {
      bounds.push({ start: offset, end: offset + paragraph.length, text: paragraph });
      offset += paragraph.length + 1; // skip the "\n"
    }
    return bounds;
  }
}
