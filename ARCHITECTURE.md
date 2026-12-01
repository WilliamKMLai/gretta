# GRETTA — Architecture

> Status: **pre-release** · Companion documents: [ROADMAP.md](./ROADMAP.md) · [DECISIONS.md](./DECISIONS.md)

GRETTA (**Generative Research Engine for Technical Text Authoring**) is a Microsoft Word
**task-pane add-in** powered by a local **Ollama** daemon for scientific and technical
writing — drafting, rewriting, proofreading, multimodal figure analysis, local knowledge-base
retrieval (RAG), and opt-in scholarly literature discovery.

Built on **Office.js**, TypeScript (strict), React 19, and Fluent UI v9, a single codebase
runs across **Word for Windows, Word for Mac, and Word on the web**.

---

## 1. Goals and non-goals

**Shipped capabilities**

- **Local inference, embeddings, vision & model pulls** via Ollama (`/api/chat`,
  `/api/generate`, `/api/embed`, `/api/pull`, `/api/tags`, `/api/show`, `/api/version`),
  including one-click in-pane downloads and `/api/show` vision capability detection (ADR-028,
  ADR-030, ADR-034).
- **Streaming generation** with rAF-batched rendering, silence-based stream timeouts
  (ADR-023), clean `AbortController` cancellation, and self-calibrating token budgeting
  (ADR-025).
- **Document & figure integration:** read selection, cursor paragraph, full document, or a
  selected figure via inline pictures / OOXML (ADR-035); render output with a custom React
  Markdown renderer (`MarkdownView`) and strip formatting to clean prose when replacing
  (directly or as a Word tracked change), inserting, appending, or commenting in Word
  (ADR-026).
- **Prompt library:** 12 built-in scientific, grant, style, and editing templates in code
  plus persisted user-defined templates (ADR-015).
- **Local knowledge base (RAG):** loopback Node/SQLite companion (`scripts/kb/`, ADR-020)
  indexing PDF, DOCX, Markdown/text, BibTeX, HTML, and LaTeX (with folder-wide macro
  expansion) plus on-demand PDF figure rendering and background vision descriptions
  (ADR-036), bound per `.docx` via `Office.context.document.settings`.
- **Opt-in literature discovery:** parallel search across PubMed, bioRxiv, medRxiv, and
  OpenAlex (with Crossref backing preprints and typed retraction/correction notices),
  gated behind a user-reviewed `ApprovedQuery` and re-ranked locally against the selected
  passage (ADR-028–032).
- **Self-contained history & hot-applied settings:** single-shot `GenerationRecord` history
  with reopen/refine and Markdown/JSON export (ADR-021), plus immediate store-backed settings
  with buffered validation on text fields (ADR-016).

**Non-goals (not yet built)** — CSL citation/bibliography insertion and local Zotero
integration (Phase 16), upfront batch description of all KB figures (Phase 17d), one-click
ingestion of discovered papers into a KB collection, non-Ollama backends, document-wide batch
revision/comments, MCP/plugin registries, and voice dictation. See [ROADMAP.md](./ROADMAP.md)
and §13.

---

## 2. System context

```
┌──────────────────────────────── User's machine ────────────────────────────────┐
│                                                                                │
│  ┌────────────── Microsoft Word (host) ──────────────┐    ┌────────────────┐   │
│  │                                                   │    │ Ollama daemon  │   │
│  │  ┌──────────── Task pane (webview) ────────────┐  │    │ :11434         │   │
│  │  │  GRETTA SPA (React 19 + Fluent UI v9)       │  │    │ (:11435 proxy) │   │
│  │  │                                             │  │    └───────▲────────┘   │
│  │  │  app → features → hooks → services          │──┼───────────┘            │
│  │  │          │                   │              │  │    ┌────────────────┐   │
│  │  │          │ Office.js         ├──────────────┼──┼───▶│ KB companion   │   │
│  │  │          ▼                   │              │  │    │ :11436 SQLite  │   │
│  │  └──────────┼───────────────────┼──────────────┘  │    └────────────────┘   │
│  │             ▼                   │                 │                         │
│  │   Word document (.docx OOXML    │ opt-in HTTPS    │    localStorage         │
│  │   + embedded KB bindings)       ▼ (queries only)  │    (settings, history,  │
│  └─────────────────────────────────┼─────────────────┘     prompts, lit cache) │
└────────────────────────────────────┼───────────────────────────────────────────┘
                                     ▼
               Public scholarly APIs (off by default, per-source opt-in):
               PubMed · Crossref (bioRxiv/medRxiv + retractions) · OpenAlex
```

