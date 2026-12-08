import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  applyHostFonts,
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";

const app = new App({ name: "Google Flow Studio", version: "2.0.0" }, {});

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const PREVIEW_CONCURRENCY = 4;

const DEFAULT_IMAGE_MODELS = [
  { id: "Nano Banana 2.1", label: "Nano Banana 2.1" },
  { id: "Nano Banana 2 Lite", label: "Nano Banana 2 Lite" },
  { id: "Nano Banana Pro", label: "Nano Banana Pro" },
];

const DEFAULT_VIDEO_MODELS = [
  { id: "Veo 3.1 - Lite", label: "Veo 3.1 - Lite" },
  { id: "Veo 3.1 - Fast", label: "Veo 3.1 - Fast" },
  { id: "Veo 3.1 - Quality", label: "Veo 3.1 - Quality" },
  { id: "Omni 1.2 Flash", label: "Omni 1.2 Flash" },
  { id: "Omni 1.1 Flash", label: "Omni 1.1 Flash" },
];

const IMAGE_RATIOS = [
  { value: "16:9", label: "16:9 横屏" },
  { value: "9:16", label: "9:16 竖屏" },
  { value: "1:1", label: "1:1 方形" },
  { value: "4:3", label: "4:3 标准" },
  { value: "3:4", label: "3:4 竖版" },
];

const VIDEO_RATIOS = [
  { value: "16:9", label: "16:9 横屏" },
  { value: "9:16", label: "9:16 竖屏" },
];

const LOGO_SVG = `
<svg viewBox="0 0 128 128" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <linearGradient id="gf-grad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#4285F4"/>
      <stop offset="50%" stop-color="#9B72CB"/>
      <stop offset="100%" stop-color="#D96570"/>
    </linearGradient>
  </defs>
  <rect x="14" y="14" width="100" height="100" rx="24" fill="url(#gf-grad)"/>
  <path d="M40 46h48v10H52v12h28v10H52v18H40V46z" fill="#ffffff"/>
  <circle cx="86" cy="84" r="8" fill="#ffffff"/>
</svg>
`;

const ICON_SIDEBAR = `
<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="3" y="3" width="18" height="18" rx="2"></rect>
  <line x1="9" y1="3" x2="9" y2="21"></line>
</svg>
`;

const ICON_IMAGE = `
<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="3" y="3" width="18" height="18" rx="2"></rect>
  <circle cx="8.5" cy="8.5" r="1.5"></circle>
  <path d="M21 15l-5-5L5 21"></path>
</svg>
`;

const ICON_VIDEO = `
<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="2" y="5" width="15" height="14" rx="2"></rect>
  <polygon points="23 7 17 12 23 17 23 7"></polygon>
</svg>
`;

const ICON_SPARK = `
<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
</svg>
`;

const ICON_REFRESH = `
<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <polyline points="23 4 23 10 17 10"></polyline>
  <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
</svg>
`;

const ICON_FOLDER = `
<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
</svg>
`;

const ICON_PLAY = `
<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
  <polygon points="7 4 20 12 7 20 7 4"></polygon>
</svg>
`;

const ICON_ALERT = `
<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <circle cx="12" cy="12" r="10"></circle>
  <line x1="12" y1="8" x2="12" y2="12"></line>
  <line x1="12" y1="16" x2="12.01" y2="16"></line>
</svg>
`;

let state = {
  auth: {
    status: "unknown",
    accountHint: "",
    lastVerifiedAt: null,
    notes: "",
  },
  account: {
    email: "",
    displayName: "",
    credits: null,
    creditsResetAt: null,
    recaptchaReady: null,
    activeProjectId: "",
    lastSyncedAt: null,
    lastError: "",
  },
  settings: {
    flowUrl: "https://flow.google.com",
    proxyServer: "",
    defaultMode: "image",
    defaultImageModel: "Nano Banana 2.1",
    defaultVideoModel: "Veo 3.1 - Lite",
    defaultAspectRatio: "16:9",
    defaultDuration: 8,
    defaultResolution: "720p",
    defaultCount: 1,
    maxCreditsPerJob: 100,
    autoTranslatePrompt: true,
    outputDir: "",
  },
  jobs: [],
  models: null,
  outputDir: "",
  focusJobId: null,
  notice: null,
};

let canMessage = false;
let canOpenLink = false;

let activeFilter = "all"; // "all" | "image" | "video" | "queue"
let sidebarCollapsedWide = false;
let sidebarOpenNarrow = false;
let lastNarrowViewport = typeof window !== "undefined" ? window.innerWidth < 768 : false;

let showAuthDrawer = false;
let authDrawerToggledByUser = false;
let showSettingsDrawer = false;

let activePopover = null; // null | "params" | "refs"

let promptModalJobId = null;
let confirmModal = null; // { title, message, confirmText, onConfirm }
let multiSelectMode = false;
let selectedMediaMap = new Map(); // path -> { path, jobId }

let dirBrowser = {
  open: false,
  loading: false,
  autoSave: false,
  mode: "outputDir", // "outputDir" | "download"
  downloadPaths: [],
  currentPath: "",
  parentPath: null,
  shortcuts: [],
  directories: [],
  newFolderName: "",
  error: "",
};

let busyGenerate = false;
let busyAuth = false;
let busyCredits = false;
let busySettings = false;
let busyUpload = false;
let busyProject = false;
let busySyncMedia = false;
let createProjectModalOpen = false;
let newProjectTitleDraft = "";

let bannerMessage = null; // { text: string, level: "info" | "warn" | "err" }
let toastTimer = null;
let knownJobStatuses = new Map();
let dismissedStateSignature = "";
let dismissedNoticeText = "";

let lightboxMedia = null; // { path, filename, mimeType, jobId, exists }
let lightboxSaveCopyDraft = "";
let activeSaveCopyPath = "";
let saveCopyTargetDraft = "";

let authReturnFocusEl = null;
let settingsReturnFocusEl = null;
let dirBrowserReturnFocusEl = null;
let promptReturnFocusEl = null;
let lightboxReturnFocusEl = null;

let pollTimer = null;
let formInitialized = false;
let shellMounted = false;
let isPromptComposing = false;
let pendingMainStageRender = false;
let composerRenderSeq = 0;

const previewCache = new Map(); // path -> { loading?, previewable, dataUrl, mimeType, size, reason, error }
const pendingPreviewPaths = new Set();
const previewQueue = [];
let activePreviewWorkers = 0;

const draft = {
  mode: "image",
  prompt: "",
  model: "Nano Banana 2.1",
  aspectRatio: "16:9",
  count: "1",
  duration: "8",
  resolution: "720p",
  refPathInput: "",
  referenceImagePaths: [],
  endFramePath: "",
  autoTranslatePrompt: true,
};

const draftSettings = {
  proxyServer: "",
  flowUrl: "https://flow.google.com",
  outputDir: "",
  maxCreditsPerJob: "100",
  defaultImageModel: "Nano Banana 2.1",
  defaultVideoModel: "Veo 3.1 - Lite",
};

const rootEl = document.getElementById("root");

function isNarrowViewport() {
  return window.innerWidth < 768;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function fileBaseName(filePath) {
  const parts = String(filePath || "").split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

function formatTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(iso);
  }
}

function formatCredits(credits) {
  if (typeof credits === "number" && Number.isFinite(credits)) {
    return `${credits.toLocaleString("en-US")} 积分`;
  }
  return "-- 积分";
}

function authBadgeInfo(status) {
  switch (status) {
    case "logged_in":
      return { label: "已就绪", cls: "badge-ok" };
    case "logged_out":
      return { label: "需登录", cls: "badge-err" };
    case "needs_attention":
      return { label: "验证受阻", cls: "badge-warn" };
    default:
      return { label: "未连接", cls: "badge-muted" };
  }
}

function jobBadgeInfo(status) {
  switch (status) {
    case "completed":
      return { label: "已完成", cls: "badge-ok" };
    case "running":
      return { label: "生成中", cls: "badge-accent" };
    case "queued":
      return { label: "排队中", cls: "badge-muted" };
    case "failed":
      return { label: "失败", cls: "badge-err" };
    case "cancelled":
      return { label: "已取消", cls: "badge-warn" };
    default:
      return { label: status || "未知", cls: "badge-muted" };
  }
}

function isSafeDataUrl(url) {
  return (
    typeof url === "string" &&
    /^data:(?:image|video)\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(url)
  );
}

function extractToolError(res, fallback) {
  const sc = res?.structuredContent;
  if (sc && typeof sc === "object") {
    if (sc.error) return String(sc.error);
    if (sc.message) return String(sc.message);
  }
  const textPart = Array.isArray(res?.content)
    ? res.content.find((c) => c?.type === "text" && c.text)?.text
    : "";
  return textPart || fallback;
}

function getModelsForMode(mode) {
  const defaults = mode === "video" ? DEFAULT_VIDEO_MODELS : DEFAULT_IMAGE_MODELS;
  const fromState =
    mode === "video" ? state.models?.video : state.models?.image;
  const list = [];
  const seen = new Set();

  const pushModel = (item) => {
    if (!item) return;
    const id = typeof item === "string" ? item : item.id || item.name || item.label;
    if (!id || seen.has(id)) return;
    seen.add(id);
    const label =
      typeof item === "string"
        ? item
        : item.label || item.displayName || item.name || id;
    list.push({ id, label });
  };

  if (Array.isArray(fromState)) {
    fromState.forEach(pushModel);
  }
  defaults.forEach(pushModel);
  return list;
}

function syncDraftSettingsFromState() {
  draftSettings.proxyServer = state.settings.proxyServer || "";
  draftSettings.flowUrl = state.settings.flowUrl || "https://flow.google.com";
  draftSettings.outputDir = state.outputDir || state.settings.outputDir || "";
  draftSettings.maxCreditsPerJob = String(
    state.settings.maxCreditsPerJob ?? 100
  );
  draftSettings.defaultImageModel =
    state.settings.defaultImageModel || "Nano Banana 2.1";
  draftSettings.defaultVideoModel =
    state.settings.defaultVideoModel || "Veo 3.1 - Lite";
}

function syncFormDefaultsOnce() {
  if (formInitialized) return false;
  formInitialized = true;
  draft.mode = state.settings.defaultMode === "video" ? "video" : "image";
  draft.model =
    draft.mode === "video"
      ? state.settings.defaultVideoModel || "Veo 3.1 - Lite"
      : state.settings.defaultImageModel || "Nano Banana 2.1";
  draft.aspectRatio = state.settings.defaultAspectRatio || "16:9";
  if (draft.mode === "video" && !["16:9", "9:16"].includes(draft.aspectRatio)) {
    draft.aspectRatio = "16:9";
  }
  draft.count = String(state.settings.defaultCount || 1);
  draft.duration = String(state.settings.defaultDuration || 8);
  draft.resolution = state.settings.defaultResolution || "720p";
  draft.autoTranslatePrompt = state.settings.autoTranslatePrompt !== false;
  return true;
}

function switchMode(nextMode) {
  const mode = nextMode === "video" ? "video" : "image";
  if (draft.mode === mode) return;
  draft.mode = mode;
  if (mode === "video") {
    if (!["16:9", "9:16"].includes(draft.aspectRatio)) {
      draft.aspectRatio = "16:9";
    }
    const videoModels = getModelsForMode("video");
    if (!videoModels.some((m) => m.id === draft.model)) {
      draft.model = state.settings.defaultVideoModel || videoModels[0]?.id || "Veo 3.1 - Lite";
    }
    if (draft.endFramePath.trim() && draft.referenceImagePaths.length > 1) {
      draft.referenceImagePaths = [draft.referenceImagePaths[0]];
    }
  } else {
    if (activePopover === "resolution" || activePopover === "duration") {
      activePopover = null;
    }
    const imageModels = getModelsForMode("image");
    if (!imageModels.some((m) => m.id === draft.model)) {
      draft.model = state.settings.defaultImageModel || imageModels[0]?.id || "Nano Banana 2.1";
    }
  }
  renderComposer();
}

function setBanner(text, level = "info") {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (!text) {
    bannerMessage = null;
    renderAlert();
    return;
  }
  bannerMessage = { text: String(text), level };
  renderAlert();
  if (level === "info" || level === "ok") {
    toastTimer = setTimeout(() => {
      bannerMessage = null;
      toastTimer = null;
      renderAlert();
    }, 3800);
  } else if (level === "warn") {
    toastTimer = setTimeout(() => {
      bannerMessage = null;
      toastTimer = null;
      renderAlert();
    }, 6000);
  }
}

function getStateAlertInfo() {
  const sig = JSON.stringify({
    authStatus: state.auth?.status || "",
    authNotes: state.auth?.notes || "",
    recaptchaReady: state.account?.recaptchaReady ?? null,
    lastError: state.account?.lastError || "",
  });

  if (state.account?.recaptchaReady === false) {
    const text =
      state.account?.lastError ||
      "reCAPTCHA Enterprise 未加载，请在设置中配置 Proxy Server 后重试。";
    return { text, level: "err", sig };
  }
  if (state.auth?.status === "needs_attention") {
    const text =
      state.auth.notes ||
      "检测到人机验证或异常活动拦截，请在浏览器完成验证或重新导入最新 Cookie。";
    return { text, level: "warn", sig };
  }
  if (state.auth?.status === "logged_out") {
    const text =
      state.auth.notes || "当前会话未登录或已过期，请导入有效 Cookie 后继续。";
    return { text, level: "warn", sig };
  }
  if (state.account?.lastError) {
    return { text: state.account.lastError, level: "warn", sig };
  }
  return null;
}

function resolveActiveAlert() {
  if (bannerMessage) {
    return { ...bannerMessage, kind: "manual" };
  }
  if (state.notice) {
    const noticeObj =
      typeof state.notice === "string"
        ? { text: state.notice, level: "info" }
        : {
            text: state.notice.text || "",
            level: state.notice.isWarn ? "warn" : "info",
          };
    if (noticeObj.text && dismissedNoticeText !== noticeObj.text) {
      return { ...noticeObj, kind: "notice" };
    }
  }
  const stateAlert = getStateAlertInfo();
  if (stateAlert && dismissedStateSignature !== stateAlert.sig) {
    return { text: stateAlert.text, level: stateAlert.level, kind: "state", sig: stateAlert.sig };
  }
  return null;
}

function hasActiveJobs(jobs) {
  return (jobs || []).some((j) => j.status === "queued" || j.status === "running");
}

