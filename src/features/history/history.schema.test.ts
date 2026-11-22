import { describe, expect, it } from 'vitest';
import { persistedHistorySchema } from './history.schema';

describe('persistedHistorySchema', () => {
  it('preserves contextExcerpt and retrieved chunk figure provenance across reload', () => {
    const raw = {
      records: [
        {
          id: 'rec-1',
          createdAt: '2026-07-22T12:00:00.000Z',
          prompt: 'Verify this figure claim',
          response: 'Verified against Figure 3.',
          model: 'llama3.1:8b',
          outcome: 'completed',
          templateId: 'scientific-writing',
          templateName: 'Scientific Writing',
          contextSource: 'selection',
          contextExcerpt: {
            text: 'Selected results paragraph.',
            totalChars: 1200,
          },
          sources: [
            {
              collectionId: 'refs',
              source: 'results.pdf',
              locator: { page: 7, paragraph: null },
              text: 'Figure 3 shows dose-dependent inhibition.',
              score: 0.92,
              figure: {
                id: 'fig-3',
                caption: 'Figure 3: Dose-response curve',
                described: true,
              },
            },
          ],
          applied: { kind: 'replace', at: '2026-07-22T12:01:00.000Z' },
        },
      ],
    };

    const parsed = persistedHistorySchema.parse(raw);
    expect(parsed.records[0]?.contextExcerpt).toEqual({
      text: 'Selected results paragraph.',
      totalChars: 1200,
    });
    expect(parsed.records[0]?.sources?.[0]?.figure).toEqual({
      id: 'fig-3',
      caption: 'Figure 3: Dose-response curve',
      described: true,
    });
  });

  it('omits absent optional keys cleanly under exactOptionalPropertyTypes', () => {
    const parsed = persistedHistorySchema.parse({
      records: [
        {
          id: 'rec-2',
          createdAt: '2026-07-22T12:00:00.000Z',
          prompt: 'Hello',
          response: 'World',
          model: 'llama3.1:8b',
          outcome: 'completed',
          sources: [
            {
              collectionId: 'refs',
              source: 'notes.md',
              locator: { page: null, paragraph: 1 },
              text: 'Plain prose chunk',
              score: 0.75,
            },
          ],
        },
      ],
    });

    const record = parsed.records[0];
    expect(record).toBeDefined();
    expect('contextExcerpt' in (record ?? {})).toBe(false);
    expect('figure' in (record?.sources?.[0] ?? {})).toBe(false);
  });
});
