/**
 * Last-resort React error boundary (ARCHITECTURE.md §12). Catches render-time
 * throws after mount and shows a readable, copyable report instead of React's
 * blank unmount. Plain DOM + inline styles on purpose — it must render even
 * when Fluent or the theme layer is the thing that broke.
 */
import { Component } from 'react';
import type { CSSProperties, ErrorInfo, ReactNode } from 'react';
import { formatCrashReport } from './bootDiagnostics';
import { getServices } from './services';

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  error: Error | null;
  copyState: 'idle' | 'copied' | 'failed';
}

const BUTTON_STYLE: CSSProperties = {
  padding: '6px 14px',
  border: '1px solid #7f1d1d',
  borderRadius: 4,
  background: '#fff',
  color: '#7f1d1d',
  font: 'inherit',
  cursor: 'pointer',
};

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  override state: AppErrorBoundaryState = { error: null, copyState: 'idle' };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error, copyState: 'idle' };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[GRETTA] render error', error, info.componentStack);
  }

  override render(): ReactNode {
    const { error, copyState } = this.state;
    if (error === null) return this.props.children;
    const report = formatCrashReport('Render error', error);
    return (
      <div
        role="alert"
        style={{
          boxSizing: 'border-box',
          height: '100%',
          overflow: 'auto',
          padding: 16,
          font: '13px/1.5 -apple-system, "Segoe UI", sans-serif',
          background: '#fef2f2',
          color: '#7f1d1d',
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>GRETTA hit an error</div>
        <div>{error.message}</div>
        <pre
          style={{
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            background: '#fff',
            border: '1px solid #fecaca',
            borderRadius: 4,
            padding: 8,
            margin: '12px 0',
            fontSize: 11,
            maxHeight: '45%',
            overflow: 'auto',
          }}
        >
          {report}
        </pre>
        <div style={{ marginBottom: 12 }}>
          Copy the details above when reporting this, then try again or reload the pane.
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            onClick={() => {
              void getServices()
                .clipboard.copy(report)
                .then(
                  () => {
                    this.setState({ copyState: 'copied' });
                  },
                  () => {
                    this.setState({ copyState: 'failed' });
                  },
                );
            }}
            style={BUTTON_STYLE}
          >
            Copy diagnostics
          </button>
          <button
            type="button"
            onClick={() => {
              this.setState({ error: null, copyState: 'idle' });
            }}
            style={BUTTON_STYLE}
          >
            Try again
          </button>
          <button
            type="button"
            onClick={() => {
              location.reload();
            }}
            style={BUTTON_STYLE}
          >
            Reload pane
          </button>
          {copyState !== 'idle' && (
            <span role="status" aria-live="polite" style={{ fontSize: 12 }}>
              {copyState === 'copied' ? 'Copied to clipboard.' : 'Copy failed — select text above.'}
            </span>
          )}
        </div>
      </div>
    );
  }
}
