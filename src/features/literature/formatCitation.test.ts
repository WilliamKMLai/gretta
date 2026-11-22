import type { LiteratureRecord } from '../../types/literature';
import {
  formatBibtex,
  formatInTextCitation,
  formatRecordLink,
  formatReferenceLine,
} from './formatCitation';

function makeRecord(overrides: Partial<LiteratureRecord> = {}): LiteratureRecord {
  return {
    id: 'doi:10.1038/s41586-025-00001-1',
    doi: '10.1038/s41586-025-00001-1',
    pmid: '39999999',
    arxivId: null,
    openAlexId: 'W123',
    title: 'The CRISPR base editing landscape in primary human cells',
    authors: [
      { family: 'Álvarez', given: 'María Elena' },
      { family: 'Chen', given: 'Wei-Lin' },
      { family: 'Patel', given: 'Rohan' },
    ],
    containerTitle: 'Nature',
    issued: { year: 2025, month: 3, day: 14 },
    abstract: 'Base editors enable precise single-nucleotide conversions.',
    type: 'article',
    url: 'https://www.nature.com/articles/s41586-025-00001-1',
    discoveredVia: 'pubmed',
    ...overrides,
  };
}

describe('formatCitation', () => {
  it('formats 1, 2, 3+, and 0 author in-text citations deterministically', () => {
    expect(
      formatInTextCitation(makeRecord({ authors: [{ family: 'Smith', given: 'Jane' }] })),
    ).toBe('(Smith, 2025)');
    expect(
      formatInTextCitation(
        makeRecord({
          authors: [
            { family: 'Smith', given: 'Jane' },
            { family: 'Jones', given: 'Alex' },
          ],
        }),
      ),
    ).toBe('(Smith & Jones, 2025)');
    expect(formatInTextCitation(makeRecord())).toBe('(Álvarez et al., 2025)');
    expect(formatInTextCitation(makeRecord({ authors: [], issued: null }))).toBe(
      '(The CRISPR base editing…, n.d.)',
    );
  });

  it('formats a complete single-line plain-text reference with canonical DOI link', () => {
    expect(formatReferenceLine(makeRecord())).toBe(
      'Álvarez, M. E., Chen, W.-L., Patel, R. (2025). The CRISPR base editing landscape in primary human cells. Nature. https://doi.org/10.1038/s41586-025-00001-1',
    );
  });

  it('escapes special LaTeX characters and produces a deterministic BibTeX entry', () => {
    const bib = formatBibtex(
      makeRecord({
        title: '50% efficiency in α_1 & β_2 editing',
        type: 'preprint',
        containerTitle: 'bioRxiv',
      }),
    );
    expect(bib).toContain('@misc{alvarez2025efficiency,');
    expect(bib).toContain('author = {Álvarez, María Elena and Chen, Wei-Lin and Patel, Rohan},');
    expect(bib).toContain('title = {50\\% efficiency in α\\_1 \\& β\\_2 editing},');
    expect(bib).toContain('howpublished = {bioRxiv},');
    expect(bib).toContain('year = {2025},');
    expect(bib).toContain('month = mar,');
    expect(bib).toContain('doi = {10.1038/s41586-025-00001-1},');
  });

  it('resolves record links across DOI, explicit URL, PubMed, arXiv, and missing ids', () => {
    expect(formatRecordLink(makeRecord({ doi: 'https://doi.org/10.1000/xyz' }))).toBe(
      'https://doi.org/10.1000/xyz',
    );
    expect(formatRecordLink(makeRecord({ doi: null, url: 'https://example.org/paper' }))).toBe(
      'https://example.org/paper',
    );
    expect(formatRecordLink(makeRecord({ doi: null, url: null, pmid: '12345' }))).toBe(
      'https://pubmed.ncbi.nlm.nih.gov/12345/',
    );
    expect(
      formatRecordLink(makeRecord({ doi: null, url: null, pmid: null, arxivId: '2501.01234' })),
    ).toBe('https://arxiv.org/abs/2501.01234');
    expect(
      formatRecordLink(makeRecord({ doi: null, url: null, pmid: null, arxivId: null })),
    ).toBeNull();
  });
});
