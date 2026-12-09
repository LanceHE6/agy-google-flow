import * as React from "react";
import { ArrowDownToLine, ExternalLink, RefreshCw, X } from "lucide-react";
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
      ariaLabel="偏好设置"
    >
      <div className="modal-header">
        <h2 className="modal-title">偏好设置</h2>
        <button
          className="modal-close-btn"
          id="btn-close-settings-drawer"
          type="button"
          title="关闭"
          aria-label="关闭偏好设置"
          onClick={onClose}
        >
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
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
            <label htmlFor="cfg-proxy">
              代理服务器（可选，用于连接 Flow 与 reCAPTCHA）
            </label>
            <input
              id="cfg-proxy"
              type="text"
              placeholder="http://127.0.0.1:7890"
              value={draftSettings.proxyServer}
              onChange={(e) => onChangeField("proxyServer", e.target.value)}
            />
          </div>

          <div className="field param-span-2">
            <label htmlFor="cfg-url">Flow 服务地址</label>
            <input
              id="cfg-url"
              type="text"
              placeholder="https://flow.google.com"
              value={draftSettings.flowUrl}
              onChange={(e) => onChangeField("flowUrl", e.target.value)}
            />
          </div>

          <div className="field param-span-2">
            <label htmlFor="cfg-outdir">默认保存目录</label>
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
                浏览…
              </button>
            </div>
          </div>

          <div className="field">
            <label htmlFor="cfg-default-image-model">默认图片模型</label>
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
            <label htmlFor="cfg-default-video-model">默认视频模型</label>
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
              <span className="settings-update-title">版本与更新</span>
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
                  <span>{busyUpdateCheck ? "检查中…" : "检查更新"}</span>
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
                    发现新版本：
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
                        <span>{busyUpdateApply ? "正在拉取更新…" : "立即拉取更新"}</span>
                      </button>
                    ) : (
                      <span className="muted-text">
                        非 Git 安装目录：请前往 GitHub 拉取新版，或使用 git clone 安装以支持一键更新。
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <div className="muted-text">
                  已是最新版本（v{updateResult.currentVersion}
                  {updateResult.remoteCommitShort ? ` · ${updateResult.remoteCommitShort}` : ""}）
                </div>
              )}
            </div>
          ) : (
            <div className="muted-text">
              仓库：{repoSlug} · 点击「检查更新」主动核对 GitHub 最新版本
            </div>
          )}
        </div>
      </div>

      <div className="modal-footer">
        <span className="muted-text">修改代理地址后，下次任务将自动重启浏览器实例</span>
        <button
          className="btn btn-primary btn-sm"
          id="btn-save-settings"
          type="button"
          disabled={busySettings}
          onClick={onSave}
        >
          {busySettings ? "保存中…" : "保存设置"}
        </button>
      </div>
    </Dialog>
  );
};
