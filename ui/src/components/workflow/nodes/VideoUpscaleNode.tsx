import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Film, Play, Sparkles } from "lucide-react";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import { basenameOf, resolveVideoPosterSrc } from "../../../lib/studio-utils";
import type { VideoUpscaleNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const VideoUpscaleNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {}) as Partial<VideoUpscaleNodeConfig>;
  const scale: 2 | 4 = cfg.scale === 4 ? 4 : 2;
  const modelPreset: "general" | "anime" = cfg.modelPreset === "anime" ? "anime" : "general";
  const targetFps: "keep" | "24" | "30" | "60" =
    cfg.targetFps === "24" || cfg.targetFps === "30" || cfg.targetFps === "60"
      ? cfg.targetFps
      : "keep";
  const interpolator: "rife" | "minterpolate" =
    cfg.interpolator === "minterpolate" ? "minterpolate" : "rife";
  const denoise = Math.max(0, Math.min(1, Number(cfg.denoise ?? 0.3)));

  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const outVideo = typeof nodeState?.outputs?.video === "string" ? nodeState.outputs.video : "";

  React.useEffect(() => {
    if (outVideo) {
      runtime.onEnsurePreview(outVideo, false);
    }
  }, [outVideo, runtime]);

  const videoPreview = outVideo ? runtime.previewCache[outVideo] : undefined;
  const videoPosterSrc = resolveVideoPosterSrc(videoPreview);

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="video_upscale"
      title={t("wfNodeVideoUpscale")}
      label={data?.label}
      selected={selected}
      icon={<Sparkles size={13} strokeWidth={2} />}
      inputs={[{ id: "video", label: t("wfPortVideo"), portType: "video" }]}
      outputs={[{ id: "video", label: t("wfPortVideo"), portType: "video" }]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-field">
          <label>{t("wfUpscaleModelLabel")}</label>
          <div className="wf-seg-row" role="group" aria-label={t("wfUpscaleModelLabel")}>
            {(
              [
                { id: "general", label: t("wfUpscaleModelGeneral") },
                { id: "anime", label: t("wfUpscaleModelAnime") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={runtime.isPreset}
                className={cn("wf-seg-btn", modelPreset === opt.id && "active")}
                onClick={() =>
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, modelPreset: opt.id }))
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="wf-field">
          <label>{t("wfUpscaleScaleLabel")}</label>
          <div className="wf-seg-row" role="group" aria-label={t("wfUpscaleScaleLabel")}>
            {([2, 4] as const).map((s) => (
              <button
                key={s}
                type="button"
                disabled={runtime.isPreset}
                className={cn("wf-seg-btn", scale === s && "active")}
                onClick={() => runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, scale: s }))}
              >
                {s}x
              </button>
            ))}
          </div>
        </div>

        <div className="wf-field">
          <label>{t("wfUpscaleFpsLabel")}</label>
          <div className="wf-seg-row" role="group" aria-label={t("wfUpscaleFpsLabel")}>
            {(
              [
                { id: "keep", label: t("wfUpscaleFpsKeep") },
                { id: "24", label: t("wfUpscaleFps24") },
                { id: "30", label: t("wfUpscaleFps30") },
                { id: "60", label: t("wfUpscaleFps60") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={runtime.isPreset}
                className={cn("wf-seg-btn", targetFps === opt.id && "active")}
                onClick={() =>
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, targetFps: opt.id }))
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {targetFps !== "keep" ? (
          <div className="wf-field">
            <label>{t("wfUpscaleInterpLabel")}</label>
            <div className="wf-seg-row" role="group" aria-label={t("wfUpscaleInterpLabel")}>
              {(
                [
                  { id: "rife", label: t("wfUpscaleInterpRife") },
                  { id: "minterpolate", label: t("wfUpscaleInterpMinterp") },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={runtime.isPreset}
                  className={cn("wf-seg-btn", interpolator === opt.id && "active")}
                  onClick={() =>
                    runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, interpolator: opt.id }))
                  }
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {interpolator === "minterpolate" ? (
              <div className="wf-mini-label" style={{ color: "var(--warn, #d97706)", marginTop: 4 }}>
                {t("wfUpscaleFps60Warn")}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="wf-field">
          <div className="row-between">
            <label>{t("wfUpscaleDenoiseLabel")}</label>
            <span className="wf-mini-label tabular-nums">{denoise.toFixed(2)}</span>
          </div>
          <input
            type="range"
            className="flow-range-slider"
            min={0}
            max={1}
            step={0.05}
            value={denoise}
            disabled={runtime.isPreset}
            aria-label={t("wfUpscaleDenoiseLabel")}
            onChange={(e) => {
              const nextVal = Math.max(0, Math.min(1, Number(e.target.value) || 0));
              runtime.onUpdateNodeConfig(id, (prev) => ({
                ...prev,
                denoise: Math.round(nextVal * 100) / 100,
              }));
            }}
          />
        </div>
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
        </div>
      ) : null}
    </WorkflowNodeShell>
  );
};
