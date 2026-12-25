import * as React from "react";
import {
  ArrowDownToLine,
  CheckCircle2,
  ExternalLink,
  Info,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import type { PluginInfo, PluginUpdateResult } from "../../lib/studio-types";

export interface UpdateBannerProps {
  updateResult: PluginUpdateResult | null;
  pluginInfo?: PluginInfo | null;
  dismissedUpdateKey?: string;
  appliedDismissed?: boolean;
  busyUpdateApply: boolean;
  busyUpdateCheck: boolean;
  onApplyUpdate: () => void;
  onOpenDetails: () => void;
  onOpenRepo: (url: string) => void;
  onDismissUpdate: (updateKey: string) => void;
  onDismissApplied: () => void;
}

export function computeClientUpdateKey(updateResult: PluginUpdateResult | null): string {
  if (!updateResult || !updateResult.hasUpdate) return "";
  if (updateResult.updateKey) return updateResult.updateKey;
  const channel = updateResult.updateChannel === "preview" ? "preview" : "stable";
  const branch = String(updateResult.targetBranch || updateResult.defaultBranch || "main").trim();
  const version = String(updateResult.latestVersion || "").trim();
  const commitShort = String(updateResult.remoteCommitShort || "").trim();
  return `${channel}:${branch}:${version}:${commitShort}`;
}

export const UpdateBanner: React.FC<UpdateBannerProps> = ({
  updateResult,
  pluginInfo,
  dismissedUpdateKey = "",
  appliedDismissed = false,
  busyUpdateApply,
  busyUpdateCheck,
  onApplyUpdate,
  onOpenDetails,
  onOpenRepo,
  onDismissUpdate,
  onDismissApplied,
}) => {
  const { t } = useI18n();

  if (!updateResult) return null;

  // Post-update success prompt ("needs reload")
  if (updateResult.needsReload && updateResult.appliedMessage && !appliedDismissed) {
    return (
      <div
        id="plugin-update-banner"
        className="plugin-update-banner is-applied"
        role="status"
        aria-live="polite"
      >
        <div className="plugin-update-banner-main">
          <CheckCircle2
            size={14}
            strokeWidth={2}
            className="plugin-update-banner-icon"
            aria-hidden="true"
          />
          <span className="plugin-update-banner-title">
            {t("updateBannerAppliedTitle")}
          </span>
          <span
            className="plugin-update-banner-notes"
            title={updateResult.appliedMessage}
          >
            {updateResult.appliedMessage}
          </span>
        </div>
        <div className="plugin-update-banner-actions">
          <button
            id="btn-banner-close-applied"
            className="plugin-update-banner-close"
            type="button"
            title={t("updateBannerClose")}
            aria-label={t("updateBannerClose")}
            onClick={onDismissApplied}
          >
            <X size={13} strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  if (!updateResult.hasUpdate) return null;

  const updateKey = computeClientUpdateKey(updateResult);
  if (
    updateResult.dismissed ||
    (updateKey && dismissedUpdateKey && updateKey === dismissedUpdateKey)
  ) {
    return null;
  }

  const isGitRepo = Boolean(pluginInfo?.isGitRepo ?? updateResult.isGitRepo);
  const repoUrl =
    updateResult.releaseUrl ||
    pluginInfo?.repository ||
    "https://github.com/LanceHE6/agy-google-flow";
  const branchTag =
    updateResult.updateChannel === "preview" || updateResult.hasBranchSwitch
      ? updateResult.targetBranch
        ? ` [${updateResult.targetBranch}]`
        : ""
      : "";
  const commitTag =
    !updateResult.hasVersionUpdate && updateResult.remoteCommitShort
      ? ` (${updateResult.remoteCommitShort})`
      : "";
  const versionLabel = `v${updateResult.latestVersion}${branchTag}${commitTag}`;

  return (
    <div
      id="plugin-update-banner"
      className="plugin-update-banner"
      role="region"
      aria-label={t("updateBannerTitle")}
      data-update-key={updateKey}
    >
      <div className="plugin-update-banner-main">
        <Sparkles
          size={14}
          strokeWidth={1.9}
          className="plugin-update-banner-icon"
          aria-hidden="true"
        />
        <span className="plugin-update-banner-title">{t("updateBannerTitle")}</span>
        <span className="plugin-update-banner-version tabular-nums">{versionLabel}</span>
        {updateResult.releaseNotes ? (
          <span
            className="plugin-update-banner-notes"
            title={updateResult.releaseNotes}
          >
            {updateResult.releaseNotes}
          </span>
        ) : null}
      </div>

      <div className="plugin-update-banner-actions">
        {isGitRepo ? (
          <button
            id="btn-banner-apply-update"
            className="btn btn-xs btn-primary"
            type="button"
            disabled={busyUpdateApply || busyUpdateCheck}
            onClick={onApplyUpdate}
          >
            {busyUpdateApply ? (
              <RefreshCw
                size={11}
                strokeWidth={2}
                className="is-spinning"
                aria-hidden="true"
              />
            ) : (
              <ArrowDownToLine size={11} strokeWidth={2} aria-hidden="true" />
            )}
            <span>
              {busyUpdateApply ? t("applyingUpdate") : t("updateBannerUpdateNow")}
            </span>
          </button>
        ) : (
          <button
            id="btn-banner-open-repo"
            className="btn btn-xs btn-primary"
            type="button"
            onClick={() => onOpenRepo(repoUrl)}
          >
            <ExternalLink size={11} strokeWidth={2} aria-hidden="true" />
            <span>{t("updateBannerOpenGithub")}</span>
          </button>
        )}

        <button
          id="btn-banner-update-details"
          className="btn btn-xs"
          type="button"
          onClick={onOpenDetails}
        >
          <Info size={11} strokeWidth={1.85} aria-hidden="true" />
          <span>{t("updateBannerDetails")}</span>
        </button>

        <button
          id="btn-banner-dismiss-update"
          className={cn("plugin-update-banner-close")}
          type="button"
          title={t("updateBannerDismiss")}
          aria-label={t("updateBannerDismiss")}
          onClick={() => onDismissUpdate(updateKey)}
        >
          <X size={13} strokeWidth={1.85} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
