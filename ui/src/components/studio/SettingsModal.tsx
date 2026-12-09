import * as React from "react";
import { ArrowDownToLine, ExternalLink, RefreshCw, X } from "lucide-react";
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
            <select
              id="cfg-language"
              value={draftSettings.language || "zh-CN"}
              onChange={(e) => onChangeField("language", e.target.value)}
            >
              <option value="zh-CN">简体中文</option>
              <option value="en">English</option>
            </select>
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
            <label htmlFor="cfg-default-image-model">{t("defaultImageModelLabel")}</label>
            <select
              id="cfg-default-image-model"
              value={draftSettings.defaultImageModel}
              onChange={(e) => onChangeField("defaultImageModel", e.target.value)}
            >
              {imageModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="cfg-default-video-model">{t("defaultVideoModelLabel")}</label>
            <select
              id="cfg-default-video-model"
              value={draftSettings.defaultVideoModel}
              onChange={(e) => onChangeField("defaultVideoModel", e.target.value)}
            >
              {videoModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="settings-update-card" id="settings-update-section">
          <div className="settings-update-head">
            <div className="settings-update-meta">
              <span className="settings-update-title">{t("versionAndUpdates")}</span>
              <span className="settings-version-pill tabular-nums" id="plugin-version-badge">
                v{currentVersion}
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
