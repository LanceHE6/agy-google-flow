import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  estimateJobCredits,
  FlowStoreError,
  SUPPORTED_AUDIO_INPUT_EXTS,
  validateMediaInputPaths,
} from "./store.mjs";
import { sanitizeErrorMessage } from "./browser.mjs";
import { extractVideoFrame } from "./frame-extractor.mjs";
import {
  concatVideos,
  detectSceneCuts,
  extractLastVideoFrame,
  muxOriginalAudio,
  planVideoSegments,
  precompressVideo,
  probeVideoMeta,
  sliceVideoSegment,
  trimVideoHead,
} from "./video-concat.mjs";
import {
  CLOUDFLARE_MAX_UPLOAD_BYTES,
  isLoopbackHost,
  RemoteWorkerClient,
} from "./remote-worker.mjs";
import {
  DEFAULT_COLAB_GPU_PRIORITY,
  buildColabFallbackCandidates,
} from "./colab-mcp-server.mjs";
import {
  compileMotionScript,
  getNodePortSpec,
  normalizeVideoConcatSlots,
  renderTemplate,
  validateWorkflowGraph,
} from "./workflow-schemas.mjs";

const LOCAL_SYNC_NODE_TYPES = new Set(["prompt", "media", "template", "motion_script"]);
const REMOTE_NODE_TYPES = new Set([
  "bgm_gen",
  "video_upscale",
  "motion_transfer",
  "sfx_gen",
  "tts_lipsync",
  "video_matting",
]);
const WAIT_STOP_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "waiting_input",
  "waiting_worker",
]);
const WORKER_PAUSE_ERROR_CODES = new Set([
  "REMOTE_WORKER_NOT_CONFIGURED",
  "REMOTE_WORKER_DISCONNECTED",
  "REMOTE_WORKER_NETWORK_ERROR",
  "REMOTE_WORKER_TIMEOUT",
]);
export const DEFAULT_COLAB_NOTEBOOK_URL =
  process.env.GOOGLE_FLOW_COLAB_NOTEBOOK_URL ||
  "https://colab.research.google.com/github/LanceHE6/agy-google-flow/blob/feat/v1.2.0-remote-gpu-worker/colab/google_flow_worker.ipynb";
const SUPPORTED_VIDEO_INPUT_EXTS = new Set([".mp4", ".webm", ".mov", ".m4v", ".mkv", ".avi"]);
const REMOTE_EXT_BY_MIME = Object.freeze({
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/flac": ".flac",
  "audio/ogg": ".ogg",
  "audio/mp4": ".m4a",
  "audio/m4a": ".m4a",
  "audio/aac": ".aac",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "video/x-matroska": ".mkv",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
});
const ALLOWED_REMOTE_ARTIFACT_EXTS = new Set([
  ".mp4",
  ".webm",
  ".mov",
  ".mkv",
  ".wav",
  ".mp3",
  ".flac",
  ".ogg",
  ".m4a",
  ".aac",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
]);

function sanitizeSafeId(raw, fallback = "id") {
  return (
    String(raw || fallback)
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 64) || fallback
  );
}

function isPathInsideDir(filePath, dirPath) {
  if (!filePath || !dirPath) return false;
  try {
    const realFile = fs.existsSync(filePath) ? fs.realpathSync(filePath) : path.resolve(filePath);
    const realDir = fs.existsSync(dirPath) ? fs.realpathSync(dirPath) : path.resolve(dirPath);
    const prefix = realDir.endsWith(path.sep) ? realDir : realDir + path.sep;
    if (process.platform === "win32") {
      return realFile.toLowerCase().startsWith(prefix.toLowerCase());
    }
    return realFile.startsWith(prefix);
  } catch {
    return false;
  }
}

function assertValidLocalFile(rawPath, label, allowedExts = null) {
  const clean = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!clean || clean.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", `${label}路径无效或为空`);
  }
  const absPath = path.resolve(clean);
  if (!fs.existsSync(absPath)) {
    throw new FlowStoreError("NOT_FOUND", `找不到${label}文件：${absPath}`);
  }
  let stat;
  try {
    stat = fs.statSync(absPath);
  } catch (err) {
    throw new FlowStoreError("INVALID_ARGUMENT", `无法读取${label}文件信息：${err.message}`);
  }
  if (!stat.isFile() || stat.size <= 0) {
    throw new FlowStoreError("INVALID_ARGUMENT", `${label}必须是有效的非空文件：${absPath}`);
  }
  if (allowedExts) {
    const ext = path.extname(absPath).toLowerCase();
    if (!allowedExts.has(ext)) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `不支持的${label}格式 "${ext || "(无扩展名)"}"：${absPath}`
      );
    }
  }
  return { absPath, size: stat.size, mtimeMs: stat.mtimeMs };
}

function resolveRemoteArtifactExt(taskType, outputMeta, kind = "primary") {
  const rawName = kind === "mask" ? outputMeta?.maskFilename : outputMeta?.filename;
  if (typeof rawName === "string" && rawName.trim()) {
    const ext = path.extname(rawName.trim()).toLowerCase();
    if (ALLOWED_REMOTE_ARTIFACT_EXTS.has(ext)) {
      return ext;
    }
  }
  const rawMime = kind === "mask" ? outputMeta?.maskMimeType : outputMeta?.mimeType;
  if (typeof rawMime === "string" && rawMime.trim()) {
    const mime = rawMime.split(";")[0].trim().toLowerCase();
    if (REMOTE_EXT_BY_MIME[mime]) {
      return REMOTE_EXT_BY_MIME[mime];
    }
  }
  return taskType === "bgm_gen" || taskType === "sfx_gen" ? ".wav" : ".mp4";
}