function syncPolling() {
  const active = hasActiveJobs(state.jobs);
  if (active && !pollTimer) {
    pollTimer = setInterval(() => {
      refreshState({ silent: true });
    }, 2000);
  } else if (!active && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function isComposerBusyInteracting() {
  const activeEl = document.activeElement;
  const composerSlot = document.getElementById("composer-slot");
  if (isPromptComposing) return true;
  if (activePopover !== null) return true;
  if (activeEl && composerSlot && composerSlot.contains(activeEl)) return true;
  return false;
}

function jobMatchesMode(job, mode) {
  if (job.mode === mode) return true;
  if (Array.isArray(job.outputs)) {
    return job.outputs.some((o) =>
      mode === "image"
        ? o?.mimeType?.startsWith("image/")
        : o?.mimeType?.startsWith("video/")
    );
  }
  return false;
}

function maybeResetFilterForFocusJob(focusJobId) {
  if (!focusJobId) return;
  const job = (state.jobs || []).find((j) => j.id === focusJobId);
  if (!job) return;
  if (activeFilter === "image" && !jobMatchesMode(job, "image")) {
    activeFilter = "all";
  } else if (activeFilter === "video" && !jobMatchesMode(job, "video")) {
    activeFilter = "all";
  } else if (activeFilter === "queue" && job.status !== "queued" && job.status !== "running") {
    activeFilter = "all";
  }
}

function applyIncomingState(data) {
  if (!data || typeof data !== "object") return;
  if (data.state && typeof data.state === "object") {
    data = data.state;
  }
  const prevAuthDrawer = showAuthDrawer;
  const prevStatusSnapshot = new Map(knownJobStatuses);
  state = {
    ...state,
    ...data,
    auth: { ...state.auth, ...(data.auth || {}) },
    account: { ...state.account, ...(data.account || {}) },
    settings: { ...state.settings, ...(data.settings || {}) },
    jobs: Array.isArray(data.jobs) ? data.jobs : state.jobs,
    models: data.models || state.models,
  };

  // Detect active job completion/failure transitions and surface live Toast feedback
  const nextStatusMap = new Map();
  let transitionToast = null;
  for (const job of state.jobs || []) {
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
  knownJobStatuses = nextStatusMap;
  if (transitionToast) {
    setBanner(transitionToast.text, transitionToast.level);
  }

  if (data.focusJobId) {
    maybeResetFilterForFocusJob(data.focusJobId);
  }

  if (!authDrawerToggledByUser) {
    showAuthDrawer = state.auth?.status !== "logged_in";
  } else if (state.auth?.status === "logged_in" && showAuthDrawer === true && busyAuth) {
    showAuthDrawer = false;
  }

  const defaultsJustInitialized = syncFormDefaultsOnce();
  if (!showSettingsDrawer) {
    syncDraftSettingsFromState();
  }
  syncPolling();

  ensureAppShell();
  renderTopbar();
  renderSidebar();
  renderAlert();
  renderMainStage();

  if (prevAuthDrawer !== showAuthDrawer) {
    renderAuthDrawer();
  }
  if (defaultsJustInitialized && !isComposerBusyInteracting()) {
    renderComposer();
  }

  loadMissingImagePreviews();
}

async function refreshState({ silent = false } = {}) {
  try {
    const res = await app.callServerTool({ name: "get_state", arguments: {} });
    if (res?.isError) {
      if (!silent) setBanner(`刷新失败：${extractToolError(res, "未知错误")}`, "err");
      return;
    }
    if (res?.structuredContent) {
      applyIncomingState(res.structuredContent);
    }
  } catch (err) {
    if (!silent) setBanner(`刷新失败：${err?.message || err}`, "err");
  }
}

async function loadModelsList() {
  try {
    const res = await app.callServerTool({ name: "flow_list_models", arguments: {} });
    if (!res?.isError && res?.structuredContent) {
      const sc = res.structuredContent;
      if (sc.image || sc.video || sc.models) {
        state.models = sc.models || { image: sc.image, video: sc.video };
        if (!isComposerBusyInteracting()) {
          renderComposer();
        }
      }
    }
  } catch {
    // Optional if older server does not expose flow_list_models
  }
}

async function handleRefreshCredits() {
  if (busyCredits) return;
  busyCredits = true;
  renderTopbar();
  try {
    const res = await app.callServerTool({
      name: "flow_get_account_status",
      arguments: { refresh: true },
    });
    busyCredits = false;
    if (res?.isError || res?.structuredContent?.ok === false) {
      renderTopbar();
      setBanner(`同步账号与积分失败：${extractToolError(res, "请检查网络或代理设置")}`, "err");
      return;
    }
    if (res?.structuredContent?.state) {
      applyIncomingState(res.structuredContent.state);
    } else if (res?.structuredContent) {
      applyIncomingState(res.structuredContent);
    } else {
      renderTopbar();
    }
    setBanner(
      `已同步账号状态与积分（${formatCredits(state.account?.credits)}）。`,
      "info"
    );
  } catch (err) {
    busyCredits = false;
    renderTopbar();
    setBanner(`同步账号与积分失败：${err?.message || err}`, "err");
  }
}

function enqueuePreviewPath(filePath) {
  if (!filePath || previewCache.has(filePath) || pendingPreviewPaths.has(filePath)) {
    return;
  }
  pendingPreviewPaths.add(filePath);
  previewQueue.push(filePath);
}

async function runPreviewWorker() {
  while (previewQueue.length > 0) {
    const filePath = previewQueue.shift();
    if (!filePath) continue;
    previewCache.set(filePath, { loading: true, previewable: false, dataUrl: null });
    try {
      const res = await app.callServerTool({
        name: "get_media_preview",
        arguments: { path: filePath },
      });
      if (res?.isError) {
        previewCache.set(filePath, { previewable: false, dataUrl: null });
      } else {
        previewCache.set(
          filePath,
          res?.structuredContent || { previewable: false, dataUrl: null }
        );
      }
    } catch {
      previewCache.set(filePath, { previewable: false, dataUrl: null });
    } finally {
      pendingPreviewPaths.delete(filePath);
    }
    renderMainStage();
    if (lightboxMedia?.path === filePath) {
      updateLightboxStage();
    }
  }
}

function loadMissingImagePreviews() {
  const jobs = state.jobs || [];
  for (const job of jobs) {
    for (const out of job.outputs || []) {
      if (
        out?.exists !== false &&
        out?.mimeType?.startsWith("image/") &&
        out.path &&
        !previewCache.has(out.path)
      ) {
        enqueuePreviewPath(out.path);
      }
    }
  }
  while (activePreviewWorkers < PREVIEW_CONCURRENCY && previewQueue.length > 0) {
    activePreviewWorkers += 1;
    runPreviewWorker().finally(() => {
      activePreviewWorkers = Math.max(0, activePreviewWorkers - 1);
      if (previewQueue.length > 0 && activePreviewWorkers < PREVIEW_CONCURRENCY) {
        loadMissingImagePreviews();
      }
    });
  }
}

async function handleLoadVideoPreview(filePath) {
  previewCache.set(filePath, { loading: true, previewable: false, dataUrl: null });
  renderMainStage();
  if (lightboxMedia?.path === filePath) updateLightboxStage();
  try {
    const res = await app.callServerTool({
      name: "get_media_preview",
      arguments: { path: filePath, includeVideoDataUrl: true },
    });
    if (res?.isError || res?.structuredContent?.ok === false) {
      previewCache.set(filePath, {
        previewable: false,
        dataUrl: null,
        error: extractToolError(res, "无法内联播放，请使用侧边栏打开"),
      });
      renderMainStage();
      if (lightboxMedia?.path === filePath) updateLightboxStage();
      setBanner(extractToolError(res, "无法加载视频内联预览，请点击在侧边栏播放"), "warn");
      return;
    }
    const payload = res?.structuredContent || { previewable: false, dataUrl: null };
    previewCache.set(filePath, payload);
    if (!payload.previewable || !isSafeDataUrl(payload.dataUrl)) {
      setBanner(payload.reason || "视频体积超出内联上限，请点击「在侧边栏播放」。", "warn");
    }
    renderMainStage();
    if (lightboxMedia?.path === filePath) updateLightboxStage();
  } catch (err) {
    previewCache.set(filePath, { previewable: false, dataUrl: null });
    renderMainStage();
    if (lightboxMedia?.path === filePath) updateLightboxStage();
    setBanner(`视频内联预览失败：${err?.message || err}`, "err");
  }
}

async function openInSidePane(filePath) {
  try {
    const uri = filePath.startsWith("file://") ? filePath : `file://${filePath}`;
    await app.request(
      {
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri },
      },
      z.object({ isError: z.boolean().optional() }).passthrough()
    );
  } catch (err) {
    setBanner(`无法在侧边栏打开文件：${filePath}（${err?.message || err}）`, "err");
  }
}

async function handleSaveMediaCopy(sourcePath, targetPath) {
  try {
    const args = { sourcePath };
    if (targetPath && targetPath.trim()) {
      args.targetPath = targetPath.trim();
    }
    const res = await app.callServerTool({
      name: "save_media_copy",
      arguments: args,
    });
    if (res?.isError || res?.structuredContent?.ok === false) {
      setBanner(`另存副本失败：${extractToolError(res, "未知错误")}`, "err");
      return;
    }
    const savedPath = res?.structuredContent?.savedPath || "";
    activeSaveCopyPath = "";
    saveCopyTargetDraft = "";
    lightboxSaveCopyDraft = "";
    renderMainStage({ force: true });
    if (lightboxMedia) renderLightbox({ force: true });
    setBanner(`已保存副本至：${savedPath || "下载目录"}`, "info");
  } catch (err) {
    setBanner(`另存副本失败：${err?.message || err}`, "err");
  }
}

async function handleDeleteMedia(filePath, jobId) {
  try {
    const args = { path: filePath, deleteFile: true };
    if (jobId) args.jobId = jobId;
    const res = await app.callServerTool({
      name: "delete_media",
      arguments: args,
    });
    if (res?.isError || res?.structuredContent?.ok === false) {
      setBanner(`删除媒体失败：${extractToolError(res, "未知错误")}`, "err");
      return;
    }
    previewCache.delete(filePath);
    if (lightboxMedia?.path === filePath) {
      closeLightbox();
    }
    if (res?.structuredContent?.state) {
      applyIncomingState(res.structuredContent.state);
    } else {
      await refreshState({ silent: true });
    }
    setBanner("已删除媒体文件及记录。", "info");
  } catch (err) {
    setBanner(`删除媒体失败：${err?.message || err}`, "err");
  }
}

async function handleOpenExternalFlow() {
  const url = state.settings.flowUrl || "https://flow.google.com";
  try {
    if (canOpenLink) {
      await app.openLink({ url });
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
    showAuthDrawer = true;
    renderTopbar();
    renderAuthDrawer();
    setBanner("已打开 Google Flow。在浏览器登录并导出 Cookie 后粘贴到下方导入。", "info");
  } catch (err) {
    setBanner(`打开外部链接失败，请手动访问：${url}（${err?.message || err}）`, "err");
  }
}

async function handleImportCookies() {
  if (busyAuth) return;
  const el = document.getElementById("cookie-input");
  const cookiesText = (el?.value || "").trim();
  if (!cookiesText) {
    setBanner("请先粘贴导出的 Cookie JSON、Cookie 请求头或 cookies.txt 内容。", "warn");
    el?.focus();
    return;
  }
  if (el) el.value = "";

  busyAuth = true;
  renderAuthDrawer();
  setBanner("正在导入 Cookie 并校验会话与积分…", "info");
  try {
    const res = await app.callServerTool({
      name: "browser_import_cookies",
      arguments: {
        cookiesText,
        url: state.settings.flowUrl || undefined,
      },
    });
    busyAuth = false;
    if (res?.isError || res?.structuredContent?.ok === false) {
      renderAuthDrawer();
      setBanner(`导入失败：${extractToolError(res, "Cookie 格式无效或网络受限")}`, "err");
      return;
    }
    const payload = res?.structuredContent;
    if (payload?.state) {
      applyIncomingState(payload.state);
    }
    if (payload?.auth?.status === "logged_in") {
      authDrawerToggledByUser = false;
      showAuthDrawer = false;
      renderTopbar();
      renderAuthDrawer();
      setBanner(
        `会话验证通过，已导入 ${payload.importedCount || 0} 条 Cookie${payload.auth.accountHint ? `（${payload.auth.accountHint}）` : ""}。`,
        "info"
      );
    } else {
      showAuthDrawer = true;
      renderTopbar();
      renderAuthDrawer();
      setBanner(
        `已导入 ${payload?.importedCount || 0} 条 Cookie，但尚未通过验证：${payload?.auth?.notes || "请确认 Cookie 包含完整 .google.com 会话后重试。"}`,
        "warn"
      );
    }
  } catch (err) {
    busyAuth = false;
    renderAuthDrawer();
    setBanner(`导入失败：${err?.message || err}`, "err");
  }
}

async function handleCheckAuth() {
  if (busyAuth) return;
  busyAuth = true;
  renderAuthDrawer();
  setBanner("正在检测本地浏览器会话与账号状态…", "info");
  try {
    const res = await app.callServerTool({
      name: "browser_check_auth",
      arguments: { url: state.settings.flowUrl || undefined },
    });
    busyAuth = false;
    if (res?.isError || res?.structuredContent?.ok === false) {
      renderAuthDrawer();
      setBanner(`检测失败：${extractToolError(res, "未知错误")}`, "err");
      return;
    }
    const payload = res?.structuredContent;
    if (payload?.state) {
      applyIncomingState(payload.state);
    }
    if (payload?.auth?.status === "logged_in") {
      renderAuthDrawer();
      setBanner(
        `会话有效${payload.auth.accountHint ? `（${payload.auth.accountHint}）` : ""}，当前余额 ${formatCredits(state.account?.credits)}。`,
        "info"
      );
    } else {
      showAuthDrawer = true;
      renderTopbar();
      renderAuthDrawer();
      setBanner("当前未登录或会话已失效，请重新导入本地浏览器 Cookie。", "warn");
    }
  } catch (err) {
    busyAuth = false;
    renderAuthDrawer();
    setBanner(`检测失败：${err?.message || err}`, "err");
  }
}

async function handleClearAuth() {
  if (busyAuth) return;
  busyAuth = true;
  renderAuthDrawer();
  try {
    const res = await app.callServerTool({ name: "browser_clear_auth", arguments: {} });
    busyAuth = false;
    authDrawerToggledByUser = false;
    showAuthDrawer = true;
    if (res?.structuredContent?.state) {
      applyIncomingState(res.structuredContent.state);
    }
    renderTopbar();
    renderAuthDrawer();
    setBanner("已清除本地会话配置。", "info");
  } catch (err) {
    busyAuth = false;
    renderAuthDrawer();
    setBanner(`清除失败：${err?.message || err}`, "err");
  }
}

async function handleSaveSettings() {
  if (busySettings) return;
  busySettings = true;
  renderSettingsDrawer();
  try {
    const patch = {
      proxyServer: draftSettings.proxyServer.trim(),
      flowUrl: draftSettings.flowUrl.trim() || "https://flow.google.com",
      outputDir: draftSettings.outputDir.trim(),
      maxCreditsPerJob: null,
      defaultImageModel: draftSettings.defaultImageModel.trim() || undefined,
      defaultVideoModel: draftSettings.defaultVideoModel.trim() || undefined,
    };
    const res = await app.callServerTool({
      name: "update_settings",
      arguments: patch,
    });
    busySettings = false;
    if (res?.isError || res?.structuredContent?.ok === false) {
      renderSettingsDrawer();
      setBanner(`保存设置失败：${extractToolError(res, "未知错误")}`, "err");
      return;
    }
    if (res?.structuredContent) {
      applyIncomingState(res.structuredContent);
      syncDraftSettingsFromState();
      showSettingsDrawer = false;
      renderTopbar();
      renderSettingsDrawer();
      setBanner("设置已保存。", "info");
    }
  } catch (err) {
    busySettings = false;
    renderSettingsDrawer();
    setBanner(`保存设置失败：${err?.message || err}`, "err");
  }
}

function addReferencePath() {
  const val = draft.refPathInput.trim();
  if (!val) return;
  if (draft.mode === "video" && draft.endFramePath.trim() && draft.referenceImagePaths.length >= 1) {
    setBanner("已设置尾帧时处于首尾帧 (Frames) 模式，仅允许 1 张首帧图片。", "warn");
    return;
  }
  if (!draft.referenceImagePaths.includes(val)) {
    draft.referenceImagePaths = [...draft.referenceImagePaths, val];
  }
  draft.refPathInput = "";
  renderComposer();
}

function removeReferencePath(index) {
  draft.referenceImagePaths = draft.referenceImagePaths.filter((_, i) => i !== index);
  renderComposer();
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

async function handleReferenceFileUpload(file, target) {
  if (!file || busyUpload) return;
  if (file.size > MAX_UPLOAD_BYTES) {
    setBanner(`文件「${file.name}」超过 10 MiB 大小限制，请选择更小的图片。`, "err");
    return;
  }
  if (
    target === "ref" &&
    draft.mode === "video" &&
    draft.endFramePath.trim() &&
    draft.referenceImagePaths.length >= 1
  ) {
    setBanner("已设置尾帧时处于首尾帧 (Frames) 模式，仅允许 1 张首帧图片。", "warn");
    return;
  }

  busyUpload = true;
  renderComposer();
  try {
    const dataUrl = await readFileAsDataUrl(file);
    const res = await app.callServerTool({
      name: "upload_reference_media",
      arguments: {
        filename: file.name || "upload.png",
        mimeType: file.type || undefined,
        dataBase64: dataUrl,
      },
    });
    busyUpload = false;
    if (res?.isError || res?.structuredContent?.ok === false) {
      renderComposer();
      setBanner(`上传参考图失败：${extractToolError(res, "未知错误")}`, "err");
      return;
    }
    const uploadedPath = res?.structuredContent?.path;
    if (!uploadedPath) {
      renderComposer();
      setBanner("上传参考图失败：服务端未返回文件路径。", "err");
      return;
    }
    previewCache.set(uploadedPath, {
      previewable: true,
      dataUrl,
      mimeType: res?.structuredContent?.mimeType || file.type || "image/png",
    });
    if (target === "endFrame") {
      draft.endFramePath = uploadedPath;
      if (draft.mode === "video" && draft.referenceImagePaths.length > 1) {
        draft.referenceImagePaths = [draft.referenceImagePaths[0]];
        setBanner("已设为尾帧（首尾帧模式），已保留第 1 张图片作为首帧。", "info");
      }
    } else {
      if (!draft.referenceImagePaths.includes(uploadedPath)) {
        draft.referenceImagePaths = [...draft.referenceImagePaths, uploadedPath];
      }
    }
    renderComposer();
  } catch (err) {
    busyUpload = false;
    renderComposer();
    setBanner(`上传参考图失败：${err?.message || err}`, "err");
  }
}

function buildGeneratePayload() {
  const prompt = draft.prompt.trim();
  const payload = {
    mode: draft.mode,
    prompt,
    model: draft.model,
    aspectRatio: draft.aspectRatio,
    count: Number(draft.count || 1),
    autoTranslatePrompt: Boolean(draft.autoTranslatePrompt),
  };
  if (draft.referenceImagePaths.length > 0) {
    payload.referenceImagePaths = [...draft.referenceImagePaths];
    payload.referenceImagePath = draft.referenceImagePaths[0];
  }
  if (draft.mode === "video") {
    payload.duration = Number(draft.duration || 8);
    payload.resolution = draft.resolution || "720p";
    if (draft.endFramePath.trim()) {
      payload.endFramePath = draft.endFramePath.trim();
    }
  }
  return payload;
}

async function handleDirectGenerate() {
  if (busyGenerate) return;
  const prompt = draft.prompt.trim();
  if (!prompt) {
    setBanner("请先输入创作提示词。", "warn");
    document.getElementById("prompt-input")?.focus();
    return;
  }

  busyGenerate = true;
  activePopover = null;
  renderComposer();
  try {
    const args = {
      ...buildGeneratePayload(),
      wait: false,
    };
    const res = await app.callServerTool({
      name: "flow_generate",
      arguments: args,
    });
    busyGenerate = false;
    if (res?.isError || res?.structuredContent?.ok === false) {
      renderComposer();
      setBanner(`提交生成失败：${extractToolError(res, "请检查参数或登录状态")}`, "err");
      return;
    }
    draft.prompt = "";
    const payload = res?.structuredContent;
    if (payload?.state) {
      applyIncomingState(payload.state);
    } else {
      await refreshState({ silent: true });
    }
    renderComposer();
    setBanner(
      `已加入执行队列${payload?.job?.id ? ` (${payload.job.id})` : ""}，正在后台渲染…`,
      "info"
    );
  } catch (err) {
    busyGenerate = false;
    renderComposer();
    setBanner(`提交生成失败：${err?.message || err}`, "err");
  }
}

async function handleAiPolishAndGenerate() {
  if (busyGenerate || !canMessage) return;
  const prompt = draft.prompt.trim();
  if (!prompt) {
    setBanner("请先输入创作提示词。", "warn");
    document.getElementById("prompt-input")?.focus();
    return;
  }

  busyGenerate = true;
  activePopover = null;
  renderComposer();
  try {
    const payloadArgs = buildGeneratePayload();
    const created = await app.callServerTool({
      name: "create_job",
      arguments: payloadArgs,
    });
    if (created?.isError || created?.structuredContent?.ok === false) {
      busyGenerate = false;
      renderComposer();
      setBanner(`创建任务失败：${extractToolError(created, "未知错误")}`, "err");
      return;
    }
    const sc = created?.structuredContent;
    if (sc?.state) {
      applyIncomingState(sc.state);
    }
    const job = sc?.job;
    const modeLabel = draft.mode === "video" ? "Veo 视频" : "图片";
    const lines = [
      `[google-flow-action:generate] jobId=${job?.id || ""}`,
      `请按 google-flow skill 为该${modeLabel}任务润色/中译英提示词，并调用 flow_generate 执行：`,
      `- 模式：${payloadArgs.mode}`,
      `- 模型：${payloadArgs.model}`,
      `- 画幅：${payloadArgs.aspectRatio}`,
      `- 数量：${payloadArgs.count}`,
      payloadArgs.mode === "video" ? `- 时长/分辨率：${payloadArgs.duration}s · ${payloadArgs.resolution}` : null,
      payloadArgs.referenceImagePaths?.length
        ? `- 参考图：${payloadArgs.referenceImagePaths.join(", ")}`
        : null,
      payloadArgs.endFramePath ? `- 尾帧：${payloadArgs.endFramePath}` : null,
      `- 原始提示词：${prompt}`,
    ].filter(Boolean);

    await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: lines.join("\n") }],
    });
    busyGenerate = false;
    draft.prompt = "";
    renderComposer();
    setBanner(`已发送至 AI 助手润色并生成 (${job?.id || ""})。`, "info");
  } catch (err) {
    busyGenerate = false;
    renderComposer();
    setBanner(`AI 润色提交失败：${err?.message || err}`, "err");
  }
}

