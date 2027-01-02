import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { FlowStore, FlowStoreError, guessMimeType, validateMediaInputPaths } from "./store.mjs";
import { FlowBrowserManager, sanitizeErrorMessage } from "./browser.mjs";
import { FlowJobRunner } from "./job-runner.mjs";
import { FlowWorkflowStore } from "./workflow-store.mjs";
import { FlowWorkflowRunner } from "./workflow-runner.mjs";
import {
  applyPluginUpdate,
  computeUpdateKey,
  createPluginUpdateChecker,
  getPluginInfo,
  isUpdateCacheFresh,
} from "./updater.mjs";
import { LocalMediaServer, getOrCreateVideoPosterDataUrl } from "./media-server.mjs";
import { extractVideoKeyframes } from "./frame-extractor.mjs";
import {
  RemoteWorkerClient,
  isGpuAllowed,
  redactWorkerSecrets,
  validateRemoteWorkerUrl,
} from "./remote-worker.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const WAIT_CLI_TIMEOUT_MS = 35 * 60 * 1000;

function extractWaitUrlArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--wait-url") {
      return { found: true, url: argv[i + 1] ?? "" };
    }
    if (arg.startsWith("--wait-url=")) {
      return { found: true, url: arg.slice("--wait-url=".length) };
    }
  }
  return { found: false, url: "" };
}

function buildWorkflowWaitCommand(waitUrl, scriptPath = __filename) {
  const safeScript = String(scriptPath).replace(/\\/g, "/");
  return `node "${safeScript}" --wait-url "${waitUrl}"`;
}

function writeAndExit(stream, text, code) {
  const payload = text.endsWith("\n") ? text : `${text}\n`;
  return new Promise((resolve) => {
    let exited = false;
    const done = () => {
      if (exited) return;
      exited = true;
      resolve();
      process.exit(code);
    };
    try {
      stream.write(payload, "utf8", done);
    } catch {
      done();
    }
  });
}

async function runWorkflowWaitCli(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    await writeAndExit(process.stderr, JSON.stringify({ ok: false, error: "Invalid wait URL" }), 2);
    return;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== "http:" ||
    (host !== "127.0.0.1" && host !== "localhost") ||
    !parsed.pathname.startsWith("/__workflow_wait/")
  ) {
    await writeAndExit(
      process.stderr,
      JSON.stringify({
        ok: false,
        error: "Wait URL must target http://127.0.0.1 or http://localhost /__workflow_wait/ endpoint",
      }),
      2
    );
    return;
  }

  let body;
  try {
    body = await new Promise((resolve, reject) => {
      const req = http.get(parsed, (res) => {
        const chunks = [];
        res.on("error", reject);
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode || 0,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      });
      req.setTimeout(WAIT_CLI_TIMEOUT_MS, () => {
        req.destroy(new Error("Workflow wait request timed out after 35 minutes"));
      });
      req.on("error", reject);
    });
  } catch (err) {
    await writeAndExit(
      process.stderr,
      JSON.stringify({ ok: false, error: err?.message || String(err) }),
      1
    );
    return;
  }

  if (body.statusCode !== 200) {
    const errText =
      body.text && body.text.trim()
        ? body.text
        : JSON.stringify({ ok: false, error: `HTTP ${body.statusCode}` });
    await writeAndExit(process.stderr, errText, 1);
    return;
  }

  await writeAndExit(process.stdout, body.text, 0);
}

const waitCliArg = extractWaitUrlArg(process.argv.slice(2));
if (waitCliArg.found) {
  await runWorkflowWaitCli(waitCliArg.url);
}
const PLUGIN_VERSION = (() => {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "plugin.json"), "utf8"));
    return String(manifest.version || "1.0.0").trim();
  } catch {
    return "1.0.0";
  }
})();
const APP_URI = "ui://google-flow/studio.html";
const APP_MIME = "text/html;profile=mcp-app";

function parseArgs(argv) {
  const opts = {
    dataDir: path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "google-flow"),
    htmlPath: path.join(PLUGIN_ROOT, "ui", "dist", "studio.html"),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--data-dir=")) {
      opts.dataDir = arg.slice("--data-dir=".length);
    } else if (arg === "--data-dir" && argv[i + 1]) {
      opts.dataDir = argv[++i];
    } else if (arg.startsWith("--html=")) {
      opts.htmlPath = arg.slice("--html=".length);
    } else if (arg === "--html" && argv[i + 1]) {
      opts.htmlPath = argv[++i];
    }
  }
  if (process.env.GOOGLE_FLOW_APP_HTML) {
    opts.htmlPath = process.env.GOOGLE_FLOW_APP_HTML;
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const store = new FlowStore(opts.dataDir);
const pluginUpdateChecker = createPluginUpdateChecker({
  pluginDir: PLUGIN_ROOT,
  readCache: () => store.getUpdateCache(),
  writeCache: (entry) => store.setUpdateCache(entry),
});

function resolveFreshCachedUpdate(state, pluginInfo) {
  const settings = state?.settings || {};
  if (settings.autoCheckUpdates === false) {
    return null;
  }
  const cached = store.getUpdateCache();
  if (
    !isUpdateCacheFresh(cached, {
      channel: settings.updateChannel || "stable",
      previewBranch: settings.previewBranch || "alpha",
      pluginInfo,
    })
  ) {
    return null;
  }
  const updateKey = cached.updateKey || computeUpdateKey(cached);
  const dismissed = Boolean(
    cached.hasUpdate &&
      updateKey &&
      settings.dismissedUpdateKey &&
      settings.dismissedUpdateKey === updateKey
  );
  return {
    ...cached,
    updateKey,
    dismissed,
    cached: true,
  };
}
const browserMgr = new FlowBrowserManager(store);
const runner = new FlowJobRunner({ store, browserMgr });
const workflowStore = new FlowWorkflowStore(opts.dataDir);
const workflowRunner = new FlowWorkflowRunner({
  store,
  workflowStore,
  jobRunner: runner,
  browserMgr,
});
const mediaServer = new LocalMediaServer({
  store,
  workflowRunner,
  workflowStore,
  allowPathCheck: (p) => workflowStore.isRecordedWorkflowMedia(p),
});
try {
  await mediaServer.start();
} catch (err) {
  console.error("[google-flow] local media server failed to start (falling back to data URLs):", err?.message || err);
}

function buildUiCsp() {
  return mediaServer.origin ? { resourceDomains: [mediaServer.origin] } : {};
}

let shuttingDown = false;
async function gracefulShutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await mediaServer.close().catch((err) => {
      console.error("[google-flow] mediaServer close error:", err?.message || err);
    });
    await workflowRunner.shutdown().catch((err) => {
      console.error("[google-flow] workflowRunner shutdown error:", err?.message || err);
    });
    await runner.shutdown().catch((err) => {
      console.error("[google-flow] runner shutdown error:", err?.message || err);
    });
    await browserMgr.close().catch((err) => {
      console.error("[google-flow] browser close error:", err?.message || err);
    });
  } finally {
    process.exit(exitCode);
  }
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    gracefulShutdown(0);
  });
}

process.stdin.on("close", () => {
  gracefulShutdown(0);
});

const server = new McpServer(
  {
    name: "google-flow-studio",
    version: PLUGIN_VERSION,
  },
  {
    capabilities: {
      resources: {},
      tools: {},
    },
  }
);

function loadStudioHtml() {
  if (fs.existsSync(opts.htmlPath)) {
    return fs.readFileSync(opts.htmlPath, "utf8");
  }
  return `<!doctype html><html><body><p>Google Flow Studio UI not built yet. Expected: ${opts.htmlPath}</p></body></html>`;
}

server.registerResource(
  "google-flow-studio-ui",
  APP_URI,
  {
    title: "Google Flow Studio",
    description:
      "Interactive side pane for Google Flow account, credits, image/video generation, queue, and gallery.",
    mimeType: APP_MIME,
    _meta: {
      ui: {
        prefersBorder: false,
        csp: buildUiCsp(),
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: loadStudioHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
            csp: buildUiCsp(),
          },
        },
      },
    ],
  })
);

function inferErrorCode(err) {
  if (err && typeof err.code === "string" && err.code) {
    return err.code;
  }
  const msg = String(err?.message || err || "");
  if (/^\[([A-Z0-9_]+)\]\s*/.test(msg)) {
    return msg.match(/^\[([A-Z0-9_]+)\]/)[1];
  }
  if (/not found/i.test(msg)) return "NOT_FOUND";
  if (/access denied/i.test(msg)) return "ACCESS_DENIED";
  return "INTERNAL_ERROR";
}

function stripCodePrefix(msg) {
  return String(msg || "").replace(/^\[[A-Z0-9_]+\]\s*/, "");
}

function errorEnvelope(code, message, extra = {}) {
  const cleanMsg = stripCodePrefix(message) || "操作失败";
  return {
    isError: true,
    content: [{ type: "text", text: `[${code}] ${cleanMsg}` }],
    structuredContent: {
      ok: false,
      code,
      error: cleanMsg,
      ...extra,
    },
  };
}

function wrapTool(handler) {
  return async (args = {}) => {
    try {
      return await handler(args);
    } catch (err) {
      const code = inferErrorCode(err);
      const rawMessage = err?.message ? String(err.message) : String(err || "Unknown error");
      const token = store.getRemoteWorkerCredentials().token;
      const message = redactWorkerSecrets(rawMessage, token);
      return errorEnvelope(code, message);
    }
  };
}

function summarizeState(state, cachedUpdate = null) {
  const counts = {
    total: state.jobs.length,
    active: state.jobs.filter((j) => j.status === "running" || j.status === "queued").length,
    completed: state.jobs.filter((j) => j.status === "completed").length,
  };
  const email = state.account?.email || state.auth?.accountHint || "";
  const credits =
    state.account?.credits !== null && state.account?.credits !== undefined
      ? `${state.account.credits}`
      : "未知";
  const lines = [
    `Google Flow Studio 状态：`,
    `- 登录状态：${state.auth.status}${email ? ` (${email})` : ""}`,
    `- 剩余积分：${credits}`,
    `- 默认输出目录：${state.outputDir}`,
    `- 任务统计：共 ${counts.total} 条（进行中 ${counts.active}，已完成 ${counts.completed}）`,
  ];
  if (
    state.settings?.autoCheckUpdates !== false &&
    cachedUpdate?.hasUpdate &&
    !cachedUpdate?.dismissed
  ) {
    const branchTag = cachedUpdate.targetBranch ? ` [${cachedUpdate.targetBranch}]` : "";
    lines.push(
      `- 插件更新：发现新版本 v${cachedUpdate.latestVersion}${branchTag}（当前 v${cachedUpdate.currentVersion}），可在侧边栏一键更新`
    );
  }
  return lines.join("\n");
}

function summarizeQueue(jobs = []) {
  return {
    total: jobs.length,
    queued: jobs.filter((j) => j.status === "queued").length,
    running: jobs.filter((j) => j.status === "running").length,
    completed: jobs.filter((j) => j.status === "completed").length,
    failed: jobs.filter((j) => j.status === "failed").length,
    cancelled: jobs.filter((j) => j.status === "cancelled").length,
  };
}

