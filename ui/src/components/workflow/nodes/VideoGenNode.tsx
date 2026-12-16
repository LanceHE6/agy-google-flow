import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Clapperboard, Film, Play } from "lucide-react";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import { ThemedSelect } from "../../ui/themed-select";
import {
  basenameOf,
  getModelsForMode,
  getVideoDurationControlKind,
  normalizeDurationForModel,
  resolveVideoPosterSrc,
  supportsVideoResolution,
  VIDEO_RATIOS,
} from "../../../lib/studio-utils";
import type { VideoMode, VideoResolution } from "../../../lib/studio-types";
import type { VideoGenNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const VideoGenNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {}) as Partial<VideoGenNodeConfig>;
  const videoMode: VideoMode = cfg.videoMode === "ingredients" ? "ingredients" : "frames";
  const model = cfg.model || "Omni 1.2 Flash";
  const aspectRatio = cfg.aspectRatio === "9:16" ? "9:16" : "16:9";
  const resolution = (cfg.resolution || "720p") as VideoResolution;
  const duration = Number(cfg.duration || 8);
  const count = Number(cfg.count || 1);
  const autoTranslatePrompt = cfg.autoTranslatePrompt !== false;

  const models = React.useMemo(
    () => getModelsForMode(runtime.modelsState, "video"),
    [runtime.modelsState]
  );

  const showRes = supportsVideoResolution(model);
  const durKind = getVideoDurationControlKind(model);

  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const outVideo = typeof nodeState?.outputs?.video === "string" ? nodeState.outputs.video : "";
  const jobId = typeof nodeState?.outputs?.jobId === "string" ? nodeState.outputs.jobId : nodeState?.jobId;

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
      nodeType="video_gen"
      title={t("wfNodeVideoGen")}
      label={data?.label}
      selected={selected}
      icon={<Clapperboard size={13} strokeWidth={2} />}
      inputs={[
        { id: "prompt", label: t("wfPortPrompt"), portType: "text" },
        {
          id: "startFrame",
          label: t("wfPortStartFrame"),
          portType: "image",
          highlighted: videoMode === "frames",
          dimmed: videoMode !== "frames",
        },
        {
          id: "endFrame",
          label: t("wfPortEndFrame"),
          portType: "image",
          highlighted: videoMode === "frames",
          dimmed: videoMode !== "frames",
        },
        {
          id: "refs",
          label: t("wfPortRefs"),
          portType: "images",
          highlighted: videoMode === "ingredients",
          dimmed: videoMode !== "ingredients",
        },
      ]}
      outputs={[{ id: "video", label: t("wfPortVideo"), portType: "video" }]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-seg-row" role="tablist" aria-label={t("videoRefMode")}>
          <button
            type="button"
            role="tab"
            aria-selected={videoMode === "frames"}
            className={cn("wf-seg-btn", videoMode === "frames" && "active")}
            onClick={() =>
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, videoMode: "frames" }))
            }
          >
            {t("videoFrames")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={videoMode === "ingredients"}
            className={cn("wf-seg-btn", videoMode === "ingredients" && "active")}
            onClick={() =>
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, videoMode: "ingredients" }))
            }
          >
            {t("videoIngredients")}
          </button>
        </div>

        <div className="wf-field">
          <label>{t("genModel")}</label>
          <ThemedSelect
            value={model}
            ariaLabel={t("genModel")}
            options={models.map((m) => ({ value: m.id, label: m.label }))}
            onChange={(nextModel) => {
              const nextDur = Number(normalizeDurationForModel(nextModel, duration));
              runtime.onUpdateNodeConfig(id, (prev) => ({
                ...prev,
                model: nextModel,
                duration: nextDur,
              }));
            }}
          />
        </div>

        <div className="wf-field-row-2">
          <div className="wf-field">
            <label>{t("aspectRatio")}</label>
            <div className="wf-seg-row" role="group" aria-label={t("aspectRatio")}>
              {VIDEO_RATIOS.map((r) => (
                <button
                  key={r.value}
                  type="button"
                  className={cn("wf-seg-btn", aspectRatio === r.value && "active")}
                  onClick={() =>
                    runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, aspectRatio: r.value }))
                  }
                >
                  {r.value}
                </button>
              ))}
            </div>
          </div>

          <div className="wf-field">
            <label>{t("genCount")}</label>
            <div className="wf-seg-row" role="group" aria-label={t("genCount")}>
              {[1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={cn("wf-seg-btn", count === n && "active")}
                  onClick={() => runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, count: n }))}
                >
                  x{n}
                </button>
              ))}
            </div>
          </div>
        </div>

        {showRes ? (
          <div className="wf-field">
            <label>{t("videoRes")}</label>
            <div className="wf-seg-row" role="group" aria-label={t("videoRes")}>
              {(["360p", "720p"] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  className={cn("wf-seg-btn", resolution === r && "active")}
                  onClick={() =>
                    runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, resolution: r }))
                  }
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {durKind === "slider" ? (
          <div className="wf-field">
            <div className="row-between">
              <label>{t("videoDuration")}</label>
              <span className="wf-mini-label tabular-nums">
                {duration} {t("secondsUnit")}
              </span>
            </div>
            <input
              type="range"
              className="flow-range-slider"
              min={3}
              max={15}
              step={1}
              value={duration}
              aria-label={t("videoDuration")}
              onChange={(e) => {
                const nextDur = Math.max(3, Math.min(15, Math.round(Number(e.target.value) || 8)));
                runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, duration: nextDur }));
              }}
            />
          </div>
        ) : null}

        <div className="wf-field">
          <label>{t("wfFallbackPromptLabel")}</label>
          <textarea
            className="wf-textarea nodrag nopan nowheel"
            rows={4}
            value={cfg.prompt || ""}
            placeholder={t("wfPromptTextPlaceholder")}
            onWheel={(e) => e.stopPropagation()}
            onChange={(e) => {
              const val = e.target.value;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, prompt: val }));
            }}
          />
        </div>

        <div className="wf-field">
          <label>{t("wfMusicPromptLabel")}</label>
          <input
            type="text"
            className="wf-input-sm"
            value={cfg.musicPrompt || ""}
            placeholder={t("wfMusicPromptPlaceholder")}
            aria-label={t("wfMusicPromptLabel")}
            onChange={(e) => {
              const val = e.target.value;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, musicPrompt: val }));
            }}
          />
        </div>

        <label className="wf-checkbox-row">
          <input
            type="checkbox"
            checked={autoTranslatePrompt}
            onChange={(e) => {
              const checked = e.target.checked;
              runtime.onUpdateNodeConfig(id, (prev) => ({
                ...prev,
                autoTranslatePrompt: checked,
              }));
            }}
          />
          <span>{t("wfAutoTranslate")}</span>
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
              onClick={() => runtime.onOpenLightbox(outVideo, jobId)}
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
              onClick={() => runtime.onOpenLightbox(outVideo, jobId)}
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
