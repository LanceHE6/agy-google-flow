import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { ImagePlus, Images, Plus, Upload, X } from "lucide-react";
import { useI18n } from "../../../lib/i18n";
import { basenameOf, isSafeDataUrl } from "../../../lib/studio-utils";
import type { MediaNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const MediaNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || { mediaPaths: [], mode: "list" }) as MediaNodeConfig;
  const mediaPaths = Array.isArray(cfg.mediaPaths) ? cfg.mediaPaths : [];
  const placeholders = Array.isArray(cfg.placeholderFilenames)
    ? cfg.placeholderFilenames
    : [];
  const [pathDraft, setPathDraft] = React.useState("");
  const fileInputId = `wf-media-upload-${id}`;

  React.useEffect(() => {
    for (const p of mediaPaths) {
      runtime.onEnsurePreview(p, false);
    }
  }, [mediaPaths, runtime]);

  const handleAddPath = () => {
    const clean = pathDraft.trim();
    if (!clean) return;
    runtime.onUpdateNodeConfig(id, (prev) => {
      const existing = Array.isArray(prev.mediaPaths) ? (prev.mediaPaths as string[]) : [];
      if (existing.includes(clean)) return prev;
      return { ...prev, mediaPaths: [...existing, clean] };
    });
    setPathDraft("");
  };

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="media"
      title={t("wfNodeMedia")}
      label={data?.label}
      selected={selected}
      icon={<Images size={13} strokeWidth={2} />}
      outputs={[
        { id: "image", label: t("wfPortImage"), portType: "image" },
        { id: "images", label: t("wfPortImages"), portType: "images" },
      ]}
    >
      <div className="wf-media-toolbar nodrag nopan">
        <label
          htmlFor={fileInputId}
          className="btn btn-xs"
          style={runtime.busyUpload ? { opacity: 0.55, pointerEvents: "none" } : undefined}
        >
          <Upload size={11} strokeWidth={1.85} aria-hidden="true" />
          <span>{runtime.busyUpload ? t("uploading") : t("wfMediaUpload")}</span>
        </label>
        <input
          id={fileInputId}
          className="hidden-file-input"
          type="file"
          accept="image/*"
          disabled={runtime.busyUpload}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) runtime.onUploadMediaToNode(id, file);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          className="btn btn-xs btn-tinted"
          data-wf-gallery-picker={id}
          onClick={() => runtime.onOpenGalleryPicker(id)}
        >
          <ImagePlus size={11} strokeWidth={1.85} aria-hidden="true" />
          <span>{t("wfMediaPickGallery")}</span>
        </button>
      </div>

      <div className="wf-inline-input-row nodrag nopan">
        <input
          type="text"
          value={pathDraft}
          placeholder={t("wfMediaPathPlaceholder")}
          onChange={(e) => setPathDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleAddPath();
            }
          }}
        />
        <button
          type="button"
          className="btn btn-xs"
          aria-label={t("addBtn")}
          onClick={handleAddPath}
        >
          <Plus size={12} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>

      {mediaPaths.length > 0 ? (
        <div className="wf-thumb-grid nodrag nopan">
          {mediaPaths.map((p, idx) => {
            const entry = runtime.previewCache[p];
            const name = basenameOf(p);
            return (
              <div key={`${p}-${idx}`} className="wf-thumb-tile" title={p}>
                {entry?.previewable && isSafeDataUrl(entry.dataUrl) ? (
                  <img
                    src={entry.dataUrl}
                    alt={name}
                    onClick={() => runtime.onOpenLightbox(p)}
                  />
                ) : (
                  <span className="wf-thumb-fallback">{name}</span>
                )}
                <button
                  type="button"
                  className="wf-thumb-remove"
                  aria-label={t("removeRefLabel")}
                  onClick={() => {
                    runtime.onUpdateNodeConfig(id, (prev) => {
                      const existing = Array.isArray(prev.mediaPaths)
                        ? (prev.mediaPaths as string[])
                        : [];
                      return {
                        ...prev,
                        mediaPaths: existing.filter((_, i) => i !== idx),
                      };
                    });
                  }}
                >
                  <X size={10} strokeWidth={2.2} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      ) : placeholders.length > 0 ? (
        <div className="wf-mini-hint">
          {t("wfMediaPlaceholderHint", { names: placeholders.join(", ") })}
        </div>
      ) : (
        <div className="wf-mini-hint">{t("wfMediaEmpty")}</div>
      )}
    </WorkflowNodeShell>
  );
};
