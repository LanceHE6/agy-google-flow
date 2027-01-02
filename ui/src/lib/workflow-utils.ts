import * as React from "react";
import type { Connection, Edge, Node } from "@xyflow/react";
import type {
  HandlePortType,
  NodePortSpec,
  PortType,
  TemplateNodeConfig,
  VideoConcatNodeConfig,
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeConfig,
  WorkflowNodeData,
  WorkflowNodeType,
  WorkflowRun,
  WorkflowRuntimeContextValue,
} from "./workflow-types";
import type { ModelContextTextBlock } from "./mcp-client";

export const PORT_COLORS: Record<HandlePortType, string> = {
  text: "#3b82f6",
  image: "#10b981",
  images: "#8b5cf6",
  video: "#f59e0b",
  audio: "#ec4899",
  media: "#8b5cf6",
};

export const PORT_CSS_VARS: Record<HandlePortType, string> = {
  text: "var(--port-text)",
  image: "var(--port-image)",
  images: "var(--port-images)",
  video: "var(--port-video)",
  audio: "var(--port-audio)",
  media: "var(--port-media)",
};

const TEMPLATE_TOKEN_RE = /\{\{\s*([^}]+?)\s*\}\}/g;

export function extractTemplateVariables(templateText = ""): string[] {
  const text = String(templateText || "");
  const vars: string[] = [];
  const seen = new Set<string>();
  const re = new RegExp(TEMPLATE_TOKEN_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const name = String(match[1] || "").trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      vars.push(name);
    }
  }
  return vars;
}

export function normalizeTemplateVariables(
  templateText = "",
  explicitVars: string[] = []
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(explicitVars)) {
    for (const item of explicitVars) {
      const name = String(item || "").trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        merged.push(name);
      }
    }
  }
  for (const name of extractTemplateVariables(templateText)) {
    if (!seen.has(name)) {
      seen.add(name);
      merged.push(name);
    }
  }
  return merged;
}

export function syncTemplateVariablesFromText(templateText: string): string[] {
  return extractTemplateVariables(templateText);
}

const STATIC_PORT_SPECS: Record<Exclude<WorkflowNodeType, "template" | "video_concat">, NodePortSpec> = {
  prompt: {
    inputs: [],
    outputs: [{ id: "out", type: "text" }],
  },
  motion_script: {
    inputs: [{ id: "subject", type: "text", accepts: ["text"], multiple: false }],
    outputs: [{ id: "out", type: "text" }],
  },
  media: {
    inputs: [],
    outputs: [
      { id: "image", type: "image" },
      { id: "images", type: "images" },
    ],
  },
  image_gen: {
    inputs: [
      { id: "prompt", type: "text", accepts: ["text"], multiple: false },
      { id: "refs", type: "images", accepts: ["images", "image"], multiple: true },
    ],
    outputs: [
      { id: "images", type: "images" },
      { id: "first", type: "image" },
    ],
  },
  video_gen: {
    inputs: [
      { id: "prompt", type: "text", accepts: ["text"], multiple: false },
      { id: "startFrame", type: "image", accepts: ["image", "images"], multiple: false },
      { id: "endFrame", type: "image", accepts: ["image", "images"], multiple: false },
      { id: "refs", type: "images", accepts: ["images", "image"], multiple: true },
    ],
    outputs: [{ id: "video", type: "video" }],
  },
  picker: {
    inputs: [{ id: "in", type: "images", accepts: ["images", "image"], multiple: false }],
    outputs: [
      { id: "selected", type: "image" },
      { id: "selectedList", type: "images" },
    ],
  },
  frame_extract: {
    inputs: [{ id: "video", type: "video", accepts: ["video"], multiple: false }],
    outputs: [{ id: "frame", type: "image" }],
  },
  output: {
    inputs: [
      { id: "media", type: "media", accepts: ["image", "images", "video", "audio"], multiple: false },
    ],
    outputs: [],
  },
  bgm_gen: {
    inputs: [
      { id: "prompt", type: "text", accepts: ["text"], multiple: false },
      { id: "lyrics", type: "text", accepts: ["text"], multiple: false },
      { id: "refAudio", type: "audio", accepts: ["audio"], multiple: false },
    ],
    outputs: [{ id: "audio", type: "audio" }],
  },
  video_upscale: {
    inputs: [{ id: "video", type: "video", accepts: ["video"], multiple: false }],
    outputs: [{ id: "video", type: "video" }],
  },
  video_input: {
    inputs: [],
    outputs: [{ id: "video", type: "video" }],
  },
  motion_transfer: {
    inputs: [
      { id: "character", type: "image", accepts: ["image", "images"], multiple: false },
      { id: "auxCharacter", type: "image", accepts: ["image", "images"], multiple: true },
      { id: "drivingVideo", type: "video", accepts: ["video"], multiple: false },
      { id: "mask", type: "video", accepts: ["video"], multiple: false },
    ],
    outputs: [{ id: "video", type: "video" }],
  },
  sfx_gen: {
    inputs: [
      { id: "video", type: "video", accepts: ["video"], multiple: false },
      { id: "prompt", type: "text", accepts: ["text"], multiple: false },
    ],
    outputs: [{ id: "audio", type: "audio" }],
  },
  tts_lipsync: {
    inputs: [
      { id: "video", type: "video", accepts: ["video"], multiple: false },
      { id: "script", type: "text", accepts: ["text"], multiple: false },
      { id: "refAudio", type: "audio", accepts: ["audio"], multiple: false },
    ],
    outputs: [{ id: "video", type: "video" }],
  },
  video_matting: {
    inputs: [{ id: "video", type: "video", accepts: ["video"], multiple: false }],
    outputs: [
      { id: "video", type: "video" },
      { id: "mask", type: "video" },
    ],
  },
  minimax_h3_video: {
    inputs: [
      { id: "prompt", type: "text", accepts: ["text"], multiple: false },
      { id: "startFrame", type: "image", accepts: ["image", "images"], multiple: false },
      { id: "endFrame", type: "image", accepts: ["image", "images"], multiple: false },
      { id: "refImages", type: "images", accepts: ["image", "images"], multiple: true },
      { id: "refVideo", type: "video", accepts: ["video"], multiple: false },
      { id: "refAudio", type: "audio", accepts: ["audio"], multiple: false },
    ],
    outputs: [
      { id: "video", type: "video" },
      { id: "audio", type: "audio" },
    ],
  },
  voice_gen: {
    inputs: [
      { id: "script", type: "text", accepts: ["text"], multiple: false },
      { id: "refAudio", type: "audio", accepts: ["audio"], multiple: false },
    ],
    outputs: [
      { id: "audio", type: "audio" },
      { id: "subtitles", type: "text" },
    ],
  },
};