External boundaries are isolated behind dedicated services in `src/services/`:

| Boundary                        | Service               | Transport                                 | Validation                                 |
| ------------------------------- | --------------------- | ----------------------------------------- | ------------------------------------------ |
| Word document & `.docx` state   | `OfficeService`       | Office.js (`Word.run`, document settings) | Typed wrappers, WordApi requirement gating |
| Ollama daemon                   | `OllamaClient`        | `fetch` + NDJSON streaming                | Zod on every JSON & stream chunk           |
| KB companion (loopback, opt-in) | `KnowledgeBaseClient` | `fetch` over loopback HTTP(S) (`:11436`)  | Zod on every payload (ADR-020)             |
| Scholarly APIs (opt-in)         | `LiteratureClients`   | Paced `fetch` over HTTPS                  | `ApprovedQuery` brand + Zod + plain-text   |
| Local persistence & clipboard   | `StorageService`      | `localStorage` adapter (async interface)  | Versioned envelopes + Zod + migrations     |

**Rule zero:** no component, hook, or store touches `Office.js`, `fetch`, or `localStorage`
directly. Everything goes through `src/services/` (enforced by ESLint `boundaries` and
`no-restricted-globals`, §5.2).

---

## 3. Runtime constraints and assumptions

1. **Webview runtimes.** Word on Windows hosts add-ins in Edge **WebView2** (Chromium);
   Word for Mac uses **WKWebView** (WebKit); Word on the web runs in the user's browser.
   Build target: ES2020.
2. **HTTPS task pane.** Add-in source URLs must be HTTPS (`https://localhost:3000`, backed by
   a 365-day `office-addin-dev-certs` certificate).
3. **CORS & mixed content on Mac.** Ollama allows `localhost` / `127.0.0.1` origins by
   default (`OLLAMA_ORIGINS` is needed only when hosting the pane elsewhere). Chromium allows
   `https → http://127.0.0.1:11434` loopback requests, whereas WebKit blocks HTTPS→HTTP
   loopback as mixed content (§4).
4. **Requirement sets.** Manifest baseline: **WordApi 1.3**; newer APIs (`Range.insertComment`
   and `Document.changeTrackingMode` in WordApi 1.4) are checked at runtime via
   `Office.context.requirements.isSetSupported`.
5. **Single active document.** Office.js scopes the task pane to the open document; KB
   collection bindings live in `Office.context.document.settings` inside that `.docx`.
6. **Storage quota & exports.** `localStorage` is origin-scoped (~5–10 MB), so history (200
   records) and the 24h literature cache (20 searches) are bounded and clearable. Because
   webview file downloads vary by host, exports always provide clipboard copy alongside
   opportunistic Blob download.

---

## 4. Platform support and local process supervision

| Capability                                     | Word Windows (WebView2)   | Word Mac (WKWebView)        | Word on the web            |
| ---------------------------------------------- | ------------------------- | --------------------------- | -------------------------- |
| Office.js task pane (`https://localhost:3000`) | ✅                        | ✅ (trusted dev cert)       | ✅                         |
| `fetch http://127.0.0.1:11434` directly        | ✅                        | ❌ blocked as mixed content | Chrome/Edge ✅ · Safari ❌ |
| `fetch https://localhost:11435` (TLS proxy)    | ✅                        | ✅ (auto-detected fallback) | ✅                         |
| `fetch https://localhost:11436` (KB companion) | ✅ (or HTTP via env flag) | ✅                          | ✅                         |

**Local stack supervision (ADR-008, ADR-019):**

- **Foreground developer launcher (`pnpm start` → `scripts/start.mjs`):** sideloads
  `manifest/manifest.xml` (`wef` folder on macOS, `HKCU\...\Wef\Developer` on Windows),
  ensures TLS certs via `scripts/lib/tls.mjs`, and supervises Vite (`:3000`), the KB
  companion (`:11436`), and (on macOS) `scripts/ollama-https-proxy.mjs` (`:11435`) via
  `scripts/lib/supervisor.mjs`.
