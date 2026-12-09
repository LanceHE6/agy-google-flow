import * as React from "react";
import { AlertCircle, Check, Film, Image as ImageIcon } from "lucide-react";
import { cn } from "../../lib/cn";
import {
  basenameOf,
  formatTime,
  isSafeDataUrl,
  jobBadgeInfo,
} from "../../lib/studio-utils";
import type { Job, JobOutput, MediaPreviewEntry } from "../../lib/studio-types";

export interface GalleryMediaCardProps {
  out: JobOutput;
  job: Job;
  isFocus: boolean;
  multiSelectMode: boolean;
  isSelected: boolean;
  cachedPreview?: MediaPreviewEntry;
  onToggleSelect: (path: string, jobId: string) => void;
  onOpenLightbox: (path: string, jobId: string) => void;
  onPreviewVideo: (path: string) => void;
  onOpenInSidePane: (path: string) => void;
  onDownloadMedia: (path: string) => void;
  onReuseJob: (jobId: string) => void;
  onDeleteMedia: (path: string, jobId: string) => void;
}

export const GalleryMediaCard: React.FC<GalleryMediaCardProps> = ({
  out,
  job,
  isFocus,
  multiSelectMode,
  isSelected,
  cachedPreview,
  onToggleSelect,
  onOpenLightbox,
  onPreviewVideo,
  onOpenInSidePane,
  onDownloadMedia,
  onReuseJob,
  onDeleteMedia,
}) => {
  const isImg = Boolean(out.mimeType?.startsWith("image/")) || (!out.mimeType && job.mode === "image");
  const isVideo = Boolean(out.mimeType?.startsWith("video/")) || (!out.mimeType && job.mode === "video");
  const isMissing = out.exists === false;
  const modeLabel = isVideo || job.mode === "video" ? "视频" : "图片";
  const badgeRight = job.aspectRatio || "16:9";
  const filename = out.filename || basenameOf(out.path);
  const hasInlinePreview = Boolean(
    cachedPreview?.previewable && isSafeDataUrl(cachedPreview.dataUrl)
  );

  return (
    <article
      className={cn(
        "gallery-card",
        isFocus && "highlight",
        multiSelectMode && isSelected && "is-selected"
      )}
      data-media-path={out.path}
      data-job-id={job.id}
    >
      <div className="gallery-media-wrap">
        {isMissing ? (
          <div className="media-placeholder missing-file">
            <span className="media-placeholder-title" title={filename}>
              <AlertCircle size={14} strokeWidth={1.75} aria-hidden="true" />
              <span className="media-placeholder-filename">{filename}</span>
            </span>
            <span>文件不存在/已移除</span>
          </div>
        ) : isImg ? (
          hasInlinePreview && cachedPreview?.dataUrl ? (
            <button
              className="media-thumb-btn"
              data-lightbox-path={out.path}
              data-lightbox-job={job.id}
              type="button"
              title="点击查看大图与参数"
              aria-label={`查看图片详情：${filename}`}
              onClick={() => onOpenLightbox(out.path, job.id)}
            >
              <img src={cachedPreview.dataUrl} alt={filename} loading="lazy" />
            </button>
          ) : (
            <button
              className="media-thumb-btn"
              data-lightbox-path={out.path}
              data-lightbox-job={job.id}
              type="button"
              title="点击查看大图与参数"
              aria-label={`查看图片详情：${filename}`}
              onClick={() => onOpenLightbox(out.path, job.id)}
            >
              <div className="media-placeholder">
                <ImageIcon size={16} strokeWidth={1.75} aria-hidden="true" />
                <span>{cachedPreview?.loading ? "正在加载缩略图…" : "点击查看详情"}</span>
              </div>
            </button>
          )
        ) : isVideo ? (
          hasInlinePreview && cachedPreview?.dataUrl ? (
            <video
              className="media-video-player"
              controls
              playsInline
              preload="none"
              src={cachedPreview.dataUrl}
            />
          ) : (
            <button
              className="media-thumb-btn"
              data-lightbox-path={out.path}
              data-lightbox-job={job.id}
              type="button"
              title="点击查看详情或播放视频"
              aria-label={`查看视频详情：${filename}`}
              onClick={() => onOpenLightbox(out.path, job.id)}
            >
              <div className="media-placeholder">
                <span className="media-placeholder-title" title={out.filename || "视频作品"}>
                  <Film size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span className="media-placeholder-filename">
                    {out.filename || "视频作品"}
                  </span>
                </span>
                <span>
                  {cachedPreview?.loading ? "正在加载视频…" : "点击查看详情或播放"}
                </span>
              </div>
            </button>
          )
        ) : (
          <div className="media-placeholder">
            <ImageIcon size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>文件已保存</span>
          </div>
        )}

        {multiSelectMode && !isMissing ? (
          <button
            className={cn("gallery-select-check", isSelected && "checked")}
            type="button"
            data-toggle-select-media={out.path}
            data-select-job-id={job.id}
            aria-label={isSelected ? "取消选中" : "选中此项"}
            aria-pressed={isSelected}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(out.path, job.id);
            }}
          >
            {isSelected ? <Check size={12} strokeWidth={2.5} aria-hidden="true" /> : null}
          </button>
        ) : null}

        <div className={cn("gallery-overlay-badges", multiSelectMode && "with-select")}>
          <span className="overlay-pill">
            {modeLabel}
            {job.model ? ` · ${job.model}` : ""}
          </span>
          <span className="overlay-pill tabular-nums">{badgeRight}</span>
        </div>
      </div>

      <div className="gallery-card-body">
        <div className="gallery-prompt-excerpt" title={job.prompt || ""}>
          {job.prompt || filename}
        </div>
        <div className="gallery-meta-line tabular-nums">
          {filename} · {formatTime(job.createdAt)}
        </div>
        <div className="media-actions">
          {!isMissing ? (
            <>
              <button
                className="btn btn-xs"
                data-lightbox-path={out.path}
                data-lightbox-job={job.id}
                type="button"
                title="查看作品详情与生成参数"
                onClick={() => onOpenLightbox(out.path, job.id)}
              >
                详情
              </button>
              {isVideo && !hasInlinePreview ? (
                <button
                  className="btn btn-xs"
                  data-preview-video={out.path}
                  type="button"
                  disabled={Boolean(cachedPreview?.loading)}
                  title="在卡片内直接播放视频"
                  onClick={() => onPreviewVideo(out.path)}
                >
                  播放
                </button>
              ) : null}
              <button
                className="btn btn-xs"
                data-open-path={out.path}
                type="button"
                title={isVideo ? "在工作区侧边栏播放" : "在工作区侧边栏打开"}
                onClick={() => onOpenInSidePane(out.path)}
              >
                侧边栏打开
              </button>
              <button
                className="btn btn-xs btn-tinted"
                data-download-media={out.path}
                type="button"
                title="选择目录并保存到本地"
                onClick={() => onDownloadMedia(out.path)}
              >
                下载
              </button>
            </>
          ) : null}
          <button
            className="btn btn-xs"
            data-reuse-job={job.id}
            type="button"
            title="复用提示词与生成参数"
            onClick={() => onReuseJob(job.id)}
          >
            复用
          </button>
          <button
            className="btn btn-xs btn-danger"
            data-delete-media={out.path}
            data-media-job-id={job.id}
            type="button"
            title="删除文件及记录"
            onClick={() => onDeleteMedia(out.path, job.id)}
          >
            删除
          </button>
        </div>
      </div>
    </article>
  );
};