export const MAX_VIDEO_CONCAT_SLOTS = 24;

export function normalizeVideoConcatSlots(slots?: string[]): string[] {
  const cleaned: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(slots)) {
    for (const item of slots) {
      const id = String(item || "").trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        cleaned.push(id);
      }
    }
  }
  let idx = 1;
  while (cleaned.length < 2) {
    const candidate = `clip_${idx}`;
    if (!seen.has(candidate)) {
      seen.add(candidate);
      cleaned.push(candidate);
    }
    idx += 1;
  }
  return cleaned.slice(0, MAX_VIDEO_CONCAT_SLOTS);
}

export function getNodePortSpec(
  node: Pick<WorkflowNode, "type" | "data"> | { type?: string; data?: { config?: unknown } }
): NodePortSpec {
  if (!node || !node.type) return { inputs: [], outputs: [] };
  if (node.type === "template") {
    const cfg = (node.data?.config || {}) as Partial<TemplateNodeConfig>;
    const vars = normalizeTemplateVariables(cfg.template || "", cfg.variables || []);
    return {
      inputs: vars.map((name) => ({
        id: `var:${name}`,
        type: "text",
        accepts: ["text"],
        multiple: false,
      })),
      outputs: [{ id: "out", type: "text" }],
    };
  }
  if (node.type === "video_concat") {
    const cfg = (node.data?.config || {}) as Partial<VideoConcatNodeConfig>;
    const slots = normalizeVideoConcatSlots(cfg.slots);
    return {
      inputs: [
        ...slots.map((slotId) => ({
          id: slotId,
          type: "video" as const,
          accepts: ["video" as const],
          multiple: false,
        })),
        { id: "voice", type: "audio", accepts: ["audio"], multiple: false },
        { id: "bgm", type: "audio", accepts: ["audio"], multiple: false },
        { id: "subtitles", type: "text", accepts: ["text"], multiple: false },
      ],
      outputs: [{ id: "video", type: "video" }],
    };
  }
  return (
    STATIC_PORT_SPECS[node.type as Exclude<WorkflowNodeType, "template" | "video_concat">] || {
      inputs: [],
      outputs: [],
    }
  );
}

export function isPortCompatible(
  sourcePortType: HandlePortType | undefined,
  targetAccepts: PortType[] | undefined
): boolean {
  if (!sourcePortType || sourcePortType === "media" || !Array.isArray(targetAccepts)) {
    return false;
  }
  return targetAccepts.includes(sourcePortType);
}

export function wouldCreateCycle(
  edges: ReadonlyArray<Pick<WorkflowEdge, "source" | "target">>,
  source: string,
  target: string
): boolean {
  if (!source || !target) return false;
  if (source === target) return true;
  // Adding edge source -> target creates a cycle iff target can already reach source
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (!e.source || !e.target) continue;
    const list = adj.get(e.source);
    if (list) list.push(e.target);
    else adj.set(e.source, [e.target]);
  }
  const visited = new Set<string>([target]);
  const queue: string[] = [target];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur === source) return true;
    for (const nxt of adj.get(cur) || []) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        queue.push(nxt);
      }
    }
  }
  return false;
}

