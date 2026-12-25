import type {
  AlertLevel,
  DraftState,
  FilterView,
  Job,
  JobMode,
  JobOutput,
  MediaPreviewEntry,
  ModelOption,
  Project,
  ResolvedAlert,
  SelectedMediaItem,
  StudioState,
  ThinkingLevel,
} from "./studio-types";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const PREVIEW_CONCURRENCY = 4;

export const DEFAULT_IMAGE_MODELS: ModelOption[] = [
  { id: "Nano Banana 3", label: "Nano Banana 3", isDefault: true },
  { id: "Nano Banana 2.1", label: "Nano Banana 2.1" },
  { id: "Nano Banana 2 Lite", label: "Nano Banana 2 Lite" },
];

export const DEFAULT_VIDEO_MODELS: ModelOption[] = [
  { id: "Omni 1.2 Flash", label: "Omni 1.2 Flash", isDefault: true },
  { id: "Veo 3.1 - Lite", label: "Veo 3.1 - Lite" },
];

export interface AspectRatioOption {
  value: string;
  label: string;
  shortDesc: string;
  shortDescEn?: string;
}

/**
 * 14 image aspect ratios matching Google Flow's 2-column ratio menu (row-major pairs:
 * Left = Landscape/Wide, Right = Portrait/Square).
 */
export const IMAGE_RATIOS: ReadonlyArray<AspectRatioOption> = [
  { value: "8:1", label: "8:1 超宽横幅", shortDesc: "超宽横幅", shortDescEn: "Wide banner" },
  { value: "1:8", label: "1:8 超长竖幅", shortDesc: "超长竖幅", shortDescEn: "Skyscraper" },
  { value: "4:1", label: "4:1 全景横幅", shortDesc: "全景横幅", shortDescEn: "Panoramic" },
  { value: "1:4", label: "1:4 长竖横幅", shortDesc: "长竖横幅", shortDescEn: "Tall banner" },
  { value: "21:9", label: "21:9 电影宽屏", shortDesc: "电影宽屏", shortDescEn: "Cinematic" },
  { value: "9:16", label: "9:16 竖屏故事", shortDesc: "竖屏故事", shortDescEn: "Stories" },
  { value: "16:9", label: "16:9 标准宽屏", shortDesc: "标准宽屏", shortDescEn: "Widescreen" },
  { value: "2:3", label: "2:3 海报竖版", shortDesc: "海报竖版", shortDescEn: "Poster" },
  { value: "3:2", label: "3:2 摄影横图", shortDesc: "摄影横图", shortDescEn: "Photo" },
  { value: "3:4", label: "3:4 人像竖版", shortDesc: "人像竖版", shortDescEn: "Portrait" },
  { value: "4:3", label: "4:3 经典横版", shortDesc: "经典横版", shortDescEn: "TV" },
  { value: "4:5", label: "4:5 社交竖图", shortDesc: "社交竖图", shortDescEn: "Social" },
  { value: "5:4", label: "5:4 印刷横版", shortDesc: "印刷横版", shortDescEn: "Print" },
  { value: "1:1", label: "1:1 正方形", shortDesc: "正方形", shortDescEn: "Profile" },
];

export const VIDEO_RATIOS: ReadonlyArray<AspectRatioOption> = [
  { value: "16:9", label: "16:9 横屏", shortDesc: "横屏", shortDescEn: "Landscape" },
  { value: "9:16", label: "9:16 竖屏", shortDesc: "竖屏", shortDescEn: "Portrait" },
];

export const THINKING_LEVEL_OPTIONS: ReadonlyArray<{
  value: ThinkingLevel;
  label: string;
  caption: string;
}> = [
  { value: "low", label: "低", caption: "快速响应，轻量构思" },
  { value: "medium", label: "中", caption: "均衡深度，兼顾速度与细节" },
  { value: "high", label: "高", caption: "深度推理，更强构图与复杂指令理解" },
];

export function getThinkingLevelCaption(level: ThinkingLevel): string {
  return (
    THINKING_LEVEL_OPTIONS.find((item) => item.value === level)?.caption ||
    "均衡深度，兼顾速度与细节"
  );
}

