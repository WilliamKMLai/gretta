import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/**
 * Unit/component test runner (ARCHITECTURE.md §14). E2E lives in playwright.config.ts.
 *
 * Split into two isolated Vitest 4 `test.projects` pools so pure Node companion
 * and HTTP service suites never pay `jsdom` + `@testing-library/jest-dom` setup
 * cost, while never mixing `node` and `jsdom` realms inside one worker pool.
 *
 * Smoke tests (`*.smoke.test.ts`) have their own config (`vitest.smoke.config.ts`),
 * and the `better-sqlite3` native-addon tests (`*.sqlite.test.mts`, `migrate.test.mts`)
 * run via single-process Node (`pnpm test:kb-sqlite`) to avoid Vitest 4 worker
 * teardown crashes around native C++ addons on Linux CI runners.
 */
export default defineConfig({
  test: {
    /*
     * Cap concurrent forks so high-core developer machines (especially macOS
     * checkouts under ~/Documents where VFS/fileproviderd contends across
     * thousands of @fluentui/react-icons module opens + jsdom heaps) stay fast
     * and never hit 5s worker/render starvation timeouts.
     */
    maxWorkers: 4,
    execArgv: ['--no-experimental-webstorage'],
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          globals: true,
          execArgv: ['--no-experimental-webstorage'],
          include: [
            'scripts/*.test.mjs',
            'scripts/kb/**/*.test.mts',
            'src/services/ollama/**/*.test.ts',
            'src/services/literature/**/*.test.ts',
          ],
          exclude: [
            '**/node_modules/**',
            '**/dist/**',
            'src/**/*.smoke.test.ts',
            'scripts/kb/**/*.sqlite.test.mts',
            'scripts/kb/migrate.test.mts',
          ],
          css: false,
        },
      },
      {
        plugins: [react()],
        test: {
          name: 'dom',
          environment: 'jsdom',
          /*
           * An explicit origin, because `localStorage` depends on it: jsdom only
           * exposes storage for a non-opaque origin (`about:blank` leaves
           * `window.localStorage` undefined).
           */
          environmentOptions: { jsdom: { url: 'https://localhost:3000' } },
          globals: true,
          execArgv: ['--no-experimental-webstorage'],
          setupFiles: ['./tests/setup.ts'],
          include: ['src/**/*.test.{ts,tsx}'],
          exclude: [
            '**/node_modules/**',
            '**/dist/**',
            'src/**/*.smoke.test.ts',
            'src/services/ollama/**/*.test.ts',
            'src/services/literature/**/*.test.ts',
          ],
          css: false,
        },
      },
    ],
  },
});
