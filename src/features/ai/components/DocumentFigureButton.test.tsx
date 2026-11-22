import { FluentProvider, Toaster, webLightTheme } from '@fluentui/react-components';
import { render, screen } from '@testing-library/react';
import { APP_TOASTER_ID } from '../../../components/toaster';
import { MAX_ATTACHMENTS, useAttachmentsStore } from '../attachments.store';
import { DocumentFigureButton } from './DocumentFigureButton';

beforeEach(() => {
  useAttachmentsStore.getState().clear();
});

describe('DocumentFigureButton', () => {
  it('renders nothing outside Word and uses disabledFocusable when full inside Word', () => {
    const { rerender } = render(
      <FluentProvider theme={webLightTheme}>
        <Toaster toasterId={APP_TOASTER_ID} />
        <DocumentFigureButton available={false} />
      </FluentProvider>,
    );
    expect(
      screen.queryByRole('button', { name: 'Use the figure selected in the document' }),
    ).not.toBeInTheDocument();

    useAttachmentsStore.getState().add(
      Array.from({ length: MAX_ATTACHMENTS }, (_, index) => ({
        id: `img-${String(index)}`,
        name: `fig-${String(index)}.png`,
        dataBase64: 'AAAA',
        width: 10,
        height: 10,
        bytes: 3,
      })),
    );

    rerender(
      <FluentProvider theme={webLightTheme}>
        <Toaster toasterId={APP_TOASTER_ID} />
        <DocumentFigureButton available />
      </FluentProvider>,
    );

    const button = screen.getByRole('button', {
      name: 'Use the figure selected in the document',
    });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    button.focus();
    expect(button).toHaveFocus();
  });
});
