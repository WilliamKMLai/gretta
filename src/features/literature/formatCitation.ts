/**
 * Deterministic client-side citation formatting (ADR-028, ADR-029).
 *
 * 100% pure string assembly from `LiteratureRecord` — zero network requests and
 * zero LLM calls, so citations never fabricate identifiers or leak manuscript
 * state ahead of full CSL-XML / Zotero integration (ROADMAP Phase 16).
 */
import type { Contributor, LiteratureRecord } from '../../types/literature';

const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'over', 'under']);

const BIBTEX_MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
] as const;

function cleanDoi(doi: string): string {
  return doi
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//iu, '')
    .trim();
}

/** Canonical external URL for a record (DOI preferred, then URL/PMID/arXiv). */
export function formatRecordLink(record: LiteratureRecord): string | null {
  if (record.doi !== null && record.doi.trim() !== '') {
    return `https://doi.org/${cleanDoi(record.doi)}`;
  }
  if (record.url !== null && record.url.trim() !== '') {
    return record.url.trim();
  }
  if (record.pmid !== null && record.pmid.trim() !== '') {
    return `https://pubmed.ncbi.nlm.nih.gov/${record.pmid.trim()}/`;
  }
  if (record.arxivId !== null && record.arxivId.trim() !== '') {
    return `https://arxiv.org/abs/${record.arxivId.trim()}`;
  }
  return null;
}

function validAuthors(authors: readonly Contributor[]): Contributor[] {
  return authors
    .map((author) => ({
      family: author.family.trim(),
      given: author.given === null ? null : author.given.trim(),
    }))
    .filter((author) => author.family !== '');
}

function shortenTitle(title: string): string {
  const words = title.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return 'Anonymous';
  if (words.length <= 4) return words.join(' ');
  return `${words.slice(0, 4).join(' ')}…`;
}

/**
 * Parenthetical author-year citation for insertion into prose, e.g.
 * `(Smith, 2025)`, `(Smith & Jones, 2025)`, or `(Smith et al., 2025)`.
 */
export function formatInTextCitation(record: LiteratureRecord): string {
  const authors = validAuthors(record.authors);
  let authorPart: string;
  if (authors.length === 0) {
    authorPart = shortenTitle(record.title);
  } else if (authors.length === 1) {
    authorPart = authors[0]?.family ?? 'Anonymous';
  } else if (authors.length === 2) {
    authorPart = `${authors[0]?.family ?? ''} & ${authors[1]?.family ?? ''}`;
  } else {
    authorPart = `${authors[0]?.family ?? ''} et al.`;
  }
  const year = record.issued !== null ? String(record.issued.year) : 'n.d.';
  return `(${authorPart}, ${year})`;
}

function formatInitials(given: string): string {
  return given
    .split(/[\s.]+/u)
    .filter(Boolean)
    .map((token) =>
      token
        .split('-')
        .filter(Boolean)
        .map((part) => `${part[0]?.toUpperCase() ?? ''}.`)
        .join('-'),
    )
    .join(' ');
}

function formatReferenceAuthor(author: Contributor): string {
  if (author.given === null || author.given === '') {
    return author.family;
  }
  const initials = formatInitials(author.given);
  return initials === '' ? author.family : `${author.family}, ${initials}`;
}

function ensureTerminalPeriod(text: string): string {
  const trimmed = text.trim();
  if (trimmed === '') return '';
  return /[.?!]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Single-line bibliographic reference suitable for a manuscript References
 * section (APA-ish plain text, matching ADR-007/026 plain-text insertion).
 */
export function formatReferenceLine(record: LiteratureRecord): string {
  const authors = validAuthors(record.authors);
  const maxListed = 6;
  const authorBlock =
    authors.length === 0
      ? ''
      : authors.length <= maxListed
        ? authors.map(formatReferenceAuthor).join(', ')
        : `${authors.slice(0, maxListed).map(formatReferenceAuthor).join(', ')}, et al.`;

  const year = record.issued !== null ? `(${String(record.issued.year)}).` : '(n.d.).';
  const title = ensureTerminalPeriod(record.title);
  const venue =
    record.containerTitle !== null && record.containerTitle.trim() !== ''
      ? ensureTerminalPeriod(record.containerTitle)
      : '';
  const link = formatRecordLink(record) ?? '';

  return [authorBlock === '' ? null : ensureTerminalPeriod(authorBlock), year, title, venue, link]
    .filter((segment): segment is string => segment !== null && segment !== '')
    .join(' ');
}

function asciiSlug(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '');
}

