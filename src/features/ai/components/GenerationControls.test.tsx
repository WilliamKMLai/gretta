import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useStreamStore } from '../stream.store';
import { GenerationControls } from './GenerationControls';

const initial = useStreamStore.getState();
beforeEach(() => {
  useStreamStore.setState(initial, true);
});

const renderControls = (reason?: string, onGenerate = (): void => undefined): void => {
  render(
    <FluentProvider theme={webLightTheme}>
      <GenerationControls
        onGenerate={onGenerate}
        {...(reason === undefined ? {} : { generateDisabledReason: reason })}
      />
    </FluentProvider>,
  );
};

describe('GenerationControls', () => {
  it('idle: Generate enabled with aria-keyshortcuts, Stop and Clear disabled', () => {
    renderControls();
    const generate = screen.getByRole('button', { name: 'Generate' });
    const stop = screen.getByRole('button', { name: 'Stop' });
    expect(generate).toBeEnabled();
    expect(generate).toHaveAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter');
    expect(stop).toBeDisabled();
    expect(stop).toHaveAttribute('aria-keyshortcuts', 'Escape');
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
  });

  it('active: Stop enabled and cancels the machine', async () => {
    const user = userEvent.setup();
    useStreamStore.getState().start({ model: 'llama3.1:8b', promptId: null });
    useStreamStore.getState().appendToken('partial');
    renderControls();
    expect(screen.getByRole('button', { name: 'Generate' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(useStreamStore.getState().status).toBe('cancelled');
  });

  it('vetoes Generate via disabledFocusable when a disabled reason is supplied', async () => {
    const user = userEvent.setup();
    const onGenerate = vi.fn();
    renderControls('Pick a model first', onGenerate);
    const generate = screen.getByRole('button', { name: 'Generate' });
    expect(generate).toHaveAttribute('aria-disabled', 'true');
    expect(generate).not.toHaveAttribute('disabled');
    generate.focus();
    expect(generate).toHaveFocus();
    await user.click(generate);
    expect(onGenerate).not.toHaveBeenCalled();
  });

  it('hands off focus Generate -> Stop on start and Stop -> Generate on completion when focused inside', () => {
    renderControls(undefined, () => {
      useStreamStore.getState().start({ model: 'llama3.1:8b', promptId: null });
    });

    const generate = screen.getByRole('button', { name: 'Generate' });
    const stop = screen.getByRole('button', { name: 'Stop' });
    generate.focus();
    expect(generate).toHaveFocus();

    act(() => {
      generate.click();
    });
    expect(stop).toHaveFocus();

    act(() => {
      useStreamStore.getState().complete({
        totalDurationMs: 100,
        evalCount: 5,
        promptEvalCount: 5,
        tokensPerSecond: 50,
      });
    });
    expect(generate).toHaveFocus();
  });
});
