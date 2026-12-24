import type {
  ImageResolution,
  MediaPreviewEntry,
  ModelsState,
  RemoteHealthSnapshot,
  ThinkingLevel,
  VideoMode,
  VideoResolution,
} from "./studio-types";

export type PortType = "text" | "image" | "images" | "video" | "audio";
export type HandlePortType = PortType | "media";

export type WorkflowNodeType =
  | "prompt"
  | "template"
  | "motion_script"
  | "media"
  | "image_gen"
  | "video_gen"
  | "picker"
  | "frame_extract"
  | "video_concat"
  | "output"
  | "bgm_gen"
  | "video_upscale"
  | "video_input"
  | "motion_transfer"
  | "sfx_gen"
  | "tts_lipsync"
  | "video_matting";

export type WorkflowRunStatus =
  | "queued"
  | "running"
  | "waiting_input"
  | "waiting_worker"
  | "completed"
  | "failed"
  | "cancelled";

export type WorkflowNodeRunStatus =
  | "pending"
  | "running"
  | "waiting_input"
  | "waiting_worker"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";

export type RunGranularity = "full" | "from_node" | "node";

export interface PortSpec {
  id: string;
  type: HandlePortType;
  accepts?: PortType[];
  multiple?: boolean;
}

export interface NodePortSpec {
  inputs: PortSpec[];
  outputs: PortSpec[];
}

export interface PromptNodeConfig {
  text: string;
}

export interface TemplateNodeConfig {
  template: string;
  variables: string[];
}

export type MotionPacing = "slow" | "normal" | "dynamic" | "fast";

export interface MotionScriptBeat {
  startSec: number;
  endSec: number;
  action: string;
  camera: string;
  expression: string;
}

export interface MotionScriptNodeConfig {
  subject: string;
  style: string;
  pacing: MotionPacing;
  beats: MotionScriptBeat[];
}

export interface MediaNodeConfig {
  mediaPaths: string[];
  mode: "single" | "list";
  placeholderFilenames?: string[];
}

export interface ImageGenNodeConfig {
  prompt: string;
  model: string;
  aspectRatio: string;
  resolution: ImageResolution;
  thinkingLevel: ThinkingLevel;
  count: number;
  autoTranslatePrompt: boolean;
}

export interface VideoGenNodeConfig {
  prompt: string;
  musicPrompt?: string;
  videoMode: VideoMode;
  model: string;
  aspectRatio: "16:9" | "9:16" | string;
  resolution: VideoResolution;
  duration: number;
  count: number;
  autoTranslatePrompt: boolean;
}

export interface PickerNodeConfig {
  pauseForSelection: boolean;
  selectedIndices: number[];
}

export interface FrameExtractNodeConfig {
  mode: "first" | "last" | "percent";
  percent: number;
}

export type VideoConcatTransition = "none" | "fade" | "fadeblack";

export interface VideoConcatNodeConfig {
  slots: string[];
  transition: VideoConcatTransition;
  transitionDuration: number;
  bgmPath?: string;
  bgmPlaceholderFilename?: string;
  bgmVolume?: number;
  muteOriginalAudio?: boolean;
  bgmFadeOut?: number;
}

export interface OutputNodeConfig {
  label: string;
}

export interface BgmGenNodeConfig {
  prompt: string;
  durationSec: number;
  instrumental: boolean;
  tags: string;
  seed: number | null;
}

export interface VideoUpscaleNodeConfig {
  scale: 2 | 4;
  modelPreset?: "general" | "anime";
  targetFps: "keep" | "24" | "30" | "60";
  interpolator?: "rife" | "minterpolate";
  denoise: number;
}

export interface VideoInputNodeConfig {
  videoPath: string;
  precompress: boolean;
  targetResolution: "480p" | "720p" | "original";
  maxFps: number;
  placeholderFilename?: string;
}

export type MotionTransferEngine = "wan22_animate" | "steadydancer";

