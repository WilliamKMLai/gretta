/**
 * Browser-mode Mock Word Document Workbench (`VITE_OFFICE_MOCK=1`).
 *
 * Mounted side-by-side beside `#root` in `src/main.tsx` — never positioned over
 * `#gretta-app`, so `bootDiagnostics` `paintProbe` sees the pane unobscured.
 * Gives `pnpm dev:web` and Playwright a live editable document with selection
 * sync, fixture presets, host toggles, and state inspectors without Word.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import type { HostInfo, MockOfficeService, MockOfficeState } from '../services/office';
import { App } from './App';

const WIDE_VIEWPORT_MIN_PX = 680;

/** Minimal valid 1×1 transparent PNG payload (base64, no data-URI prefix). */
export const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

export const SCIENTIFIC_ABSTRACT_SELECTION =
  'Prime-editing efficiency remained below 12% across unstimulated donor T cells, limiting therapeutic translation.';

export const SCIENTIFIC_ABSTRACT_PRESET = [
  'Background: Precise correction of pathogenic point mutations in primary human lymphocytes remains constrained by delivery toxicity and variable DNA repair pathway activity.',
  SCIENTIFIC_ABSTRACT_SELECTION,
  'Methods & Results: Transient co-delivery of structured pegRNAs with an mRNA nickase increased on-target editing to 54% (n = 6 donors, p < 0.001) without detectable off-target indels.',
  'Conclusion: Stabilized RNA delivery unlocks high-efficiency non-viral genome editing in quiescent primary leukocytes.',
].join('\n\n');

const styles = {
  rail: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    padding: '8px 4px',
    borderRight: '1px solid #d1d5db',
    backgroundColor: '#f8fafc',
    color: '#1e293b',
    font: '12px/1.4 -apple-system, "Segoe UI", sans-serif',
    boxSizing: 'border-box',
    height: '100%',
  },
  railButton: {
    writingMode: 'vertical-rl',
    padding: '8px 4px',
    border: '1px solid #cbd5e1',
    borderRadius: '4px',
    backgroundColor: '#ffffff',
    color: '#0f172a',
    font: '600 11px/1.2 -apple-system, "Segoe UI", sans-serif',
    cursor: 'pointer',
  },
  panel: {
    width: 'min(440px, 50vw)',
    minWidth: '240px',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    padding: '12px',
    borderRight: '1px solid #cbd5e1',
    backgroundColor: '#f8fafc',
    color: '#0f172a',
    font: '12px/1.45 -apple-system, "Segoe UI", sans-serif',
    boxSizing: 'border-box',
    overflowY: 'auto',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
  },
  heading: {
    margin: 0,
    fontSize: '13px',
    fontWeight: 600,
  },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
    alignItems: 'center',
  },
  button: {
    padding: '4px 8px',
    border: '1px solid #cbd5e1',
    borderRadius: '4px',
    backgroundColor: '#ffffff',
    color: '#0f172a',
    font: '11px/1.3 -apple-system, "Segoe UI", sans-serif',
    cursor: 'pointer',
  },
  textarea: {
    width: '100%',
    minHeight: '150px',
    resize: 'vertical',
    padding: '8px',
    border: '1px solid #94a3b8',
    borderRadius: '4px',
    backgroundColor: '#ffffff',
    color: '#0f172a',
    font: '12px/1.5 Georgia, "Times New Roman", serif',
    boxSizing: 'border-box',
  },
  meta: {
    color: '#475569',
    fontSize: '11px',
  },
  checkboxLabel: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    fontSize: '11px',
    cursor: 'pointer',
  },
  inspector: {
    padding: '8px',
    border: '1px solid #e2e8f0',
    borderRadius: '4px',
    backgroundColor: '#ffffff',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  inspectorTitle: {
    margin: 0,
    fontSize: '11px',
    fontWeight: 600,
    color: '#334155',
  },
  list: {
    margin: 0,
    paddingLeft: '16px',
    fontSize: '11px',
    color: '#1e293b',
  },
  del: {
    color: '#b91c1c',
    textDecoration: 'line-through',
  },
  ins: {
    color: '#15803d',
    fontWeight: 600,
  },
} as const;

export interface DevDocumentWorkbenchProps {
  mock: MockOfficeService;
  defaultOpen?: boolean;
}

