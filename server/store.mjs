import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { getGpuCuRatePerHour, isGpuAllowed, validateRemoteWorkerUrl } from "./remote-worker.mjs";

export const DEFAULT_FLOW_URL = "https://flow.google.com";
export const DEFAULT_IMAGE_MODEL = "Nano Banana 3";
export const DEFAULT_VIDEO_MODEL = "Omni 1.2 Flash";
export const DEFAULT_THINKING_LEVEL = "medium";
export const DEFAULT_VIDEO_MODE = "frames";
export const IMAGE_ASPECT_RATIOS = [
  "8:1",
  "4:1",
  "21:9",
  "16:9",
  "3:2",
  "4:3",
  "5:4",
  "1:8",
  "1:4",
  "9:16",
  "2:3",
  "3:4",
  "4:5",
  "1:1",
];
export const VIDEO_ASPECT_RATIOS = ["16:9", "9:16"];
export const THINKING_LEVELS = ["low", "medium", "high"];
export const VIDEO_MODES = ["frames", "ingredients"];
export const IMAGE_PREVIEW_MAX_BYTES = 4 * 1024 * 1024;
export const VIDEO_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const UPLOAD_MAX_BASE64_CHARS = 14 * 1024 * 1024;
export const SUBTITLE_MAX_BYTES = 2 * 1024 * 1024;

export const SUPPORTED_MEDIA_INPUT_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".heic",
  ".avif",
]);

export const SUPPORTED_AUDIO_INPUT_EXTS = new Set([
  ".mp3",
  ".wav",
  ".m4a",
  ".aac",
  ".ogg",
  ".flac",
]);

export const SUPPORTED_SUBTITLE_INPUT_EXTS = new Set([".srt", ".ass"]);

const EXT_BY_IMAGE_MIME = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/heic": ".heic",
  "image/heif": ".heic",
  "image/avif": ".avif",
};

const EXT_BY_AUDIO_MIME = {
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/m4a": ".m4a",
  "audio/aac": ".aac",
  "audio/ogg": ".ogg",
  "audio/flac": ".flac",
};

const EXT_BY_SUBTITLE_MIME = {
  "application/x-subrip": ".srt",
  "text/srt": ".srt",
  "text/x-ssa": ".ass",
  "text/x-ass": ".ass",
};

export const IMAGE_MODELS = [
  {
    id: "Nano Banana 3",
    name: "Nano Banana 3",
    mode: "image",
    isDefault: true,
    aspectRatios: [...IMAGE_ASPECT_RATIOS],
    resolutions: ["1k", "2k"],
    defaultResolution: "2k",
    thinkingLevels: [...THINKING_LEVELS],
    defaultThinkingLevel: "medium",
    maxCount: 4,
    capabilities: ["t2i", "i2i", "ingredients", "resolution", "thinking"],
  },
  {
    id: "Nano Banana 2.1",
    name: "Nano Banana 2.1",
    mode: "image",
    isDefault: false,
    aspectRatios: [...IMAGE_ASPECT_RATIOS],
    resolutions: [],
    thinkingLevels: [...THINKING_LEVELS],
    defaultThinkingLevel: "medium",
    maxCount: 4,
    capabilities: ["t2i", "i2i", "ingredients", "thinking"],
  },
  {
    id: "Nano Banana 2 Lite",
    name: "Nano Banana 2 Lite",
    mode: "image",
    isDefault: false,
    aspectRatios: [...IMAGE_ASPECT_RATIOS],
    resolutions: [],
    thinkingLevels: [],
    maxCount: 4,
    capabilities: ["t2i", "i2i", "ingredients"],
  },
];

export const VIDEO_MODELS = [
  {
    id: "Omni 1.2 Flash",
    name: "Omni 1.2 Flash",
    mode: "video",
    isDefault: true,
    videoModes: [...VIDEO_MODES],
    aspectRatios: [...VIDEO_ASPECT_RATIOS],
    resolutions: ["360p", "720p"],
    defaultResolution: "720p",
    durationControl: "slider",
    durations: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    defaultDuration: 8,
    maxCount: 4,
    capabilities: ["t2v", "i2v", "frames", "ingredients", "resolution", "duration_slider"],
  },
  {
    id: "Veo 3.1 - Lite",
    name: "Veo 3.1 - Lite",
    mode: "video",
    isDefault: false,
    videoModes: [...VIDEO_MODES],
    aspectRatios: [...VIDEO_ASPECT_RATIOS],
    resolutions: [],
    durationControl: "none",
    durations: [],
    maxCount: 4,
    capabilities: ["t2v", "i2v", "frames", "ingredients"],
  },
];

export function listModels() {
  return {
    image: IMAGE_MODELS.map((m) => ({ ...m })),
    video: VIDEO_MODELS.map((m) => ({ ...m })),
    defaults: {
      image: DEFAULT_IMAGE_MODEL,
      video: DEFAULT_VIDEO_MODEL,
    },
  };
}

const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".avif": "image/avif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".srt": "application/x-subrip",
  ".ass": "text/x-ssa",
};

export function guessMimeType(filePath) {
  const ext = path.extname(filePath || "").toLowerCase();
  return MIME_BY_EXT[ext] || "application/octet-stream";
}

export function estimateJobCredits({ mode, model, count, resolution, duration } = {}) {
  const n = Math.max(1, Math.min(4, Math.round(Number(count || 1))));
  if (mode === "image") {
    return 0;
  }
  const m = String(model || "");
  const dur = Math.max(3, Math.min(15, Math.round(Number(duration || 8))));
  const is360p = String(resolution || "").toLowerCase() === "360p";

  if (/omni\s*1\.2/i.test(m)) {
    const perSec = is360p ? 2 : 4;
    return perSec * dur * n;
  }
  if (/omni\s*1\.1/i.test(m)) {
    const perSec = is360p ? 1 : 2;
    return perSec * dur * n;
  }
  if (/quality/i.test(m)) return 100 * n;
  if (/fast/i.test(m)) return 20 * n;
  return 10 * n;
}

function currentMonthKey() {
  return new Date().toISOString().slice(0, 7);
}

function maskSecretToken(rawToken = "") {
  const s = typeof rawToken === "string" ? rawToken.trim() : "";
  if (!s) return "";
  if (s.length < 4) return "••••";
  return `••••${s.slice(-4)}`;
}

function sanitizeExecutablePathInput(raw) {
  let s = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  while (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s.slice(0, 1024).trim();
}

export class FlowStoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "FlowStoreError";
    this.code = code;
  }
}