async function handleCancelJob(jobId) {
  try {
    const res = await app.callServerTool({
      name: "flow_cancel_job",
      arguments: { jobId },
    });
    if (res?.isError || res?.structuredContent?.ok === false) {
      setBanner(`取消任务失败：${extractToolError(res, "未知错误")}`, "err");
      return;
    }
    if (res?.structuredContent?.state) {
      applyIncomingState(res.structuredContent.state);
    } else {
      await refreshState({ silent: true });
    }
    setBanner(`已请求取消任务 ${jobId}。`, "info");
  } catch (err) {
    setBanner(`取消任务失败：${err?.message || err}`, "err");
  }
}

async function handleDeleteJob(jobId) {
  try {
    const res = await app.callServerTool({
      name: "delete_job",
      arguments: { jobId, deleteFiles: true },
    });
    if (res?.isError || res?.structuredContent?.ok === false) {
      setBanner(`删除失败：${extractToolError(res, "未知错误")}`, "err");
      return;
    }
    if (res?.structuredContent?.state) {
      applyIncomingState(res.structuredContent.state);
    } else {
      await refreshState({ silent: true });
    }
  } catch (err) {
    setBanner(`删除失败：${err?.message || err}`, "err");
  }
}

function handleReuseJob(jobId) {
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job) return;
  draft.mode = job.mode === "video" ? "video" : "image";
  draft.prompt = job.prompt || "";
  draft.aspectRatio = job.aspectRatio || "16:9";
  if (draft.mode === "video" && !["16:9", "9:16"].includes(draft.aspectRatio)) {
    draft.aspectRatio = "16:9";
  }
  draft.count = String(job.count || 1);
  draft.duration = String(job.duration || 8);
  draft.resolution = job.resolution || "720p";
  draft.model =
    job.model ||
    (draft.mode === "video"
      ? state.settings.defaultVideoModel || "Veo 3.1 - Lite"
      : state.settings.defaultImageModel || "Nano Banana 2.1");
  const refs = Array.isArray(job.referenceImagePaths) && job.referenceImagePaths.length > 0
    ? [...job.referenceImagePaths]
    : job.referenceImagePath
      ? [job.referenceImagePath]
      : [];
  draft.referenceImagePaths = refs;
  draft.endFramePath = job.endFramePath || "";
  if (draft.mode === "video" && draft.endFramePath.trim() && draft.referenceImagePaths.length > 1) {
    draft.referenceImagePaths = [draft.referenceImagePaths[0]];
  }
  draft.autoTranslatePrompt = job.autoTranslatePrompt !== false;
  renderComposer();
  document.getElementById("prompt-input")?.focus();
  setBanner("已将历史任务参数填入创作栏。", "info");
}

function setActiveFilter(nextFilter) {
  activeFilter = nextFilter;
  if (isNarrowViewport()) {
    sidebarOpenNarrow = false;
  }
  renderSidebar();
  renderMainStage();
}

function restoreFocusEl(el) {
  if (el && typeof el.focus === "function" && document.contains(el)) {
    try {
      el.focus();
    } catch {
      // ignore focus restoration failure
    }
  }
}

function openLightboxForMedia(filePath, jobId) {
  if (!lightboxMedia) {
    lightboxReturnFocusEl = document.activeElement;
  }
  const job = (state.jobs || []).find((j) => j.id === jobId) ||
    (state.jobs || []).find((j) => (j.outputs || []).some((o) => o.path === filePath));
  const out = (job?.outputs || []).find((o) => o.path === filePath);
  const mimeType =
    out?.mimeType ||
    (/\.(mp4|webm|mov)$/i.test(filePath) ? "video/mp4" : "image/png");
  lightboxSaveCopyDraft = "";
  lightboxMedia = {
    path: filePath,
    filename: out?.filename || fileBaseName(filePath),
    mimeType,
    jobId: job?.id || jobId || "",
    exists: out?.exists !== false,
  };
  renderLightbox();

  if (out?.exists !== false) {
    const cached = previewCache.get(filePath);
    if (mimeType.startsWith("video/")) {
      if (!cached?.previewable || !isSafeDataUrl(cached?.dataUrl)) {
        handleLoadVideoPreview(filePath);
      }
    } else if (mimeType.startsWith("image/")) {
      if (!cached) {
        enqueuePreviewPath(filePath);
        loadMissingImagePreviews();
      }
    }
  }
}

function getGalleryMediaSequence() {
  const jobs = state.jobs || [];
  const items = [];
  const pushJobOutputs = (job, filterMode) => {
    const outputs = Array.isArray(job?.outputs) ? job.outputs : [];
    for (const out of outputs) {
      if (!out?.path || out.exists === false) continue;
      const isImg = out?.mimeType?.startsWith("image/") || (!out?.mimeType && job.mode === "image");
      const isVid = out?.mimeType?.startsWith("video/") || (!out?.mimeType && job.mode === "video");
      if (
        filterMode === "all" ||
        filterMode === "queue" ||
        (filterMode === "image" && isImg) ||
        (filterMode === "video" && isVid)
      ) {
        items.push({ path: out.path, jobId: job.id });
      }
    }
  };

  if (activeFilter === "queue") {
    const activeJobs = jobs.filter((j) => j.status === "queued" || j.status === "running");
    const historyJobs = jobs.filter((j) => j.status !== "queued" && j.status !== "running");
    for (const job of activeJobs) pushJobOutputs(job, "queue");
    for (const job of historyJobs) pushJobOutputs(job, "queue");
  } else {
    for (const job of jobs) pushJobOutputs(job, activeFilter);
  }
  return items;
}

function closeLightbox() {
  lightboxMedia = null;
  renderLightbox();
  const prev = lightboxReturnFocusEl;
  lightboxReturnFocusEl = null;
  restoreFocusEl(prev);
}

function computeFilterCounts() {
  const jobs = state.jobs || [];
  let allCount = 0;
  let imageCount = 0;
  let videoCount = 0;

  for (const job of jobs) {
    const outputs = Array.isArray(job.outputs) ? job.outputs : [];
    const isActive = job.status === "queued" || job.status === "running";
    if (outputs.length > 0) {
      for (const out of outputs) {
        allCount += 1;
        if (out?.mimeType?.startsWith("image/") || (!out?.mimeType && job.mode === "image")) {
          imageCount += 1;
        } else if (out?.mimeType?.startsWith("video/") || (!out?.mimeType && job.mode === "video")) {
          videoCount += 1;
        }
      }
    } else if (!isActive) {
      // Completed with empty outputs, failed, or cancelled
      allCount += 1;
      if (job.mode === "video") {
        videoCount += 1;
      } else {
        imageCount += 1;
      }
    }
  }

  return {
    all: allCount,
    image: imageCount,
    video: videoCount,
    queue: jobs.length,
  };
}

function ensureAppShell() {
  if (shellMounted) return;
  shellMounted = true;
  rootEl.innerHTML = `
    <div class="studio-app">
      <div id="topbar-slot"></div>
      <div class="studio-body">
        <div id="sidebar-slot"></div>
        <div class="studio-main-col">
          <main id="main-stage-slot"></main>
          <div class="composer-area-wrap">
            <div id="alert-slot"></div>
            <div id="composer-slot"></div>
          </div>
        </div>
      </div>
      <div id="auth-drawer-slot"></div>
      <div id="settings-drawer-slot"></div>
      <div id="prompt-modal-slot"></div>
      <div id="project-modal-slot"></div>
      <div id="lightbox-slot"></div>
      <div id="dir-browser-slot"></div>
      <div id="confirm-modal-slot"></div>
    </div>
  `;
}

function renderTopbar() {
  const slot = document.getElementById("topbar-slot");
  if (!slot) return;

  const authInfo = authBadgeInfo(state.auth?.status);
  const rawAccountLabel = state.account?.email || state.auth?.accountHint || "";
  const accountLabel =
    rawAccountLabel || (state.auth?.status === "logged_in" ? "已登录账号" : "未登录");
  const avatarDataUrl = state.account?.avatarDataUrl || "";
  const avatarInitial = (rawAccountLabel || "U").trim().charAt(0).toUpperCase();
  const creditsLabel = formatCredits(state.account?.credits);
  const sidebarActive = isNarrowViewport() ? sidebarOpenNarrow : !sidebarCollapsedWide;

  slot.innerHTML = `
    <header class="studio-topbar">
      <div class="topbar-left">
        <button
          class="icon-btn ${sidebarActive ? "active-toggle" : ""}"
          id="btn-toggle-sidebar"
          type="button"
          title="展开或收起侧边栏"
          aria-label="切换侧边栏"
        >${ICON_SIDEBAR}</button>
        <div class="brand">
          <div class="brand-logo">${LOGO_SVG}</div>
          <h1 class="brand-title">Google Flow Studio</h1>
        </div>
      </div>
      <div class="topbar-right">
        <div class="credits-pill" id="credits-pill">
          <span class="credits-pill-val">${ICON_SPARK}<span>${escapeHtml(creditsLabel)}</span></span>
          <button
            class="credits-refresh-btn ${busyCredits ? "is-spinning" : ""}"
            id="btn-refresh-credits"
            type="button"
            title="同步 Flow 实时账号与积分"
            aria-label="同步 Flow 实时账号与积分"
            ${busyCredits ? "disabled" : ""}
          >${ICON_REFRESH}</button>
        </div>
        <button class="btn btn-xs ${showSettingsDrawer ? "active-toggle" : ""}" id="btn-toggle-settings-drawer" type="button">设置</button>
        <button
          class="user-account-pill ${showAuthDrawer ? "active-toggle" : ""}"
          id="btn-toggle-auth-drawer"
          type="button"
          title="${escapeHtml(accountLabel)} · 点击管理账号与 Cookie"
        >
          ${
            isSafeDataUrl(avatarDataUrl)
              ? `<img class="user-avatar-img" src="${escapeHtml(avatarDataUrl)}" alt="用户头像" />`
              : `<span class="user-avatar-fallback" aria-hidden="true">${escapeHtml(avatarInitial)}</span>`
          }
          <span class="account-email">${escapeHtml(accountLabel)}</span>
          <span class="badge ${authInfo.cls}">${authInfo.label}</span>
        </button>
      </div>
    </header>
  `;

  document.getElementById("btn-toggle-sidebar")?.addEventListener("click", () => {
    if (isNarrowViewport()) {
      sidebarOpenNarrow = !sidebarOpenNarrow;
    } else {
      sidebarCollapsedWide = !sidebarCollapsedWide;
    }
    renderTopbar();
    renderSidebar();
  });

  document.getElementById("btn-toggle-auth-drawer")?.addEventListener("click", () => {
    authDrawerToggledByUser = true;
    showAuthDrawer = !showAuthDrawer;
    if (showAuthDrawer) {
      authReturnFocusEl = document.activeElement;
      showSettingsDrawer = false;
    } else {
      authReturnFocusEl = null;
    }
    renderTopbar();
    renderAuthDrawer();
    renderSettingsDrawer();
  });

  document.getElementById("btn-toggle-settings-drawer")?.addEventListener("click", () => {
    showSettingsDrawer = !showSettingsDrawer;
    if (showSettingsDrawer) {
      settingsReturnFocusEl = document.activeElement;
      showAuthDrawer = false;
      syncDraftSettingsFromState();
    } else {
      settingsReturnFocusEl = null;
    }
    renderTopbar();
    renderSettingsDrawer();
    renderAuthDrawer();
  });

  document.getElementById("btn-refresh-credits")?.addEventListener("click", handleRefreshCredits);
  if (activePopover) clampComposerPopoverHeight();
}

function renderSidebar() {
  const slot = document.getElementById("sidebar-slot");
  if (!slot) return;

  const counts = computeFilterCounts();
  const narrow = isNarrowViewport();
  const sidebarClasses = ["studio-sidebar"];
  if (!narrow && sidebarCollapsedWide) sidebarClasses.push("collapsed-wide");
  if (narrow && sidebarOpenNarrow) sidebarClasses.push("open-narrow");
  const isHidden = narrow ? !sidebarOpenNarrow : sidebarCollapsedWide;

  const outDirSummary = state.outputDir || state.settings?.outputDir || "默认目录";
  const projectId = state.account?.activeProjectId || "";
  const projectTitle = state.account?.activeProjectTitle || "";
  const projectList = Array.isArray(state.account?.projects) ? state.account.projects : [];
  const projectOptions = [...projectList];
  if (projectId && !projectOptions.some((p) => p.id === projectId)) {
    projectOptions.unshift({ id: projectId, title: projectTitle });
  }
  const projectTooltip = projectTitle && projectId ? `${projectTitle} (${projectId})` : projectTitle || projectId;

  slot.innerHTML = `
    ${narrow && sidebarOpenNarrow ? `<div class="sidebar-backdrop" id="sidebar-backdrop"></div>` : ""}
    <aside
      id="studio-sidebar"
      class="${sidebarClasses.join(" ")}"
      aria-label="视图筛选"
      aria-hidden="${isHidden ? "true" : "false"}"
      ${isHidden ? "inert" : ""}
    >
      <div class="sidebar-section">
        <div class="sidebar-section-header">
          <span class="sidebar-label">工作区视图</span>
          <button class="sidebar-close-btn" id="btn-close-sidebar" type="button" title="关闭导航栏" aria-label="关闭导航栏">×</button>
        </div>
        <nav class="sidebar-nav">
          <button class="sidebar-nav-item ${activeFilter === "all" ? "active" : ""}" id="sidebar-filter-all" data-filter="all" type="button">
            <span class="sidebar-nav-left">全部媒体</span>
            <span class="sidebar-count">${counts.all}</span>
          </button>
          <button class="sidebar-nav-item ${activeFilter === "image" ? "active" : ""}" id="sidebar-filter-image" data-filter="image" type="button">
            <span class="sidebar-nav-left">图片</span>
            <span class="sidebar-count">${counts.image}</span>
          </button>
          <button class="sidebar-nav-item ${activeFilter === "video" ? "active" : ""}" id="sidebar-filter-video" data-filter="video" type="button">
            <span class="sidebar-nav-left">Veo 视频</span>
            <span class="sidebar-count">${counts.video}</span>
          </button>
          <button class="sidebar-nav-item ${activeFilter === "queue" ? "active" : ""}" id="sidebar-filter-queue" data-filter="queue" type="button">
            <span class="sidebar-nav-left">队列与历史</span>
            <span class="sidebar-count">${counts.queue}</span>
          </button>
        </nav>
      </div>

      <div class="sidebar-footer">
        <div class="sidebar-meta-box">
          <div class="row-between">
            <span class="sidebar-meta-title">当前项目</span>
            <div class="row" style="gap:4px;">
              <button class="btn btn-xs" id="btn-sidebar-refresh-projects" type="button" ${busyProject ? "disabled" : ""} title="从 Flow 同步项目列表">${busyProject ? "…" : "刷新"}</button>
              <button class="btn btn-xs btn-tinted" id="btn-sidebar-new-project" type="button" ${busyProject ? "disabled" : ""}>+ 新建</button>
            </div>
          </div>
          ${
            projectOptions.length > 0
              ? `
                <select id="project-select" class="sidebar-project-select" aria-label="切换 Flow 项目" title="${escapeHtml(projectTooltip)}" ${busyProject ? "disabled" : ""}>
                  ${projectOptions
                    .map((p) => {
                      const label = p.title ? p.title : `Project ${p.id.slice(0, 8)}`;
                      return `<option value="${escapeHtml(p.id)}" ${p.id === projectId ? "selected" : ""}>${escapeHtml(label)}</option>`;
                    })
                    .join("")}
                </select>
              `
              : `<span class="sidebar-meta-val">暂无项目，点「刷新」或「+ 新建」</span>`
          }
          ${
            projectId
              ? `<span class="sidebar-meta-val" title="${escapeHtml(projectTooltip)}">${escapeHtml(projectId)}</span>`
              : ""
          }
          <button class="btn btn-xs btn-tinted sidebar-full-btn" id="btn-sidebar-sync-media" type="button" ${busySyncMedia || !projectId ? "disabled" : ""}>
            ${busySyncMedia ? "正在同步媒体…" : "同步项目媒体"}
          </button>
        </div>
        <div class="sidebar-meta-box">
          <div class="row-between">
            <span class="sidebar-meta-title">输出目录</span>
            <button class="btn btn-xs btn-tinted" id="btn-sidebar-browse-outdir" type="button">浏览</button>
          </div>
          <span class="sidebar-meta-val" title="${escapeHtml(outDirSummary)}">${escapeHtml(outDirSummary)}</span>
        </div>
        <div class="sidebar-quick-actions">
          <button class="btn btn-xs btn-tinted" id="btn-sidebar-settings" type="button">工作台设置</button>
        </div>
      </div>
    </aside>
  `;

  document.getElementById("sidebar-backdrop")?.addEventListener("click", () => {
    sidebarOpenNarrow = false;
    renderTopbar();
    renderSidebar();
  });

  document.getElementById("btn-close-sidebar")?.addEventListener("click", () => {
    sidebarOpenNarrow = false;
    renderTopbar();
    renderSidebar();
  });

  slot.querySelectorAll("[data-filter]").forEach((el) => {
    el.addEventListener("click", () => {
      const next = el.getAttribute("data-filter") || "all";
      setActiveFilter(next);
    });
  });

  document.getElementById("btn-sidebar-refresh-projects")?.addEventListener("click", handleRefreshProjects);
  document.getElementById("btn-sidebar-new-project")?.addEventListener("click", () => {
    newProjectTitleDraft = "";
    createProjectModalOpen = true;
    renderCreateProjectModal();
  });
  document.getElementById("project-select")?.addEventListener("change", (e) => {
    const nextId = e.target.value;
    if (nextId) handleSelectProject(nextId);
  });
  document.getElementById("btn-sidebar-sync-media")?.addEventListener("click", handleSyncProjectMedia);

  document.getElementById("btn-sidebar-browse-outdir")?.addEventListener("click", () => {
    if (isNarrowViewport()) {
      sidebarOpenNarrow = false;
      renderTopbar();
      renderSidebar();
    }
    openDirBrowser(state.outputDir || state.settings?.outputDir || "", { autoSave: true });
  });

  document.getElementById("btn-sidebar-settings")?.addEventListener("click", () => {
    settingsReturnFocusEl = document.activeElement;
    showSettingsDrawer = true;
    showAuthDrawer = false;
    syncDraftSettingsFromState();
    if (isNarrowViewport()) sidebarOpenNarrow = false;
    renderTopbar();
    renderSidebar();
    renderSettingsDrawer();
    renderAuthDrawer();
  });
}

