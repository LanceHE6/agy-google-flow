import { z } from "zod";
import {
  FlowStoreError,
  IMAGE_ASPECT_RATIOS,
  IMAGE_MODELS,
  VIDEO_ASPECT_RATIOS,
  VIDEO_MODELS,
} from "./store.mjs";

export const PORT_TYPES = /** @type {const} */ (["text", "image", "images", "video", "audio"]);

export const PORT_COLORS = Object.freeze({
  text: "#3b82f6",
  image: "#10b981",
  images: "#8b5cf6",
  video: "#f59e0b",
  audio: "#ec4899",
  media: "#8b5cf6",
});

export const NODE_TYPES = /** @type {const} */ ([
  "prompt",
  "template",
  "motion_script",
  "media",
  "video_input",
  "image_gen",
  "video_gen",
  "picker",
  "frame_extract",
  "video_concat",
  "bgm_gen",
  "video_upscale",
  "motion_transfer",
  "sfx_gen",
  "tts_lipsync",
  "video_matting",
  "output",
]);

export const RUN_STATUSES = /** @type {const} */ ([
  "queued",
  "running",
  "waiting_input",
  "waiting_worker",
  "completed",
  "failed",
  "cancelled",
]);

export const NODE_RUN_STATUSES = /** @type {const} */ ([
  "pending",
  "running",
  "waiting_input",
  "waiting_worker",
  "completed",
  "failed",
  "cancelled",
  "skipped",
]);

export const RUN_GRANULARITIES = /** @type {const} */ (["full", "from_node", "node"]);

const IMAGE_MODEL_IDS = /** @type {[string, ...string[]]} */ (IMAGE_MODELS.map((m) => m.id));
const VIDEO_MODEL_IDS = /** @type {[string, ...string[]]} */ (VIDEO_MODELS.map((m) => m.id));
const IMAGE_RATIOS_TUPLE = /** @type {[string, ...string[]]} */ ([...IMAGE_ASPECT_RATIOS]);
const VIDEO_RATIOS_TUPLE = /** @type {[string, ...string[]]} */ ([...VIDEO_ASPECT_RATIOS]);

const TEMPLATE_TOKEN_RE = /\{\{\s*([^}]+?)\s*\}\}/g;

export function extractTemplateVariables(templateText = "") {
  const text = String(templateText || "");
  const vars = [];
  const seen = new Set();
  const re = new RegExp(TEMPLATE_TOKEN_RE.source, "g");
  let match;
  while ((match = re.exec(text)) !== null) {
    const name = String(match[1] || "").trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      vars.push(name);
    }
  }
  return vars;
}