// 1. Primary entrypoint tool: opens or refreshes the Studio UI pane
server.registerTool(
  "open_studio",
  {
    title: "Google Flow Studio",
    description:
      "Open or refresh the Google Flow Studio interactive panel in the side pane. Call with empty arguments to launch or push updated state to the open panel, or specify view/workflowId to switch to the workflow canvas.",
    inputSchema: {
      focusJobId: z.string().optional().describe("Optional job ID to highlight in the panel"),
      notice: z.string().optional().describe("Optional short status banner to display in the panel"),
      view: z
        .enum(["gallery", "workflow"])
        .optional()
        .describe("Optional Studio view to switch to (gallery or workflow)"),
      workflowId: z
        .string()
        .optional()
        .describe("Optional workflow ID to select when opening the workflow view"),
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Google Flow" },
          { type: "global", title: "Google Flow" },
        ],
      },
    },
  },
  wrapTool(async ({ focusJobId, notice, view, workflowId }) => {
    const [state, pluginInfo] = await Promise.all([
      Promise.resolve(store.getState()),
      getPluginInfo(PLUGIN_ROOT),
    ]);
    const cachedUpdate = resolveFreshCachedUpdate(state, pluginInfo);
    return {
      content: [{ type: "text", text: summarizeState(state, cachedUpdate) }],
      structuredContent: {
        ok: true,
        ...state,
        pluginInfo,
        cachedUpdate,
        syncProgress: browserMgr.getSyncProgress(),
        focusJobId: focusJobId || null,
        notice: notice || null,
        view: view || null,
        workflowId: workflowId || null,
      },
    };
  })
);

// 2. Update auth status
server.registerTool(
  "set_auth_status",
  {
    title: "Set Google Flow auth status",
    description:
      "Record whether Google Flow is logged in inside the persistent browser profile.",
    inputSchema: {
      status: z.enum(["unknown", "logged_out", "logged_in", "needs_attention"]),
      accountHint: z.string().optional().describe("Optional account label or email hint"),
      notes: z.string().optional().describe("Short human-readable status note"),
    },
  },
  wrapTool(async ({ status, accountHint, notes }) => {
    const state = store.setAuthStatus({ status, accountHint, notes });
    return {
      content: [
        {
          type: "text",
          text: `已更新 Google Flow 登录状态为 ${status}${accountHint ? ` (${accountHint})` : ""}。`,
        },
      ],
      structuredContent: { ok: true, ...state },
    };
  })
);

// 3. Create a generation job record
server.registerTool(
  "create_job",
  {
    title: "Create Google Flow generation job",
    description:
      "Create and persist a new image or video generation job record in FlowStore.",
    inputSchema: {
      mode: z.enum(["image", "video"]).default("image"),
      videoMode: z.enum(["frames", "ingredients"]).optional().describe("Video generation sub-mode (frames or ingredients)"),
      prompt: z.string().min(1).describe("User prompt describing the image or video"),
      optimizedPrompt: z.string().optional(),
      model: z.string().optional(),
      aspectRatio: z.string().optional().describe("Aspect ratio such as 16:9, 9:16, 21:9, 1:1"),
      duration: z.number().int().min(1).optional(),
      resolution: z.string().optional().describe("Resolution such as 1k/2k (image) or 360p/720p (video)"),
      thinkingLevel: z.enum(["low", "medium", "high"]).optional().describe("Image thinking level for supported Nano Banana models"),
      count: z.number().int().min(1).max(4).optional().describe("Number of outputs (1-4)"),
      referenceImagePath: z.string().optional().describe("Optional local image path"),
      referenceImagePaths: z.array(z.string()).optional().describe("Optional array of local image paths"),
      endFramePath: z.string().optional().describe("Optional local end-frame image path for video"),
      projectId: z.string().optional(),
      autoTranslatePrompt: z.boolean().optional(),
    },
  },
  wrapTool(async (args) => {
    const validated = validateMediaInputPaths({
      mode: args.mode,
      aspectRatio: args.aspectRatio,
      referenceImagePath: args.referenceImagePath,
      referenceImagePaths: args.referenceImagePaths,
      endFramePath: args.endFramePath,
    });
    const { job, state } = store.createJob({
      ...args,
      referenceImagePath: validated.referenceImagePath,
      referenceImagePaths: validated.referenceImagePaths,
      endFramePath: validated.endFramePath,
    });
    return {
      content: [
        {
          type: "text",
          text: `已创建任务 ${job.id}（${job.mode}，${job.model}，${job.aspectRatio}，数量 ${job.count}）。输出目录：${state.outputDir}`,
        },
      ],
      structuredContent: { ok: true, job, state },
    };
  })
);

// 4. Update job status and attach output files
server.registerTool(
  "update_job",
  {
    title: "Update Google Flow job",
    description:
      "Update job status, progress, credits cost, media IDs, optimized prompt, error message, or saved local output file paths.",
    inputSchema: {
      jobId: z.string().min(1),
      status: z.enum(["queued", "running", "completed", "failed", "cancelled"]).optional(),
      optimizedPrompt: z.string().optional(),
      outputPaths: z.array(z.string()).optional().describe("Absolute local file paths of downloaded outputs"),
      error: z.string().optional(),
      progress: z
        .object({
          stage: z.string().optional(),
          percent: z.number().optional(),
          message: z.string().optional(),
        })
        .optional(),
      creditsCost: z.number().min(0).optional(),
      mediaIds: z.array(z.string()).optional(),
      projectId: z.string().optional(),
      model: z.string().optional(),
    },
  },
  wrapTool(async (args) => {
    const { job, state } = store.updateJob(args);
    runner.notifyJobChanged(job.id);
    return {
      content: [
        {
          type: "text",
          text: `已更新任务 ${job.id}：状态=${job.status}，输出文件数=${job.outputs.length}`,
        },
      ],
      structuredContent: { ok: true, job, state },
    };
  })
);

// 5. App-only: fetch fresh state
server.registerTool(
  "get_state",
  {
    title: "Get Studio state",
    description: "App-only tool returning current auth status, account, settings, and job list.",
    inputSchema: {},
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async () => {
    const [state, pluginInfo] = await Promise.all([
      Promise.resolve(store.getState()),
      getPluginInfo(PLUGIN_ROOT),
    ]);
    const cachedUpdate = resolveFreshCachedUpdate(state, pluginInfo);
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: {
        ok: true,
        ...state,
        pluginInfo,
        cachedUpdate,
        syncProgress: browserMgr.getSyncProgress(),
      },
    };
  })
);

// 6. App-only: update settings
server.registerTool(
  "update_settings",
  {
    title: "Update Studio settings",
    description: "App-only tool to persist user defaults including proxyServer and model defaults.",
    inputSchema: {
      flowUrl: z.string().optional(),
      proxyServer: z.string().optional(),
      chromeExecutablePath: z.string().max(1024).optional(),
      compressLargeReferenceImages: z.boolean().optional(),
      defaultMode: z.enum(["image", "video"]).optional(),
      defaultImageModel: z.string().optional(),
      defaultVideoModel: z.string().optional(),
      defaultAspectRatio: z.string().optional(),
      defaultDuration: z.number().int().min(1).optional(),
      defaultResolution: z.string().optional(),
      defaultCount: z.number().int().min(1).max(4).optional(),
      maxCreditsPerJob: z.number().min(0).nullable().optional(),
      maxCreditsPerRun: z.number().min(0).nullable().optional(),
      minCreditsReserve: z.number().min(0).optional(),
      remoteWorkerUrl: z.string().optional(),
      remoteWorkerToken: z.string().nullable().optional(),
      remoteWorkerAllowedGpus: z.array(z.string()).optional(),
      remoteWorkerMonthlyCuCap: z.number().min(1).max(2000).optional(),
      remoteWorkerIdleTimeoutMin: z.number().int().min(1).max(120).optional(),
      remoteWorkerMaxSessionMin: z.number().int().min(5).max(240).optional(),
      remoteWorkerReleaseAfterRun: z.boolean().optional(),
      remoteWorkerColabUrl: z.string().optional(),
      autoTranslatePrompt: z.boolean().optional(),
      language: z.enum(["zh-CN", "en"]).optional(),
      browserMode: z.enum(["headless", "headed"]).optional(),
      jobCooldownSec: z.number().int().min(0).max(60).optional(),
      updateChannel: z.enum(["stable", "preview"]).optional(),
      previewBranch: z.string().max(80).optional(),
      autoCheckUpdates: z.boolean().optional(),
      dismissedUpdateKey: z.string().max(160).optional(),
      outputDir: z.string().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async (patch) => {
    const state = store.updateSettings(patch);
    return {
      content: [{ type: "text", text: "settings updated" }],
      structuredContent: { ok: true, ...state },
    };
  })
);

// 7. App-only: delete job record (cancels active job first)
server.registerTool(
  "delete_job",
  {
    title: "Delete job record",
    description:
      "App-only tool to cancel if active and remove a job entry from history, optionally deleting unreferenced output files.",
    inputSchema: {
      jobId: z.string().min(1),
      deleteFiles: z.boolean().optional(),
      deleteRemote: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ jobId, deleteFiles, deleteRemote }) => {
    const existingJob = store.getJob(jobId);
    if (runner.hasActive(jobId)) {
      runner.cancel(jobId, "任务已删除");
    }
    let remoteDelete = null;
    if (deleteRemote && existingJob) {
      if (Array.isArray(existingJob.mediaIds) && existingJob.mediaIds.length > 0) {
        remoteDelete = await browserMgr
          .deleteProjectMedia({
            projectId: existingJob.projectId || "",
            mediaIds: existingJob.mediaIds,
          })
          .catch((err) => ({ ok: false, attempted: true, deletedCount: 0, error: err?.message || String(err) }));
      } else if (Array.isArray(existingJob.outputs) && existingJob.outputs.length > 0) {
        let deletedCount = 0;
        let lastErr = "";
        for (const out of existingJob.outputs) {
          if (!out?.path) continue;
          const outMode = out.mimeType?.startsWith("video/") || existingJob.mode === "video" ? "video" : "image";
          const r = await browserMgr
            .deleteProjectMediaByContent({
              projectId: existingJob.projectId || "",
              filePath: out.path,
              mode: outMode,
            })
            .catch((err) => ({ ok: false, attempted: true, deletedCount: 0, error: err?.message || String(err) }));
          deletedCount += r.deletedCount || 0;
          if (!r.ok && r.error) lastErr = r.error;
        }
        remoteDelete = {
          ok: !lastErr,
          attempted: true,
          deletedCount,
          ...(lastErr ? { error: lastErr } : {}),
        };
      }
    }
    const res = store.deleteJob(jobId, { deleteFiles: Boolean(deleteFiles) });
    runner.notifyJobChanged(jobId);
    return {
      content: [{ type: "text", text: res.deleted ? "deleted" : "not found" }],
      structuredContent: { ok: true, ...res, ...(remoteDelete ? { remoteDelete } : {}) },
    };
  })
);

// 8. App-only: load local image/video preview (lightweight poster thumbnail + localhost Range stream URL, with optional base64 fallback)
server.registerTool(
  "get_media_preview",
  {
    title: "Get local media preview",
    description:
      "App-only tool to load a recorded output image preview or lightweight video poster thumbnail + localhost Range stream URL (optional base64 fallback).",
    inputSchema: {
      path: z.string().min(1),
      includeVideoDataUrl: z.boolean().optional(),
      includeAudioDataUrl: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ path: filePath, includeVideoDataUrl, includeAudioDataUrl }) => {
    const allowPathCheck = (p) => workflowStore.isRecordedWorkflowMedia(p);
    const verified = store.assertRecordedMediaPath(filePath, { allowPathCheck });
    const mimeType = guessMimeType(verified.target);
    const streamUrl = mediaServer.buildMediaUrl(verified.target);

    if (mimeType.startsWith("video/")) {
      const posterDataUrl = await getOrCreateVideoPosterDataUrl({
        realTarget: verified.realTarget,
        stat: verified.stat,
        thumbnailsDir: store.thumbnailsDir,
      });
      if (includeVideoDataUrl) {
        const base = store.readRecordedMediaPreview({
          path: filePath,
          includeVideoDataUrl: true,
          includeAudioDataUrl: Boolean(includeAudioDataUrl),
          allowPathCheck,
        });
        const preview = {
          ...base,
          previewable: Boolean(base.previewable || streamUrl),
          posterDataUrl,
          streamUrl,
        };
        return {
          content: [{ type: "text", text: preview.previewable ? "ok" : "not previewable" }],
          structuredContent: { ok: true, ...preview },
        };
      }
      const preview = {
        path: verified.target,
        filename: path.basename(verified.target),
        mimeType,
        size: verified.stat.size,
        previewable: Boolean(streamUrl),
        dataUrl: null,
        posterDataUrl,
        streamUrl,
      };
      return {
        content: [{ type: "text", text: preview.previewable || posterDataUrl ? "ok" : "not previewable" }],
        structuredContent: { ok: true, ...preview },
      };
    }

    const base = store.readRecordedMediaPreview({
      path: filePath,
      includeVideoDataUrl: Boolean(includeVideoDataUrl),
      includeAudioDataUrl: Boolean(includeAudioDataUrl),
      allowPathCheck,
    });
    const preview = {
      ...base,
      previewable: Boolean(base.previewable || streamUrl),
      streamUrl,
    };
    return {
      content: [{ type: "text", text: preview.previewable ? "ok" : "not previewable" }],
      structuredContent: { ok: true, ...preview },
    };
  })
);

