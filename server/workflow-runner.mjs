import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { FlowStoreError, validateMediaInputPaths } from "./store.mjs";
import { sanitizeErrorMessage } from "./browser.mjs";
import { extractVideoFrame } from "./frame-extractor.mjs";
import { concatVideos } from "./video-concat.mjs";
import {
  compileMotionScript,
  getNodePortSpec,
  normalizeVideoConcatSlots,
  renderTemplate,
  validateWorkflowGraph,
} from "./workflow-schemas.mjs";

const LOCAL_SYNC_NODE_TYPES = new Set(["prompt", "media", "template", "motion_script"]);
const WAIT_STOP_STATUSES = new Set(["completed", "failed", "cancelled", "waiting_input"]);

function sha256Json(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function canonicalizeConfigForFingerprint(nodeType, rawConfig) {
  const cfg = rawConfig && typeof rawConfig === "object" ? { ...rawConfig } : {};
  if (nodeType === "video_gen") {
    // Keep cache fingerprint 100% backward-compatible with pre-musicPrompt runs when empty
    if (!String(cfg.musicPrompt || "").trim()) {
      delete cfg.musicPrompt;
    } else {
      cfg.musicPrompt = String(cfg.musicPrompt).trim();
    }
  } else if (nodeType === "video_concat") {
    // Omit new BGM fields when BGM is unused and original audio is not muted
    const hasBgm = Boolean(String(cfg.bgmPath || "").trim());
    const muteOrig = Boolean(cfg.muteOriginalAudio);
    if (!hasBgm && !muteOrig) {
      delete cfg.bgmPath;
      delete cfg.bgmPlaceholderFilename;
      delete cfg.bgmVolume;
      delete cfg.muteOriginalAudio;
      delete cfg.bgmFadeOut;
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
    case "video_concat":
      pushStr(outputs.video);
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
    this.activeRuns = new Map();
    this.waiters = new Map();
    this._shuttingDown = false;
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

  async waitForRun(runId, timeoutMs = 50000) {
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

    const ms = Number.isFinite(Number(timeoutMs)) ? Math.max(0, Number(timeoutMs)) : 50000;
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
    const incoming = collectIncomingEdgesForNode(workflow.edges, node.id);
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

    const payload = {
      type: node.type,
      config: canonicalizeConfigForFingerprint(node.type, node.data?.config),
      inputs: inputBindings,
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

  _resolveNodeInputsAndExecute(node, workflow, graph, resolvedOutputs, run, signal, activeEntry) {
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
      if (videoPaths.length < 2) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          "视频拼接节点至少需要连接 2 段上游视频"
        );
      }
      const safeRunId =
        String(run.id || "run")
          .replace(/[^a-zA-Z0-9_-]/g, "_")
          .slice(0, 64) || "run";
      const safeNodeId =
        String(node.id || "node")
          .replace(/[^a-zA-Z0-9_-]/g, "_")
          .slice(0, 64) || "node";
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
        bgmPath: cfg.bgmPath || "",
        bgmVolume: cfg.bgmVolume ?? 0.35,
        muteOriginalAudio: Boolean(cfg.muteOriginalAudio),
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
    if (!["waiting_input", "failed", "cancelled"].includes(run.status)) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `运行状态为 ${run.status}，仅支持恢复 waiting_input / failed / cancelled 的运行`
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

        const shouldBypassCache =
          Boolean(run.force) ||
          isStartNodeBypass ||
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
            activeEntry
          );
        } catch (err) {
          const isCancelled = signal.aborted || err?.code === "CANCELLED";
          const code = isCancelled ? "CANCELLED" : err?.code || "WORKFLOW_NODE_FAILED";
          const msg = sanitizeErrorMessage(err?.message || "节点执行失败");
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

        const nextConfirmed = execResult.confirmedSelection || existingConfirmed || undefined;
        nodeStates[nodeId] = {
          ...nodeStates[nodeId],
          status: "completed",
          cached: false,
          fingerprint,
          ...(nextConfirmed ? { confirmedSelection: nextConfirmed } : {}),
          ...(execResult.jobId ? { jobId: execResult.jobId } : {}),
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
      const msg = sanitizeErrorMessage(err?.message || "工作流执行失败");
      const latest = this.workflowStore.getRun(runId);
      if (latest && latest.status !== "waiting_input") {
        this.workflowStore.updateRun(runId, {
          status: isCancelled ? "cancelled" : "failed",
          waitingNodeId: null,
          error: msg,
          errorCode: code,
          nodeStates,
        });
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
    }

    const now = new Date().toISOString();
    const nextNodeStates = structuredClone(run.nodeStates || {});
    for (const ns of Object.values(nextNodeStates)) {
      if (ns && (ns.status === "running" || ns.status === "waiting_input")) {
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
