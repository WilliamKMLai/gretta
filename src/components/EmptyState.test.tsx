import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen } from '@testing-library/react';
import { EmptyState } from './EmptyState';

describe('EmptyState', () => {
  it('renders an h2 heading without a spurious live role="status"', () => {
    render(
      <FluentProvider theme={webLightTheme}>
        <EmptyState title="Ready when you are" body="Select prose to get started." />
      </FluentProvider>,
    );

    expect(
      screen.getByRole('heading', { level: 2, name: 'Ready when you are' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Select prose to get started.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
