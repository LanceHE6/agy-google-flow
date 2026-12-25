<div align="center">
  <img src="./assets/logo.svg" alt="Google Flow Studio" width="84" height="84" />
  <h1>Google Flow Studio for Antigravity</h1>
  <p>
    Drive <a href="https://flow.google.com">Google Flow</a> and an on-demand <strong>Colab Remote GPU Worker</strong> directly inside Antigravity — featuring a 17-node creative Workflow Canvas with bidirectional AI sync, Nano Banana &amp; Omni/Veo generation, Wan 2.2 Animate / SteadyDancer motion transfer, Real-ESRGAN + GPU RIFE 4.9 upscaling, ACE-Step BGM, MMAudio SFX, TTS lip-sync, and SAM2 video matting.
  </p>
  <p>
    <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-1.2.0-18181b?style=flat-square" alt="Version 1.2.0" />
    <img src="https://img.shields.io/badge/node-%3E%3D18-3b82f6?style=flat-square" alt="Node.js >= 18" />
    <img src="https://img.shields.io/badge/Antigravity-MCP%20App%20Plugin-10b981?style=flat-square" alt="Antigravity Plugin" />
    <img src="https://img.shields.io/badge/Colab%20GPU-G4%20%7C%20A100%20%7C%20L4%20%7C%20T4-f59e0b?style=flat-square" alt="Colab GPU Worker" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-64748b?style=flat-square" alt="Cross-platform" />
  </p>
</div>

---

## Preview

<table>
  <tr>
    <td width="50%">
      <img src="./assets/screenshots/studio-workflow-dark.png" alt="Node-Based Workflow Canvas (Dark Theme)" />
      <p align="center"><sub><strong>Node-Based Workflow Canvas (Dark)</strong> — 17 typed nodes, 5 color-coded ports, Remote GPU modules &amp; auto-layout</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-workflow-light.png" alt="Workflow Canvas Run Progress & Light Theme" />
      <p align="center"><sub><strong>Live Run Progress &amp; Light Theme</strong> — Real-time node checklist, segment progress, cross-run caching &amp; one-click resume</sub></p>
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
      <p align="center"><sub><strong>Settings &amp; Remote GPU Controls</strong> — Ordered GPU priority, CU budget guard, browser run mode, language switcher &amp; GitHub updater</sub></p>
    </td>
  </tr>
</table>

---

## What's New in v1.2.0

### Remote GPU Worker & 6 Open-Source GPU Workflow Nodes
- **17 Typed Nodes · 5 Color-Coded Ports · 5 Built-In Presets** — Added pink `audio` (`#ec4899`) port, local `Video Input` node (with FFmpeg precompression), `Video Concat` single-video + BGM mixing, `preset_mmd_motion_bgm` preset, and 6 Colab-powered GPU nodes:
  - **`Motion Transfer` (`motion_transfer`)** — Headless ComfyUI + Kijai **Wan 2.2 Animate-14B FP8 Scaled / LightX2V** and pluggable **SteadyDancer-14B (I2V)** engines; 2-stage ONNX CUDA pose gate + One-Euro smoothing; anime-optimized 1px hand skeleton, dynamic `0.35` hand confidence patch, `face_padding=0` + tunable `faceStrength`, and 3-tier step presets (`6-step Fast` / `10-step Refine CFG 1.5` / `16-step Native`); supports `move` / `mix` (pixel mask + Relight LoRA) and `auxCharacter` auxiliary angle reference; automatic T4 (16GB) ONNX OpenPose + AnimateDiff + IP-Adapter fallback.
  - **Long-Video Seam-Free Auto-Splitting** — Built-in scene-cut detection + **low-motion valley cut placement** (avoids cutting mid-spin or mid-pan), **cross-segment `start_ref_image` pixel-locked continuation** (with chained cache invalidation and exact `targetOutFrames` 16fps frame sync), lossless 16fps concatenation, lossless original audio re-muxing, and per-segment disk cache resume across sessions.
  - **`Video Upscale` (`video_upscale`)** — Tiled Real-ESRGAN (`general` + anime-dedicated `realesr-animevideov3` / `RealESRGAN_x4plus_anime_6B`, 2x/4x) + streaming **GPU RIFE 4.9** scene-cut-aware frame interpolation (`24 / 30 / 60 FPS`).
  - **`BGM Gen` (`bgm_gen`)** — Full-track instrumental/vocal BGM generation via **ACE-Step 1.5**.
  - **`SFX Gen` (`sfx_gen`)** — Video-synchronized sound effects via **MMAudio**.
  - **`TTS & Lip-Sync` (`tts_lipsync`)** — **CosyVoice / Kokoro** speech synthesis + **LatentSync** lip synchronization.
  - **`Video Matting` (`video_matting`)** — **YOLOv10m + SAM2 + MatAnyone** pixel-level portrait matting outputting both foreground video and reusable `mask` stream (wires directly into `motion_transfer` `mix` mode).

