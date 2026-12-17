import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Film, Mic, Music, Play, Upload, X } from "lucide-react";
import { useI18n } from "../../../lib/i18n";
import { basenameOf, resolveVideoPosterSrc } from "../../../lib/studio-utils";
import type { TtsLipsyncNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { ThemedSelect } from "../../ui/themed-select";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const TtsLipsyncNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {}) as Partial<TtsLipsyncNodeConfig>;
  const voicePreset = typeof cfg.voicePreset === "string" && cfg.voicePreset ? cfg.voicePreset : "default";
  const speed = Math.max(0.5, Math.min(2.0, Number(cfg.speed ?? 1.0)));
  const refAudioPath = typeof cfg.refAudioPath === "string" ? cfg.refAudioPath.trim() : "";
  const refAudioPlaceholder =
    typeof cfg.refAudioPlaceholderFilename === "string" ? cfg.refAudioPlaceholderFilename : "";
  const seedVal = cfg.seed === null || cfg.seed === undefined ? "" : String(cfg.seed);
  const refInputId = `wf-lipsync-ref-${id}`;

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
      nodeType="tts_lipsync"
      title={t("wfNodeTtsLipsync")}
      label={data?.label}
      selected={selected}
      icon={<Mic size={13} strokeWidth={2} />}
      inputs={[
        { id: "video", label: t("wfPortVideo"), portType: "video" },
        { id: "script", label: t("wfPortScript"), portType: "text" },
        { id: "refAudio", label: t("wfPortRefAudio"), portType: "audio" },
      ]}
      outputs={[{ id: "video", label: t("wfPortVideo"), portType: "video" }]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-field">
          <label>{t("wfPortScript")}</label>
          <textarea
            className="wf-textarea nodrag nopan nowheel"
            rows={3}
            value={cfg.text || ""}
            placeholder={t("wfLipsyncTextPlaceholder")}
            disabled={runtime.isPreset}
            onWheel={(e) => e.stopPropagation()}
            onChange={(e) => {
              const val = e.target.value;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, text: val }));
            }}
          />
        </div>

        <div className="wf-field-row-2">
          <div className="wf-field">
            <label>{t("wfLipsyncVoicePresetLabel")}</label>
            <ThemedSelect
              value={voicePreset}
              ariaLabel={t("wfLipsyncVoicePresetLabel")}
              disabled={runtime.isPreset}
              options={[
                { value: "default", label: "Default" },
                { value: "female_warm", label: "Female Warm" },
                { value: "female_bright", label: "Female Bright" },
                { value: "male_calm", label: "Male Calm" },
                { value: "male_deep", label: "Male Deep" },
              ]}
              onChange={(val) =>
                runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, voicePreset: val }))
              }
            />
          </div>

          <div className="wf-field">
            <label>{t("wfSeedLabel")}</label>
            <input
              type="number"
              className="wf-input-sm"
              value={seedVal}
              placeholder={t("wfSeedPlaceholder")}
              disabled={runtime.isPreset}
              onChange={(e) => {
                const raw = e.target.value.trim();
                const parsed = raw === "" ? null : Math.trunc(Number(raw));
                runtime.onUpdateNodeConfig(id, (prev) => ({
                  ...prev,
                  seed: parsed !== null && Number.isFinite(parsed) ? parsed : null,
                }));
              }}
            />
          </div>
        </div>

        <div className="wf-field">
          <div className="row-between">
            <label>{t("wfLipsyncSpeedLabel")}</label>
            <span className="wf-mini-label tabular-nums">{speed.toFixed(1)}x</span>
          </div>
          <input
            type="range"
            className="flow-range-slider"
            min={0.5}
            max={2.0}
            step={0.1}
            value={speed}
            disabled={runtime.isPreset}
            aria-label={t("wfLipsyncSpeedLabel")}
            onChange={(e) => {
              const nextSpeed = Math.max(
                0.5,
                Math.min(2.0, Math.round((Number(e.target.value) || 1.0) * 10) / 10)
              );
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, speed: nextSpeed }));
            }}
          />
        </div>

        <div className="wf-field">
          <div className="row-between">
            <label>{t("wfLipsyncRefAudioLabel")}</label>
            <label
              htmlFor={refInputId}
              className="btn btn-xs"
              style={
                runtime.isPreset || runtime.busyUpload
                  ? { opacity: 0.5, pointerEvents: "none" }
                  : undefined
              }
            >
              <Upload size={11} strokeWidth={2} aria-hidden="true" />
              <span>{t("wfLipsyncUploadAudio")}</span>
            </label>
            <input
              id={refInputId}
              className="hidden-file-input"
              type="file"
              accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac"
              disabled={runtime.isPreset || runtime.busyUpload}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) {
                  runtime.onUploadMediaToNode(id, file);
                }
              }}
            />
          </div>

          {refAudioPath ? (
            <div className="wf-concat-slot-row" title={refAudioPath}>
              <Music size={11} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0 }} />
              <span className="wf-concat-slot-name">{basenameOf(refAudioPath)}</span>
              <button
                type="button"
                className="wf-slot-icon-btn is-danger"
                title={t("wfConcatBgmClear")}
                aria-label={t("wfConcatBgmClear")}
                disabled={runtime.isPreset}
                onClick={() =>
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, refAudioPath: "" }))
                }
              >
                <X size={11} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          ) : refAudioPlaceholder ? (
            <div className="wf-mini-hint">
              {t("wfMediaPlaceholderHint", { names: refAudioPlaceholder })}
            </div>
          ) : null}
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
