import { DEFAULT_SETTINGS } from './settings.store';
import {
  LIMITS,
  contactEmailFieldSchema,
  openAlexKeyFieldSchema,
  seedFieldSchema,
  urlFieldSchema,
} from './settings.schema';

describe('urlFieldSchema', () => {
  it('trims a valid http or https URL', () => {
    expect(urlFieldSchema.safeParse('  https://localhost:11435  ')).toEqual({
      success: true,
      data: 'https://localhost:11435',
    });
    expect(urlFieldSchema.safeParse('  http://localhost:11436  ')).toEqual({
      success: true,
      data: 'http://localhost:11436',
    });
  });

  it('rejects URLs without a scheme, empty strings, and non-http schemes', () => {
    expect(urlFieldSchema.safeParse('localhost:11434').success).toBe(false);
    expect(urlFieldSchema.safeParse('').success).toBe(false);
    expect(urlFieldSchema.safeParse('ftp://localhost:11434').success).toBe(false);
  });
});

describe('seedFieldSchema', () => {
  it('parses blank as null, accepts signed integers, and rejects non-integers', () => {
    expect(seedFieldSchema.safeParse('')).toEqual({ success: true, data: null });
    expect(seedFieldSchema.safeParse('42')).toEqual({ success: true, data: 42 });
    expect(seedFieldSchema.safeParse(' -7 ')).toEqual({ success: true, data: -7 });
    expect(seedFieldSchema.safeParse('12.5').success).toBe(false);
    expect(seedFieldSchema.safeParse('abc').success).toBe(false);
  });
});

describe('LIMITS', () => {
  it('keeps default sampling and context settings within control bounds', () => {
    expect(DEFAULT_SETTINGS.temperature).toBeGreaterThanOrEqual(LIMITS.temperature.min);
    expect(DEFAULT_SETTINGS.temperature).toBeLessThanOrEqual(LIMITS.temperature.max);
    expect(DEFAULT_SETTINGS.topP).toBeGreaterThanOrEqual(LIMITS.topP.min);
    expect(DEFAULT_SETTINGS.topP).toBeLessThanOrEqual(LIMITS.topP.max);
    expect(DEFAULT_SETTINGS.topK).toBeGreaterThanOrEqual(LIMITS.topK.min);
    expect(DEFAULT_SETTINGS.topK).toBeLessThanOrEqual(LIMITS.topK.max);
    expect(DEFAULT_SETTINGS.contextLength).toBeGreaterThanOrEqual(LIMITS.contextLength.min);
    expect(DEFAULT_SETTINGS.contextLength).toBeLessThanOrEqual(LIMITS.contextLength.max);
    expect(DEFAULT_SETTINGS.responseReservePct).toBeGreaterThanOrEqual(
      LIMITS.responseReservePct.min,
    );
    expect(DEFAULT_SETTINGS.responseReservePct).toBeLessThanOrEqual(LIMITS.responseReservePct.max);
    expect(urlFieldSchema.safeParse(DEFAULT_SETTINGS.ollamaUrl).success).toBe(true);
    expect(urlFieldSchema.safeParse(DEFAULT_SETTINGS.kbUrl).success).toBe(true);
  });
});

describe('literature settings (ADR-028)', () => {
  it('ships every source off, so nothing can leave the machine unasked', () => {
    expect(DEFAULT_SETTINGS.litEnabled).toBe(false);
    expect(Object.values(DEFAULT_SETTINGS.litSources).some(Boolean)).toBe(false);
    expect(DEFAULT_SETTINGS.litVerification).toBe(false);
  });

  it('keeps Crossref out of the search sources, since it only verifies', () => {
    expect(DEFAULT_SETTINGS.litSources).not.toHaveProperty('crossref');
    expect(DEFAULT_SETTINGS.litSources).toHaveProperty('openalex');
  });

  it('inherits the general model when no drafting model is chosen', () => {
    expect(DEFAULT_SETTINGS.litDraftModel).toBeNull();
  });

  it('accepts a blank contact address, rejects malformed ones, and trims valid ones', () => {
    expect(contactEmailFieldSchema.safeParse('')).toEqual({ success: true, data: '' });
    expect(contactEmailFieldSchema.safeParse('not-an-address').success).toBe(false);
    expect(contactEmailFieldSchema.safeParse('  sci@example.org ')).toEqual({
      success: true,
      data: 'sci@example.org',
    });
  });

  it('trims OpenAlex API keys and carries provisional ranking thresholds on defaults', () => {
    expect(openAlexKeyFieldSchema.safeParse('  oa-key  ')).toEqual({
      success: true,
      data: 'oa-key',
    });
    expect(DEFAULT_SETTINGS.litMinVenueCitedness).toBe(0.2);
  });
});