function buildBibtexKey(record: LiteratureRecord): string {
  const authors = validAuthors(record.authors);
  const firstAuthor = asciiSlug(authors[0]?.family ?? '') || 'work';
  const year = record.issued !== null ? String(record.issued.year) : 'nd';
  const titleWord =
    record.title
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/gu, '')
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .find((word) => word.length >= 3 && !STOP_WORDS.has(word)) ?? '';
  return `${firstAuthor}${year}${titleWord}`;
}

function escapeBibtex(value: string): string {
  return value
    .replace(/\\/gu, '\\textbackslash{}')
    .replace(/([{}&%$#_])/gu, '\\$1')
    .replace(/~/gu, '\\textasciitilde{}')
    .replace(/\^/gu, '\\textasciicircum{}');
}

function bibtexEntryType(type: LiteratureRecord['type']): 'article' | 'incollection' | 'misc' {
  if (type === 'chapter') return 'incollection';
  if (type === 'preprint' || type === 'dataset' || type === 'other') return 'misc';
  return 'article';
}

/** Deterministic BibTeX entry for `.bib` files and reference managers. */
export function formatBibtex(record: LiteratureRecord): string {
  const entryType = bibtexEntryType(record.type);
  const key = buildBibtexKey(record);
  const authors = validAuthors(record.authors);
  const fields: [string, string][] = [];

  if (authors.length > 0) {
    const formattedAuthors = authors
      .map((author) =>
        author.given === null || author.given === ''
          ? `{${escapeBibtex(author.family)}}`
          : `${escapeBibtex(author.family)}, ${escapeBibtex(author.given)}`,
      )
      .join(' and ');
    fields.push(['author', `{${formattedAuthors}}`]);
  }

  fields.push(['title', `{${escapeBibtex(record.title.trim())}}`]);

  if (record.containerTitle !== null && record.containerTitle.trim() !== '') {
    const venueField =
      entryType === 'incollection'
        ? 'booktitle'
        : entryType === 'misc'
          ? 'howpublished'
          : 'journal';
    fields.push([venueField, `{${escapeBibtex(record.containerTitle.trim())}}`]);
  }

  if (record.issued !== null) {
    fields.push(['year', `{${String(record.issued.year)}}`]);
    const month = record.issued.month;
    if (month !== null && month >= 1 && month <= 12) {
      const monthCode = BIBTEX_MONTHS[month - 1];
      if (monthCode !== undefined) fields.push(['month', monthCode]);
    }
  }

  if (record.doi !== null && record.doi.trim() !== '') {
    fields.push(['doi', `{${escapeBibtex(cleanDoi(record.doi))}}`]);
  }
  if (record.pmid !== null && record.pmid.trim() !== '') {
    fields.push(['pmid', `{${escapeBibtex(record.pmid.trim())}}`]);
  }
  if (record.arxivId !== null && record.arxivId.trim() !== '') {
    fields.push(['eprint', `{${escapeBibtex(record.arxivId.trim())}}`]);
  }
  const link = formatRecordLink(record);
  if (link !== null) {
    fields.push(['url', `{${escapeBibtex(link)}}`]);
  }

  const lines = fields.map(([name, val]) => `  ${name} = ${val},`);
  return `@${entryType}{${key},\n${lines.join('\n')}\n}`;
}