- **Background Word watcher (`pnpm service:install` → `scripts/service.mjs`):** registers a
  user `LaunchAgent` (macOS) or scheduled task (Windows) running `word-watch.{sh,ps1}`. Zero
  Node processes run while Word is closed; opening Word boots `scripts/serve-local.mjs`
  (serving `dist/` on `:3000` + proxy + KB companion) and quitting Word stops them.
- **Auto-detection (`services/ollama/autoDetect.ts` & `app/services.ts`):** when the default
  `http://127.0.0.1:11434` health check fails on WebKit, GRETTA automatically probes and
  routes through `https://localhost:11435` (and vice versa for KB HTTP/HTTPS loopback).

---

## 5. Layered architecture

### 5.1 Layers and the dependency rule

```
┌──────────────────────────────────────────────────────────────────────┐
│ app/            composition root, providers, shell, views            │
├──────────────────────────────────────────────────────────────────────┤
│ features/       ai · document · history · knowledgebase ·            │
│                 literature · prompts · settings                      │
├──────────────────────────────────────────────────────────────────────┤
│ components/ · hooks/        shared UI primitives & query/host hooks  │
├──────────────────────────────────────────────────────────────────────┤
│ services/       office · ollama · knowledgebase · literature ·       │
│                 storage · clipboard                                  │
├──────────────────────────────────────────────────────────────────────┤
│ types/ · utils/ · styles/   pure, dependency-free                    │
└──────────────────────────────────────────────────────────────────────┘
```

Dependencies point **downward only**. Services never import React. `types/` and `utils/`
import nothing above them.

### 5.2 Allowed imports

| From ↓ may import → | app | features                             | components | hooks | services             | types/utils |
| ------------------- | --- | ------------------------------------ | ---------- | ----- | -------------------- | ----------- |
| **app**             | —   | ✅                                   | ✅         | ✅    | ✅                   | ✅          |
| **features**        | ❌  | public API of sibling features only¹ | ✅         | ✅    | ✅                   | ✅          |
| **components**      | ❌  | ❌                                   | ✅         | ❌    | ❌                   | ✅          |
| **hooks** (shared)  | ❌  | ❌                                   | ❌         | ✅    | ✅                   | ✅          |
| **services**        | ❌  | ❌                                   | ❌         | ❌    | sibling services ❌² | ✅          |
| **types/utils**     | ❌  | ❌                                   | ❌         | ❌    | ❌                   | ✅          |

¹ Cross-feature imports go strictly through sibling `index.ts` barrels (`boundaries/entry-point`).
² Services stay independent of each other; orchestration lives in feature hooks.
³ `scripts/kb/` shares wire types with `src/types/knowledgebase.ts` via erased `import type`
only — never runtime value imports across the Node/webview boundary (ADR-020).

### 5.3 Project structure