function sha256Json(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function canonicalizeConfigForFingerprint(nodeType, rawConfig, { hasWiredBgm = false } = {}) {
  const cfg = rawConfig && typeof rawConfig === "object" ? { ...rawConfig } : {};
  if (nodeType === "video_gen") {
    // Keep cache fingerprint 100% backward-compatible with pre-musicPrompt runs when empty
    if (!String(cfg.musicPrompt || "").trim()) {
      delete cfg.musicPrompt;
    } else {
      cfg.musicPrompt = String(cfg.musicPrompt).trim();
    }
  } else if (nodeType === "video_concat") {
    // Omit new BGM fields when BGM (file or wired port) is unused and original audio is not muted
    const hasBgm = Boolean(String(cfg.bgmPath || "").trim()) || Boolean(hasWiredBgm);
    const muteOrig = Boolean(cfg.muteOriginalAudio);
    if (!hasBgm && !muteOrig) {
      delete cfg.bgmPath;
      delete cfg.bgmPlaceholderFilename;
      delete cfg.bgmVolume;
      delete cfg.muteOriginalAudio;
      delete cfg.bgmFadeOut;
    }
  } else if (nodeType === "video_upscale") {
    // Keep cache fingerprint backward-compatible for targetFps="keep" & general preset,
    // while distinguishing RIFE vs legacy FFmpeg minterpolate when targetFps !== "keep".
    const modelPreset = cfg.modelPreset === "anime" ? "anime" : "general";
    if (modelPreset === "general") {
      delete cfg.modelPreset;
    } else {
      cfg.modelPreset = "anime";
    }
    const fpsVal = ["keep", "24", "30", "60"].includes(String(cfg.targetFps || ""))
      ? String(cfg.targetFps)
      : "keep";
    cfg.targetFps = fpsVal;
    if (fpsVal === "keep") {
      delete cfg.interpolator;
    } else {
      cfg.interpolator = cfg.interpolator === "minterpolate" ? "minterpolate" : "rife";
    }
  } else if (nodeType === "motion_transfer") {
    // Keep cache fingerprint 100% backward-compatible with pre-engine wan22_animate runs
    const engine = cfg.engine === "steadydancer" ? "steadydancer" : "wan22_animate";
    if (engine === "wan22_animate") {
      delete cfg.engine;
      delete cfg.poseStrengthSpatial;
      delete cfg.poseStrengthTemporal;
    } else {
      cfg.engine = "steadydancer";
      cfg.mode = "move";
      cfg.poseStrengthSpatial = Number.isFinite(Number(cfg.poseStrengthSpatial))
        ? Number(cfg.poseStrengthSpatial)
        : 1.0;
      cfg.poseStrengthTemporal = Number.isFinite(Number(cfg.poseStrengthTemporal))
        ? Number(cfg.poseStrengthTemporal)
        : 1.0;
    }
    const stylePreset = cfg.stylePreset === "anime" ? "anime" : "general";
    if (stylePreset === "general") {
      delete cfg.stylePreset;
    } else {
      cfg.stylePreset = "anime";
    }
    if (cfg.poseSmooth === undefined || cfg.poseSmooth === true) {
      delete cfg.poseSmooth;
    } else {
      cfg.poseSmooth = false;
    }
    if (engine === "steadydancer" || !cfg.retargetPose) {
      delete cfg.retargetPose;
    } else {
      cfg.retargetPose = true;
    }
    if (engine === "steadydancer") {
      delete cfg.faceStrength;
    } else {
      const rawFaceStr = cfg.faceStrength;
      const clampedFaceStr =
        rawFaceStr !== null && rawFaceStr !== undefined && rawFaceStr !== "" && Number.isFinite(Number(rawFaceStr))
          ? Math.max(0, Math.min(1.5, Math.round(Number(rawFaceStr) * 100) / 100))
          : 1.0;
      if (clampedFaceStr === 1.0) {
        delete cfg.faceStrength;
      } else {
        cfg.faceStrength = clampedFaceStr;
      }
    }
    if (cfg.mode !== "mix") {
      delete cfg.maskExpandPx;
      delete cfg.useRelightLora;
    } else {
      const clampedExpand = Number.isFinite(Number(cfg.maskExpandPx))
        ? Math.max(0, Math.min(64, Math.round(Number(cfg.maskExpandPx))))
        : 16;
      if (clampedExpand === 16) {
        delete cfg.maskExpandPx;
      } else {
        cfg.maskExpandPx = clampedExpand;
      }
      if (!cfg.useRelightLora) {
        delete cfg.useRelightLora;
      } else {
        cfg.useRelightLora = true;
      }
    }
    const autoSplit = cfg.autoSplit !== false;
    if (autoSplit) {
      delete cfg.autoSplit;
      const rawMaxSeg = cfg.maxSegmentSec;
      const clampedMaxSeg =
        rawMaxSeg !== null && rawMaxSeg !== undefined && rawMaxSeg !== "" && Number.isFinite(Number(rawMaxSeg))
          ? Math.max(4, Math.min(15, Math.round(Number(rawMaxSeg) * 10) / 10))
          : 12;
      if (clampedMaxSeg === 12) {
        delete cfg.maxSegmentSec;
      } else {
        cfg.maxSegmentSec = clampedMaxSeg;
      }
      const rawThr = cfg.sceneThreshold;
      const clampedThr =
        rawThr !== null && rawThr !== undefined && rawThr !== "" && Number.isFinite(Number(rawThr))
          ? Math.max(0.1, Math.min(0.8, Math.round(Number(rawThr) * 100) / 100))
          : 0.35;
      if (clampedThr === 0.35) {
        delete cfg.sceneThreshold;
      } else {
        cfg.sceneThreshold = clampedThr;
      }
      const rawOverlap = cfg.segmentOverlapSec;
      const clampedOverlap =
        rawOverlap !== null && rawOverlap !== undefined && rawOverlap !== "" && Number.isFinite(Number(rawOverlap))
          ? Math.max(0, Math.min(1.5, Math.round(Number(rawOverlap) * 100) / 100))
          : 0.5;
      if (clampedOverlap === 0.5) {
        delete cfg.segmentOverlapSec;
      } else {
        cfg.segmentOverlapSec = clampedOverlap;
      }
    } else {
      cfg.autoSplit = false;
      delete cfg.maxSegmentSec;
      delete cfg.segmentOverlapSec;
      delete cfg.sceneThreshold;
    }
    if (cfg.preserveAudio === undefined || cfg.preserveAudio === true) {
      delete cfg.preserveAudio;
    } else {
      cfg.preserveAudio = false;
    }
  }
  return cfg;
}

function parseJobErrorCodeAndMessage(rawErr = "") {
  const text = String(rawErr || "执行失败").trim();
  const match = /^\[([A-Z0-9_]+)\]\s*(.*)$/s.exec(text);
  if (match) {
    return {
      errorCode: match[1],
      message: sanitizeErrorMessage(match[2] || text),
    };
  }
  return {
    errorCode: "GENERATION_FAILED",
    message: sanitizeErrorMessage(text),
  };
}

function getOutputFilePaths(nodeType, outputs) {
  if (!outputs || typeof outputs !== "object") return [];
  const paths = [];
  const pushStr = (v) => {
    if (typeof v === "string" && v.trim()) paths.push(v.trim());
  };
  const pushArr = (arr) => {
    if (Array.isArray(arr)) {
      for (const item of arr) pushStr(item);
    }
  };
  switch (nodeType) {
    case "media":
      pushStr(outputs.image);
      pushArr(outputs.images);
      break;
    case "image_gen":
      pushStr(outputs.first);
      pushArr(outputs.images);
      break;
    case "video_gen":
      pushStr(outputs.video);
      pushArr(outputs.videos);
      break;
    case "picker":
      pushArr(outputs.candidates);
      pushStr(outputs.selected);
      pushArr(outputs.selectedList);
      break;
    case "frame_extract":
      pushStr(outputs.frame);
      break;
    case "video_input":
    case "video_upscale":
    case "motion_transfer":
    case "tts_lipsync":
    case "video_concat":
      pushStr(outputs.video);
      break;
    case "video_matting":
      pushStr(outputs.video);
      pushStr(outputs.mask);
      break;
    case "bgm_gen":
    case "sfx_gen":
      pushStr(outputs.audio);
      break;
    case "output":
      pushArr(outputs.items);
      break;
    default:
      break;
  }
  return [...new Set(paths)];
}

function areOutputFilesPresent(nodeType, outputs) {
  const filePaths = getOutputFilePaths(nodeType, outputs);
  for (const p of filePaths) {
    try {
      const stat = fs.statSync(p);
      if (!stat.isFile()) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function readPortValue(outputs, handleId) {
  if (!outputs || typeof outputs !== "object") return undefined;
  return outputs[handleId];
}

function collectReachableNodes(startNodeId, outgoingByNode, topoOrder) {
  const visited = new Set([startNodeId]);
  const queue = [startNodeId];
  while (queue.length > 0) {
    const id = queue.shift();
    for (const edge of outgoingByNode.get(id) || []) {
      if (!visited.has(edge.target)) {
        visited.add(edge.target);
        queue.push(edge.target);
      }
    }
  }
  return topoOrder.filter((id) => visited.has(id));
}

function collectIncomingEdgesForNode(edges, nodeId) {
  return edges.filter((e) => e.target === nodeId);
}

export class FlowWorkflowRunner {
  constructor({
    store,
    workflowStore,
    jobRunner,
    browserMgr = null,
    frameExtractor = extractVideoFrame,
    videoConcatenator = concatVideos,
    videoPrecompressor = precompressVideo,
    sceneCutDetector = detectSceneCuts,
    videoSlicer = sliceVideoSegment,
    videoHeadTrimmer = trimVideoHead,
    lastFrameExtractor = extractLastVideoFrame,
    audioMuxer = muxOriginalAudio,
    remoteWorkerClientFactory = null,
  } = {}) {
    if (!store) throw new Error("FlowWorkflowRunner requires store");
    if (!workflowStore) throw new Error("FlowWorkflowRunner requires workflowStore");
    if (!jobRunner) throw new Error("FlowWorkflowRunner requires jobRunner");

    this.store = store;
    this.workflowStore = workflowStore;
    this.jobRunner = jobRunner;
    this.browserMgr = browserMgr;
    this.frameExtractor = frameExtractor;
    this.videoConcatenator = videoConcatenator;
    this.videoPrecompressor = videoPrecompressor;
    this.sceneCutDetector = sceneCutDetector;
    this.videoSlicer = videoSlicer;
    this.videoHeadTrimmer = videoHeadTrimmer;
    this.lastFrameExtractor = lastFrameExtractor;
    this.audioMuxer = audioMuxer;
    this.remoteWorkerClientFactory = remoteWorkerClientFactory;
    this.activeRuns = new Map();
    this.waiters = new Map();
    this._sceneCutCache = new Map();
    this._shuttingDown = false;
  }

  _getRemoteWorkerConnectionConfig() {
    const creds =
      typeof this.store.getRemoteWorkerCredentials === "function"
        ? this.store.getRemoteWorkerCredentials()
        : {
            url: this.store.getState()?.settings?.remoteWorkerUrl || "",
            token: this.store.getState()?.settings?.remoteWorkerToken || "",
          };
    const state = this.store.getState();
    const proxyServer = state?.settings?.proxyServer || "";
    return {
      url: String(creds?.url || "").trim(),
      token: String(creds?.token || ""),
      proxyServer: String(proxyServer || ""),
    };
  }

  _createRemoteWorkerClient() {
    const conn = this._getRemoteWorkerConnectionConfig();
    if (typeof this.remoteWorkerClientFactory === "function") {
      return {
        client: this.remoteWorkerClientFactory(conn),
        conn,
      };
    }
    return {
      client: new RemoteWorkerClient(conn),
      conn,
    };
  }

  _sanitizeRunError(msg) {
    let text = sanitizeErrorMessage(msg);
    const token = this._getRemoteWorkerConnectionConfig().token;
    if (token && token.length >= 4) {
      text = text.split(token).join("[REDACTED]");
    }
    return text;
  }

  hasActive(runId) {
    return this.activeRuns.has(runId);
  }

  _notifyWaiters(runId) {
    const set = this.waiters.get(runId);
    if (!set || set.size === 0) return;
    for (const cb of [...set]) {
      try {
        cb();
      } catch {
        // ignore listener failure
      }
    }
  }

  async waitForRun(runId, timeoutOrOptions = 50000) {
    const initialRun = this.workflowStore.getRun(runId);
    if (!initialRun) {
      throw new FlowStoreError("NOT_FOUND", `Workflow run not found: ${runId}`);
    }
    if (WAIT_STOP_STATUSES.has(initialRun.status) && !this.activeRuns.has(runId)) {
      return {
        run: initialRun,
        timedOutWhileWaiting: false,
      };
    }

    const rawTimeout =
      timeoutOrOptions && typeof timeoutOrOptions === "object"
        ? timeoutOrOptions.timeoutMs
        : timeoutOrOptions;
    const ms =
      rawTimeout !== undefined && rawTimeout !== null && Number.isFinite(Number(rawTimeout))
        ? Math.max(0, Number(rawTimeout))
        : 50000;
    if (ms === 0) {
      return {
        run: initialRun,
        timedOutWhileWaiting: true,
      };
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (timedOut) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const set = this.waiters.get(runId);
        if (set) {
          set.delete(onNotify);
          if (set.size === 0) this.waiters.delete(runId);
        }
        const latest = this.workflowStore.getRun(runId);
        resolve({
          run: latest,
          timedOutWhileWaiting: timedOut,
        });
      };

      const onNotify = () => {
        const latest = this.workflowStore.getRun(runId);
        if (!latest) {
          finish(false);
          return;
        }
        if (WAIT_STOP_STATUSES.has(latest.status) && !this.activeRuns.has(runId)) {
          finish(false);
        }
      };

      const timer = setTimeout(() => {
        const latest = this.workflowStore.getRun(runId);
        const done = !latest || (WAIT_STOP_STATUSES.has(latest.status) && !this.activeRuns.has(runId));
        finish(!done);
      }, ms);
      if (typeof timer.unref === "function") {
        timer.unref();
      }

      if (!this.waiters.has(runId)) {
        this.waiters.set(runId, new Set());
      }
      this.waiters.get(runId).add(onNotify);
      onNotify();
    });
  }

  _buildCacheCandidates(workflowId, reuseRunId = null) {
    const candidatesByNode = new Map();
    if (reuseRunId) {
      const srcRun = this.workflowStore.getRun(reuseRunId);
      if (!srcRun) {
        throw new FlowStoreError("NOT_FOUND", `指定的缓存源运行不存在: ${reuseRunId}`);
      }
      if (srcRun.workflowId !== workflowId) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          `运行 ${reuseRunId} 不属于工作流 ${workflowId}`
        );
      }
      for (const [nodeId, ns] of Object.entries(srcRun.nodeStates || {})) {
        if (ns && ns.status === "completed") {
          candidatesByNode.set(nodeId, [ns]);
        }
      }
      return candidatesByNode;
    }

    const recentRuns = this.workflowStore.listRuns({ workflowId, limit: 50 });
    for (const run of recentRuns) {
      for (const [nodeId, ns] of Object.entries(run.nodeStates || {})) {
        if (!ns || ns.status !== "completed") continue;
        if (!candidatesByNode.has(nodeId)) {
          candidatesByNode.set(nodeId, []);
        }
        candidatesByNode.get(nodeId).push(ns);
      }
    }
    return candidatesByNode;
  }

  _findMatchingCache(node, fingerprint, cacheCandidatesByNode, currentRunNodeStates = null) {
    // Prefer current run's completed nodeState first (used in resumeRun)
    const own = currentRunNodeStates?.[node.id];
    if (
      own &&
      own.status === "completed" &&
      own.fingerprint === fingerprint &&
      areOutputFilesPresent(node.type, own.outputs)
    ) {
      return own;
    }

    const list = cacheCandidatesByNode.get(node.id) || [];
    for (const ns of list) {
      if (ns.fingerprint === fingerprint && areOutputFilesPresent(node.type, ns.outputs)) {
        return ns;
      }
    }
    return null;
  }

  _computeNodeFingerprint(node, workflow, resolvedOutputs, resolvedFingerprints) {
    const rawIncoming = collectIncomingEdgesForNode(workflow.edges, node.id);
    const incoming =
      node.type === "motion_transfer" &&
      (node.data?.config?.engine === "steadydancer" || node.data?.config?.mode !== "mix")
        ? rawIncoming.filter((edge) => edge.targetHandle !== "mask")
        : rawIncoming;
    const inputBindings = incoming.map((edge) => {
      const upstreamOut = resolvedOutputs.get(edge.source);
      const val = readPortValue(upstreamOut, edge.sourceHandle);
      return {
        targetHandle: edge.targetHandle,
        source: edge.source,
        sourceHandle: edge.sourceHandle,
        sourceFingerprint: resolvedFingerprints.get(edge.source) || "",
        value: val === undefined ? null : val,
      };
    });

    let fileMeta;
    if (node.type === "video_input") {
      const rawVideoPath = String(node.data?.config?.videoPath || "").trim();
      if (rawVideoPath) {
        try {
          const st = fs.statSync(path.resolve(rawVideoPath));
          if (st.isFile()) {
            fileMeta = { fileSize: st.size, fileMtimeMs: st.mtimeMs };
          }
        } catch {
          fileMeta = { missing: true };
        }
      }
    } else if (node.type === "tts_lipsync") {
      const hasWiredAudio = incoming.some((e) => e.targetHandle === "refAudio");
      const rawRefAudio = String(node.data?.config?.refAudioPath || "").trim();
      if (!hasWiredAudio && rawRefAudio) {
        try {
          const st = fs.statSync(path.resolve(rawRefAudio));
          if (st.isFile()) {
            fileMeta = { refAudioSize: st.size, refAudioMtimeMs: st.mtimeMs };
          }
        } catch {
          fileMeta = { refAudioMissing: true };
        }
      }
    }

    const hasWiredBgm =
      node.type === "video_concat" && incoming.some((e) => e.targetHandle === "bgm");
    const payload = {
      type: node.type,
      config: canonicalizeConfigForFingerprint(node.type, node.data?.config, { hasWiredBgm }),
      inputs: inputBindings,
      ...(fileMeta !== undefined ? { fileMeta } : {}),
    };
    return sha256Json(payload);
  }

  _evaluateLocalSyncNode(node, workflow, resolvedOutputs) {
    const cfg = node.data?.config || {};
    if (node.type === "prompt") {
      return { out: String(cfg.text || "") };
    }
    if (node.type === "media") {
      const rawPaths = Array.isArray(cfg.mediaPaths)
        ? cfg.mediaPaths.map((p) => String(p || "").trim()).filter(Boolean)
        : [];
      if (rawPaths.length === 0) {
        return { image: null, images: [] };
      }
      const validated = validateMediaInputPaths({ referenceImagePaths: rawPaths });
      return {
        image: validated.referenceImagePaths[0] ?? null,
        images: validated.referenceImagePaths,
      };
    }
    if (node.type === "template") {
      const incoming = collectIncomingEdgesForNode(workflow.edges, node.id);
      const valuesByVar = Object.create(null);
      for (const edge of incoming) {
        if (edge.targetHandle.startsWith("var:")) {
          const varName = edge.targetHandle.slice(4);
          const rawVal = readPortValue(resolvedOutputs.get(edge.source), edge.sourceHandle);
          valuesByVar[varName] = rawVal === undefined || rawVal === null ? "" : String(rawVal);
        }
      }
      return { out: renderTemplate(cfg.template || "", valuesByVar) };
    }
    if (node.type === "motion_script") {
      const incoming = collectIncomingEdgesForNode(workflow.edges, node.id);
      const subjectEdge = incoming.find((e) => e.targetHandle === "subject");
      const rawSubject = subjectEdge
        ? readPortValue(resolvedOutputs.get(subjectEdge.source), subjectEdge.sourceHandle)
        : "";
      const upstreamSubject =
        rawSubject === undefined || rawSubject === null ? "" : String(rawSubject);
      return { out: compileMotionScript(cfg, upstreamSubject) };
    }
    throw new FlowStoreError("INTERNAL", `Unsupported local sync node type: ${node.type}`);
  }

  _resolveNodeInputsAndExecute(
    node,
    workflow,
    graph,
    resolvedOutputs,
    run,
    signal,
    activeEntry,
    extra = {}
  ) {
    const incoming = collectIncomingEdgesForNode(workflow.edges, node.id);
    const getSingleInput = (handleId) => {
      const edge = incoming.find((e) => e.targetHandle === handleId);
      if (!edge) return { edge: null, value: undefined };
      return {
        edge,
        value: readPortValue(resolvedOutputs.get(edge.source), edge.sourceHandle),
      };
    };

    const getMultiImagesInput = (handleId) => {
      const edges = incoming.filter((e) => e.targetHandle === handleId);
      const out = [];
      const seen = new Set();
      for (const edge of edges) {
        const val = readPortValue(resolvedOutputs.get(edge.source), edge.sourceHandle);
        if (Array.isArray(val)) {
          for (const item of val) {
            const s = typeof item === "string" ? item.trim() : "";
            if (s && !seen.has(s)) {
              seen.add(s);
              out.push(s);
            }
          }
        } else if (typeof val === "string" && val.trim()) {
          const s = val.trim();
          if (!seen.has(s)) {
            seen.add(s);
            out.push(s);
          }
        }
      }
      return out;
    };

    const cfg = node.data?.config || {};

    if (LOCAL_SYNC_NODE_TYPES.has(node.type)) {
      return Promise.resolve({
        kind: "completed",
        outputs: this._evaluateLocalSyncNode(node, workflow, resolvedOutputs),
      });
    }

    if (node.type === "output") {
      const { edge, value } = getSingleInput("media");
      if (!edge) {
        return Promise.resolve({
          kind: "completed",
          outputs: { mediaType: "empty", items: [] },
        });
      }
      const srcSpec = graph.portSpecMap.get(edge.source);
      const srcPort = srcSpec?.outputs.find((p) => p.id === edge.sourceHandle);
      const portType = srcPort?.type || "image";
      if (portType === "video") {
        const items = typeof value === "string" && value.trim() ? [value.trim()] : [];
        return Promise.resolve({
          kind: "completed",
          outputs: { mediaType: items.length > 0 ? "video" : "empty", items },
        });
      }
      if (portType === "audio") {
        const items = typeof value === "string" && value.trim() ? [value.trim()] : [];
        return Promise.resolve({
          kind: "completed",
          outputs: { mediaType: items.length > 0 ? "audio" : "empty", items },
        });
      }
      if (portType === "images") {
        const items = Array.isArray(value)
          ? value.map((v) => String(v || "").trim()).filter(Boolean)
          : [];
        return Promise.resolve({
          kind: "completed",
          outputs: { mediaType: items.length > 0 ? "image" : "empty", items },
        });
      }
      const items = typeof value === "string" && value.trim() ? [value.trim()] : [];
      return Promise.resolve({
        kind: "completed",
        outputs: { mediaType: items.length > 0 ? "image" : "empty", items },
      });
    }

    if (node.type === "picker") {
      const candidates = getMultiImagesInput("in");
      if (candidates.length === 0) {
        throw new FlowStoreError("INVALID_ARGUMENT", "选图节点未收到上游图片");
      }
      const candidatesFingerprint = sha256Json(candidates);
      const existingConfirmed = run.nodeStates?.[node.id]?.confirmedSelection;

      if (cfg.pauseForSelection !== false) {
        if (
          existingConfirmed &&
          existingConfirmed.candidatesFingerprint === candidatesFingerprint &&
          Array.isArray(existingConfirmed.selectedPaths) &&
          existingConfirmed.selectedPaths.length > 0 &&
          existingConfirmed.selectedPaths.every((p) => candidates.includes(p))
        ) {
          return Promise.resolve({
            kind: "completed",
            confirmedSelection: existingConfirmed,
            outputs: {
              candidates,
              selected: existingConfirmed.selectedPaths[0] ?? null,
              selectedList: [...existingConfirmed.selectedPaths],
            },
          });
        }
        return Promise.resolve({
          kind: "waiting_input",
          outputs: {
            candidates,
            selected: null,
            selectedList: [],
          },
        });
      }

      const rawIndices = Array.isArray(cfg.selectedIndices) ? cfg.selectedIndices : [0];
      const validIndices = [];
      const seenIdx = new Set();
      for (const idx of rawIndices) {
        if (Number.isInteger(idx) && idx >= 0 && idx < candidates.length && !seenIdx.has(idx)) {
          seenIdx.add(idx);
          validIndices.push(idx);
        }
      }
      if (validIndices.length === 0) {
        throw new FlowStoreError("INVALID_ARGUMENT", "选图节点没有有效的选中索引");
      }
      const selectedList = validIndices.map((idx) => candidates[idx]);
      return Promise.resolve({
        kind: "completed",
        outputs: {
          candidates,
          selected: selectedList[0] ?? null,
          selectedList,
        },
      });
    }

    if (node.type === "frame_extract") {
      const { value } = getSingleInput("video");
      const videoPath = typeof value === "string" ? value.trim() : "";
      if (!videoPath) {
        throw new FlowStoreError("INVALID_ARGUMENT", "视频截帧节点未收到上游视频");
      }
      const safeRunId =
        String(run.id || "run")
          .replace(/[^a-zA-Z0-9_-]/g, "_")
          .slice(0, 64) || "run";
      const safeNodeId =
        String(node.id || "node")
          .replace(/[^a-zA-Z0-9_-]/g, "_")
          .slice(0, 64) || "node";
      const outFilename = `frame_${safeRunId}_${safeNodeId}_${Date.now().toString(36)}_${crypto
        .randomBytes(2)
        .toString("hex")}.png`;
      const framesDir = path.resolve(this.workflowStore.workflowFramesDir);
      const outputPath = path.resolve(framesDir, outFilename);
      const framesPrefix = framesDir.endsWith(path.sep) ? framesDir : framesDir + path.sep;
      if (!outputPath.startsWith(framesPrefix)) {
        throw new FlowStoreError("INVALID_ARGUMENT", "截帧输出路径越界");
      }
      return this.frameExtractor({
        videoPath,
        mode: cfg.mode || "last",
        percent: cfg.percent ?? 50,
        outputPath,
        browserMgr: this.browserMgr,
        signal,
      }).then((res) => ({
        kind: "completed",
        outputs: {
          frame: res?.outputPath || outputPath,
        },
      }));
    }

    if (node.type === "video_input") {
      const { absPath, size, mtimeMs } = assertValidLocalFile(
        cfg.videoPath,
        "输入视频",
        SUPPORTED_VIDEO_INPUT_EXTS
      );
      const precompress = cfg.precompress !== false;
      const targetResolution =
        cfg.targetResolution === "720p" || cfg.targetResolution === "original"
          ? cfg.targetResolution
          : "480p";
      const maxFps = Number.isFinite(Number(cfg.maxFps))
        ? Math.max(12, Math.min(60, Math.round(Number(cfg.maxFps))))
        : 24;

      if (!precompress || targetResolution === "original") {
        return Promise.resolve({
          kind: "completed",
          outputs: { video: absPath },
        });
      }

      const precompDir = path.resolve(
        this.workflowStore.workflowPrecompressedDir ||
          path.join(this.workflowStore.dataDir, "workflow-remote", "precompressed")
      );
      fs.mkdirSync(precompDir, { recursive: true });
      const key = sha256Json({
        absPath,
        size,
        mtimeMs,
        targetResolution,
        maxFps,
      }).slice(0, 16);
      const outputPath = path.resolve(precompDir, `pre_${key}.mp4`);
      const precompPrefix = precompDir.endsWith(path.sep) ? precompDir : precompDir + path.sep;
      if (!outputPath.startsWith(precompPrefix)) {
        throw new FlowStoreError("INVALID_ARGUMENT", "预压缩输出路径越界");
      }

      return this.videoPrecompressor({
        inputPath: absPath,
        outputPath,
        targetResolution,
        maxFps,
        signal,
      }).then((res) => ({
        kind: "completed",
        outputs: { video: res?.outputPath || outputPath },
      }));
    }

    if (node.type === "video_concat") {
      const slots = normalizeVideoConcatSlots(cfg.slots);
      const videoPaths = [];
      for (const slotId of slots) {
        const { value } = getSingleInput(slotId);
        const vp = typeof value === "string" ? value.trim() : "";
        if (vp) {
          videoPaths.push(vp);
        }
      }
      const { value: wiredBgmRaw } = getSingleInput("bgm");
      const wiredBgm = typeof wiredBgmRaw === "string" ? wiredBgmRaw.trim() : "";
      const cfgBgm = typeof cfg.bgmPath === "string" ? cfg.bgmPath.trim() : "";
      const effectiveBgmPath = wiredBgm || cfgBgm;
      const muteOriginalAudio = Boolean(cfg.muteOriginalAudio);

      if (videoPaths.length === 0) {
        throw new FlowStoreError("INVALID_ARGUMENT", "视频拼接节点至少需要连接 1 段上游视频");
      }
      if (videoPaths.length < 2 && !effectiveBgmPath && !muteOriginalAudio) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          "未连接背景音乐且未静音原声时，视频拼接节点至少需要连接 2 段上游视频"
        );
      }
      const safeRunId = sanitizeSafeId(run.id, "run");
      const safeNodeId = sanitizeSafeId(node.id, "node");
      const outFilename = `concat_${safeRunId}_${safeNodeId}_${Date.now().toString(36)}_${crypto
        .randomBytes(2)
        .toString("hex")}.mp4`;
      const videosDir = path.resolve(this.workflowStore.workflowVideosDir);
      const outputPath = path.resolve(videosDir, outFilename);
      const videosPrefix = videosDir.endsWith(path.sep) ? videosDir : videosDir + path.sep;
      if (!outputPath.startsWith(videosPrefix)) {
        throw new FlowStoreError("INVALID_ARGUMENT", "视频拼接输出路径越界");
      }
      return this.videoConcatenator({
        videoPaths,
        outputPath,
        transition: cfg.transition || "none",
        transitionDuration: cfg.transitionDuration ?? 0.5,
        bgmPath: effectiveBgmPath,
        bgmVolume: cfg.bgmVolume ?? 0.35,
        muteOriginalAudio,
        bgmFadeOut: cfg.bgmFadeOut ?? 1.0,
        signal,
      }).then((res) => ({
        kind: "completed",
        outputs: {
          video: res?.outputPath || outputPath,
          clipCount: videoPaths.length,
          transition: res?.transition || cfg.transition || "none",
        },
      }));
    }

    if (REMOTE_NODE_TYPES.has(node.type)) {
      return this._executeRemoteNode({
        node,
        cfg,
        getSingleInput,
        run,
        signal,
        activeEntry,
        fingerprint: extra.fingerprint || "",
        isForcedBypass: Boolean(extra.isForcedBypass),
        nodeStates: extra.nodeStates || null,
        graph,
        executionOrder: extra.executionOrder || [],
      });
    }

    if (node.type === "image_gen") {
      const { value: connectedPrompt } = getSingleInput("prompt");
      const effectivePrompt =
        typeof connectedPrompt === "string" && connectedPrompt.trim()
          ? connectedPrompt.trim()
          : String(cfg.prompt || "").trim();
      if (!effectivePrompt) {
        throw new FlowStoreError("INVALID_ARGUMENT", "图片生成节点提示词不能为空");
      }

      const refs = getMultiImagesInput("refs");
      const validated = validateMediaInputPaths({
        mode: "image",
        referenceImagePaths: refs,
      });

      return this._runGenerationJob({
        mode: "image",
        prompt: effectivePrompt,
        model: cfg.model,
        aspectRatio: cfg.aspectRatio,
        resolution: cfg.resolution,
        thinkingLevel: cfg.thinkingLevel,
        count: cfg.count,
        referenceImagePaths: validated.referenceImagePaths,
        autoTranslatePrompt: cfg.autoTranslatePrompt,
        workflow,
        run,
        nodeId: node.id,
        signal,
        activeEntry,
      }).then((job) => {
        const images = (job.outputs || []).map((o) => o.path).filter(Boolean);
        return {
          kind: "completed",
          jobId: job.id,
          outputs: {
            images,
            first: images[0] ?? null,
            jobId: job.id,
            creditsCost: job.creditsCost || 0,
          },
        };
      });
    }

    if (node.type === "video_gen") {
      const { value: connectedPrompt } = getSingleInput("prompt");
      const effectivePrompt =
        typeof connectedPrompt === "string" && connectedPrompt.trim()
          ? connectedPrompt.trim()
          : String(cfg.prompt || "").trim();
      if (!effectivePrompt) {
        throw new FlowStoreError("INVALID_ARGUMENT", "视频生成节点提示词不能为空");
      }

      const normalizeSingleImage = (val) => {
        if (Array.isArray(val)) return typeof val[0] === "string" ? val[0].trim() : "";
        return typeof val === "string" ? val.trim() : "";
      };

      const startFrame = normalizeSingleImage(getSingleInput("startFrame").value);
      const endFrame = normalizeSingleImage(getSingleInput("endFrame").value);
      const refs = getMultiImagesInput("refs");

      const videoMode = cfg.videoMode === "ingredients" ? "ingredients" : "frames";
      const referenceImagePaths =
        videoMode === "frames" ? (startFrame ? [startFrame] : []) : refs;
      const endFramePath = videoMode === "frames" ? endFrame : "";

      const validated = validateMediaInputPaths({
        mode: "video",
        aspectRatio: cfg.aspectRatio,
        referenceImagePaths,
        endFramePath,
      });

      return this._runGenerationJob({
        mode: "video",
        videoMode,
        prompt: effectivePrompt,
        musicPrompt: String(cfg.musicPrompt || "").trim(),
        model: cfg.model,
        aspectRatio: cfg.aspectRatio,
        resolution: cfg.resolution,
        duration: cfg.duration,
        count: cfg.count,
        referenceImagePaths: validated.referenceImagePaths,
        endFramePath: validated.endFramePath,
        autoTranslatePrompt: cfg.autoTranslatePrompt,
        workflow,
        run,
        nodeId: node.id,
        signal,
        activeEntry,
      }).then((job) => {
        const videos = (job.outputs || []).map((o) => o.path).filter(Boolean);
        return {
          kind: "completed",
          jobId: job.id,
          outputs: {
            video: videos[0] ?? null,
            videos,
            jobId: job.id,
            creditsCost: job.creditsCost || 0,
          },
        };
      });
    }

    throw new FlowStoreError("INVALID_ARGUMENT", `未知的节点类型: ${node.type}`);
  }

  async _runGenerationJob({
    mode,
    videoMode,
    prompt,
    musicPrompt,
    model,
    aspectRatio,
    resolution,
    thinkingLevel,
    duration,
    count,
    referenceImagePaths,
    endFramePath,
    autoTranslatePrompt,
    workflow,
    run,
    nodeId,
    signal,
    activeEntry,
  }) {
    if (signal.aborted) {
      throw new FlowStoreError("CANCELLED", "工作流已取消");
    }

    const accountCredits = this.store.getAccount()?.credits;
    const minReserve = Number(this.store.getState()?.settings?.minCreditsReserve ?? 50);
    if (
      typeof accountCredits === "number" &&
      Number.isFinite(accountCredits) &&
      Number.isFinite(minReserve) &&
      minReserve > 0 &&
      accountCredits < minReserve
    ) {
      throw new FlowStoreError(
        "CREDIT_RESERVE_REACHED",
        `当前剩余积分 (${accountCredits}) 低于保留下限 (${minReserve})，已阻止提交生成任务`
      );
    }

    const activeProjectId = run.projectId || this.store.getAccount().activeProjectId || "";
    const { job } = this.store.createJob({
      mode,
      videoMode,
      prompt,
      musicPrompt,
      model,
      aspectRatio,
      resolution,
      thinkingLevel,
      duration,
      count,
      referenceImagePaths,
      endFramePath,
      projectId: activeProjectId,
      autoTranslatePrompt,
      workflowId: workflow.id,
      workflowRunId: run.id,
      nodeId,
    });

    activeEntry.activeJobId = job.id;
    try {
      this.jobRunner.enqueue(job.id);
      const waitRes = await this.jobRunner.waitForJob(job.id, 600000);
      const finalJob = waitRes?.job;
      if (!finalJob) {
        throw new FlowStoreError("NOT_FOUND", `关联生成任务丢失: ${job.id}`);
      }
      if (finalJob.status === "cancelled" || signal.aborted) {
        throw new FlowStoreError("CANCELLED", finalJob.error || "工作流已取消");
      }
      if (waitRes.timedOutWhileWaiting) {
        this.jobRunner.cancel(job.id, "工作流等待生成任务超时");
        throw new FlowStoreError("TIMEOUT", `生成任务超时: ${job.id}`);
      }
      if (finalJob.status !== "completed") {
        const parsed = parseJobErrorCodeAndMessage(finalJob.error);
        throw new FlowStoreError(parsed.errorCode, parsed.message);
      }
      return finalJob;
    } finally {
      if (activeEntry.activeJobId === job.id) {
        activeEntry.activeJobId = null;
      }
    }
  }

  async _executeRemoteNode({
    node,
    cfg,
    getSingleInput,
    run,
    signal,
    activeEntry,
    fingerprint,
    isForcedBypass,
    nodeStates,
    graph = null,
    executionOrder = [],
  }) {
    if (signal.aborted) {
      throw new FlowStoreError("CANCELLED", "工作流已取消");
    }

    const taskType = node.type;
    const files = {};
    let params = {};
    let mtMeta = null;

    const buildWaitingWorkerResult = (reasonCode, reasonMessage) => {
      const requiredSet = new Set([taskType]);
      if (graph?.nodeMap && Array.isArray(executionOrder) && executionOrder.length > 0) {
        const startIdx = Math.max(0, executionOrder.indexOf(node.id));
        for (let i = startIdx; i < executionOrder.length; i += 1) {
          const n = graph.nodeMap.get(executionOrder[i]);
          if (n && REMOTE_NODE_TYPES.has(n.type)) {
            requiredSet.add(n.type);
          }
        }
      }
      const settings = this.store.getState()?.settings || {};
      const configuredColabUrl = String(settings.remoteWorkerColabUrl || "").trim();
      const allowedGpus = Array.isArray(settings.remoteWorkerAllowedGpus)
        ? settings.remoteWorkerAllowedGpus
        : ["L4", "T4"];
      const colabFallbackCandidates = buildColabFallbackCandidates(
        allowedGpus,
        configuredColabUrl,
        DEFAULT_COLAB_GPU_PRIORITY
      );
      const primaryNotebookUrl =
        colabFallbackCandidates[0]?.notebookUrl || configuredColabUrl || "";
      const prevOut =
        nodeStates?.[node.id]?.outputs && typeof nodeStates[node.id].outputs === "object"
          ? nodeStates[node.id].outputs
          : {};
      const preservedResumeMeta = {};
      if (prevOut.completedSegments && typeof prevOut.completedSegments === "object") {
        preservedResumeMeta.completedSegments = { ...prevOut.completedSegments };
      }
      if (
        prevOut.completedSegmentCount !== null &&
        prevOut.completedSegmentCount !== undefined &&
        prevOut.completedSegmentCount !== "" &&
        Number.isFinite(Number(prevOut.completedSegmentCount))
      ) {
        preservedResumeMeta.completedSegmentCount = Number(prevOut.completedSegmentCount);
      }
      if (
        prevOut.totalSegmentCount !== null &&
        prevOut.totalSegmentCount !== undefined &&
        prevOut.totalSegmentCount !== "" &&
        Number.isFinite(Number(prevOut.totalSegmentCount))
      ) {
        preservedResumeMeta.totalSegmentCount = Number(prevOut.totalSegmentCount);
      }
      if (prevOut.forcedSegmentRun || isForcedBypass) {
        preservedResumeMeta.forcedSegmentRun = true;
      }
      return {
        kind: "waiting_worker",
        outputs: {
          ...preservedResumeMeta,
          taskType,
          requiredCapabilities: [...requiredSet],
          reasonCode,
          reason: reasonMessage,
          colabNotebookUrl: primaryNotebookUrl,
          colabFallbackCandidates,
        },
      };
    };

    const { client, conn } = this._createRemoteWorkerClient();
    if (!conn.url && typeof this.remoteWorkerClientFactory !== "function") {
      return buildWaitingWorkerResult(
        "REMOTE_WORKER_NOT_CONFIGURED",
        "尚未连接 Remote GPU Worker，等待按需启动 Colab / 远程 GPU Worker 后继续执行。"
      );
    }

    const precompDir = path.resolve(
      this.workflowStore.workflowPrecompressedDir ||
        path.join(this.workflowStore.dataDir, "workflow-remote", "precompressed")
    );

    if (taskType === "bgm_gen") {
      const { value: wiredPrompt } = getSingleInput("prompt");
      const effectivePrompt =
        typeof wiredPrompt === "string" && wiredPrompt.trim()
          ? wiredPrompt.trim()
          : String(cfg.prompt || "").trim();
      params = {
        prompt: effectivePrompt,
        durationSec: cfg.durationSec ?? 15,
        instrumental: cfg.instrumental !== false,
        tags: String(cfg.tags || "").trim(),
        seed: cfg.seed ?? null,
      };
    } else if (taskType === "video_upscale") {
      const { value: rawVideo } = getSingleInput("video");
      const { absPath } = assertValidLocalFile(rawVideo, "输入视频", SUPPORTED_VIDEO_INPUT_EXTS);
      files.inputVideo = absPath;
      const targetFps = ["keep", "24", "30", "60"].includes(String(cfg.targetFps || ""))
        ? String(cfg.targetFps)
        : "keep";
      params = {
        scale: cfg.scale ?? 2,
        modelPreset: cfg.modelPreset === "anime" ? "anime" : "general",
        targetFps,
        interpolator: cfg.interpolator === "minterpolate" ? "minterpolate" : "rife",
        denoise: cfg.denoise ?? 0.3,
      };
    } else if (taskType === "motion_transfer") {
      const { value: rawChar } = getSingleInput("character");
      const charRawPath = Array.isArray(rawChar)
        ? typeof rawChar[0] === "string"
          ? rawChar[0].trim()
          : ""
        : typeof rawChar === "string"
          ? rawChar.trim()
          : "";
      const { absPath: charPath } = assertValidLocalFile(charRawPath, "角色参考图");

      const { value: rawAuxChar } = getSingleInput("auxCharacter");
      const auxCharRawPath = Array.isArray(rawAuxChar)
        ? typeof rawAuxChar[0] === "string"
          ? rawAuxChar[0].trim()
          : ""
        : typeof rawAuxChar === "string"
          ? rawAuxChar.trim()
          : "";
      const auxCharPath = auxCharRawPath
        ? assertValidLocalFile(auxCharRawPath, "辅助视角参考图").absPath
        : "";

      const { value: rawDriving } = getSingleInput("drivingVideo");
      const {
        absPath: drivingPath,
        size: drivingSize,
        mtimeMs: drivingMtime,
      } = assertValidLocalFile(rawDriving, "参考动作视频", SUPPORTED_VIDEO_INPUT_EXTS);

      const engine = cfg.engine === "steadydancer" ? "steadydancer" : "wan22_animate";
      const effectiveMode = engine === "steadydancer" ? "move" : cfg.mode || "move";
      let maskInfo = null;
      let maskPath = "";
      if (effectiveMode === "mix") {
        const { value: rawMask } = getSingleInput("mask");
        const maskRawPath = typeof rawMask === "string" ? rawMask.trim() : "";
        if (maskRawPath) {
          maskInfo = assertValidLocalFile(maskRawPath, "精细遮罩视频", SUPPORTED_VIDEO_INPUT_EXTS);
          maskPath = maskInfo.absPath;
        }
      }

      const targetRes = cfg.resolution === "720p" ? "720p" : "480p";
      const targetMaxDim = targetRes === "720p" ? 720 : 480;
      const autoSplit = cfg.autoSplit !== false;
      const rawMaxSeg = cfg.maxSegmentSec;
      const maxSegmentSec =
        rawMaxSeg !== null && rawMaxSeg !== undefined && rawMaxSeg !== "" && Number.isFinite(Number(rawMaxSeg))
          ? Math.max(4, Math.min(15, Number(rawMaxSeg)))
          : 12;
      const rawSceneThr = cfg.sceneThreshold;
      const sceneThreshold =
        rawSceneThr !== null && rawSceneThr !== undefined && rawSceneThr !== "" && Number.isFinite(Number(rawSceneThr))
          ? Math.max(0.1, Math.min(0.8, Number(rawSceneThr)))
          : 0.35;
      const rawOverlapSec = cfg.segmentOverlapSec;
      const segmentOverlapSec =
        rawOverlapSec !== null && rawOverlapSec !== undefined && rawOverlapSec !== "" && Number.isFinite(Number(rawOverlapSec))
          ? Math.max(0, Math.min(1.5, Math.round(Number(rawOverlapSec) * 100) / 100))
          : 0.5;
      const rawFaceStr = cfg.faceStrength;
      const faceStrength =
        rawFaceStr !== null && rawFaceStr !== undefined && rawFaceStr !== "" && Number.isFinite(Number(rawFaceStr))
          ? Math.max(0, Math.min(1.5, Math.round(Number(rawFaceStr) * 100) / 100))
          : 1.0;
      const preserveAudio = cfg.preserveAudio !== false;

      let plannedSegments = [];
      if (autoSplit && typeof this.sceneCutDetector === "function") {
        try {
          const scCacheKey = `${drivingPath}|${drivingSize}|${drivingMtime}|${sceneThreshold.toFixed(2)}|${maxSegmentSec}`;
          let detected = this._sceneCutCache.get(scCacheKey);
          if (!detected) {
            detected = await this.sceneCutDetector({
              inputPath: drivingPath,
              threshold: sceneThreshold,
              minSegmentSec: 1.5,
              includeMotionCurve: true,
              maxSegmentSec,
              signal,
            });
            if (detected && Number.isFinite(Number(detected.duration)) && Number(detected.duration) > 0) {
              if (this._sceneCutCache.size >= 32) {
                const oldestKey = this._sceneCutCache.keys().next().value;
                if (oldestKey !== undefined) this._sceneCutCache.delete(oldestKey);
              }
              this._sceneCutCache.set(scCacheKey, detected);
            }
          }
          if (detected && Number.isFinite(Number(detected.duration)) && Number(detected.duration) > 0) {
            plannedSegments = planVideoSegments({
              durationSec: Number(detected.duration),
              sceneCuts: Array.isArray(detected.sceneCuts) ? detected.sceneCuts : [],
              maxSegmentSec,
              minSegmentSec: 1.5,
              motionCurve: Array.isArray(detected.motionCurve) ? detected.motionCurve : [],
            });
          }
        } catch (err) {
          if (err instanceof FlowStoreError && err.code === "CANCELLED") {
            throw err;
          }
          // Non-fatal fallback: if ffmpeg is unavailable or input is non-media in tests, continue single-pass
          plannedSegments = [];
        }
      }

      const maybePrecompressVideo = async (srcPath, srcSize, srcMtime, prefix) => {
        if (cfg.precompress === false || isPathInsideDir(srcPath, precompDir)) {
          return srcPath;
        }
        let alreadySatisfies = false;
        try {
          const meta = await probeVideoMeta(srcPath, { signal });
          if (meta?.probed && meta.width && meta.height) {
            const minDim = Math.min(meta.width, meta.height);
            if (minDim <= targetMaxDim && srcSize <= CLOUDFLARE_MAX_UPLOAD_BYTES) {
              alreadySatisfies = true;
            }
          }
        } catch (err) {
          if (err instanceof FlowStoreError && err.code === "CANCELLED") {
            throw err;
          }
        }
        if (alreadySatisfies) return srcPath;
        fs.mkdirSync(precompDir, { recursive: true });
        const preKey = sha256Json({
          absPath: srcPath,
          size: srcSize,
          mtimeMs: srcMtime,
          targetResolution: targetRes,
          maxFps: 24,
        }).slice(0, 16);
        const preOutPath = path.resolve(precompDir, `${prefix}_${preKey}.mp4`);
        const preRes = await this.videoPrecompressor({
          inputPath: srcPath,
          outputPath: preOutPath,
          targetResolution: targetRes,
          maxFps: 24,
          signal,
        });
        return preRes?.outputPath || preOutPath;
      };

      files.referenceImage = charPath;
      if (auxCharPath) {
        files.auxReferenceImage = auxCharPath;
      }
      if (plannedSegments.length <= 1) {
        const effectiveDrivingPath = await maybePrecompressVideo(
          drivingPath,
          drivingSize,
          drivingMtime,
          "mt_pre"
        );
        files.drivingVideo = effectiveDrivingPath;
        if (maskPath && effectiveMode === "mix") {
          files.maskVideo = await maybePrecompressVideo(
            maskPath,
            maskInfo.size,
            maskInfo.mtimeMs,
            "mt_mask"
          );
        }
      }

      const maskExpandPx = Number.isFinite(Number(cfg.maskExpandPx))
        ? Math.max(0, Math.min(64, Math.round(Number(cfg.maskExpandPx))))
        : 16;
      params = {
        engine,
        prompt: String(cfg.prompt || "").trim(),
        mode: effectiveMode,
        resolution: targetRes,
        steps: cfg.steps ?? 6,
        poseStrengthSpatial: Number.isFinite(Number(cfg.poseStrengthSpatial))
          ? Number(cfg.poseStrengthSpatial)
          : 1.0,
        poseStrengthTemporal: Number.isFinite(Number(cfg.poseStrengthTemporal))
          ? Number(cfg.poseStrengthTemporal)
          : 1.0,
        ...(engine === "wan22_animate" && Math.abs(faceStrength - 1.0) > 1e-6 ? { faceStrength } : {}),
        stylePreset: cfg.stylePreset === "anime" ? "anime" : "general",
        poseSmooth: cfg.poseSmooth !== false,
        retargetPose: engine === "wan22_animate" && Boolean(cfg.retargetPose),
        maskExpandPx,
        useRelightLora: effectiveMode === "mix" && Boolean(cfg.useRelightLora),
        seed: cfg.seed ?? null,
      };
      mtMeta = {
        engine,
        drivingPath,
        drivingSize,
        drivingMtime,
        maskPath,
        maskInfo,
        effectiveMode,
        targetRes,
        preserveAudio,
        segmentOverlapSec,
        plannedSegments,
        precompress: cfg.precompress !== false,
      };
    } else if (taskType === "sfx_gen") {
      const { value: rawVideo } = getSingleInput("video");
      const { absPath } = assertValidLocalFile(rawVideo, "输入视频", SUPPORTED_VIDEO_INPUT_EXTS);
      const { value: wiredPrompt } = getSingleInput("prompt");
      const effectivePrompt =
        typeof wiredPrompt === "string" && wiredPrompt.trim()
          ? wiredPrompt.trim()
          : String(cfg.prompt || "").trim();
      files.inputVideo = absPath;
      params = {
        prompt: effectivePrompt,
        alignment: cfg.alignment || "frame_sync",
        durationSec: cfg.durationSec ?? null,
        seed: cfg.seed ?? null,
      };
    } else if (taskType === "tts_lipsync") {
      const { value: rawVideo } = getSingleInput("video");
      const { absPath: videoPath } = assertValidLocalFile(
        rawVideo,
        "输入视频",
        SUPPORTED_VIDEO_INPUT_EXTS
      );
      const { value: wiredScript } = getSingleInput("script");
      const effectiveText =
        typeof wiredScript === "string" && wiredScript.trim()
          ? wiredScript.trim()
          : String(cfg.text || "").trim();
      const { value: wiredRefAudio } = getSingleInput("refAudio");
      const rawRefAudio =
        typeof wiredRefAudio === "string" && wiredRefAudio.trim()
          ? wiredRefAudio.trim()
          : String(cfg.refAudioPath || "").trim();

      files.inputVideo = videoPath;
      if (rawRefAudio) {
        const { absPath: refAudioPath } = assertValidLocalFile(
          rawRefAudio,
          "参考音色音频",
          SUPPORTED_AUDIO_INPUT_EXTS
        );
        files.refAudio = refAudioPath;
      }
      params = {
        text: effectiveText,
        voicePreset: String(cfg.voicePreset || "default"),
        speed: cfg.speed ?? 1.0,
        seed: cfg.seed ?? null,
      };
    } else if (taskType === "video_matting") {
      const { value: rawVideo } = getSingleInput("video");
      const { absPath } = assertValidLocalFile(rawVideo, "输入视频", SUPPORTED_VIDEO_INPUT_EXTS);
      files.inputVideo = absPath;
      params = {
        mode: cfg.mode || "matting",
        backgroundColor: cfg.backgroundColor || "green",
        refineEdges: cfg.refineEdges !== false,
      };
    } else {
      throw new FlowStoreError("INVALID_ARGUMENT", `未知的远程节点类型: ${taskType}`);
    }

    let isNonLoopback = false;
    if (conn.url) {
      try {
        const parsed = new URL(conn.url);
        isNonLoopback = !isLoopbackHost(parsed.hostname);
      } catch {
        isNonLoopback = true;
      }
    }

    const fileValues = Object.values(files).filter(Boolean);
    if (fileValues.length > 0 && isNonLoopback) {
      let totalUploadBytes = 0;
      for (const filePath of fileValues) {
        totalUploadBytes += fs.statSync(filePath).size;
      }
      if (totalUploadBytes > CLOUDFLARE_MAX_UPLOAD_BYTES) {
        const sizeMb = (totalUploadBytes / (1024 * 1024)).toFixed(1);
        throw new FlowStoreError(
          "REMOTE_PAYLOAD_TOO_LARGE",
          `待上传媒体总大小 (${sizeMb} MiB) 超过非本机 Tunnel 上限 (95 MiB)，请在视频输入/动作复刻节点开启预压缩 (precompress) 后重试。`
        );
      }
    }

    let health;
    try {
      health = await client.healthCheck({ signal });
    } catch (err) {
      if (!signal.aborted && WORKER_PAUSE_ERROR_CODES.has(err?.code)) {
        return buildWaitingWorkerResult(
          err.code,
          this._sanitizeRunError(
            err.message || "Remote GPU Worker 离线或已超时回收，等待重新启动后继续执行。"
          )
        );
      }
      throw err;
    }
    if (!health || health.ok === false) {
      throw new FlowStoreError("REMOTE_WORKER_ERROR", "Remote GPU Worker 健康检查失败");
    }
    const capabilities = Array.isArray(health.capabilities) ? health.capabilities : [];
    if (!capabilities.includes(taskType)) {
      throw new FlowStoreError(
        "REMOTE_CAPABILITY_UNSUPPORTED",
        `当前 Remote GPU Worker 未启用 "${taskType}" 能力（已启用: ${capabilities.join(", ") || "无"}）。`
      );
    }

    if (typeof this.store.assertRemoteBudget === "function") {
      this.store.assertRemoteBudget({ gpuName: health.gpuName || "" });
    }
    if (typeof this.store.updateRemoteHealthSnapshot === "function") {
      this.store.updateRemoteHealthSnapshot(health);
    }

    activeEntry.usedRemoteWorker = true;
    activeEntry.lastRemoteClient = client;

    if (taskType === "motion_transfer" && mtMeta && mtMeta.plannedSegments.length > 1) {
      return this._executeSegmentedMotionTransfer({
        node,
        run,
        signal,
        activeEntry,
        fingerprint,
        isForcedBypass,
        nodeStates,
        client,
        health,
        isNonLoopback,
        baseFiles: files,
        params,
        mtMeta,
        precompDir,
        buildWaitingWorkerResult,
      });
    }

    const effectiveSingleForced =
      Boolean(isForcedBypass) || Boolean(nodeStates?.[node.id]?.outputs?.forcedSegmentRun);
    const idempotencyKey = effectiveSingleForced ? `${fingerprint}:force:${run.id}` : fingerprint;
    const submitRes = await client.submitJob({
      taskType,
      idempotencyKey,
      params,
      files,
      signal,
    });
    const remoteJobId = submitRes?.jobId;
    if (!remoteJobId) {
      throw new FlowStoreError("REMOTE_WORKER_ERROR", "Remote GPU Worker 未返回有效的 jobId");
    }

    activeEntry.activeRemoteJob = { client, jobId: remoteJobId };
    let lastKnownRuntimeSec = 0;
    let usageRecorded = false;

    const recordUsageSafe = (runtimeSecVal, allowZero = false) => {
      if (usageRecorded) return;
      const cleanSec = Number.isFinite(Number(runtimeSecVal)) ? Math.max(0, Number(runtimeSecVal)) : 0;
      if (!allowZero && cleanSec <= 0) return;
      usageRecorded = true;
      if (typeof this.store.recordRemoteUsage === "function") {
        try {
          this.store.recordRemoteUsage({
            gpuName: health.gpuName || "",
            runtimeSec: cleanSec,
          });
        } catch {
          // ignore ledger persistence error
        }
      }
    };

    try {
      if (signal.aborted) {
        const cancelRes = await client.cancelJob(remoteJobId).catch(() => null);
        recordUsageSafe(cancelRes?.runtimeSec ?? lastKnownRuntimeSec, false);
        throw new FlowStoreError("CANCELLED", "工作流已取消");
      }

      const onProgress = (prog) => {
        if (signal.aborted) return;
        const rt = Number(prog?.runtimeSec);
        if (Number.isFinite(rt) && rt > lastKnownRuntimeSec) {
          lastKnownRuntimeSec = rt;
        }
        const latestRun = this.workflowStore.getRun(run.id);
        if (
          !latestRun ||
          latestRun.status === "completed" ||
          latestRun.status === "failed" ||
          latestRun.status === "cancelled"
        ) {
          return;
        }
        const nextNodeStates = structuredClone(latestRun.nodeStates || {});
        if (!nextNodeStates[node.id] || nextNodeStates[node.id].status !== "running") {
          return;
        }
        const pct = Number(prog?.progress);
        if (Number.isFinite(pct)) {
          const clamped = Math.max(0, Math.min(100, Math.round(pct)));
          nextNodeStates[node.id].progress = clamped;
          if (nodeStates?.[node.id]) nodeStates[node.id].progress = clamped;
        }
        if (typeof prog?.message === "string") {
          nextNodeStates[node.id].progressMessage = prog.message;
          if (nodeStates?.[node.id]) nodeStates[node.id].progressMessage = prog.message;
        }
        this.workflowStore.updateRun(run.id, { nodeStates: nextNodeStates });
      };

      const jobStatus = await client.pollJobUntilDone(remoteJobId, {
        signal,
        onProgress,
      });

      const finalRuntimeSec = Number.isFinite(Number(jobStatus?.runtimeSec))
        ? Math.max(lastKnownRuntimeSec, Number(jobStatus.runtimeSec))
        : lastKnownRuntimeSec;

      const remoteDir = path.resolve(
        this.workflowStore.workflowRemoteDir ||
          path.join(this.workflowStore.dataDir, "workflow-remote")
      );
      fs.mkdirSync(remoteDir, { recursive: true });
      const remotePrefix = remoteDir.endsWith(path.sep) ? remoteDir : remoteDir + path.sep;

      const safeRunId = sanitizeSafeId(run.id, "run");
      const safeNodeId = sanitizeSafeId(node.id, "node");
      const fpPrefix =
        String(fingerprint || "").slice(0, 12) || crypto.randomBytes(4).toString("hex");
      const ext = resolveRemoteArtifactExt(taskType, jobStatus?.outputMeta, "primary");
      const destFilename = `${safeRunId}_${safeNodeId}_${fpPrefix}${ext}`;
      const destPath = path.resolve(remoteDir, destFilename);
      if (!destPath.startsWith(remotePrefix)) {
        throw new FlowStoreError("INVALID_ARGUMENT", "远程产物输出路径越界");
      }

      await client.downloadArtifact(remoteJobId, destPath, {
        kind: "primary",
        expectedSha256: jobStatus?.outputMeta?.sha256 || "",
        signal,
      });

      let maskDestPath = null;
      if (taskType === "video_matting" && jobStatus?.outputMeta?.hasMask) {
        const maskExt = resolveRemoteArtifactExt(taskType, jobStatus.outputMeta, "mask");
        const maskFilename = `${safeRunId}_${safeNodeId}_${fpPrefix}_mask${maskExt}`;
        maskDestPath = path.resolve(remoteDir, maskFilename);
        if (!maskDestPath.startsWith(remotePrefix)) {
          throw new FlowStoreError("INVALID_ARGUMENT", "远程遮罩输出路径越界");
        }
        await client.downloadArtifact(remoteJobId, maskDestPath, {
          kind: "mask",
          expectedSha256: jobStatus.outputMeta.maskSha256 || "",
          signal,
        });
      }

      recordUsageSafe(finalRuntimeSec, true);

      let audioMuxed = false;
      if (
        taskType === "motion_transfer" &&
        mtMeta?.preserveAudio &&
        mtMeta?.drivingPath &&
        typeof this.audioMuxer === "function"
      ) {
        try {
          const muxRes = await this.audioMuxer({
            videoPath: destPath,
            audioSourcePath: mtMeta.drivingPath,
            outputPath: destPath,
            signal,
          });
          audioMuxed = Boolean(muxRes?.audioMuxed);
        } catch (muxErr) {
          if (muxErr instanceof FlowStoreError && muxErr.code === "CANCELLED") {
            throw muxErr;
          }
          // Non-fatal fallback if source audio cannot be probed/muxed
        }
      }

      if (taskType === "bgm_gen" || taskType === "sfx_gen") {
        return {
          kind: "completed",
          jobId: remoteJobId,
          outputs: {
            audio: destPath,
            jobId: remoteJobId,
          },
        };
      }
      if (taskType === "video_matting") {
        return {
          kind: "completed",
          jobId: remoteJobId,
          outputs: {
            video: destPath,
            mask: maskDestPath,
            jobId: remoteJobId,
          },
        };
      }
      return {
        kind: "completed",
        jobId: remoteJobId,
        outputs: {
          video: destPath,
          jobId: remoteJobId,
          ...(taskType === "motion_transfer" ? { audioMuxed } : {}),
        },
      };
    } catch (err) {
      let errRuntimeSec = Math.max(
        lastKnownRuntimeSec,
        Number.isFinite(Number(err?.runtimeSec)) ? Number(err.runtimeSec) : 0
      );
      if (errRuntimeSec <= 0 && !signal.aborted) {
        const remoteInfo = await client.getJob(remoteJobId).catch(() => null);
        if (remoteInfo && Number.isFinite(Number(remoteInfo.runtimeSec))) {
          errRuntimeSec = Math.max(errRuntimeSec, Number(remoteInfo.runtimeSec));
        }
      }
      recordUsageSafe(errRuntimeSec, false);
      throw err;
    } finally {
      if (activeEntry.activeRemoteJob?.jobId === remoteJobId) {
        activeEntry.activeRemoteJob = null;
      }
    }
  }

  async _executeSegmentedMotionTransfer({
    node,
    run,
    signal,
    activeEntry,
    fingerprint,
    isForcedBypass,
    nodeStates,
    client,
    health,
    isNonLoopback,
    baseFiles,
    params,
    mtMeta,
    precompDir,
    buildWaitingWorkerResult,
  }) {
    const segments = mtMeta.plannedSegments || [];
    const totalSegs = segments.length;
    const remoteDir = path.resolve(
      this.workflowStore.workflowRemoteDir ||
        path.join(this.workflowStore.dataDir, "workflow-remote")
    );
    fs.mkdirSync(remoteDir, { recursive: true });
    const remotePrefix = remoteDir.endsWith(path.sep) ? remoteDir : remoteDir + path.sep;

    const safeRunId = sanitizeSafeId(run.id, "run");
    const safeNodeId = sanitizeSafeId(node.id, "node");
    const fpPrefix =
      String(fingerprint || "").slice(0, 12) || crypto.randomBytes(4).toString("hex");
    const segDir = path.resolve(remoteDir, "segments", fpPrefix);
    if (!segDir.startsWith(remotePrefix)) {
      throw new FlowStoreError("INVALID_ARGUMENT", "分段缓存输出路径越界");
    }
    fs.mkdirSync(segDir, { recursive: true });
    const segPrefix = segDir.endsWith(path.sep) ? segDir : segDir + path.sep;

    const prevRunCompleted =
      nodeStates?.[node.id]?.outputs?.completedSegments &&
      typeof nodeStates[node.id].outputs.completedSegments === "object"
        ? { ...nodeStates[node.id].outputs.completedSegments }
        : {};
    const runCompletedSegments = { ...prevRunCompleted };
    const effectiveForcedBypass =
      Boolean(isForcedBypass) || Boolean(nodeStates?.[node.id]?.outputs?.forcedSegmentRun);

    const updateNodeProgress = (pct, message, extraOutputs = null) => {
      if (signal.aborted) return;
      const latestRun = this.workflowStore.getRun(run.id);
      if (
        !latestRun ||
        latestRun.status === "completed" ||
        latestRun.status === "failed" ||
        latestRun.status === "cancelled"
      ) {
        return;
      }
      const nextNodeStates = structuredClone(latestRun.nodeStates || {});
      if (!nextNodeStates[node.id] || nextNodeStates[node.id].status !== "running") {
        return;
      }
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      nextNodeStates[node.id].progress = clamped;
      nextNodeStates[node.id].progressMessage = message;
      if (extraOutputs && typeof extraOutputs === "object") {
        nextNodeStates[node.id].outputs = {
          ...(nextNodeStates[node.id].outputs && typeof nextNodeStates[node.id].outputs === "object"
            ? nextNodeStates[node.id].outputs
            : {}),
          ...extraOutputs,
        };
      }
      if (nodeStates?.[node.id]) {
        nodeStates[node.id].progress = clamped;
        nodeStates[node.id].progressMessage = message;
        if (extraOutputs && typeof extraOutputs === "object") {
          nodeStates[node.id].outputs = {
            ...(nodeStates[node.id].outputs && typeof nodeStates[node.id].outputs === "object"
              ? nodeStates[node.id].outputs
              : {}),
            ...extraOutputs,
          };
        }
      }
      this.workflowStore.updateRun(run.id, { nodeStates: nextNodeStates });
    };

    const completedSegmentPaths = [];
    let lastRemoteJobId = "";
    let cachedCount = 0;
    let startRefContinuedCount = 0;
    const workerSupportsStartRef =
      Array.isArray(health?.workerFeatures) &&
      health.workerFeatures.includes("start_ref_image");

    for (let i = 0; i < totalSegs; i += 1) {
      if (signal.aborted) {
        throw new FlowStoreError("CANCELLED", "工作流已取消");
      }
      const seg = segments[i];
      const segTag = String(i + 1).padStart(3, "0");
      const segRangeLabel = `${seg.startSec.toFixed(1)}s-${seg.endSec.toFixed(1)}s`;
      const segPrefixLabel = `[分段 ${i + 1}/${totalSegs} · ${segRangeLabel}]`;

      const prevSegPath = i > 0 ? completedSegmentPaths[i - 1] || "" : "";
      const canAttemptPixelLock =
        i > 0 &&
        !seg.isSceneCutStart &&
        (mtMeta.engine || params?.engine || "wan22_animate") === "wan22_animate" &&
        Number(mtMeta.segmentOverlapSec) > 0 &&
        workerSupportsStartRef &&
        typeof this.lastFrameExtractor === "function" &&
        seg.startSec >= 0.0625 &&
        seg.durationSec <= 14.9375 &&
        Boolean(prevSegPath) &&
        fs.existsSync(prevSegPath) &&
        fs.statSync(prevSegPath).size > 0;

      let useStartRefContinue = false;
      let startRefPath = "";
      let overlapLeadSec = 0;
      let sliceStartSec = seg.startSec;
      let sliceDurationSec = seg.durationSec;
      let segHash = "";
      let segOutPath = "";

      if (canAttemptPixelLock) {
        const prevSegSha256 = crypto
          .createHash("sha256")
          .update(fs.readFileSync(prevSegPath))
          .digest("hex")
          .slice(0, 16);
        const pixelLockSegHash = sha256Json({
          fingerprint,
          index: i,
          startSec: seg.startSec,
          endSec: seg.endSec,
          startRefMode: "pixel_lock",
          prevSegSha256,
        }).slice(0, 10);
        const pixelLockOutPath = path.resolve(segDir, `seg_${segTag}_${pixelLockSegHash}.mp4`);
        if (!pixelLockOutPath.startsWith(segPrefix)) {
          throw new FlowStoreError("INVALID_ARGUMENT", "单段输出路径越界");
        }
        const canReusePixelLockCache =
          (!effectiveForcedBypass || runCompletedSegments[String(i)] === pixelLockOutPath) &&
          fs.existsSync(pixelLockOutPath) &&
          fs.statSync(pixelLockOutPath).size > 0;

        if (canReusePixelLockCache) {
          cachedCount += 1;
          startRefContinuedCount += 1;
          runCompletedSegments[String(i)] = pixelLockOutPath;
          completedSegmentPaths.push(pixelLockOutPath);
          updateNodeProgress(
            Math.round(((i + 1) / totalSegs) * 92),
            `${segPrefixLabel} 命中本地像素续拍缓存，跳过`,
            {
              completedSegments: { ...runCompletedSegments },
              ...(effectiveForcedBypass ? { forcedSegmentRun: true } : {}),
            }
          );
          continue;
        }

        fs.mkdirSync(precompDir, { recursive: true });
        const candidateStartRef = path.resolve(
          precompDir,
          `mt_startref_${segTag}_${prevSegSha256}.png`
        );
        try {
          if (!fs.existsSync(candidateStartRef) || fs.statSync(candidateStartRef).size === 0) {
            await this.lastFrameExtractor({
              inputPath: prevSegPath,
              outputPath: candidateStartRef,
              signal,
            });
          }
          if (fs.existsSync(candidateStartRef) && fs.statSync(candidateStartRef).size > 0) {
            useStartRefContinue = true;
            startRefPath = candidateStartRef;
            // Prepend exactly 1 frame at 16fps (0.0625s) to align pose_images[0] with prevSeg's last frame
            sliceStartSec = Math.max(0, Math.round((seg.startSec - 0.0625) * 10000) / 10000);
            sliceDurationSec = Math.round((seg.durationSec + 0.0625) * 10000) / 10000;
            segHash = pixelLockSegHash;
            segOutPath = pixelLockOutPath;
          }
        } catch (extractErr) {
          if (extractErr instanceof FlowStoreError && extractErr.code === "CANCELLED") {
            throw extractErr;
          }
          // Non-fatal fallback to standard leading overlap mode
          useStartRefContinue = false;
          startRefPath = "";
        }
      }

      if (!useStartRefContinue) {
        const rawOverlapLeadSec =
          i > 0 && !seg.isSceneCutStart && Number(mtMeta.segmentOverlapSec) > 0
            ? Math.round(
                Math.min(
                  Number(mtMeta.segmentOverlapSec),
                  seg.startSec,
                  Math.max(0, 14.5 - seg.durationSec)
                ) * 1000
              ) / 1000
            : 0;
        overlapLeadSec = rawOverlapLeadSec >= 0.0625 ? rawOverlapLeadSec : 0;
        sliceStartSec = Math.max(0, Math.round((seg.startSec - overlapLeadSec) * 1000) / 1000);
        sliceDurationSec = Math.round((seg.durationSec + overlapLeadSec) * 1000) / 1000;
        segHash = sha256Json({
          fingerprint,
          index: i,
          startSec: seg.startSec,
          endSec: seg.endSec,
          overlapLeadSec,
        }).slice(0, 10);
        segOutPath = path.resolve(segDir, `seg_${segTag}_${segHash}.mp4`);
        if (!segOutPath.startsWith(segPrefix)) {
          throw new FlowStoreError("INVALID_ARGUMENT", "单段输出路径越界");
        }

        const canReuseDiskCache =
          (!effectiveForcedBypass || runCompletedSegments[String(i)] === segOutPath) &&
          fs.existsSync(segOutPath) &&
          fs.statSync(segOutPath).size > 0;

        if (canReuseDiskCache) {
          cachedCount += 1;
          runCompletedSegments[String(i)] = segOutPath;
          completedSegmentPaths.push(segOutPath);
          updateNodeProgress(
            Math.round(((i + 1) / totalSegs) * 92),
            `${segPrefixLabel} 命中本地缓存，跳过`,
            {
              completedSegments: { ...runCompletedSegments },
              ...(effectiveForcedBypass ? { forcedSegmentRun: true } : {}),
            }
          );
          continue;
        }
      }

      if (typeof this.store.assertRemoteBudget === "function") {
        this.store.assertRemoteBudget({ gpuName: health.gpuName || "" });
      }

      updateNodeProgress(
        Math.round((i / totalSegs) * 92),
        `${segPrefixLabel} 正在切分驱动片段...`
      );

      fs.mkdirSync(precompDir, { recursive: true });
      const segInKey = sha256Json({
        drivingPath: mtMeta.drivingPath,
        drivingSize: mtMeta.drivingSize,
        drivingMtime: mtMeta.drivingMtime,
        startSec: sliceStartSec,
        durationSec: sliceDurationSec,
        targetRes: mtMeta.targetRes,
        precompress: mtMeta.precompress,
      }).slice(0, 14);
      const segDrivingPath = path.resolve(precompDir, `mt_seg_${segTag}_${segInKey}.mp4`);
      if (!fs.existsSync(segDrivingPath) || fs.statSync(segDrivingPath).size === 0) {
        await this.videoSlicer({
          inputPath: mtMeta.drivingPath,
          outputPath: segDrivingPath,
          startSec: sliceStartSec,
          durationSec: sliceDurationSec,
          targetResolution: mtMeta.precompress ? mtMeta.targetRes : "original",
          maxFps: 24,
          crf: 22,
          includeAudio: false,
          signal,
        });
      }

      const segFiles = {
        ...baseFiles,
        drivingVideo: segDrivingPath,
        ...(useStartRefContinue && startRefPath ? { startRefImage: startRefPath } : {}),
      };
      const targetOutFrames = useStartRefContinue
        ? Math.max(1, Math.min(240, Math.round(seg.durationSec * 16)))
        : Math.max(1, Math.min(241, Math.round(sliceDurationSec * 16)));
      const segParams =
        useStartRefContinue && startRefPath
          ? { ...params, hasStartRefImage: true, targetOutFrames }
          : { ...params, targetOutFrames };

      if (mtMeta.maskPath && mtMeta.effectiveMode === "mix") {
        const segMaskKey = sha256Json({
          maskPath: mtMeta.maskPath,
          maskSize: mtMeta.maskInfo?.size || 0,
          maskMtime: mtMeta.maskInfo?.mtimeMs || 0,
          startSec: sliceStartSec,
          durationSec: sliceDurationSec,
          targetRes: mtMeta.targetRes,
          precompress: mtMeta.precompress,
        }).slice(0, 14);
        const segMaskPath = path.resolve(precompDir, `mt_segmask_${segTag}_${segMaskKey}.mp4`);
        if (!fs.existsSync(segMaskPath) || fs.statSync(segMaskPath).size === 0) {
          await this.videoSlicer({
            inputPath: mtMeta.maskPath,
            outputPath: segMaskPath,
            startSec: sliceStartSec,
            durationSec: sliceDurationSec,
            targetResolution: mtMeta.precompress ? mtMeta.targetRes : "original",
            maxFps: 24,
            crf: 18,
            includeAudio: false,
            signal,
          });
        }
        segFiles.maskVideo = segMaskPath;
      }

      if (isNonLoopback) {
        let segUploadBytes = 0;
        for (const fp of Object.values(segFiles).filter(Boolean)) {
          segUploadBytes += fs.statSync(fp).size;
        }
        if (segUploadBytes > CLOUDFLARE_MAX_UPLOAD_BYTES) {
          const sizeMb = (segUploadBytes / (1024 * 1024)).toFixed(1);
          throw new FlowStoreError(
            "REMOTE_PAYLOAD_TOO_LARGE",
            `${segPrefixLabel} 上传体积 (${sizeMb} MiB) 超过非本机 Tunnel 上限 (95 MiB)，请减小单段时长或开启预压缩后重试。`
          );
        }
      }

      const segIdempotencyKey = effectiveForcedBypass
        ? `${fingerprint}:seg${i}:force:${run.id}`
        : `${fingerprint}:seg${i}:${segHash}`;

      let remoteJobId = "";
      let lastKnownRuntimeSec = 0;
      let segUsageRecorded = false;
      const recordSegUsageSafe = (runtimeSecVal, allowZero = false) => {
        if (segUsageRecorded) return;
        const cleanSec = Number.isFinite(Number(runtimeSecVal))
          ? Math.max(0, Number(runtimeSecVal))
          : 0;
        if (!allowZero && cleanSec <= 0) return;
        segUsageRecorded = true;
        if (typeof this.store.recordRemoteUsage === "function") {
          try {
            this.store.recordRemoteUsage({
              gpuName: health.gpuName || "",
              runtimeSec: cleanSec,
            });
          } catch {
            // ignore ledger persistence error
          }
        }
      };

      const tmpSegOut = `${segOutPath}.part_${crypto.randomBytes(3).toString("hex")}`;
      try {
        const submitRes = await client.submitJob({
          taskType: "motion_transfer",
          idempotencyKey: segIdempotencyKey,
          params: segParams,
          files: segFiles,
          signal,
        });
        remoteJobId = submitRes?.jobId || "";
        if (!remoteJobId) {
          throw new FlowStoreError(
            "REMOTE_WORKER_ERROR",
            `${segPrefixLabel} Remote GPU Worker 未返回有效的 jobId`
          );
        }
        lastRemoteJobId = remoteJobId;
        activeEntry.activeRemoteJob = { client, jobId: remoteJobId };

        if (signal.aborted) {
          const cancelRes = await client.cancelJob(remoteJobId).catch(() => null);
          recordSegUsageSafe(cancelRes?.runtimeSec ?? lastKnownRuntimeSec, false);
          throw new FlowStoreError("CANCELLED", "工作流已取消");
        }

        const jobStatus = await client.pollJobUntilDone(remoteJobId, {
          signal,
          onProgress: (prog) => {
            if (signal.aborted) return;
            const rt = Number(prog?.runtimeSec);
            if (Number.isFinite(rt) && rt > lastKnownRuntimeSec) {
              lastKnownRuntimeSec = rt;
            }
            const segPct = Number.isFinite(Number(prog?.progress))
              ? Math.max(0, Math.min(100, Number(prog.progress)))
              : 0;
            const overallPct = Math.round(((i + segPct / 100) / totalSegs) * 92);
            const msg =
              typeof prog?.message === "string" && prog.message.trim()
                ? `${segPrefixLabel} ${prog.message.trim()}`
                : `${segPrefixLabel} 渲染中 (${Math.round(segPct)}%)`;
            updateNodeProgress(overallPct, msg);
          },
        });

        const finalSegRuntimeSec = Number.isFinite(Number(jobStatus?.runtimeSec))
          ? Math.max(lastKnownRuntimeSec, Number(jobStatus.runtimeSec))
          : lastKnownRuntimeSec;

        await client.downloadArtifact(remoteJobId, tmpSegOut, {
          kind: "primary",
          expectedSha256: jobStatus?.outputMeta?.sha256 || "",
          signal,
        });
        if (!fs.existsSync(tmpSegOut) || fs.statSync(tmpSegOut).size === 0) {
          throw new FlowStoreError("REMOTE_WORKER_ERROR", `${segPrefixLabel} 下载产物为空`);
        }
        const needStartRefFallbackTrim =
          useStartRefContinue && jobStatus?.outputMeta?.startRefApplied !== true;
        const effectiveHeadTrimSec = needStartRefFallbackTrim
          ? 0.0625
          : !useStartRefContinue && overlapLeadSec >= 0.0625
            ? overlapLeadSec
            : 0;
        // When Worker falls back (startRefApplied !== true), write to a separate fallback filename
        // so downgraded T4 artifacts never pollute the pixel_lock disk cache for subsequent L4/A100 runs.
        const finalSegOutPath = needStartRefFallbackTrim
          ? path.resolve(segDir, `seg_${segTag}_${segHash}_fallback.mp4`)
          : segOutPath;
        if (!finalSegOutPath.startsWith(segPrefix)) {
          throw new FlowStoreError("INVALID_ARGUMENT", "单段回退输出路径越界");
        }
        if (effectiveHeadTrimSec >= 0.0625 && typeof this.videoHeadTrimmer === "function") {
          const tmpTrimOut = path.resolve(
            segDir,
            `.trim_${crypto.randomBytes(3).toString("hex")}_${path.basename(finalSegOutPath)}`
          );
          try {
            await this.videoHeadTrimmer({
              inputPath: tmpSegOut,
              outputPath: tmpTrimOut,
              trimStartSec: effectiveHeadTrimSec,
              targetDurationSec: seg.durationSec,
              signal,
            });
            fs.renameSync(tmpTrimOut, finalSegOutPath);
          } finally {
            try {
              if (fs.existsSync(tmpSegOut)) fs.unlinkSync(tmpSegOut);
              if (fs.existsSync(tmpTrimOut)) fs.unlinkSync(tmpTrimOut);
            } catch {
              // ignore
            }
          }
        } else {
          fs.renameSync(tmpSegOut, finalSegOutPath);
        }

        recordSegUsageSafe(finalSegRuntimeSec, true);
        if (useStartRefContinue && !needStartRefFallbackTrim) {
          startRefContinuedCount += 1;
        }
        runCompletedSegments[String(i)] = finalSegOutPath;
        completedSegmentPaths.push(finalSegOutPath);
        updateNodeProgress(
          Math.round(((i + 1) / totalSegs) * 92),
          `${segPrefixLabel} 已完成并缓存`,
          {
            completedSegments: { ...runCompletedSegments },
            ...(effectiveForcedBypass ? { forcedSegmentRun: true } : {}),
          }
        );
      } catch (err) {
        try {
          if (fs.existsSync(tmpSegOut)) fs.unlinkSync(tmpSegOut);
        } catch {
          // ignore
        }
        let errRuntimeSec = Math.max(
          lastKnownRuntimeSec,
          Number.isFinite(Number(err?.runtimeSec)) ? Number(err.runtimeSec) : 0
        );
        if (errRuntimeSec <= 0 && remoteJobId && !signal.aborted) {
          const remoteInfo = await client.getJob(remoteJobId).catch(() => null);
          if (remoteInfo && Number.isFinite(Number(remoteInfo.runtimeSec))) {
            errRuntimeSec = Math.max(errRuntimeSec, Number(remoteInfo.runtimeSec));
          }
        }
        recordSegUsageSafe(errRuntimeSec, false);

        if (!signal.aborted && WORKER_PAUSE_ERROR_CODES.has(err?.code)) {
          const pauseRes = buildWaitingWorkerResult(
            err.code,
            `${segPrefixLabel} Remote GPU Worker 离线或超时（已完成 ${i}/${totalSegs} 段已本地缓存），重新启动 Worker 后将自动从本段续跑。`
          );
          pauseRes.outputs.completedSegments = { ...runCompletedSegments };
          pauseRes.outputs.completedSegmentCount = i;
          pauseRes.outputs.totalSegmentCount = totalSegs;
          if (effectiveForcedBypass) {
            pauseRes.outputs.forcedSegmentRun = true;
          }
          return pauseRes;
        }
        throw err;
      } finally {
        if (remoteJobId && activeEntry.activeRemoteJob?.jobId === remoteJobId) {
          activeEntry.activeRemoteJob = null;
        }
      }
    }

    const destFilename = `${safeRunId}_${safeNodeId}_${fpPrefix}.mp4`;
    const destPath = path.resolve(remoteDir, destFilename);
    if (!destPath.startsWith(remotePrefix)) {
      throw new FlowStoreError("INVALID_ARGUMENT", "远程拼接产物输出路径越界");
    }

    updateNodeProgress(94, `正在无缝拼接 ${totalSegs} 个分段...`);
    await this.videoConcatenator({
      videoPaths: completedSegmentPaths,
      outputPath: destPath,
      transition: "none",
      muteOriginalAudio: true,
      signal,
    });

    let audioMuxed = false;
    if (mtMeta.preserveAudio && typeof this.audioMuxer === "function") {
      updateNodeProgress(97, "正在无损回贴原视频音轨...");
      try {
        const muxRes = await this.audioMuxer({
          videoPath: destPath,
          audioSourcePath: mtMeta.drivingPath,
          outputPath: destPath,
          signal,
        });
        audioMuxed = Boolean(muxRes?.audioMuxed);
      } catch (muxErr) {
        if (muxErr instanceof FlowStoreError && muxErr.code === "CANCELLED") {
          throw muxErr;
        }
        // Non-fatal if source has no playable audio track
      }
    }

    updateNodeProgress(100, `分段动作复刻已完成（共 ${totalSegs} 段，缓存命中 ${cachedCount} 段）`);
    return {
      kind: "completed",
      jobId: lastRemoteJobId || `segmented_${fpPrefix}`,
      outputs: {
        video: destPath,
        jobId: lastRemoteJobId || `segmented_${fpPrefix}`,
        segmentCount: totalSegs,
        cachedSegmentCount: cachedCount,
        startRefContinuedCount,
        audioMuxed,
        segments: segments.map((s) => ({
          index: s.index,
          startSec: s.startSec,
          endSec: s.endSec,
          durationSec: s.durationSec,
          isSceneCutStart: s.isSceneCutStart,
          isLowMotionCut: Boolean(s.isLowMotionCut),
        })),
      },
    };
  }

  _resolveUpstreamDependency(
    nodeId,
    workflow,
    graph,
    executionSet,
    resolvedOutputs,
    resolvedFingerprints,
    cacheCandidatesByNode,
    currentRunNodeStates,
    visiting = new Set()
  ) {
    if (resolvedOutputs.has(nodeId)) {
      return;
    }
    if (visiting.has(nodeId)) {
      throw new FlowStoreError("INVALID_ARGUMENT", `工作流存在环路，涉及节点: ${nodeId}`);
    }
    visiting.add(nodeId);

    const node = graph.nodeMap.get(nodeId);
    if (!node) {
      throw new FlowStoreError("INVALID_ARGUMENT", `引用了不存在的节点: ${nodeId}`);
    }

    const incoming = collectIncomingEdgesForNode(workflow.edges, nodeId);
    for (const edge of incoming) {
      this._resolveUpstreamDependency(
        edge.source,
        workflow,
        graph,
        executionSet,
        resolvedOutputs,
        resolvedFingerprints,
        cacheCandidatesByNode,
        currentRunNodeStates,
        visiting
      );
    }

    visiting.delete(nodeId);

    const fingerprint = this._computeNodeFingerprint(
      node,
      workflow,
      resolvedOutputs,
      resolvedFingerprints
    );

    const cached = this._findMatchingCache(
      node,
      fingerprint,
      cacheCandidatesByNode,
      currentRunNodeStates
    );

    if (cached) {
      resolvedOutputs.set(nodeId, cached.outputs || {});
      resolvedFingerprints.set(nodeId, fingerprint);
      return;
    }

    if (LOCAL_SYNC_NODE_TYPES.has(node.type)) {
      const outputs = this._evaluateLocalSyncNode(node, workflow, resolvedOutputs);
      resolvedOutputs.set(nodeId, outputs);
      resolvedFingerprints.set(nodeId, fingerprint);
      return;
    }

    throw new FlowStoreError(
      "INVALID_ARGUMENT",
      `上游节点 ${nodeId} (${node.type}) 缺少有效的完成缓存，请先运行上游节点`
    );
  }

  startRun({
    workflowId,
    granularity = "full",
    startNodeId = null,
    force = false,
    reuseRunId = null,
    projectId = "",
  } = {}) {
    if (this._shuttingDown) {
      throw new FlowStoreError("UNAVAILABLE", "工作流引擎正在关闭");
    }

    const wfId = String(workflowId || "").trim();
    if (!wfId) {
      throw new FlowStoreError("INVALID_ARGUMENT", "workflowId 不能为空");
    }

    const workflow = this.workflowStore.getWorkflow(wfId);
    if (!workflow) {
      throw new FlowStoreError("NOT_FOUND", `工作流不存在: ${wfId}`);
    }

    const graph = validateWorkflowGraph(workflow);

    if (!["full", "from_node", "node"].includes(granularity)) {
      throw new FlowStoreError("INVALID_ARGUMENT", `无效的执行粒度: ${granularity}`);
    }

    let cleanStartNodeId = null;
    if (granularity === "node" || granularity === "from_node") {
      cleanStartNodeId = String(startNodeId || "").trim();
      if (!cleanStartNodeId || !graph.nodeMap.has(cleanStartNodeId)) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          `执行粒度 ${granularity} 需要有效的 startNodeId`
        );
      }
    }

    // Validate reuseRunId eagerly if specified
    const cacheCandidatesByNode = this._buildCacheCandidates(
      workflow.id,
      reuseRunId ? String(reuseRunId).trim() : null
    );

    const effectiveProjectId =
      String(projectId || "").trim() || this.store.getAccount().activeProjectId || "";

    const run = this.workflowStore.createRun({
      workflowId: workflow.id,
      workflowName: workflow.name,
      projectId: effectiveProjectId,
      granularity,
      startNodeId: cleanStartNodeId,
      force: Boolean(force),
      status: "queued",
      waitingNodeId: null,
      nodeStates: {},
    });

    this._launchExecution({
      run,
      workflow,
      graph,
      cacheCandidatesByNode,
      isResume: false,
    });

    return { run: this.workflowStore.getRun(run.id) || run };
  }

  resumeRun({ runId, nodeId, selectedIndices, selectedPaths, force } = {}) {
    if (this._shuttingDown) {
      throw new FlowStoreError("UNAVAILABLE", "工作流引擎正在关闭");
    }

    const cleanRunId = String(runId || "").trim();
    if (!cleanRunId) {
      throw new FlowStoreError("INVALID_ARGUMENT", "runId 不能为空");
    }
    if (this.activeRuns.has(cleanRunId)) {
      throw new FlowStoreError("CONFLICT", `工作流运行 ${cleanRunId} 正在执行中，请勿重复恢复`);
    }

    const run = this.workflowStore.getRun(cleanRunId);
    if (!run) {
      throw new FlowStoreError("NOT_FOUND", `Workflow run not found: ${cleanRunId}`);
    }
    if (!["waiting_input", "waiting_worker", "failed", "cancelled"].includes(run.status)) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `运行状态为 ${run.status}，仅支持恢复 waiting_input / waiting_worker / failed / cancelled 的运行`
      );
    }

    const workflow = this.workflowStore.getWorkflow(run.workflowId);
    if (!workflow) {
      throw new FlowStoreError("NOT_FOUND", `关联工作流不存在: ${run.workflowId}`);
    }
    const graph = validateWorkflowGraph(workflow);

    let nextNodeStates = structuredClone(run.nodeStates || {});

    if (run.status === "waiting_input") {
      const targetNodeId = String(run.waitingNodeId || "").trim();
      if (!targetNodeId) {
        throw new FlowStoreError("INVALID_ARGUMENT", "当前等待运行的 waitingNodeId 缺失");
      }
      if (nodeId !== undefined && String(nodeId).trim() && String(nodeId).trim() !== targetNodeId) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          `nodeId (${nodeId}) 与当前等待节点 (${targetNodeId}) 不匹配`
        );
      }

      const pickerState = nextNodeStates[targetNodeId];
      const candidates = Array.isArray(pickerState?.outputs?.candidates)
        ? pickerState.outputs.candidates
        : [];
      if (candidates.length === 0) {
        throw new FlowStoreError("INVALID_ARGUMENT", "选图节点缺少候选图片列表");
      }

      const hasIndices = selectedIndices !== undefined;
      const hasPaths = selectedPaths !== undefined;
      if (!hasIndices && !hasPaths) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          "恢复等待选图的节点时必须提供 selectedIndices 或 selectedPaths"
        );
      }

      let resolvedIndices = [];
      let resolvedPaths = [];

      if (hasIndices) {
        if (!Array.isArray(selectedIndices) || selectedIndices.length === 0) {
          throw new FlowStoreError("INVALID_ARGUMENT", "selectedIndices 必须为非空数组");
        }
        const seen = new Set();
        for (const rawIdx of selectedIndices) {
          if (!Number.isInteger(rawIdx) || rawIdx < 0 || rawIdx >= candidates.length) {
            throw new FlowStoreError(
              "INVALID_ARGUMENT",
              `selectedIndices 包含越界或无效索引: ${rawIdx}`
            );
          }
          if (!seen.has(rawIdx)) {
            seen.add(rawIdx);
            resolvedIndices.push(rawIdx);
            resolvedPaths.push(candidates[rawIdx]);
          }
        }
      }

      if (hasPaths) {
        if (!Array.isArray(selectedPaths) || selectedPaths.length === 0) {
          throw new FlowStoreError("INVALID_ARGUMENT", "selectedPaths 必须为非空数组");
        }
        const pathIndices = [];
        const cleanPaths = [];
        const seenPath = new Set();
        for (const rawP of selectedPaths) {
          const p = typeof rawP === "string" ? rawP.trim() : "";
          const idx = candidates.indexOf(p);
          if (!p || idx === -1) {
            throw new FlowStoreError(
              "INVALID_ARGUMENT",
              `selectedPaths 包含不在候选列表中的路径: ${rawP}`
            );
          }
          if (!seenPath.has(p)) {
            seenPath.add(p);
            pathIndices.push(idx);
            cleanPaths.push(p);
          }
        }
        if (hasIndices) {
          const sameLen = cleanPaths.length === resolvedPaths.length;
          const sameSet = sameLen && cleanPaths.every((p, i) => resolvedPaths[i] === p);
          if (!sameSet) {
            throw new FlowStoreError(
              "INVALID_ARGUMENT",
              "同时传入的 selectedIndices 与 selectedPaths 不一致"
            );
          }
        } else {
          resolvedIndices = pathIndices;
          resolvedPaths = cleanPaths;
        }
      }

      const candidatesFingerprint = sha256Json(candidates);
      const confirmedSelection = {
        selectedIndices: resolvedIndices,
        selectedPaths: resolvedPaths,
        candidatesFingerprint,
      };
      const now = new Date().toISOString();
      nextNodeStates[targetNodeId] = {
        ...pickerState,
        status: "completed",
        cached: false,
        confirmedSelection,
        outputs: {
          candidates,
          selected: resolvedPaths[0] ?? null,
          selectedList: resolvedPaths,
        },
        error: undefined,
        errorCode: undefined,
        finishedAt: now,
      };
    } else if (run.status === "waiting_worker") {
      const targetNodeId = String(run.waitingNodeId || "").trim();
      if (targetNodeId && nextNodeStates[targetNodeId]) {
        nextNodeStates[targetNodeId] = {
          ...nextNodeStates[targetNodeId],
          status: "pending",
          progressMessage: undefined,
          error: undefined,
          errorCode: undefined,
        };
      }
    }

    const updatedRun = this.workflowStore.updateRun(cleanRunId, {
      status: "running",
      waitingNodeId: null,
      error: "",
      errorCode: null,
      force: Boolean(force),
      nodeStates: nextNodeStates,
    });

    const cacheCandidatesByNode = this._buildCacheCandidates(workflow.id, null);
    this._launchExecution({
      run: updatedRun,
      workflow,
      graph,
      cacheCandidatesByNode,
      isResume: true,
    });

    return { run: this.workflowStore.getRun(cleanRunId) || updatedRun };
  }

  _launchExecution({ run, workflow, graph, cacheCandidatesByNode, isResume }) {
    const abortController = new AbortController();
    const activeEntry = {
      abortController,
      activeJobId: null,
      activeRemoteJob: null,
      usedRemoteWorker: false,
      lastRemoteClient: null,
      promise: null,
    };

    const promise = this._executeRun({
      runId: run.id,
      workflow,
      graph,
      cacheCandidatesByNode,
      isResume,
      signal: abortController.signal,
      activeEntry,
    })
      .catch(() => {})
      .finally(() => {
        if (this.activeRuns.get(run.id) === activeEntry) {
          this.activeRuns.delete(run.id);
        }
        this._notifyWaiters(run.id);
      });

    activeEntry.promise = promise;
    this.activeRuns.set(run.id, activeEntry);
    return promise;
  }

  async _executeRun({
    runId,
    workflow,
    graph,
    cacheCandidatesByNode,
    isResume,
    signal,
    activeEntry,
  }) {
    let run = this.workflowStore.getRun(runId);
    if (!run) return;

    run = this.workflowStore.updateRun(runId, {
      status: "running",
      waitingNodeId: null,
      error: "",
      errorCode: null,
    });

    const executionOrder =
      run.granularity === "node"
        ? [run.startNodeId]
        : run.granularity === "from_node"
          ? collectReachableNodes(run.startNodeId, graph.outgoingByNode, graph.topoOrder)
          : [...graph.topoOrder];

    const executionSet = new Set(executionOrder);
    const resolvedOutputs = new Map();
    const resolvedFingerprints = new Map();
    const nodeStates = structuredClone(run.nodeStates || {});

    try {
      // 1. Pre-populate confirmed/completed states from current run for picker fingerprint consistency
      //    and resolve any required upstream dependencies outside executionSet
      for (const nodeId of executionOrder) {
        const incoming = collectIncomingEdgesForNode(workflow.edges, nodeId);
        for (const edge of incoming) {
          if (!executionSet.has(edge.source)) {
            this._resolveUpstreamDependency(
              edge.source,
              workflow,
              graph,
              executionSet,
              resolvedOutputs,
              resolvedFingerprints,
              cacheCandidatesByNode,
              nodeStates
            );
          }
        }
      }

      // 1b. Preflight Google Flow workflow credit budget guard
      {
        const simOutputs = new Map(resolvedOutputs);
        const simFingerprints = new Map(resolvedFingerprints);
        const simUncached = new Set();
        let totalEstimatedCredits = 0;

        for (const nodeId of executionOrder) {
          const node = graph.nodeMap.get(nodeId);
          const existingState = nodeStates[nodeId];
          const isStartNodeBypass =
            !isResume &&
            (run.granularity === "node" || run.granularity === "from_node") &&
            nodeId === run.startNodeId;
          const shouldBypassCache =
            Boolean(run.force) ||
            isStartNodeBypass ||
            (isResume && existingState && existingState.status !== "completed");

          const incoming = collectIncomingEdgesForNode(workflow.edges, nodeId);
          const hasUncachedUpstream = incoming.some((e) => simUncached.has(e.source));

          if (!hasUncachedUpstream) {
            const fp = this._computeNodeFingerprint(node, workflow, simOutputs, simFingerprints);
            if (!shouldBypassCache) {
              const cached = this._findMatchingCache(
                node,
                fp,
                cacheCandidatesByNode,
                nodeStates
              );
              if (cached) {
                simOutputs.set(nodeId, cached.outputs || {});
                simFingerprints.set(nodeId, fp);
                continue;
              }
            }
            if (LOCAL_SYNC_NODE_TYPES.has(node.type)) {
              try {
                const syncOut = this._evaluateLocalSyncNode(node, workflow, simOutputs);
                simOutputs.set(nodeId, syncOut);
                simFingerprints.set(nodeId, fp);
                continue;
              } catch {
                // fall through and let normal execution handle validation failure
              }
            }
          }

          simUncached.add(nodeId);
          if (node.type === "image_gen" || node.type === "video_gen") {
            const nCfg = node.data?.config || {};
            totalEstimatedCredits += estimateJobCredits({
              mode: node.type === "image_gen" ? "image" : "video",
              model: nCfg.model,
              count: nCfg.count,
              resolution: nCfg.resolution,
              duration: nCfg.duration,
            });
          }
        }

        const settings = this.store.getState()?.settings || {};
        const maxPerRun = settings.maxCreditsPerRun;
        if (
          maxPerRun !== null &&
          maxPerRun !== undefined &&
          Number.isFinite(Number(maxPerRun)) &&
          totalEstimatedCredits > Number(maxPerRun)
        ) {
          throw new FlowStoreError(
            "CREDIT_CAP_EXCEEDED",
            `工作流预计消耗 ${totalEstimatedCredits} 积分，已超过单次运行上限 (${maxPerRun} 积分)`
          );
        }
      }

      // 2. Execute nodes in topological order
      for (const nodeId of executionOrder) {
        if (signal.aborted) {
          throw new FlowStoreError("CANCELLED", "工作流已取消");
        }

        const node = graph.nodeMap.get(nodeId);
        const existingState = nodeStates[nodeId];
        const existingConfirmed = existingState?.confirmedSelection || null;
        const fingerprint = this._computeNodeFingerprint(
          node,
          workflow,
          resolvedOutputs,
          resolvedFingerprints
        );

        const isStartNodeBypass =
          !isResume &&
          (run.granularity === "node" || run.granularity === "from_node") &&
          nodeId === run.startNodeId;

        const isForcedBypass = Boolean(run.force) || isStartNodeBypass;

        const shouldBypassCache =
          isForcedBypass ||
          (isResume && existingState && existingState.status !== "completed");

        if (!shouldBypassCache) {
          const cached = this._findMatchingCache(
            node,
            fingerprint,
            cacheCandidatesByNode,
            nodeStates
          );
          if (cached) {
            const now = new Date().toISOString();
            const isAlreadyCompletedInRun =
              isResume &&
              existingState &&
              existingState.status === "completed" &&
              existingState.fingerprint === fingerprint;

            nodeStates[nodeId] = {
              ...cached,
              status: "completed",
              cached: isAlreadyCompletedInRun ? Boolean(existingState.cached) : true,
              fingerprint,
              finishedAt: cached.finishedAt || now,
            };
            resolvedOutputs.set(nodeId, nodeStates[nodeId].outputs || {});
            resolvedFingerprints.set(nodeId, fingerprint);
            run = this.workflowStore.updateRun(runId, { nodeStates });
            continue;
          }
        }

        const startedAt = new Date().toISOString();
        nodeStates[nodeId] = {
          ...(existingState || {}),
          status: "running",
          cached: false,
          fingerprint,
          progress: undefined,
          progressMessage: undefined,
          outputs: existingState?.outputs || {},
          error: undefined,
          errorCode: undefined,
          startedAt,
        };
        run = this.workflowStore.updateRun(runId, { nodeStates });

        let execResult;
        try {
          execResult = await this._resolveNodeInputsAndExecute(
            node,
            workflow,
            graph,
            resolvedOutputs,
            run,
            signal,
            activeEntry,
            {
              fingerprint,
              isForcedBypass,
              nodeStates,
              executionOrder,
            }
          );
        } catch (err) {
          const isCancelled = signal.aborted || err?.code === "CANCELLED";
          const code = isCancelled ? "CANCELLED" : err?.code || "WORKFLOW_NODE_FAILED";
          const msg = this._sanitizeRunError(err?.message || "节点执行失败");
          const finishedAt = new Date().toISOString();
          nodeStates[nodeId] = {
            ...nodeStates[nodeId],
            status: isCancelled ? "cancelled" : "failed",
            cached: false,
            fingerprint,
            error: msg,
            errorCode: code,
            finishedAt,
          };
          run = this.workflowStore.updateRun(runId, {
            status: isCancelled ? "cancelled" : "failed",
            waitingNodeId: null,
            error: msg,
            errorCode: code,
            nodeStates,
          });
          return;
        }

        const finishedAt = new Date().toISOString();
        if (execResult.kind === "waiting_input") {
          nodeStates[nodeId] = {
            ...nodeStates[nodeId],
            status: "waiting_input",
            cached: false,
            fingerprint,
            outputs: execResult.outputs,
            finishedAt,
          };
          run = this.workflowStore.updateRun(runId, {
            status: "waiting_input",
            waitingNodeId: nodeId,
            error: "",
            errorCode: null,
            nodeStates,
          });
          return;
        }

        if (execResult.kind === "waiting_worker") {
          nodeStates[nodeId] = {
            ...nodeStates[nodeId],
            status: "waiting_worker",
            cached: false,
            fingerprint,
            progressMessage: execResult.outputs?.reason || "等待连接 Remote GPU Worker",
            outputs: execResult.outputs,
            finishedAt,
          };
          run = this.workflowStore.updateRun(runId, {
            status: "waiting_worker",
            waitingNodeId: nodeId,
            error: "",
            errorCode: null,
            nodeStates,
          });
          return;
        }

        const nextConfirmed = execResult.confirmedSelection || existingConfirmed || undefined;
        nodeStates[nodeId] = {
          ...nodeStates[nodeId],
          status: "completed",
          cached: false,
          fingerprint,
          ...(nextConfirmed ? { confirmedSelection: nextConfirmed } : {}),
          ...(execResult.jobId ? { jobId: execResult.jobId } : {}),
          ...(REMOTE_NODE_TYPES.has(node.type) ? { progress: 100 } : {}),
          outputs: execResult.outputs || {},
          error: undefined,
          errorCode: undefined,
          finishedAt,
        };
        resolvedOutputs.set(nodeId, nodeStates[nodeId].outputs);
        resolvedFingerprints.set(nodeId, fingerprint);
        run = this.workflowStore.updateRun(runId, { nodeStates });
      }

      run = this.workflowStore.updateRun(runId, {
        status: "completed",
        waitingNodeId: null,
        error: "",
        errorCode: null,
        nodeStates,
      });
    } catch (err) {
      const isCancelled = signal.aborted || err?.code === "CANCELLED";
      const code = isCancelled ? "CANCELLED" : err?.code || "WORKFLOW_FAILED";
      const msg = this._sanitizeRunError(err?.message || "工作流执行失败");
      const latest = this.workflowStore.getRun(runId);
      if (latest && latest.status !== "waiting_input" && latest.status !== "waiting_worker") {
        this.workflowStore.updateRun(runId, {
          status: isCancelled ? "cancelled" : "failed",
          waitingNodeId: null,
          error: msg,
          errorCode: code,
          nodeStates,
        });
      }
    } finally {
      if (activeEntry.usedRemoteWorker) {
        const latestAtEnd = this.workflowStore.getRun(runId);
        const canAutoRelease =
          latestAtEnd?.status === "completed" || latestAtEnd?.status === "cancelled";
        const releaseAfter = Boolean(this.store.getState()?.settings?.remoteWorkerReleaseAfterRun);
        if (releaseAfter && canAutoRelease) {
          const releaseClient =
            activeEntry.lastRemoteClient || this._createRemoteWorkerClient().client;
          await Promise.resolve(releaseClient.shutdown()).catch(() => {});
          if (typeof this.store.markRemoteShutdown === "function") {
            try {
              this.store.markRemoteShutdown();
            } catch {
              // ignore shutdown marker error
            }
          }
        }
      }
    }
  }

  cancelRun(runId, reason = "工作流已取消") {
    const cleanRunId = String(runId || "").trim();
    const run = this.workflowStore.getRun(cleanRunId);
    if (!run) {
      throw new FlowStoreError("NOT_FOUND", `Workflow run not found: ${runId}`);
    }

    if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
      return {
        cancelled: false,
        alreadyTerminal: true,
        run,
      };
    }

    const activeEntry = this.activeRuns.get(cleanRunId);
    if (activeEntry) {
      if (!activeEntry.abortController.signal.aborted) {
        activeEntry.abortController.abort();
      }
      if (activeEntry.activeJobId) {
        try {
          this.jobRunner.cancel(activeEntry.activeJobId, reason);
        } catch {
          // ignore if job already terminal
        }
      }
      if (activeEntry.activeRemoteJob?.client && activeEntry.activeRemoteJob?.jobId) {
        try {
          Promise.resolve(
            activeEntry.activeRemoteJob.client.cancelJob(activeEntry.activeRemoteJob.jobId)
          ).catch(() => {});
        } catch {
          // ignore
        }
      }
    }

    const now = new Date().toISOString();
    const nextNodeStates = structuredClone(run.nodeStates || {});
    for (const ns of Object.values(nextNodeStates)) {
      if (
        ns &&
        (ns.status === "running" || ns.status === "waiting_input" || ns.status === "waiting_worker")
      ) {
        ns.status = "cancelled";
        ns.error = String(reason || "工作流已取消");
        ns.errorCode = "CANCELLED";
        ns.finishedAt = now;
      }
    }

    const updated = this.workflowStore.updateRun(cleanRunId, {
      status: "cancelled",
      waitingNodeId: null,
      error: String(reason || "工作流已取消"),
      errorCode: "CANCELLED",
      nodeStates: nextNodeStates,
    });

    this._notifyWaiters(cleanRunId);
    return {
      cancelled: true,
      alreadyTerminal: false,
      run: updated,
    };
  }

  async shutdown() {
    this._shuttingDown = true;
    const entries = [...this.activeRuns.entries()];

    for (const [runId, entry] of entries) {
      if (!entry.abortController.signal.aborted) {
        entry.abortController.abort();
      }
      if (entry.activeJobId) {
        try {
          this.jobRunner.cancel(entry.activeJobId, "服务关闭，工作流已取消");
        } catch {
          // ignore
        }
      }
      if (entry.activeRemoteJob?.client && entry.activeRemoteJob?.jobId) {
        try {
          Promise.resolve(
            entry.activeRemoteJob.client.cancelJob(entry.activeRemoteJob.jobId)
          ).catch(() => {});
        } catch {
          // ignore
        }
      }

      const current = this.workflowStore.getRun(runId);
      if (current && (current.status === "running" || current.status === "queued")) {
        const now = new Date().toISOString();
        const nextNodeStates = structuredClone(current.nodeStates || {});
        for (const ns of Object.values(nextNodeStates)) {
          if (ns && ns.status === "running") {
            ns.status = "cancelled";
            ns.error = "服务关闭，工作流已取消";
            ns.errorCode = "CANCELLED";
            ns.finishedAt = now;
          }
        }
        this.workflowStore.updateRun(runId, {
          status: "cancelled",
          waitingNodeId: null,
          error: "服务关闭，工作流已取消",
          errorCode: "CANCELLED",
          nodeStates: nextNodeStates,
        });
      }
      this._notifyWaiters(runId);
    }

    await Promise.allSettled(entries.map(([, entry]) => entry.promise));
  }
}
