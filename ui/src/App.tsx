import * as React from "react";
import { MotionConfig } from "motion/react";
import type { App as McpApp } from "@modelcontextprotocol/ext-apps";
import {
  callServerTool,
  createStudioApp,
  extractToolError,
  openExternalUrl,
  sendChatMessage,
  toggleAuxPane,
  updateModelContext,
} from "./lib/mcp-client";
import {
  basenameOf,
  computeFilterCounts,
  DEFAULT_STUDIO_STATE,
  filterJobsByProject,
  formatCredits,
  getGalleryMediaSequence,
  getModelsForMode,
  getVideoDurationControlKind,
  hasActiveJobs,
  INITIAL_DRAFT,
  MAX_UPLOAD_BYTES,
  normalizeDurationForModel,
  PREVIEW_CONCURRENCY,
  pruneSelectedMediaMap,
  resolveActiveAlert,
  resolveActiveFilterForFocusJob,
  resolveImagePreviewSrc,
  resolvePlayableAudioSrc,
  resolvePlayableVideoSrc,
  resolveVideoPosterSrc,
  sanitizeModelChoice,
  supportsImageResolution,
  supportsThinkingLevel,
  supportsVideoResolution,
} from "./lib/studio-utils";
import {
  MAX_IMAGE_CACHE_ENTRIES,
  releaseVideoDataUrls,
  setPreviewCacheEntry,
} from "./lib/preview-cache";
import {
  I18N_MESSAGES,
  I18nProvider,
  loadInitialLanguage,
  normalizeLanguage,
  persistLanguage,
  translate,
} from "./lib/i18n";
import type {
  AlertLevel,
  BatchActionKind,
  ConfirmModalConfig,
  DirBrowserState,
  DraftSettingsState,
  DraftState,
  FilterView,
  ImageResolution,
  Job,
  JobMode,
  LightboxMedia,
  MediaPreviewEntry,
  ModelsState,
  PluginInfo,
  PluginUpdateResult,
  RemoteHealthSnapshot,
  RemoteLedgerState,
  ResolvedAlert,
  SelectedMediaItem,
  StudioState,
  StudioView,
  SyncProgress,
  ThinkingLevel,
  UiLanguage,
  VideoMode,
} from "./lib/studio-types";
import type {
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowNode,
  WorkflowRun,
} from "./lib/workflow-types";
import {
  buildWorkflowModelContextPayload,
  createEmptyDraftWorkflow,
  createWorkflowNode,
  isAudioPath,
  isVideoPath,
  sanitizeWorkflowFilename,
} from "./lib/workflow-utils";
import {
  applyInitialHostContext,
  applyLiveHostContextChange,
  initializePreConnectTheme,
  subscribeThemeChange,
  toggleManualTheme,
  type ThemeMode,
} from "./lib/theme";
import { cn } from "./lib/cn";
import { AmbientShader } from "./components/ui/ambient-shader";
import { Topbar } from "./components/studio/Topbar";
import { Sidebar } from "./components/studio/Sidebar";
import { MainStage } from "./components/studio/MainStage";
import { GalleryWorkflowBridgeContext } from "./components/studio/GalleryCard";
import { ToastAlert } from "./components/studio/ToastAlert";
import { ComposerDock } from "./components/studio/ComposerDock";
import { AuthModal } from "./components/studio/AuthModal";
import { SettingsModal, type SettingsTabId } from "./components/studio/SettingsModal";
import { UpdateBanner, computeClientUpdateKey } from "./components/studio/UpdateBanner";
import { DirBrowserModal } from "./components/studio/DirBrowserModal";
import { PromptModal } from "./components/studio/PromptModal";
import { CreateProjectModal } from "./components/studio/CreateProjectModal";
import { LightboxModal } from "./components/studio/LightboxModal";
import { ConfirmModal } from "./components/studio/ConfirmModal";
import { WorkflowWorkspace } from "./components/workflow/WorkflowWorkspace";
import { WorkflowPresetsModal } from "./components/workflow/WorkflowPresetsModal";
import { WorkflowGalleryPickerModal } from "./components/workflow/WorkflowGalleryPickerModal";
import {
  AiDirectorModal,
  buildAiDirectorMessage,
  type AiDirectorRequest,
} from "./components/workflow/AiDirectorModal";

const INITIAL_DIR_BROWSER: DirBrowserState = {
  open: false,
  loading: false,
  autoSave: false,
  mode: "outputDir",
  downloadPaths: [],
  currentPath: "",
  parentPath: null,
  shortcuts: [],
  directories: [],
  files: [],
  selectedFilePath: "",
  targetNodeId: "",
  newFolderName: "",
  error: "",
};

