import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Film, Layers, Play } from "lucide-react";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import { basenameOf, resolveVideoPosterSrc } from "../../../lib/studio-utils";
import type { VideoMattingNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { ThemedSelect } from "../../ui/themed-select";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const VideoMattingNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {}) as Partial<VideoMattingNodeConfig>;
  const mode: "matting" | "pose" = cfg.mode === "pose" ? "pose" : "matting";
  const backgroundColor: "transparent" | "green" | "black" | "white" =
    cfg.backgroundColor === "transparent" ||
    cfg.backgroundColor === "black" ||
    cfg.backgroundColor === "white"
      ? cfg.backgroundColor
      : "green";
  const refineEdges = cfg.refineEdges !== false;

  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const outVideo = typeof nodeState?.outputs?.video === "string" ? nodeState.outputs.video : "";
  const outMask = typeof nodeState?.outputs?.mask === "string" ? nodeState.outputs.mask : "";

  React.useEffect(() => {
    if (outVideo) runtime.onEnsurePreview(outVideo, false);
    if (outMask) runtime.onEnsurePreview(outMask, false);
  }, [outVideo, outMask, runtime]);

  const videoPreview = outVideo ? runtime.previewCache[outVideo] : undefined;
  const videoPosterSrc = resolveVideoPosterSrc(videoPreview);

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="video_matting"
      title={t("wfNodeVideoMatting")}
      label={data?.label}
      selected={selected}
      icon={<Layers size={13} strokeWidth={2} />}
      inputs={[{ id: "video", label: t("wfPortVideo"), portType: "video" }]}
      outputs={[
        { id: "video", label: t("wfPortVideo"), portType: "video" },
        { id: "mask", label: t("wfPortMask"), portType: "video" },
      ]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-field">
          <label>{t("wfMattingModeLabel")}</label>
          <div className="wf-seg-row" role="group" aria-label={t("wfMattingModeLabel")}>
            {(
              [
                { id: "matting", label: t("wfMattingModeMatting") },
                { id: "pose", label: t("wfMattingModePose") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={runtime.isPreset}
                className={cn("wf-seg-btn", mode === opt.id && "active")}
                onClick={() =>
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, mode: opt.id }))
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="wf-field">
          <label>{t("wfMattingBgLabel")}</label>
          <ThemedSelect
            value={backgroundColor}
            ariaLabel={t("wfMattingBgLabel")}
            disabled={runtime.isPreset}
            options={[
              { value: "transparent", label: t("wfMattingBgTransparent") },
              { value: "green", label: t("wfMattingBgGreen") },
              { value: "black", label: t("wfMattingBgBlack") },
              { value: "white", label: t("wfMattingBgWhite") },
            ]}
            onChange={(val) =>
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, backgroundColor: val }))
            }
          />
        </div>

        <label className="wf-checkbox-row">
          <input
            type="checkbox"
            checked={refineEdges}
            disabled={runtime.isPreset}
            onChange={(e) => {
              const checked = e.target.checked;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, refineEdges: checked }));
            }}
          />
          <span>{t("wfMattingRefineEdges")}</span>
        </label>
      </div>

      {outVideo ? (
        <div className="wf-video-preview-box nodrag nopan">
          {videoPosterSrc ? (
            <button
              type="button"
              className="wf-video-poster-btn"
              title={outVideo}
              aria-label={basenameOf(outVideo)}
              onClick={() => runtime.onOpenLightbox(outVideo)}
            >
              <img className="wf-video-poster-img" src={videoPosterSrc} alt={basenameOf(outVideo)} />
              <span className="wf-video-play-pill" aria-hidden="true">
                <Play size={14} fill="currentColor" strokeWidth={0} />
              </span>
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-xs btn-tinted wf-media-filename-btn"
              title={outVideo}
              onClick={() => runtime.onOpenLightbox(outVideo)}
            >
              <Film size={12} strokeWidth={1.85} aria-hidden="true" />
              <span className="wf-media-filename-text">{basenameOf(outVideo)}</span>
            </button>
          )}
          {outMask ? (
            <button
              type="button"
              className="btn btn-xs wf-media-filename-btn"
              title={outMask}
              onClick={() => runtime.onOpenLightbox(outMask)}
            >
              <Film size={11} strokeWidth={1.85} aria-hidden="true" />
              <span className="wf-media-filename-text">
                {t("wfPortMask")}: {basenameOf(outMask)}
              </span>
            </button>
          ) : null}
        </div>
      ) : null}
    </WorkflowNodeShell>
  );
};
