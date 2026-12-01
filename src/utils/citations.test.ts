import { describe, expect, it } from 'vitest';
import { formatChunkCitation } from './citations';

describe('formatChunkCitation', () => {
  it('formats page locators, paragraph locators, and bare sources', () => {
    expect(formatChunkCitation({ source: 'paper.pdf', locator: { page: 4, paragraph: 2 } })).toBe(
      'paper.pdf, p. 4',
    );
    expect(formatChunkCitation({ source: 'notes.md', locator: { page: null, paragraph: 7 } })).toBe(
      'notes.md, ¶7',
    );
    expect(
      formatChunkCitation({ source: 'plain.txt', locator: { page: null, paragraph: null } }),
    ).toBe('plain.txt');
  });
});
