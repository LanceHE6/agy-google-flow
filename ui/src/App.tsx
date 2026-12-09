import * as React from "react";
import { MotionConfig } from "motion/react";
import type { App as McpApp } from "@modelcontextprotocol/ext-apps";
import {
  callServerTool,
  createStudioApp,
  extractToolError,
  openExternalUrl,
  toggleAuxPane,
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
  isSafeDataUrl,
  MAX_UPLOAD_BYTES,
  normalizeDurationForModel,
  PREVIEW_CONCURRENCY,
  pruneSelectedMediaMap,
  resolveActiveAlert,
  resolveActiveFilterForFocusJob,
  sanitizeModelChoice,
  supportsImageResolution,
  supportsThinkingLevel,
  supportsVideoResolution,
} from "./lib/studio-utils";
import {
  I18nProvider,
  loadInitialLanguage,
  normalizeLanguage,
  persistLanguage,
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
  ResolvedAlert,
  SelectedMediaItem,
  StudioState,
  SyncProgress,
  ThinkingLevel,
  UiLanguage,
  VideoMode,
} from "./lib/studio-types";
import {
  applyInitialHostContext,
  applyLiveHostContextChange,
  initializePreConnectTheme,
  subscribeThemeChange,
  toggleManualTheme,
  type ThemeMode,
} from "./lib/theme";
import { AmbientShader } from "./components/ui/ambient-shader";
import { Topbar } from "./components/studio/Topbar";
import { Sidebar } from "./components/studio/Sidebar";
import { MainStage } from "./components/studio/MainStage";
import { ToastAlert } from "./components/studio/ToastAlert";
import { ComposerDock } from "./components/studio/ComposerDock";
import { AuthModal } from "./components/studio/AuthModal";
import { SettingsModal } from "./components/studio/SettingsModal";
import { DirBrowserModal } from "./components/studio/DirBrowserModal";
import { PromptModal } from "./components/studio/PromptModal";
import { CreateProjectModal } from "./components/studio/CreateProjectModal";
import { LightboxModal } from "./components/studio/LightboxModal";
import { ConfirmModal } from "./components/studio/ConfirmModal";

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
  newFolderName: "",
  error: "",
};

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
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
    jobs: Array.isArray(data.jobs) ? data.jobs : prev.jobs,
    models: (data.models as ModelsState | null | undefined) || prev.models,
    pluginInfo: incomingPluginInfo || prev.pluginInfo || null,
    syncProgress: incomingSyncProgress !== undefined ? incomingSyncProgress : prev.syncProgress || null,
  };
}

