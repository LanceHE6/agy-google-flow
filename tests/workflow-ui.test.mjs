import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { PRESETS } from "../server/workflow-presets.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const STUDIO_HTML_PATH = path.join(PLUGIN_ROOT, "ui", "dist", "studio.html");

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;
const TINY_VIDEO_DATA_URL =
  "data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDE=";

function findChromiumExecutable() {
  const envPath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    process.env.CHROMIUM_EXECUTABLE_PATH ||
    process.env.CHROME_PATH;
  if (envPath && fs.existsSync(envPath)) return envPath;

  const cacheRoot = path.join(os.homedir(), ".cache", "ms-playwright");
  if (fs.existsSync(cacheRoot)) {
    const dirs = fs
      .readdirSync(cacheRoot)
      .filter((d) => d.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const dir of dirs) {
      const candidate = path.join(cacheRoot, dir, "chrome-linux64", "chrome");
      if (fs.existsSync(candidate)) return candidate;
      const alt = path.join(cacheRoot, dir, "chrome-linux", "chrome");
      if (fs.existsSync(alt)) return alt;
    }
  }
  throw new Error("Chromium executable not found in ~/.cache/ms-playwright or env");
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
        updateModelContext: {},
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
      if (cfg.rejectStructuredModelContext !== undefined) {
        window.__hostConfig.rejectStructuredModelContext = Boolean(cfg.rejectStructuredModelContext);
      }
      if (cfg.failSendMessage !== undefined) {
        window.__hostConfig.failSendMessage = Boolean(cfg.failSendMessage);
      }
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
          result = window.__hostConfig.failSendMessage ? { isError: true } : { isError: false };
        } else if (msg.method === "ui/update-model-context") {
          if (window.__hostConfig.rejectStructuredModelContext && msg.params?.structuredContent) {
            throw new Error("Host rejects structuredContent on ui/update-model-context");
          }
          result = {};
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

function defaultModelsResponse() {
  return {
    content: [{ type: "text", text: "ok" }],
    structuredContent: {
      image: ["Nano Banana 3", "Nano Banana 2.1", "Nano Banana 2 Lite"],
      video: ["Omni 1.2 Flash", "Veo 3.1 - Lite"],
    },
  };
}

function defaultStatePayload(overrides = {}) {
  return {
    auth: { status: "logged_in", accountHint: "studio.tester@example.com" },
    account: {
      email: "studio.tester@example.com",
      credits: 1200,
      recaptchaReady: true,
      activeProjectId: "proj_wf_1",
      activeProjectTitle: "Workflow Studio Project",
      projects: [{ id: "proj_wf_1", title: "Workflow Studio Project" }],
    },
    settings: {
      flowUrl: "https://flow.google.com",
      proxyServer: "",
      defaultMode: "image",
      defaultImageModel: "Nano Banana 3",
      defaultVideoModel: "Omni 1.2 Flash",
      defaultAspectRatio: "16:9",
      defaultCount: 1,
      outputDir: "/tmp/flow-outputs",
      language: "zh-CN",
    },
    jobs: [
      {
        id: "job_gal_img_1",
        mode: "image",
        prompt: "画廊参考图一",
        model: "Nano Banana 3",
        aspectRatio: "16:9",
        count: 1,
        projectId: "proj_wf_1",
        status: "completed",
        outputs: [
          {
            path: "/tmp/flow-outputs/gal_1.png",
            filename: "gal_1.png",
            mimeType: "image/png",
            exists: true,
          },
        ],
        createdAt: "2026-12-15T06:00:00.000Z",
      },
      {
        id: "job_gal_vid_1",
        mode: "video",
        prompt: "画廊视频一",
        model: "Omni 1.2 Flash",
        aspectRatio: "16:9",
        duration: 8,
        resolution: "720p",
        count: 1,
        projectId: "proj_wf_1",
        status: "completed",
        outputs: [
          {
            path: "/tmp/flow-outputs/gal_v1.mp4",
            filename: "gal_v1.mp4",
            mimeType: "video/mp4",
            exists: true,
          },
        ],
        createdAt: "2026-12-15T06:05:00.000Z",
      },
    ],
    outputDir: "/tmp/flow-outputs",
    ...overrides,
  };
}

async function inspectFrameInvariants(frame) {
  return frame.evaluate(() => {
    const docEl = document.documentElement;
    const overflowX = docEl.scrollWidth > docEl.clientWidth;
    const bodyText = document.body?.innerText || "";
    const fullHtml = document.documentElement?.outerHTML || "";

    const badStepMatches = [
      "第一步",
      "第二步",
      "第三步",
      "Step 1",
      "Step 2",
      "Step 3",
    ].filter((needle) => bodyText.includes(needle) || fullHtml.includes(needle));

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

    const overlaps = [];
    const topbarBtns = [...document.querySelectorAll(".studio-topbar button")].filter(isVisible);
    for (let i = 0; i < topbarBtns.length; i++) {
      const ra = topbarBtns[i].getBoundingClientRect();
      for (let j = i + 1; j < topbarBtns.length; j++) {
        const rb = topbarBtns[j].getBoundingClientRect();
        if (rectsOverlap(ra, rb)) {
          overlaps.push(
            `.studio-topbar button: "${topbarBtns[i].innerText.trim()}" overlaps "${topbarBtns[j].innerText.trim()}"`
          );
        }
      }
    }

    return {
      overflowX,
      scrollWidth: docEl.scrollWidth,
      clientWidth: docEl.clientWidth,
      badStepMatches,
      fileBindings,
      overlaps,
    };
  });
}

function makeAllEightNodesWorkflow() {
  const now = "2026-12-15T06:30:00.000Z";
  return {
    id: "wf_all_eight",
    name: "全节点验收画布",
    description: "All 8 node types for acceptance testing",
    isPreset: false,
    nodes: [
      {
        id: "n_prompt",
        type: "prompt",
        position: { x: 20, y: 20 },
        data: { label: "Prompt Node", config: { text: "golden hour mist" } },
      },
      {
        id: "n_template",
        type: "template",
        position: { x: 20, y: 260 },
        data: {
          label: "Template Node",
          config: { template: "{{subject}}, {{style}}", variables: ["subject", "style"] },
        },
      },
      {
        id: "n_media",
        type: "media",
        position: { x: 20, y: 540 },
        data: { label: "Media Node", config: { mediaPaths: [], mode: "list" } },
      },
      {
        id: "n_image_gen",
        type: "image_gen",
        position: { x: 360, y: 20 },
        data: {
          label: "Image Gen Node",
          config: {
            prompt: "",
            model: "Nano Banana 3",
            aspectRatio: "16:9",
            resolution: "2k",
            thinkingLevel: "medium",
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "n_video_gen",
        type: "video_gen",
        position: { x: 360, y: 460 },
        data: {
          label: "Video Gen Node",
          config: {
            prompt: "",
            videoMode: "frames",
            model: "Omni 1.2 Flash",
            aspectRatio: "16:9",
            resolution: "720p",
            duration: 8,
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "n_picker",
        type: "picker",
        position: { x: 720, y: 20 },
        data: {
          label: "Picker Node",
          config: { pauseForSelection: true, selectedIndices: [0] },
        },
      },
      {
        id: "n_frame_extract",
        type: "frame_extract",
        position: { x: 720, y: 320 },
        data: {
          label: "Frame Extract Node",
          config: { mode: "last", percent: 50 },
        },
      },
      {
        id: "n_output",
        type: "output",
        position: { x: 1060, y: 180 },
        data: {
          label: "Output Node",
          config: { label: "Final Output" },
        },
      },
    ],
    edges: [],
    createdAt: now,
    updatedAt: now,
  };
}

function makeConnectionTestWorkflow() {
  const now = "2026-12-15T06:40:00.000Z";
  return {
    id: "wf_conn_test",
    name: "连线与校验画布",
    description: "Port compatibility and DAG cycle tests",
    isPreset: false,
    nodes: [
      {
        id: "c_prompt",
        type: "prompt",
        position: { x: 0, y: 0 },
        data: { label: "P", config: { text: "sky" } },
      },
      {
        id: "c_img",
        type: "image_gen",
        position: { x: 360, y: 0 },
        data: {
          label: "I",
          config: {
            prompt: "",
            model: "Nano Banana 3",
            aspectRatio: "16:9",
            resolution: "2k",
            thinkingLevel: "medium",
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "c_pick",
        type: "picker",
        position: { x: 720, y: 0 },
        data: {
          label: "K",
          config: { pauseForSelection: true, selectedIndices: [0] },
        },
      },
      {
        id: "c_vid",
        type: "video_gen",
        position: { x: 360, y: 480 },
        data: {
          label: "V",
          config: {
            prompt: "",
            videoMode: "frames",
            model: "Omni 1.2 Flash",
            aspectRatio: "16:9",
            resolution: "720p",
            duration: 8,
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "c_ext",
        type: "frame_extract",
        position: { x: 0, y: 480 },
        data: { label: "E", config: { mode: "last", percent: 50 } },
      },
      {
        id: "c_out",
        type: "output",
        position: { x: 720, y: 480 },
        data: { label: "O", config: { label: "" } },
      },
    ],
    edges: [],
    createdAt: now,
    updatedAt: now,
  };
}

async function attachErrorListeners(page) {
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
  });
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  return errors;
}

async function dragConnectHandles(page, contentFrame, srcSelector, dstSelector) {
  const frameBox = await page.locator("#studio-frame").boundingBox();
  assert.ok(frameBox, "#studio-frame boundingBox must exist");

  const coords = await contentFrame.evaluate(
    ({ sSel, dSel }) => {
      const s = document.querySelector(sSel);
      const d = document.querySelector(dSel);
      if (!s || !d) return null;
      const sr = s.getBoundingClientRect();
      const dr = d.getBoundingClientRect();
      return {
        sx: sr.left + sr.width / 2,
        sy: sr.top + sr.height / 2,
        dx: dr.left + dr.width / 2,
        dy: dr.top + dr.height / 2,
      };
    },
    { sSel: srcSelector, dSel: dstSelector }
  );
  assert.ok(coords, `Handles not found: ${srcSelector} -> ${dstSelector}`);

  const startX = frameBox.x + coords.sx;
  const startY = frameBox.y + coords.sy;
  const endX = frameBox.x + coords.dx;
  const endY = frameBox.y + coords.dy;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 14 });
  await page.waitForTimeout(80);
  await page.mouse.up();
  await page.waitForTimeout(120);
}

test("Google Flow Studio Workflow Canvas UI acceptance suite", async (t) => {
  assert.ok(fs.existsSync(STUDIO_HTML_PATH), "ui/dist/studio.html must exist");
  const studioHtml = fs.readFileSync(STUDIO_HTML_PATH, "utf8");

  // 1. Static single-file CSP & React Flow CSS bundle invariants
  await t.test("Static bundle, single-file CSP & React Flow CSS invariants on ui/dist/studio.html", () => {
    assert.match(studioHtml, /^<!doctype html>/i, "must start with <!doctype html>");
    assert.ok(studioHtml.includes("<style>") && studioHtml.includes("</style>"), "must contain inline <style>");
    assert.ok(studioHtml.includes("<script>") && studioHtml.includes("</script>"), "must contain inline <script>");

    assert.ok(!/<script[^>]+src=/i.test(studioHtml), "must not contain external <script src=...>");
    assert.ok(!/<link[^>]+rel=["']?stylesheet/i.test(studioHtml), "must not contain external stylesheet <link>");
    assert.ok(!/<link[^>]+href=["']?https?:/i.test(studioHtml), "must not contain external <link href=...>");
    assert.ok(!/(?:src|href)\s*=\s*["']?file:\/\//i.test(studioHtml), "must not contain file:// src/href attributes");
    assert.ok(!studioHtml.includes("192.168."), "studio.html must not contain hardcoded LAN IP");
    assert.ok(studioHtml.includes(".react-flow__node"), "studio.html must inline React Flow styles");
    assert.ok(studioHtml.includes("--xy-"), "studio.html must preserve --xy-* CSS variables");

    for (const forbidden of ["第一步", "第二步", "第三步", "Step 1", "Step 2", "Step 3"]) {
      assert.ok(!studioHtml.includes(forbidden), `studio.html must not contain '${forbidden}'`);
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

  // 2. View Switching, ComposerDock hide, ToastAlert visibility, Sidebar collapse, polling safety, open_studio & viewports
  await t.test("View switching, ComposerDock hide, ToastAlert visibility, Sidebar collapse, polling guard & wide/narrow viewports", async () => {
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
      { width: 360, height: 780 },
    ]) {
      const context = await browser.newContext({ viewport: vp });
      const page = await context.newPage();
      const errors = await attachErrorListeners(page);

      const userWorkflows = [makeAllEightNodesWorkflow()];
      await page.goto(server.url);
      await page.exposeFunction("__handleToolCall", async (name, args) => {
        if (name === "get_state") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: defaultStatePayload(),
          };
        }
        if (name === "flow_list_models") return defaultModelsResponse();
        if (name === "flow_list_workflows") {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: { ok: true, presets: PRESETS, workflows: userWorkflows },
          };
        }
        if (name === "list_workflow_runs") {
          return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, runs: [] } };
        }
        if (name === "flow_save_workflow") {
          const saved = {
            ...userWorkflows[0],
            name: args.name || userWorkflows[0].name,
            nodes: args.nodes || userWorkflows[0].nodes,
            edges: args.edges || userWorkflows[0].edges,
            updatedAt: new Date().toISOString(),
          };
          userWorkflows[0] = saved;
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: { ok: true, workflow: saved },
          };
        }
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
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
      });

      await page.evaluate(() => window.__mountStudio());
      const frame = page.frameLocator("#studio-frame");
      const frameHandle = await page.$("#studio-frame");
      const contentFrame = await frameHandle.contentFrame();

      await frame.locator("#composer-slot").waitFor({ state: "visible" });
      await frame.locator("#btn-view-workflow").click();
      await frame.locator("#workflow-workspace").waitFor({ state: "visible" });

      // ComposerDock is completely hidden while workflow view is active
      assert.equal(await frame.locator("#composer-slot").count(), 0, `${vp.width}x${vp.height}: #composer-slot must be hidden in workflow view`);

      // ToastAlert renders cleanly inside .studio-main-col.is-workflow-view outside ComposerDock
      await frame.locator("#btn-wf-save").click();
      await frame.locator(".studio-main-col.is-workflow-view #alert-slot .alert-banner").waitFor({ state: "visible" });
      const toastOutsideComposer = await contentFrame.evaluate(() => {
        const alertSlot = document.getElementById("alert-slot");
        const composerSlot = document.getElementById("composer-slot");
        return Boolean(alertSlot && !composerSlot && alertSlot.closest(".studio-main-col.is-workflow-view"));
      });
      assert.equal(toastOutsideComposer, true, "ToastAlert must remain visible outside hidden ComposerDock");

      // Sidebar collapse/expand
      if (vp.width >= 768) {
        assert.equal(
          await frame.locator("#studio-sidebar").evaluate((el) => el.classList.contains("collapsed-wide")),
          false
        );
        await frame.locator("#btn-toggle-sidebar").click();
        assert.equal(
          await frame.locator("#studio-sidebar").evaluate((el) => el.classList.contains("collapsed-wide")),
          true,
          "Wide sidebar must collapse on #btn-toggle-sidebar click"
        );
        await frame.locator("#btn-toggle-sidebar").click();
        assert.equal(
          await frame.locator("#studio-sidebar").evaluate((el) => el.classList.contains("collapsed-wide")),
          false,
          "Wide sidebar must re-expand on #btn-toggle-sidebar click"
        );
      } else {
        assert.equal(
          await frame.locator("#studio-sidebar").evaluate((el) => el.classList.contains("open-narrow")),
          false,
          `${vp.width}x${vp.height}: narrow sidebar must start collapsed`
        );
        await frame.locator("#btn-toggle-sidebar").click();
        assert.equal(
          await frame.locator("#studio-sidebar").evaluate((el) => el.classList.contains("open-narrow")),
          true,
          `${vp.width}x${vp.height}: narrow sidebar must open on toggle`
        );
        await frame.locator("#btn-close-sidebar").click();
        assert.equal(
          await frame.locator("#studio-sidebar").evaluate((el) => el.classList.contains("open-narrow")),
          false,
          `${vp.width}x${vp.height}: narrow sidebar must close on #btn-close-sidebar`
        );
      }

      // Check zero topbar overlaps & zero horizontal overflow
      const inv = await inspectFrameInvariants(contentFrame);
      assert.equal(inv.overflowX, false, `${vp.width}x${vp.height} workflow view overflowX: ${inv.scrollWidth} > ${inv.clientWidth}`);
      assert.deepEqual(inv.overlaps, [], `${vp.width}x${vp.height} topbar button overlaps`);
      assert.deepEqual(inv.badStepMatches, []);
      assert.deepEqual(inv.fileBindings, []);

      // Wide viewport specific checks: background get_state guard & open_studio push
      if (vp.width === 1280) {
        await page.evaluate(() => {
          window.__pushToolResult({
            auth: { status: "logged_in", accountHint: "studio.tester@example.com" },
            account: { email: "studio.tester@example.com", credits: 999 },
            jobs: [],
          });
        });
        await frame.locator("#credits-pill").getByText("999 积分").waitFor({ state: "visible" });
        assert.equal(
          await frame.locator("#workflow-workspace").isVisible(),
          true,
          "Background get_state push without view/workflowId must NOT kick user back to Gallery"
        );

        // Switch back to Gallery, then simulate open_studio tool result pushing view=workflow & workflowId
        await frame.locator("#btn-view-gallery").click();
        await frame.locator("#composer-slot").waitFor({ state: "visible" });
        await page.evaluate(() => {
          window.__pushToolResult({
            ok: true,
            view: "workflow",
            workflowId: "preset_first_last_frames",
          });
        });
        await frame.locator("#workflow-workspace").waitFor({ state: "visible" });
        assert.equal(
          await frame.locator("#wf-selector").getAttribute("data-value"),
          "preset_first_last_frames",
          "open_studio tool result must switch to workflow view and load requested workflowId"
        );
        assert.equal(await frame.locator("#workflow-workspace select").count(), 0, "Workflow view must use themed custom dropdowns instead of native <select>");
        assert.equal(await frame.locator("#btn-wf-new").count(), 0, "Duplicate toolbar New Workflow button must be removed");
        assert.equal(await frame.locator(".wf-quick-palette").count(), 0, "Duplicate quick node chips must be removed");
      }

      assert.deepEqual(errors, []);
      await context.close();
    }
  });

  // 3. 8 Custom Node Cards, 4 Typed Ports, Interactive Controls & DAG Compatibility Validation
  await t.test("8 custom node cards, 4 port colors, interactive nodrag controls, template dynamic ports, model params & DAG compatibility", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await context.newPage();
    const errors = await attachErrorListeners(page);

    const wfEight = makeAllEightNodesWorkflow();
    const wfConn = makeConnectionTestWorkflow();

    await page.goto(server.url);
    await page.exposeFunction("__handleToolCall", async (name) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: defaultStatePayload({ jobs: [] }),
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "flow_list_workflows") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, presets: PRESETS, workflows: [wfEight, wfConn] },
        };
      }
      if (name === "list_workflow_runs") {
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, runs: [] } };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");
    const frameHandle = await page.$("#studio-frame");
    const contentFrame = await frameHandle.contentFrame();

    await frame.locator("#btn-view-workflow").click();
    await frame.locator("#workflow-workspace").waitFor({ state: "visible" });

    // 3a. Verify all 8 custom node types render with .react-flow__node
    const nodeTypes = [
      "prompt",
      "template",
      "media",
      "image_gen",
      "video_gen",
      "picker",
      "frame_extract",
      "output",
    ];
    await frame.locator(".react-flow__node").first().waitFor({ state: "visible" });
    assert.equal(await frame.locator(".react-flow__node").count(), 8, "Must render 8 .react-flow__node elements");
    for (const nt of nodeTypes) {
      assert.equal(
        await frame.locator(`.react-flow__node [data-wf-node-type="${nt}"]`).count(),
        1,
        `Must render custom node card for '${nt}'`
      );
    }

    // 3b. Verify all 4 port color tokens and handles
    const portColors = await contentFrame.evaluate(() => {
      const rootStyle = getComputedStyle(document.documentElement);
      const handleColor = (pt) => {
        const el = document.querySelector(`.react-flow__handle[data-port-type="${pt}"]`);
        return el ? getComputedStyle(el).backgroundColor : null;
      };
      return {
        tokens: {
          text: rootStyle.getPropertyValue("--port-text").trim(),
          image: rootStyle.getPropertyValue("--port-image").trim(),
          images: rootStyle.getPropertyValue("--port-images").trim(),
          video: rootStyle.getPropertyValue("--port-video").trim(),
        },
        handles: {
          text: handleColor("text"),
          image: handleColor("image"),
          images: handleColor("images"),
          video: handleColor("video"),
          media: handleColor("media"),
        },
      };
    });
    assert.equal(portColors.tokens.text, "#3b82f6");
    assert.equal(portColors.tokens.image, "#10b981");
    assert.equal(portColors.tokens.images, "#8b5cf6");
    assert.equal(portColors.tokens.video, "#f59e0b");
    assert.equal(portColors.handles.text, "rgb(59, 130, 246)");
    assert.equal(portColors.handles.image, "rgb(16, 185, 129)");
    assert.equal(portColors.handles.images, "rgb(139, 92, 246)");
    assert.equal(portColors.handles.video, "rgb(245, 158, 11)");
    assert.ok(portColors.handles.media, "output.media handle must be rendered");

    // 3c. Verify video_gen frames vs ingredients port highlighting
    const vidNode = frame.locator('[data-wf-node-id="n_video_gen"]');
    const checkVideoModeHighlight = async () =>
      vidNode.evaluate((el) => {
        const rowClass = (handleId) => {
          const handle = el.querySelector(`.react-flow__handle[data-handleid="${handleId}"]`);
          const row = handle?.closest(".wf-port-row");
          return row ? { highlighted: row.classList.contains("is-highlighted"), dimmed: row.classList.contains("is-dimmed") } : null;
        };
        return {
          startFrame: rowClass("startFrame"),
          endFrame: rowClass("endFrame"),
          refs: rowClass("refs"),
        };
      });

    const framesState = await checkVideoModeHighlight();
    assert.deepEqual(framesState.startFrame, { highlighted: true, dimmed: false });
    assert.deepEqual(framesState.endFrame, { highlighted: true, dimmed: false });
    assert.deepEqual(framesState.refs, { highlighted: false, dimmed: true });

    await vidNode.getByRole("tab", { name: "参考素材" }).click();
    const ingState = await checkVideoModeHighlight();
    assert.deepEqual(ingState.startFrame, { highlighted: false, dimmed: true });
    assert.deepEqual(ingState.endFrame, { highlighted: false, dimmed: true });
    assert.deepEqual(ingState.refs, { highlighted: true, dimmed: false });

    // 3d. Verify interactive controls inside nodes have nodrag/nopan & don't move node
    const promptNode = frame.locator('[data-wf-node-id="n_prompt"]');
    const beforeBox = await promptNode.boundingBox();
    assert.equal(
      await promptNode.locator(".wf-node-body").evaluate((el) => el.classList.contains("nodrag") && el.classList.contains("nopan")),
      true,
      "Node body must carry nodrag nopan classes"
    );
    await promptNode.locator("textarea").fill("A luminous glass pavilion");
    assert.equal(await promptNode.locator("textarea").inputValue(), "A luminous glass pavilion");
    const afterBox = await promptNode.boundingBox();
    assert.ok(Math.abs(beforeBox.x - afterBox.x) < 1 && Math.abs(beforeBox.y - afterBox.y) < 1, "Typing inside node must not drag node");

    // 3e. Verify template dynamic var:<name> handles
    const tplNode = frame.locator('[data-wf-node-id="n_template"]');
    await tplNode.locator("textarea").fill("{{hero}} exploring {{biome}} under {{mood}}");
    await tplNode.locator('.react-flow__handle[data-handleid="var:hero"]').waitFor({ state: "visible" });
    await tplNode.locator('.react-flow__handle[data-handleid="var:biome"]').waitFor({ state: "visible" });
    await tplNode.locator('.react-flow__handle[data-handleid="var:mood"]').waitFor({ state: "visible" });
    assert.equal(await tplNode.locator('.react-flow__handle[data-handleid="var:subject"]').count(), 0);
    assert.equal(await tplNode.locator(".wf-var-pill").count(), 3);

    // 3f. Verify image_gen & video_gen parameter controls (custom themed dropdowns)
    const imgNode = frame.locator('[data-wf-node-id="n_image_gen"]');
    const imgRatioTrigger = imgNode.locator(".themed-select-trigger").nth(1);
    await imgRatioTrigger.click();
    assert.equal(
      await imgNode.locator(".themed-select-menu [role='option']").count(),
      14,
      "image_gen must support all 14 aspect ratios"
    );
    await imgRatioTrigger.click();
    await imgNode.getByRole("button", { name: "1K" }).click();
    await imgNode.getByRole("button", { name: "高" }).click();
    await imgNode.getByRole("button", { name: "x3" }).click();
    assert.equal(await imgNode.getByRole("button", { name: "x3" }).evaluate((el) => el.classList.contains("active")), true);
    // Switch to Nano Banana 2 Lite -> hides 1K/2K and thinking level
    await imgNode.locator(".themed-select-trigger").nth(0).click();
    await imgNode.locator('[data-select-option="Nano Banana 2 Lite"]').click();
    assert.equal(await imgNode.getByRole("button", { name: "1K" }).count(), 0);
    assert.equal(await imgNode.getByRole("button", { name: "高" }).count(), 0);

    // video_gen: Omni 1.2 Flash has 360p/720p & 3-15s slider; Veo 3.1 - Lite hides them
    await vidNode.getByRole("button", { name: "360p" }).click();
    const durSlider = vidNode.locator("input[type='range']");
    assert.equal(await durSlider.getAttribute("min"), "3");
    assert.equal(await durSlider.getAttribute("max"), "15");
    await durSlider.fill("12");
    await vidNode.getByText("12 秒").waitFor({ state: "visible" });
    await vidNode.locator(".themed-select-trigger").first().click();
    await vidNode.locator('[data-select-option="Veo 3.1 - Lite"]').click();
    assert.equal(await vidNode.getByRole("button", { name: "360p" }).count(), 0);
    assert.equal(await vidNode.locator("input[type='range']").count(), 0);

    // 3g. Port compatibility & DAG cycle validation via real React Flow UI drag-connect
    await frame.locator("#wf-selector").click();
    await frame.locator('#wf-selector-menu [data-select-option="wf_conn_test"]').click();
    await frame.locator('[data-wf-node-id="c_prompt"]').waitFor({ state: "visible" });
    await frame.locator("#btn-wf-fit-view").click();
    await page.waitForTimeout(300);

    assert.equal(await frame.locator(".react-flow__edge").count(), 0);

    // Compatible 1: text -> text (c_prompt.out -> c_img.prompt)
    await dragConnectHandles(
      page,
      contentFrame,
      '[data-wf-node-id="c_prompt"] .react-flow__handle[data-handleid="out"]',
      '[data-wf-node-id="c_img"] .react-flow__handle[data-handleid="prompt"]'
    );
    assert.equal(await frame.locator(".react-flow__edge").count(), 1, "Compatible text -> text edge must be accepted");

    // Compatible 2: images -> images (c_img.images -> c_pick.in)
    await dragConnectHandles(
      page,
      contentFrame,
      '[data-wf-node-id="c_img"] .react-flow__handle[data-handleid="images"]',
      '[data-wf-node-id="c_pick"] .react-flow__handle[data-handleid="in"]'
    );
    assert.equal(await frame.locator(".react-flow__edge").count(), 2, "Compatible images -> images edge must be accepted");

    // Compatible 3: images -> image auto-downgrade (c_img.images -> c_vid.startFrame)
    await dragConnectHandles(
      page,
      contentFrame,
      '[data-wf-node-id="c_img"] .react-flow__handle[data-handleid="images"]',
      '[data-wf-node-id="c_vid"] .react-flow__handle[data-handleid="startFrame"]'
    );
    assert.equal(await frame.locator(".react-flow__edge").count(), 3, "Compatible images -> image auto-downgrade edge must be accepted");

    // Compatible 4: image -> media (c_img.first -> c_out.media)
    await dragConnectHandles(
      page,
      contentFrame,
      '[data-wf-node-id="c_img"] .react-flow__handle[data-handleid="first"]',
      '[data-wf-node-id="c_out"] .react-flow__handle[data-handleid="media"]'
    );
    assert.equal(await frame.locator(".react-flow__edge").count(), 4, "Compatible image -> media edge must be accepted");

    // Incompatible 1: text -> video (c_prompt.out -> c_ext.video) must be rejected
    await dragConnectHandles(
      page,
      contentFrame,
      '[data-wf-node-id="c_prompt"] .react-flow__handle[data-handleid="out"]',
      '[data-wf-node-id="c_ext"] .react-flow__handle[data-handleid="video"]'
    );
    assert.equal(await frame.locator(".react-flow__edge").count(), 4, "Incompatible text -> video edge must be rejected");

    // Incompatible 2: self-loop (c_img.images -> c_img.refs) must be rejected
    await dragConnectHandles(
      page,
      contentFrame,
      '[data-wf-node-id="c_img"] .react-flow__handle[data-handleid="images"]',
      '[data-wf-node-id="c_img"] .react-flow__handle[data-handleid="refs"]'
    );
    assert.equal(await frame.locator(".react-flow__edge").count(), 4, "Self-loop edge must be rejected");

    // Incompatible 3: DAG cycle (c_img -> c_pick exists; c_pick.selectedList -> c_img.refs creates cycle) must be rejected
    await dragConnectHandles(
      page,
      contentFrame,
      '[data-wf-node-id="c_pick"] .react-flow__handle[data-handleid="selectedList"]',
      '[data-wf-node-id="c_img"] .react-flow__handle[data-handleid="refs"]'
    );
    assert.equal(await frame.locator(".react-flow__edge").count(), 4, "Cyclic edge must be rejected");

    assert.deepEqual(errors, []);
    await context.close();
  });

  // 4. Interactive Flows: 5 Presets & Clone, Send to Canvas, Picker waiting_input Resume, Output Lightbox & Save-As, Export/Import JSON
  await t.test("Interactive flows: 5 presets clone, Gallery Send to Canvas, picker waiting_input resume, output lightbox/save-as, export/import JSON", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    const page = await context.newPage();
    const errors = await attachErrorListeners(page);

    let userWorkflows = [];
    let currentRun = null;
    const candidate0 = "/tmp/flow-outputs/cand_0.png";
    const candidate1 = "/tmp/flow-outputs/cand_1.png";
    const finalVideo = "/tmp/flow-outputs/final_out.mp4";

    await page.goto(server.url);
    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: defaultStatePayload(),
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "flow_list_workflows") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, presets: PRESETS, workflows: userWorkflows },
        };
      }
      if (name === "list_workflow_runs") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, runs: currentRun ? [currentRun] : [] },
        };
      }
      if (name === "flow_save_workflow") {
        const cloned = {
          id: args.id || `wf_cloned_${userWorkflows.length + 1}`,
          name: args.name,
          description: args.description || "",
          isPreset: false,
          nodes: args.nodes,
          edges: args.edges,
          createdAt: "2026-12-15T06:50:00.000Z",
          updatedAt: "2026-12-15T06:50:00.000Z",
        };
        const idx = userWorkflows.findIndex((w) => w.id === cloned.id);
        if (idx >= 0) userWorkflows[idx] = cloned;
        else userWorkflows = [cloned, ...userWorkflows];
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, workflow: cloned } };
      }
      if (name === "flow_run_workflow") {
        currentRun = {
          id: "wfrun_picker_1",
          workflowId: args.workflowId,
          workflowName: "文生图 → 选图 → 图生视频 (副本)",
          projectId: "proj_wf_1",
          granularity: args.granularity || "full",
          startNodeId: null,
          force: Boolean(args.force),
          status: "waiting_input",
          waitingNodeId: "pick1",
          error: "",
          errorCode: null,
          nodeStates: {
            p1: { status: "completed", outputs: { out: "cyberpunk rooftop" } },
            img1: {
              status: "completed",
              jobId: "job_wf_img_1",
              outputs: { images: [candidate0, candidate1], first: candidate0, jobId: "job_wf_img_1" },
            },
            pick1: {
              status: "waiting_input",
              outputs: { candidates: [candidate0, candidate1], selected: null, selectedList: [] },
            },
          },
          createdAt: "2026-12-15T06:51:00.000Z",
          updatedAt: "2026-12-15T06:51:05.000Z",
        };
        return {
          content: [{ type: "text", text: "waiting_input" }],
          structuredContent: { ok: true, waitingForInput: true, run: currentRun },
        };
      }
      if (name === "flow_resume_workflow_run") {
        currentRun = {
          ...currentRun,
          status: "completed",
          waitingNodeId: null,
          nodeStates: {
            ...currentRun.nodeStates,
            pick1: {
              status: "completed",
              confirmedSelection: {
                selectedIndices: args.selectedIndices || [1],
                selectedPaths: args.selectedPaths || [candidate1],
                candidatesFingerprint: "fp_1",
              },
              outputs: {
                candidates: [candidate0, candidate1],
                selected: candidate1,
                selectedList: [candidate1],
              },
            },
            vid1: {
              status: "completed",
              jobId: "job_wf_vid_1",
              outputs: { video: finalVideo, videos: [finalVideo], jobId: "job_wf_vid_1" },
            },
            out1: {
              status: "completed",
              outputs: { mediaType: "image", items: [candidate1] },
            },
          },
        };
        return { content: [{ type: "text", text: "completed" }], structuredContent: { ok: true, run: currentRun } };
      }
      if (name === "export_workflow") {
        const target = userWorkflows.find((w) => w.id === args.id) || PRESETS[0];
        const exported = {
          format: "google-flow-workflow",
          version: 1,
          exportedAt: "2026-12-15T06:55:00.000Z",
          workflow: {
            name: target.name,
            description: target.description,
            nodes: target.nodes,
            edges: target.edges,
          },
        };
        return {
          content: [{ type: "text", text: `已导出工作流 ${exported.workflow.name}` }],
          structuredContent: {
            ok: true,
            ...exported,
            exported,
            jsonText: JSON.stringify(exported, null, 2),
          },
        };
      }
      if (name === "import_workflow") {
        const parsed = JSON.parse(args.jsonText);
        const imported = {
          id: "wf_imported_99",
          name: parsed.workflow.name,
          description: parsed.workflow.description || "",
          isPreset: false,
          nodes: parsed.workflow.nodes,
          edges: parsed.workflow.edges,
          createdAt: "2026-12-15T06:56:00.000Z",
          updatedAt: "2026-12-15T06:56:00.000Z",
        };
        userWorkflows = [imported, ...userWorkflows];
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, workflow: imported } };
      }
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
          structuredContent: { ok: true, savedPath: args.targetPath || "/tmp/flow-exports/cand_1.png" },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");

    // 4a. Gallery ⋮ menu "发送到画布" (visible on image card, NOT on video card)
    await frame.locator("img[alt='gal_1.png']").waitFor({ state: "visible" });
    await frame.locator("[data-media-path='/tmp/flow-outputs/gal_v1.mp4']").hover();
    await frame.locator("[data-more-menu='/tmp/flow-outputs/gal_v1.mp4']").click();
    assert.equal(
      await frame.locator(".gallery-more-menu [data-send-to-canvas='/tmp/flow-outputs/gal_v1.mp4']").count(),
      0,
      "Video gallery card must NOT show Send to Canvas"
    );
    await page.keyboard.press("Escape");

    await frame.locator("[data-media-path='/tmp/flow-outputs/gal_1.png']").hover();
    await frame.locator("[data-more-menu='/tmp/flow-outputs/gal_1.png']").click();
    await frame.locator(".gallery-more-menu [data-send-to-canvas='/tmp/flow-outputs/gal_1.png']").waitFor({ state: "visible" });
    await frame.locator(".gallery-more-menu [data-send-to-canvas='/tmp/flow-outputs/gal_1.png']").click();

    await frame.locator("#workflow-workspace").waitFor({ state: "visible" });
    assert.equal(await frame.locator("#composer-slot").count(), 0);
    await frame.locator('[data-wf-node-type="media"] img[alt="gal_1.png"]').waitFor({ state: "visible" });

    // 4b. Built-in 5 presets modal -> preview -> clone preset to editable workflow
    await frame.locator("#btn-wf-presets").click();
    await frame.locator("#wf-presets-modal").waitFor({ state: "visible" });
    assert.equal(await frame.locator("#wf-presets-modal [data-preset-card]").count(), 5, "Must render all 5 built-in presets");
    for (const p of PRESETS) {
      assert.equal(await frame.locator(`[data-preset-card="${p.id}"]`).count(), 1);
    }
    await frame.locator('[data-preview-preset="preset_t2i_pick_i2v"]').click();
    await frame.locator("#wf-presets-modal").waitFor({ state: "detached" });
    await frame.locator("#wf-readonly-banner").waitFor({ state: "visible" });
    await frame.locator("#btn-wf-clone-preset").click();
    await frame.locator("#btn-wf-rename").waitFor({ state: "visible" });
    assert.equal(await frame.locator("#wf-readonly-banner").count(), 0);
    // Verify pencil rename button switches title into inline edit input and back
    await frame.locator("#btn-wf-rename").click();
    await frame.locator("#wf-name-input").waitFor({ state: "visible" });
    await frame.locator("#btn-wf-rename-confirm").click();
    await frame.locator("#wf-title-display").waitFor({ state: "visible" });

    // 4c. Run workflow -> picker waiting_input -> select candidate 1 -> Continue triggers flow_resume_workflow_run
    await frame.locator("#btn-wf-run-full").click();
    const pickerNode = frame.locator('[data-wf-node-id="pick1"]');
    await pickerNode.locator(".wf-picker-waiting-banner").waitFor({ state: "visible" });
    await pickerNode.locator('[data-picker-candidate="1"] img').waitFor({ state: "visible" });
    await pickerNode.locator('[data-picker-candidate="1"]').click();
    await pickerNode.locator('[data-picker-continue="pick1"]').click();

    // 4d. Output node Lightbox preview & Save-As
    const outNode = frame.locator('[data-wf-node-id="out1"]');
    await outNode.locator('[data-output-preview="out1"]').waitFor({ state: "visible" });
    await outNode.locator('[data-output-preview="out1"]').click();
    await frame.locator("#lightbox-modal").waitFor({ state: "visible" });
    assert.equal(await frame.locator("#lightbox-modal").getAttribute("data-lightbox-modal-path"), candidate1);
    await frame.locator("#btn-close-lightbox").click();
    await frame.locator("#lightbox-modal").waitFor({ state: "detached" });

    await outNode.locator('[data-output-save="out1"]').click();
    await frame.locator("#dir-browser-modal").waitFor({ state: "visible" });
    await frame.locator("#btn-dir-confirm").click();
    await frame.locator("#dir-browser-modal").waitFor({ state: "detached" });

    // 4e. Export .json & Import .json
    const frameHandle = await page.$("#studio-frame");
    const contentFrame = await frameHandle.contentFrame();
    await contentFrame.evaluate(() => {
      window.__exportedDownloads = [];
      window.__blobUrls = new Map();
      const origCreate = URL.createObjectURL.bind(URL);
      URL.createObjectURL = function (blob) {
        const url = origCreate(blob);
        window.__blobUrls.set(url, blob);
        return url;
      };
      const origClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.hasAttribute("download")) {
          const blob = window.__blobUrls.get(this.href);
          window.__exportedDownloads.push({
            download: this.getAttribute("download"),
            href: this.href,
            textPromise: blob ? blob.text() : Promise.resolve(""),
          });
          return;
        }
        return origClick.apply(this, arguments);
      };
    });
    await frame.locator("#btn-wf-export").click();
    await frame.locator(".alert-banner").getByText("已导出脱敏工作流 JSON。").waitFor({ state: "visible" });
    const exported = await contentFrame.evaluate(async () => {
      const items = window.__exportedDownloads || [];
      return Promise.all(
        items.map(async (it) => ({
          download: it.download,
          href: it.href,
          text: await it.textPromise,
        }))
      );
    });
    assert.equal(exported.length, 1);
    assert.match(exported[0].download, /\.flow\.json$/);
    assert.match(exported[0].href, /^blob:/);
    const parsedExport = JSON.parse(exported[0].text);
    assert.deepEqual(
      Object.keys(parsedExport).sort(),
      ["exportedAt", "format", "version", "workflow"],
      "Exported JSON must match { format, version, exportedAt, workflow } without wrapper keys"
    );
    assert.equal(parsedExport.format, "google-flow-workflow");
    assert.equal(parsedExport.version, 1);
    assert.equal(parsedExport.exportedAt, "2026-12-15T06:55:00.000Z");
    assert.ok(parsedExport.workflow && parsedExport.workflow.name);
    assert.equal("ok" in parsedExport, false);
    assert.equal("exported" in parsedExport, false);
    assert.equal("jsonText" in parsedExport, false);

    const importedPayload = {
      format: "google-flow-workflow",
      version: 1,
      exportedAt: "2026-12-15T06:55:00.000Z",
      workflow: {
        name: "Imported Test Flow",
        description: "Imported via UI bridge",
        nodes: [
          {
            id: "imp_p1",
            type: "prompt",
            position: { x: 80, y: 120 },
            data: { label: "Imported Prompt", config: { text: "aurora over mountains" } },
          },
        ],
        edges: [],
      },
    };
    await frame.locator("#wf-import-json-input").setInputFiles({
      name: "imported.flow.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(importedPayload), "utf8"),
    });
    await frame.locator('[data-wf-node-id="imp_p1"]').waitFor({ state: "visible" });
    assert.equal((await frame.locator("#wf-title-display").textContent()).trim(), "Imported Test Flow");

    const calls = await page.evaluate(() => window.__mcpCalls);
    const toolCalls = calls.filter((c) => c.method === "tools/call").map((c) => c.params);
    assert.ok(
      toolCalls.some((p) => p.name === "flow_save_workflow" && p.arguments?.duplicateFromId === "preset_t2i_pick_i2v"),
      "Cloning preset must call flow_save_workflow with duplicateFromId"
    );
    assert.ok(
      toolCalls.some(
        (p) =>
          p.name === "flow_resume_workflow_run" &&
          p.arguments?.runId === "wfrun_picker_1" &&
          Array.isArray(p.arguments?.selectedIndices) &&
          p.arguments.selectedIndices[0] === 1 &&
          p.arguments?.selectedPaths?.[0] === candidate1
      ),
      "Picker Continue must call flow_resume_workflow_run with selectedIndices and selectedPaths"
    );
    assert.ok(
      toolCalls.some((p) => p.name === "save_media_copy" && p.arguments?.sourcePath === candidate1),
      "Output Save-As must trigger save_media_copy"
    );
    assert.ok(
      toolCalls.some((p) => p.name === "export_workflow"),
      "Export button must call export_workflow"
    );
    assert.ok(
      toolCalls.some((p) => p.name === "import_workflow"),
      "Import file input must call import_workflow"
    );

    assert.deepEqual(errors, []);
    await context.close();
  });

  // 5. Light/Dark Theme Contrast & zh-CN/en Bilingual i18n in Workflow View
  await t.test("Light/Dark theme WCAG contrast and zh-CN/en bilingual i18n switching in workflow view", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = await attachErrorListeners(page);

    const wfEight = makeAllEightNodesWorkflow();
    await page.goto(server.url);
    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: defaultStatePayload({ jobs: [] }),
        };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "flow_list_workflows") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, presets: PRESETS, workflows: [wfEight] },
        };
      }
      if (name === "list_workflow_runs") {
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, runs: [] } };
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

    await frame.locator("#btn-view-workflow").click();
    await frame.locator(".wf-node-card").first().waitFor({ state: "visible" });

    // Measure WCAG contrast across workflow UI elements in Light & Dark themes
    const measureWorkflowTheme = async () =>
      contentFrame.evaluate(() => {
        const parseRgba = (str) => {
          const m = String(str || "").match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
          if (!m) return { r: 0, g: 0, b: 0, a: 0 };
          return {
            r: Number(m[1]),
            g: Number(m[2]),
            b: Number(m[3]),
            a: m[4] === undefined ? 1 : Number(m[4]),
          };
        };
        const compositeOver = (fg, bg) => {
          const a = fg.a;
          return {
            r: fg.r * a + bg.r * (1 - a),
            g: fg.g * a + bg.g * (1 - a),
            b: fg.b * a + bg.b * (1 - a),
            a: 1,
          };
        };
        const relLum = ({ r, g, b }) => {
          const ch = [r, g, b].map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
        };
        const effectiveBg = (el) => {
          const layers = [];
          let cur = el;
          while (cur && cur.nodeType === 1) {
            const c = parseRgba(getComputedStyle(cur).backgroundColor);
            if (c.a > 0) layers.push(c);
            cur = cur.parentElement;
          }
          const isDark = document.documentElement.getAttribute("data-theme") === "dark";
          let acc = isDark ? { r: 11, g: 12, b: 14, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
          for (let i = layers.length - 1; i >= 0; i--) {
            acc = compositeOver(layers[i], acc);
          }
          return acc;
        };
        const contrastOf = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const bg = effectiveBg(el);
          const rawFg = parseRgba(getComputedStyle(el).color);
          const fg = rawFg.a < 1 ? compositeOver(rawFg, bg) : rawFg;
          const l1 = relLum(fg);
          const l2 = relLum(bg);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };

        const cardStyle = getComputedStyle(document.querySelector(".wf-node-card"));
        return {
          theme: document.documentElement.getAttribute("data-theme"),
          rfHasDark: document.querySelector(".react-flow")?.classList.contains("dark") || false,
          cardBorder: cardStyle.borderColor,
          cardBg: cardStyle.backgroundColor,
          ratios: {
            nodeTitle: contrastOf(".wf-node-title"),
            portLabel: contrastOf(".wf-port-label"),
            segActive: contrastOf(".wf-seg-btn.active"),
            toolbarBtn: contrastOf("#btn-wf-presets"),
            viewBtnActive: contrastOf(".topbar-view-btn.active"),
          },
        };
      });

    const lightCheck = await measureWorkflowTheme();
    assert.equal(lightCheck.theme, "light");
    assert.equal(lightCheck.rfHasDark, false);
    assert.notEqual(lightCheck.cardBorder, lightCheck.cardBg);
    for (const [key, val] of Object.entries(lightCheck.ratios)) {
      assert.ok(val >= 4.5, `Light theme ${key} WCAG contrast must be >= 4.5 (got ${val?.toFixed(2)})`);
    }

    // Toggle to dark theme via Topbar button and wait for 140-200ms theme transitions to settle
    await frame.locator("#btn-toggle-theme").click();
    await page.waitForTimeout(260);

    const darkCheck = await measureWorkflowTheme();
    assert.equal(darkCheck.theme, "dark");
    assert.equal(darkCheck.rfHasDark, true);
    assert.notEqual(darkCheck.cardBorder, darkCheck.cardBg);
    assert.notEqual(darkCheck.cardBg, lightCheck.cardBg);
    for (const [key, val] of Object.entries(darkCheck.ratios)) {
      assert.ok(val >= 4.5, `Dark theme ${key} WCAG contrast must be >= 4.5 (got ${val?.toFixed(2)})`);
    }

    // Verify zh-CN labels first, then switch to en via Settings, then back to zh-CN
    assert.equal((await frame.locator("#btn-view-gallery").innerText()).trim(), "画廊");
    assert.equal((await frame.locator("#btn-view-workflow").innerText()).trim(), "画布");
    assert.equal((await frame.locator("#btn-wf-run-full").innerText()).trim(), "运行整图");
    assert.equal((await frame.locator("#btn-wf-export").innerText()).trim(), "导出 JSON");
    assert.equal(
      (await frame.locator('[data-wf-node-id="n_image_gen"] .wf-node-subtitle').innerText()).trim(),
      "图片生成"
    );

    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#cfg-language").click();
    await frame.locator("#cfg-language-menu [data-select-option='en']").click();
    await frame.locator("#btn-save-settings").click();
    await frame.locator("#settings-drawer").waitFor({ state: "detached" });

    assert.equal((await frame.locator("#btn-view-gallery").innerText()).trim(), "Gallery");
    assert.equal((await frame.locator("#btn-view-workflow").innerText()).trim(), "Canvas");
    assert.equal((await frame.locator("#btn-wf-run-full").innerText()).trim(), "Run All");
    assert.equal((await frame.locator("#btn-wf-export").innerText()).trim(), "Export JSON");
    assert.equal(
      (await frame.locator('[data-wf-node-id="n_image_gen"] .wf-node-subtitle').innerText()).trim(),
      "Image Gen"
    );

    const invEn = await inspectFrameInvariants(contentFrame);
    assert.equal(invEn.overflowX, false);
    assert.deepEqual(invEn.overlaps, []);
    assert.deepEqual(invEn.badStepMatches, []);

    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#cfg-language").click();
    await frame.locator("#cfg-language-menu [data-select-option='zh-CN']").click();
    await frame.locator("#btn-save-settings").click();
    await frame.locator("#settings-drawer").waitFor({ state: "detached" });
    assert.equal((await frame.locator("#btn-view-workflow").innerText()).trim(), "画布");

    assert.deepEqual(errors, []);
    await context.close();
  });

  // 6. v1.2.0 Remote GPU nodes, #ec4899 audio port, wired BGM VideoConcat controls, progress bar, Output audio player & Toolbar GPU shutdown
  await t.test("v1.2.0 Remote GPU nodes, audio port (#ec4899), wired BGM concat controls, node progress bar, audio Output & Toolbar GPU shutdown", async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
    const page = await context.newPage();
    const errors = await attachErrorListeners(page);

    const audioOutPath = "/tmp/flow-outputs/bgm_out.wav";
    const remoteWf = {
      id: "wf_remote_all_7",
      name: "Remote GPU All 7 Nodes",
      description: "Verifies all v1.2.0 nodes, audio port, progress, audio output",
      isPreset: false,
      nodes: [
        { id: "vin_1", type: "video_input", position: { x: 0, y: 0 }, data: { config: { videoPath: "/tmp/dance.mp4", precompress: true, targetResolution: "480p", maxFps: 24 } } },
        { id: "bgm_1", type: "bgm_gen", position: { x: 0, y: 260 }, data: { config: { prompt: "synthwave", durationSec: 15, instrumental: true, tags: "", seed: null } } },
        { id: "mt_1", type: "motion_transfer", position: { x: 320, y: 0 }, data: { config: { mode: "move", resolution: "480p", steps: 20, precompress: true, seed: null } } },
        { id: "up_1", type: "video_upscale", position: { x: 640, y: 0 }, data: { config: { scale: 2, targetFps: "60", denoise: 0.3 } } },
        { id: "sfx_1", type: "sfx_gen", position: { x: 640, y: 260 }, data: { config: { prompt: "steps", alignment: "frame_sync", durationSec: null, seed: null } } },
        { id: "lip_1", type: "tts_lipsync", position: { x: 960, y: 0 }, data: { config: { text: "Hi", voicePreset: "default", refAudioPath: "", speed: 1, seed: null } } },
        { id: "mat_1", type: "video_matting", position: { x: 960, y: 260 }, data: { config: { mode: "matting", backgroundColor: "green", refineEdges: true } } },
        { id: "cat_1", type: "video_concat", position: { x: 1280, y: 0 }, data: { config: { slots: ["clip_1", "clip_2"], transition: "none", transitionDuration: 0.5, bgmPath: "", bgmVolume: 0.45, muteOriginalAudio: false, bgmFadeOut: 1.0 } } },
        { id: "out_audio", type: "output", position: { x: 1280, y: 340 }, data: { config: { label: "BGM Out" } } },
      ],
      edges: [
        { id: "e_vin_mt", source: "vin_1", sourceHandle: "video", target: "mt_1", targetHandle: "drivingVideo" },
        { id: "e_bgm_cat", source: "bgm_1", sourceHandle: "audio", target: "cat_1", targetHandle: "bgm" },
        { id: "e_bgm_out", source: "bgm_1", sourceHandle: "audio", target: "out_audio", targetHandle: "media" },
      ],
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:00.000Z",
    };

    const activeRun = {
      id: "wfrun_remote_ui_1",
      workflowId: "wf_remote_all_7",
      workflowName: "Remote GPU All 7 Nodes",
      projectId: "proj_wf_1",
      granularity: "full",
      startNodeId: null,
      force: false,
      status: "running",
      waitingNodeId: null,
      error: "",
      errorCode: null,
      nodeStates: {
        bgm_1: {
          status: "running",
          progress: 65,
          progressMessage: "Synthesizing stems",
          outputs: {},
        },
        out_audio: {
          status: "completed",
          outputs: { mediaType: "audio", items: [audioOutPath] },
        },
      },
      createdAt: "2026-12-17T00:00:00.000Z",
      updatedAt: "2026-12-17T00:00:05.000Z",
    };

    await page.goto(server.url);
    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        const base = defaultStatePayload({ jobs: [] });
        base.settings.remoteWorkerUrl = "https://gpu.trycloudflare.com";
        base.settings.remoteWorkerTokenSet = true;
        base.settings.remoteWorkerTokenMask = "••••1234";
        base.remoteLedger = {
          monthKey: "2026-12",
          estimatedCuUsed: 4.5,
          totalRuntimeSec: 3240,
          lastGpuName: "NVIDIA L4",
          lastHealth: {
            ok: true,
            gpuName: "NVIDIA L4",
            vramTotalGb: 24,
            vramFreeGb: 20,
            idleRemainingSec: 600,
            activeJobId: null,
          },
        };
        return { content: [{ type: "text", text: "ok" }], structuredContent: base };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "flow_list_workflows") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, presets: PRESETS, workflows: [remoteWf] },
        };
      }
      if (name === "list_workflow_runs") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, runs: [activeRun] },
        };
      }
      if (name === "get_media_preview") {
        if (args.path === audioOutPath) {
          return {
            content: [{ type: "text", text: "ok" }],
            structuredContent: {
              path: audioOutPath,
              mimeType: "audio/wav",
              previewable: true,
              dataUrl: "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
            },
          };
        }
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { path: args.path, mimeType: "image/png", previewable: true, dataUrl: TINY_PNG_DATA_URL },
        };
      }
      if (name === "update_settings") {
        const nextState = defaultStatePayload({ jobs: [] });
        nextState.settings = { ...nextState.settings, ...args };
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, state: nextState } };
      }
      if (name === "flow_shutdown_remote_worker") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            shuttingDown: true,
            remoteLedger: { monthKey: "2026-12", estimatedCuUsed: 4.5, totalRuntimeSec: 3240, lastGpuName: "NVIDIA L4", lastHealth: null },
          },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");
    const frameHandle = await page.$("#studio-frame");
    const contentFrame = await frameHandle.contentFrame();

    await frame.locator("#btn-view-workflow").click();
    await frame.locator('[data-wf-node-id="bgm_1"]').waitFor({ state: "visible" });

    // 1. All 7 new node cards render
    for (const nt of [
      "video_input",
      "bgm_gen",
      "video_upscale",
      "motion_transfer",
      "sfx_gen",
      "tts_lipsync",
      "video_matting",
    ]) {
      assert.equal(
        await frame.locator(`.react-flow__node [data-wf-node-type="${nt}"]`).count(),
        1,
        `Missing canvas node card for '${nt}'`
      );
    }

    // 2. #ec4899 audio port token + handle computed color
    const audioPortCheck = await contentFrame.evaluate(() => {
      const token = getComputedStyle(document.documentElement).getPropertyValue("--port-audio").trim();
      const handle = document.querySelector('.react-flow__handle[data-port-type="audio"]');
      return {
        token,
        bg: handle ? getComputedStyle(handle).backgroundColor : null,
      };
    });
    assert.equal(audioPortCheck.token, "#ec4899");
    assert.equal(audioPortCheck.bg, "rgb(236, 72, 153)");

    // 3. Node palette contains all 7 new node types
    await frame.locator("#btn-wf-add-node").click();
    await frame.locator("#wf-node-palette-menu").waitFor({ state: "visible" });
    for (const nt of [
      "video_input",
      "bgm_gen",
      "video_upscale",
      "motion_transfer",
      "sfx_gen",
      "tts_lipsync",
      "video_matting",
    ]) {
      assert.equal(await frame.locator(`#wf-node-palette-menu [data-add-node="${nt}"]`).count(), 1);
    }
    await frame.locator("#btn-wf-add-node").click();

    // 4. VideoConcatNode reveals wired BGM controls (volume/fadeOut/mute) even when bgmPath is empty
    const concatNode = frame.locator('[data-wf-node-id="cat_1"]');
    await concatNode.locator('input[type="checkbox"]').waitFor({ state: "visible" });
    assert.ok(
      (await concatNode.locator('input[type="range"]').count()) >= 2,
      "Wired bgm edge must reveal bgmVolume and bgmFadeOut sliders"
    );

    // 4b. VideoUpscaleNode segmented buttons must stay strictly inside the node card (no horizontal overflow)
    const upscaleOverflow = await contentFrame.evaluate(() => {
      const card = document.querySelector('[data-wf-node-id="up_1"]');
      if (!card) return { found: false, overflowPx: 0 };
      const cardRect = card.getBoundingClientRect();
      let maxOverflow = 0;
      for (const btn of card.querySelectorAll(".wf-seg-btn")) {
        const r = btn.getBoundingClientRect();
        maxOverflow = Math.max(maxOverflow, r.right - cardRect.right, cardRect.left - r.left);
      }
      return { found: true, overflowPx: Math.round(maxOverflow * 10) / 10 };
    });
    assert.equal(upscaleOverflow.found, true, "VideoUpscaleNode card must exist");
    assert.ok(
      upscaleOverflow.overflowPx <= 0.5,
      `VideoUpscaleNode buttons overflowed card by ${upscaleOverflow.overflowPx}px`
    );

    // 5. Running remote node shows percentage pill + .wf-node-progress-wrap bar + progressMessage
    const bgmNode = frame.locator('[data-wf-node-id="bgm_1"]');
    await bgmNode.locator('[data-node-status="running"]').getByText("65%").waitFor({ state: "visible" });
    await bgmNode.locator(`[data-wf-node-progress="bgm_1"]`).getByText("Synthesizing stems").waitFor({ state: "visible" });

    // 6. OutputNode audio player (<audio controls class="wf-audio-player">)
    const audioOutNode = frame.locator('[data-wf-node-id="out_audio"]');
    await audioOutNode.locator("audio.wf-audio-player[controls]").waitFor({ state: "visible" });

    // 7. Toolbar GPU status pill & Release GPU button
    await frame.locator("#wf-remote-gpu-status").getByText("NVIDIA L4").waitFor({ state: "visible" });
    await frame.locator("#btn-wf-shutdown-gpu").click();
    await page.waitForFunction(
      () =>
        Array.isArray(window.__mcpCalls) &&
        window.__mcpCalls.some(
          (c) => c.method === "tools/call" && c.params?.name === "flow_shutdown_remote_worker"
        ),
      null,
      { timeout: 5000 }
    );

    const calls = await page.evaluate(() => window.__mcpCalls);
    const toolCalls = calls.filter((c) => c.method === "tools/call").map((c) => c.params);
    assert.ok(toolCalls.some((p) => p.name === "flow_shutdown_remote_worker"));

    // 7.5 Settings -> Remote GPU priority list UI: add G4, move G4 up to #1, save & verify update_settings payload
    await frame.locator("#btn-sidebar-settings").click();
    await frame.locator("#settings-tab-remote").click();
    await frame.locator("#settings-gpu-priority-list").waitFor({ state: "visible" });
    await frame.locator('[data-add-gpu="G4"]').click();
    const g4Item = frame.locator('[data-gpu-item="G4"]');
    await g4Item.waitFor({ state: "visible" });
    // Move G4 up twice from #3 -> #2 -> #1
    await g4Item.locator("button").first().click();
    await g4Item.locator("button").first().click();
    const allowedVal = await frame.locator("#cfg-remote-allowed-gpus").inputValue();
    assert.equal(allowedVal, "G4, L4, T4");
    await frame.locator("#btn-save-settings").click();
    await page.waitForFunction(
      () =>
        Array.isArray(window.__mcpCalls) &&
        window.__mcpCalls.some(
          (c) => c.method === "tools/call" && c.params?.name === "update_settings"
        ),
      null,
      { timeout: 5000 }
    );
    const saveCalls = await page.evaluate(() =>
      window.__mcpCalls
        .filter((c) => c.method === "tools/call" && c.params?.name === "update_settings")
        .map((c) => c.params.arguments)
    );
    assert.deepEqual(saveCalls[saveCalls.length - 1].remoteWorkerAllowedGpus, ["G4", "L4", "T4"]);
    await frame.locator("#settings-drawer").waitFor({ state: "hidden" });

    // 8. Check light & dark theme + zero horizontal overflow / overlaps
    const invLight = await inspectFrameInvariants(contentFrame);
    assert.equal(invLight.overflowX, false);
    assert.deepEqual(invLight.overlaps, []);

    await frame.locator("#btn-toggle-theme").click();
    await page.waitForTimeout(220);
    const invDark = await inspectFrameInvariants(contentFrame);
    assert.equal(invDark.overflowX, false);
    assert.deepEqual(invDark.overlaps, []);

    assert.deepEqual(errors, []);
    await context.close();
  });

  // 9. Scoped run progress (node / from_node), workflow switch isolation & external workflowsChanged sync
  await t.test("Scoped progress for node/from_node runs, workflow switch isolation & flow_get_workflow({ id }) sync", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = await attachErrorListeners(page);

    const wf = makeConnectionTestWorkflow();
    wf.edges = [
      { id: "e_1", source: "c_prompt", sourceHandle: "out", target: "c_img", targetHandle: "prompt" },
      { id: "e_2", source: "c_img", sourceHandle: "images", target: "c_pick", targetHandle: "images" },
    ];
    let currentRun = {
      id: "wfrun_node_only_1",
      workflowId: wf.id,
      workflowName: wf.name,
      projectId: "proj_wf_1",
      granularity: "node",
      startNodeId: "c_img",
      force: false,
      status: "completed",
      waitingNodeId: null,
      error: "",
      errorCode: null,
      nodeStates: {
        c_img: { status: "completed", cached: false, outputs: { images: ["/tmp/flow-outputs/gal_1.png"] } },
      },
      createdAt: "2026-12-21T09:30:00.000Z",
      updatedAt: "2026-12-21T09:30:10.000Z",
    };
    let revCounter = { state: 1, workflows: 1, runs: 1 };
    const getWorkflowCalls = [];

    await page.goto(server.url);
    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return { content: [{ type: "text", text: "ok" }], structuredContent: defaultStatePayload({ jobs: [] }) };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "flow_list_workflows") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, presets: PRESETS, workflows: [wf] },
        };
      }
      if (name === "flow_get_workflow") {
        getWorkflowCalls.push(args);
        if (args?.id === wf.id) {
          return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, workflow: wf } };
        }
        return { content: [{ type: "text", text: "err" }], structuredContent: { ok: false, error: "invalid id" }, isError: true };
      }
      if (name === "list_workflow_runs") {
        const runs = args?.workflowId === wf.id && currentRun ? [currentRun] : [];
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, runs } };
      }
      if (name === "studio_check_revision") {
        const prevWf = args?.workflowsRevision;
        const prevRuns = args?.runsRevision;
        const wfChanged = prevWf !== undefined && prevWf !== revCounter.workflows;
        const runsChanged = prevRuns !== undefined && prevRuns !== revCounter.runs;
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            stateRevision: revCounter.state,
            workflowsRevision: revCounter.workflows,
            runsRevision: revCounter.runs,
            stateChanged: false,
            workflowsChanged: wfChanged,
            runsChanged,
            changed: wfChanged || runsChanged,
          },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");

    await frame.locator("#btn-view-workflow").click();
    await frame.locator("#workflow-workspace").waitFor({ state: "visible" });

    // 1. Single-node completed run on 6-node workflow must report 1/1 · 100%, not 1/6 · 100%
    const progressText = frame.locator("#wf-run-progress-bar .wf-run-progress-text");
    await progressText.waitFor({ state: "visible" });
    const singleNodeText = (await progressText.textContent())?.trim() || "";
    assert.match(singleNodeText, /1\/1/, `Expected 1/1 for node granularity, got: ${singleNodeText}`);
    assert.match(singleNodeText, /100%/, `Expected 100% for completed node run, got: ${singleNodeText}`);

    // 2. from_node run covering c_img -> c_pick (2 nodes) with 1 done must report 1/2 · 50%
    currentRun = {
      ...currentRun,
      id: "wfrun_from_node_1",
      granularity: "from_node",
      startNodeId: "c_img",
      status: "failed",
      nodeStates: {
        c_img: { status: "completed" },
        c_pick: { status: "failed", error: "mock error" },
      },
    };
    revCounter.workflows += 1;
    revCounter.runs += 1;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await frame.locator("#wf-run-progress-bar .wf-run-progress-text").getByText(/1\/2/).waitFor({ state: "visible", timeout: 5000 });
    const fromNodeText = (await progressText.textContent())?.trim() || "";
    assert.match(fromNodeText, /1\/2/, `Expected 1/2 for from_node granularity, got: ${fromNodeText}`);
    assert.match(fromNodeText, /50%/, `Expected 50% for 1/2 from_node run, got: ${fromNodeText}`);

    // Verify external workflowsChanged sync called flow_get_workflow with { id }, not { workflowId }
    assert.ok(
      getWorkflowCalls.some((c) => c && c.id === wf.id && !("workflowId" in c)),
      `Expected flow_get_workflow({ id: "${wf.id}" }), got: ${JSON.stringify(getWorkflowCalls)}`
    );

    // 3. Switching to a 7-node preset with no runs must hide progress bar (never show 0/7 · 100%)
    await frame.locator("#wf-selector").click();
    await frame.locator('#wf-selector-menu [data-select-option="preset_first_last_frames"]').click();
    await frame.locator("#wf-run-progress-bar").waitFor({ state: "detached", timeout: 5000 });
    assert.equal(await frame.locator("#wf-run-progress-bar").count(), 0);

    assert.deepEqual(errors, []);
    await context.close();
  });

  await t.test("Canvas <-> AI bidirectional sync (updateModelContext, sendMessage), auto-layout, dirty external-update banner, and global-view capability gating", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    let serverWf = {
      id: "wf_ai_sync_1",
      name: "AI Sync Canvas",
      description: "",
      isPreset: false,
      nodes: [
        { id: "p1", type: "prompt", position: { x: 0, y: 0 }, data: { label: "主提示词", config: { text: "initial prompt" } } },
        { id: "img1", type: "image_gen", position: { x: 0, y: 0 }, data: { label: "生图", config: { prompt: "", model: "Nano Banana 3", aspectRatio: "16:9", count: 1 } } },
        { id: "out1", type: "output", position: { x: 0, y: 0 }, data: { label: "输出", config: { label: "Out" } } },
      ],
      edges: [
        { id: "e1", source: "p1", sourceHandle: "out", target: "img1", targetHandle: "prompt" },
        { id: "e2", source: "img1", sourceHandle: "images", target: "out1", targetHandle: "media" },
      ],
      createdAt: "2026-12-25T01:00:00.000Z",
      updatedAt: "2026-12-25T01:00:00.000Z",
    };
    let wfRev = 1;
    let runsRev = 1;

    await page.goto(server.url);
    await page.exposeFunction("__handleToolCall", async (name, args) => {
      if (name === "get_state") {
        return { content: [{ type: "text", text: "ok" }], structuredContent: defaultStatePayload({ jobs: [] }) };
      }
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "flow_list_workflows") {
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, presets: PRESETS, workflows: serverWf ? [serverWf] : [] },
        };
      }
      if (name === "flow_get_workflow") {
        if (!serverWf) {
          return {
            content: [{ type: "text", text: "not found" }],
            structuredContent: { ok: false, code: "NOT_FOUND", error: "workflow deleted" },
            isError: true,
          };
        }
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, workflow: serverWf } };
      }
      if (name === "list_workflow_runs") {
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, runs: [] } };
      }
      if (name === "studio_check_revision") {
        const wfChanged = args?.workflowsRevision !== undefined && args.workflowsRevision !== wfRev;
        const runsChanged = args?.runsRevision !== undefined && args.runsRevision !== runsRev;
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            stateRevision: 1,
            workflowsRevision: wfRev,
            runsRevision: runsRev,
            stateChanged: false,
            workflowsChanged: wfChanged,
            runsChanged,
            changed: wfChanged || runsChanged,
          },
        };
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });

    await page.evaluate(() => window.__mountStudio());
    const frame = page.frameLocator("#studio-frame");

    await frame.locator("#btn-view-workflow").click();
    await frame.locator("#workflow-workspace").waitFor({ state: "visible" });

    // 1. Passive mount must NOT emit ui/update-model-context automatically
    const initialCtxCalls = await page.evaluate(() =>
      window.__mcpCalls.filter((c) => c.method === "ui/update-model-context")
    );
    assert.equal(initialCtxCalls.length, 0, "Must not attach model context before user action");

    // 2. Auto-layout separates stacked (0,0) nodes cleanly and supports Undo
    await frame.locator("#btn-wf-auto-layout").click();
    await page.waitForTimeout(120);
    const afterLayoutXs = await frame.locator(".react-flow__node").evaluateAll((els) =>
      els.map((el) => ({
        id: el.getAttribute("data-id"),
        transform: el.style.transform,
      }))
    );
    const parseX = (tr) => {
      const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(tr || "");
      return m ? Number(m[1]) : NaN;
    };
    const posMap = Object.fromEntries(afterLayoutXs.map((item) => [item.id, parseX(item.transform)]));
    assert.ok(posMap.p1 < posMap.img1 && posMap.img1 < posMap.out1, `Expected layered x order, got ${JSON.stringify(posMap)}`);

    // Verify Auto-Layout truly supports Undo -> restores (0,0), and Redo -> restores layered layout
    await frame.locator("#btn-wf-undo").click();
    await page.waitForTimeout(100);
    const afterUndoXs = await frame.locator(".react-flow__node").evaluateAll((els) =>
      els.map((el) => ({ id: el.getAttribute("data-id"), transform: el.style.transform }))
    );
    const undoPosMap = Object.fromEntries(afterUndoXs.map((item) => [item.id, parseX(item.transform)]));
    assert.equal(undoPosMap.p1, 0);
    assert.equal(undoPosMap.img1, 0);
    assert.equal(undoPosMap.out1, 0);
    await frame.locator("#btn-wf-redo").click();
    await page.waitForTimeout(100);
    const afterRedoXs = await frame.locator(".react-flow__node").evaluateAll((els) =>
      els.map((el) => ({ id: el.getAttribute("data-id"), transform: el.style.transform }))
    );
    const redoPosMap = Object.fromEntries(afterRedoXs.map((item) => [item.id, parseX(item.transform)]));
    assert.ok(redoPosMap.p1 < redoPosMap.img1 && redoPosMap.img1 < redoPosMap.out1);

    // 2a. Deleting an edge via Backspace and clicking Undo must restore the deleted edge
    const edgeCountBefore = await frame.locator(".react-flow__edge").count();
    assert.equal(edgeCountBefore, 2);
    await frame.locator(".react-flow__edge").first().click({ force: true });
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(120);
    assert.equal(await frame.locator(".react-flow__edge").count(), 1, "Deleting selected edge should leave 1 edge");
    await frame.locator("#btn-wf-undo").click();
    await page.waitForTimeout(120);
    assert.equal(await frame.locator(".react-flow__edge").count(), 2, "Undo after edge deletion must restore all 2 edges");

    // 2b. Ask AI when sync is OFF & nothing selected must NOT emit ghost updateModelContext, and MUST inline canvas context in ui/message
    await frame.locator("#btn-wf-ask-ai").click();
    await frame.locator("#wf-ask-ai-input").fill("检查当前画布结构");
    await frame.locator("#btn-wf-ask-ai-send").click();
    await page.waitForTimeout(150);
    const ctxAfterUnsyncedAsk = await page.evaluate(() =>
      window.__mcpCalls.filter((c) => c.method === "ui/update-model-context")
    );
    assert.equal(ctxAfterUnsyncedAsk.length, 0, "Ask AI without active sync must not leave a ghost pending context pill");
    const unsyncedMsgs = await page.evaluate(() =>
      window.__mcpCalls.filter((c) => c.method === "ui/message")
    );
    assert.equal(unsyncedMsgs.length, 1);
    assert.ok(unsyncedMsgs[0].params.content[0].text.includes("检查当前画布结构"));
    assert.ok(unsyncedMsgs[0].params.content[0].text.includes("wf_ai_sync_1"));
    assert.ok(unsyncedMsgs[0].params.content[0].text.includes("initial prompt"));

    // 2c. Ask AI failure keeps popover open and preserves user draft without leaving ghost context
    await page.evaluate(() => window.__setMockConfig({ failSendMessage: true }));
    await frame.locator("#btn-wf-ask-ai").click();
    await frame.locator("#wf-ask-ai-input").fill("失败重试草稿");
    await frame.locator("#btn-wf-ask-ai-send").click();
    await page.waitForTimeout(150);
    assert.equal(await frame.locator("#wf-ask-ai-popover").isVisible(), true);
    assert.equal(await frame.locator("#wf-ask-ai-input").inputValue(), "失败重试草稿");
    // Escape while IME composing must NOT close popover; plain Escape closes and restores focus to #btn-wf-ask-ai
    await frame.locator("#wf-ask-ai-input").evaluate((el) => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(80);
    assert.equal(await frame.locator("#wf-ask-ai-popover").isVisible(), true, "IME Escape must not close Ask AI popover");
    await frame.locator("#wf-ask-ai-input").press("Escape");
    await frame.locator("#wf-ask-ai-popover").waitFor({ state: "detached", timeout: 3000 });
    const activeIdAfterEsc = await frame.locator(":focus").getAttribute("id");
    assert.equal(activeIdAfterEsc, "btn-wf-ask-ai", "Escape must restore focus to Ask AI button");
    await page.evaluate(() => window.__setMockConfig({ failSendMessage: false }));

    // 3. Selecting node p1 triggers ui/update-model-context with pill _meta + selected node + unsaved draft
    await frame.locator('.react-flow__node[data-id="p1"] .wf-node-header').click();
    await page.waitForTimeout(150);
    const ctxAfterSelect = await page.evaluate(() =>
      window.__mcpCalls.filter((c) => c.method === "ui/update-model-context")
    );
    assert.ok(ctxAfterSelect.length >= 1, "Selecting node should trigger ui/update-model-context");
    const lastCtx = ctxAfterSelect[ctxAfterSelect.length - 1].params;
    assert.equal(lastCtx.structuredContent.workflowId, "wf_ai_sync_1");
    assert.deepEqual(lastCtx.structuredContent.selectedNodeIds, ["p1"]);
    assert.equal(lastCtx.structuredContent.isDirty, true);
    assert.ok(lastCtx.content[0].text.includes("initial prompt"));
    assert.ok(lastCtx.content[0]._meta?.["com.google.antigravity/ui"]?.label.includes("已选 1 节点"));

    // 4. Ask AI popover triggers ui/message with user instruction
    await frame.locator("#btn-wf-ask-ai").click();
    await frame.locator("#wf-ask-ai-input").fill("把选中提示词改成赛博朋克风格");
    await frame.locator("#btn-wf-ask-ai-send").click();
    await page.waitForTimeout(150);
    const msgCalls = await page.evaluate(() =>
      window.__mcpCalls.filter((c) => c.method === "ui/message")
    );
    assert.equal(msgCalls.length, 3);
    assert.ok(msgCalls[msgCalls.length - 1].params.content[0].text.includes("把选中提示词改成赛博朋克风格"));
    assert.ok(msgCalls[msgCalls.length - 1].params.content[0].text.includes("p1"));

    // 5. Clicking btn-wf-sync-context toggles off with empty content []
    await frame.locator("#btn-wf-sync-context").click();
    await page.waitForTimeout(120);
    const ctxAfterClear = await page.evaluate(() =>
      window.__mcpCalls.filter((c) => c.method === "ui/update-model-context")
    );
    assert.deepEqual(ctxAfterClear[ctxAfterClear.length - 1].params.content, []);

    // 5a. Host rejecting structuredContent on ui/update-model-context automatically falls back to text-only retry
    await page.evaluate(() => window.__setMockConfig({ rejectStructuredModelContext: true }));
    await frame.locator("#btn-wf-sync-context").click();
    await page.waitForTimeout(150);
    const ctxAfterFallback = await page.evaluate(() =>
      window.__mcpCalls.filter((c) => c.method === "ui/update-model-context")
    );
    const lastFallbackParams = ctxAfterFallback[ctxAfterFallback.length - 1].params;
    assert.equal(lastFallbackParams.structuredContent, undefined, "Retry call must omit structuredContent");
    assert.ok(Array.isArray(lastFallbackParams.content) && lastFallbackParams.content.length === 1);
    await page.evaluate(() => window.__setMockConfig({ rejectStructuredModelContext: false }));
    await frame.locator("#btn-wf-sync-context").click();
    await page.waitForTimeout(120);

    // 5b. Ghost-selection regression: select node -> switch to Gallery -> switch back to Canvas -> selection must be cleared
    await frame.locator('.react-flow__node[data-id="p1"] .wf-node-header').click();
    await page.waitForTimeout(120);
    await frame.locator("#btn-view-gallery").click();
    await page.waitForTimeout(120);
    await frame.locator("#btn-view-workflow").click();
    await frame.locator("#workflow-workspace").waitFor({ state: "visible" });
    const syncBtnTextAfterReturn = (await frame.locator("#btn-wf-sync-context").textContent())?.trim() || "";
    assert.equal(syncBtnTextAfterReturn.includes("1"), false, `Expected cleared selection after gallery switch, got: ${syncBtnTextAfterReturn}`);

    // 5c. Keep Draft suppresses repeated banner on unrelated rev bump, but re-opens on newer updatedAt
    await frame.locator('.react-flow__node[data-id="p1"] textarea').fill("local unsaved edit");
    serverWf = {
      ...serverWf,
      nodes: serverWf.nodes.map((n) =>
        n.id === "p1" ? { ...n, data: { ...n.data, config: { text: "ai update v1" } } } : n
      ),
      updatedAt: "2026-12-25T01:03:00.000Z",
    };
    wfRev += 1;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await frame.locator("#wf-external-update-banner").waitFor({ state: "visible", timeout: 5000 });
    await frame.locator("#btn-wf-keep-draft").click();
    await frame.locator("#wf-external-update-banner").waitFor({ state: "detached", timeout: 5000 });
    // Unrelated rev bump (same updatedAt) must NOT re-open dismissed banner
    wfRev += 1;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForTimeout(250);
    assert.equal(await frame.locator("#wf-external-update-banner").count(), 0);

    // 6. Newer external workflow update while dirty re-opens conflict banner; clicking Load Latest applies it
    serverWf = {
      ...serverWf,
      nodes: serverWf.nodes.map((n) =>
        n.id === "p1" ? { ...n, data: { ...n.data, config: { text: "ai updated cyberpunk prompt" } } } : n
      ),
      updatedAt: "2026-12-25T01:05:00.000Z",
    };
    wfRev += 1;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await frame.locator("#wf-external-update-banner").waitFor({ state: "visible", timeout: 5000 });
    await frame.locator("#btn-wf-load-external").click();
    await frame.locator("#wf-external-update-banner").waitFor({ state: "detached", timeout: 5000 });
    const promptVal = await frame.locator('.react-flow__node[data-id="p1"] textarea').inputValue();
    assert.equal(promptVal, "ai updated cyberpunk prompt");

    // 6b. Narrow side pane (400px): Ask AI popover & Send button must remain fully inside viewport (no clipping)
    await page.setViewportSize({ width: 400, height: 800 });
    await frame.locator("#btn-wf-ask-ai").click();
    await frame.locator("#wf-ask-ai-popover").waitFor({ state: "visible", timeout: 3000 });
    const popBox = await frame.locator("#wf-ask-ai-popover").boundingBox();
    const sendBox = await frame.locator("#btn-wf-ask-ai-send").boundingBox();
    assert.ok(popBox && sendBox, "Ask AI popover and send button should have bounding boxes");
    assert.ok(popBox.x >= 0 && popBox.x + popBox.width <= 400.5, `Popover clipped at narrow viewport: ${JSON.stringify(popBox)}`);
    assert.ok(sendBox.x + sendBox.width <= 400.5, `Send button clipped at narrow viewport: ${JSON.stringify(sendBox)}`);

    // 6c. IME composition Enter must NOT send message
    await frame.locator("#wf-ask-ai-input").fill("nihao");
    const msgCountBeforeIme = await page.evaluate(() =>
      window.__mcpCalls.filter((c) => c.method === "ui/message").length
    );
    await frame.locator("#wf-ask-ai-input").evaluate((el) => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(100);
    const msgCountAfterIme = await page.evaluate(() =>
      window.__mcpCalls.filter((c) => c.method === "ui/message").length
    );
    assert.equal(msgCountAfterIme, msgCountBeforeIme, "IME keyCode=229 Enter must not submit Ask AI");

    // 6d. External deletion (flow_get_workflow -> NOT_FOUND) downgrades active workflow to unsaved draft and skips stale run fetch
    await page.setViewportSize({ width: 1280, height: 820 });
    await frame.locator("#wf-ask-ai-input").press("Escape");
    await frame.locator("#wf-ask-ai-popover").waitFor({ state: "detached", timeout: 3000 });
    const runCallsBeforeDelete = await page.evaluate(() =>
      window.__mcpCalls.filter((c) => c.method === "tools/call" && c.params?.name === "list_workflow_runs").length
    );
    serverWf = null;
    wfRev += 1;
    runsRev += 1;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await frame.locator('#wf-selector[data-value="__draft__"]').waitFor({ state: "visible", timeout: 5000 });
    const runCallsAfterDelete = await page.evaluate(() =>
      window.__mcpCalls.filter((c) => c.method === "tools/call" && c.params?.name === "list_workflow_runs").length
    );
    assert.equal(runCallsAfterDelete, runCallsBeforeDelete, "NOT_FOUND delete must skip stale list_workflow_runs fetch");
    const saveBtnTextAfterDelete = (await frame.locator("#btn-wf-save").textContent()) || "";
    assert.ok(saveBtnTextAfterDelete.includes("*"), `Expected dirty save indicator '*' after NOT_FOUND downgrade, got: ${saveBtnTextAfterDelete}`);

    assert.deepEqual(errors, []);
    await context.close();

    // 7. Global view (no updateModelContext/message host capabilities) must hide AI context/chat buttons
    const globalCtx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const globalPage = await globalCtx.newPage();
    const globalErrors = [];
    globalPage.on("pageerror", (err) => globalErrors.push(err.message));
    await globalPage.goto(server.url);
    await globalPage.evaluate(() => {
      window.__setMockConfig({ capabilities: { serverTools: {}, openLinks: {} } });
    });
    await globalPage.exposeFunction("__handleToolCall", async (name) => {
      if (name === "get_state") return { content: [{ type: "text", text: "ok" }], structuredContent: defaultStatePayload({ jobs: [] }) };
      if (name === "flow_list_models") return defaultModelsResponse();
      if (name === "flow_list_workflows") return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, presets: PRESETS, workflows: [] } };
      if (name === "list_workflow_runs") return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, runs: [] } };
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true } };
    });
    await globalPage.evaluate(() => window.__mountStudio());
    const globalFrame = globalPage.frameLocator("#studio-frame");
    await globalFrame.locator("#btn-view-workflow").click();
    await globalFrame.locator("#workflow-workspace").waitFor({ state: "visible" });
    assert.equal(await globalFrame.locator("#btn-wf-sync-context").count(), 0);
    assert.equal(await globalFrame.locator("#btn-wf-ask-ai").count(), 0);
    assert.deepEqual(globalErrors, []);
    await globalCtx.close();
  });
});
