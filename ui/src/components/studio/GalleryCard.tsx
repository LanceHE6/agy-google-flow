import * as React from "react";
import {
  AlertCircle,
  Check,
  CornerUpLeft,
  Download,
  Eye,
  Film,
  Image as ImageIcon,
  Loader2,
  MoreVertical,
  PanelRightOpen,
  Play,
  PlayCircle,
  Plus,
  RotateCcw,
  Trash2,
  Workflow,
} from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import {
  basenameOf,
  formatTime,
  jobBadgeInfo,
  resolveImagePreviewSrc,
  resolveVideoPosterSrc,
} from "../../lib/studio-utils";
import type { Job, JobOutput, MediaPreviewEntry } from "../../lib/studio-types";

export const GalleryWorkflowBridgeContext = React.createContext<{
  onSendToCanvas?: (path: string) => void;
}>({});

export interface GalleryMediaCardProps {
  out: JobOutput;
  job: Job;
  isFocus: boolean;
  multiSelectMode: boolean;
  isSelected: boolean;
  deletingMode?: "local" | "remote" | null;
  cachedPreview?: MediaPreviewEntry;
  onToggleSelect: (path: string, jobId: string) => void;
  onOpenLightbox: (path: string, jobId: string) => void;
  onPreviewVideo: (path: string) => void;
  onOpenInSidePane: (path: string) => void;
  onDownloadMedia: (path: string) => void;
  onReuseJob: (jobId: string) => void;
  onSetRef?: (path: string) => void;
  onSendToCanvas?: (path: string) => void;
  onDeleteMedia: (path: string, jobId: string) => void;
}