function renderInlineModalAlertHtml(activeAlert) {
  if (!activeAlert) return "";
  return `
    <div class="modal-inline-alert ${activeAlert.level}" role="status">
      <div class="modal-inline-alert-text">${escapeHtml(activeAlert.text)}</div>
      <button class="modal-inline-alert-dismiss" type="button" aria-label="关闭提示">×</button>
    </div>
  `;
}

function dismissActiveAlert(activeAlert) {
  if (!activeAlert) return;
  if (activeAlert.kind === "notice") {
    dismissedNoticeText = activeAlert.text;
  } else if (activeAlert.kind === "state") {
    dismissedStateSignature = activeAlert.sig || "";
  }
  bannerMessage = null;
  renderAlert();
}

function bindInlineModalAlert(container, activeAlert) {
  if (!container) return;
  container.innerHTML = renderInlineModalAlertHtml(activeAlert);
  container.querySelector(".modal-inline-alert-dismiss")?.addEventListener("click", () => {
    dismissActiveAlert(activeAlert);
  });
}

function renderAlert() {
  const slot = document.getElementById("alert-slot");
  const activeAlert = resolveActiveAlert();
  if (slot) {
    if (!activeAlert) {
      slot.innerHTML = "";
    } else {
      slot.innerHTML = `
        <div class="alert-banner ${activeAlert.level}" role="status">
          <div class="alert-banner-text">${escapeHtml(activeAlert.text)}</div>
          <button class="alert-dismiss" id="btn-dismiss-alert" type="button" aria-label="关闭提示">×</button>
        </div>
      `;
      document.getElementById("btn-dismiss-alert")?.addEventListener("click", () => {
        dismissActiveAlert(activeAlert);
      });
    }
  }
  bindInlineModalAlert(document.getElementById("auth-inline-alert-slot"), activeAlert);
  bindInlineModalAlert(document.getElementById("settings-inline-alert-slot"), activeAlert);
  if (activePopover) clampComposerPopoverHeight();
}

function renderMediaThumbMarkup(out, job) {
  const isImg = out.mimeType?.startsWith("image/");
  const isVideo = out.mimeType?.startsWith("video/");
  const cached = previewCache.get(out.path);

  if (out.exists === false) {
    const filename = out.filename || fileBaseName(out.path);
    return `
      <div class="media-placeholder missing-file">
        <span class="media-placeholder-title" title="${escapeHtml(filename)}">
          ${ICON_ALERT}
          <span class="media-placeholder-filename">${escapeHtml(filename)}</span>
        </span>
        <span>文件不存在/已移除</span>
      </div>
    `;
  }

  if (isImg) {
    if (cached?.previewable && isSafeDataUrl(cached.dataUrl)) {
      return `
        <button class="media-thumb-btn" data-lightbox-path="${escapeHtml(out.path)}" data-lightbox-job="${escapeHtml(job.id)}" type="button" title="点击查看详情">
          <img src="${escapeHtml(cached.dataUrl)}" alt="${escapeHtml(out.filename || fileBaseName(out.path))}" />
        </button>
      `;
    }
    return `
      <button class="media-thumb-btn" data-lightbox-path="${escapeHtml(out.path)}" data-lightbox-job="${escapeHtml(job.id)}" type="button" title="点击查看详情">
        <div class="media-placeholder">
          ${ICON_IMAGE}
          <span>${cached?.loading ? "正在加载缩略图…" : "点击查看详情"}</span>
        </div>
      </button>
    `;
  }

  if (isVideo) {
    if (cached?.previewable && isSafeDataUrl(cached.dataUrl)) {
      return `<video class="media-video-player" controls playsinline preload="none" src="${escapeHtml(cached.dataUrl)}"></video>`;
    }
    const filename = out.filename || "Veo 视频";
    return `
      <button class="media-thumb-btn" data-lightbox-path="${escapeHtml(out.path)}" data-lightbox-job="${escapeHtml(job.id)}" type="button" title="点击查看详情或播放">
        <div class="media-placeholder">
          <span class="media-placeholder-title" title="${escapeHtml(filename)}">
            ${ICON_VIDEO}
            <span class="media-placeholder-filename">${escapeHtml(filename)}</span>
          </span>
          <span>${cached?.loading ? "正在读取视频…" : "点击查看详情或内联预览"}</span>
        </div>
      </button>
    `;
  }

  return `<div class="media-placeholder">${ICON_IMAGE}<span>文件已保存</span></div>`;
}

function renderGalleryMediaCard(out, job) {
  const isVideo = out.mimeType?.startsWith("video/");
  const cached = previewCache.get(out.path);
  const isMissing = out.exists === false;
  const isFocus = state.focusJobId && state.focusJobId === job.id;
  const isSaveOpen = activeSaveCopyPath === out.path;
  const modeLabel = isVideo || job.mode === "video" ? "Veo" : "图片";
  const badgeRight = job.aspectRatio || "16:9";

  const isSelected = multiSelectMode && selectedMediaMap.has(out.path);
  return `
    <article class="gallery-card ${isFocus ? "highlight" : ""} ${isSelected ? "is-selected" : ""}" data-media-path="${escapeHtml(out.path)}" data-job-id="${escapeHtml(job.id)}">
      <div class="gallery-media-wrap">
        ${renderMediaThumbMarkup(out, job)}
        ${
          multiSelectMode && !isMissing
            ? `
              <button
                class="gallery-select-check ${isSelected ? "checked" : ""}"
                type="button"
                data-toggle-select-media="${escapeHtml(out.path)}"
                data-select-job-id="${escapeHtml(job.id)}"
                aria-label="${isSelected ? "取消选中" : "选中此项"}"
                aria-pressed="${isSelected ? "true" : "false"}"
              >${isSelected ? "✓" : ""}</button>
            `
            : ""
        }
        <div class="gallery-overlay-badges ${multiSelectMode ? "with-select" : ""}">
          <span class="overlay-pill">${escapeHtml(modeLabel)}${job.model ? ` · ${escapeHtml(job.model)}` : ""}</span>
          <span class="overlay-pill">${escapeHtml(badgeRight)}</span>
        </div>
      </div>
      <div class="gallery-card-body">
        <div class="gallery-prompt-excerpt" title="${escapeHtml(job.prompt || "")}">${escapeHtml(job.prompt || out.filename || fileBaseName(out.path))}</div>
        <div class="gallery-meta-line">${escapeHtml(out.filename || fileBaseName(out.path))} · ${escapeHtml(formatTime(job.createdAt))}</div>
        <div class="media-actions">
          ${
            !isMissing
              ? `
                <button class="btn btn-xs" data-lightbox-path="${escapeHtml(out.path)}" data-lightbox-job="${escapeHtml(job.id)}" type="button" title="查看详情与元信息">详情</button>
                ${
                  isVideo && !(cached?.previewable && isSafeDataUrl(cached?.dataUrl))
                    ? `<button class="btn btn-xs" data-preview-video="${escapeHtml(out.path)}" type="button" ${cached?.loading ? "disabled" : ""} title="内联加载并播放视频">内联预览</button>`
                    : ""
                }
                <button class="btn btn-xs" data-open-path="${escapeHtml(out.path)}" type="button" title="${isVideo ? "在侧边栏播放" : "在侧边栏打开"}">在侧边栏打开</button>
                <button class="btn btn-xs btn-tinted" data-download-media="${escapeHtml(out.path)}" type="button" title="选择下载目录并保存到本地">下载</button>
              `
              : ""
          }
          <button class="btn btn-xs" data-reuse-job="${escapeHtml(job.id)}" type="button" title="复用任务参数">复用</button>
          <button class="btn btn-xs btn-danger" data-delete-media="${escapeHtml(out.path)}" data-media-job-id="${escapeHtml(job.id)}" type="button" title="删除文件及记录">删除</button>
        </div>
      </div>
    </article>
  `;
}

function renderGalleryStatusCard(job) {
  const badge = jobBadgeInfo(job.status);
  const isFocus = state.focusJobId && state.focusJobId === job.id;
  const modeLabel = job.mode === "video" ? "Veo 视频" : "图片";
  return `
    <article class="gallery-card gallery-status-card ${isFocus ? "highlight" : ""}" data-job-card="${escapeHtml(job.id)}">
      <div class="row-between">
        <div class="row">
          <span class="badge badge-muted">${modeLabel}</span>
          <span class="badge ${badge.cls}">${badge.label}</span>
        </div>
        <span class="muted-text">${escapeHtml(formatTime(job.createdAt))}</span>
      </div>
      <div class="gallery-prompt-excerpt">${escapeHtml(job.prompt || "(无提示词)")}</div>
      ${
        job.error
          ? `<div class="job-error">${escapeHtml(job.error)}</div>`
          : `<div class="muted-text">${
              job.status === "completed" ? "任务已完成（暂无本地输出文件）" : "任务未生成输出"
            }</div>`
      }
      <div class="media-actions">
        <button class="btn btn-xs" data-reuse-job="${escapeHtml(job.id)}" type="button" title="复用任务参数">复用</button>
        <button class="btn btn-xs btn-danger" data-delete-job="${escapeHtml(job.id)}" type="button" title="删除任务记录">删除</button>
      </div>
    </article>
  `;
}

function renderJobCard(job) {
  const badge = jobBadgeInfo(job.status);
  const isActive = job.status === "queued" || job.status === "running";
  const isFocus = state.focusJobId && state.focusJobId === job.id;
  const modeLabel = job.mode === "video" ? "Veo 视频" : "图片";
  const modelText = job.model ? ` · ${job.model}` : "";
  const extraVideo =
    job.mode === "video" && (job.duration || job.resolution)
      ? ` · ${escapeHtml(String(job.duration || 8))}s ${escapeHtml(job.resolution || "720p")}`
      : "";
  const creditsHtml =
    typeof job.creditsCost === "number" && job.creditsCost > 0
      ? `<span class="badge badge-muted">${ICON_SPARK}<span>${escapeHtml(String(job.creditsCost))} 积分</span></span>`
      : "";
  const optimizedHtml = job.optimizedPrompt
    ? `<span class="badge badge-accent" title="已包含润色或翻译后的执行提示词">已润色</span>`
    : "";

  const progressPct = Math.max(0, Math.min(100, Number(job.progress?.percent ?? (job.status === "running" ? 25 : 0))));
  const progressHtml = isActive
    ? `
      <div class="progress-wrap">
        <div class="progress-meta">
          <span>${escapeHtml(job.progress?.message || (job.status === "running" ? "正在执行生成…" : "排队等待执行…"))}</span>
          <span>${progressPct}%</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width: ${progressPct}%"></div>
        </div>
      </div>
    `
    : "";

  const outputs = Array.isArray(job.outputs) ? job.outputs : [];
  const thumbsHtml =
    outputs.length > 0
      ? `
        <div class="job-thumbs">
          ${outputs
            .slice(0, 4)
            .map((out) => {
              const cached = previewCache.get(out.path);
              const isImg = Boolean(out?.mimeType?.startsWith("image/"));
              if (out?.exists === false) {
                return `<span class="job-thumb-item job-thumb-missing" title="文件已移除">已删</span>`;
              }
              if (isImg && cached?.previewable && isSafeDataUrl(cached.dataUrl)) {
                return `
                  <button class="job-thumb-item" type="button" data-lightbox-path="${escapeHtml(out.path)}" data-lightbox-job="${escapeHtml(job.id)}" title="查看原图：${escapeHtml(out.filename || fileBaseName(out.path))}">
                    <img src="${escapeHtml(cached.dataUrl)}" alt="${escapeHtml(out.filename || "缩略图")}" />
                  </button>
                `;
              }
              if (isImg) {
                return `
                  <button class="job-thumb-item job-thumb-placeholder" type="button" data-lightbox-path="${escapeHtml(out.path)}" data-lightbox-job="${escapeHtml(job.id)}" title="${escapeHtml(out.filename || "图片")}">
                    ${ICON_IMAGE}
                  </button>
                `;
              }
              return `
                <button class="job-thumb-item job-thumb-video" type="button" data-lightbox-path="${escapeHtml(out.path)}" data-lightbox-job="${escapeHtml(job.id)}" title="查看视频：${escapeHtml(out.filename || fileBaseName(out.path))}">
                  ${ICON_PLAY}
                </button>
              `;
            })
            .join("")}
          ${outputs.length > 4 ? `<span class="job-thumb-more">+${outputs.length - 4}</span>` : ""}
        </div>
      `
      : "";

  return `
    <article class="job-card ${isFocus ? "highlight" : ""} ${isActive ? "active-job" : ""}" data-job-id="${escapeHtml(job.id)}">
      <div class="job-card-header row-between">
        <div class="job-card-badges">
          <span class="badge badge-muted">${modeLabel}</span>
          <span class="badge ${badge.cls}">${badge.label}</span>
          ${creditsHtml}
          ${optimizedHtml}
        </div>
        <div class="job-card-actions">
          <button class="btn btn-xs" data-view-prompt="${escapeHtml(job.id)}" type="button">查看提示词</button>
          ${
            isActive
              ? `<button class="btn btn-xs btn-danger" data-cancel-job="${escapeHtml(job.id)}" type="button">取消</button>`
              : `<button class="btn btn-xs" data-reuse-job="${escapeHtml(job.id)}" type="button">复用</button>`
          }
          <button class="btn btn-xs btn-danger" data-delete-job="${escapeHtml(job.id)}" type="button">删除</button>
        </div>
      </div>
      <div class="job-card-layout">
        ${thumbsHtml}
        <div class="job-card-main">
          <div class="muted-text">
            ${escapeHtml(job.aspectRatio || "16:9")} · x${escapeHtml(String(job.count || 1))}${escapeHtml(modelText)}${escapeHtml(extraVideo)} · ${escapeHtml(formatTime(job.createdAt))}
          </div>
          <div class="job-prompt job-prompt-single" title="${escapeHtml(job.prompt)}">${escapeHtml(job.prompt)}</div>
          ${progressHtml}
          ${job.error ? `<div class="job-error">${escapeHtml(job.error)}</div>` : ""}
        </div>
      </div>
    </article>
  `;
}

