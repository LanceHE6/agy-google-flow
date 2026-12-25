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
  extractTemplateVariables,
  getNodePortSpec,
  projectSanitizedWorkflowForExport,
  validateWorkflowGraph,
} from "./workflow-schemas.mjs";
import { autoLayoutWorkflowNodes, placeUnpositionedNodes } from "./workflow-layout.mjs";
import { getPresetById, isPresetId, listPresets } from "./workflow-presets.mjs";

const MAX_RUNS_HISTORY = 50;
const MAX_IMPORT_JSON_BYTES = 512 * 1024;
const MAX_IMPORT_NODES = 100;
const MAX_IMPORT_EDGES = 200;
const INTERRUPTED_RUN_ERROR = "进程重启导致工作流中断";
const SUPPORTED_REMOTE_VIDEO_EXTS = new Set([".mp4", ".webm", ".mov", ".m4v", ".mkv"]);
const NODE_ID_PREFIX = Object.freeze({
  prompt: "prompt",
  template: "tpl",
  motion_script: "motion",
  media: "media",
  image_gen: "img",
  video_gen: "vid",
  picker: "pick",
  frame_extract: "frame",
  video_concat: "concat",
  output: "out",
  bgm_gen: "bgm",
  video_upscale: "upscale",
  video_input: "vin",
  motion_transfer: "motionx",
  sfx_gen: "sfx",
  tts_lipsync: "lip",
  video_matting: "matte",
});

