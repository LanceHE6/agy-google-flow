import * as React from "react";
import { motion } from "motion/react";
import { ChevronLeft, ChevronRight, Loader2, Sparkles, X } from "lucide-react";
import {
  formatTime,
  getThinkingLevelLabel,
  getVideoDurationControlKind,
  resolveImagePreviewSrc,
  resolvePlayableAudioSrc,
  resolvePlayableVideoSrc,
  resolveVideoPosterSrc,
  supportsImageResolution,
  supportsVideoResolution,
} from "../../lib/studio-utils";
import type { Job, LightboxMedia, MediaPreviewEntry } from "../../lib/studio-types";
import { useI18n } from "../../lib/i18n";

export interface LightboxModalProps {
  media: LightboxMedia | null;
  job: Job | null;
  navSequence: Array<{ path: string; jobId: string }>;
  cachedPreview?: MediaPreviewEntry;
  deletingMode?: "local" | "remote" | null;
  saveCopyDraft: string;
  onChangeSaveCopyDraft: (val: string) => void;
  onSelectMedia: (path: string, jobId: string) => void;
  onClose: () => void;
  onSaveCopy: (path: string, targetPath: string) => void;
  onOpenDownloadBrowser: (path: string) => void;
  onOpenInSidePane: (path: string) => void;
  onReuseJob: (jobId: string) => void;
  onSetRef: (path: string) => void;
  onSetEndFrame: (path: string) => void;
  onRequestDelete: (path: string, jobId: string) => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const LightboxModal: React.FC<LightboxModalProps> = ({
  media,
  job,
  navSequence,
  cachedPreview,
  deletingMode = null,
  saveCopyDraft,
  onChangeSaveCopyDraft,
  onSelectMedia,
  onClose,
  onSaveCopy,
  onOpenDownloadBrowser,
  onOpenInSidePane,
  onReuseJob,
  onSetRef,
  onSetEndFrame,
  onRequestDelete,
}) => {
  const { t, lang } = useI18n();
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const wasOpenRef = React.useRef(false);
  const skipRestoreRef = React.useRef(false);

  React.useEffect(() => {
    if (media && !wasOpenRef.current) {
      wasOpenRef.current = true;
      skipRestoreRef.current = false;
      returnFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (dialogRef.current && !dialogRef.current.contains(document.activeElement)) {
        const focusable = dialogRef.current.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        if (focusable) focusable.focus();
        else dialogRef.current.focus();
      }
    } else if (!media && wasOpenRef.current) {
      wasOpenRef.current = false;
      const prev = returnFocusRef.current;
      returnFocusRef.current = null;
      if (!skipRestoreRef.current && prev && document.contains(prev)) {
        try {
          prev.focus();
        } catch {
          // ignore focus restoration failure
        }
      }
      skipRestoreRef.current = false;
    }
  }, [media]);

  const handleKeyDown = React.useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab" || !dialogRef.current) return;
    const focusables = Array.from(
      dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
    ).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !dialogRef.current.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialogRef.current.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  }, []);

  if (!media) {
    return null;
  }

  const isImage = Boolean(media.mimeType?.startsWith("image/"));
  const isVideo = Boolean(media.mimeType?.startsWith("video/"));
  const isAudio = Boolean(media.mimeType?.startsWith("audio/"));
  const imageSrc = isImage ? resolveImagePreviewSrc(cachedPreview) : null;
  const videoSrc = isVideo ? resolvePlayableVideoSrc(cachedPreview) : null;
  const videoPosterSrc = isVideo ? resolveVideoPosterSrc(cachedPreview) : null;
  const audioSrc = isAudio ? resolvePlayableAudioSrc(cachedPreview) : null;
  const currentNavIndex = navSequence.findIndex((item) => item.path === media.path);
  const hasPrev = currentNavIndex > 0;
  const hasNext = currentNavIndex >= 0 && currentNavIndex < navSequence.length - 1;
  const thinkingLabel = job?.thinkingLevel
    ? lang === "en"
      ? job.thinkingLevel === "low"
        ? t("thinkingLow")
        : job.thinkingLevel === "high"
          ? t("thinkingHigh")
          : t("thinkingMed")
      : getThinkingLevelLabel(job.thinkingLevel)
    : "";

  return (
    <div
      className="lightbox-backdrop"
      id="lightbox-modal"
      data-lightbox-modal-path={media.path}
      role="dialog"
      aria-modal="true"
      aria-label={t("mediaDetailsPreview")}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <motion.div
        ref={dialogRef}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className="lightbox-dialog"
        initial={{ opacity: 0, y: 6, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.16, ease: "easeOut" }}
      >
        <div className="lightbox-header">
          <div className="lightbox-header-left">
            <span className="lightbox-title" title={media.filename}>
              {media.filename}
            </span>
            {navSequence.length > 0 && currentNavIndex >= 0 ? (
              <div className="lightbox-nav" aria-label={t("switchMedia")}>
                <button
                  className="btn btn-xs"
                  id="btn-lightbox-prev"
                  type="button"
                  title={t("prevItem")}
                  aria-label={t("prevItem")}
                  disabled={!hasPrev}
                  onClick={() => {
                    if (hasPrev) {
                      const target = navSequence[currentNavIndex - 1];
                      onSelectMedia(target.path, target.jobId);
                    }
                  }}
                >
                  <ChevronLeft size={13} strokeWidth={1.75} aria-hidden="true" />
                </button>
                <span className="lightbox-counter tabular-nums">
                  {currentNavIndex + 1} / {navSequence.length}
                </span>
                <button
                  className="btn btn-xs"
                  id="btn-lightbox-next"
                  type="button"
                  title={t("nextItem")}
                  aria-label={t("nextItem")}
                  disabled={!hasNext}
                  onClick={() => {
                    if (hasNext) {
                      const target = navSequence[currentNavIndex + 1];
                      onSelectMedia(target.path, target.jobId);
                    }
                  }}
                >
                  <ChevronRight size={13} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </div>

          <button
            className="modal-close-btn"
            id="btn-close-lightbox"
            type="button"
            title={t("close")}
            aria-label={t("closeDetails")}
            onClick={onClose}
          >
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>

        <div className="lightbox-body">
          <div className="lightbox-stage" id="lightbox-stage">
            {media.exists === false ? (
              <div className="muted-text">{t("missingFile")}</div>
            ) : isImage ? (
              imageSrc ? (
                <img src={imageSrc} alt={media.filename} />
              ) : (
                <div className="muted-text">
                  {cachedPreview?.loading ? t("loadingHdPreview") : t("preparingImagePreview")}
                </div>
              )
            ) : isVideo ? (
              videoSrc ? (
                <video
                  controls
                  playsInline
                  preload="metadata"
                  poster={videoPosterSrc || undefined}
                  src={videoSrc}
                />
              ) : (
                <div className="muted-text">
                  {cachedPreview?.loading
                    ? t("loadingVideoPreview")
                    : cachedPreview?.reason ||
                      cachedPreview?.error ||
                      t("videoTooLargeHint")}
                </div>
              )
            ) : isAudio ? (
              audioSrc ? (
                <audio controls preload="metadata" src={audioSrc} />
              ) : (
                <div className="muted-text">
                  {cachedPreview?.loading ? t("loading") : t("unsupportedPreview")}
                </div>
              )
            ) : (
              <div className="muted-text">{t("unsupportedPreview")}</div>
            )}
          </div>

          <div className="lightbox-meta-card">
            {job?.prompt ? (
              <div className="lightbox-prompt-text">{job.prompt}</div>
            ) : null}
            {job?.optimizedPrompt ? (
              <div className="job-subprompt">
                {t("executedPromptPrefix")}
                {job.optimizedPrompt}
              </div>
            ) : null}
            {job ? (
              <div className="lightbox-param-tags">
                {job.mode ? (
                  <span className="badge badge-muted">
                    {job.mode === "video" ? t("modeVideo") : t("modeImage")}
                  </span>
                ) : null}
                {job.model ? (
                  <span className="badge badge-muted">{job.model}</span>
                ) : null}
                {job.aspectRatio ? (
                  <span className="badge badge-muted tabular-nums">{job.aspectRatio}</span>
                ) : null}
                {job.mode === "image" &&
                supportsImageResolution(job.model || "") &&
                job.resolution ? (
                  <span className="badge badge-muted">
                    {job.resolution.toUpperCase()}
                  </span>
                ) : null}
                {job.mode === "image" && thinkingLabel ? (
                  <span className="badge badge-muted">
                    {t("thinkingPrefix")}
                    {thinkingLabel}
                  </span>
                ) : null}
                {job.mode === "video" && job.videoMode ? (
                  <span className="badge badge-muted">
                    {job.videoMode === "ingredients" ? t("videoIngredients") : t("videoFrames")}
                  </span>
                ) : null}
                {job.mode === "video" &&
                supportsVideoResolution(job.model || "") &&
                job.resolution ? (
                  <span className="badge badge-muted">{job.resolution}</span>
                ) : null}
                {job.mode === "video" &&
                getVideoDurationControlKind(job.model || "") !== "none" &&
                job.duration ? (
                  <span className="badge badge-muted tabular-nums">{job.duration}s</span>
                ) : null}
                {typeof job.creditsCost === "number" && job.creditsCost > 0 ? (
                  <span className="badge badge-muted tabular-nums">
                    <Sparkles size={11} strokeWidth={1.75} aria-hidden="true" />
                    <span>
                      {job.creditsCost} {t("creditsUnit")}
                    </span>
                  </span>
                ) : null}
                {job.createdAt ? (
                  <span className="badge badge-muted tabular-nums">
                    {formatTime(job.createdAt)}
                  </span>
                ) : null}
              </div>
            ) : null}

            <div className="muted-text" style={{ fontFamily: "var(--mono)" }}>
              {media.path}
            </div>

            <div className="lightbox-save-field">
              <label className="lightbox-save-label" htmlFor="lightbox-save-copy-input">
                {t("saveCopyLabel")}
              </label>
              <div className="save-copy-box">
                <input
                  type="text"
                  id="lightbox-save-copy-input"
                  placeholder={t("saveCopyPlaceholder")}
                  value={saveCopyDraft}
                  onChange={(e) => onChangeSaveCopyDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onSaveCopy(media.path, saveCopyDraft);
                    }
                  }}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="lightbox-footer">
          <button
            className="btn btn-sm btn-danger"
            id="btn-lightbox-delete"
            type="button"
            disabled={Boolean(deletingMode)}
            onClick={() => onRequestDelete(media.path, media.jobId)}
          >
            {deletingMode ? (
              <>
                <Loader2 size={13} strokeWidth={2} className="is-spinning" aria-hidden="true" />
                <span>
                  {deletingMode === "remote" ? t("deletingRemoteMedia") : t("deletingMedia")}
                </span>
              </>
            ) : (
              t("delete")
            )}
          </button>

          <div className="lightbox-footer-actions">
            {job ? (
              <button
                className="btn btn-sm"
                id="btn-lightbox-reuse"
                type="button"
                onClick={() => {
                  skipRestoreRef.current = true;
                  onReuseJob(job.id);
                }}
              >
                {t("reuseParams")}
              </button>
            ) : null}

            {isImage && media.exists !== false ? (
              <>
                <button
                  className="btn btn-sm"
                  id="btn-lightbox-set-ref"
                  type="button"
                  onClick={() => {
                    skipRestoreRef.current = true;
                    onSetRef(media.path);
                  }}
                >
                  {t("addToPrompt")}
                </button>
                <button
                  className="btn btn-sm"
                  id="btn-lightbox-set-end-frame"
                  type="button"
                  onClick={() => {
                    skipRestoreRef.current = true;
                    onSetEndFrame(media.path);
                  }}
                >
                  {t("setAsEndFrame")}
                </button>
              </>
            ) : null}

            <button
              className="btn btn-sm"
              data-open-path={media.path}
              type="button"
              onClick={() => onOpenInSidePane(media.path)}
            >
              {t("openInSidePane")}
            </button>

            <button
              className="btn btn-sm btn-primary"
              id="btn-lightbox-save-copy"
              type="button"
              onClick={() => {
                if (saveCopyDraft.trim()) {
                  onSaveCopy(media.path, saveCopyDraft);
                } else {
                  onOpenDownloadBrowser(media.path);
                }
              }}
            >
              {t("download")}
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
};
