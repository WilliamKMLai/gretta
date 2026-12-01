# Contributing to GRETTA

## Setup

```bash
pnpm setup     # checks Node >= 22.14, enables pnpm, installs deps, trusts HTTPS cert, checks Ollama
pnpm start     # sideloads manifest + runs Vite (:3000), Mac proxy (:11435), and KB companion (:11436)
```

Restart Word once after first sideloading — see [docs/SIDELOADING.md](docs/SIDELOADING.md)
for platform details, Word on the web, and background watcher setup (`pnpm service:install`).
`pnpm dev:web` runs the UI in a browser with Office mocked (`http://localhost:3000/taskpane.html`),
if you don't need Word itself for the change you're making.

## The quality gate

```bash
pnpm check            # typecheck · lint · format:check · test · build
pnpm test:kb-sqlite   # native SQLite store + migration tests (single-process Node)
pnpm test:e2e         # Playwright browser smoke tests
```

All checks must pass before a change merges. GitHub Actions CI (`.github/workflows/ci.yml`)
runs `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm test:kb-sqlite`,
`pnpm smoke:boot` (production bundle build + jsdom boot check + bundle budget), and
`pnpm validate:manifest` on every push and pull request.

Automated checks are necessary but not sufficient: any change touching generation, the
knowledge base, figure handling, history, or literature search should also be verified live
in Word. Green tests have missed real defects here before (context-window truncation, stream
timeouts, or WKWebView differences) that are obvious within minutes of actual use.

## Architectural changes get an ADR first

Any change to the architecture — a new service boundary, a new external dependency, a change
to how data is stored or transmitted — needs a decision record in [DECISIONS.md](DECISIONS.md)
written **before** the implementation, not after. Look at the existing entries for the format:
context, the decision, and the reasoning, so a later reader can tell why the codebase looks
the way it does without having to ask.

## Style

- TypeScript strict mode throughout; no `any` without a comment saying why.
- No dead TODOs — if something is deliberately incomplete, say so in the relevant ADR or
  [ROADMAP.md](ROADMAP.md) instead of leaving a marker in code.
- Prettier/ESLint formatting is enforced by `pnpm check` and CI; run `pnpm format` before committing.

## Reporting issues

Use [GitHub Issues](https://github.com/WilliamKMLai/gretta/issues) for bugs and feature
requests. For a bug, include your OS, Word host (Windows/Mac/web), and Ollama version.