export const GalleryMediaCard: React.FC<GalleryMediaCardProps> = ({
  out,
  job,
  isFocus,
  multiSelectMode,
  isSelected,
  deletingMode = null,
  cachedPreview,
  onToggleSelect,
  onOpenLightbox,
  onPreviewVideo,
  onOpenInSidePane,
  onDownloadMedia,
  onReuseJob,
  onSetRef,
  onSendToCanvas,
  onDeleteMedia,
}) => {
  const { t } = useI18n();
  const bridge = React.useContext(GalleryWorkflowBridgeContext);
  const sendToCanvasHandler = onSendToCanvas || bridge.onSendToCanvas;
  const [menuOpen, setMenuOpen] = React.useState(false);
  const menuWrapRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuOpen]);

  const isImg =
    Boolean(out.mimeType?.startsWith("image/")) || (!out.mimeType && job.mode === "image");
  const isVideo =
    Boolean(out.mimeType?.startsWith("video/")) || (!out.mimeType && job.mode === "video");
  const isMissing = out.exists === false;
  const filename = out.filename || basenameOf(out.path);
  const displayTitle = (job.prompt && job.prompt.trim()) || filename;
  const imageSrc = isImg ? resolveImagePreviewSrc(cachedPreview) : null;
  const videoPosterSrc = isVideo ? resolveVideoPosterSrc(cachedPreview) : null;
  const hasInlinePreview = Boolean(imageSrc || videoPosterSrc);

  return (
    <article
      className={cn(
        "gallery-card flow-media-tile",
        isFocus && "highlight",
        multiSelectMode && isSelected && "is-selected",
        menuOpen && "menu-open",
        isMissing && "is-missing",
        deletingMode && "is-deleting"
      )}
      data-media-path={out.path}
      data-job-id={job.id}
    >
      <div className="gallery-media-wrap">
        {isMissing ? (
          <div className="media-placeholder missing-file">
            <span className="media-placeholder-title" title={filename}>
              <AlertCircle size={15} strokeWidth={1.75} aria-hidden="true" />
              <span className="media-placeholder-filename">{filename}</span>
            </span>
            <span>{t("missingFile")}</span>
          </div>
        ) : isImg ? (
          imageSrc ? (
            <button
              className="media-thumb-btn"
              data-lightbox-path={out.path}
              data-lightbox-job={job.id}
              type="button"
              title={displayTitle}
              aria-label={`${t("details")}: ${filename}`}
              onClick={() =>
                multiSelectMode
                  ? onToggleSelect(out.path, job.id)
                  : onOpenLightbox(out.path, job.id)
              }
            >
              <img src={imageSrc} alt={filename} loading="lazy" />
            </button>
          ) : (
            <button
              className="media-thumb-btn"
              data-lightbox-path={out.path}
              data-lightbox-job={job.id}
              type="button"
              title={displayTitle}
              aria-label={`${t("details")}: ${filename}`}
              onClick={() =>
                multiSelectMode
                  ? onToggleSelect(out.path, job.id)
                  : onOpenLightbox(out.path, job.id)
              }
            >
              <div className="media-placeholder">
                <ImageIcon size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>{cachedPreview?.loading ? t("loadingThumb") : t("clickToView")}</span>
              </div>
            </button>
          )
        ) : isVideo ? (
          <button
            className="media-thumb-btn media-video-poster-btn"
            data-lightbox-path={out.path}
            data-lightbox-job={job.id}
            type="button"
            title={displayTitle}
            aria-label={`${t("details")}: ${filename}`}
            onClick={() =>
              multiSelectMode
                ? onToggleSelect(out.path, job.id)
                : onOpenLightbox(out.path, job.id)
            }
          >
            {videoPosterSrc ? (
              <>
                <img
                  className="media-video-poster-img"
                  src={videoPosterSrc}
                  alt={filename}
                  loading="lazy"
                />
                <span className="media-video-play-pill" aria-hidden="true">
                  <Play size={18} fill="currentColor" strokeWidth={0} />
                </span>
              </>
            ) : (
              <div className="media-placeholder">
                <span className="media-placeholder-title" title={out.filename || filename}>
                  <Film size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span className="media-placeholder-filename">
                    {out.filename || filename}
                  </span>
                </span>
                <span>
                  {cachedPreview?.loading
                    ? t("loadingVideo")
                    : t("clickToViewOrPlay")}
                </span>
              </div>
            )}
          </button>
        ) : (
          <div className="media-placeholder">
            <ImageIcon size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>{t("fileSaved")}</span>
          </div>
        )}

        {/* Top-left indicator: multi-select checkbox OR subtle Flow video play badge */}
        {multiSelectMode && !isMissing ? (
          <button
            className={cn("gallery-select-check", isSelected && "checked")}
            type="button"
            data-toggle-select-media={out.path}
            data-select-job-id={job.id}
            aria-label={isSelected ? t("unselectItem") : t("selectItem")}
            aria-pressed={isSelected}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(out.path, job.id);
            }}
          >
            {isSelected ? <Check size={13} strokeWidth={2.5} aria-hidden="true" /> : null}
          </button>
        ) : isVideo && !isMissing ? (
          <span className="gallery-video-corner-badge" aria-hidden="true">
            <Play size={10} fill="currentColor" strokeWidth={0} />
          </span>
        ) : null}

        {/* Hover caption overlay */}
        {!isMissing ? (
          <button
            className="gallery-hover-caption"
            type="button"
            data-lightbox-path={out.path}
            data-lightbox-job={job.id}
            title={displayTitle}
            aria-label={`${t("details")}: ${displayTitle}`}
            onClick={(e) => {
              e.stopPropagation();
              if (multiSelectMode) {
                onToggleSelect(out.path, job.id);
              } else {
                onOpenLightbox(out.path, job.id);
              }
            }}
          >
            {isVideo ? (
              <PlayCircle size={13} strokeWidth={1.85} className="gallery-caption-icon" aria-hidden="true" />
            ) : (
              <ImageIcon size={13} strokeWidth={1.85} className="gallery-caption-icon" aria-hidden="true" />
            )}
            <span className="gallery-caption-text">{displayTitle}</span>
          </button>
        ) : null}
        {/* Deleting / Remote sync-delete loading overlay */}
        {deletingMode ? (
          <div
            className="gallery-deleting-overlay"
            role="status"
            aria-live="polite"
            data-deleting-media={out.path}
          >
            <Loader2 size={18} strokeWidth={2} className="is-spinning" aria-hidden="true" />
            <span>
              {deletingMode === "remote" ? t("deletingRemoteMedia") : t("deletingMedia")}
            </span>
          </div>
        ) : null}
      </div>

      {/* Top-right floating Flow-style action pill & unclipped context menu */}
      <div className="gallery-hover-actions" ref={menuWrapRef}>
        <div className="gallery-hover-pill" role="toolbar" aria-label={t("more")}>
          <button
            className="gallery-pill-btn"
            data-reuse-job={job.id}
            type="button"
            title={t("reusePrompt")}
            aria-label={t("reusePrompt")}
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen(false);
              onReuseJob(job.id);
            }}
          >
            <CornerUpLeft size={14} strokeWidth={1.85} aria-hidden="true" />
          </button>
          {!isMissing ? (
            <button
              className="gallery-pill-btn"
              data-download-media={out.path}
              type="button"
              title={t("download")}
              aria-label={t("download")}
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen(false);
                onDownloadMedia(out.path);
              }}
            >
              <Download size={14} strokeWidth={1.85} aria-hidden="true" />
            </button>
          ) : (
            <button
              className="gallery-pill-btn danger"
              data-delete-media={out.path}
              data-media-job-id={job.id}
              type="button"
              title={t("delete")}
              aria-label={t("delete")}
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen(false);
                onDeleteMedia(out.path, job.id);
              }}
            >
              <Trash2 size={14} strokeWidth={1.85} aria-hidden="true" />
            </button>
          )}
          <button
            className={cn("gallery-pill-btn", menuOpen && "active")}
            data-more-menu={out.path}
            type="button"
            title={t("more")}
            aria-label={t("more")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((prev) => !prev);
            }}
          >
            <MoreVertical size={14} strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>

        {menuOpen ? (
          <div
            className="gallery-more-menu"
            role="menu"
            aria-label={t("more")}
            onClick={(e) => e.stopPropagation()}
          >
            {!isMissing ? (
              <button
                className="gallery-menu-item"
                data-lightbox-path={out.path}
                data-lightbox-job={job.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenLightbox(out.path, job.id);
                }}
              >
                <Eye size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{t("details")}</span>
              </button>
            ) : null}

            <button
              className="gallery-menu-item"
              data-reuse-job={job.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onReuseJob(job.id);
              }}
            >
              <CornerUpLeft size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{t("reusePrompt")}</span>
            </button>

            {isImg && !isMissing && onSetRef ? (
              <button
                className="gallery-menu-item"
                data-set-ref={out.path}
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onSetRef(out.path);
                }}
              >
                <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{t("addToPrompt")}</span>
              </button>
            ) : null}

            {isImg && !isMissing && sendToCanvasHandler ? (
              <button
                className="gallery-menu-item"
                data-send-to-canvas={out.path}
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  sendToCanvasHandler(out.path);
                }}
              >
                <Workflow size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{t("sendToCanvas")}</span>
              </button>
            ) : null}

            {isVideo && !isMissing && !hasInlinePreview ? (
              <button
                className="gallery-menu-item"
                data-preview-video={out.path}
                type="button"
                role="menuitem"
                disabled={Boolean(cachedPreview?.loading)}
                onClick={() => {
                  setMenuOpen(false);
                  onPreviewVideo(out.path);
                }}
              >
                <PlayCircle size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{t("playVideo")}</span>
              </button>
            ) : null}

            {!isMissing ? (
              <>
                <button
                  className="gallery-menu-item"
                  data-download-media={out.path}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onDownloadMedia(out.path);
                  }}
                >
                  <Download size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t("download")}</span>
                </button>
                <button
                  className="gallery-menu-item"
                  data-open-path={out.path}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenInSidePane(out.path);
                  }}
                >
                  <PanelRightOpen size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t("openInSidePane")}</span>
                </button>
              </>
            ) : null}

            <div className="gallery-menu-divider" />

            <button
              className="gallery-menu-item danger"
              data-delete-media={out.path}
              data-media-job-id={job.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                onDeleteMedia(out.path, job.id);
              }}
            >
              <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{t("delete")}</span>
            </button>
          </div>
        ) : null}
      </div>
    </article>
  );
};