export function getThinkingLevelLabel(level?: string): string {
  const found = THINKING_LEVEL_OPTIONS.find((item) => item.value === level);
  return found ? found.label : "";
}

export function findRatioMeta(
  ratio: string,
  mode: JobMode
): AspectRatioOption {
  const list = mode === "video" ? VIDEO_RATIOS : IMAGE_RATIOS;
  return (
    list.find((r) => r.value === ratio) || {
      value: ratio || "16:9",
      label: ratio || "16:9",
      shortDesc: "",
    }
  );
}

export const DEFAULT_STUDIO_STATE: StudioState = {
  auth: {
    status: "unknown",
    accountHint: "",
    lastVerifiedAt: null,
    notes: "",
  },
  account: {
    email: "",
    displayName: "",
    avatarDataUrl: "",
    avatarRingDataUrl: "",
    credits: null,
    creditsResetAt: null,
    recaptchaReady: null,
    activeProjectId: "",
    activeProjectTitle: "",
    projects: [],
    lastSyncedAt: null,
    lastError: "",
  },
  settings: {
    flowUrl: "https://flow.google.com",
    proxyServer: "",
    defaultMode: "image",
    defaultImageModel: "Nano Banana 3",
    defaultVideoModel: "Omni 1.2 Flash",
    defaultAspectRatio: "16:9",
    defaultDuration: 8,
    defaultResolution: "720p",
    defaultCount: 1,
    maxCreditsPerJob: null,
    maxCreditsPerRun: 150,
    minCreditsReserve: 50,
    autoTranslatePrompt: true,
    language: "zh-CN",
    browserMode: "headless",
    jobCooldownSec: 10,
    updateChannel: "stable",
    previewBranch: "alpha",
    autoCheckUpdates: true,
    dismissedUpdateKey: "",
    outputDir: "",
    remoteWorkerUrl: "",
    remoteWorkerTokenSet: false,
    remoteWorkerTokenMask: "",
    remoteWorkerAllowedGpus: ["L4", "T4"],
    remoteWorkerMonthlyCuCap: 160,
    remoteWorkerIdleTimeoutMin: 15,
    remoteWorkerMaxSessionMin: 60,
    remoteWorkerReleaseAfterRun: false,
  },
  remoteLedger: {
    monthKey: "",
    estimatedCuUsed: 0,
    totalRuntimeSec: 0,
    lastGpuName: "",
    lastHealth: null,
    lastCheckedAt: null,
    lastShutdownAt: null,
  },
  jobs: [],
  models: null,
  outputDir: "",
  focusJobId: null,
  notice: null,
};

export const INITIAL_DRAFT: DraftState = {
  mode: "image",
  videoMode: "frames",
  prompt: "",
  model: "Nano Banana 3",
  aspectRatio: "16:9",
  count: "1",
  duration: "8",
  resolution: "720p",
  imageResolution: "2k",
  thinkingLevel: "medium",
  refPathInput: "",
  referenceImagePaths: [],
  endFramePath: "",
  autoTranslatePrompt: true,
};

export function basenameOf(filePath: string): string {
  const parts = String(filePath || "").split(/[\\/]/);
  return parts[parts.length - 1] || String(filePath || "");
}

export const fileBaseName = basenameOf;

