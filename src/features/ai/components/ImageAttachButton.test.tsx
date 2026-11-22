import { FluentProvider, Toaster, webLightTheme } from '@fluentui/react-components';
import { render, screen } from '@testing-library/react';
import { APP_TOASTER_ID } from '../../../components/toaster';
import { MAX_ATTACHMENTS, useAttachmentsStore } from '../attachments.store';
import { ImageAttachButton } from './ImageAttachButton';

beforeEach(() => {
  useAttachmentsStore.getState().clear();
});

describe('ImageAttachButton', () => {
  it('uses disabledFocusable when MAX_ATTACHMENTS is reached so keyboard users can reach the tooltip', () => {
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

    render(
      <FluentProvider theme={webLightTheme}>
        <Toaster toasterId={APP_TOASTER_ID} />
        <ImageAttachButton />
      </FluentProvider>,
    );

    const button = screen.getByRole('button', { name: 'Attach an image' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    button.focus();
    expect(button).toHaveFocus();
  });
});
