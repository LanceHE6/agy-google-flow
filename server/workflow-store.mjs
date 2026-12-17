import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ZodError } from "zod";
import {
  FlowStoreError,
  SUPPORTED_AUDIO_INPUT_EXTS,
  SUPPORTED_MEDIA_INPUT_EXTS,
} from "./store.mjs";
import {
  WorkflowDefinitionSchema,
  WorkflowExportSchema,
  WorkflowRunSchema,
  WorkflowSaveInputSchema,
  projectSanitizedWorkflowForExport,
  validateWorkflowGraph,
} from "./workflow-schemas.mjs";
import { getPresetById, isPresetId, listPresets } from "./workflow-presets.mjs";

const MAX_RUNS_HISTORY = 50;
const INTERRUPTED_RUN_ERROR = "进程重启导致工作流中断";
const SUPPORTED_REMOTE_VIDEO_EXTS = new Set([".mp4", ".webm", ".mov", ".m4v", ".mkv"]);

function formatZodError(err) {
  if (err instanceof ZodError) {
    const first = err.issues?.[0];
    if (first) {
      const loc = first.path?.length ? `${first.path.join(".")}: ` : "";
      return `${loc}${first.message}`;
    }
  }
  return err?.message || String(err);
}

function normalizePathForCompare(p) {
  const s = String(p || "");
  return process.platform === "win32" ? s.toLowerCase() : s;
}

function isInsideRealDir(realTarget, dirPath) {
  try {
    if (!fs.existsSync(dirPath)) return false;
    const realDir = fs.realpathSync(dirPath);
    const prefix = realDir.endsWith(path.sep) ? realDir : realDir + path.sep;
    return normalizePathForCompare(realTarget).startsWith(normalizePathForCompare(prefix));
  } catch {
    return false;
  }
}

function collectOutputPathsFromNodeOutputs(outputs) {
  const paths = [];
  if (!outputs || typeof outputs !== "object") return paths;
  const walk = (val) => {
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed) paths.push(trimmed);
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) walk(item);
    }
  };
  for (const [key, val] of Object.entries(outputs)) {
    if (key === "jobId" || key === "creditsCost" || key === "mediaType") continue;
    walk(val);
  }
  return paths;
}