export function DevDocumentWorkbench({
  mock,
  defaultOpen,
}: DevDocumentWorkbenchProps): ReactElement {
  const [open, setOpen] = useState<boolean>(
    () =>
      defaultOpen ??
      (typeof window !== 'undefined' ? window.innerWidth >= WIDE_VIEWPORT_MIN_PX : true),
  );
  const [state, setState] = useState<MockOfficeState>(() => mock.getState());
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const suppressUnfocusedSelectRef = useRef(false);

  useEffect(() => {
    setState(mock.getState());
    return mock.subscribe(() => {
      setState(mock.getState());
    });
  }, [mock]);

  useEffect(() => {
    const el = textareaRef.current;
    if (el === null) return;
    if (el.selectionStart !== state.selection.start || el.selectionEnd !== state.selection.end) {
      suppressUnfocusedSelectRef.current = true;
      el.setSelectionRange(state.selection.start, state.selection.end);
    }
  }, [open, state.text, state.selection.start, state.selection.end]);

  const syncSelectionFromTextarea = useCallback(
    (el: HTMLTextAreaElement): void => {
      if (suppressUnfocusedSelectRef.current && document.activeElement !== el) {
        return;
      }
      const snapshot = mock.getState();
      const current = snapshot.selection;
      if (current.start !== el.selectionStart || current.end !== el.selectionEnd) {
        if (
          el.selectionStart !== el.selectionEnd &&
          (snapshot.selectedImages.images.length > 0 ||
            snapshot.selectedImages.undecodable.length > 0)
        ) {
          mock.setSelectedImages({ images: [], undecodable: [] });
        }
        mock.setSelection(el.selectionStart, el.selectionEnd);
      }
    },
    [mock],
  );

  useEffect(() => {
    const el = textareaRef.current;
    if (el === null) return;
    const onNativeSelect = (): void => {
      syncSelectionFromTextarea(el);
    };
    const onSelectionChange = (): void => {
      if (document.activeElement === el) {
        syncSelectionFromTextarea(el);
      }
    };
    el.addEventListener('select', onNativeSelect);
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      el.removeEventListener('select', onNativeSelect);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [open, syncSelectionFromTextarea]);

  if (!open) {
    return (
      <aside aria-label="Mock Word workbench" style={styles.rail}>
        <button
          type="button"
          style={styles.railButton}
          aria-expanded={false}
          onClick={() => {
            setOpen(true);
          }}
        >
          Open mock doc
        </button>
      </aside>
    );
  }

  const settingsEntries = Object.entries(state.documentSettings);
  const hasFigures =
    state.selectedImages.images.length > 0 || state.selectedImages.undecodable.length > 0;
  const selectionLength = state.selection.end - state.selection.start;

  return (
    <aside aria-label="Mock Word workbench" style={styles.panel}>
      <div style={styles.header}>
        <h2 style={styles.heading}>Mock Word Document</h2>
        <button
          type="button"
          style={styles.button}
          aria-expanded={true}
          onClick={() => {
            setOpen(false);
          }}
        >
          Collapse mock doc
        </button>
      </div>

      <div style={styles.row}>
        <button
          type="button"
          style={styles.button}
          onClick={() => {
            suppressUnfocusedSelectRef.current = false;
            mock.setSelectedImages({ images: [], undecodable: [] });
            mock.setText(SCIENTIFIC_ABSTRACT_PRESET);
            mock.selectText(SCIENTIFIC_ABSTRACT_SELECTION);
            const { start, end } = mock.getState().selection;
            textareaRef.current?.setSelectionRange(start, end);
            textareaRef.current?.focus();
          }}
        >
          Load scientific abstract
        </button>
        <button
          type="button"
          style={styles.button}
          onClick={() => {
            suppressUnfocusedSelectRef.current = true;
            const { start } = mock.getState().selection;
            textareaRef.current?.setSelectionRange(start, start);
            mock.setSelection(start, start);
            mock.setSelectedImages({
              images: [
                {
                  name: '/word/media/figure1.png',
                  mediaType: 'image/png',
                  dataBase64: SAMPLE_PNG_BASE64,
                },
              ],
              undecodable: [],
            });
            mock.setHostAvailable(true);
          }}
        >
          Seed PNG figure
        </button>
        <button
          type="button"
          style={styles.button}
          onClick={() => {
            suppressUnfocusedSelectRef.current = true;
            const { start } = mock.getState().selection;
            textareaRef.current?.setSelectionRange(start, start);
            mock.setSelection(start, start);
            mock.setSelectedImages({
              images: [],
              undecodable: ['image/x-wmf'],
            });
            mock.setHostAvailable(true);
          }}
        >
          Seed WMF metafile
        </button>
        {hasFigures ? (
          <button
            type="button"
            style={styles.button}
            onClick={() => {
              mock.setSelectedImages({ images: [], undecodable: [] });
            }}
          >
            Clear figures
          </button>
        ) : null}
      </div>

      <div style={styles.row}>
        <label style={styles.checkboxLabel}>
          <input
            type="checkbox"
            checked={state.hostInfo.available}
            onChange={(event) => {
              mock.setHostAvailable(event.currentTarget.checked);
            }}
          />
          Word host available
        </label>
        <button
          type="button"
          style={styles.button}
          onClick={() => {
            mock.failNextOperation();
          }}
        >
          {state.hasPendingFailure ? 'Fail next Office call (armed)' : 'Fail next Office call'}
        </button>
      </div>

      <textarea
        ref={textareaRef}
        aria-label="Mock document"
        style={styles.textarea}
        value={state.text}
        onFocus={() => {
          suppressUnfocusedSelectRef.current = false;
        }}
        onChange={(event) => {
          suppressUnfocusedSelectRef.current = false;
          const el = event.currentTarget;
          mock.setText(el.value, { start: el.selectionStart, end: el.selectionEnd });
        }}
        onSelect={(event) => {
          syncSelectionFromTextarea(event.currentTarget);
        }}
        onKeyUp={(event) => {
          syncSelectionFromTextarea(event.currentTarget);
        }}
        onMouseUp={(event) => {
          syncSelectionFromTextarea(event.currentTarget);
        }}
      />

      <div style={styles.meta}>
        {selectionLength === 0
          ? `Cursor at offset ${String(state.selection.start)} (collapsed)`
          : `Selection: ${String(state.selection.start)}–${String(state.selection.end)} (${String(selectionLength)} chars)`}
        {hasFigures
          ? ` · Figures: ${String(state.selectedImages.images.length)} decodable, ${String(state.selectedImages.undecodable.length)} undecodable`
          : ''}
      </div>

      <section aria-label="Tracked changes inspector" style={styles.inspector}>
        <h3 style={styles.inspectorTitle}>
          Tracked changes ({String(state.trackedChanges.length)})
        </h3>
        {state.trackedChanges.length === 0 ? (
          <span style={styles.meta}>None</span>
        ) : (
          <ul style={styles.list}>
            {state.trackedChanges.map((entry, idx) => (
              <li key={`${String(entry.start)}-${String(idx)}`}>
                {entry.before === '' ? null : (
                  <>
                    <span style={styles.del}>{entry.before}</span>{' '}
                  </>
                )}
                <span style={styles.ins}>{entry.after}</span>{' '}
                <span style={styles.meta}>@{String(entry.start)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Comments inspector" style={styles.inspector}>
        <h3 style={styles.inspectorTitle}>Comments ({String(state.comments.length)})</h3>
        {state.comments.length === 0 ? (
          <span style={styles.meta}>None</span>
        ) : (
          <ul style={styles.list}>
            {state.comments.map((comment, idx) => (
              <li key={`${comment.anchor}-${String(idx)}`}>
                <strong>{comment.anchor === '' ? '(cursor)' : `“${comment.anchor}”`}:</strong>{' '}
                {comment.text}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Document settings inspector" style={styles.inspector}>
        <h3 style={styles.inspectorTitle}>Document settings ({String(settingsEntries.length)})</h3>
        {settingsEntries.length === 0 ? (
          <span style={styles.meta}>None</span>
        ) : (
          <ul style={styles.list}>
            {settingsEntries.map(([key, val]) => (
              <li key={key}>
                <code>{key}</code> = <code>{val}</code>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}

/** Reactive bridge keeping `<App hostInfo>` synced with `mock.setHostAvailable`. */
export function DevHostApp({ mock }: { mock: MockOfficeService }): ReactElement {
  const [hostInfo, setHostInfo] = useState<HostInfo>(() => mock.getState().hostInfo);
  useEffect(
    () =>
      mock.subscribe(() => {
        setHostInfo(mock.getState().hostInfo);
      }),
    [mock],
  );
  return <App hostInfo={hostInfo} />;
}
