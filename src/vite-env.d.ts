/// <reference types="vite/client" />

/** Build stamp (`<git-short-sha> · <utc-iso>`) injected by `vite.config.ts`. */
declare const __GRETTA_BUILD__: string;

interface ImportMetaEnv {
  /** Set to '1' by .env.browser (`pnpm dev:web`) to force browser dev mode. */
  readonly VITE_OFFICE_MOCK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