// 9. App-only: import cookies exported from user's local browser and verify login
server.registerTool(
  "browser_import_cookies",
  {
    title: "Import Flow cookies and verify",
    description:
      "App-only tool that imports Cookie JSON, Cookie header, or cookies.txt into the plugin's persistent Chromium profile and verifies Google Flow login status & credits.",
    inputSchema: {
      cookiesText: z.string().min(1),
      accountsCookiesText: z.string().optional(),
      url: z.string().optional(),
      append: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ cookiesText, accountsCookiesText, url, append }) => {
    const res = await browserMgr.importCookiesAndVerify(cookiesText, url, {
      append: Boolean(append),
      accountsCookiesText: accountsCookiesText || "",
    });
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: { ok: true, ...res },
    };
  })
);

// 10. App-only: silently check persistent browser auth status
server.registerTool(
  "browser_check_auth",
  {
    title: "Check Flow login status",
    description:
      "App-only tool to verify whether the persistent Chromium session is logged into Google Flow and refresh account/credits.",
    inputSchema: {
      url: z.string().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ url }) => {
    const res = await browserMgr.checkAuthSilent(url);
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: { ok: true, ...res },
    };
  })
);

// 11. App-only: clear local persistent browser profile (sign out)
server.registerTool(
  "browser_clear_auth",
  {
    title: "Clear Flow login session",
    description: "App-only tool to wipe the local persistent Chromium profile and sign out.",
    inputSchema: {},
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async () => {
    const res = await browserMgr.clearProfile();
    return {
      content: [{ type: "text", text: "cleared" }],
      structuredContent: { ok: true, ...res },
    };
  })
);

// 11b. App-only: open a visible Chrome window bound to chrome-profile for full Google login
server.registerTool(
  "browser_open_login_window",
  {
    title: "Open visible Chrome login window",
    description:
      "App-only tool to close the headless browser and open a visible Chrome window using the persistent chrome-profile so the user can complete a full Google Flow login (capturing accounts.google.com refresh cookies).",
    inputSchema: {
      url: z.string().url().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ url } = {}) => {
    const res = await browserMgr.openLoginWindow(url);
    return {
      content: [{ type: "text", text: res.message || "login window opened" }],
      structuredContent: res,
    };
  })
);

// 12. Query / refresh account status, credits, and optional reCAPTCHA readiness
server.registerTool(
  "flow_get_account_status",
  {
    title: "Get Google Flow account & credits status",
    description:
      "Query or refresh Google Flow login status, account email, live remaining credits, available models, queue summary, and optional project reCAPTCHA readiness.",
    inputSchema: {
      refresh: z
        .boolean()
        .optional()
        .describe("Force headless browser refresh (defaults to true when logged in or stale > 60s)"),
      checkRecaptcha: z
        .boolean()
        .optional()
        .describe("When true, navigates to active project route to probe grecaptcha.enterprise"),
    },
  },
  wrapTool(async ({ refresh, checkRecaptcha } = {}) => {
    const current = store.getState();
    const isStale =
      !current.account?.lastSyncedAt ||
      Date.now() - Date.parse(current.account.lastSyncedAt) > 60000;
    const shouldRefresh =
      refresh !== undefined
        ? Boolean(refresh)
        : current.auth.status === "logged_in" && isStale;

    const res = await browserMgr.getAccountStatus({
      refresh: shouldRefresh,
      checkRecaptcha: Boolean(checkRecaptcha),
    });
    const email = res.account?.email || res.auth?.accountHint || "未知账号";
    const creditsStr =
      res.account?.credits !== null && res.account?.credits !== undefined
        ? `${res.account.credits}`
        : "未知";
    return {
      content: [
        {
          type: "text",
          text: `Google Flow 账号状态：${res.auth.status}（${email}），剩余积分：${creditsStr}，队列：进行中 ${res.queueSummary.running + res.queueSummary.queued} / 共 ${res.queueSummary.total}。`,
        },
      ],
      structuredContent: {
        ok: true,
        ...res,
      },
    };
  })
);

// 13. Enqueue & execute real Google Flow image/video generation
server.registerTool(
  "flow_generate",
  {
    title: "Generate image or video with Google Flow",
    description:
      "Validate local reference inputs, enqueue a Google Flow image or video generation job, and execute it in headless Chromium.",
    inputSchema: {
      mode: z.enum(["image", "video"]).optional(),
      videoMode: z.enum(["frames", "ingredients"]).optional(),
      prompt: z.string().min(1),
      optimizedPrompt: z.string().optional(),
      musicPrompt: z.string().optional(),
      model: z.string().optional(),
      aspectRatio: z.string().optional(),
      count: z.number().int().min(1).max(4).optional(),
      duration: z.number().int().min(1).optional(),
      resolution: z.string().optional(),
      thinkingLevel: z.enum(["low", "medium", "high"]).optional(),
      referenceImagePath: z.string().optional(),
      referenceImagePaths: z.array(z.string()).optional(),
      endFramePath: z.string().optional(),
      projectId: z.string().optional(),
      maxCredits: z.number().min(0).nullable().optional(),
      autoTranslatePrompt: z.boolean().optional(),
      wait: z.boolean().optional(),
      waitTimeoutMs: z.number().int().min(100).max(600000).optional(),
    },
  },
  wrapTool(async (args) => {
    const current = store.getState();
    const effectiveMode = args.mode || current.settings.defaultMode || "image";
    let effectiveAspectRatio = args.aspectRatio || current.settings.defaultAspectRatio || "16:9";
    if (
      effectiveMode === "video" &&
      !args.aspectRatio &&
      effectiveAspectRatio !== "16:9" &&
      effectiveAspectRatio !== "9:16"
    ) {
      effectiveAspectRatio = "16:9";
    }

    // Pre-Chrome validation
    const validated = validateMediaInputPaths({
      mode: effectiveMode,
      aspectRatio: effectiveAspectRatio,
      referenceImagePath: args.referenceImagePath,
      referenceImagePaths: args.referenceImagePaths,
      endFramePath: args.endFramePath,
    });

    const { job } = store.createJob({
      mode: effectiveMode,
      videoMode: args.videoMode,
      prompt: args.prompt,
      optimizedPrompt: args.optimizedPrompt,
      musicPrompt: args.musicPrompt,
      model: args.model,
      aspectRatio: effectiveAspectRatio,
      duration: args.duration,
      resolution: args.resolution,
      thinkingLevel: args.thinkingLevel,
      count: args.count,
      referenceImagePath: validated.referenceImagePath,
      referenceImagePaths: validated.referenceImagePaths,
      endFramePath: validated.endFramePath,
      projectId: args.projectId || current.account?.activeProjectId || "",
      maxCredits: args.maxCredits,
      autoTranslatePrompt: args.autoTranslatePrompt,
    });

    runner.enqueue(job.id);

    if (args.wait === false) {
      return {
        content: [
          {
            type: "text",
            text: `已将任务 ${job.id} 加入生成队列（${job.mode} / ${job.model} / ${job.aspectRatio}）。`,
          },
        ],
        structuredContent: {
          ok: true,
          timedOutWhileWaiting: false,
          job: store.getJob(job.id) || job,
          state: store.getState(),
        },
      };
    }

    const timeoutMs =
      args.waitTimeoutMs !== undefined
        ? Math.max(100, Math.min(600000, Number(args.waitTimeoutMs)))
        : 50000;

    const waitRes = await runner.waitForJob(job.id, timeoutMs);
    if (waitRes.timedOutWhileWaiting) {
      return {
        content: [
          {
            type: "text",
            text: `任务 ${job.id} 仍在后台执行中（当前阶段：${waitRes.job?.progress?.stage || waitRes.job?.status}，${waitRes.job?.progress?.percent ?? 0}%）。请调用 flow_get_job({ jobId: "${job.id}" }) 继续轮询结果。`,
          },
        ],
        structuredContent: {
          ok: true,
          timedOutWhileWaiting: true,
          job: waitRes.job,
          state: waitRes.state,
        },
      };
    }

    if (waitRes.deleted || !waitRes.job) {
      return errorEnvelope("NOT_FOUND", `任务 ${job.id} 在执行期间被删除。`, {
        state: waitRes.state,
      });
    }

    if (waitRes.job.status === "failed") {
      const code = inferErrorCode(waitRes.job.error);
      return errorEnvelope(code, waitRes.job.error || "生成失败", {
        job: waitRes.job,
        state: waitRes.state,
      });
    }

    if (waitRes.job.status === "cancelled") {
      return {
        content: [{ type: "text", text: `任务 ${job.id} 已取消。` }],
        structuredContent: {
          ok: true,
          cancelled: true,
          timedOutWhileWaiting: false,
          job: waitRes.job,
          state: waitRes.state,
        },
      };
    }

    const outputPaths = (waitRes.job.outputs || []).map((o) => o.path).filter(Boolean);
    const files = outputPaths.join(", ");
    return {
      content: [
        {
          type: "text",
          text: `任务 ${job.id}（${waitRes.job.mode} / ${waitRes.job.model}）生成完成（${outputPaths.length} 个输出）：${files}`,
        },
      ],
      structuredContent: {
        ok: true,
        timedOutWhileWaiting: false,
        outputPaths,
        job: waitRes.job,
        state: waitRes.state,
      },
    };
  })
);

// 14. Poll job status
server.registerTool(
  "flow_get_job",
  {
    title: "Get Google Flow job status",
    description: "Fetch the latest status, progress, outputs, and error details for a jobId.",
    inputSchema: {
      jobId: z.string().min(1),
    },
  },
  wrapTool(async ({ jobId }) => {
    const job = store.getJob(jobId);
    if (!job) {
      throw new FlowStoreError("NOT_FOUND", `Job not found: ${jobId}`);
    }
    const outputPaths = (job.outputs || []).map((o) => o.path).filter(Boolean);
    const outputsSuffix =
      job.status === "completed" && outputPaths.length > 0
        ? `，输出文件：${outputPaths.join(", ")}`
        : "";
    return {
      content: [
        {
          type: "text",
          text: `任务 ${job.id}：状态=${job.status}（${job.progress?.stage || ""} ${job.progress?.percent ?? 0}%）${outputsSuffix}${job.error ? `，错误：${job.error}` : ""}`,
        },
      ],
      structuredContent: {
        ok: true,
        outputPaths,
        job,
        state: store.getState(),
      },
    };
  })
);

// 15. Cancel queued or running job
server.registerTool(
  "flow_cancel_job",
  {
    title: "Cancel Google Flow job",
    description: "Cancel a queued job immediately or abort an active running generation job.",
    inputSchema: {
      jobId: z.string().min(1),
    },
  },
  wrapTool(async ({ jobId }) => {
    const existing = store.getJob(jobId);
    if (!existing) {
      throw new FlowStoreError("NOT_FOUND", `Job not found: ${jobId}`);
    }
    const res = runner.cancel(jobId, "用户取消任务");
    return {
      content: [
        {
          type: "text",
          text: res.cancelled
            ? `已取消任务 ${jobId}。`
            : `任务 ${jobId} 当前已处于终态 (${res.job?.status || existing.status})。`,
        },
      ],
      structuredContent: {
        ok: true,
        ...res,
      },
    };
  })
);