export interface MotionTransferNodeConfig {
  engine?: MotionTransferEngine;
  prompt?: string;
  mode: "move" | "mix";
  resolution: "480p" | "720p";
  steps: number;
  poseStrengthSpatial?: number;
  poseStrengthTemporal?: number;
  faceStrength?: number;
  stylePreset?: "general" | "anime";
  poseSmooth?: boolean;
  retargetPose?: boolean;
  maskExpandPx?: number;
  useRelightLora?: boolean;
  autoSplit?: boolean;
  maxSegmentSec?: number;
  segmentOverlapSec?: number;
  sceneThreshold?: number;
  preserveAudio?: boolean;
  precompress: boolean;
  seed: number | null;
}

export interface SfxGenNodeConfig {
  prompt: string;
  alignment: "frame_sync" | "ambient";
  durationSec: number | null;
  seed: number | null;
}

export interface TtsLipsyncNodeConfig {
  text: string;
  voicePreset: string;
  refAudioPath: string;
  refAudioPlaceholderFilename?: string;
  speed: number;
  seed: number | null;
}

export interface VideoMattingNodeConfig {
  mode: "matting" | "pose";
  backgroundColor: "transparent" | "green" | "black" | "white";
  refineEdges: boolean;
}

export type WorkflowNodeConfig =
  | PromptNodeConfig
  | TemplateNodeConfig
  | MotionScriptNodeConfig
  | MediaNodeConfig
  | ImageGenNodeConfig
  | VideoGenNodeConfig
  | PickerNodeConfig
  | FrameExtractNodeConfig
  | VideoConcatNodeConfig
  | OutputNodeConfig
  | BgmGenNodeConfig
  | VideoUpscaleNodeConfig
  | VideoInputNodeConfig
  | MotionTransferNodeConfig
  | SfxGenNodeConfig
  | TtsLipsyncNodeConfig
  | VideoMattingNodeConfig;

export interface WorkflowNodeData extends Record<string, unknown> {
  label?: string;
  config: WorkflowNodeConfig;
}

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  position: { x: number; y: number };
  data: WorkflowNodeData;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  isPreset: boolean;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  createdAt: string;
  updatedAt: string;
}

export interface ConfirmedSelection {
  selectedIndices: number[];
  selectedPaths: string[];
  candidatesFingerprint: string;
}

export interface WorkflowNodeRunState {
  status: WorkflowNodeRunStatus;
  cached?: boolean;
  fingerprint?: string;
  confirmedSelection?: ConfirmedSelection;
  jobId?: string;
  outputs?: Record<string, unknown>;
  progress?: number;
  progressMessage?: string;
  error?: string;
  errorCode?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  workflowName: string;
  projectId: string;
  granularity: RunGranularity;
  startNodeId: string | null;
  force: boolean;
  status: WorkflowRunStatus;
  waitingNodeId: string | null;
  error: string;
  errorCode: string | null;
  nodeStates: Record<string, WorkflowNodeRunState>;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowGraphSnapshot {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface WorkflowRuntimeContextValue {
  activeRun: WorkflowRun | null;
  previewCache: Record<string, MediaPreviewEntry>;
  modelsState: ModelsState | null;
  remoteHealth?: RemoteHealthSnapshot | null;
  isPreset: boolean;
  busyRun: boolean;
  busyUpload: boolean;
  onUpdateNodeConfig: (nodeId: string, updater: (prev: Record<string, unknown>) => Record<string, unknown>) => void;
  onUpdateNodeLabel: (nodeId: string, label: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onRunFromNode: (nodeId: string, granularity: "node" | "from_node") => void;
  onResumePicker: (nodeId: string, selectedIndices: number[], selectedPaths: string[]) => void;
  onUploadMediaToNode: (nodeId: string, file: File) => void;
  onBrowseVideoFile: (nodeId: string) => void;
  onOpenGalleryPicker: (nodeId: string) => void;
  onOpenLightbox: (filePath: string, jobId?: string) => void;
  onSaveMediaCopy: (filePath: string) => void;
  onEnsurePreview: (filePath: string, isVideo?: boolean) => void;
}
