export type AuthStatus = "unknown" | "logged_out" | "logged_in" | "needs_attention";

export interface AuthState {
  status: AuthStatus;
  accountHint: string;
  lastVerifiedAt: string | null;
  notes: string;
}

export interface Project {
  id: string;
  title: string;
}

export interface AccountState {
  email: string;
  displayName: string;
  avatarDataUrl?: string;
  avatarRingDataUrl?: string;
  credits: number | null;
  creditsResetAt: string | null;
  recaptchaReady: boolean | null;
  activeProjectId: string;
  activeProjectTitle?: string;
  projects?: Project[];
  lastSyncedAt: string | null;
  lastError: string;
}

export type JobMode = "image" | "video";
export type VideoMode = "frames" | "ingredients";
export type ThinkingLevel = "low" | "medium" | "high";
export type ImageResolution = "1k" | "2k";
export type VideoResolution = "360p" | "720p";
export type UiLanguage = "zh-CN" | "en";
export type BatchActionKind = "download" | "delete" | null;
export type StudioView = "gallery" | "workflow";

export interface SyncProgress {
  active: boolean;
  stage: string;
  current: number;
  total: number;
  syncedCount: number;
  skippedCount: number;
  failedCount: number;
  percent: number;
  message: string;
}

export type BrowserRunMode = "headless" | "headed";
export type UpdateChannel = "stable" | "preview";

export interface RemoteHealthSnapshot {
  ok?: boolean;
  gpuName?: string;
  vramTotalGb?: number;
  vramFreeGb?: number;
  uptimeSec?: number;
  idleTimeoutSec?: number;
  idleRemainingSec?: number;
  maxSessionSec?: number;
  capabilities?: string[];
  minimaxH3HardwareOk?: boolean;
  systemRamGb?: number;
  activeJobId?: string | null;
}

export interface RemoteLedgerState {
  monthKey: string;
  estimatedCuUsed: number;
  totalRuntimeSec: number;
  lastGpuName: string;
  lastHealth: RemoteHealthSnapshot | null;
  lastCheckedAt: string | null;
  lastShutdownAt: string | null;
}

export interface StudioSettings {
  flowUrl: string;
  proxyServer: string;
  chromeExecutablePath?: string;
  compressLargeReferenceImages?: boolean;
  defaultMode: JobMode;
  defaultImageModel: string;
  defaultVideoModel: string;
  defaultAspectRatio: string;
  defaultDuration: number;
  defaultResolution: string;
  defaultCount: number;
  maxCreditsPerJob: number | null;
  maxCreditsPerRun?: number | null;
  minCreditsReserve?: number;
  autoTranslatePrompt: boolean;
  language?: UiLanguage;
  browserMode?: BrowserRunMode;
  jobCooldownSec?: number;
  updateChannel?: UpdateChannel;
  previewBranch?: string;
  autoCheckUpdates?: boolean;
  dismissedUpdateKey?: string;
  outputDir: string;
  remoteWorkerUrl?: string;
  remoteWorkerTokenSet?: boolean;
  remoteWorkerTokenMask?: string;
  remoteWorkerAllowedGpus?: string[];
  remoteWorkerMonthlyCuCap?: number;
  remoteWorkerIdleTimeoutMin?: number;
  remoteWorkerMaxSessionMin?: number;
  remoteWorkerReleaseAfterRun?: boolean;
}

export type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface JobProgress {
  stage: string;
  percent: number;
  message: string;
}

export interface JobOutput {
  path: string;
  filename?: string;
  mimeType?: string;
  exists?: boolean;
  bytes?: number;
}

