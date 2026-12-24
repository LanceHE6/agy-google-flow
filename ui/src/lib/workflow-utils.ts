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
  WorkflowRuntimeContextValue,
} from "./workflow-types";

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
    inputs: [{ id: "prompt", type: "text", accepts: ["text"], multiple: false }],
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
      { id: "auxCharacter", type: "image", accepts: ["image", "images"], multiple: false },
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
};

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
  return cleaned.slice(0, 10);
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
        { id: "bgm", type: "audio", accepts: ["audio"], multiple: false },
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
      };
    case "output":
      return { label: "" };
    case "bgm_gen":
      return {
        prompt: "",
        durationSec: 15,
        instrumental: true,
        tags: "",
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
        engine: "wan22_animate",
        prompt: "",
        mode: "move",
        resolution: "480p",
        steps: 6,
        poseStrengthSpatial: 1.0,
        poseStrengthTemporal: 1.0,
        faceStrength: 1.0,
        stylePreset: "general",
        poseSmooth: true,
        retargetPose: false,
        maskExpandPx: 16,
        useRelightLora: false,
        autoSplit: true,
        maxSegmentSec: 12,
        segmentOverlapSec: 0.5,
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