// 16. List supported models and capabilities
server.registerTool(
  "flow_list_models",
  {
    title: "List supported Google Flow models",
    description:
      "Return supported image and video models with aspect ratios, resolutions, thinking levels, durations, and defaults.",
    inputSchema: {},
  },
  wrapTool(async () => {
    const models = store.listModels();
    const state = store.getState();
    return {
      content: [
        {
          type: "text",
          text: `可用图片模型：${models.image.map((m) => m.name).join(" / ")}；可用视频模型：${models.video.map((m) => m.name).join(" / ")}`,
        },
      ],
      structuredContent: {
        ok: true,
        ...models,
        queueSummary: summarizeQueue(state.jobs),
      },
    };
  })
);

// 17. App-only: copy recorded media output to ~/Downloads (with fallback) or custom path
server.registerTool(
  "save_media_copy",
  {
    title: "Save copy of recorded Flow media",
    description:
      "App-only tool to copy a recorded Flow output file to ~/Downloads (or <dataDir>/exports fallback) or a specified targetPath.",
    inputSchema: {
      sourcePath: z.string().min(1),
      targetPath: z.string().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ sourcePath, targetPath }) => {
    const res = store.saveMediaCopy({
      sourcePath,
      targetPath,
      allowPathCheck: (p) => workflowStore.isRecordedWorkflowMedia(p),
    });
    return {
      content: [{ type: "text", text: `已保存副本至 ${res.savedPath}` }],
      structuredContent: res,
    };
  })
);

// 18. App-only: delete a single recorded media output and optionally unlink unreferenced file
server.registerTool(
  "delete_media",
  {
    title: "Delete recorded Flow media output",
    description:
      "App-only tool to remove a recorded media output from job history (and empty completed jobs) and optionally delete the unreferenced local file.",
    inputSchema: {
      path: z.string().min(1),
      jobId: z.string().min(1).optional(),
      deleteFile: z.boolean().optional(),
      deleteRemote: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ path: filePath, jobId, deleteFile, deleteRemote }) => {
    let remoteDelete = null;
    if (deleteRemote) {
      const stateBefore = store.getState();
      const targetJob =
        (jobId ? stateBefore.jobs.find((j) => j.id === jobId) : null) ||
        stateBefore.jobs.find((j) =>
          Array.isArray(j.outputs) && j.outputs.some((o) => o && o.path === filePath)
        );
      if (targetJob && Array.isArray(targetJob.mediaIds) && targetJob.mediaIds.length > 0) {
        // When a job has multiple outputs (e.g. count=2), match by output index if lengths align; otherwise delete job's mediaIds
        const outIdx = Array.isArray(targetJob.outputs)
          ? targetJob.outputs.findIndex((o) => o && o.path === filePath)
          : -1;
        const targetMediaIds =
          outIdx >= 0 && targetJob.mediaIds.length === targetJob.outputs.length
            ? [targetJob.mediaIds[outIdx]]
            : targetJob.mediaIds;
        remoteDelete = await browserMgr
          .deleteProjectMedia({
            projectId: targetJob.projectId || "",
            mediaIds: targetMediaIds,
          })
          .catch((err) => ({ ok: false, attempted: true, deletedCount: 0, error: err?.message || String(err) }));
      } else {
        // Fallback: match the local media file by exact SHA-256 against the Flow project's remote tiles before unlinking
        const matchedOutput = Array.isArray(targetJob?.outputs)
          ? targetJob.outputs.find((o) => o && o.path === filePath)
          : null;
        const inferredMode =
          matchedOutput?.mimeType?.startsWith("video/") ||
          /\.(mp4|webm|mov)$/i.test(filePath) ||
          targetJob?.mode === "video"
            ? "video"
            : "image";
        remoteDelete = await browserMgr
          .deleteProjectMediaByContent({
            projectId: targetJob?.projectId || "",
            filePath,
            mode: inferredMode,
          })
          .catch((err) => ({ ok: false, attempted: true, deletedCount: 0, error: err?.message || String(err) }));
      }
    }
    const res = store.deleteMedia({
      path: filePath,
      jobId,
      deleteFile: deleteFile !== false,
    });
    if (jobId) {
      runner.notifyJobChanged(jobId);
    }
    return {
      content: [{ type: "text", text: "deleted" }],
      structuredContent: { ...res, ...(remoteDelete ? { remoteDelete } : {}) },
    };
  })
);

// 19. App-only: save uploaded reference image into <dataDir>/uploads/
server.registerTool(
  "upload_reference_media",
  {
    title: "Upload reference media image",
    description:
      "App-only tool to save a base64-encoded reference image or end frame into <dataDir>/uploads/ and return its validated local path.",
    inputSchema: {
      filename: z.string().min(1).max(200),
      mimeType: z.string().optional(),
      dataBase64: z.string().min(1),
      allowAudio: z.boolean().optional(),
      allowSubtitle: z.boolean().optional(),
      subtitleOnly: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ filename, mimeType, dataBase64, allowAudio, allowSubtitle, subtitleOnly }) => {
    const res = store.saveUploadedReference({
      filename,
      mimeType,
      dataBase64,
      allowAudio: Boolean(allowAudio),
      allowSubtitle: Boolean(allowSubtitle),
      subtitleOnly: Boolean(subtitleOnly),
    });
    return {
      content: [{ type: "text", text: "uploaded" }],
      structuredContent: res,
    };
  })
);

// 20. App-only: browse local directories for selecting output folder
server.registerTool(
  "browse_directories",
  {
    title: "Browse local directories",
    description:
      "App-only tool to list subdirectories and shortcuts so the user can visually pick or create an output directory.",
    inputSchema: {
      path: z.string().optional(),
      createFolder: z.string().max(120).optional(),
      includeFiles: z.boolean().optional(),
      extensions: z.array(z.string()).optional(),
      fileFilter: z.enum(["video", "executable"]).optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ path: dirPath, createFolder, includeFiles, extensions, fileFilter }) => {
    if (typeof dirPath === "string" && dirPath.includes("\0")) {
      throw new FlowStoreError("INVALID_ARGUMENT", "目录路径包含非法空字节。");
    }
    if (typeof createFolder === "string" && createFolder.includes("\0")) {
      throw new FlowStoreError("INVALID_ARGUMENT", "文件夹名称包含非法空字节。");
    }
    const home = os.homedir();
    const defaultOut = store.defaultOutputDir;
    const currentOut = store.getState().outputDir || defaultOut;
    const isWin = process.platform === "win32";
    const isMac = process.platform === "darwin";
    const isExecFilter = fileFilter === "executable";
    const wantFiles = includeFiles === true || isExecFilter;

    const listWindowsDrives = () => {
      if (!isWin) return [];
      const drives = [];
      for (let code = 65; code <= 90; code += 1) {
        const letter = String.fromCharCode(code);
        const root = `${letter}:\\`;
        try {
          if (fs.existsSync(root)) {
            drives.push({ name: `${letter}:\\`, path: root });
          }
        } catch {
          // ignore inaccessible drive
        }
      }
      return drives;
    };

    const buildShortcuts = (winDrives) => {
      let shortcutCandidates;
      if (isExecFilter) {
        if (isWin) {
          shortcutCandidates = [
            { label: "Program Files", path: process.env.PROGRAMFILES || "C:\\Program Files" },
            { label: "Program Files (x86)", path: process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)" },
            { label: "LocalAppData", path: process.env.LOCALAPPDATA || path.join(home, "AppData", "Local") },
            { label: "全部磁盘", path: "__DRIVES__" },
            ...winDrives.map((d) => ({ label: d.name, path: d.path })),
          ];
        } else if (isMac) {
          shortcutCandidates = [
            { label: "Applications", path: "/Applications" },
            { label: "Applications (~)", path: path.join(home, "Applications") },
            { label: "主目录 (~)", path: home },
          ];
        } else {
          shortcutCandidates = [
            { label: "/usr/bin", path: "/usr/bin" },
            { label: "/snap/bin", path: "/snap/bin" },
            { label: "/usr/local/bin", path: "/usr/local/bin" },
            { label: "主目录 (~)", path: home },
          ];
        }
      } else {
        shortcutCandidates = [
          { label: "默认输出目录", path: defaultOut },
          { label: "主目录 (~)", path: home },
          { label: "Pictures", path: path.join(home, "Pictures") },
          { label: "Downloads", path: path.join(home, "Downloads") },
          { label: "code", path: path.join(home, "code") },
          ...(isWin
            ? [
                { label: "全部磁盘", path: "__DRIVES__" },
                ...winDrives.map((d) => ({ label: d.name, path: d.path })),
              ]
            : []),
        ];
      }
      return shortcutCandidates.filter((s) => {
        if (s.path === "__DRIVES__") return winDrives.length > 0;
        try {
          return fs.existsSync(s.path) && fs.statSync(s.path).isDirectory();
        } catch {
          return false;
        }
      });
    };

    const winDrives = listWindowsDrives();

    const makeDrivesResponse = () => ({
      content: [{ type: "text", text: "__DRIVES__" }],
      structuredContent: {
        ok: true,
        currentPath: "__DRIVES__",
        parentPath: null,
        shortcuts: buildShortcuts(winDrives),
        directories: winDrives,
        ...(wantFiles ? { files: [] } : {}),
      },
    });

    const allowedExtSet = wantFiles && !isExecFilter
      ? new Set(
          (Array.isArray(extensions) && extensions.length > 0
            ? extensions
            : [".mp4", ".webm", ".mov", ".m4v", ".mkv", ".avi"]
          )
            .map((e) => {
              const s = String(e || "").trim().toLowerCase();
              if (!s) return "";
              return s.startsWith(".") ? s : `.${s}`;
            })
            .filter(Boolean)
        )
      : null;

    const rawDirPath = typeof dirPath === "string" ? dirPath.trim() : "";
    const unquotedDirPath =
      rawDirPath.length >= 2 &&
      ((rawDirPath.startsWith('"') && rawDirPath.endsWith('"')) ||
        (rawDirPath.startsWith("'") && rawDirPath.endsWith("'")))
        ? rawDirPath.slice(1, -1).trim()
        : rawDirPath;

    if (isWin && unquotedDirPath === "__DRIVES__") {
      return makeDrivesResponse();
    }

    const resolveDefaultExecStartDir = () => {
      const checkDir = (candidate) => {
        try {
          return Boolean(candidate && fs.existsSync(candidate) && fs.statSync(candidate).isDirectory());
        } catch {
          return false;
        }
      };
      if (isWin) {
        const pf = process.env.PROGRAMFILES || "C:\\Program Files";
        return checkDir(pf) ? pf : "__DRIVES__";
      }
      if (isMac) {
        return checkDir("/Applications") ? "/Applications" : home;
      }
      return checkDir("/usr/bin") ? "/usr/bin" : home;
    };

    const blockedRoots = [
      path.join(home, ".ssh"),
      path.join(home, ".gnupg"),
      path.join(home, ".aws"),
      path.join(home, ".config", "gh"),
    ];
    const isBlockedPath = (candidate) => {
      const resolved = path.resolve(candidate);
      if (blockedRoots.some((b) => resolved === b || resolved.startsWith(b + path.sep))) {
        return true;
      }
      try {
        if (fs.existsSync(resolved)) {
          const real = fs.realpathSync(resolved);
          if (blockedRoots.some((b) => real === b || real.startsWith(b + path.sep))) {
            return true;
          }
        }
      } catch {
        // ignore realpath error
      }
      return false;
    };

    let target;
    if (isExecFilter && !unquotedDirPath) {
      const startDir = resolveDefaultExecStartDir();
      if (isWin && startDir === "__DRIVES__") {
        return makeDrivesResponse();
      }
      target = path.resolve(startDir);
    } else {
      target = path.resolve(
        unquotedDirPath ? unquotedDirPath.replace(/^~(?=[\\/]|$)/, home) : currentOut
      );
    }

    if (isBlockedPath(target)) {
      throw new FlowStoreError("ACCESS_DENIED", "出于安全限制，不允许浏览该敏感目录。");
    }

    if (isExecFilter && fs.existsSync(target)) {
      try {
        const st = fs.statSync(target);
        if (st.isFile() || (isMac && st.isDirectory() && target.toLowerCase().endsWith(".app"))) {
          target = path.dirname(target);
          if (isBlockedPath(target)) {
            throw new FlowStoreError("ACCESS_DENIED", "出于安全限制，不允许浏览该敏感目录。");
          }
        }
      } catch (err) {
        if (err instanceof FlowStoreError) throw err;
      }
    }

    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
      if (isExecFilter) {
        const fallbackDir = resolveDefaultExecStartDir();
        if (isWin && fallbackDir === "__DRIVES__") {
          return makeDrivesResponse();
        }
        target = fs.existsSync(fallbackDir) ? fallbackDir : fs.existsSync(home) ? home : "/";
      } else {
        target = fs.existsSync(home) ? home : "/";
      }
    }

    if (createFolder && createFolder.trim()) {
      const cleanName = createFolder.trim();
      if (cleanName.includes("/") || cleanName.includes("\\") || cleanName === "." || cleanName === "..") {
        throw new FlowStoreError("INVALID_ARGUMENT", "文件夹名称不能包含路径分隔符。");
      }
      const createdPath = path.join(target, cleanName);
      if (isBlockedPath(createdPath)) {
        throw new FlowStoreError("ACCESS_DENIED", "出于安全限制，不允许操作该敏感目录。");
      }
      fs.mkdirSync(createdPath, { recursive: true });
      target = createdPath;
    }

    const parent = path.dirname(target);
    let parentPath = parent && parent !== target ? parent : null;
    if (isWin && !parentPath && winDrives.length > 0) {
      // At a Windows drive root (e.g. C:\), navigating Up shows all available drives
      parentPath = "__DRIVES__";
    }

    const entries = [];
    const fileEntries = [];
    try {
      const dirents = fs.readdirSync(target, { withFileTypes: true });
      for (const d of dirents) {
        if (!d.name || d.name.startsWith(".")) continue;
        const full = path.join(target, d.name);
        let isDir = d.isDirectory();
        let isFile = d.isFile();
        let fileSize = 0;
        let fileMode = 0;
        if (d.isSymbolicLink()) {
          if (isBlockedPath(full)) continue;
          try {
            const st = fs.statSync(full);
            isDir = st.isDirectory();
            isFile = st.isFile();
            fileSize = st.size;
            fileMode = st.mode;
          } catch {
            isDir = false;
            isFile = false;
          }
        } else if (wantFiles && isFile) {
          try {
            const st = fs.statSync(full);
            fileSize = st.size;
            fileMode = st.mode;
          } catch {
            isFile = false;
          }
        }
        if (isExecFilter) {
          if (isMac && isDir && d.name.toLowerCase().endsWith(".app")) {
            fileEntries.push({ name: d.name, path: full, size: 0 });
          } else if (isDir) {
            entries.push({ name: d.name, path: full });
          } else if (isFile) {
            if (isWin) {
              if (path.extname(d.name).toLowerCase() === ".exe") {
                fileEntries.push({ name: d.name, path: full, size: fileSize });
              }
            } else if ((fileMode & 0o111) !== 0) {
              fileEntries.push({ name: d.name, path: full, size: fileSize });
            }
          }
        } else if (isDir) {
          entries.push({ name: d.name, path: full });
        } else if (wantFiles && isFile) {
          const ext = path.extname(d.name).toLowerCase();
          if (allowedExtSet.has(ext)) {
            fileEntries.push({ name: d.name, path: full, size: fileSize });
          }
        }
      }
    } catch {
      // Unreadable directory: return empty list
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    if (wantFiles) {
      fileEntries.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    }

    const shortcuts = buildShortcuts(winDrives);

    return {
      content: [{ type: "text", text: target }],
      structuredContent: {
        ok: true,
        currentPath: target,
        parentPath,
        shortcuts,
        directories: entries.slice(0, 200),
        ...(wantFiles ? { files: fileEntries.slice(0, 200) } : {}),
      },
    };
  })
);