export interface Job {
  id: string;
  mode: JobMode;
  videoMode?: VideoMode | "";
  prompt: string;
  optimizedPrompt?: string;
  model?: string;
  aspectRatio?: string;
  duration?: number;
  resolution?: string;
  thinkingLevel?: ThinkingLevel | "";
  count?: number;
  referenceImagePath?: string;
  referenceImagePaths?: string[];
  endFramePath?: string;
  projectId?: string;
  workflowId?: string;
  workflowRunId?: string;
  nodeId?: string;
  workflowFinalOutput?: boolean;
  maxCredits?: number | null;
  autoTranslatePrompt?: boolean;
  status: JobStatus;
  progress?: JobProgress;
  creditsCost?: number;
  mediaIds?: string[];
  outputs?: JobOutput[];
  error?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ModelOption {
  id: string;
  label: string;
  name?: string;
  displayName?: string;
  mode?: JobMode;
  isDefault?: boolean;
  videoModes?: VideoMode[];
  aspectRatios?: string[];
  resolutions?: string[];
  defaultResolution?: string;
  thinkingLevels?: ThinkingLevel[];
  defaultThinkingLevel?: ThinkingLevel;
  durationControl?: "slider" | "tabs" | "none";
  durations?: number[];
  defaultDuration?: number;
  maxCount?: number;
  capabilities?: string[];
}

export interface ModelsState {
  image?: Array<string | Partial<ModelOption>>;
  video?: Array<string | Partial<ModelOption>>;
  defaults?: {
    image?: string;
    video?: string;
  };
}

export type StudioNotice =
  | string
  | {
      text?: string;
      isWarn?: boolean;
    }
  | null;

export interface PluginInfo {
  name?: string;
  displayName?: string;
  version: string;
  repository?: string;
  repoSlug?: string;
  isGitRepo?: boolean;
  gitBranch?: string;
  localCommit?: string;
  localCommitShort?: string;
}

export interface PluginUpdateResult {
  ok?: boolean;
  checkedAt?: string;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  hasVersionUpdate?: boolean;
  hasCommitUpdate?: boolean;
  hasBranchSwitch?: boolean;
  updateSource?: "release" | "branch" | "preview";
  updateChannel?: UpdateChannel;
  targetBranch?: string;
  defaultBranch?: string;
  releaseUrl?: string;
  releaseNotes?: string;
  repository?: string;
  isGitRepo?: boolean;
  gitBranch?: string;
  localCommitShort?: string;
  remoteCommitShort?: string;
  updateKey?: string;
  dismissed?: boolean;
  cached?: boolean;
  skipped?: boolean;
  reason?: string;
  error?: string;
  appliedMessage?: string;
  needsReload?: boolean;
}

export interface StudioState {
  auth: AuthState;
  account: AccountState;
  settings: StudioSettings;
  remoteLedger?: RemoteLedgerState;
  jobs: Job[];
  models: ModelsState | null;
  pluginInfo?: PluginInfo | null;
  cachedUpdate?: PluginUpdateResult | null;
  syncProgress?: SyncProgress | null;
  outputDir: string;
  dataDir?: string;
  focusJobId?: string | null;
  view?: StudioView;
  workflowId?: string;
  notice?: StudioNotice;
}

export type FilterView = "all" | "image" | "video" | "queue";

export interface DraftState {
  mode: JobMode;
  videoMode: VideoMode;
  prompt: string;
  model: string;
  aspectRatio: string;
  count: string;
  duration: string;
  resolution: string;
  imageResolution: ImageResolution;
  thinkingLevel: ThinkingLevel;
  refPathInput: string;
  referenceImagePaths: string[];
  endFramePath: string;
  autoTranslatePrompt: boolean;
}

export interface DraftSettingsState {
  proxyServer: string;
  flowUrl: string;
  chromeExecutablePath: string;
  compressLargeReferenceImages: boolean;
  outputDir: string;
  defaultImageModel: string;
  defaultVideoModel: string;
  language: UiLanguage;
  browserMode: BrowserRunMode;
  jobCooldownSec: string;
  updateChannel: UpdateChannel;
  previewBranch: string;
  autoCheckUpdates: boolean;
  maxCreditsPerRun: string;
  minCreditsReserve: string;
  remoteWorkerUrl: string;
  remoteWorkerToken: string;
  remoteWorkerTokenDirty: boolean;
  remoteWorkerTokenCleared?: boolean;
  remoteWorkerTokenSet: boolean;
  remoteWorkerTokenMask: string;
  remoteWorkerAllowedGpus: string;
  remoteWorkerMonthlyCuCap: string;
  remoteWorkerIdleTimeoutMin: string;
  remoteWorkerMaxSessionMin: string;
  remoteWorkerReleaseAfterRun: boolean;
}

export interface DirShortcut {
  label: string;
  path: string;
}

export interface DirEntry {
  name: string;
  path: string;
}

export interface DirFileEntry {
  name: string;
  path: string;
  size: number;
}

export interface DirListing {
  currentPath: string;
  parentPath: string | null;
  shortcuts: DirShortcut[];
  directories: DirEntry[];
  files?: DirFileEntry[];
}

export interface DirBrowserState extends DirListing {
  open: boolean;
  loading: boolean;
  autoSave: boolean;
  mode: "outputDir" | "download" | "videoFile" | "executableFile";
  downloadPaths: string[];
  selectedFilePath?: string;
  targetNodeId?: string;
  newFolderName: string;
  error: string;
}

export interface MediaPreviewEntry {
  loading?: boolean;
  previewable: boolean;
  dataUrl: string | null;
  posterDataUrl?: string | null;
  streamUrl?: string | null;
  streamFailed?: boolean;
  mimeType?: string;
  size?: number;
  reason?: string;
  error?: string;
}

export interface SelectedMediaItem {
  path: string;
  jobId: string;
}

export interface LightboxMedia {
  path: string;
  filename: string;
  mimeType: string;
  jobId: string;
  exists: boolean;
}

export type AlertLevel = "info" | "ok" | "warn" | "err";

export interface ResolvedAlert {
  text: string;
  level: AlertLevel;
  kind: "manual" | "notice" | "state";
  sig?: string;
}

export interface ConfirmModalConfig {
  title: string;
  message: string;
  confirmText?: string;
  checkboxLabel?: string;
  checkboxDefaultChecked?: boolean;
  onConfirm: (checked?: boolean) => void | Promise<void>;
}
