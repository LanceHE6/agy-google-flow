import * as React from "react";
import { motion } from "motion/react";
import { Plus, Upload, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { basenameOf, isSafeDataUrl } from "../../lib/studio-utils";
import type { DraftState, MediaPreviewEntry } from "../../lib/studio-types";
import { useI18n } from "../../lib/i18n";

export interface RefsPopoverProps {
  draft: DraftState;
  busyUpload: boolean;
  previewCache: Record<string, MediaPreviewEntry>;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onUploadFile: (file: File, target: "ref" | "endFrame") => void;
  onChangeRefPathInput: (val: string) => void;
  onAddRefPath: () => void;
  onRemoveRefPath: (index: number) => void;
  onChangeEndFramePath: (val: string) => void;
  onCommitEndFramePath: () => void;
  onClearEndFrame: () => void;
}

export const RefsPopover: React.FC<RefsPopoverProps> = ({
  draft,
  busyUpload,
  previewCache,
  popoverRef,
  onClose,
  onUploadFile,
  onChangeRefPathInput,
  onAddRefPath,
  onRemoveRefPath,
  onChangeEndFramePath,
  onCommitEndFramePath,
  onClearEndFrame,
}) => {
  const { t } = useI18n();
  const blurTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (blurTimerRef.current) {
        clearTimeout(blurTimerRef.current);
      }
    };
  }, []);

  const isVideo = draft.mode === "video";
  const isFramesMode = isVideo && (draft.videoMode === "frames" || Boolean(draft.endFramePath.trim()));
  const hasEndFrame = isVideo && Boolean(draft.endFramePath.trim());
  const lockExtraRefs = hasEndFrame && draft.referenceImagePaths.length >= 1;

  const panelTitle = isVideo
    ? isFramesMode
      ? t("refsTitleFrames")
      : t("refsTitleIngredients")
    : t("refsTitleImages");

  const refLabel = isVideo
    ? hasEndFrame || isFramesMode
      ? t("refLabelStart")
      : t("refLabelIngredients")
    : t("refLabelImages");

  return (
    <motion.div
      ref={popoverRef}
      className="composer-popover"
      id="composer-popover"
      role="dialog"
      aria-label={panelTitle}
      initial={{ opacity: 0, y: 6, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.15, ease: "easeOut" }}
    >
      <div className="popover-header">
        <h3 className="popover-title">{panelTitle}</h3>
        <button
          className="popover-close-btn"
          id="btn-close-popover"
          type="button"
          title={t("closePanel")}
          aria-label={t("closePanel")}
          onClick={onClose}
        >
          <X size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="ref-manager">
        {hasEndFrame ? <div className="frames-hint">{t("framesLockHint")}</div> : null}

        <div className="field">
          <label htmlFor="ref-path-input">{refLabel}</label>
          <div className="file-upload-row">
            <label
              className={cn("btn btn-xs", (lockExtraRefs || busyUpload) && "disabled")}
              htmlFor="ref-file-input"
              style={
                lockExtraRefs || busyUpload
                  ? { pointerEvents: "none", opacity: 0.5 }
                  : undefined
              }
            >
              <Upload size={11} strokeWidth={1.75} aria-hidden="true" />
              <span>{busyUpload ? t("uploading") : t("chooseLocalImage")}</span>
            </label>
            <input
              id="ref-file-input"
              className="hidden-file-input"
              type="file"
              accept="image/*"
              disabled={lockExtraRefs || busyUpload}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUploadFile(file, "ref");
                e.target.value = "";
              }}
            />
            <span className="muted-text">{t("supportedImageFormats")}</span>
          </div>

          <div className="ref-input-row">
            <input
              id="ref-path-input"
              type="text"
              placeholder="/path/to/reference.png"
              value={draft.refPathInput}
              disabled={lockExtraRefs}
              onChange={(e) => onChangeRefPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  onAddRefPath();
                }
              }}
            />
            <button
              className="btn btn-sm"
              id="btn-add-ref"
              type="button"
              disabled={lockExtraRefs}
              onClick={onAddRefPath}
            >
              <Plus size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>{t("addBtn")}</span>
            </button>
          </div>
        </div>

        {draft.referenceImagePaths.length > 0 ? (
          <div className="chip-list">
            {draft.referenceImagePaths.map((p, idx) => {
              const cached = previewCache[p];
              const prefix = (hasEndFrame || isFramesMode) && idx === 0 ? t("startFramePrefix") : "";
              const name = basenameOf(p);
              return (
                <span key={p} className="chip" title={p}>
                  {cached?.previewable && isSafeDataUrl(cached.dataUrl) ? (
                    <img className="chip-thumb" src={cached.dataUrl} alt={name} />
                  ) : null}
                  <span className="chip-text">
                    {prefix}
                    {name}
                  </span>
                  <button
                    className="chip-remove"
                    data-remove-ref={idx}
                    type="button"
                    aria-label={t("removeRefLabel")}
                    onClick={() => onRemoveRefPath(idx)}
                  >
                    <X size={11} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </span>
              );
            })}
          </div>
        ) : null}

        {isVideo ? (
          <div className="field">
            <label htmlFor="end-frame-input">{t("endFrameLabel")}</label>
            <div className="file-upload-row">
              <label
                className={cn("btn btn-xs", busyUpload && "disabled")}
                htmlFor="end-frame-file-input"
                style={
                  busyUpload ? { pointerEvents: "none", opacity: 0.5 } : undefined
                }
              >
                <Upload size={11} strokeWidth={1.75} aria-hidden="true" />
                <span>{t("chooseEndFrame")}</span>
              </label>
              <input
                id="end-frame-file-input"
                className="hidden-file-input"
                type="file"
                accept="image/*"
                disabled={busyUpload}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onUploadFile(file, "endFrame");
                  e.target.value = "";
                }}
              />
            </div>
            <div className="ref-input-row">
              <input
                id="end-frame-input"
                type="text"
                placeholder="/path/to/end-frame.png"
                value={draft.endFramePath}
                onChange={(e) => onChangeEndFramePath(e.target.value)}
                onBlur={() => {
                  if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
                  blurTimerRef.current = setTimeout(() => {
                    blurTimerRef.current = null;
                    onCommitEndFramePath();
                  }, 120);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (blurTimerRef.current) {
                      clearTimeout(blurTimerRef.current);
                      blurTimerRef.current = null;
                    }
                    onCommitEndFramePath();
                  }
                }}
              />
              {draft.endFramePath ? (
                <button
                  className="btn btn-xs"
                  id="btn-clear-end-frame"
                  type="button"
                  onClick={onClearEndFrame}
                >
                  {t("clearBtn")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </motion.div>
  );
};