const VALID_JOB_STATUSES = new Set([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);

function defaultProgressForStatus(status, error = "") {
  switch (status) {
    case "running":
      return { stage: "preparing", percent: 5, message: "正在执行" };
    case "completed":
      return { stage: "completed", percent: 100, message: "已完成" };
    case "cancelled":
      return { stage: "failed", percent: 0, message: error || "已取消" };
    case "failed":
      return { stage: "failed", percent: 0, message: error || "执行失败" };
    case "queued":
    default:
      return { stage: "queued", percent: 0, message: "等待执行" };
  }
}

function normalizeProgress(rawProgress, status, error) {
  const fallback = defaultProgressForStatus(status, error);
  if (!rawProgress || typeof rawProgress !== "object") {
    return fallback;
  }
  const pct = Number(rawProgress.percent);
  return {
    stage:
      typeof rawProgress.stage === "string" && rawProgress.stage.trim()
        ? rawProgress.stage.trim()
        : fallback.stage,
    percent: Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : fallback.percent,
    message:
      typeof rawProgress.message === "string"
        ? rawProgress.message
        : fallback.message,
  };
}

function normalizeOutputEntry(entry) {
  if (!entry) return null;
  const rawPath = typeof entry === "string" ? entry : entry.path;
  const trimmed = String(rawPath || "").trim();
  if (!trimmed) return null;
  const abs = path.resolve(trimmed);
  let exists = false;
  let bytes = 0;
  try {
    const stat = fs.statSync(abs);
    if (stat.isFile()) {
      exists = true;
      bytes = stat.size;
    }
  } catch {
    exists = false;
    bytes = Number.isFinite(Number(entry?.bytes)) ? Number(entry.bytes) : 0;
  }
  return {
    path: abs,
    filename:
      typeof entry === "object" && entry.filename
        ? String(entry.filename)
        : path.basename(abs),
    mimeType:
      typeof entry === "object" && entry.mimeType
        ? String(entry.mimeType)
        : guessMimeType(abs),
    exists,
    bytes,
  };
}

function normalizeReferencePaths(referenceImagePath, referenceImagePaths) {
  const refs = [];
  if (Array.isArray(referenceImagePaths)) {
    for (const item of referenceImagePaths) {
      const s = String(item || "").trim();
      if (s && !refs.includes(s)) refs.push(s);
    }
  }
  const single = referenceImagePath ? String(referenceImagePath).trim() : "";
  if (single && !refs.includes(single)) {
    refs.unshift(single);
  }
  return {
    referenceImagePath: refs[0] || "",
    referenceImagePaths: refs,
  };
}

function normalizeThinkingLevel(val) {
  const s = String(val || "").trim().toLowerCase();
  return THINKING_LEVELS.includes(s) ? s : "";
}

function normalizeVideoMode(val) {
  const s = String(val || "").trim().toLowerCase();
  return VIDEO_MODES.includes(s) ? s : "";
}

function normalizeResolution(val, mode) {
  const s = String(val || "").trim().toLowerCase();
  if (!s) return mode === "video" ? "720p" : "";
  if (mode === "image") {
    if (s === "1k" || s === "2k") return s;
    return "";
  }
  if (s === "360p" || s === "720p") return s;
  return "720p";
}

function normalizeJob(raw) {
  if (!raw || typeof raw !== "object") return null;
  const mode = raw.mode === "video" ? "video" : "image";
  const status = VALID_JOB_STATUSES.has(raw.status) ? raw.status : "failed";
  const error = String(raw.error || "");
  const refs = normalizeReferencePaths(raw.referenceImagePath, raw.referenceImagePaths);
  const rawCount = Number(raw.count);
  const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(4, Math.round(rawCount))) : 1;
  const rawDuration = Number(raw.duration);
  const duration =
    Number.isFinite(rawDuration) && rawDuration > 0
      ? Math.max(3, Math.min(15, Math.round(rawDuration)))
      : 8;
  const rawCreditsCost = Number(raw.creditsCost);
  const creditsCost = Number.isFinite(rawCreditsCost) && rawCreditsCost >= 0 ? rawCreditsCost : 0;
  const endFramePath = typeof raw.endFramePath === "string" ? raw.endFramePath.trim() : "";
  const videoMode =
    mode === "video"
      ? endFramePath
        ? "frames"
        : normalizeVideoMode(raw.videoMode) ||
          (refs.referenceImagePaths.length > 1 ? "ingredients" : DEFAULT_VIDEO_MODE)
      : "";
  const thinkingLevel = mode === "image" ? normalizeThinkingLevel(raw.thinkingLevel) : "";

  return {
    id: String(raw.id || ""),
    mode,
    videoMode,
    prompt: String(raw.prompt || ""),
    optimizedPrompt: String(raw.optimizedPrompt || ""),
    model: typeof raw.model === "string" ? raw.model : "",
    aspectRatio: typeof raw.aspectRatio === "string" && raw.aspectRatio ? raw.aspectRatio : "16:9",
    duration,
    resolution: normalizeResolution(raw.resolution, mode),
    thinkingLevel,
    count,
    referenceImagePath: refs.referenceImagePath,
    referenceImagePaths: refs.referenceImagePaths,
    endFramePath,
    projectId: typeof raw.projectId === "string" ? raw.projectId : "",
    workflowId: typeof raw.workflowId === "string" ? raw.workflowId.trim() : "",
    workflowRunId: typeof raw.workflowRunId === "string" ? raw.workflowRunId.trim() : "",
    nodeId: typeof raw.nodeId === "string" ? raw.nodeId.trim() : "",
    maxCredits:
      raw.maxCredits !== null &&
      raw.maxCredits !== undefined &&
      Number.isFinite(Number(raw.maxCredits)) &&
      Number(raw.maxCredits) >= 0
        ? Math.round(Number(raw.maxCredits))
        : null,
    autoTranslatePrompt:
      raw.autoTranslatePrompt !== undefined ? Boolean(raw.autoTranslatePrompt) : true,
    status,
    progress: normalizeProgress(raw.progress, status, error),
    creditsCost,
    mediaIds: Array.isArray(raw.mediaIds)
      ? raw.mediaIds.map((m) => String(m || "").trim()).filter(Boolean)
      : [],
    outputs: Array.isArray(raw.outputs)
      ? raw.outputs.map(normalizeOutputEntry).filter(Boolean)
      : [],
    error,
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || raw.createdAt || new Date().toISOString(),
  };
}

export function validateMediaInputPaths({
  referenceImagePath,
  referenceImagePaths,
  endFramePath,
  mode,
  aspectRatio,
} = {}) {
  if (mode === "video" && aspectRatio !== undefined && aspectRatio !== null && String(aspectRatio).trim() !== "") {
    const ar = String(aspectRatio).trim();
    if (ar !== "16:9" && ar !== "9:16") {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `Video mode only supports 16:9 or 9:16 aspect ratio (received "${ar}").`
      );
    }
  }

  const refs = normalizeReferencePaths(referenceImagePath, referenceImagePaths).referenceImagePaths;
  const resolvedRefs = [];

  for (const p of refs) {
    if (p.includes("\0")) {
      throw new FlowStoreError("INVALID_ARGUMENT", "Reference image path contains invalid null byte.");
    }
    const abs = path.resolve(p);
    if (!fs.existsSync(abs)) {
      throw new FlowStoreError("INVALID_ARGUMENT", `Reference image file not found: ${abs}`);
    }
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch (err) {
      throw new FlowStoreError("INVALID_ARGUMENT", `Cannot inspect reference image: ${abs} (${err.message})`);
    }
    if (!stat.isFile()) {
      throw new FlowStoreError("INVALID_ARGUMENT", `Reference image path is not a regular file: ${abs}`);
    }
    const ext = path.extname(abs).toLowerCase();
    if (!SUPPORTED_MEDIA_INPUT_EXTS.has(ext)) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `Unsupported reference image extension "${ext || "(none)"}" for ${abs}. Supported: ${[...SUPPORTED_MEDIA_INPUT_EXTS].join(", ")}`
      );
    }
    resolvedRefs.push(abs);
  }

  let resolvedEndFrame = "";
  if (endFramePath !== undefined && endFramePath !== null && String(endFramePath).trim() !== "") {
    const rawEnd = String(endFramePath).trim();
    if (rawEnd.includes("\0")) {
      throw new FlowStoreError("INVALID_ARGUMENT", "End frame path contains invalid null byte.");
    }
    const absEnd = path.resolve(rawEnd);
    if (!fs.existsSync(absEnd)) {
      throw new FlowStoreError("INVALID_ARGUMENT", `End frame file not found: ${absEnd}`);
    }
    let stat;
    try {
      stat = fs.statSync(absEnd);
    } catch (err) {
      throw new FlowStoreError("INVALID_ARGUMENT", `Cannot inspect end frame file: ${absEnd} (${err.message})`);
    }
    if (!stat.isFile()) {
      throw new FlowStoreError("INVALID_ARGUMENT", `End frame path is not a regular file: ${absEnd}`);
    }
    const ext = path.extname(absEnd).toLowerCase();
    if (!SUPPORTED_MEDIA_INPUT_EXTS.has(ext)) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `Unsupported end frame extension "${ext || "(none)"}" for ${absEnd}.`
      );
    }
    resolvedEndFrame = absEnd;
  }

  return {
    referenceImagePath: resolvedRefs[0] || "",
    referenceImagePaths: resolvedRefs,
    endFramePath: resolvedEndFrame,
  };
}

function buildUniqueDestination(targetPath, fallbackFilename) {
  let dest = path.resolve(targetPath);
  try {
    if (
      targetPath.endsWith(path.sep) ||
      (fs.existsSync(dest) && fs.statSync(dest).isDirectory())
    ) {
      dest = path.join(dest, fallbackFilename);
    }
  } catch {
    // ignore stat errors for non-existent path
  }

  if (!fs.existsSync(dest)) {
    return dest;
  }

  const dir = path.dirname(dest);
  const ext = path.extname(dest);
  const base = path.basename(dest, ext);
  const stamp = Date.now();
  let candidate = path.join(dir, `${base}-${stamp}${ext}`);
  if (fs.existsSync(candidate)) {
    candidate = path.join(
      dir,
      `${base}-${stamp}-${crypto.randomBytes(2).toString("hex")}${ext}`
    );
  }
  return candidate;
}