```
gretta/
├─ Install GRETTA.command          # Finder-clickable macOS bootstrapper
├─ manifest/manifest.xml           # Office add-in XML manifest (WordApi 1.3 baseline)
├─ public/assets/                  # Ribbon icons (16/32/64/80) and brand mark
├─ docs/                           # SIDELOADING, PROMPTS, KNOWLEDGE-BASE, LITERATURE-SEARCH
├─ scripts/
│  ├─ install-mac.sh               # Stock-Mac zero-sudo installer (Node 22, pnpm, Ollama, cert)
│  ├─ setup.mjs                    # Cross-platform first-run verifier + cert installer
│  ├─ start.mjs                    # Sideload + supervised Vite (:3000), proxy (:11435), KB (:11436)
│  ├─ serve-local.mjs              # Production dist/ HTTPS server + proxy/KB supervisor
│  ├─ service.mjs                  # LaunchAgent / Task Scheduler installer (word-watch.{sh,ps1})
│  ├─ ollama-https-proxy.mjs       # macOS HTTPS → Ollama loopback proxy (§4)
│  ├─ boot-smoke.mjs               # Production bundle jsdom boot + gzip budget check
│  ├─ lib/                         # Shared TLS cert loader, loopback CORS, process supervisor
│  └─ kb/                          # Local KB companion (Node native type-stripping, ADR-020/036)
│     ├─ server.mts · routes.mts · http.mts
│     ├─ registry.mts · index-store.mts · store.sqlite.mts · migrate.mts
│     ├─ parse.mts · tex/          # PDF, DOCX, text/MD, BibTeX, HTML, two-pass LaTeX macros
│     ├─ figures.mts · render.mts · describer.mts · figure-service.mts
│     └─ chunk.mts · score.mts · embedder.mts · progress.mts · pick-folder.mts
├─ taskpane.html · commands.html   # Vite entries (taskpane pre-React diagnostics + ribbon runtime)
├─ src/
│  ├─ main.tsx                     # Office.onReady + ?bare=1 diagnostic mode → mount <App/>
│  ├─ app/
│  │  ├─ App.tsx                   # FluentProvider, compact navigation rail, view switch
│  │  ├─ bootDiagnostics.ts        # Zero-import pre-boot crash & blank-pane forensics
│  │  ├─ services.ts               # Composition root (getServices / setServices / resetServices)
│  │  ├─ queryClient.ts · ui.store.ts
│  │  └─ views/                    # ChatView, HistoryView, SettingsView (LiteraturePanel &
│  │                               # KnowledgeBasePanel mount directly in App.tsx)
│  ├─ features/
│  │  ├─ ai/                       # stream.store, attachments.store, calibration.store,
│  │  │                            # useGeneration, useVisionModel, request, images,
│  │  │                            # context/{budget,knowledgeBaseProvider}, components/
│  │  ├─ document/                 # useDocumentActions, selectionImage, ResultActionsBar,
│  │  │                            # ContextSourcePicker
│  │  ├─ history/                  # history.store, export, contextExcerpt, HistoryList
│  │  ├─ knowledgebase/            # knowledgebase.store, useDocumentBinding, KnowledgeBasePanel
│  │  ├─ literature/               # literature.store, useLiteratureSearch, searchPipeline,
│  │  │                            # cache, queryDraft, LiteraturePanel
│  │  ├─ prompts/                  # builtins (12 templates), prompts.store, template, components/
│  │  └─ settings/                 # settings.store, settings.schema, useBufferedInput, components/
│  ├─ components/                  # MarkdownView, ModelPullControl, ErrorBanner, EmptyState, Kbd…
│  ├─ hooks/                       # useOllamaQueries, useKbQueries, useModelPull,
│  │                               # useKeyboardShortcuts, useOfficeReady, useTheme…
│  ├─ services/
│  │  ├─ office/                   # office.service (sole Office.js site), requirements, office.mock
│  │  ├─ ollama/                   # client, schemas, ndjson, transport, autoDetect, diagnostics
│  │  ├─ knowledgebase/            # client, schemas (companion HTTP client)
│  │  ├─ literature/               # pubmed, crossref, openalex, credibility, rank, etiquette
│  │  ├─ storage/                  # storage.service, migrations, legacy, keys
│  │  └─ clipboard/                # navigator.clipboard + execCommand fallback
│  ├─ types/                       # domain, knowledgebase, literature, errors
│  ├─ utils/                       # tokens, markdown, models, citations, url, id, time, download
│  └─ styles/                      # global.css
├─ tests/                          # Vitest setup + shared renderWithProviders harness
└─ e2e/                            # Playwright smoke specs in browser mock mode
```

Stores are colocated with their owning feature (`ADR-005`).

---

## 6. Domain model (core types)

