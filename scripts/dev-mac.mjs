#!/usr/bin/env node
/**
 * Legacy Mac launcher alias — delegates to the cross-platform `scripts/start.mjs`
 * so existing `pnpm dev:mac` / `node scripts/dev-mac.mjs` invocations keep working.
 */
import { runLauncher } from './start.mjs';

await runLauncher();
