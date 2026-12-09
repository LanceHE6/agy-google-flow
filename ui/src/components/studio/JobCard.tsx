import * as React from "react";
import { Image as ImageIcon, Loader2, Play, RotateCcw, Sparkles } from "lucide-react";
import { cn } from "../../lib/cn";
import {
  basenameOf,
  formatTime,
  getThinkingLevelLabel,
  getVideoDurationControlKind,
  isSafeDataUrl,
  jobBadgeInfo,
  supportsImageResolution,
  supportsVideoResolution,
} from "../../lib/studio-utils";
import type { Job, MediaPreviewEntry } from "../../lib/studio-types";
import { useI18n } from "../../lib/i18n";

export interface JobCardProps {
  job: Job;
  isFocus: boolean;
  retrying?: boolean;
  previewCache: Record<string, MediaPreviewEntry>;
  onOpenLightbox: (path: string, jobId: string) => void;
  onViewPrompt: (jobId: string) => void;
  onCancelJob: (jobId: string) => void;
  onRetryJob?: (jobId: string) => void;
  onReuseJob: (jobId: string) => void;
  onDeleteJob: (jobId: string) => void;
}

export const JobCard: React.FC<JobCardProps> = ({
  job,
  isFocus,
  retrying = false,
  previewCache,
  onOpenLightbox,
  onViewPrompt,
  onCancelJob,
  onRetryJob,
  onReuseJob,
  onDeleteJob,
}) => {
  const { t, lang } = useI18n();
  const badge = jobBadgeInfo(job.status);
  const badgeLabel =
    lang === "en"
      ? job.status === "queued"
        ? t("statusQueued")
        : job.status === "running"
          ? t("statusRunning")
          : job.status === "completed"
            ? t("statusSucceeded")
            : job.status === "failed"
              ? t("statusFailed")
              : job.status === "cancelled"
                ? t("statusCancelled")
                : badge.label
      : badge.label;
  const isActive = job.status === "queued" || job.status === "running";
  const modeLabel = job.mode === "video" ? t("modeVideo") : t("modeImage");
  const modelText = job.model ? ` · ${job.model}` : "";

  const extraParams = React.useMemo(() => {
    const parts: string[] = [];
    if (job.mode === "video") {
      if (job.videoMode === "ingredients") parts.push(t("videoIngredients"));
      else if (job.videoMode === "frames") parts.push(t("videoFrames"));
      if (supportsVideoResolution(job.model || "") && job.resolution) {
        parts.push(job.resolution);
      }
      if (getVideoDurationControlKind(job.model || "") !== "none" && job.duration) {
        parts.push(`${job.duration}s`);
      }
    } else {
      if (supportsImageResolution(job.model || "") && job.resolution) {
        parts.push(job.resolution.toUpperCase());
      }
      const thinkingLabel = job.thinkingLevel
        ? lang === "en"
          ? job.thinkingLevel === "low"
            ? t("thinkingLow")
            : job.thinkingLevel === "high"
              ? t("thinkingHigh")
              : t("thinkingMed")
          : getThinkingLevelLabel(job.thinkingLevel)
        : "";
      if (thinkingLabel) {
        parts.push(`${t("thinkingPrefix")}${thinkingLabel}`);
      }
    }
    return parts.length > 0 ? ` · ${parts.join(" · ")}` : "";
  }, [job, lang, t]);

  const progressPct = Math.max(
    0,
    Math.min(100, Number(job.progress?.percent ?? (job.status === "running" ? 25 : 0)))
  );
  const outputs = Array.isArray(job.outputs) ? job.outputs : [];

  return (
    <article
      className={cn("job-card", isFocus && "highlight", isActive && "active-job")}
      data-job-id={job.id}
    >
      <div className="job-card-header row-between">
        <div className="job-card-badges">
          <span className="badge badge-muted">{modeLabel}</span>
          <span className={cn("badge", badge.cls)}>{badgeLabel}</span>
          {typeof job.creditsCost === "number" && job.creditsCost > 0 ? (
            <span className="badge badge-muted tabular-nums">
              <Sparkles size={11} strokeWidth={1.75} aria-hidden="true" />
              <span>
                {job.creditsCost} {t("creditsUnit")}
              </span>
            </span>
          ) : null}
          {job.optimizedPrompt ? (
            <span className="badge badge-accent" title={t("polishedTitle")}>
              {t("polishedBadge")}
            </span>
          ) : null}
        </div>

        <div className="job-card-actions">
          <button
            className="btn btn-xs"
            data-view-prompt={job.id}
            type="button"
            onClick={() => onViewPrompt(job.id)}
          >
            {t("promptBtn")}
          </button>
          {isActive ? (
            <button
              className="btn btn-xs btn-danger"
              data-cancel-job={job.id}
              type="button"
              onClick={() => onCancelJob(job.id)}
            >
              {t("cancel")}
            </button>
          ) : (
            <>
              {onRetryJob && (job.status === "failed" || job.status === "cancelled") ? (
                <button
                  className="btn btn-xs btn-secondary"
                  data-retry-job={job.id}
                  type="button"
                  disabled={retrying}
                  onClick={() => onRetryJob(job.id)}
                >
                  {retrying ? (
                    <Loader2 size={12} strokeWidth={2} className="is-spinning" aria-hidden="true" />
                  ) : (
                    <RotateCcw size={12} strokeWidth={1.85} aria-hidden="true" />
                  )}
                  <span>{retrying ? t("retrying") : t("retry")}</span>
                </button>
              ) : null}
              <button
                className="btn btn-xs"
                data-reuse-job={job.id}
                type="button"
                onClick={() => onReuseJob(job.id)}
              >
                {t("reuse")}
              </button>
            </>
          )}
          <button
            className="btn btn-xs btn-danger"
            data-delete-job={job.id}
            type="button"
            onClick={() => onDeleteJob(job.id)}
          >
            {t("delete")}
          </button>
        </div>
      </div>

      <div className="job-card-layout">
        {outputs.length > 0 ? (
          <div className="job-thumbs">
            {outputs.slice(0, 4).map((out) => {
              const cached = previewCache[out.path];
              const isImg = Boolean(out?.mimeType?.startsWith("image/"));
              if (out?.exists === false) {
                return (
                  <span
                    key={out.path}
                    className="job-thumb-item job-thumb-missing"
                    title={t("fileRemovedTitle")}
                  >
                    {t("deletedThumb")}
                  </span>
                );
              }
              if (isImg && cached?.previewable && isSafeDataUrl(cached.dataUrl)) {
                return (
                  <button
                    key={out.path}
                    className="job-thumb-item"
                    type="button"
                    data-lightbox-path={out.path}
                    data-lightbox-job={job.id}
                    title={`查看原图：${out.filename || basenameOf(out.path)}`}
                    aria-label={`查看原图：${out.filename || basenameOf(out.path)}`}
                    onClick={() => onOpenLightbox(out.path, job.id)}
                  >
                    <img
                      src={cached.dataUrl}
                      alt={out.filename || "缩略图"}
                    />
                  </button>
                );
              }
              if (isImg) {
                return (
                  <button
                    key={out.path}
                    className="job-thumb-item job-thumb-placeholder"
                    type="button"
                    data-lightbox-path={out.path}
                    data-lightbox-job={job.id}
                    title={out.filename || "图片"}
                    aria-label={`查看图片：${out.filename || basenameOf(out.path)}`}
                    onClick={() => onOpenLightbox(out.path, job.id)}
                  >
                    <ImageIcon size={14} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                );
              }
              return (
                <button
                  key={out.path}
                  className="job-thumb-item job-thumb-video"
                  type="button"
                  data-lightbox-path={out.path}
                  data-lightbox-job={job.id}
                  title={`查看视频：${out.filename || basenameOf(out.path)}`}
                  aria-label={`查看视频：${out.filename || basenameOf(out.path)}`}
                  onClick={() => onOpenLightbox(out.path, job.id)}
                >
                  <Play size={13} fill="currentColor" strokeWidth={1.75} aria-hidden="true" />
                </button>
              );
            })}
            {outputs.length > 4 ? (
              <span className="job-thumb-more tabular-nums">+{outputs.length - 4}</span>
            ) : null}
          </div>
        ) : null}

        <div className="job-card-main">
          <div className="muted-text tabular-nums">
            {job.aspectRatio || "16:9"} · x{String(job.count || 1)}
            {modelText}
            {extraParams} · {formatTime(job.createdAt)}
          </div>
          <div className="job-prompt job-prompt-single" title={job.prompt}>
            {job.prompt}
          </div>
          {isActive ? (
            <div className="progress-wrap">
              <div className="progress-meta">
                <span>
                  {job.progress?.message ||
                    (job.status === "running" ? t("runningFallback") : t("queuedFallback"))}
                </span>
                <span className="tabular-nums">{progressPct}%</span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
            </div>
          ) : null}
          {job.error ? <div className="job-error">{job.error}</div> : null}
        </div>
      </div>
    </article>
  );
};