export function isValidWorkflowConnection(
  connection: Connection | Edge,
  nodes: ReadonlyArray<WorkflowNode>,
  edges: ReadonlyArray<WorkflowEdge>
): boolean {
  const { source, sourceHandle, target, targetHandle } = connection;
  if (!source || !target || !sourceHandle || !targetHandle) return false;
  if (source === target) return false;

  const srcNode = nodes.find((n) => n.id === source);
  const dstNode = nodes.find((n) => n.id === target);
  if (!srcNode || !dstNode) return false;

  const srcSpec = getNodePortSpec(srcNode);
  const dstSpec = getNodePortSpec(dstNode);

  const srcPort = srcSpec.outputs.find((p) => p.id === sourceHandle);
  const dstPort = dstSpec.inputs.find((p) => p.id === targetHandle);
  if (!srcPort || !dstPort) return false;

  if (!isPortCompatible(srcPort.type, dstPort.accepts)) return false;

  // Check duplicate exact edge
  const duplicate = edges.some(
    (e) =>
      e.source === source &&
      e.sourceHandle === sourceHandle &&
      e.target === target &&
      e.targetHandle === targetHandle
  );
  if (duplicate) return false;

  // Simulate edge replacement for single-value input handles when testing cycles
  const simulatedEdges = dstPort.multiple
    ? edges
    : edges.filter((e) => !(e.target === target && e.targetHandle === targetHandle));

  return !wouldCreateCycle(simulatedEdges, source, target);
}

export function getEdgeSourcePortType(
  edge: Pick<WorkflowEdge, "source" | "sourceHandle">,
  nodes: ReadonlyArray<WorkflowNode>
): PortType {
  const srcNode = nodes.find((n) => n.id === edge.source);
  if (!srcNode) return "text";
  const spec = getNodePortSpec(srcNode);
  const port = spec.outputs.find((p) => p.id === edge.sourceHandle);
  if (!port || port.type === "media") return "text";
  return port.type;
}

export function getDefaultNodeConfig(type: WorkflowNodeType): WorkflowNodeConfig {
  switch (type) {
    case "prompt":
      return { text: "" };
    case "template":
      return { template: "{{subject}}, {{style}}", variables: ["subject", "style"] };
    case "motion_script":
      return {
        subject: "",
        style: "",
        pacing: "normal",
        beats: [
          { startSec: 0, endSec: 3, action: "", camera: "", expression: "" },
          { startSec: 3, endSec: 6, action: "", camera: "", expression: "" },
        ],
      };
    case "media":
      return { mediaPaths: [], mode: "list" };
    case "image_gen":
      return {
        prompt: "",
        model: "Nano Banana 3",
        aspectRatio: "16:9",
        resolution: "2k",
        thinkingLevel: "medium",
        count: 1,
        autoTranslatePrompt: true,
      };
    case "video_gen":
      return {
        prompt: "",
        musicPrompt: "",
        videoMode: "frames",
        model: "Omni 1.2 Flash",
        aspectRatio: "16:9",
        resolution: "720p",
        duration: 8,
        count: 1,
        autoTranslatePrompt: true,
      };
    case "picker":
      return { pauseForSelection: true, selectedIndices: [0] };
    case "frame_extract":
      return { mode: "last", percent: 50 };
    case "video_concat":
      return {
        slots: ["clip_1", "clip_2"],
        transition: "none",
        transitionDuration: 0.5,
        bgmPath: "",
        bgmVolume: 0.35,
        muteOriginalAudio: false,
        bgmFadeOut: 1.0,
        loudnessNormalize: false,
        bgmDucking: false,
        subtitlePath: "",
        subtitleText: "",
      };
    case "output":
      return { label: "" };
    case "bgm_gen":
      return {
        engine: "acestep_15",
        prompt: "",
        durationSec: 15,
        instrumental: true,
        tags: "",
        lyrics: "",
        bpm: null,
        vocalLanguage: "auto",
        seed: null,
      };
    case "video_upscale":
      return {
        scale: 2,
        modelPreset: "general",
        targetFps: "keep",
        interpolator: "rife",
        denoise: 0.3,
      };
    case "video_input":
      return {
        videoPath: "",
        precompress: true,
        targetResolution: "480p",
        maxFps: 24,
      };
    case "motion_transfer":
      return {
        engine: "minimax_h3",
        prompt: "",
        mode: "move",
        resolution: "480p",
        steps: 6,
        stepsMode: "turbo",
        useControlNet: false,
        controlNetStrength: 0.8,
        latentUpscale: false,
        poseStrengthSpatial: 1.0,
        poseStrengthTemporal: 1.0,
        faceStrength: 1.0,
        stylePreset: "general",
        poseSmooth: true,
        retargetPose: false,
        maskExpandPx: 16,
        useRelightLora: false,
        autoSplit: true,
        maxSegmentSec: 5,
        segmentOverlapSec: 0,
        sceneThreshold: 0.35,
        preserveAudio: true,
        precompress: true,
        seed: null,
      };
    case "sfx_gen":
      return {
        prompt: "",
        alignment: "frame_sync",
        durationSec: null,
        seed: null,
      };
    case "tts_lipsync":
      return {
        text: "",
        voicePreset: "default",
        refAudioPath: "",
        speed: 1.0,
        seed: null,
      };
    case "video_matting":
      return {
        mode: "matting",
        backgroundColor: "green",
        refineEdges: true,
      };
    case "minimax_h3_video":
      return {
        mode: "r2v",
        prompt: "",
        resolution: "480p",
        durationSec: 5,
        stepsMode: "turbo_4",
        latentUpscale: false,
        precompress: true,
        seed: null,
      };
    case "voice_gen":
      return {
        mode: "single",
        language: "zh",
        text: "",
        voiceInstruct: "",
        refAudioPath: "",
        refText: "",
        clipDurationSec: 5.17,
        characters: [],
        lines: [],
        speed: 1.0,
        generateSubtitles: true,
        speakerPrefixInSubtitles: true,
        fitToClipSlot: true,
        seed: null,
      };
  }
}

