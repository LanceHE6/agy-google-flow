import * as React from "react";
import { useNodeConnections, type NodeProps } from "@xyflow/react";
import { ArrowDown, ArrowUp, Download, Eye, FileText, Film, Music, Plus, Trash2, Upload, X } from "lucide-react";
import { useI18n } from "../../../lib/i18n";
import { basenameOf } from "../../../lib/studio-utils";
import type { VideoConcatNodeConfig, VideoConcatTransition } from "../../../lib/workflow-types";
import {
  MAX_VIDEO_CONCAT_SLOTS,
  normalizeVideoConcatSlots,
  type RfWorkflowNode,
  useWorkflowRuntime,
} from "../../../lib/workflow-utils";
import { ThemedSelect } from "../../ui/themed-select";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

function nextSlotId(existing: string[]): string {
  const used = new Set(existing);
  let idx = existing.length + 1;
  while (used.has(`clip_${idx}`)) {
    idx += 1;
  }
  return `clip_${idx}`;
}

function slotDisplayNumber(slotId: string, fallbackIndex: number): number {
  const match = /^clip_(\d+)$/i.exec(String(slotId || "").trim());
  if (match) {
    const num = Number(match[1]);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return fallbackIndex + 1;
}

export const VideoConcatNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {
    slots: ["clip_1", "clip_2"],
    transition: "none",
    transitionDuration: 0.5,
  }) as VideoConcatNodeConfig;

  const slots = React.useMemo(() => normalizeVideoConcatSlots(cfg.slots), [cfg.slots]);
  const transition: VideoConcatTransition =
    cfg.transition === "fade" || cfg.transition === "fadeblack" ? cfg.transition : "none";
  const transitionDuration = Math.max(
    0.2,
    Math.min(2.0, Math.round(Number(cfg.transitionDuration ?? 0.5) * 10) / 10)
  );
  const bgmPath = typeof cfg.bgmPath === "string" ? cfg.bgmPath.trim() : "";
  const bgmVolume = Math.max(0, Math.min(2, Number(cfg.bgmVolume ?? 0.35)));
  const originalAudioVolume = Math.max(0, Math.min(1, Number(cfg.originalAudioVolume ?? 1.0)));
  const voiceVolume = Math.max(0, Math.min(2, Number(cfg.voiceVolume ?? 1.0)));
  const muteOriginalAudio = Boolean(cfg.muteOriginalAudio);
  const bgmFadeOut = Math.max(0, Math.min(5, Math.round(Number(cfg.bgmFadeOut ?? 1.0) * 10) / 10));
  const loudnessNormalize = Boolean(cfg.loudnessNormalize);
  const bgmDucking = Boolean(cfg.bgmDucking);
  const subtitlePath = typeof cfg.subtitlePath === "string" ? cfg.subtitlePath.trim() : "";
  const subtitleText = typeof cfg.subtitleText === "string" ? cfg.subtitleText : "";
  const hasInlineSubtitles = !subtitlePath && Boolean(subtitleText.trim());
  const bgmInputId = `wf-bgm-input-${id}`;
  const subtitleInputId = `wf-subtitle-input-${id}`;

  const bgmConnections = useNodeConnections({
    id,
    handleType: "target",
    handleId: "bgm",
  });
  const voiceConnections = useNodeConnections({
    id,
    handleType: "target",
    handleId: "voice",
  });
  const subtitleConnections = useNodeConnections({
    id,
    handleType: "target",
    handleId: "subtitles",
  });
  const hasWiredBgm = bgmConnections.length > 0;
  const hasWiredVoice = voiceConnections.length > 0;
  const hasWiredSubtitles = subtitleConnections.length > 0;
  const hasAnyBgm = Boolean(bgmPath) || hasWiredBgm;
  const hasAnyDialogueAudio = !muteOriginalAudio || hasWiredVoice;

  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const outputVideoPath =
    typeof nodeState?.outputs?.video === "string" ? nodeState.outputs.video : "";

  const moveSlot = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= slots.length) return;
    const next = [...slots];
    [next[index], next[target]] = [next[target], next[index]];
    runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, slots: next }));
  };

  const removeSlot = (index: number) => {
    if (slots.length <= 2) return;
    const next = slots.filter((_, i) => i !== index);
    runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, slots: next }));
  };

  const addSlot = () => {
    if (slots.length >= MAX_VIDEO_CONCAT_SLOTS) return;
    const next = [...slots, nextSlotId(slots)];
    runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, slots: next }));
  };

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="video_concat"
      title={t("wfNodeVideoConcat")}
      label={data?.label}
      selected={selected}
      icon={<Film size={13} strokeWidth={2} />}
      inputs={[
        ...slots.map((slotId, idx) => ({
          id: slotId,
          label: t("wfConcatClipLabel", { n: slotDisplayNumber(slotId, idx) }),
          portType: "video" as const,
        })),
        { id: "voice", label: t("wfPortVoice"), portType: "audio" as const },
        { id: "bgm", label: t("wfPortBgm"), portType: "audio" as const },
        { id: "subtitles", label: t("wfPortSubtitles"), portType: "text" as const },
      ]}
      outputs={[{ id: "video", label: t("wfPortVideo"), portType: "video" }]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-field">
          <div className="row-between">
            <label>{t("wfConcatClipsLabel")}</label>
            <button
              type="button"
              className="btn btn-xs"
              disabled={runtime.isPreset || slots.length >= MAX_VIDEO_CONCAT_SLOTS}
              onClick={addSlot}
            >
              <Plus size={11} strokeWidth={2} aria-hidden="true" />
              <span>{t("wfConcatAddClip")}</span>
            </button>
          </div>
          <div className="wf-concat-slot-list">
            {slots.map((slotId, idx) => (
              <div key={slotId} className="wf-concat-slot-row">
                <span className="wf-concat-slot-name">
                  {t("wfConcatClipLabel", { n: slotDisplayNumber(slotId, idx) })}
                </span>
                <div className="wf-concat-slot-actions">
                  <button
                    type="button"
                    className="wf-slot-icon-btn"
                    disabled={runtime.isPreset || idx === 0}
                    aria-label="Move up"
                    onClick={() => moveSlot(idx, -1)}
                  >
                    <ArrowUp size={11} strokeWidth={2} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="wf-slot-icon-btn"
                    disabled={runtime.isPreset || idx === slots.length - 1}
                    aria-label="Move down"
                    onClick={() => moveSlot(idx, 1)}
                  >
                    <ArrowDown size={11} strokeWidth={2} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="wf-slot-icon-btn is-danger"
                    disabled={runtime.isPreset || slots.length <= 2}
                    aria-label="Remove clip"
                    onClick={() => removeSlot(idx)}
                  >
                    <Trash2 size={11} strokeWidth={2} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="wf-field">
          <label>{t("wfConcatTransition")}</label>
          <ThemedSelect
            value={transition}
            ariaLabel={t("wfConcatTransition")}
            disabled={runtime.isPreset}
            options={[
              { value: "none", label: t("wfConcatTransitionNone") },
              { value: "fade", label: t("wfConcatTransitionFade") },
              { value: "fadeblack", label: t("wfConcatTransitionFadeBlack") },
            ]}
            onChange={(val) => {
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, transition: val }));
            }}
          />
        </div>

        {transition !== "none" ? (
          <div className="wf-field">
            <div className="row-between">
              <label>{t("wfConcatDuration")}</label>
              <span className="wf-mini-label tabular-nums">{transitionDuration.toFixed(1)}s</span>
            </div>
            <input
              type="range"
              className="flow-range-slider"
              min={0.2}
              max={2.0}
              step={0.1}
              value={transitionDuration}
              disabled={runtime.isPreset}
              aria-label={t("wfConcatDuration")}
              onChange={(e) => {
                const nextDur = Math.max(
                  0.2,
                  Math.min(2.0, Math.round((Number(e.target.value) || 0.5) * 10) / 10)
                );
                runtime.onUpdateNodeConfig(id, (prev) => ({
                  ...prev,
                  transitionDuration: nextDur,
                }));
              }}
            />
          </div>
        ) : null}

        <div className="wf-field">
          <div className="row-between">
            <label>{t("wfConcatBgmLabel")}</label>
            <label
              htmlFor={bgmInputId}
              className="btn btn-xs"
              style={runtime.isPreset || runtime.busyUpload ? { opacity: 0.5, pointerEvents: "none" } : undefined}
            >
              <Upload size={11} strokeWidth={2} aria-hidden="true" />
              <span>{t("wfConcatBgmUpload")}</span>
            </label>
            <input
              id={bgmInputId}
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

          {bgmPath ? (
            <div className="wf-concat-slot-row" title={bgmPath}>
              <Music size={11} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0 }} />
              <span className="wf-concat-slot-name">{basenameOf(bgmPath)}</span>
              <button
                type="button"
                className="wf-slot-icon-btn is-danger"
                title={t("wfConcatBgmClear")}
                aria-label={t("wfConcatBgmClear")}
                disabled={runtime.isPreset}
                onClick={() =>
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, bgmPath: "" }))
                }
              >
                <X size={11} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {hasAnyBgm ? (
            <div className="wf-field-row-2">
              <div className="wf-field">
                <div className="row-between">
                  <label>{t("wfConcatBgmVolume")}</label>
                  <span className="wf-mini-label tabular-nums">{Math.round(bgmVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  className="flow-range-slider"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(bgmVolume * 100)}
                  disabled={runtime.isPreset}
                  aria-label={t("wfConcatBgmVolume")}
                  onChange={(e) => {
                    const nextVol = Math.max(0, Math.min(1, (Number(e.target.value) || 0) / 100));
                    runtime.onUpdateNodeConfig(id, (prev) => ({
                      ...prev,
                      bgmVolume: Math.round(nextVol * 100) / 100,
                    }));
                  }}
                />
              </div>
              <div className="wf-field">
                <div className="row-between">
                  <label>{t("wfConcatBgmFadeOut")}</label>
                  <span className="wf-mini-label tabular-nums">{bgmFadeOut.toFixed(1)}s</span>
                </div>
                <input
                  type="range"
                  className="flow-range-slider"
                  min={0}
                  max={3}
                  step={0.5}
                  value={bgmFadeOut}
                  disabled={runtime.isPreset}
                  aria-label={t("wfConcatBgmFadeOut")}
                  onChange={(e) => {
                    const nextFade = Math.max(0, Math.min(5, Number(e.target.value) || 0));
                    runtime.onUpdateNodeConfig(id, (prev) => ({
                      ...prev,
                      bgmFadeOut: nextFade,
                    }));
                  }}
                />
              </div>
            </div>
          ) : null}

          <label className="wf-checkbox-row">
            <input
              type="checkbox"
              data-wf-concat-field="muteOriginalAudio"
              checked={muteOriginalAudio}
              disabled={runtime.isPreset}
              onChange={(e) => {
                const checked = e.target.checked;
                runtime.onUpdateNodeConfig(id, (prev) => ({
                  ...prev,
                  muteOriginalAudio: checked,
                }));
              }}
            />
            <span>{t("wfConcatMuteOrig")}</span>
          </label>

          {hasWiredVoice ? (
            <div className={!muteOriginalAudio ? "wf-field-row-2" : "wf-field"}>
              <div className="wf-field">
                <div className="row-between">
                  <label>{t("wfConcatVoiceVolume")}</label>
                  <span className="wf-mini-label tabular-nums">{Math.round(voiceVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  className="flow-range-slider"
                  data-wf-concat-field="voiceVolume"
                  min={0}
                  max={200}
                  step={5}
                  value={Math.round(voiceVolume * 100)}
                  disabled={runtime.isPreset}
                  aria-label={t("wfConcatVoiceVolume")}
                  onChange={(e) => {
                    const nextVol = Math.max(0, Math.min(2, (Number(e.target.value) || 0) / 100));
                    runtime.onUpdateNodeConfig(id, (prev) => ({
                      ...prev,
                      voiceVolume: Math.round(nextVol * 100) / 100,
                    }));
                  }}
                />
              </div>
              {!muteOriginalAudio ? (
                <div className="wf-field">
                  <div className="row-between">
                    <label>{t("wfConcatOrigVolume")}</label>
                    <span className="wf-mini-label tabular-nums">
                      {Math.round(originalAudioVolume * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    className="flow-range-slider"
                    data-wf-concat-field="originalAudioVolume"
                    min={0}
                    max={100}
                    step={5}
                    value={Math.round(originalAudioVolume * 100)}
                    disabled={runtime.isPreset}
                    aria-label={t("wfConcatOrigVolume")}
                    onChange={(e) => {
                      const nextVol = Math.max(0, Math.min(1, (Number(e.target.value) || 0) / 100));
                      runtime.onUpdateNodeConfig(id, (prev) => ({
                        ...prev,
                        originalAudioVolume: Math.round(nextVol * 100) / 100,
                      }));
                    }}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {hasAnyDialogueAudio ? (
            <label className="wf-checkbox-row">
              <input
                type="checkbox"
                data-wf-concat-field="loudnessNormalize"
                checked={loudnessNormalize}
                disabled={runtime.isPreset}
                onChange={(e) => {
                  const checked = e.target.checked;
                  runtime.onUpdateNodeConfig(id, (prev) => ({
                    ...prev,
                    loudnessNormalize: checked,
                  }));
                }}
              />
              <span>{t("wfConcatLoudnessNormalize")}</span>
            </label>
          ) : null}

          {hasAnyBgm && hasAnyDialogueAudio ? (
            <label className="wf-checkbox-row">
              <input
                type="checkbox"
                data-wf-concat-field="bgmDucking"
                checked={bgmDucking}
                disabled={runtime.isPreset}
                onChange={(e) => {
                  const checked = e.target.checked;
                  runtime.onUpdateNodeConfig(id, (prev) => ({
                    ...prev,
                    bgmDucking: checked,
                  }));
                }}
              />
              <span>{t("wfConcatBgmDucking")}</span>
            </label>
          ) : null}
        </div>

        <div className="wf-field">
          <div className="row-between">
            <label>{t("wfConcatSubtitlesLabel")}</label>
            {!hasWiredSubtitles && !subtitlePath && !hasInlineSubtitles ? (
              <>
                <label
                  htmlFor={subtitleInputId}
                  className="btn btn-xs"
                  style={
                    runtime.isPreset || runtime.busyUpload
                      ? { opacity: 0.5, pointerEvents: "none" }
                      : undefined
                  }
                >
                  <Upload size={11} strokeWidth={2} aria-hidden="true" />
                  <span>{t("wfConcatSubtitleUpload")}</span>
                </label>
                <input
                  id={subtitleInputId}
                  className="hidden-file-input"
                  type="file"
                  accept=".srt,.ass"
                  disabled={runtime.isPreset || runtime.busyUpload}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) {
                      runtime.onUploadMediaToNode(id, file, "subtitle");
                    }
                  }}
                />
              </>
            ) : null}
          </div>

          {hasWiredSubtitles ? (
            <div
              className="wf-concat-slot-row"
              data-wf-concat-wired-subtitles="true"
            >
              <FileText size={11} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0 }} />
              <span className="wf-concat-slot-name">{t("wfConcatWiredSubtitles")}</span>
            </div>
          ) : subtitlePath || hasInlineSubtitles ? (
            <div
              className="wf-concat-slot-row"
              data-wf-concat-subtitle-active="true"
              title={subtitlePath || t("wfConcatSubtitleInline")}
            >
              <FileText size={11} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0 }} />
              <span className="wf-concat-slot-name">
                {subtitlePath ? basenameOf(subtitlePath) : t("wfConcatSubtitleInline")}
              </span>
              <button
                type="button"
                className="wf-slot-icon-btn is-danger"
                title={t("wfConcatSubtitleClear")}
                aria-label={t("wfConcatSubtitleClear")}
                disabled={runtime.isPreset}
                onClick={() =>
                  runtime.onUpdateNodeConfig(id, (prev) => ({
                    ...prev,
                    subtitlePath: "",
                    subtitlePlaceholderFilename: undefined,
                    subtitleText: "",
                  }))
                }
              >
                <X size={11} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {outputVideoPath ? (
        <div className="wf-video-result-box nodrag nopan" title={outputVideoPath}>
          <span className="wf-video-result-name">{basenameOf(outputVideoPath)}</span>
          <div className="wf-video-result-actions">
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => runtime.onOpenLightbox(outputVideoPath)}
            >
              <Eye size={11} strokeWidth={2} aria-hidden="true" />
              <span>{t("wfOutputOpenLightbox")}</span>
            </button>
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => runtime.onSaveMediaCopy(outputVideoPath)}
            >
              <Download size={11} strokeWidth={2} aria-hidden="true" />
              <span>{t("download")}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="wf-mini-hint">{t("wfConcatPreviewEmpty")}</div>
      )}
    </WorkflowNodeShell>
  );
};