// 21. List Google Flow projects
server.registerTool(
  "flow_list_projects",
  {
    title: "List Google Flow projects",
    description: "Fetch or return the user's Google Flow projects list and active project.",
    inputSchema: {
      refresh: z.boolean().optional().describe("When true, fetch latest project list from Flow"),
    },
  },
  wrapTool(async ({ refresh }) => {
    const res = await browserMgr.listProjects({ refresh: refresh !== false });
    return {
      content: [
        {
          type: "text",
          text: `共找到 ${res.projects.length} 个项目，当前项目：${res.activeProjectTitle || res.activeProjectId || "未选择"}`,
        },
      ],
      structuredContent: { ok: true, ...res },
    };
  })
);

// 22. Select active Google Flow project
server.registerTool(
  "flow_select_project",
  {
    title: "Select active Google Flow project",
    description: "Switch the active Google Flow project used for subsequent generations and media sync.",
    inputSchema: {
      projectId: z.string().min(1),
      title: z.string().optional(),
    },
  },
  wrapTool(async ({ projectId, title }) => {
    const state = store.selectProject(projectId, title || "");
    return {
      content: [
        {
          type: "text",
          text: `已切换当前项目为：${state.account.activeProjectTitle || state.account.activeProjectId}`,
        },
      ],
      structuredContent: {
        ok: true,
        activeProjectId: state.account.activeProjectId,
        activeProjectTitle: state.account.activeProjectTitle,
        projects: state.account.projects || [],
        state,
      },
    };
  })
);

// 23. Create a new Google Flow project
server.registerTool(
  "flow_create_project",
  {
    title: "Create Google Flow project",
    description: "Create a new project in Google Flow and switch to it.",
    inputSchema: {
      title: z.string().max(120).optional().describe("Optional project title"),
    },
  },
  wrapTool(async ({ title }) => {
    const res = await browserMgr.createProject({ title: title || "" });
    return {
      content: [
        {
          type: "text",
          text: `已创建并切换至新项目：${res.activeProjectTitle} (${res.activeProjectId})`,
        },
      ],
      structuredContent: { ok: true, ...res },
    };
  })
);

// 24. Sync all media (images & videos) from the active Flow project into local gallery
server.registerTool(
  "flow_sync_project_media",
  {
    title: "Sync media from Google Flow project",
    description: "Download and sync images and videos from the active (or specified) Google Flow project into the local gallery.",
    inputSchema: {
      projectId: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
  },
  wrapTool(async ({ projectId, limit }) => {
    const res = await browserMgr.syncProjectMedia({ projectId, limit });
    return {
      content: [
        {
          type: "text",
          text: `项目媒体同步完成：发现 ${res.totalFound} 项，新增 ${res.syncedCount} 项，跳过已存在 ${res.skippedCount} 项${res.failedCount ? `，失败 ${res.failedCount} 项` : ""}。`,
        },
      ],
      structuredContent: { ok: true, ...res },
    };
  })
);

// 25. App-only: check GitHub repository for plugin updates (stable or preview branch)
server.registerTool(
  "check_plugin_update",
  {
    title: "Check GitHub for plugin updates",
    description:
      "App-only tool to check GitHub Releases/main (stable) or a configured preview branch for updates. Supports throttled automatic checks (auto=true) with local cache and silent offline fallback.",
    inputSchema: {
      channel: z.enum(["stable", "preview"]).optional(),
      previewBranch: z.string().max(80).optional(),
      auto: z.boolean().optional(),
      force: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ channel, previewBranch, auto = false, force } = {}) => {
    const settings = store.getState().settings || {};
    const effectiveChannel = channel || settings.updateChannel || "stable";
    const effectivePreviewBranch = previewBranch || settings.previewBranch || "alpha";
    const effectiveForce = force !== undefined ? Boolean(force) : !auto;
    const res = await pluginUpdateChecker.check({
      proxyServer: settings.proxyServer || "",
      channel: effectiveChannel,
      previewBranch: effectivePreviewBranch,
      auto: Boolean(auto),
      force: effectiveForce,
      autoCheckUpdates: settings.autoCheckUpdates !== false,
      dismissedUpdateKey: settings.dismissedUpdateKey || "",
    });
    if (!auto && res.hasUpdate && res.updateKey && settings.dismissedUpdateKey === res.updateKey) {
      store.updateSettings({ dismissedUpdateKey: "" });
      res.dismissed = false;
    }
    const text = res.skipped
      ? `自动更新检查已跳过（${res.reason || "disabled"}）`
      : !res.ok
        ? `自动检查更新暂时不可用：${res.error || "网络错误"}`
        : res.hasUpdate
          ? `发现新版本：v${res.latestVersion} [${res.targetBranch || res.defaultBranch}]（当前 v${res.currentVersion}）`
          : `已是最新版本：v${res.currentVersion}`;
    return {
      content: [{ type: "text", text }],
      structuredContent: res,
    };
  })
);

// 26. App-only: apply git update from GitHub repository (stable or preview branch)
server.registerTool(
  "apply_plugin_update",
  {
    title: "Pull latest plugin version from GitHub",
    description:
      "App-only tool invoked explicitly by the user to pull the latest version from stable main or a preview branch and refresh production dependencies if needed.",
    inputSchema: {
      channel: z.enum(["stable", "preview"]).optional(),
      previewBranch: z.string().max(80).optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ channel, previewBranch } = {}) => {
    const settings = store.getState()?.settings || {};
    const effectiveChannel = channel || settings.updateChannel || "stable";
    const effectivePreviewBranch = previewBranch || settings.previewBranch || "alpha";
    const res = await applyPluginUpdate({
      pluginDir: PLUGIN_ROOT,
      proxyServer: settings.proxyServer || "",
      channel: effectiveChannel,
      previewBranch: effectivePreviewBranch,
    });
    const pluginInfo = await getPluginInfo(PLUGIN_ROOT);
    pluginUpdateChecker.recordApplied(pluginInfo, {
      channel: effectiveChannel,
      previewBranch: effectivePreviewBranch,
    });
    if (res.updated && settings.dismissedUpdateKey) {
      store.updateSettings({ dismissedUpdateKey: "" });
    }
    return {
      content: [{ type: "text", text: res.message }],
      structuredContent: { ...res, pluginInfo },
    };
  })
);