export const App: React.FC = () => {
  const [theme, setTheme] = React.useState<ThemeMode>(() => initializePreConnectTheme());
  const [state, setState] = React.useState<StudioState>(DEFAULT_STUDIO_STATE);
  const [activeFilter, setActiveFilter] = React.useState<FilterView>("all");
  const [isNarrow, setIsNarrow] = React.useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 768 : false
  );
  const [sidebarCollapsedWide, setSidebarCollapsedWide] = React.useState(false);
  const [sidebarOpenNarrow, setSidebarOpenNarrow] = React.useState(false);

  const [showAuthDrawer, setShowAuthDrawer] = React.useState(false);
  const [showSettingsDrawer, setShowSettingsDrawer] = React.useState(false);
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
  const [busyUpdateCheck, setBusyUpdateCheck] = React.useState(false);
  const [busyUpdateApply, setBusyUpdateApply] = React.useState(false);
  const [updateResult, setUpdateResult] = React.useState<PluginUpdateResult | null>(null);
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
  const [draftSettings, setDraftSettings] = React.useState<DraftSettingsState>(() => ({
    proxyServer: "",
    flowUrl: "https://flow.google.com",
    outputDir: "",
    defaultImageModel: "Nano Banana 3",
    defaultVideoModel: "Omni 1.2 Flash",
    language: loadInitialLanguage(),
  }));

  const [previewCache, setPreviewCache] = React.useState<
    Record<string, MediaPreviewEntry>
  >({});

  // Refs for async access & avoiding stale closures
  const appRef = React.useRef<McpApp | null>(null);
  const canOpenLinkRef = React.useRef(false);
  const stateRef = React.useRef(state);
  stateRef.current = state;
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
  const syncPollTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const toastTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const promptInputRef = React.useRef<HTMLTextAreaElement | null>(null);

  const previewCacheRef = React.useRef(previewCache);
  previewCacheRef.current = previewCache;
  const pendingPreviewPathsRef = React.useRef<Set<string>>(new Set());
  const previewQueueRef = React.useRef<Array<{ path: string; isVideo: boolean }>>([]);
  const activePreviewWorkersRef = React.useRef(0);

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

  const stopPolling = React.useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const runPreviewWorker = React.useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    while (previewQueueRef.current.length > 0) {
      const nextItem = previewQueueRef.current.shift();
      if (!nextItem?.path) continue;
      const { path: filePath, isVideo } = nextItem;
      setPreviewCache((prev) => ({
        ...prev,
        [filePath]: { loading: true, previewable: false, dataUrl: null },
      }));
      try {
        const args: Record<string, unknown> = { path: filePath };
        if (isVideo) args.includeVideoDataUrl = true;
        const res = await callServerTool<MediaPreviewEntry>(app, "get_media_preview", args);
        const entry: MediaPreviewEntry = res.isError
          ? {
              previewable: false,
              dataUrl: null,
              error: extractToolError(res.raw, ""),
            }
          : res.data || { previewable: false, dataUrl: null };
        setPreviewCache((prev) => ({ ...prev, [filePath]: entry }));
      } catch {
        setPreviewCache((prev) => ({
          ...prev,
          [filePath]: { previewable: false, dataUrl: null },
        }));
      } finally {
        pendingPreviewPathsRef.current.delete(filePath);
      }
    }
  }, []);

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

  const enqueuePreviewPath = React.useCallback((filePath: string, isVideo = false) => {
    if (
      !filePath ||
      previewCacheRef.current[filePath] ||
      pendingPreviewPathsRef.current.has(filePath)
    ) {
      return;
    }
    pendingPreviewPathsRef.current.add(filePath);
    previewQueueRef.current.push({ path: filePath, isVideo });
  }, []);

  const loadMissingImagePreviews = React.useCallback(
    (jobs: Job[]) => {
      const videoPaths: string[] = [];
      for (const job of jobs || []) {
        for (const out of job.outputs || []) {
          if (out?.exists === false || !out?.path || previewCacheRef.current[out.path]) {
            continue;
          }
          const isImg =
            Boolean(out.mimeType?.startsWith("image/")) ||
            (!out.mimeType && job.mode === "image");
          const isVid =
            Boolean(out.mimeType?.startsWith("video/")) ||
            (!out.mimeType && job.mode === "video");
          if (isImg) {
            enqueuePreviewPath(out.path, false);
          } else if (isVid) {
            videoPaths.push(out.path);
          }
        }
      }
      // Enqueue videos after images so lightweight image thumbnails render immediately first
      for (const vp of videoPaths) {
        enqueuePreviewPath(vp, true);
      }
      pumpPreviewWorkers();
    },
    [enqueuePreviewPath, pumpPreviewWorkers]
  );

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
        setDraftSettings({
          proxyServer: nextState.settings.proxyServer || "",
          flowUrl: nextState.settings.flowUrl || "https://flow.google.com",
          outputDir: nextState.outputDir || nextState.settings.outputDir || "",
          defaultImageModel:
            nextState.settings.defaultImageModel || "Nano Banana 3",
          defaultVideoModel:
            nextState.settings.defaultVideoModel || "Omni 1.2 Flash",
          language: normalizeLanguage(nextState.settings.language),
        });
      }

      loadMissingImagePreviews(nextState.jobs || []);
    },
    [loadMissingImagePreviews, setBanner]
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
    window.addEventListener("beforeunload", stopPolling);
    return () => {
      unsub();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("beforeunload", stopPolling);
      stopPolling();
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, [stopPolling]);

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
      stopPolling();
      return {};
    };

    (async () => {
      try {
        await app.connect();
        if (!mounted) return;
        const caps = app.getHostCapabilities();
        canOpenLinkRef.current = Boolean(caps?.openLinks);
        const ctx = app.getHostContext();
        applyInitialHostContext(ctx);
        await refreshState({ silent: true });
        await loadModelsList();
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
      stopPolling();
    };
  }, [applyIncomingState, loadModelsList, refreshState, setBanner, stopPolling]);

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

  // Prune selectedMediaMap whenever projectJobs or activeFilter change (SPEC §6.4)
  React.useEffect(() => {
    setSelectedMediaMap((prev) =>
      pruneSelectedMediaMap(prev, projectJobs, activeFilter)
    );
  }, [projectJobs, activeFilter]);

  const counts = React.useMemo(
    () => computeFilterCounts(projectJobs),
    [projectJobs]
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
      setBanner(
        `已同步账号状态与积分（${formatCredits(stateRef.current.account?.credits)}）。`,
        "info"
      );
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
      setPreviewCache((prev) => ({
        ...prev,
        [filePath]: { loading: true, previewable: false, dataUrl: null },
      }));
      try {
        const res = await callServerTool<MediaPreviewEntry>(app, "get_media_preview", {
          path: filePath,
          includeVideoDataUrl: true,
        });
        if (!res.ok) {
          const msg = extractToolError(res.raw, "无法内联播放，请使用侧边栏打开");
          setPreviewCache((prev) => ({
            ...prev,
            [filePath]: { previewable: false, dataUrl: null, error: msg },
          }));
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
        setPreviewCache((prev) => ({ ...prev, [filePath]: payload }));
        if (!payload.previewable || !isSafeDataUrl(payload.dataUrl)) {
          setBanner(
            payload.reason || "视频体积超出内联上限，请点击「在侧边栏播放」。",
            "warn"
          );
        }
      } catch (err) {
        setPreviewCache((prev) => ({
          ...prev,
          [filePath]: { previewable: false, dataUrl: null },
        }));
        setBanner(
          `视频内联预览失败：${err instanceof Error ? err.message : String(err)}`,
          "err"
        );
      }
    },
    [setBanner]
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
        (/\.(mp4|webm|mov)$/i.test(filePath) ? "video/mp4" : "image/png");
      setLightboxSaveCopyDraft("");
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
          if (!cached?.previewable || !isSafeDataUrl(cached.dataUrl)) {
            handleLoadVideoPreview(filePath);
          }
        } else if (mimeType.startsWith("image/")) {
          if (!cached) {
            enqueuePreviewPath(filePath);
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
          setBanner(
            `会话验证通过，已导入 ${payload.importedCount || 0} 条 Cookie${
              payload.auth.accountHint ? `（${payload.auth.accountHint}）` : ""
            }${refreshNote}`,
            payload.hasAccountsRefreshCookies ? "ok" : "warn"
          );
        } else {
          setShowAuthDrawer(true);
          setBanner(
            `已导入 ${payload?.importedCount || 0} 条 Cookie，但尚未通过验证：${
              payload?.auth?.notes || "请确认 Cookie 包含完整 .google.com 会话后重试。"
            }`,
            "warn"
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
      const res = await callServerTool<PluginUpdateResult>(app, "check_plugin_update", {});
      if (!res.ok || !res.data) {
        setBanner(
          `检查更新失败：${extractToolError(res.raw, "无法连接 GitHub")}`,
          "err"
        );
        return;
      }
      setUpdateResult(res.data);
      if (res.data.hasUpdate) {
        setBanner(
          `发现新版本 v${res.data.latestVersion}（当前 v${res.data.currentVersion}）。`,
          "info"
        );
      } else {
        setBanner(`当前已是最新版本（v${res.data.currentVersion}）。`, "ok");
      }
    } catch (err) {
      setBanner(
        `检查更新失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    } finally {
      setBusyUpdateCheck(false);
    }
  }, [busyUpdateApply, busyUpdateCheck, setBanner]);

  const handleApplyPluginUpdate = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busyUpdateApply || busyUpdateCheck) return;
    setBusyUpdateApply(true);
    try {
      const res = await callServerTool<{
        ok?: boolean;
        updated?: boolean;
        currentVersion?: string;
        currentCommitShort?: string;
        needsReload?: boolean;
        message?: string;
        pluginInfo?: PluginInfo;
      }>(app, "apply_plugin_update", {}, { timeout: 180000 });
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
      setUpdateResult((prev) => ({
        ...(prev || {
          currentVersion: res.data?.currentVersion || "1.0.0",
          latestVersion: res.data?.currentVersion || "1.0.0",
          hasUpdate: false,
        }),
        currentVersion: res.data?.currentVersion || prev?.currentVersion || "1.0.0",
        hasUpdate: false,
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
  }, [applyIncomingState, busyUpdateApply, busyUpdateCheck, setBanner]);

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

  // Settings save (omits maxCreditsPerJob to stay schema-safe)
  const handleSaveSettings = React.useCallback(async () => {
    const app = appRef.current;
    if (!app || busySettings) return;
    setBusySettings(true);
    try {
      const patch: Record<string, unknown> = {
        proxyServer: draftSettings.proxyServer.trim(),
        flowUrl: draftSettings.flowUrl.trim() || "https://flow.google.com",
        outputDir: draftSettings.outputDir.trim(),
        defaultImageModel: draftSettings.defaultImageModel.trim() || undefined,
        defaultVideoModel: draftSettings.defaultVideoModel.trim() || undefined,
        language: draftSettings.language || "zh-CN",
      };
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
      }
    } catch (err) {
      setBusySettings(false);
      setBanner(
        `保存设置失败：${err instanceof Error ? err.message : String(err)}`,
        "err"
      );
    }
  }, [applyIncomingState, busySettings, draftSettings, setBanner]);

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
        setLightboxMedia(null);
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
    async (targetPath: string, createFolder = "") => {
      const app = appRef.current;
      if (!app) return;
      setDirBrowser((prev) => ({ ...prev, loading: true, error: "" }));
      try {
        const args: Record<string, unknown> = {};
        if (targetPath) args.path = targetPath;
        if (createFolder) args.createFolder = createFolder;
        const res = await callServerTool<{
          currentPath?: string;
          parentPath?: string | null;
          shortcuts?: DirBrowserState["shortcuts"];
          directories?: DirBrowserState["directories"];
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
      }: {
        autoSave?: boolean;
        mode?: "outputDir" | "download";
        downloadPaths?: string[];
      } = {}
    ) => {
      setDirBrowser({
        ...INITIAL_DIR_BROWSER,
        open: true,
        loading: true,
        autoSave: Boolean(autoSave),
        mode: mode === "download" ? "download" : "outputDir",
        downloadPaths: Array.isArray(downloadPaths) ? [...downloadPaths] : [],
      });
      loadDirectoryListing(startPath);
    },
    [loadDirectoryListing]
  );

  const handleConfirmDirBrowser = React.useCallback(async () => {
    const app = appRef.current;
    if (!app) return;
    const chosen = dirBrowser.currentPath.trim();
    if (!chosen || chosen === "__DRIVES__") return;
    const mode = dirBrowser.mode;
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
            else failCount += 1;
          } catch {
            failCount += 1;
          }
        }
        if (okCount > 0) {
          setBanner(
            `已下载 ${okCount} 个文件至：${chosen}${failCount ? `（${failCount} 个失败）` : ""}`,
            failCount ? "warn" : "ok"
          );
        } else {
          setBanner(`下载失败（${failCount} 个文件未保存成功）。`, "err");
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
    () => getGalleryMediaSequence(projectJobs, activeFilter),
    [projectJobs, activeFilter]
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

      if (e.key !== "Escape") return;

      // Exact Escape layering:
      // ConfirmModal > LightboxModal > CreateProjectModal > DirBrowserModal > PromptModal > ComposerPopover > SettingsModal > AuthModal > NarrowSidebar
      if (confirmModal) {
        setConfirmModal(null);
        return;
      }
      if (lightboxMedia) {
        setLightboxMedia(null);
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
    handleOpenLightbox,
    lightboxMedia,
    navSequence,
    promptModalJobId,
    showAuthDrawer,
    showSettingsDrawer,
    sidebarOpenNarrow,
  ]);

  const sidebarActive = isNarrow ? sidebarOpenNarrow : !sidebarCollapsedWide;

  return (
    <I18nProvider lang={language}>
      <MotionConfig reducedMotion="user">
        <div className="studio-app">
        <AmbientShader theme={theme} />

        <Topbar
          state={state}
          theme={theme}
          sidebarActive={sidebarActive}
          busyCredits={busyCredits}
          showAuthDrawer={showAuthDrawer}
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
            activeFilter={activeFilter}
            counts={counts}
            isNarrow={isNarrow}
            sidebarCollapsedWide={sidebarCollapsedWide}
            sidebarOpenNarrow={sidebarOpenNarrow}
            busyProject={busyProject}
            busySyncMedia={busySyncMedia}
            syncProgress={syncProgress}
            onCloseNarrow={() => setSidebarOpenNarrow(false)}
            onSelectFilter={handleSelectFilter}
            onRefreshProjects={handleRefreshProjects}
            onOpenCreateProject={() => {
              setNewProjectTitleDraft("");
              setCreateProjectModalOpen(true);
            }}
            onSelectProject={handleSelectProject}
            onSyncProjectMedia={handleSyncProjectMedia}
            onOpenSettings={() => {
              setShowSettingsDrawer(true);
              setShowAuthDrawer(false);
              setDraftSettings({
                proxyServer: state.settings.proxyServer || "",
                flowUrl: state.settings.flowUrl || "https://flow.google.com",
                outputDir: state.outputDir || state.settings.outputDir || "",
                defaultImageModel:
                  state.settings.defaultImageModel || "Nano Banana 3",
                defaultVideoModel:
                  state.settings.defaultVideoModel || "Omni 1.2 Flash",
                language: normalizeLanguage(state.settings.language || language),
              });
              if (isNarrow) setSidebarOpenNarrow(false);
            }}
          />

          <div className="studio-main-col">
            <MainStage
              jobs={projectJobs}
              focusJobId={state.focusJobId}
              activeFilter={activeFilter}
              counts={counts}
              previewCache={previewCache}
              multiSelectMode={multiSelectMode}
              selectedMediaMap={selectedMediaMap}
              busyBatchAction={busyBatchAction}
              deletingMediaMap={deletingMediaMap}
              retryingJobIds={retryingJobIds}
              onSelectFilter={handleSelectFilter}
              onToggleMultiselect={() => {
                setMultiSelectMode((prev) => {
                  const next = !prev;
                  if (!next) setSelectedMediaMap(new Map());
                  return next;
                });
              }}
              onSelectAllMedia={() => {
                const seq = getGalleryMediaSequence(projectJobs, activeFilter);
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
                  title: "批量删除确认",
                  message: `确定要删除选中的 ${items.length} 个媒体文件及其记录吗？此操作不可撤销。`,
                  confirmText: `确认删除 (${items.length})`,
                  checkboxLabel: "同时删除 Google Flow 网页项目中的对应媒体",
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
                  title: "删除任务确认",
                  message: "确定要删除这条任务记录吗？此操作不可撤销。",
                  confirmText: "确认删除",
                  ...(hasRemote
                    ? {
                        checkboxLabel: "同时删除 Google Flow 网页项目中的对应媒体",
                        checkboxDefaultChecked: state.auth?.status === "logged_in",
                      }
                    : {}),
                  onConfirm: (checked) => handleDeleteJob(jid, Boolean(checked)),
                });
              }}
              onDeleteMedia={(p, jid) =>
                setConfirmModal({
                  title: "删除媒体确认",
                  message: `确定要删除「${basenameOf(p)}」及其本地文件吗？此操作不可撤销。`,
                  confirmText: "确认删除",
                  checkboxLabel: "同时删除 Google Flow 网页项目中的对应媒体",
                  checkboxDefaultChecked: state.auth?.status === "logged_in",
                  onConfirm: (checked) => handleDeleteMedia(p, jid, Boolean(checked)),
                })
              }
            />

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
          </div>
        </div>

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
          draftSettings={draftSettings}
          modelsState={state.models}
          pluginInfo={state.pluginInfo}
          updateResult={updateResult}
          busySettings={busySettings}
          busyUpdateCheck={busyUpdateCheck}
          busyUpdateApply={busyUpdateApply}
          activeAlert={activeAlert}
          onDismissAlert={dismissActiveAlert}
          onClose={() => setShowSettingsDrawer(false)}
          onChangeField={(field, value) =>
            setDraftSettings((prev) => ({ ...prev, [field]: value }))
          }
          onBrowseOutdir={() =>
            openDirBrowser(draftSettings.outputDir || state.outputDir || "", {
              autoSave: false,
            })
          }
          onSave={handleSaveSettings}
          onCheckUpdate={handleCheckPluginUpdate}
          onApplyUpdate={handleApplyPluginUpdate}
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
              setBanner("已复制提示词到剪贴板。", "info");
            } catch {
              setBanner("当前环境不支持一键复制，请手动选中复制。", "warn");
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
          onClose={() => setLightboxMedia(null)}
          onSaveCopy={handleSaveMediaCopy}
          onOpenDownloadBrowser={(p) =>
            openDirBrowser(state.outputDir || state.settings?.outputDir || "", {
              mode: "download",
              downloadPaths: [p],
            })
          }
          onOpenInSidePane={handleOpenInSidePane}
          onReuseJob={(jobId) => {
            setLightboxMedia(null);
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
            setLightboxMedia(null);
            setBanner("已设为创作参考图。", "info");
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
            setLightboxMedia(null);
            setBanner("已切换为视频首尾帧模式并将该图设为尾帧。", "info");
          }}
          onRequestDelete={(p, jid) =>
            setConfirmModal({
              title: "删除媒体确认",
              message: `确定要删除「${basenameOf(p)}」及其本地文件吗？此操作不可撤销。`,
              confirmText: "确认删除",
              checkboxLabel: "同时删除 Google Flow 网页项目中的对应媒体",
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
              loadDirectoryListing(targetPath);
            }
          }}
          onCreateFolder={(name) => {
            if (!dirBrowser.loading) {
              loadDirectoryListing(dirBrowser.currentPath, name);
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