function renderMainStage({ force = false } = {}) {
  const slot = document.getElementById("main-stage-slot");
  if (!slot) return;

  const jobs = state.jobs || [];
  const allActiveJobs = jobs.filter((j) => j.status === "queued" || j.status === "running");
  const visibleActiveJobs =
    activeFilter === "image" || activeFilter === "video"
      ? allActiveJobs.filter((j) => j.mode === activeFilter)
      : allActiveJobs;

  if (!force && document.activeElement?.id === "save-copy-input") {
    pendingMainStageRender = true;
    const queueSection = document.getElementById("active-queue-section");
    if (queueSection) {
      if (visibleActiveJobs.length > 0) {
        const listEl = queueSection.querySelector(".jobs-list");
        if (listEl) {
          listEl.innerHTML = visibleActiveJobs.map(renderJobCard).join("");
          queueSection.querySelectorAll("[data-cancel-job]").forEach((el) => {
            el.addEventListener("click", () => handleCancelJob(el.getAttribute("data-cancel-job")));
          });
        }
      } else {
        queueSection.remove();
      }
    }
    return;
  }

  pendingMainStageRender = false;
  const prevScrollTop = slot.scrollTop;
  const counts = computeFilterCounts();

  const queueHtml =
    visibleActiveJobs.length > 0
      ? `
        <section class="queue-section-card" id="active-queue-section">
          <div class="stage-section-header">
            <h2 class="stage-section-title">实时任务队列 (${visibleActiveJobs.length})</h2>
            <span class="badge badge-accent">自动同步中</span>
          </div>
          <div class="jobs-list">
            ${visibleActiveJobs.map(renderJobCard).join("")}
          </div>
        </section>
      `
      : "";

  let galleryBodyHtml = "";
  let galleryTitle = "生成画廊";
  let galleryCount = 0;

  if (activeFilter === "queue") {
    const historyJobs = jobs.filter((j) => j.status !== "queued" && j.status !== "running");
    galleryTitle = "历史任务";
    galleryCount = historyJobs.length;
    galleryBodyHtml =
      historyJobs.length === 0
        ? `<div class="empty-state">${
            visibleActiveJobs.length > 0
              ? "当前任务正在队列中执行，完成后将记录在此处。"
              : "暂无任务记录，在下方输入提示词即可开始创作。"
          }</div>`
        : `<div class="jobs-list">${historyJobs.map(renderJobCard).join("")}</div>`;
  } else {
    const cards = [];
    for (const job of jobs) {
      const isActive = job.status === "queued" || job.status === "running";
      const outputs = Array.isArray(job.outputs) ? job.outputs : [];
      if (outputs.length > 0) {
        for (const out of outputs) {
          const isImg = out?.mimeType?.startsWith("image/") || (!out?.mimeType && job.mode === "image");
          const isVid = out?.mimeType?.startsWith("video/") || (!out?.mimeType && job.mode === "video");
          if (
            activeFilter === "all" ||
            (activeFilter === "image" && isImg) ||
            (activeFilter === "video" && isVid)
          ) {
            cards.push(renderGalleryMediaCard(out, job));
          }
        }
      } else if (!isActive) {
        if (activeFilter === "all" || job.mode === activeFilter) {
          cards.push(renderGalleryStatusCard(job));
        }
      }
    }

    galleryCount = cards.length;
    galleryTitle =
      activeFilter === "image"
        ? "图片画廊"
        : activeFilter === "video"
          ? "Veo 视频画廊"
          : "媒体画廊";

    galleryBodyHtml =
      cards.length === 0
        ? `<div class="empty-state">${
            visibleActiveJobs.length > 0
              ? "任务正在队列中执行，完成后结果将显示在此处。"
              : "暂无媒体作品，在下方输入提示词开始创作。"
          }</div>`
        : `<div class="gallery-grid">${cards.join("")}</div>`;
  }

  slot.innerHTML = `
    <div class="narrow-filter-bar" id="narrow-filter-bar" aria-label="快捷筛选">
      <button class="narrow-filter-chip ${activeFilter === "all" ? "active" : ""}" id="chip-filter-all" data-narrow-filter="all" type="button">全部 ${counts.all}</button>
      <button class="narrow-filter-chip ${activeFilter === "image" ? "active" : ""}" id="chip-filter-image" data-narrow-filter="image" type="button">图片 ${counts.image}</button>
      <button class="narrow-filter-chip ${activeFilter === "video" ? "active" : ""}" id="chip-filter-video" data-narrow-filter="video" type="button">视频 ${counts.video}</button>
      <button class="narrow-filter-chip ${activeFilter === "queue" ? "active" : ""}" id="chip-filter-queue" data-narrow-filter="queue" type="button">任务 ${counts.queue}</button>
    </div>

    ${queueHtml}

    <section class="stage-section" id="gallery-section">
      <div class="stage-section-header">
        <h2 class="stage-section-title">${galleryTitle} (${galleryCount})</h2>
        ${
          activeFilter !== "queue"
            ? `
              <div class="row" style="gap:6px;">
                ${
                  multiSelectMode
                    ? `
                      <span class="muted-text">已选 ${selectedMediaMap.size} 项</span>
                      <button class="btn btn-xs" id="btn-select-all-media" type="button">全选</button>
                      <button class="btn btn-xs" id="btn-clear-selected-media" type="button" ${selectedMediaMap.size === 0 ? "disabled" : ""}>取消全选</button>
                      <button class="btn btn-xs btn-tinted" id="btn-batch-download" type="button" ${selectedMediaMap.size === 0 ? "disabled" : ""}>批量下载 (${selectedMediaMap.size})</button>
                      <button class="btn btn-xs btn-danger" id="btn-batch-delete" type="button" ${selectedMediaMap.size === 0 ? "disabled" : ""}>批量删除 (${selectedMediaMap.size})</button>
                      <button class="btn btn-xs" id="btn-toggle-multiselect" type="button">完成</button>
                    `
                    : `<button class="btn btn-xs btn-tinted" id="btn-toggle-multiselect" type="button">多选</button>`
                }
              </div>
            `
            : ""
        }
      </div>
      ${galleryBodyHtml}
    </section>
  `;

  slot.scrollTop = prevScrollTop;

  // Bind multi-select & narrow filter chips
  document.getElementById("btn-toggle-multiselect")?.addEventListener("click", () => {
    multiSelectMode = !multiSelectMode;
    if (!multiSelectMode) selectedMediaMap.clear();
    renderMainStage();
  });
  document.getElementById("btn-select-all-media")?.addEventListener("click", () => {
    slot.querySelectorAll("[data-toggle-select-media]").forEach((el) => {
      const p = el.getAttribute("data-toggle-select-media");
      const jid = el.getAttribute("data-select-job-id") || "";
      if (p) selectedMediaMap.set(p, { path: p, jobId: jid });
    });
    renderMainStage();
  });
  document.getElementById("btn-clear-selected-media")?.addEventListener("click", () => {
    selectedMediaMap.clear();
    renderMainStage();
  });
  document.getElementById("btn-batch-download")?.addEventListener("click", () => {
    const paths = Array.from(selectedMediaMap.keys());
    if (paths.length === 0) return;
    openDirBrowser(state.outputDir || state.settings?.outputDir || "", {
      mode: "download",
      downloadPaths: paths,
    });
  });
  document.getElementById("btn-batch-delete")?.addEventListener("click", () => {
    const items = Array.from(selectedMediaMap.values());
    if (items.length === 0) return;
    openConfirmModal({
      title: "批量删除确认",
      message: `确定要删除选中的 ${items.length} 个媒体文件及其记录吗？此操作不可撤销。`,
      confirmText: `确认删除 (${items.length})`,
      onConfirm: async () => {
        await handleBatchDeleteMedia(items);
      },
    });
  });
  slot.querySelectorAll("[data-toggle-select-media]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const p = el.getAttribute("data-toggle-select-media");
      const jid = el.getAttribute("data-select-job-id") || "";
      if (!p) return;
      if (selectedMediaMap.has(p)) selectedMediaMap.delete(p);
      else selectedMediaMap.set(p, { path: p, jobId: jid });
      renderMainStage();
    });
  });
  slot.querySelectorAll("[data-download-media]").forEach((el) => {
    el.addEventListener("click", () => {
      const p = el.getAttribute("data-download-media");
      if (!p) return;
      openDirBrowser(state.outputDir || state.settings?.outputDir || "", {
        mode: "download",
        downloadPaths: [p],
      });
    });
  });
  slot.querySelectorAll("[data-narrow-filter]").forEach((el) => {
    el.addEventListener("click", () => {
      setActiveFilter(el.getAttribute("data-narrow-filter") || "all");
    });
  });

  // Bind queue & gallery actions
  slot.querySelectorAll("[data-view-prompt]").forEach((el) => {
    el.addEventListener("click", () => {
      promptReturnFocusEl = document.activeElement;
      promptModalJobId = el.getAttribute("data-view-prompt");
      renderPromptModal();
    });
  });
  slot.querySelectorAll("[data-cancel-job]").forEach((el) => {
    el.addEventListener("click", () => handleCancelJob(el.getAttribute("data-cancel-job")));
  });
  slot.querySelectorAll("[data-reuse-job]").forEach((el) => {
    el.addEventListener("click", () => handleReuseJob(el.getAttribute("data-reuse-job")));
  });
  slot.querySelectorAll("[data-delete-job]").forEach((el) => {
    el.addEventListener("click", () => {
      const jobId = el.getAttribute("data-delete-job");
      if (!jobId) return;
      openConfirmModal({
        title: "删除任务确认",
        message: "确定要删除这条任务记录吗？此操作不可撤销。",
        confirmText: "确认删除",
        onConfirm: () => handleDeleteJob(jobId),
      });
    });
  });
  slot.querySelectorAll("[data-delete-media]").forEach((el) => {
    el.addEventListener("click", () => {
      const p = el.getAttribute("data-delete-media");
      const jid = el.getAttribute("data-media-job-id");
      if (!p) return;
      openConfirmModal({
        title: "删除媒体确认",
        message: `确定要删除「${fileBaseName(p)}」及其本地文件吗？此操作不可撤销。`,
        confirmText: "确认删除",
        onConfirm: () => handleDeleteMedia(p, jid),
      });
    });
  });
  slot.querySelectorAll("[data-open-path]").forEach((el) => {
    el.addEventListener("click", () => openInSidePane(el.getAttribute("data-open-path")));
  });
  slot.querySelectorAll("[data-preview-video]").forEach((el) => {
    el.addEventListener("click", () => handleLoadVideoPreview(el.getAttribute("data-preview-video")));
  });
  slot.querySelectorAll("[data-lightbox-path]").forEach((el) => {
    el.addEventListener("click", () => {
      openLightboxForMedia(
        el.getAttribute("data-lightbox-path"),
        el.getAttribute("data-lightbox-job")
      );
    });
  });
  slot.querySelectorAll("[data-toggle-save-copy]").forEach((el) => {
    el.addEventListener("click", () => {
      const filePath = el.getAttribute("data-toggle-save-copy");
      if (activeSaveCopyPath === filePath) {
        activeSaveCopyPath = "";
        saveCopyTargetDraft = "";
      } else {
        activeSaveCopyPath = filePath;
        saveCopyTargetDraft = "";
      }
      renderMainStage();
    });
  });
  const saveCopyInputEl = document.getElementById("save-copy-input");
  saveCopyInputEl?.addEventListener("input", (e) => {
    saveCopyTargetDraft = e.target.value;
  });
  saveCopyInputEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (activeSaveCopyPath) {
        handleSaveMediaCopy(activeSaveCopyPath, saveCopyTargetDraft);
      }
    }
  });
  saveCopyInputEl?.addEventListener("blur", () => {
    if (!pendingMainStageRender) return;
    setTimeout(() => {
      if (pendingMainStageRender && document.activeElement?.id !== "save-copy-input") {
        pendingMainStageRender = false;
        renderMainStage();
      }
    }, 120);
  });
  slot.querySelectorAll("[data-confirm-save-copy]").forEach((el) => {
    el.addEventListener("click", () => {
      handleSaveMediaCopy(el.getAttribute("data-confirm-save-copy"), saveCopyTargetDraft);
    });
  });
}

function ratioIconSvg(ratio) {
  if (ratio === "9:16" || ratio === "3:4") {
    return `<svg class="ratio-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="4" y="2" width="8" height="12" rx="1.8"/></svg>`;
  }
  if (ratio === "1:1") {
    return `<svg class="ratio-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="1.8"/></svg>`;
  }
  return `<svg class="ratio-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2" y="4" width="12" height="8" rx="1.8"/></svg>`;
}

function modelIconText(mode) {
  return mode === "video" ? ICON_VIDEO : ICON_IMAGE;
}

function resizePromptTextarea() {
  const el = document.getElementById("prompt-input");
  if (!el) return;
  el.style.height = "auto";
  const nextHeight = Math.min(110, Math.max(36, el.scrollHeight || 36));
  el.style.height = `${nextHeight}px`;
}

function syncClearPromptButton() {
  const btn = document.getElementById("btn-clear-prompt");
  if (btn) {
    const empty = !draft.prompt;
    btn.disabled = empty;
    btn.classList.toggle("is-hidden", empty);
  }
}

function getVideoDurationControlKind(modelName) {
  const m = String(modelName || "");
  if (/omni\s*1\.2/i.test(m)) return "slider"; // 3s - 15s slider
  if (/omni\s*1\.1/i.test(m)) return "tabs";   // 4, 6, 8, 10s tabs
  return "none"; // Veo 3.1 series: no duration selector
}

function normalizeDurationForModel(modelName, currentDuration) {
  const kind = getVideoDurationControlKind(modelName);
  const num = Math.round(Number(currentDuration) || 8);
  if (kind === "slider") {
    return String(Math.max(3, Math.min(15, num)));
  }
  if (kind === "tabs") {
    const allowed = [4, 6, 8, 10];
    return String(allowed.includes(num) ? num : 8);
  }
  return "8";
}

function estimateCreditsHint() {
  const count = Math.max(1, Number(draft.count || 1));
  if (draft.mode === "image") {
    return "预计消耗 0 积分（或按模型实时计费）";
  }
  const perClip = /quality/i.test(draft.model) ? 100 : /fast/i.test(draft.model) ? 20 : 10;
  return `预计约 ${perClip * count} 积分`;
}

function renderPopoverContent(models, ratios) {
  if (!activePopover) return "";

  if (activePopover === "params") {
    return `
      <div class="composer-popover flow-params-popover" id="composer-popover" role="dialog" aria-label="生成参数设置">
        <div class="popover-header">
          <h3 class="popover-title">生成参数</h3>
          <button class="popover-close-btn" id="btn-close-popover" type="button" title="关闭参数面板" aria-label="关闭参数面板">×</button>
        </div>
        <div class="flow-mode-tabs" role="tablist" aria-label="生成模式">
          <button
            class="flow-mode-tab ${draft.mode === "image" ? "active" : ""}"
            id="mode-image"
            role="tab"
            type="button"
            aria-selected="${draft.mode === "image"}"
          >
            ${ICON_IMAGE}
            <span>Image</span>
          </button>
          <button
            class="flow-mode-tab ${draft.mode === "video" ? "active" : ""}"
            id="mode-video"
            role="tab"
            type="button"
            aria-selected="${draft.mode === "video"}"
          >
            ${ICON_VIDEO}
            <span>Video</span>
          </button>
        </div>

        <div class="flow-select-row">
          <span class="flow-select-icon">${ratioIconSvg(draft.aspectRatio)}</span>
          <select id="ratio-select" class="flow-select" aria-label="画幅比例">
            ${ratios
              .map(
                (r) =>
                  `<option value="${escapeHtml(r.value)}" ${draft.aspectRatio === r.value ? "selected" : ""}>${escapeHtml(r.label)}</option>`
              )
              .join("")}
          </select>
        </div>

        <div class="flow-popover-divider"></div>

        <div class="flow-select-row">
          <span class="flow-select-icon">${modelIconText(draft.mode)}</span>
          <select id="model-select" class="flow-select" aria-label="生成模型">
            ${models
              .map(
                (m) =>
                  `<option value="${escapeHtml(m.id)}" ${draft.model === m.id ? "selected" : ""}>${escapeHtml(m.label)}</option>`
              )
              .join("")}
          </select>
        </div>

        ${
          draft.mode === "video"
            ? (() => {
                const durKind = getVideoDurationControlKind(draft.model);
                const durationHtml =
                  durKind === "slider"
                    ? `
                      <div class="flow-sub-section">
                        <div class="flow-slider-header">
                          <span class="flow-sub-label">视频时长</span>
                          <span class="flow-slider-value" id="duration-slider-value">${escapeHtml(draft.duration)}s</span>
                        </div>
                        <div class="flow-slider-wrap">
                          <span class="flow-slider-bound">3s</span>
                          <input
                            id="duration-slider"
                            class="flow-range-slider"
                            type="range"
                            min="3"
                            max="15"
                            step="1"
                            value="${escapeHtml(draft.duration)}"
                            aria-label="视频时长"
                          />
                          <span class="flow-slider-bound">15s</span>
                        </div>
                      </div>
                    `
                    : durKind === "tabs"
                      ? `
                        <div class="flow-sub-section">
                          <div class="flow-sub-label">视频时长</div>
                          <div class="flow-seg-bar" role="group" aria-label="视频时长">
                            ${["4", "6", "8", "10"]
                              .map(
                                (sec) =>
                                  `<button class="flow-seg-btn ${draft.duration === sec ? "active" : ""}" data-select-duration="${sec}" type="button">${sec}s</button>`
                              )
                              .join("")}
                          </div>
                        </div>
                      `
                      : "";
                return `
                  <div class="flow-sub-section">
                    <div class="flow-sub-label">输出分辨率</div>
                    <div class="flow-seg-bar" role="group" aria-label="输出分辨率">
                      ${["720p", "360p"]
                        .map(
                          (res) =>
                            `<button class="flow-seg-btn ${draft.resolution === res ? "active" : ""}" data-select-resolution="${res}" type="button">${res}</button>`
                        )
                        .join("")}
                    </div>
                  </div>
                  ${durationHtml}
                `;
              })()
            : ""
        }

        <div class="flow-sub-section">
          <div class="flow-sub-label">生成数量</div>
          <div class="flow-seg-bar flow-count-bar" role="group" aria-label="生成数量">
            ${["1", "2", "3", "4"]
              .map(
                (n) =>
                  `<button class="flow-seg-btn ${draft.count === n ? "active" : ""}" data-select-count="${n}" type="button">x${n}</button>`
              )
              .join("")}
          </div>
        </div>

        <div class="flow-popover-foot">${escapeHtml(estimateCreditsHint())}</div>
      </div>
    `;
  }

  if (activePopover === "refs") {
    const hasEndFrame = draft.mode === "video" && Boolean(draft.endFramePath.trim());
    const lockExtraRefs = hasEndFrame && draft.referenceImagePaths.length >= 1;
    const refLabel =
      draft.mode === "video"
        ? hasEndFrame
          ? "首帧 (Start)"
          : "首帧 / 参考素材 (Frames / Ingredients)"
        : "参考图（支持本地上传或路径）";

    return `
      <div class="composer-popover" id="composer-popover" role="dialog" aria-label="参考图与首尾帧">
        <div class="popover-header">
          <h3 class="popover-title">${draft.mode === "video" ? "首尾帧 / 参考素材" : "参考图管理"}</h3>
          <button class="popover-close-btn" id="btn-close-popover" type="button" title="关闭面板" aria-label="关闭参考图面板">×</button>
        </div>
        <div class="ref-manager">
          ${
            hasEndFrame
              ? `<div class="frames-hint">已设置尾帧：当前处于首尾帧 (Frames) 模式，第 1 张参考图将作为「首帧 (Start)」，暂不支持额外叠加多张参考素材。</div>`
              : ""
          }
          <div class="field">
            <label for="ref-path-input">${refLabel}</label>
            <div class="file-upload-row">
              <label class="btn btn-xs ${lockExtraRefs || busyUpload ? "disabled" : ""}" for="ref-file-input" style="${lockExtraRefs || busyUpload ? "pointer-events:none;opacity:0.5;" : ""}">
                ${busyUpload ? "上传中…" : "选择本地图片"}
              </label>
              <input
                id="ref-file-input"
                class="hidden-file-input"
                type="file"
                accept="image/*"
                ${lockExtraRefs || busyUpload ? "disabled" : ""}
              />
              <span class="muted-text">支持 PNG / JPG / WEBP（<= 10 MiB）</span>
            </div>
            <div class="ref-input-row">
              <input
                id="ref-path-input"
                type="text"
                placeholder="/path/to/reference.png"
                value="${escapeHtml(draft.refPathInput)}"
                ${lockExtraRefs ? "disabled" : ""}
              />
              <button class="btn btn-sm" id="btn-add-ref" type="button" ${lockExtraRefs ? "disabled" : ""}>添加</button>
            </div>
          </div>

          ${
            draft.referenceImagePaths.length > 0
              ? `
                <div class="chip-list">
                  ${draft.referenceImagePaths
                    .map((p, idx) => {
                      const cached = previewCache.get(p);
                      const prefix = hasEndFrame && idx === 0 ? "首帧: " : "";
                      return `
                        <span class="chip" title="${escapeHtml(p)}">
                          ${
                            cached?.previewable && isSafeDataUrl(cached.dataUrl)
                              ? `<img class="chip-thumb" src="${escapeHtml(cached.dataUrl)}" alt="${escapeHtml(fileBaseName(p))}" />`
                              : ""
                          }
                          <span class="chip-text">${escapeHtml(prefix + fileBaseName(p))}</span>
                          <button class="chip-remove" data-remove-ref="${idx}" type="button" aria-label="移除参考图">×</button>
                        </span>
                      `;
                    })
                    .join("")}
                </div>
              `
              : ""
          }

          ${
            draft.mode === "video"
              ? `
                <div class="field">
                  <label for="end-frame-input">尾帧 (End Frame，可选)</label>
                  <div class="file-upload-row">
                    <label class="btn btn-xs ${busyUpload ? "disabled" : ""}" for="end-frame-file-input" style="${busyUpload ? "pointer-events:none;opacity:0.5;" : ""}">
                      上传尾帧图片
                    </label>
                    <input
                      id="end-frame-file-input"
                      class="hidden-file-input"
                      type="file"
                      accept="image/*"
                      ${busyUpload ? "disabled" : ""}
                    />
                  </div>
                  <div class="ref-input-row">
                    <input
                      id="end-frame-input"
                      type="text"
                      placeholder="/path/to/end-frame.png"
                      value="${escapeHtml(draft.endFramePath)}"
                    />
                    ${
                      draft.endFramePath
                        ? `<button class="btn btn-xs" id="btn-clear-end-frame" type="button">清除</button>`
                        : ""
                    }
                  </div>
                </div>
              `
              : ""
          }
        </div>
      </div>
    `;
  }

  return "";
}

function clampComposerPopoverHeight() {
  const popoverEl = document.getElementById("composer-popover");
  if (!popoverEl) return;
  const dockEl = document.getElementById("creation-workbench");
  const topbarEl = document.querySelector(".studio-topbar");
  const dockTop = dockEl ? dockEl.getBoundingClientRect().top : window.innerHeight - 160;
  const topbarBottom = topbarEl ? topbarEl.getBoundingClientRect().bottom : 0;
  const available = Math.floor(dockTop - topbarBottom - 16);
  const maxH = available >= 80
    ? Math.min(available, Math.floor(window.innerHeight * 0.6))
    : Math.max(48, available);
  popoverEl.style.maxHeight = `${maxH}px`;
}

