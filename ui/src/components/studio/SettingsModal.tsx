import * as React from "react";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  Check,
  ChevronDown,
  Cpu,
  ExternalLink,
  Info,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { getModelsForMode } from "../../lib/studio-utils";
import type {
  BrowserRunMode,
  DraftSettingsState,
  ModelsState,
  PluginInfo,
  PluginUpdateResult,
  RemoteHealthSnapshot,
  RemoteLedgerState,
  ResolvedAlert,
  UiLanguage,
  UpdateChannel,
} from "../../lib/studio-types";
import { Dialog } from "../ui/dialog";
import { InlineModalAlert } from "./ToastAlert";

export type SettingsTabId = "general" | "models" | "budget" | "remote" | "about";

export interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTabId;
  hasAvailableUpdate?: boolean;
  draftSettings: DraftSettingsState;
  modelsState: ModelsState | null;
  pluginInfo?: PluginInfo | null;
  updateResult?: PluginUpdateResult | null;
  remoteLedger?: RemoteLedgerState | null;
  remoteHealth?: RemoteHealthSnapshot | null;
  remoteTestMeta?: { gpuAllowed?: boolean; cuGuardOk?: boolean; warnings?: string[] } | null;
  busySettings: boolean;
  busyUpdateCheck?: boolean;
  busyUpdateApply?: boolean;
  busyRemoteCheck?: boolean;
  busyRemoteShutdown?: boolean;
  activeAlert: ResolvedAlert | null;
  onDismissAlert: (alert: ResolvedAlert) => void;
  onClose: () => void;
  onChangeField: <K extends keyof DraftSettingsState>(field: K, value: DraftSettingsState[K]) => void;
  onChangeRemoteToken?: (value: string) => void;
  onClearRemoteToken?: () => void;
  onTestRemoteWorker?: () => void;
  onShutdownRemoteWorker?: () => void;
  onBrowseOutdir: () => void;
  onBrowseChromePath?: () => void;
  onSave: () => void;
  onCheckUpdate?: () => void;
  onApplyUpdate?: () => void;
  onOpenRepo?: (url: string) => void;
}

interface SettingsDropdownOption {
  value: string;
  label: string;
}

interface SettingsDropdownProps {
  id: string;
  value: string;
  options: SettingsDropdownOption[];
  open: boolean;
  direction?: "down" | "up";
  ariaLabel: string;
  onToggle: () => void;
  onSelect: (value: string) => void;
}

