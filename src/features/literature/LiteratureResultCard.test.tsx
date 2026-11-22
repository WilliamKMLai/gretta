import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { initServices, setServices } from '../../app/services';
import { MockOfficeService, type HostInfo } from '../../services/office';
import type { AssessedRecord } from '../../types/literature';
import { ResultCard } from './LiteratureResultCard';

const BROWSER_HOST: HostInfo = { available: false, host: 'unknown', platform: 'unknown' };

function makeEntry(abstractLength = 280): AssessedRecord {
  return {
    record: {
      id: 'doi:10.1038/s41586-025-00001-1',
      doi: '10.1038/s41586-025-00001-1',
      pmid: '123456',
      arxivId: null,
      openAlexId: null,
      title: 'Precision Genome Editing in Primary Cells',
      authors: [
        { family: 'Lin', given: 'Mei' },
        { family: 'Gomez', given: 'Carlos' },
      ],
      containerTitle: 'Nature Biotechnology',
      issued: { year: 2025, month: 6, day: 1 },
      abstract: 'A'.repeat(abstractLength),
      type: 'article',
      url: 'https://doi.org/10.1038/s41586-025-00001-1',
      discoveredVia: 'pubmed',
    },
    signals: {
      openAlex: null,
      pubmed: { inPubMed: true, medlineIndexed: true },
      crossref: null,
    },
    updates: { checked: true, updates: [] },
    relevance: 0.9,
    stance: null,
    tier: 'queued',
  };
}

afterEach(() => {
  initServices(BROWSER_HOST);
});

describe('ResultCard', () => {
  it('renders semantic h3 title, focusable badge tooltips, and expandable abstract disclosure', async () => {
    const user = userEvent.setup();
    render(
      <FluentProvider theme={webLightTheme}>
        <ResultCard
          entry={makeEntry(260)}
          index={1}
          minVenueCitedness={1}
          suppressedUncheckedIds={new Set(['crossref', 'venue'])}
        />
      </FluentProvider>,
    );

    const heading = screen.getByRole('heading', {
      level: 3,
      name: 'Precision Genome Editing in Primary Cells',
    });
    expect(heading).toBeInTheDocument();

    const badge = screen.getByText('MEDLINE-indexed');
    expect(badge).toHaveAttribute('tabindex', '0');
    expect(badge).toHaveAttribute('aria-describedby');
    expect(badge).not.toHaveAttribute('title');

    const toggle = screen.getByRole('button', { name: 'Show full abstract' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('omits abstract toggle when abstract is short (<= 220 chars)', () => {
    render(
      <FluentProvider theme={webLightTheme}>
        <ResultCard
          entry={makeEntry(120)}
          index={1}
          minVenueCitedness={1}
          suppressedUncheckedIds={new Set()}
        />
      </FluentProvider>,
    );

    expect(screen.queryByRole('button', { name: /show full abstract/i })).not.toBeInTheDocument();
  });

  it('inserts in-text citation via Cite and copies Reference, BibTeX, and DOI / Link', async () => {
    const user = userEvent.setup();
    const mockOffice = new MockOfficeService({ initialText: 'Claim here' });
    mockOffice.setSelection(10, 10);
    const copy = vi.fn(() => Promise.resolve());
    setServices({ office: mockOffice, clipboard: { copy } });

    render(
      <FluentProvider theme={webLightTheme}>
        <ResultCard
          entry={makeEntry(100)}
          index={1}
          minVenueCitedness={1}
          suppressedUncheckedIds={new Set()}
        />
      </FluentProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Cite' }));
    expect(mockOffice.getState().text).toBe('Claim here(Lin & Gomez, 2025)');

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Reference' }));
    expect(copy).toHaveBeenLastCalledWith(
      'Lin, M., Gomez, C. (2025). Precision Genome Editing in Primary Cells. Nature Biotechnology. https://doi.org/10.1038/s41586-025-00001-1',
    );

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    await user.click(await screen.findByRole('menuitem', { name: 'BibTeX' }));
    expect(copy).toHaveBeenLastCalledWith(expect.stringContaining('@article{lin2025precision,'));

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    await user.click(await screen.findByRole('menuitem', { name: 'DOI / Link' }));
    expect(copy).toHaveBeenLastCalledWith('https://doi.org/10.1038/s41586-025-00001-1');
  });
});