### Zero-Dependency Built-In Colab MCP & Ordered GPU Priority
- **Bundled Pure Node.js `colab` MCP (`server/colab-mcp-server.mjs`)** — Zero Python/`uv` dependencies. When a workflow hits its first Remote GPU node without an active Worker, execution pauses cleanly at `waiting_worker` (never burning Colab CU during upstream Google Flow steps) and lets Antigravity launch Colab on demand via `open_colab_browser_connection` + zero-polling `run_code_cell_async`.
- **4 GPU-Targeted Worker Notebooks & Ordered Fallback** — Ships `google_flow_worker_g4.ipynb` (**G4 RTX PRO 6000 96GB**), `google_flow_worker_a100.ipynb` (**A100 40GB**), `google_flow_worker.ipynb` (**L4 24GB**), and `google_flow_worker_t4.ipynb` (**T4 16GB**). Reorder your allowed GPUs directly in **Settings → Remote GPU** (`#1, #2, ...`) to control automatic fallback priority.
- **Fast Resume & Dual Tunneling** — Google Drive incremental `EnvCache` restores same-architecture GPU environments in ~45s while keeping heavy HuggingFace weights on local NVMe (preventing FUSE mmap corruption); supports both **Cloudflare Quick Tunnel** (zero-config) and **ngrok v3**.

### Bidirectional Canvas AI Sync & Atomic Workflow Patching
- **`flow_patch_workflow` & Layered DAG Auto-Layout** — Incrementally update node configs, add/remove nodes or edges (with `replaceExisting` and `autoDuplicate` for presets), and automatically arrange nodes with collision-free layered DAG layout (`server/workflow-layout.mjs`).
- **`list_workflow_runs` & Real-Time UI Sync** — Recover historical `runId` checkpoints at any time; external MCP edits sync live to the open Studio canvas via `studio_check_revision`.

---

## Core Features

- **Chat-Driven Generation with Inline Echo** — Generate images, videos, or hybrid Google Flow + Colab GPU workflows in natural language. Completed images echo inline in chat with clickable local links; completed videos focus in the Studio side pane for instant streaming playback.
- **Google Flow-Inspired Gallery Workbench** — Full-bleed rounded media gallery with lightweight video poster thumbnails, hover captions, frosted floating action pill (`Reuse prompt`, `Download`, `Send to Canvas`, `⋮ More`), and Lightbox streaming player with keyboard navigation (`←` / `→`).
- **Adaptive Model Parameter Panel** — Upward-floating pickers for 14 image ratios / 2 video ratios and models, dynamically showing only supported controls (`1K/2K`, `Thinking level`, `Frames` vs `Ingredients`, `360p/720p`, `3–15s` slider, and live credit estimates).
- **Zero-OOM Local Streaming Media Engine** — Localhost-only `127.0.0.1` ephemeral-port HTTP Range media server with a per-session 256-bit token, recorded-path authorization, JPEG video posters, and strict frontend LRU cache.
- **Multi-Project Sync, Queue & Resilient Auth** — Concurrent `4x` project media sync, FIFO job queue with configurable cooldown, one-click retry, **Standalone Login Window** (Desktop) and **Cookie Import** (Headless Linux), Dark/Light themes, `English` / `简体中文` UI, Windows multi-drive browser, and built-in GitHub one-click updater.

---

## Supported Models & Engines

### Google Flow Cloud Models
| Type | Model | Supported Controls |
| :--- | :--- | :--- |
| **Image** | `Nano Banana 3` | 14 aspect ratios, `1K` / `2K`, Thinking level (`Low` / `Medium` / `High`), `x1–x4`, reference images |
| **Image** | `Nano Banana 2.1` | 14 aspect ratios, Thinking level (`Low` / `Medium` / `High`), `x1–x4`, reference images |
| **Image** | `Nano Banana 2 Lite` | 14 aspect ratios, `x1–x4`, reference images |
| **Video** | `Omni 1.2 Flash` | `Frames` (Start/End) or `Ingredients`, `16:9` / `9:16`, `360p` / `720p`, `3–15s` slider, `x1–x4`, `musicPrompt` |
| **Video** | `Veo 3.1 - Lite` | `Frames` (Start/End) or `Ingredients`, `16:9` / `9:16`, `x1–x4`, `musicPrompt` |

