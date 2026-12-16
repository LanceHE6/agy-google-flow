import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Download, Eye, Film, MonitorPlay } from "lucide-react";
import { useI18n } from "../../../lib/i18n";
import { basenameOf, isSafeDataUrl } from "../../../lib/studio-utils";
import type { OutputNodeConfig } from "../../../lib/workflow-types";
import {
  isVideoPath,
  type RfWorkflowNode,
  useWorkflowRuntime,
} from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const OutputNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || { label: "" }) as OutputNodeConfig;

  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const mediaType =
    nodeState?.outputs?.mediaType === "video" || nodeState?.outputs?.mediaType === "image"
      ? nodeState.outputs.mediaType
      : "empty";
  const items = React.useMemo(() => {
    const raw = nodeState?.outputs?.items;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && Boolean(x)) : [];
  }, [nodeState?.outputs?.items]);

  React.useEffect(() => {
    for (const p of items) {
      runtime.onEnsurePreview(p, mediaType === "video" || isVideoPath(p));
    }
  }, [items, mediaType, runtime]);

  const primaryItem = items[0] || "";

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="output"
      title={t("wfNodeOutput")}
      label={cfg.label || data?.label}
      selected={selected}
      icon={<MonitorPlay size={13} strokeWidth={2} />}
      inputs={[{ id: "media", label: t("wfPortMedia"), portType: "media" }]}
    >
      <input
        type="text"
        className="wf-input-sm nodrag nopan"
        value={cfg.label || ""}
        placeholder={t("wfOutputLabelPlaceholder")}
        aria-label={t("wfOutputLabelPlaceholder")}
        onChange={(e) => {
          const val = e.target.value;
          runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, label: val }));
        }}
      />

      {items.length > 0 ? (
        <div className="wf-output-preview nodrag nopan">
          {mediaType === "video" || isVideoPath(primaryItem) ? (
            (() => {
              const entry = runtime.previewCache[primaryItem];
              return entry?.previewable && isSafeDataUrl(entry.dataUrl) ? (
                <video
                  className="wf-video-player"
                  controls
                  playsInline
                  preload="metadata"
                  src={entry.dataUrl}
                />
              ) : (
                <button
                  type="button"
                  className="btn btn-xs btn-tinted wf-media-filename-btn"
                  title={primaryItem}
                  onClick={() => runtime.onOpenLightbox(primaryItem)}
                >
                  <Film size={12} strokeWidth={1.85} aria-hidden="true" />
                  <span className="wf-media-filename-text">{basenameOf(primaryItem)}</span>
                </button>
              );
            })()
          ) : (
            <div className="wf-thumb-grid">
              {items.map((p, idx) => {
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
                      <button
                        type="button"
                        className="wf-thumb-fallback-btn"
                        onClick={() => runtime.onOpenLightbox(p)}
                      >
                        {name}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="wf-output-actions">
            <button
              type="button"
              className="btn btn-xs"
              data-output-preview={id}
              onClick={() => runtime.onOpenLightbox(primaryItem)}
            >
              <Eye size={11} strokeWidth={1.85} aria-hidden="true" />
              <span>{t("wfOutputOpenLightbox")}</span>
            </button>
            <button
              type="button"
              className="btn btn-xs btn-tinted"
              data-output-save={id}
              onClick={() => runtime.onSaveMediaCopy(primaryItem)}
            >
              <Download size={11} strokeWidth={1.85} aria-hidden="true" />
              <span>{t("wfOutputSaveAs")}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="wf-mini-hint">{t("wfOutputEmpty")}</div>
      )}
    </WorkflowNodeShell>
  );
};
