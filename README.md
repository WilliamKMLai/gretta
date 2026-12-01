<p align="center">
  <img src="docs/assets/gretta-banner.svg" alt="GRETTA — Generative Research Engine for Technical Text Authoring. Local-first AI assistance for scientific and technical writing: scientific writing, local knowledge base (RAG), literature search, evidence-aware citations, runs with Ollama, private by design." width="100%">
</p>

# GRETTA

**Generative Research Engine for Technical Text Authoring**

GRETTA is a Microsoft Word task-pane add-in powered by a local [Ollama](https://ollama.com) daemon for scientific and technical authoring — drafting, rewriting, proofreading, figure analysis, scholarly literature discovery, and cited retrieval over your own library of papers and notes. Built with TypeScript (strict), React 19, Fluent UI v9, and Office.js, it runs across **Word for Windows, Word for Mac, and Word on the web** from a single codebase.

> **Local by default.** Your documents, your index, and your embeddings stay on your machine, and generation never uses the network. Literature search is the one exception: it is off until you turn on a source, it reaches only that source's public API, and it sends only a search query you have seen and approved. Your document text is never transmitted.

[Quickstart](#quickstart) · [What it does](#what-it-does) · [Documentation](#documentation)

## What it does

- **Writing assistance & actions** — model and prompt pickers, selection/paragraph/document context chips, live streaming with Generate / Stop / Retry, and one-click **Copy, Replace, Insert, Comment, Refine**, or Markdown/JSON export.
- **Prompt library** — 12 built-in prompts across scientific writing, editing, style, grants, and communication, plus a custom-prompt editor ([docs/PROMPTS.md](docs/PROMPTS.md)).
- **Local knowledge base (RAG)** — index folders of PDFs, Word files, and notes on-device with per-excerpt file and page/paragraph citations; collection bindings live inside the `.docx` so they travel with the file. When a collection is bound, GRETTA prioritizes retrieved excerpts over general model knowledge and declines ungrounded questions rather than blending the two ([docs/KNOWLEDGE-BASE.md](docs/KNOWLEDGE-BASE.md)).
- **Figures & vision** — attach, paste, or drop images, read a selected figure directly from the open Word document, or enable **Index figures** on a collection to index PDF figures by caption and render/describe them on demand via Ollama (`/api/show`).
- **Scholarly literature search** — opt-in search across PubMed, bioRxiv, medRxiv, and OpenAlex from a locally drafted, user-approved query, re-ranked on-device with separate badges for citations, field-weighted impact, venue standing, MEDLINE indexing, retractions, and corrections ([docs/LITERATURE-SEARCH.md](docs/LITERATURE-SEARCH.md)).
- **History & validated settings** — self-contained run history (prompt, response, model, sources, and source passage) plus validated connection, sampling, one-click model download, and theme settings (light, dark, system, or Match Word).

See [ROADMAP.md](ROADMAP.md) for planned work not yet built, including ingesting discovered papers into the knowledge base, non-Ollama backends, and a plugin architecture.

## Quickstart

### 1. Choose your setup path

**macOS — one click or one command (nothing pre-installed required):**

Double-click **`Install GRETTA.command`** in Finder, or run:

```bash
./scripts/install-mac.sh     # flags: --yes, --skip-models, --no-service, --dry-run
```

Sets up a local Node 22 runtime and `pnpm` if missing (no `sudo`), installs and starts Ollama with optional starter models (`llama3.1:8b`, `nomic-embed-text`), trusts a 365-day localhost HTTPS certificate, sideloads `manifest/manifest.xml`, installs the background Word watcher, and opens Word.

**Windows — or any machine with Node.js ≥ 22.14 and Ollama:**

```bash
node scripts/setup.mjs       # enables pnpm, installs deps, trusts HTTPS cert, checks Ollama
pnpm start                   # sideloads manifest + starts local services; restart Word once
```

Open Microsoft Word and go to **Home → Add-ins → GRETTA** (first time on Windows: **More Add-ins → MY ADD-INS → GRETTA**). Missing text, embedding, or vision models can also be pulled in one click inside the GRETTA pane.

**Browser-only UI mode (no Word required):**

```bash
pnpm dev:web                 # http://localhost:3000/taskpane.html with Office mocked
```

### 2. Daily usage, connectivity, and uninstalling

Once sideloaded, keep **Ollama** running (menu bar / system tray app or `ollama serve`) and run GRETTA's local stack (`:3000` task pane, `:11436` KB companion, plus `:11435` HTTPS→Ollama proxy on macOS) in either mode:

- **Background watcher (recommended for daily writing):** runs zero Node processes while Word is closed, automatically starting local services when desktop Word opens and stopping them when it quits (installed automatically by `install-mac.sh`):
  ```bash
  pnpm service:install         # add --always-on for Word on the web without desktop Word
  pnpm service:status          # inspect watcher/server health and log path
  ```
- **Foreground terminal (recommended while editing GRETTA):** run `pnpm start` (`pnpm start --no-sideload` after first registration) and keep the terminal open.
- **Ollama connectivity:** Windows and Chromium browsers call `http://127.0.0.1:11434` directly. Word for Mac (WKWebView) and Safari block `https → http` loopback calls, so `pnpm start` and `pnpm service:install` run `pnpm proxy` (`https://localhost:11435`), which GRETTA auto-detects. Hosting the pane outside `localhost:3000` requires `OLLAMA_ORIGINS="https://your-host" ollama serve`.
- **Uninstalling:** run `pnpm uninstall:addin` (and `pnpm service:uninstall` if using the background watcher), then restart Word.

See **[docs/SIDELOADING.md](docs/SIDELOADING.md)** for Word on the web upload steps, Windows shared-folder catalogs, manual WebKit proxy/certificate setup, and troubleshooting.

---

## Documentation

| File                                                   | What it covers                                                              |
| ------------------------------------------------------ | --------------------------------------------------------------------------- |
| [ARCHITECTURE.md](ARCHITECTURE.md)                     | Layers, service contracts, state map, streaming pipeline, error taxonomy    |
| [DECISIONS.md](DECISIONS.md)                           | Architecture Decision Records (ADRs)                                        |
| [ROADMAP.md](ROADMAP.md)                               | Shipped milestones and planned direction                                    |
| [CHANGELOG.md](CHANGELOG.md)                           | Release and unreleased feature history                                      |
| [CONTRIBUTING.md](CONTRIBUTING.md)                     | Dev setup, quality gate, and ADR-first workflow                             |
| [docs/SIDELOADING.md](docs/SIDELOADING.md)             | Platform sideloading details, manual setup, and troubleshooting             |
| [docs/PROMPTS.md](docs/PROMPTS.md)                     | Built-in scientific prompts and custom prompt authoring                     |
| [docs/KNOWLEDGE-BASE.md](docs/KNOWLEDGE-BASE.md)       | Local knowledge-base (RAG) setup, collections, and `.docx` bindings         |
| [docs/LITERATURE-SEARCH.md](docs/LITERATURE-SEARCH.md) | Scholarly source setup (including OpenAlex API keys) and credibility badges |

## Scripts & verification

```bash
pnpm check
```

Runs the full offline quality gate (`typecheck` + `lint` + `format:check` + `test` + `build`). Note: if `pnpm` warns about ignored build scripts, check `allowBuilds` in `pnpm-workspace.yaml` or run `pnpm approve-builds`.

| Script                                                | Purpose                                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `./scripts/install-mac.sh` (`pnpm install:mac`)       | Stock-Mac bootstrapper: portable Node 22, `pnpm`, Ollama, certs, sideload, Word watcher     |
| `pnpm setup`                                          | First-run checks: Node, `pnpm`, dependencies, 365-day HTTPS cert, Ollama models             |
| `pnpm start`                                          | Sideload manifest + run Vite (`:3000`), Mac proxy (`:11435`), and KB companion (`:11436`)   |
| `pnpm service:install` / `status` / `uninstall`       | Manage the Word-triggered background watcher (`--always-on` for Word on the web)            |
| `pnpm uninstall:addin`                                | Remove sideloaded manifest registration on macOS (`wef`) or Windows (registry)              |
| `pnpm dev` / `pnpm dev:web`                           | HTTPS Vite dev server (`:3000`) or HTTP browser mock mode (`VITE_OFFICE_MOCK=1`)            |
| `pnpm proxy` / `pnpm kb` (`kb:dev`) / `certs:install` | Individual local services and 365-day localhost certificate helper                          |
| `pnpm build`                                          | Production bundle (`dist/`, served by the background watcher via `scripts/serve-local.mjs`) |
| `pnpm check`                                          | Full quality gate: `typecheck` + `lint` + `format:check` + `test` + `build`                 |
| `pnpm typecheck` / `pnpm lint` / `pnpm format`        | TypeScript project checks, ESLint + boundary rules, and Prettier (`format:check`)           |
| `pnpm test` (`test:watch`) / `pnpm test:kb-sqlite`    | Vitest unit/component tests and single-process SQLite KB store/migration tests              |
| `pnpm test:e2e`                                       | Playwright browser smoke tests (first run: `pnpm exec playwright install chromium`)         |
| `pnpm smoke:boot` / `smoke:lit` / `validate:manifest` | Production jsdom boot check, opt-in live scholarly API check, and manifest validation       |

## Repository layout

```
Install GRETTA.command  Finder-clickable macOS bootstrapper
manifest/               Office add-in XML manifest (WordApi 1.3 baseline)
public/assets/          Ribbon and store icons
scripts/                Installers, launchers, background watcher, HTTPS proxy, smoke checks
  kb/                   Local knowledge-base companion (SQLite index, PDF/DOCX/LaTeX/figure pipeline)
src/
  app/                  Shell, providers, composition root, views
  commands/             Ribbon function-command runtime
  components/           Shared presentational primitives
  features/             ai · document · history · knowledgebase · literature · prompts · settings
  hooks/                Shared query, layout, and keyboard-shortcut hooks
  services/             office · ollama · knowledgebase · literature · storage · clipboard
  styles/ · types/      Global styles and shared domain/error types
  utils/                Pure helpers (tokens, markdown, models, citations, URLs, IDs, time, download)
tests/ · e2e/           Vitest setup/renderWithProviders harness and Playwright specs
```

Layer rules and service contracts are documented in [ARCHITECTURE.md](ARCHITECTURE.md).

## License

Released under the [MIT License](LICENSE).