### Colab Remote GPU Worker Engines
| Node | Engine / Model | Recommended GPU | T4 (16GB) Support |
| :--- | :--- | :--- | :--- |
| `motion_transfer` | Wan 2.2 Animate-14B (FP8 Scaled / LightX2V) · SteadyDancer-14B | G4 / A100 / L4 (`>= 24GB`) | Auto ONNX OpenPose + AnimateDiff + IP-Adapter fallback |
| `video_upscale` | Real-ESRGAN (General / Anime v3 / Anime 6B) + GPU RIFE 4.9 | T4 / L4 / A100 / G4 | Smooth |
| `bgm_gen` | ACE-Step 1.5 | T4 / L4 / A100 / G4 | Smooth |
| `sfx_gen` | MMAudio | T4 / L4 / A100 / G4 | Smooth |
| `tts_lipsync` | CosyVoice / Kokoro + LatentSync | T4 / L4 / A100 / G4 | Smooth |
| `video_matting` | YOLOv10m + SAM2 + MatAnyone | T4 / L4 / A100 / G4 | Smooth |

---

## Prerequisites

- **Antigravity** (with plugin & MCP App support)
- **Node.js `>= 18`** (with `npm`)
- **Google Chrome** or **Chromium** installed locally (or Playwright Chromium in `~/.cache/ms-playwright`)
- A **Google account** with access to [Google Flow](https://flow.google.com)
- *(Optional, for Remote GPU nodes)* A **Google Colab** account (Google AI Pro / Colab Pro recommended for L4/A100/G4; free T4 also supported)
- *(FFmpeg is bundled automatically via `ffmpeg-static` — no manual FFmpeg installation required)*

---

## Installation & Updating

### macOS / Linux

```bash
git clone https://github.com/LanceHE6/agy-google-flow.git ~/.gemini/config/plugins/google-flow
cd ~/.gemini/config/plugins/google-flow && npm install --omit=dev
```

### Windows (PowerShell)

```powershell
git clone https://github.com/LanceHE6/agy-google-flow.git "$HOME\.gemini\config\plugins\google-flow"
Set-Location "$HOME\.gemini\config\plugins\google-flow"
npm install --omit=dev
```

Reload MCP servers or restart Antigravity, then open **Google Flow Studio** from the sidebar or ask Antigravity to `"Open Google Flow Studio"`.

- **In-App Updating & Auto-Update Alerts**: Studio automatically checks GitHub every 6 hours on launch (toggleable in **Settings → About (Version & Updates)**) and shows an in-app update banner when a newer version is available, with one-click **Update** (`Pull Update`) and **Ignore this version**. Reload MCP servers after updating.
- **Manual Updating**: `cd ~/.gemini/config/plugins/google-flow && git pull --ff-only && npm install --omit=dev`
- User data (`chrome-profile/`, `state.json`, `workflows.json`, `outputs/`, `workflow-remote/`) is stored outside the repository in `~/.gemini/antigravity/plugin_data/google-flow/` and is never overwritten by updates.

---

## Quick Start

### 1. Sign In to Google Flow
- **Standalone Login Window (Recommended for Desktop)**: Click the account pill → **Open Login Window**, sign in to Google Flow, close the window, then click **Verify Session**.
- **Cookie Import (Headless Linux)**: Switch to **Import Cookies**, paste `flow.google.com` cookies (Cookie-Editor JSON, `Cookie:` header, or `cookies.txt`) + optional `accounts.google.com` refresh cookies, click **Import & Verify**, and close the incognito window without signing out.

### 2. Run Remote GPU Workflows (Colab)
- **Automatic (Recommended)**: Build or pick a workflow containing Remote GPU nodes (e.g. `preset_mmd_motion_bgm`) and click **Run** (or ask Antigravity to run it). When it pauses at `waiting_worker`, Antigravity launches the highest-priority GPU notebook from your **Settings → Remote GPU** list via the built-in `colab` MCP, starts only the required capabilities, injects the Worker URL & Bearer Token, resumes automatically, and shuts down Colab upon completion.
- **Manual**: Open one of the notebooks under `colab/` (`google_flow_worker.ipynb` for L4, `_a100`, `_g4`, or `_t4`) in Google Colab, pick a `PROFILE` in Cell 1, run Cells 1–4, and paste the printed **Worker URL** & **Bearer Token** into **Settings → Remote GPU Worker**.

---

## Proxy Configuration

Google Flow loads `www.google.com/recaptcha/enterprise.js` on project pages. Proxy precedence (highest to lowest):

1. Studio **Settings → Proxy Server** (`settings.proxyServer`)
2. `GOOGLE_FLOW_PROXY`
3. `HTTPS_PROXY` / `https_proxy`
4. `HTTP_PROXY` / `http_proxy`
5. `ALL_PROXY` / `all_proxy`

---

## Safety & Anti-Overspend Boundaries

- **Strict Anti-Bypass Policy (`AUTH_REQUIRED` / `CAPTCHA_OR_CHALLENGE`)**: Never bypasses login walls, 2FA, interactive CAPTCHAs, or `PUBLIC_ERROR_UNUSUAL_ACTIVITY`. Execution pauses immediately while preserving upstream caches.
- **Credit & Compute Unit (CU) Circuit Breakers**:
  - **Flow Credits**: Enforces `maxCreditsPerRun` (`CREDIT_CAP_EXCEEDED`) and `minCreditsReserve` (`CREDIT_RESERVE_REACHED`), and never clicks billing/upgrade buttons (`INSUFFICIENT_CREDITS`).
  - **Colab CU & GPU Allowlist**: Enforces your ordered `allowedGpus` whitelist (`GPU_MODEL_BLOCKED`) and monthly CU ledger cap (`CU_CAP_EXCEEDED`), dual watchdog timers (`IDLE_TIMEOUT_MINUTES=15`, `MAX_SESSION_MINUTES=180` with active-job grace), automatic post-run `unassign()` (`releaseAfterRun`), 95 MiB non-loopback payload preflight, and **zero automatic retries** on remote GPU OOM/failures.
- **Secret Hygiene**: Bearer tokens and cookies are never echoed in UI state, exported workflows, or logs. No telemetry or hidden uploads exist.
- **Disclaimer**: Unofficial community plugin for Antigravity; not affiliated with or endorsed by Google.

---

## Project Structure & Development

```text
agy-google-flow/
├── plugin.json                     # Antigravity plugin manifest (v1.2.0)
├── mcp_config.json                 # Dual stdio MCP servers (studio + pure-Node colab)
├── assets/                         # Icon & Studio showcase screenshots
├── colab/
│   ├── google_flow_worker.ipynb    # Base L4 (24GB) Remote GPU Worker Notebook
│   ├── google_flow_worker_g4.ipynb # G4 (RTX PRO 6000 96GB) GPU-targeted variant
│   ├── google_flow_worker_a100.ipynb # A100 (40GB) GPU-targeted variant
│   └── google_flow_worker_t4.ipynb # T4 (16GB) GPU-targeted variant
├── rules/AGENTS.md                 # Workspace rules & safety boundaries
├── skills/google-flow/SKILL.md     # Agent operational guide
├── scripts/
│   ├── sync-colab-variants.mjs     # Keeps all 4 GPU notebooks byte-identical on cells
│   └── live-e2e-remote-worker.mjs  # Live end-to-end Remote GPU Worker harness
├── server/
│   ├── index.mjs                   # Studio MCP server (44 tools + ui://google-flow/studio.html)
│   ├── colab-mcp-server.mjs        # Built-in zero-dependency Colab MCP server
│   ├── remote-worker.mjs           # Streaming upload/Range download, SSRF & secret redaction
│   ├── store.mjs                   # State persistence, CU ledger, GPU lock & media store
│   ├── media-server.mjs            # Localhost 127.0.0.1 HTTP Range streaming & video posters
│   ├── browser.mjs                 # Playwright Chromium manager, auth, sync & remote delete
│   ├── flow-driver.mjs             # Composer automation (image/video/frames/ingredients/music)
│   ├── job-runner.mjs              # Serial FIFO job runner with configurable cooldown
│   ├── workflow-schemas.mjs        # Zod schemas for 17 nodes, 5 port types & DAG validation
│   ├── workflow-presets.mjs        # 5 built-in creative workflow presets
│   ├── workflow-layout.mjs         # Collision-free layered DAG auto-layout engine
│   ├── workflow-store.mjs          # Workflow & run persistence, atomic patching & export/import
│   ├── workflow-runner.mjs         # DAG engine, cross-run cache, segmented MT & waiting_worker
│   ├── frame-extractor.mjs         # Single-frame & batch keyframe extraction (ffmpeg-static)
│   ├── video-concat.mjs            # Scene cuts, low-motion valleys, slicing, trimming & BGM mux
│   └── updater.mjs                 # GitHub release/branch update checker & fast-forward puller
├── ui/
│   ├── src/                        # React 19 + TypeScript + Tailwind v4 + React Flow UI
│   ├── build.mjs                   # Single-file MCP App bundler
│   └── dist/studio.html            # Pre-built single-file Studio UI bundle
└── tests/                          # 17 test suites (153 test cases: 133 backend/unit + 20 Playwright UI)
```

```bash
# Typecheck & rebuild single-file UI bundle (ui/dist/studio.html)
npx tsc --noEmit && npm run build:ui

# Sync Colab GPU notebook variants after editing colab/google_flow_worker.ipynb
node scripts/sync-colab-variants.mjs

# Validate plugin manifest
agy plugin validate --strict .

# Run test suite (17 suites, 153 test cases)
npm test
```