export function getDefaultNodeLabel(type: WorkflowNodeType, lang: "zh-CN" | "en" = "zh-CN"): string {
  const zh: Record<WorkflowNodeType, string> = {
    prompt: "提示词",
    template: "模板拼接",
    motion_script: "动作脚本",
    media: "参考素材",
    image_gen: "图片生成",
    video_gen: "视频生成",
    picker: "选图卡点",
    frame_extract: "视频截帧",
    video_concat: "视频拼接",
    output: "结果预览",
    bgm_gen: "AI 配乐 (Remote)",
    video_upscale: "超分补帧 (Remote)",
    video_input: "本地视频输入",
    motion_transfer: "动作复刻 (Remote)",
    sfx_gen: "视频配音/音效 (Remote)",
    tts_lipsync: "配音口型同步 (Remote)",
    video_matting: "视频抠像 (Remote)",
    minimax_h3_video: "MiniMax-H3 视频 (Remote)",
    voice_gen: "AI 配音",
  };
  const en: Record<WorkflowNodeType, string> = {
    prompt: "Prompt",
    template: "Template",
    motion_script: "Motion Script",
    media: "Media",
    image_gen: "Image Gen",
    video_gen: "Video Gen",
    picker: "Picker",
    frame_extract: "Frame Extract",
    video_concat: "Video Concat",
    output: "Output",
    bgm_gen: "BGM Gen (Remote)",
    video_upscale: "Upscale/60fps (Remote)",
    video_input: "Video Input",
    motion_transfer: "Motion Transfer (Remote)",
    sfx_gen: "Video SFX (Remote)",
    tts_lipsync: "TTS Lip-Sync (Remote)",
    video_matting: "Video Matting (Remote)",
    minimax_h3_video: "MiniMax-H3 Video (Remote)",
    voice_gen: "AI Voice",
  };
  return lang === "en" ? en[type] : zh[type];
}

export function generateUniqueNodeId(
  type: WorkflowNodeType,
  existingNodes: ReadonlyArray<{ id: string }>
): string {
  const prefixMap: Record<WorkflowNodeType, string> = {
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
    minimax_h3_video: "h3vid",
    voice_gen: "voice",
  };
  const prefix = prefixMap[type] || "node";
  const used = new Set(existingNodes.map((n) => n.id));
  let idx = 1;
  while (used.has(`${prefix}_${idx}`)) {
    idx += 1;
  }
  return `${prefix}_${idx}`;
}

export function createWorkflowNode(
  type: WorkflowNodeType,
  position: { x: number; y: number },
  existingNodes: ReadonlyArray<{ id: string }>,
  lang: "zh-CN" | "en" = "zh-CN",
  partialConfig?: Record<string, unknown>
): WorkflowNode {
  const id = generateUniqueNodeId(type, existingNodes);
  const baseConfig = getDefaultNodeConfig(type);
  return {
    id,
    type,
    position: {
      x: Math.round(position.x),
      y: Math.round(position.y),
    },
    data: {
      label: getDefaultNodeLabel(type, lang),
      config: { ...baseConfig, ...(partialConfig || {}) } as WorkflowNodeConfig,
    },
  };
}

export type RfWorkflowNode = Node<WorkflowNodeData, WorkflowNodeType>;

export interface TypedEdgeData extends Record<string, unknown> {
  portType: PortType;
  isRunning?: boolean;
}

export type RfWorkflowEdge = Edge<TypedEdgeData>;

export function toReactFlowNodes(nodes: ReadonlyArray<WorkflowNode>): RfWorkflowNode[] {
  return (nodes || []).map((n) => ({
    id: n.id,
    type: n.type,
    position: { x: Number(n.position?.x ?? 0), y: Number(n.position?.y ?? 0) },
    data: {
      label: n.data?.label,
      config: n.data?.config || getDefaultNodeConfig(n.type),
    },
  }));
}

export function toReactFlowEdges(
  edges: ReadonlyArray<WorkflowEdge>,
  nodes: ReadonlyArray<WorkflowNode>,
  runningNodeIds?: Set<string>
): RfWorkflowEdge[] {
  return (edges || []).map((e) => {
    const portType = getEdgeSourcePortType(e, nodes);
    const isRunning = Boolean(
      runningNodeIds && (runningNodeIds.has(e.source) || runningNodeIds.has(e.target))
    );
    return {
      id: e.id,
      type: "typed",
      source: e.source,
      sourceHandle: e.sourceHandle,
      target: e.target,
      targetHandle: e.targetHandle,
      animated: isRunning,
      data: {
        portType,
        isRunning,
      },
    };
  });
}

export function fromReactFlowNodes(rfNodes: ReadonlyArray<RfWorkflowNode>): WorkflowNode[] {
  return rfNodes.map((n) => ({
    id: n.id,
    type: (n.type || "prompt") as WorkflowNodeType,
    position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
    data: {
      label: n.data?.label,
      config: n.data?.config || getDefaultNodeConfig((n.type || "prompt") as WorkflowNodeType),
    },
  }));
}