function renderComposer() {
  const slot = document.getElementById("composer-slot");
  if (!slot) return;
  composerRenderSeq += 1;

  const models = getModelsForMode(draft.mode);
  if (!models.some((m) => m.id === draft.model) && models[0]) {
    draft.model = models[0].id;
  }
  const ratios = draft.mode === "video" ? VIDEO_RATIOS : IMAGE_RATIOS;
  if (!ratios.some((r) => r.value === draft.aspectRatio)) {
    draft.aspectRatio = ratios[0].value;
  }

  const refCount =
    draft.referenceImagePaths.length +
    (draft.mode === "video" && draft.endFramePath.trim() ? 1 : 0);
  const hasEndFrame = draft.mode === "video" && Boolean(draft.endFramePath.trim());

  const attachmentChipsHtml =
    refCount > 0
      ? `
        <div class="composer-attachments">
          ${draft.referenceImagePaths
            .map((p, idx) => {
              const cached = previewCache.get(p);
              const prefix = hasEndFrame && idx === 0 ? "首帧: " : "";
              return `
                <span class="chip" title="${escapeHtml(p)}">
                  ${
                    cached?.previewable && isSafeDataUrl(cached.dataUrl)
                      ? `<img class="chip-thumb" src="${escapeHtml(cached.dataUrl)}" alt="${escapeHtml(fileBaseName(p))}" />`
                      : ""
                  }
                  <span class="chip-text">${escapeHtml(prefix + fileBaseName(p))}</span>
                  <button class="chip-remove" data-remove-ref="${idx}" type="button" aria-label="移除参考图">×</button>
                </span>
              `;
            })
            .join("")}
          ${
            hasEndFrame
              ? (() => {
                  const endCached = previewCache.get(draft.endFramePath);
                  return `
                    <span class="chip" title="${escapeHtml(draft.endFramePath)}">
                      ${
                        endCached?.previewable && isSafeDataUrl(endCached.dataUrl)
                          ? `<img class="chip-thumb" src="${escapeHtml(endCached.dataUrl)}" alt="${escapeHtml(fileBaseName(draft.endFramePath))}" />`
                          : ""
                      }
                      <span class="chip-text">尾帧: ${escapeHtml(fileBaseName(draft.endFramePath))}</span>
                      <button class="chip-remove" id="btn-chip-clear-end-frame" type="button" aria-label="清除尾帧">×</button>
                    </span>
                  `;
                })()
              : ""
          }
        </div>
      `
      : "";

  slot.innerHTML = `
    <section class="composer-dock" id="creation-workbench" aria-label="创作提示词区">
      ${renderPopoverContent(models, ratios)}
      ${attachmentChipsHtml}

      <div class="composer-bar">
        <button
          class="composer-icon-btn ${activePopover === "refs" ? "active" : ""}"
          id="btn-popover-refs"
          type="button"
          title="${draft.mode === "video" ? "添加首尾帧 / 参考素材" : "添加参考图"}"
          aria-label="添加参考图"
        >
          <span>+</span>
          ${refCount > 0 ? `<span class="composer-ref-badge">${refCount}</span>` : ""}
        </button>

        <div class="prompt-input-wrap">
          <textarea
            id="prompt-input"
            rows="1"
            placeholder="${
              draft.mode === "video"
                ? "描述动态画面与运镜…（Ctrl+Enter 提交）"
                : "描述你想生成的画面…（Ctrl+Enter 提交）"
            }"
          >${escapeHtml(draft.prompt)}</textarea>
          <button
            class="prompt-clear-x ${!draft.prompt ? "is-hidden" : ""}"
            id="btn-clear-prompt"
            type="button"
            title="清空提示词"
            aria-label="清空提示词"
            ${!draft.prompt ? "disabled" : ""}
          >×</button>
        </div>

        <div class="composer-bar-right">
          <button
            class="flow-params-trigger ${activePopover === "params" ? "active" : ""}"
            id="btn-popover-params"
            type="button"
            title="切换模式、模型、画幅比例与数量"
          >
            <span class="flow-trigger-icon">${modelIconText(draft.mode)}</span>
            <span class="flow-trigger-model">${escapeHtml(draft.model)}</span>
            <span class="flow-trigger-ratio">${ratioIconSvg(draft.aspectRatio)}</span>
            <span class="flow-trigger-count">x${escapeHtml(draft.count)}</span>
          </button>

          <button
            class="composer-send-btn"
            id="btn-generate"
            type="button"
            title="${draft.mode === "video" ? "生成视频 (Veo)" : "生成图片"}"
            aria-label="${draft.mode === "video" ? "生成视频 (Veo)" : "生成图片"}"
            ${busyGenerate ? "disabled" : ""}
          >
            ${
              busyGenerate
                ? `<span class="send-spinner">…</span>`
                : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>`
            }
          </button>
        </div>
      </div>
    </section>
  `;

  // Mode buttons (inside params popover)
  document.getElementById("mode-image")?.addEventListener("click", () => switchMode("image"));
  document.getElementById("mode-video")?.addEventListener("click", () => switchMode("video"));

  // Popover toggles
  const togglePopover = (name) => {
    activePopover = activePopover === name ? null : name;
    renderComposer();
  };
  document.getElementById("btn-popover-params")?.addEventListener("click", () => togglePopover("params"));
  document.getElementById("btn-popover-refs")?.addEventListener("click", () => togglePopover("refs"));
  document.getElementById("btn-close-popover")?.addEventListener("click", () => {
    activePopover = null;
    renderComposer();
  });

  // Popover inner controls
  document.getElementById("model-select")?.addEventListener("change", (e) => {
    draft.model = e.target.value;
    if (draft.mode === "video") {
      draft.duration = normalizeDurationForModel(draft.model, draft.duration);
    }
    renderComposer();
  });

  document.getElementById("ratio-select")?.addEventListener("change", (e) => {
    draft.aspectRatio = e.target.value;
    renderComposer();
  });

  slot.querySelectorAll("[data-select-count]").forEach((el) => {
    el.addEventListener("click", () => {
      draft.count = el.getAttribute("data-select-count") || draft.count;
      renderComposer();
    });
  });

  slot.querySelectorAll("[data-select-resolution]").forEach((el) => {
    el.addEventListener("click", () => {
      draft.resolution = el.getAttribute("data-select-resolution") || draft.resolution;
      renderComposer();
    });
  });

  document.getElementById("duration-slider")?.addEventListener("input", (e) => {
    const val = Math.max(3, Math.min(15, Math.round(Number(e.target.value) || 8)));
    draft.duration = String(val);
    const valEl = document.getElementById("duration-slider-value");
    if (valEl) valEl.textContent = `${val}s`;
    const footEl = document.querySelector(".flow-popover-foot");
    if (footEl) footEl.textContent = estimateCreditsHint();
  });

  slot.querySelectorAll("[data-select-duration]").forEach((el) => {
    el.addEventListener("click", () => {
      draft.duration = el.getAttribute("data-select-duration") || draft.duration;
      renderComposer();
    });
  });

  // Reference upload & path bindings
  document.getElementById("ref-file-input")?.addEventListener("change", (e) => {
    const file = e.target?.files?.[0];
    if (file) handleReferenceFileUpload(file, "ref");
    e.target.value = "";
  });

  document.getElementById("end-frame-file-input")?.addEventListener("change", (e) => {
    const file = e.target?.files?.[0];
    if (file) handleReferenceFileUpload(file, "endFrame");
    e.target.value = "";
  });

  const refInputEl = document.getElementById("ref-path-input");
  refInputEl?.addEventListener("input", (e) => {
    draft.refPathInput = e.target.value;
  });
  refInputEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addReferencePath();
    }
  });
  document.getElementById("btn-add-ref")?.addEventListener("click", addReferencePath);

  document.getElementById("end-frame-input")?.addEventListener("input", (e) => {
    draft.endFramePath = e.target.value;
  });
  document.getElementById("end-frame-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (draft.mode === "video" && draft.endFramePath.trim() && draft.referenceImagePaths.length > 1) {
        draft.referenceImagePaths = [draft.referenceImagePaths[0]];
      }
      renderComposer();
    }
  });
  document.getElementById("end-frame-input")?.addEventListener("change", () => {
    if (draft.mode === "video" && draft.endFramePath.trim() && draft.referenceImagePaths.length > 1) {
      draft.referenceImagePaths = [draft.referenceImagePaths[0]];
    }
    const seqAtChange = composerRenderSeq;
    setTimeout(() => {
      if (composerRenderSeq === seqAtChange) {
        renderComposer();
      }
    }, 120);
  });

  document.getElementById("btn-clear-end-frame")?.addEventListener("click", () => {
    draft.endFramePath = "";
    renderComposer();
  });
  document.getElementById("btn-chip-clear-end-frame")?.addEventListener("click", () => {
    draft.endFramePath = "";
    renderComposer();
  });

  slot.querySelectorAll("[data-remove-ref]").forEach((el) => {
    el.addEventListener("click", () => {
      const idx = Number(el.getAttribute("data-remove-ref"));
      if (Number.isInteger(idx)) removeReferencePath(idx);
    });
  });

  // Prompt & submit bindings
  const promptEl = document.getElementById("prompt-input");
  promptEl?.addEventListener("compositionstart", () => {
    isPromptComposing = true;
  });
  promptEl?.addEventListener("compositionend", (e) => {
    isPromptComposing = false;
    draft.prompt = e.target.value;
    syncClearPromptButton();
    resizePromptTextarea();
  });
  promptEl?.addEventListener("input", (e) => {
    draft.prompt = e.target.value;
    syncClearPromptButton();
    resizePromptTextarea();
  });
  promptEl?.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      handleDirectGenerate();
    }
  });

  resizePromptTextarea();

  document.getElementById("btn-clear-prompt")?.addEventListener("click", () => {
    draft.prompt = "";
    renderComposer();
    document.getElementById("prompt-input")?.focus();
  });

  document.getElementById("translate-check")?.addEventListener("change", (e) => {
    draft.autoTranslatePrompt = Boolean(e.target.checked);
  });

  document.getElementById("btn-generate")?.addEventListener("click", handleDirectGenerate);
  document.getElementById("btn-ai-generate")?.addEventListener("click", handleAiPolishAndGenerate);

  if (activePopover) {
    clampComposerPopoverHeight();
    requestAnimationFrame(() => {
      if (activePopover) clampComposerPopoverHeight();
    });
  }
}

function closeAuthDrawer({ restoreFocus = false } = {}) {
  authDrawerToggledByUser = true;
  showAuthDrawer = false;
  renderTopbar();
  renderAuthDrawer();
  const prev = authReturnFocusEl;
  authReturnFocusEl = null;
  if (restoreFocus) restoreFocusEl(prev);
}

function renderAuthDrawer() {
  const slot = document.getElementById("auth-drawer-slot");
  if (!slot) return;
  if (!showAuthDrawer) {
    slot.innerHTML = "";
    return;
  }

  const prevCookieText = document.getElementById("cookie-input")?.value ?? "";

  slot.innerHTML = `
    <div class="modal-backdrop" id="auth-modal-backdrop">
      <section class="modal-dialog" id="auth-drawer" role="dialog" aria-modal="true" aria-label="账号与 Cookie 会话管理">
        <div class="modal-header">
          <h2 class="modal-title">账号与 Cookie 会话管理</h2>
          <button class="modal-close-btn" id="btn-close-auth-drawer" type="button" title="关闭" aria-label="关闭账号与 Cookie 管理">×</button>
        </div>
        <div class="modal-body">
          <div id="auth-inline-alert-slot"></div>
          <div class="muted-text">${
            state.auth?.lastVerifiedAt
              ? `上次验证：${escapeHtml(formatTime(state.auth.lastVerifiedAt))}`
              : "支持 Cookie-Editor JSON / Cookie 请求头 / cookies.txt"
          }</div>
          <div class="field">
            <label for="cookie-input">粘贴本地浏览器 Cookie（仅直连本地 MCP 服务，提交后立即清空）</label>
            <textarea
              id="cookie-input"
              class="mono-textarea"
              placeholder='[{"name":"SID","value":"...","domain":".google.com"}] 或 Cookie: SID=...; HSID=...'
            >${escapeHtml(prevCookieText)}</textarea>
          </div>
          <div class="row">
            <button class="btn btn-primary btn-sm" id="btn-import-cookies" type="button" ${busyAuth ? "disabled" : ""}>
              ${busyAuth ? "验证中…" : "导入并验证"}
            </button>
            <button class="btn btn-sm" id="btn-check-auth" type="button" ${busyAuth ? "disabled" : ""}>检测会话</button>
            <button class="btn btn-sm" id="btn-open-flow" type="button" ${busyAuth ? "disabled" : ""}>在浏览器打开 Flow</button>
            <button class="btn btn-sm btn-danger" id="btn-clear-auth" type="button" ${busyAuth ? "disabled" : ""}>清除会话</button>
          </div>
        </div>
      </section>
    </div>
  `;

  bindInlineModalAlert(document.getElementById("auth-inline-alert-slot"), resolveActiveAlert());

  document.getElementById("auth-modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target?.id === "auth-modal-backdrop") {
      closeAuthDrawer({ restoreFocus: true });
    }
  });
  document.getElementById("btn-close-auth-drawer")?.addEventListener("click", () => {
    closeAuthDrawer({ restoreFocus: true });
  });
  document.getElementById("btn-import-cookies")?.addEventListener("click", handleImportCookies);
  document.getElementById("btn-check-auth")?.addEventListener("click", handleCheckAuth);
  document.getElementById("btn-open-flow")?.addEventListener("click", handleOpenExternalFlow);
  document.getElementById("btn-clear-auth")?.addEventListener("click", handleClearAuth);
}

function closeSettingsDrawer({ restoreFocus = false } = {}) {
  showSettingsDrawer = false;
  renderTopbar();
  renderSettingsDrawer();
  const prev = settingsReturnFocusEl;
  settingsReturnFocusEl = null;
  if (restoreFocus) restoreFocusEl(prev);
}

function renderSettingsDrawer() {
  const slot = document.getElementById("settings-drawer-slot");
  if (!slot) return;
  if (!showSettingsDrawer) {
    slot.innerHTML = "";
    return;
  }

  const allImageModels = getModelsForMode("image");
  const allVideoModels = getModelsForMode("video");

  slot.innerHTML = `
    <div class="modal-backdrop" id="settings-modal-backdrop">
      <section class="modal-dialog" id="settings-drawer" role="dialog" aria-modal="true" aria-label="工作台与运行设置">
        <div class="modal-header">
          <h2 class="modal-title">工作台与运行设置</h2>
          <button class="modal-close-btn" id="btn-close-settings-drawer" type="button" title="关闭" aria-label="关闭设置">×</button>
        </div>
        <div class="modal-body">
          <div id="settings-inline-alert-slot"></div>
          <div class="param-grid">
            <div class="field param-span-2">
              <label for="cfg-proxy">Proxy Server（可选，用于访问 Flow 与 reCAPTCHA）</label>
              <input id="cfg-proxy" type="text" placeholder="http://127.0.0.1:7890" value="${escapeHtml(draftSettings.proxyServer)}" />
            </div>
            <div class="field param-span-2">
              <label for="cfg-url">Flow URL</label>
              <input id="cfg-url" type="text" placeholder="https://flow.google.com" value="${escapeHtml(draftSettings.flowUrl)}" />
            </div>
            <div class="field param-span-2">
              <label for="cfg-outdir">输出目录</label>
              <div class="ref-input-row">
                <input id="cfg-outdir" type="text" value="${escapeHtml(draftSettings.outputDir)}" />
                <button class="btn btn-sm btn-tinted" id="btn-browse-outdir" type="button">浏览…</button>
              </div>
            </div>
            <div class="field">
              <label for="cfg-default-image-model">默认图片模型</label>
              <select id="cfg-default-image-model">
                ${allImageModels
                  .map(
                    (m) =>
                      `<option value="${escapeHtml(m.id)}" ${draftSettings.defaultImageModel === m.id ? "selected" : ""}>${escapeHtml(m.label)}</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div class="field">
              <label for="cfg-default-video-model">默认视频模型</label>
              <select id="cfg-default-video-model">
                ${allVideoModels
                  .map(
                    (m) =>
                      `<option value="${escapeHtml(m.id)}" ${draftSettings.defaultVideoModel === m.id ? "selected" : ""}>${escapeHtml(m.label)}</option>`
                  )
                  .join("")}
              </select>
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <span class="muted-text">更改代理后将在下次任务自动重启浏览器实例</span>
          <button class="btn btn-primary btn-sm" id="btn-save-settings" type="button" ${busySettings ? "disabled" : ""}>
            ${busySettings ? "保存中…" : "保存设置"}
          </button>
        </div>
      </section>
    </div>
  `;

  bindInlineModalAlert(document.getElementById("settings-inline-alert-slot"), resolveActiveAlert());

  document.getElementById("settings-modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target?.id === "settings-modal-backdrop") {
      closeSettingsDrawer({ restoreFocus: true });
    }
  });
  document.getElementById("btn-close-settings-drawer")?.addEventListener("click", () => {
    closeSettingsDrawer({ restoreFocus: true });
  });
  document.getElementById("cfg-proxy")?.addEventListener("input", (e) => {
    draftSettings.proxyServer = e.target.value;
  });
  document.getElementById("cfg-url")?.addEventListener("input", (e) => {
    draftSettings.flowUrl = e.target.value;
  });
  document.getElementById("cfg-outdir")?.addEventListener("input", (e) => {
    draftSettings.outputDir = e.target.value;
  });
  document.getElementById("btn-browse-outdir")?.addEventListener("click", () => {
    openDirBrowser(draftSettings.outputDir || state.outputDir || "", { autoSave: false });
  });
  document.getElementById("cfg-max-credits")?.addEventListener("input", (e) => {
    draftSettings.maxCreditsPerJob = e.target.value;
  });
  document.getElementById("cfg-default-image-model")?.addEventListener("change", (e) => {
    draftSettings.defaultImageModel = e.target.value;
  });
  document.getElementById("cfg-default-video-model")?.addEventListener("change", (e) => {
    draftSettings.defaultVideoModel = e.target.value;
  });
  document.getElementById("btn-save-settings")?.addEventListener("click", handleSaveSettings);
}

