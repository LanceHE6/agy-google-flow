import * as React from "react";
import type { UiLanguage } from "./studio-types";

const STORAGE_KEY = "gf_studio_lang";

export function normalizeLanguage(val: unknown): UiLanguage {
  const s = String(val || "").trim().toLowerCase();
  if (s === "en" || s.startsWith("en-")) return "en";
  return "zh-CN";
}

export function loadInitialLanguage(): UiLanguage {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved) return normalizeLanguage(saved);
  } catch {
    // ignore storage errors
  }
  return "zh-CN";
}

export function persistLanguage(lang: UiLanguage): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // ignore storage errors
  }
}

export const I18N_MESSAGES = {
  "zh-CN": {
    // Common
    close: "关闭",
    cancel: "取消",
    confirm: "确认",
    save: "保存",
    saving: "保存中…",
    loading: "加载中…",
    create: "新建",
    creating: "创建中…",
    sync: "同步",
    delete: "删除",
    download: "下载",
    details: "详情",
    retry: "重试",
    retrying: "重试中…",
    reuse: "复用",
    reusePrompt: "复用提示词",
    openInSidePane: "侧边栏打开",
    addToPrompt: "设为参考图",
    setAsEndFrame: "设为尾帧",
    more: "更多操作",

    // Topbar
    toggleSidebar: "展开或收起侧边栏",
    syncCreditsTitle: "同步账号状态与实时积分",
    switchToLight: "切换为浅色主题",
    switchToDark: "切换为深色主题",
    loggedInAccount: "已登录账号",
    notLoggedIn: "未登录",
    manageAccountTitle: "管理账号与会话",
    creditsUnit: "积分",

    // Sidebar & Filters
    library: "素材库",
    navLabel: "素材库导航",
    mediaCategories: "媒体分类",
    collapseSidebar: "收起导航栏",
    filterAll: "全部作品",
    filterImage: "图片",
    filterVideo: "视频",
    filterQueue: "任务队列",
    currentProject: "当前项目",
    syncProjectsTitle: "从 Google Flow 同步项目列表",
    newProject: "新建",
    switchProjectLabel: "切换当前项目",
    unnamedProject: "未命名项目",
    noProjectsHint: "暂无项目，点击「同步」或「新建」",
    syncProjectMedia: "同步项目素材",
    syncingMedia: "正在同步素材…",
    settings: "设置",

    // MainStage
    activeTasks: "进行中任务",
    liveSync: "实时同步",
    historyTitle: "历史记录",
    imageGalleryTitle: "图片画廊",
    videoGalleryTitle: "视频画廊",
    allWorksTitle: "全部作品",
    multiSelect: "多选",
    done: "完成",
    selectAll: "全选",
    clearSelection: "取消全选",
    selectedCount: "已选 {n} 项",
    batchDownload: "批量下载 ({n})",
    batchDownloading: "下载中…",
    batchDelete: "批量删除 ({n})",
    batchDeleting: "删除中…",
    emptyQueueRunning: "任务正在执行中，完成后将归档至历史记录。",
    emptyQueueIdle: "暂无历史记录，在下方输入提示词即可开始创作。",
    emptyGalleryRunning: "任务正在生成中，完成后作品将自动展示在此处。",
    emptyGalleryIdle: "暂无作品，在下方输入提示词即可生成图片或视频。",
    missingFile: "文件不存在/已移除",
    loadingThumb: "正在加载缩略图…",
    loadingVideo: "正在加载视频…",
    clickToView: "点击查看详情",
    clickToViewOrPlay: "点击查看详情或播放",
    fileSaved: "文件已保存",
    completedNoLocalOutput: "任务已完成（暂无本地输出文件）",
    playVideo: "播放",
    selectItem: "选中此项",
    unselectItem: "取消选中",
    deletingMedia: "正在删除…",
    deletingRemoteMedia: "正在同步删除…",

    // Composer & Params
    genParams: "生成参数",
    closeParams: "关闭参数面板",
    genType: "生成类型",
    modeImage: "图片",
    modeVideo: "视频",
    videoRefMode: "视频参考方式",
    videoFrames: "首尾帧",
    videoIngredients: "参考素材",
    aspectRatio: "画幅比例",
    selectAspectRatio: "选择画幅比例",
    genModel: "生成模型",
    selectModel: "选择生成模型",
    imageRes: "图片清晰度",
    thinkingLevel: "思考深度",
    thinkingLow: "低",
    thinkingLowDesc: "快速响应，轻量构思",
    thinkingMed: "中",
    thinkingMedDesc: "均衡深度，兼顾速度与细节",
    thinkingHigh: "高",
    thinkingHighDesc: "深度推理，更强构图与复杂指令理解",
    videoRes: "视频分辨率",
    res360pHint: "360p 适合快速构思与运镜预览，积分消耗仅为 720p 的一半。",
    videoDuration: "视频时长",
    secondsUnit: "秒",
    genCount: "生成数量",
    estimatedCreditsPrefix: "本次预计消耗",
    promptPlaceholderImage: "描述画面主体、光影与构图…（Ctrl+Enter 生成）",
    promptPlaceholderVideo: "描述动态场景、主体动作与运镜…（Ctrl+Enter 生成）",
    startFrame: "首帧",
    endFrame: "尾帧",
    swapFrames: "互换首尾帧",
    addRefsTitle: "添加参考图与首尾帧",
    generateTitle: "立即生成 (Ctrl+Enter)",
    clearPrompt: "清空提示词",

    // Auth Modal
    authTitle: "账号与会话",
    loginMethod: "登录方式",
    tabWindowLogin: "独立窗口登录",
    tabCookieImport: "Cookie 导入",
    lastVerified: "上次验证：{time}",
    notVerifiedYet: "当前尚未验证会话",
    windowLoginHint:
      "推荐（带桌面环境）：点击下方按钮将使用独立浏览器配置文件启动 Chrome；完成 Google Flow 登录后关闭窗口，再点击「检测会话」即可持续保活。",
    cookieImportHint:
      "适用于无桌面远程 Linux：新开无痕窗口登录 Flow，第 1 框导出 flow.google.com 的 Cookie；第 2 框访问 accounts.google.com/robots.txt（200 不跳转）导出含 LSID / __Host-1PLSID 的 Cookie，导入后直接关闭无痕窗口（勿点击退出）。",
    flowCookieLabel: "flow.google.com Cookie（必填，提交后自动清空）",
    flowCookiePlaceholder: "粘贴导出的 JSON、Cookie 请求头或 cookies.txt",
    accountsCookieLabel: "accounts.google.com 续期 Cookie（可选，建议填写以长期保活）",
    accountsCookiePlaceholder:
      "在同一无痕窗口打开 accounts.google.com/robots.txt 导出 Cookie（需包含 LSID / __Host-1PLSID）",
    clearAuth: "退出并清除",
    openFlowWeb: "打开 Flow 网页",
    checkSession: "检测会话",
    importAndVerify: "导入并验证",
    verifying: "验证中…",
    launchLoginWindow: "启动登录窗口",
    launching: "启动中…",

    // Settings Modal
    settingsTitle: "设置",
    proxyLabel: "代理服务器（可选，用于连接 Flow 与 reCAPTCHA）",
    flowUrlLabel: "Flow 服务地址",
    outputDirLabel: "默认保存目录",
    browse: "浏览…",
    defaultImageModelLabel: "默认图片模型",
    defaultVideoModelLabel: "默认视频模型",
    languageLabel: "界面语言 / Language",
    versionAndUpdates: "版本与更新",
    checkUpdate: "检查更新",
    checkingUpdate: "检查中…",
    newVersionFound: "发现新版本：",
    applyUpdate: "立即拉取更新",
    applyingUpdate: "正在拉取更新…",
    upToDate: "已是最新版本",
    nonGitUpdateHint: "非 Git 安装目录：请前往 GitHub 拉取新版，或使用 git clone 安装以支持一键更新。",
    repoCheckHint: "仓库：{slug} · 点击「检查更新」主动核对 GitHub 最新版本",
    proxyRestartHint: "修改代理地址后，下次任务将自动重启浏览器实例",
    saveSettings: "保存设置",

    // Dir Browser Modal
    selectDownloadDir: "选择下载目录",
    selectOutputDir: "选择输出目录",
    parentDir: "上一级",
    allDrives: "全部磁盘",
    thisPcDrives: "此电脑（请选择磁盘）",
    readingDir: "正在读取目录…",
    noSubfolders: "当前目录下无子文件夹",
    newFolderPlaceholder: "新建子文件夹名称…",
    downloadDirHint: "选定后媒体文件将保存到此目录",
    outputDirHint: "选定后图片/视频将默认保存到此目录",
    downloadToDir: "下载到此目录",
    selectThisDir: "选择此目录",

    // Create Project Modal
    createProjectTitle: "新建 Google Flow 项目",
    projectTitleLabel: "项目名称（可选，留空由 Flow 自动命名）",
    projectTitlePlaceholder: "例如：品牌视觉概念、短片分镜…",
    createProjectHint: "将在 Google Flow 中创建真实项目并自动切换",
    createAndSwitch: "创建并切换",

    // Confirm / Prompt / Lightbox / Refs / JobCard
    confirmAction: "确认操作",
    saveCopyLabel: "另存路径（可选，留空点击下载可选择目录）",
    saveCopyPlaceholder: "输入目标路径，留空则选择目录保存",
    promptModalTitle: "完整提示词",
    copyPrompt: "复制提示词",
    reuseParams: "复用参数",
    mediaDetailsPreview: "作品详情预览",
    switchMedia: "切换作品",
    prevItem: "上一项 (←)",
    nextItem: "下一项 (→)",
    closeDetails: "关闭作品详情",
    loadingHdPreview: "正在加载高清预览…",
    preparingImagePreview: "正在准备图片预览…",
    loadingVideoPreview: "正在加载视频预览…",
    videoTooLargeHint: "视频体积超出内联预览上限，请点击「侧边栏打开」播放",
    unsupportedPreview: "暂不支持预览该文件格式",
    executedPromptPrefix: "执行提示词：",
    thinkingPrefix: "思考：",
    promptBtn: "提示词",
    polishedBadge: "已润色",
    polishedTitle: "已包含润色或翻译后的执行提示词",
    deletedThumb: "已删",
    fileRemovedTitle: "文件已移除",
    runningFallback: "正在执行生成…",
    queuedFallback: "排队等待执行…",
    refsTitleFrames: "首尾帧设置",
    refsTitleIngredients: "参考素材管理",
    refsTitleImages: "参考图片管理",
    refLabelStart: "首帧图片（Start）",
    refLabelIngredients: "参考素材（Ingredients，可多张）",
    refLabelImages: "参考图片（支持上传或填写路径）",
    closePanel: "关闭面板",
    framesLockHint: "当前处于首尾帧模式：第 1 张图片将作为首帧（Start），不支持叠加多张参考素材。",
    uploading: "上传中…",
    chooseLocalImage: "选择本地图片",
    supportedImageFormats: "支持 PNG / JPG / WEBP（单张 ≤ 10 MiB）",
    addBtn: "添加",
    startFramePrefix: "首帧: ",
    removeRefLabel: "移除参考图",
    endFrameLabel: "尾帧图片（End，可选）",
    chooseEndFrame: "选择尾帧图片",
    clearBtn: "清除",
    statusQueued: "排队中",
    statusRunning: "生成中",
    statusSucceeded: "已完成",
    statusFailed: "失败",
    statusCancelled: "已取消",
  },
  en: {
    // Common
    close: "Close",
    cancel: "Cancel",
    confirm: "Confirm",
    save: "Save",
    saving: "Saving…",
    loading: "Loading…",
    create: "New",
    creating: "Creating…",
    sync: "Sync",
    delete: "Delete",
    download: "Download",
    details: "Details",
    retry: "Retry",
    retrying: "Retrying…",
    reuse: "Reuse",
    reusePrompt: "Reuse prompt",
    openInSidePane: "Open in side pane",
    addToPrompt: "Add to prompt",
    setAsEndFrame: "Set as end frame",
    more: "More actions",

    // Topbar
    toggleSidebar: "Toggle sidebar",
    syncCreditsTitle: "Sync account status and live credits",
    switchToLight: "Switch to light theme",
    switchToDark: "Switch to dark theme",
    loggedInAccount: "Signed in",
    notLoggedIn: "Signed out",
    manageAccountTitle: "Manage account & session",
    creditsUnit: "credits",

    // Sidebar & Filters
    library: "Library",
    navLabel: "Library navigation",
    mediaCategories: "Media categories",
    collapseSidebar: "Collapse sidebar",
    filterAll: "All media",
    filterImage: "Images",
    filterVideo: "Videos",
    filterQueue: "Queue",
    currentProject: "Project",
    syncProjectsTitle: "Sync project list from Google Flow",
    newProject: "New",
    switchProjectLabel: "Switch project",
    unnamedProject: "Untitled project",
    noProjectsHint: "No projects yet. Click Sync or New.",
    syncProjectMedia: "Sync project media",
    syncingMedia: "Syncing media…",
    settings: "Settings",

    // MainStage
    activeTasks: "Active tasks",
    liveSync: "Live",
    historyTitle: "History",
    imageGalleryTitle: "Images",
    videoGalleryTitle: "Videos",
    allWorksTitle: "All media",
    multiSelect: "Select",
    done: "Done",
    selectAll: "Select all",
    clearSelection: "Clear",
    selectedCount: "{n} selected",
    batchDownload: "Download ({n})",
    batchDownloading: "Downloading…",
    batchDelete: "Delete ({n})",
    batchDeleting: "Deleting…",
    emptyQueueRunning: "Tasks are running and will archive here once finished.",
    emptyQueueIdle: "No history yet. Enter a prompt below to start creating.",
    emptyGalleryRunning: "Generating media. Outputs will appear here automatically.",
    emptyGalleryIdle: "No media yet. Enter a prompt below to generate images or videos.",
    missingFile: "File missing / removed",
    loadingThumb: "Loading thumbnail…",
    loadingVideo: "Loading video…",
    clickToView: "Click for details",
    clickToViewOrPlay: "Click to view or play",
    fileSaved: "File saved",
    completedNoLocalOutput: "Completed (no local output file)",
    playVideo: "Play",
    selectItem: "Select item",
    unselectItem: "Unselect item",
    deletingMedia: "Deleting…",
    deletingRemoteMedia: "Deleting from Flow…",

    // Composer & Params
    genParams: "Settings",
    closeParams: "Close settings panel",
    genType: "Media type",
    modeImage: "Image",
    modeVideo: "Video",
    videoRefMode: "Video mode",
    videoFrames: "Frames",
    videoIngredients: "Ingredients",
    aspectRatio: "Aspect ratio",
    selectAspectRatio: "Select aspect ratio",
    genModel: "Model",
    selectModel: "Select model",
    imageRes: "Resolution",
    thinkingLevel: "Thinking level",
    thinkingLow: "Low",
    thinkingLowDesc: "Fast response, light reasoning",
    thinkingMed: "Medium",
    thinkingMedDesc: "Balanced depth",
    thinkingHigh: "High",
    thinkingHighDesc: "Deep reasoning for complex composition",
    videoRes: "Video resolution",
    res360pHint: "360p is ideal for quick drafts and costs half the credits of 720p.",
    videoDuration: "Length",
    secondsUnit: "s",
    genCount: "Outputs",
    estimatedCreditsPrefix: "Generating will use",
    promptPlaceholderImage: "Describe subject, lighting, and composition… (Ctrl+Enter)",
    promptPlaceholderVideo: "Describe motion, action, and camera movement… (Ctrl+Enter)",
    startFrame: "Start",
    endFrame: "End",
    swapFrames: "Swap start & end frames",
    addRefsTitle: "Add references or frames",
    generateTitle: "Generate (Ctrl+Enter)",
    clearPrompt: "Clear prompt",

    // Auth Modal
    authTitle: "Account & Session",
    loginMethod: "Sign-in method",
    tabWindowLogin: "Standalone Login",
    tabCookieImport: "Import Cookies",
    lastVerified: "Last verified: {time}",
    notVerifiedYet: "Session not verified yet",
    windowLoginHint:
      "Recommended (Desktop): Launch a dedicated Chrome window with an isolated profile. Sign in to Google Flow, close the window, then click Verify Session.",
    cookieImportHint:
      "For headless Linux servers: Sign in to Flow in an incognito window. Export flow.google.com cookies to Box 1, then open accounts.google.com/robots.txt and export LSID / __Host-1PLSID cookies to Box 2. Close incognito directly (do not sign out).",
    flowCookieLabel: "flow.google.com Cookies (required, cleared after import)",
    flowCookiePlaceholder: "Paste exported JSON, Cookie header, or cookies.txt",
    accountsCookieLabel: "accounts.google.com Refresh Cookies (optional, for long-lived session)",
    accountsCookiePlaceholder:
      "Open accounts.google.com/robots.txt in the same incognito window and export cookies (LSID / __Host-1PLSID)",
    clearAuth: "Sign out & Clear",
    openFlowWeb: "Open Flow Web",
    checkSession: "Verify Session",
    importAndVerify: "Import & Verify",
    verifying: "Verifying…",
    launchLoginWindow: "Open Login Window",
    launching: "Launching…",

    // Settings Modal
    settingsTitle: "Settings",
    proxyLabel: "Proxy Server (optional, for Flow & reCAPTCHA)",
    flowUrlLabel: "Flow URL",
    outputDirLabel: "Default Save Directory",
    browse: "Browse…",
    defaultImageModelLabel: "Default Image Model",
    defaultVideoModelLabel: "Default Video Model",
    languageLabel: "Language / 界面语言",
    versionAndUpdates: "Version & Updates",
    checkUpdate: "Check Updates",
    checkingUpdate: "Checking…",
    newVersionFound: "New version available: ",
    applyUpdate: "Pull Update",
    applyingUpdate: "Updating…",
    upToDate: "Up to date",
    nonGitUpdateHint:
      "Non-Git install: Download the latest release on GitHub or install via git clone for one-click updates.",
    repoCheckHint: "Repo: {slug} · Click Check Updates to query GitHub manually",
    proxyRestartHint: "Browser restarts automatically on next task after proxy changes",
    saveSettings: "Save Settings",

    // Dir Browser Modal
    selectDownloadDir: "Select Download Folder",
    selectOutputDir: "Select Save Directory",
    parentDir: "Up",
    allDrives: "All Drives",
    thisPcDrives: "This PC (Select a drive)",
    readingDir: "Reading directory…",
    noSubfolders: "No subfolders in this directory",
    newFolderPlaceholder: "New subfolder name…",
    downloadDirHint: "Selected media files will be saved to this folder",
    outputDirHint: "Generated images & videos will be saved here by default",
    downloadToDir: "Download Here",
    selectThisDir: "Select Folder",

    // Create Project Modal
    createProjectTitle: "New Google Flow Project",
    projectTitleLabel: "Project name (optional, auto-named by Flow if empty)",
    projectTitlePlaceholder: "e.g. Brand Visuals, Storyboard…",
    createProjectHint: "Creates a real project in Google Flow and switches to it",
    createAndSwitch: "Create & Switch",

    // Confirm / Prompt / Lightbox / Refs / JobCard
    confirmAction: "Confirm Action",
    saveCopyLabel: "Save copy path (optional, leave empty to pick a folder)",
    saveCopyPlaceholder: "Target path or leave blank to choose folder",
    promptModalTitle: "Full Prompt",
    copyPrompt: "Copy Prompt",
    reuseParams: "Reuse Params",
    mediaDetailsPreview: "Media Details",
    switchMedia: "Switch media",
    prevItem: "Previous (←)",
    nextItem: "Next (→)",
    closeDetails: "Close details",
    loadingHdPreview: "Loading preview…",
    preparingImagePreview: "Preparing image preview…",
    loadingVideoPreview: "Loading video preview…",
    videoTooLargeHint: "Video exceeds inline preview limit. Click Open in side pane to play.",
    unsupportedPreview: "Preview not supported for this file format",
    executedPromptPrefix: "Executed prompt: ",
    thinkingPrefix: "Thinking: ",
    promptBtn: "Prompt",
    polishedBadge: "Polished",
    polishedTitle: "Includes polished or translated prompt",
    deletedThumb: "Deleted",
    fileRemovedTitle: "File removed",
    runningFallback: "Generating…",
    queuedFallback: "Queued…",
    refsTitleFrames: "Start & End Frames",
    refsTitleIngredients: "Ingredients",
    refsTitleImages: "Reference Images",
    refLabelStart: "Start Frame",
    refLabelIngredients: "Ingredients (multiple allowed)",
    refLabelImages: "Reference Images (upload or file path)",
    closePanel: "Close panel",
    framesLockHint: "Frames mode active: Image 1 is used as Start frame. Multiple ingredients are disabled.",
    uploading: "Uploading…",
    chooseLocalImage: "Upload Image",
    supportedImageFormats: "PNG / JPG / WEBP (≤ 10 MiB each)",
    addBtn: "Add",
    startFramePrefix: "Start: ",
    removeRefLabel: "Remove reference",
    endFrameLabel: "End Frame (optional)",
    chooseEndFrame: "Upload End Frame",
    clearBtn: "Clear",
    statusQueued: "Queued",
    statusRunning: "Running",
    statusSucceeded: "Done",
    statusFailed: "Failed",
    statusCancelled: "Cancelled",
  },
} as const;

export type I18nKey = keyof (typeof I18N_MESSAGES)["zh-CN"];

export function translate(
  lang: UiLanguage,
  key: I18nKey,
  vars?: Record<string, string | number>
): string {
  const dict = I18N_MESSAGES[lang] || I18N_MESSAGES["zh-CN"];
  let text: string = dict[key] ?? I18N_MESSAGES["zh-CN"][key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
    }
  }
  return text;
}

export interface I18nContextValue {
  lang: UiLanguage;
  t: (key: I18nKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = React.createContext<I18nContextValue>({
  lang: "zh-CN",
  t: (key, vars) => translate("zh-CN", key, vars),
});

export const I18nProvider: React.FC<{ lang: UiLanguage; children: React.ReactNode }> = ({
  lang,
  children,
}) => {
  const value = React.useMemo<I18nContextValue>(
    () => ({
      lang,
      t: (key, vars) => translate(lang, key, vars),
    }),
    [lang]
  );
  return React.createElement(I18nContext.Provider, { value }, children);
};

export function useI18n(): I18nContextValue {
  return React.useContext(I18nContext);
}
