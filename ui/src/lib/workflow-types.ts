import type {
  ImageResolution,
  MediaPreviewEntry,
  ModelsState,
  ThinkingLevel,
  VideoMode,
  VideoResolution,
} from "./studio-types";

export type PortType = "text" | "image" | "images" | "video";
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
  | "output";

export type WorkflowRunStatus =
  | "queued"
  | "running"
  | "waiting_input"
  | "completed"
  | "failed"
  | "cancelled";

export type WorkflowNodeRunStatus =
  | "pending"
  | "running"
  | "waiting_input"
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
  | OutputNodeConfig;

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
  onOpenGalleryPicker: (nodeId: string) => void;
  onOpenLightbox: (filePath: string, jobId?: string) => void;
  onSaveMediaCopy: (filePath: string) => void;
  onEnsurePreview: (filePath: string, isVideo?: boolean) => void;
}