export class FlowWorkflowStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.workflowsFile = path.join(this.dataDir, "workflows.json");
    this.runsFile = path.join(this.dataDir, "workflow-runs.json");
    this.uploadsDir = path.join(this.dataDir, "uploads");
    this.workflowFramesDir = path.join(this.dataDir, "workflow-frames");
    this.workflowVideosDir = path.join(this.dataDir, "workflow-videos");
    this.workflowRemoteDir = path.join(this.dataDir, "workflow-remote");
    this.workflowPrecompressedDir = path.join(this.workflowRemoteDir, "precompressed");
    this._workflowsRevision = 0;
    this._runsRevision = 0;
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.uploadsDir, { recursive: true });
    fs.mkdirSync(this.workflowFramesDir, { recursive: true });
    fs.mkdirSync(this.workflowVideosDir, { recursive: true });
    fs.mkdirSync(this.workflowRemoteDir, { recursive: true });
    fs.mkdirSync(this.workflowPrecompressedDir, { recursive: true });
    this._ensureFiles();
    this._recoverInterruptedRuns();
  }

  _ensureFiles() {
    if (!fs.existsSync(this.workflowsFile)) {
      this._writeJsonAtomic(this.workflowsFile, { workflows: [] });
    }
    if (!fs.existsSync(this.runsFile)) {
      this._writeJsonAtomic(this.runsFile, { runs: [] });
    }
  }

  _writeJsonAtomic(filePath, data) {
    const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
      fs.renameSync(tmp, filePath);
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  }

  _readWorkflowsData() {
    try {
      const raw = fs.readFileSync(this.workflowsFile, "utf8");
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.workflows) ? parsed.workflows : [];
      const workflows = [];
      for (const item of list) {
        const res = WorkflowDefinitionSchema.safeParse({ ...item, isPreset: false });
        if (res.success) {
          workflows.push(res.data);
        }
      }
      return { workflows };
    } catch {
      const fallback = { workflows: [] };
      this._writeJsonAtomic(this.workflowsFile, fallback);
      return fallback;
    }
  }

  _writeWorkflowsData(data) {
    this._writeJsonAtomic(this.workflowsFile, {
      workflows: Array.isArray(data?.workflows) ? data.workflows : [],
    });
    this._workflowsRevision += 1;
  }

  _readRunsData() {
    try {
      const raw = fs.readFileSync(this.runsFile, "utf8");
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.runs) ? parsed.runs : [];
      const runs = [];
      for (const item of list) {
        const res = WorkflowRunSchema.safeParse(item);
        if (res.success) {
          runs.push(res.data);
        }
      }
      return { runs };
    } catch {
      const fallback = { runs: [] };
      this._writeJsonAtomic(this.runsFile, fallback);
      return fallback;
    }
  }

  _writeRunsData(data) {
    this._writeJsonAtomic(this.runsFile, {
      runs: Array.isArray(data?.runs) ? data.runs : [],
    });
    this._runsRevision += 1;
  }

  getRevisions() {
    return {
      workflowsRevision: this._workflowsRevision,
      runsRevision: this._runsRevision,
    };
  }

  _recoverInterruptedRuns() {
    const data = this._readRunsData();
    let changed = false;
    const now = new Date().toISOString();
    for (const run of data.runs) {
      if (run.status === "running" || run.status === "queued") {
        run.status = "failed";
        run.error = INTERRUPTED_RUN_ERROR;
        run.errorCode = run.errorCode || "INTERRUPTED";
        run.waitingNodeId = null;
        run.updatedAt = now;
        if (run.nodeStates && typeof run.nodeStates === "object") {
          for (const ns of Object.values(run.nodeStates)) {
            if (ns && (ns.status === "running" || ns.status === "pending")) {
              if (ns.status === "running") {
                ns.status = "failed";
                ns.error = INTERRUPTED_RUN_ERROR;
                ns.errorCode = "INTERRUPTED";
                ns.finishedAt = now;
              }
            }
          }
        }
        changed = true;
      }
    }
    if (changed) {
      this._writeRunsData(data);
    }
  }

  listWorkflows() {
    const { workflows } = this._readWorkflowsData();
    return {
      presets: listPresets(),
      workflows: workflows.map((w) => structuredClone(w)),
    };
  }

  getWorkflow(id) {
    const cleanId = String(id || "").trim();
    if (!cleanId) return null;
    const preset = getPresetById(cleanId);
    if (preset) return preset;
    const { workflows } = this._readWorkflowsData();
    const found = workflows.find((w) => w.id === cleanId);
    return found ? structuredClone(found) : null;
  }

  saveWorkflow(input = {}) {
    if (!input || typeof input !== "object") {
      throw new FlowStoreError("INVALID_ARGUMENT", "工作流数据必须是对象");
    }

    const rawId = input.id !== undefined ? String(input.id || "").trim() : "";
    if (rawId && isPresetId(rawId)) {
      throw new FlowStoreError(
        "ACCESS_DENIED",
        `内置预设工作流 ${rawId} 为只读，请复制后再编辑保存`
      );
    }

    let sourceForDuplicate = null;
    const duplicateFromId =
      input.duplicateFromId !== undefined ? String(input.duplicateFromId || "").trim() : "";
    if (duplicateFromId) {
      sourceForDuplicate = this.getWorkflow(duplicateFromId);
      if (!sourceForDuplicate) {
        throw new FlowStoreError("NOT_FOUND", `待复制的工作流不存在: ${duplicateFromId}`);
      }
    }

    const candidatePayload = {
      id: rawId || undefined,
      name:
        input.name !== undefined && String(input.name).trim()
          ? String(input.name).trim()
          : sourceForDuplicate
            ? `${sourceForDuplicate.name} (副本)`.slice(0, 120)
            : "",
      description:
        input.description !== undefined
          ? String(input.description || "")
          : sourceForDuplicate
            ? sourceForDuplicate.description || ""
            : "",
      nodes: input.nodes !== undefined ? input.nodes : sourceForDuplicate?.nodes || [],
      edges: input.edges !== undefined ? input.edges : sourceForDuplicate?.edges || [],
      duplicateFromId: duplicateFromId || undefined,
    };

    let parsedInput;
    try {
      parsedInput = WorkflowSaveInputSchema.parse(candidatePayload);
    } catch (err) {
      throw new FlowStoreError("INVALID_ARGUMENT", formatZodError(err));
    }

    validateWorkflowGraph(parsedInput);

    const data = this._readWorkflowsData();
    const now = new Date().toISOString();
    const existingIdx = parsedInput.id
      ? data.workflows.findIndex((w) => w.id === parsedInput.id)
      : -1;

    const workflowId =
      parsedInput.id || `wf_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const createdAt = existingIdx >= 0 ? data.workflows[existingIdx].createdAt : now;

    const record = WorkflowDefinitionSchema.parse({
      id: workflowId,
      name: parsedInput.name,
      description: parsedInput.description || "",
      isPreset: false,
      nodes: parsedInput.nodes,
      edges: parsedInput.edges,
      createdAt,
      updatedAt: now,
    });

    if (existingIdx >= 0) {
      data.workflows[existingIdx] = record;
    } else {
      data.workflows.unshift(record);
    }

    this._writeWorkflowsData(data);
    return structuredClone(record);
  }

  deleteWorkflow(id) {
    const cleanId = String(id || "").trim();
    if (!cleanId) {
      throw new FlowStoreError("INVALID_ARGUMENT", "工作流 id 不能为空");
    }
    if (isPresetId(cleanId)) {
      throw new FlowStoreError("INVALID_ARGUMENT", `内置预设工作流 ${cleanId} 不可删除`);
    }
    const data = this._readWorkflowsData();
    const before = data.workflows.length;
    data.workflows = data.workflows.filter((w) => w.id !== cleanId);
    if (data.workflows.length === before) {
      throw new FlowStoreError("NOT_FOUND", `工作流不存在: ${cleanId}`);
    }
    this._writeWorkflowsData(data);
    return { ok: true, deleted: true, id: cleanId };
  }

  exportWorkflow(id) {
    const wf = this.getWorkflow(id);
    if (!wf) {
      throw new FlowStoreError("NOT_FOUND", `工作流不存在: ${id}`);
    }
    return projectSanitizedWorkflowForExport(wf);
  }

  importWorkflow(jsonInput) {
    let parsedJson = jsonInput;
    if (typeof jsonInput === "string") {
      try {
        parsedJson = JSON.parse(jsonInput);
      } catch (err) {
        throw new FlowStoreError("INVALID_ARGUMENT", `工作流 JSON 解析失败: ${err.message}`);
      }
    }
    if (!parsedJson || typeof parsedJson !== "object") {
      throw new FlowStoreError("INVALID_ARGUMENT", "导入的工作流内容无效");
    }

    let envelope;
    try {
      envelope = WorkflowExportSchema.parse(parsedJson);
    } catch (err) {
      throw new FlowStoreError("INVALID_ARGUMENT", formatZodError(err));
    }

    validateWorkflowGraph(envelope.workflow);

    return this.saveWorkflow({
      name: envelope.workflow.name,
      description: envelope.workflow.description || "",
      nodes: envelope.workflow.nodes,
      edges: envelope.workflow.edges,
    });
  }

  createRun({
    workflowId,
    workflowName = "",
    projectId = "",
    granularity = "full",
    startNodeId = null,
    force = false,
    status = "queued",
    waitingNodeId = null,
    error = "",
    errorCode = null,
    nodeStates = {},
  }) {
    const now = new Date().toISOString();
    const id = `wfrun_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;

    let run;
    try {
      run = WorkflowRunSchema.parse({
        id,
        workflowId,
        workflowName,
        projectId: String(projectId || ""),
        granularity,
        startNodeId: startNodeId ?? null,
        force: Boolean(force),
        status,
        waitingNodeId: waitingNodeId ?? null,
        error: String(error || ""),
        errorCode: errorCode ?? null,
        nodeStates: nodeStates && typeof nodeStates === "object" ? nodeStates : {},
        createdAt: now,
        updatedAt: now,
      });
    } catch (err) {
      throw new FlowStoreError("INVALID_ARGUMENT", formatZodError(err));
    }

    const data = this._readRunsData();
    data.runs.unshift(run);
    if (data.runs.length > MAX_RUNS_HISTORY) {
      const protectedSet = new Set(
        data.runs
          .filter((r) => r.status === "running" || r.status === "queued" || r.status === "waiting_input")
          .map((r) => r.id)
      );
      const nonProtectedBudget = Math.max(0, MAX_RUNS_HISTORY - protectedSet.size);
      const kept = [];
      let nonProtectedCount = 0;
      for (const r of data.runs) {
        if (protectedSet.has(r.id)) {
          kept.push(r);
        } else if (nonProtectedCount < nonProtectedBudget) {
          kept.push(r);
          nonProtectedCount += 1;
        }
      }
      data.runs = kept;
    }
    this._writeRunsData(data);
    return structuredClone(run);
  }

  updateRun(runId, patch = {}) {
    const cleanId = String(runId || "").trim();
    const data = this._readRunsData();
    const idx = data.runs.findIndex((r) => r.id === cleanId);
    if (idx === -1) {
      throw new FlowStoreError("NOT_FOUND", `Workflow run not found: ${runId}`);
    }
    const current = data.runs[idx];
    const nextRaw = {
      ...current,
      ...(patch.workflowName !== undefined ? { workflowName: String(patch.workflowName) } : {}),
      ...(patch.projectId !== undefined ? { projectId: String(patch.projectId || "") } : {}),
      ...(patch.granularity !== undefined ? { granularity: patch.granularity } : {}),
      ...(patch.startNodeId !== undefined ? { startNodeId: patch.startNodeId ?? null } : {}),
      ...(patch.force !== undefined ? { force: Boolean(patch.force) } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.waitingNodeId !== undefined ? { waitingNodeId: patch.waitingNodeId ?? null } : {}),
      ...(patch.error !== undefined ? { error: String(patch.error || "") } : {}),
      ...(patch.errorCode !== undefined ? { errorCode: patch.errorCode ?? null } : {}),
      ...(patch.nodeStates !== undefined ? { nodeStates: patch.nodeStates } : {}),
      updatedAt: new Date().toISOString(),
    };

    let updated;
    try {
      updated = WorkflowRunSchema.parse(nextRaw);
    } catch (err) {
      throw new FlowStoreError("INVALID_ARGUMENT", formatZodError(err));
    }

    data.runs[idx] = updated;
    this._writeRunsData(data);
    return structuredClone(updated);
  }

  getRun(runId) {
    const cleanId = String(runId || "").trim();
    if (!cleanId) return null;
    const { runs } = this._readRunsData();
    const found = runs.find((r) => r.id === cleanId);
    return found ? structuredClone(found) : null;
  }

  listRuns({ workflowId, limit } = {}) {
    const { runs } = this._readRunsData();
    const cleanWfId = workflowId ? String(workflowId).trim() : "";
    const filtered = cleanWfId ? runs.filter((r) => r.workflowId === cleanWfId) : runs;
    const rawLimit = Number(limit);
    const maxCount =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(MAX_RUNS_HISTORY, Math.round(rawLimit))
        : MAX_RUNS_HISTORY;
    return filtered.slice(0, maxCount).map((r) => structuredClone(r));
  }

  isRecordedWorkflowMedia(absPath) {
    if (typeof absPath !== "string" || !absPath.trim() || absPath.includes("\0")) {
      return false;
    }
    const target = path.resolve(absPath.trim());

    let lstat;
    try {
      lstat = fs.lstatSync(target);
    } catch {
      return false;
    }
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      return false;
    }

    let realTarget;
    try {
      realTarget = fs.realpathSync(target);
    } catch {
      return false;
    }

    const ext = path.extname(realTarget).toLowerCase();

    // (b) Supported image file strictly inside uploads/
    if (isInsideRealDir(realTarget, this.uploadsDir) && SUPPORTED_MEDIA_INPUT_EXTS.has(ext)) {
      return true;
    }

    // (c) Extracted PNG frame strictly inside workflow-frames/
    if (isInsideRealDir(realTarget, this.workflowFramesDir) && ext === ".png") {
      return true;
    }

    // (d) Concatenated video strictly inside workflow-videos/
    if (
      isInsideRealDir(realTarget, this.workflowVideosDir) &&
      (ext === ".mp4" || ext === ".webm" || ext === ".mov")
    ) {
      return true;
    }

    // (e) Remote worker artifacts and precompressed videos strictly inside workflow-remote/
    if (
      isInsideRealDir(realTarget, this.workflowRemoteDir) &&
      (SUPPORTED_MEDIA_INPUT_EXTS.has(ext) ||
        SUPPORTED_AUDIO_INPUT_EXTS.has(ext) ||
        SUPPORTED_REMOTE_VIDEO_EXTS.has(ext))
    ) {
      return true;
    }

    // (a) Recorded inside workflow-runs.json node outputs (non-escaping if inside dataDir)
    const targetInsideDataDir = isInsideRealDir(target, this.dataDir);
    if (targetInsideDataDir && !isInsideRealDir(realTarget, this.dataDir)) {
      return false;
    }

    const { runs } = this._readRunsData();
    for (const run of runs) {
      if (!run?.nodeStates || typeof run.nodeStates !== "object") continue;
      for (const ns of Object.values(run.nodeStates)) {
        const paths = collectOutputPathsFromNodeOutputs(ns?.outputs);
        for (const p of paths) {
          const recResolved = path.resolve(p);
          if (normalizePathForCompare(recResolved) === normalizePathForCompare(target)) {
            try {
              const recReal = fs.realpathSync(recResolved);
              if (normalizePathForCompare(recReal) === normalizePathForCompare(realTarget)) {
                return true;
              }
            } catch {
              // ignore broken path
            }
          }
        }
      }
    }

    return false;
  }
}