function buildDirBreadcrumbs(dirPath) {
  const raw = String(dirPath || "").trim();
  if (!raw) return [];
  if (raw === "/") return [{ label: "/", path: "/" }];

  const winMatch = raw.match(/^([A-Za-z]:)([\\/].*)?$/);
  if (winMatch) {
    const drive = winMatch[1];
    const rest = (winMatch[2] || "").replace(/^[\\/]+/, "");
    const sep = raw.includes("\\") ? "\\" : "/";
    const crumbs = [{ label: `${drive}${sep}`, path: `${drive}${sep}` }];
    if (rest) {
      const parts = rest.split(/[\\/]+/).filter(Boolean);
      let acc = drive;
      for (const part of parts) {
        acc += `${sep}${part}`;
        crumbs.push({ label: part, path: acc });
      }
    }
    return crumbs;
  }

  const isAbs = raw.startsWith("/");
  const parts = raw.split("/").filter(Boolean);
  const crumbs = isAbs ? [{ label: "/", path: "/" }] : [];
  let acc = "";
  for (const part of parts) {
    acc = isAbs ? `${acc}/${part}` : acc ? `${acc}/${part}` : part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

function closeDirBrowser({ restoreFocus = false } = {}) {
  dirBrowser.open = false;
  renderDirBrowserModal();
  const prev = dirBrowserReturnFocusEl;
  dirBrowserReturnFocusEl = null;
  if (restoreFocus) restoreFocusEl(prev);
}

async function openDirBrowser(startPath, { autoSave = false, mode = "outputDir", downloadPaths = [] } = {}) {
  dirBrowserReturnFocusEl = document.activeElement;
  dirBrowser.open = true;
  dirBrowser.loading = true;
  dirBrowser.autoSave = Boolean(autoSave);
  dirBrowser.mode = mode === "download" ? "download" : "outputDir";
  dirBrowser.downloadPaths = Array.isArray(downloadPaths) ? [...downloadPaths] : [];
  dirBrowser.error = "";
  dirBrowser.newFolderName = "";
  renderDirBrowserModal();
  await loadDirectoryListing(startPath);
}

async function loadDirectoryListing(targetPath, createFolder = "") {
  dirBrowser.loading = true;
  dirBrowser.error = "";
  renderDirBrowserModal();
  try {
    const args = {};
    if (targetPath) args.path = targetPath;
    if (createFolder) args.createFolder = createFolder;
    const res = await app.callServerTool({
      name: "browse_directories",
      arguments: args,
    });
    dirBrowser.loading = false;
    if (res?.isError || res?.structuredContent?.ok === false) {
      dirBrowser.error = extractToolError(res, "无法读取目录");
      renderDirBrowserModal();
      return;
    }
    const sc = res?.structuredContent || {};
    dirBrowser.currentPath = sc.currentPath || targetPath || "";
    dirBrowser.parentPath = sc.parentPath || null;
    dirBrowser.shortcuts = Array.isArray(sc.shortcuts) ? sc.shortcuts : [];
    dirBrowser.directories = Array.isArray(sc.directories) ? sc.directories : [];
    dirBrowser.newFolderName = "";
    renderDirBrowserModal();
  } catch (err) {
    dirBrowser.loading = false;
    dirBrowser.error = err?.message || String(err);
    renderDirBrowserModal();
  }
}

async function confirmDirBrowserSelection() {
  const chosen = (dirBrowser.currentPath || "").trim();
  if (!chosen) return;
  const mode = dirBrowser.mode || "outputDir";
  const downloadPaths = [...(dirBrowser.downloadPaths || [])];
  const shouldAutoSave = dirBrowser.autoSave;
  dirBrowser.open = false;
  dirBrowser.downloadPaths = [];
  dirBrowserReturnFocusEl = null;
  renderDirBrowserModal();

  if (mode === "download" && downloadPaths.length > 0) {
    let okCount = 0;
    let failCount = 0;
    const sep = chosen.endsWith("/") ? "" : "/";
    for (const srcPath of downloadPaths) {
      const targetPath = `${chosen}${sep}${fileBaseName(srcPath)}`;
      try {
        const res = await app.callServerTool({
          name: "save_media_copy",
          arguments: { sourcePath: srcPath, targetPath },
        });
        if (!res?.isError && res?.structuredContent?.ok !== false) {
          okCount += 1;
        } else {
          failCount += 1;
        }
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
    return;
  }

  draftSettings.outputDir = chosen;
  if (showSettingsDrawer) {
    renderSettingsDrawer();
    document.getElementById("btn-browse-outdir")?.focus();
  }

  if (shouldAutoSave) {
    try {
      const res = await app.callServerTool({
        name: "update_settings",
        arguments: { outputDir: chosen },
      });
      if (!res?.isError && res?.structuredContent?.state) {
        applyIncomingState(res.structuredContent.state);
      } else if (!res?.isError && res?.structuredContent) {
        applyIncomingState(res.structuredContent);
      }
      setBanner(`输出目录已更新为：${chosen}`, "ok");
    } catch (err) {
      setBanner(`保存输出目录失败：${err?.message || err}`, "err");
    }
  }
}

async function handleBatchDeleteMedia(items) {
  let okCount = 0;
  let failCount = 0;
  for (const item of items) {
    try {
      const args = { path: item.path, deleteFile: true };
      if (item.jobId) args.jobId = item.jobId;
      const res = await app.callServerTool({ name: "delete_media", arguments: args });
      if (!res?.isError && res?.structuredContent?.ok !== false) {
        okCount += 1;
        previewCache.delete(item.path);
        selectedMediaMap.delete(item.path);
      } else {
        failCount += 1;
      }
    } catch {
      failCount += 1;
    }
  }
  await refreshState({ silent: true });
  if (selectedMediaMap.size === 0) {
    multiSelectMode = false;
  }
  renderMainStage();
  setBanner(
    `已删除 ${okCount} 个媒体文件${failCount ? `（${failCount} 个失败）` : ""}。`,
    failCount ? "warn" : "ok"
  );
}

function openConfirmModal({ title, message, confirmText = "确认", onConfirm }) {
  confirmModal = { title, message, confirmText, onConfirm };
  renderConfirmModal();
}

function closeConfirmModal() {
  confirmModal = null;
  renderConfirmModal();
}

function renderConfirmModal() {
  const slot = document.getElementById("confirm-modal-slot");
  if (!slot) return;
  if (!confirmModal) {
    slot.innerHTML = "";
    return;
  }
  const { title, message, confirmText, onConfirm } = confirmModal;
  slot.innerHTML = `
    <div class="modal-backdrop modal-layer-top" id="confirm-modal-backdrop">
      <section class="modal-dialog confirm-dialog" id="confirm-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <div class="modal-header">
          <h2 class="modal-title">${escapeHtml(title)}</h2>
          <button class="modal-close-btn" id="btn-confirm-cancel-x" type="button" aria-label="取消">×</button>
        </div>
        <div class="modal-body">
          <p class="confirm-message">${escapeHtml(message)}</p>
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="btn-confirm-cancel" type="button">取消</button>
          <button class="btn btn-sm btn-danger" id="btn-confirm-ok" type="button">${escapeHtml(confirmText)}</button>
        </div>
      </section>
    </div>
  `;
  document.getElementById("confirm-modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target?.id === "confirm-modal-backdrop") closeConfirmModal();
  });
  document.getElementById("btn-confirm-cancel-x")?.addEventListener("click", closeConfirmModal);
  document.getElementById("btn-confirm-cancel")?.addEventListener("click", closeConfirmModal);
  document.getElementById("btn-confirm-ok")?.addEventListener("click", async () => {
    const fn = onConfirm;
    closeConfirmModal();
    if (typeof fn === "function") await fn();
  });
}

function renderDirBrowserModal() {
  const slot = document.getElementById("dir-browser-slot");
  if (!slot) return;
  if (!dirBrowser.open) {
    slot.innerHTML = "";
    return;
  }

  const crumbs = buildDirBreadcrumbs(dirBrowser.currentPath);

  slot.innerHTML = `
    <div class="modal-backdrop modal-layer-top" id="dir-browser-backdrop">
      <section class="modal-dialog dir-browser-dialog" id="dir-browser-modal" role="dialog" aria-modal="true" aria-label="选择输出目录">
        <div class="modal-header">
          <h2 class="modal-title">${
            dirBrowser.mode === "download"
              ? `选择下载目录${dirBrowser.downloadPaths.length > 1 ? ` (${dirBrowser.downloadPaths.length} 项)` : ""}`
              : "选择输出目录"
          }</h2>
          <button class="modal-close-btn" id="btn-close-dir-browser" type="button" title="取消并关闭" aria-label="关闭目录选择">×</button>
        </div>
        <div class="modal-body">
          ${
            dirBrowser.shortcuts.length > 0
              ? `
                <div class="dir-shortcuts">
                  ${dirBrowser.shortcuts
                    .map(
                      (s) =>
                        `<button class="btn btn-xs" data-dir-nav="${escapeHtml(s.path)}" type="button">${escapeHtml(s.label)}</button>`
                    )
                    .join("")}
                </div>
              `
              : ""
          }
          <div class="dir-path-bar">
            <button class="btn btn-xs" id="btn-dir-up" type="button" ${!dirBrowser.parentPath || dirBrowser.loading ? "disabled" : ""}>上一级</button>
            <span class="dir-current-path" title="${escapeHtml(dirBrowser.currentPath)}">${escapeHtml(dirBrowser.currentPath || "加载中…")}</span>
          </div>
          ${
            crumbs.length > 0
              ? `
                <nav class="dir-breadcrumbs" aria-label="目录路径导航">
                  ${crumbs
                    .map((c, idx) => {
                      const isLast = idx === crumbs.length - 1;
                      const showSep = idx > 0 && crumbs[idx - 1].label !== "/";
                      return `${showSep ? `<span class="dir-crumb-sep" aria-hidden="true">/</span>` : ""}<button class="dir-crumb-btn ${isLast ? "active" : ""}" data-dir-nav="${escapeHtml(c.path)}" type="button" title="${escapeHtml(c.path)}" ${dirBrowser.loading ? "disabled" : ""}>${escapeHtml(c.label)}</button>`;
                    })
                    .join("")}
                </nav>
              `
              : ""
          }
          ${dirBrowser.error ? `<div class="job-error">${escapeHtml(dirBrowser.error)}</div>` : ""}
          <div class="dir-list">
            ${
              dirBrowser.loading
                ? `<div class="muted-text" style="padding:12px;text-align:center;">正在读取目录…</div>`
                : dirBrowser.directories.length === 0
                  ? `<div class="muted-text" style="padding:12px;text-align:center;">当前目录下无子文件夹</div>`
                  : dirBrowser.directories
                      .map(
                        (d) =>
                          `<button class="dir-item" data-dir-nav="${escapeHtml(d.path)}" type="button">${ICON_FOLDER}<span class="dir-item-name">${escapeHtml(d.name)}</span></button>`
                      )
                      .join("")
            }
          </div>
          <div class="ref-input-row">
            <input id="dir-new-folder-input" type="text" placeholder="新建子文件夹名称…" value="${escapeHtml(dirBrowser.newFolderName)}" />
            <button class="btn btn-xs" id="btn-dir-create-folder" type="button" ${dirBrowser.loading ? "disabled" : ""}>新建</button>
          </div>
        </div>
        <div class="modal-footer">
          <span class="muted-text">${
            dirBrowser.mode === "download"
              ? "选定目录后将把所选媒体文件下载到该路径"
              : "选定后图片/视频将默认保存到此目录"
          }</span>
          <button class="btn btn-primary btn-sm" id="btn-dir-confirm" type="button" ${!dirBrowser.currentPath || dirBrowser.loading ? "disabled" : ""}>${
            dirBrowser.mode === "download" ? "下载到此目录" : "选择此目录"
          }</button>
        </div>
      </section>
    </div>
  `;

  const pathEl = slot.querySelector(".dir-current-path");
  if (pathEl) {
    pathEl.scrollLeft = pathEl.scrollWidth;
  }

  document.getElementById("dir-browser-backdrop")?.addEventListener("click", (e) => {
    if (e.target?.id === "dir-browser-backdrop") {
      closeDirBrowser({ restoreFocus: true });
    }
  });
  document.getElementById("btn-close-dir-browser")?.addEventListener("click", () => {
    closeDirBrowser({ restoreFocus: true });
  });
  document.getElementById("btn-dir-up")?.addEventListener("click", () => {
    if (dirBrowser.parentPath) loadDirectoryListing(dirBrowser.parentPath);
  });
  slot.querySelectorAll("[data-dir-nav]").forEach((el) => {
    el.addEventListener("click", () => {
      const target = el.getAttribute("data-dir-nav");
      if (target) loadDirectoryListing(target);
    });
  });
  const newFolderEl = document.getElementById("dir-new-folder-input");
  newFolderEl?.addEventListener("input", (e) => {
    dirBrowser.newFolderName = e.target.value;
  });
  newFolderEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const name = (dirBrowser.newFolderName || "").trim();
      if (!name || dirBrowser.loading) return;
      loadDirectoryListing(dirBrowser.currentPath, name);
    }
  });
  document.getElementById("btn-dir-create-folder")?.addEventListener("click", () => {
    const name = (dirBrowser.newFolderName || "").trim();
    if (!name) return;
    loadDirectoryListing(dirBrowser.currentPath, name);
  });
  document.getElementById("btn-dir-confirm")?.addEventListener("click", confirmDirBrowserSelection);
}

function closePromptModal({ restoreFocus = false } = {}) {
  promptModalJobId = null;
  renderPromptModal();
  const prev = promptReturnFocusEl;
  promptReturnFocusEl = null;
  if (restoreFocus) restoreFocusEl(prev);
}

function renderPromptModal() {
  const slot = document.getElementById("prompt-modal-slot");
  if (!slot) return;
  if (!promptModalJobId) {
    slot.innerHTML = "";
    return;
  }
  const job = (state.jobs || []).find((j) => j.id === promptModalJobId);
  if (!job) {
    promptModalJobId = null;
    slot.innerHTML = "";
    return;
  }

  slot.innerHTML = `
    <div class="modal-backdrop" id="prompt-modal-backdrop">
      <section class="modal-dialog" id="prompt-modal" role="dialog" aria-modal="true" aria-label="完整提示词">
        <div class="modal-header">
          <h2 class="modal-title">完整提示词</h2>
          <button class="modal-close-btn" id="btn-close-prompt-modal" type="button" title="关闭" aria-label="关闭完整提示词">×</button>
        </div>
        <div class="modal-body">
          <div class="field">
            <label>原始提示词</label>
            <div class="prompt-modal-box">${escapeHtml(job.prompt || "")}</div>
          </div>
          ${
            job.optimizedPrompt
              ? `
                <div class="field">
                  <label>润色后执行提示词</label>
                  <div class="prompt-modal-box">${escapeHtml(job.optimizedPrompt)}</div>
                </div>
              `
              : ""
          }
        </div>
        <div class="modal-footer">
          <button class="btn btn-sm" id="btn-prompt-reuse" type="button">复用参数</button>
          <button class="btn btn-primary btn-sm" id="btn-prompt-copy" type="button">复制提示词</button>
        </div>
      </section>
    </div>
  `;

  document.getElementById("prompt-modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target?.id === "prompt-modal-backdrop") {
      closePromptModal({ restoreFocus: true });
    }
  });
  document.getElementById("btn-close-prompt-modal")?.addEventListener("click", () => {
    closePromptModal({ restoreFocus: true });
  });
  document.getElementById("btn-prompt-reuse")?.addEventListener("click", () => {
    const id = job.id;
    closePromptModal({ restoreFocus: false });
    handleReuseJob(id);
  });
  document.getElementById("btn-prompt-copy")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(job.prompt || "");
      setBanner("已复制提示词到剪贴板。", "info");
    } catch {
      setBanner("当前环境不支持一键复制，请手动选中复制。", "warn");
    }
  });
}

async function handleRefreshProjects() {
  if (busyProject) return;
  busyProject = true;
  renderSidebar();
  try {
    const res = await app.callServerTool({
      name: "flow_list_projects",
      arguments: { refresh: true },
    });
    busyProject = false;
    if (res?.isError || res?.structuredContent?.ok === false) {
      renderSidebar();
      setBanner(`获取项目列表失败：${extractToolError(res, "请检查登录状态与代理")}`, "err");
      return;
    }
    if (res?.structuredContent?.state) {
      applyIncomingState(res.structuredContent.state);
    } else {
      renderSidebar();
    }
    const count = res?.structuredContent?.projects?.length || 0;
    setBanner(`已同步 ${count} 个 Google Flow 项目。`, "ok");
  } catch (err) {
    busyProject = false;
    renderSidebar();
    setBanner(`获取项目列表失败：${err?.message || err}`, "err");
  }
}

async function handleSelectProject(projectId) {
  if (busyProject) return;
  busyProject = true;
  renderSidebar();
  try {
    const res = await app.callServerTool({
      name: "flow_select_project",
      arguments: { projectId },
    });
    busyProject = false;
    if (res?.isError || res?.structuredContent?.ok === false) {
      renderSidebar();
      setBanner(`切换项目失败：${extractToolError(res, "未知错误")}`, "err");
      return;
    }
    if (res?.structuredContent?.state) {
      applyIncomingState(res.structuredContent.state);
    } else {
      renderSidebar();
    }
    const label = res?.structuredContent?.activeProjectTitle || projectId.slice(0, 8);
    setBanner(`已切换至项目：${label}`, "ok");
  } catch (err) {
    busyProject = false;
    renderSidebar();
    setBanner(`切换项目失败：${err?.message || err}`, "err");
  }
}

async function handleCreateProject() {
  if (busyProject) return;
  const title = (newProjectTitleDraft || "").trim();
  busyProject = true;
  renderCreateProjectModal();
  renderSidebar();
  try {
    const res = await app.callServerTool({
      name: "flow_create_project",
      arguments: title ? { title } : {},
    });
    busyProject = false;
    if (res?.isError || res?.structuredContent?.ok === false) {
      renderCreateProjectModal();
      renderSidebar();
      setBanner(`新建项目失败：${extractToolError(res, "请检查登录状态与代理")}`, "err");
      return;
    }
    createProjectModalOpen = false;
    newProjectTitleDraft = "";
    renderCreateProjectModal();
    if (res?.structuredContent?.state) {
      applyIncomingState(res.structuredContent.state);
    } else {
      renderSidebar();
    }
    setBanner(`已创建并切换至新项目：${res?.structuredContent?.activeProjectTitle || "新项目"}`, "ok");
  } catch (err) {
    busyProject = false;
    renderCreateProjectModal();
    renderSidebar();
    setBanner(`新建项目失败：${err?.message || err}`, "err");
  }
}