export class FlowStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.defaultOutputDir = path.join(this.dataDir, "outputs");
    this.defaultExportsDir = path.join(this.dataDir, "exports");
    this.defaultUploadsDir = path.join(this.dataDir, "uploads");
    this.thumbnailsDir = path.join(this.dataDir, "thumbnails");
    this.stateFile = path.join(this.dataDir, "state.json");
    this._revision = 0;
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.defaultOutputDir, { recursive: true });
    fs.mkdirSync(this.defaultUploadsDir, { recursive: true });
    this._ensureStateFile();
    this._recoverInterruptedJobs();
  }

  _defaultState() {
    return {
      auth: {
        status: "unknown",
        accountHint: "",
        lastVerifiedAt: null,
        notes: "尚未在内置浏览器中验证 Google Flow 登录状态",
      },
      account: {
        email: "",
        displayName: "",
        avatarDataUrl: "",
        avatarRingDataUrl: "",
        credits: null,
        creditsResetAt: null,
        recaptchaReady: null,
        activeProjectId: "",
        activeProjectTitle: "",
        projects: [],
        lastSyncedAt: null,
        lastError: "",
      },
      settings: {
        flowUrl: DEFAULT_FLOW_URL,
        proxyServer: "",
        chromeExecutablePath: "",
        compressLargeReferenceImages: true,
        defaultMode: "image",
        defaultImageModel: DEFAULT_IMAGE_MODEL,
        defaultVideoModel: DEFAULT_VIDEO_MODEL,
        defaultAspectRatio: "16:9",
        defaultDuration: 8,
        defaultResolution: "720p",
        defaultCount: 1,
        maxCreditsPerJob: null,
        maxCreditsPerRun: 150,
        minCreditsReserve: 50,
        remoteWorkerUrl: "",
        remoteWorkerToken: "",
        remoteWorkerAllowedGpus: ["L4", "T4"],
        remoteWorkerMonthlyCuCap: 160,
        remoteWorkerIdleTimeoutMin: 15,
        remoteWorkerMaxSessionMin: 60,
        remoteWorkerReleaseAfterRun: false,
        remoteWorkerColabUrl: "",
        autoTranslatePrompt: true,
        language: "zh-CN",
        browserMode: "headless",
        jobCooldownSec: 10,
        updateChannel: "stable",
        previewBranch: "alpha",
        autoCheckUpdates: true,
        dismissedUpdateKey: "",
        outputDir: this.defaultOutputDir,
      },
      updateCache: null,
      remoteLedger: {
        monthKey: currentMonthKey(),
        estimatedCuUsed: 0,
        totalRuntimeSec: 0,
        lastGpuName: "",
        lastHealth: null,
        lastCheckedAt: null,
        lastShutdownAt: null,
      },
      jobs: [],
    };
  }

  _ensureStateFile() {
    if (!fs.existsSync(this.stateFile)) {
      this._writeState(this._defaultState());
    }
  }

  _recoverInterruptedJobs() {
    const state = this._readState();
    let changed = false;
    const now = new Date().toISOString();
    const interruptionMessage = "进程重启导致任务中断";
    for (const job of state.jobs) {
      if (job.status === "running" || job.status === "queued") {
        job.status = "failed";
        job.error = interruptionMessage;
        job.progress = {
          stage: "failed",
          percent: job.progress?.percent ?? 0,
          message: interruptionMessage,
        };
        job.updatedAt = now;
        changed = true;
      }
    }
    if (changed) {
      this._writeState(state);
    }
  }

  _readState() {
    try {
      const raw = fs.readFileSync(this.stateFile, "utf8");
      const parsed = JSON.parse(raw);
      const base = this._defaultState();
      const parsedSettings =
        parsed && typeof parsed.settings === "object" && parsed.settings ? parsed.settings : {};
      const parsedAccount =
        parsed && typeof parsed.account === "object" && parsed.account ? parsed.account : {};
      const parsedAuth =
        parsed && typeof parsed.auth === "object" && parsed.auth ? parsed.auth : {};
      const parsedLedger =
        parsed && typeof parsed.remoteLedger === "object" && parsed.remoteLedger
          ? parsed.remoteLedger
          : {};
      const curMonth = currentMonthKey();
      const sameMonth = parsedLedger.monthKey === curMonth;

      return {
        auth: { ...base.auth, ...parsedAuth },
        account: { ...base.account, ...parsedAccount },
        settings: {
          ...base.settings,
          ...parsedSettings,
          remoteWorkerAllowedGpus: Array.isArray(parsedSettings.remoteWorkerAllowedGpus)
            ? (() => {
                const deduped = [];
                const seen = new Set();
                for (const raw of parsedSettings.remoteWorkerAllowedGpus) {
                  const item = String(raw || "").trim();
                  if (!item) continue;
                  const key = item.toLowerCase();
                  if (seen.has(key)) continue;
                  seen.add(key);
                  deduped.push(item);
                }
                return deduped;
              })()
            : base.settings.remoteWorkerAllowedGpus,
          outputDir: parsedSettings.outputDir || this.defaultOutputDir,
          chromeExecutablePath:
            typeof parsedSettings.chromeExecutablePath === "string"
              ? sanitizeExecutablePathInput(parsedSettings.chromeExecutablePath)
              : "",
          compressLargeReferenceImages:
            typeof parsedSettings.compressLargeReferenceImages === "boolean"
              ? parsedSettings.compressLargeReferenceImages
              : true,
          autoCheckUpdates:
            parsedSettings.autoCheckUpdates === undefined
              ? true
              : Boolean(parsedSettings.autoCheckUpdates),
          dismissedUpdateKey:
            typeof parsedSettings.dismissedUpdateKey === "string"
              ? parsedSettings.dismissedUpdateKey.trim().slice(0, 160)
              : "",
        },
        updateCache:
          parsed && parsed.updateCache && typeof parsed.updateCache === "object"
            ? parsed.updateCache
            : null,
        remoteLedger: {
          ...base.remoteLedger,
          ...parsedLedger,
          monthKey: curMonth,
          estimatedCuUsed:
            sameMonth && Number.isFinite(Number(parsedLedger.estimatedCuUsed))
              ? Math.max(0, Number(parsedLedger.estimatedCuUsed))
              : 0,
          totalRuntimeSec:
            sameMonth && Number.isFinite(Number(parsedLedger.totalRuntimeSec))
              ? Math.max(0, Number(parsedLedger.totalRuntimeSec))
              : 0,
        },
        jobs: Array.isArray(parsed.jobs)
          ? parsed.jobs.map(normalizeJob).filter((j) => j && j.id)
          : [],
      };
    } catch {
      const fallback = this._defaultState();
      this._writeState(fallback);
      return fallback;
    }
  }

  _writeState(state) {
    const tmp = `${this.stateFile}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
      fs.renameSync(tmp, this.stateFile);
      this._revision += 1;
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  }

  getRevision() {
    return this._revision;
  }

  getState() {
    const state = this._readState();
    const rawToken = typeof state.settings?.remoteWorkerToken === "string"
      ? state.settings.remoteWorkerToken
      : "";
    const publicSettings = { ...state.settings };
    delete publicSettings.remoteWorkerToken;
    publicSettings.remoteWorkerTokenSet = Boolean(rawToken);
    publicSettings.remoteWorkerTokenMask = maskSecretToken(rawToken);
    const { updateCache: _hiddenUpdateCache, ...publicState } = state;
    return {
      ...publicState,
      settings: publicSettings,
      dataDir: this.dataDir,
      outputDir: state.settings.outputDir || this.defaultOutputDir,
    };
  }

  getUpdateCache() {
    const state = this._readState();
    return state.updateCache && typeof state.updateCache === "object"
      ? { ...state.updateCache }
      : null;
  }

  setUpdateCache(entry = null) {
    const state = this._readState();
    if (!entry || typeof entry !== "object") {
      state.updateCache = null;
    } else {
      state.updateCache = {
        ok: Boolean(entry.ok),
        checkedAt: typeof entry.checkedAt === "string" ? entry.checkedAt : new Date().toISOString(),
        currentVersion: String(entry.currentVersion || ""),
        latestVersion: String(entry.latestVersion || ""),
        hasUpdate: Boolean(entry.hasUpdate),
        hasVersionUpdate: Boolean(entry.hasVersionUpdate),
        hasCommitUpdate: Boolean(entry.hasCommitUpdate),
        hasBranchSwitch: Boolean(entry.hasBranchSwitch),
        localAhead: Boolean(entry.localAhead),
        updateStatus:
          entry.updateStatus === "update_available" ||
          entry.updateStatus === "ahead" ||
          entry.updateStatus === "up_to_date"
            ? entry.updateStatus
            : entry.hasUpdate
              ? "update_available"
              : entry.localAhead
                ? "ahead"
                : "up_to_date",
        aheadCount:
          typeof entry.aheadCount === "number" && Number.isFinite(entry.aheadCount)
            ? entry.aheadCount
            : null,
        behindCount:
          typeof entry.behindCount === "number" && Number.isFinite(entry.behindCount)
            ? entry.behindCount
            : null,
        updateSource: String(entry.updateSource || "branch"),
        updateChannel: entry.updateChannel === "preview" ? "preview" : "stable",
        targetBranch: String(entry.targetBranch || ""),
        defaultBranch: String(entry.defaultBranch || ""),
        releaseUrl: String(entry.releaseUrl || ""),
        releaseNotes: String(entry.releaseNotes || "").slice(0, 500),
        repository: String(entry.repository || ""),
        isGitRepo: Boolean(entry.isGitRepo),
        gitBranch: String(entry.gitBranch || ""),
        localCommit: String(entry.localCommit || ""),
        localCommitShort: String(entry.localCommitShort || ""),
        remoteCommit: String(entry.remoteCommit || ""),
        remoteCommitShort: String(entry.remoteCommitShort || ""),
        updateKey: String(entry.updateKey || "").slice(0, 160),
      };
    }
    this._writeState(state);
    return state.updateCache;
  }

  getRemoteWorkerCredentials() {
    const state = this._readState();
    return {
      url: state.settings.remoteWorkerUrl || "",
      token: state.settings.remoteWorkerToken || "",
    };
  }

  getRemoteLedger() {
    return this._readState().remoteLedger;
  }

  updateRemoteHealthSnapshot(health = null) {
    const state = this._readState();
    state.remoteLedger = {
      ...state.remoteLedger,
      lastHealth: health && typeof health === "object" ? { ...health } : null,
      lastGpuName: health?.gpuName ? String(health.gpuName) : state.remoteLedger.lastGpuName || "",
      lastCheckedAt: new Date().toISOString(),
    };
    this._writeState(state);
    return state.remoteLedger;
  }

  markRemoteShutdown() {
    const state = this._readState();
    const prevHealth =
      state.remoteLedger?.lastHealth && typeof state.remoteLedger.lastHealth === "object"
        ? {
            ...state.remoteLedger.lastHealth,
            ok: false,
            activeJobId: null,
            idleRemainingSec: 0,
          }
        : null;
    state.remoteLedger = {
      ...state.remoteLedger,
      lastHealth: prevHealth,
      lastShutdownAt: new Date().toISOString(),
    };
    this._writeState(state);
    return state.remoteLedger;
  }

  recordRemoteUsage({ gpuName = "", runtimeSec = 0 } = {}) {
    const state = this._readState();
    const sec = Math.max(0, Number(runtimeSec || 0));
    const rate = getGpuCuRatePerHour(gpuName);
    const addedCu = (sec / 3600) * rate;
    const prevCu = Number(state.remoteLedger?.estimatedCuUsed || 0);
    const prevSec = Number(state.remoteLedger?.totalRuntimeSec || 0);
    state.remoteLedger = {
      ...state.remoteLedger,
      estimatedCuUsed: Math.round((prevCu + addedCu) * 10000) / 10000,
      totalRuntimeSec: Math.round((prevSec + sec) * 100) / 100,
      ...(gpuName ? { lastGpuName: String(gpuName) } : {}),
    };
    this._writeState(state);
    return state.remoteLedger;
  }

  assertRemoteBudget({ gpuName = "" } = {}) {
    const state = this._readState();
    const allowedGpus = Array.isArray(state.settings?.remoteWorkerAllowedGpus)
      ? state.settings.remoteWorkerAllowedGpus
      : ["T4", "L4"];
    if (!isGpuAllowed(gpuName, allowedGpus)) {
      throw new FlowStoreError(
        "GPU_MODEL_BLOCKED",
        `当前 GPU 型号「${gpuName || "未知"}」未在允许列表 (${allowedGpus.join(", ")}) 中，已阻止提交以防止超额消耗 CU。`
      );
    }
    const cap = Number(state.settings?.remoteWorkerMonthlyCuCap ?? 160);
    const used = Number(state.remoteLedger?.estimatedCuUsed ?? 0);
    if (Number.isFinite(cap) && used >= cap) {
      throw new FlowStoreError(
        "CU_CAP_EXCEEDED",
        `本月预估 Remote GPU Compute Units 已达上限（已用 ${used.toFixed(2)} / 上限 ${cap} CU），已阻止继续运行以防产生额外费用。`
      );
    }
    return {
      ok: true,
      gpuName,
      estimatedCuUsed: used,
      monthlyCuCap: cap,
    };
  }

  getAccount() {
    return this._readState().account;
  }

  updateAccount(patch = {}) {
    const state = this._readState();
    const next = { ...state.account };
    if (patch.email !== undefined) {
      next.email = String(patch.email || "").trim();
    }
    if (patch.displayName !== undefined) {
      next.displayName = String(patch.displayName || "").trim();
    }
    if (patch.avatarDataUrl !== undefined) {
      const val = String(patch.avatarDataUrl || "").trim();
      next.avatarDataUrl = /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(val)
        ? val
        : "";
    }
    if (patch.avatarRingDataUrl !== undefined) {
      const val = String(patch.avatarRingDataUrl || "").trim();
      next.avatarRingDataUrl = /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(val)
        ? val
        : "";
    }
    if (patch.credits !== undefined) {
      if (patch.credits === null) {
        next.credits = null;
      } else {
        const n = Number(patch.credits);
        if (Number.isFinite(n) && n >= 0) {
          next.credits = n;
        }
      }
    }
    if (patch.creditsResetAt !== undefined) {
      next.creditsResetAt = patch.creditsResetAt ? String(patch.creditsResetAt) : null;
    }
    if (patch.recaptchaReady !== undefined) {
      next.recaptchaReady =
        patch.recaptchaReady === null ? null : Boolean(patch.recaptchaReady);
    }
    if (patch.activeProjectId !== undefined) {
      next.activeProjectId = String(patch.activeProjectId || "").trim();
    }
    if (patch.activeProjectTitle !== undefined) {
      next.activeProjectTitle = String(patch.activeProjectTitle || "").trim();
    }
    if (Array.isArray(patch.projects)) {
      const seen = new Set();
      next.projects = patch.projects
        .filter((p) => p && typeof p.id === "string" && p.id.trim())
        .map((p) => ({
          id: p.id.trim(),
          title: typeof p.title === "string" ? p.title.trim() : "",
        }))
        .filter((p) => {
          if (seen.has(p.id)) return false;
          seen.add(p.id);
          return true;
        });
    }
    if (patch.lastError !== undefined) {
      next.lastError = String(patch.lastError || "");
    }
    if (patch.lastSyncedAt !== undefined) {
      next.lastSyncedAt = patch.lastSyncedAt ? String(patch.lastSyncedAt) : null;
    } else {
      next.lastSyncedAt = new Date().toISOString();
    }

    state.account = next;
    this._writeState(state);
    return this.getState();
  }

  setAuthStatus({ status, accountHint, notes }) {
    const state = this._readState();
    state.auth = {
      status,
      accountHint: accountHint !== undefined ? accountHint : state.auth.accountHint,
      lastVerifiedAt: new Date().toISOString(),
      notes: notes !== undefined ? notes : state.auth.notes,
    };
    this._writeState(state);
    return this.getState();
  }

  updateSettings(patch = {}) {
    const state = this._readState();
    const next = { ...state.settings };
    if (patch.flowUrl !== undefined && String(patch.flowUrl).trim()) {
      next.flowUrl = String(patch.flowUrl).trim();
    }
    if (patch.proxyServer !== undefined) {
      next.proxyServer = String(patch.proxyServer || "").trim();
    }
    if (patch.chromeExecutablePath !== undefined) {
      next.chromeExecutablePath = sanitizeExecutablePathInput(patch.chromeExecutablePath);
    }
    if (patch.defaultMode === "image" || patch.defaultMode === "video") {
      next.defaultMode = patch.defaultMode;
    }
    if (patch.defaultImageModel !== undefined && String(patch.defaultImageModel).trim()) {
      next.defaultImageModel = String(patch.defaultImageModel).trim();
    }
    if (patch.defaultVideoModel !== undefined && String(patch.defaultVideoModel).trim()) {
      next.defaultVideoModel = String(patch.defaultVideoModel).trim();
    }
    if (patch.defaultAspectRatio !== undefined && String(patch.defaultAspectRatio).trim()) {
      next.defaultAspectRatio = String(patch.defaultAspectRatio).trim();
    }
    if (patch.defaultDuration !== undefined) {
      const d = Number(patch.defaultDuration);
      if (Number.isFinite(d) && d > 0) {
        next.defaultDuration = Math.round(d);
      }
    }
    if (patch.defaultResolution !== undefined && String(patch.defaultResolution).trim()) {
      next.defaultResolution = String(patch.defaultResolution).trim();
    }
    if (patch.defaultCount !== undefined) {
      const n = Number(patch.defaultCount);
      if (Number.isFinite(n) && n >= 1 && n <= 4) {
        next.defaultCount = Math.round(n);
      }
    }
    if (patch.maxCreditsPerJob !== undefined) {
      if (patch.maxCreditsPerJob === null || patch.maxCreditsPerJob === "") {
        next.maxCreditsPerJob = null;
      } else {
        const mc = Number(patch.maxCreditsPerJob);
        if (Number.isFinite(mc) && mc >= 0) {
          next.maxCreditsPerJob = Math.round(mc);
        }
      }
    }
    if (patch.maxCreditsPerRun !== undefined) {
      if (patch.maxCreditsPerRun === null || patch.maxCreditsPerRun === "") {
        next.maxCreditsPerRun = null;
      } else {
        const mcr = Number(patch.maxCreditsPerRun);
        if (Number.isFinite(mcr) && mcr >= 0) {
          next.maxCreditsPerRun = Math.round(mcr);
        }
      }
    }
    if (patch.minCreditsReserve !== undefined) {
      const mr = Number(patch.minCreditsReserve);
      if (Number.isFinite(mr) && mr >= 0) {
        next.minCreditsReserve = Math.round(mr);
      }
    }
    if (patch.remoteWorkerUrl !== undefined) {
      next.remoteWorkerUrl = validateRemoteWorkerUrl(patch.remoteWorkerUrl);
    }
    if (patch.remoteWorkerToken !== undefined && patch.remoteWorkerToken !== null) {
      const rawTok = String(patch.remoteWorkerToken);
      if (rawTok === "") {
        next.remoteWorkerToken = "";
      } else if (!rawTok.startsWith("••••")) {
        next.remoteWorkerToken = rawTok.trim();
      }
    }
    if (patch.remoteWorkerAllowedGpus !== undefined) {
      if (Array.isArray(patch.remoteWorkerAllowedGpus)) {
        const deduped = [];
        const seen = new Set();
        for (const raw of patch.remoteWorkerAllowedGpus) {
          const item = String(raw || "").trim();
          if (!item) continue;
          const key = item.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          deduped.push(item);
        }
        next.remoteWorkerAllowedGpus = deduped;
      }
    }
    if (patch.remoteWorkerMonthlyCuCap !== undefined) {
      const cap = Number(patch.remoteWorkerMonthlyCuCap);
      if (Number.isFinite(cap) && cap >= 1 && cap <= 2000) {
        next.remoteWorkerMonthlyCuCap = cap;
      }
    }
    if (patch.remoteWorkerIdleTimeoutMin !== undefined) {
      const idle = Number(patch.remoteWorkerIdleTimeoutMin);
      if (Number.isFinite(idle) && idle >= 1 && idle <= 120) {
        next.remoteWorkerIdleTimeoutMin = Math.round(idle);
      }
    }
    if (patch.remoteWorkerMaxSessionMin !== undefined) {
      const maxSes = Number(patch.remoteWorkerMaxSessionMin);
      if (Number.isFinite(maxSes) && maxSes >= 5 && maxSes <= 240) {
        next.remoteWorkerMaxSessionMin = Math.round(maxSes);
      }
    }
    if (patch.remoteWorkerReleaseAfterRun !== undefined) {
      next.remoteWorkerReleaseAfterRun = Boolean(patch.remoteWorkerReleaseAfterRun);
    }
    if (patch.remoteWorkerColabUrl !== undefined) {
      const rawColabUrl = String(patch.remoteWorkerColabUrl ?? "").trim();
      if (!rawColabUrl) {
        next.remoteWorkerColabUrl = "";
      } else {
        let parsed;
        try {
          parsed = new URL(rawColabUrl);
        } catch {
          throw new FlowStoreError(
            "INVALID_ARGUMENT",
            "Colab Notebook URL 格式无效，仅允许 https://colab.research.google.com/... 或 https://colab.google.com/..."
          );
        }
        const host = parsed.hostname.toLowerCase();
        if (
          parsed.protocol !== "https:" ||
          (host !== "colab.research.google.com" && host !== "colab.google.com")
        ) {
          throw new FlowStoreError(
            "INVALID_ARGUMENT",
            "Colab Notebook URL 仅允许 https://colab.research.google.com/... 或 https://colab.google.com/..."
          );
        }
        parsed.hash = "";
        next.remoteWorkerColabUrl = parsed.toString();
      }
    }
    if (patch.autoTranslatePrompt !== undefined) {
      next.autoTranslatePrompt = Boolean(patch.autoTranslatePrompt);
    }
    if (patch.compressLargeReferenceImages !== undefined) {
      next.compressLargeReferenceImages = Boolean(patch.compressLargeReferenceImages);
    }
    if (patch.language === "zh-CN" || patch.language === "en") {
      next.language = patch.language;
    }
    if (patch.browserMode === "headless" || patch.browserMode === "headed") {
      next.browserMode = patch.browserMode;
    }
    if (patch.jobCooldownSec !== undefined) {
      const cd = Number(patch.jobCooldownSec);
      if (Number.isFinite(cd) && cd >= 0 && cd <= 60) {
        next.jobCooldownSec = Math.round(cd);
      }
    }
    if (patch.updateChannel === "stable" || patch.updateChannel === "preview") {
      next.updateChannel = patch.updateChannel;
    }
    if (patch.previewBranch !== undefined) {
      const cleanBr = String(patch.previewBranch || "").trim();
      if (
        cleanBr &&
        cleanBr.length <= 80 &&
        /^[A-Za-z0-9._/-]+$/.test(cleanBr) &&
        !cleanBr.startsWith("-") &&
        !cleanBr.startsWith("/") &&
        !cleanBr.endsWith("/") &&
        !cleanBr.includes("..")
      ) {
        next.previewBranch = cleanBr;
      }
    }
    if (patch.autoCheckUpdates !== undefined) {
      next.autoCheckUpdates = Boolean(patch.autoCheckUpdates);
    }
    if (patch.dismissedUpdateKey !== undefined) {
      next.dismissedUpdateKey = String(patch.dismissedUpdateKey || "").trim().slice(0, 160);
    }
    if (patch.outputDir !== undefined && String(patch.outputDir).trim()) {
      const resolved = path.resolve(String(patch.outputDir).trim());
      fs.mkdirSync(resolved, { recursive: true });
      next.outputDir = resolved;
    }
    state.settings = next;
    this._writeState(state);
    return this.getState();
  }

  listModels() {
    return listModels();
  }

  validateMediaInputPaths(input) {
    return validateMediaInputPaths(input);
  }

  getJob(jobId) {
    const state = this._readState();
    return state.jobs.find((j) => j.id === jobId) || null;
  }

  createJob({
    mode,
    videoMode,
    prompt,
    optimizedPrompt,
    musicPrompt,
    model,
    aspectRatio,
    duration,
    resolution,
    thinkingLevel,
    count,
    referenceImagePath,
    referenceImagePaths,
    endFramePath,
    projectId,
    workflowId,
    workflowRunId,
    nodeId,
    maxCredits,
    autoTranslatePrompt,
  }) {
    const state = this._readState();
    const now = new Date().toISOString();
    const id = `flow_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const normalizedMode = mode === "video" ? "video" : "image";
    const refs = normalizeReferencePaths(referenceImagePath, referenceImagePaths);
    const defaultModel =
      normalizedMode === "video"
        ? state.settings.defaultVideoModel || DEFAULT_VIDEO_MODEL
        : state.settings.defaultImageModel || DEFAULT_IMAGE_MODEL;
    const resolvedModel = model && String(model).trim() ? String(model).trim() : defaultModel;
    const trimmedEndFrame = endFramePath ? String(endFramePath).trim() : "";
    const resolvedVideoMode =
      normalizedMode === "video"
        ? trimmedEndFrame
          ? "frames"
          : normalizeVideoMode(videoMode) ||
            (refs.referenceImagePaths.length > 1 ? "ingredients" : DEFAULT_VIDEO_MODE)
        : "";
    const resolvedResolution =
      normalizedMode === "video"
        ? normalizeResolution(resolution || state.settings.defaultResolution || "720p", "video")
        : normalizeResolution(
            resolution || (/nano\s*banana\s*3/i.test(resolvedModel) ? "2k" : ""),
            "image"
          );
    const resolvedThinkingLevel =
      normalizedMode === "image"
        ? normalizeThinkingLevel(thinkingLevel) ||
          (/nano\s*banana\s*(3|2\.1)/i.test(resolvedModel) ? DEFAULT_THINKING_LEVEL : "")
        : "";

    const job = {
      id,
      mode: normalizedMode,
      videoMode: resolvedVideoMode,
      prompt: String(prompt || "").trim(),
      optimizedPrompt: optimizedPrompt ? String(optimizedPrompt).trim() : "",
      musicPrompt: normalizedMode === "video" && musicPrompt ? String(musicPrompt).trim() : "",
      model: resolvedModel,
      aspectRatio:
        aspectRatio && String(aspectRatio).trim()
          ? String(aspectRatio).trim()
          : state.settings.defaultAspectRatio || "16:9",
      duration:
        Number.isFinite(Number(duration)) && Number(duration) > 0
          ? Math.max(3, Math.min(15, Math.round(Number(duration))))
          : state.settings.defaultDuration || 8,
      resolution: resolvedResolution,
      thinkingLevel: resolvedThinkingLevel,
      count: Number.isFinite(Number(count))
        ? Math.max(1, Math.min(4, Math.round(Number(count))))
        : state.settings.defaultCount || 1,
      referenceImagePath: refs.referenceImagePath,
      referenceImagePaths: refs.referenceImagePaths,
      endFramePath: trimmedEndFrame,
      projectId: projectId
        ? String(projectId).trim()
        : String(state.account?.activeProjectId || "").trim(),
      workflowId: workflowId ? String(workflowId).trim() : "",
      workflowRunId: workflowRunId ? String(workflowRunId).trim() : "",
      nodeId: nodeId ? String(nodeId).trim() : "",
      maxCredits:
        maxCredits !== null &&
        maxCredits !== undefined &&
        Number.isFinite(Number(maxCredits)) &&
        Number(maxCredits) >= 0
          ? Math.round(Number(maxCredits))
          : null,
      autoTranslatePrompt:
        autoTranslatePrompt !== undefined
          ? Boolean(autoTranslatePrompt)
          : state.settings.autoTranslatePrompt,
      status: "queued",
      progress: {
        stage: "queued",
        percent: 0,
        message: "等待执行",
      },
      creditsCost: 0,
      mediaIds: [],
      outputs: [],
      error: "",
      createdAt: now,
      updatedAt: now,
    };
    state.jobs.unshift(job);
    if (state.jobs.length > 200) {
      const kept = [];
      const active = [];
      for (const j of state.jobs) {
        if (j.status === "queued" || j.status === "running") {
          active.push(j);
        }
      }
      for (const j of state.jobs) {
        if (kept.length >= 200) break;
        kept.push(j);
      }
      for (const a of active) {
        if (!kept.some((j) => j.id === a.id)) {
          kept.push(a);
        }
      }
      state.jobs = kept;
    }
    this._writeState(state);
    return { job, state: this.getState() };
  }

  updateJob({
    jobId,
    status,
    optimizedPrompt,
    outputPaths,
    outputs,
    error,
    progress,
    creditsCost,
    mediaIds,
    projectId,
    model,
  }) {
    const state = this._readState();
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job) {
      throw new FlowStoreError("NOT_FOUND", `Job not found: ${jobId}`);
    }
    if (status !== undefined) {
      if (!VALID_JOB_STATUSES.has(status)) {
        throw new FlowStoreError("INVALID_ARGUMENT", `Invalid job status: ${status}`);
      }
      job.status = status;
    }
    if (optimizedPrompt !== undefined) {
      job.optimizedPrompt = String(optimizedPrompt);
    }
    if (model !== undefined) {
      job.model = String(model || "");
    }
    if (projectId !== undefined) {
      job.projectId = String(projectId || "");
    }
    if (creditsCost !== undefined) {
      const c = Number(creditsCost);
      if (Number.isFinite(c) && c >= 0) {
        job.creditsCost = c;
      }
    }
    if (Array.isArray(mediaIds)) {
      job.mediaIds = mediaIds.map((m) => String(m || "").trim()).filter(Boolean);
    }
    if (Array.isArray(outputPaths)) {
      job.outputs = outputPaths
        .map((p) => normalizeOutputEntry(p))
        .filter(Boolean);
    } else if (Array.isArray(outputs)) {
      job.outputs = outputs
        .map((o) => normalizeOutputEntry(o))
        .filter(Boolean);
    }
    if (error !== undefined) {
      job.error = String(error || "");
    }
    if (progress !== undefined && progress && typeof progress === "object") {
      job.progress = normalizeProgress(
        { ...job.progress, ...progress },
        job.status,
        job.error
      );
    } else if (status !== undefined) {
      if (status === "completed") {
        job.progress = { stage: "completed", percent: 100, message: "已完成" };
      } else if (status === "failed") {
        job.progress = {
          stage: "failed",
          percent: job.progress?.percent ?? 0,
          message: job.error || "执行失败",
        };
      } else if (status === "cancelled") {
        job.progress = {
          stage: "failed",
          percent: job.progress?.percent ?? 0,
          message: job.error || "已取消",
        };
      } else if (status === "running" && job.progress?.stage === "queued") {
        job.progress = { stage: "preparing", percent: 5, message: "正在执行" };
      }
    }

    job.updatedAt = new Date().toISOString();
    this._writeState(state);
    return { job, state: this.getState() };
  }

  setJobProgress(jobId, { stage, percent, message }) {
    return this.updateJob({
      jobId,
      progress: { stage, percent, message },
    });
  }

  cancelJob(jobId, reason = "任务已取消") {
    const state = this._readState();
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job) {
      throw new FlowStoreError("NOT_FOUND", `Job not found: ${jobId}`);
    }
    if (job.status === "completed" || job.status === "failed" || job.status === "cancelled") {
      return {
        cancelled: false,
        alreadyTerminal: true,
        job,
        state: this.getState(),
      };
    }
    job.status = "cancelled";
    job.error = String(reason || "任务已取消");
    job.progress = {
      stage: "failed",
      percent: job.progress?.percent ?? 0,
      message: job.error,
    };
    job.updatedAt = new Date().toISOString();
    this._writeState(state);
    return {
      cancelled: true,
      alreadyTerminal: false,
      job,
      state: this.getState(),
    };
  }

  _isOutputReferenced(jobs, target, targetReal) {
    return jobs.some(
      (j) =>
        Array.isArray(j.outputs) &&
        j.outputs.some((o) => {
          if (!o || !o.path) return false;
          const recResolved = path.resolve(o.path);
          if (recResolved === target) return true;
          if (targetReal) {
            try {
              if (fs.existsSync(recResolved) && fs.realpathSync(recResolved) === targetReal) {
                return true;
              }
            } catch {
              // ignore broken symlink or permission error
            }
          }
          return false;
        })
    );
  }

  _unlinkIfUnreferencedRegularFile(jobs, rawPath) {
    if (!rawPath) return false;
    const target = path.resolve(rawPath);
    if (!fs.existsSync(target)) {
      return false;
    }
    let lstat;
    try {
      lstat = fs.lstatSync(target);
    } catch {
      return false;
    }
    if (!lstat.isFile()) {
      return false;
    }
    let targetReal = null;
    try {
      targetReal = fs.realpathSync(target);
    } catch {
      targetReal = null;
    }
    if (this._isOutputReferenced(jobs, target, targetReal)) {
      return false;
    }
    try {
      fs.unlinkSync(target);
      return true;
    } catch (err) {
      if (err && err.code === "ENOENT") {
        return false;
      }
      throw err;
    }
  }

  deleteJob(jobId, opts = {}) {
    const deleteFiles = Boolean(opts && typeof opts === "object" && opts.deleteFiles);
    const state = this._readState();
    const removedJobs = state.jobs.filter((j) => j.id === jobId);
    const before = state.jobs.length;
    state.jobs = state.jobs.filter((j) => j.id !== jobId);
    const deleted = state.jobs.length < before;
    this._writeState(state);

    const deletedFiles = [];
    if (deleted && deleteFiles) {
      const seenTargets = new Set();
      for (const job of removedJobs) {
        if (!Array.isArray(job.outputs)) continue;
        for (const out of job.outputs) {
          if (!out || !out.path) continue;
          const resolved = path.resolve(out.path);
          if (seenTargets.has(resolved)) continue;
          seenTargets.add(resolved);
          if (this._unlinkIfUnreferencedRegularFile(state.jobs, resolved)) {
            deletedFiles.push(resolved);
          }
        }
      }
    }

    if (deleteFiles) {
      return { deleted, deletedFiles, state: this.getState() };
    }
    return { deleted, state: this.getState() };
  }

  deleteMedia({ path: filePath, jobId, deleteFile = true } = {}) {
    if (typeof filePath !== "string" || !filePath.trim() || filePath.includes("\0")) {
      throw new FlowStoreError("ACCESS_DENIED", "Access denied: invalid file path");
    }

    const state = this._readState();
    const target = path.resolve(filePath.trim());

    let targetReal = null;
    try {
      if (fs.existsSync(target)) {
        targetReal = fs.realpathSync(target);
      }
    } catch {
      targetReal = null;
    }

    const matchesEntry = (o) => Boolean(o && o.path && path.resolve(o.path) === target);

    let removedJob = false;
    const now = new Date().toISOString();

    if (jobId !== undefined && jobId !== null && String(jobId).trim() !== "") {
      const targetJobId = String(jobId).trim();
      const job = state.jobs.find((j) => j.id === targetJobId);
      if (!job) {
        throw new FlowStoreError("NOT_FOUND", `Job not found: ${targetJobId}`);
      }
      const origOutputs = Array.isArray(job.outputs) ? job.outputs : [];
      const hasMatch = origOutputs.some(matchesEntry);
      if (!hasMatch) {
        throw new FlowStoreError(
          "ACCESS_DENIED",
          "Access denied: file is not a recorded Flow output"
        );
      }
      const keepIndices = [];
      const nextOutputs = [];
      for (let i = 0; i < origOutputs.length; i += 1) {
        if (!matchesEntry(origOutputs[i])) {
          keepIndices.push(i);
          nextOutputs.push(origOutputs[i]);
        }
      }
      if (Array.isArray(job.mediaIds) && job.mediaIds.length === origOutputs.length) {
        job.mediaIds = keepIndices.map((i) => job.mediaIds[i]).filter(Boolean);
      }
      job.outputs = nextOutputs;
      job.updatedAt = now;
      if (job.status === "completed" && job.outputs.length === 0) {
        state.jobs = state.jobs.filter((j) => j.id !== targetJobId);
        removedJob = true;
      }
    } else {
      const hasAnyMatch = state.jobs.some(
        (j) => Array.isArray(j.outputs) && j.outputs.some(matchesEntry)
      );
      if (!hasAnyMatch) {
        throw new FlowStoreError(
          "ACCESS_DENIED",
          "Access denied: file is not a recorded Flow output"
        );
      }
      const nextJobs = [];
      for (const job of state.jobs) {
        if (Array.isArray(job.outputs) && job.outputs.some(matchesEntry)) {
          const origOutputs = job.outputs;
          const keepIndices = [];
          const nextOutputs = [];
          for (let i = 0; i < origOutputs.length; i += 1) {
            if (!matchesEntry(origOutputs[i])) {
              keepIndices.push(i);
              nextOutputs.push(origOutputs[i]);
            }
          }
          if (Array.isArray(job.mediaIds) && job.mediaIds.length === origOutputs.length) {
            job.mediaIds = keepIndices.map((i) => job.mediaIds[i]).filter(Boolean);
          }
          job.outputs = nextOutputs;
          job.updatedAt = now;
          if (job.status === "completed" && job.outputs.length === 0) {
            removedJob = true;
            continue;
          }
        }
        nextJobs.push(job);
      }
      state.jobs = nextJobs;
    }

    this._writeState(state);

    let deletedFile = false;
    if (deleteFile !== false && fs.existsSync(target)) {
      let lstat = null;
      try {
        lstat = fs.lstatSync(target);
      } catch {
        lstat = null;
      }
      if (lstat && lstat.isFile()) {
        let currentReal = targetReal;
        try {
          currentReal = fs.realpathSync(target);
        } catch {
          currentReal = targetReal;
        }
        if (!this._isOutputReferenced(state.jobs, target, currentReal)) {
          fs.unlinkSync(target);
          deletedFile = true;
        }
      }
    }

    return {
      ok: true,
      deleted: true,
      deletedFile,
      removedJob,
      state: this.getState(),
    };
  }

  saveUploadedReference({
    filename,
    mimeType,
    dataBase64,
    allowAudio = false,
    allowSubtitle = false,
    subtitleOnly = false,
  } = {}) {
    if (typeof filename !== "string" || !filename.trim() || filename.includes("\0")) {
      throw new FlowStoreError("INVALID_ARGUMENT", "Invalid filename for uploaded reference.");
    }
    const trimmedFilename = filename.trim();
    if (trimmedFilename.length > 200) {
      throw new FlowStoreError("INVALID_ARGUMENT", "Filename exceeds 200 characters.");
    }
    if (typeof dataBase64 !== "string" || !dataBase64.trim()) {
      throw new FlowStoreError("INVALID_ARGUMENT", "Empty base64 payload.");
    }

    let rawPayload = dataBase64.trim();
    let dataUrlMime = "";
    const dataUrlMatch = rawPayload.match(/^data:([^;]+);base64,(.*)$/is);
    if (dataUrlMatch) {
      dataUrlMime = String(dataUrlMatch[1] || "").trim().toLowerCase();
      rawPayload = dataUrlMatch[2];
    } else if (/^data:/i.test(rawPayload)) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        "Invalid data URL format; expected base64 encoding."
      );
    }

    const cleanB64 = rawPayload.replace(/\s+/g, "");
    if (!cleanB64) {
      throw new FlowStoreError("INVALID_ARGUMENT", "Empty base64 payload.");
    }
    if (cleanB64.length > UPLOAD_MAX_BASE64_CHARS) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `Encoded payload exceeds maximum allowed size (${UPLOAD_MAX_BASE64_CHARS} chars).`
      );
    }
    if (cleanB64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleanB64)) {
      throw new FlowStoreError("INVALID_ARGUMENT", "Invalid base64 payload.");
    }

    const buf = Buffer.from(cleanB64, "base64");
    if (buf.length < 1 || buf.length > UPLOAD_MAX_BYTES) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `Decoded media size must be between 1 byte and ${UPLOAD_MAX_BYTES} bytes (got ${buf.length}).`
      );
    }

    const baseRaw = path.basename(trimmedFilename.replace(/\\/g, "/"));
    const rawExt = path.extname(baseRaw).toLowerCase();
    const allowSub = Boolean(allowSubtitle || subtitleOnly);
    const allowedExts = subtitleOnly
      ? new Set(SUPPORTED_SUBTITLE_INPUT_EXTS)
      : new Set(SUPPORTED_MEDIA_INPUT_EXTS);
    if (!subtitleOnly && allowAudio) {
      for (const e of SUPPORTED_AUDIO_INPUT_EXTS) allowedExts.add(e);
    }
    if (!subtitleOnly && allowSub) {
      for (const e of SUPPORTED_SUBTITLE_INPUT_EXTS) allowedExts.add(e);
    }
    let ext = "";
    if (rawExt !== "") {
      if (!allowedExts.has(rawExt)) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          `Unsupported uploaded reference extension "${rawExt}". Supported: ${[...allowedExts].join(", ")}`
        );
      }
      ext = rawExt;
    } else {
      const effectiveMime = String(mimeType || dataUrlMime || "")
        .trim()
        .toLowerCase()
        .split(";")[0];
      ext = subtitleOnly
        ? EXT_BY_SUBTITLE_MIME[effectiveMime] || ""
        : EXT_BY_IMAGE_MIME[effectiveMime] ||
          (allowAudio ? EXT_BY_AUDIO_MIME[effectiveMime] || "" : "") ||
          (allowSub ? EXT_BY_SUBTITLE_MIME[effectiveMime] || "" : "");
      if (!ext || !allowedExts.has(ext)) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          `Cannot determine supported ${subtitleOnly ? "subtitle" : allowAudio || allowSub ? "media" : "image"} extension from filename or mimeType (${effectiveMime || "none"}).`
        );
      }
    }

    if (SUPPORTED_SUBTITLE_INPUT_EXTS.has(ext)) {
      if (buf.length > SUBTITLE_MAX_BYTES) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          `Subtitle file exceeds maximum allowed size (${SUBTITLE_MAX_BYTES} bytes, got ${buf.length}).`
        );
      }
      if (buf.includes(0)) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          "Subtitle file contains invalid binary null bytes."
        );
      }
      let decodedSubtitle = "";
      try {
        decodedSubtitle = new TextDecoder("utf-8", { fatal: true }).decode(buf);
      } catch {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          "Subtitle file must be valid UTF-8 text."
        );
      }
      if (!decodedSubtitle.trim()) {
        throw new FlowStoreError("INVALID_ARGUMENT", "Subtitle file cannot be empty.");
      }
    }

    const stemRaw = rawExt ? baseRaw.slice(0, baseRaw.length - rawExt.length) : baseRaw;
    let safeStem = stemRaw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
    if (!safeStem) {
      safeStem = "upload";
    }
    safeStem = safeStem.slice(0, 80);

    const prefix = `${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    const finalFilename = `${prefix}_${safeStem}${ext}`;

    fs.mkdirSync(this.defaultUploadsDir, { recursive: true });
    const destPath = path.resolve(this.defaultUploadsDir, finalFilename);
    const uploadsPrefix = this.defaultUploadsDir.endsWith(path.sep)
      ? this.defaultUploadsDir
      : this.defaultUploadsDir + path.sep;
    if (!destPath.startsWith(uploadsPrefix)) {
      throw new FlowStoreError("ACCESS_DENIED", "Access denied: invalid upload destination.");
    }

    fs.writeFileSync(destPath, buf);

    return {
      ok: true,
      path: destPath,
      filename: finalFilename,
      mimeType: guessMimeType(destPath),
      bytes: buf.length,
    };
  }

  _assertRecordedOutput(filePath, { allowPathCheck } = {}) {
    if (typeof filePath !== "string" || !filePath.trim() || filePath.includes("\0")) {
      throw new FlowStoreError("ACCESS_DENIED", "Access denied: invalid file path");
    }
    const state = this._readState();
    const target = path.resolve(filePath.trim());

    let targetReal = null;
    try {
      if (fs.existsSync(target)) {
        targetReal = fs.realpathSync(target);
      }
    } catch {
      targetReal = null;
    }

    const normCmp = (p) => (process.platform === "win32" ? String(p || "").toLowerCase() : String(p || ""));
    const targetCmp = normCmp(target);
    const targetRealCmp = targetReal ? normCmp(targetReal) : null;

    const recorded = state.jobs.some(
      (j) =>
        Array.isArray(j.outputs) &&
        j.outputs.some((o) => {
          if (!o || !o.path) return false;
          const recResolved = path.resolve(o.path);
          if (normCmp(recResolved) === targetCmp) {
            if (!targetRealCmp) return true;
            try {
              const recReal = fs.existsSync(recResolved) ? fs.realpathSync(recResolved) : null;
              return recReal ? normCmp(recReal) === targetRealCmp : false;
            } catch {
              return false;
            }
          }
          return false;
        })
    );

    let allowed = recorded;
    if (!allowed && typeof allowPathCheck === "function") {
      try {
        allowed = Boolean(allowPathCheck(target));
      } catch {
        allowed = false;
      }
    }

    if (!allowed) {
      throw new FlowStoreError(
        "ACCESS_DENIED",
        "Access denied: file is not a recorded Flow output"
      );
    }

    if (!fs.existsSync(target)) {
      throw new FlowStoreError("NOT_FOUND", `File not found: ${target}`);
    }

    const stat = fs.statSync(target);
    if (!stat.isFile()) {
      throw new FlowStoreError("ACCESS_DENIED", `Target is not a regular file: ${target}`);
    }

    return {
      target,
      realTarget: targetReal || target,
      stat,
    };
  }

  assertRecordedMediaPath(filePath, { allowPathCheck } = {}) {
    return this._assertRecordedOutput(filePath, { allowPathCheck });
  }

  readRecordedMediaPreview(input) {
    const opts =
      typeof input === "string"
        ? { path: input, includeVideoDataUrl: false, includeAudioDataUrl: false }
        : input && typeof input === "object"
          ? input
          : {};
    const filePath = opts.path;
    const includeVideoDataUrl = Boolean(opts.includeVideoDataUrl);
    const includeAudioDataUrl = Boolean(opts.includeAudioDataUrl);
    const allowPathCheck = typeof opts.allowPathCheck === "function" ? opts.allowPathCheck : undefined;

    const { target, realTarget, stat } = this._assertRecordedOutput(filePath, { allowPathCheck });
    const mimeType = guessMimeType(target);
    const filename = path.basename(target);

    if (mimeType.startsWith("image/")) {
      if (stat.size > IMAGE_PREVIEW_MAX_BYTES) {
        return {
          path: target,
          filename,
          mimeType,
          size: stat.size,
          previewable: false,
          dataUrl: null,
          reason: "Image larger than 4 MiB; open in side pane instead",
        };
      }
      const buf = fs.readFileSync(realTarget);
      return {
        path: target,
        filename,
        mimeType,
        size: stat.size,
        previewable: true,
        dataUrl: `data:${mimeType};base64,${buf.toString("base64")}`,
      };
    }

    if (mimeType.startsWith("video/")) {
      if (!includeVideoDataUrl) {
        return {
          path: target,
          filename,
          mimeType,
          size: stat.size,
          previewable: false,
          dataUrl: null,
        };
      }
      if (stat.size > VIDEO_PREVIEW_MAX_BYTES) {
        return {
          path: target,
          filename,
          mimeType,
          size: stat.size,
          previewable: false,
          dataUrl: null,
          reason: "Video larger than 8 MiB; open in side pane instead",
        };
      }
      const buf = fs.readFileSync(realTarget);
      return {
        path: target,
        filename,
        mimeType,
        size: stat.size,
        previewable: true,
        dataUrl: `data:${mimeType};base64,${buf.toString("base64")}`,
      };
    }

    if (mimeType.startsWith("audio/")) {
      if (!includeAudioDataUrl) {
        return {
          path: target,
          filename,
          mimeType,
          size: stat.size,
          previewable: false,
          dataUrl: null,
        };
      }
      if (stat.size > VIDEO_PREVIEW_MAX_BYTES) {
        return {
          path: target,
          filename,
          mimeType,
          size: stat.size,
          previewable: false,
          dataUrl: null,
          reason: "Audio larger than 8 MiB; open in side pane instead",
        };
      }
      const buf = fs.readFileSync(realTarget);
      return {
        path: target,
        filename,
        mimeType,
        size: stat.size,
        previewable: true,
        dataUrl: `data:${mimeType};base64,${buf.toString("base64")}`,
      };
    }

    return {
      path: target,
      filename,
      mimeType,
      size: stat.size,
      previewable: false,
      dataUrl: null,
    };
  }

  saveMediaCopy({ sourcePath, targetPath, allowPathCheck } = {}) {
    const { realTarget, stat } = this._assertRecordedOutput(sourcePath, { allowPathCheck });
    const baseFilename = path.basename(realTarget);

    if (targetPath !== undefined && targetPath !== null && String(targetPath).trim() !== "") {
      const rawTarget = String(targetPath).trim();
      if (rawTarget.includes("\0")) {
        throw new FlowStoreError("INVALID_ARGUMENT", "Target path contains invalid null byte");
      }
      const dest = buildUniqueDestination(rawTarget, baseFilename);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(realTarget, dest);
      return {
        ok: true,
        savedPath: dest,
        filename: path.basename(dest),
        bytes: stat.size,
      };
    }

    const downloadsDir = path.join(os.homedir(), "Downloads");
    try {
      fs.mkdirSync(downloadsDir, { recursive: true });
      const dest = buildUniqueDestination(path.join(downloadsDir, baseFilename), baseFilename);
      fs.copyFileSync(realTarget, dest);
      return {
        ok: true,
        savedPath: dest,
        filename: path.basename(dest),
        bytes: stat.size,
      };
    } catch {
      fs.mkdirSync(this.defaultExportsDir, { recursive: true });
      const fallbackDest = buildUniqueDestination(
        path.join(this.defaultExportsDir, baseFilename),
        baseFilename
      );
      fs.copyFileSync(realTarget, fallbackDest);
      return {
        ok: true,
        savedPath: fallbackDest,
        filename: path.basename(fallbackDest),
        bytes: stat.size,
      };
    }
  }

  selectProject(projectId, title = "") {
    const id = String(projectId || "").trim();
    if (!id) {
      throw new FlowStoreError("INVALID_ARGUMENT", "projectId 不能为空");
    }
    const state = this._readState();
    const list = Array.isArray(state.account.projects) ? [...state.account.projects] : [];
    const existing = list.find((p) => p.id === id);
    const explicitTitle = String(title || "").trim();
    const resolvedTitle = explicitTitle || String(existing?.title || "").trim();
    if (!existing) {
      list.unshift({ id, title: resolvedTitle });
    } else if (explicitTitle) {
      existing.title = explicitTitle;
    }
    return this.updateAccount({
      activeProjectId: id,
      activeProjectTitle: resolvedTitle,
      projects: list,
    });
  }

  getSyncedJobByKey(syncKey) {
    const state = this._readState();
    const jobId = `sync_${syncKey}`;
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job) return null;
    const hasExistingFile = Array.isArray(job.outputs) && job.outputs.some((o) => o && o.exists !== false && fs.existsSync(o.path));
    return hasExistingFile ? job : null;
  }

  upsertSyncedMediaJob({ syncKey, projectId, mode, outputPath, prompt, aspectRatio, mediaIds }) {
    const state = this._readState();
    const jobId = `sync_${syncKey}`;
    const now = new Date().toISOString();
    const output = normalizeOutputEntry(outputPath);
    if (!output) {
      throw new FlowStoreError("INVALID_ARGUMENT", "Invalid synced output path");
    }
    const existingIdx = state.jobs.findIndex((j) => j.id === jobId);
    const existingMediaIds = existingIdx >= 0 && Array.isArray(state.jobs[existingIdx].mediaIds)
      ? state.jobs[existingIdx].mediaIds
      : [];
    const mergedMediaIds = Array.isArray(mediaIds) && mediaIds.length > 0
      ? [...new Set(mediaIds.map((m) => String(m || "").trim()).filter(Boolean))]
      : existingMediaIds;
    const record = normalizeJob({
      id: jobId,
      mode: mode === "video" ? "video" : "image",
      prompt: String(prompt || (mode === "video" ? "同步自 Google Flow 的视频" : "同步自 Google Flow 的图片")).trim(),
      optimizedPrompt: "",
      model: mode === "video" ? "Flow Video (Synced)" : "Flow Image (Synced)",
      aspectRatio: aspectRatio || "16:9",
      duration: 8,
      resolution: "720p",
      count: 1,
      projectId: projectId || state.account.activeProjectId || "",
      status: "completed",
      progress: { stage: "completed", percent: 100, message: "已从 Google Flow 同步" },
      mediaIds: mergedMediaIds,
      outputs: [output],
      createdAt: existingIdx >= 0 ? state.jobs[existingIdx].createdAt : now,
      updatedAt: now,
    });

    if (existingIdx >= 0) {
      state.jobs[existingIdx] = record;
    } else {
      state.jobs.unshift(record);
    }
    if (state.jobs.length > 200) {
      state.jobs = state.jobs.slice(0, 200);
    }
    this._writeState(state);
    return { job: record, state: this.getState() };
  }

  attachJobMediaId(jobId, mediaId, outputIdx = -1) {
    const cleanId = String(mediaId || "").trim();
    if (!jobId || !cleanId) return false;
    const state = this._readState();
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job) return false;
    const existing = Array.isArray(job.mediaIds) ? [...job.mediaIds] : [];
    if (existing.includes(cleanId)) return false;
    if (
      outputIdx >= 0 &&
      Array.isArray(job.outputs) &&
      job.outputs.length > 1 &&
      outputIdx < job.outputs.length
    ) {
      while (existing.length < job.outputs.length) existing.push("");
      if (!existing[outputIdx]) {
        existing[outputIdx] = cleanId;
        job.mediaIds = existing;
      } else {
        job.mediaIds = [...existing, cleanId];
      }
    } else {
      job.mediaIds = [...existing, cleanId];
    }
    job.updatedAt = new Date().toISOString();
    this._writeState(state);
    return true;
  }
}
