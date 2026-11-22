import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement, ReactNode } from 'react';
import { ModelPullControl } from './ModelPullControl';

function wrap(children: ReactNode): ReactElement {
  return <FluentProvider theme={webLightTheme}>{children}</FluentProvider>;
}

describe('ModelPullControl', () => {
  it('renders idle download button with size hint and ADR-028 outbound-download disclosure', async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();

    render(
      wrap(
        <ModelPullControl
          modelName="llama3.1:8b"
          sizeHint="~4.7 GB"
          isPulling={false}
          status={null}
          completed={null}
          total={null}
          fraction={undefined}
          error={null}
          onStart={onStart}
          onCancel={vi.fn()}
        />,
      ),
    );

    const button = screen.getByRole('button', { name: 'Download llama3.1:8b (~4.7 GB)' });
    expect(button).toBeInTheDocument();
    expect(
      screen.getByText(/Downloads model weights from ollama\.com via your local Ollama/i),
    ).toBeInTheDocument();

    await user.click(button);
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('renders indeterminate progress when total is absent and determinate progress with bytes/percent when present', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();

    const { rerender } = render(
      wrap(
        <ModelPullControl
          modelName="llama3.1:8b"
          sizeHint="~4.7 GB"
          isPulling={true}
          status="pulling manifest"
          completed={null}
          total={null}
          fraction={undefined}
          error={null}
          onStart={vi.fn()}
          onCancel={onCancel}
        />,
      ),
    );

    expect(
      screen.getByRole('progressbar', { name: 'Downloading llama3.1:8b' }),
    ).not.toHaveAttribute('aria-valuenow');
    expect(screen.getByText('pulling manifest')).toHaveAttribute('aria-live', 'polite');

    rerender(
      wrap(
        <ModelPullControl
          modelName="llama3.1:8b"
          sizeHint="~4.7 GB"
          isPulling={true}
          status="pulling 8eeb52dfb3bb"
          completed={2_350_000_000}
          total={4_700_000_000}
          fraction={0.5}
          error={null}
          onStart={vi.fn()}
          onCancel={onCancel}
        />,
      ),
    );

    expect(screen.getByRole('progressbar', { name: 'Downloading llama3.1:8b' })).toHaveAttribute(
      'aria-valuenow',
      '0.5',
    );
    expect(screen.getByText(/2\.4 GB \/ 4\.7 GB \(50%\)/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('renders a retryable error state while preserving ADR-028 disclosure', async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();

    render(
      wrap(
        <ModelPullControl
          modelName="nomic-embed-text:latest"
          isPulling={false}
          status={null}
          completed={null}
          total={null}
          fraction={undefined}
          error="pull model manifest: file does not exist"
          onStart={onStart}
          onCancel={vi.fn()}
        />,
      ),
    );

    expect(screen.getByRole('alert')).toHaveTextContent('pull model manifest: file does not exist');
    expect(
      screen.getByText(/Downloads model weights from ollama\.com via your local Ollama/i),
    ).toBeInTheDocument();

    const retry = screen.getByRole('button', {
      name: 'Retry download: nomic-embed-text:latest (~274 MB)',
    });
    await user.click(retry);
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});
