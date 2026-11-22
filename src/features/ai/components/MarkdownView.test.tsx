import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen } from '@testing-library/react';
import { MarkdownView } from './MarkdownView';

describe('MarkdownView', () => {
  it('renders semantic h3-h5 headings and blockquote elements using pure JSX', () => {
    const { container } = render(
      <FluentProvider theme={webLightTheme}>
        <MarkdownView
          text={'# Top heading\n\n## Section heading\n\n### Subheading\n\n> Quoted finding'}
        />
      </FluentProvider>,
    );

    expect(screen.getByRole('heading', { level: 3, name: 'Top heading' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 4, name: 'Section heading' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 5, name: 'Subheading' })).toBeInTheDocument();

    const quote = container.querySelector('blockquote');
    expect(quote).not.toBeNull();
    expect(quote).toHaveTextContent('Quoted finding');
  });

  it('renders links as inert text and never injects raw HTML markup (ADR-026)', () => {
    const { container } = render(
      <FluentProvider theme={webLightTheme}>
        <MarkdownView text={'See [paper](https://example.org) and <script>alert(1)</script>'} />
      </FluentProvider>,
    );

    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByText(/\(https:\/\/example\.org\)/)).toBeInTheDocument();
    expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeInTheDocument();
  });
});