async function handleSyncProjectMedia() {
  if (busySyncMedia) return;
  busySyncMedia = true;
  renderSidebar();
  renderMainStage();
  setBanner("正在从当前 Google Flow 项目同步媒体到本地画廊…", "info");
  try {
    const res = await app.callServerTool({
      name: "flow_sync_project_media",
      arguments: {
        projectId: state.account?.activeProjectId || undefined,
        limit: 30,
      },
    });
    busySyncMedia = false;
    if (res?.isError || res?.structuredContent?.ok === false) {
      renderSidebar();
      renderMainStage();
      setBanner(`同步项目媒体失败：${extractToolError(res, "请检查登录状态与代理")}`, "err");
      return;
    }
    const sc = res?.structuredContent || {};
    if (sc.state) {
      applyIncomingState(sc.state);
    } else {
      renderSidebar();
      renderMainStage();
    }
    setBanner(
      `媒体同步完成：新增 ${sc.syncedCount || 0} 项，已存在 ${sc.skippedCount || 0} 项${sc.failedCount ? `，失败 ${sc.failedCount} 项` : ""}。`,
      "ok"
    );
  } catch (err) {
    busySyncMedia = false;
    renderSidebar();
    renderMainStage();
    setBanner(`同步项目媒体失败：${err?.message || err}`, "err");
  }
}

function renderCreateProjectModal() {
  const slot = document.getElementById("project-modal-slot");
  if (!slot) return;
  if (!createProjectModalOpen) {
    slot.innerHTML = "";
    return;
  }

  slot.innerHTML = `
    <div class="modal-backdrop modal-layer-top" id="project-modal-backdrop">
      <section class="modal-dialog" id="create-project-modal" role="dialog" aria-modal="true" aria-label="新建 Flow 项目">
        <div class="modal-header">
          <h2 class="modal-title">新建 Flow 项目</h2>
          <button class="btn btn-xs" id="btn-close-project-modal" type="button" ${busyProject ? "disabled" : ""}>取消</button>
        </div>
        <div class="modal-body">
          <div class="field">
            <label for="new-project-title-input">项目名称（可选，留空由 Flow 自动命名）</label>
            <input id="new-project-title-input" type="text" placeholder="例如：角色设定集 / 短片分镜…" value="${escapeHtml(newProjectTitleDraft)}" ${busyProject ? "disabled" : ""} />
          </div>
        </div>
        <div class="modal-footer">
          <span class="muted-text">创建后将自动切换为当前活跃项目</span>
          <button class="btn btn-primary btn-sm" id="btn-confirm-create-project" type="button" ${busyProject ? "disabled" : ""}>
            ${busyProject ? "创建中…" : "创建并切换"}
          </button>
        </div>
      </section>
    </div>
  `;

  document.getElementById("project-modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target?.id === "project-modal-backdrop" && !busyProject) {
      createProjectModalOpen = false;
      renderCreateProjectModal();
    }
  });
  document.getElementById("btn-close-project-modal")?.addEventListener("click", () => {
    if (busyProject) return;
    createProjectModalOpen = false;
    renderCreateProjectModal();
  });
  const inputEl = document.getElementById("new-project-title-input");
  inputEl?.addEventListener("input", (e) => {
    newProjectTitleDraft = e.target.value;
  });
  inputEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleCreateProject();
    }
  });
  document.getElementById("btn-confirm-create-project")?.addEventListener("click", handleCreateProject);
  if (!busyProject) inputEl?.focus();
}

function getLightboxStageHtml() {
  if (!lightboxMedia) return "";
  const cached = previewCache.get(lightboxMedia.path);
  const isImage = Boolean(lightboxMedia.mimeType?.startsWith("image/"));
  const isVideo = Boolean(lightboxMedia.mimeType?.startsWith("video/"));

  if (lightboxMedia.exists === false) {
    return `<div class="muted-text">文件不存在/已移除</div>`;
  }
  if (isImage) {
    if (cached?.previewable && isSafeDataUrl(cached.dataUrl)) {
      return `<img src="${escapeHtml(cached.dataUrl)}" alt="${escapeHtml(lightboxMedia.filename)}" />`;
    }
    return `<div class="muted-text">${cached?.loading ? "正在加载高清预览…" : "正在准备图片预览…"}</div>`;
  }
  if (isVideo) {
    if (cached?.previewable && isSafeDataUrl(cached.dataUrl)) {
      return `<video controls playsinline src="${escapeHtml(cached.dataUrl)}"></video>`;
    }
    return `<div class="muted-text">${cached?.loading ? "正在加载视频预览…" : escapeHtml(cached?.reason || cached?.error || "视频体积过大或暂无法内联播放，请点击「侧边栏打开」")}</div>`;
  }
  return `<div class="muted-text">无法加载预览</div>`;
}

function updateLightboxStage() {
  const stageEl = document.getElementById("lightbox-stage");
  const modalEl = document.getElementById("lightbox-modal");
  if (!stageEl || !modalEl || !lightboxMedia) {
    renderLightbox();
    return;
  }
  if (modalEl.getAttribute("data-lightbox-modal-path") !== lightboxMedia.path) {
    renderLightbox();
    return;
  }
  stageEl.innerHTML = getLightboxStageHtml();
}

function renderLightbox({ force = false } = {}) {
  const slot = document.getElementById("lightbox-slot");
  if (!slot) return;
  if (!lightboxMedia) {
    slot.innerHTML = "";
    return;
  }

  const existingModal = document.getElementById("lightbox-modal");
  if (
    !force &&
    document.activeElement?.id === "lightbox-save-copy-input" &&
    existingModal?.getAttribute("data-lightbox-modal-path") === lightboxMedia.path
  ) {
    updateLightboxStage();
    return;
  }

  const job = (state.jobs || []).find((j) => j.id === lightboxMedia.jobId) ||
    (state.jobs || []).find((j) => (j.outputs || []).some((o) => o.path === lightboxMedia.path));
  const isImage = Boolean(lightboxMedia.mimeType?.startsWith("image/"));
  const stageHtml = getLightboxStageHtml();

  const navSequence = getGalleryMediaSequence();
  const currentNavIndex = navSequence.findIndex((item) => item.path === lightboxMedia.path);
  const hasPrev = currentNavIndex > 0;
  const hasNext = currentNavIndex >= 0 && currentNavIndex < navSequence.length - 1;

  const paramTagsHtml = [];
  if (job?.mode) {
    paramTagsHtml.push(`<span class="badge badge-muted">${escapeHtml(job.mode === "video" ? "Veo 视频" : "图片")}</span>`);
  }
  if (job?.model) {
    paramTagsHtml.push(`<span class="badge badge-muted">${escapeHtml(job.model)}</span>`);
  }
  if (job?.aspectRatio) {
    paramTagsHtml.push(`<span class="badge badge-muted">${escapeHtml(job.aspectRatio)}</span>`);
  }
  if (job?.mode === "video" && job?.resolution) {
    paramTagsHtml.push(`<span class="badge badge-muted">${escapeHtml(job.resolution)}</span>`);
  }
  if (job?.mode === "video" && job?.duration) {
    paramTagsHtml.push(`<span class="badge badge-muted">${escapeHtml(`${job.duration}s`)}</span>`);
  }
  if (typeof job?.creditsCost === "number" && job.creditsCost > 0) {
    paramTagsHtml.push(`<span class="badge badge-muted">${ICON_SPARK}<span>${escapeHtml(String(job.creditsCost))} 积分</span></span>`);
  }
  if (job?.createdAt) {
    paramTagsHtml.push(`<span class="badge badge-muted">${escapeHtml(formatTime(job.createdAt))}</span>`);
  }

  slot.innerHTML = `
    <div class="lightbox-backdrop" id="lightbox-modal" data-lightbox-modal-path="${escapeHtml(lightboxMedia.path)}" role="dialog" aria-modal="true" aria-label="作品详情预览">
      <div class="lightbox-dialog">
        <div class="lightbox-header">
          <div class="lightbox-header-left">
            <span class="lightbox-title" title="${escapeHtml(lightboxMedia.filename)}">${escapeHtml(lightboxMedia.filename)}</span>
            ${
              navSequence.length > 0 && currentNavIndex >= 0
                ? `
                  <div class="lightbox-nav" aria-label="切换作品">
                    <button class="btn btn-xs" id="btn-lightbox-prev" type="button" title="上一个 (←)" aria-label="上一个作品" ${!hasPrev ? "disabled" : ""}>‹</button>
                    <span class="lightbox-counter">${currentNavIndex + 1} / ${navSequence.length}</span>
                    <button class="btn btn-xs" id="btn-lightbox-next" type="button" title="下一个 (→)" aria-label="下一个作品" ${!hasNext ? "disabled" : ""}>›</button>
                  </div>
                `
                : ""
            }
          </div>
          <button class="modal-close-btn" id="btn-close-lightbox" type="button" title="关闭" aria-label="关闭作品详情">×</button>
        </div>
        <div class="lightbox-body">
          <div class="lightbox-stage" id="lightbox-stage">
            ${stageHtml}
          </div>
          <div class="lightbox-meta-card">
            ${job?.prompt ? `<div class="lightbox-prompt-text">${escapeHtml(job.prompt)}</div>` : ""}
            ${job?.optimizedPrompt ? `<div class="job-subprompt">执行提示词：${escapeHtml(job.optimizedPrompt)}</div>` : ""}
            ${
              paramTagsHtml.length > 0
                ? `<div class="lightbox-param-tags">${paramTagsHtml.join("")}</div>`
                : ""
            }
            <div class="muted-text" style="font-family:var(--mono);">${escapeHtml(lightboxMedia.path)}</div>
            <div class="lightbox-save-field">
              <label class="lightbox-save-label" for="lightbox-save-copy-input">另存副本路径（可选，留空保存到 ~/Downloads）</label>
              <div class="save-copy-box">
                <input type="text" id="lightbox-save-copy-input" placeholder="另存副本路径（留空存到 ~/Downloads）" value="${escapeHtml(lightboxSaveCopyDraft)}" />
              </div>
            </div>
          </div>
        </div>
        <div class="lightbox-footer">
          <button class="btn btn-sm btn-danger" id="btn-lightbox-delete" type="button">删除</button>
          <div class="lightbox-footer-actions">
            ${
              job
                ? `<button class="btn btn-sm" id="btn-lightbox-reuse" type="button">复用参数</button>`
                : ""
            }
            ${
              isImage && lightboxMedia.exists !== false
                ? `
                  <button class="btn btn-sm" id="btn-lightbox-set-ref" type="button">设为参考图</button>
                  <button class="btn btn-sm" id="btn-lightbox-set-end-frame" type="button">设为尾帧</button>
                `
                : ""
            }
            <button class="btn btn-sm" data-open-path="${escapeHtml(lightboxMedia.path)}" type="button">在侧边栏打开</button>
            <button class="btn btn-sm btn-primary" id="btn-lightbox-save-copy" type="button">下载</button>
          </div>
        </div>
      </div>
    </div>
  `;

  document.getElementById("btn-lightbox-prev")?.addEventListener("click", () => {
    if (hasPrev) {
      const target = navSequence[currentNavIndex - 1];
      openLightboxForMedia(target.path, target.jobId);
    }
  });

  document.getElementById("btn-lightbox-next")?.addEventListener("click", () => {
    if (hasNext) {
      const target = navSequence[currentNavIndex + 1];
      openLightboxForMedia(target.path, target.jobId);
    }
  });

  document.getElementById("btn-close-lightbox")?.addEventListener("click", () => {
    closeLightbox();
  });

  document.getElementById("lightbox-modal")?.addEventListener("click", (e) => {
    if (e.target?.id === "lightbox-modal") {
      closeLightbox();
    }
  });

  const lightboxSaveInputEl = document.getElementById("lightbox-save-copy-input");
  lightboxSaveInputEl?.addEventListener("input", (e) => {
    lightboxSaveCopyDraft = e.target.value;
  });
  lightboxSaveInputEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (lightboxMedia?.path) {
        handleSaveMediaCopy(lightboxMedia.path, lightboxSaveCopyDraft);
      }
    }
  });

  document.getElementById("btn-lightbox-reuse")?.addEventListener("click", () => {
    if (lightboxMedia?.jobId) {
      const targetJobId = lightboxMedia.jobId;
      lightboxMedia = null;
      lightboxReturnFocusEl = null;
      renderLightbox();
      handleReuseJob(targetJobId);
    }
  });

  document.getElementById("btn-lightbox-set-ref")?.addEventListener("click", () => {
    if (!lightboxMedia?.path || !lightboxMedia.mimeType?.startsWith("image/")) return;
    const p = lightboxMedia.path;
    if (draft.mode === "video" && draft.endFramePath.trim()) {
      draft.referenceImagePaths = [p];
    } else if (!draft.referenceImagePaths.includes(p)) {
      draft.referenceImagePaths = [...draft.referenceImagePaths, p];
    }
    closeLightbox();
    renderComposer();
    setBanner("已设为创作参考图。", "info");
  });

  document.getElementById("btn-lightbox-set-end-frame")?.addEventListener("click", () => {
    if (!lightboxMedia?.path || !lightboxMedia.mimeType?.startsWith("image/")) return;
    const p = lightboxMedia.path;
    if (draft.mode !== "video") {
      switchMode("video");
    }
    draft.endFramePath = p;
    if (draft.referenceImagePaths.length > 1) {
      draft.referenceImagePaths = [draft.referenceImagePaths[0]];
    }
    closeLightbox();
    renderComposer();
    setBanner("已切换为 Veo 视频并将该图设为尾帧。", "info");
  });

  slot.querySelector("[data-open-path]")?.addEventListener("click", () => {
    if (lightboxMedia?.path) openInSidePane(lightboxMedia.path);
  });

  document.getElementById("btn-lightbox-save-copy")?.addEventListener("click", () => {
    if (!lightboxMedia?.path) return;
    if (lightboxSaveCopyDraft && lightboxSaveCopyDraft.trim()) {
      handleSaveMediaCopy(lightboxMedia.path, lightboxSaveCopyDraft);
    } else {
      openDirBrowser(state.outputDir || state.settings?.outputDir || "", {
        mode: "download",
        downloadPaths: [lightboxMedia.path],
      });
    }
  });

  document.getElementById("btn-lightbox-delete")?.addEventListener("click", () => {
    if (!lightboxMedia?.path) return;
    const targetPath = lightboxMedia.path;
    const targetJobId = lightboxMedia.jobId;
    openConfirmModal({
      title: "删除媒体确认",
      message: `确定要删除「${fileBaseName(targetPath)}」及其本地文件吗？此操作不可撤销。`,
      confirmText: "确认删除",
      onConfirm: () => handleDeleteMedia(targetPath, targetJobId),
    });
  });
}

function applyHostContext(ctx) {
  if (!ctx || typeof ctx !== "object") return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
  if (ctx.safeAreaInsets) {
    const s = document.documentElement.style;
    if (Number.isFinite(ctx.safeAreaInsets.top)) s.setProperty("--safe-top", `${ctx.safeAreaInsets.top}px`);
    if (Number.isFinite(ctx.safeAreaInsets.right)) s.setProperty("--safe-right", `${ctx.safeAreaInsets.right}px`);
    if (Number.isFinite(ctx.safeAreaInsets.bottom)) s.setProperty("--safe-bottom", `${ctx.safeAreaInsets.bottom}px`);
    if (Number.isFinite(ctx.safeAreaInsets.left)) s.setProperty("--safe-left", `${ctx.safeAreaInsets.left}px`);
  }
}

// Global Escape, Lightbox Arrow navigation & click-outside handlers
document.addEventListener("keydown", (e) => {
  if (lightboxMedia && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const activeEl = document.activeElement;
    const tag = activeEl?.tagName?.toLowerCase() || "";
    if (
      tag !== "input" &&
      tag !== "textarea" &&
      tag !== "select" &&
      tag !== "video" &&
      !activeEl?.isContentEditable
    ) {
      const seq = getGalleryMediaSequence();
      const idx = seq.findIndex((item) => item.path === lightboxMedia.path);
      if (e.key === "ArrowLeft" && idx > 0) {
        e.preventDefault();
        openLightboxForMedia(seq[idx - 1].path, seq[idx - 1].jobId);
        return;
      }
      if (e.key === "ArrowRight" && idx >= 0 && idx < seq.length - 1) {
        e.preventDefault();
        openLightboxForMedia(seq[idx + 1].path, seq[idx + 1].jobId);
        return;
      }
    }
  }

  if (e.key !== "Escape") return;
  if (lightboxMedia) {
    closeLightbox();
    return;
  }
  if (confirmModal) {
    closeConfirmModal();
    return;
  }
  if (createProjectModalOpen) {
    if (!busyProject) {
      createProjectModalOpen = false;
      renderCreateProjectModal();
    }
    return;
  }
  if (dirBrowser.open) {
    closeDirBrowser({ restoreFocus: true });
    return;
  }
  if (promptModalJobId) {
    closePromptModal({ restoreFocus: true });
    return;
  }
  if (activePopover) {
    activePopover = null;
    renderComposer();
    return;
  }
  if (showSettingsDrawer) {
    closeSettingsDrawer({ restoreFocus: true });
    return;
  }
  if (showAuthDrawer) {
    closeAuthDrawer({ restoreFocus: true });
    return;
  }
  if (sidebarOpenNarrow) {
    sidebarOpenNarrow = false;
    renderTopbar();
    renderSidebar();
  }
});

document.addEventListener("click", (e) => {
  if (!activePopover) return;
  if (!document.contains(e.target)) return;
  const popoverEl = document.getElementById("composer-popover");
  const triggerEl = document.getElementById("btn-popover-params");
  const refsTriggerEl = document.getElementById("btn-popover-refs");
  if (popoverEl && popoverEl.contains(e.target)) return;
  if (triggerEl && triggerEl.contains(e.target)) return;
  if (refsTriggerEl && refsTriggerEl.contains(e.target)) return;
  activePopover = null;
  renderComposer();
});

window.addEventListener("resize", () => {
  const nowNarrow = isNarrowViewport();
  if (nowNarrow !== lastNarrowViewport) {
    lastNarrowViewport = nowNarrow;
    renderTopbar();
    renderSidebar();
  }
  if (activePopover) {
    clampComposerPopoverHeight();
  }
});

// Register MCP App lifecycle handlers BEFORE connect()
app.ontoolinput = () => {};
app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applyIncomingState(result.structuredContent);
  }
};
app.onhostcontextchanged = (ctx) => {
  applyHostContext(ctx);
};
app.onteardown = async () => {
  stopPolling();
  return {};
};

window.addEventListener("beforeunload", stopPolling);

async function init() {
  ensureAppShell();
  renderTopbar();
  renderSidebar();
  renderAlert();
  renderMainStage();
  renderComposer();
  renderAuthDrawer();
  renderSettingsDrawer();
  renderLightbox();

  try {
    await app.connect();
    const caps = app.getHostCapabilities();
    canMessage = Boolean(caps?.message);
    canOpenLink = Boolean(caps?.openLinks);
    const ctx = app.getHostContext();
    applyHostContext(ctx);
    renderComposer();
    await refreshState({ silent: true });
    await loadModelsList();
  } catch (err) {
    setBanner(`连接宿主失败：${err?.message || err}`, "err");
  }
}

init();
