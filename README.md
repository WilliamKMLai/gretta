<p align="center">
  <img src="docs/assets/gretta-banner.png" alt="GRETTA — Generative Research Engine for Technical Text Authoring. Local-first AI assistance for scientific and technical writing: scientific writing, local knowledge base (RAG), literature search, evidence-aware citations, runs with Ollama, private by design." width="100%">
</p>

# GRETTA

**Generative Research Engine for Technical Text Authoring**

A Microsoft Word task-pane add-in that turns a locally running [Ollama](https://ollama.com)
into a writing assistant for scientific and technical documents — drafting, rewriting,
proofreading, and retrieval from your own library of papers and notes. No cloud services and
no telemetry: generation never uses the network, and the only traffic it produces is between
the task pane, your own Ollama daemon, and a local indexing companion. Literature search is
the one exception, it is off until you turn on a source, and it is described below.

Built with TypeScript (strict), React 19, Vite, Fluent UI v9, Zustand, TanStack Query, Zod,
and Office.js. Unlike COM/VSTO-based tools, this is a web add-in, so it targets **Word for
Windows, Word for Mac, and Word on the web** from one codebase.

## What it does today

- **Writing assistance in Word** — model and prompt pickers, a prompt box with a
  document-context chip (selection, paragraph, or whole document), and a live streaming
  response with Generate / Stop / Retry.
- **Result actions** — Copy, Replace, Insert, Comment, Refine, and export to Markdown or JSON.
- **A prompt library** — 12 built-in prompts across scientific writing, editing, style, grants,
  and communication, plus a custom-prompt editor.
- **A local knowledge base (RAG)** — point GRETTA at folders of PDFs, Word files, and notes;
  it indexes them on-device with your own embedding model and injects relevant excerpts into
  your prompts, **with every excerpt cited** by file and page or paragraph. Documents bind to
  named collections, and the binding is stored inside the `.docx` so it travels with the file.
- **Figures and vision** — attach, paste, or drop an image onto the prompt box, read a selected
  figure straight out of the open Word document, or enable **Index figures** on a knowledge-base
  collection to find figures in PDFs by their captions, render them on demand, and describe them
  in the background. Vision support is verified live via Ollama (`/api/show`), with an optional
  dedicated **Vision model** setting.
- **Scholarly literature search** — highlight a passage, have your local model draft a search
  query from it, review the exact text before anything is sent, then search PubMed, bioRxiv,
  medRxiv, and OpenAlex. Results are re-ranked **on your machine** against the passage itself,
  carry per-check credibility badges — citation counts, field-weighted impact, venue
  standing, MEDLINE indexing — and are flagged for retractions and corrections
  separately rather than collapsed into one warning.
- **Generation history** — every run is saved as a self-contained record (prompt, response,
  model, sources, and the passage it drew on) that you can reopen, export, or refine.
- **A validated settings panel** — Ollama URL, default model, sampling parameters, context
  length, embedding model, and light/dark/system/Match-Word themes.

Everything runs against a local Ollama daemon. See [ROADMAP.md](ROADMAP.md) for what is
planned but **not yet built** — notably ingesting found papers into the knowledge base,
non-Ollama model backends, and a plugin architecture. Those are direction, not current
capability.

## Philosophy

**Research first.** Capabilities are shaped around how researchers and technical writers
actually work, not around generic chat.

**Evidence aware.** When GRETTA draws on your library, it shows you exactly which excerpts it
used, so a claim can always be traced back to a document on disk.

**Local by default.** Your documents, your index, and your embeddings stay on your machine, and
generation never uses the network. Literature search is the one exception: it is off until you
turn on a source, it reaches only that source's public API, and it sends only a search query you
have seen and approved. Your document text is never transmitted.

**Open by design.** MIT-licensed and built to be read, forked, and extended.

> Looking for architecture, ADRs, or a specific feature guide? Jump to the
> [Documentation](#documentation) index.

## Prerequisites

- **Node.js ≥ 22.13**
- **pnpm** (`npm i -g pnpm`) — pnpm 11 requires Node 22.13+
- **Ollama** running locally with at least one model pulled (`ollama pull llama3.1:8b`, or downloaded in one click inside the GRETTA pane)
- **Microsoft Word** — Windows, Mac, or word on the web (Microsoft 365)

> **On a Mac?** You do **not** need Node.js, `pnpm`, Homebrew, or Ollama pre-installed — the one-step macOS installer below sets up everything automatically in your user folder.

## Quickstart

**On macOS — one click or one command (works on a brand-new stock Mac):**

Double-click **`Install GRETTA.command`** in Finder, or run:

```bash
./scripts/install-mac.sh     # (or: pnpm install:mac if pnpm is already installed)
```

If Node.js ≥ 22.13 or `pnpm` are missing, it downloads and SHA-256-verifies a portable Node 22 runtime into `~/.gretta/node` and enables `pnpm` in `~/.gretta/bin` with zero `sudo`. It then installs and starts Ollama (via Homebrew or `Ollama-darwin.zip`), offers starter local models (`llama3.1:8b` ~4.7 GB and `nomic-embed-text` ~274 MB), provisions the 365-day localhost HTTPS certificate, sideloads `manifest/manifest.xml` into Word, installs the `com.gretta.local` Word-process watcher `LaunchAgent` (zero Node processes while Word is closed; starts `:3000`, `:11435`, and `:11436` automatically when Word opens and stops them when Word closes), opens Microsoft Word, and verifies health. Useful flags: `--yes` (non-interactive), `--skip-models`, `--no-service`, and `--dry-run`.

**On Windows (or any machine that already has Node.js ≥ 22.13):**

From a stock checkout, one command checks everything and does what it can:

```bash
node scripts/setup.mjs     # or: pnpm setup
```

It verifies Node, installs pnpm and dependencies, provisions the HTTPS
certificate Office requires, and checks that Ollama is running with both a text
model and an embedding model. Anything it cannot do itself, it prints with the
exact command to fix it. It is safe to re-run.

If you would rather do the individual steps by hand:

```bash
pnpm install
pnpm certs:install   # one-time: create + trust the 365-day localhost dev certificate
pnpm dev             # serves https://localhost:3000
```

**On Mac or Windows, skip the juggling** — one command sideloads the manifest with zero admin rights and starts the dev server, the knowledge-base companion, and (on macOS) the Ollama HTTPS proxy together:

```bash
pnpm start           # (alias: pnpm dev:mac) — then quit and reopen Word once
```

On Windows, `pnpm start` registers `manifest\manifest.xml` directly in your user profile (`HKCU\Software\Microsoft\Office\16.0\Wef\Developer` — no network folder sharing needed). On macOS, it copies the manifest to Word's `wef` folder and runs the bundled HTTPS proxy alongside Vite and the KB companion because Word for Mac's WKWebView blocks HTTPS pages from calling `http://localhost`; GRETTA auto-detects `https://localhost:11435` on first connection. Full platform details and fallbacks live in [docs/SIDELOADING.md](docs/SIDELOADING.md).

**Missing a model?** If you skip terminal model pulls (for example with `--skip-models`) or later enable the knowledge base or vision, you can download missing text, embedding, and vision models in one click straight from the GRETTA pane in Word via your local Ollama.

To work on the UI without Word at all:

```bash
pnpm dev:web         # plain http://localhost:3000/taskpane.html, Office mocked
```

## Day-to-day usage

The Quickstart above is a one-time setup. Once sideloaded, two local pieces power GRETTA whenever you write in Word:

**1. Ollama has to be running.**
If you installed the Ollama app, it normally starts on its own and sits quietly in your menu bar or system tray. If it's not running, open the Ollama app once (or run `ollama serve`).

**2. GRETTA's local server has to be running — pick whichever mode fits you:**

- **Set once and forget (recommended for daily writing):** install the lightweight Word-process watcher so GRETTA runs **zero Node processes while Microsoft Word is closed**, automatically starts the local task-pane server (`:3000`), macOS proxy (`:11435`), and KB companion (`:11436`) as soon as Word opens, and shuts them all down cleanly after you quit Word — no open Terminal window needed:
  ```bash
  pnpm service:install               # starts GRETTA only while desktop Microsoft Word is open
  pnpm service:install --always-on   # opt-in if you only use Word on the web without desktop Word
  pnpm service:status                # inspect watcher + Node server status and log path anytime
  ```
- **Run on demand in a terminal (great while editing GRETTA's source code):**
  ```bash
  cd ~/gretta
  pnpm start               # keep this terminal open while using GRETTA
  ```
  Closing that terminal stops the on-demand server (producing a blank pane in Word until started again).

**3. Open Word and click GRETTA — no restart needed.**
Quitting and reopening Word is only required the very first time you sideload the add-in, or after `manifest/manifest.xml` changes. On a normal day, just open Word and go to **Home → Add-ins → GRETTA**.

**If the pane looks broken:** check step 2 first (`pnpm service:status`, or make sure `pnpm start` is running), then check step 1 (that Ollama is running).

## Uninstalling

- **Mac or Windows:** run `pnpm uninstall:addin` (and `pnpm service:uninstall` if you enabled the background login service), then restart Word.
- **Windows (shared-folder fallback):** delete the manifest from the shared folder and/or remove the catalog from Trusted Add-in Catalogs; restart Word.
- **Web:** uploaded add-ins only last for the session — just reload.

Full steps and troubleshooting: [docs/SIDELOADING.md](docs/SIDELOADING.md#uninstalling).

## How the knowledge base changes answers

When a collection is bound to the document, retrieved excerpts are added to the
prompt with an explicit instruction: **prefer these over general knowledge**, and
say so rather than answering from general knowledge without noting it.

That is deliberate, and it has a visible consequence. With the knowledge base on,
GRETTA will often decline a question your documents do not cover — ask it how
many elements are in the periodic table and it may tell you the excerpts do not
say, where with the knowledge base off it would simply answer. This is the
intended trade: a knowledge base frequently holds unpublished or more recent work
that _should_ take precedence over what the model absorbed in training, and
silently blending the two is the failure worth preventing.

Turn the knowledge base off, or unbind the collection, for general questions.

Full setup, collections, and binding details: [docs/KNOWLEDGE-BASE.md](docs/KNOWLEDGE-BASE.md).

## Literature search

Off by default. Turning on a source under **Settings → Literature** is what
permits any outbound request; nothing reaches the internet until you do. GRETTA
drafts a search query from a passage **on your machine**, then searches PubMed,
bioRxiv, medRxiv, and OpenAlex — never your document, excerpts, or prompts, and
only the query you have seen and approved.

Source-by-source setup (OpenAlex's API key requirement, optional contact
addresses for PubMed/Crossref, retraction checking) and how to read results:
[docs/LITERATURE-SEARCH.md](docs/LITERATURE-SEARCH.md).

## Connecting to Ollama

The task pane is served over HTTPS (Office requires it) and calls Ollama at `http://127.0.0.1:11434` by default.

- **Word for Windows / Word on the web (Chromium):** works out of the box. Chromium treats loopback as trustworthy, and Ollama's default `OLLAMA_ORIGINS` already allows `localhost`/`127.0.0.1` origins — which is exactly what the dev server is.
- **Word for Mac (WebKit):** WebKit blocks `https → http://localhost` calls as mixed content. Run the bundled proxy and point GRETTA at it instead:

  ```bash
  pnpm proxy            # https://localhost:11435 → http://127.0.0.1:11434
  ```

  Then set the Ollama URL in the pane to `https://localhost:11435`. The proxy reuses the trusted certificate from `pnpm certs:install`, streams NDJSON chunk-by-chunk, and propagates cancellation to Ollama. Details and rationale: [DECISIONS.md](DECISIONS.md) ADR-008.

- **Hosting the pane anywhere other than `localhost:3000`:** add that origin to Ollama's allowlist, e.g.
  `OLLAMA_ORIGINS="https://your-host" ollama serve` (see ADR-009).

The pane's built-in **connection check** distinguishes "Ollama isn't running" from "running but blocked (CORS / mixed content)" and tells you which fix applies.

---

Everything below this line is technical reference — scripts, the full documentation set, the
quality gate, and the repository layout. Useful if you're developing GRETTA or want to go
deeper; not necessary just to use it.

## Documentation

| File                                                   | What it covers                                                                |
| ------------------------------------------------------ | ----------------------------------------------------------------------------- |
| [ARCHITECTURE.md](ARCHITECTURE.md)                     | Layers, service contracts, state map, streaming pipeline, error taxonomy      |
| [ROADMAP.md](ROADMAP.md)                               | What's shipped so far, and the direction ahead                                |
| [CONTRIBUTING.md](CONTRIBUTING.md)                     | Dev setup, the quality gate, and the ADR-first rule for architectural changes |
| [DECISIONS.md](DECISIONS.md)                           | Architecture Decision Records                                                 |
| [docs/PROMPTS.md](docs/PROMPTS.md)                     | What each of the 12 built-in prompts does, and how to write your own          |
| [docs/SIDELOADING.md](docs/SIDELOADING.md)             | Installing the dev build into Word on each platform                           |
| [docs/KNOWLEDGE-BASE.md](docs/KNOWLEDGE-BASE.md)       | Setting up and using the local knowledge base (RAG)                           |
| [docs/LITERATURE-SEARCH.md](docs/LITERATURE-SEARCH.md) | Setting up and running literature search, and reading its results             |

## Scripts

| Script                                          | Purpose                                                                                     |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `./scripts/install-mac.sh` / `pnpm install:mac` | **Stock-Mac bootstrapper:** portable Node + zero-sudo pnpm + Ollama + models + Word watcher |
| `pnpm setup`                                    | First-run checks: Node, pnpm, dependencies, 365-day certificate, Ollama models              |
| `pnpm start`                                    | **One-command launcher (Mac & Windows):** sideload + dev + (Mac proxy) + kb                 |
| `pnpm dev:mac`                                  | Alias for `pnpm start`                                                                      |
| `pnpm uninstall:addin`                          | Remove sideloaded manifest registration on Mac (`wef`) or Windows (registry)                |
| `pnpm service:install` / `uninstall` / `status` | Install, remove, or inspect the Word-triggered background watcher (`--always-on` for web)   |
| `pnpm dev`                                      | HTTPS Vite dev server on port 3000 (what Word loads)                                        |
| `pnpm dev:web`                                  | HTTP dev server in browser mode (`VITE_OFFICE_MOCK=1`)                                      |
| `pnpm build`                                    | Production build → `dist/` (taskpane + commands entries)                                    |
| `pnpm typecheck`                                | `tsc --noEmit` across the app and node TS projects                                          |
| `pnpm lint`                                     | ESLint: strict type-checked rules + architecture boundaries                                 |
| `pnpm test` / `pnpm test:watch`                 | Vitest unit/component tests                                                                 |
| `pnpm test:kb-native`                           | Native SQLite storage and schema migration tests                                            |
| `pnpm e2e`                                      | Playwright smoke tests against browser dev mode¹                                            |
| `pnpm smoke:boot`                               | Executes the built production bundle in jsdom to verify shell startup                       |
| `pnpm smoke:lit`                                | Live scholarly API smoke checks (opt-in; requires internet access)                          |
| `pnpm format` / `pnpm format:check`             | Prettier                                                                                    |
| `pnpm validate:manifest`                        | Validates `manifest/manifest.xml` (calls Microsoft's validator; needs internet)             |
| `pnpm proxy`                                    | HTTPS → Ollama loopback proxy for Word for Mac (see above)                                  |
| `pnpm kb` / `pnpm kb:dev`                       | Local knowledge-base companion on port 11436 (`kb:dev` adds `--watch`)                      |
| `pnpm certs:install`                            | Create + trust the 365-day localhost dev certificate                                        |
| `pnpm check`                                    | Full quality gate: typecheck + lint + format + test + build                                 |

¹ First run needs `pnpm exec playwright install chromium` (downloads a browser).

## Verifying the scaffold

```bash
pnpm check
```

runs every gate. All gates pass on a clean checkout; `validate:manifest` and `e2e` additionally need internet access (Microsoft's validator and the Playwright browser download, respectively).

> **Note on a pnpm warning:** dependency post-install scripts are allow-listed in `pnpm-workspace.yaml` (`allowBuilds`), which pnpm ≥ 10 requires. If pnpm ever reports _"Ignored build scripts"_, run `pnpm approve-builds` or check that file.

## Repository layout

```
Install GRETTA.command  Finder-clickable macOS bootstrapper
manifest/         Office add-in XML manifest (WordApi 1.3 baseline)
public/assets/    Ribbon + store icons
scripts/          install-mac.sh · setup.mjs · start.mjs · serve-local.mjs · service.mjs · word-watch.sh · word-watch.ps1 · ollama-https-proxy.mjs · boot-smoke.mjs
  kb/             Local knowledge-base companion (SQLite index, PDF/DOCX/LaTeX/figure pipeline)
src/
  app/            Shell, providers, composition root, views
  commands/       Ribbon function-command runtime
  components/     Shared presentational primitives
  features/       ai · document · history · knowledgebase · literature · prompts · settings
  hooks/          Shared query, layout, and keyboard-shortcut hooks
  services/       office / ollama / knowledgebase / literature / storage / clipboard boundaries
  styles/         Global styles
  types/          Shared domain, KB, literature, and error types
  utils/          Pure helpers (tokens, markdown, URLs, IDs, time, download)
tests/  e2e/      Vitest setup · Playwright specs
```

The full tree, layer rules, and service contracts live in [ARCHITECTURE.md](ARCHITECTURE.md).

## License

Released under the [MIT License](LICENSE) — free to use, modify, and distribute.