export interface GalleryStatusCardProps {
  job: Job;
  isFocus: boolean;
  onReuseJob: (jobId: string) => void;
  onDeleteJob: (jobId: string) => void;
}

export const GalleryStatusCard: React.FC<GalleryStatusCardProps> = ({
  job,
  isFocus,
  onReuseJob,
  onDeleteJob,
}) => {
  const badge = jobBadgeInfo(job.status);
  const modeLabel = job.mode === "video" ? "视频" : "图片";

  return (
    <article
      className={cn("gallery-card gallery-status-card", isFocus && "highlight")}
      data-job-card={job.id}
    >
      <div className="row-between">
        <div className="row">
          <span className="badge badge-muted">{modeLabel}</span>
          <span className={cn("badge", badge.cls)}>{badge.label}</span>
        </div>
        <span className="muted-text tabular-nums">{formatTime(job.createdAt)}</span>
      </div>
      <div className="gallery-prompt-excerpt">{job.prompt || "（无提示词）"}</div>
      {job.error ? (
        <div className="job-error">{job.error}</div>
      ) : (
        <div className="muted-text">
          {job.status === "completed" ? "任务已完成（暂无本地输出文件）" : "任务未生成输出"}
        </div>
      )}
      <div className="media-actions">
        <button
          className="btn btn-xs"
          data-reuse-job={job.id}
          type="button"
          title="复用提示词与生成参数"
          onClick={() => onReuseJob(job.id)}
        >
          复用
        </button>
        <button
          className="btn btn-xs btn-danger"
          data-delete-job={job.id}
          type="button"
          title="删除任务记录"
          onClick={() => onDeleteJob(job.id)}
        >
          删除
        </button>
      </div>
    </article>
  );
};