function generateUniqueNodeId(type, usedIds) {
  const prefix = NODE_ID_PREFIX[type] || "node";
  let idx = 1;
  while (usedIds.has(`${prefix}_${idx}`)) {
    idx += 1;
  }
  return `${prefix}_${idx}`;
}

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

    const unpositionedIds = new Set();
    if (Array.isArray(input.nodes)) {
      for (const rawNode of input.nodes) {
        if (rawNode && typeof rawNode === "object" && rawNode.position === undefined) {
          const nid = String(rawNode.id || "").trim();
          if (nid) unpositionedIds.add(nid);
        }
      }
    }

    let parsedInput;
    try {
      parsedInput = WorkflowSaveInputSchema.parse(candidatePayload);
    } catch (err) {
      throw new FlowStoreError("INVALID_ARGUMENT", formatZodError(err));
    }

    validateWorkflowGraph(parsedInput);

    if (input.autoLayout === true) {
      parsedInput.nodes = autoLayoutWorkflowNodes(parsedInput.nodes, parsedInput.edges);
    } else if (input.autoLayout !== false && unpositionedIds.size > 0) {
      parsedInput.nodes =
        unpositionedIds.size === parsedInput.nodes.length
          ? autoLayoutWorkflowNodes(parsedInput.nodes, parsedInput.edges)
          : placeUnpositionedNodes(parsedInput.nodes, parsedInput.edges, unpositionedIds);
    }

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

  patchWorkflow(input = {}) {
    if (!input || typeof input !== "object") {
      throw new FlowStoreError("INVALID_ARGUMENT", "Patch 参数必须是对象");
    }

    const cleanId = String(input.id || "").trim();
    if (!cleanId) {
      throw new FlowStoreError("INVALID_ARGUMENT", "工作流 id 不能为空");
    }

    const source = this.getWorkflow(cleanId);
    if (!source) {
      throw new FlowStoreError("NOT_FOUND", `工作流不存在: ${cleanId}`);
    }

    let autoDuplicatedFrom = null;
    if (isPresetId(cleanId)) {
      if (!input.autoDuplicate) {
        throw new FlowStoreError(
          "ACCESS_DENIED",
          `内置预设工作流 ${cleanId} 为只读，可传 autoDuplicate: true 自动复制为新工作流并应用 Patch，或先使用 flow_save_workflow({ duplicateFromId }) 复制`
        );
      }
      autoDuplicatedFrom = cleanId;
    }

    const origNodeIds = new Set(source.nodes.map((n) => n.id));
    const origEdgeIds = new Set(source.edges.map((e) => e.id));

    const removeNodeIdsRaw = Array.isArray(input.removeNodeIds) ? input.removeNodeIds : [];
    const removeNodeSet = new Set();
    for (const rawNid of removeNodeIdsRaw) {
      const nid = String(rawNid ?? "").trim();
      if (!nid) {
        throw new FlowStoreError("INVALID_ARGUMENT", "removeNodeIds 不能包含空节点 id");
      }
      if (!origNodeIds.has(nid)) {
        throw new FlowStoreError("NOT_FOUND", `待删除节点不存在: ${nid}`);
      }
      removeNodeSet.add(nid);
    }

    const updateNodesRaw = Array.isArray(input.updateNodes) ? input.updateNodes : [];
    const updateMap = new Map();
    for (const item of updateNodesRaw) {
      if (!item || typeof item !== "object") {
        throw new FlowStoreError("INVALID_ARGUMENT", "updateNodes 中的每一项必须是对象");
      }
      const nid = String(item.id || "").trim();
      if (!nid) {
        throw new FlowStoreError("INVALID_ARGUMENT", "updateNodes 项缺少节点 id");
      }
      if (updateMap.has(nid)) {
        throw new FlowStoreError("INVALID_ARGUMENT", `updateNodes 包含重复节点 id: ${nid}`);
      }
      if (removeNodeSet.has(nid)) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          `节点 ${nid} 不能同时出现在 removeNodeIds 和 updateNodes 中`
        );
      }
      if (!origNodeIds.has(nid)) {
        throw new FlowStoreError("NOT_FOUND", `待更新节点不存在: ${nid}`);
      }
      if (item.configPatch !== undefined && item.configReplace !== undefined) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          `节点 ${nid} 不能同时提供 configPatch 和 configReplace`
        );
      }
      if (
        item.configPatch !== undefined &&
        (typeof item.configPatch !== "object" || item.configPatch === null || Array.isArray(item.configPatch))
      ) {
        throw new FlowStoreError("INVALID_ARGUMENT", `节点 ${nid} 的 configPatch 必须是对象`);
      }
      if (
        item.configReplace !== undefined &&
        (typeof item.configReplace !== "object" || item.configReplace === null || Array.isArray(item.configReplace))
      ) {
        throw new FlowStoreError("INVALID_ARGUMENT", `节点 ${nid} 的 configReplace 必须是对象`);
      }
      updateMap.set(nid, item);
    }

    const removeEdgeIdsRaw = Array.isArray(input.removeEdgeIds) ? input.removeEdgeIds : [];
    const removeEdgeSet = new Set();
    for (const rawEid of removeEdgeIdsRaw) {
      const eid = String(rawEid ?? "").trim();
      if (!eid) {
        throw new FlowStoreError("INVALID_ARGUMENT", "removeEdgeIds 不能包含空连线 id");
      }
      if (!origEdgeIds.has(eid)) {
        throw new FlowStoreError("NOT_FOUND", `待删除连线不存在: ${eid}`);
      }
      removeEdgeSet.add(eid);
    }

    const addNodesRaw = Array.isArray(input.addNodes) ? input.addNodes : [];
    const addEdgesRaw = Array.isArray(input.addEdges) ? input.addEdges : [];

    // Early no-op detection: avoid disk rewrite & revision churn when nothing changes
    const nameChanged =
      input.name !== undefined &&
      String(input.name).trim() !== "" &&
      String(input.name).trim() !== source.name;
    const descChanged =
      input.description !== undefined &&
      String(input.description || "") !== (source.description || "");
    const hasGraphMutations =
      removeNodeSet.size > 0 ||
      updateMap.size > 0 ||
      removeEdgeSet.size > 0 ||
      addNodesRaw.length > 0 ||
      addEdgesRaw.length > 0 ||
      input.autoLayout === true;
    if (!autoDuplicatedFrom && !nameChanged && !descChanged && !hasGraphMutations) {
      return {
        workflow: structuredClone(source),
        summary: {
          autoDuplicatedFrom: null,
          addedNodeIds: [],
          updatedNodeIds: [],
          removedNodeIds: [],
          addedEdgeIds: [],
          removedEdgeIds: [],
          autoLayoutApplied: false,
          noOp: true,
        },
      };
    }

    // 1. Remove & update existing nodes
    const updatedNodeIds = [];
    const dynamicValidHandlesByNode = new Map();
    let nextNodes = [];
    for (const node of source.nodes) {
      if (removeNodeSet.has(node.id)) continue;
      const upd = updateMap.get(node.id);
      if (!upd) {
        nextNodes.push(structuredClone(node));
        continue;
      }
      const nextNode = structuredClone(node);
      if (upd.label !== undefined) {
        nextNode.data = {
          ...(nextNode.data || {}),
          label: String(upd.label),
        };
      }
      if (upd.position !== undefined) {
        nextNode.position = upd.position;
      }
      if (upd.configReplace !== undefined) {
        nextNode.data = {
          ...(nextNode.data || {}),
          config: structuredClone(upd.configReplace),
        };
      } else if (upd.configPatch !== undefined) {
        const mergedCfg = {
          ...(nextNode.data?.config || {}),
          ...structuredClone(upd.configPatch),
        };
        // Align with frontend TemplateNode: rewriting template without explicit variables refreshes variable ports cleanly
        if (
          nextNode.type === "template" &&
          upd.configPatch.template !== undefined &&
          upd.configPatch.variables === undefined
        ) {
          mergedCfg.variables = extractTemplateVariables(String(mergedCfg.template || ""));
        }
        nextNode.data = {
          ...(nextNode.data || {}),
          config: mergedCfg,
        };
      }
      if (nextNode.type === "template" || nextNode.type === "video_concat") {
        const validHandles = new Set(getNodePortSpec(nextNode).inputs.map((p) => p.id));
        dynamicValidHandlesByNode.set(nextNode.id, validHandles);
      }
      nextNodes.push(nextNode);
      updatedNodeIds.push(node.id);
    }

    // 2. Add new nodes
    const usedNodeIds = new Set(nextNodes.map((n) => n.id));
    const addedNodeIds = [];
    const unpositionedNewIds = new Set();
    for (const rawAdd of addNodesRaw) {
      if (!rawAdd || typeof rawAdd !== "object") {
        throw new FlowStoreError("INVALID_ARGUMENT", "addNodes 中的每一项必须是对象");
      }
      const nodeType = String(rawAdd.type || "").trim();
      if (!nodeType) {
        throw new FlowStoreError("INVALID_ARGUMENT", "addNodes 项缺少有效的 type");
      }
      const rawId = rawAdd.id !== undefined ? String(rawAdd.id || "").trim() : "";
      const nid = rawId || generateUniqueNodeId(nodeType, usedNodeIds);
      if (usedNodeIds.has(nid)) {
        throw new FlowStoreError("INVALID_ARGUMENT", `新增节点 id 冲突: ${nid}`);
      }
      usedNodeIds.add(nid);

      const rawData =
        rawAdd.data && typeof rawAdd.data === "object" && !Array.isArray(rawAdd.data)
          ? rawAdd.data
          : {};
      const label =
        rawAdd.label !== undefined
          ? String(rawAdd.label)
          : rawData.label !== undefined
            ? String(rawData.label)
            : undefined;
      const cfg =
        rawAdd.config !== undefined
          ? rawAdd.config
          : rawData.config !== undefined
            ? rawData.config
            : {};
      if (typeof cfg !== "object" || cfg === null || Array.isArray(cfg)) {
        throw new FlowStoreError("INVALID_ARGUMENT", `新增节点 ${nid} 的 config 必须是对象`);
      }

      const hasExplicitPosition = rawAdd.position !== undefined;
      if (!hasExplicitPosition) {
        unpositionedNewIds.add(nid);
      }
      nextNodes.push({
        id: nid,
        type: nodeType,
        ...(hasExplicitPosition ? { position: rawAdd.position } : {}),
        data: {
          ...(label !== undefined ? { label } : {}),
          config: structuredClone(cfg),
        },
      });
      addedNodeIds.push(nid);
    }

    // Pre-collect target handles marked replaceExisting=true so we only purge pre-existing edges
    // BEFORE appending new edges in this batch (prevents same-batch multi-input edges from eating each other).
    const replaceTargets = new Set();
    for (const rawEdge of addEdgesRaw) {
      if (rawEdge && typeof rawEdge === "object" && rawEdge.replaceExisting === true) {
        const dst = String(rawEdge.target || "").trim();
        const dstHandle = String(rawEdge.targetHandle || "").trim();
        if (dst && dstHandle) {
          replaceTargets.add(`${dst}::${dstHandle}`);
        }
      }
    }

    // 3. Filter pre-existing edges (explicit removal + cascade from removed nodes + removed dynamic ports + replaceExisting)
    const removedEdgeIds = [];
    const nextEdges = [];
    for (const edge of source.edges) {
      const validHandles = dynamicValidHandlesByNode.get(edge.target);
      const staleDynamicPort = validHandles ? !validHandles.has(edge.targetHandle) : false;
      const replaced = replaceTargets.has(`${edge.target}::${edge.targetHandle}`);
      if (
        removeEdgeSet.has(edge.id) ||
        removeNodeSet.has(edge.source) ||
        removeNodeSet.has(edge.target) ||
        staleDynamicPort ||
        replaced
      ) {
        removedEdgeIds.push(edge.id);
        continue;
      }
      nextEdges.push(structuredClone(edge));
    }

    // 4. Add edges
    const usedEdgeIds = new Set(nextEdges.map((e) => e.id));
    const addedEdgeIds = [];
    for (const rawEdge of addEdgesRaw) {
      if (!rawEdge || typeof rawEdge !== "object") {
        throw new FlowStoreError("INVALID_ARGUMENT", "addEdges 中的每一项必须是对象");
      }
      const src = String(rawEdge.source || "").trim();
      const srcHandle = String(rawEdge.sourceHandle || "").trim();
      const dst = String(rawEdge.target || "").trim();
      const dstHandle = String(rawEdge.targetHandle || "").trim();
      let eid = rawEdge.id !== undefined ? String(rawEdge.id || "").trim() : "";
      if (!eid) {
        eid = `e_${src}_${srcHandle}_${dst}_${dstHandle}_${crypto.randomBytes(2).toString("hex")}`;
        while (usedEdgeIds.has(eid)) {
          eid = `e_${src}_${dst}_${crypto.randomBytes(3).toString("hex")}`;
        }
      }
      if (usedEdgeIds.has(eid)) {
        throw new FlowStoreError("INVALID_ARGUMENT", `新增连线 id 冲突: ${eid}`);
      }
      usedEdgeIds.add(eid);
      nextEdges.push({
        id: eid,
        source: src,
        sourceHandle: srcHandle,
        target: dst,
        targetHandle: dstHandle,
      });
      addedEdgeIds.push(eid);
    }

    const nextName =
      input.name !== undefined && String(input.name).trim()
        ? String(input.name).trim()
        : autoDuplicatedFrom
          ? `${source.name} (副本)`.slice(0, 120)
          : source.name;
    const nextDescription =
      input.description !== undefined ? String(input.description || "") : source.description || "";

    let parsedInput;
    try {
      parsedInput = WorkflowSaveInputSchema.parse({
        id: autoDuplicatedFrom ? undefined : cleanId,
        name: nextName,
        description: nextDescription,
        nodes: nextNodes,
        edges: nextEdges,
      });
    } catch (err) {
      throw new FlowStoreError("INVALID_ARGUMENT", formatZodError(err));
    }

    validateWorkflowGraph(parsedInput);

    let autoLayoutApplied = false;
    if (input.autoLayout === true) {
      parsedInput.nodes = autoLayoutWorkflowNodes(parsedInput.nodes, parsedInput.edges);
      autoLayoutApplied = true;
    } else if (unpositionedNewIds.size > 0) {
      parsedInput.nodes = placeUnpositionedNodes(
        parsedInput.nodes,
        parsedInput.edges,
        unpositionedNewIds
      );
    }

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
    return {
      workflow: structuredClone(record),
      summary: {
        autoDuplicatedFrom,
        addedNodeIds,
        updatedNodeIds,
        removedNodeIds: [...removeNodeSet],
        addedEdgeIds,
        removedEdgeIds,
        autoLayoutApplied,
      },
    };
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
      if (Buffer.byteLength(jsonInput, "utf8") > MAX_IMPORT_JSON_BYTES) {
        throw new FlowStoreError(
          "INVALID_ARGUMENT",
          `导入的工作流 JSON 超过大小上限（${Math.round(MAX_IMPORT_JSON_BYTES / 1024)} KiB）`
        );
      }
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

    if (envelope.workflow.nodes.length > MAX_IMPORT_NODES) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `导入工作流节点数（${envelope.workflow.nodes.length}）超过上限（${MAX_IMPORT_NODES}）`
      );
    }
    if (envelope.workflow.edges.length > MAX_IMPORT_EDGES) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `导入工作流连线数（${envelope.workflow.edges.length}）超过上限（${MAX_IMPORT_EDGES}）`
      );
    }

    validateWorkflowGraph(envelope.workflow);

    // Defensively sanitize imported media/video/audio paths & secrets so untrusted shared JSON
    // cannot point local file nodes at arbitrary host files.
    const now = new Date().toISOString();
    const sanitized = projectSanitizedWorkflowForExport(
      {
        id: "wf_import_sanitize",
        name: envelope.workflow.name,
        description: envelope.workflow.description || "",
        isPreset: false,
        nodes: envelope.workflow.nodes,
        edges: envelope.workflow.edges,
        createdAt: now,
        updatedAt: now,
      },
      now
    );

    return this.saveWorkflow({
      name: sanitized.workflow.name,
      description: sanitized.workflow.description || "",
      nodes: sanitized.workflow.nodes,
      edges: sanitized.workflow.edges,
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