export function fromReactFlowEdges(rfEdges: ReadonlyArray<RfWorkflowEdge>): WorkflowEdge[] {
  return rfEdges.map((e) => ({
    id: e.id,
    source: e.source,
    sourceHandle: e.sourceHandle || "out",
    target: e.target,
    targetHandle: e.targetHandle || "in",
  }));
}

export function createEmptyDraftWorkflow(lang: "zh-CN" | "en" = "zh-CN"): WorkflowDefinition {
  const now = new Date().toISOString();
  const promptNode = createWorkflowNode("prompt", { x: 80, y: 140 }, [], lang);
  const imgNode = createWorkflowNode("image_gen", { x: 400, y: 100 }, [promptNode], lang);
  const outNode = createWorkflowNode("output", { x: 760, y: 140 }, [promptNode, imgNode], lang);
  return {
    id: "",
    name: lang === "en" ? "Untitled Workflow" : "新建创意工作流",
    description: "",
    isPreset: false,
    nodes: [promptNode, imgNode, outNode],
    edges: [
      {
        id: "e_init_1",
        source: promptNode.id,
        sourceHandle: "out",
        target: imgNode.id,
        targetHandle: "prompt",
      },
      {
        id: "e_init_2",
        source: imgNode.id,
        sourceHandle: "images",
        target: outNode.id,
        targetHandle: "media",
      },
    ],
    createdAt: now,
    updatedAt: now,
  };
}

export function sanitizeWorkflowFilename(name: string): string {
  const clean = String(name || "workflow")
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "_");
  return `${clean || "workflow"}.flow.json`;
}

const LAYOUT_DEFAULT_NODE_WIDTH = 288;
const LAYOUT_ESTIMATED_HEIGHT: Record<WorkflowNodeType, number> = {
  prompt: 190,
  output: 210,
  template: 245,
  frame_extract: 245,
  bgm_gen: 340,
  sfx_gen: 255,
  video_matting: 265,
  media: 290,
  video_input: 290,
  picker: 300,
  video_upscale: 300,
  tts_lipsync: 310,
  image_gen: 340,
  video_gen: 350,
  video_concat: 340,
  motion_script: 350,
  minimax_h3_video: 360,
  voice_gen: 380,
  motion_transfer: 430,
};

export interface AutoLayoutOptions {
  startX?: number;
  startY?: number;
  colGap?: number;
  rowGap?: number;
  measuredSizes?: Map<string, { width: number; height: number }>;
}

/**
 * Pure, zero-dependency layered DAG auto-layout (WCC splitting + longest-path ranking + normalized barycenter ordering).
 * Mirrors server/workflow-layout.mjs so backend and frontend produce identical layouts.
 */
