import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { AppErrorBoundary } from './AppErrorBoundary';
import { noteBootInfo, resetBootDiagnosticsForTests } from './bootDiagnostics';
import { setServices } from './services';

function Bomb(): never {
  throw new Error('kaboom in render');
}

describe('AppErrorBoundary', () => {
  beforeEach(() => {
    resetBootDiagnosticsForTests();
  });

  it('renders children when healthy', () => {
    render(
      <AppErrorBoundary>
        <div>healthy child</div>
      </AppErrorBoundary>,
    );
    expect(screen.getByText('healthy child')).toBeInTheDocument();
  });

  it('catches render-time throws, includes boot forensics, and copies via clipboard service', async () => {
    const copy = vi.fn().mockResolvedValue(undefined);
    setServices({ clipboard: { copy } });
    noteBootInfo('host=Word platform=Mac');

    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('kaboom in render');
    expect(alert).toHaveTextContent('GRETTA build:');
    expect(alert).toHaveTextContent('[boot] host=Word platform=Mac');
    expect(screen.getByRole('button', { name: 'Reload pane' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }));
    await waitFor(() => {
      expect(copy).toHaveBeenCalledTimes(1);
    });
    expect(copy.mock.calls[0]?.[0]).toContain('Render error: kaboom in render');
    expect(copy.mock.calls[0]?.[0]).toContain('[boot] host=Word platform=Mac');
    expect(screen.getByText('Copied to clipboard.')).toBeInTheDocument();

    spy.mockRestore();
  });

  it('recovers without reloading when Try again is clicked after a transient throw', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let shouldThrow = true;

    function MaybeBomb(): ReactElement {
      if (shouldThrow) throw new Error('transient crash');
      return <div>recovered view</div>;
    }

    render(
      <AppErrorBoundary>
        <MaybeBomb />
      </AppErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('transient crash');
    shouldThrow = false;

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('recovered view')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();

    spy.mockRestore();
  });
});
