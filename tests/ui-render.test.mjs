import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const STUDIO_HTML_PATH = path.join(PLUGIN_ROOT, "ui", "dist", "studio.html");

// Tiny valid 1x1 PNG & minimal dummy MP4 base64 for CSP-safe preview testing
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;
const TINY_VIDEO_DATA_URL =
  "data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDE=";

function findChromiumExecutable() {
  const envPath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    process.env.CHROMIUM_EXECUTABLE_PATH ||
    process.env.CHROME_PATH ||
    process.env.GOOGLE_FLOW_CHROME_PATH;
  if (envPath && fs.existsSync(envPath)) return envPath;

  const cacheRoots = [
    path.join(os.homedir(), ".cache", "ms-playwright"),
    ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, "ms-playwright")] : []),
    path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
  ];
  for (const cacheRoot of cacheRoots) {
    if (!fs.existsSync(cacheRoot)) continue;
    const dirs = fs
      .readdirSync(cacheRoot)
      .filter((d) => d.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const dir of dirs) {
      const candidates = [
        path.join(cacheRoot, dir, "chrome-linux64", "chrome"),
        path.join(cacheRoot, dir, "chrome-linux", "chrome"),
        path.join(cacheRoot, dir, "chrome-win", "chrome.exe"),
        path.join(cacheRoot, dir, "chrome-win64", "chrome.exe"),
        path.join(cacheRoot, dir, "chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"),
        path.join(cacheRoot, dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }

  if (process.platform === "win32") {
    const winCandidates = [
      path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
      path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe") : "",
      path.join(process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
      path.join(process.env.PROGRAMFILES || "C:\\Program Files", "Microsoft", "Edge", "Application", "msedge.exe"),
    ].filter(Boolean);
    for (const candidate of winCandidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  throw new Error("Chromium executable not found in ms-playwright cache, system Chrome/Edge, or env");
}

function buildHostHarnessHtml(studioHtml) {
  const encodedHtml = JSON.stringify(studioHtml).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Mock MCP Host</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    iframe { border: 0; width: 100%; height: 100%; display: block; }
  </style>
</head>
<body>
  <iframe id="studio-frame" sandbox="allow-scripts allow-same-origin"></iframe>
  <script>
    window.__mcpCalls = [];
    window.__hostConfig = {
      capabilities: {
        message: {},
        openLinks: {},
        serverTools: {},
      },
      context: {
        theme: "light",
        styles: { variables: {} },
      },
    };

    window.__setMockConfig = function(cfg) {
      if (cfg.capabilities !== undefined) window.__hostConfig.capabilities = cfg.capabilities;
      if (cfg.context !== undefined) window.__hostConfig.context = cfg.context;
    };

    window.__pushToolResult = function(structuredContent) {
      const frame = document.getElementById("studio-frame");
      frame.contentWindow.postMessage({
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params: {
          content: [{ type: "text", text: "ok" }],
          structuredContent,
        },
      }, "*");
    };

    window.__pushHostContext = function(ctx) {
      const frame = document.getElementById("studio-frame");
      frame.contentWindow.postMessage({
        jsonrpc: "2.0",
        method: "ui/notifications/host-context-changed",
        params: ctx,
      }, "*");
    };

    window.__mountStudio = function() {
      const frame = document.getElementById("studio-frame");
      frame.srcdoc = ${encodedHtml};
    };

    window.addEventListener("message", async (event) => {
      const msg = event.data;
      if (!msg || msg.jsonrpc !== "2.0") return;
      const frame = document.getElementById("studio-frame");
      if (!frame || event.source !== frame.contentWindow) return;

      if (msg.id === undefined) {
        window.__mcpCalls.push({ method: msg.method, params: msg.params });
        return;
      }

      if (msg.method === "ui/initialize") {
        frame.contentWindow.postMessage({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: "2026-01-26",
            hostInfo: { name: "mock-antigravity-host", version: "1.0.0" },
            hostCapabilities: window.__hostConfig.capabilities,
            hostContext: window.__hostConfig.context,
          },
        }, "*");
        return;
      }

      window.__mcpCalls.push({ method: msg.method, params: msg.params });

      try {
        let result = {};
        if (msg.method === "tools/call") {
          const toolName = msg.params?.name;
          const args = msg.params?.arguments || {};
          if (typeof window.__handleToolCall === "function") {
            result = await window.__handleToolCall(toolName, args);
          } else {
            result = { content: [{ type: "text", text: "ok" }], structuredContent: {} };
          }
        } else if (msg.method === "ui/message") {
          result = { isError: false };
        } else if (msg.method === "ui/open-link") {
          result = { isError: false };
        } else if (msg.method === "com.google.antigravity/toggle-aux-pane") {
          result = { isError: false };
        }
        frame.contentWindow.postMessage({
          jsonrpc: "2.0",
          id: msg.id,
          result,
        }, "*");
      } catch (err) {
        frame.contentWindow.postMessage({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32000, message: String(err?.message || err) },
        }, "*");
      }
    });
  </script>
</body>
</html>`;
}

async function startHarnessServer(studioHtml) {
  const harnessHtml = buildHostHarnessHtml(studioHtml);
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(harnessHtml);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return {
    url: `http://127.0.0.1:${addr.port}/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function inspectFrameInvariants(frame) {
  return frame.evaluate(() => {
    const docEl = document.documentElement;
    const overflowX = docEl.scrollWidth > docEl.clientWidth;
    const bodyText = document.body?.innerText || "";
    const fullHtml = document.documentElement?.outerHTML || "";

    const badStepMatches = [
      { label: "第一步", re: /第一步/ },
      { label: "第二步", re: /第二步/ },
      { label: "第三步", re: /第三步/ },
      { label: "Step 1/2/3", re: /(?<![A-Za-z0-9-])Step [123](?!(?:\.\d|\d))/ },
    ]
      .filter(({ re }) => re.test(bodyText) || re.test(fullHtml))
      .map(({ label }) => label);

    const fileBindings = [];
    document.querySelectorAll("[src], [href]").forEach((el) => {
      const src = el.getAttribute("src");
      const href = el.getAttribute("href");
      if (src && src.startsWith("file://")) fileBindings.push(`src=${src}`);
      if (href && href.startsWith("file://")) fileBindings.push(`href=${href}`);
    });

    const isVisible = (el) => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const rectsOverlap = (a, b) => {
      const eps = 1.5;
      return !(
        a.right <= b.left + eps ||
        b.right <= a.left + eps ||
        a.bottom <= b.top + eps ||
        b.bottom <= a.top + eps
      );
    };

    // Check interactive button groups for unintended overlaps
    const overlapGroups = [
      ".studio-topbar button",
      ".narrow-filter-bar button",
      ".composer-top-row button",
      ".composer-bar button",
      ".composer-footer button",
      ".media-actions button",
      ".job-card-actions button",
      ".lightbox-footer button",
    ];
    const overlaps = [];
    for (const selector of overlapGroups) {
      const els = [...document.querySelectorAll(selector)].filter(isVisible);
      for (let i = 0; i < els.length; i++) {
        const ra = els[i].getBoundingClientRect();
        for (let j = i + 1; j < els.length; j++) {
          const rb = els[j].getBoundingClientRect();
          if (rectsOverlap(ra, rb)) {
            overlaps.push(`${selector}: "${els[i].innerText.trim()}" overlaps "${els[j].innerText.trim()}"`);
          }
        }
      }
    }

    // Check open popover bounds (no horizontal/vertical clipping outside viewport)
    let popoverOutOfBounds = null;
    const popoverEl = document.getElementById("composer-popover");
    if (popoverEl && isVisible(popoverEl)) {
      const r = popoverEl.getBoundingClientRect();
      if (r.left < -1 || r.right > window.innerWidth + 1 || r.top < -1 || r.bottom > window.innerHeight + 1) {
        popoverOutOfBounds = {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          vw: window.innerWidth,
          vh: window.innerHeight,
        };
      }
    }

    return {
      overflowX,
      scrollWidth: docEl.scrollWidth,
      clientWidth: docEl.clientWidth,
      badStepMatches,
      fileBindings,
      overlaps,
      popoverOutOfBounds,
      bodyText,
    };
  });
}

function defaultModelsResponse() {
  return {
    content: [{ type: "text", text: "ok" }],
    structuredContent: {
      image: ["Nano Banana 3", "Nano Banana 2.1", "Nano Banana 2 Lite"],
      video: [
        "Omni 1.2 Flash",
        "Veo 3.1 - Lite",
      ],
    },
  };
}

test("Google Flow Studio UI acceptance suite (static CSP, multi-viewport, themes, and core flows)", async (t) => {
  assert.ok(fs.existsSync(STUDIO_HTML_PATH), "ui/dist/studio.html must exist");
  const studioHtml = fs.readFileSync(STUDIO_HTML_PATH, "utf8");

  // 1. Static bundle & CSP invariants
  await t.test("Static bundle & CSP invariants on ui/dist/studio.html", () => {
    assert.match(studioHtml, /^<!doctype html>/i, "must start with <!doctype html>");
    assert.ok(studioHtml.includes("<style>") && studioHtml.includes("</style>"), "must contain inline <style>");
    assert.ok(studioHtml.includes("<script>") && studioHtml.includes("</script>"), "must contain inline <script>");

    // No external script/link/media/file:// attribute references
    assert.ok(!/<script[^>]+src=/i.test(studioHtml), "must not contain external <script src=...>");
    assert.ok(!/<link[^>]+rel=["']?stylesheet/i.test(studioHtml), "must not contain external stylesheet <link>");
    assert.ok(!/<link[^>]+href=["']?https?:/i.test(studioHtml), "must not contain external <link href=...>");
    assert.ok(!/(?:src|href)\s*=\s*["']?file:\/\//i.test(studioHtml), "built HTML must not contain file:// src/href attributes");
    assert.ok(!studioHtml.includes("192.168."), "studio.html must not contain hardcoded LAN IP");

    for (const { label, re } of [
      { label: "第一步", re: /第一步/ },
      { label: "第二步", re: /第二步/ },
      { label: "第三步", re: /第三步/ },
      { label: "Step 1/2/3", re: /(?<![A-Za-z0-9-])Step [123](?!(?:\.\d|\d))/ },
    ]) {
      assert.ok(!re.test(studioHtml), `studio.html must not contain '${label}'`);
    }
  });

  const executablePath = findChromiumExecutable();
  const server = await startHarnessServer(studioHtml);
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });

  t.after(async () => {
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
  });

  // 2. Wide global viewports (1280x800 & 1440x900)
  await t.test("1280x800 & 1440x900 wide global: persistent sidebar, filtering, >12 thumbnails, focusJobId", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await page.goto(server.url);

    // 14 image outputs across 2 jobs + 1 video job to verify >12 thumbnail loading & filtering
    const batchOutputs = Array.from({ length: 14 }, (_, idx) => ({
      path: `/tmp/flow-outputs/img_${idx + 1}.png`,
      filename: `img_${idx + 1}.png`,
      mimeType: "image/png",
      exists: true,
    }));

    const previewRequestedPaths = new Set();

    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
            account: { email: "hycerlance@gmail.com", credits: 1050, recaptchaReady: true },
            settings: {
              flowUrl: "https://flow.google.com",
              proxyServer: "http://127.0.0.1:7890",
              defaultMode: "image",
              defaultImageModel: "Nano Banana 2.1",
              defaultVideoModel: "Veo 3.1 - Lite",
              defaultAspectRatio: "16:9",
              defaultCount: 1,
              maxCreditsPerJob: 100,
              outputDir: "/tmp/flow-outputs",
            },
            jobs: [
              {
                id: "job_img_batch",
                mode: "image",
                prompt: "极简玻璃建筑摄影，清晨日光",
                model: "Nano Banana 2.1",
                aspectRatio: "16:9",
                count: 4,
                status: "completed",
                creditsCost: 0,
                outputs: batchOutputs,
                createdAt: "2026-12-07T12:00:00.000Z",
              },
              {
                id: "job_vid_1",
                mode: "video",
                prompt: "霓虹雨夜城市航拍，镜头缓缓推进",
                model: "Veo 3.1 - Lite",
                aspectRatio: "16:9",
                duration: 8,
                resolution: "720p",
                count: 1,
                status: "completed",
                creditsCost: 20,
                outputs: [
                  {
                    path: "/tmp/flow-outputs/flow_vid_1.mp4",
                    filename: "flow_vid_1.mp4",
                    mimeType: "video/mp4",
                    exists: true,
                  },
                ],
                createdAt: "2026-12-07T12:05:00.000Z",
              },
            ],
            outputDir: "/tmp/flow-outputs",
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "get_media_preview") {
        previewRequestedPaths.add(args.path);
        const isMp4 = args.path.endsWith(".mp4");
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            path: args.path,
            mimeType: isMp4 ? "video/mp4" : "image/png",
            previewable: isMp4 ? Boolean(args.includeVideoDataUrl) : true,
            dataUrl: isMp4
              ? (args.includeVideoDataUrl ? TINY_VIDEO_DATA_URL : null)
              : TINY_PNG_DATA_URL,
            posterDataUrl: isMp4 ? TINY_PNG_DATA_URL : null,
          },
        };
      }
      if (name === "flow_get_account_status") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            state: {
              auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
              account: { email: "hycerlance@gmail.com", credits: 1080, recaptchaReady: true },
            },
          },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");
    await frame.locator("#studio-sidebar").waitFor({ state: "visible" });
    await frame.locator(".composer-dock").waitFor({ state: "visible" });
    await frame.locator("#credits-pill").getByText("1,050 积分").waitFor({ state: "visible" });

    // Wait for thumbnail #14 (beyond 12 items!) AND lightweight video poster thumbnail (no eager <video> element in gallery cards)
    await frame.locator("img[alt='img_14.png']").waitFor({ state: "visible", timeout: 8000 });
    await frame.locator("img.media-video-poster-img").waitFor({ state: "visible", timeout: 8000 });
    assert.equal(
      await frame.locator("video.media-video-player").count(),
      0,
      "Gallery cards must render lightweight poster images instead of eager <video> players to prevent OOM"
    );
    assert.equal(
      previewRequestedPaths.size,
      15,
      "All 14 image thumbnails plus 1 lightweight video poster must load"
    );

    // Verify wide sidebar is visible and not collapsed
    const sidebarBox = await frame.locator("#studio-sidebar").boundingBox();
    assert.ok(sidebarBox && sidebarBox.width >= 180, "Wide sidebar must be docked and expanded");

    // Toggle sidebar collapse & expand in wide mode
    await frame.locator("#btn-toggle-sidebar").click();
    assert.ok(
      await frame.locator("#studio-sidebar").evaluate((el) => el.classList.contains("collapsed-wide")),
      "Clicking toggle must collapse wide sidebar"
    );
    await frame.locator("#btn-toggle-sidebar").click();
    assert.ok(
      !(await frame.locator("#studio-sidebar").evaluate((el) => el.classList.contains("collapsed-wide"))),
      "Clicking toggle again must expand wide sidebar"
    );

    // Topbar credits refresh
    await frame.locator("#btn-refresh-credits").click();
    await frame.locator("#credits-pill").getByText("1,080 积分").waitFor({ state: "visible" });

    // Sidebar filtering: all (15) -> image (14) -> video (1) -> queue (2 jobs)
    assert.equal(await frame.locator(".gallery-card").count(), 15);
    await frame.locator("#sidebar-filter-image").click();
    assert.equal(await frame.locator(".gallery-card").count(), 14);
    assert.equal(await frame.locator("[data-media-path='/tmp/flow-outputs/flow_vid_1.mp4']").count(), 0);

    await frame.locator("#sidebar-filter-video").click();
    assert.equal(await frame.locator(".gallery-card").count(), 1);
    assert.equal(await frame.locator("[data-media-path='/tmp/flow-outputs/flow_vid_1.mp4']").count(), 1);

    await frame.locator("#sidebar-filter-queue").click();
    assert.equal(await frame.locator("#gallery-section .job-card").count(), 2);

    // focusJobId push via open_studio tool-result resets activeFilter ("queue" -> "all") and highlights job
    await page.evaluate(() => {
      window.__pushToolResult({
        ok: true,
        focusJobId: "job_img_batch",
        jobs: [
          {
            id: "job_img_batch",
            mode: "image",
            prompt: "极简玻璃建筑摄影，清晨日光",
            model: "Nano Banana 2.1",
            aspectRatio: "16:9",
            count: 4,
            status: "completed",
            outputs: [
              {
                path: "/tmp/flow-outputs/img_1.png",
                filename: "img_1.png",
                mimeType: "image/png",
                exists: true,
              },
            ],
            createdAt: "2026-12-07T12:00:00.000Z",
          },
        ],
      });
    });
    await frame.locator(".gallery-card.highlight[data-job-id='job_img_batch']").waitFor({ state: "visible" });

    const frameHandle = await page.$("#studio-frame");
    const contentFrame = await frameHandle.contentFrame();
    const inv1280 = await inspectFrameInvariants(contentFrame);
    assert.equal(inv1280.overflowX, false, `1280x800 overflow: ${inv1280.scrollWidth} > ${inv1280.clientWidth}`);
    assert.deepEqual(inv1280.overlaps, []);
    assert.deepEqual(inv1280.badStepMatches, []);
    assert.deepEqual(inv1280.fileBindings, []);

    // Also verify 1440x900 wide viewport
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(100);
    const inv1440 = await inspectFrameInvariants(contentFrame);
    assert.equal(inv1440.overflowX, false, `1440x900 overflow: ${inv1440.scrollWidth} > ${inv1440.clientWidth}`);
    assert.deepEqual(inv1440.overlaps, []);
    assert.deepEqual(errors, []);
    await context.close();
  });

  // 3. Narrow aux_pane viewports (380x820 & 360x780): sidebar drawer, chip filter, all popovers, auth & settings drawers
  await t.test("380x820 & 360x780 narrow aux_pane: collapsed sidebar, popovers without clipping, auth & settings", async () => {
    for (const vp of [{ width: 380, height: 820 }, { width: 360, height: 780 }]) {
      const context = await browser.newContext({ viewport: vp });
      const page = await context.newPage();
      const errors = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
      });
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

      await page.goto(server.url);
      await page.exposeFunction("__handleToolCall", async (name, args) => {
        if (name === "get_state") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              auth: {
                status: "needs_attention",
                accountHint: "",
                notes: "检测到人机验证，请重新导入 Cookie。",
              },
              account: { email: "", credits: null, recaptchaReady: false, lastError: "reCAPTCHA 加载失败" },
              settings: {
                flowUrl: "https://flow.google.com",
                proxyServer: "",
                defaultMode: "image",
                defaultImageModel: "Nano Banana 2.1",
                defaultVideoModel: "Veo 3.1 - Lite",
                defaultAspectRatio: "16:9",
                defaultCount: 1,
                maxCreditsPerJob: 100,
                outputDir: "/tmp/flow-outputs",
              },
              jobs: [
                {
                  id: "job_n_img",
                  mode: "image",
                  prompt: "窄屏测试图片",
                  model: "Nano Banana 2.1",
                  aspectRatio: "16:9",
                  count: 1,
                  status: "completed",
                  outputs: [{ path: "/tmp/flow-outputs/n_1.png", filename: "n_1.png", mimeType: "image/png", exists: true }],
                  createdAt: "2026-12-07T12:00:00.000Z",
                },
                {
                  id: "job_n_vid",
                  mode: "video",
                  prompt: "窄屏测试视频",
                  model: "Veo 3.1 - Lite",
                  aspectRatio: "16:9",
                  duration: 8,
                  resolution: "720p",
                  count: 1,
                  status: "completed",
                  outputs: [{ path: "/tmp/flow-outputs/n_1.mp4", filename: "n_1.mp4", mimeType: "video/mp4", exists: true }],
                  createdAt: "2026-12-07T12:05:00.000Z",
                },
              ],
              outputDir: "/tmp/flow-outputs",
            },
          };
        }
        if (name === "flow_list_models") return defaultModelsResponse();
        if (name === "get_media_preview") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: { path: args.path, mimeType: "image/png", previewable: true, dataUrl: TINY_PNG_DATA_URL },
          };
        }
        if (name === "browser_import_cookies") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              ok: true,
              importedCount: 12,
              auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
              state: {
                auth: { status: "logged_in", accountHint: "hycerlance@gmail.com", notes: "" },
                account: { email: "hycerlance@gmail.com", credits: 1050, recaptchaReady: true, lastError: "" },
              },
            },
          };
        }
        if (name === "browser_check_auth") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              ok: true,
              auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
              state: {
                auth: { status: "logged_in", accountHint: "hycerlance@gmail.com", notes: "" },
                account: { email: "hycerlance@gmail.com", credits: 1050, recaptchaReady: true, lastError: "" },
              },
            },
          };
        }
        if (name === "browser_clear_auth") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              ok: true,
              state: {
                auth: { status: "logged_out", accountHint: "" },
                account: { email: "", credits: null, recaptchaReady: null },
              },
            },
          };
        }
        if (name === "update_settings") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: { ok: true, settings: args },
          };
        }
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      });

      await page.evaluate(() => window.__mountStudio());
      const frame = page.frameLocator("#studio-frame");
      const frameHandle = await page.$("#studio-frame");
      const contentFrame = await frameHandle.contentFrame();

      // Auth drawer opens automatically as a modal when needs_attention, defaulting to Standalone Login tab first
      await frame.locator("#auth-drawer").waitFor({ state: "visible" });
      assert.equal(await frame.locator("#auth-tab-window").getAttribute("aria-selected"), "true", "Standalone Login tab must be active by default");
      assert.equal(await frame.locator(".alert-banner").count(), 1);

      // Switch to Cookie Import tab, import cookies (clears input & closes auth modal), then dismiss alert banner
      await frame.locator("#auth-tab-cookie").click();
      await frame.locator("#cookie-input").fill('[{"name":"SID","value":"secret_val","domain":".google.com"}]');
      await frame.locator("#btn-import-cookies").click();
      await frame.locator("#credits-pill").getByText("1,050 积分").waitFor({ state: "visible" });
      await frame.locator("#auth-drawer").waitFor({ state: "detached" });

      // Dismiss alert banner once modal is closed
      await frame.locator("#btn-dismiss-alert").click();
      await frame.locator(".alert-banner").waitFor({ state: "detached" });

      // Re-open auth drawer -> check auth -> clear auth -> switch to cookie tab & re-import
      await frame.locator("#btn-toggle-auth-drawer").click();
      await frame.locator("#auth-drawer").waitFor({ state: "visible" });
      await frame.locator("#btn-check-auth").click();
      await frame.locator("#btn-clear-auth").click();
      await frame.locator("#credits-pill").getByText("-- 积分").waitFor({ state: "visible" });
      await frame.locator("#auth-tab-cookie").click();
      await frame.locator("#cookie-input").fill("SID=abc; HSID=xyz");
      await frame.locator("#btn-import-cookies").click();
      await frame.locator("#credits-pill").getByText("1,050 积分").waitFor({ state: "visible" });

      // Settings drawer in narrow viewport: open via sidebar button & close, then reopen & save
      await frame.locator("#btn-toggle-sidebar").click();
      await frame.locator("#btn-sidebar-settings").click();
      await frame.locator("#settings-drawer").waitFor({ state: "visible" });
      await frame.locator("#btn-close-settings-drawer").click();
      await frame.locator("#settings-drawer").waitFor({ state: "detached" });

      await frame.locator("#btn-toggle-sidebar").click();
      await frame.locator("#btn-sidebar-settings").click();
      await frame.locator("#settings-drawer").waitFor({ state: "visible" });
      await frame.locator("#cfg-proxy").fill("http://127.0.0.1:7890");
      assert.equal(await frame.locator("#cfg-max-credits").count(), 0, "maxCredits setting should be removed");
      await frame.locator("#btn-save-settings").click();
      await frame.locator(".alert-banner").getByText("设置已保存。").waitFor({ state: "visible" });
      await frame.locator("#settings-drawer").waitFor({ state: "detached" });

      // Narrow sidebar starts collapsed; chip bar is visible
      assert.ok(
        !(await frame.locator("#studio-sidebar").evaluate((el) => el.classList.contains("open-narrow"))),
        `${vp.width}x${vp.height}: sidebar must start collapsed in narrow viewport`
      );
      await frame.locator("#narrow-filter-bar").waitFor({ state: "visible" });
      await frame.locator("#chip-filter-image").click();
      assert.equal(await frame.locator(".gallery-card").count(), 1);

      // Toggle narrow sidebar drawer open -> select video filter -> auto-closes
      await frame.locator("#btn-toggle-sidebar").click();
      assert.ok(
        await frame.locator("#studio-sidebar").evaluate((el) => el.classList.contains("open-narrow"))
      );
      await frame.locator("#sidebar-filter-video").click();
      assert.equal(await frame.locator(".gallery-card").count(), 1);
      assert.equal(await frame.locator("[data-media-path='/tmp/flow-outputs/n_1.mp4']").count(), 1);
      assert.ok(
        !(await frame.locator("#studio-sidebar").evaluate((el) => el.classList.contains("open-narrow"))),
        "Selecting filter in narrow drawer must auto-close sidebar"
      );
      await frame.locator("#chip-filter-all").click();

      // Confirm no duplicate 账号/Cookie or output-dir button in sidebar, and Settings button label is "设置"
      assert.equal(await frame.locator("#btn-sidebar-auth").count(), 0, "Sidebar must NOT duplicate 账号/Cookie button");
      assert.equal(await frame.locator("#btn-sidebar-browse-outdir").count(), 0, "Sidebar must NOT duplicate save directory picker");
      assert.equal((await frame.locator("#btn-sidebar-settings").textContent()).trim(), "设置");

      // Open and inspect Flow-style unified params popover & upward-floating dropdown menus at narrow viewport
      await frame.locator("#btn-popover-params").click();
      await frame.locator("#composer-popover").waitFor({ state: "visible" });
      {
        const inv = await inspectFrameInvariants(contentFrame);
        assert.equal(inv.overflowX, false, `${vp.width}x${vp.height} params popover caused overflow`);
        assert.equal(inv.popoverOutOfBounds, null, `${vp.width}x${vp.height} params popover clipped: ${JSON.stringify(inv.popoverOutOfBounds)}`);
      }

      // Image models capability switching: Nano Banana 3 (1k/2k + thinking) vs 2.1 (thinking only) vs 2 Lite (count only)
      await frame.locator("#model-picker-trigger").click();
      // Verify upward-floating standalone model menu sits above its trigger without clipping viewport top
      {
        const modelMenuBounds = await contentFrame.evaluate(() => {
          const trigger = document.getElementById("model-picker-trigger")?.getBoundingClientRect();
          const menu = document.getElementById("model-picker-menu")?.getBoundingClientRect();
          return trigger && menu ? { triggerTop: trigger.top, menuBottom: menu.bottom, menuTop: menu.top } : null;
        });
        assert.ok(modelMenuBounds, "Model menu must render");
        assert.ok(modelMenuBounds.menuBottom <= modelMenuBounds.triggerTop + 2, `Model menu must float upward above trigger (${JSON.stringify(modelMenuBounds)})`);
        assert.ok(modelMenuBounds.menuTop >= 0, `Model menu must not clip top edge (${JSON.stringify(modelMenuBounds)})`);
      }
      await frame.locator("[data-select-model='Nano Banana 3']").click();
      await frame.locator("[data-select-resolution='2k']").waitFor({ state: "visible" });
      await frame.locator("[data-select-thinking='medium']").waitFor({ state: "visible" });
      await frame.locator("#model-picker-trigger").click();
      await frame.locator("[data-select-model='Nano Banana 2.1']").click();
      assert.equal(await frame.locator("[data-select-resolution='2k']").count(), 0, "Nano Banana 2.1 must not show 1K/2K resolution");
      await frame.locator("[data-select-thinking='high']").waitFor({ state: "visible" });
      await frame.locator("#model-picker-trigger").click();
      await frame.locator("[data-select-model='Nano Banana 2 Lite']").click();
      assert.equal(await frame.locator("[data-select-thinking='medium']").count(), 0, "Nano Banana 2 Lite must not show thinking level");

      // Image 14-ratio 2-column upward-floating standalone grid menu
      await frame.locator("#ratio-picker-trigger").click();
      {
        const ratioMenuBounds = await contentFrame.evaluate(() => {
          const trigger = document.getElementById("ratio-picker-trigger")?.getBoundingClientRect();
          const menu = document.getElementById("ratio-picker-menu")?.getBoundingClientRect();
          return trigger && menu ? { triggerTop: trigger.top, menuBottom: menu.bottom, menuTop: menu.top } : null;
        });
        assert.ok(ratioMenuBounds, "Ratio menu must render");
        assert.ok(ratioMenuBounds.menuBottom <= ratioMenuBounds.triggerTop + 2, `Ratio menu must float upward above trigger (${JSON.stringify(ratioMenuBounds)})`);
        assert.ok(ratioMenuBounds.menuTop >= 0, `Ratio menu must not clip top edge (${JSON.stringify(ratioMenuBounds)})`);
      }
      assert.equal(await frame.locator("#ratio-picker-menu [data-select-ratio]").count(), 14, "Image ratio picker must render all 14 aspect ratios");
      await frame.locator("[data-select-ratio='21:9']").click();

      // Switch to video mode inside params popover & verify model-specific controls
      await frame.locator("#mode-video").click();
      await frame.locator("#video-mode-frames").waitFor({ state: "visible" });
      await frame.locator("#video-mode-ingredients").waitFor({ state: "visible" });
      // Default Veo 3.1 - Lite from mock state: no resolution, no duration slider, 10 credits
      assert.equal(await frame.locator("[data-select-resolution='720p']").count(), 0, "Veo 3.1 - Lite must not show resolution toggle");
      assert.equal(await frame.locator("#duration-slider").count(), 0, "Veo 3.1 series must not show duration slider");
      await frame.locator("#params-credits-estimate").getByText("10 积分").waitFor({ state: "visible" });

      // Verify only 2 video models are listed (Omni 1.2 Flash + Veo 3.1 - Lite)
      await frame.locator("#model-picker-trigger").click();
      assert.equal(
        await frame.locator("#model-picker-menu [data-select-model]").count(),
        2,
        "Video model picker must list only Omni 1.2 Flash and Veo 3.1 - Lite"
      );
      await frame.locator("[data-select-model='Omni 1.2 Flash']").click();
      await frame.locator("[data-select-resolution='360p']").waitFor({ state: "visible" });
      await frame.locator("[data-select-resolution='720p']").waitFor({ state: "visible" });
      await frame.locator("#duration-slider").waitFor({ state: "visible" });
      assert.equal(await frame.locator("#duration-slider").getAttribute("min"), "3");
      assert.equal(await frame.locator("#duration-slider").getAttribute("max"), "15");
      await frame.locator("#duration-slider").fill("15");
      await frame.locator("#params-credits-estimate").getByText("60 积分").waitFor({ state: "visible" });
      {
        const inv = await inspectFrameInvariants(contentFrame);
        assert.equal(inv.overflowX, false, `${vp.width}x${vp.height} video params popover caused overflow`);
        assert.equal(inv.popoverOutOfBounds, null, `${vp.width}x${vp.height} video params popover clipped: ${JSON.stringify(inv.popoverOutOfBounds)}`);
      }
      await frame.locator("#btn-popover-params").click();

      // Inspect refs popover
      await frame.locator("#btn-popover-refs").click();
      await frame.locator("#composer-popover").waitFor({ state: "visible" });
      {
        const inv = await inspectFrameInvariants(contentFrame);
        assert.equal(inv.overflowX, false, `${vp.width}x${vp.height} video refs popover caused overflow`);
        assert.equal(inv.popoverOutOfBounds, null, `${vp.width}x${vp.height} video refs popover clipped: ${JSON.stringify(inv.popoverOutOfBounds)}`);
      }
      await frame.locator("#btn-close-popover").click();

      const finalInv = await inspectFrameInvariants(contentFrame);
      assert.equal(finalInv.overflowX, false);
      assert.deepEqual(finalInv.overlaps, []);
      assert.deepEqual(finalInv.badStepMatches, []);
      assert.deepEqual(finalInv.fileBindings, []);
      assert.deepEqual(errors, []);
      await context.close();
    }
  });

  // 4. Light & Dark Theme Variable Switching (initial + dynamic host-context-changed)
  await t.test("Theme switching (light <-> dark + host CSS variables) updates data-theme & component colors with contrast", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await page.goto(server.url);
    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
            account: { email: "hycerlance@gmail.com", credits: 800, recaptchaReady: true },
            jobs: [
              {
                id: "job_theme_1",
                mode: "image",
                prompt: "主题切换校验作品",
                model: "Nano Banana 2.1",
                aspectRatio: "16:9",
                count: 1,
                status: "completed",
                outputs: [{ path: "/tmp/flow-outputs/theme_1.png", filename: "theme_1.png", mimeType: "image/png", exists: true }],
                createdAt: "2026-12-07T12:00:00.000Z",
              },
            ],
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "get_media_preview") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { path: args.path, mimeType: "image/png", previewable: true, dataUrl: TINY_PNG_DATA_URL },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => {
      window.__setMockConfig({
        context: {
          theme: "light",
          styles: {
            variables: {
              "--color-background-primary": "rgb(250, 248, 244)",
              "--color-background-secondary": "rgb(240, 237, 230)",
              "--color-background-tertiary": "rgb(228, 224, 215)",
              "--color-text-primary": "rgb(24, 28, 36)",
              "--color-border-primary": "rgb(210, 205, 195)",
            },
          },
        },
      });
      window.__mountStudio();
    });

    const frame = page.frameLocator("#studio-frame");
    await frame.locator(".gallery-card").waitFor({ state: "visible" });
    await frame.locator("#btn-popover-params").click();
    await frame.locator("#composer-popover").waitFor({ state: "visible" });

    const frameHandle = await page.$("#studio-frame");
    const contentFrame = await frameHandle.contentFrame();

    const readThemeStyles = async () =>
      contentFrame.evaluate(() => {
        const pick = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const s = getComputedStyle(el);
          return { bg: s.backgroundColor, fg: s.color, border: s.borderColor };
        };
        return {
          theme: document.documentElement.getAttribute("data-theme"),
          body: pick("body"),
          topbar: pick(".studio-topbar"),
          sidebar: pick("#studio-sidebar"),
          card: pick(".gallery-card"),
          popover: pick("#composer-popover"),
          composer: pick(".composer-dock"),
        };
      });

    const lightStyles = await readThemeStyles();
    assert.equal(lightStyles.theme, "light");
    assert.equal(lightStyles.body.bg, "rgb(250, 248, 244)");
    assert.equal(lightStyles.body.fg, "rgb(24, 28, 36)");
    for (const region of ["topbar", "sidebar", "card", "popover", "composer"]) {
      assert.ok(lightStyles[region], `${region} must exist`);
      assert.equal(lightStyles[region].bg, "rgb(240, 237, 230)", `light ${region} bg should use host secondary`);
      assert.equal(lightStyles[region].fg, "rgb(24, 28, 36)", `light ${region} fg should use host text primary`);
      assert.notEqual(lightStyles[region].bg, lightStyles[region].fg, `light ${region} must maintain contrast`);
    }

    // Dynamically switch to dark theme + distinct dark variables
    await page.evaluate(() => {
      window.__pushHostContext({
        theme: "dark",
        styles: {
          variables: {
            "--color-background-primary": "rgb(18, 22, 30)",
            "--color-background-secondary": "rgb(28, 34, 46)",
            "--color-background-tertiary": "rgb(40, 48, 64)",
            "--color-text-primary": "rgb(236, 242, 248)",
            "--color-border-primary": "rgb(56, 66, 84)",
          },
        },
      });
    });
    await page.waitForTimeout(100);

    const darkStyles = await readThemeStyles();
    assert.equal(darkStyles.theme, "dark");
    assert.equal(darkStyles.body.bg, "rgb(18, 22, 30)");
    assert.equal(darkStyles.body.fg, "rgb(236, 242, 248)");
    for (const region of ["topbar", "sidebar", "card", "popover", "composer"]) {
      assert.equal(darkStyles[region].bg, "rgb(28, 34, 46)", `dark ${region} bg should follow host variable`);
      assert.equal(darkStyles[region].fg, "rgb(236, 242, 248)", `dark ${region} fg should follow host variable`);
      assert.notEqual(darkStyles[region].bg, darkStyles[region].fg, `dark ${region} must maintain contrast`);
      assert.notEqual(darkStyles[region].bg, lightStyles[region].bg, `${region} bg must change on theme switch`);
    }

    assert.deepEqual(errors, []);
    await context.close();
  });

  // 5. Composer mode toggle, popovers, file upload, Video Frames lock, flow_generate & conditional AI button
  await t.test("Composer: mode clamp, file upload (upload_reference_media), Video Frames lock, direct & AI generate", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await page.goto(server.url);
    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
            account: { email: "hycerlance@gmail.com", credits: 1050, recaptchaReady: true },
            settings: {
              flowUrl: "https://flow.google.com",
              defaultMode: "image",
              defaultImageModel: "Nano Banana 2.1",
              defaultVideoModel: "Veo 3.1 - Lite",
              defaultAspectRatio: "16:9",
              defaultCount: 1,
            },
            jobs: [],
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "upload_reference_media") {
        const savedPath = `/tmp/flow-uploads/${args.filename}`;
        return {
          content: [{ type: "text", text: "uploaded" }],
          structuredContent: { ok: true, path: savedPath, filename: args.filename, mimeType: args.mimeType || "image/png", bytes: 68 },
        };
      }
      if (name === "flow_generate") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            job: { id: "job_gen_1", ...args, status: "queued", progress: { stage: "queued", percent: 0, message: "等待执行" }, outputs: [] },
            state: {
              jobs: [{ id: "job_gen_1", ...args, status: "queued", progress: { stage: "queued", percent: 0, message: "等待执行" }, outputs: [] }],
            },
          },
        };
      }
      if (name === "create_job") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            job: { id: "job_ai_1", ...args, status: "queued", outputs: [] },
            state: { jobs: [{ id: "job_ai_1", ...args, status: "queued", outputs: [] }] },
          },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    // Part A: canMessage === false hides #btn-ai-generate
    await page.evaluate(() => {
      window.__setMockConfig({
        capabilities: { openLinks: {}, serverTools: {} },
        context: { theme: "light", styles: { variables: {} } },
      });
      window.__mountStudio();
    });

    const frame = page.frameLocator("#studio-frame");
    await frame.locator("#btn-generate").waitFor({ state: "visible" });
    assert.equal(await frame.locator("#btn-ai-generate").count(), 0, "#btn-ai-generate must hide when canMessage=false");

    // Choose 1:1 via Flow-style params popover -> switch to Video -> must clamp to 16:9
    await frame.locator("#btn-popover-params").click();
    await frame.locator("#ratio-picker-trigger").click();
    await frame.locator("[data-select-ratio='1:1']").click();
    await frame.locator("#ratio-picker-trigger").getByText("1:1").waitFor({ state: "visible" });

    await frame.locator("#mode-video").click();
    assert.equal(
      await frame.locator("[data-select-ratio='16:9']").getAttribute("aria-pressed"),
      "true"
    );
    // Veo 3.1 has no resolution/duration control; Omni 1.2 Flash has 360p/720p + 3-15s slider
    assert.equal(await frame.locator("#duration-slider").count(), 0);
    await frame.locator("#model-picker-trigger").click();
    await frame.locator("[data-select-model='Omni 1.2 Flash']").click();
    await frame.locator("#duration-slider").waitFor({ state: "visible" });
    await frame.locator("#duration-slider").fill("12");
    await frame.locator("#duration-slider-value").getByText("12 秒").waitFor({ state: "visible" });
    await frame.locator("[data-select-resolution='720p']").waitFor({ state: "visible" });
    await frame.locator("#btn-popover-params").click();

    // Open refs popover & verify >10 MiB upload is rejected client-side without calling upload_reference_media
    await frame.locator("#btn-popover-refs").click();
    await frame.locator("#composer-popover").waitFor({ state: "visible" });

    await frame.locator("#ref-file-input").setInputFiles({
      name: "too-large.png",
      mimeType: "image/png",
      buffer: Buffer.alloc(10 * 1024 * 1024 + 64, 1),
    });
    await frame.locator(".alert-banner").getByText(/超过 10 MiB 大小限制/).waitFor({ state: "visible" });
    await frame.locator("#btn-dismiss-alert").click();

    await frame.locator("#ref-file-input").setInputFiles({
      name: "start-frame.png",
      mimeType: "image/png",
      buffer: Buffer.from(TINY_PNG_BASE64, "base64"),
    });
    await frame.locator("#composer-popover .chip").getByText("start-frame.png").waitFor({ state: "visible" });

    await frame.locator("#end-frame-file-input").setInputFiles({
      name: "end-frame.png",
      mimeType: "image/png",
      buffer: Buffer.from(TINY_PNG_BASE64, "base64"),
    });

    // Video Frames mode semantics: hint displayed, slot 1 labeled 首帧, extra ref inputs disabled
    await frame.locator(".frames-hint").waitFor({ state: "visible" });
    await frame.locator("#composer-popover .chip").getByText("首帧: start-frame.png").waitFor({ state: "visible" });
    assert.equal(await frame.locator("#ref-file-input").isDisabled(), true);
    assert.equal(await frame.locator("#ref-path-input").isDisabled(), true);
    assert.equal(await frame.locator("#btn-add-ref").isDisabled(), true);

    await frame.locator("#btn-close-popover").click();
    await frame.locator("#prompt-input").fill("山谷晨雾延时摄影");
    await frame.locator("#btn-generate").click();
    assert.equal(
      await frame.locator("#active-queue-section").count(),
      0,
      "Active queue list must NOT appear under the All Works gallery tab"
    );
    await frame.locator("#sidebar-filter-queue").click();
    await frame.locator("#active-queue-section").waitFor({ state: "visible" });

    const callsA = await page.evaluate(() => window.__mcpCalls);
    const uploads = callsA.filter((c) => c.method === "tools/call" && c.params?.name === "upload_reference_media");
    assert.equal(uploads.length, 2);
    const genCall = callsA.find((c) => c.method === "tools/call" && c.params?.name === "flow_generate");
    assert.ok(genCall);
    assert.equal(genCall.params.arguments.wait, false);
    assert.equal(genCall.params.arguments.mode, "video");
    assert.equal(genCall.params.arguments.aspectRatio, "16:9");
    assert.deepEqual(genCall.params.arguments.referenceImagePaths, ["/tmp/flow-uploads/start-frame.png"]);
    assert.equal(genCall.params.arguments.endFramePath, "/tmp/flow-uploads/end-frame.png");
    assert.equal(
      await frame.locator(".composer-attachments .chip").count(),
      0,
      "Reference and end-frame chips must clear from composer after successful submit"
    );

    // Part B: Verify auto-translate checkbox & AI polish button are removed and inline clear X works
    assert.equal(await frame.locator("#translate-check").count(), 0, "auto-translate checkbox should be removed");
    assert.equal(await frame.locator("#btn-ai-generate").count(), 0, "#btn-ai-generate should be removed");
    await frame.locator("#prompt-input").fill("赛博朋克猫武士");
    await frame.locator("#btn-clear-prompt").waitFor({ state: "visible" });
    await frame.locator("#btn-clear-prompt").click();
    assert.equal(await frame.locator("#prompt-input").inputValue(), "");

    assert.deepEqual(errors, []);
    await context.close();
  });

  // 6. Active queue polling safety: preserves #prompt-input focus, unsaved text, IME & open popover, stops on idle
  await t.test("Active queue: 2s polling preserves prompt focus/text/IME & open popover, cancels job, stops when idle", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await page.goto(server.url);
    let getStateCount = 0;

    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        getStateCount += 1;
        const pct = getStateCount === 1 ? 55 : getStateCount === 2 ? 85 : 100;
        const finished = getStateCount >= 3;
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
            account: { email: "hycerlance@gmail.com", credits: 950, recaptchaReady: true },
            jobs: [
              {
                id: "job_run_1",
                mode: "video",
                prompt: "海浪拍打黑色玄武岩海岸",
                model: "Veo 3.1 - Fast",
                aspectRatio: "16:9",
                duration: 8,
                resolution: "720p",
                count: 1,
                status: finished ? "completed" : "running",
                progress: {
                  stage: finished ? "completed" : "generating",
                  percent: pct,
                  message: finished ? "生成完成" : "正在渲染视频…",
                },
                outputs: [],
                createdAt: "2026-12-07T12:10:00.000Z",
              },
              {
                id: "job_queue_2",
                mode: "image",
                prompt: "静物陶瓷茶具",
                model: "Nano Banana 2.1",
                aspectRatio: "1:1",
                count: 2,
                status: finished ? "cancelled" : "queued",
                progress: { stage: "queued", percent: 0, message: "等待队列执行" },
                outputs: [],
                createdAt: "2026-12-07T12:11:00.000Z",
              },
            ],
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "flow_cancel_job") {
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, jobId: args.jobId } };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");
    const frameHandle = await page.$("#studio-frame");
    const contentFrame = await frameHandle.contentFrame();

    // Active queue must NOT appear on All / Image / Video gallery tabs; only under Queue tab
    assert.equal(await frame.locator("#active-queue-section").count(), 0, "All tab must not render #active-queue-section");
    await frame.locator("#sidebar-filter-image").click();
    assert.equal(await frame.locator("#active-queue-section").count(), 0, "Image tab must not render #active-queue-section");
    await frame.locator("#sidebar-filter-video").click();
    assert.equal(await frame.locator("#active-queue-section").count(), 0, "Video tab must not render #active-queue-section");
    await frame.locator("#sidebar-filter-queue").click();

    await frame.locator("#active-queue-section").waitFor({ state: "visible" });
    await frame.locator("#active-queue-section").getByText("55%").waitFor({ state: "visible" });

    // Open Flow params popover, focus #prompt-input, type unsaved text + simulate IME compositionstart
    await frame.locator("#btn-popover-params").click();
    await frame.locator("#composer-popover").waitFor({ state: "visible" });
    await frame.locator("#prompt-input").focus();
    await frame.locator("#prompt-input").fill("未提交的中文提示词");
    await contentFrame.evaluate(() => {
      const el = document.getElementById("prompt-input");
      el.dispatchEvent(new CompositionEvent("compositionstart", { data: "zhongwen" }));
    });

    // Verify queue card uses single-line prompt and supports 查看提示词 modal
    assert.ok(await frame.locator(".job-prompt-single").count() >= 1, "Queue cards should render single-line prompt");

    // Wait for first 2s poll tick (55% -> 85%) and check composer was NOT clobbered
    await frame.locator("#active-queue-section").getByText("85%").waitFor({ state: "visible", timeout: 4000 });
    const preserved = await contentFrame.evaluate(() => ({
      activeId: document.activeElement?.id || "",
      promptVal: document.getElementById("prompt-input")?.value || "",
      popoverOpen: Boolean(document.getElementById("composer-popover")),
    }));
    assert.equal(preserved.activeId, "prompt-input", "2s polling must preserve #prompt-input focus");
    assert.equal(preserved.promptVal, "未提交的中文提示词", "2s polling must preserve unsaved text");
    assert.equal(preserved.popoverOpen, true, "2s polling must preserve open #composer-popover");

    // Cancel queued job
    await frame.locator("[data-cancel-job='job_queue_2']").click();

    // Wait for next poll tick -> transitions to idle
    await page.waitForTimeout(2300);
    assert.equal(await frame.locator("#active-queue-section").count(), 0);
    const countWhenIdle = getStateCount;

    // Wait another 2.2s to verify polling stopped cleanly
    await page.waitForTimeout(2200);
    assert.equal(getStateCount, countWhenIdle, "Polling must stop when no queued/running jobs remain");

    const calls = await page.evaluate(() => window.__mcpCalls);
    assert.ok(calls.some((c) => c.method === "tools/call" && c.params?.name === "flow_cancel_job" && c.params?.arguments?.jobId === "job_queue_2"));
    assert.deepEqual(errors, []);
    await context.close();
  });

  // 7. Gallery detail modal (image & video), reuse, set ref/end-frame restriction, save copy, toggle-aux-pane, delete_media & missing-file/empty-job cleanup
  await t.test("Gallery & Lightbox: image/video preview, reuse, ref/end-frame image-only guard, save copy, side pane, delete_media & missing-file cleanup", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await page.goto(server.url);
    const previewCalls = [];

    let jobsState = [
      {
        id: "job_g_img",
        mode: "image",
        prompt: "玻璃温室阳光植物",
        optimizedPrompt: "Sunlight inside a glass botanical conservatory",
        model: "Nano Banana Pro",
        aspectRatio: "4:3",
        count: 2,
        status: "completed",
        creditsCost: 0,
        outputs: [
          { path: "/tmp/flow-outputs/g_1.png", filename: "g_1.png", mimeType: "image/png", exists: true },
          { path: "/tmp/flow-outputs/g_missing.png", filename: "g_missing.png", mimeType: "image/png", exists: false },
        ],
        createdAt: "2026-12-07T12:00:00.000Z",
      },
      {
        id: "job_g_vid",
        mode: "video",
        prompt: "雪山无人机环绕",
        model: "Veo 3.1 - Quality",
        aspectRatio: "16:9",
        duration: 8,
        resolution: "720p",
        count: 1,
        status: "completed",
        creditsCost: 20,
        outputs: [{ path: "/tmp/flow-outputs/g_v1.mp4", filename: "g_v1.mp4", mimeType: "video/mp4", exists: true }],
        createdAt: "2026-12-07T12:05:00.000Z",
      },
      {
        id: "job_g_empty",
        mode: "image",
        prompt: "空输出已完成任务",
        model: "Nano Banana 2.1",
        aspectRatio: "1:1",
        count: 1,
        status: "completed",
        outputs: [],
        createdAt: "2026-12-07T12:06:00.000Z",
      },
      {
        id: "job_g_failed",
        mode: "video",
        prompt: "失败任务重试校验提示词",
        model: "Omni 1.2 Flash",
        aspectRatio: "16:9",
        resolution: "720p",
        duration: 8,
        count: 1,
        status: "failed",
        error: "网络超时，请重试",
        outputs: [],
        createdAt: "2026-12-07T12:07:00.000Z",
      },
    ];

    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
            account: { email: "hycerlance@gmail.com", credits: 1050, recaptchaReady: true },
            jobs: jobsState,
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "get_media_preview") {
        previewCalls.push(args);
        if (args.path.endsWith(".mp4")) {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              path: args.path,
              mimeType: "video/mp4",
              previewable: Boolean(args.includeVideoDataUrl),
              dataUrl: args.includeVideoDataUrl ? TINY_VIDEO_DATA_URL : null,
            },
          };
        }
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { path: args.path, mimeType: "image/png", previewable: true, dataUrl: TINY_PNG_DATA_URL },
        };
      }
      if (name === "save_media_copy") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, savedPath: args.targetPath || "/home/hycer/Downloads/g_1.png" },
        };
      }
      if (name === "delete_media") {
        jobsState = jobsState
          .map((j) =>
            j.id === args.jobId || !args.jobId
              ? { ...j, outputs: (j.outputs || []).filter((o) => o.path !== args.path) }
              : j
          )
          .filter((j) => !(j.status === "completed" && j.outputs.length === 0 && j.id === args.jobId));
        return {
          content: [{ type: "text", text: "deleted" }],
          structuredContent: {
            ok: true,
            deleted: true,
            deletedFile: args.path !== "/tmp/flow-outputs/g_missing.png",
            state: { jobs: jobsState },
          },
        };
      }
      if (name === "flow_generate") {
        return {
          content: [{ type: "text", text: "queued" }],
          structuredContent: {
            ok: true,
            job: { id: "job_retried_1" },
            state: { jobs: jobsState },
          },
        };
      }
      if (name === "delete_job") {
        jobsState = jobsState.filter((j) => j.id !== args.jobId);
        return {
          content: [{ type: "text", text: "deleted" }],
          structuredContent: { ok: true, deleted: true, state: { jobs: jobsState } },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");

    await frame.locator("img[alt='g_1.png']").waitFor({ state: "visible" });
    // Missing file renders placeholder and MUST NOT call get_media_preview
    await frame.locator("[data-media-path='/tmp/flow-outputs/g_missing.png']").getByText("文件不存在/已移除").waitFor({ state: "visible" });
    assert.ok(!previewCalls.some((c) => c.path === "/tmp/flow-outputs/g_missing.png"), "Must skip get_media_preview when out.exists === false");

    // Empty completed job renders as status card with 复用 and 删除 (requires confirmation modal)
    await frame.locator("[data-job-card='job_g_empty']").getByText("任务已完成（暂无本地输出文件）").waitFor({ state: "visible" });
    await frame.locator("[data-job-card='job_g_empty'] [data-delete-job='job_g_empty']").click();
    await frame.locator("#confirm-modal").waitFor({ state: "visible" });
    await frame.locator("#btn-confirm-ok").click();
    await frame.locator("[data-job-card='job_g_empty']").waitFor({ state: "detached" });

    // Clean stale missing-file output via delete_media (requires confirmation modal)
    await frame.locator("[data-delete-media='/tmp/flow-outputs/g_missing.png']").click();
    await frame.locator("#confirm-modal").waitFor({ state: "visible" });
    await frame.locator("#btn-confirm-ok").click();
    await frame.locator("[data-media-path='/tmp/flow-outputs/g_missing.png']").waitFor({ state: "detached" });

    // Open image lightbox modal
    await frame.locator("[data-lightbox-path='/tmp/flow-outputs/g_1.png']").first().click();
    await frame.locator("#lightbox-modal").waitFor({ state: "visible" });
    await frame.locator("#btn-lightbox-set-ref").waitFor({ state: "visible" });
    await frame.locator("#btn-lightbox-set-end-frame").waitFor({ state: "visible" });
    await frame.locator("#btn-lightbox-reuse").waitFor({ state: "visible" });

    // 设为参考图
    await frame.locator("#btn-lightbox-set-ref").click();
    assert.equal(await frame.locator("#lightbox-modal").count(), 0);
    await frame.locator(".composer-attachments .chip").getByText("g_1.png").waitFor({ state: "visible" });

    // Reopen image lightbox -> 设为尾帧 (switches to video mode)
    await frame.locator("[data-lightbox-path='/tmp/flow-outputs/g_1.png']").first().click();
    await frame.locator("#btn-lightbox-set-end-frame").click();
    await frame.locator(".composer-attachments .chip").getByText("尾帧: g_1.png").waitFor({ state: "visible" });
    await frame.locator("#btn-popover-params").click();
    assert.equal(await frame.locator("#mode-video").getAttribute("aria-selected"), "true");
    await frame.locator("#btn-popover-params").click();

    // Reopen image lightbox -> 复用参数
    await frame.locator("[data-lightbox-path='/tmp/flow-outputs/g_1.png']").first().click();
    await frame.locator("#btn-lightbox-reuse").click();
    assert.equal(await frame.locator("#prompt-input").inputValue(), "玻璃温室阳光植物");
    await frame.locator("#btn-popover-params").click();
    assert.equal(await frame.locator("#mode-image").getAttribute("aria-selected"), "true");
    await frame.locator("#btn-popover-params").click();

    // Verify Queue & History view shows thumbnails, Retry button on failed job, and prompt viewer modal
    await frame.locator("#sidebar-filter-queue").click();
    await frame.locator(".job-thumbs .job-thumb-item").first().waitFor({ state: "visible" });
    await frame.locator("[data-retry-job='job_g_failed']").waitFor({ state: "visible" });
    await frame.locator("[data-view-prompt='job_g_img']").click();
    await frame.locator("#prompt-modal").waitFor({ state: "visible" });
    await frame.locator("#prompt-modal").getByText("玻璃温室阳光植物").waitFor({ state: "visible" });
    await frame.locator("#btn-close-prompt-modal").click();

    // Failed job in Queue view exposes Retry button and resubmits via flow_generate
    await frame.locator("[data-retry-job='job_g_failed']").click();
    await frame.locator(".alert-banner").getByText("job_retried_1").waitFor({ state: "visible" });

    // Failed jobs must NOT appear in All / Image / Video gallery tabs (queue only)
    await frame.locator("#sidebar-filter-all").click();
    assert.equal(await frame.locator("[data-job-card='job_g_failed']").count(), 0);
    await frame.locator("#sidebar-filter-video").click();
    assert.equal(await frame.locator("[data-job-card='job_g_failed']").count(), 0);
    await frame.locator("#sidebar-filter-all").click();

    // Reopen image lightbox -> 另存副本 with custom path & 侧边栏打开 & 删除
    await frame.locator("[data-lightbox-path='/tmp/flow-outputs/g_1.png']").first().click();
    await frame.locator("#lightbox-save-copy-input").fill("/tmp/exports/custom_g_1.png");
    await frame.locator("#btn-lightbox-save-copy").click();
    await frame.locator(".alert-banner").getByText("/tmp/exports/custom_g_1.png").waitFor({ state: "visible" });
    await frame.locator("#lightbox-modal [data-open-path='/tmp/flow-outputs/g_1.png']").click();
    await frame.locator("#btn-lightbox-delete").click();
    await frame.locator("#confirm-modal").waitFor({ state: "visible" });
    await frame.locator("#btn-confirm-ok").click();
    await frame.locator("#lightbox-modal").waitFor({ state: "detached" });
    await frame.locator("[data-media-path='/tmp/flow-outputs/g_1.png']").waitFor({ state: "detached" });

    // Video card must NOT eagerly fetch includeVideoDataUrl: true before Lightbox is opened
    assert.equal(
      await frame.locator("video.media-video-player").count(),
      0,
      "Gallery video cards must not mount eager <video> players"
    );
    assert.ok(
      !previewCalls.some((p) => p.path === "/tmp/flow-outputs/g_v1.mp4" && p.includeVideoDataUrl === true),
      "Video card must NOT eagerly request includeVideoDataUrl: true before opening Lightbox"
    );

    // Clicking the video card opens Lightbox and loads playable video on demand -> displays <video controls>, NO 设为参考图/设为尾帧 buttons!
    await frame.locator("[data-media-path='/tmp/flow-outputs/g_v1.mp4'] [data-lightbox-path='/tmp/flow-outputs/g_v1.mp4']").first().click();
    await frame.locator("#lightbox-modal video").waitFor({ state: "visible" });
    assert.equal(await frame.locator("#btn-lightbox-set-ref").count(), 0, "设为参考图 must NOT appear on video outputs");
    assert.equal(await frame.locator("#btn-lightbox-set-end-frame").count(), 0, "设为尾帧 must NOT appear on video outputs");
    assert.ok(
      previewCalls.some((p) => p.path === "/tmp/flow-outputs/g_v1.mp4" && p.includeVideoDataUrl === true),
      "Opening Lightbox without streamUrl must load video preview on demand"
    );
    await frame.locator("#btn-close-lightbox").click();
    await frame.locator("#lightbox-modal").waitFor({ state: "detached" });

    const calls = await page.evaluate(() => window.__mcpCalls);
    assert.ok(calls.some((c) => c.method === "com.google.antigravity/toggle-aux-pane" && c.params?.uri === "file:///tmp/flow-outputs/g_1.png"));
    assert.ok(calls.some((c) => c.method === "tools/call" && c.params?.name === "delete_media" && c.params?.arguments?.path === "/tmp/flow-outputs/g_missing.png"));
    assert.ok(calls.some((c) => c.method === "tools/call" && c.params?.name === "delete_media" && c.params?.arguments?.path === "/tmp/flow-outputs/g_1.png"));
    assert.ok(calls.some((c) => c.method === "tools/call" && c.params?.name === "delete_job" && c.params?.arguments?.jobId === "job_g_empty"));
    assert.ok(
      calls.some(
        (c) =>
          c.method === "tools/call" &&
          c.params?.name === "flow_generate" &&
          c.params?.arguments?.prompt === "失败任务重试校验提示词" &&
          c.params?.arguments?.mode === "video"
      ),
      "Clicking Retry on failed job must call flow_generate with original prompt and mode"
    );
    assert.ok(previewCalls.some((p) => p.path === "/tmp/flow-outputs/g_v1.mp4" && p.includeVideoDataUrl === true));

    assert.deepEqual(errors, []);
    await context.close();
  });

  // 8. Gate 2 Regressions: XSS blocking, 320x640 popover bounds, save-copy focus preservation, light-theme accent contrast
  await t.test("Gate 2 regressions: XSS blocked, 320x640 refs popover, save-copy input focus across poll/async preview, light accent contrast", async () => {
    // 8a. Malformed dataUrl XSS & unescaped video preview error HTML blocked
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const errors = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
      });
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

      await page.goto(server.url);
      await page.exposeFunction("__handleToolCall", async (name, args) => {
        if (name === "get_state") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
              account: { email: "hycerlance@gmail.com", credits: 1000, recaptchaReady: true },
              jobs: [
                {
                  id: "job_xss_img",
                  mode: "image",
                  prompt: "XSS image test",
                  model: "Nano Banana 2.1",
                  aspectRatio: "16:9",
                  count: '1" onmouseover="window.__xssFired=true',
                  status: "completed",
                  outputs: [{ path: "/tmp/flow-outputs/xss_img.png", filename: "xss_img.png", mimeType: "image/png", exists: true }],
                  createdAt: "2026-12-07T12:00:00.000Z",
                },
                {
                  id: "job_xss_vid",
                  mode: "video",
                  prompt: "XSS video error test",
                  model: "Veo 3.1 - Lite",
                  aspectRatio: "16:9",
                  duration: 8,
                  resolution: "720p",
                  count: 1,
                  status: "completed",
                  outputs: [{ path: "/tmp/flow-outputs/xss_vid.mp4", filename: "xss_vid.mp4", mimeType: "video/mp4", exists: true }],
                  createdAt: "2026-12-07T12:01:00.000Z",
                },
              ],
            },
          };
        }
        if (name === "flow_list_models") return defaultModelsResponse();
        if (name === "get_media_preview") {
          if (args.path.endsWith(".mp4")) {
            return {
              content: [{ type: "text", text: "ok" }],
              structuredContent: {
                path: args.path,
                mimeType: "video/mp4",
                previewable: false,
                dataUrl: null,
                error: '<img src=x onerror="window.__xssFired=true">',
              },
            };
          }
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              path: args.path,
              mimeType: "image/png",
              previewable: true,
              dataUrl: 'data:image/png;base64,AAAA" onerror="window.__xssFired=true',
            },
          };
        }
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      });

      await page.evaluate(() => window.__mountStudio());
      const frame = page.frameLocator("#studio-frame");
      const frameHandle = await page.$("#studio-frame");
      const contentFrame = await frameHandle.contentFrame();

      await frame.locator("[data-media-path='/tmp/flow-outputs/xss_img.png']").waitFor({ state: "visible" });
      await frame.locator("[data-lightbox-path='/tmp/flow-outputs/xss_vid.mp4']").first().click();
      await frame.locator("#lightbox-modal").waitFor({ state: "visible" });
      await frame.locator("#lightbox-stage").getByText('<img src=x onerror="window.__xssFired=true">').waitFor({ state: "visible" });

      const xssCheck = await contentFrame.evaluate(() => ({
        xssFired: Boolean(window.__xssFired),
        onerrorImgCount: document.querySelectorAll("img[onerror]").length,
        onmouseoverCount: document.querySelectorAll("[onmouseover]").length,
      }));
      assert.equal(xssCheck.xssFired, false, "XSS payload must never execute");
      assert.equal(xssCheck.onerrorImgCount, 0, "No img[onerror] element may be injected");
      assert.equal(xssCheck.onmouseoverCount, 0, "No [onmouseover] attribute may be injected");
      assert.deepEqual(errors, []);
      await context.close();
    }

    // 8b. 320x640 Video mode with 4 reference images + end frame: popoverRect.top >= topbarRect.bottom & #btn-close-popover clickable
    {
      const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
      const page = await context.newPage();
      const errors = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
      });
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

      await page.goto(server.url);
      await page.exposeFunction("__handleToolCall", (name) => {
        if (name === "get_state") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
              account: { email: "hycerlance@gmail.com", credits: 1000, recaptchaReady: true },
              jobs: [],
            },
          };
        }
        if (name === "flow_list_models") return defaultModelsResponse();
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      });

      await page.evaluate(() => window.__mountStudio());
      const frame = page.frameLocator("#studio-frame");
      const frameHandle = await page.$("#studio-frame");
      const contentFrame = await frameHandle.contentFrame();

      await frame.locator("#btn-popover-params").click();
      await frame.locator("#mode-video").click();
      await frame.locator("#btn-popover-refs").click();
      await frame.locator("#composer-popover").waitFor({ state: "visible" });

      for (let i = 1; i <= 4; i++) {
        await frame.locator("#ref-path-input").fill(`/tmp/ref_${i}.png`);
        await frame.locator("#btn-add-ref").click();
      }
      await frame.locator("#end-frame-input").fill("/tmp/end_frame.png");

      const bounds = await contentFrame.evaluate(() => {
        const pop = document.getElementById("composer-popover")?.getBoundingClientRect();
        const topbar = document.querySelector(".studio-topbar")?.getBoundingClientRect();
        return {
          popTop: pop?.top ?? -1,
          popBottom: pop?.bottom ?? -1,
          topbarBottom: topbar?.bottom ?? 9999,
          overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      });
      assert.ok(bounds.popTop >= bounds.topbarBottom, `Popover top (${bounds.popTop}) must be >= topbar bottom (${bounds.topbarBottom}) at 320x640`);
      assert.equal(bounds.overflowX, false, "320x640 refs popover must not overflow horizontally");

      await frame.locator("#btn-close-popover").click();
      await frame.locator("#composer-popover").waitFor({ state: "detached" });

      // Reopen #btn-popover-refs after endFrame is committed and verify close again
      await frame.locator("#btn-popover-refs").click();
      await frame.locator("#composer-popover").waitFor({ state: "visible" });
      const boundsAfter = await contentFrame.evaluate(() => {
        const pop = document.getElementById("composer-popover")?.getBoundingClientRect();
        const topbar = document.querySelector(".studio-topbar")?.getBoundingClientRect();
        return { popTop: pop?.top ?? -1, topbarBottom: topbar?.bottom ?? 9999 };
      });
      assert.ok(boundsAfter.popTop >= boundsAfter.topbarBottom);
      await frame.locator("#btn-close-popover").click();
      await frame.locator("#composer-popover").waitFor({ state: "detached" });

      assert.deepEqual(errors, []);
      await context.close();
    }

    // 8c. #save-copy-input and #lightbox-save-copy-input focus/value preserved across 2s poll ticks & async video preview
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const errors = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
      });
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

      await page.goto(server.url);
      let pollTick = 0;
      await page.exposeFunction("__handleToolCall", async (name, args) => {
        if (name === "get_state") {
          pollTick += 1;
          const pct = Math.min(95, 30 + pollTick * 20);
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
              account: { email: "hycerlance@gmail.com", credits: 900, recaptchaReady: true },
              jobs: [
                {
                  id: "job_poll_active",
                  mode: "image",
                  prompt: "Active polling job",
                  model: "Nano Banana 2.1",
                  aspectRatio: "16:9",
                  count: 1,
                  status: "running",
                  progress: { stage: "generating", percent: pct, message: `生成中 ${pct}%` },
                  outputs: [],
                  createdAt: "2026-12-07T12:10:00.000Z",
                },
                {
                  id: "job_poll_img",
                  mode: "image",
                  prompt: "Completed image",
                  model: "Nano Banana 2.1",
                  aspectRatio: "16:9",
                  count: 1,
                  status: "completed",
                  outputs: [{ path: "/tmp/flow-outputs/poll_img.png", filename: "poll_img.png", mimeType: "image/png", exists: true }],
                  createdAt: "2026-12-07T12:00:00.000Z",
                },
                {
                  id: "job_poll_vid",
                  mode: "video",
                  prompt: "Completed video",
                  model: "Veo 3.1 - Lite",
                  aspectRatio: "16:9",
                  duration: 8,
                  resolution: "720p",
                  count: 1,
                  status: "completed",
                  outputs: [{ path: "/tmp/flow-outputs/poll_vid.mp4", filename: "poll_vid.mp4", mimeType: "video/mp4", exists: true }],
                  createdAt: "2026-12-07T12:01:00.000Z",
                },
              ],
            },
          };
        }
        if (name === "flow_list_models") return defaultModelsResponse();
        if (name === "get_media_preview") {
          if (args.path.endsWith(".mp4")) {
            await new Promise((r) => setTimeout(r, 600));
            return {
              content: [{ type: "text", text: "ok" }],
              structuredContent: {
                path: args.path,
                mimeType: "video/mp4",
                previewable: Boolean(args.includeVideoDataUrl),
                dataUrl: args.includeVideoDataUrl ? TINY_VIDEO_DATA_URL : null,
              },
            };
          }
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: { path: args.path, mimeType: "image/png", previewable: true, dataUrl: TINY_PNG_DATA_URL },
          };
        }
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      });

      await page.evaluate(() => window.__mountStudio());
      const frame = page.frameLocator("#studio-frame");
      const frameHandle = await page.$("#studio-frame");
      const contentFrame = await frameHandle.contentFrame();

      // Active queue must stay scoped to Queue tab even while polling runs in background on All tab
      assert.equal(await frame.locator("#active-queue-section").count(), 0);
      // Verify Flow-style hover pill exposes download button on hover and poll tick progresses cleanly
      await frame.locator("[data-media-path='/tmp/flow-outputs/poll_img.png']").hover();
      await frame.locator("[data-download-media='/tmp/flow-outputs/poll_img.png']").waitFor({ state: "visible" });
      await page.waitForTimeout(2300);
      assert.ok(pollTick >= 2, `Expected background polling to tick while on gallery tab (got ${pollTick})`);

      // Open video lightbox via Flow hover caption (async 600ms video preview), immediately focus #lightbox-save-copy-input
      await frame.locator("[data-media-path='/tmp/flow-outputs/poll_vid.mp4']").hover();
      await frame.locator("[data-media-path='/tmp/flow-outputs/poll_vid.mp4'] [data-lightbox-path='/tmp/flow-outputs/poll_vid.mp4']").first().click();
      await frame.locator("#lightbox-save-copy-input").waitFor({ state: "visible" });
      await frame.locator("#lightbox-save-copy-input").focus();
      await frame.locator("#lightbox-save-copy-input").fill("/tmp/my-vid-copy.mp4");

      // Wait for async video preview to resolve AND another poll tick
      const tickBeforeLightboxWait = pollTick;
      await frame.locator("#lightbox-stage video").waitFor({ state: "visible", timeout: 4000 });
      await page.waitForTimeout(2300);
      assert.ok(pollTick > tickBeforeLightboxWait, "Polling must continue while lightbox is open");

      const lightboxSaveState = await contentFrame.evaluate(() => ({
        activeId: document.activeElement?.id || "",
        val: document.getElementById("lightbox-save-copy-input")?.value || "",
      }));
      assert.equal(lightboxSaveState.activeId, "lightbox-save-copy-input", "Async video preview + 2s poll must preserve #lightbox-save-copy-input focus");
      assert.equal(lightboxSaveState.val, "/tmp/my-vid-copy.mp4", "Async video preview + 2s poll must preserve #lightbox-save-copy-input value");

      // Close lightbox and verify Queue tab displays live active task progress
      await page.keyboard.press("Escape");
      await frame.locator("#sidebar-filter-queue").click();
      await frame.locator("#active-queue-section").waitFor({ state: "visible" });

      assert.deepEqual(errors, []);
      await context.close();
    }

    // 8d. Light-theme --accent on --accent-soft contrast >= 4.5 (WCAG AA)
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      await page.goto(server.url);
      await page.exposeFunction("__handleToolCall", (name) => {
        if (name === "get_state") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
              account: { email: "hycerlance@gmail.com", credits: 1000, recaptchaReady: true },
              jobs: [
                {
                  id: "job_contrast",
                  mode: "image",
                  prompt: "contrast check",
                  model: "Nano Banana 2.1",
                  aspectRatio: "16:9",
                  count: 1,
                  status: "running",
                  progress: { stage: "generating", percent: 50, message: "running" },
                  outputs: [],
                  createdAt: "2026-12-07T12:00:00.000Z",
                },
              ],
            },
          };
        }
        if (name === "flow_list_models") return defaultModelsResponse();
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      });

      await page.evaluate(() => window.__mountStudio());
      const frame = page.frameLocator("#studio-frame");
      assert.equal(await frame.locator("#active-queue-section").count(), 0);
      await frame.locator("#sidebar-filter-queue").click();
      await frame.locator(".badge-accent").first().waitFor({ state: "visible" });
      const frameHandle = await page.$("#studio-frame");
      const contentFrame = await frameHandle.contentFrame();

      const contrastRatio = await contentFrame.evaluate(() => {
        const parseRgba = (str) => {
          const m = str.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
          if (!m) throw new Error(`Unexpected color: ${str}`);
          return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
        };
        const badge = document.querySelector(".badge-accent");
        const fg = parseRgba(getComputedStyle(badge).color);
        const soft = parseRgba(getComputedStyle(badge).backgroundColor);
        let base = parseRgba(getComputedStyle(document.body).backgroundColor);
        let cur = badge.parentElement;
        while (cur && cur.nodeType === 1) {
          const c = parseRgba(getComputedStyle(cur).backgroundColor);
          if (c.a > 0) {
            base = c;
            break;
          }
          cur = cur.parentElement;
        }

        // Alpha-composite --accent-soft over the card surface background
        const bg = {
          r: soft.r * soft.a + base.r * (1 - soft.a),
          g: soft.g * soft.a + base.g * (1 - soft.a),
          b: soft.b * soft.a + base.b * (1 - soft.a),
        };
        const relLum = ({ r, g, b }) => {
          const toLin = (c) => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
        };
        const l1 = relLum(fg);
        const l2 = relLum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      });

      assert.ok(contrastRatio >= 4.5, `Light-theme --accent on --accent-soft contrast must be >= 4.5 (got ${contrastRatio.toFixed(2)})`);
      await context.close();
    }
  });

  // 9. Milestone 3 Regressions: Dual-theme WCAG AA contrast, Escape modal stacking, Lightbox Prev/Next & Keyboard Nav, Enter submission, Narrow/Wide layout invariants
  await t.test("Milestone 3 regressions: dual-theme WCAG AA contrast, modal Escape stacking, Lightbox Prev/Next, Enter submit, layout invariants", async () => {
    // 9a. Dark & Light WCAG AA contrast (>= 4.5:1) across --fg-3, --credits-fg, .btn-primary, .badge-accent, .btn-secondary, .composer-ref-badge
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const errors = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
      });
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

      await page.goto(server.url);
      await page.exposeFunction("__handleToolCall", async (name, args) => {
        if (name === "get_state") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
              account: { email: "hycerlance@gmail.com", credits: 1050, recaptchaReady: true },
              jobs: [
                {
                  id: "job_m3_run",
                  mode: "image",
                  prompt: "对比度检测进行中任务",
                  model: "Nano Banana 2.1",
                  aspectRatio: "16:9",
                  count: 1,
                  status: "running",
                  progress: { stage: "generating", percent: 45, message: "正在生成…" },
                  outputs: [],
                  createdAt: "2026-12-08T01:00:00.000Z",
                },
                {
                  id: "job_m3_done",
                  mode: "image",
                  prompt: "对比度检测已完成作品",
                  model: "Nano Banana 2.1",
                  aspectRatio: "16:9",
                  count: 1,
                  status: "completed",
                  outputs: [
                    { path: "/tmp/flow-outputs/c_1.png", filename: "c_1.png", mimeType: "image/png", exists: true },
                  ],
                  createdAt: "2026-12-08T00:55:00.000Z",
                },
              ],
            },
          };
        }
        if (name === "flow_list_models") return defaultModelsResponse();
        if (name === "get_media_preview") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: { path: args.path, mimeType: "image/png", previewable: true, dataUrl: TINY_PNG_DATA_URL },
          };
        }
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      });

      await page.evaluate(() => {
        window.__setMockConfig({
          capabilities: { message: {}, openLinks: {}, serverTools: {} },
          context: { theme: "light", styles: { variables: {} } },
        });
        window.__mountStudio();
      });

      const frame = page.frameLocator("#studio-frame");
      const frameHandle = await page.$("#studio-frame");
      const contentFrame = await frameHandle.contentFrame();

      await frame.locator(".sidebar-label").waitFor({ state: "visible" });
      await frame.locator(".gallery-card").first().waitFor({ state: "visible" });
      assert.equal(await frame.locator("#active-queue-section").count(), 0);
      await frame.locator("#sidebar-filter-queue").click();
      await frame.locator("#active-queue-section .badge-accent").first().waitFor({ state: "visible" });
      assert.equal(await frame.locator("#btn-refresh-state").count(), 0, "Redundant topbar refresh button should be removed");

      // Add a reference image so .composer-ref-badge renders
      await frame.locator("#btn-popover-refs").click();
      await frame.locator("#ref-path-input").fill("/tmp/flow-outputs/ref_contrast.png");
      await frame.locator("#btn-add-ref").click();
      await frame.locator("#btn-close-popover").click();
      await frame.locator(".composer-ref-badge").waitFor({ state: "visible" });

      const measureContrastAll = async () =>
        contentFrame.evaluate(() => {
          const parseRgba = (str) => {
            const m = String(str || "").match(
              /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i
            );
            if (!m) return null;
            return {
              r: Number(m[1]),
              g: Number(m[2]),
              b: Number(m[3]),
              a: m[4] === undefined ? 1 : Number(m[4]),
            };
          };
          const compositeOver = (fg, bg) => {
            const a = fg.a ?? 1;
            return {
              r: fg.r * a + bg.r * (1 - a),
              g: fg.g * a + bg.g * (1 - a),
              b: fg.b * a + bg.b * (1 - a),
              a: 1,
            };
          };
          const effectiveBg = (el) => {
            const chain = [];
            let cur = el;
            while (cur && cur.nodeType === 1) {
              const bg = parseRgba(getComputedStyle(cur).backgroundColor);
              if (bg && bg.a > 0) chain.unshift(bg);
              cur = cur.parentElement;
            }
            let acc =
              document.documentElement.getAttribute("data-theme") === "dark"
                ? { r: 17, g: 19, b: 23, a: 1 }
                : { r: 255, g: 255, b: 255, a: 1 };
            for (const layer of chain) {
              acc = compositeOver(layer, acc);
            }
            return acc;
          };
          const relLum = ({ r, g, b }) => {
            const toLin = (c) => {
              const s = c / 255;
              return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            };
            return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
          };
          const measure = (selector) => {
            const el = document.querySelector(selector);
            if (!el) throw new Error(`Missing contrast target: ${selector}`);
            const bg = effectiveBg(el);
            const rawFg = parseRgba(getComputedStyle(el).color);
            const fg = rawFg.a < 1 ? compositeOver(rawFg, bg) : rawFg;
            const l1 = relLum(fg);
            const l2 = relLum(bg);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          };

          const selectors = [
            ".sidebar-label",
            ".sidebar-meta-title",
            ".credits-pill",
            ".badge-accent",
            ".btn-tinted",
            ".composer-ref-badge",
          ];
          const ratios = {};
          for (const sel of selectors) {
            ratios[sel] = measure(sel);
          }
          return {
            theme: document.documentElement.getAttribute("data-theme"),
            ratios,
          };
        });

      const lightContrast = await measureContrastAll();
      assert.equal(lightContrast.theme, "light");
      for (const [sel, ratio] of Object.entries(lightContrast.ratios)) {
        assert.ok(ratio >= 4.5, `Light theme ${sel} contrast must be >= 4.5 (got ${ratio.toFixed(2)})`);
      }

      await page.evaluate(() => {
        window.__pushHostContext({ theme: "dark", styles: { variables: {} } });
      });
      await page.waitForTimeout(100);

      const darkContrast = await measureContrastAll();
      assert.equal(darkContrast.theme, "dark");
      for (const [sel, ratio] of Object.entries(darkContrast.ratios)) {
        assert.ok(ratio >= 4.5, `Dark theme ${sel} contrast must be >= 4.5 (got ${ratio.toFixed(2)})`);
      }

      assert.deepEqual(errors, []);
      await context.close();
    }

    // 9b & 9c. Modal Escape stacking, Enter submission (#dir-new-folder-input, #save-copy-input, #lightbox-save-copy-input), and Lightbox Prev/Next + Arrow navigation
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const errors = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
      });
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

      await page.goto(server.url);
      await page.exposeFunction("__handleToolCall", async (name, args) => {
        if (name === "get_state") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
              account: { email: "hycerlance@gmail.com", credits: 1050, recaptchaReady: true },
              settings: {
                flowUrl: "https://flow.google.com",
                proxyServer: "",
                defaultMode: "image",
                defaultImageModel: "Nano Banana 2.1",
                defaultVideoModel: "Veo 3.1 - Lite",
                defaultAspectRatio: "16:9",
                defaultCount: 1,
                maxCreditsPerJob: 100,
                outputDir: "/tmp/flow-outputs",
              },
              jobs: [
                {
                  id: "job_nav_1",
                  mode: "image",
                  prompt: "第一组画廊图片",
                  model: "Nano Banana 2.1",
                  aspectRatio: "16:9",
                  count: 2,
                  status: "completed",
                  outputs: [
                    { path: "/tmp/flow-outputs/m3_1.png", filename: "m3_1.png", mimeType: "image/png", exists: true },
                    { path: "/tmp/flow-outputs/m3_missing.png", filename: "m3_missing.png", mimeType: "image/png", exists: false },
                    { path: "/tmp/flow-outputs/m3_2.png", filename: "m3_2.png", mimeType: "image/png", exists: true },
                  ],
                  createdAt: "2026-12-08T01:00:00.000Z",
                },
                {
                  id: "job_nav_2",
                  mode: "video",
                  prompt: "第三项画廊视频",
                  model: "Veo 3.1 - Lite",
                  aspectRatio: "16:9",
                  duration: 8,
                  resolution: "720p",
                  count: 1,
                  status: "completed",
                  outputs: [
                    { path: "/tmp/flow-outputs/m3_3.mp4", filename: "m3_3.mp4", mimeType: "video/mp4", exists: true },
                  ],
                  createdAt: "2026-12-08T01:05:00.000Z",
                },
              ],
              outputDir: "/tmp/flow-outputs",
            },
          };
        }
        if (name === "flow_list_models") return defaultModelsResponse();
        if (name === "get_media_preview") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              path: args.path,
              mimeType: args.path.endsWith(".mp4") ? "video/mp4" : "image/png",
              previewable: true,
              dataUrl: args.path.endsWith(".mp4") ? TINY_VIDEO_DATA_URL : TINY_PNG_DATA_URL,
            },
          };
        }
        if (name === "browse_directories") {
          const basePath = args.path || "/tmp/flow-outputs";
          const nextPath = args.createFolder ? `${basePath}/${args.createFolder}` : basePath;
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              ok: true,
              currentPath: nextPath,
              parentPath: "/tmp",
              shortcuts: [{ label: "输出目录", path: "/tmp/flow-outputs" }],
              directories: [{ name: "exports", path: `${nextPath}/exports` }],
            },
          };
        }
        if (name === "save_media_copy") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: { ok: true, savedPath: args.targetPath || "/home/hycer/Downloads/copy.png" },
          };
        }
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      });

      await page.evaluate(() => window.__mountStudio());
      const frame = page.frameLocator("#studio-frame");
      const frameHandle = await page.$("#studio-frame");
      const contentFrame = await frameHandle.contentFrame();

      await frame.locator("img[alt='m3_1.png']").waitFor({ state: "visible" });

      // Modal stacking & Escape order: #settings-drawer -> #dir-browser-modal -> Escape closes #dir-browser-modal first -> Escape closes #settings-drawer
      await frame.locator("#btn-sidebar-settings").click();
      await frame.locator("#settings-drawer").waitFor({ state: "visible" });
      await frame.locator("#btn-browse-outdir").click();
      await frame.locator("#dir-browser-modal").waitFor({ state: "visible" });

      const zOrder = await contentFrame.evaluate(() => ({
        settingsZ: Number(getComputedStyle(document.getElementById("settings-modal-backdrop")).zIndex),
        dirZ: Number(getComputedStyle(document.getElementById("dir-browser-backdrop")).zIndex),
      }));
      assert.ok(zOrder.dirZ > zOrder.settingsZ, `Dir browser z-index (${zOrder.dirZ}) must exceed Settings (${zOrder.settingsZ})`);

      await page.keyboard.press("Escape");
      await frame.locator("#dir-browser-modal").waitFor({ state: "detached" });
      assert.equal(await frame.locator("#settings-drawer").isVisible(), true, "First Escape must close #dir-browser-modal while keeping #settings-drawer open");

      await page.keyboard.press("Escape");
      await frame.locator("#settings-drawer").waitFor({ state: "detached" });

      // Enter key submission in #dir-new-folder-input
      await frame.locator("#btn-sidebar-settings").click();
      await frame.locator("#btn-browse-outdir").click();
      await frame.locator("#dir-new-folder-input").waitFor({ state: "visible" });
      await frame.locator("#dir-new-folder-input").fill("enter_created_folder");
      await frame.locator("#dir-new-folder-input").press("Enter");
      await frame.locator(".dir-current-path").getByText("enter_created_folder").waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await frame.locator("#dir-browser-modal").waitFor({ state: "detached" });
      await page.keyboard.press("Escape");
      await frame.locator("#settings-drawer").waitFor({ state: "detached" });

      // Hover card -> download button opens directory browser modal for choosing local save folder
      await frame.locator("[data-media-path='/tmp/flow-outputs/m3_1.png']").hover();
      await frame.locator("[data-download-media='/tmp/flow-outputs/m3_1.png']").click();
      await frame.locator("#dir-browser-modal").waitFor({ state: "visible" });
      await frame.locator("#btn-dir-confirm").click();
      await frame.locator("#dir-browser-modal").waitFor({ state: "detached" });

      // Lightbox Prev/Next & ArrowLeft/ArrowRight navigation (3 existing items, excluding missing item)
      await frame.locator("[data-lightbox-path='/tmp/flow-outputs/m3_1.png']").first().click();
      await frame.locator("#lightbox-modal").waitFor({ state: "visible" });
      assert.equal(await frame.locator(".lightbox-counter").innerText(), "1 / 3");
      assert.equal(await frame.locator("#btn-lightbox-prev").isDisabled(), true);
      assert.equal(await frame.locator("#btn-lightbox-next").isDisabled(), false);
      assert.equal(await frame.locator("#lightbox-modal").getAttribute("data-lightbox-modal-path"), "/tmp/flow-outputs/m3_1.png");

      await frame.locator("#btn-lightbox-next").click();
      assert.equal(await frame.locator(".lightbox-counter").innerText(), "2 / 3");
      assert.equal(await frame.locator("#btn-lightbox-prev").isDisabled(), false);
      assert.equal(await frame.locator("#btn-lightbox-next").isDisabled(), false);
      assert.equal(await frame.locator("#lightbox-modal").getAttribute("data-lightbox-modal-path"), "/tmp/flow-outputs/m3_2.png");

      await page.keyboard.press("ArrowRight");
      assert.equal(await frame.locator(".lightbox-counter").innerText(), "3 / 3");
      assert.equal(await frame.locator("#btn-lightbox-next").isDisabled(), true);
      assert.equal(await frame.locator("#lightbox-modal").getAttribute("data-lightbox-modal-path"), "/tmp/flow-outputs/m3_3.mp4");

      // ArrowLeft inside #lightbox-save-copy-input must NOT navigate away; Enter must trigger save_media_copy
      await frame.locator("#lightbox-save-copy-input").focus();
      await frame.locator("#lightbox-save-copy-input").fill("/tmp/exports/enter_lightbox.mp4");
      await page.keyboard.press("ArrowLeft");
      assert.equal(await frame.locator("#lightbox-modal").getAttribute("data-lightbox-modal-path"), "/tmp/flow-outputs/m3_3.mp4");
      await frame.locator("#lightbox-save-copy-input").press("Enter");
      await frame.locator(".alert-banner").getByText("/tmp/exports/enter_lightbox.mp4").waitFor({ state: "visible" });

      // Blur input and navigate back cleanly with ArrowLeft
      await frame.locator(".lightbox-counter").click();
      await page.keyboard.press("ArrowLeft");
      assert.equal(await frame.locator(".lightbox-counter").innerText(), "2 / 3");
      assert.equal(await frame.locator("#lightbox-modal").getAttribute("data-lightbox-modal-path"), "/tmp/flow-outputs/m3_2.png");
      await page.keyboard.press("ArrowLeft");
      assert.equal(await frame.locator(".lightbox-counter").innerText(), "1 / 3");
      assert.equal(await frame.locator("#lightbox-modal").getAttribute("data-lightbox-modal-path"), "/tmp/flow-outputs/m3_1.png");

      await page.keyboard.press("Escape");
      await frame.locator("#lightbox-modal").waitFor({ state: "detached" });

      const calls = await page.evaluate(() => window.__mcpCalls);
      assert.ok(
        calls.some(
          (c) =>
            c.method === "tools/call" &&
            c.params?.name === "browse_directories" &&
            c.params?.arguments?.createFolder === "enter_created_folder"
        ),
        "Enter in #dir-new-folder-input must call browse_directories with createFolder"
      );
      assert.ok(
        calls.some(
          (c) =>
            c.method === "tools/call" &&
            c.params?.name === "save_media_copy" &&
            c.params?.arguments?.sourcePath === "/tmp/flow-outputs/m3_1.png"
        ),
        "Directory browser download confirm must call save_media_copy for m3_1.png"
      );
      assert.ok(
        calls.some(
          (c) =>
            c.method === "tools/call" &&
            c.params?.name === "save_media_copy" &&
            c.params?.arguments?.targetPath === "/tmp/exports/enter_lightbox.mp4"
        ),
        "Enter in #lightbox-save-copy-input must call save_media_copy"
      );

      assert.deepEqual(errors, []);
      await context.close();
    }

    // 9d. Narrow (360x780, 380x780) & Wide (1280x800) layout invariants in BOTH light and dark themes
    for (const vp of [
      { width: 360, height: 780 },
      { width: 380, height: 780 },
      { width: 1280, height: 800 },
    ]) {
      for (const theme of ["light", "dark"]) {
        const context = await browser.newContext({ viewport: vp });
        const page = await context.newPage();
        const errors = [];
        page.on("console", (msg) => {
          if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
        });
        page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

        await page.goto(server.url);
        await page.exposeFunction("__handleToolCall", async (name, args) => {
          if (name === "get_state") {
            return {
              content: [{ type: "text", text: "ok" }],
              structuredContent: {
                auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
                account: { email: "hycerlance@gmail.com", credits: 1050, recaptchaReady: true },
                jobs: [
                  {
                    id: "job_layout_run",
                    mode: "video",
                    prompt: "窄宽屏布局验证进行中任务",
                    model: "Veo 3.1 - Quality",
                    aspectRatio: "16:9",
                    duration: 8,
                    resolution: "720p",
                    count: 1,
                    status: "running",
                    progress: { stage: "generating", percent: 60, message: "正在渲染…" },
                    outputs: [],
                    createdAt: "2026-12-08T01:10:00.000Z",
                  },
                  {
                    id: "job_layout_done",
                    mode: "image",
                    prompt: "窄宽屏布局验证图片卡片",
                    model: "Nano Banana 2.1",
                    aspectRatio: "16:9",
                    count: 1,
                    status: "completed",
                    outputs: [
                      { path: "/tmp/flow-outputs/layout_1.png", filename: "layout_1.png", mimeType: "image/png", exists: true },
                    ],
                    createdAt: "2026-12-08T01:00:00.000Z",
                  },
                ],
              },
            };
          }
          if (name === "flow_list_models") return defaultModelsResponse();
          if (name === "get_media_preview") {
            return {
              content: [{ type: "text", text: "ok" }],
              structuredContent: { path: args.path, mimeType: "image/png", previewable: true, dataUrl: TINY_PNG_DATA_URL },
            };
          }
          return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
        });

        await page.evaluate((tName) => {
          window.__setMockConfig({
            capabilities: { message: {}, openLinks: {}, serverTools: {} },
            context: { theme: tName, styles: { variables: {} } },
          });
          window.__mountStudio();
        }, theme);

        const frame = page.frameLocator("#studio-frame");
        const frameHandle = await page.$("#studio-frame");
        const contentFrame = await frameHandle.contentFrame();

        await frame.locator("img[alt='layout_1.png']").waitFor({ state: "visible" });

        // Topbar compactness at narrow viewports + main stage invariants
        const topbarHeight = await contentFrame.evaluate(
          () => document.querySelector(".studio-topbar")?.getBoundingClientRect().height || 999
        );
        if (vp.width <= 380) {
          assert.ok(
            topbarHeight <= 88,
            `${vp.width}x${vp.height} ${theme}: .studio-topbar height (${topbarHeight}px) must be <= 88px`
          );
        }

        const baseInv = await inspectFrameInvariants(contentFrame);
        assert.equal(baseInv.overflowX, false, `${vp.width}x${vp.height} ${theme} main overflowX`);
        assert.deepEqual(baseInv.overlaps, [], `${vp.width}x${vp.height} ${theme} main button overlaps`);

        // Params popover (image & video)
        await frame.locator("#btn-popover-params").click();
        await frame.locator("#composer-popover").waitFor({ state: "visible" });
        const imgPopInv = await inspectFrameInvariants(contentFrame);
        assert.equal(imgPopInv.overflowX, false, `${vp.width}x${vp.height} ${theme} image params overflowX`);
        assert.equal(imgPopInv.popoverOutOfBounds, null, `${vp.width}x${vp.height} ${theme} image params clipped`);

        await frame.locator("#mode-video").click();
        const vidPopInv = await inspectFrameInvariants(contentFrame);
        assert.equal(vidPopInv.overflowX, false, `${vp.width}x${vp.height} ${theme} video params overflowX`);
        assert.equal(vidPopInv.popoverOutOfBounds, null, `${vp.width}x${vp.height} ${theme} video params clipped`);
        await frame.locator("#btn-close-popover").click();

        // Refs popover
        await frame.locator("#btn-popover-refs").click();
        await frame.locator("#composer-popover").waitFor({ state: "visible" });
        const refsPopInv = await inspectFrameInvariants(contentFrame);
        assert.equal(refsPopInv.overflowX, false, `${vp.width}x${vp.height} ${theme} refs popover overflowX`);
        assert.equal(refsPopInv.popoverOutOfBounds, null, `${vp.width}x${vp.height} ${theme} refs popover clipped`);
        await frame.locator("#btn-close-popover").click();

        assert.deepEqual(errors, []);
        await context.close();
      }
    }

    // 9e. Gate 2 Challenger fixes: 320x640 topbar non-overlap, 360x780 long video filename & 16:9 badge bounds, and dir-browser breadcrumb root separator
    {
      // (1) 320x640 with credits: 12345
      const ctx320 = await browser.newContext({ viewport: { width: 320, height: 640 } });
      const page320 = await ctx320.newPage();
      const errors320 = [];
      page320.on("console", (msg) => {
        if (msg.type() === "error") errors320.push(`console.error: ${msg.text()}`);
      });
      page320.on("pageerror", (err) => errors320.push(`pageerror: ${err.message}`));

      await page320.goto(server.url);
      await page320.exposeFunction("__handleToolCall", (name) => {
        if (name === "get_state") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
              account: { email: "hycerlance@gmail.com", credits: 12345, recaptchaReady: true },
              jobs: [],
            },
          };
        }
        if (name === "flow_list_models") return defaultModelsResponse();
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      });

      await page320.evaluate(() => window.__mountStudio());
      const frame320 = page320.frameLocator("#studio-frame");
      await frame320.locator("#credits-pill").getByText("12,345 积分").waitFor({ state: "visible" });
      const frameHandle320 = await page320.$("#studio-frame");
      const contentFrame320 = await frameHandle320.contentFrame();

      const topbar320 = await contentFrame320.evaluate(() => {
        const title = document.querySelector(".brand-title");
        const pill = document.getElementById("credits-pill");
        const docEl = document.documentElement;
        const tr = title.getBoundingClientRect();
        const pr = pill.getBoundingClientRect();
        return {
          titleRight: tr.right,
          pillLeft: pr.left,
          docScrollWidth: docEl.scrollWidth,
          docClientWidth: docEl.clientWidth,
        };
      });
      assert.ok(
        topbar320.titleRight <= topbar320.pillLeft,
        `320x640: .brand-title right (${topbar320.titleRight}) must be <= #credits-pill left (${topbar320.pillLeft})`
      );
      assert.ok(
        topbar320.docScrollWidth <= topbar320.docClientWidth,
        `320x640: document scrollWidth (${topbar320.docScrollWidth}) must be <= clientWidth (${topbar320.docClientWidth})`
      );
      assert.deepEqual(errors320, []);
      await ctx320.close();

      // (2) 360x780 long video filename & 16:9 overlay pill + (3) #dir-browser-modal breadcrumb for /home/hycer
      const ctx360 = await browser.newContext({ viewport: { width: 360, height: 780 } });
      const page360 = await ctx360.newPage();
      const errors360 = [];
      page360.on("console", (msg) => {
        if (msg.type() === "error") errors360.push(`console.error: ${msg.text()}`);
      });
      page360.on("pageerror", (err) => errors360.push(`pageerror: ${err.message}`));

      await page360.goto(server.url);
      await page360.exposeFunction("__handleToolCall", (name, args) => {
        if (name === "get_state") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              auth: { status: "logged_in", accountHint: "hycerlance@gmail.com" },
              account: { email: "hycerlance@gmail.com", credits: 1050, recaptchaReady: true },
              settings: {
                flowUrl: "https://flow.google.com",
                proxyServer: "",
                defaultMode: "image",
                defaultImageModel: "Nano Banana 2.1",
                defaultVideoModel: "Veo 3.1 - Lite",
                defaultAspectRatio: "16:9",
                defaultCount: 1,
                maxCreditsPerJob: 100,
                outputDir: "/home/hycer",
              },
              jobs: [
                {
                  id: "job_long_vid",
                  mode: "video",
                  prompt: "长文件名视频卡片窄屏截断与角标验证",
                  model: "Veo 3.1 - Lite",
                  aspectRatio: "16:9",
                  duration: 8,
                  resolution: "720p",
                  count: 1,
                  status: "completed",
                  outputs: [
                    {
                      path: "/tmp/flow-outputs/very_long_output_filename_test_0.mp4",
                      filename: "very_long_output_filename_test_0.mp4",
                      mimeType: "video/mp4",
                      exists: true,
                    },
                  ],
                  createdAt: "2026-12-08T01:20:00.000Z",
                },
              ],
              outputDir: "/home/hycer",
            },
          };
        }
        if (name === "flow_list_models") return defaultModelsResponse();
        if (name === "get_media_preview") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              path: args.path,
              mimeType: "video/mp4",
              previewable: false,
              dataUrl: null,
              reason: "Video larger than 8 MiB; open in side pane instead",
            },
          };
        }
        if (name === "browse_directories") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              ok: true,
              currentPath: "/home/hycer",
              parentPath: "/home",
              shortcuts: [{ label: "主目录", path: "/home/hycer" }],
              directories: [{ name: "Pictures", path: "/home/hycer/Pictures" }],
            },
          };
        }
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      });

      await page360.evaluate(() => window.__mountStudio());
      const frame360 = page360.frameLocator("#studio-frame");
      await frame360.locator(".media-placeholder-title").first().waitFor({ state: "visible" });
      const frameHandle360 = await page360.$("#studio-frame");
      const contentFrame360 = await frameHandle360.contentFrame();

      const cardMetrics360 = await contentFrame360.evaluate(() => {
        const wrap = document.querySelector(".gallery-media-wrap");
        const title = document.querySelector(".gallery-media-wrap .media-placeholder-title");
        const caption = document.querySelector(".gallery-media-wrap .gallery-hover-caption");
        const wr = wrap.getBoundingClientRect();
        const tr = title.getBoundingClientRect();
        const cr = caption.getBoundingClientRect();
        return {
          wrapLeft: wr.left,
          wrapRight: wr.right,
          titleLeft: tr.left,
          titleRight: tr.right,
          captionLeft: cr.left,
          captionRight: cr.right,
        };
      });
      assert.ok(
        cardMetrics360.titleLeft >= cardMetrics360.wrapLeft - 1 &&
          cardMetrics360.titleRight <= cardMetrics360.wrapRight + 1,
        `360x780: .media-placeholder-title (${cardMetrics360.titleLeft}..${cardMetrics360.titleRight}) must sit within .gallery-media-wrap (${cardMetrics360.wrapLeft}..${cardMetrics360.wrapRight})`
      );
      assert.ok(
        cardMetrics360.captionLeft >= cardMetrics360.wrapLeft - 1 &&
          cardMetrics360.captionRight <= cardMetrics360.wrapRight + 1,
        `360x780: .gallery-hover-caption (${cardMetrics360.captionLeft}..${cardMetrics360.captionRight}) must sit within .gallery-media-wrap (${cardMetrics360.wrapLeft}..${cardMetrics360.wrapRight})`
      );

      // #dir-browser-modal breadcrumb check for currentPath: "/home/hycer"
      await frame360.locator("#btn-toggle-sidebar").click();
      await frame360.locator("#btn-sidebar-settings").click();
      await frame360.locator("#settings-drawer").waitFor({ state: "visible" });
      await frame360.locator("#btn-browse-outdir").click();
      await frame360.locator("#dir-browser-modal").waitFor({ state: "visible" });
      await frame360.locator(".dir-breadcrumbs .dir-crumb-btn").first().waitFor({ state: "visible" });

      const breadcrumbMetrics = await contentFrame360.evaluate(() => {
        const nav = document.querySelector("#dir-browser-modal .dir-breadcrumbs");
        const children = [...nav.children].map((el) => ({
          className: el.className,
          text: el.textContent.trim(),
        }));
        return {
          fullText: nav.textContent.replace(/\s+/g, " ").trim(),
          children,
        };
      });
      assert.ok(
        !breadcrumbMetrics.fullText.includes("/ /"),
        `.dir-breadcrumbs must not contain duplicate '/ /' (got "${breadcrumbMetrics.fullText}")`
      );
      assert.equal(breadcrumbMetrics.children[0]?.text, "/");
      assert.equal(breadcrumbMetrics.children[1]?.text, "home");
      assert.ok(
        !breadcrumbMetrics.children[1]?.className.includes("dir-crumb-sep"),
        `First child after root '/' crumb must be 'home' without a .dir-crumb-sep between '/' and 'home'`
      );

      assert.deepEqual(errors360, []);
      await ctx360.close();
    }
  });

  // 10. Manual #btn-toggle-theme + localStorage persistence + Host Variable Conflict Guard
  await t.test("Manual #btn-toggle-theme + localStorage persistence + Host Variable Conflict Guard", async () => {
    const darkHostVars = {
      "--color-background-primary": "rgb(14, 17, 23)",
      "--color-background-secondary": "rgb(22, 27, 36)",
      "--color-background-tertiary": "rgb(34, 41, 54)",
      "--color-text-primary": "rgb(240, 244, 248)",
      "--color-border-primary": "rgb(52, 62, 80)",
    };

    const makeMockState = () => ({
      auth: { status: "logged_in", accountHint: "studio.user@example.com" },
      account: { email: "studio.user@example.com", credits: 1240, recaptchaReady: true },
      jobs: [
        {
          id: "job_theme_run",
          mode: "video",
          prompt: "主题冲突守护测试进行中任务",
          model: "Veo 3.1 - Lite",
          aspectRatio: "16:9",
          duration: 8,
          resolution: "720p",
          count: 1,
          status: "running",
          progress: { stage: "generating", percent: 50, message: "正在渲染…" },
          outputs: [],
          createdAt: "2026-12-08T02:05:00.000Z",
        },
        {
          id: "job_theme_done",
          mode: "image",
          prompt: "主题切换对比度校验作品",
          model: "Nano Banana 2.1",
          aspectRatio: "16:9",
          count: 1,
          status: "completed",
          outputs: [
            { path: "/tmp/flow-outputs/theme_guard_1.png", filename: "theme_guard_1.png", mimeType: "image/png", exists: true },
          ],
          createdAt: "2026-12-08T02:00:00.000Z",
        },
      ],
    });

    const inspectThemeAndContrast = async (contentFrame) =>
      contentFrame.evaluate(() => {
        const parseRgba = (str) => {
          const m = String(str || "").match(
            /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i
          );
          if (!m) return null;
          return {
            r: Number(m[1]),
            g: Number(m[2]),
            b: Number(m[3]),
            a: m[4] === undefined ? 1 : Number(m[4]),
          };
        };
        const compositeOver = (fg, bg) => {
          const a = fg.a ?? 1;
          return {
            r: fg.r * a + bg.r * (1 - a),
            g: fg.g * a + bg.g * (1 - a),
            b: fg.b * a + bg.b * (1 - a),
            a: 1,
          };
        };
        const effectiveBg = (el) => {
          const chain = [];
          let cur = el;
          while (cur && cur.nodeType === 1) {
            const bg = parseRgba(getComputedStyle(cur).backgroundColor);
            if (bg && bg.a > 0) chain.unshift(bg);
            cur = cur.parentElement;
          }
          let acc =
            document.documentElement.getAttribute("data-theme") === "dark"
              ? { r: 17, g: 19, b: 23, a: 1 }
              : { r: 255, g: 255, b: 255, a: 1 };
          for (const layer of chain) {
            acc = compositeOver(layer, acc);
          }
          return acc;
        };
        const relLum = ({ r, g, b }) => {
          const toLin = (c) => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
        };
        const measure = (selector) => {
          const el = document.querySelector(selector);
          if (!el) throw new Error(`Missing contrast target: ${selector}`);
          const bg = effectiveBg(el);
          const rawFg = parseRgba(getComputedStyle(el).color);
          const fg = rawFg.a < 1 ? compositeOver(rawFg, bg) : rawFg;
          const l1 = relLum(fg);
          const l2 = relLum(bg);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };

        const ratios = {};
        for (const sel of [
          "body",
          ".studio-topbar",
          "#studio-sidebar",
          ".sidebar-label",
          ".sidebar-meta-title",
          ".job-card",
          ".credits-pill",
          ".badge-accent",
          ".btn-tinted",
          ".composer-dock",
        ]) {
          ratios[sel] = measure(sel);
        }

        const rootStyle = document.documentElement.style;
        return {
          theme: document.documentElement.getAttribute("data-theme"),
          storedPref: window.localStorage.getItem("gf-studio-theme-pref"),
          inlineHostBgVar: rootStyle.getPropertyValue("--color-background-primary").trim(),
          inlineHostFgVar: rootStyle.getPropertyValue("--color-text-primary").trim(),
          bodyBg: getComputedStyle(document.body).backgroundColor,
          bodyFg: getComputedStyle(document.body).color,
          topbarBg: getComputedStyle(document.querySelector(".studio-topbar")).backgroundColor,
          ratios,
        };
      });

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await page.goto(server.url);
    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return { content: [{ type: "text", text: "ok" }], structuredContent: makeMockState() };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "get_media_preview") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { path: args.path, mimeType: "image/png", previewable: true, dataUrl: TINY_PNG_DATA_URL },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate((vars) => {
      window.__setMockConfig({
        capabilities: { message: {}, openLinks: {}, serverTools: {} },
        context: { theme: "dark", styles: { variables: vars } },
      });
      window.__mountStudio();
    }, darkHostVars);

    const frame = page.frameLocator("#studio-frame");
    await frame.locator("img[alt='theme_guard_1.png']").waitFor({ state: "visible" });
    await frame.locator("#sidebar-filter-queue").click();
    await frame.locator("#active-queue-section .badge-accent").first().waitFor({ state: "visible" });
    const frameHandle = await page.$("#studio-frame");
    const contentFrame = await frameHandle.contentFrame();

    const initialDark = await inspectThemeAndContrast(contentFrame);
    assert.equal(initialDark.theme, "dark");
    assert.equal(initialDark.bodyBg, "rgb(14, 17, 23)");
    for (const [sel, ratio] of Object.entries(initialDark.ratios)) {
      assert.ok(ratio >= 4.5, `Initial dark ${sel} contrast >= 4.5 (got ${ratio.toFixed(2)})`);
    }

    // Click #btn-toggle-theme -> manual light override strips conflicting dark host CSS vars
    await frame.locator("#btn-toggle-theme").click();
    await contentFrame.waitForFunction(() => document.documentElement.getAttribute("data-theme") === "light");
    await page.waitForTimeout(100);

    const manualLight = await inspectThemeAndContrast(contentFrame);
    assert.equal(manualLight.theme, "light");
    assert.equal(manualLight.storedPref, "light");
    assert.equal(manualLight.inlineHostBgVar, "", "Conflicting dark host bg var must be stripped");
    assert.equal(manualLight.inlineHostFgVar, "", "Conflicting dark host fg var must be stripped");
    assert.notEqual(manualLight.bodyBg, initialDark.bodyBg);
    assert.notEqual(manualLight.topbarBg, initialDark.topbarBg);
    for (const [sel, ratio] of Object.entries(manualLight.ratios)) {
      assert.ok(ratio >= 4.5, `Manual light ${sel} contrast >= 4.5 (got ${ratio.toFixed(2)})`);
    }

    // Open new page in same context (persisted localStorage) with same dark host getHostContext()
    const pageReloaded = await context.newPage();
    pageReloaded.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    pageReloaded.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await pageReloaded.goto(server.url);
    await pageReloaded.exposeFunction("__handleToolCall", (name, args) => {
      if (name === "get_state") {
        return { content: [{ type: "text", text: "ok" }], structuredContent: makeMockState() };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "get_media_preview") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { path: args.path, mimeType: "image/png", previewable: true, dataUrl: TINY_PNG_DATA_URL },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await pageReloaded.evaluate((vars) => {
      window.__setMockConfig({
        capabilities: { message: {}, openLinks: {}, serverTools: {} },
        context: { theme: "dark", styles: { variables: vars } },
      });
      window.__mountStudio();
    }, darkHostVars);

    const frame2 = pageReloaded.frameLocator("#studio-frame");
    await frame2.locator("img[alt='theme_guard_1.png']").waitFor({ state: "visible" });
    await frame2.locator("#sidebar-filter-queue").click();
    await frame2.locator("#active-queue-section .badge-accent").first().waitFor({ state: "visible" });
    const frameHandle2 = await pageReloaded.$("#studio-frame");
    const contentFrame2 = await frameHandle2.contentFrame();

    const reloadedLight = await inspectThemeAndContrast(contentFrame2);
    assert.equal(reloadedLight.theme, "light", "Persisted localStorage manual light pref must win on reload");
    assert.equal(reloadedLight.storedPref, "light");
    assert.equal(reloadedLight.inlineHostBgVar, "");
    for (const [sel, ratio] of Object.entries(reloadedLight.ratios)) {
      assert.ok(ratio >= 4.5, `Reloaded light ${sel} contrast >= 4.5 (got ${ratio.toFixed(2)})`);
    }

    // Live onhostcontextchanged: light -> dark with variables overrides manual pref back to host dark
    await pageReloaded.evaluate(() => {
      window.__pushHostContext({ theme: "light", styles: { variables: {} } });
    });
    await pageReloaded.waitForTimeout(80);
    const liveLight = await inspectThemeAndContrast(contentFrame2);
    assert.equal(liveLight.theme, "light");
    assert.equal(liveLight.storedPref, null, "Live host theme change clears manual localStorage override");
    assert.equal(liveLight.inlineHostBgVar, "", "Live host light theme must strip stale dark host bg variable");
    assert.equal(liveLight.inlineHostFgVar, "", "Live host light theme must strip stale dark host fg variable");
    assert.notEqual(liveLight.bodyBg, initialDark.bodyBg, "Live host light theme bodyBg must differ from dark bodyBg");
    assert.notEqual(liveLight.topbarBg, initialDark.topbarBg, "Live host light theme topbarBg must differ from dark topbarBg");
    for (const [sel, ratio] of Object.entries(liveLight.ratios)) {
      assert.ok(ratio >= 4.5, `Live light ${sel} contrast >= 4.5 (got ${ratio.toFixed(2)})`);
    }

    await pageReloaded.evaluate((vars) => {
      window.__pushHostContext({ theme: "dark", styles: { variables: vars } });
    }, darkHostVars);
    await pageReloaded.waitForTimeout(80);
    const liveDark = await inspectThemeAndContrast(contentFrame2);
    assert.equal(liveDark.theme, "dark");
    assert.equal(liveDark.storedPref, null);
    assert.equal(liveDark.bodyBg, "rgb(14, 17, 23)");
    for (const [sel, ratio] of Object.entries(liveDark.ratios)) {
      assert.ok(ratio >= 4.5, `Live dark ${sel} contrast >= 4.5 (got ${ratio.toFixed(2)})`);
    }

    assert.deepEqual(errors, []);
    await context.close();
  });

  // 11. Project switcher & multi-select batch download/delete flows
  await t.test("Project switcher (refresh, select, create, sync) & multi-select batch download/delete", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await page.goto(server.url);

    let projectsState = [{ id: "proj_1", title: "Project One" }];
    let activeProjectId = "proj_1";
    let activeProjectTitle = "Project One";
    let jobsState = [
      {
        id: "job_b_img",
        mode: "image",
        prompt: "批量测试图片任务",
        model: "Nano Banana 2.1",
        aspectRatio: "16:9",
        count: 2,
        status: "completed",
        outputs: [
          { path: "/tmp/flow-outputs/batch_1.png", filename: "batch_1.png", mimeType: "image/png", exists: true },
          { path: "/tmp/flow-outputs/batch_2.png", filename: "batch_2.png", mimeType: "image/png", exists: true },
        ],
        createdAt: "2026-12-08T02:00:00.000Z",
      },
      {
        id: "job_b_vid",
        mode: "video",
        prompt: "批量测试视频任务",
        model: "Veo 3.1 - Lite",
        aspectRatio: "16:9",
        duration: 8,
        resolution: "720p",
        count: 1,
        status: "completed",
        outputs: [
          { path: "/tmp/flow-outputs/batch_3.mp4", filename: "batch_3.mp4", mimeType: "video/mp4", exists: true },
        ],
        createdAt: "2026-12-08T02:01:00.000Z",
      },
    ];

    const buildAccountState = () => ({
      email: "studio.user@example.com",
      credits: 1240,
      recaptchaReady: true,
      activeProjectId,
      activeProjectTitle,
      projects: projectsState,
    });

    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            auth: { status: "logged_in", accountHint: "studio.user@example.com" },
            account: buildAccountState(),
            settings: {
              flowUrl: "https://flow.google.com",
              defaultMode: "image",
              defaultImageModel: "Nano Banana 2.1",
              defaultVideoModel: "Veo 3.1 - Lite",
              defaultAspectRatio: "16:9",
              defaultCount: 1,
              outputDir: "/tmp/flow-outputs",
            },
            jobs: jobsState,
            outputDir: "/tmp/flow-outputs",
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "get_media_preview") {
        if (args.path.endsWith(".mp4")) {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              path: args.path,
              mimeType: "video/mp4",
              previewable: Boolean(args.includeVideoDataUrl),
              dataUrl: args.includeVideoDataUrl ? TINY_VIDEO_DATA_URL : null,
            },
          };
        }
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { path: args.path, mimeType: "image/png", previewable: true, dataUrl: TINY_PNG_DATA_URL },
        };
      }
      if (name === "flow_list_projects") {
        projectsState = [
          { id: "proj_1", title: "Project One" },
          { id: "proj_2", title: "Project Two" },
        ];
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            projects: projectsState,
            state: { account: buildAccountState() },
          },
        };
      }
      if (name === "flow_select_project") {
        activeProjectId = args.projectId;
        activeProjectTitle =
          projectsState.find((p) => p.id === args.projectId)?.title || args.projectId;
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            activeProjectId,
            activeProjectTitle,
            state: { account: buildAccountState() },
          },
        };
      }
      if (name === "flow_create_project") {
        const title = args.title || "New Project";
        projectsState = [{ id: "proj_3", title }, ...projectsState];
        activeProjectId = "proj_3";
        activeProjectTitle = title;
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            activeProjectId,
            activeProjectTitle,
            state: { account: buildAccountState() },
          },
        };
      }
      if (name === "update_settings") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, settings: args },
        };
      }
      if (name === "flow_sync_project_media") {
        await new Promise((r) => setTimeout(r, 320));
        jobsState = [
          {
            id: "sync_media_1",
            mode: "image",
            prompt: "同步自 Google Flow 的图片",
            model: "Flow Image (Synced)",
            aspectRatio: "16:9",
            count: 1,
            projectId: activeProjectId,
            status: "completed",
            outputs: [
              { path: "/tmp/flow-outputs/synced_1.png", filename: "synced_1.png", mimeType: "image/png", exists: true },
            ],
            createdAt: "2026-12-08T02:05:00.000Z",
          },
          ...jobsState,
        ];
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            syncedCount: 1,
            skippedCount: 0,
            failedCount: 0,
            state: { jobs: jobsState },
          },
        };
      }
      if (name === "browse_directories") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            currentPath: "/tmp/flow-exports",
            parentPath: "/tmp",
            shortcuts: [{ label: "导出目录", path: "/tmp/flow-exports" }],
            directories: [],
          },
        };
      }
      if (name === "save_media_copy") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            savedPath: args.targetPath || `/tmp/flow-exports/${path.basename(args.sourcePath)}`,
          },
        };
      }
      if (name === "delete_media") {
        await new Promise((r) => setTimeout(r, 90));
        jobsState = jobsState
          .map((j) =>
            j.id === args.jobId || !args.jobId
              ? { ...j, outputs: (j.outputs || []).filter((o) => o.path !== args.path) }
              : j
          )
          .filter((j) => !(j.status === "completed" && j.outputs.length === 0));
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            deleted: true,
            deletedFile: true,
            state: { jobs: jobsState },
          },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");

    await frame.locator("img[alt='batch_1.png']").waitFor({ state: "visible" });
    assert.equal(await frame.locator("#project-select").getAttribute("data-current-project-id"), "proj_1");

    // 1. Refresh projects -> open custom themed project dropdown -> select proj_2 -> create proj_3 -> sync project media
    await frame.locator("#btn-sidebar-refresh-projects").click();
    await frame.locator("#project-select").click();
    await frame.locator("#project-select-menu [data-select-project='proj_2']").waitFor({ state: "visible" });
    await frame.locator("#project-select-menu [data-select-project='proj_2']").click();
    await frame.locator(".alert-banner").getByText("Project Two").waitFor({ state: "visible" });
    assert.equal(await frame.locator("#project-select").getAttribute("data-current-project-id"), "proj_2");

    await frame.locator("#btn-sidebar-new-project").click();
    await frame.locator("#create-project-modal").waitFor({ state: "visible" });
    await frame.locator("#new-project-title-input").fill("Autumn Campaign");
    await frame.locator("#btn-confirm-create-project").click();
    await frame.locator("#create-project-modal").waitFor({ state: "detached" });
    assert.equal(await frame.locator("#project-select").getAttribute("data-current-project-id"), "proj_3");

    await frame.locator("#btn-sidebar-sync-media").click();
    await frame.locator("#sync-progress-bar").waitFor({ state: "visible" });
    await frame.locator("img[alt='synced_1.png']").waitFor({ state: "visible" });
    await frame.locator("#sync-progress-bar").waitFor({ state: "detached" });
    assert.equal(await frame.locator(".gallery-card").count(), 4);

    // 1b. Verify Flow-style more menu (⋮) opens unclipped with Details, Reuse prompt, Add to prompt, Download, Open in side pane, Delete
    await frame.locator("[data-media-path='/tmp/flow-outputs/batch_1.png']").hover();
    await frame.locator("[data-more-menu='/tmp/flow-outputs/batch_1.png']").click();
    await frame.locator(".gallery-more-menu [data-set-ref='/tmp/flow-outputs/batch_1.png']").waitFor({ state: "visible" });
    await frame.locator(".gallery-more-menu [data-delete-media='/tmp/flow-outputs/batch_1.png']").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await frame.locator(".gallery-more-menu").waitFor({ state: "detached" });

    // 1c. Verify Language switching (简体中文 -> English -> 简体中文) via custom themed Settings dropdown
    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#cfg-language").click();
    await frame.locator("#cfg-language-menu [data-select-option='en']").click();
    await frame.locator("#btn-save-settings").click();
    await frame.locator("#settings-drawer").waitFor({ state: "detached" });
    assert.equal((await frame.locator("#btn-sidebar-settings").innerText()).trim(), "Settings");
    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#cfg-language").click();
    await frame.locator("#cfg-language-menu [data-select-option='zh-CN']").click();
    await frame.locator("#btn-save-settings").click();
    await frame.locator("#settings-drawer").waitFor({ state: "detached" });
    assert.equal((await frame.locator("#btn-sidebar-settings").innerText()).trim(), "设置");

    // 2. Multi-select: select all -> clear -> select all -> batch download -> batch delete
    await frame.locator("#btn-toggle-multiselect").click();
    await frame.locator("#btn-select-all-media").waitFor({ state: "visible" });
    await frame.locator("#btn-select-all-media").click();
    await frame.locator("#btn-batch-download").getByText("批量下载 (4)").waitFor({ state: "visible" });
    await frame.locator("#btn-batch-delete").getByText("批量删除 (4)").waitFor({ state: "visible" });

    await frame.locator("#btn-clear-selected-media").click();
    assert.equal(await frame.locator("#btn-batch-download").isDisabled(), true);

    await frame.locator("#btn-select-all-media").click();
    await frame.locator("#btn-batch-download").click();
    await frame.locator("#dir-browser-modal").waitFor({ state: "visible" });
    await frame.locator("#btn-dir-confirm").click();
    await frame.locator("#dir-browser-modal").waitFor({ state: "detached" });
    await frame.locator(".alert-banner").getByText(/4/).waitFor({ state: "visible" });

    await frame.locator("#btn-batch-delete").click();
    await frame.locator("#confirm-modal").waitFor({ state: "visible" });
    await frame.locator("#btn-confirm-ok").click();
    await frame.locator("#confirm-modal").waitFor({ state: "detached" });
    // Only batch-delete button shows loading text & deleting cards show frosted loading overlay
    await frame.locator("#btn-batch-delete").getByText("删除中…").waitFor({ state: "visible" });
    await frame.locator(".gallery-deleting-overlay").first().waitFor({ state: "visible" });
    const batchDownloadDuringDelete = (await frame.locator("#btn-batch-download").innerText()).trim();
    assert.ok(
      !batchDownloadDuringDelete.includes("下载中"),
      `Batch download button must NOT enter loading state during batch delete (got "${batchDownloadDuringDelete}")`
    );
    await frame.locator(".empty-state").waitFor({ state: "visible" });
    assert.equal(await frame.locator(".gallery-card").count(), 0);
    assert.equal(await frame.locator("#btn-select-all-media").count(), 0);

    const calls = await page.evaluate(() => window.__mcpCalls);
    const toolCalls = calls.filter((c) => c.method === "tools/call").map((c) => c.params);
    assert.ok(toolCalls.some((p) => p.name === "flow_list_projects"));
    assert.ok(toolCalls.some((p) => p.name === "flow_select_project" && p.arguments?.projectId === "proj_2"));
    assert.ok(toolCalls.some((p) => p.name === "flow_create_project" && p.arguments?.title === "Autumn Campaign"));
    assert.ok(toolCalls.some((p) => p.name === "flow_sync_project_media" && p.arguments?.projectId === "proj_3"));
    assert.equal(toolCalls.filter((p) => p.name === "save_media_copy").length, 4);
    assert.equal(toolCalls.filter((p) => p.name === "delete_media").length, 4);

    assert.deepEqual(errors, []);
    await context.close();
  });

  // 12. SettingsModal Flow Budget Guards & Remote GPU Worker (token mask, pre-save test, clear token, shutdown)
  await t.test("SettingsModal Flow Budget Guards & Remote GPU Worker controls", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const errors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await page.goto(server.url);

    let storedSettings = {
      flowUrl: "https://flow.google.com",
      proxyServer: "",
      defaultMode: "image",
      defaultImageModel: "Nano Banana 3",
      defaultVideoModel: "Omni 1.2 Flash",
      defaultAspectRatio: "16:9",
      defaultCount: 1,
      outputDir: "/tmp/flow-outputs",
      language: "zh-CN",
      maxCreditsPerRun: 150,
      minCreditsReserve: 50,
      remoteWorkerUrl: "https://demo-colab.trycloudflare.com",
      remoteWorkerTokenSet: true,
      remoteWorkerTokenMask: "••••8899",
      remoteWorkerAllowedGpus: ["T4", "L4"],
      remoteWorkerMonthlyCuCap: 160,
      remoteWorkerIdleTimeoutMin: 15,
      remoteWorkerMaxSessionMin: 60,
      remoteWorkerReleaseAfterRun: false,
    };

    let remoteLedger = {
      monthKey: "2026-12",
      estimatedCuUsed: 12.5,
      totalRuntimeSec: 9000,
      lastGpuName: "Tesla T4",
      lastHealth: null,
      lastCheckedAt: null,
      lastShutdownAt: null,
    };

    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            auth: { status: "logged_in", accountHint: "studio.user@example.com" },
            account: { email: "studio.user@example.com", credits: 900, recaptchaReady: true, projects: [] },
            settings: storedSettings,
            remoteLedger,
            jobs: [],
            outputDir: "/tmp/flow-outputs",
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "update_settings") {
        const next = { ...storedSettings, ...args };
        if (args.remoteWorkerToken === "") {
          next.remoteWorkerTokenSet = false;
          next.remoteWorkerTokenMask = "";
        } else if (typeof args.remoteWorkerToken === "string" && args.remoteWorkerToken.length > 0) {
          next.remoteWorkerTokenSet = true;
          next.remoteWorkerTokenMask = `••••${args.remoteWorkerToken.slice(-4)}`;
        }
        delete next.remoteWorkerToken;
        storedSettings = next;
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, settings: storedSettings, remoteLedger },
        };
      }
      if (name === "flow_check_remote_worker") {
        const health = {
          ok: true,
          gpuName: "Tesla T4",
          vramTotalGb: 15,
          vramFreeGb: 14.2,
          uptimeSec: 120,
          idleTimeoutSec: 900,
          idleRemainingSec: 780,
          maxSessionSec: 3600,
          capabilities: ["bgm_gen", "video_upscale"],
          activeJobId: null,
        };
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            connected: true,
            gpuAllowed: true,
            cuGuardOk: true,
            health,
            remoteLedger,
            warnings: [],
          },
        };
      }
      if (name === "flow_shutdown_remote_worker") {
        remoteLedger = {
          ...remoteLedger,
          lastHealth: null,
          lastShutdownAt: "2026-12-17T03:00:00.000Z",
        };
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            shuttingDown: true,
            remoteLedger,
            state: { settings: storedSettings, remoteLedger },
          },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");
    const frameHandle = await page.$("#studio-frame");
    const contentFrame = await frameHandle.contentFrame();

    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#settings-drawer").waitFor({ state: "visible" });

    // Verify Toast z-index floats above settings modal & left-tab navigation works cleanly
    const toastStacking = await contentFrame.evaluate(() => {
      const alertSlot = document.getElementById("alert-slot");
      const modalBackdrop = document.getElementById("settings-modal-backdrop");
      const alertStyle = alertSlot ? getComputedStyle(alertSlot) : null;
      const modalStyle = modalBackdrop ? getComputedStyle(modalBackdrop) : null;
      return {
        alertPos: alertStyle?.position || "",
        alertZ: Number(alertStyle?.zIndex || 0),
        modalZ: Number(modalStyle?.zIndex || 0),
      };
    });
    assert.equal(toastStacking.alertPos, "fixed", "Toast #alert-slot must be fixed-positioned");
    assert.ok(
      toastStacking.alertZ > toastStacking.modalZ,
      `Toast z-index (${toastStacking.alertZ}) must sit above modal z-index (${toastStacking.modalZ})`
    );

    // Switch to Budget tab to inspect & edit Flow credit guards
    await frame.locator("#settings-tab-budget").click();
    assert.equal(await frame.locator("#cfg-max-credits").count(), 0, "Legacy #cfg-max-credits must stay absent");
    assert.equal(await frame.locator("#cfg-max-credits-per-run").inputValue(), "150");
    assert.equal(await frame.locator("#cfg-min-credits-reserve").inputValue(), "50");

    // Switch to Remote GPU tab and expand Advanced manual connection to inspect masked token placeholder
    await frame.locator("#settings-tab-remote").click();
    await frame.locator("#settings-remote-worker-section").waitFor({ state: "visible" });
    await frame.locator("#btn-toggle-remote-manual").click();
    assert.equal(await frame.locator("#cfg-remote-worker-token").getAttribute("type"), "password");
    assert.equal(await frame.locator("#cfg-remote-worker-token").inputValue(), "");
    assert.match(
      await frame.locator("#cfg-remote-worker-token").getAttribute("placeholder"),
      /••••8899/
    );

    // Save unrelated setting without touching token -> update_settings MUST NOT send remoteWorkerToken
    await frame.locator("#settings-tab-budget").click();
    await frame.locator("#cfg-max-credits-per-run").fill("220");
    await frame.locator("#btn-save-settings").click();
    await frame.locator("#settings-drawer").waitFor({ state: "detached" });

    // Reopen, switch to Remote GPU tab, expand manual connection, test pre-save connection with unsaved draft URL + token, check T4 VRAM warning, shutdown & clear token
    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#settings-drawer").waitFor({ state: "visible" });
    await frame.locator("#settings-tab-remote").click();
    await frame.locator("#btn-toggle-remote-manual").click();
    await frame.locator("#cfg-remote-worker-url").fill("https://unsaved-draft.trycloudflare.com");
    await frame.locator("#cfg-remote-worker-token").fill("tok_unsaved_4321");
    await frame.locator("#btn-test-remote-worker").click();

    await frame.locator("#settings-remote-worker-section .badge-ok").waitFor({ state: "visible" });
    await frame.locator("#settings-remote-health-summary .wf-node-warn-banner").waitFor({ state: "visible" });

    const inv = await inspectFrameInvariants(contentFrame);
    assert.equal(inv.overflowX, false, "Settings remote section must not cause horizontal overflow");

    await frame.locator("#btn-shutdown-remote-worker").click();
    await frame.locator("#btn-clear-remote-token").click();
    await frame.locator("#btn-save-settings").click();
    await frame.locator("#settings-drawer").waitFor({ state: "detached" });

    const calls = await page.evaluate(() => window.__mcpCalls);
    const toolCalls = calls.filter((c) => c.method === "tools/call").map((c) => c.params);
    const saveCalls = toolCalls.filter((p) => p.name === "update_settings");
    assert.equal(saveCalls.length, 2);
    assert.equal("remoteWorkerToken" in saveCalls[0].arguments, false, "Saving unrelated setting must omit remoteWorkerToken");
    assert.equal(saveCalls[0].arguments.maxCreditsPerRun, 220);
    assert.equal(saveCalls[1].arguments.remoteWorkerToken, "");

    assert.ok(
      toolCalls.some(
        (p) =>
          p.name === "flow_check_remote_worker" &&
          p.arguments?.url === "https://unsaved-draft.trycloudflare.com" &&
          p.arguments?.token === "tok_unsaved_4321"
      ),
      "Test Connection must probe unsaved draft URL + dirty token"
    );
    assert.ok(toolCalls.some((p) => p.name === "flow_shutdown_remote_worker"));

    assert.deepEqual(errors, []);
    await context.close();
  });

  await t.test("auto-update check shows banner & badges, supports details/dismiss/one-click update, and respects opt-out", async () => {
    const context = await browser.newContext({ viewport: { width: 960, height: 760 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await page.goto(server.url);
    await page.evaluate(() => {
      window.__setMockConfig({
        capabilities: { message: {}, openLinks: {}, serverTools: {} },
        context: { theme: "dark", styles: { variables: {} } },
      });
    });

    const storedSettings = {
      flowUrl: "https://flow.google.com",
      proxyServer: "",
      defaultMode: "image",
      defaultImageModel: "Nano Banana 3",
      defaultVideoModel: "Omni 1.2 Flash",
      defaultAspectRatio: "16:9",
      defaultDuration: 8,
      defaultResolution: "720p",
      defaultCount: 1,
      autoTranslatePrompt: true,
      language: "zh-CN",
      browserMode: "headless",
      jobCooldownSec: 10,
      updateChannel: "stable",
      previewBranch: "alpha",
      autoCheckUpdates: true,
      dismissedUpdateKey: "",
      outputDir: "/tmp/out",
    };

    const updatePayload = {
      ok: true,
      checkedAt: "2026-12-25T10:00:00.000Z",
      currentVersion: "1.2.0",
      latestVersion: "1.3.0",
      hasUpdate: true,
      hasVersionUpdate: true,
      hasCommitUpdate: true,
      hasBranchSwitch: false,
      updateSource: "release",
      updateChannel: "stable",
      targetBranch: "main",
      defaultBranch: "main",
      releaseUrl: "https://github.com/LanceHE6/agy-google-flow/releases/tag/v1.3.0",
      releaseNotes: "新增自动更新提醒与一键拉取体验优化",
      repository: "https://github.com/LanceHE6/agy-google-flow",
      isGitRepo: true,
      gitBranch: "main",
      localCommit: "aaaaaaa111",
      localCommitShort: "aaaaaaa",
      remoteCommit: "bbbbbbb222",
      remoteCommitShort: "bbbbbbb",
      updateKey: "stable:main:1.3.0:bbbbbbb",
      dismissed: false,
      cached: false,
      skipped: false,
    };

    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            auth: { status: "logged_in", accountHint: "auto@example.com", lastVerifiedAt: null, notes: "" },
            account: { email: "auto@example.com", credits: 420, activeProjectId: "p1", projects: [{ id: "p1", title: "Demo" }] },
            settings: { ...storedSettings },
            pluginInfo: {
              name: "google-flow",
              version: "1.2.0",
              repository: "https://github.com/LanceHE6/agy-google-flow",
              repoSlug: "LanceHE6/agy-google-flow",
              isGitRepo: true,
              gitBranch: "main",
              localCommitShort: "aaaaaaa",
            },
            jobs: [],
            outputDir: "/tmp/out",
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "check_plugin_update") {
        if (args?.force) {
          storedSettings.dismissedUpdateKey = "";
        }
        return {
          content: [{ type: "text", text: "found" }],
          structuredContent: {
            ...updatePayload,
            dismissed:
              Boolean(storedSettings.dismissedUpdateKey) &&
              storedSettings.dismissedUpdateKey === updatePayload.updateKey,
          },
        };
      }
      if (name === "update_settings") {
        Object.assign(storedSettings, args || {});
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, settings: { ...storedSettings } },
        };
      }
      if (name === "apply_plugin_update") {
        return {
          content: [{ type: "text", text: "updated" }],
          structuredContent: {
            ok: true,
            updated: true,
            currentVersion: "1.3.0",
            currentCommitShort: "bbbbbbb",
            needsReload: true,
            message: "已更新到 v1.3.0 [main] (bbbbbbb)，请刷新 MCP 服务或重启 Antigravity 使新版本生效。",
            pluginInfo: {
              name: "google-flow",
              version: "1.3.0",
              repository: "https://github.com/LanceHE6/agy-google-flow",
              repoSlug: "LanceHE6/agy-google-flow",
              isGitRepo: true,
              gitBranch: "main",
              localCommitShort: "bbbbbbb",
            },
          },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");
    const frameHandle = await page.$("#studio-frame");
    const contentFrame = await frameHandle.contentFrame();

    // 1. Banner & sidebar settings dot appear automatically on launch
    await frame.locator("#plugin-update-banner").waitFor({ state: "visible" });
    await frame.locator("#sidebar-settings-update-dot").waitFor({ state: "visible" });
    assert.match(await frame.locator("#plugin-update-banner").innerText(), /v1\.3\.0/);
    const wideInv = await inspectFrameInvariants(contentFrame);
    assert.equal(wideInv.overflowX, false, "Update banner must not cause horizontal overflow on wide viewport");
    assert.deepEqual(wideInv.overlaps, []);

    // Verify narrow viewport + light theme layout invariants
    await page.setViewportSize({ width: 430, height: 760 });
    await page.evaluate(() => window.__pushHostContext({ theme: "light", styles: { variables: {} } }));
    await frame.locator("#plugin-update-banner").waitFor({ state: "visible" });
    const narrowInv = await inspectFrameInvariants(contentFrame);
    assert.equal(narrowInv.overflowX, false, "Update banner must not cause horizontal overflow on 430px narrow viewport");
    await page.setViewportSize({ width: 960, height: 760 });

    // 2. Clicking Details opens Settings directly on the About & Updates tab with autoCheckUpdates toggle checked
    await frame.locator("#btn-banner-update-details").click();
    await frame.locator("#settings-drawer").waitFor({ state: "visible" });
    await frame.locator("#settings-panel-about").waitFor({ state: "visible" });
    assert.equal(await frame.locator("#settings-tab-about").getAttribute("aria-selected"), "true");
    assert.equal(await frame.locator("#cfg-auto-check-updates").isChecked(), true);
    await frame.locator("#settings-tab-about-update-dot").waitFor({ state: "visible" });
    await frame.locator("#btn-close-settings-drawer").click();
    await frame.locator("#settings-drawer").waitFor({ state: "detached" });

    // 3. Dismissing the banner hides BOTH banner and sidebar settings dot, and persists dismissedUpdateKey
    await frame.locator("#btn-banner-dismiss-update").click();
    await frame.locator("#plugin-update-banner").waitFor({ state: "detached" });
    assert.equal(await frame.locator("#sidebar-settings-update-dot").count(), 0);
    assert.equal(storedSettings.dismissedUpdateKey, "stable:main:1.3.0:bbbbbbb");

    // 4. Manual Check Updates restores the banner, and one-click Update transitions to applied reload prompt without clobbering previewBranch
    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#settings-tab-about").click();
    await frame.locator("#btn-check-update").click();
    await frame.locator("#btn-close-settings-drawer").click();
    await frame.locator("#plugin-update-banner").waitFor({ state: "visible" });

    await frame.locator("#btn-banner-apply-update").click();
    await frame.locator("#plugin-update-banner.is-applied").waitFor({ state: "visible" });
    assert.equal(storedSettings.previewBranch, "alpha", "Stable banner update must NOT overwrite previewBranch with main");
    assert.match(await frame.locator("#plugin-update-banner").innerText(), /v1\.3\.0/);
    assert.equal(await frame.locator("#sidebar-settings-update-dot").count(), 0);

    // On 430px narrow viewport, applied reload guidance text must remain visible (not hidden like releaseNotes)
    await page.setViewportSize({ width: 430, height: 760 });
    await frame.locator("#plugin-update-banner.is-applied .plugin-update-banner-notes").waitFor({ state: "visible" });
    await page.setViewportSize({ width: 960, height: 760 });

    await frame.locator("#btn-banner-close-applied").click();
    await frame.locator("#plugin-update-banner").waitFor({ state: "detached" });

    const calls = await page.evaluate(() => window.__mcpCalls);
    const toolCalls = calls.filter((c) => c.method === "tools/call").map((c) => c.params);
    assert.ok(
      toolCalls.some((p) => p.name === "check_plugin_update" && p.arguments?.auto === true),
      "Mount must invoke automatic background check_plugin_update({ auto: true })"
    );
    assert.ok(
      toolCalls.some((p) => p.name === "apply_plugin_update" && p.arguments?.channel === "stable"),
      "Banner update button must invoke apply_plugin_update"
    );
    assert.deepEqual(errors, []);
    await context.close();

    // 5. Verify opt-out: when autoCheckUpdates=false, mount must NOT invoke check_plugin_update
    const optOutCtx = await browser.newContext({ viewport: { width: 960, height: 760 } });
    const optOutPage = await optOutCtx.newPage();
    await optOutPage.goto(server.url);
    await optOutPage.exposeFunction("__handleToolCall", async (name) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            auth: { status: "logged_in", accountHint: "optout@example.com", lastVerifiedAt: null, notes: "" },
            account: { email: "optout@example.com", credits: 100, activeProjectId: "p1", projects: [] },
            settings: { ...storedSettings, autoCheckUpdates: false },
            jobs: [],
            outputDir: "/tmp/out",
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });
    await optOutPage.evaluate(() => window.__mountStudio());
    const optOutFrame = optOutPage.frameLocator("#studio-frame");
    await optOutFrame.locator("#btn-sidebar-settings").waitFor({ state: "visible" });
    await optOutPage.waitForTimeout(250);
    const optOutCalls = await optOutPage.evaluate(() => window.__mcpCalls);
    assert.equal(
      optOutCalls.some((c) => c.method === "tools/call" && c.params?.name === "check_plugin_update"),
      false,
      "When autoCheckUpdates=false, Studio mount must NOT call check_plugin_update"
    );
    assert.equal(await optOutFrame.locator("#plugin-update-banner").count(), 0);
    await optOutCtx.close();

    // 6. Non-Git install shows GitHub external link button instead of one-click pull button
    const nonGitCtx = await browser.newContext({ viewport: { width: 960, height: 760 } });
    const nonGitPage = await nonGitCtx.newPage();
    await nonGitPage.goto(server.url);
    await nonGitPage.exposeFunction("__handleToolCall", async (name) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            auth: { status: "logged_in", accountHint: "nongit@example.com", lastVerifiedAt: null, notes: "" },
            account: { email: "nongit@example.com", credits: 100, activeProjectId: "p1", projects: [] },
            settings: { ...storedSettings, autoCheckUpdates: true, dismissedUpdateKey: "" },
            pluginInfo: {
              name: "google-flow",
              version: "1.2.0",
              repository: "https://github.com/LanceHE6/agy-google-flow",
              repoSlug: "LanceHE6/agy-google-flow",
              isGitRepo: false,
            },
            jobs: [],
            outputDir: "/tmp/out",
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "check_plugin_update") {
        return {
          content: [{ type: "text", text: "found" }],
          structuredContent: { ...updatePayload, isGitRepo: false },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });
    await nonGitPage.evaluate(() => window.__mountStudio());
    const nonGitFrame = nonGitPage.frameLocator("#studio-frame");
    await nonGitFrame.locator("#plugin-update-banner").waitFor({ state: "visible" });
    await nonGitFrame.locator("#btn-banner-open-repo").waitFor({ state: "visible" });
    assert.equal(await nonGitFrame.locator("#btn-banner-apply-update").count(), 0);
    await nonGitCtx.close();
  });

  await t.test("Gallery scopes preview loading to active project and avoids LRU thrashing/flicker during repeated AI state pushes", async () => {
    const context = await browser.newContext({ viewport: { width: 1100, height: 820 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server.url);

    const activeProjectId = "proj_active";
    const oldProjectId = "proj_archive";
    const projects = [
      { id: activeProjectId, title: "Active Project" },
      { id: oldProjectId, title: "Archive Project" },
    ];

    const activeJobs = Array.from({ length: 18 }, (_, i) => ({
      id: `job_active_${i}`,
      mode: "image",
      prompt: `Active prompt ${i}`,
      projectId: activeProjectId,
      status: "completed",
      outputs: [
        {
          path: `/tmp/flow-outputs/active_${i}.jpg`,
          filename: `active_${i}.jpg`,
          mimeType: "image/jpeg",
          exists: true,
        },
      ],
    }));

    // 40 historical jobs from another project (exceeds MAX_IMAGE_CACHE_ENTRIES = 24)
    const archiveJobs = Array.from({ length: 40 }, (_, i) => ({
      id: `job_archive_${i}`,
      mode: "image",
      prompt: `Archive prompt ${i}`,
      projectId: oldProjectId,
      status: "completed",
      outputs: [
        {
          path: `/tmp/flow-outputs/archive_${i}.jpg`,
          filename: `archive_${i}.jpg`,
          mimeType: "image/jpeg",
          exists: true,
        },
      ],
    }));

    let allJobs = [...activeJobs, ...archiveJobs];
    const previewCalls = [];

    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            auth: { status: "logged_in", accountHint: "hycer@example.com", lastVerifiedAt: null, notes: "" },
            account: {
              email: "hycer@example.com",
              credits: 1000,
              recaptchaReady: true,
              activeProjectId,
              activeProjectTitle: "Active Project",
              projects,
            },
            settings: { autoCheckUpdates: false, language: "zh-CN" },
            jobs: allJobs,
            outputDir: "/tmp/flow-outputs",
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "get_media_preview") {
        previewCalls.push(args.path);
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            path: args.path,
            mimeType: "image/jpeg",
            previewable: true,
            dataUrl: TINY_PNG_DATA_URL,
          },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");

    // Wait for all 18 active project images to load
    await frame.locator("img[alt='active_0.jpg']").waitFor({ state: "visible" });
    await frame.locator("img[alt='active_17.jpg']").waitFor({ state: "visible" });
    await page.waitForTimeout(250);

    // Must NEVER preload images belonging to inactive projects
    const archiveCalls = previewCalls.filter((p) => p.includes("/archive_"));
    assert.equal(archiveCalls.length, 0, "Must not preload previews for inactive projects");
    assert.equal(
      await frame.locator(".gallery-card .media-placeholder").count(),
      0,
      "Active project gallery cards must not fall back to 'click to view' placeholders"
    );

    const callsBeforePushes = previewCalls.length;

    // Simulate repeated AI open_studio pushes + a newly generated image
    for (let round = 0; round < 3; round += 1) {
      await page.evaluate(
        ({ jobsPayload, roundIdx }) => {
          window.__pushToolResult({
            ok: true,
            auth: { status: "logged_in", accountHint: "hycer@example.com" },
            account: {
              email: "hycer@example.com",
              credits: 1000,
              recaptchaReady: true,
              activeProjectId: "proj_active",
              activeProjectTitle: "Active Project",
              projects: [
                { id: "proj_active", title: "Active Project" },
                { id: "proj_archive", title: "Archive Project" },
              ],
            },
            jobs: jobsPayload,
            notice: `AI 状态更新 #${roundIdx + 1}`,
          });
        },
        { jobsPayload: allJobs, roundIdx: round }
      );
      await page.waitForTimeout(120);
    }

    assert.equal(
      previewCalls.length,
      callsBeforePushes,
      "Repeated state pushes for unchanged cached items must not re-fetch previews or thrash cache"
    );
    assert.equal(
      await frame.locator(".gallery-card img").count(),
      18,
      "All 18 active gallery images must remain stably rendered after repeated AI pushes"
    );
    assert.equal(
      await frame.locator(".gallery-card .media-placeholder").count(),
      0,
      "Zero active gallery cards should revert to placeholders after AI pushes"
    );

    assert.deepEqual(errors, []);
    await context.close();
  });

  await t.test("SettingsModal general tab renders cfg-chrome-path cleanly in zh-CN and en without middle dots", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const errors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await page.goto(server.url);

    let storedSettings = {
      flowUrl: "https://flow.google.com",
      proxyServer: "",
      chromeExecutablePath: "",
      defaultMode: "image",
      defaultImageModel: "Nano Banana 3",
      defaultVideoModel: "Omni 1.2 Flash",
      defaultAspectRatio: "16:9",
      defaultCount: 1,
      outputDir: "/tmp/flow-outputs",
      language: "zh-CN",
    };

    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            auth: { status: "logged_in", accountHint: "studio.user@example.com" },
            account: { email: "studio.user@example.com", credits: 900, recaptchaReady: true, projects: [] },
            settings: storedSettings,
            jobs: [],
            outputDir: "/tmp/flow-outputs",
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "browse_directories") {
        if (args?.fileFilter === "executable") {
          return {
            content: [{ type: "text", text: "C:\\Program Files\\Google\\Chrome\\Application" }],
            structuredContent: {
              ok: true,
              currentPath: "C:\\Program Files\\Google\\Chrome\\Application",
              parentPath: "C:\\Program Files\\Google\\Chrome",
              shortcuts: [{ label: "Program Files", path: "C:\\Program Files" }],
              directories: [{ name: "130.0.0.0", path: "C:\\Program Files\\Google\\Chrome\\Application\\130.0.0.0" }],
              files: [
                {
                  name: "chrome.exe",
                  path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
                  size: 3145728,
                },
              ],
            },
          };
        }
        return {
          content: [{ type: "text", text: "/tmp/flow-outputs" }],
          structuredContent: {
            ok: true,
            currentPath: "/tmp/flow-outputs",
            parentPath: "/tmp",
            shortcuts: [],
            directories: [],
          },
        };
      }
      if (name === "update_settings") {
        storedSettings = { ...storedSettings, ...args };
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, settings: storedSettings },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");
    const frameHandle = await page.$("#studio-frame");
    const contentFrame = await frameHandle.contentFrame();

    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#settings-panel-general").waitFor({ state: "visible" });

    const zhCheck = await contentFrame.evaluate(() => {
      const panel = document.getElementById("settings-panel-general");
      const input = document.getElementById("cfg-chrome-path");
      const label = document.querySelector('label[for="cfg-chrome-path"]');
      const browseBtn = document.getElementById("btn-browse-chrome-path");
      return {
        exists: Boolean(input),
        browseExists: Boolean(browseBtn),
        labelText: label?.textContent || "",
        placeholder: input?.getAttribute("placeholder") || "",
        hasMiddleDot: (panel?.textContent || "").includes("·") || (input?.getAttribute("placeholder") || "").includes("·"),
      };
    });
    assert.equal(zhCheck.exists, true);
    assert.equal(zhCheck.browseExists, true);
    assert.equal(zhCheck.labelText, "浏览器路径");
    assert.equal(zhCheck.hasMiddleDot, false);

    // Open executable browser modal in zh-CN and verify title/layer/no middle dots
    await frame.locator("#btn-browse-chrome-path").click();
    await frame.locator("#dir-browser-modal").waitFor({ state: "visible" });
    const zhBrowserCheck = await contentFrame.evaluate(() => {
      const modal = document.getElementById("dir-browser-modal");
      const title = modal?.querySelector(".modal-title")?.textContent || "";
      const dirZ = Number(getComputedStyle(document.getElementById("dir-browser-backdrop")).zIndex);
      const settingsZ = Number(getComputedStyle(document.getElementById("settings-modal-backdrop")).zIndex);
      return {
        title,
        isOnTop: dirZ > settingsZ,
        hasMiddleDot: (modal?.textContent || "").includes("·"),
        hasCreateFolder: Boolean(document.getElementById("dir-new-folder-input")),
      };
    });
    assert.equal(zhBrowserCheck.title, "选择浏览器可执行文件");
    assert.equal(zhBrowserCheck.isOnTop, true);
    assert.equal(zhBrowserCheck.hasMiddleDot, false);
    assert.equal(zhBrowserCheck.hasCreateFolder, false);
    await frame.locator("#btn-close-dir-browser").click();
    await frame.locator("#dir-browser-modal").waitFor({ state: "detached" });
    assert.equal(await frame.locator("#settings-drawer").isVisible(), true);

    // Switch language to English and verify label/placeholder update cleanly
    await frame.locator("#cfg-language").click();
    await frame.locator('#cfg-language-menu [data-select-option="en"]').click();
    await frame.locator("#cfg-chrome-path").fill('  "D:\\Apps\\Chrome\\chrome.exe"  ');
    await frame.locator("#btn-save-settings").click();
    await page.waitForTimeout(100);

    assert.equal(storedSettings.chromeExecutablePath, '"D:\\Apps\\Chrome\\chrome.exe"');

    // Reopen Settings modal to verify English label, placeholder, and persisted value
    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#settings-panel-general").waitFor({ state: "visible" });

    const enCheck = await contentFrame.evaluate(() => {
      const panel = document.getElementById("settings-panel-general");
      const input = document.getElementById("cfg-chrome-path");
      const label = document.querySelector('label[for="cfg-chrome-path"]');
      return {
        labelText: label?.textContent || "",
        placeholder: input?.getAttribute("placeholder") || "",
        value: input?.value || "",
        hasMiddleDot: (panel?.textContent || "").includes("·") || (input?.getAttribute("placeholder") || "").includes("·"),
      };
    });
    assert.equal(enCheck.labelText, "Browser Executable Path");
    assert.equal(enCheck.placeholder, "Leave empty to auto-detect Chrome / Edge / Chromium");
    assert.equal(enCheck.value, '"D:\\Apps\\Chrome\\chrome.exe"');
    assert.equal(enCheck.hasMiddleDot, false);

    // Open executable browser modal in en, pick chrome.exe, confirm, and save
    await frame.locator("#btn-browse-chrome-path").click();
    await frame.locator("#dir-browser-modal").waitFor({ state: "visible" });
    const enBrowserCheck = await contentFrame.evaluate(() => {
      const modal = document.getElementById("dir-browser-modal");
      return {
        title: modal?.querySelector(".modal-title")?.textContent || "",
        hasMiddleDot: (modal?.textContent || "").includes("·"),
      };
    });
    assert.equal(enBrowserCheck.title, "Select Browser Executable");
    assert.equal(enBrowserCheck.hasMiddleDot, false);
    await frame.locator('[data-dir-file]').filter({ hasText: "chrome.exe" }).click();
    await frame.locator("#btn-dir-confirm").click();
    await frame.locator("#dir-browser-modal").waitFor({ state: "detached" });
    assert.equal(await frame.locator("#settings-drawer").isVisible(), true);
    assert.equal(
      await frame.locator("#cfg-chrome-path").inputValue(),
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
    );
    await frame.locator("#btn-save-settings").click();
    await page.waitForTimeout(100);
    assert.equal(
      storedSettings.chromeExecutablePath,
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
    );

    // Reopen, clear cfg-chrome-path and confirm it saves empty string
    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#settings-panel-general").waitFor({ state: "visible" });
    await frame.locator("#cfg-chrome-path").fill("");
    await frame.locator("#btn-save-settings").click();
    await page.waitForTimeout(100);
    assert.equal(storedSettings.chromeExecutablePath, "");

    assert.deepEqual(errors, []);
    await context.close();
  });

  await t.test("SettingsModal general tab renders cfg-compress-large-refs cleanly in zh-CN and en without middle dots", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const errors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

    await page.goto(server.url);

    let storedSettings = {
      flowUrl: "https://flow.google.com",
      proxyServer: "",
      chromeExecutablePath: "",
      defaultMode: "image",
      defaultImageModel: "Nano Banana 3",
      defaultVideoModel: "Omni 1.2 Flash",
      defaultAspectRatio: "16:9",
      defaultCount: 1,
      outputDir: "/tmp/flow-outputs",
      language: "zh-CN",
    };

    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            auth: { status: "logged_in", accountHint: "studio.user@example.com" },
            account: { email: "studio.user@example.com", credits: 900, recaptchaReady: true, projects: [] },
            settings: storedSettings,
            jobs: [],
            outputDir: "/tmp/flow-outputs",
          },
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "update_settings") {
        storedSettings = { ...storedSettings, ...args };
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, settings: storedSettings },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");
    const frameHandle = await page.$("#studio-frame");
    const contentFrame = await frameHandle.contentFrame();

    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#settings-panel-general").waitFor({ state: "visible" });

    const zhCheck = await contentFrame.evaluate(() => {
      const panel = document.getElementById("settings-panel-general");
      const input = document.getElementById("cfg-compress-large-refs");
      const label = document.querySelector('label[for="cfg-compress-large-refs"]');
      return {
        exists: Boolean(input),
        checked: Boolean(input?.checked),
        labelText: label?.textContent?.trim() || "",
        hasMiddleDot: (panel?.textContent || "").includes("·"),
      };
    });
    assert.equal(zhCheck.exists, true);
    assert.equal(zhCheck.checked, true);
    assert.equal(zhCheck.labelText, "上传前压缩超大参考图");
    assert.equal(zhCheck.hasMiddleDot, false);

    // Switch to English, uncheck, and save
    await frame.locator("#cfg-language").click();
    await frame.locator('#cfg-language-menu [data-select-option="en"]').click();
    await frame.locator("#cfg-compress-large-refs").uncheck();
    await frame.locator("#btn-save-settings").click();
    await page.waitForTimeout(100);

    assert.equal(storedSettings.compressLargeReferenceImages, false);

    // Reopen and verify English label, unchecked persisted state, zero middle dots
    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#settings-panel-general").waitFor({ state: "visible" });

    const enCheck = await contentFrame.evaluate(() => {
      const panel = document.getElementById("settings-panel-general");
      const input = document.getElementById("cfg-compress-large-refs");
      const label = document.querySelector('label[for="cfg-compress-large-refs"]');
      return {
        exists: Boolean(input),
        checked: Boolean(input?.checked),
        labelText: label?.textContent?.trim() || "",
        hasMiddleDot: (panel?.textContent || "").includes("·"),
      };
    });
    assert.equal(enCheck.exists, true);
    assert.equal(enCheck.checked, false);
    assert.equal(enCheck.labelText, "Compress large reference images before upload");
    assert.equal(enCheck.hasMiddleDot, false);

    // Re-check and save
    await frame.locator("#cfg-compress-large-refs").check();
    await frame.locator("#btn-save-settings").click();
    await page.waitForTimeout(100);
    assert.equal(storedSettings.compressLargeReferenceImages, true);

    assert.deepEqual(errors, []);
    await context.close();
  });
});