export function autoLayoutWorkflowNodes(
  nodes: ReadonlyArray<WorkflowNode>,
  edges: ReadonlyArray<WorkflowEdge>,
  options: AutoLayoutOptions = {}
): WorkflowNode[] {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return [];
  }
  const {
    startX = 60,
    startY = 80,
    colGap = 360,
    rowGap = 48,
    measuredSizes,
  } = options;

  const getSize = (node: WorkflowNode | undefined): { width: number; height: number } => {
    const m = node ? measuredSizes?.get(node.id) : undefined;
    const width = m && Number.isFinite(m.width) && m.width > 0 ? m.width : LAYOUT_DEFAULT_NODE_WIDTH;
    const height =
      m && Number.isFinite(m.height) && m.height > 0
        ? m.height
        : node
          ? LAYOUT_ESTIMATED_HEIGHT[node.type] || 260
          : 260;
    return { width, height };
  };

  const nodeMap = new Map<string, WorkflowNode>();
  const orderIndex = new Map<string, number>();
  const undirected = new Map<string, string[]>();
  nodes.forEach((n, idx) => {
    nodeMap.set(n.id, n);
    orderIndex.set(n.id, idx);
    undirected.set(n.id, []);
  });

  const validEdges: WorkflowEdge[] = [];
  for (const e of edges || []) {
    if (!e || !nodeMap.has(e.source) || !nodeMap.has(e.target) || e.source === e.target) {
      continue;
    }
    validEdges.push(e);
    undirected.get(e.source)!.push(e.target);
    undirected.get(e.target)!.push(e.source);
  }

  const layoutSingleComponent = (
    compNodes: WorkflowNode[],
    compEdges: WorkflowEdge[],
    compStartY: number
  ): { posMap: Map<string, { x: number; y: number }>; height: number } => {
    const compNodeMap = new Map<string, WorkflowNode>(compNodes.map((n) => [n.id, n]));
    const parents = new Map<string, string[]>();
    const children = new Map<string, string[]>();
    const inDegree = new Map<string, number>();
    for (const n of compNodes) {
      parents.set(n.id, []);
      children.set(n.id, []);
      inDegree.set(n.id, 0);
    }

    for (const e of compEdges) {
      if (!compNodeMap.has(e.source) || !compNodeMap.has(e.target) || e.source === e.target) {
        continue;
      }
      const ch = children.get(e.source)!;
      if (!ch.includes(e.target)) {
        ch.push(e.target);
        parents.get(e.target)!.push(e.source);
        inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
      }
    }

    const queue: string[] = [];
    for (const n of compNodes) {
      if ((inDegree.get(n.id) || 0) === 0) queue.push(n.id);
    }
    const topo: string[] = [];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visited.has(id)) continue;
      visited.add(id);
      topo.push(id);
      for (const nextId of children.get(id) || []) {
        const deg = (inDegree.get(nextId) || 0) - 1;
        inDegree.set(nextId, deg);
        if (deg <= 0 && !visited.has(nextId)) queue.push(nextId);
      }
    }
    for (const n of compNodes) {
      if (!visited.has(n.id)) topo.push(n.id);
    }

    const layerOf = new Map<string, number>();
    for (const id of topo) {
      const ps = parents.get(id) || [];
      if (ps.length === 0) {
        layerOf.set(id, 0);
      } else {
        let maxParent = 0;
        for (const p of ps) {
          const pl = layerOf.get(p) ?? 0;
          if (pl > maxParent) maxParent = pl;
        }
        layerOf.set(id, maxParent + 1);
      }
    }

    // Reverse-topological right-pull for auxiliary source branches
    for (let i = topo.length - 1; i >= 0; i -= 1) {
      const id = topo[i];
      const cs = children.get(id) || [];
      if (cs.length === 0) continue;
      const ps = parents.get(id) || [];
      let minChild = Infinity;
      for (const c of cs) {
        const cl = layerOf.get(c) ?? 1;
        if (cl < minChild) minChild = cl;
      }
      if (Number.isFinite(minChild) && minChild > (layerOf.get(id) ?? 0) + 1) {
        const targetLayer = minChild - 1;
        if (ps.every((p) => (layerOf.get(p) ?? 0) < targetLayer)) {
          layerOf.set(id, targetLayer);
        }
      }
    }

    const rawLayerNums = [...new Set(layerOf.values())].sort((a, b) => a - b);
    const compactLayerIdx = new Map<number, number>(rawLayerNums.map((rawL, idx) => [rawL, idx]));
    const layers: string[][] = Array.from({ length: rawLayerNums.length }, () => []);
    for (const n of compNodes) {
      const l = compactLayerIdx.get(layerOf.get(n.id) ?? 0) ?? 0;
      layers[l].push(n.id);
    }

    for (const col of layers) {
      col.sort((a, b) => {
        const ya = Number(compNodeMap.get(a)?.position?.y ?? 0);
        const yb = Number(compNodeMap.get(b)?.position?.y ?? 0);
        if (ya !== yb) return ya - yb;
        return (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0);
      });
    }

    const buildNormPos = () => {
      const pos = new Map<string, number>();
      const rawPos = new Map<string, number>();
      for (const col of layers) {
        const denom = Math.max(1, col.length - 1);
        col.forEach((id, i) => {
          pos.set(id, col.length === 1 ? 0.5 : i / denom);
          rawPos.set(id, i);
        });
      }
      return { pos, rawPos };
    };

    for (let pass = 0; pass < 2; pass += 1) {
      for (let l = 1; l < layers.length; l += 1) {
        const { pos, rawPos } = buildNormPos();
        layers[l].sort((a, b) => {
          const pa = parents.get(a) || [];
          const pb = parents.get(b) || [];
          const ba = pa.length > 0 ? pa.reduce((s, p) => s + (pos.get(p) ?? 0.5), 0) / pa.length : (pos.get(a) ?? 0.5);
          const bb = pb.length > 0 ? pb.reduce((s, p) => s + (pos.get(p) ?? 0.5), 0) / pb.length : (pos.get(b) ?? 0.5);
          if (Math.abs(ba - bb) > 1e-6) return ba - bb;
          return (rawPos.get(a) ?? 0) - (rawPos.get(b) ?? 0);
        });
      }
      for (let l = layers.length - 2; l >= 0; l -= 1) {
        const { pos, rawPos } = buildNormPos();
        layers[l].sort((a, b) => {
          const ca = children.get(a) || [];
          const cb = children.get(b) || [];
          const ba = ca.length > 0 ? ca.reduce((s, c) => s + (pos.get(c) ?? 0.5), 0) / ca.length : (pos.get(a) ?? 0.5);
          const bb = cb.length > 0 ? cb.reduce((s, c) => s + (pos.get(c) ?? 0.5), 0) / cb.length : (pos.get(b) ?? 0.5);
          if (Math.abs(ba - bb) > 1e-6) return ba - bb;
          return (rawPos.get(a) ?? 0) - (rawPos.get(b) ?? 0);
        });
      }
    }

    const colHeights = layers.map((col) => {
      if (col.length === 0) return 0;
      let total = 0;
      col.forEach((id, i) => {
        total += getSize(compNodeMap.get(id)).height;
        if (i > 0) total += rowGap;
      });
      return total;
    });
    const maxColHeight = colHeights.reduce((m, h) => Math.max(m, h), 0);

    const horizontalMargin = Math.max(72, colGap - LAYOUT_DEFAULT_NODE_WIDTH);
    const colX: number[] = [];
    let cursorX = startX;
    for (let l = 0; l < layers.length; l += 1) {
      colX.push(cursorX);
      let colMaxW = LAYOUT_DEFAULT_NODE_WIDTH;
      for (const id of layers[l]) {
        const { width } = getSize(compNodeMap.get(id));
        if (width > colMaxW) colMaxW = width;
      }
      cursorX += colMaxW + horizontalMargin;
    }

    const posMap = new Map<string, { x: number; y: number }>();
    for (let l = 0; l < layers.length; l += 1) {
      const col = layers[l];
      if (col.length === 0) continue;
      const offsetY = Math.max(0, Math.round((maxColHeight - colHeights[l]) / 2));
      let cursorY = compStartY + offsetY;
      for (const id of col) {
        posMap.set(id, { x: Math.round(colX[l]), y: Math.round(cursorY) });
        cursorY += getSize(compNodeMap.get(id)).height + rowGap;
      }
    }

    return { posMap, height: maxColHeight };
  };

  // Split into Weakly Connected Components
  const seen = new Set<string>();
  const components: Array<{
    compNodes: WorkflowNode[];
    compEdges: WorkflowEdge[];
    minY: number;
    minIdx: number;
  }> = [];
  for (const n of nodes) {
    if (seen.has(n.id)) continue;
    const compIds = new Set<string>();
    const bfs: string[] = [n.id];
    seen.add(n.id);
    while (bfs.length > 0) {
      const cur = bfs.shift()!;
      compIds.add(cur);
      for (const nb of undirected.get(cur) || []) {
        if (!seen.has(nb)) {
          seen.add(nb);
          bfs.push(nb);
        }
      }
    }
    const compNodes = nodes.filter((item) => compIds.has(item.id));
    const compEdges = validEdges.filter((e) => compIds.has(e.source) && compIds.has(e.target));
    const minY = Math.min(...compNodes.map((item) => Number(item?.position?.y ?? 0)));
    const minIdx = Math.min(...compNodes.map((item) => orderIndex.get(item.id) ?? 0));
    components.push({ compNodes, compEdges, minY, minIdx });
  }

  components.sort((a, b) => {
    const aIso = a.compNodes.length === 1 ? 1 : 0;
    const bIso = b.compNodes.length === 1 ? 1 : 0;
    if (aIso !== bIso) return aIso - bIso;
    if (a.minY !== b.minY) return a.minY - b.minY;
    return a.minIdx - b.minIdx;
  });

  const nextPosMap = new Map<string, { x: number; y: number }>();
  let curStartY = startY;
  const compGap = Math.round(rowGap * 1.5);
  for (const comp of components) {
    const { posMap, height } = layoutSingleComponent(comp.compNodes, comp.compEdges, curStartY);
    for (const [id, pos] of posMap.entries()) {
      nextPosMap.set(id, pos);
    }
    curStartY += height + compGap;
  }

  return nodes.map((n) => ({
    ...n,
    position: nextPosMap.get(n.id) || {
      x: Math.round(Number(n.position?.x ?? startX)),
      y: Math.round(Number(n.position?.y ?? startY)),
    },
  }));
}