async function awaitWorkflowRunResponse(initialRun, { wait, waitTimeoutMs } = {}) {
  if (wait === false) {
    return {
      content: [
        {
          type: "text",
          text: `已启动工作流运行 ${initialRun.id}（${initialRun.workflowName || initialRun.workflowId}，当前状态：${initialRun.status}）。`,
        },
      ],
      structuredContent: {
        ok: true,
        timedOutWhileWaiting: false,
        run: initialRun,
      },
    };
  }

  const timeoutMs =
    waitTimeoutMs !== undefined
      ? Math.max(100, Math.min(600000, Number(waitTimeoutMs)))
      : 50000;

  const waitRes = await workflowRunner.waitForRun(initialRun.id, timeoutMs);
  const run = waitRes.run;

  if (waitRes.timedOutWhileWaiting) {
    const activeRunId = run?.id || initialRun.id;
    const waitUrl = mediaServer.buildWorkflowWaitUrl(activeRunId);
    const waitCommand = waitUrl ? buildWorkflowWaitCommand(waitUrl) : null;
    const hint = waitCommand
      ? "请用 run_command 后台执行 waitCommand（WaitMsBeforeAsync: 500）并立即结束本轮等待系统自动唤醒，工作流完成、暂停或任意节点报错将在 1 秒内即时回调，无需定时轮询。"
      : `请调用 flow_get_workflow_run({ runId: "${activeRunId}" }) 继续轮询。`;
    const text = waitCommand
      ? [
          `工作流运行 ${activeRunId} 仍在后台执行中（状态：${run?.status || "running"}）。`,
          hint,
          `waitCommand: ${waitCommand}`,
          `waitUrl: ${waitUrl}`,
        ].join("\n")
      : `工作流运行 ${activeRunId} 仍在后台执行中（状态：${run?.status || "running"}）。${hint}`;
    return {
      content: [
        {
          type: "text",
          text,
        },
      ],
      structuredContent: {
        ok: true,
        timedOutWhileWaiting: true,
        ...(waitUrl ? { waitUrl, waitCommand } : {}),
        hint,
        run,
      },
    };
  }

  if (!run) {
    return errorEnvelope("NOT_FOUND", `工作流运行 ${initialRun.id} 不存在。`);
  }

  if (run.status === "waiting_input") {
    const waitingNodeId = run.waitingNodeId;
    const candidates = run.nodeStates?.[waitingNodeId]?.outputs?.candidates ?? [];
    return {
      content: [
        {
          type: "text",
          text: `工作流运行 ${run.id} 已暂停等待选图（节点：${waitingNodeId}，共 ${candidates.length} 张候选图）。请调用 flow_resume_workflow_run({ runId: "${run.id}", selectedIndices: [...] }) 继续执行。`,
        },
      ],
      structuredContent: {
        ok: true,
        timedOutWhileWaiting: false,
        waitingForInput: true,
        waitingNodeId,
        candidates,
        run,
      },
    };
  }

  if (run.status === "waiting_worker") {
    const waitingNodeId = run.waitingNodeId;
    const out = run.nodeStates?.[waitingNodeId]?.outputs || {};
    const requiredCapabilities = Array.isArray(out.requiredCapabilities)
      ? out.requiredCapabilities
      : [];
    const colabFallbackCandidates = Array.isArray(out.colabFallbackCandidates)
      ? out.colabFallbackCandidates
      : [];
    const colabNotebookUrl =
      typeof out.colabNotebookUrl === "string"
        ? out.colabNotebookUrl
        : colabFallbackCandidates[0]?.notebookUrl || "";
    const gpuOrderText =
      colabFallbackCandidates.length > 0
        ? colabFallbackCandidates.map((c) => c.gpuType).join(" -> ")
        : "无匹配内置 Colab GPU（请手动启动允许的 GPU 运行时或配置自定义 Notebook URL）";
    const reasonCode = out.reasonCode || "REMOTE_WORKER_NOT_CONFIGURED";
    const reason = out.reason || "尚未连接 Remote GPU Worker";
    const launchGuide = colabNotebookUrl
      ? `若已启用 colab-mcp，请按优先级依次调用 open_colab_browser_connection 打开 ${colabNotebookUrl}（若当前卡型无货或被降级，使用下一档 gpu_type + force_reconnect: true 回退），仅勾选所需能力运行 Cell 1–4，`
      : "当前允许的 GPU 列表未匹配内置 Colab 变体，请手动启动符合允许列表的远程 GPU Worker 或在设置中调整允许 GPU / 自定义 Notebook URL，";
    return {
      content: [
        {
          type: "text",
          text: `工作流运行 ${run.id} 已暂停等待远程 GPU Worker（节点：${waitingNodeId}，原因：${reason}，本次所需能力：${requiredCapabilities.join(", ") || "无"}，GPU 优先级：${gpuOrderText}）。${launchGuide}拿到 Worker URL 与 Token 后调用 flow_configure_remote_worker({ url, token }) 并调用 flow_resume_workflow_run({ runId: "${run.id}" }) 继续执行。`,
        },
      ],
      structuredContent: {
        ok: true,
        timedOutWhileWaiting: false,
        waitingForWorker: true,
        waitingNodeId,
        requiredCapabilities,
        colabNotebookUrl,
        colabFallbackCandidates,
        reasonCode,
        reason,
        run,
      },
    };
  }

  if (run.status === "failed") {
    return errorEnvelope(run.errorCode || "WORKFLOW_FAILED", run.error || "Workflow failed", {
      run,
    });
  }

  if (run.status === "cancelled") {
    return {
      content: [{ type: "text", text: `工作流运行 ${run.id} 已取消。` }],
      structuredContent: {
        ok: true,
        cancelled: true,
        timedOutWhileWaiting: false,
        run,
      },
    };
  }

  return {
    content: [
      {
        type: "text",
        text: `工作流运行 ${run.id}（${run.workflowName || run.workflowId}）已完成。`,
      },
    ],
    structuredContent: {
      ok: true,
      timedOutWhileWaiting: false,
      run,
    },
  };
}

// 27. List built-in presets and user workflows
server.registerTool(
  "flow_list_workflows",
  {
    title: "List Google Flow workflows",
    description: "Return built-in read-only workflow presets and saved user workflows.",
    inputSchema: {},
  },
  wrapTool(async () => {
    const { presets, workflows } = workflowStore.listWorkflows();
    return {
      content: [
        {
          type: "text",
          text: `共有 ${presets.length} 个内置预设工作流与 ${workflows.length} 个自定义工作流。`,
        },
      ],
      structuredContent: {
        ok: true,
        presets,
        workflows,
      },
    };
  })
);

// 28. Get workflow definition by ID
server.registerTool(
  "flow_get_workflow",
  {
    title: "Get Google Flow workflow",
    description: "Fetch a built-in preset or user workflow definition by ID.",
    inputSchema: {
      id: z.string().min(1),
    },
  },
  wrapTool(async ({ id }) => {
    const workflow = workflowStore.getWorkflow(id);
    if (!workflow) {
      throw new FlowStoreError("NOT_FOUND", `工作流不存在: ${id}`);
    }
    return {
      content: [
        {
          type: "text",
          text: `工作流 ${workflow.name}（${workflow.id}），共 ${workflow.nodes.length} 个节点、${workflow.edges.length} 条连线。`,
        },
      ],
      structuredContent: {
        ok: true,
        workflow,
      },
    };
  })
);

// 29. Save or duplicate a user workflow (validates Zod + DAG, optional autoLayout)
server.registerTool(
  "flow_save_workflow",
  {
    title: "Save Google Flow workflow",
    description:
      "Create, update, or duplicate a creative node workflow after validating node schemas, port compatibility, and DAG acyclicity. Built-in presets are read-only and must be duplicated. Omit node positions or set autoLayout=true to arrange nodes automatically without overlap.",
    inputSchema: {
      id: z.string().optional().describe("Existing user workflow ID to update (omit to create new)"),
      name: z.string().optional().describe("Workflow name (1-120 chars; optional when duplicateFromId is set)"),
      description: z.string().optional(),
      nodes: z.array(z.record(z.unknown())).optional().describe("Array of workflow nodes"),
      edges: z.array(z.record(z.unknown())).optional().describe("Array of workflow edges"),
      duplicateFromId: z
        .string()
        .optional()
        .describe("Optional source workflow/preset ID to duplicate"),
      autoLayout: z
        .boolean()
        .optional()
        .describe("When true, automatically computes clean layered DAG positions for all nodes"),
    },
  },
  wrapTool(async (args) => {
    const workflow = workflowStore.saveWorkflow(args);
    return {
      content: [
        {
          type: "text",
          text: `已保存工作流 ${workflow.name}（${workflow.id}），共 ${workflow.nodes.length} 个节点。`,
        },
      ],
      structuredContent: {
        ok: true,
        workflow,
      },
    };
  })
);

// 29b. Atomically patch nodes/edges/config of a workflow without resending the full graph
server.registerTool(
  "flow_patch_workflow",
  {
    title: "Patch Google Flow workflow",
    description:
      "Atomically update, add, or remove specific nodes and edges in an existing workflow (or auto-duplicate a read-only preset with autoDuplicate=true) without resending the entire graph. Validates Zod schemas, port compatibility, and DAG acyclicity before persisting; new nodes without positions are auto-placed cleanly, and autoLayout=true re-layouts the whole graph. Tip: when addEdges references a node added in the same call, pass an explicit id on that addNodes item; replaceExisting=true clears pre-existing edge(s) on target+targetHandle before adding this batch.",
    inputSchema: {
      id: z.string().min(1).describe("Target workflow (or preset when autoDuplicate=true) ID"),
      autoDuplicate: z
        .boolean()
        .optional()
        .describe("When true and id is a read-only preset, clones it to a new user workflow before applying patch"),
      name: z.string().optional().describe("Optional new workflow name"),
      description: z.string().optional().describe("Optional new workflow description"),
      updateNodes: z
        .array(
          z.object({
            id: z.string().min(1),
            label: z.string().optional(),
            position: z
              .object({
                x: z.number().finite(),
                y: z.number().finite(),
              })
              .optional(),
            configPatch: z
              .record(z.unknown())
              .optional()
              .describe("Shallow-merged into existing node.data.config"),
            configReplace: z
              .record(z.unknown())
              .optional()
              .describe("Replaces node.data.config completely"),
          })
        )
        .optional()
        .describe("Existing nodes to patch"),
      addNodes: z
        .array(
          z.object({
            id: z.string().optional().describe("Optional node ID (auto-generated if omitted)"),
            type: z.string().min(1),
            label: z.string().optional(),
            position: z
              .object({
                x: z.number().finite(),
                y: z.number().finite(),
              })
              .optional()
              .describe("Optional canvas coordinates (auto-placed if omitted)"),
            config: z.record(z.unknown()).optional(),
            data: z.record(z.unknown()).optional(),
          })
        )
        .optional()
        .describe("New nodes to add"),
      removeNodeIds: z
        .array(z.string().min(1))
        .optional()
        .describe("Node IDs to delete (incident edges are cascade-removed)"),
      addEdges: z
        .array(
          z.object({
            id: z.string().optional().describe("Optional edge ID (auto-generated if omitted)"),
            source: z.string().min(1),
            sourceHandle: z.string().min(1),
            target: z.string().min(1),
            targetHandle: z.string().min(1),
            replaceExisting: z
              .boolean()
              .optional()
              .describe("When true, removes existing edge(s) connected to the same target+targetHandle before adding"),
          })
        )
        .optional()
        .describe("New edges to add"),
      removeEdgeIds: z
        .array(z.string().min(1))
        .optional()
        .describe("Edge IDs to remove"),
      autoLayout: z
        .boolean()
        .optional()
        .describe("When true, automatically re-layouts all nodes using layered DAG ranking"),
    },
  },
  wrapTool(async (args) => {
    const { workflow, summary } = workflowStore.patchWorkflow(args);
    const parts = [];
    if (summary.autoDuplicatedFrom) parts.push(`已从预设 ${summary.autoDuplicatedFrom} 复制`);
    if (summary.updatedNodeIds.length) parts.push(`更新节点 ${summary.updatedNodeIds.join(", ")}`);
    if (summary.addedNodeIds.length) parts.push(`新增节点 ${summary.addedNodeIds.join(", ")}`);
    if (summary.removedNodeIds.length) parts.push(`删除节点 ${summary.removedNodeIds.join(", ")}`);
    if (summary.addedEdgeIds.length) parts.push(`新增连线 ${summary.addedEdgeIds.length} 条`);
    if (summary.removedEdgeIds.length) parts.push(`移除连线 ${summary.removedEdgeIds.length} 条`);
    if (summary.autoLayoutApplied) parts.push("已自动排版");
    const summaryText = summary.noOp
      ? `工作流 ${workflow.name}（${workflow.id}）无实质变更，未写入磁盘（当前共 ${workflow.nodes.length} 节点、${workflow.edges.length} 连线）。`
      : `已增量更新工作流 ${workflow.name}（${workflow.id}）：${parts.join("；") || "元数据已更新"}（当前共 ${workflow.nodes.length} 节点、${workflow.edges.length} 连线）。`;
    return {
      content: [
        {
          type: "text",
          text: summaryText,
        },
      ],
      structuredContent: {
        ok: true,
        workflow,
        summary,
      },
    };
  })
);

