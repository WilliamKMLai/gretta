# Sideloading GRETTA into Word

These steps install GRETTA into Word on each platform. On a Mac — even a brand-new laptop without Node.js, `pnpm`, Homebrew, or Ollama — jump straight to [Word for Mac](#word-for-mac) and double-click **`Install GRETTA.command`** (or run `./scripts/install-mac.sh`). On Windows or an existing Node.js ≥ 22.13 setup, run first-run setup once:

```bash
pnpm setup            # verifies Node, installs dependencies, trusts a 365-day HTTPS dev cert, checks Ollama
```

Before opening Word, you can also confirm the pane loads in a regular browser at <https://localhost:3000/taskpane.html> (while `pnpm start` or the background service is running) with no certificate warning. If the browser warns about the certificate, Word will refuse to load the pane — re-run `pnpm certs:install` first.

---

## Word for Windows

**The fast path — one command (zero admin rights, no network share):**

```bash
pnpm start            # registers manifest in HKCU\...\Wef\Developer + starts dev server + KB companion
```

`pnpm start` registers `manifest\manifest.xml` directly in your user profile (`HKCU\Software\Microsoft\Office\16.0\Wef\Developer`), provisions the 365-day localhost certificate, and starts the task-pane server plus the knowledge-base companion together under `[dev]` and `[kb]` log prefixes.

1. **Close Word completely and reopen it** once after the first run.
2. In Word: **Home → Add-ins → More Add-ins** (older builds: **Insert → My Add-ins**) → **MY ADD-INS** (under **Developer Add-ins**) → **GRETTA** → **Add**.

An **Open GRETTA** button appears on the Home ribbon. Re-run with `pnpm start --no-sideload` if the manifest is already registered, or run `pnpm service:install` once so GRETTA starts automatically whenever Microsoft Word opens (with zero Node servers running while Word is closed) and needs no open terminal window.

<details>
<summary><strong>Manual shared-folder catalog (fallback for Group Policy–locked or perpetual Office builds)</strong></summary>

If institutional Group Policy blocks developer registry sideloading, Word for Windows can also load dev add-ins from a **shared folder catalog**:

1. Create a folder for manifests, e.g. `C:\gretta-manifests`, and copy `manifest\manifest.xml` into it.
2. Share the folder with yourself: right-click → **Properties → Sharing → Share…** → add your own account → **Share**. Note the network path it reports, e.g. `\\YOUR-PC\gretta-manifests`.
3. In Word: **File → Options → Trust Center → Trust Center Settings… → Trusted Add-in Catalogs**.
4. Paste the network path into **Catalog Url**, click **Add catalog**, and tick **Show in Menu**. OK out and **restart Word**.
5. **Home → Add-ins → More Add-ins** (older builds: **Insert → My Add-ins**) → **SHARED FOLDER** tab → **GRETTA** → **Add**.

</details>

## Word for Mac

**Zero-to-running on a stock Mac — one click or one command (recommended):**

Double-click **`Install GRETTA.command`** in Finder at the root of the repository, or run:

```bash
./scripts/install-mac.sh          # interactive (or: pnpm install:mac)
./scripts/install-mac.sh --yes    # non-interactive (--skip-models, --no-service, --dry-run available)
```

No pre-installed Node.js, `pnpm`, Homebrew, or Ollama is needed:

1. Verifies Node.js ≥ 22.13 — or downloads `node-v22.*-darwin-*.tar.gz` over TLS 1.2+, cryptographically verifies its SHA-256 checksum against `SHASUMS256.txt`, and extracts a portable runtime into `~/.gretta/node`.
2. Enables `pnpm` in `~/.gretta/bin` via Corepack (zero `sudo`) and installs project dependencies (prompting `xcode-select --install` automatically if native SQLite build tools are missing).
3. Installs and starts Ollama (`brew install --cask ollama-app` when Homebrew is present, or `Ollama-darwin.zip` into `/Applications` / `~/Applications`), then offers starter models (`llama3.1:8b` ~4.7 GB and `nomic-embed-text` ~274 MB).
4. Trusts the 365-day localhost HTTPS dev certificate (macOS prompts once for your Keychain password), copies `manifest/manifest.xml` into Word's `wef` folder, registers the `com.gretta.local` Word-process watcher `LaunchAgent` pinned to that Node binary (zero Node processes while Word is closed; starts `:3000`, `:11435`, and `:11436` automatically when Word opens and shuts them down when Word closes), opens Microsoft Word (or reminds you to quit with `⌘Q` and reopen once if Word was already running), and verifies `https://127.0.0.1:3000/taskpane.html` and `https://127.0.0.1:11436/health`.

Then in Word, open a document and click **Home → Add-ins → GRETTA**.

**On-demand developer server (if Node ≥ 22.13, `pnpm`, and Ollama are already set up):**

```bash
pnpm start            # (or: pnpm dev:mac) sideloads manifest + starts dev server + Ollama proxy + KB companion
```

`pnpm start` copies the manifest into Word's `wef` folder, provisions the 365-day localhost certificate once, starts the Vite server, the HTTPS→Ollama proxy, and the knowledge-base companion together (logs prefixed `[dev]`, `[proxy]`, and `[kb]`), and tears all three down on Ctrl+C. Word reads the add-in folder only at launch, so **quit Word completely (⌘Q) and reopen** after the first run. Then **Home → Add-ins → GRETTA**; when the default `http://127.0.0.1:11434` health check fails, GRETTA automatically falls back to `https://localhost:11435` (and switches back automatically if you open `pnpm dev:web`).

Re-run with `pnpm start --no-sideload` if the manifest is already in place, or run `pnpm service:install` once so GRETTA starts automatically whenever Microsoft Word opens (and stops when Word closes) without keeping Terminal open.

<details>
<summary><strong>Manual steps (fallback, if you prefer to run pieces yourself)</strong></summary>

Word for Mac reads dev manifests from its `wef` folder. In separate terminals/steps:

1. Copy the manifest (create the folder if it doesn't exist):

   ```bash
   mkdir -p ~/Library/Containers/com.microsoft.Word/Data/Documents/wef
   cp manifest/manifest.xml ~/Library/Containers/com.microsoft.Word/Data/Documents/wef/
   ```

2. Start the dev server, the proxy, and (optionally) the knowledge-base companion:

   ```bash
   pnpm dev      # https://localhost:3000
   pnpm proxy    # https://localhost:11435 → http://127.0.0.1:11434
   pnpm kb       # https://localhost:11436 (optional, for RAG)
   ```

3. **Restart Word.**
4. **Home → Add-ins → More Add-ins** (older builds: **Insert → Add-ins ▾ dropdown**) → under **Developer Add-ins** → **GRETTA**.

</details>

> **Mac + Ollama:** the connection check fails against `http://127.0.0.1:11434` —
> that's the WKWebView mixed-content limitation, not a bug. The proxy (started
> for you by `pnpm start` / `pnpm service:install`, or manually by `pnpm proxy`)
> bridges it on `https://localhost:11435`.

## Word on the web

1. Open a document at <https://word.new> (Microsoft 365 account).
2. **Home → Add-ins → More Add-ins** (or **Insert → Add-ins**) → **MY ADD-INS** tab → **Upload My Add-in**.
3. Browse to `manifest/manifest.xml` → **Upload**.

The pane is served from your machine's `https://localhost:3000`, so `pnpm start` (or `pnpm service:install --always-on` if desktop Word is not open) must be running on the same machine. Chromium-based browsers can call Ollama directly; Safari has the same mixed-content limitation as Word for Mac (use `pnpm proxy`).

---

## Optional: Background Login Service (No Open Terminal)

Once sideloading works, you can install GRETTA as a lightweight user-level background watcher (`~/Library/LaunchAgents/com.gretta.local.plist` on macOS, or a hidden `ONLOGON` scheduled task on Windows). By default (`word-watch` mode), **zero Node.js processes run while Microsoft Word is closed** — a tiny OS watcher waits idly, boots the production `dist/` server (`:3000`), proxy (`:11435` on macOS), and KB companion (`:11436`) automatically as soon as Word opens, and shuts all three down cleanly a few seconds after Word closes:

```bash
pnpm service:install               # default: run Node servers only while Microsoft Word is open
pnpm service:install --always-on   # opt-in: keep Node servers running continuously (for Word on the web)
pnpm service:status                # inspect watcher + Node server status and log directory
pnpm service:uninstall             # stop + remove background watcher and daemon
```

---

## Uninstalling

- **Mac or Windows (automatic):** run `pnpm uninstall:addin` (or `node scripts/start.mjs --uninstall`) to remove `wef/manifest.xml` on Mac or delete the `HKCU\Software\Microsoft\Office\16.0\Wef\Developer` registration on Windows, then restart Word. If you installed the login daemon, also run `pnpm service:uninstall`.
- **Windows (manual shared-folder fallback):** delete the manifest from the shared folder and/or remove the catalog from Trusted Add-in Catalogs; restart Word.
- **Web:** uploaded add-ins only last for the session — just reload.

## Troubleshooting

- **Blank pane / "add-in could not be started":** the local server isn't running, or the certificate isn't trusted — check `pnpm service:status` (or `pnpm start` output) and re-run `pnpm setup` / `pnpm certs:install`.
- **Add-in doesn't appear in the list:** run `pnpm start` once to register the manifest, then quit and reopen Word completely — Word reads developer manifests at startup.
- **Changed the manifest?** Word caches manifests aggressively: run `pnpm uninstall:addin`, restart Word, then run `pnpm start` again. (Editing `src/` needs no re-sideload — Vite hot-reloads the pane in `pnpm start`, and `serve-local.mjs` rebuilds `dist/` automatically when source files are newer.)
- **Port 3000 busy:** the server uses port 3000 — stop whatever holds the port (`pnpm service:uninstall` if switching from the background daemon to `pnpm start`); the manifest's URLs are pinned to 3000.