export interface GalleryStatusCardProps {
  job: Job;
  isFocus: boolean;
  retrying?: boolean;
  onRetryJob?: (jobId: string) => void;
  onReuseJob: (jobId: string) => void;
  onDeleteJob: (jobId: string) => void;
}

export const GalleryStatusCard: React.FC<GalleryStatusCardProps> = ({
  job,
  isFocus,
  retrying = false,
  onRetryJob,
  onReuseJob,
  onDeleteJob,
}) => {
  const { t, lang } = useI18n();
  const badge = jobBadgeInfo(job.status);
  const badgeLabel =
    lang === "en"
      ? job.status === "failed"
        ? t("statusFailed")
        : job.status === "cancelled"
          ? t("statusCancelled")
          : job.status === "completed"
            ? t("statusSucceeded")
            : badge.label
      : badge.label;
  const modeLabel = job.mode === "video" ? t("modeVideo") : t("modeImage");
  const canRetry = Boolean(
    onRetryJob && (job.status === "failed" || job.status === "cancelled")
  );

  return (
    <article
      className={cn("gallery-card gallery-status-card", isFocus && "highlight")}
      data-job-card={job.id}
    >
      <div className="row-between">
        <div className="row">
          <span className="badge badge-muted">{modeLabel}</span>
          <span className={cn("badge", badge.cls)}>{badgeLabel}</span>
        </div>
        <span className="muted-text tabular-nums">{formatTime(job.createdAt)}</span>
      </div>
      <div className="gallery-prompt-excerpt">{job.prompt || "—"}</div>
      {job.error ? (
        <div className="job-error">{job.error}</div>
      ) : (
        <div className="muted-text">
          {job.status === "completed" ? t("completedNoLocalOutput") : "—"}
        </div>
      )}
      <div className="media-actions">
        {canRetry ? (
          <button
            className="btn btn-xs btn-secondary"
            data-retry-job={job.id}
            type="button"
            disabled={retrying}
            onClick={() => onRetryJob?.(job.id)}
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
        <button
          className="btn btn-xs btn-danger"
          data-delete-job={job.id}
          type="button"
          onClick={() => onDeleteJob(job.id)}
        >
          {t("delete")}
        </button>
      </div>
    </article>
  );
};
