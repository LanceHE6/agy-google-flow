<div align="center">
  <img src="./assets/logo.svg" alt="Google Flow Studio" width="84" height="84" />
  <h1>Google Flow Studio for Antigravity</h1>
  <p>
    Drive <a href="https://flow.google.com">Google Flow</a> directly inside Antigravity — featuring a node-based creative Workflow Canvas, real-time credits &amp; project sync, Nano Banana image generation, Omni/Veo video generation, built-in FFmpeg stitching, and inline chat previews.
  </p>
  <p>
    <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-1.1.0-18181b?style=flat-square" alt="Version 1.1.0" />
    <img src="https://img.shields.io/badge/node-%3E%3D18-3b82f6?style=flat-square" alt="Node.js >= 18" />
    <img src="https://img.shields.io/badge/Antigravity-MCP%20App%20Plugin-10b981?style=flat-square" alt="Antigravity Plugin" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-64748b?style=flat-square" alt="Cross-platform" />
  </p>
</div>

---

## Preview

<table>
  <tr>
    <td width="50%">
      <img src="./assets/screenshots/studio-workflow-dark.png" alt="Node-Based Workflow Canvas (Dark Theme)" />
      <p align="center"><sub><strong>Node-Based Workflow Canvas (Dark)</strong> — 10 custom nodes, 4 color-coded typed ports, Motion Script, Frame Extract &amp; Video Concat</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-workflow-light.png" alt="Workflow Canvas Run Progress & Light Theme" />
      <p align="center"><sub><strong>Live Run Progress &amp; Light Theme</strong> — Real-time node status checklist, progress bar, cross-run caching &amp; one-click resume</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./assets/screenshots/studio-dark-gallery.png" alt="Dark Theme Flow-Style Gallery & Context Menu" />
      <p align="center"><sub><strong>Flow-Style Gallery (Dark)</strong> — Full-bleed tiles, lightweight video poster thumbnails, frosted quick-actions &amp; Send to Canvas</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-params-popover.png" alt="Upward-Floating Generation Parameters & 14 Aspect Ratios" />
      <p align="center"><sub><strong>Adaptive Parameter Studio</strong> — Upward-floating 14-ratio grid, resolution, thinking level &amp; credit estimator</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./assets/screenshots/studio-light-theme.png" alt="Light Theme, Live Sync Progress & Failed Task Retry" />
      <p align="center"><sub><strong>Light Theme &amp; Live Sync</strong> — Concurrent project media sync progress bar &amp; queue-isolated failed task retry</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-settings.png" alt="Settings Modal with Language Switcher & GitHub Updater" />
      <p align="center"><sub><strong>Settings &amp; Updater</strong> — Desktop minimized vs headless mode, cooldown timer, language switcher &amp; GitHub one-click updates</sub></p>
    </td>
  </tr>
</table>

---

## What's New in v1.1.0

- **Node-Based Creative Workflow Canvas (`Gallery` / `Canvas` Switcher)** — Build, save, import/export, and run DAG creative pipelines visually or directly via Antigravity MCP tools (`flow_*_workflow*`), with live progress bars, expandable per-node status drawers, undo/redo, minimap, and **Send to Canvas** from any gallery tile.
- **10 Typed Nodes & 4 Built-In Presets** — `Prompt`, `Template` (dynamic `{{var}}` ports), `Motion Script` (timeline beats with action, camera & expression), `Media`, `Image Gen`, `Video Gen` (with optional `musicPrompt`), `Picker` (human-in-the-loop candidate selection checkpoint), `Frame Extract` (first/last/percent frame extraction for seamless shot continuation), `Video Concat` (bundled `ffmpeg-static` hard-cut / fade / fade-to-black transitions + BGM audio mixing), and `Output`.
- **Cross-Run Caching & Checkpoint Resume** — Re-run from any node (`full` / `from_node` / `node`) while reusing completed upstream caches; pause at `Picker` checkpoints or recover from interruptions without re-spending credits.
- **Batch Keyframe Extraction (`flow_extract_keyframes`)** — Extract multiple PNG keyframes from any local reference video by timestamp or count via bundled `ffmpeg-static` for reference-driven workflows.
- **Zero-OOM Local Streaming Media Engine** — Replaced eager multi-MB video Base64 caching with a localhost-only `127.0.0.1` ephemeral-port HTTP Range streaming server (per-session 256-bit token), cached lightweight JPEG video poster thumbnails, and a strict frontend LRU preview cache with instant Lightbox memory release.
- **Desktop Minimized Mode & Configurable Cooldown** — Switch between `Headless Background` and `Desktop Window (Minimized)` Chrome modes, plus configurable inter-job cooldown intervals (default `10s`) to reduce rate-limit / risk triggers during multi-step workflows.
- **Live MCP-to-UI Sync** — External MCP tool calls from Antigravity automatically sync to the open Studio panel via lightweight in-memory revision probing (`studio_check_revision`).

