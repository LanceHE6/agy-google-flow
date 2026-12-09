<div align="center">
  <img src="./assets/logo.svg" alt="Google Flow Studio" width="84" height="84" />
  <h1>Google Flow Studio for Antigravity</h1>
  <p>
    Drive <a href="https://flow.google.com">Google Flow</a> directly inside Antigravity — with a native MCP App workbench, real-time credits &amp; project sync, Nano Banana image generation, Omni/Veo video generation, and inline chat previews.
  </p>
  <p>
    <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-1.0.6-18181b?style=flat-square" alt="Version 1.0.6" />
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
      <img src="./assets/screenshots/studio-dark-gallery.png" alt="Dark Theme Flow-Style Gallery & Context Menu" />
      <p align="center"><sub><strong>Flow-Style Gallery (Dark)</strong> — Full-bleed tiles, hover caption, frosted quick-actions &amp; context menu</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-params-popover.png" alt="Upward-Floating Generation Parameters & 14 Aspect Ratios" />
      <p align="center"><sub><strong>Adaptive Parameter Studio</strong> — Upward-floating 14-ratio grid, resolution, thinking level &amp; credit estimator</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./assets/screenshots/studio-light-theme.png" alt="Light Theme, Live Sync Progress & Failed Task Retry" />
      <p align="center"><sub><strong>Light Theme &amp; Live Sync</strong> — Concurrent project media sync progress bar &amp; one-click failed job retry</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-settings.png" alt="Settings Modal with Language Switcher & GitHub Updater" />
      <p align="center"><sub><strong>Settings &amp; Updater</strong> — English / 简体中文 switcher, save directory picker, proxy &amp; GitHub one-click updates</sub></p>
    </td>
  </tr>
</table>

---

## Features