function truncateContextStrings(value: unknown, maxLen = 4000): unknown {
  if (typeof value === "string") {
    return value.length > maxLen ? `${value.slice(0, maxLen)}… [truncated ${value.length - maxLen} chars]` : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => truncateContextStrings(item, maxLen));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = truncateContextStrings(v, maxLen);
    }
    return out;
  }
  return value;
}

export interface WorkflowModelContextPayload {
  content: ModelContextTextBlock[];
  structuredContent: Record<string, unknown>;
  compactSummary: string;
}

export function buildWorkflowModelContextPayload({
  workflow,
  isDirty,
  selectedNodeIds,
  activeRun,
  lang = "zh-CN",
}: {
  workflow: WorkflowDefinition;
  isDirty: boolean;
  selectedNodeIds: ReadonlyArray<string>;
  activeRun: WorkflowRun | null;
  lang?: "zh-CN" | "en";
}): WorkflowModelContextPayload {
  const nodes = workflow.nodes || [];
  const edges = workflow.edges || [];
  const selectedSet = new Set(selectedNodeIds || []);
  const selectedNodes = nodes.filter((n) => selectedSet.has(n.id));
  const isUnsavedDraft = !workflow.id || isDirty;
  const scopedRun =
    activeRun && (!activeRun.workflowId || !workflow.id || activeRun.workflowId === workflow.id)
      ? activeRun
      : null;

  const wfName = workflow.name || (lang === "en" ? "Untitled Workflow" : "未命名工作流");
  const dirtySuffix = isUnsavedDraft ? " *" : "";
  const pillLabel =
    selectedNodes.length > 0
      ? lang === "en"
        ? `Canvas: ${wfName} (${selectedNodes.length} selected)${dirtySuffix}`
        : `画布：${wfName}（已选 ${selectedNodes.length} 节点）${dirtySuffix}`
      : lang === "en"
        ? `Canvas: ${wfName}${dirtySuffix}`
        : `画布：${wfName}${dirtySuffix}`;

  const selectedNames = selectedNodes
    .map((n) => `${n.data?.label || n.type} (${n.id})`)
    .slice(0, 6)
    .join(", ");
  const pillDesc =
    selectedNodes.length > 0
      ? lang === "en"
        ? `Selected: ${selectedNames}${selectedNodes.length > 6 ? "…" : ""}`
        : `已选节点: ${selectedNames}${selectedNodes.length > 6 ? "…" : ""}`
      : lang === "en"
        ? `${nodes.length} nodes, ${edges.length} edges${isUnsavedDraft ? " (unsaved draft)" : ""}`
        : `共 ${nodes.length} 节点、${edges.length} 连线${isUnsavedDraft ? "（含未保存修改）" : ""}`;

  const lines: string[] = [
    "[Google Flow Studio — Live Workflow Canvas Context]",
    `- workflowId: ${workflow.id || "(unsaved draft — not persisted yet)"}`,
    `- name: ${wfName}`,
    `- isPreset: ${Boolean(workflow.isPreset)}`,
    `- isDirty: ${isUnsavedDraft}`,
    `- graphSize: ${nodes.length} nodes, ${edges.length} edges`,
  ];

  if (scopedRun) {
    lines.push(
      `- activeRun: ${scopedRun.id} (status=${scopedRun.status}${scopedRun.waitingNodeId ? `, waitingNodeId=${scopedRun.waitingNodeId}` : ""}${scopedRun.error ? `, error=${scopedRun.error.slice(0, 120)}` : ""})`
    );
  }

  if (selectedNodes.length > 0) {
    lines.push("", `## Selected Nodes (${selectedNodes.length})`);
    const selectedDetail = selectedNodes.map((n) => ({
      id: n.id,
      type: n.type,
      label: n.data?.label || "",
      position: n.position,
      config: truncateContextStrings(n.data?.config || {}),
      incomingEdges: edges
        .filter((e) => e.target === n.id)
        .map((e) => ({ id: e.id, from: `${e.source}.${e.sourceHandle}`, toHandle: e.targetHandle })),
      outgoingEdges: edges
        .filter((e) => e.source === n.id)
        .map((e) => ({ id: e.id, fromHandle: e.sourceHandle, to: `${e.target}.${e.targetHandle}` })),
    }));
    lines.push("```json", JSON.stringify(selectedDetail, null, 2), "```");
  }

  if (isUnsavedDraft) {
    lines.push("", "## Full Unsaved Draft Graph (local canvas state not yet saved to server)");
    const draftGraph = {
      name: wfName,
      description: workflow.description || "",
      nodes: nodes.map((n) => ({
        id: n.id,
        type: n.type,
        label: n.data?.label || "",
        position: n.position,
        config: truncateContextStrings(n.data?.config || {}),
      })),
      edges,
    };
    lines.push("```json", JSON.stringify(draftGraph, null, 2), "```");
  } else {
    lines.push("", "## Workflow Graph Index");
    for (const n of nodes) {
      lines.push(
        `- ${n.id} [${n.type}]${n.data?.label ? ` "${n.data.label}"` : ""} @ (${Math.round(n.position.x)}, ${Math.round(n.position.y)})`
      );
    }
    if (edges.length > 0) {
      lines.push("Edges:");
      for (const e of edges) {
        lines.push(`- ${e.id}: ${e.source}.${e.sourceHandle} -> ${e.target}.${e.targetHandle}`);
      }
    }
  }

  lines.push(
    "",
    "Hint: For incremental edits on a saved workflow, prefer `flow_patch_workflow({ id, updateNodes/addNodes/removeNodeIds/addEdges/removeEdgeIds, autoLayout })` (pass `autoDuplicate: true` if editing a read-only preset). For an unsaved draft with no workflowId, call `flow_save_workflow` with the full graph and then `open_studio({ view: \"workflow\", workflowId })`."
  );

  const text = lines.join("\n");
  const structuredContent: Record<string, unknown> = {
    workflowId: workflow.id || null,
    name: wfName,
    isPreset: Boolean(workflow.isPreset),
    isDirty: isUnsavedDraft,
    selectedNodeIds: selectedNodes.map((n) => n.id),
    activeRunId: scopedRun?.id || null,
    activeRunStatus: scopedRun?.status || null,
    nodeCount: nodes.length,
    edgeCount: edges.length,
  };

  return {
    content: [
      {
        type: "text",
        text,
        _meta: {
          "com.google.antigravity/ui": {
            label: pillLabel,
            description: pillDesc,
          },
        },
      },
    ],
    structuredContent,
    compactSummary: `${pillLabel} (${pillDesc})`,
  };
}

export function isVideoPath(filePath: string): boolean {
  return /\.(mp4|webm|mov|m4v|mkv|avi)$/i.test(String(filePath || ""));
}

export function isAudioPath(filePath: string): boolean {
  return /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(String(filePath || ""));
}

const DEFAULT_RUNTIME: WorkflowRuntimeContextValue = {
  activeRun: null,
  previewCache: {},
  modelsState: null,
  remoteHealth: null,
  isPreset: false,
  busyRun: false,
  busyUpload: false,
  onUpdateNodeConfig: () => {},
  onUpdateNodeLabel: () => {},
  onDeleteNode: () => {},
  onDuplicateNode: () => {},
  onRunFromNode: () => {},
  onResumePicker: () => {},
  onUploadMediaToNode: () => {},
  onBrowseVideoFile: () => {},
  onOpenGalleryPicker: () => {},
  onOpenLightbox: () => {},
  onSaveMediaCopy: () => {},
  onEnsurePreview: () => {},
};

export const WorkflowRuntimeContext =
  React.createContext<WorkflowRuntimeContextValue>(DEFAULT_RUNTIME);

export function useWorkflowRuntime(): WorkflowRuntimeContextValue {
  return React.useContext(WorkflowRuntimeContext);
}