```ts
// src/types/domain.ts — abbreviated

export type Role = 'system' | 'user' | 'assistant';
export type ContextSource = 'none' | 'selection' | 'paragraph' | 'document';
export type GenerationOutcome = 'completed' | 'cancelled' | 'error';

export interface AppliedAction {
  kind: 'insert' | 'replace' | 'append' | 'comment';
  at: string; // ISO 8601
}

/** Single-shot, self-contained history record (ADR-021 — replaces chat threads). */
export interface GenerationRecord {
  id: string;
  createdAt: string; // ISO 8601
  prompt: string;
  response: string;
  model: string;
  outcome: GenerationOutcome;
  templateId?: string;
  templateName?: string; // denormalized so edits/deletes never break old records
  contextSource?: ContextSource;
  contextExcerpt?: { text: string; totalChars: number }; // bounded head + original length
  stats?: GenerationStats;
  sources?: RetrievedChunk[]; // KB citations that fed this run (ADR-020)
  applied?: AppliedAction;
}

export interface PromptTemplate {
  id: string;
  name: string;
  category: 'scientific' | 'editing' | 'style' | 'grants' | 'communication' | 'custom';
  description: string;
  system: string;
  user: string; // interpolates {{selection}} {{paragraph}} {{document}} {{input}}
  requires: PromptContextVar[];
  builtIn: boolean;
  defaults?: Partial<GenerationOptions>;
}
```

`AppSettings` combines connection & model settings (`ollamaUrl`, `defaultModel`,
`visionModel`, `streaming`, `theme`), sampling & context window (`temperature`, `topP`,
`topK`, `seed`, `contextLength`, `responseReservePct`), document behavior (`autoCopy`,
`autoInsert`), knowledge-base settings (`kbEnabled`, `kbUrl`, `defaultEmbeddingModel`;
per-collection retrieval tuning lives on `QueryDefaults`), and literature settings
(`litEnabled`, per-source toggles `litSources`, `litVerification`, `litDraftModel`,
`litContactEmail`, `litOpenAlexKey`, `litResultsPerSource`, `litMinVenueCitedness`,
`litCitationImpactWeight`). All persisted envelopes use `{ version: number, data: T }`
validated with Zod (`ADR-006`).

---

## 7. Service interfaces

### 7.1 `OfficeService` — the only Office.js call site

Wraps `Word.run`, normalizes `OfficeExtension.Error` into typed `OfficeError`s, gates
WordApi 1.4 (`createComment` and `replaceSelectionTracked`) at runtime, reads selected figures
via fast inline pictures (`getSelectedInlinePictures`) or thorough OOXML (`getSelectedImages`,
detecting unsupported Windows EMF/WMF metafiles per ADR-035), reads/writes per-document
settings (`getDocumentSetting` / `setDocumentSetting` for `.docx` KB bindings), and inserts
plain prose exclusively via `insertText` (never `insertHtml`). `office.mock.ts` implements
the identical contract in memory for unit tests, Playwright, and `pnpm dev:web`.

### 7.2 `OllamaClient` — local model & embedding client

Exposes `health()`, `listModels()`, `showModel()`, `embed()` (batched `/api/embed`, ADR-030),
`pullModel()` (streaming `/api/pull` with progress events, ADR-028), `chat()`, and
`generate()`. Every JSON body and NDJSON stream line passes through Zod (`schemas.ts`).
Stream requests enforce a first-byte and inter-chunk silence timeout (`ADR-023`) rather than
capping total wall-clock generation time.

### 7.3 `KnowledgeBaseClient` and `LiteratureClients`

- **`KnowledgeBaseClient` (`services/knowledgebase/`):** typed client for the loopback
  companion (`/health`, `/collections` CRUD + reindex, `/pick-folder`, `/query`, and on-demand
  figure rendering `/collections/:id/figures/:figureId`).
- **`LiteratureClients` (`services/literature/`):** independent clients for **PubMed**
  (E-utilities with `AND` → `OR` fallback), **Crossref** (`posted-content` search for
  bioRxiv/medRxiv under `10.1101`/`10.64898` plus per-DOI Crossmark/Retraction Watch notice
  verification), and **OpenAlex** (search + batch metadata enrichment). Shared pacing in
  `etiquette.ts` honors `X-Rate-Limit-*` and `Retry-After` headers, while `ApprovedQuery`
  makes unreviewed network queries unrepresentable in types (ADR-028, ADR-031, ADR-032).

### 7.4 `StorageService`, `ClipboardService`, and composition root

`StorageService` wraps `localStorage` behind an async, Zod-validated envelope API with
forward migrations (`gretta/settings`, `gretta/history`, `gretta/prompts`,
`gretta/calibration`, `gretta/literature-cache`). `ClipboardService` pairs
`navigator.clipboard` with an `execCommand('copy')` fallback for WKWebView. `src/app/services.ts`
wires `{ office, ollama, kb, literature, storage, clipboard }` in a plain module (`getServices` /
`setServices`) with zero React Context overhead (`ADR-003`).