// 30. Delete a user workflow
server.registerTool(
  "flow_delete_workflow",
  {
    title: "Delete Google Flow workflow",
    description: "Delete a saved user workflow by ID (built-in presets cannot be deleted).",
    inputSchema: {
      id: z.string().min(1),
    },
  },
  wrapTool(async ({ id }) => {
    const res = workflowStore.deleteWorkflow(id);
    return {
      content: [{ type: "text", text: `已删除工作流 ${res.id}。` }],
      structuredContent: res,
    };
  })
);

// 31. Run a workflow (full / from_node / node)
server.registerTool(
  "flow_run_workflow",
  {
    title: "Run Google Flow workflow",
    description:
      "Execute a creative workflow (full graph, from_node, or single node) with cross-run caching, active project gallery sync, and optional wait/waitTimeoutMs.",
    inputSchema: {
      workflowId: z.string().min(1),
      granularity: z.enum(["full", "from_node", "node"]).optional(),
      startNodeId: z.string().optional(),
      force: z.boolean().optional(),
      reuseRunId: z.string().optional(),
      projectId: z.string().optional(),
      wait: z.boolean().optional(),
      waitTimeoutMs: z.number().int().min(100).max(600000).optional(),
    },
  },
  wrapTool(async (args) => {
    const { run } = workflowRunner.startRun({
      workflowId: args.workflowId,
      granularity: args.granularity,
      startNodeId: args.startNodeId,
      force: args.force,
      reuseRunId: args.reuseRunId,
      projectId: args.projectId,
    });
    return awaitWorkflowRunResponse(run, {
      wait: args.wait,
      waitTimeoutMs: args.waitTimeoutMs,
    });
  })
);

// 32. Resume a paused (waiting_input) or failed/cancelled workflow run
server.registerTool(
  "flow_resume_workflow_run",
  {
    title: "Resume Google Flow workflow run",
    description:
      "Resume a workflow run paused at a picker node (waiting_input, supplying selectedIndices or selectedPaths) or paused for on-demand Remote GPU Worker startup (waiting_worker, after flow_configure_remote_worker), or retry from failed/cancelled nodes while reusing completed caches.",
    inputSchema: {
      runId: z.string().min(1),
      nodeId: z.string().optional(),
      selectedIndices: z.array(z.number().int().min(0)).optional(),
      selectedPaths: z.array(z.string()).optional(),
      force: z.boolean().optional(),
      wait: z.boolean().optional(),
      waitTimeoutMs: z.number().int().min(100).max(600000).optional(),
    },
  },
  wrapTool(async (args) => {
    const { run } = workflowRunner.resumeRun({
      runId: args.runId,
      nodeId: args.nodeId,
      selectedIndices: args.selectedIndices,
      selectedPaths: args.selectedPaths,
      force: args.force,
    });
    return awaitWorkflowRunResponse(run, {
      wait: args.wait,
      waitTimeoutMs: args.waitTimeoutMs,
    });
  })
);

// 33. Get workflow run status & node states
server.registerTool(
  "flow_get_workflow_run",
  {
    title: "Get Google Flow workflow run",
    description: "Fetch the latest status, nodeStates, outputs, and errors for a workflow runId.",
    inputSchema: {
      runId: z.string().min(1),
    },
  },
  wrapTool(async ({ runId }) => {
    const run = workflowStore.getRun(runId);
    if (!run) {
      throw new FlowStoreError("NOT_FOUND", `Workflow run not found: ${runId}`);
    }
    return {
      content: [
        {
          type: "text",
          text: `工作流运行 ${run.id}：状态=${run.status}${run.waitingNodeId ? `，等待节点=${run.waitingNodeId}` : ""}${run.error ? `，错误=${run.error}` : ""}`,
        },
      ],
      structuredContent: {
        ok: true,
        run,
      },
    };
  })
);

// 34. Cancel an active or waiting workflow run
server.registerTool(
  "flow_cancel_workflow_run",
  {
    title: "Cancel Google Flow workflow run",
    description:
      "Cancel a running, queued, waiting_input, or waiting_worker workflow run and any active generation or remote GPU job.",
    inputSchema: {
      runId: z.string().min(1),
    },
  },
  wrapTool(async ({ runId }) => {
    const res = workflowRunner.cancelRun(runId, "用户取消工作流运行");
    return {
      content: [
        {
          type: "text",
          text: res.cancelled
            ? `已取消工作流运行 ${runId}。`
            : `工作流运行 ${runId} 当前已处于终态 (${res.run?.status})。`,
        },
      ],
      structuredContent: {
        ok: true,
        ...res,
      },
    };
  })
);

// 35. Export sanitized workflow JSON (shared by model and app)
server.registerTool(
  "export_workflow",
  {
    title: "Export sanitized workflow JSON",
    description:
      "Export a workflow definition as a sanitized google-flow-workflow JSON envelope (strips local absolute paths and secrets).",
    inputSchema: {
      id: z.string().min(1),
    },
  },
  wrapTool(async ({ id }) => {
    const exported = workflowStore.exportWorkflow(id);
    const jsonText = JSON.stringify(exported, null, 2);
    const jsonByteLength = Buffer.byteLength(jsonText, "utf8");
    const contentText =
      jsonByteLength <= 128 * 1024
        ? `已导出脱敏工作流「${exported.workflow.name}」（${exported.workflow.nodes.length} 个节点、${exported.workflow.edges.length} 条连线）：\n\`\`\`json\n${jsonText}\n\`\`\``
        : `已导出脱敏工作流「${exported.workflow.name}」（${exported.workflow.nodes.length} 个节点、${exported.workflow.edges.length} 条连线，JSON 体积 ${Math.round(jsonByteLength / 1024)} KB 过大已省略正文，请从 structuredContent.jsonText 读取）。`;
    return {
      content: [{ type: "text", text: contentText }],
      structuredContent: {
        ok: true,
        ...exported,
        jsonText,
      },
    };
  })
);

// 36. Import and validate workflow JSON (shared by model and app)
server.registerTool(
  "import_workflow",
  {
    title: "Import workflow JSON",
    description:
      "Validate and import a google-flow-workflow JSON string (<= 512 KiB, <= 100 nodes) into saved user workflows. Local file paths are defensively sanitized to placeholders.",
    inputSchema: {
      jsonText: z.string().min(1),
    },
  },
  wrapTool(async ({ jsonText }) => {
    const workflow = workflowStore.importWorkflow(jsonText);
    return {
      content: [{ type: "text", text: `已导入工作流 ${workflow.name}（${workflow.id}）` }],
      structuredContent: {
        ok: true,
        workflow,
      },
    };
  })
);