const SettingsDropdown: React.FC<SettingsDropdownProps> = ({
  id,
  value,
  options,
  open,
  direction = "down",
  ariaLabel,
  onToggle,
  onSelect,
}) => {
  const activeOption = options.find((opt) => opt.value === value) || options[0];
  return (
    <div className="settings-select-wrap">
      <button
        id={id}
        className="settings-select-trigger"
        type="button"
        data-value={value}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={onToggle}
      >
        <span className="settings-select-trigger-text">
          {activeOption?.label || value}
        </span>
        <ChevronDown
          size={14}
          strokeWidth={1.75}
          className={cn("settings-select-chevron", open && "is-open")}
          aria-hidden="true"
        />
      </button>

      {open ? (
        <div
          id={`${id}-menu`}
          className={cn(
            "settings-select-menu",
            direction === "up" ? "open-up" : "open-down"
          )}
          role="listbox"
          aria-label={ariaLabel}
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <button
                key={opt.value}
                className={cn("settings-select-option", isSelected && "active")}
                data-select-option={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => onSelect(opt.value)}
              >
                <span className="settings-select-option-label">{opt.label}</span>
                {isSelected ? (
                  <Check size={14} strokeWidth={2.2} aria-hidden="true" />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab = "general",
  hasAvailableUpdate = false,
  draftSettings,
  modelsState,
  pluginInfo,
  updateResult,
  remoteLedger,
  remoteHealth,
  remoteTestMeta,
  busySettings,
  busyUpdateCheck = false,
  busyUpdateApply = false,
  busyRemoteCheck = false,
  busyRemoteShutdown = false,
  activeAlert,
  onDismissAlert,
  onClose,
  onChangeField,
  onChangeRemoteToken,
  onClearRemoteToken,
  onTestRemoteWorker,
  onShutdownRemoteWorker,
  onBrowseOutdir,
  onBrowseChromePath,
  onSave,
  onCheckUpdate,
  onApplyUpdate,
  onOpenRepo,
}) => {
  const { t, lang } = useI18n();
  const [activeTab, setActiveTab] = React.useState<SettingsTabId>(initialTab);
  const [remoteManualOpen, setRemoteManualOpen] = React.useState(false);
  const [openMenu, setOpenMenu] = React.useState<
    "language" | "browserMode" | "imageModel" | "videoModel" | "updateChannel" | null
  >(null);

  React.useEffect(() => {
    if (open) {
      setActiveTab(initialTab || "general");
    } else {
      setOpenMenu(null);
      setActiveTab("general");
      setRemoteManualOpen(false);
    }
  }, [open, initialTab]);

  const settingsTabs = React.useMemo(
    () =>
      [
        {
          id: "general",
          label: t("settingsTabGeneral"),
          icon: <SlidersHorizontal size={13} strokeWidth={1.85} aria-hidden="true" />,
        },
        {
          id: "models",
          label: t("settingsTabModels"),
          icon: <Sparkles size={13} strokeWidth={1.85} aria-hidden="true" />,
        },
        {
          id: "budget",
          label: t("settingsTabBudget"),
          icon: <ShieldCheck size={13} strokeWidth={1.85} aria-hidden="true" />,
        },
        {
          id: "remote",
          label: t("settingsTabRemote"),
          icon: <Cpu size={13} strokeWidth={1.85} aria-hidden="true" />,
        },
        {
          id: "about",
          label: t("settingsTabAbout"),
          icon: <Info size={13} strokeWidth={1.85} aria-hidden="true" />,
        },
      ] as const,
    [t]
  );

  React.useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest(".settings-select-wrap")) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [openMenu]);

  const imageModels = React.useMemo(
    () => getModelsForMode(modelsState, "image"),
    [modelsState]
  );
  const videoModels = React.useMemo(
    () => getModelsForMode(modelsState, "video"),
    [modelsState]
  );
  const currentVersion = pluginInfo?.version || updateResult?.currentVersion || "1.0.0";
  const repoUrl =
    updateResult?.releaseUrl ||
    pluginInfo?.repository ||
    "https://github.com/LanceHE6/agy-google-flow";
  const repoSlug = pluginInfo?.repoSlug || "LanceHE6/agy-google-flow";
  const isGitRepo = Boolean(pluginInfo?.isGitRepo ?? updateResult?.isGitRepo);
  const effectiveRemoteHealth = remoteHealth || remoteLedger?.lastHealth || null;
  const cuUsed = Number(remoteLedger?.estimatedCuUsed ?? 0);
  const cuCap = Math.max(1, Number(draftSettings.remoteWorkerMonthlyCuCap || 160));
  const cuPct = Math.max(0, Math.min(100, Math.round((cuUsed / cuCap) * 100)));
  const totalRuntimeMin = Math.round(Number(remoteLedger?.totalRuntimeSec ?? 0) / 60);
  const tokenIsStored =
    Boolean(draftSettings.remoteWorkerTokenSet) && !draftSettings.remoteWorkerTokenCleared;
  const tokenPlaceholder = tokenIsStored
    ? t("remoteWorkerTokenSavedPlaceholder", {
        mask: draftSettings.remoteWorkerTokenMask || "••••",
      })
    : t("remoteWorkerTokenPlaceholder");

  const PRESET_GPU_OPTIONS = React.useMemo(
    () => [
      { id: "G4", hint: "RTX PRO 6000 (~10 CU/h)" },
      { id: "A100", hint: "40/80GB (~12 CU/h)" },
      { id: "L4", hint: "24GB (~5 CU/h)" },
      { id: "T4", hint: "16GB (~2 CU/h)" },
    ],
    []
  );

  const parsedAllowedGpus = React.useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const part of String(draftSettings.remoteWorkerAllowedGpus || "").split(/[,，]/)) {
      const clean = part.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
    return out;
  }, [draftSettings.remoteWorkerAllowedGpus]);

  const gpuMatchesTier = React.useCallback((rawName: string, tierId: string) => {
    const upper = String(rawName || "").trim().toUpperCase().replace(/\s+/g, " ");
    if (!upper) return false;
    if (tierId === "G4") return /(?:^|[^A-Z0-9])(?:G4|RTX\s+PRO\s+6000)(?:$|[^A-Z0-9])/.test(upper);
    if (tierId === "A100") return /(?:^|[^A-Z0-9])A100(?:$|[^A-Z0-9])/.test(upper);
    if (tierId === "L4") return /(?:^|[^A-Z0-9])L4(?:$|[^A-Z0-9])/.test(upper);
    if (tierId === "T4") return /(?:^|[^A-Z0-9])T4(?:$|[^A-Z0-9])/.test(upper);
    return upper === tierId.toUpperCase();
  }, []);

  const setAllowedGpuList = React.useCallback(
    (nextList: string[]) => {
      onChangeField("remoteWorkerAllowedGpus", nextList.join(", "));
    },
    [onChangeField]
  );

  const moveAllowedGpu = React.useCallback(
    (idx: number, delta: -1 | 1) => {
      const target = idx + delta;
      if (target < 0 || target >= parsedAllowedGpus.length) return;
      const copy = [...parsedAllowedGpus];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved);
      setAllowedGpuList(copy);
    },
    [parsedAllowedGpus, setAllowedGpuList]
  );

  const removeAllowedGpu = React.useCallback(
    (idx: number) => {
      setAllowedGpuList(parsedAllowedGpus.filter((_, i) => i !== idx));
    },
    [parsedAllowedGpus, setAllowedGpuList]
  );

  const addPresetGpu = React.useCallback(
    (gpuId: string) => {
      const key = gpuId.toLowerCase();
      if (parsedAllowedGpus.some((g) => g.toLowerCase() === key)) return;
      setAllowedGpuList([...parsedAllowedGpus, gpuId]);
    },
    [parsedAllowedGpus, setAllowedGpuList]
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      backdropId="settings-modal-backdrop"
      modalId="settings-drawer"
      zIndex={80}
      ariaLabel={t("settingsTitle")}
    >
      <div className="modal-header">
        <h2 className="modal-title">{t("settingsTitle")}</h2>
        <button
          className="modal-close-btn"
          id="btn-close-settings-drawer"
          type="button"
          title={t("close")}
          aria-label={t("close")}
          onClick={onClose}
        >
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-body settings-modal-body-tabbed">
        <InlineModalAlert
          slotId="settings-inline-alert-slot"
          alert={activeAlert}
          onDismiss={onDismissAlert}
        />

        <div className="settings-tab-shell">
          <nav
            className="settings-tab-nav"
            role="tablist"
            aria-label={t("settingsTitle")}
          >
            {settingsTabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`settings-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-controls={`settings-panel-${tab.id}`}
                  className={cn("settings-tab-btn", isActive && "active")}
                  onClick={() => {
                    setOpenMenu(null);
                    setActiveTab(tab.id);
                  }}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.id === "about" && hasAvailableUpdate ? (
                    <span
                      className="settings-update-dot"
                      id="settings-tab-about-update-dot"
                      aria-hidden="true"
                    />
                  ) : null}
                </button>
              );
            })}
          </nav>

          <div className="settings-tab-content">
            {/* Tab 1: General */}
            <div
              id="settings-panel-general"
              role="tabpanel"
              aria-labelledby="settings-tab-general"
              className={cn("settings-tab-pane", activeTab !== "general" && "is-hidden")}
            >
              <div className="param-grid">
                <div className="field param-span-2">
                  <label htmlFor="cfg-language">{t("languageLabel")}</label>
                  <SettingsDropdown
                    id="cfg-language"
                    value={draftSettings.language || "zh-CN"}
                    options={[
                      { value: "zh-CN", label: "简体中文" },
                      { value: "en", label: "English" },
                    ]}
                    open={openMenu === "language"}
                    direction="down"
                    ariaLabel={t("languageLabel")}
                    onToggle={() =>
                      setOpenMenu((prev) => (prev === "language" ? null : "language"))
                    }
                    onSelect={(val) => {
                      onChangeField("language", val as UiLanguage);
                      setOpenMenu(null);
                    }}
                  />
                </div>

                <div className="field param-span-2">
                  <label htmlFor="cfg-outdir">{t("outputDirLabel")}</label>
                  <div className="ref-input-row">
                    <input
                      id="cfg-outdir"
                      type="text"
                      value={draftSettings.outputDir}
                      onChange={(e) => onChangeField("outputDir", e.target.value)}
                    />
                    <button
                      className="btn btn-sm btn-tinted"
                      id="btn-browse-outdir"
                      type="button"
                      onClick={onBrowseOutdir}
                    >
                      {t("browse")}
                    </button>
                  </div>
                </div>

                <div className="field param-span-2">
                  <label htmlFor="cfg-proxy">{t("proxyLabel")}</label>
                  <input
                    id="cfg-proxy"
                    type="text"
                    placeholder="http://127.0.0.1:7890"
                    value={draftSettings.proxyServer}
                    onChange={(e) => onChangeField("proxyServer", e.target.value)}
                  />
                </div>

                <div className="field param-span-2">
                  <label htmlFor="cfg-url">{t("flowUrlLabel")}</label>
                  <input
                    id="cfg-url"
                    type="text"
                    placeholder="https://flow.google.com"
                    value={draftSettings.flowUrl}
                    onChange={(e) => onChangeField("flowUrl", e.target.value)}
                  />
                </div>

                <div className="field param-span-2">
                  <label htmlFor="cfg-chrome-path">{t("chromeExecutablePathLabel")}</label>
                  <div className="ref-input-row">
                    <input
                      id="cfg-chrome-path"
                      type="text"
                      placeholder={t("chromeExecutablePathPlaceholder")}
                      value={draftSettings.chromeExecutablePath}
                      onChange={(e) => onChangeField("chromeExecutablePath", e.target.value)}
                    />
                    <button
                      className="btn btn-sm btn-tinted"
                      id="btn-browse-chrome-path"
                      type="button"
                      onClick={onBrowseChromePath}
                    >
                      {t("browse")}
                    </button>
                  </div>
                </div>

                <div className="field param-span-2">
                  <label className="wf-checkbox-row" htmlFor="cfg-compress-large-refs">
                    <input
                      id="cfg-compress-large-refs"
                      type="checkbox"
                      checked={draftSettings.compressLargeReferenceImages !== false}
                      onChange={(e) => onChangeField("compressLargeReferenceImages", e.target.checked)}
                    />
                    <span>{t("compressLargeRefsLabel")}</span>
                  </label>
                </div>

                <div className="field">
                  <label htmlFor="cfg-browser-mode">{t("browserModeLabel")}</label>
                  <SettingsDropdown
                    id="cfg-browser-mode"
                    value={draftSettings.browserMode || "headless"}
                    options={[
                      { value: "headless", label: t("browserModeHeadless") },
                      { value: "headed", label: t("browserModeHeaded") },
                    ]}
                    open={openMenu === "browserMode"}
                    direction="up"
                    ariaLabel={t("browserModeLabel")}
                    onToggle={() =>
                      setOpenMenu((prev) => (prev === "browserMode" ? null : "browserMode"))
                    }
                    onSelect={(val) => {
                      onChangeField("browserMode", val as BrowserRunMode);
                      setOpenMenu(null);
                    }}
                  />
                </div>

                <div className="field">
                  <label htmlFor="cfg-job-cooldown">{t("jobCooldownSecLabel")}</label>
                  <input
                    id="cfg-job-cooldown"
                    type="number"
                    min={0}
                    max={60}
                    step={1}
                    title={t("jobCooldownSecHint")}
                    value={draftSettings.jobCooldownSec}
                    onChange={(e) => onChangeField("jobCooldownSec", e.target.value)}
                  />
                </div>
              </div>
            </div>

            {/* Tab 2: Models */}
            <div
              id="settings-panel-models"
              role="tabpanel"
              aria-labelledby="settings-tab-models"
              className={cn("settings-tab-pane", activeTab !== "models" && "is-hidden")}
            >
              <div className="param-grid">
                <div className="field param-span-2">
                  <label htmlFor="cfg-default-image-model">{t("defaultImageModelLabel")}</label>
                  <SettingsDropdown
                    id="cfg-default-image-model"
                    value={draftSettings.defaultImageModel}
                    options={imageModels.map((m) => ({ value: m.id, label: m.label }))}
                    open={openMenu === "imageModel"}
                    direction="down"
                    ariaLabel={t("defaultImageModelLabel")}
                    onToggle={() =>
                      setOpenMenu((prev) => (prev === "imageModel" ? null : "imageModel"))
                    }
                    onSelect={(val) => {
                      onChangeField("defaultImageModel", val);
                      setOpenMenu(null);
                    }}
                  />
                </div>

                <div className="field param-span-2">
                  <label htmlFor="cfg-default-video-model">{t("defaultVideoModelLabel")}</label>
                  <SettingsDropdown
                    id="cfg-default-video-model"
                    value={draftSettings.defaultVideoModel}
                    options={videoModels.map((m) => ({ value: m.id, label: m.label }))}
                    open={openMenu === "videoModel"}
                    direction="down"
                    ariaLabel={t("defaultVideoModelLabel")}
                    onToggle={() =>
                      setOpenMenu((prev) => (prev === "videoModel" ? null : "videoModel"))
                    }
                    onSelect={(val) => {
                      onChangeField("defaultVideoModel", val);
                      setOpenMenu(null);
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Tab 3: Flow Budget Guards */}
            <div
              id="settings-panel-budget"
              role="tabpanel"
              aria-labelledby="settings-tab-budget"
              className={cn("settings-tab-pane", activeTab !== "budget" && "is-hidden")}
            >
              <div className="settings-section-card" id="settings-flow-budget-section">
                <div className="param-grid">
                  <div className="field">
                    <label htmlFor="cfg-max-credits-per-run">{t("maxCreditsPerRunLabel")}</label>
                    <input
                      id="cfg-max-credits-per-run"
                      type="number"
                      min={0}
                      step={10}
                      title={t("maxCreditsPerRunHint")}
                      placeholder={t("unlimitedPlaceholder")}
                      value={draftSettings.maxCreditsPerRun}
                      onChange={(e) => onChangeField("maxCreditsPerRun", e.target.value)}
                    />
                  </div>

                  <div className="field">
                    <label htmlFor="cfg-min-credits-reserve">{t("minCreditsReserveLabel")}</label>
                    <input
                      id="cfg-min-credits-reserve"
                      type="number"
                      min={0}
                      step={10}
                      title={t("minCreditsReserveHint")}
                      placeholder="50"
                      value={draftSettings.minCreditsReserve}
                      onChange={(e) => onChangeField("minCreditsReserve", e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Tab 4: Remote GPU Worker */}
            <div
              id="settings-panel-remote"
              role="tabpanel"
              aria-labelledby="settings-tab-remote"
              className={cn("settings-tab-pane", activeTab !== "remote" && "is-hidden")}
            >
              <div className="settings-update-card" id="settings-remote-worker-section">
          <div className="settings-update-head">
            <div className="settings-update-meta">
              {effectiveRemoteHealth?.ok ? (
                <span className="badge badge-ok">{t("remoteWorkerOnline")}</span>
              ) : (
                <span className="badge badge-muted">{t("remoteWorkerOffline")}</span>
              )}
            </div>
            <div className="settings-update-actions">
              {onTestRemoteWorker ? (
                <button
                  className="btn btn-xs btn-tinted"
                  id="btn-test-remote-worker"
                  type="button"
                  disabled={busyRemoteCheck || busyRemoteShutdown || !draftSettings.remoteWorkerUrl.trim()}
                  onClick={onTestRemoteWorker}
                >
                  <RefreshCw
                    size={12}
                    strokeWidth={1.75}
                    className={busyRemoteCheck ? "is-spinning" : undefined}
                    aria-hidden="true"
                  />
                  <span>
                    {busyRemoteCheck ? t("remoteWorkerTesting") : t("remoteWorkerTestBtn")}
                  </span>
                </button>
              ) : null}
              {onShutdownRemoteWorker ? (
                <button
                  className="btn btn-xs btn-danger"
                  id="btn-shutdown-remote-worker"
                  type="button"
                  disabled={busyRemoteShutdown || busyRemoteCheck || !draftSettings.remoteWorkerUrl.trim()}
                  onClick={onShutdownRemoteWorker}
                >
                  <Power size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>
                    {busyRemoteShutdown
                      ? t("remoteWorkerShuttingDown")
                      : t("remoteWorkerShutdownBtn")}
                  </span>
                </button>
              ) : null}
            </div>
          </div>

          <div className="muted-text" style={{ marginTop: 4, marginBottom: 8 }}>
            {t("remoteWorkerAutoColabHint")}
          </div>

          <div className="param-grid" style={{ marginTop: 4 }}>
            <div className="field param-span-2">
              <label htmlFor="cfg-remote-allowed-gpus">{t("remoteWorkerAllowedGpusLabel")}</label>
              <div className="settings-gpu-priority-box" id="settings-gpu-priority-list">
                {parsedAllowedGpus.length > 0 ? (
                  <ul className="settings-gpu-priority-list">
                    {parsedAllowedGpus.map((gpu, idx) => {
                      const presetMeta = PRESET_GPU_OPTIONS.find((p) =>
                        gpuMatchesTier(gpu, p.id)
                      );
                      return (
                        <li
                          key={`${gpu}-${idx}`}
                          className="settings-gpu-priority-item"
                          data-gpu-item={gpu}
                        >
                          <span className="settings-gpu-rank tabular-nums">#{idx + 1}</span>
                          <span className="settings-gpu-name">{gpu}</span>
                          {presetMeta ? (
                            <span className="settings-gpu-meta">{presetMeta.hint}</span>
                          ) : null}
                          <div className="settings-gpu-actions">
                            <button
                              type="button"
                              className="settings-gpu-icon-btn"
                              title={t("remoteWorkerGpuMoveUp")}
                              aria-label={`${t("remoteWorkerGpuMoveUp")} ${gpu}`}
                              disabled={idx === 0}
                              onClick={() => moveAllowedGpu(idx, -1)}
                            >
                              <ArrowUp size={12} strokeWidth={2} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="settings-gpu-icon-btn"
                              title={t("remoteWorkerGpuMoveDown")}
                              aria-label={`${t("remoteWorkerGpuMoveDown")} ${gpu}`}
                              disabled={idx === parsedAllowedGpus.length - 1}
                              onClick={() => moveAllowedGpu(idx, 1)}
                            >
                              <ArrowDown size={12} strokeWidth={2} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="settings-gpu-icon-btn is-danger"
                              title={t("remoteWorkerGpuRemove")}
                              aria-label={`${t("remoteWorkerGpuRemove")} ${gpu}`}
                              onClick={() => removeAllowedGpu(idx)}
                            >
                              <X size={12} strokeWidth={2} aria-hidden="true" />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="settings-gpu-empty">{t("remoteWorkerGpuPriorityEmpty")}</div>
                )}

                <div className="settings-gpu-presets-row">
                  <span className="settings-gpu-presets-label">
                    {t("remoteWorkerGpuAddPresetLabel")}
                  </span>
                  {PRESET_GPU_OPTIONS.map((opt) => {
                    const alreadyAdded = parsedAllowedGpus.some((g) =>
                      gpuMatchesTier(g, opt.id)
                    );
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className="settings-gpu-add-chip"
                        data-add-gpu={opt.id}
                        disabled={alreadyAdded}
                        title={opt.hint}
                        onClick={() => addPresetGpu(opt.id)}
                      >
                        <Plus size={10} strokeWidth={2.2} aria-hidden="true" />
                        <span>{opt.id}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <input
                id="cfg-remote-allowed-gpus"
                type="text"
                style={{ marginTop: 6 }}
                placeholder={t("remoteWorkerAllowedGpusPlaceholder")}
                value={draftSettings.remoteWorkerAllowedGpus}
                onChange={(e) => onChangeField("remoteWorkerAllowedGpus", e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="cfg-remote-cu-cap">{t("remoteWorkerCuCapLabel")}</label>
              <input
                id="cfg-remote-cu-cap"
                type="number"
                min={1}
                max={2000}
                step={10}
                value={draftSettings.remoteWorkerMonthlyCuCap}
                onChange={(e) => onChangeField("remoteWorkerMonthlyCuCap", e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="cfg-remote-idle-timeout">{t("remoteWorkerIdleTimeoutLabel")}</label>
              <input
                id="cfg-remote-idle-timeout"
                type="number"
                min={1}
                max={120}
                step={1}
                value={draftSettings.remoteWorkerIdleTimeoutMin}
                onChange={(e) => onChangeField("remoteWorkerIdleTimeoutMin", e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="cfg-remote-max-session">{t("remoteWorkerMaxSessionLabel")}</label>
              <input
                id="cfg-remote-max-session"
                type="number"
                min={5}
                max={240}
                step={5}
                value={draftSettings.remoteWorkerMaxSessionMin}
                onChange={(e) => onChangeField("remoteWorkerMaxSessionMin", e.target.value)}
              />
            </div>

            <div className="field param-span-2">
              <label className="wf-checkbox-row" htmlFor="cfg-remote-release-after-run">
                <input
                  id="cfg-remote-release-after-run"
                  type="checkbox"
                  checked={Boolean(draftSettings.remoteWorkerReleaseAfterRun)}
                  onChange={(e) =>
                    onChangeField("remoteWorkerReleaseAfterRun", e.target.checked)
                  }
                />
                <span>{t("remoteWorkerReleaseAfterRunLabel")}</span>
              </label>
            </div>
          </div>

          <div className="settings-remote-health" id="settings-remote-health-summary">
            <div className="settings-remote-health-row">
              <span className="tabular-nums">
                {t("remoteWorkerCuUsage", {
                  used: cuUsed.toFixed(2),
                  cap: cuCap,
                  min: totalRuntimeMin,
                })}
              </span>
              <span className="tabular-nums">{cuPct}%</span>
            </div>
            <div className="settings-cu-track" aria-hidden="true">
              <div
                className={cn(
                  "settings-cu-fill",
                  cuPct >= 100 ? "is-err" : cuPct >= 80 ? "is-warn" : ""
                )}
                style={{ width: `${cuPct}%` }}
              />
            </div>
            {effectiveRemoteHealth?.ok ? (
              <div className="muted-text tabular-nums">
                {t("remoteWorkerGpuInfo", {
                  gpu: effectiveRemoteHealth.gpuName || "GPU",
                  free: Number(effectiveRemoteHealth.vramFreeGb ?? 0).toFixed(1),
                  total: Number(effectiveRemoteHealth.vramTotalGb ?? 0).toFixed(1),
                  idle: Math.max(
                    0,
                    Math.round((Number(effectiveRemoteHealth.idleRemainingSec ?? 0)) / 60)
                  ),
                })}
              </div>
            ) : null}
            {typeof effectiveRemoteHealth?.vramTotalGb === "number" &&
            effectiveRemoteHealth.vramTotalGb < 20 ? (
              <div className="wf-node-warn-banner">{t("remoteWorkerVramWarn")}</div>
            ) : null}
            {remoteTestMeta?.warnings?.length ? (
              <div className="wf-node-warn-banner">{remoteTestMeta.warnings.join(" ")}</div>
            ) : null}
          </div>

          <div className="settings-remote-manual-wrap">
            <button
              type="button"
              id="btn-toggle-remote-manual"
              className="settings-remote-manual-toggle"
              aria-expanded={remoteManualOpen}
              onClick={() => setRemoteManualOpen((v) => !v)}
            >
              <span>{t("remoteWorkerManualToggle")}</span>
              <ChevronDown
                size={13}
                strokeWidth={1.85}
                className={cn("settings-select-chevron", remoteManualOpen && "is-open")}
                aria-hidden="true"
              />
            </button>

            {remoteManualOpen ? (
              <div className="param-grid" style={{ marginTop: 8 }}>
                <div className="field param-span-2">
                  <label htmlFor="cfg-remote-worker-url">{t("remoteWorkerUrlLabel")}</label>
                  <input
                    id="cfg-remote-worker-url"
                    type="text"
                    placeholder={t("remoteWorkerUrlPlaceholder")}
                    value={draftSettings.remoteWorkerUrl}
                    onChange={(e) => onChangeField("remoteWorkerUrl", e.target.value)}
                  />
                </div>

                <div className="field param-span-2">
                  <label htmlFor="cfg-remote-worker-token">{t("remoteWorkerTokenLabel")}</label>
                  <div className="ref-input-row">
                    <input
                      id="cfg-remote-worker-token"
                      type="password"
                      autoComplete="new-password"
                      placeholder={tokenPlaceholder}
                      value={draftSettings.remoteWorkerToken}
                      onChange={(e) => {
                        if (onChangeRemoteToken) {
                          onChangeRemoteToken(e.target.value);
                        } else {
                          onChangeField("remoteWorkerToken", e.target.value);
                          onChangeField("remoteWorkerTokenDirty", true);
                        }
                      }}
                    />
                    {tokenIsStored && onClearRemoteToken ? (
                      <button
                        className="btn btn-xs btn-danger"
                        id="btn-clear-remote-token"
                        type="button"
                        onClick={onClearRemoteToken}
                      >
                        <Trash2 size={11} strokeWidth={1.85} aria-hidden="true" />
                        <span>{t("remoteWorkerClearToken")}</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
          </div>
            </div>

            {/* Tab 5: About & Updates */}
            <div
              id="settings-panel-about"
              role="tabpanel"
              aria-labelledby="settings-tab-about"
              className={cn("settings-tab-pane", activeTab !== "about" && "is-hidden")}
            >
              <div className="settings-update-card" id="settings-update-section">
          <div className="settings-update-head">
            <div className="settings-update-meta">
              <span className="settings-version-pill tabular-nums" id="plugin-version-badge">
                v{currentVersion}
                {pluginInfo?.gitBranch || pluginInfo?.localCommitShort
                  ? ` (${[pluginInfo?.gitBranch, pluginInfo?.localCommitShort]
                      .filter(Boolean)
                      .join(" / ")})`
                  : ""}
              </span>
            </div>
            <div className="settings-update-actions">
              {onOpenRepo ? (
                <button
                  className="btn btn-xs"
                  id="btn-open-github-repo"
                  type="button"
                  title={repoSlug}
                  onClick={() => onOpenRepo(repoUrl)}
                >
                  <ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>GitHub</span>
                </button>
              ) : null}
              {onCheckUpdate ? (
                <button
                  className="btn btn-xs btn-tinted"
                  id="btn-check-update"
                  type="button"
                  disabled={busyUpdateCheck || busyUpdateApply}
                  onClick={onCheckUpdate}
                >
                  <RefreshCw
                    size={12}
                    strokeWidth={1.75}
                    className={busyUpdateCheck ? "is-spinning" : undefined}
                    aria-hidden="true"
                  />
                  <span>{busyUpdateCheck ? t("checkingUpdate") : t("checkUpdate")}</span>
                </button>
              ) : null}
            </div>
          </div>

          <div className="param-grid" style={{ marginTop: 8, marginBottom: 8 }}>
            <div className={draftSettings.updateChannel === "preview" ? "field" : "field param-span-2"}>
              <label htmlFor="cfg-update-channel">{t("updateChannelLabel")}</label>
              <SettingsDropdown
                id="cfg-update-channel"
                value={draftSettings.updateChannel || "stable"}
                options={[
                  { value: "stable", label: t("updateChannelStable") },
                  { value: "preview", label: t("updateChannelPreview") },
                ]}
                open={openMenu === "updateChannel"}
                direction="up"
                ariaLabel={t("updateChannelLabel")}
                onToggle={() =>
                  setOpenMenu((prev) => (prev === "updateChannel" ? null : "updateChannel"))
                }
                onSelect={(val) => {
                  onChangeField("updateChannel", val as UpdateChannel);
                  setOpenMenu(null);
                }}
              />
            </div>

            {draftSettings.updateChannel === "preview" ? (
              <div className="field">
                <label htmlFor="cfg-preview-branch">{t("previewBranchLabel")}</label>
                <input
                  id="cfg-preview-branch"
                  type="text"
                  placeholder={t("previewBranchPlaceholder")}
                  value={draftSettings.previewBranch}
                  onChange={(e) => onChangeField("previewBranch", e.target.value)}
                />
              </div>
            ) : null}

            <div className="field param-span-2">
              <label className="wf-checkbox-row" htmlFor="cfg-auto-check-updates">
                <input
                  id="cfg-auto-check-updates"
                  type="checkbox"
                  checked={draftSettings.autoCheckUpdates !== false}
                  onChange={(e) => onChangeField("autoCheckUpdates", e.target.checked)}
                />
                <span>{t("autoCheckUpdatesLabel")}</span>
              </label>
            </div>
          </div>

          {updateResult ? (
            <div className="settings-update-body" id="settings-update-status">
              {updateResult.appliedMessage ? (
                <div className="settings-update-note">{updateResult.appliedMessage}</div>
              ) : updateResult.hasUpdate ? (
                <>
                  <div className="settings-update-note">
                    {t("newVersionFound")}
                    <strong>
                      v{updateResult.latestVersion}
                      {updateResult.targetBranch ? ` [${updateResult.targetBranch}]` : ""}
                      {updateResult.remoteCommitShort
                        ? ` (${updateResult.remoteCommitShort})`
                        : ""}
                    </strong>
                  </div>
                  {updateResult.releaseNotes ? (
                    <div className="settings-update-changelog">
                      {updateResult.releaseNotes}
                    </div>
                  ) : null}
                  <div className="settings-update-footer-row">
                    {isGitRepo && onApplyUpdate ? (
                      <button
                        className="btn btn-primary btn-xs"
                        id="btn-apply-update"
                        type="button"
                        disabled={busyUpdateApply || busyUpdateCheck}
                        onClick={onApplyUpdate}
                      >
                        <ArrowDownToLine size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>
                          {busyUpdateApply ? t("applyingUpdate") : t("applyUpdate")}
                        </span>
                      </button>
                    ) : (
                      <span className="muted-text">{t("nonGitUpdateHint")}</span>
                    )}
                  </div>
                </>
              ) : (
                <div className="muted-text">
                  {t("upToDate")}
                  {lang === "en" ? " (" : "（"}v{updateResult.currentVersion}
                  {updateResult.remoteCommitShort ? ` / ${updateResult.remoteCommitShort}` : ""}
                  {lang === "en" ? ")" : "）"}
                </div>
              )}
            </div>
          ) : (
            <div className="muted-text">
              {t("repoCheckHint", { slug: repoSlug })}
            </div>
          )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="modal-footer modal-footer-end">
        <button
          className="btn btn-primary btn-sm"
          id="btn-save-settings"
          type="button"
          disabled={busySettings}
          onClick={onSave}
        >
          {busySettings ? t("saving") : t("saveSettings")}
        </button>
      </div>
    </Dialog>
  );
};