- **Chat-Driven Generation with Inline Echo** — Ask Antigravity in natural language to generate images or videos. Completed images are echoed directly inline in the chat thread with clickable local file links; completed videos automatically focus in the Studio side pane for instant playback.
- **Google Flow-Inspired Workbench UI** — Full-bleed rounded media gallery with hover captions, frosted floating action pill (`Reuse prompt`, `Download`, `⋮ More`), Lightbox inspector with keyboard navigation (`←` / `→`), and auto-loaded `<video controls>` playback without obstructed buttons.
- **Adaptive Model Parameter Panel** — Upward-floating standalone pickers for aspect ratios (14 image ratios / 2 video ratios) and models, dynamically showing only supported controls (`1K/2K`, `Thinking level`, `Frames` vs `Ingredients`, `360p/720p`, `3–15s` slider, and live credit estimates).
- **Multi-Project & Media Sync** — Switch or create real Google Flow projects with automatic title sync, pull remote project images/videos concurrently (`4x` workers) with a live progress bar, batch download, and delete local files with optional remote Google Flow deletion (including SHA-256 fallback matching for historical synced videos).
- **Resilient Queue & One-Click Retry** — Serial FIFO Playwright execution with real-time progress polling, cancellation, deletion loading overlays, and one-click `Retry` on failed or cancelled jobs.
- **Desktop & Headless Linux Authentication** — Built-in **Standalone Login Window** (recommended for Windows/macOS/desktop Linux) and **Cookie Import** (JSON, HTTP `Cookie:` header, or Netscape `cookies.txt`, plus `accounts.google.com` refresh cookies for headless Linux servers).
- **Cross-Platform Quality of Life** — Automatic Dark / Light theme sync with manual toggle, `English` / `简体中文` UI language switcher, Windows multi-drive directory browser (`All Drives` → `C:\`, `D:\`, `E:\`), and built-in GitHub version checker & one-click updater.

---

## Supported Models

| Type | Model | Supported Controls |
| :--- | :--- | :--- |
| **Image** | `Nano Banana 3` | 14 aspect ratios, `1K` / `2K`, Thinking level (`Low` / `Medium` / `High`), `x1–x4`, reference images |
| **Image** | `Nano Banana 2.1` | 14 aspect ratios, Thinking level (`Low` / `Medium` / `High`), `x1–x4`, reference images |
| **Image** | `Nano Banana 2 Lite` | 14 aspect ratios, `x1–x4`, reference images |
| **Video** | `Omni 1.2 Flash` | `Frames` (Start/End) or `Ingredients`, `16:9` / `9:16`, `360p` / `720p`, `3–15s` slider, `x1–x4` |
| **Video** | `Veo 3.1 - Lite` | `Frames` (Start/End) or `Ingredients`, `16:9` / `9:16`, `x1–x4` |

---

## Prerequisites

- **Antigravity** (with plugin & MCP App support)
- **Node.js `>= 18`** (with `npm`)
- **Google Chrome** or **Chromium** installed locally (or Playwright Chromium in `~/.cache/ms-playwright`)
- A **Google account** with access to [Google Flow](https://flow.google.com)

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
- Your login profile, settings, job history, and saved outputs live outside the repository in `~/.gemini/antigravity/plugin_data/google-flow/` and are **never overwritten** by updates.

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

### 2. Generate in the Studio Workbench

1. Click the **Settings pill** in the bottom composer bar to pick **Image** or **Video**, aspect ratio, model, resolution, thinking level / duration, and output count (`x1–x4`).
2. *(Optional)* Click **`+`** to attach reference images or Start/End frames.
3. Enter your prompt and press **`Ctrl+Enter`** (or click the send button) to enqueue the task.

### 3. Generate Directly in Antigravity Chat

You can also describe what you want directly in chat — for example:
- *"Generate a 16:9 2K image of a ceramic coffee cup in morning sunlight using Google Flow"*
- *"Generate an 8-second 720p video with Omni 1.2 Flash of ocean waves at golden hour"*

Antigravity calls the `google-flow_studio` MCP tools directly, displays generated images inline in chat with local file links, and focuses finished videos in the Studio side pane.

### 4. Projects, Sync & Deletion

- Use the **Project** panel in the bottom-left sidebar to switch projects, create new projects on Google Flow, or click **Sync project media** to pull remote outputs with live progress tracking.
- Hover over any gallery tile to **Reuse prompt**, **Download** to any local folder (or drive on Windows), open **Details**, **Add to prompt**, or **Delete** (optionally removing the asset from the Google Flow web project as well).

---

## Proxy Configuration

Google Flow loads `www.google.com/recaptcha/enterprise.js` on project pages. If your network requires a proxy to reach Google services, configure **Proxy Server** in **Settings** (e.g. `http://127.0.0.1:7890`) or set an environment variable. Precedence order:

1. Studio **Settings → Proxy Server** (`settings.proxyServer`)
2. `GOOGLE_FLOW_PROXY`
3. `HTTPS_PROXY` / `https_proxy`
4. `HTTP_PROXY` / `http_proxy`
5. `ALL_PROXY` / `all_proxy`

```bash
export GOOGLE_FLOW_PROXY="http://127.0.0.1:7890"
```

---

## Important Notes & Safety Boundaries

- **Strict Anti-Bypass Policy (`AUTH_REQUIRED` / `CAPTCHA_OR_CHALLENGE`)**: This plugin **never** bypasses login walls, 2FA, interactive CAPTCHAs, or Google Flow's `PUBLIC_ERROR_UNUSUAL_ACTIVITY` risk check. When triggered, generation pauses immediately.
- **Video Generation Risk Checks**: Google Flow enforces stricter server-side reCAPTCHA Enterprise scoring on credit-consuming video models (`Omni` / `Veo`) than on image models. If video generation returns `PUBLIC_ERROR_UNUSUAL_ACTIVITY`:
  1. Use **Account & Session → Open Login Window** to open a visible Chrome window with the same profile, visit your project and complete manual verification/interaction, close the window, and click **Verify Session**.
  2. Avoid heavily shared datacenter proxy exit IPs; switch to a cleaner residential/low-risk proxy if needed.
  3. Alternatively, submit high-risk video generations manually in your local browser and click **Sync project media** in Studio to bring them into your local gallery.
- **Privacy & Credential Hygiene**: Imported cookies are cleared from the UI immediately after submission and stored solely inside your local Chrome profile (`~/.gemini/antigravity/plugin_data/google-flow/chrome-profile/`). Error logs automatically redact tokens and cookies. No telemetry or third-party uploads exist; network traffic only goes to your configured Google Flow URL (and GitHub when you explicitly click **Check Updates**).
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
│   ├── index.mjs                # MCP server (24 tools + ui://google-flow/studio.html)
│   ├── store.mjs                # State persistence, model catalog & local media store
│   ├── browser.mjs              # Playwright Chromium manager, auth, sync & remote delete
│   ├── flow-driver.mjs          # Classic Composer automation (image/video/frames/ingredients)
│   ├── job-runner.mjs           # Serial FIFO job runner
│   └── updater.mjs              # GitHub release/branch update checker & fast-forward puller
├── ui/
│   ├── src/                     # React + TypeScript + Tailwind v4 Studio UI
│   ├── build.mjs                # Single-file MCP App bundler
│   └── dist/studio.html         # Pre-built single-file Studio UI bundle
└── tests/                       # Unit, MCP protocol & Playwright UI acceptance tests
```

```bash
# Typecheck & rebuild single-file UI bundle (ui/dist/studio.html)
npx tsc --noEmit && npm run build:ui

# Validate plugin manifest
agy plugin validate --strict .

# Run full test suite (store, browser protocol, MCP server, updater & Playwright UI)
npm test
```