function buildDraftSettingsFromState(s: StudioState, fallbackLang: UiLanguage): DraftSettingsState {
  const st = s.settings || DEFAULT_STUDIO_STATE.settings;
  const maxCreditsPerRun =
    st.maxCreditsPerRun !== null && st.maxCreditsPerRun !== undefined && Number.isFinite(Number(st.maxCreditsPerRun))
      ? String(Math.max(0, Math.round(Number(st.maxCreditsPerRun))))
      : "";
  const minCreditsReserve = String(
    Number.isFinite(Number(st.minCreditsReserve))
      ? Math.max(0, Math.round(Number(st.minCreditsReserve)))
      : 50
  );
  const allowedGpus = Array.isArray(st.remoteWorkerAllowedGpus)
    ? st.remoteWorkerAllowedGpus.join(", ")
    : "L4, T4";
  return {
    proxyServer: st.proxyServer || "",
    flowUrl: st.flowUrl || "https://flow.google.com",
    chromeExecutablePath: st.chromeExecutablePath || "",
    compressLargeReferenceImages: st.compressLargeReferenceImages !== false,
    outputDir: s.outputDir || st.outputDir || "",
    defaultImageModel: st.defaultImageModel || "Nano Banana 3",
    defaultVideoModel: st.defaultVideoModel || "Omni 1.2 Flash",
    language: normalizeLanguage(st.language || fallbackLang),
    browserMode: st.browserMode === "headed" ? "headed" : "headless",
    jobCooldownSec: String(
      Number.isFinite(Number(st.jobCooldownSec))
        ? Math.max(0, Math.min(60, Math.round(Number(st.jobCooldownSec))))
        : 10
    ),
    updateChannel: st.updateChannel === "preview" ? "preview" : "stable",
    previewBranch: st.previewBranch || "alpha",
    autoCheckUpdates: st.autoCheckUpdates !== false,
    maxCreditsPerRun,
    minCreditsReserve,
    remoteWorkerUrl: st.remoteWorkerUrl || "",
    remoteWorkerToken: "",
    remoteWorkerTokenDirty: false,
    remoteWorkerTokenCleared: false,
    remoteWorkerTokenSet: Boolean(st.remoteWorkerTokenSet),
    remoteWorkerTokenMask: st.remoteWorkerTokenMask || "",
    remoteWorkerAllowedGpus: allowedGpus,
    remoteWorkerMonthlyCuCap: String(
      Number.isFinite(Number(st.remoteWorkerMonthlyCuCap))
        ? Math.max(1, Math.min(2000, Math.round(Number(st.remoteWorkerMonthlyCuCap))))
        : 160
    ),
    remoteWorkerIdleTimeoutMin: String(
      Number.isFinite(Number(st.remoteWorkerIdleTimeoutMin))
        ? Math.max(1, Math.min(120, Math.round(Number(st.remoteWorkerIdleTimeoutMin))))
        : 15
    ),
    remoteWorkerMaxSessionMin: String(
      Number.isFinite(Number(st.remoteWorkerMaxSessionMin))
        ? Math.max(5, Math.min(240, Math.round(Number(st.remoteWorkerMaxSessionMin))))
        : 60
    ),
    remoteWorkerReleaseAfterRun: Boolean(st.remoteWorkerReleaseAfterRun),
  };
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback to hidden textarea copy below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function mergeStudioState(prev: StudioState, incoming: Record<string, unknown>): StudioState {
  const data = (
    incoming.state && typeof incoming.state === "object"
      ? incoming.state
      : incoming
  ) as Partial<StudioState>;

  const incomingPluginInfo =
    (incoming.pluginInfo as PluginInfo | null | undefined) ||
    (data.pluginInfo as PluginInfo | null | undefined);
  const incomingSyncProgress =
    (incoming.syncProgress as SyncProgress | null | undefined) ||
    (data.syncProgress as SyncProgress | null | undefined);

  return {
    ...prev,
    ...data,
    auth: { ...prev.auth, ...(data.auth || {}) },
    account: { ...prev.account, ...(data.account || {}) },
    settings: { ...prev.settings, ...(data.settings || {}) },
    remoteLedger: data.remoteLedger
      ? { ...(prev.remoteLedger || DEFAULT_STUDIO_STATE.remoteLedger!), ...data.remoteLedger }
      : prev.remoteLedger,
    jobs: Array.isArray(data.jobs) ? data.jobs : prev.jobs,
    models: (data.models as ModelsState | null | undefined) || prev.models,
    pluginInfo: incomingPluginInfo || prev.pluginInfo || null,
    syncProgress: incomingSyncProgress !== undefined ? incomingSyncProgress : prev.syncProgress || null,
  };
}

export const App: React.FC = () => {
  const [theme, setTheme] = React.useState<ThemeMode>(() => initializePreConnectTheme());
  const [state, setState] = React.useState<StudioState>(DEFAULT_STUDIO_STATE);
  const [activeView, setActiveView] = React.useState<StudioView>("gallery");
  const [activeFilter, setActiveFilter] = React.useState<FilterView>("all");
  const [hideFailedJobs, setHideFailedJobs] = React.useState(false);
  const [hideWorkflowSteps, setHideWorkflowSteps] = React.useState(false);
  const [busyClearFailed, setBusyClearFailed] = React.useState(false);
  const [isNarrow, setIsNarrow] = React.useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false
  );
  const [sidebarCollapsedWide, setSidebarCollapsedWide] = React.useState(false);
  const [sidebarOpenNarrow, setSidebarOpenNarrow] = React.useState(false);

  const [workflows, setWorkflows] = React.useState<WorkflowDefinition[]>([]);
  const [presets, setPresets] = React.useState<WorkflowDefinition[]>([]);
  const [activeWorkflow, setActiveWorkflow] = React.useState<WorkflowDefinition>(() =>
    createEmptyDraftWorkflow(loadInitialLanguage())
  );
  const [workflowRevision, setWorkflowRevision] = React.useState(0);
  const [isWorkflowDirty, setIsWorkflowDirty] = React.useState(false);
  const [activeWorkflowRun, setActiveWorkflowRun] = React.useState<WorkflowRun | null>(null);
  const [busyWorkflowSave, setBusyWorkflowSave] = React.useState(false);
  const [busyWorkflowRun, setBusyWorkflowRun] = React.useState(false);
  const [presetsModalOpen, setPresetsModalOpen] = React.useState(false);
  const [showAiDirectorModal, setShowAiDirectorModal] = React.useState(false);
  const [busyAiDirector, setBusyAiDirector] = React.useState(false);
  const busyAiDirectorRef = React.useRef(false);
  const [galleryPickerNodeId, setGalleryPickerNodeId] = React.useState<string | null>(null);
  const [canUpdateModelContext, setCanUpdateModelContext] = React.useState(false);
  const [canSendMessage, setCanSendMessage] = React.useState(false);
  const [selectedWorkflowNodeIds, setSelectedWorkflowNodeIds] = React.useState<string[]>([]);
  const [contextSyncedToAi, setContextSyncedToAi] = React.useState(false);
  const [externalWorkflowUpdate, setExternalWorkflowUpdate] =
    React.useState<WorkflowDefinition | null>(null);

  const [showAuthDrawer, setShowAuthDrawer] = React.useState(false);
  const [showSettingsDrawer, setShowSettingsDrawer] = React.useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = React.useState<SettingsTabId>("general");
  const [activePopover, setActivePopover] = React.useState<"params" | "refs" | null>(null);
  const [promptModalJobId, setPromptModalJobId] = React.useState<string | null>(null);
  const [confirmModal, setConfirmModal] = React.useState<ConfirmModalConfig | null>(null);
  const [createProjectModalOpen, setCreateProjectModalOpen] = React.useState(false);
  const [newProjectTitleDraft, setNewProjectTitleDraft] = React.useState("");
  const [lightboxMedia, setLightboxMedia] = React.useState<LightboxMedia | null>(null);
  const [lightboxSaveCopyDraft, setLightboxSaveCopyDraft] = React.useState("");
  const [dirBrowser, setDirBrowser] = React.useState<DirBrowserState>(INITIAL_DIR_BROWSER);

  const [multiSelectMode, setMultiSelectMode] = React.useState(false);
  const [selectedMediaMap, setSelectedMediaMap] = React.useState<
    Map<string, SelectedMediaItem>
  >(() => new Map());

  const [busyGenerate, setBusyGenerate] = React.useState(false);
  const [busyAuth, setBusyAuth] = React.useState(false);
  const [busyCredits, setBusyCredits] = React.useState(false);
  const [busySettings, setBusySettings] = React.useState(false);
  const [busyRemoteCheck, setBusyRemoteCheck] = React.useState(false);
  const [busyRemoteShutdown, setBusyRemoteShutdown] = React.useState(false);
  const [remoteHealth, setRemoteHealth] = React.useState<RemoteHealthSnapshot | null>(null);
  const [remoteTestMeta, setRemoteTestMeta] = React.useState<{
    gpuAllowed?: boolean;
    cuGuardOk?: boolean;
    warnings?: string[];
  } | null>(null);
  const [busyUpdateCheck, setBusyUpdateCheck] = React.useState(false);
  const [busyUpdateApply, setBusyUpdateApply] = React.useState(false);
  const [updateResult, setUpdateResult] = React.useState<PluginUpdateResult | null>(null);
  const [dismissedUpdateKeyLocal, setDismissedUpdateKeyLocal] = React.useState<string | null>(null);
  const [appliedBannerDismissed, setAppliedBannerDismissed] = React.useState(false);
  const [busyUpload, setBusyUpload] = React.useState(false);
  const [busyProject, setBusyProject] = React.useState(false);
  const [busySyncMedia, setBusySyncMedia] = React.useState(false);
  const [syncProgress, setSyncProgress] = React.useState<SyncProgress | null>(null);
  const [busyBatchAction, setBusyBatchAction] = React.useState<BatchActionKind>(null);
  const [deletingMediaMap, setDeletingMediaMap] = React.useState<
    Record<string, "local" | "remote">
  >({});
  const [retryingJobIds, setRetryingJobIds] = React.useState<Record<string, boolean>>({});
  const [language, setLanguage] = React.useState<UiLanguage>(() => loadInitialLanguage());

  const [bannerMessage, setBannerMessage] = React.useState<{
    text: string;
    level: AlertLevel;
  } | null>(null);
  const [dismissedNoticeText, setDismissedNoticeText] = React.useState("");
  const [dismissedStateSignature, setDismissedStateSignature] = React.useState("");

  const [draft, setDraft] = React.useState<DraftState>(INITIAL_DRAFT);
  const [draftSettings, setDraftSettings] = React.useState<DraftSettingsState>(() =>
    buildDraftSettingsFromState(DEFAULT_STUDIO_STATE, loadInitialLanguage())
  );

  const [previewCache, setPreviewCache] = React.useState<
    Record<string, MediaPreviewEntry>
  >({});

  // Refs for async access & avoiding stale closures
  const appRef = React.useRef<McpApp | null>(null);
  const canOpenLinkRef = React.useRef(false);
  const stateRef = React.useRef(state);
  stateRef.current = state;
  const languageRef = React.useRef(language);
  languageRef.current = language;
  const activeFilterRef = React.useRef(activeFilter);
  activeFilterRef.current = activeFilter;
  const isNarrowRef = React.useRef(isNarrow);
  isNarrowRef.current = isNarrow;
  const showAuthDrawerRef = React.useRef(showAuthDrawer);
  showAuthDrawerRef.current = showAuthDrawer;
  const showSettingsDrawerRef = React.useRef(showSettingsDrawer);
  showSettingsDrawerRef.current = showSettingsDrawer;
  const authDrawerToggledByUserRef = React.useRef(false);
  const formInitializedRef = React.useRef(false);
  const busyAuthRef = React.useRef(busyAuth);
  busyAuthRef.current = busyAuth;
  const knownJobStatusesRef = React.useRef<Map<string, string>>(new Map());
  const autoProjectSyncDoneRef = React.useRef(false);
  const autoUpdateCheckedRef = React.useRef(false);
  const pendingDismissKeyRef = React.useRef<string>("");
  const updateResultRef = React.useRef<PluginUpdateResult | null>(null);
  updateResultRef.current = updateResult;
  const syncPollTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const workflowPollTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const revisionWatchTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const revisionCheckInFlightRef = React.useRef(false);
  const revisionsRef = React.useRef<{
    state: number | null;
    workflows: number | null;
    runs: number | null;
  }>({ state: null, workflows: null, runs: null });
  const toastTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const promptInputRef = React.useRef<HTMLTextAreaElement | null>(null);
  const workflowsRef = React.useRef(workflows);
  workflowsRef.current = workflows;
  const presetsRef = React.useRef(presets);
  presetsRef.current = presets;
  const activeWorkflowRef = React.useRef(activeWorkflow);
  activeWorkflowRef.current = activeWorkflow;
  const isWorkflowDirtyRef = React.useRef(isWorkflowDirty);
  isWorkflowDirtyRef.current = isWorkflowDirty;
  const activeWorkflowRunRef = React.useRef(activeWorkflowRun);
  activeWorkflowRunRef.current = activeWorkflowRun;
  const activeViewRef = React.useRef(activeView);
  activeViewRef.current = activeView;
  const latestRunReqIdRef = React.useRef(0);
  const workflowLoadSeqRef = React.useRef(0);
  const dismissedExternalVersionRef = React.useRef<string>("");
  const canUpdateModelContextRef = React.useRef(canUpdateModelContext);
  canUpdateModelContextRef.current = canUpdateModelContext;
  const canSendMessageRef = React.useRef(canSendMessage);
  canSendMessageRef.current = canSendMessage;
  const selectedWorkflowNodeIdsRef = React.useRef<string[]>(selectedWorkflowNodeIds);
  selectedWorkflowNodeIdsRef.current = selectedWorkflowNodeIds;
  const contextSyncedToAiRef = React.useRef(contextSyncedToAi);
  contextSyncedToAiRef.current = contextSyncedToAi;
  const contextPinnedToAiRef = React.useRef(false);
  const contextSyncSeqRef = React.useRef(0);
  const contextSyncInFlightRef = React.useRef(0);
  const lastContextSignatureRef = React.useRef<string>("");
  const contextSyncTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const previewCacheRef = React.useRef(previewCache);
  previewCacheRef.current = previewCache;
  const lightboxMediaRef = React.useRef(lightboxMedia);
  lightboxMediaRef.current = lightboxMedia;
  const draftRef = React.useRef(draft);
  draftRef.current = draft;
  const visiblePreviewPathsRef = React.useRef<Set<string>>(new Set());
  const pendingPreviewPathsRef = React.useRef<Set<string>>(new Set());
  const previewQueueRef = React.useRef<Array<{ path: string; isVideo: boolean; force?: boolean }>>([]);
  const activePreviewWorkersRef = React.useRef(0);

  const getPinnedPreviewPaths = React.useCallback((): Set<string> => {
    const pinned = new Set<string>();
    const lbPath = lightboxMediaRef.current?.path;
    if (lbPath) pinned.add(lbPath);
    for (const p of visiblePreviewPathsRef.current) {
      if (p) pinned.add(p);
    }
    const curDraft = draftRef.current;
    for (const p of curDraft.referenceImagePaths || []) {
      if (p) pinned.add(p);
    }
    if (curDraft.endFramePath) {
      pinned.add(curDraft.endFramePath);
    }
    return pinned;
  }, []);

  const closeLightbox = React.useCallback(() => {
    setLightboxMedia(null);
    setPreviewCache((prev) => releaseVideoDataUrls(prev));
  }, []);

  const setBanner = React.useCallback((text: string | null, level: AlertLevel = "info") => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    if (!text) {
      setBannerMessage(null);
      return;
    }
    setBannerMessage({ text: String(text), level });
    if (level === "info" || level === "ok") {
      toastTimerRef.current = setTimeout(() => {
        setBannerMessage(null);
        toastTimerRef.current = null;
      }, 3800);
    } else if (level === "warn") {
      toastTimerRef.current = setTimeout(() => {
        setBannerMessage(null);
        toastTimerRef.current = null;
      }, 6000);
    }
  }, []);

  const stopWorkflowPolling = React.useCallback(() => {
    if (workflowPollTimerRef.current) {
      clearInterval(workflowPollTimerRef.current);
      workflowPollTimerRef.current = null;
    }
  }, []);

  const stopPolling = React.useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const stopRevisionWatch = React.useCallback(() => {
    if (revisionWatchTimerRef.current) {
      clearInterval(revisionWatchTimerRef.current);
      revisionWatchTimerRef.current = null;
    }
  }, []);

  const stopAllPolling = React.useCallback(() => {
    stopPolling();
    stopWorkflowPolling();
    stopRevisionWatch();
  }, [stopPolling, stopWorkflowPolling, stopRevisionWatch]);

  const runPreviewWorker = React.useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    while (previewQueueRef.current.length > 0) {
      const nextItem = previewQueueRef.current.shift();
      if (!nextItem?.path) continue;
      const { path: filePath, isVideo, force } = nextItem;
      const existingBefore = previewCacheRef.current[filePath];
      if (
        !force &&
        !isVideo &&
        (resolveImagePreviewSrc(existingBefore) || resolveVideoPosterSrc(existingBefore))
      ) {
        pendingPreviewPathsRef.current.delete(filePath);
        continue;
      }
      setPreviewCache((prev) =>
        setPreviewCacheEntry(
          prev,
          filePath,
          {
            ...(prev[filePath] || {}),
            loading: true,
            previewable: Boolean(prev[filePath]?.previewable),
            dataUrl: prev[filePath]?.dataUrl ?? null,
          },
          { pinnedPaths: getPinnedPreviewPaths() }
        )
      );
      try {
        const args: Record<string, unknown> = { path: filePath };
        if (isVideo) args.includeVideoDataUrl = true;
        if (isAudioPath(filePath)) args.includeAudioDataUrl = true;
        const res = await callServerTool<MediaPreviewEntry>(app, "get_media_preview", args);
        const entry: MediaPreviewEntry = res.isError
          ? {
              previewable: false,
              dataUrl: null,
              error: extractToolError(res.raw, ""),
            }
          : res.data || { previewable: false, dataUrl: null };
        setPreviewCache((prev) => {
          const prevEntry = prev[filePath];
          const mergedEntry: MediaPreviewEntry = prevEntry?.streamFailed
            ? {
                ...entry,
                streamFailed: true,
                previewable: Boolean(entry.dataUrl || entry.posterDataUrl),
              }
            : entry;
          return setPreviewCacheEntry(prev, filePath, mergedEntry, {
            pinnedPaths: getPinnedPreviewPaths(),
          });
        });
      } catch {
        setPreviewCache((prev) =>
          setPreviewCacheEntry(
            prev,
            filePath,
            {
              ...(prev[filePath] || {}),
              loading: false,
              previewable: Boolean(prev[filePath]?.previewable),
              dataUrl: prev[filePath]?.dataUrl ?? null,
            },
            { pinnedPaths: getPinnedPreviewPaths() }
          )
        );
      } finally {
        pendingPreviewPathsRef.current.delete(filePath);
      }
    }
  }, [getPinnedPreviewPaths]);

  const pumpPreviewWorkers = React.useCallback(() => {
    while (
      activePreviewWorkersRef.current < PREVIEW_CONCURRENCY &&
      previewQueueRef.current.length > 0
    ) {
      activePreviewWorkersRef.current += 1;
      runPreviewWorker().finally(() => {
        activePreviewWorkersRef.current = Math.max(0, activePreviewWorkersRef.current - 1);
        if (
          previewQueueRef.current.length > 0 &&
          activePreviewWorkersRef.current < PREVIEW_CONCURRENCY
        ) {
          pumpPreviewWorkers();
        }
      });
    }
  }, [runPreviewWorker]);

  const enqueuePreviewPath = React.useCallback(
    (filePath: string, isVideo = false, options?: { force?: boolean }) => {
      if (!filePath || pendingPreviewPathsRef.current.has(filePath)) {
        return;
      }
      if (!options?.force && previewCacheRef.current[filePath]) {
        return;
      }
      pendingPreviewPathsRef.current.add(filePath);
      previewQueueRef.current.push({ path: filePath, isVideo, force: Boolean(options?.force) });
    },
    []
  );

  const prunePreviewQueue = React.useCallback(
    (allowedPaths: Set<string>) => {
      if (previewQueueRef.current.length === 0) return;
      const pinned = getPinnedPreviewPaths();
      const kept: Array<{ path: string; isVideo: boolean; force?: boolean }> = [];
      for (const item of previewQueueRef.current) {
        if (item.force || allowedPaths.has(item.path) || pinned.has(item.path)) {
          kept.push(item);
        } else {
          pendingPreviewPathsRef.current.delete(item.path);
        }
      }
      previewQueueRef.current = kept;
    },
    [getPinnedPreviewPaths]
  );

  const loadMissingImagePreviews = React.useCallback(
    (
      jobs: Job[],
      options?: {
        filter?: FilterView;
        maxItems?: number;
      }
    ) => {
      const filter = options?.filter ?? "all";
      const maxItems = Math.max(1, options?.maxItems ?? MAX_IMAGE_CACHE_ENTRIES);
      const targetImagePaths: string[] = [];
      const targetVideoPaths: string[] = [];
      const seen = new Set<string>();
      const allProjectPaths = new Set<string>();

      for (const job of jobs || []) {
        const outputs = Array.isArray(job.outputs) ? job.outputs : [];
        const slice = filter === "queue" ? outputs.slice(0, 4) : outputs;
        for (const out of slice) {
          if (out?.exists === false || !out?.path) continue;
          const isImg =
            Boolean(out.mimeType?.startsWith("image/")) ||
            (!out.mimeType && job.mode === "image");
          const isVid =
            Boolean(out.mimeType?.startsWith("video/")) ||
            (!out.mimeType && job.mode === "video");
          if (filter === "image" && !isImg) continue;
          if (filter === "video" && !isVid) continue;
          allProjectPaths.add(out.path);
          if (seen.has(out.path) || targetImagePaths.length + targetVideoPaths.length >= maxItems) {
            continue;
          }
          seen.add(out.path);
          if (isImg) {
            targetImagePaths.push(out.path);
          } else if (isVid) {
            targetVideoPaths.push(out.path);
          }
        }
      }

      prunePreviewQueue(allProjectPaths);

      for (const imgPath of targetImagePaths) {
        if (!previewCacheRef.current[imgPath]) {
          enqueuePreviewPath(imgPath, false);
        }
      }
      // Enqueue videos for lightweight poster thumbnail + localhost streamUrl only (NEVER eager video base64)
      for (const vp of targetVideoPaths) {
        if (!previewCacheRef.current[vp]) {
          enqueuePreviewPath(vp, false);
        }
      }
      pumpPreviewWorkers();
    },
    [enqueuePreviewPath, prunePreviewQueue, pumpPreviewWorkers]
  );

  const handleVisiblePathsChange = React.useCallback((visiblePaths: Set<string>) => {
    visiblePreviewPathsRef.current = visiblePaths;
  }, []);

  const handleEnsureGalleryPreview = React.useCallback(
    (filePath: string, isVideo = false) => {
      if (!filePath) return;
      enqueuePreviewPath(filePath, isVideo);
      pumpPreviewWorkers();
    },
    [enqueuePreviewPath, pumpPreviewWorkers]
  );

  const handlePreviewImageError = React.useCallback(
    (filePath: string) => {
      if (!filePath) return;
      const cur = previewCacheRef.current[filePath];
      if (!cur || cur.streamFailed || cur.loading) return;
      if (cur.dataUrl) return;
      setPreviewCache((prev) => {
        const entry = prev[filePath];
        if (!entry || entry.streamFailed) return prev;
        return setPreviewCacheEntry(
          prev,
          filePath,
          {
            ...entry,
            streamFailed: true,
            previewable: false,
          },
          { pinnedPaths: getPinnedPreviewPaths() }
        );
      });
      enqueuePreviewPath(filePath, false, { force: true });
      pumpPreviewWorkers();
    },
    [enqueuePreviewPath, getPinnedPreviewPaths, pumpPreviewWorkers]
  );

  const loadLatestRunForWorkflow = React.useCallback(async (workflowId: string) => {
    const reqId = ++latestRunReqIdRef.current;
    const app = appRef.current;
    if (!app || !workflowId) {
      setActiveWorkflowRun(null);
      return;
    }
    if (
      activeWorkflowRunRef.current?.workflowId &&
      activeWorkflowRunRef.current.workflowId !== workflowId
    ) {
      setActiveWorkflowRun(null);
    }
    try {
      const res = await callServerTool<{ runs?: WorkflowRun[] }>(
        app,
        "list_workflow_runs",
        { workflowId, limit: 1 }
      );
      if (reqId !== latestRunReqIdRef.current) return;
      if (activeWorkflowRef.current?.id !== workflowId) {
        return;
      }
      if (res.ok && Array.isArray(res.data?.runs) && res.data.runs.length > 0) {
        setActiveWorkflowRun(res.data.runs[0]);
      } else {
        setActiveWorkflowRun(null);
      }
    } catch {
      // ignore optional workflow run fetch errors
    }
  }, []);

  const applyIncomingState = React.useCallback(
    (incoming: Record<string, unknown>) => {
      if (!incoming || typeof incoming !== "object") return;
      const raw = (
        incoming.state && typeof incoming.state === "object"
          ? incoming.state
          : incoming
      ) as Record<string, unknown>;

      const nextState = mergeStudioState(stateRef.current, raw);
      stateRef.current = nextState;
      setState(nextState);
      if (nextState.syncProgress) {
        setSyncProgress(nextState.syncProgress);
      }
      if (nextState.settings?.language) {
        const nextLang = normalizeLanguage(nextState.settings.language);
        setLanguage(nextLang);
        persistLanguage(nextLang);
      }

      // Detect active job completion/failure/cancel transitions
      const prevStatusSnapshot = knownJobStatusesRef.current;
      const nextStatusMap = new Map<string, string>();
      let transitionToast: { text: string; level: AlertLevel } | null = null;
      for (const job of nextState.jobs || []) {
        nextStatusMap.set(job.id, job.status);
        const oldStatus = prevStatusSnapshot.get(job.id);
        if (oldStatus === "queued" || oldStatus === "running") {
          if (job.status === "completed") {
            transitionToast = {
              text: `${job.mode === "video" ? "视频" : "图片"}生成完成，已保存至画廊`,
              level: "ok",
            };
          } else if (job.status === "failed") {
            transitionToast = {
              text: `生成失败：${job.error || "请查看任务详情"}`,
              level: "err",
            };
          } else if (job.status === "cancelled") {
            transitionToast = { text: `任务 ${job.id} 已取消`, level: "warn" };
          }
        }
      }
      knownJobStatusesRef.current = nextStatusMap;
      if (transitionToast) {
        setBanner(transitionToast.text, transitionToast.level);
      }

      if (typeof raw.focusJobId === "string" && raw.focusJobId) {
        const nextFilter = resolveActiveFilterForFocusJob(
          nextState.jobs || [],
          activeFilterRef.current,
          raw.focusJobId
        );
        if (nextFilter !== activeFilterRef.current) {
          activeFilterRef.current = nextFilter;
          setActiveFilter(nextFilter);
        }
      }

      // Switch view / active workflow ONLY when explicitly pushed (e.g. open_studio),
      // never during background get_state polling.
      if (raw.view === "gallery" || raw.view === "workflow") {
        setActiveView(raw.view);
      }
      if (typeof raw.workflowId === "string" && raw.workflowId.trim()) {
        const targetWfId = raw.workflowId.trim();
        const curWf = activeWorkflowRef.current;
        const isSameDirtyWorkflow = Boolean(
          curWf?.id && curWf.id === targetWfId && !curWf.isPreset && isWorkflowDirtyRef.current
        );
        const found =
          workflowsRef.current.find((w) => w.id === targetWfId) ||
          presetsRef.current.find((p) => p.id === targetWfId);
        const reqSeq = ++workflowLoadSeqRef.current;

        if (!isSameDirtyWorkflow && found) {
          setActiveWorkflow(structuredClone(found));
          setWorkflowRevision((r) => r + 1);
          setIsWorkflowDirty(false);
          setExternalWorkflowUpdate(null);
          dismissedExternalVersionRef.current = "";
          selectedWorkflowNodeIdsRef.current = [];
          setSelectedWorkflowNodeIds([]);
          loadLatestRunForWorkflow(targetWfId);
        }

        if (appRef.current && (!found || !found.isPreset)) {
          const baselineUpdatedAt = found?.updatedAt || (isSameDirtyWorkflow ? curWf.updatedAt : "");
          callServerTool<{ workflow?: WorkflowDefinition }>(
            appRef.current,
            "flow_get_workflow",
            { id: targetWfId }
          )
            .then((res) => {
              if (reqSeq !== workflowLoadSeqRef.current) return;
              if (!res.ok || !res.data?.workflow) return;
              const incomingWf = res.data.workflow;
              if (
                activeWorkflowRef.current?.id === targetWfId &&
                isWorkflowDirtyRef.current
              ) {
                if (incomingWf.updatedAt !== activeWorkflowRef.current.updatedAt) {
                  setExternalWorkflowUpdate(incomingWf);
                }
                return;
              }
              if (
                found &&
                activeWorkflowRef.current?.id === targetWfId &&
                incomingWf.updatedAt === baselineUpdatedAt
              ) {
                return;
              }
              setActiveWorkflow(incomingWf);
              setWorkflowRevision((r) => r + 1);
              setIsWorkflowDirty(false);
              setExternalWorkflowUpdate(null);
              dismissedExternalVersionRef.current = "";
              selectedWorkflowNodeIdsRef.current = [];
              setSelectedWorkflowNodeIds([]);
              loadLatestRunForWorkflow(incomingWf.id || targetWfId);
              if (!found) {
                void callServerTool<{ presets?: WorkflowDefinition[]; workflows?: WorkflowDefinition[] }>(
                  appRef.current!,
                  "flow_list_workflows",
                  {}
                ).then((listRes) => {
                  if (listRes.ok && listRes.data) {
                    if (Array.isArray(listRes.data.presets)) setPresets(listRes.data.presets);
                    if (Array.isArray(listRes.data.workflows)) setWorkflows(listRes.data.workflows);
                  }
                }).catch(() => {});
              }
            })
            .catch(() => {});
        }
      }

      if (!authDrawerToggledByUserRef.current) {
        setShowAuthDrawer(nextState.auth?.status !== "logged_in");
      } else if (
        nextState.auth?.status === "logged_in" &&
        showAuthDrawerRef.current &&
        busyAuthRef.current
      ) {
        setShowAuthDrawer(false);
      }

      if (!formInitializedRef.current) {
        formInitializedRef.current = true;
        const initMode: JobMode =
          nextState.settings.defaultMode === "video" ? "video" : "image";
        const initRatio =
          initMode === "video" &&
          !["16:9", "9:16"].includes(nextState.settings.defaultAspectRatio)
            ? "16:9"
            : nextState.settings.defaultAspectRatio || "16:9";
        const initModel =
          initMode === "video"
            ? nextState.settings.defaultVideoModel || "Omni 1.2 Flash"
            : nextState.settings.defaultImageModel || "Nano Banana 3";
        setDraft((prev) => ({
          ...prev,
          mode: initMode,
          videoMode: "frames",
          model: initModel,
          aspectRatio: initRatio,
          count: String(nextState.settings.defaultCount || 1),
          duration: normalizeDurationForModel(initModel, nextState.settings.defaultDuration || 8),
          resolution: nextState.settings.defaultResolution || "720p",
          imageResolution: "2k",
          thinkingLevel: "medium",
          autoTranslatePrompt: nextState.settings.autoTranslatePrompt !== false,
        }));
      }

      if (!showSettingsDrawerRef.current) {
        setDraftSettings(buildDraftSettingsFromState(nextState, normalizeLanguage(nextState.settings.language)));
      }
      if (nextState.remoteLedger?.lastHealth !== undefined) {
        setRemoteHealth(nextState.remoteLedger.lastHealth || null);
      }
      if (typeof nextState.settings?.dismissedUpdateKey === "string") {
        const incomingDismiss = nextState.settings.dismissedUpdateKey;
        if (pendingDismissKeyRef.current) {
          if (incomingDismiss === pendingDismissKeyRef.current) {
            pendingDismissKeyRef.current = "";
            setDismissedUpdateKeyLocal(incomingDismiss);
          }
        } else {
          setDismissedUpdateKeyLocal(incomingDismiss);
        }
      }
      if (
        raw.cachedUpdate &&
        typeof raw.cachedUpdate === "object" &&
        nextState.settings?.autoCheckUpdates !== false &&
        !updateResultRef.current?.appliedMessage
      ) {
        const cu = raw.cachedUpdate as PluginUpdateResult;
        if (cu.ok) {
          setUpdateResult(cu);
        }
      }
    },
    [loadLatestRunForWorkflow, setBanner]
  );

  const refreshState = React.useCallback(
    async ({ silent = false }: { silent?: boolean } = {}) => {
      const app = appRef.current;
      if (!app) return;
      try {
        const res = await callServerTool<Record<string, unknown>>(app, "get_state", {});
        if (res.raw?.isError) {
          if (!silent) {
            setBanner(`刷新失败：${extractToolError(res.raw, "未知错误")}`, "err");
          }
          return;
        }
        if (res.data) {
          applyIncomingState(res.data);
        }
      } catch (err) {
        if (!silent) {
          setBanner(
            `刷新失败：${err instanceof Error ? err.message : String(err)}`,
            "err"
          );
        }
      }
    },
    [applyIncomingState, setBanner]
  );

  const loadModelsList = React.useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    try {
      const res = await callServerTool<{
        image?: ModelsState["image"];
        video?: ModelsState["video"];
        models?: ModelsState;
      }>(app, "flow_list_models", {});
      if (!res.raw?.isError && res.data) {
        const sc = res.data;
        if (sc.image || sc.video || sc.models) {
          const nextModels: ModelsState = sc.models || {
            image: sc.image,
            video: sc.video,
          };
          setState((prev) => ({ ...prev, models: nextModels }));
        }
      }
    } catch {
      // Optional if server does not expose flow_list_models
    }
  }, []);

  const loadWorkflows = React.useCallback(
    async ({ selectFirstIfEmpty = false }: { selectFirstIfEmpty?: boolean } = {}) => {
      const app = appRef.current;
      if (!app) return;
      try {
        const res = await callServerTool<{
          presets?: WorkflowDefinition[];
          workflows?: WorkflowDefinition[];
        }>(app, "flow_list_workflows", {});
        if (!res.ok || !res.data) return;
        const nextPresets = Array.isArray(res.data.presets) ? res.data.presets : [];
        const nextWorkflows = Array.isArray(res.data.workflows) ? res.data.workflows : [];
        setPresets(nextPresets);
        setWorkflows(nextWorkflows);

        if (selectFirstIfEmpty && !activeWorkflowRef.current?.id) {
          const initial = nextWorkflows[0] || nextPresets[0] || null;
          if (initial) {
            setActiveWorkflow(structuredClone(initial));
            setWorkflowRevision((r) => r + 1);
            setIsWorkflowDirty(false);
            loadLatestRunForWorkflow(initial.id);
          }
        }
      } catch {
        // Optional if server does not expose workflow tools
      }
    },
    [loadLatestRunForWorkflow]
  );

  // Theme listener & viewport resize listener
  React.useEffect(() => {
    const unsub = subscribeThemeChange(setTheme);
    const onResize = () => {
      const nowNarrow = window.innerWidth < 768;
      if (nowNarrow !== isNarrowRef.current) {
        setIsNarrow(nowNarrow);
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("beforeunload", stopAllPolling);
    return () => {
      unsub();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("beforeunload", stopAllPolling);
      stopAllPolling();
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
      if (contextSyncTimerRef.current) {
        clearTimeout(contextSyncTimerRef.current);
      }
    };
  }, [stopAllPolling]);

  // Connect MCP App once on mount
  React.useEffect(() => {
    let mounted = true;
    const app = createStudioApp();
    appRef.current = app;

    app.ontoolinput = () => {};
    app.ontoolresult = (result) => {
      if (result?.structuredContent && mounted) {
        applyIncomingState(result.structuredContent as Record<string, unknown>);
      }
    };
    app.onhostcontextchanged = (ctx) => {
      applyLiveHostContextChange(ctx);
    };
    app.onteardown = async () => {
      stopAllPolling();
      return {};
    };

    (async () => {
      try {
        await app.connect();
        if (!mounted) return;
        const caps = app.getHostCapabilities();
        canOpenLinkRef.current = Boolean(caps?.openLinks);
        const supportsCtx = Boolean(caps?.updateModelContext);
        const supportsMsg = Boolean(caps?.message);
        canUpdateModelContextRef.current = supportsCtx;
        canSendMessageRef.current = supportsMsg;
        setCanUpdateModelContext(supportsCtx);
        setCanSendMessage(supportsMsg);
        const ctx = app.getHostContext();
        applyInitialHostContext(ctx);
        await refreshState({ silent: true });
        if (
          mounted &&
          !autoUpdateCheckedRef.current &&
          stateRef.current.settings?.autoCheckUpdates !== false
        ) {
          autoUpdateCheckedRef.current = true;
          void callServerTool<PluginUpdateResult>(app, "check_plugin_update", {
            auto: true,
          })
            .then((res) => {
              if (!mounted) return;
              if (
                res.ok &&
                res.data &&
                res.data.ok &&
                !res.data.skipped &&
                !updateResultRef.current?.appliedMessage
              ) {
                setUpdateResult(res.data);
              }
            })
            .catch(() => {
              // Silent background auto-check: never interrupt user on offline/rate-limit errors
            });
        }
        await loadModelsList();
        await loadWorkflows({ selectFirstIfEmpty: true });
      } catch (err) {
        if (mounted) {
          setBanner(
            `连接宿主失败：${err instanceof Error ? err.message : String(err)}`,
            "err"
          );
        }
      }
    })();

    return () => {
      mounted = false;
      stopAllPolling();
    };
  }, [applyIncomingState, loadModelsList, loadWorkflows, refreshState, setBanner, stopAllPolling]);

  // 2s Active queue polling
  const activeJobsPresent = hasActiveJobs(state.jobs);
  React.useEffect(() => {
    if (activeJobsPresent) {
      if (!pollTimerRef.current) {
        pollTimerRef.current = setInterval(() => {
          refreshState({ silent: true });
        }, 2000);
      }
    } else {
      stopPolling();
    }
  }, [activeJobsPresent, refreshState, stopPolling]);

  const projectJobs = React.useMemo(
    () =>
      filterJobsByProject(
        state.jobs || [],
        state.account?.activeProjectId,
        state.account?.projects
      ),
    [state.jobs, state.account?.activeProjectId, state.account?.projects]
  );

  const failedOrCancelledJobs = React.useMemo(
    () => projectJobs.filter((j) => j.status === "failed" || j.status === "cancelled"),
    [projectJobs]
  );

  const galleryVisibleJobs = React.useMemo(
    () =>
      projectJobs.filter((job) => {
        if (hideFailedJobs && (job.status === "failed" || job.status === "cancelled")) {
          return false;
        }
        if (hideWorkflowSteps && job.workflowId && !job.workflowFinalOutput) {
          return false;
        }
        return true;
      }),
    [projectJobs, hideFailedJobs, hideWorkflowSteps]
  );

  // Prune selectedMediaMap whenever galleryVisibleJobs or activeFilter change (SPEC §6.4)
  React.useEffect(() => {
    setSelectedMediaMap((prev) =>
      pruneSelectedMediaMap(prev, galleryVisibleJobs, activeFilter)
    );
  }, [galleryVisibleJobs, activeFilter]);

  // Scope gallery preview preloading strictly to the active project & current filter
  // (up to MAX_IMAGE_CACHE_ENTRIES eagerly; deeper cards load on demand via IntersectionObserver).
  React.useEffect(() => {
    if (activeView !== "gallery") {
      visiblePreviewPathsRef.current = new Set();
      prunePreviewQueue(new Set());
      return;
    }
    loadMissingImagePreviews(galleryVisibleJobs, {
      filter: activeFilter,
      maxItems: MAX_IMAGE_CACHE_ENTRIES,
    });
  }, [activeView, galleryVisibleJobs, activeFilter, loadMissingImagePreviews, prunePreviewQueue]);

  // Ensure selected Composer reference / end-frame thumbnails stay available
  React.useEffect(() => {
    const refs = [...(draft.referenceImagePaths || [])];
    if (draft.endFramePath?.trim()) refs.push(draft.endFramePath.trim());
    let queued = false;
    for (const p of refs) {
      if (p && !previewCacheRef.current[p]) {
        enqueuePreviewPath(p, false);
        queued = true;
      }
    }
    if (queued) {
      pumpPreviewWorkers();
    }
  }, [draft.referenceImagePaths, draft.endFramePath, enqueuePreviewPath, pumpPreviewWorkers]);

  const counts = React.useMemo(
    () => computeFilterCounts(galleryVisibleJobs),
    [galleryVisibleJobs]
  );

  const activeAlert = React.useMemo(
    () =>
      resolveActiveAlert({
        bannerMessage,
        state,
        dismissedNoticeText,
        dismissedStateSignature,
      }),
    [bannerMessage, state, dismissedNoticeText, dismissedStateSignature]
  );

  const dismissActiveAlert = React.useCallback((alert: ResolvedAlert) => {
    if (alert.kind === "notice") {
      setDismissedNoticeText(alert.text);
    } else if (alert.kind === "state") {
      setDismissedStateSignature(alert.sig || "");
    }
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setBannerMessage(null);
  }, []);

  // Handlers
  const handleSelectFilter = React.useCallback((nextFilter: FilterView) => {
    setActiveFilter(nextFilter);
    if (isNarrowRef.current) {
      setSidebarOpenNarrow(false);
    }
  }, []);

  const handleRefreshCredits = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyCredits) return;
    setBusyCredits(true);
    try {
      const res = await callServerTool<Record<string, unknown>>(
        app,
        "flow_get_account_status",
        { refresh: true }
      );
      setBusyCredits(false);
      if (!res.ok) {
        setBanner(
          `同步账号与积分失败：${extractToolError(res.raw, "请检查网络或代理设置")}`,
          "err"
        );
        return;
      }
      if (res.data) {
        applyIncomingState(res.data);
      }
      const nextAuth = stateRef.current.auth;
      if (nextAuth?.status === "logged_in") {
        setBanner(
          `已同步账号状态与积分（${formatCredits(stateRef.current.account?.credits)}）。`,
          "info"
        );
      } else {
        setBanner(
          nextAuth?.notes || "当前会话未登录或已过期，请重新登录或导入最新 Cookie。",
          "warn"
        );
      }
    } catch (err) {
      setBusyCredits(false);
      setBanner(
        `同步账号与积分失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    }
  }, [applyIncomingState, busyCredits, setBanner]);

  const handleLoadVideoPreview = React.useCallback(
    async (filePath: string) => {
      const app = appRef.current;
      if (!app) return;
      const existing = previewCacheRef.current[filePath];
      if (resolvePlayableVideoSrc(existing)) {
        return;
      }
      const pinnedPaths = getPinnedPreviewPaths();
      pinnedPaths.add(filePath);
      setPreviewCache((prev) =>
        setPreviewCacheEntry(
          prev,
          filePath,
          {
            ...(prev[filePath] || {}),
            loading: true,
            previewable: Boolean(prev[filePath]?.previewable),
            dataUrl: prev[filePath]?.dataUrl ?? null,
          },
          { pinnedPaths }
        )
      );
      try {
        const res = await callServerTool<MediaPreviewEntry>(app, "get_media_preview", {
          path: filePath,
          includeVideoDataUrl: true,
        });
        if (!res.ok) {
          const msg = extractToolError(res.raw, "无法内联播放，请使用侧边栏打开");
          setPreviewCache((prev) =>
            setPreviewCacheEntry(
              prev,
              filePath,
              {
                ...(prev[filePath] || {}),
                loading: false,
                previewable: false,
                dataUrl: null,
                error: msg,
              },
              { pinnedPaths }
            )
          );
          setBanner(
            extractToolError(res.raw, "无法加载视频内联预览，请点击在侧边栏播放"),
            "warn"
          );
          return;
        }
        const payload: MediaPreviewEntry = res.data || {
          previewable: false,
          dataUrl: null,
        };
        setPreviewCache((prev) => setPreviewCacheEntry(prev, filePath, payload, { pinnedPaths }));
        if (!resolvePlayableVideoSrc(payload)) {
          setBanner(
            payload.reason || "视频体积超出内联上限，请点击「在侧边栏播放」。",
            "warn"
          );
        }
      } catch (err) {
        setPreviewCache((prev) =>
          setPreviewCacheEntry(
            prev,
            filePath,
            {
              ...(prev[filePath] || {}),
              loading: false,
              previewable: false,
              dataUrl: null,
            },
            { pinnedPaths }
          )
        );
        setBanner(
          `视频内联预览失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      }
    },
    [getPinnedPreviewPaths, setBanner]
  );

  const handleOpenInSidePane = React.useCallback(
    async (filePath: string) => {
      const app = appRef.current;
      if (!app) return;
      try {
        await toggleAuxPane(app, filePath);
      } catch (err) {
        setBanner(
          `无法在侧边栏打开文件：${filePath}（${err instanceof Error ? err.message : String(err)}）`,
          "err"
        );
      }
    },
    [setBanner]
  );

  const handleOpenLightbox = React.useCallback(
    (filePath: string, jobId: string) => {
      const jobs = stateRef.current.jobs || [];
      const job =
        jobs.find((j) => j.id === jobId) ||
        jobs.find((j) => (j.outputs || []).some((o) => o.path === filePath));
      const out = (job?.outputs || []).find((o) => o.path === filePath);
      const mimeType =
        out?.mimeType ||
        (isVideoPath(filePath)
          ? "video/mp4"
          : isAudioPath(filePath)
            ? "audio/mpeg"
            : "image/png");
      setLightboxSaveCopyDraft("");
      setPreviewCache((prev) => releaseVideoDataUrls(prev, filePath));
      setLightboxMedia({
        path: filePath,
        filename: out?.filename || basenameOf(filePath),
        mimeType,
        jobId: job?.id || jobId || "",
        exists: out?.exists !== false,
      });

      if (out?.exists !== false) {
        const cached = previewCacheRef.current[filePath];
        if (mimeType.startsWith("video/")) {
          if (!resolvePlayableVideoSrc(cached)) {
            handleLoadVideoPreview(filePath);
          }
        } else if (mimeType.startsWith("audio/")) {
          if (!resolvePlayableAudioSrc(cached)) {
            enqueuePreviewPath(filePath, false);
            pumpPreviewWorkers();
          }
        } else if (mimeType.startsWith("image/")) {
          if (!resolveImagePreviewSrc(cached) && !cached?.loading) {
            enqueuePreviewPath(filePath, false, { force: Boolean(cached) });
            pumpPreviewWorkers();
          }
        }
      }
    },
    [enqueuePreviewPath, handleLoadVideoPreview, pumpPreviewWorkers]
  );

  const handleSaveMediaCopy = React.useCallback(
    async (sourcePath: string, targetPath: string) => {
      const app = appRef.current;
      if (!app) return;
      try {
        const args: Record<string, unknown> = { sourcePath };
        if (targetPath && targetPath.trim()) {
          args.targetPath = targetPath.trim();
        }
        const res = await callServerTool<{ savedPath?: string }>(
          app,
          "save_media_copy",
          args
        );
        if (!res.ok) {
          setBanner(
            `另存副本失败：${extractToolError(res.raw, "未知错误")}`,
            "err"
          );
          return;
        }
        setLightboxSaveCopyDraft("");
        setBanner(
          `已保存副本至：${res.data?.savedPath || "下载目录"}`,
          "info"
        );
      } catch (err) {
        setBanner(
          `另存副本失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      }
    },
    [setBanner]
  );

  const handleDeleteMedia = React.useCallback(
    async (filePath: string, jobId: string, deleteRemote = false) => {
      const app = appRef.current;
      if (!app) return;
      const mode: "local" | "remote" = deleteRemote ? "remote" : "local";
      setDeletingMediaMap((prev) => (prev[filePath] ? prev : { ...prev, [filePath]: mode }));
      setBanner(
        deleteRemote
          ? language === "en"
            ? "Deleting media and syncing removal with Google Flow…"
            : "正在删除并同步移出 Google Flow 网页项目…"
          : language === "en"
            ? "Deleting media…"
            : "正在删除媒体文件…",
        "info"
      );
      try {
        const args: Record<string, unknown> = { path: filePath, deleteFile: true };
        if (jobId) args.jobId = jobId;
        if (deleteRemote) args.deleteRemote = true;
        const res = await callServerTool<{
          state?: Record<string, unknown>;
          remoteDelete?: {
            ok?: boolean;
            attempted?: boolean;
            deletedCount?: number;
            error?: string;
            reason?: string;
          };
        }>(app, "delete_media", args, deleteRemote ? { timeout: 180000 } : undefined);
        if (!res.ok) {
          setBanner(
            `删除媒体失败：${extractToolError(res.raw, "未知错误")}`,
            "err"
          );
          return;
        }
        setPreviewCache((prev) => {
          const next = { ...prev };
          delete next[filePath];
          return next;
        });
        setLightboxMedia((prev) => (prev?.path === filePath ? null : prev));
        if (res.data?.state) {
          applyIncomingState(res.data);
        } else {
          await refreshState({ silent: true });
        }
        const rd = res.data?.remoteDelete;
        if (deleteRemote && rd) {
          if (rd.attempted && rd.ok && (rd.deletedCount || 0) > 0) {
            setBanner("已删除本地文件，并同步移出 Google Flow 网页项目。", "ok");
          } else if (rd.attempted && !rd.ok) {
            setBanner(
              `已删除本地文件；但网页端同步删除失败：${rd.error || "未知错误"}`,
              "warn"
            );
          } else if (rd.reason === "not_found_on_remote") {
            setBanner("已删除本地文件（Google Flow 网页项目中未找到对应素材，可能已提前移除）。", "info");
          } else {
            setBanner(
              "已删除本地文件（该历史记录缺少远端媒体 ID，未同步删除网页端；历史作品可先点击「同步项目素材」补全 ID）。",
              "warn"
            );
          }
        } else {
          setBanner("已删除媒体文件及记录。", "info");
        }
      } catch (err) {
        setBanner(
          `删除媒体失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      } finally {
        setDeletingMediaMap((prev) => {
          if (!prev[filePath]) return prev;
          const next = { ...prev };
          delete next[filePath];
          return next;
        });
      }
    },
    [applyIncomingState, language, refreshState, setBanner]
  );

  const handleBatchDeleteMedia = React.useCallback(
    async (items: SelectedMediaItem[], deleteRemote = false) => {
      const app = appRef.current;
      if (!app || items.length === 0) return;
      setBusyBatchAction("delete");
      const mode: "local" | "remote" = deleteRemote ? "remote" : "local";
      setDeletingMediaMap((prev) => {
        const next = { ...prev };
        for (const it of items) next[it.path] = mode;
        return next;
      });
      setBanner(
        deleteRemote
          ? language === "en"
            ? `Deleting ${items.length} items and syncing with Google Flow…`
            : `正在批量删除 ${items.length} 项并同步移出 Google Flow…`
          : language === "en"
            ? `Deleting ${items.length} items…`
            : `正在批量删除 ${items.length} 个媒体文件…`,
        "info"
      );
      let okCount = 0;
      let failCount = 0;
      let remoteOkCount = 0;
      let remoteFailCount = 0;
      let remoteSkippedCount = 0;
      let remoteNotFoundCount = 0;
      const deletedPaths: string[] = [];
      try {
        for (const item of items) {
          try {
            const args: Record<string, unknown> = {
              path: item.path,
              deleteFile: true,
            };
            if (item.jobId) args.jobId = item.jobId;
            if (deleteRemote) args.deleteRemote = true;
            const res = await callServerTool<{
              remoteDelete?: {
                ok?: boolean;
                attempted?: boolean;
                deletedCount?: number;
                reason?: string;
              };
            }>(app, "delete_media", args, deleteRemote ? { timeout: 180000 } : undefined);
            if (res.ok) {
              okCount += 1;
              deletedPaths.push(item.path);
              const rd = res.data?.remoteDelete;
              if (deleteRemote && rd) {
                if (rd.attempted) {
                  if (rd.ok && (rd.deletedCount || 0) > 0) {
                    remoteOkCount += rd.deletedCount || 1;
                  } else if (rd.reason === "not_found_on_remote") {
                    remoteNotFoundCount += 1;
                  } else if (!rd.ok) {
                    remoteFailCount += 1;
                  } else {
                    remoteSkippedCount += 1;
                  }
                } else {
                  remoteSkippedCount += 1;
                }
              }
            } else {
              failCount += 1;
            }
          } catch {
            failCount += 1;
          } finally {
            setDeletingMediaMap((prev) => {
              if (!prev[item.path]) return prev;
              const next = { ...prev };
              delete next[item.path];
              return next;
            });
          }
        }
        if (deletedPaths.length > 0) {
          setPreviewCache((prev) => {
            const next = { ...prev };
            for (const p of deletedPaths) delete next[p];
            return next;
          });
          setSelectedMediaMap((prev) => {
            const next = new Map(prev);
            for (const p of deletedPaths) next.delete(p);
            if (next.size === 0) setMultiSelectMode(false);
            return next;
          });
        }
        await refreshState({ silent: true });
        const remoteParts: string[] = [];
        if (deleteRemote) {
          if (remoteOkCount > 0) remoteParts.push(`已同步移出网页项目 ${remoteOkCount} 项`);
          if (remoteNotFoundCount > 0) remoteParts.push(`${remoteNotFoundCount} 项网页端已不存在`);
          if (remoteFailCount > 0) remoteParts.push(`${remoteFailCount} 项远端删除失败`);
          if (remoteSkippedCount > 0) {
            remoteParts.push(`${remoteSkippedCount} 项缺少远端 ID 未同步删除`);
          }
        }
        const remoteNote = remoteParts.length > 0 ? `（${remoteParts.join("，")}）` : "";
        setBanner(
          `已删除 ${okCount} 个媒体文件${remoteNote}${failCount ? `（${failCount} 个失败）` : ""}。`,
          failCount || remoteFailCount || remoteSkippedCount ? "warn" : "ok"
        );
      } finally {
        setBusyBatchAction(null);
        setDeletingMediaMap((prev) => {
          const next = { ...prev };
          for (const it of items) delete next[it.path];
          return next;
        });
      }
    },
    [language, refreshState, setBanner]
  );

  const handleCancelJob = React.useCallback(
    async (jobId: string) => {
      const app = appRef.current;
      if (!app) return;
      try {
        const res = await callServerTool<Record<string, unknown>>(
          app,
          "flow_cancel_job",
          { jobId }
        );
        if (!res.ok) {
          setBanner(
            `取消任务失败：${extractToolError(res.raw, "未知错误")}`,
            "err"
          );
          return;
        }
        if (res.data?.state) {
          applyIncomingState(res.data);
        } else {
          await refreshState({ silent: true });
        }
        setBanner(`已请求取消任务 ${jobId}。`, "info");
      } catch (err) {
        setBanner(
          `取消任务失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      }
    },
    [applyIncomingState, refreshState, setBanner]
  );

  const handleDeleteJob = React.useCallback(
    async (jobId: string, deleteRemote = false) => {
      const app = appRef.current;
      if (!app) return;
      try {
        const args: Record<string, unknown> = {
          jobId,
          deleteFiles: true,
        };
        if (deleteRemote) args.deleteRemote = true;
        const res = await callServerTool<{
          state?: Record<string, unknown>;
          remoteDelete?: {
            ok?: boolean;
            attempted?: boolean;
            deletedCount?: number;
            error?: string;
          };
        }>(app, "delete_job", args);
        if (!res.ok) {
          setBanner(
            `删除失败：${extractToolError(res.raw, "未知错误")}`,
            "err"
          );
          return;
        }
        if (res.data?.state) {
          applyIncomingState(res.data);
        } else {
          await refreshState({ silent: true });
        }
        const rd = res.data?.remoteDelete;
        if (deleteRemote && rd) {
          if (rd.attempted && rd.ok && (rd.deletedCount || 0) > 0) {
            setBanner("已删除本地任务及文件，并同步移出 Google Flow 网页项目。", "ok");
          } else if (rd.attempted && !rd.ok) {
            setBanner(`已删除本地任务；但网页端同步删除失败：${rd.error || "未知错误"}`, "warn");
          }
        }
      } catch (err) {
        setBanner(
          `删除失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      }
    },
    [applyIncomingState, refreshState, setBanner]
  );

  const handleClearFailedJobs = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyClearFailed) return;
    const targets = failedOrCancelledJobs;
    if (targets.length === 0) return;
    setBusyClearFailed(true);
    let removed = 0;
    try {
      for (const job of targets) {
        const res = await callServerTool<{ state?: Record<string, unknown> }>(app, "delete_job", {
          jobId: job.id,
          deleteFiles: true,
          deleteRemote: false,
        });
        if (res.ok) removed += 1;
      }
      await refreshState({ silent: true });
      setBanner(
        language === "en"
          ? `Cleared ${removed} failed/cancelled job record(s).`
          : `已清理 ${removed} 条失败/已取消任务记录。`,
        "ok"
      );
    } catch (err) {
      setBanner(
        `清理失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    } finally {
      setBusyClearFailed(false);
    }
  }, [busyClearFailed, failedOrCancelledJobs, language, refreshState, setBanner]);

  const handleRetryJob = React.useCallback(
    async (jobId: string) => {
      const app = appRef.current;
      if (!app) return;
      const job = (stateRef.current.jobs || []).find((j) => j.id === jobId);
      if (!job) return;
      setRetryingJobIds((prev) => (prev[jobId] ? prev : { ...prev, [jobId]: true }));
      try {
        const mode: JobMode = job.mode === "video" ? "video" : "image";
        const models = getModelsForMode(stateRef.current.models, mode);
        const fallbackModel =
          mode === "video"
            ? stateRef.current.settings.defaultVideoModel || "Omni 1.2 Flash"
            : stateRef.current.settings.defaultImageModel || "Nano Banana 3";
        const effectiveModel = sanitizeModelChoice(models, job.model, fallbackModel);
        const args: Record<string, unknown> = {
          mode,
          prompt: job.prompt,
          model: effectiveModel,
          aspectRatio: job.aspectRatio || "16:9",
          count: Math.max(1, Number(job.count || 1)),
          wait: false,
        };
        if (job.optimizedPrompt && job.optimizedPrompt.trim()) {
          args.optimizedPrompt = job.optimizedPrompt.trim();
        }
        if (job.projectId) {
          args.projectId = job.projectId;
        }
        const refs =
          Array.isArray(job.referenceImagePaths) && job.referenceImagePaths.length > 0
            ? [...job.referenceImagePaths]
            : job.referenceImagePath
              ? [job.referenceImagePath]
              : [];
        if (refs.length > 0) {
          args.referenceImagePaths = refs;
          args.referenceImagePath = refs[0];
        }
        if (mode === "video") {
          args.videoMode = job.endFramePath?.trim()
            ? "frames"
            : job.videoMode === "ingredients"
              ? "ingredients"
              : "frames";
          if (supportsVideoResolution(effectiveModel) && job.resolution) {
            args.resolution = job.resolution;
          }
          if (getVideoDurationControlKind(effectiveModel) !== "none" && job.duration) {
            args.duration = Number(job.duration);
          }
          if (job.endFramePath?.trim()) {
            args.endFramePath = job.endFramePath.trim();
          }
        } else {
          if (supportsImageResolution(effectiveModel) && job.resolution) {
            args.resolution = job.resolution;
          }
          if (supportsThinkingLevel(effectiveModel) && job.thinkingLevel) {
            args.thinkingLevel = job.thinkingLevel;
          }
        }

        const res = await callServerTool<{
          job?: { id?: string };
          state?: Record<string, unknown>;
        }>(app, "flow_generate", args);
        if (!res.ok) {
          setBanner(
            `重试任务失败：${extractToolError(res.raw, "请检查参数或登录状态")}`,
            "err"
          );
          return;
        }
        if (res.data?.state) {
          applyIncomingState(res.data);
        } else {
          await refreshState({ silent: true });
        }
        setBanner(
          language === "en"
            ? `Task resubmitted${res.data?.job?.id ? ` (${res.data.job.id})` : ""}.`
            : `已重新提交任务${res.data?.job?.id ? ` (${res.data.job.id})` : ""}，正在后台渲染…`,
          "info"
        );
      } catch (err) {
        setBanner(
          `重试任务失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      } finally {
        setRetryingJobIds((prev) => {
          if (!prev[jobId]) return prev;
          const next = { ...prev };
          delete next[jobId];
          return next;
        });
      }
    },
    [applyIncomingState, language, refreshState, setBanner]
  );

  const handleReuseJob = React.useCallback(
    (jobId: string) => {
      const job = (stateRef.current.jobs || []).find((j) => j.id === jobId);
      if (!job) return;
      const nextMode: JobMode = job.mode === "video" ? "video" : "image";
      let nextRatio = job.aspectRatio || "16:9";
      if (nextMode === "video" && !["16:9", "9:16"].includes(nextRatio)) {
        nextRatio = "16:9";
      }
      const models = getModelsForMode(stateRef.current.models, nextMode);
      const fallbackModel =
        nextMode === "video"
          ? stateRef.current.settings.defaultVideoModel || "Omni 1.2 Flash"
          : stateRef.current.settings.defaultImageModel || "Nano Banana 3";
      const nextModel = sanitizeModelChoice(models, job.model, fallbackModel);

      let refs =
        Array.isArray(job.referenceImagePaths) && job.referenceImagePaths.length > 0
          ? [...job.referenceImagePaths]
          : job.referenceImagePath
            ? [job.referenceImagePath]
            : [];
      const endFrame = job.endFramePath || "";
      if (nextMode === "video" && endFrame.trim() && refs.length > 1) {
        refs = [refs[0]];
      }
      const nextVideoMode: VideoMode =
        nextMode === "video"
          ? endFrame.trim()
            ? "frames"
            : job.videoMode === "ingredients"
              ? "ingredients"
              : refs.length > 1
                ? "ingredients"
                : "frames"
          : "frames";
      const nextImageRes: ImageResolution =
        nextMode === "image" && String(job.resolution || "").toLowerCase() === "1k"
          ? "1k"
          : "2k";
      const nextThinking: ThinkingLevel =
        job.thinkingLevel === "low" || job.thinkingLevel === "high"
          ? job.thinkingLevel
          : "medium";

      setDraft((prev) => ({
        ...prev,
        mode: nextMode,
        videoMode: nextVideoMode,
        prompt: job.prompt || "",
        aspectRatio: nextRatio,
        count: String(job.count || 1),
        duration: normalizeDurationForModel(nextModel, job.duration || 8),
        resolution: nextMode === "video" ? job.resolution || "720p" : prev.resolution,
        imageResolution: nextMode === "image" ? nextImageRes : prev.imageResolution,
        thinkingLevel: nextMode === "image" ? nextThinking : prev.thinkingLevel,
        model: nextModel,
        referenceImagePaths: refs,
        endFramePath: endFrame,
        autoTranslatePrompt: job.autoTranslatePrompt !== false,
      }));
      requestAnimationFrame(() => promptInputRef.current?.focus());
      setBanner("已将历史任务参数填入创作栏。", "info");
    },
    [setBanner]
  );

  // Composer Mode & Params handlers
  const handleSwitchMode = React.useCallback((nextMode: JobMode) => {
    setDraft((prev) => {
      if (prev.mode === nextMode) return prev;
      const models = getModelsForMode(stateRef.current.models, nextMode);
      if (nextMode === "video") {
        const nextRatio = ["16:9", "9:16"].includes(prev.aspectRatio)
          ? prev.aspectRatio
          : "16:9";
        const nextModel = sanitizeModelChoice(
          models,
          prev.model,
          stateRef.current.settings.defaultVideoModel || "Omni 1.2 Flash"
        );
        const nextRefs =
          prev.endFramePath.trim() && prev.referenceImagePaths.length > 1
            ? [prev.referenceImagePaths[0]]
            : prev.referenceImagePaths;
        return {
          ...prev,
          mode: "video",
          videoMode: prev.endFramePath.trim() ? "frames" : prev.videoMode,
          aspectRatio: nextRatio,
          model: nextModel,
          duration: normalizeDurationForModel(nextModel, prev.duration),
          referenceImagePaths: nextRefs,
        };
      }
      const nextModel = sanitizeModelChoice(
        models,
        prev.model,
        stateRef.current.settings.defaultImageModel || "Nano Banana 3"
      );
      return {
        ...prev,
        mode: "image",
        model: nextModel,
      };
    });
  }, []);

  const handleAddRefPath = React.useCallback(() => {
    setDraft((prev) => {
      const val = prev.refPathInput.trim();
      if (!val) return prev;
      if (
        prev.mode === "video" &&
        prev.endFramePath.trim() &&
        prev.referenceImagePaths.length >= 1
      ) {
        setBanner(
          "已设置尾帧时处于首尾帧 (Frames) 模式，仅允许 1 张首帧图片。",
          "warn"
        );
        return prev;
      }
      const nextRefs = prev.referenceImagePaths.includes(val)
        ? prev.referenceImagePaths
        : [...prev.referenceImagePaths, val];
      const nextVideoMode =
        prev.mode === "video" && !prev.endFramePath.trim() && nextRefs.length > 1
          ? "ingredients"
          : prev.videoMode;
      return {
        ...prev,
        videoMode: nextVideoMode,
        referenceImagePaths: nextRefs,
        refPathInput: "",
      };
    });
  }, [setBanner]);

  const handleUploadRefFile = React.useCallback(
    async (file: File, target: "ref" | "endFrame") => {
      const app = appRef.current;
      if (!app || !file || busyUpload) return;
      if (file.size > MAX_UPLOAD_BYTES) {
        setBanner(
          `文件「${file.name}」超过 10 MiB 大小限制，请选择更小的图片。`,
          "err"
        );
        return;
      }
      if (
        target === "ref" &&
        draft.mode === "video" &&
        draft.endFramePath.trim() &&
        draft.referenceImagePaths.length >= 1
      ) {
        setBanner(
          "已设置尾帧时处于首尾帧 (Frames) 模式，仅允许 1 张首帧图片。",
          "warn"
        );
        return;
      }

      setBusyUpload(true);
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const res = await callServerTool<{
          path?: string;
          mimeType?: string;
        }>(app, "upload_reference_media", {
          filename: file.name || "upload.png",
          mimeType: file.type || undefined,
          dataBase64: dataUrl,
        });
        setBusyUpload(false);
        if (!res.ok) {
          setBanner(
            `上传参考图失败：${extractToolError(res.raw, "未知错误")}`,
            "err"
          );
          return;
        }
        const uploadedPath = res.data?.path;
        if (!uploadedPath) {
          setBanner("上传参考图失败：服务端未返回文件路径。", "err");
          return;
        }
        setPreviewCache((prev) => ({
          ...prev,
          [uploadedPath]: {
            previewable: true,
            dataUrl,
            mimeType: res.data?.mimeType || file.type || "image/png",
          },
        }));
        if (target === "endFrame") {
          setDraft((prev) => {
            const trimmed =
              prev.mode === "video" && prev.referenceImagePaths.length > 1
                ? [prev.referenceImagePaths[0]]
                : prev.referenceImagePaths;
            if (prev.mode === "video" && prev.referenceImagePaths.length > 1) {
              setBanner(
                "已设为尾帧（首尾帧模式），已保留第 1 张图片作为首帧。",
                "info"
              );
            }
            return {
              ...prev,
              videoMode: prev.mode === "video" ? "frames" : prev.videoMode,
              endFramePath: uploadedPath,
              referenceImagePaths: trimmed,
            };
          });
        } else {
          setDraft((prev) => {
            const nextRefs = prev.referenceImagePaths.includes(uploadedPath)
              ? prev.referenceImagePaths
              : [...prev.referenceImagePaths, uploadedPath];
            const nextVideoMode =
              prev.mode === "video" && !prev.endFramePath.trim() && nextRefs.length > 1
                ? "ingredients"
                : prev.videoMode;
            return {
              ...prev,
              videoMode: nextVideoMode,
              referenceImagePaths: nextRefs,
            };
          });
        }
      } catch (err) {
        setBusyUpload(false);
        setBanner(
          `上传参考图失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      }
    },
    [busyUpload, draft.endFramePath, draft.mode, draft.referenceImagePaths.length, setBanner]
  );

  const handleDirectGenerate = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyGenerate) return;
    const prompt = draft.prompt.trim();
    if (!prompt) {
      setBanner("请先输入创作提示词。", "warn");
      promptInputRef.current?.focus();
      return;
    }

    setBusyGenerate(true);
    setActivePopover(null);
    try {
      const models = getModelsForMode(stateRef.current.models, draft.mode);
      const effectiveModel = sanitizeModelChoice(models, draft.model);
      const args: Record<string, unknown> = {
        mode: draft.mode,
        prompt,
        model: effectiveModel,
        aspectRatio: draft.aspectRatio,
        count: Number(draft.count || 1),
        autoTranslatePrompt: Boolean(draft.autoTranslatePrompt),
        wait: false,
      };
      if (draft.referenceImagePaths.length > 0) {
        args.referenceImagePaths = [...draft.referenceImagePaths];
        args.referenceImagePath = draft.referenceImagePaths[0];
      }
      if (draft.mode === "video") {
        args.videoMode = draft.endFramePath.trim() ? "frames" : draft.videoMode;
        if (supportsVideoResolution(effectiveModel)) {
          args.resolution = draft.resolution || "720p";
        }
        if (getVideoDurationControlKind(effectiveModel) !== "none") {
          args.duration = Number(draft.duration || 8);
        }
        if (draft.endFramePath.trim()) {
          args.endFramePath = draft.endFramePath.trim();
        }
      } else {
        if (supportsImageResolution(effectiveModel)) {
          args.resolution = draft.imageResolution || "2k";
        }
        if (supportsThinkingLevel(effectiveModel)) {
          args.thinkingLevel = draft.thinkingLevel || "medium";
        }
      }

      const res = await callServerTool<{
        job?: { id?: string };
        state?: Record<string, unknown>;
      }>(app, "flow_generate", args);
      setBusyGenerate(false);
      if (!res.ok) {
        setBanner(
          `提交生成失败：${extractToolError(res.raw, "请检查参数或登录状态")}`,
          "err"
        );
        return;
      }
      setDraft((prev) => ({
        ...prev,
        prompt: "",
        refPathInput: "",
        referenceImagePaths: [],
        endFramePath: "",
      }));
      if (res.data?.state) {
        applyIncomingState(res.data);
      } else {
        await refreshState({ silent: true });
      }
      setBanner(
        `已加入执行队列${res.data?.job?.id ? ` (${res.data.job.id})` : ""}，正在后台渲染…`,
        "info"
      );
    } catch (err) {
      setBusyGenerate(false);
      setBanner(
        `提交生成失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    }
  }, [applyIncomingState, busyGenerate, draft, refreshState, setBanner]);

  // Auth handlers
  const handleImportCookies = React.useCallback(
    async (cookiesText: string, accountsCookiesText = "") => {
      const app = appRef.current;
      if (!app || busyAuth) return;
      if (!cookiesText) {
        setBanner(
          "请先粘贴 flow.google.com 导出的 Cookie JSON、Cookie 请求头或 cookies.txt 内容。",
          "warn"
        );
        return;
      }
      setBusyAuth(true);
      setBanner(
        accountsCookiesText
          ? "正在合并导入双域 Cookie 并校验会话与积分…"
          : "正在导入 Cookie 并校验会话与积分…",
        "info"
      );
      try {
        const res = await callServerTool<{
          importedCount?: number;
          hasAccountsRefreshCookies?: boolean;
          sessionRevokedByGoogle?: boolean;
          usedHeaderFormat?: boolean;
          auth?: StudioState["auth"];
          state?: Record<string, unknown>;
        }>(app, "browser_import_cookies", {
          cookiesText,
          ...(accountsCookiesText ? { accountsCookiesText } : {}),
          url: stateRef.current.settings.flowUrl || undefined,
        });
        setBusyAuth(false);
        busyAuthRef.current = false;
        if (!res.ok) {
          setBanner(
            `导入失败：${extractToolError(res.raw, "Cookie 格式无效或网络受限")}`,
            "err"
          );
          return;
        }
        const payload = res.data;
        if (payload?.state) {
          applyIncomingState(payload);
        }
        if (payload?.auth?.status === "logged_in") {
          authDrawerToggledByUserRef.current = false;
          setShowAuthDrawer(false);
          const refreshNote = payload.hasAccountsRefreshCookies
            ? "（已检测到 LSID / __Host-1PLSID 续期 Cookie，支持自动保活）"
            : accountsCookiesText
              ? "（警告：第 2 框未检测到 LSID / __Host-1PLSID，可能误导出自 myaccount.google.com，短期 Cookie 约 1-2 小时后会过期）"
              : "（未包含 accounts.google.com 续期 Cookie，短期会话可能很快过期）";
          const headerWarn = payload.usedHeaderFormat
            ? "；提示：建议改用完整 JSON 格式导入以保留 Cookie 属性"
            : "";
          setBanner(
            `会话验证通过，已导入 ${payload.importedCount || 0} 条 Cookie${
              payload.auth.accountHint ? `（${payload.auth.accountHint}）` : ""
            }${refreshNote}${headerWarn}`,
            payload.hasAccountsRefreshCookies && !payload.usedHeaderFormat ? "ok" : "warn"
          );
        } else {
          setShowAuthDrawer(true);
          setBanner(
            payload?.sessionRevokedByGoogle
              ? payload?.auth?.notes || "导入的 Cookie 已被 Google 服务端吊销，请更换导出方式或使用独立窗口登录。"
              : `已导入 ${payload?.importedCount || 0} 条 Cookie，但尚未通过验证：${
                  payload?.auth?.notes || "请确认 Cookie 包含完整 .google.com 会话后重试。"
                }`,
            payload?.sessionRevokedByGoogle ? "err" : "warn"
          );
        }
      } catch (err) {
        setBusyAuth(false);
        busyAuthRef.current = false;
        setBanner(
          `导入失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      }
    },
    [applyIncomingState, busyAuth, setBanner]
  );

  const handleCheckAuth = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyAuth) return;
    setBusyAuth(true);
    setBanner("正在检测本地浏览器会话与账号状态…", "info");
    try {
      const res = await callServerTool<{
        auth?: StudioState["auth"];
        state?: Record<string, unknown>;
      }>(app, "browser_check_auth", {
        url: stateRef.current.settings.flowUrl || undefined,
      });
      setBusyAuth(false);
      busyAuthRef.current = false;
      if (!res.ok) {
        setBanner(`检测失败：${extractToolError(res.raw, "未知错误")}`, "err");
        return;
      }
      const payload = res.data;
      if (payload?.state) {
        applyIncomingState(payload);
      }
      if (payload?.auth?.status === "logged_in") {
        setBanner(
          `会话有效${payload.auth.accountHint ? `（${payload.auth.accountHint}）` : ""}，当前余额 ${formatCredits(stateRef.current.account?.credits)}。`,
          "info"
        );
      } else {
        setShowAuthDrawer(true);
        setBanner(
          "当前未登录或会话已失效，请重新导入本地浏览器 Cookie。",
          "warn"
        );
      }
    } catch (err) {
      setBusyAuth(false);
      setBanner(
        `检测失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    }
  }, [applyIncomingState, busyAuth, setBanner]);

  const handleOpenLoginWindow = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyAuth) return;
    setBusyAuth(true);
    setBanner("正在启动独立 Chrome 登录窗口…", "info");
    try {
      const res = await callServerTool<{ message?: string }>(
        app,
        "browser_open_login_window",
        {
          url: stateRef.current.settings.flowUrl || undefined,
        }
      );
      setBusyAuth(false);
      busyAuthRef.current = false;
      if (!res.ok) {
        setBanner(
          `打开登录窗口失败：${extractToolError(res.raw, "当前环境无图形桌面")}`,
          "err"
        );
        return;
      }
      setBanner(
        res.data?.message ||
          "已启动独立 Chrome 登录窗口，完成登录后关闭窗口再点击「检测会话」。",
        "ok"
      );
    } catch (err) {
      setBusyAuth(false);
      busyAuthRef.current = false;
      setBanner(
        `打开登录窗口失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    }
  }, [busyAuth, setBanner]);

  const handleOpenExternalFlow = React.useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    const url = stateRef.current.settings.flowUrl || "https://flow.google.com";
    try {
      await openExternalUrl(app, url, canOpenLinkRef.current);
      setShowAuthDrawer(true);
      setBanner(
        "已打开 Google Flow。在浏览器登录并导出 Cookie 后粘贴到下方导入。",
        "info"
      );
    } catch (err) {
      setBanner(
        `打开外部链接失败，请手动访问：${url}（${err instanceof Error ? err.message : String(err)}）`,
        "err"
      );
    }
  }, [setBanner]);

  const handleOpenExternalRepo = React.useCallback(
    async (url: string) => {
      const app = appRef.current;
      if (!app || !url) return;
      try {
        await openExternalUrl(app, url, canOpenLinkRef.current);
      } catch (err) {
        setBanner(
          `打开 GitHub 链接失败，请手动访问：${url}（${err instanceof Error ? err.message : String(err)}）`,
          "err"
        );
      }
    },
    [setBanner]
  );

  const handleCheckPluginUpdate = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyUpdateCheck || busyUpdateApply) return;
    setBusyUpdateCheck(true);
    try {
      const channel = draftSettings.updateChannel === "preview" ? "preview" : "stable";
      const previewBranch = (draftSettings.previewBranch || "alpha").trim() || "alpha";
      const res = await callServerTool<PluginUpdateResult>(app, "check_plugin_update", {
        channel,
        previewBranch,
        auto: false,
        force: true,
      });
      if (!res.ok || !res.data || res.data.ok === false) {
        setBanner(
          `检查更新失败：${extractToolError(res.raw, res.data?.error || "无法连接 GitHub")}`,
          "err"
        );
        return;
      }
      setAppliedBannerDismissed(false);
      setUpdateResult(res.data);
      if (res.data.hasUpdate && !res.data.dismissed) {
        pendingDismissKeyRef.current = "";
        setDismissedUpdateKeyLocal("");
        if (stateRef.current.settings?.dismissedUpdateKey) {
          applyIncomingState({
            settings: { ...stateRef.current.settings, dismissedUpdateKey: "" },
          });
        }
      }
      const branchTag = res.data.targetBranch ? ` [${res.data.targetBranch}]` : "";
      if (res.data.hasUpdate) {
        setBanner(
          `发现新版本 v${res.data.latestVersion}${branchTag}（当前 v${res.data.currentVersion}）。`,
          "info"
        );
      } else {
        setBanner(`当前已是最新版本（v${res.data.currentVersion}${branchTag}）。`, "ok");
      }
    } catch (err) {
      setBanner(
        `检查更新失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    } finally {
      setBusyUpdateCheck(false);
    }
  }, [applyIncomingState, busyUpdateApply, busyUpdateCheck, draftSettings.previewBranch, draftSettings.updateChannel, setBanner]);

  const handleDismissUpdateBanner = React.useCallback(async (updateKey: string) => {
    const cleanKey = String(updateKey || "").trim();
    if (!cleanKey) return;
    pendingDismissKeyRef.current = cleanKey;
    setDismissedUpdateKeyLocal(cleanKey);
    setUpdateResult((prev) => (prev ? { ...prev, dismissed: true } : prev));
    const app = appRef.current;
    if (!app) return;
    try {
      const res = await callServerTool<Record<string, unknown>>(app, "update_settings", {
        dismissedUpdateKey: cleanKey,
      });
      if (res.ok && res.data) {
        applyIncomingState(res.data);
      }
    } catch {
      // keep local dismissal even if persistence fails
    }
  }, [applyIncomingState]);

  const handleApplyPluginUpdate = React.useCallback(async (
    override?: { channel?: "stable" | "preview"; previewBranch?: string }
  ) => {
    const app = appRef.current;
    if (!app || busyUpdateApply || busyUpdateCheck) return;
    setBusyUpdateApply(true);
    try {
      const rawChannel = override?.channel ?? draftSettings.updateChannel;
      const channel = rawChannel === "preview" ? "preview" : "stable";
      const rawBranch =
        channel === "preview"
          ? (override?.previewBranch ?? draftSettings.previewBranch)
          : stateRef.current.settings?.previewBranch || draftSettings.previewBranch;
      const previewBranch = (rawBranch || "alpha").trim() || "alpha";
      // Persist selected channel (and previewBranch ONLY when in preview channel)
      const settingsPatch: Record<string, unknown> = { updateChannel: channel };
      if (channel === "preview") {
        settingsPatch.previewBranch = previewBranch;
      }
      const settingsRes = await callServerTool<Record<string, unknown>>(
        app,
        "update_settings",
        settingsPatch
      ).catch(() => null);
      if (settingsRes?.ok && settingsRes.data) {
        applyIncomingState(settingsRes.data);
      }
      const res = await callServerTool<{
        ok?: boolean;
        updated?: boolean;
        currentVersion?: string;
        currentCommitShort?: string;
        needsReload?: boolean;
        message?: string;
        pluginInfo?: PluginInfo;
      }>(
        app,
        "apply_plugin_update",
        channel === "preview" ? { channel, previewBranch } : { channel },
        { timeout: 180000 }
      );
      if (!res.ok || !res.data) {
        setBanner(
          `拉取更新失败：${extractToolError(res.raw, "请检查 Git 状态或网络连接")}`,
          "err"
        );
        return;
      }
      if (res.data.pluginInfo) {
        applyIncomingState({ pluginInfo: res.data.pluginInfo });
      }
      const msg = res.data.message || "更新完成，请刷新 MCP 服务或重启 Antigravity 生效。";
      pendingDismissKeyRef.current = "";
      setAppliedBannerDismissed(false);
      setDismissedUpdateKeyLocal("");
      setUpdateResult((prev) => ({
        ...(prev || {
          currentVersion: res.data?.currentVersion || "1.0.0",
          latestVersion: res.data?.currentVersion || "1.0.0",
          hasUpdate: false,
        }),
        currentVersion: res.data?.currentVersion || prev?.currentVersion || "1.0.0",
        hasUpdate: false,
        dismissed: false,
        needsReload: Boolean(res.data?.needsReload),
        appliedMessage: msg,
      }));
      setBanner(msg, "ok");
    } catch (err) {
      setBanner(
        `拉取更新失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    } finally {
      setBusyUpdateApply(false);
    }
  }, [applyIncomingState, busyUpdateApply, busyUpdateCheck, draftSettings.previewBranch, draftSettings.updateChannel, setBanner]);

  const handleClearAuth = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyAuth) return;
    setBusyAuth(true);
    try {
      const res = await callServerTool<Record<string, unknown>>(
        app,
        "browser_clear_auth",
        {}
      );
      setBusyAuth(false);
      busyAuthRef.current = false;
      authDrawerToggledByUserRef.current = false;
      setShowAuthDrawer(true);
      if (res.data?.state) {
        applyIncomingState(res.data);
      }
      setBanner("已清除本地会话配置。", "info");
    } catch (err) {
      setBusyAuth(false);
      setBanner(
        `清除失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    }
  }, [applyIncomingState, busyAuth, setBanner]);

  // Settings save (omits maxCreditsPerJob to stay schema-safe; omits remoteWorkerToken unless dirty or cleared)
  const handleSaveSettings = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busySettings) return;
    setBusySettings(true);
    try {
      const rawMaxPerRun = draftSettings.maxCreditsPerRun.trim();
      const maxCreditsPerRun =
        rawMaxPerRun === ""
          ? null
          : Math.max(0, Math.round(Number(rawMaxPerRun) || 0));
      const minCreditsReserve = Math.max(
        0,
        Math.round(Number(draftSettings.minCreditsReserve || 50))
      );
      const allowedGpus = draftSettings.remoteWorkerAllowedGpus
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);

      const patch: Record<string, unknown> = {
        proxyServer: draftSettings.proxyServer.trim(),
        flowUrl: draftSettings.flowUrl.trim() || "https://flow.google.com",
        chromeExecutablePath: draftSettings.chromeExecutablePath.trim(),
        compressLargeReferenceImages: draftSettings.compressLargeReferenceImages !== false,
        outputDir: draftSettings.outputDir.trim(),
        defaultImageModel: draftSettings.defaultImageModel.trim() || undefined,
        defaultVideoModel: draftSettings.defaultVideoModel.trim() || undefined,
        language: draftSettings.language || "zh-CN",
        browserMode: draftSettings.browserMode === "headed" ? "headed" : "headless",
        jobCooldownSec: Math.max(
          0,
          Math.min(60, Math.round(Number(draftSettings.jobCooldownSec || 0)))
        ),
        updateChannel: draftSettings.updateChannel === "preview" ? "preview" : "stable",
        previewBranch: (draftSettings.previewBranch || "alpha").trim() || "alpha",
        autoCheckUpdates: Boolean(draftSettings.autoCheckUpdates),
        maxCreditsPerRun,
        minCreditsReserve,
        remoteWorkerUrl: draftSettings.remoteWorkerUrl.trim(),
        remoteWorkerAllowedGpus: allowedGpus,
        remoteWorkerMonthlyCuCap: Math.max(
          1,
          Math.min(2000, Math.round(Number(draftSettings.remoteWorkerMonthlyCuCap || 160)))
        ),
        remoteWorkerIdleTimeoutMin: Math.max(
          1,
          Math.min(120, Math.round(Number(draftSettings.remoteWorkerIdleTimeoutMin || 15)))
        ),
        remoteWorkerMaxSessionMin: Math.max(
          5,
          Math.min(240, Math.round(Number(draftSettings.remoteWorkerMaxSessionMin || 60)))
        ),
        remoteWorkerReleaseAfterRun: Boolean(draftSettings.remoteWorkerReleaseAfterRun),
      };

      if (draftSettings.remoteWorkerTokenCleared) {
        patch.remoteWorkerToken = "";
      } else if (draftSettings.remoteWorkerTokenDirty && draftSettings.remoteWorkerToken.trim()) {
        patch.remoteWorkerToken = draftSettings.remoteWorkerToken.trim();
      }

      const prevSettings = stateRef.current.settings;
      const updatePrefsChanged =
        (prevSettings.updateChannel || "stable") !== patch.updateChannel ||
        (prevSettings.previewBranch || "alpha") !== patch.previewBranch;
      const autoCheckJustEnabled =
        prevSettings.autoCheckUpdates === false && patch.autoCheckUpdates === true;

      const res = await callServerTool<Record<string, unknown>>(
        app,
        "update_settings",
        patch
      );
      setBusySettings(false);
      if (!res.ok) {
        setBanner(
          `保存设置失败：${extractToolError(res.raw, "未知错误")}`,
          "err"
        );
        return;
      }
      if (res.data) {
        const nextLang = normalizeLanguage(draftSettings.language);
        setLanguage(nextLang);
        persistLanguage(nextLang);
        applyIncomingState(res.data);
        setShowSettingsDrawer(false);
        setBanner(nextLang === "en" ? "Settings saved." : "设置已保存。", "info");
        if (updatePrefsChanged && !updateResultRef.current?.appliedMessage) {
          setUpdateResult(null);
        }
        if (
          patch.autoCheckUpdates &&
          (updatePrefsChanged || autoCheckJustEnabled) &&
          !updateResultRef.current?.appliedMessage
        ) {
          void callServerTool<PluginUpdateResult>(app, "check_plugin_update", {
            auto: true,
          })
            .then((uRes) => {
              if (
                uRes.ok &&
                uRes.data &&
                uRes.data.ok &&
                !uRes.data.skipped &&
                !updateResultRef.current?.appliedMessage
              ) {
                setUpdateResult(uRes.data);
              }
            })
            .catch(() => {});
        }
      }
    } catch (err) {
      setBusySettings(false);
      setBanner(
        `保存设置失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    }
  }, [applyIncomingState, busySettings, draftSettings, setBanner]);

  const handleTestRemoteWorker = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyRemoteCheck) return;
    const url = draftSettings.remoteWorkerUrl.trim();
    if (!url) return;
    setBusyRemoteCheck(true);
    try {
      const args: Record<string, unknown> = { url };
      if (draftSettings.remoteWorkerTokenCleared) {
        args.token = "";
      } else if (draftSettings.remoteWorkerTokenDirty && draftSettings.remoteWorkerToken.trim()) {
        args.token = draftSettings.remoteWorkerToken.trim();
      }
      const res = await callServerTool<{
        ok?: boolean;
        connected?: boolean;
        gpuAllowed?: boolean;
        cuGuardOk?: boolean;
        health?: RemoteHealthSnapshot;
        remoteLedger?: RemoteLedgerState;
        warnings?: string[];
      }>(app, "flow_check_remote_worker", args);
      if (!res.ok || !res.data) {
        setRemoteHealth(null);
        setRemoteTestMeta(null);
        setBanner(
          `${language === "en" ? "Remote GPU check failed: " : "Remote GPU 连接失败："}${extractToolError(res.raw, "未知错误")}`,
          "err"
        );
        return;
      }
      const data = res.data;
      setRemoteHealth(data.health || null);
      setRemoteTestMeta({
        gpuAllowed: data.gpuAllowed,
        cuGuardOk: data.cuGuardOk,
        warnings: Array.isArray(data.warnings) ? data.warnings : [],
      });
      if (data.remoteLedger) {
        setState((prev) => ({ ...prev, remoteLedger: data.remoteLedger }));
      }
      const gpuName = data.health?.gpuName || "GPU";
      if (data.gpuAllowed === false || data.cuGuardOk === false || (data.warnings && data.warnings.length > 0)) {
        setBanner(
          language === "en"
            ? `Connected to ${gpuName}, with guard warnings.`
            : `已连接 ${gpuName}，但存在配额或显存提醒。`,
          "warn"
        );
      } else {
        setBanner(
          language === "en"
            ? `Remote GPU ready (${gpuName}).`
            : `Remote GPU 已就绪（${gpuName}）。`,
          "ok"
        );
      }
    } catch (err) {
      setBanner(
        `${language === "en" ? "Remote GPU check failed: " : "Remote GPU 连接失败："}${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    } finally {
      setBusyRemoteCheck(false);
    }
  }, [busyRemoteCheck, draftSettings.remoteWorkerToken, draftSettings.remoteWorkerTokenCleared, draftSettings.remoteWorkerTokenDirty, draftSettings.remoteWorkerUrl, language, setBanner]);

  const handleShutdownRemoteWorker = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyRemoteShutdown) return;
    setBusyRemoteShutdown(true);
    try {
      const res = await callServerTool<{
        ok?: boolean;
        shuttingDown?: boolean;
        remoteLedger?: RemoteLedgerState;
        state?: Record<string, unknown>;
      }>(app, "flow_shutdown_remote_worker", {});
      if (!res.ok) {
        setBanner(
          `${language === "en" ? "Failed to release GPU: " : "释放 Remote GPU 失败："}${extractToolError(res.raw, "未知错误")}`,
          "err"
        );
        return;
      }
      setRemoteHealth(null);
      setRemoteTestMeta(null);
      if (res.data?.state) {
        applyIncomingState(res.data);
      } else if (res.data?.remoteLedger) {
        setState((prev) => ({ ...prev, remoteLedger: res.data?.remoteLedger }));
      }
      setBanner(
        language === "en"
          ? "Colab GPU release requested (/v1/shutdown)."
          : "已触发释放 Colab GPU（/v1/shutdown），请等待会话自动回收。",
        "ok"
      );
    } catch (err) {
      setBanner(
        `${language === "en" ? "Failed to release GPU: " : "释放 Remote GPU 失败："}${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    } finally {
      setBusyRemoteShutdown(false);
    }
  }, [applyIncomingState, busyRemoteShutdown, language, setBanner]);

  // Project handlers
  const handleRefreshProjects = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyProject) return;
    setBusyProject(true);
    try {
      const res = await callServerTool<{
        projects?: unknown[];
        state?: Record<string, unknown>;
      }>(app, "flow_list_projects", { refresh: true });
      setBusyProject(false);
      if (!res.ok) {
        setBanner(
          `获取项目列表失败：${extractToolError(res.raw, "请检查登录状态与代理")}`,
          "err"
        );
        return;
      }
      if (res.data?.state) {
        applyIncomingState(res.data);
      }
      const count = res.data?.projects?.length || 0;
      setBanner(`已同步 ${count} 个 Google Flow 项目。`, "ok");
    } catch (err) {
      setBusyProject(false);
      setBanner(
        `获取项目列表失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    }
  }, [applyIncomingState, busyProject, setBanner]);

  const handleSelectProject = React.useCallback(
    async (projectId: string) => {
      const app = appRef.current;
      if (!app || busyProject) return;
      setBusyProject(true);
      try {
        const res = await callServerTool<{
          activeProjectTitle?: string;
          state?: Record<string, unknown>;
        }>(app, "flow_select_project", { projectId });
        setBusyProject(false);
        if (!res.ok) {
          setBanner(
            `切换项目失败：${extractToolError(res.raw, "未知错误")}`,
            "err"
          );
          return;
        }
        if (res.data?.state) {
          applyIncomingState(res.data);
        }
        setSelectedMediaMap(new Map());
        closeLightbox();
        const label = res.data?.activeProjectTitle || projectId.slice(0, 8);
        setBanner(`已切换至项目：${label}`, "ok");
      } catch (err) {
        setBusyProject(false);
        setBanner(
          `切换项目失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      }
    },
    [applyIncomingState, busyProject, setBanner]
  );

  const handleCreateProject = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyProject) return;
    const title = newProjectTitleDraft.trim();
    setBusyProject(true);
    try {
      const res = await callServerTool<{
        activeProjectTitle?: string;
        state?: Record<string, unknown>;
      }>(app, "flow_create_project", title ? { title } : {});
      setBusyProject(false);
      if (!res.ok) {
        setBanner(
          `新建项目失败：${extractToolError(res.raw, "请检查登录状态与代理")}`,
          "err"
        );
        return;
      }
      setCreateProjectModalOpen(false);
      setNewProjectTitleDraft("");
      if (res.data?.state) {
        applyIncomingState(res.data);
      }
      setBanner(
        `已创建并切换至新项目：${res.data?.activeProjectTitle || "新项目"}`,
        "ok"
      );
    } catch (err) {
      setBusyProject(false);
      setBanner(
        `新建项目失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    }
  }, [applyIncomingState, busyProject, newProjectTitleDraft, setBanner]);

  // Automatically sync real Flow project titles once when logged in and title/list is missing
  React.useEffect(() => {
    if (autoProjectSyncDoneRef.current) return;
    if (state.auth?.status !== "logged_in") return;
    const app = appRef.current;
    if (!app) return;
    const projects = state.account?.projects || [];
    const activeTitle = String(state.account?.activeProjectTitle || "").trim();
    const needsTitleSync =
      projects.length === 0 ||
      !activeTitle ||
      /^Project\s+[0-9a-f]{8}$/i.test(activeTitle) ||
      projects.some((p) => !p.title || /^Project\s+[0-9a-f]{8}$/i.test(p.title));
    if (!needsTitleSync) {
      autoProjectSyncDoneRef.current = true;
      return;
    }
    autoProjectSyncDoneRef.current = true;
    callServerTool<{ state?: Record<string, unknown> }>(app, "flow_list_projects", {
      refresh: true,
    })
      .then((res) => {
        if (res.ok && res.data?.state) {
          applyIncomingState(res.data);
        }
      })
      .catch(() => {
        // silent background title sync
      });
  }, [
    state.auth?.status,
    state.account?.projects,
    state.account?.activeProjectTitle,
    applyIncomingState,
  ]);

  const handleSyncProjectMedia = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busySyncMedia) return;
    setBusySyncMedia(true);
    setSyncProgress({
      active: true,
      stage: "loading",
      current: 0,
      total: 0,
      syncedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      percent: 8,
      message: language === "en" ? "Opening project page…" : "正在打开项目页面…",
    });
    setBanner(
      language === "en"
        ? "Syncing media from Google Flow project…"
        : "正在从当前 Google Flow 项目同步媒体到本地画廊…",
      "info"
    );

    if (syncPollTimerRef.current) {
      clearInterval(syncPollTimerRef.current);
      syncPollTimerRef.current = null;
    }
    syncPollTimerRef.current = setInterval(() => {
      callServerTool<{ syncProgress?: SyncProgress }>(app, "get_state", {})
        .then((r) => {
          if (r.ok && r.data?.syncProgress) {
            setSyncProgress(r.data.syncProgress);
          }
        })
        .catch(() => {});
    }, 900);

    try {
      const res = await callServerTool<{
        syncedCount?: number;
        skippedCount?: number;
        failedCount?: number;
        state?: Record<string, unknown>;
      }>(
        app,
        "flow_sync_project_media",
        {
          projectId: stateRef.current.account?.activeProjectId || undefined,
          limit: 30,
        },
        { timeout: 300000 }
      );
      if (!res.ok) {
        setBanner(
          `同步项目媒体失败：${extractToolError(res.raw, "请检查登录状态与代理")}`,
          "err"
        );
        return;
      }
      const sc = res.data || {};
      if (sc.state) {
        applyIncomingState(sc);
      }
      setBanner(
        language === "en"
          ? `Sync complete: ${sc.syncedCount || 0} new, ${sc.skippedCount || 0} existing${sc.failedCount ? `, ${sc.failedCount} failed` : ""}.`
          : `媒体同步完成：新增 ${sc.syncedCount || 0} 项，已存在 ${sc.skippedCount || 0} 项${sc.failedCount ? `，失败 ${sc.failedCount} 项` : ""}。`,
        "ok"
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (/timed?\s*out|-32001/i.test(errMsg)) {
        await refreshState({ silent: true }).catch(() => {});
        setBanner(
          "同步等待超时，但后台可能已完成或仍在下载中；已刷新本地画廊，稍后可再次同步补齐剩余项。",
          "warn"
        );
      } else {
        setBanner(`同步项目媒体失败：${errMsg}`, "err");
      }
    } finally {
      if (syncPollTimerRef.current) {
        clearInterval(syncPollTimerRef.current);
        syncPollTimerRef.current = null;
      }
      setBusySyncMedia(false);
      setSyncProgress(null);
    }
  }, [applyIncomingState, busySyncMedia, language, refreshState, setBanner]);

  // Directory browser handlers
  const loadDirectoryListing = React.useCallback(
    async (
      targetPath: string,
      createFolder = "",
      opts: { includeFiles?: boolean; fileFilter?: "video" | "executable" } = {}
    ) => {
      const app = appRef.current;
      if (!app) return;
      setDirBrowser((prev) => ({ ...prev, loading: true, error: "" }));
      try {
        const args: Record<string, unknown> = {};
        if (targetPath) args.path = targetPath;
        if (createFolder) args.createFolder = createFolder;
        if (opts.includeFiles) args.includeFiles = true;
        if (opts.fileFilter) args.fileFilter = opts.fileFilter;
        const res = await callServerTool<{
          currentPath?: string;
          parentPath?: string | null;
          shortcuts?: DirBrowserState["shortcuts"];
          directories?: DirBrowserState["directories"];
          files?: DirBrowserState["files"];
        }>(app, "browse_directories", args);
        if (!res.ok) {
          setDirBrowser((prev) => ({
            ...prev,
            loading: false,
            error: extractToolError(res.raw, "无法读取目录"),
          }));
          return;
        }
        const sc = res.data || {};
        setDirBrowser((prev) => ({
          ...prev,
          loading: false,
          currentPath: sc.currentPath || targetPath || "",
          parentPath: sc.parentPath || null,
          shortcuts: Array.isArray(sc.shortcuts) ? sc.shortcuts : [],
          directories: Array.isArray(sc.directories) ? sc.directories : [],
          files: Array.isArray(sc.files) ? sc.files : [],
          selectedFilePath: "",
          newFolderName: "",
          error: "",
        }));
      } catch (err) {
        setDirBrowser((prev) => ({
          ...prev,
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    },
    []
  );

  const openDirBrowser = React.useCallback(
    (
      startPath: string,
      {
        autoSave = false,
        mode = "outputDir",
        downloadPaths = [],
        targetNodeId = "",
      }: {
        autoSave?: boolean;
        mode?: "outputDir" | "download" | "videoFile" | "executableFile";
        downloadPaths?: string[];
        targetNodeId?: string;
      } = {}
    ) => {
      setDirBrowser({
        ...INITIAL_DIR_BROWSER,
        open: true,
        loading: true,
        autoSave: Boolean(autoSave),
        mode,
        downloadPaths: Array.isArray(downloadPaths) ? [...downloadPaths] : [],
        targetNodeId,
      });
      if (mode === "executableFile") {
        loadDirectoryListing(startPath, "", {
          includeFiles: true,
          fileFilter: "executable",
        });
      } else {
        loadDirectoryListing(startPath, "", {
          includeFiles: mode === "videoFile",
          ...(mode === "videoFile" ? { fileFilter: "video" } : {}),
        });
      }
    },
    [loadDirectoryListing]
  );

  const applySelectedVideoFileToNode = React.useCallback(
    (nodeId: string, chosenFilePath: string) => {
      if (!nodeId || !chosenFilePath) return;
      setActiveWorkflow((prev) => {
        const base = prev.isPreset
          ? {
              ...prev,
              id: "",
              name: `${prev.name} (${language === "en" ? "Copy" : "副本"})`,
              isPreset: false,
            }
          : prev;
        return {
          ...base,
          nodes: base.nodes.map((n) =>
            n.id === nodeId
              ? {
                  ...n,
                  data: {
                    ...n.data,
                    config: {
                      ...(n.data.config as unknown as Record<string, unknown>),
                      videoPath: chosenFilePath,
                      placeholderFilename: undefined,
                    } as WorkflowNode["data"]["config"],
                  },
                }
              : n
          ),
        };
      });
      setIsWorkflowDirty(true);
    },
    [language]
  );

  const handleConfirmDirBrowser = React.useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    const mode = dirBrowser.mode;

    if (mode === "executableFile") {
      const chosenFile = String(dirBrowser.selectedFilePath || "").trim();
      if (!chosenFile) return;
      setDraftSettings((prev) => ({
        ...prev,
        chromeExecutablePath: chosenFile,
      }));
      setDirBrowser((prev) => ({ ...prev, open: false, selectedFilePath: "", targetNodeId: "" }));
      return;
    }

    if (mode === "videoFile") {
      const chosenFile = String(dirBrowser.selectedFilePath || "").trim();
      const targetNodeId = String(dirBrowser.targetNodeId || "").trim();
      if (!chosenFile) return;
      setDirBrowser((prev) => ({ ...prev, open: false, selectedFilePath: "", targetNodeId: "" }));
      applySelectedVideoFileToNode(targetNodeId, chosenFile);
      return;
    }

    const chosen = dirBrowser.currentPath.trim();
    if (!chosen || chosen === "__DRIVES__") return;
    const downloadPaths = [...dirBrowser.downloadPaths];
    const shouldAutoSave = dirBrowser.autoSave;

    setDirBrowser((prev) => ({
      ...prev,
      open: false,
      downloadPaths: [],
    }));

    if (mode === "download" && downloadPaths.length > 0) {
      setBusyBatchAction("download");
      let okCount = 0;
      let failCount = 0;
      let lastError = "";
      const sep =
        chosen.endsWith("/") || chosen.endsWith("\\")
          ? ""
          : chosen.includes("\\")
            ? "\\"
            : "/";
      try {
        for (const srcPath of downloadPaths) {
          const targetPath = `${chosen}${sep}${basenameOf(srcPath)}`;
          try {
            const res = await callServerTool(app, "save_media_copy", {
              sourcePath: srcPath,
              targetPath,
            });
            if (res.ok) okCount += 1;
            else {
              failCount += 1;
              lastError = extractToolError(res.raw, lastError || "保存失败");
            }
          } catch (err) {
            failCount += 1;
            lastError = err instanceof Error ? err.message : String(err);
          }
        }
        if (okCount > 0) {
          setBanner(
            `已下载 ${okCount} 个文件至：${chosen}${failCount ? `（${failCount} 个失败${lastError ? `：${lastError}` : ""}）` : ""}`,
            failCount ? "warn" : "ok"
          );
        } else {
          setBanner(
            `下载失败（${failCount} 个文件未保存成功${lastError ? `：${lastError}` : ""}）。`,
            "err"
          );
        }
      } finally {
        setBusyBatchAction(null);
      }
      return;
    }

    setDraftSettings((prev) => ({ ...prev, outputDir: chosen }));
    if (shouldAutoSave) {
      try {
        const res = await callServerTool<Record<string, unknown>>(
          app,
          "update_settings",
          { outputDir: chosen }
        );
        if (res.ok && res.data) {
          applyIncomingState(res.data);
        }
        setBanner(`输出目录已更新为：${chosen}`, "ok");
      } catch (err) {
        setBanner(
          `保存输出目录失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      }
    }
  }, [applyIncomingState, dirBrowser, setBanner]);

  const navSequence = React.useMemo(
    () => getGalleryMediaSequence(galleryVisibleJobs, activeFilter),
    [galleryVisibleJobs, activeFilter]
  );

  const lightboxJob = React.useMemo(() => {
    if (!lightboxMedia) return null;
    const jobs = state.jobs || [];
    return (
      jobs.find((j) => j.id === lightboxMedia.jobId) ||
      jobs.find((j) => (j.outputs || []).some((o) => o.path === lightboxMedia.path)) ||
      null
    );
  }, [lightboxMedia, state.jobs]);

  const promptModalJob = React.useMemo(
    () =>
      promptModalJobId
        ? (state.jobs || []).find((j) => j.id === promptModalJobId) || null
        : null,
    [promptModalJobId, state.jobs]
  );

  // Workflow Run Polling (active when run is queued/running)
  const activeRunId = activeWorkflowRun?.id || "";
  const activeRunStatus = activeWorkflowRun?.status || "";
  React.useEffect(() => {
    if (!activeRunId || (activeRunStatus !== "queued" && activeRunStatus !== "running")) {
      stopWorkflowPolling();
      return;
    }
    if (workflowPollTimerRef.current) return;
    workflowPollTimerRef.current = setInterval(async () => {
      const app = appRef.current;
      if (!app) return;
      try {
        const res = await callServerTool<{ run?: WorkflowRun }>(
          app,
          "flow_get_workflow_run",
          { runId: activeRunId }
        );
        if (!res.ok || !res.data?.run) return;
        const nextRun = res.data.run;
        if (
          nextRun.workflowId &&
          activeWorkflowRef.current?.id &&
          nextRun.workflowId !== activeWorkflowRef.current.id
        ) {
          stopWorkflowPolling();
          return;
        }
        setActiveWorkflowRun(nextRun);
        if (nextRun.status !== "queued" && nextRun.status !== "running") {
          stopWorkflowPolling();
          if (nextRun.status === "completed") {
            setBanner(
              language === "en"
                ? `Workflow "${nextRun.workflowName || nextRun.workflowId}" completed.`
                : `工作流「${nextRun.workflowName || nextRun.workflowId}」执行完成。`,
              "ok"
            );
            refreshState({ silent: true });
          } else if (nextRun.status === "waiting_input") {
            setBanner(
              language === "en"
                ? "Workflow paused at Picker node — select images and click Continue."
                : "工作流已暂停在选图节点，请点选图片后点击「确认继续」。",
              "warn"
            );
          } else if (nextRun.status === "failed") {
            setBanner(
              language === "en"
                ? `Workflow failed: ${nextRun.error || "Check node details"}`
                : `工作流执行失败：${nextRun.error || "请查看节点详情"}`,
              "err"
            );
            refreshState({ silent: true });
          } else if (nextRun.status === "cancelled") {
            setBanner(
              language === "en" ? "Workflow run cancelled." : "工作流运行已取消。",
              "warn"
            );
            refreshState({ silent: true });
          }
        }
      } catch {
        // ignore transient poll failure
      }
    }, 2000);

    return () => {
      stopWorkflowPolling();
    };
  }, [activeRunId, activeRunStatus, language, refreshState, setBanner, stopWorkflowPolling]);

  // Lightweight revision watcher: keeps open Studio UI synced when Antigravity calls MCP tools externally
  React.useEffect(() => {
    let disposed = false;

    const checkExternalRevisions = async () => {
      if (disposed || revisionCheckInFlightRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const app = appRef.current;
      if (!app) return;

      revisionCheckInFlightRef.current = true;
      try {
        const prev = revisionsRef.current;
        const args: Record<string, number> = {};
        if (prev.state !== null) args.stateRevision = prev.state;
        if (prev.workflows !== null) args.workflowsRevision = prev.workflows;
        if (prev.runs !== null) args.runsRevision = prev.runs;

        const res = await callServerTool<{
          stateRevision?: number;
          workflowsRevision?: number;
          runsRevision?: number;
          stateChanged?: boolean;
          workflowsChanged?: boolean;
          runsChanged?: boolean;
          changed?: boolean;
        }>(app, "studio_check_revision", args);

        if (disposed || !res.ok || !res.data || typeof res.data.stateRevision !== "number") {
          return;
        }

        const nextStateRev = res.data.stateRevision;
        const nextWfRev =
          typeof res.data.workflowsRevision === "number" ? res.data.workflowsRevision : prev.workflows;
        const nextRunsRev =
          typeof res.data.runsRevision === "number" ? res.data.runsRevision : prev.runs;

        const isFirstProbe = prev.state === null;
        revisionsRef.current = {
          state: nextStateRev,
          workflows: nextWfRev,
          runs: nextRunsRev,
        };
        if (isFirstProbe || !res.data.changed) {
          return;
        }

        if (res.data.stateChanged) {
          await refreshState({ silent: true });
        }

        let currentWorkflowDeleted = false;
        if (res.data.workflowsChanged) {
          await loadWorkflows({ selectFirstIfEmpty: false });
          const curWf = activeWorkflowRef.current;
          if (curWf?.id && !curWf.isPreset) {
            const curWfId = curWf.id;
            const curUpdatedAt = curWf.updatedAt;
            const loadSeq = workflowLoadSeqRef.current;
            const wfRes = await callServerTool<{ workflow?: WorkflowDefinition; code?: string }>(
              app,
              "flow_get_workflow",
              { id: curWfId }
            ).catch(() => null);
            if (
              disposed ||
              loadSeq !== workflowLoadSeqRef.current ||
              activeWorkflowRef.current?.id !== curWfId
            ) {
              return;
            }
            if (wfRes && !wfRes.ok && wfRes.data?.code === "NOT_FOUND") {
              currentWorkflowDeleted = true;
              latestRunReqIdRef.current += 1;
              activeWorkflowRef.current = { ...activeWorkflowRef.current, id: "" };
              setActiveWorkflow((prev) =>
                prev.id === curWfId ? { ...prev, id: "" } : prev
              );
              setIsWorkflowDirty(true);
              setExternalWorkflowUpdate(null);
              dismissedExternalVersionRef.current = "";
              setActiveWorkflowRun(null);
              setBanner(I18N_MESSAGES[languageRef.current].wfExternalDeletedToast, "warn");
            } else if (wfRes?.ok && wfRes.data?.workflow) {
              const incomingWf = wfRes.data.workflow;
              if (incomingWf.updatedAt !== curUpdatedAt) {
                if (!isWorkflowDirtyRef.current) {
                  setActiveWorkflow(incomingWf);
                  setWorkflowRevision((r) => r + 1);
                  setExternalWorkflowUpdate(null);
                  dismissedExternalVersionRef.current = "";
                  selectedWorkflowNodeIdsRef.current = [];
                  setSelectedWorkflowNodeIds([]);
                } else {
                  const versionKey = `${incomingWf.id}@${incomingWf.updatedAt}`;
                  if (dismissedExternalVersionRef.current !== versionKey) {
                    setExternalWorkflowUpdate(incomingWf);
                  }
                }
              }
            }
          }
        }

        if (res.data.runsChanged && !currentWorkflowDeleted) {
          const curWfId = activeWorkflowRef.current?.id;
          if (curWfId) {
            await loadLatestRunForWorkflow(curWfId);
          }
        }
      } catch {
        // Optional probe: silently ignore when unavailable
      } finally {
        revisionCheckInFlightRef.current = false;
      }
    };

    const onFocusOrVisible = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        checkExternalRevisions();
      }
    };

    revisionWatchTimerRef.current = setInterval(() => {
      checkExternalRevisions();
    }, 2500);

    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocusOrVisible);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onFocusOrVisible);
    }

    return () => {
      disposed = true;
      stopRevisionWatch();
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onFocusOrVisible);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onFocusOrVisible);
      }
    };
  }, [loadLatestRunForWorkflow, loadWorkflows, refreshState, stopRevisionWatch]);

  // Workflow CRUD & Execution Handlers
  const pushCanvasContextToModel = React.useCallback(
    async (
      wf: WorkflowDefinition,
      dirty: boolean,
      selIds: string[],
      run: WorkflowRun | null,
      options: { force?: boolean } = {}
    ): Promise<boolean> => {
      const app = appRef.current;
      if (!app || !canUpdateModelContextRef.current || activeViewRef.current !== "workflow") {
        return false;
      }
      const payload = buildWorkflowModelContextPayload({
        workflow: wf,
        isDirty: dirty,
        selectedNodeIds: selIds,
        activeRun: run,
        lang: language,
      });
      const uiMeta = payload.content[0]?._meta?.["com.google.antigravity/ui"];
      const sig = `${language}|${uiMeta?.label || ""}|${uiMeta?.description || ""}|${payload.content[0]?.text || ""}`;
      if (!options.force && sig === lastContextSignatureRef.current && contextSyncedToAiRef.current) {
        return true;
      }
      const seq = ++contextSyncSeqRef.current;
      contextSyncInFlightRef.current += 1;
      let ok = false;
      try {
        ok = await updateModelContext(app, payload.content, payload.structuredContent);
      } finally {
        contextSyncInFlightRef.current = Math.max(0, contextSyncInFlightRef.current - 1);
      }
      if (seq !== contextSyncSeqRef.current) {
        if (ok && activeViewRef.current !== "workflow") {
          void updateModelContext(app, []);
          lastContextSignatureRef.current = "";
        }
        return false;
      }
      if (ok) {
        if (activeViewRef.current !== "workflow") {
          void updateModelContext(app, []);
          lastContextSignatureRef.current = "";
          contextPinnedToAiRef.current = false;
          contextSyncedToAiRef.current = false;
          setContextSyncedToAi(false);
          return false;
        }
        lastContextSignatureRef.current = sig;
        contextSyncedToAiRef.current = true;
        setContextSyncedToAi(true);
      }
      return ok;
    },
    [language]
  );

  const clearCanvasContextFromModel = React.useCallback(async () => {
    const app = appRef.current;
    contextSyncSeqRef.current += 1;
    contextPinnedToAiRef.current = false;
    contextSyncedToAiRef.current = false;
    lastContextSignatureRef.current = "";
    setContextSyncedToAi(false);
    if (contextSyncTimerRef.current) {
      clearTimeout(contextSyncTimerRef.current);
      contextSyncTimerRef.current = null;
    }
    if (!app || !canUpdateModelContextRef.current) return;
    await updateModelContext(app, []);
  }, []);

  const handleWorkflowSelectionChange = React.useCallback(
    (nextSelectedIds: string[], fromUserAction: boolean) => {
      selectedWorkflowNodeIdsRef.current = nextSelectedIds;
      setSelectedWorkflowNodeIds(nextSelectedIds);
      if (!canUpdateModelContextRef.current) return;
      if (!fromUserAction) {
        if (contextSyncedToAiRef.current && nextSelectedIds.length === 0 && !contextPinnedToAiRef.current) {
          void clearCanvasContextFromModel();
        } else if (contextSyncedToAiRef.current) {
          void pushCanvasContextToModel(
            activeWorkflowRef.current,
            isWorkflowDirtyRef.current,
            nextSelectedIds,
            activeWorkflowRunRef.current
          );
        }
        return;
      }
      if (nextSelectedIds.length > 0) {
        void pushCanvasContextToModel(
          activeWorkflowRef.current,
          isWorkflowDirtyRef.current,
          nextSelectedIds,
          activeWorkflowRunRef.current
        );
      } else if (contextPinnedToAiRef.current) {
        void pushCanvasContextToModel(
          activeWorkflowRef.current,
          isWorkflowDirtyRef.current,
          [],
          activeWorkflowRunRef.current
        );
      } else if (contextSyncedToAiRef.current) {
        void clearCanvasContextFromModel();
      }
    },
    [clearCanvasContextFromModel, pushCanvasContextToModel]
  );

  const handleToggleSyncContextToAi = React.useCallback(async () => {
    if (!canUpdateModelContextRef.current) return;
    const msgs = I18N_MESSAGES[language];
    if (contextSyncedToAiRef.current) {
      await clearCanvasContextFromModel();
      setBanner(msgs.wfSyncContextClearedToast, "info");
      return;
    }
    const ok = await pushCanvasContextToModel(
      activeWorkflowRef.current,
      isWorkflowDirtyRef.current,
      selectedWorkflowNodeIdsRef.current,
      activeWorkflowRunRef.current,
      { force: true }
    );
    if (ok) {
      contextPinnedToAiRef.current = true;
      setBanner(msgs.wfSyncContextAttachedToast, "ok");
    } else {
      contextPinnedToAiRef.current = false;
      setBanner(msgs.wfSyncContextFailedToast, "warn");
    }
  }, [clearCanvasContextFromModel, language, pushCanvasContextToModel, setBanner]);

  const handleAskAiAboutCanvas = React.useCallback(
    async (instruction: string): Promise<boolean> => {
      const app = appRef.current;
      const clean = instruction.trim();
      if (!app || !clean || !canSendMessageRef.current) return false;
      const msgs = I18N_MESSAGES[language];
      const wf = activeWorkflowRef.current;
      const dirty = isWorkflowDirtyRef.current;
      const selIds = selectedWorkflowNodeIdsRef.current;
      const run = activeWorkflowRunRef.current;

      // Refresh already-synced pending pill if active; never create an untracked ephemeral pill
      // because app.sendMessage() is text-only and does not guarantee consuming/clearing pending modelContext.
      if (canUpdateModelContextRef.current && contextSyncedToAiRef.current) {
        await pushCanvasContextToModel(wf, dirty, selIds, run, { force: true });
      }

      const payload = buildWorkflowModelContextPayload({
        workflow: wf,
        isDirty: dirty,
        selectedNodeIds: selIds,
        activeRun: run,
        lang: language,
      });

      const wfLabel = wf.name || (language === "en" ? "Untitled Workflow" : "未命名工作流");
      const selPart =
        selIds.length > 0
          ? language === "en"
            ? `, selected nodes: ${selIds.join(", ")}`
            : `，已选节点：${selIds.join(", ")}`
          : "";
      const header =
        language === "en"
          ? `[Google Flow Canvas "${wfLabel}"${wf.id ? ` (${wf.id})` : " (unsaved draft)"}${selPart}] ${clean}`
          : `[Google Flow 画布「${wfLabel}」${wf.id ? `（${wf.id}）` : "（未保存草稿）"}${selPart}] ${clean}`;
      const ctxText = payload.content[0]?.text || "";
      const messageText = ctxText ? `${header}\n\n${ctxText}` : header;

      const res = await sendChatMessage(app, messageText);
      if (res.ok) {
        setBanner(msgs.wfAskAiSentToast, "ok");
        return true;
      }
      setBanner(msgs.wfAskAiFailedToast, "warn");
      return false;
    },
    [language, pushCanvasContextToModel, setBanner]
  );

  const handleOpenAiDirector = React.useCallback(() => {
    setActivePopover(null);
    setShowAiDirectorModal(true);
  }, []);

  const handleSubmitAiDirector = React.useCallback(
    async (req: AiDirectorRequest): Promise<boolean> => {
      if (busyAiDirectorRef.current) return false;
      busyAiDirectorRef.current = true;
      setBusyAiDirector(true);
      const msgs = I18N_MESSAGES[language];
      try {
        const messageText = buildAiDirectorMessage(req, {
          lang: language,
        });

        const app = appRef.current;
        if (canSendMessageRef.current && app) {
          const res = await sendChatMessage(app, messageText);
          if (res.ok) {
            setBanner(msgs.aiDirectorSentToast, "ok");
            return true;
          }
          setBanner(msgs.aiDirectorFailedToast, "warn");
          return false;
        }

        const copied = await copyTextWithFallback(messageText);
        if (copied) {
          setBanner(msgs.aiDirectorCopiedToast, "ok");
          return true;
        }
        setBanner(msgs.aiDirectorFailedToast, "warn");
        return false;
      } catch {
        setBanner(msgs.aiDirectorFailedToast, "warn");
        return false;
      } finally {
        busyAiDirectorRef.current = false;
        setBusyAiDirector(false);
      }
    },
    [language, setBanner]
  );

  // Keep attached model context fresh when the user edits the canvas while context is active
  const activeRunCtxId = activeWorkflowRun?.id || "";
  const activeRunCtxStatus = activeWorkflowRun?.status || "";
  const activeRunCtxWaiting = activeWorkflowRun?.waitingNodeId || "";
  const activeRunCtxError = activeWorkflowRun?.error || "";

  React.useEffect(() => {
    if (activeView !== "workflow") {
      if (contextSyncTimerRef.current) {
        clearTimeout(contextSyncTimerRef.current);
        contextSyncTimerRef.current = null;
      }
      if (selectedWorkflowNodeIdsRef.current.length > 0) {
        selectedWorkflowNodeIdsRef.current = [];
        setSelectedWorkflowNodeIds([]);
      }
      if (contextSyncedToAiRef.current || contextSyncInFlightRef.current > 0) {
        void clearCanvasContextFromModel();
      } else {
        contextSyncSeqRef.current += 1;
      }
      return;
    }
    if (!contextSyncedToAiRef.current || !canUpdateModelContextRef.current) return;
    if (contextSyncTimerRef.current) {
      clearTimeout(contextSyncTimerRef.current);
    }
    contextSyncTimerRef.current = setTimeout(() => {
      contextSyncTimerRef.current = null;
      if (contextSyncedToAiRef.current && canUpdateModelContextRef.current) {
        void pushCanvasContextToModel(
          activeWorkflowRef.current,
          isWorkflowDirtyRef.current,
          selectedWorkflowNodeIdsRef.current,
          activeWorkflowRunRef.current
        );
      }
    }, 250);
    return () => {
      if (contextSyncTimerRef.current) {
        clearTimeout(contextSyncTimerRef.current);
        contextSyncTimerRef.current = null;
      }
    };
  }, [
    activeView,
    activeWorkflow,
    activeRunCtxId,
    activeRunCtxStatus,
    activeRunCtxWaiting,
    activeRunCtxError,
    isWorkflowDirty,
    clearCanvasContextFromModel,
    pushCanvasContextToModel,
  ]);

  const handleLoadExternalWorkflowUpdate = React.useCallback(() => {
    if (!externalWorkflowUpdate) return;
    workflowLoadSeqRef.current += 1;
    setActiveWorkflow(structuredClone(externalWorkflowUpdate));
    setWorkflowRevision((r) => r + 1);
    setIsWorkflowDirty(false);
    setExternalWorkflowUpdate(null);
    dismissedExternalVersionRef.current = "";
    selectedWorkflowNodeIdsRef.current = [];
    setSelectedWorkflowNodeIds([]);
    setBanner(I18N_MESSAGES[language].wfExternalUpdateLoadedToast, "ok");
  }, [externalWorkflowUpdate, language, setBanner]);

  const handleDismissExternalWorkflowUpdate = React.useCallback(() => {
    if (externalWorkflowUpdate) {
      dismissedExternalVersionRef.current = `${externalWorkflowUpdate.id}@${externalWorkflowUpdate.updatedAt}`;
    }
    setExternalWorkflowUpdate(null);
  }, [externalWorkflowUpdate]);

  const handleSelectWorkflow = React.useCallback(
    (workflowId: string) => {
      const found =
        workflowsRef.current.find((w) => w.id === workflowId) ||
        presetsRef.current.find((p) => p.id === workflowId);
      if (!found) return;
      workflowLoadSeqRef.current += 1;
      setActiveWorkflow(structuredClone(found));
      setWorkflowRevision((r) => r + 1);
      setIsWorkflowDirty(false);
      setExternalWorkflowUpdate(null);
      dismissedExternalVersionRef.current = "";
      selectedWorkflowNodeIdsRef.current = [];
      setSelectedWorkflowNodeIds([]);
      if (contextSyncedToAiRef.current && !contextPinnedToAiRef.current) {
        void clearCanvasContextFromModel();
      }
      loadLatestRunForWorkflow(found.id);
    },
    [clearCanvasContextFromModel, loadLatestRunForWorkflow]
  );

  const handleNewWorkflow = React.useCallback(() => {
    workflowLoadSeqRef.current += 1;
    const fresh = createEmptyDraftWorkflow(language);
    setActiveWorkflow(fresh);
    setWorkflowRevision((r) => r + 1);
    setIsWorkflowDirty(true);
    setExternalWorkflowUpdate(null);
    dismissedExternalVersionRef.current = "";
    selectedWorkflowNodeIdsRef.current = [];
    setSelectedWorkflowNodeIds([]);
    if (contextSyncedToAiRef.current && !contextPinnedToAiRef.current) {
      void clearCanvasContextFromModel();
    }
    setActiveWorkflowRun(null);
  }, [clearCanvasContextFromModel, language]);

  const handleChangeWorkflowGraph = React.useCallback(
    (nodes: WorkflowNode[], edges: WorkflowEdge[]) => {
      setActiveWorkflow((prev) => {
        if (prev.isPreset) {
          return {
            ...prev,
            id: "",
            name: `${prev.name} (${language === "en" ? "Copy" : "副本"})`,
            isPreset: false,
            nodes,
            edges,
          };
        }
        return { ...prev, nodes, edges };
      });
      setIsWorkflowDirty(true);
    },
    [language]
  );

  const handleChangeWorkflowName = React.useCallback(
    (name: string) => {
      setActiveWorkflow((prev) => {
        if (prev.isPreset) {
          return {
            ...prev,
            id: "",
            isPreset: false,
            name,
          };
        }
        return { ...prev, name };
      });
      setIsWorkflowDirty(true);
    },
    []
  );

  const handleSaveWorkflowInternal = React.useCallback(
    async (overrideWf?: WorkflowDefinition): Promise<WorkflowDefinition | null> => {
      const app = appRef.current;
      if (!app) return null;
      const target = overrideWf || activeWorkflowRef.current;
      if (target.isPreset) return target;
      const cleanName = String(target.name || "").trim() || (language === "en" ? "Untitled Workflow" : "未命名工作流");
      setBusyWorkflowSave(true);
      try {
        const res = await callServerTool<{ workflow?: WorkflowDefinition }>(
          app,
          "flow_save_workflow",
          {
            ...(target.id ? { id: target.id } : {}),
            name: cleanName,
            description: target.description || "",
            nodes: target.nodes,
            edges: target.edges,
          }
        );
        if (!res.ok || !res.data?.workflow) {
          setBanner(
            `${language === "en" ? "Failed to save workflow: " : "保存工作流失败："}${extractToolError(res.raw, "未知错误")}`,
            "err"
          );
          return null;
        }
        const saved = res.data.workflow;
        workflowLoadSeqRef.current += 1;
        setActiveWorkflow(structuredClone(saved));
        setIsWorkflowDirty(false);
        setExternalWorkflowUpdate(null);
        dismissedExternalVersionRef.current = "";
        await loadWorkflows();
        setBanner(
          language === "en" ? `Workflow "${saved.name}" saved.` : `工作流「${saved.name}」已保存。`,
          "ok"
        );
        return saved;
      } catch (err) {
        setBanner(
          `${language === "en" ? "Failed to save workflow: " : "保存工作流失败："}${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
        return null;
      } finally {
        setBusyWorkflowSave(false);
      }
    },
    [language, loadWorkflows, setBanner]
  );

  const handleClonePreset = React.useCallback(
    async (presetId?: string) => {
      const app = appRef.current;
      if (!app) return;
      const sourceId = presetId || activeWorkflowRef.current.id;
      const sourcePreset =
        presetsRef.current.find((p) => p.id === sourceId) || activeWorkflowRef.current;
      if (!sourcePreset) return;
      setBusyWorkflowSave(true);
      try {
        const res = await callServerTool<{ workflow?: WorkflowDefinition }>(
          app,
          "flow_save_workflow",
          {
            duplicateFromId: sourcePreset.id,
            name: `${sourcePreset.name} (${language === "en" ? "Copy" : "副本"})`,
            description: sourcePreset.description || "",
            nodes: sourcePreset.nodes,
            edges: sourcePreset.edges,
          }
        );
        if (!res.ok || !res.data?.workflow) {
          setBanner(
            `${language === "en" ? "Failed to clone preset: " : "复制预设失败："}${extractToolError(res.raw, "未知错误")}`,
            "err"
          );
          return;
        }
        const cloned = res.data.workflow;
        workflowLoadSeqRef.current += 1;
        await loadWorkflows();
        setActiveWorkflow(structuredClone(cloned));
        setWorkflowRevision((r) => r + 1);
        setIsWorkflowDirty(false);
        setExternalWorkflowUpdate(null);
        dismissedExternalVersionRef.current = "";
        selectedWorkflowNodeIdsRef.current = [];
        setSelectedWorkflowNodeIds([]);
        setActiveWorkflowRun(null);
        setBanner(
          language === "en"
            ? `Cloned preset to "${cloned.name}".`
            : `已将预设复制为可编辑工作流「${cloned.name}」。`,
          "ok"
        );
      } catch (err) {
        setBanner(
          `${language === "en" ? "Failed to clone preset: " : "复制预设失败："}${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      } finally {
        setBusyWorkflowSave(false);
      }
    },
    [language, loadWorkflows, setBanner]
  );

  const handleDeleteActiveWorkflow = React.useCallback(() => {
    const cur = activeWorkflowRef.current;
    if (!cur.id || cur.isPreset) return;
    setConfirmModal({
      title: language === "en" ? "Delete Workflow" : "删除工作流确认",
      message:
        language === "en"
          ? `Delete workflow "${cur.name}"? This cannot be undone.`
          : `确定要删除工作流「${cur.name}」吗？此操作不可撤销。`,
      confirmText: language === "en" ? "Delete" : "确认删除",
      onConfirm: async () => {
        const app = appRef.current;
        if (!app) return;
        try {
          const res = await callServerTool(app, "flow_delete_workflow", { id: cur.id });
          if (!res.ok) {
            setBanner(
              `${language === "en" ? "Delete failed: " : "删除失败："}${extractToolError(res.raw, "未知错误")}`,
              "err"
            );
            return;
          }
          await loadWorkflows();
          const next =
            workflowsRef.current.find((w) => w.id !== cur.id) ||
            presetsRef.current[0] ||
            createEmptyDraftWorkflow(language);
          workflowLoadSeqRef.current += 1;
          setActiveWorkflow(structuredClone(next));
          setWorkflowRevision((r) => r + 1);
          setIsWorkflowDirty(false);
          setExternalWorkflowUpdate(null);
          dismissedExternalVersionRef.current = "";
          selectedWorkflowNodeIdsRef.current = [];
          setSelectedWorkflowNodeIds([]);
          setActiveWorkflowRun(null);
          setBanner(
            language === "en" ? "Workflow deleted." : "已删除工作流。",
            "info"
          );
        } catch (err) {
          setBanner(
            `${language === "en" ? "Delete failed: " : "删除失败："}${err instanceof Error ? err.message : String(err)}`,
            "err"
          );
        }
      },
    });
  }, [language, loadWorkflows, setBanner]);

  const handleImportWorkflowJson = React.useCallback(
    async (jsonText: string) => {
      const app = appRef.current;
      if (!app || !jsonText.trim()) return;
      try {
        const res = await callServerTool<{ workflow?: WorkflowDefinition }>(
          app,
          "import_workflow",
          { jsonText }
        );
        if (!res.ok || !res.data?.workflow) {
          setBanner(
            `${language === "en" ? "Import failed: " : "导入工作流失败："}${extractToolError(res.raw, "JSON 格式无效")}`,
            "err"
          );
          return;
        }
        const imported = res.data.workflow;
        workflowLoadSeqRef.current += 1;
        await loadWorkflows();
        setActiveWorkflow(structuredClone(imported));
        setWorkflowRevision((r) => r + 1);
        setIsWorkflowDirty(false);
        setExternalWorkflowUpdate(null);
        dismissedExternalVersionRef.current = "";
        selectedWorkflowNodeIdsRef.current = [];
        setSelectedWorkflowNodeIds([]);
        setActiveWorkflowRun(null);
        setBanner(
          language === "en"
            ? `Imported workflow "${imported.name}".`
            : `已导入工作流「${imported.name}」。`,
          "ok"
        );
      } catch (err) {
        setBanner(
          `${language === "en" ? "Import failed: " : "导入工作流失败："}${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      }
    },
    [language, loadWorkflows, setBanner]
  );

  const handleExportWorkflowJson = React.useCallback(async () => {
    const app = appRef.current;
    const cur = activeWorkflowRef.current;
    if (!app || !cur.id) return;
    try {
      const res = await callServerTool<{
        jsonText?: string;
        exported?: Record<string, unknown>;
        exportData?: Record<string, unknown>;
      }>(
        app,
        "export_workflow",
        { id: cur.id }
      );
      if (!res.ok || !res.data) {
        setBanner(
          `${language === "en" ? "Export failed: " : "导出工作流失败："}${extractToolError(res.raw, "未知错误")}`,
          "err"
        );
        return;
      }
      const jsonStr =
        typeof res.data.jsonText === "string"
          ? res.data.jsonText
          : JSON.stringify(res.data.exported || res.data.exportData || res.data, null, 2);
      const blob = new Blob([jsonStr], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = sanitizeWorkflowFilename(cur.name);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setBanner(
        language === "en" ? "Exported workflow JSON." : "已导出脱敏工作流 JSON。",
        "ok"
      );
    } catch (err) {
      setBanner(
        `${language === "en" ? "Export failed: " : "导出工作流失败："}${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    }
  }, [language, setBanner]);

  const handleRunWorkflow = React.useCallback(
    async ({
      granularity,
      startNodeId,
      force = false,
    }: {
      granularity: "full" | "from_node" | "node";
      startNodeId?: string;
      force?: boolean;
    }) => {
      const app = appRef.current;
      if (!app || busyWorkflowRun) return;
      let targetWf = activeWorkflowRef.current;
      if (!targetWf.isPreset && (!targetWf.id || isWorkflowDirty)) {
        const saved = await handleSaveWorkflowInternal(targetWf);
        if (!saved) return;
        targetWf = saved;
      }
      if (!targetWf.id) return;

      setBusyWorkflowRun(true);
      try {
        const args: Record<string, unknown> = {
          workflowId: targetWf.id,
          granularity,
          force,
          wait: false,
        };
        if (startNodeId) args.startNodeId = startNodeId;
        if (stateRef.current.account?.activeProjectId) {
          args.projectId = stateRef.current.account.activeProjectId;
        }
        const res = await callServerTool<{ run?: WorkflowRun }>(
          app,
          "flow_run_workflow",
          args
        );
        if (!res.ok || !res.data?.run) {
          setBanner(
            `${language === "en" ? "Failed to run workflow: " : "启动工作流失败："}${extractToolError(res.raw, "未知错误")}`,
            "err"
          );
          return;
        }
        setActiveWorkflowRun(res.data.run);
        setBanner(
          language === "en" ? "Workflow execution started…" : "工作流已开始执行…",
          "info"
        );
      } catch (err) {
        setBanner(
          `${language === "en" ? "Failed to run workflow: " : "启动工作流失败："}${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      } finally {
        setBusyWorkflowRun(false);
      }
    },
    [busyWorkflowRun, handleSaveWorkflowInternal, isWorkflowDirty, language, setBanner]
  );

  const handleResumeWorkflowRun = React.useCallback(
    async (nodeId?: string, selectedIndices?: number[], selectedPaths?: string[]) => {
      const app = appRef.current;
      const run = activeWorkflowRunRef.current;
      if (!app || !run || busyWorkflowRun) return;
      setBusyWorkflowRun(true);
      try {
        const args: Record<string, unknown> = {
          runId: run.id,
          wait: false,
        };
        if (nodeId) args.nodeId = nodeId;
        if (selectedIndices) args.selectedIndices = selectedIndices;
        if (selectedPaths) args.selectedPaths = selectedPaths;

        const res = await callServerTool<{ run?: WorkflowRun }>(
          app,
          "flow_resume_workflow_run",
          args
        );
        if (!res.ok || !res.data?.run) {
          setBanner(
            `${language === "en" ? "Resume failed: " : "继续执行失败："}${extractToolError(res.raw, "未知错误")}`,
            "err"
          );
          return;
        }
        setActiveWorkflowRun(res.data.run);
        setBanner(
          language === "en" ? "Workflow resumed…" : "已恢复执行工作流…",
          "info"
        );
      } catch (err) {
        setBanner(
          `${language === "en" ? "Resume failed: " : "继续执行失败："}${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      } finally {
        setBusyWorkflowRun(false);
      }
    },
    [busyWorkflowRun, language, setBanner]
  );

  const handleCancelWorkflowRun = React.useCallback(async () => {
    const app = appRef.current;
    const run = activeWorkflowRunRef.current;
    if (!app || !run) return;
    try {
      const res = await callServerTool<{ run?: WorkflowRun }>(
        app,
        "flow_cancel_workflow_run",
        { runId: run.id }
      );
      if (!res.ok) {
        setBanner(
          `${language === "en" ? "Cancel failed: " : "取消失败："}${extractToolError(res.raw, "未知错误")}`,
          "err"
        );
        return;
      }
      if (res.data?.run) {
        setActiveWorkflowRun(res.data.run);
      }
      stopWorkflowPolling();
      setBanner(
        language === "en" ? "Workflow cancellation requested." : "已请求停止工作流。",
        "warn"
      );
    } catch (err) {
      setBanner(
        `${language === "en" ? "Cancel failed: " : "取消失败："}${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    }
  }, [language, setBanner, stopWorkflowPolling]);

  const handleUploadMediaToWorkflowNode = React.useCallback(
    async (nodeId: string, file: File, kind?: "media" | "audio" | "subtitle") => {
      const app = appRef.current;
      if (!app || !file || busyUpload) return;
      const targetNode = activeWorkflowRef.current?.nodes?.find((n) => n.id === nodeId);
      const isSubtitleUpload =
        targetNode?.type === "video_concat" &&
        (kind === "subtitle" || /\.(srt|ass)$/i.test(file.name || ""));
      const isBgmAudioUpload = targetNode?.type === "video_concat" && !isSubtitleUpload;
      const isLipsyncAudioUpload =
        targetNode?.type === "tts_lipsync" || targetNode?.type === "voice_gen";
      const isAudioUpload = isBgmAudioUpload || isLipsyncAudioUpload;
      const uploadLabel = isSubtitleUpload ? "字幕" : isAudioUpload ? "音频" : "图片";
      if (isSubtitleUpload && !/\.(srt|ass)$/i.test(file.name || "")) {
        setBanner(`文件「${file.name}」不是有效的字幕文件，仅支持 .srt 或 .ass 格式。`, "err");
        return;
      }
      const maxUploadLimit = isSubtitleUpload ? 2 * 1024 * 1024 : MAX_UPLOAD_BYTES;
      if (file.size > maxUploadLimit) {
        setBanner(
          `文件「${file.name}」超过 ${isSubtitleUpload ? "2" : "10"} MiB 大小限制，请选择更小的${uploadLabel}文件。`,
          "err"
        );
        return;
      }
      setBusyUpload(true);
      try {
        const dataUrl = await readFileAsDataUrl(file);
        const res = await callServerTool<{ path?: string; mimeType?: string }>(
          app,
          "upload_reference_media",
          {
            filename:
              file.name ||
              (isSubtitleUpload ? "subtitles.srt" : isAudioUpload ? "audio.mp3" : "upload.png"),
            mimeType: file.type || undefined,
            dataBase64: dataUrl,
            ...(isSubtitleUpload
              ? { allowSubtitle: true, subtitleOnly: true }
              : isAudioUpload
                ? { allowAudio: true }
                : {}),
          }
        );
        if (!res.ok || !res.data?.path) {
          setBanner(
            `上传${uploadLabel}失败：${extractToolError(res.raw, "未知错误")}`,
            "err"
          );
          return;
        }
        const uploadedPath = res.data.path;
        if (!isAudioUpload && !isSubtitleUpload) {
          setPreviewCache((prev) => ({
            ...prev,
            [uploadedPath]: {
              previewable: true,
              dataUrl,
              mimeType: res.data?.mimeType || file.type || "image/png",
            },
          }));
        }
        setActiveWorkflow((prev) => {
          const base = prev.isPreset
            ? {
                ...prev,
                id: "",
                name: `${prev.name} (${language === "en" ? "Copy" : "副本"})`,
                isPreset: false,
              }
            : prev;
          return {
            ...base,
            nodes: base.nodes.map((n) => {
              if (n.id !== nodeId) return n;
              if (n.type === "video_concat") {
                return {
                  ...n,
                  data: {
                    ...n.data,
                    config: {
                      ...(n.data.config as unknown as Record<string, unknown>),
                      ...(isSubtitleUpload
                        ? {
                            subtitlePath: uploadedPath,
                            subtitlePlaceholderFilename: undefined,
                            subtitleText: "",
                          }
                        : {
                            bgmPath: uploadedPath,
                            bgmPlaceholderFilename: undefined,
                          }),
                    } as WorkflowNode["data"]["config"],
                  },
                };
              }
              if (n.type === "tts_lipsync") {
                return {
                  ...n,
                  data: {
                    ...n.data,
                    config: {
                      ...(n.data.config as unknown as Record<string, unknown>),
                      refAudioPath: uploadedPath,
                      refAudioPlaceholderFilename: undefined,
                    } as WorkflowNode["data"]["config"],
                  },
                };
              }
              if (n.type === "voice_gen") {
                return {
                  ...n,
                  data: {
                    ...n.data,
                    config: {
                      ...(n.data.config as unknown as Record<string, unknown>),
                      refAudioPath: uploadedPath,
                      refAudioPlaceholderFilename: undefined,
                      voiceSource: "auto",
                    } as WorkflowNode["data"]["config"],
                  },
                };
              }
              const existing = Array.isArray((n.data?.config as { mediaPaths?: string[] })?.mediaPaths)
                ? ((n.data.config as { mediaPaths: string[] }).mediaPaths)
                : [];
              return {
                ...n,
                data: {
                  ...n.data,
                  config: {
                    ...(n.data.config as unknown as Record<string, unknown>),
                    mediaPaths: existing.includes(uploadedPath)
                      ? existing
                      : [...existing, uploadedPath],
                  } as WorkflowNode["data"]["config"],
                },
              };
            }),
          };
        });
        setIsWorkflowDirty(true);
      } catch (err) {
        setBanner(
          `上传${uploadLabel}失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      } finally {
        setBusyUpload(false);
      }
    },
    [busyUpload, language, setBanner]
  );

  const handleEnsureWorkflowPreview = React.useCallback(
    (filePath: string, _isVideo?: boolean) => {
      if (!filePath) return;
      // Always request lightweight poster/image preview + localhost streamUrl (never eager video base64)
      enqueuePreviewPath(filePath, false);
      pumpPreviewWorkers();
    },
    [enqueuePreviewPath, pumpPreviewWorkers]
  );

  const handleSendToCanvas = React.useCallback(
    (mediaPath: string) => {
      if (!mediaPath) return;
      setActiveView("workflow");
      setActiveWorkflow((prev) => {
        const base = prev.isPreset
          ? {
              ...prev,
              id: "",
              name: `${prev.name} (${language === "en" ? "Copy" : "副本"})`,
              isPreset: false,
            }
          : prev;
        const maxX = base.nodes.reduce((acc, n) => Math.max(acc, n.position?.x || 0), 0);
        const mediaNode = createWorkflowNode(
          "media",
          { x: base.nodes.length > 0 ? Math.min(maxX + 60, 420) : 80, y: 120 + (base.nodes.length % 3) * 60 },
          base.nodes,
          language,
          { mediaPaths: [mediaPath], mode: "list" }
        );
        return {
          ...base,
          nodes: [...base.nodes, mediaNode],
        };
      });
      setIsWorkflowDirty(true);
      handleEnsureWorkflowPreview(mediaPath, false);
      setBanner(
        language === "en"
          ? `Added "${basenameOf(mediaPath)}" as a Media node on Canvas.`
          : `已将「${basenameOf(mediaPath)}」添加为画布素材节点。`,
        "ok"
      );
    },
    [handleEnsureWorkflowPreview, language, setBanner]
  );

  // Global Keyboard Shortcuts: Lightbox ArrowLeft/ArrowRight & nested Escape order
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        lightboxMedia &&
        !confirmModal &&
        (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        const activeEl = document.activeElement as HTMLElement | null;
        const tag = activeEl?.tagName?.toLowerCase() || "";
        if (
          tag !== "input" &&
          tag !== "textarea" &&
          tag !== "select" &&
          tag !== "video" &&
          !activeEl?.isContentEditable
        ) {
          const idx = navSequence.findIndex((item) => item.path === lightboxMedia.path);
          if (e.key === "ArrowLeft" && idx > 0) {
            e.preventDefault();
            handleOpenLightbox(navSequence[idx - 1].path, navSequence[idx - 1].jobId);
            return;
          }
          if (e.key === "ArrowRight" && idx >= 0 && idx < navSequence.length - 1) {
            e.preventDefault();
            handleOpenLightbox(navSequence[idx + 1].path, navSequence[idx + 1].jobId);
            return;
          }
        }
      }

      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;

      // Exact Escape layering:
      // ConfirmModal > LightboxModal > CreateProjectModal > DirBrowserModal > PromptModal > AiDirectorModal > WorkflowGalleryPicker > WorkflowPresets > ComposerPopover > SettingsModal > AuthModal > NarrowSidebar
      if (confirmModal) {
        setConfirmModal(null);
        return;
      }
      if (lightboxMedia) {
        closeLightbox();
        return;
      }
      if (createProjectModalOpen) {
        if (!busyProject) {
          setCreateProjectModalOpen(false);
        }
        return;
      }
      if (dirBrowser.open) {
        setDirBrowser((prev) => ({ ...prev, open: false }));
        return;
      }
      if (promptModalJobId) {
        setPromptModalJobId(null);
        return;
      }
      if (showAiDirectorModal) {
        if (!busyAiDirectorRef.current) {
          setShowAiDirectorModal(false);
        }
        return;
      }
      if (galleryPickerNodeId) {
        setGalleryPickerNodeId(null);
        return;
      }
      if (presetsModalOpen) {
        setPresetsModalOpen(false);
        return;
      }
      if (activePopover) {
        setActivePopover(null);
        return;
      }
      if (showSettingsDrawer) {
        setShowSettingsDrawer(false);
        return;
      }
      if (showAuthDrawer) {
        authDrawerToggledByUserRef.current = true;
        setShowAuthDrawer(false);
        return;
      }
      if (sidebarOpenNarrow) {
        setSidebarOpenNarrow(false);
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    activePopover,
    busyProject,
    confirmModal,
    createProjectModalOpen,
    dirBrowser.open,
    galleryPickerNodeId,
    handleOpenLightbox,
    lightboxMedia,
    navSequence,
    presetsModalOpen,
    promptModalJobId,
    showAiDirectorModal,
    showAuthDrawer,
    showSettingsDrawer,
    sidebarOpenNarrow,
  ]);

  const sidebarActive = isNarrow ? sidebarOpenNarrow : !sidebarCollapsedWide;
  const openSettingsModal = React.useCallback(
    (tab: SettingsTabId = "general") => {
      setSettingsInitialTab(tab);
      setShowSettingsDrawer(true);
      setShowAuthDrawer(false);
      setDraftSettings(buildDraftSettingsFromState(stateRef.current, languageRef.current));
      if (isNarrowRef.current) setSidebarOpenNarrow(false);
    },
    []
  );
  const activeDismissedKey =
    dismissedUpdateKeyLocal !== null
      ? dismissedUpdateKeyLocal
      : state.settings?.dismissedUpdateKey || "";
  const currentUpdateKey = computeClientUpdateKey(updateResult);
  const isUpdateDismissed = Boolean(
    updateResult?.dismissed ||
      (currentUpdateKey && activeDismissedKey && currentUpdateKey === activeDismissedKey)
  );
  const hasAvailableUpdate = Boolean(
    updateResult?.hasUpdate && !updateResult?.appliedMessage && !isUpdateDismissed
  );
  const showUpdateBanner = Boolean(
    (updateResult?.needsReload && updateResult?.appliedMessage && !appliedBannerDismissed) ||
      (state.settings?.autoCheckUpdates !== false && hasAvailableUpdate)
  );

  return (
    <I18nProvider lang={language}>
      <MotionConfig reducedMotion="user">
        <div className="studio-app">
        <AmbientShader theme={theme} />

        <Topbar
          state={state}
          theme={theme}
          activeView={activeView}
          sidebarActive={sidebarActive}
          busyCredits={busyCredits}
          showAuthDrawer={showAuthDrawer}
          onSwitchView={(view) => {
            setActiveView(view);
            setActivePopover(null);
            if (view === "workflow" && workflowsRef.current.length === 0 && presetsRef.current.length === 0) {
              loadWorkflows({ selectFirstIfEmpty: true });
            }
          }}
          onOpenAiDirector={handleOpenAiDirector}
          onToggleSidebar={() => {
            if (isNarrow) {
              setSidebarOpenNarrow((v) => !v);
            } else {
              setSidebarCollapsedWide((v) => !v);
            }
          }}
          onRefreshCredits={handleRefreshCredits}
          onToggleTheme={() => {
            toggleManualTheme();
          }}
          onToggleAuth={() => {
            authDrawerToggledByUserRef.current = true;
            setShowAuthDrawer((prev) => {
              const next = !prev;
              if (next) setShowSettingsDrawer(false);
              return next;
            });
          }}
        />

        <div className="studio-body">
          <Sidebar
            state={state}
            activeView={activeView}
            activeFilter={activeFilter}
            counts={counts}
            workflows={workflows}
            presets={presets}
            activeWorkflowId={activeWorkflow.id}
            isNarrow={isNarrow}
            sidebarCollapsedWide={sidebarCollapsedWide}
            sidebarOpenNarrow={sidebarOpenNarrow}
            busyProject={busyProject}
            busySyncMedia={busySyncMedia}
            syncProgress={syncProgress}
            hasAvailableUpdate={hasAvailableUpdate}
            onCloseNarrow={() => setSidebarOpenNarrow(false)}
            onSelectFilter={handleSelectFilter}
            onSelectWorkflow={handleSelectWorkflow}
            onCreateWorkflow={handleNewWorkflow}
            onOpenPresetsModal={() => setPresetsModalOpen(true)}
            onRefreshProjects={handleRefreshProjects}
            onOpenCreateProject={() => {
              setNewProjectTitleDraft("");
              setCreateProjectModalOpen(true);
            }}
            onSelectProject={handleSelectProject}
            onSyncProjectMedia={handleSyncProjectMedia}
            onOpenSettings={() => openSettingsModal("general")}
          />

          <div className={cn("studio-main-col", activeView === "workflow" && "is-workflow-view")}>
            {showUpdateBanner ? (
              <UpdateBanner
                updateResult={updateResult}
                pluginInfo={state.pluginInfo}
                dismissedUpdateKey={activeDismissedKey}
                appliedDismissed={appliedBannerDismissed}
                busyUpdateApply={busyUpdateApply}
                busyUpdateCheck={busyUpdateCheck}
                onApplyUpdate={() =>
                  handleApplyPluginUpdate(
                    updateResult?.updateChannel === "preview"
                      ? {
                          channel: "preview",
                          previewBranch:
                            updateResult?.targetBranch ||
                            state.settings?.previewBranch ||
                            "alpha",
                        }
                      : { channel: "stable" }
                  )
                }
                onOpenDetails={() => openSettingsModal("about")}
                onOpenRepo={handleOpenExternalRepo}
                onDismissUpdate={handleDismissUpdateBanner}
                onDismissApplied={() => setAppliedBannerDismissed(true)}
              />
            ) : null}
            {activeView === "workflow" ? (
              <>
                <WorkflowWorkspace
                  theme={theme}
                  workflows={workflows}
                  presets={presets}
                  activeWorkflow={activeWorkflow}
                  workflowRevision={workflowRevision}
                  activeRun={activeWorkflowRun}
                  previewCache={previewCache}
                  modelsState={state.models}
                  remoteWorkerConfigured={Boolean(state.settings?.remoteWorkerUrl)}
                  remoteLedger={state.remoteLedger || null}
                  remoteHealth={remoteHealth}
                  busyRemoteShutdown={busyRemoteShutdown}
                  onShutdownRemoteWorker={handleShutdownRemoteWorker}
                  isDirty={isWorkflowDirty}
                  busySave={busyWorkflowSave}
                  busyRun={busyWorkflowRun}
                  busyUpload={busyUpload}
                  onSelectWorkflow={handleSelectWorkflow}
                  onChangeName={handleChangeWorkflowName}
                  onChangeGraph={handleChangeWorkflowGraph}
                  onNewWorkflow={handleNewWorkflow}
                  onOpenPresetsModal={() => setPresetsModalOpen(true)}
                  onClonePreset={() => handleClonePreset()}
                  onSaveWorkflow={() => {
                    handleSaveWorkflowInternal();
                  }}
                  onDeleteWorkflow={handleDeleteActiveWorkflow}
                  onImportJson={handleImportWorkflowJson}
                  onExportJson={handleExportWorkflowJson}
                  onRunFull={(force) =>
                    handleRunWorkflow({ granularity: "full", force })
                  }
                  onRunFromNode={(nodeId, granularity) =>
                    handleRunWorkflow({ granularity, startNodeId: nodeId, force: false })
                  }
                  onCancelRun={handleCancelWorkflowRun}
                  onResumeRun={() => handleResumeWorkflowRun()}
                  onResumePicker={(nodeId, selectedIndices, selectedPaths) =>
                    handleResumeWorkflowRun(nodeId, selectedIndices, selectedPaths)
                  }
                  onUploadMediaToNode={handleUploadMediaToWorkflowNode}
                  onBrowseVideoFile={(nodeId) =>
                    openDirBrowser(state.outputDir || state.settings?.outputDir || "", {
                      mode: "videoFile",
                      targetNodeId: nodeId,
                    })
                  }
                  onOpenGalleryPicker={(nodeId) => setGalleryPickerNodeId(nodeId)}
                  onOpenLightbox={(filePath, jobId) =>
                    handleOpenLightbox(filePath, jobId || "")
                  }
                  onSaveMediaCopy={(filePath) =>
                    openDirBrowser(state.outputDir || state.settings?.outputDir || "", {
                      mode: "download",
                      downloadPaths: [filePath],
                    })
                  }
                  onEnsurePreview={handleEnsureWorkflowPreview}
                  onAutoLayoutApplied={() => {
                    setBanner(I18N_MESSAGES[language].wfAutoLayoutDone, "info");
                  }}
                  onSelectionChange={handleWorkflowSelectionChange}
                  selectedNodeCount={selectedWorkflowNodeIds.length}
                  canUpdateModelContext={canUpdateModelContext}
                  canSendMessage={canSendMessage}
                  contextSyncedToAi={contextSyncedToAi}
                  onToggleSyncContext={() => {
                    void handleToggleSyncContextToAi();
                  }}
                  onAskAi={handleAskAiAboutCanvas}
                  onOpenAiDirector={handleOpenAiDirector}
                  hasExternalUpdate={Boolean(externalWorkflowUpdate)}
                  onLoadExternalUpdate={handleLoadExternalWorkflowUpdate}
                  onDismissExternalUpdate={handleDismissExternalWorkflowUpdate}
                />
                <ToastAlert alert={activeAlert} onDismiss={dismissActiveAlert} />
              </>
            ) : (
              <>
                <GalleryWorkflowBridgeContext.Provider
                  value={{ onSendToCanvas: handleSendToCanvas }}
                >
                  <MainStage
                    jobs={galleryVisibleJobs}
                    focusJobId={state.focusJobId}
                    activeFilter={activeFilter}
                    counts={counts}
                    previewCache={previewCache}
                    multiSelectMode={multiSelectMode}
                    hideFailedJobs={hideFailedJobs}
                    hideWorkflowSteps={hideWorkflowSteps}
                    failedOrCancelledCount={failedOrCancelledJobs.length}
                    busyClearFailed={busyClearFailed}
                    selectedMediaMap={selectedMediaMap}
                    busyBatchAction={busyBatchAction}
                    deletingMediaMap={deletingMediaMap}
                    retryingJobIds={retryingJobIds}
                    onSelectFilter={handleSelectFilter}
                    onToggleHideFailed={() => setHideFailedJobs((v) => !v)}
                    onToggleHideWorkflowSteps={() => setHideWorkflowSteps((v) => !v)}
                    onClearFailedJobs={() => {
                      const n = failedOrCancelledJobs.length;
                      if (n === 0) return;
                      setConfirmModal({
                        title: language === "en" ? "Clear failed jobs" : "清理失败/已取消记录",
                        message:
                          language === "en"
                            ? `Remove ${n} failed/cancelled job record(s) from this project?`
                            : `确定要清理当前项目下 ${n} 条失败或已取消的任务记录吗？`,
                        confirmText: language === "en" ? `Clear (${n})` : `确认清理 (${n})`,
                        onConfirm: () => handleClearFailedJobs(),
                      });
                    }}
                    onToggleMultiselect={() => {
                      setMultiSelectMode((prev) => {
                        const next = !prev;
                        if (!next) setSelectedMediaMap(new Map());
                        return next;
                      });
                    }}
                    onSelectAllMedia={() => {
                      const seq = getGalleryMediaSequence(galleryVisibleJobs, activeFilter);
                      const next = new Map<string, SelectedMediaItem>();
                      for (const item of seq) {
                        next.set(item.path, { path: item.path, jobId: item.jobId });
                      }
                      setSelectedMediaMap(next);
                    }}
                    onClearSelectedMedia={() => setSelectedMediaMap(new Map())}
                    onBatchDownload={() => {
                      const paths = Array.from(selectedMediaMap.keys());
                      if (paths.length === 0) return;
                      openDirBrowser(state.outputDir || state.settings?.outputDir || "", {
                        mode: "download",
                        downloadPaths: paths,
                      });
                    }}
                    onBatchDelete={() => {
                      const items = Array.from(selectedMediaMap.values());
                      if (items.length === 0) return;
                      setConfirmModal({
                        title: translate(language, "batchDeleteConfirmTitle"),
                        message: translate(language, "batchDeleteConfirmMsg", {
                          n: items.length,
                        }),
                        confirmText: translate(language, "confirmDeleteCountBtn", {
                          n: items.length,
                        }),
                        checkboxLabel: translate(language, "deleteRemoteMediaCheckbox"),
                        checkboxDefaultChecked: state.auth?.status === "logged_in",
                        onConfirm: (checked) => handleBatchDeleteMedia(items, Boolean(checked)),
                      });
                    }}
                    onToggleSelectMedia={(p, jid) => {
                      setSelectedMediaMap((prev) => {
                        const next = new Map(prev);
                        if (next.has(p)) next.delete(p);
                        else next.set(p, { path: p, jobId: jid });
                        return next;
                      });
                    }}
                    onOpenLightbox={handleOpenLightbox}
                    onPreviewVideo={handleLoadVideoPreview}
                    onOpenInSidePane={handleOpenInSidePane}
                    onDownloadMedia={(p) =>
                      openDirBrowser(state.outputDir || state.settings?.outputDir || "", {
                        mode: "download",
                        downloadPaths: [p],
                      })
                    }
                    onViewPrompt={(jid) => setPromptModalJobId(jid)}
                    onCancelJob={handleCancelJob}
                    onRetryJob={handleRetryJob}
                    onReuseJob={handleReuseJob}
                    onEnsurePreview={handleEnsureGalleryPreview}
                    onVisiblePathsChange={handleVisiblePathsChange}
                    onPreviewImageError={handlePreviewImageError}
                    onSetRef={(p) => {
                      setDraft((prev) => {
                        const nextRefs =
                          prev.mode === "video" && prev.endFramePath.trim()
                            ? [p]
                            : prev.referenceImagePaths.includes(p)
                              ? prev.referenceImagePaths
                              : [...prev.referenceImagePaths, p];
                        return { ...prev, referenceImagePaths: nextRefs };
                      });
                      setBanner(
                        language === "en" ? "Added as reference image." : "已设为创作参考图。",
                        "info"
                      );
                    }}
                    onDeleteJob={(jid) => {
                      const targetJob = (state.jobs || []).find((j) => j.id === jid);
                      const hasRemote = Boolean(targetJob && (targetJob.outputs?.length || 0) > 0);
                      setConfirmModal({
                        title: translate(language, "deleteJobConfirmTitle"),
                        message: translate(language, "deleteJobConfirmMsg"),
                        confirmText: translate(language, "confirmDeleteBtn"),
                        ...(hasRemote
                          ? {
                              checkboxLabel: translate(language, "deleteRemoteMediaCheckbox"),
                              checkboxDefaultChecked: state.auth?.status === "logged_in",
                            }
                          : {}),
                        onConfirm: (checked) => handleDeleteJob(jid, Boolean(checked)),
                      });
                    }}
                    onDeleteMedia={(p, jid) =>
                      setConfirmModal({
                        title: translate(language, "deleteMediaConfirmTitle"),
                        message: translate(language, "deleteMediaConfirmMsg", {
                          name: basenameOf(p),
                        }),
                        confirmText: translate(language, "confirmDeleteBtn"),
                        checkboxLabel: translate(language, "deleteRemoteMediaCheckbox"),
                        checkboxDefaultChecked: state.auth?.status === "logged_in",
                        onConfirm: (checked) => handleDeleteMedia(p, jid, Boolean(checked)),
                      })
                    }
                  />
                </GalleryWorkflowBridgeContext.Provider>

                <div className="composer-area-wrap">
                  <ToastAlert alert={activeAlert} onDismiss={dismissActiveAlert} />

                  <ComposerDock
                draft={draft}
                modelsState={state.models}
                activePopover={activePopover}
                busyGenerate={busyGenerate}
                busyUpload={busyUpload}
                previewCache={previewCache}
                promptInputRef={promptInputRef}
                onTogglePopover={(target) =>
                  setActivePopover((prev) => (prev === target ? null : target))
                }
                onClosePopover={() => setActivePopover(null)}
                onSwitchMode={handleSwitchMode}
                onChangeVideoMode={(nextVideoMode) =>
                  setDraft((prev) => {
                    if (nextVideoMode === "ingredients" && prev.endFramePath.trim()) {
                      return {
                        ...prev,
                        videoMode: nextVideoMode,
                        endFramePath: "",
                      };
                    }
                    if (
                      nextVideoMode === "frames" &&
                      prev.referenceImagePaths.length > 1
                    ) {
                      return {
                        ...prev,
                        videoMode: nextVideoMode,
                        referenceImagePaths: [prev.referenceImagePaths[0]],
                      };
                    }
                    return { ...prev, videoMode: nextVideoMode };
                  })
                }
                onChangePrompt={(val) => setDraft((prev) => ({ ...prev, prompt: val }))}
                onClearPrompt={() => setDraft((prev) => ({ ...prev, prompt: "" }))}
                onChangeRatio={(val) =>
                  setDraft((prev) => ({ ...prev, aspectRatio: val }))
                }
                onChangeModel={(val) =>
                  setDraft((prev) => ({
                    ...prev,
                    model: val,
                    duration:
                      prev.mode === "video"
                        ? normalizeDurationForModel(val, prev.duration)
                        : prev.duration,
                  }))
                }
                onChangeImageResolution={(val) =>
                  setDraft((prev) => ({ ...prev, imageResolution: val }))
                }
                onChangeThinkingLevel={(val) =>
                  setDraft((prev) => ({ ...prev, thinkingLevel: val }))
                }
                onChangeResolution={(val) =>
                  setDraft((prev) => ({ ...prev, resolution: val }))
                }
                onChangeDuration={(val) =>
                  setDraft((prev) => ({ ...prev, duration: val }))
                }
                onChangeCount={(val) => setDraft((prev) => ({ ...prev, count: val }))}
                onUploadFile={handleUploadRefFile}
                onChangeRefPathInput={(val) =>
                  setDraft((prev) => ({ ...prev, refPathInput: val }))
                }
                onAddRefPath={handleAddRefPath}
                onRemoveRefPath={(idx) =>
                  setDraft((prev) => ({
                    ...prev,
                    referenceImagePaths: prev.referenceImagePaths.filter(
                      (_, i) => i !== idx
                    ),
                  }))
                }
                onChangeEndFramePath={(val) =>
                  setDraft((prev) => ({
                    ...prev,
                    endFramePath: val,
                    videoMode: val.trim() ? "frames" : prev.videoMode,
                  }))
                }
                onCommitEndFramePath={() =>
                  setDraft((prev) => {
                    if (
                      prev.mode === "video" &&
                      prev.endFramePath.trim() &&
                      prev.referenceImagePaths.length > 1
                    ) {
                      return {
                        ...prev,
                        videoMode: "frames",
                        referenceImagePaths: [prev.referenceImagePaths[0]],
                      };
                    }
                    return prev;
                  })
                }
                onClearEndFrame={() =>
                  setDraft((prev) => ({ ...prev, endFramePath: "" }))
                }
                onSwapFrames={() =>
                  setDraft((prev) => {
                    const start = prev.referenceImagePaths[0] || "";
                    const end = prev.endFramePath.trim();
                    if (!start && !end) return prev;
                    return {
                      ...prev,
                      videoMode: "frames",
                      referenceImagePaths: end ? [end] : [],
                      endFramePath: start,
                    };
                  })
                }
                onGenerate={handleDirectGenerate}
                  />
                </div>
              </>
            )}
          </div>
        </div>

        <WorkflowPresetsModal
          open={presetsModalOpen}
          presets={presets}
          onClose={() => setPresetsModalOpen(false)}
          onPreviewPreset={(presetId) => {
            handleSelectWorkflow(presetId);
            setActiveView("workflow");
          }}
          onClonePreset={(presetId) => {
            handleClonePreset(presetId);
            setActiveView("workflow");
          }}
        />

        <AiDirectorModal
          open={showAiDirectorModal}
          canSendMessage={canSendMessage}
          busy={busyAiDirector}
          onClose={() => {
            if (!busyAiDirectorRef.current) {
              setShowAiDirectorModal(false);
            }
          }}
          onSubmit={handleSubmitAiDirector}
        />

        <WorkflowGalleryPickerModal
          open={Boolean(galleryPickerNodeId)}
          jobs={projectJobs}
          previewCache={previewCache}
          initialSelectedPaths={(() => {
            if (!galleryPickerNodeId) return [];
            const target = activeWorkflow.nodes.find((n) => n.id === galleryPickerNodeId);
            const raw = (target?.data?.config as { mediaPaths?: string[] } | undefined)?.mediaPaths;
            return Array.isArray(raw) ? raw : [];
          })()}
          onEnsurePreview={handleEnsureWorkflowPreview}
          onClose={() => setGalleryPickerNodeId(null)}
          onConfirm={(selectedPaths) => {
            const targetId = galleryPickerNodeId;
            if (!targetId) return;
            setActiveWorkflow((prev) => {
              const base = prev.isPreset
                ? {
                    ...prev,
                    id: "",
                    name: `${prev.name} (${language === "en" ? "Copy" : "副本"})`,
                    isPreset: false,
                  }
                : prev;
              return {
                ...base,
                nodes: base.nodes.map((n) =>
                  n.id === targetId
                    ? {
                        ...n,
                        data: {
                          ...n.data,
                          config: {
                            ...(n.data.config as unknown as Record<string, unknown>),
                            mediaPaths: selectedPaths,
                          } as WorkflowNode["data"]["config"],
                        },
                      }
                    : n
                ),
              };
            });
            setIsWorkflowDirty(true);
            setGalleryPickerNodeId(null);
          }}
        />

        <AuthModal
          open={showAuthDrawer}
          auth={state.auth}
          busyAuth={busyAuth}
          activeAlert={activeAlert}
          onDismissAlert={dismissActiveAlert}
          onClose={() => {
            authDrawerToggledByUserRef.current = true;
            setShowAuthDrawer(false);
          }}
          onImportCookies={handleImportCookies}
          onOpenLoginWindow={handleOpenLoginWindow}
          onCheckAuth={handleCheckAuth}
          onOpenExternalFlow={handleOpenExternalFlow}
          onClearAuth={handleClearAuth}
        />

        <SettingsModal
          open={showSettingsDrawer}
          initialTab={settingsInitialTab}
          hasAvailableUpdate={hasAvailableUpdate}
          draftSettings={draftSettings}
          modelsState={state.models}
          pluginInfo={state.pluginInfo}
          updateResult={updateResult}
          remoteLedger={state.remoteLedger || null}
          remoteHealth={remoteHealth}
          remoteTestMeta={remoteTestMeta}
          busySettings={busySettings}
          busyUpdateCheck={busyUpdateCheck}
          busyUpdateApply={busyUpdateApply}
          busyRemoteCheck={busyRemoteCheck}
          busyRemoteShutdown={busyRemoteShutdown}
          activeAlert={activeAlert}
          onDismissAlert={dismissActiveAlert}
          onClose={() => setShowSettingsDrawer(false)}
          onChangeField={(field, value) =>
            setDraftSettings((prev) => ({ ...prev, [field]: value }))
          }
          onChangeRemoteToken={(value) =>
            setDraftSettings((prev) => ({
              ...prev,
              remoteWorkerToken: value,
              remoteWorkerTokenDirty: true,
              remoteWorkerTokenCleared: false,
            }))
          }
          onClearRemoteToken={() =>
            setDraftSettings((prev) => ({
              ...prev,
              remoteWorkerToken: "",
              remoteWorkerTokenDirty: true,
              remoteWorkerTokenCleared: true,
              remoteWorkerTokenSet: false,
              remoteWorkerTokenMask: "",
            }))
          }
          onTestRemoteWorker={handleTestRemoteWorker}
          onShutdownRemoteWorker={handleShutdownRemoteWorker}
          onBrowseOutdir={() =>
            openDirBrowser(draftSettings.outputDir || state.outputDir || "", {
              autoSave: false,
            })
          }
          onBrowseChromePath={() =>
            openDirBrowser(draftSettings.chromeExecutablePath || "", {
              mode: "executableFile",
            })
          }
          onSave={handleSaveSettings}
          onCheckUpdate={handleCheckPluginUpdate}
          onApplyUpdate={() => handleApplyPluginUpdate()}
          onOpenRepo={handleOpenExternalRepo}
        />

        <PromptModal
          job={promptModalJob}
          onClose={() => setPromptModalJobId(null)}
          onReuseJob={(jobId) => {
            setPromptModalJobId(null);
            handleReuseJob(jobId);
          }}
          onCopyPrompt={async (text) => {
            try {
              await navigator.clipboard.writeText(text);
              setBanner(translate(language, "copiedPromptToast"), "info");
            } catch {
              setBanner(translate(language, "copyPromptUnsupportedToast"), "warn");
            }
          }}
        />

        <CreateProjectModal
          open={createProjectModalOpen}
          titleDraft={newProjectTitleDraft}
          busyProject={busyProject}
          onChangeTitle={setNewProjectTitleDraft}
          onClose={() => setCreateProjectModalOpen(false)}
          onConfirm={handleCreateProject}
        />

        <LightboxModal
          media={lightboxMedia}
          job={lightboxJob}
          navSequence={navSequence}
          cachedPreview={lightboxMedia ? previewCache[lightboxMedia.path] : undefined}
          deletingMode={lightboxMedia ? deletingMediaMap[lightboxMedia.path] || null : null}
          saveCopyDraft={lightboxSaveCopyDraft}
          onChangeSaveCopyDraft={setLightboxSaveCopyDraft}
          onSelectMedia={handleOpenLightbox}
          onClose={closeLightbox}
          onSaveCopy={handleSaveMediaCopy}
          onOpenDownloadBrowser={(p) =>
            openDirBrowser(state.outputDir || state.settings?.outputDir || "", {
              mode: "download",
              downloadPaths: [p],
            })
          }
          onOpenInSidePane={handleOpenInSidePane}
          onReuseJob={(jobId) => {
            closeLightbox();
            handleReuseJob(jobId);
          }}
          onSetRef={(p) => {
            setDraft((prev) => {
              const nextRefs =
                prev.mode === "video" && prev.endFramePath.trim()
                  ? [p]
                  : prev.referenceImagePaths.includes(p)
                    ? prev.referenceImagePaths
                    : [...prev.referenceImagePaths, p];
              return { ...prev, referenceImagePaths: nextRefs };
            });
            closeLightbox();
            setBanner(translate(language, "setRefSuccessToast"), "info");
          }}
          onSetEndFrame={(p) => {
            setDraft((prev) => {
              const models = getModelsForMode(stateRef.current.models, "video");
              const nextModel = sanitizeModelChoice(
                models,
                prev.model,
                stateRef.current.settings.defaultVideoModel || "Omni 1.2 Flash"
              );
              const nextRatio = ["16:9", "9:16"].includes(prev.aspectRatio)
                ? prev.aspectRatio
                : "16:9";
              const nextRefs =
                prev.referenceImagePaths.length > 1
                  ? [prev.referenceImagePaths[0]]
                  : prev.referenceImagePaths;
              return {
                ...prev,
                mode: "video",
                videoMode: "frames",
                model: nextModel,
                aspectRatio: nextRatio,
                duration: normalizeDurationForModel(nextModel, prev.duration),
                endFramePath: p,
                referenceImagePaths: nextRefs,
              };
            });
            closeLightbox();
            setBanner(translate(language, "setEndFrameSuccessToast"), "info");
          }}
          onRequestDelete={(p, jid) =>
            setConfirmModal({
              title: translate(language, "deleteMediaConfirmTitle"),
              message: translate(language, "deleteMediaConfirmMsg", {
                name: basenameOf(p),
              }),
              confirmText: translate(language, "confirmDeleteBtn"),
              checkboxLabel: translate(language, "deleteRemoteMediaCheckbox"),
              checkboxDefaultChecked: state.auth?.status === "logged_in",
              onConfirm: (checked) => handleDeleteMedia(p, jid, Boolean(checked)),
            })
          }
        />

        <DirBrowserModal
          dirBrowser={dirBrowser}
          onClose={() => setDirBrowser((prev) => ({ ...prev, open: false }))}
          onNavigate={(targetPath) => {
            if (!dirBrowser.loading) {
              const isExecMode = dirBrowser.mode === "executableFile";
              const isVideoMode = dirBrowser.mode === "videoFile";
              loadDirectoryListing(targetPath, "", {
                includeFiles: isExecMode || isVideoMode,
                fileFilter: isExecMode ? "executable" : isVideoMode ? "video" : undefined,
              });
            }
          }}
          onSelectFile={(filePath) =>
            setDirBrowser((prev) => ({ ...prev, selectedFilePath: filePath }))
          }
          onConfirmFile={(filePath) => {
            if (dirBrowser.mode === "executableFile") {
              setDraftSettings((prev) => ({
                ...prev,
                chromeExecutablePath: filePath,
              }));
              setDirBrowser((prev) => ({
                ...prev,
                open: false,
                selectedFilePath: "",
                targetNodeId: "",
              }));
              return;
            }
            const targetNodeId = String(dirBrowser.targetNodeId || "").trim();
            setDirBrowser((prev) => ({
              ...prev,
              open: false,
              selectedFilePath: "",
              targetNodeId: "",
            }));
            applySelectedVideoFileToNode(targetNodeId, filePath);
          }}
          onCreateFolder={(name) => {
            if (!dirBrowser.loading) {
              const isExecMode = dirBrowser.mode === "executableFile";
              const isVideoMode = dirBrowser.mode === "videoFile";
              loadDirectoryListing(dirBrowser.currentPath, name, {
                includeFiles: isExecMode || isVideoMode,
                fileFilter: isExecMode ? "executable" : isVideoMode ? "video" : undefined,
              });
            }
          }}
          onChangeNewFolderName={(val) =>
            setDirBrowser((prev) => ({ ...prev, newFolderName: val }))
          }
          onConfirm={handleConfirmDirBrowser}
        />

        <ConfirmModal
          config={confirmModal}
          onClose={() => setConfirmModal(null)}
          onConfirm={async (checked) => {
            const fn = confirmModal?.onConfirm;
            setConfirmModal(null);
            if (typeof fn === "function") {
              await fn(checked);
            }
          }}
        />
        </div>
      </MotionConfig>
    </I18nProvider>
  );
};
