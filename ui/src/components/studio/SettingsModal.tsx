import * as React from "react";
import { ArrowDownToLine, Check, ChevronDown, ExternalLink, RefreshCw, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { getModelsForMode } from "../../lib/studio-utils";
import type {
  DraftSettingsState,
  ModelsState,
  PluginInfo,
  PluginUpdateResult,
  ResolvedAlert,
} from "../../lib/studio-types";
import { Dialog } from "../ui/dialog";
import { InlineModalAlert } from "./ToastAlert";

export interface SettingsModalProps {
  open: boolean;
  draftSettings: DraftSettingsState;
  modelsState: ModelsState | null;
  pluginInfo?: PluginInfo | null;
  updateResult?: PluginUpdateResult | null;
  busySettings: boolean;
  busyUpdateCheck?: boolean;
  busyUpdateApply?: boolean;
  activeAlert: ResolvedAlert | null;
  onDismissAlert: (alert: ResolvedAlert) => void;
  onClose: () => void;
  onChangeField: (field: keyof DraftSettingsState, value: string) => void;
  onBrowseOutdir: () => void;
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
  draftSettings,
  modelsState,
  pluginInfo,
  updateResult,
  busySettings,
  busyUpdateCheck = false,
  busyUpdateApply = false,
  activeAlert,
  onDismissAlert,
  onClose,
  onChangeField,
  onBrowseOutdir,
  onSave,
  onCheckUpdate,
  onApplyUpdate,
  onOpenRepo,
}) => {
  const { t } = useI18n();
  const [openMenu, setOpenMenu] = React.useState<
    "language" | "browserMode" | "imageModel" | "videoModel" | "updateChannel" | null
  >(null);

  React.useEffect(() => {
    if (!open) setOpenMenu(null);
  }, [open]);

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

      <div className="modal-body">
        <InlineModalAlert
          slotId="settings-inline-alert-slot"
          alert={activeAlert}
          onDismiss={onDismissAlert}
        />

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
                onChangeField("language", val);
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
                onChangeField("browserMode", val);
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

          <div className="field">
            <label htmlFor="cfg-default-image-model">{t("defaultImageModelLabel")}</label>
            <SettingsDropdown
              id="cfg-default-image-model"
              value={draftSettings.defaultImageModel}
              options={imageModels.map((m) => ({ value: m.id, label: m.label }))}
              open={openMenu === "imageModel"}
              direction="up"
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

          <div className="field">
            <label htmlFor="cfg-default-video-model">{t("defaultVideoModelLabel")}</label>
            <SettingsDropdown
              id="cfg-default-video-model"
              value={draftSettings.defaultVideoModel}
              options={videoModels.map((m) => ({ value: m.id, label: m.label }))}
              open={openMenu === "videoModel"}
              direction="up"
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

        <div className="settings-update-card" id="settings-update-section">
          <div className="settings-update-head">
            <div className="settings-update-meta">
              <span className="settings-update-title">{t("versionAndUpdates")}</span>
              <span className="settings-version-pill tabular-nums" id="plugin-version-badge">
                v{currentVersion}
                {pluginInfo?.gitBranch ? ` · ${pluginInfo.gitBranch}` : ""}
                {pluginInfo?.localCommitShort ? ` · ${pluginInfo.localCommitShort}` : ""}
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
                  onChangeField("updateChannel", val);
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
                  {t("upToDate")}（v{updateResult.currentVersion}
                  {updateResult.remoteCommitShort ? ` · ${updateResult.remoteCommitShort}` : ""}）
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

      <div className="modal-footer">
        <span className="muted-text">{t("proxyRestartHint")}</span>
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
