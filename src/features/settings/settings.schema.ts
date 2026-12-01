/**
 * Settings control bounds and per-field Zod validators (ROADMAP Phase 9; ADR-016).
 *
 * Immediate controls (switches, selects, sliders, radio groups, spin buttons)
 * bind directly to `useSettingsStore`. Free-text inputs buffer until blur or
 * Enter via `useBufferedInput` using the field schemas below so invalid text
 * shows live feedback without ever reaching the persisted store.
 */
import { z } from 'zod';

/** Bounds shared by SpinButton/Slider min/max/step and range checks. */
export const LIMITS = {
  temperature: { min: 0, max: 2, step: 0.1 },
  topP: { min: 0, max: 1, step: 0.05 },
  topK: { min: 0, max: 200, step: 1 },
  contextLength: { min: 512, max: 131072, step: 512 },
  responseReservePct: { min: 5, max: 60, step: 5 },
} as const;

export const urlFieldSchema = z
  .string()
  .trim()
  .min(1, 'Enter a server URL.')
  .refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === 'http:' || protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Enter a full URL including http:// or https://');

export const seedFieldSchema = z
  .string()
  .trim()
  .refine(
    (value) => value === '' || /^-?\d+$/.test(value),
    'Seed must be a whole number, or blank for random.',
  )
  .transform((value): number | null => (value === '' ? null : Number(value)));

/**
 * Optional by design (ADR-028): a blank address degrades to the public pool.
 * A malformed one is rejected rather than sent, since a wrong address in a
 * User-Agent misdirects any contact attempt an API operator makes.
 */
export const contactEmailFieldSchema = z
  .string()
  .trim()
  .refine(
    (value) => value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value),
    'Enter a valid email address, or leave blank to use the public API pool.',
  );

export const openAlexKeyFieldSchema = z.string().trim();