---

## 8. State management

| Store / cache           | Location               | Persistence                        | Owns                                                                                                  |
| ----------------------- | ---------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `useSettingsStore`      | features/settings      | ✅ persisted (`v6`)                | Hot-applied `AppSettings`                                                                             |
| `useHistoryStore`       | features/history       | ✅ persisted (`v2`, capped)        | `GenerationRecord[]`, `activeRecordId`, `markApplied` (ADR-021)                                       |
| `usePromptsStore`       | features/prompts       | ✅ persisted                       | Custom `PromptTemplate[]`, `selectedPromptId`                                                         |
| `useCalibrationStore`   | features/ai            | ✅ persisted                       | Per-model chars-per-token EWMA ratio from `prompt_eval_count` (ADR-025)                               |
| `literature-cache`      | features/literature    | ✅ `StorageService` (20 max, 24h)  | Enriched search records + `passageHash` for **Recent searches** (ADR-028)                             |
| `useKnowledgeBaseStore` | features/knowledgebase | `.docx` settings + ephemeral state | Active document's bound collection IDs                                                                |
| `useLiteratureStore`    | features/literature    | ❌ ephemeral                       | Drafted/approved query, per-source status, ranked results                                             |
| `useAttachmentsStore`   | features/ai            | ❌ ephemeral                       | Attached/pasted/dropped images + selection-figure opt-out                                             |
| `useStreamStore`        | features/ai            | ❌ ephemeral                       | Streaming state machine (§9), response buffer, retrieved KB sources, budget trim notice               |
| `useUiStore`            | app/                   | ❌ ephemeral                       | Active view (`chat`, `knowledge-base`, `literature`, `history`, `settings`), `draft`, `contextSource` |
| TanStack Query          | `hooks/use*Queries.ts` | In-memory cache                    | Server state only: `['ollama', 'health' \| 'models' \| 'model']`, `['kb', 'health' \| 'collections']` |

---

## 9. Generation & streaming pipeline

1. **Single document read & vision pre-flight (`useGeneration` + `useVisionModel`):**
   `captureVars` reads the required Word context (`selection` / `paragraph` / `document`, plus
   any selected inline/OOXML figure when enabled) in one pass. When attached, document, or KB
   images are present, `resolveVisionForRun` checks `/api/show` capabilities (`vision`) and
   routes to `settings.visionModel` (or `defaultModel` if multimodal), or degrades gracefully
   to text with an explanatory notice (ADR-034, ADR-035).
2. **Direct KB retrieval & deterministic budget allocation (`retrieveKnowledgeBaseChunks` + `allocateBudget`):**
   When `kbEnabled` is on and the `.docx` has bound collections, GRETTA queries the companion,
   fetches on-demand rendered PNGs for any matched PDF figure chunks (ADR-036), and passes
   `RetrievedChunk[]`, images, template text, and document text into `allocateBudget`
   (`features/ai/context/budget.ts`, ADR-025). Whole low-ranked KB chunks are dropped before
   document text is truncated, so every cited source was genuinely in the prompt.
3. **NDJSON streaming (`ndjson.ts` → `OllamaClient.chat` → `useStreamStore`):**
   `useGeneration` drives the `for await` stream with an `AbortController`, batching token
   appends via `requestAnimationFrame` (`≤ ~60` updates/sec) into `useStreamStore` (`idle` →
   `connecting` → `streaming` → `completed` | `cancelled` | `error`).
4. **Rendering, history & document application:**
   `ResponseView` renders output through `MarkdownView` (custom React Markdown AST, ADR-026)
   alongside cited KB sources and figure thumbnails, persists a `GenerationRecord`, updates
   the model's token-calibration EWMA, and strips Markdown syntax to clean prose on document
   insertion (`useDocumentActions`).

---

## 10. Error handling & diagnostics

