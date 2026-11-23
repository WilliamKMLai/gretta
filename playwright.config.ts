import { defineConfig, devices } from '@playwright/test';

/**
 * E2E runs against browser dev mode (`pnpm dev:web`): plain HTTP, VITE_OFFICE_MOCK=1,
 * so the full UI is exercised without a Word host (DECISIONS.md ADR-010).
 * Uses port 4173 by default so `pnpm test:e2e` never collides with a running
 * `com.gretta.local` HTTPS add-in server on port 3000.
 * The viewport approximates a docked Word task pane (~380px wide).
 */
const E2E_PORT = Number(process.env.PLAYWRIGHT_PORT ?? 4173);
const E2E_ORIGIN = `http://127.0.0.1:${String(E2E_PORT)}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  use: {
    baseURL: E2E_ORIGIN,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 380, height: 720 } },
    },
  ],
  webServer: {
    command: `pnpm exec vite --mode browser --host 127.0.0.1 --port ${String(E2E_PORT)}`,
    url: `${E2E_ORIGIN}/taskpane.html`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
