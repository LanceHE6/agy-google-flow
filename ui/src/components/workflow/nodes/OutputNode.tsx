import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Download, Eye, Film, MonitorPlay, Music, Play } from "lucide-react";
import { useI18n } from "../../../lib/i18n";
import {
  basenameOf,
  resolveImagePreviewSrc,
  resolvePlayableAudioSrc,
  resolveVideoPosterSrc,
} from "../../../lib/studio-utils";
import type { OutputNodeConfig } from "../../../lib/workflow-types";
import {
  isAudioPath,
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
    nodeState?.outputs?.mediaType === "video" ||
    nodeState?.outputs?.mediaType === "image" ||
    nodeState?.outputs?.mediaType === "audio"
      ? nodeState.outputs.mediaType
      : "empty";
  const items = React.useMemo(() => {
    const raw = nodeState?.outputs?.items;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && Boolean(x)) : [];
  }, [nodeState?.outputs?.items]);

  React.useEffect(() => {
    for (const p of items) {
      runtime.onEnsurePreview(p, false);
    }
  }, [items, runtime]);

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
          {mediaType === "audio" || isAudioPath(primaryItem) ? (
            (() => {
              const entry = runtime.previewCache[primaryItem];
              const audioSrc = resolvePlayableAudioSrc(entry);
              return audioSrc ? (
                <audio
                  controls
                  preload="metadata"
                  className="wf-audio-player"
                  src={audioSrc}
                />
              ) : (
                <div className="wf-concat-slot-row" title={primaryItem}>
                  <Music size={12} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0 }} />
                  <span className="wf-concat-slot-name">
                    {t("wfAudioPreviewFallback", { name: basenameOf(primaryItem) })}
                  </span>
                </div>
              );
            })()
          ) : mediaType === "video" || isVideoPath(primaryItem) ? (
            (() => {
              const entry = runtime.previewCache[primaryItem];
              const posterSrc = resolveVideoPosterSrc(entry);
              return posterSrc ? (
                <button
                  type="button"
                  className="wf-video-poster-btn"
                  title={primaryItem}
                  aria-label={basenameOf(primaryItem)}
                  onClick={() => runtime.onOpenLightbox(primaryItem)}
                >
                  <img
                    className="wf-video-poster-img"
                    src={posterSrc}
                    alt={basenameOf(primaryItem)}
                  />
                  <span className="wf-video-play-pill" aria-hidden="true">
                    <Play size={14} fill="currentColor" strokeWidth={0} />
                  </span>
                </button>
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
                const imgSrc = resolveImagePreviewSrc(entry);
                const name = basenameOf(p);
                return (
                  <div key={`${p}-${idx}`} className="wf-thumb-tile" title={p}>
                    {imgSrc ? (
                      <img
                        src={imgSrc}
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