export function escapeSelectorAttr(value: string): string {
  return String(value || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function formatTime(iso?: string | null): string {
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

export function formatCredits(credits?: number | null): string {
  if (typeof credits === "number" && Number.isFinite(credits)) {
    return `${credits.toLocaleString("en-US")} 积分`;
  }
  return "-- 积分";
}

export function authBadgeInfo(
  status?: string,
  lang: "zh-CN" | "en" = "zh-CN"
): {
  label: string;
  cls: string;
  variant: "success" | "danger" | "warn" | "default";
} {
  const isEn = lang === "en";
  switch (status) {
    case "logged_in":
      return { label: isEn ? "Connected" : "已连接", cls: "badge-ok", variant: "success" };
    case "logged_out":
      return { label: isEn ? "Signed out" : "未登录", cls: "badge-err", variant: "danger" };
    case "needs_attention":
      return { label: isEn ? "Attention" : "需验证", cls: "badge-warn", variant: "warn" };
    default:
      return { label: isEn ? "Unchecked" : "未检测", cls: "badge-muted", variant: "default" };
  }
}

export function jobBadgeInfo(status?: string): {
  label: string;
  cls: string;
  variant: "success" | "accent" | "default" | "danger" | "warn";
} {
  switch (status) {
    case "completed":
      return { label: "已完成", cls: "badge-ok", variant: "success" };
    case "running":
      return { label: "生成中", cls: "badge-accent", variant: "accent" };
    case "queued":
      return { label: "排队中", cls: "badge-muted", variant: "default" };
    case "failed":
      return { label: "失败", cls: "badge-err", variant: "danger" };
    case "cancelled":
      return { label: "已取消", cls: "badge-warn", variant: "warn" };
    default:
      return { label: status || "未知", cls: "badge-muted", variant: "default" };
  }
}

export function isSafeDataUrl(url: unknown): url is string {
  return (
    typeof url === "string" &&
    /^data:(?:image|video|audio)\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(url)
  );
}

export function isSafeLocalStreamUrl(url: unknown): url is string {
  return (
    typeof url === "string" &&
    /^http:\/\/127\.0\.0\.1:\d{1,5}\/media\?[A-Za-z0-9%._~&=+-]+$/.test(url)
  );
}

export function resolveVideoPosterSrc(entry?: MediaPreviewEntry | null): string | null {
  if (!entry) return null;
  if (isSafeAvatarUrl(entry.posterDataUrl)) return entry.posterDataUrl;
  return null;
}

export function resolvePlayableVideoSrc(entry?: MediaPreviewEntry | null): string | null {
  if (!entry) return null;
  if (isSafeLocalStreamUrl(entry.streamUrl)) return entry.streamUrl;
  if (entry.previewable && isSafeDataUrl(entry.dataUrl)) return entry.dataUrl;
  return null;
}

export function resolvePlayableAudioSrc(entry?: MediaPreviewEntry | null): string | null {
  if (!entry) return null;
  if (isSafeLocalStreamUrl(entry.streamUrl)) return entry.streamUrl;
  if (entry.previewable && isSafeDataUrl(entry.dataUrl)) return entry.dataUrl;
  return null;
}

export function resolveImagePreviewSrc(entry?: MediaPreviewEntry | null): string | null {
  if (!entry) return null;
  if (entry.previewable && isSafeDataUrl(entry.dataUrl)) return entry.dataUrl;
  if (isSafeLocalStreamUrl(entry.streamUrl)) return entry.streamUrl;
  return null;
}

export function isSafeAvatarUrl(url: unknown): url is string {
  return (
    typeof url === "string" &&
    /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(url)
  );
}

/**
 * Defensive parser for `state.models`: handles `{ image: [...], video: [...] }`,
 * ignores malformed non-object shapes or invalid entries, and merges defaults.
 */
export function getModelsForMode(modelsState: unknown, mode: JobMode): ModelOption[] {
  const defaults = mode === "video" ? DEFAULT_VIDEO_MODELS : DEFAULT_IMAGE_MODELS;
  const safeObj =
    modelsState && typeof modelsState === "object" && !Array.isArray(modelsState)
      ? (modelsState as Record<string, unknown>)
      : null;
  const fromState = safeObj ? (mode === "video" ? safeObj.video : safeObj.image) : undefined;
  const list: ModelOption[] = [];
  const seen = new Set<string>();

  const pushModel = (item: unknown) => {
    if (!item) return;
    if (typeof item === "string") {
      const id = item.trim();
      if (!id || seen.has(id)) return;
      seen.add(id);
      list.push({ id, label: id });
      return;
    }
    if (typeof item !== "object" || Array.isArray(item)) return;
    const obj = item as Record<string, unknown>;
    const rawId = obj.id ?? obj.name ?? obj.label;
    if (typeof rawId !== "string") return;
    const id = rawId.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    const rawLabel = obj.label ?? obj.displayName ?? obj.name ?? id;
    const label = typeof rawLabel === "string" && rawLabel.trim() ? rawLabel.trim() : id;
    list.push({ ...(obj as Partial<ModelOption>), id, label });
  };

  if (Array.isArray(fromState)) {
    fromState.forEach(pushModel);
  }
  defaults.forEach(pushModel);
  return list;
}

export function sanitizeModelChoice(
  models: ModelOption[],
  preferred?: string | null,
  fallback?: string
): string {
  const pref = typeof preferred === "string" ? preferred.trim() : "";
  if (pref && models.some((m) => m.id === pref)) {
    return pref;
  }
  const fb = typeof fallback === "string" ? fallback.trim() : "";
  if (fb && models.some((m) => m.id === fb)) {
    return fb;
  }
  return models[0]?.id || pref || fb || "";
}

/* Per-model capability predicates matching Google Flow reference UI */

export function supportsImageResolution(modelName: string): boolean {
  return /nano\s*banana\s*3/i.test(String(modelName || ""));
}

export function supportsThinkingLevel(modelName: string): boolean {
  return /nano\s*banana\s*(3|2\.1)/i.test(String(modelName || ""));
}

export function supportsVideoResolution(modelName: string): boolean {
  return /omni\s*1\./i.test(String(modelName || ""));
}

export function getVideoDurationControlKind(modelName: string): "slider" | "tabs" | "none" {
  const m = String(modelName || "");
  if (/omni\s*1\.2/i.test(m)) return "slider";
  if (/omni\s*1\.1/i.test(m)) return "tabs";
  return "none";
}

export function supportsVideoDuration(modelName: string): boolean {
  return getVideoDurationControlKind(modelName) !== "none";
}

export function normalizeDurationForModel(
  modelName: string,
  currentDuration: string | number
): string {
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

export function formatDurationLabel(seconds: string | number): string {
  const num = Math.round(Number(seconds) || 8);
  return `${num}s`;
}

export function getModelCapabilityTags(
  mode: JobMode,
  modelName: string,
  lang: "zh-CN" | "en" = "zh-CN"
): string[] {
  const m = String(modelName || "");
  const isEn = lang === "en";
  if (mode === "image") {
    if (/nano\s*banana\s*3/i.test(m)) return ["2K", isEn ? "Thinking" : "思考"];
    if (/nano\s*banana\s*2\.1/i.test(m)) return [isEn ? "Thinking" : "思考"];
    if (/lite/i.test(m)) return [isEn ? "Lite" : "轻量"];
    return [];
  }
  if (/omni\s*1\.2/i.test(m)) return ["3-15s", "720p"];
  if (/omni\s*1\.1/i.test(m)) return ["4-10s", "720p"];
  if (/quality/i.test(m)) return [isEn ? "HD" : "高清"];
  if (/fast/i.test(m)) return [isEn ? "Fast" : "快速"];
  if (/lite/i.test(m)) return [isEn ? "Lite" : "轻量"];
  return [];
}

export function estimateCreditsAmount({
  mode,
  model,
  count,
  resolution,
  duration,
}: {
  mode: JobMode;
  model: string;
  count: string | number;
  resolution?: string;
  duration?: string | number;
}): number {
  const n = Math.max(1, Math.min(4, Math.round(Number(count || 1))));
  if (mode === "image") {
    return 0;
  }
  const m = String(model || "");
  const dur = Math.max(3, Math.min(15, Math.round(Number(duration || 8))));
  const is360p = String(resolution || "").toLowerCase() === "360p";

  if (/omni\s*1\.2/i.test(m)) {
    // Matches reference screenshot: Omni 1.2 Flash 720p 15s x1 = 60 credits (4/sec)
    const perSec = is360p ? 2 : 4;
    return perSec * dur * n;
  }
  if (/omni\s*1\.1/i.test(m)) {
    const perSec = is360p ? 1 : 2;
    return perSec * dur * n;
  }
  if (/quality/i.test(m)) return 100 * n;
  if (/fast/i.test(m)) return 20 * n;
  return 10 * n;
}

export function estimateCreditsHint(
  mode: JobMode,
  model: string,
  count: string | number,
  resolution?: string,
  duration?: string | number
): string {
  const amount = estimateCreditsAmount({ mode, model, count, resolution, duration });
  return `本次预计消耗 ${amount} 积分`;
}

export function jobMatchesMode(job: Job, mode: JobMode): boolean {
  if (job.mode === mode) return true;
  if (Array.isArray(job.outputs)) {
    return job.outputs.some((o) =>
      mode === "image" ? o?.mimeType?.startsWith("image/") : o?.mimeType?.startsWith("video/")
    );
  }
  return false;
}

export function resolveActiveFilterForFocusJob(
  jobs: Job[],
  currentFilter: FilterView,
  focusJobId?: string | null
): FilterView {
  if (!focusJobId) return currentFilter;
  const job = (jobs || []).find((j) => j.id === focusJobId);
  if (!job) return currentFilter;
  if (currentFilter === "image" && !jobMatchesMode(job, "image")) {
    return "all";
  }
  if (currentFilter === "video" && !jobMatchesMode(job, "video")) {
    return "all";
  }
  if (currentFilter === "queue" && job.status !== "queued" && job.status !== "running") {
    return "all";
  }
  return currentFilter;
}

export function computeFilterCounts(jobs: Job[]): {
  all: number;
  image: number;
  video: number;
  queue: number;
} {
  let allCount = 0;
  let imageCount = 0;
  let videoCount = 0;

  for (const job of jobs || []) {
    const outputs = Array.isArray(job.outputs) ? job.outputs : [];
    const isActive = job.status === "queued" || job.status === "running";
    const isFailedOrCancelled = job.status === "failed" || job.status === "cancelled";
    if (outputs.length > 0) {
      for (const out of outputs) {
        allCount += 1;
        if (out?.mimeType?.startsWith("image/") || (!out?.mimeType && job.mode === "image")) {
          imageCount += 1;
        } else if (
          out?.mimeType?.startsWith("video/") ||
          (!out?.mimeType && job.mode === "video")
        ) {
          videoCount += 1;
        }
      }
    } else if (!isActive && !isFailedOrCancelled) {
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
    queue: (jobs || []).length,
  };
}

export function filterJobs(jobs: Job[], filter: FilterView): Job[] {
  const list = jobs || [];
  if (filter === "all" || filter === "queue") return list;
  return list.filter((job) => jobMatchesMode(job, filter));
}

export type GalleryItem =
  | { type: "media"; key: string; out: JobOutput; job: Job }
  | { type: "status"; key: string; job: Job };

export function collectMediaItems(jobs: Job[], filter: FilterView): GalleryItem[] {
  if (filter === "queue") return [];
  const items: GalleryItem[] = [];
  for (const job of jobs || []) {
    const isActive = job.status === "queued" || job.status === "running";
    const isFailedOrCancelled = job.status === "failed" || job.status === "cancelled";
    const outputs = Array.isArray(job.outputs) ? job.outputs : [];
    if (outputs.length > 0) {
      for (const out of outputs) {
        const isImg =
          Boolean(out?.mimeType?.startsWith("image/")) || (!out?.mimeType && job.mode === "image");
        const isVid =
          Boolean(out?.mimeType?.startsWith("video/")) || (!out?.mimeType && job.mode === "video");
        if (filter === "all" || (filter === "image" && isImg) || (filter === "video" && isVid)) {
          items.push({
            type: "media",
            key: `${job.id}::${out.path}`,
            out,
            job,
          });
        }
      }
    } else if (!isActive && !isFailedOrCancelled) {
      if (filter === "all" || job.mode === filter) {
        items.push({
          type: "status",
          key: `status::${job.id}`,
          job,
        });
      }
    }
  }
  return items;
}

export function getGalleryMediaSequence(
  jobs: Job[],
  filter: FilterView
): Array<{ path: string; jobId: string }> {
  const items: Array<{ path: string; jobId: string }> = [];
  const pushJobOutputs = (job: Job, filterMode: FilterView) => {
    const outputs = Array.isArray(job?.outputs) ? job.outputs : [];
    for (const out of outputs) {
      if (!out?.path || out.exists === false) continue;
      const isImg =
        Boolean(out?.mimeType?.startsWith("image/")) || (!out?.mimeType && job.mode === "image");
      const isVid =
        Boolean(out?.mimeType?.startsWith("video/")) || (!out?.mimeType && job.mode === "video");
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

  if (filter === "queue") {
    const activeJobs = (jobs || []).filter((j) => j.status === "queued" || j.status === "running");
    const historyJobs = (jobs || []).filter(
      (j) => j.status !== "queued" && j.status !== "running"
    );
    for (const job of activeJobs) pushJobOutputs(job, "queue");
    for (const job of historyJobs) pushJobOutputs(job, "queue");
  } else {
    for (const job of jobs || []) pushJobOutputs(job, filter);
  }
  return items;
}

export function pruneSelectedMediaMap(
  prev: Map<string, SelectedMediaItem>,
  jobs: Job[],
  filter: FilterView
): Map<string, SelectedMediaItem> {
  if (prev.size === 0) return prev;
  const visible = new Set(getGalleryMediaSequence(jobs, filter).map((i) => i.path));
  let changed = false;
  const next = new Map<string, SelectedMediaItem>();
  for (const [k, v] of prev.entries()) {
    if (visible.has(k)) {
      next.set(k, v);
    } else {
      changed = true;
    }
  }
  return changed ? next : prev;
}

export function hasActiveJobs(jobs?: Job[] | null): boolean {
  return (jobs || []).some((j) => j.status === "queued" || j.status === "running");
}

export function buildDirBreadcrumbs(
  dirPath: string
): Array<{ label: string; path: string }> {
  const raw = String(dirPath || "").trim();
  if (!raw) return [];
  if (raw === "/") return [{ label: "/", path: "/" }];

  if (raw === "__DRIVES__") {
    return [{ label: "全部磁盘", path: "__DRIVES__" }];
  }

  const winMatch = raw.match(/^([A-Za-z]:)([\\/].*)?$/);
  if (winMatch) {
    const drive = winMatch[1];
    const rest = (winMatch[2] || "").replace(/^[\\/]+/, "");
    const sep = raw.includes("\\") ? "\\" : "/";
    const crumbs = [
      { label: "全部磁盘", path: "__DRIVES__" },
      { label: `${drive}${sep}`, path: `${drive}${sep}` },
    ];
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

export function getStateAlertInfo(
  state: StudioState
): { text: string; level: AlertLevel; sig: string } | null {
  const sig = JSON.stringify({
    authStatus: state.auth?.status || "",
    authNotes: state.auth?.notes || "",
    recaptchaReady: state.account?.recaptchaReady ?? null,
    lastError: state.account?.lastError || "",
  });

  if (state.account?.recaptchaReady === false) {
    const text =
      state.account?.lastError ||
      "reCAPTCHA Enterprise 未加载，请在偏好设置中配置代理服务器后重试。";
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

export function resolveActiveAlert({
  bannerMessage,
  state,
  dismissedNoticeText,
  dismissedStateSignature,
}: {
  bannerMessage: { text: string; level: AlertLevel } | null;
  state: StudioState;
  dismissedNoticeText: string;
  dismissedStateSignature: string;
}): ResolvedAlert | null {
  if (bannerMessage) {
    return { ...bannerMessage, kind: "manual" };
  }
  if (state.notice) {
    const noticeObj =
      typeof state.notice === "string"
        ? { text: state.notice, level: "info" as AlertLevel }
        : {
            text: state.notice.text || "",
            level: (state.notice.isWarn ? "warn" : "info") as AlertLevel,
          };
    if (noticeObj.text && dismissedNoticeText !== noticeObj.text) {
      return { ...noticeObj, kind: "notice" };
    }
  }
  const stateAlert = getStateAlertInfo(state);
  if (stateAlert && dismissedStateSignature !== stateAlert.sig) {
    return {
      text: stateAlert.text,
      level: stateAlert.level,
      kind: "state",
      sig: stateAlert.sig,
    };
  }
  return null;
}

export function filterJobsByProject(
  jobs: Job[] = [],
  activeProjectId?: string | null,
  projects?: Project[]
): Job[] {
  const pid = String(activeProjectId || "").trim();
  if (!pid) return jobs;
  const list = Array.isArray(projects) ? projects : [];
  const primaryProjectId = list[0]?.id ? String(list[0].id).trim() : "";
  const includeUnassigned = !primaryProjectId || primaryProjectId === pid;
  return jobs.filter((job) => {
    const jpid = String(job.projectId || "").trim();
    if (jpid) return jpid === pid;
    return includeUnassigned;
  });
}
