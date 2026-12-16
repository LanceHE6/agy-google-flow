import * as React from "react";
import { Check, Image as ImageIcon, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { basenameOf, isSafeDataUrl } from "../../lib/studio-utils";
import type { Job, MediaPreviewEntry } from "../../lib/studio-types";
import { Dialog } from "../ui/dialog";

export interface WorkflowGalleryPickerModalProps {
  open: boolean;
  jobs: Job[];
  previewCache: Record<string, MediaPreviewEntry>;
  initialSelectedPaths?: string[];
  onEnsurePreview: (filePath: string, isVideo?: boolean) => void;
  onClose: () => void;
  onConfirm: (selectedPaths: string[]) => void;
}

export const WorkflowGalleryPickerModal: React.FC<WorkflowGalleryPickerModalProps> = ({
  open,
  jobs,
  previewCache,
  initialSelectedPaths = [],
  onEnsurePreview,
  onClose,
  onConfirm,
}) => {
  const { t } = useI18n();
  const [selected, setSelected] = React.useState<string[]>(initialSelectedPaths);

  React.useEffect(() => {
    if (open) {
      setSelected(initialSelectedPaths);
    }
  }, [open, initialSelectedPaths]);

  const imageItems = React.useMemo(() => {
    const items: Array<{ path: string; filename: string; prompt: string }> = [];
    const seen = new Set<string>();
    for (const job of jobs || []) {
      for (const out of job.outputs || []) {
        if (!out?.path || out.exists === false || seen.has(out.path)) continue;
        const isImg =
          Boolean(out.mimeType?.startsWith("image/")) ||
          (!out.mimeType && job.mode === "image");
        if (!isImg) continue;
        seen.add(out.path);
        items.push({
          path: out.path,
          filename: out.filename || basenameOf(out.path),
          prompt: job.prompt || "",
        });
      }
    }
    return items;
  }, [jobs]);

  React.useEffect(() => {
    if (!open) return;
    for (const item of imageItems) {
      onEnsurePreview(item.path, false);
    }
  }, [open, imageItems, onEnsurePreview]);

  const togglePath = (filePath: string) => {
    setSelected((prev) =>
      prev.includes(filePath) ? prev.filter((p) => p !== filePath) : [...prev, filePath]
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      backdropId="wf-gallery-picker-backdrop"
      modalId="wf-gallery-picker-modal"
      topLayer
      zIndex={115}
      className="wf-gallery-picker-dialog"
      ariaLabel={t("wfGalleryPickerTitle")}
    >
      <div className="modal-header">
        <h2 className="modal-title">{t("wfGalleryPickerTitle")}</h2>
        <button
          className="modal-close-btn"
          id="btn-close-wf-gallery-picker"
          type="button"
          title={t("close")}
          aria-label={t("close")}
          onClick={onClose}
        >
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-body">
        {imageItems.length === 0 ? (
          <div className="empty-state">{t("wfGalleryPickerEmpty")}</div>
        ) : (
          <div className="wf-gallery-picker-grid">
            {imageItems.map((item) => {
              const entry = previewCache[item.path];
              const isChosen = selected.includes(item.path);
              return (
                <button
                  key={item.path}
                  type="button"
                  className={cn("wf-gallery-picker-item", isChosen && "is-chosen")}
                  data-gallery-pick-path={item.path}
                  title={item.prompt || item.filename}
                  onClick={() => togglePath(item.path)}
                >
                  {entry?.previewable && isSafeDataUrl(entry.dataUrl) ? (
                    <img src={entry.dataUrl} alt={item.filename} />
                  ) : (
                    <div className="wf-gallery-picker-fallback">
                      <ImageIcon size={16} strokeWidth={1.75} />
                      <span>{item.filename}</span>
                    </div>
                  )}
                  <span className={cn("wf-picker-check", isChosen && "checked")}>
                    {isChosen ? <Check size={10} strokeWidth={2.5} aria-hidden="true" /> : null}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="modal-footer">
        <button type="button" className="btn btn-sm" onClick={onClose}>
          {t("cancel")}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          id="btn-wf-gallery-picker-apply"
          disabled={selected.length === 0}
          onClick={() => {
            onConfirm(selected);
            onClose();
          }}
        >
          {t("wfGalleryPickerApply", { n: selected.length })}
        </button>
      </div>
    </Dialog>
  );
};