export function normalizeTemplateVariables(templateText = "", explicitVars = []) {
  const merged = [];
  const seen = new Set();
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

export function renderTemplate(templateText = "", valuesByVar = {}) {
  const text = String(templateText || "");
  const map = valuesByVar && typeof valuesByVar === "object" ? valuesByVar : {};
  return text.replace(new RegExp(TEMPLATE_TOKEN_RE.source, "g"), (_, rawName) => {
    const key = String(rawName || "").trim();
    if (!key || !Object.hasOwn(map, key)) return "";
    const val = map[key];
    return val === undefined || val === null ? "" : String(val);
  });
}

export const PromptConfigSchema = z
  .object({
    text: z.string().default(""),
  })
  .default({ text: "" });

export const TemplateConfigSchema = z
  .object({
    template: z.string().default(""),
    variables: z.array(z.string().min(1)).default([]),
  })
  .default({ template: "", variables: [] })
  .transform((cfg) => ({
    template: cfg.template,
    variables: normalizeTemplateVariables(cfg.template, cfg.variables),
  }));

export const MotionBeatSchema = z.object({
  startSec: z.number().min(0).max(60).default(0),
  endSec: z.number().min(0).max(60).default(3),
  action: z.string().default(""),
  camera: z.string().default(""),
  expression: z.string().default(""),
});

export const MotionScriptConfigSchema = z
  .object({
    subject: z.string().default(""),
    style: z.string().default(""),
    pacing: z.enum(["slow", "normal", "dynamic", "fast"]).default("normal"),
    beats: z
      .array(MotionBeatSchema)
      .min(1)
      .max(12)
      .default([
        { startSec: 0, endSec: 3, action: "", camera: "", expression: "" },
        { startSec: 3, endSec: 6, action: "", camera: "", expression: "" },
      ]),
  })
  .default({
    subject: "",
    style: "",
    pacing: "normal",
    beats: [
      { startSec: 0, endSec: 3, action: "", camera: "", expression: "" },
      { startSec: 3, endSec: 6, action: "", camera: "", expression: "" },
    ],
  });

const PACING_LABELS = Object.freeze({
  slow: "slow, deliberate, fluid motion",
  normal: "natural steady pacing",
  dynamic: "dynamic energetic motion with clear beats",
  fast: "fast-paced snappy motion",
});

function fmtSec(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return "0s";
  return Number.isInteger(n) ? `${n}s` : `${Number(n.toFixed(1))}s`;
}

export function compileMotionScript(config = {}, upstreamSubject = "") {
  const cfg = config && typeof config === "object" ? config : {};
  const lines = [];
  const combinedSubject = [String(upstreamSubject || "").trim(), String(cfg.subject || "").trim()]
    .filter(Boolean)
    .join(" ");
  if (combinedSubject) {
    lines.push(`Subject & Scene: ${combinedSubject}`);
  }
  const style = String(cfg.style || "").trim();
  if (style) {
    lines.push(`Style & Framing: ${style}`);
  }
  const pacing = String(cfg.pacing || "normal");
  if (pacing !== "normal" && PACING_LABELS[pacing]) {
    lines.push(`Pacing: ${PACING_LABELS[pacing]}`);
  }

  const rawBeats = Array.isArray(cfg.beats) ? cfg.beats : [];
  const sortedBeats = [...rawBeats]
    .map((b) => ({
      startSec: Number.isFinite(Number(b?.startSec)) ? Math.max(0, Number(b.startSec)) : 0,
      endSec: Number.isFinite(Number(b?.endSec)) ? Math.max(0, Number(b.endSec)) : 0,
      action: String(b?.action || "").trim(),
      camera: String(b?.camera || "").trim(),
      expression: String(b?.expression || "").trim(),
    }))
    .filter((b) => b.action || b.camera || b.expression)
    .sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  if (sortedBeats.length > 0) {
    lines.push("Timeline Motion Script:");
    for (const beat of sortedBeats) {
      const end = Math.max(beat.startSec, beat.endSec);
      const parts = [];
      if (beat.action) parts.push(beat.action);
      if (beat.camera) parts.push(`Camera: ${beat.camera}`);
      if (beat.expression) parts.push(`Expression: ${beat.expression}`);
      lines.push(`- ${fmtSec(beat.startSec)}-${fmtSec(end)}: ${parts.join(" | ")}`);
    }
  }
  return lines.join("\n").trim();
}

export const MediaConfigSchema = z
  .object({
    mediaPaths: z.array(z.string()).default([]),
    mode: z.enum(["single", "list"]).default("list"),
    placeholderFilenames: z.array(z.string()).optional(),
  })
  .default({ mediaPaths: [], mode: "list" });

export const ImageGenConfigSchema = z
  .object({
    prompt: z.string().default(""),
    model: z.enum(IMAGE_MODEL_IDS).default("Nano Banana 3"),
    aspectRatio: z.enum(IMAGE_RATIOS_TUPLE).default("16:9"),
    resolution: z.enum(["1k", "2k"]).default("2k"),
    thinkingLevel: z.enum(["low", "medium", "high"]).default("medium"),
    count: z.number().int().min(1).max(4).default(1),
    autoTranslatePrompt: z.boolean().default(true),
  })
  .default({
    prompt: "",
    model: "Nano Banana 3",
    aspectRatio: "16:9",
    resolution: "2k",
    thinkingLevel: "medium",
    count: 1,
    autoTranslatePrompt: true,
  });

export const VideoGenConfigSchema = z
  .object({
    prompt: z.string().default(""),
    musicPrompt: z.string().default(""),
    videoMode: z.enum(["frames", "ingredients"]).default("frames"),
    model: z.enum(VIDEO_MODEL_IDS).default("Omni 1.2 Flash"),
    aspectRatio: z.enum(VIDEO_RATIOS_TUPLE).default("16:9"),
    resolution: z.enum(["360p", "720p"]).default("720p"),
    duration: z.number().int().min(3).max(15).default(8),
    count: z.number().int().min(1).max(4).default(1),
    autoTranslatePrompt: z.boolean().default(true),
  })
  .default({
    prompt: "",
    musicPrompt: "",
    videoMode: "frames",
    model: "Omni 1.2 Flash",
    aspectRatio: "16:9",
    resolution: "720p",
    duration: 8,
    count: 1,
    autoTranslatePrompt: true,
  });

export const PickerConfigSchema = z
  .object({
    pauseForSelection: z.boolean().default(true),
    selectedIndices: z.array(z.number().int().min(0)).default([0]),
  })
  .default({ pauseForSelection: true, selectedIndices: [0] });

export const FrameExtractConfigSchema = z
  .object({
    mode: z.enum(["first", "last", "percent"]).default("last"),
    percent: z.number().min(0).max(100).default(50),
  })
  .default({ mode: "last", percent: 50 });

export function normalizeVideoConcatSlots(slots) {
  const cleaned = [];
  const seen = new Set();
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

export const VideoConcatConfigSchema = z
  .object({
    slots: z.array(z.string().trim().min(1)).default(["clip_1", "clip_2"]),
    transition: z.enum(["none", "fade", "fadeblack"]).default("none"),
    transitionDuration: z.number().min(0.2).max(2.0).default(0.5),
    bgmPath: z.string().default(""),
    bgmPlaceholderFilename: z.string().optional(),
    bgmVolume: z.number().min(0).max(2).default(0.35),
    muteOriginalAudio: z.boolean().default(false),
    bgmFadeOut: z.number().min(0).max(5).default(1.0),
  })
  .default({
    slots: ["clip_1", "clip_2"],
    transition: "none",
    transitionDuration: 0.5,
    bgmPath: "",
    bgmVolume: 0.35,
    muteOriginalAudio: false,
    bgmFadeOut: 1.0,
  })
  .transform((cfg) => ({
    slots: normalizeVideoConcatSlots(cfg.slots),
    transition: cfg.transition,
    transitionDuration: Math.round(cfg.transitionDuration * 10) / 10,
    bgmPath: String(cfg.bgmPath || "").trim(),
    ...(cfg.bgmPlaceholderFilename ? { bgmPlaceholderFilename: cfg.bgmPlaceholderFilename } : {}),
    bgmVolume: Math.round(cfg.bgmVolume * 100) / 100,
    muteOriginalAudio: Boolean(cfg.muteOriginalAudio),
    bgmFadeOut: Math.round(cfg.bgmFadeOut * 10) / 10,
  }));

export const VideoInputConfigSchema = z
  .object({
    videoPath: z.string().default(""),
    precompress: z.boolean().default(true),
    targetResolution: z.enum(["480p", "720p", "original"]).default("480p"),
    maxFps: z.number().int().min(12).max(60).default(24),
    placeholderFilename: z.string().optional(),
  })
  .default({
    videoPath: "",
    precompress: true,
    targetResolution: "480p",
    maxFps: 24,
  });

export const BgmGenConfigSchema = z
  .object({
    prompt: z.string().default(""),
    durationSec: z.number().min(5).max(180).default(15),
    instrumental: z.boolean().default(true),
    tags: z.string().default(""),
    seed: z.number().int().nullable().default(null),
  })
  .default({
    prompt: "",
    durationSec: 15,
    instrumental: true,
    tags: "",
    seed: null,
  });

export const VideoUpscaleConfigSchema = z
  .object({
    scale: z.union([z.literal(2), z.literal(4)]).default(2),
    modelPreset: z.enum(["general", "anime"]).default("general"),
    targetFps: z.enum(["keep", "24", "30", "60"]).default("keep"),
    interpolator: z.enum(["rife", "minterpolate"]).default("rife"),
    denoise: z.number().min(0).max(1).default(0.3),
  })
  .default({
    scale: 2,
    modelPreset: "general",
    targetFps: "keep",
    interpolator: "rife",
    denoise: 0.3,
  });

export const MotionTransferConfigSchema = z
  .object({
    engine: z.enum(["wan22_animate", "steadydancer"]).default("wan22_animate"),
    prompt: z.string().default(""),
    mode: z.enum(["move", "mix"]).default("move"),
    resolution: z.enum(["480p", "720p"]).default("480p"),
    steps: z.number().int().min(4).max(50).default(6),
    poseStrengthSpatial: z.number().min(0.1).max(2.0).default(1.0),
    poseStrengthTemporal: z.number().min(0.1).max(2.0).default(1.0),
    faceStrength: z.number().min(0).max(1.5).default(1.0),
    stylePreset: z.enum(["general", "anime"]).default("general"),
    poseSmooth: z.boolean().default(true),
    retargetPose: z.boolean().default(false),
    maskExpandPx: z.number().int().min(0).max(64).default(16),
    useRelightLora: z.boolean().default(false),
    autoSplit: z.boolean().default(true),
    maxSegmentSec: z.number().min(4).max(15).default(12),
    segmentOverlapSec: z.number().min(0).max(1.5).default(0.5),
    sceneThreshold: z.number().min(0.1).max(0.8).default(0.35),
    preserveAudio: z.boolean().default(true),
    precompress: z.boolean().default(true),
    seed: z.number().int().nullable().default(null),
  })
  .default({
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
  });

export const SfxGenConfigSchema = z
  .object({
    prompt: z.string().default(""),
    alignment: z.enum(["frame_sync", "ambient"]).default("frame_sync"),
    durationSec: z.number().min(1).max(180).nullable().default(null),
    seed: z.number().int().nullable().default(null),
  })
  .default({
    prompt: "",
    alignment: "frame_sync",
    durationSec: null,
    seed: null,
  });

export const TtsLipsyncConfigSchema = z
  .object({
    text: z.string().default(""),
    voicePreset: z.string().default("default"),
    refAudioPath: z.string().default(""),
    refAudioPlaceholderFilename: z.string().optional(),
    speed: z.number().min(0.5).max(2.0).default(1.0),
    seed: z.number().int().nullable().default(null),
  })
  .default({
    text: "",
    voicePreset: "default",
    refAudioPath: "",
    speed: 1.0,
    seed: null,
  });

export const VideoMattingConfigSchema = z
  .object({
    mode: z.enum(["matting", "pose"]).default("matting"),
    backgroundColor: z.enum(["transparent", "green", "black", "white"]).default("green"),
    refineEdges: z.boolean().default(true),
  })
  .default({
    mode: "matting",
    backgroundColor: "green",
    refineEdges: true,
  });

export const OutputConfigSchema = z
  .object({
    label: z.string().default(""),
  })
  .default({ label: "" });

const PositionSchema = z
  .object({
    x: z.number().finite().default(0),
    y: z.number().finite().default(0),
  })
  .default({ x: 0, y: 0 });

function makeNodeSchema(type, configSchema) {
  return z.object({
    id: z.string().trim().min(1),
    type: z.literal(type),
    position: PositionSchema,
    data: z
      .object({
        label: z.string().optional(),
        config: configSchema,
      })
      .default({ config: configSchema.parse({}) }),
  });
}

export const WorkflowNodeSchema = z.discriminatedUnion("type", [
  makeNodeSchema("prompt", PromptConfigSchema),
  makeNodeSchema("template", TemplateConfigSchema),
  makeNodeSchema("motion_script", MotionScriptConfigSchema),
  makeNodeSchema("media", MediaConfigSchema),
  makeNodeSchema("video_input", VideoInputConfigSchema),
  makeNodeSchema("image_gen", ImageGenConfigSchema),
  makeNodeSchema("video_gen", VideoGenConfigSchema),
  makeNodeSchema("picker", PickerConfigSchema),
  makeNodeSchema("frame_extract", FrameExtractConfigSchema),
  makeNodeSchema("video_concat", VideoConcatConfigSchema),
  makeNodeSchema("bgm_gen", BgmGenConfigSchema),
  makeNodeSchema("video_upscale", VideoUpscaleConfigSchema),
  makeNodeSchema("motion_transfer", MotionTransferConfigSchema),
  makeNodeSchema("sfx_gen", SfxGenConfigSchema),
  makeNodeSchema("tts_lipsync", TtsLipsyncConfigSchema),
  makeNodeSchema("video_matting", VideoMattingConfigSchema),
  makeNodeSchema("output", OutputConfigSchema),
]);

export const WorkflowEdgeSchema = z.object({
  id: z.string().trim().min(1),
  source: z.string().trim().min(1),
  sourceHandle: z.string().trim().min(1),
  target: z.string().trim().min(1),
  targetHandle: z.string().trim().min(1),
});

export const WorkflowDefinitionSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1).max(120),
  description: z.string().default(""),
  isPreset: z.boolean().default(false),
  nodes: z.array(WorkflowNodeSchema),
  edges: z.array(WorkflowEdgeSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const WorkflowSaveInputSchema = z.object({
  id: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().default(""),
  nodes: z.array(WorkflowNodeSchema),
  edges: z.array(WorkflowEdgeSchema),
  duplicateFromId: z.string().trim().min(1).optional(),
});

export const WorkflowExportSchema = z.object({
  format: z.literal("google-flow-workflow"),
  version: z.literal(1),
  exportedAt: z.string(),
  workflow: z.object({
    name: z.string().trim().min(1).max(120),
    description: z.string().default(""),
    nodes: z.array(WorkflowNodeSchema),
    edges: z.array(WorkflowEdgeSchema),
  }),
});

export const ConfirmedSelectionSchema = z.object({
  selectedIndices: z.array(z.number().int().min(0)),
  selectedPaths: z.array(z.string()),
  candidatesFingerprint: z.string().min(1),
});

export const WorkflowNodeRunStateSchema = z.object({
  status: z.enum(NODE_RUN_STATUSES),
  cached: z.boolean().default(false),
  fingerprint: z.string().default(""),
  confirmedSelection: ConfirmedSelectionSchema.optional(),
  jobId: z.string().optional(),
  progress: z.number().min(0).max(100).optional(),
  progressMessage: z.string().optional(),
  outputs: z.record(z.unknown()).default({}),
  error: z.string().optional(),
  errorCode: z.string().optional(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
});

export const WorkflowRunSchema = z.object({
  id: z.string().trim().min(1),
  workflowId: z.string().trim().min(1),
  workflowName: z.string().default(""),
  projectId: z.string().default(""),
  granularity: z.enum(RUN_GRANULARITIES).default("full"),
  startNodeId: z.string().nullable().default(null),
  force: z.boolean().default(false),
  status: z.enum(RUN_STATUSES),
  waitingNodeId: z.string().nullable().default(null),
  error: z.string().default(""),
  errorCode: z.string().nullable().default(null),
  nodeStates: z.record(WorkflowNodeRunStateSchema).default({}),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const STATIC_PORT_SPECS = Object.freeze({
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
  video_input: {
    inputs: [],
    outputs: [{ id: "video", type: "video" }],
  },
  bgm_gen: {
    inputs: [{ id: "prompt", type: "text", accepts: ["text"], multiple: false }],
    outputs: [{ id: "audio", type: "audio" }],
  },
  video_upscale: {
    inputs: [{ id: "video", type: "video", accepts: ["video"], multiple: false }],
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
  output: {
    inputs: [
      { id: "media", type: "media", accepts: ["image", "images", "video", "audio"], multiple: false },
    ],
    outputs: [],
  },
});

export function getNodePortSpec(node) {
  if (!node || typeof node !== "object") {
    return { inputs: [], outputs: [] };
  }
  if (node.type === "template") {
    const cfg = node.data?.config || {};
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
    const cfg = node.data?.config || {};
    const slots = normalizeVideoConcatSlots(cfg.slots);
    return {
      inputs: [
        ...slots.map((slotId) => ({
          id: slotId,
          type: "video",
          accepts: ["video"],
          multiple: false,
        })),
        {
          id: "bgm",
          type: "audio",
          accepts: ["audio"],
          multiple: false,
        },
      ],
      outputs: [{ id: "video", type: "video" }],
    };
  }
  return STATIC_PORT_SPECS[node.type] || { inputs: [], outputs: [] };
}

export function isPortCompatible(sourcePortType, targetAccepts) {
  if (!sourcePortType || !Array.isArray(targetAccepts)) return false;
  return targetAccepts.includes(sourcePortType);
}

export function extractCrossPlatformBasename(rawPath) {
  const s = String(rawPath ?? "").trim();
  if (!s) return "";
  const last = s.split(/[\\/]/).pop() || "";
  return last.trim();
}

export function projectSanitizedWorkflowForExport(workflow, exportedAt = new Date().toISOString()) {
  const parsed = WorkflowDefinitionSchema.parse(workflow);
  const sanitizedNodes = parsed.nodes.map((node) => {
    const baseLabel = node.data?.label !== undefined ? String(node.data.label) : "";
    let cleanConfig;
    if (node.type === "media") {
      const mediaPaths = Array.isArray(node.data?.config?.mediaPaths)
        ? node.data.config.mediaPaths
        : [];
      const fromPaths = mediaPaths.map(extractCrossPlatformBasename).filter(Boolean);
      const existingPlaceholders = Array.isArray(node.data?.config?.placeholderFilenames)
        ? node.data.config.placeholderFilenames.map(extractCrossPlatformBasename).filter(Boolean)
        : [];
      const placeholderFilenames = fromPaths.length > 0 ? fromPaths : existingPlaceholders;
      cleanConfig = {
        mediaPaths: [],
        mode: node.data?.config?.mode === "single" ? "single" : "list",
        ...(placeholderFilenames.length > 0 ? { placeholderFilenames } : {}),
      };
    } else if (node.type === "video_concat") {
      const cfg = structuredClone(node.data.config);
      const bgmName = extractCrossPlatformBasename(cfg.bgmPath || cfg.bgmPlaceholderFilename || "");
      cfg.bgmPath = "";
      if (bgmName) {
        cfg.bgmPlaceholderFilename = bgmName;
      } else {
        delete cfg.bgmPlaceholderFilename;
      }
      cleanConfig = cfg;
    } else if (node.type === "video_input") {
      const cfg = structuredClone(node.data.config);
      const videoName = extractCrossPlatformBasename(cfg.videoPath || cfg.placeholderFilename || "");
      cfg.videoPath = "";
      if (videoName) {
        cfg.placeholderFilename = videoName;
      } else {
        delete cfg.placeholderFilename;
      }
      cleanConfig = cfg;
    } else if (node.type === "tts_lipsync") {
      const cfg = structuredClone(node.data.config);
      const refAudioName = extractCrossPlatformBasename(
        cfg.refAudioPath || cfg.refAudioPlaceholderFilename || ""
      );
      cfg.refAudioPath = "";
      if (refAudioName) {
        cfg.refAudioPlaceholderFilename = refAudioName;
      } else {
        delete cfg.refAudioPlaceholderFilename;
      }
      cleanConfig = cfg;
    } else {
      cleanConfig = structuredClone(node.data.config);
    }
    if (cleanConfig && typeof cleanConfig === "object") {
      delete cleanConfig.remoteWorkerUrl;
      delete cleanConfig.remoteWorkerToken;
    }
    return {
      id: node.id,
      type: node.type,
      position: {
        x: Number(node.position?.x ?? 0),
        y: Number(node.position?.y ?? 0),
      },
      data: {
        label: baseLabel,
        config: cleanConfig,
      },
    };
  });

  const sanitizedEdges = parsed.edges.map((e) => ({
    id: e.id,
    source: e.source,
    sourceHandle: e.sourceHandle,
    target: e.target,
    targetHandle: e.targetHandle,
  }));

  return {
    format: "google-flow-workflow",
    version: 1,
    exportedAt,
    workflow: {
      name: parsed.name,
      description: parsed.description || "",
      nodes: sanitizedNodes,
      edges: sanitizedEdges,
    },
  };
}

export function validateWorkflowGraph(workflow) {
  const nodes = Array.isArray(workflow?.nodes) ? workflow.nodes : [];
  const edges = Array.isArray(workflow?.edges) ? workflow.edges : [];

  const nodeMap = new Map();
  const portSpecMap = new Map();

  for (const node of nodes) {
    if (!node || !node.id) {
      throw new FlowStoreError("INVALID_ARGUMENT", "工作流节点缺少有效的 id");
    }
    if (nodeMap.has(node.id)) {
      throw new FlowStoreError("INVALID_ARGUMENT", `工作流存在重复节点 id: ${node.id}`);
    }
    nodeMap.set(node.id, node);
    portSpecMap.set(node.id, getNodePortSpec(node));
  }

  const edgeIds = new Set();
  const edgeTuples = new Set();
  const incomingByNodeTarget = new Map();
  const outgoingByNode = new Map();
  const adj = new Map();
  const inDegree = new Map();

  for (const node of nodes) {
    outgoingByNode.set(node.id, []);
    adj.set(node.id, []);
    inDegree.set(node.id, 0);
  }

  for (const edge of edges) {
    if (!edge || !edge.id) {
      throw new FlowStoreError("INVALID_ARGUMENT", "工作流连线缺少有效的 id");
    }
    if (edgeIds.has(edge.id)) {
      throw new FlowStoreError("INVALID_ARGUMENT", `工作流存在重复连线 id: ${edge.id}`);
    }
    edgeIds.add(edge.id);

    const srcNode = nodeMap.get(edge.source);
    const dstNode = nodeMap.get(edge.target);
    if (!srcNode) {
      throw new FlowStoreError("INVALID_ARGUMENT", `连线 ${edge.id} 引用了不存在的源节点: ${edge.source}`);
    }
    if (!dstNode) {
      throw new FlowStoreError("INVALID_ARGUMENT", `连线 ${edge.id} 引用了不存在的目标节点: ${edge.target}`);
    }
    if (edge.source === edge.target) {
      throw new FlowStoreError("INVALID_ARGUMENT", `节点 ${edge.source} 不允许自环连线`);
    }

    const srcSpec = portSpecMap.get(edge.source);
    const dstSpec = portSpecMap.get(edge.target);

    const srcPort = srcSpec.outputs.find((p) => p.id === edge.sourceHandle);
    if (!srcPort) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `连线 ${edge.id} 的源端口无效: ${edge.source}.${edge.sourceHandle}`
      );
    }

    const dstPort = dstSpec.inputs.find((p) => p.id === edge.targetHandle);
    if (!dstPort) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `连线 ${edge.id} 的目标端口无效: ${edge.target}.${edge.targetHandle}`
      );
    }

    if (!isPortCompatible(srcPort.type, dstPort.accepts)) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `端口类型不兼容: ${edge.source}.${edge.sourceHandle} (${srcPort.type}) -> ${edge.target}.${edge.targetHandle} (仅接受 ${dstPort.accepts.join("/")})`
      );
    }

    const tupleKey = `${edge.source}::${edge.sourceHandle}->${edge.target}::${edge.targetHandle}`;
    if (edgeTuples.has(tupleKey)) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `工作流存在重复连线: ${edge.source}.${edge.sourceHandle} -> ${edge.target}.${edge.targetHandle}`
      );
    }
    edgeTuples.add(tupleKey);

    const targetKey = `${edge.target}::${edge.targetHandle}`;
    const existingList = incomingByNodeTarget.get(targetKey) || [];
    if (!dstPort.multiple && existingList.length >= 1) {
      throw new FlowStoreError(
        "INVALID_ARGUMENT",
        `目标端口 ${edge.target}.${edge.targetHandle} 仅允许连接 1 条输入连线`
      );
    }
    existingList.push(edge);
    incomingByNodeTarget.set(targetKey, existingList);

    outgoingByNode.get(edge.source).push(edge);
    adj.get(edge.source).push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) || 0) + 1);
  }

  // Kahn's algorithm for cycle detection & deterministic topological order.
  // Defer Remote GPU nodes behind ready local/Flow nodes so all upstream Google Flow
  // generation finishes before probing or waking a Remote GPU Worker (e.g. Colab).
  const REMOTE_DEFERRED_NODE_TYPES = new Set([
    "bgm_gen",
    "video_upscale",
    "motion_transfer",
    "sfx_gen",
    "tts_lipsync",
    "video_matting",
  ]);
  const normalQueue = [];
  const remoteQueue = [];
  const enqueueReady = (nodeId) => {
    const n = nodeMap.get(nodeId);
    if (n && REMOTE_DEFERRED_NODE_TYPES.has(n.type)) {
      remoteQueue.push(nodeId);
    } else {
      normalQueue.push(nodeId);
    }
  };
  for (const node of nodes) {
    if ((inDegree.get(node.id) || 0) === 0) {
      enqueueReady(node.id);
    }
  }

  const topoOrder = [];
  while (normalQueue.length > 0 || remoteQueue.length > 0) {
    const id = normalQueue.length > 0 ? normalQueue.shift() : remoteQueue.shift();
    topoOrder.push(id);
    for (const nextId of adj.get(id) || []) {
      const deg = (inDegree.get(nextId) || 0) - 1;
      inDegree.set(nextId, deg);
      if (deg === 0) {
        enqueueReady(nextId);
      }
    }
  }

  if (topoOrder.length !== nodes.length) {
    const cycleNodes = nodes
      .filter((n) => (inDegree.get(n.id) || 0) > 0)
      .map((n) => n.id);
    throw new FlowStoreError(
      "INVALID_ARGUMENT",
      `工作流存在环路（DAG 校验失败），涉及节点: ${cycleNodes.join(", ")}`
    );
  }

  return {
    topoOrder,
    nodeMap,
    portSpecMap,
    incomingByNodeTarget,
    outgoingByNode,
  };
}
