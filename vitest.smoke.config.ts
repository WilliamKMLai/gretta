import { defineConfig } from 'vitest/config';

/**
 * Live API smoke checks (`pnpm smoke:lit`).
 *
 * Kept separate from `vitest.config.ts` because these hit live third-party
 * literature endpoints (PubMed, Crossref, OpenAlex) when
 * `GRETTA_LIVE_SMOKE=1` is set; isolating them keeps `pnpm test` and
 * `pnpm check` strictly offline and hermetic.
 */
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.smoke.test.ts'],
    // No setup file: the DOM stubs there are meaningless outside jsdom.
    css: false,
  },
});