---

## Core Features

- **Chat-Driven Generation with Inline Echo** — Ask Antigravity in natural language to generate images, videos, or entire multi-shot workflows. Completed images echo inline in chat with clickable local links; completed videos focus in the Studio side pane for instant streaming playback.
- **Google Flow-Inspired Gallery Workbench** — Full-bleed rounded media gallery with lightweight video poster thumbnails, hover captions, frosted floating action pill (`Reuse prompt`, `Download`, `Send to Canvas`, `⋮ More`), and Lightbox streaming player with keyboard navigation (`←` / `→`).
- **Adaptive Model Parameter Panel** — Upward-floating standalone pickers for aspect ratios (14 image ratios / 2 video ratios) and models, dynamically showing only supported controls (`1K/2K`, `Thinking level`, `Frames` vs `Ingredients`, `360p/720p`, `3–15s` slider, and live credit estimates).
- **Multi-Project & Media Sync** — Switch or create real Google Flow projects with automatic title sync, pull remote project images/videos concurrently (`4x` workers) with a live progress bar, batch download, and delete local files with optional remote Google Flow deletion.
- **Resilient Queue & One-Click Retry** — Serial FIFO Playwright execution with configurable cooldown, cancellation, queue-only failed job display, and one-click `Retry`.
- **Desktop & Headless Linux Authentication** — Built-in **Standalone Login Window** (recommended for Windows/macOS/desktop Linux) and **Cookie Import** (JSON, HTTP `Cookie:` header, or Netscape `cookies.txt`, plus `accounts.google.com` refresh cookies for headless Linux servers).
- **Cross-Platform Quality of Life** — Automatic Dark / Light theme sync with manual toggle, `English` / `简体中文` UI language switcher, Windows multi-drive directory browser (`All Drives` → `C:\`, `D:\`, `E:\`), and built-in GitHub version checker & one-click updater.

---

## Supported Models

| Type | Model | Supported Controls |
| :--- | :--- | :--- |
| **Image** | `Nano Banana 3` | 14 aspect ratios, `1K` / `2K`, Thinking level (`Low` / `Medium` / `High`), `x1–x4`, reference images |
| **Image** | `Nano Banana 2.1` | 14 aspect ratios, Thinking level (`Low` / `Medium` / `High`), `x1–x4`, reference images |
| **Image** | `Nano Banana 2 Lite` | 14 aspect ratios, `x1–x4`, reference images |
| **Video** | `Omni 1.2 Flash` | `Frames` (Start/End) or `Ingredients`, `16:9` / `9:16`, `360p` / `720p`, `3–15s` slider, `x1–x4`, `musicPrompt` |
| **Video** | `Veo 3.1 - Lite` | `Frames` (Start/End) or `Ingredients`, `16:9` / `9:16`, `x1–x4`, `musicPrompt` |

---

## Prerequisites

- **Antigravity** (with plugin & MCP App support)
- **Node.js `>= 18`** (with `npm`)
- **Google Chrome** or **Chromium** installed locally (or Playwright Chromium in `~/.cache/ms-playwright`)
- A **Google account** with access to [Google Flow](https://flow.google.com)
- *(FFmpeg is bundled automatically via `ffmpeg-static` — no manual FFmpeg installation required)*

---

## Installation

Install directly from GitHub into your Antigravity plugins directory so you can use the built-in one-click updater in **Settings → Version & Updates**.

### macOS / Linux

```bash
# 1. Clone into the Antigravity plugins directory
git clone https://github.com/LanceHE6/agy-google-flow.git ~/.gemini/config/plugins/google-flow

# 2. Install runtime dependencies (pre-built UI is already included)
cd ~/.gemini/config/plugins/google-flow && npm install --omit=dev
```

### Windows (PowerShell)

```powershell
# 1. Clone into the Antigravity plugins directory
git clone https://github.com/LanceHE6/agy-google-flow.git "$HOME\.gemini\config\plugins\google-flow"

# 2. Install runtime dependencies
Set-Location "$HOME\.gemini\config\plugins\google-flow"
npm install --omit=dev
```

After installation, **reload MCP servers or restart Antigravity**, then open the plugin from the sidebar or ask Antigravity to `"Open Google Flow Studio"`.

### Updating

- **In-App (Recommended)**: Open **Settings → Version & Updates**, click **Check Updates**, and click **Pull Update** when a new version is available, then reload the MCP server.
- **Manual**:
  ```bash
  cd ~/.gemini/config/plugins/google-flow
  git pull --ff-only && npm install --omit=dev
  ```
- Your login profile, settings, workflows, job history, and saved outputs live outside the repository in `~/.gemini/antigravity/plugin_data/google-flow/` and are **never overwritten** by updates.

---

## Usage

### 1. Sign In to Google Flow

Click the account pill in the top-right corner of the Studio workbench:

- **Standalone Login Window (Recommended for Desktop)**:
  1. Click **Open Login Window** to launch an isolated Chrome window sharing the plugin's persistent profile.
  2. Sign in to Google Flow inside that window, wait until the Flow workspace loads, then close the Chrome window.
  3. Click **Verify Session** in Studio.
- **Cookie Import (For Headless Linux Servers)**:
  1. Switch to the **Import Cookies** tab.
  2. Sign in to Google Flow inside an incognito browser window on your local machine.
  3. Export `flow.google.com` cookies into Box 1 (supports Cookie-Editor JSON, raw `Cookie:` header, or Netscape `cookies.txt`).
  4. *(Recommended for long-lived sessions)* In the same incognito window, open `https://accounts.google.com/robots.txt`, export its cookies (`LSID` / `__Host-1PLSID`), and paste into Box 2.
  5. Click **Import & Verify**, then close the incognito window directly (**do not click Sign Out**).

### 2. Build & Run Creative Workflows

1. Click **Canvas** in the top-left switcher to enter the node-based workflow editor.
2. Start from **Presets** (e.g. *Continuous Multi-Shot*, *Image-to-Video with Picker*) or click **+ Add Node** to connect `Prompt` / `Template` / `Motion Script` / `Media` → `Image Gen` → `Picker` → `Video Gen` → `Frame Extract` → `Video Concat` → `Output`.
3. Click **Run** (or ask Antigravity in chat to build and run the workflow via `flow_save_workflow` & `flow_run_workflow`).
4. When a `Picker` checkpoint pauses, choose your preferred image candidate and click **Resume** to continue downstream without re-running completed nodes.

### 3. Generate Directly in Antigravity Chat

You can describe single generations or entire multi-shot workflows directly in chat — for example:
- *"Generate a 16:9 2K image of a ceramic coffee cup in morning sunlight using Google Flow"*
- *"Build a 3-shot sci-fi trailer workflow with a Picker checkpoint, Motion Script camera directions, Frame Extract continuation, and fade-to-black Video Concat"*

---

## Proxy Configuration

Google Flow loads `www.google.com/recaptcha/enterprise.js` on project pages. If your network requires a proxy to reach Google services, configure **Proxy Server** in **Settings** (e.g. `http://127.0.0.1:7890`) or set an environment variable. Precedence order:

1. Studio **Settings → Proxy Server** (`settings.proxyServer`)
2. `GOOGLE_FLOW_PROXY`
3. `HTTPS_PROXY` / `https_proxy`
4. `HTTP_PROXY` / `http_proxy`
5. `ALL_PROXY` / `all_proxy`

---

## Important Notes & Safety Boundaries

- **Strict Anti-Bypass Policy (`AUTH_REQUIRED` / `CAPTCHA_OR_CHALLENGE`)**: This plugin **never** bypasses login walls, 2FA, interactive CAPTCHAs, or Google Flow's `PUBLIC_ERROR_UNUSUAL_ACTIVITY` risk check. When triggered, generation pauses immediately while preserving completed workflow caches.
- **Reducing Risk Checks on Multi-Step Workflows**:
  1. On Windows/macOS desktops, switch **Settings → Browser Run Mode** to **Desktop Window (Minimized)** and keep **Cooldown Between Jobs** at `10–20s`.
  2. Avoid heavily shared datacenter proxy exit IPs; use a stable, low-risk exit IP.
  3. If `PUBLIC_ERROR_UNUSUAL_ACTIVITY` occurs mid-workflow, open the Flow window to interact/verify manually, then resume the workflow from the failed node without wasting credits.
- **Privacy & Credential Hygiene**: Imported cookies are cleared from the UI immediately after submission and stored solely inside your local Chrome profile (`~/.gemini/antigravity/plugin_data/google-flow/chrome-profile/`). The local streaming media server binds strictly to `127.0.0.1` with a per-session random 256-bit token and recorded-path authorization. Error logs automatically redact tokens and cookies. No telemetry or third-party uploads exist.
- **Disclaimer**: This is an unofficial community plugin for Antigravity and is not affiliated with or endorsed by Google. Please comply with Google Flow's Terms of Service and usage limits.

---

## Project Structure & Development

```text
agy-google-flow/
├── plugin.json                  # Antigravity plugin manifest & prompts
├── mcp_config.json              # stdio MCP server configuration
├── assets/
│   ├── logo.svg                 # Plugin icon
│   └── screenshots/             # README showcase screenshots
├── rules/AGENTS.md              # Workspace rules & safety boundaries
├── skills/google-flow/SKILL.md  # Agent workflow instructions
├── server/
│   ├── index.mjs                # MCP server (39 tools + ui://google-flow/studio.html)
│   ├── store.mjs                # State persistence, model catalog & local media store
│   ├── media-server.mjs         # Localhost 127.0.0.1 HTTP Range streaming & video posters
│   ├── browser.mjs              # Playwright Chromium manager, auth, sync & remote delete
│   ├── flow-driver.mjs          # Composer automation (image/video/frames/ingredients/music)
│   ├── job-runner.mjs           # Serial FIFO job runner with configurable cooldown
│   ├── workflow-schemas.mjs     # Zod schemas, DAG validation & Motion Script compiler
│   ├── workflow-presets.mjs     # 4 built-in creative workflow presets
│   ├── workflow-store.mjs       # Workflow & run persistence, sanitized JSON export/import
│   ├── workflow-runner.mjs      # DAG execution engine, cross-run cache & picker checkpoints
│   ├── frame-extractor.mjs      # Single-frame & batch keyframe extraction (ffmpeg-static)
│   ├── video-concat.mjs         # Multi-clip transitions & BGM audio mixing (ffmpeg-static)
│   └── updater.mjs              # GitHub release/branch update checker & fast-forward puller
├── ui/
│   ├── src/                     # React 19 + TypeScript + Tailwind v4 + React Flow UI
│   ├── build.mjs                # Single-file MCP App bundler
│   └── dist/studio.html         # Pre-built single-file Studio UI bundle
└── tests/                       # Unit, MCP protocol, FFmpeg & Playwright UI acceptance tests
```

```bash
# Typecheck & rebuild single-file UI bundle (ui/dist/studio.html)
npx tsc --noEmit && npm run build:ui

# Validate plugin manifest
agy plugin validate --strict .

# Run full test suite (89 tests: store, browser, media server, workflow engine, FFmpeg & Playwright UI)
npm test
```