- **Taxonomy (`src/types/errors.ts`):** typed `Error` subclasses — `OfficeError`,
  `OllamaError`, `KnowledgeBaseError`, `LiteratureError`, `StreamError`, and `StorageError` —
  normalized at service boundaries via `toAppError(unknown)` and mapped to actionable copy in
  one place (`describeError`). User cancellation (`AbortController.abort()`) is a normal
  terminal state preserving partial output, never an error (`ADR-011`).
- **Connection discrimination (`services/ollama/diagnostics.ts`):** `classifyFetchFailure`
  uses an opaque `mode: 'no-cors'` ping (`answersOpaquePing`) to separate a stopped Ollama
  daemon (`offline`) from WKWebView mixed-content (`https → http`, pointing to `pnpm start` /
  `pnpm proxy`) or `OLLAMA_ORIGINS` CORS rejections.
- **Pre-React boot forensics (`app/bootDiagnostics.ts` & `taskpane.html`):** standalone,
  zero-import failure capture and `?bare=1` diagnostic mode surface cached-bundle or
  WKWebView layout issues even if React fails to mount.

---

## 11. Security & privacy

1. **Local by default (ADR-028):** documents, KB indexes, and embeddings never leave the
   machine, and **generation never uses the network**. Literature search is off by default,
   requires per-source opt-in, and sends only a single-line `ApprovedQuery` (≤ 256 chars) the
   user has seen and clicked **Search** on (plus result DOIs/PMIDs for enrichment/retraction
   checks). One-click model pulls (`POST /api/pull`) go strictly to local Ollama on explicit
   click with size/origin disclosure.
2. **Untrusted text & model output are data, never HTML/code:** `MarkdownView` renders parsed
   tokens as React elements with zero `dangerouslySetInnerHTML` (ADR-026); scholarly JATS/HTML
   abstracts are stripped to plain text without DOM parsing (ADR-029); Word writes use
   `insertText` exclusively (ADR-007); template interpolation is single-pass literal string
   replacement with no expression evaluation.
3. **Companion confinement (ADR-020, ADR-033):** `scripts/kb` binds to `127.0.0.1` by default,
   enforces loopback CORS (`scripts/lib/cors.mjs`), validates path traversal on figure source
   resolution, and uses native OS folder dialogs (`pick-folder.mts`) with zero filesystem
   enumeration endpoints.

---

## 12. Testing & quality gates

| Level            | Command / Runner                      | Targets                                                                                                   |
| ---------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Unit & component | `pnpm test` (Vitest `node` + `dom`)   | Parsers, chunker, packed cosine scorer, LaTeX macro stripper, services, hooks, UI (`renderWithProviders`) |
| Native SQLite    | `pnpm test:kb-sqlite` (`node --test`) | `better-sqlite3` store (`store.sqlite.test.mts`) and schema migrations (`migrate.test.mts`)               |
| Boot & budget    | `pnpm smoke:boot`                     | Builds `dist/`, verifies bundle gzip budget (≤ 500 KB), and mounts the built bundle in jsdom              |
| Browser E2E      | `pnpm test:e2e` (Playwright)          | Full task-pane flows in browser mock mode (`VITE_OFFICE_MOCK=1`)                                          |
| Live API smoke   | `pnpm smoke:lit` (opt-in)             | Live PubMed/Crossref/OpenAlex contract + arXiv/DataCite CORS verification                                 |

CI (`.github/workflows/ci.yml`) runs `typecheck`, `lint`, `format:check`, `test`,
`test:kb-sqlite`, `smoke:boot`, and `validate:manifest` on every push and PR.

---

## 13. Extensibility seams (not yet built)

| Planned capability                   | Existing seam                                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Citations & local Zotero (Phase 16)  | CSL-ready `LiteratureRecord` metadata + per-chunk KB file/page/paragraph provenance            |
| Batch KB figure describe (Phase 17d) | `describeFigure` on-demand worker + companion `/collections/:id/status/stream` NDJSON encoder  |
| Ingesting found papers into KB       | Watched collection folders in `scripts/kb` + enumerated outbound open-access rules in ADR-028  |
| Multiple AI backends                 | `OllamaClient` interface + `getServices()` composition root                                    |
| Document-wide batch revisions        | Additive `OfficeService` methods gated via `requirements.ts` (`replaceSelectionTracked` ships) |