// 37. List recent workflow runs (shared by model and app)
server.registerTool(
  "list_workflow_runs",
  {
    title: "List recent workflow runs",
    description:
      "List recent workflow execution runs (optionally filtered by workflowId) so both the model and Studio UI can look up historical runIds, statuses, waiting nodes, and resume or inspect runs. Defaults to limit=10 with compact node summaries; call flow_get_workflow_run({ runId }) or pass includeNodeStates=true for full per-node outputs.",
    inputSchema: {
      workflowId: z.string().optional().describe("Optional workflow ID to filter runs"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("Maximum number of runs to return (1-50, default 10)"),
      includeNodeStates: z
        .boolean()
        .optional()
        .describe("Include full nodeStates payloads (defaults to true when limit=1, false otherwise to keep responses compact)"),
    },
  },
  wrapTool(async ({ workflowId, limit, includeNodeStates } = {}) => {
    const effectiveLimit = limit !== undefined ? limit : 10;
    const runs = workflowStore.listRuns({ workflowId, limit: effectiveLimit });
    const wantNodeStates =
      includeNodeStates !== undefined ? Boolean(includeNodeStates) : effectiveLimit === 1;
    const responseRuns = wantNodeStates
      ? runs
      : runs.map((r) => {
          const entries = Object.entries(r.nodeStates || {});
          const completedNodes = entries.filter(
            ([, ns]) => ns?.status === "completed" || ns?.status === "skipped"
          ).length;
          return {
            id: r.id,
            workflowId: r.workflowId,
            workflowName: r.workflowName,
            projectId: r.projectId,
            granularity: r.granularity,
            startNodeId: r.startNodeId,
            force: r.force,
            status: r.status,
            waitingNodeId: r.waitingNodeId,
            error: r.error,
            errorCode: r.errorCode,
            nodeCount: entries.length,
            completedNodes,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
          };
        });
    const shown = runs.slice(0, 15);
    const summaryText =
      runs.length === 0
        ? "暂无工作流运行记录。"
        : [
            `共 ${runs.length} 条运行记录${runs.length > shown.length ? `（以下展示最新 ${shown.length} 条，其余 ${runs.length - shown.length} 条已省略）` : ""}：`,
            ...shown.map((r) => {
              const waitPart = r.waitingNodeId ? `，等待节点=${r.waitingNodeId}` : "";
              const errPart = r.error ? `，错误=${String(r.error).slice(0, 80)}` : "";
              return `- ${r.id} | ${r.workflowName || r.workflowId} (${r.workflowId}) | status=${r.status}${waitPart}${errPart} | ${r.updatedAt}`;
            }),
          ].join("\n");
    return {
      content: [{ type: "text", text: summaryText }],
      structuredContent: {
        ok: true,
        runs: responseRuns,
      },
    };
  })
);

// 38. App-only: lightweight in-memory revision check so external MCP tool calls sync into open Studio UI
server.registerTool(
  "studio_check_revision",
  {
    title: "Check Studio state & workflow revisions",
    description:
      "App-only lightweight in-memory revision probe to detect external MCP mutations (jobs, gallery, workflows, runs) with zero disk or browser I/O.",
    inputSchema: {
      stateRevision: z.number().int().min(0).optional(),
      workflowsRevision: z.number().int().min(0).optional(),
      runsRevision: z.number().int().min(0).optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  wrapTool(async ({ stateRevision, workflowsRevision, runsRevision } = {}) => {
    const curStateRev = store.getRevision();
    const wfRevs = workflowStore.getRevisions();
    const stateChanged = stateRevision !== undefined ? curStateRev !== stateRevision : true;
    const workflowsChanged =
      workflowsRevision !== undefined ? wfRevs.workflowsRevision !== workflowsRevision : true;
    const runsChanged = runsRevision !== undefined ? wfRevs.runsRevision !== runsRevision : true;
    const changed = stateChanged || workflowsChanged || runsChanged;
    return {
      content: [{ type: "text", text: changed ? "changed" : "unchanged" }],
      structuredContent: {
        ok: true,
        stateRevision: curStateRev,
        workflowsRevision: wfRevs.workflowsRevision,
        runsRevision: wfRevs.runsRevision,
        stateChanged,
        workflowsChanged,
        runsChanged,
        changed,
      },
    };
  })
);

// 39. Extract batch keyframes from a local reference video
server.registerTool(
  "flow_extract_keyframes",
  {
    title: "Extract keyframes from a local video",
    description:
      "Batch-extract keyframe PNGs from a local video file at explicit timestamps (seconds) or evenly spaced intervals into workflow-frames so they can be used as reference images or start/end frames in generation workflows.",
    inputSchema: {
      videoPath: z.string().min(1).describe("Absolute local path to the reference video (.mp4/.webm/.mov)"),
      timestamps: z
        .array(z.number().min(0))
        .min(1)
        .max(12)
        .optional()
        .describe("Optional list of target timestamps in seconds (e.g. [0, 2.5, 5, 8]). Overrides count when provided."),
      count: z
        .number()
        .int()
        .min(2)
        .max(12)
        .optional()
        .describe("Optional number of evenly spaced keyframes to extract (2-12, default 4) when timestamps is omitted."),
      prefix: z
        .string()
        .max(40)
        .optional()
        .describe("Optional filename prefix for extracted PNGs"),
    },
  },
  wrapTool(async ({ videoPath, timestamps, count, prefix }) => {
    const res = await extractVideoKeyframes({
      videoPath,
      timestamps,
      count,
      prefix,
      outputDir: workflowStore.workflowFramesDir,
    });
    const summaryLines = res.frames.map(
      (f) => `  #${f.index + 1} (${f.timestampSec}s): ${f.path}`
    );
    return {
      content: [
        {
          type: "text",
          text: `已从视频抽取 ${res.count} 张关键帧（总时长 ${res.duration}s）：\n${summaryLines.join("\n")}`,
        },
      ],
      structuredContent: {
        ok: true,
        ...res,
      },
    };
  })
);

// 40. Check Remote GPU Worker health, GPU model lock, and monthly CU budget
server.registerTool(
  "flow_check_remote_worker",
  {
    title: "Check Remote GPU Worker health",
    description:
      "Probe the Remote GPU Worker /v1/health endpoint (using saved settings or unsaved draft URL/token), check GPU model lock and monthly CU budget without returning plaintext secrets.",
    inputSchema: {
      url: z.string().optional().describe("Optional draft Remote Worker URL to test before saving"),
      token: z.string().optional().describe("Optional draft Bearer token to test before saving"),
    },
  },
  wrapTool(async ({ url, token } = {}) => {
    const creds = store.getRemoteWorkerCredentials();
    const state = store.getState();
    const effectiveUrl = validateRemoteWorkerUrl(url !== undefined ? url : creds.url);
    const hasDraftToken =
      token !== undefined && token !== null && !String(token).startsWith("••••");
    const effectiveToken = hasDraftToken ? String(token).trim() : creds.token;

    const client = new RemoteWorkerClient({
      url: effectiveUrl,
      token: effectiveToken,
      proxyServer: state.settings?.proxyServer || "",
    });

    const health = await client.healthCheck();
    const allowedGpus = Array.isArray(state.settings?.remoteWorkerAllowedGpus)
      ? state.settings.remoteWorkerAllowedGpus
      : ["T4", "L4"];
    const gpuAllowed = isGpuAllowed(health.gpuName, allowedGpus);
    const ledgerBefore = store.getRemoteLedger();
    const monthlyCap = Number(state.settings?.remoteWorkerMonthlyCuCap ?? 160);
    const cuGuardOk = !Number.isFinite(monthlyCap) || Number(ledgerBefore.estimatedCuUsed || 0) < monthlyCap;

    const isConfiguredUrl = Boolean(creds.url && effectiveUrl === creds.url);
    const remoteLedger = isConfiguredUrl
      ? store.updateRemoteHealthSnapshot(health)
      : ledgerBefore;

    const warnings = [];
    if (!gpuAllowed) {
      warnings.push(
        `GPU 型号「${health.gpuName || "未知"}」不在允许列表 (${allowedGpus.join(", ")}) 中，执行将被阻止。`
      );
    }
    if (!cuGuardOk) {
      warnings.push(
        `本月预估 CU 已达上限（${Number(remoteLedger.estimatedCuUsed || 0).toFixed(2)} / ${monthlyCap} CU）。`
      );
    }
    if (health.vramTotalGb > 0 && health.vramTotalGb < 20) {
      warnings.push(
        `当前 GPU 显存为 ${health.vramTotalGb} GB（< 20 GB），动作复刻 (motion_transfer) 将自动降级轻量模式。`
      );
    }
    if (
      health.capabilities.includes("minimax_h3") &&
      (health.minimaxH3HardwareOk === false ||
        (health.vramTotalGb > 0 && health.vramTotalGb < 20))
    ) {
      const ramHint =
        typeof health.systemRamGb === "number" && health.systemRamGb > 0
          ? ` / ${health.systemRamGb} GB RAM`
          : "";
      warnings.push(
        `当前硬件（${health.gpuName || "GPU"}，${health.vramTotalGb} GB VRAM${ramHint}）不满足 MiniMax-H3 (minimax_h3) 最低要求（需 ≥ 20 GB VRAM 且 ≥ 24 GB RAM，建议使用 L4 High-RAM / A100 / G4），否则将触发 GPU_VRAM_OR_RAM_INSUFFICIENT。`
      );
    }

    const capSummary = health.capabilities.length > 0 ? health.capabilities.join(", ") : "无";
    return {
      content: [
        {
          type: "text",
          text: `Remote GPU Worker 已连接：${health.gpuName || "GPU"}（${health.vramFreeGb}/${health.vramTotalGb} GB VRAM），支持能力：${capSummary}，GPU 锁定：${gpuAllowed ? "通过" : "拦截"}，CU 配额：${Number(remoteLedger.estimatedCuUsed || 0).toFixed(2)}/${monthlyCap} CU${warnings.length > 0 ? `\n提示：${warnings.join("；")}` : ""}`,
        },
      ],
      structuredContent: {
        ok: true,
        connected: true,
        gpuAllowed,
        cuGuardOk,
        health,
        remoteLedger,
        warnings,
      },
    };
  })
);

// 41. Actively shut down Remote GPU Worker and release Colab runtime
server.registerTool(
  "flow_shutdown_remote_worker",
  {
    title: "Shutdown Remote GPU Worker",
    description:
      "Send POST /v1/shutdown to the configured Remote GPU Worker to immediately release the GPU/Colab runtime and stop CU consumption.",
    inputSchema: {},
  },
  wrapTool(async () => {
    const creds = store.getRemoteWorkerCredentials();
    const currentState = store.getState();
    const client = new RemoteWorkerClient({
      url: creds.url,
      token: creds.token,
      proxyServer: currentState.settings?.proxyServer || "",
    });
    await client.shutdown();
    const remoteLedger = store.markRemoteShutdown();
    const state = store.getState();
    return {
      content: [
        {
          type: "text",
          text: "已向 Remote GPU Worker 发送停机释放指令（POST /v1/shutdown），GPU 运行时即将注销以停止 CU 消耗。",
        },
      ],
      structuredContent: {
        ok: true,
        shuttingDown: true,
        remoteLedger,
        state,
      },
    };
  })
);

// 42. Configure Remote GPU Worker URL/Token (e.g. after on-demand Colab launch via colab-mcp)
server.registerTool(
  "flow_configure_remote_worker",
  {
    title: "Configure Remote GPU Worker",
    description:
      "Save Remote GPU Worker URL and Bearer Token into local settings (never echoing plaintext token), optionally verify /v1/health, GPU model lock, and monthly CU budget. Used after launching Colab on demand via colab-mcp or user input.",
    inputSchema: {
      url: z.string().min(1).describe("Remote Worker base URL (https://... or loopback http://127.0.0.1:...)"),
      token: z.string().min(1).describe("Bearer Token printed by the Remote GPU Worker"),
      releaseAfterRun: z
        .boolean()
        .optional()
        .describe("Optional: automatically call POST /v1/shutdown after workflow completion"),
      colabNotebookUrl: z
        .string()
        .optional()
        .describe("Optional: personal Google Drive Colab notebook URL (https://colab.research.google.com/drive/...)"),
      verify: z
        .boolean()
        .optional()
        .describe("Verify /v1/health immediately after saving (default true)"),
    },
  },
  wrapTool(async ({ url, token, releaseAfterRun, colabNotebookUrl, verify = true } = {}) => {
    const cleanUrl = validateRemoteWorkerUrl(url);
    const cleanToken = String(token || "").trim();
    if (!cleanToken || cleanToken.startsWith("••••")) {
      throw new FlowStoreError("INVALID_ARGUMENT", "请提供有效的 Remote GPU Worker Bearer Token");
    }

    const patch = {
      remoteWorkerUrl: cleanUrl,
      remoteWorkerToken: cleanToken,
      ...(releaseAfterRun !== undefined ? { remoteWorkerReleaseAfterRun: Boolean(releaseAfterRun) } : {}),
      ...(colabNotebookUrl !== undefined ? { remoteWorkerColabUrl: colabNotebookUrl } : {}),
    };
    const state = store.updateSettings(patch);

    let health = null;
    let gpuAllowed = null;
    let cuGuardOk = null;
    let remoteLedger = store.getRemoteLedger();
    const warnings = [];

    if (verify !== false) {
      const client = new RemoteWorkerClient({
        url: cleanUrl,
        token: cleanToken,
        proxyServer: state.settings?.proxyServer || "",
      });
      health = await client.healthCheck();
      const allowedGpus = Array.isArray(state.settings?.remoteWorkerAllowedGpus)
        ? state.settings.remoteWorkerAllowedGpus
        : ["T4", "L4"];
      gpuAllowed = isGpuAllowed(health.gpuName, allowedGpus);
      const monthlyCap = Number(state.settings?.remoteWorkerMonthlyCuCap ?? 160);
      cuGuardOk = !Number.isFinite(monthlyCap) || Number(remoteLedger.estimatedCuUsed || 0) < monthlyCap;
      remoteLedger = store.updateRemoteHealthSnapshot(health);

      if (!gpuAllowed) {
        warnings.push(
          `GPU 型号「${health.gpuName || "未知"}」不在允许列表 (${allowedGpus.join(", ")}) 中，执行将被阻止。`
        );
      }
      if (!cuGuardOk) {
        warnings.push(
          `本月预估 CU 已达上限（${Number(remoteLedger.estimatedCuUsed || 0).toFixed(2)} / ${monthlyCap} CU）。`
        );
      }
      if (
        health.capabilities.includes("minimax_h3") &&
        (health.minimaxH3HardwareOk === false ||
          (health.vramTotalGb > 0 && health.vramTotalGb < 20))
      ) {
        const ramHint =
          typeof health.systemRamGb === "number" && health.systemRamGb > 0
            ? ` / ${health.systemRamGb} GB RAM`
            : "";
        warnings.push(
          `当前硬件（${health.gpuName || "GPU"}，${health.vramTotalGb} GB VRAM${ramHint}）不满足 MiniMax-H3 最低要求（需 ≥ 20 GB VRAM 且 ≥ 24 GB RAM，建议使用 L4 High-RAM / A100 / G4），否则将触发 GPU_VRAM_OR_RAM_INSUFFICIENT。`
        );
      }
    }

    const capSummary =
      Array.isArray(health?.capabilities) && health.capabilities.length > 0
        ? health.capabilities.join(", ")
        : "未检测";
    return {
      content: [
        {
          type: "text",
          text: health
            ? `已保存并连接 Remote GPU Worker（${health.gpuName || "GPU"}，${health.vramFreeGb}/${health.vramTotalGb} GB VRAM），支持能力：${capSummary}，GPU 锁定：${gpuAllowed ? "通过" : "拦截"}。${warnings.length > 0 ? `\n提示：${warnings.join("；")}` : ""}`
            : `已保存 Remote GPU Worker 配置（${cleanUrl}，Token 已脱敏存储）。`,
        },
      ],
      structuredContent: {
        ok: true,
        configured: true,
        connected: Boolean(health),
        gpuAllowed,
        cuGuardOk,
        health,
        remoteLedger,
        warnings,
        remoteWorkerUrl: state.settings?.remoteWorkerUrl || cleanUrl,
        remoteWorkerTokenSet: Boolean(state.settings?.remoteWorkerTokenSet),
        remoteWorkerTokenMasked: state.settings?.remoteWorkerTokenMasked || "",
      },
    };
  })
);

const transport = new StdioServerTransport(process.stdin, process.stdout, {
  maxBufferSize: 20 * 1024 * 1024,
});
await server.connect(transport);
