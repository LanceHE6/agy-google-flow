import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Film, Play, UserCheck } from "lucide-react";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import { basenameOf, resolveVideoPosterSrc } from "../../../lib/studio-utils";
import type { MotionTransferNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const MotionTransferNode: React.FC<NodeProps<RfWorkflowNode>> = ({
  id,
  data,
  selected,
}) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {}) as Partial<MotionTransferNodeConfig>;
  const engine: "wan22_animate" | "steadydancer" =
    cfg.engine === "steadydancer" ? "steadydancer" : "wan22_animate";
  const mode: "move" | "mix" = engine === "steadydancer" ? "move" : cfg.mode === "mix" ? "mix" : "move";
  const promptVal = typeof cfg.prompt === "string" ? cfg.prompt : "";
  const resolution: "480p" | "720p" = cfg.resolution === "720p" ? "720p" : "480p";
  const steps = Math.max(4, Math.min(50, Math.round(Number(cfg.steps ?? 6))));
  const poseStrengthSpatial = Math.max(
    0.1,
    Math.min(2.0, Number.isFinite(Number(cfg.poseStrengthSpatial)) ? Number(cfg.poseStrengthSpatial) : 1.0)
  );
  const poseStrengthTemporal = Math.max(
    0.1,
    Math.min(2.0, Number.isFinite(Number(cfg.poseStrengthTemporal)) ? Number(cfg.poseStrengthTemporal) : 1.0)
  );
  const faceStrength = Math.max(
    0.0,
    Math.min(
      1.5,
      cfg.faceStrength !== null &&
        cfg.faceStrength !== undefined &&
        (cfg.faceStrength as unknown) !== "" &&
        Number.isFinite(Number(cfg.faceStrength))
        ? Number(cfg.faceStrength)
        : 1.0
    )
  );
  const stylePreset: "general" | "anime" = cfg.stylePreset === "anime" ? "anime" : "general";
  const poseSmooth = cfg.poseSmooth !== false;
  const retargetPose = engine === "wan22_animate" && Boolean(cfg.retargetPose);
  const maskExpandPx = Math.max(
    0,
    Math.min(64, Number.isFinite(Number(cfg.maskExpandPx)) ? Math.round(Number(cfg.maskExpandPx)) : 16)
  );
  const useRelightLora = mode === "mix" && Boolean(cfg.useRelightLora);
  const autoSplit = cfg.autoSplit !== false;
  const maxSegmentSec = Math.max(
    4,
    Math.min(15, Number.isFinite(Number(cfg.maxSegmentSec)) ? Math.round(Number(cfg.maxSegmentSec)) : 12)
  );
  const segmentOverlapSec = Math.max(
    0.0,
    Math.min(
      1.5,
      cfg.segmentOverlapSec !== null &&
        cfg.segmentOverlapSec !== undefined &&
        (cfg.segmentOverlapSec as unknown) !== "" &&
        Number.isFinite(Number(cfg.segmentOverlapSec))
        ? Number(cfg.segmentOverlapSec)
        : 0.5
    )
  );
  const sceneThreshold = Math.max(
    0.1,
    Math.min(0.8, Number.isFinite(Number(cfg.sceneThreshold)) ? Number(cfg.sceneThreshold) : 0.35)
  );
  const preserveAudio = cfg.preserveAudio !== false;
  const precompress = cfg.precompress !== false;
  const seedVal = cfg.seed === null || cfg.seed === undefined ? "" : String(cfg.seed);

  const vramTotal = runtime.remoteHealth?.vramTotalGb;
  const isLowVram = typeof vramTotal === "number" && Number.isFinite(vramTotal) && vramTotal < 20;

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
      nodeType="motion_transfer"
      title={t("wfNodeMotionTransfer")}
      label={data?.label}
      selected={selected}
      icon={<UserCheck size={13} strokeWidth={2} />}
      inputs={[
        { id: "character", label: t("wfPortCharacter"), portType: "image" },
        { id: "auxCharacter", label: t("wfPortAuxCharacter"), portType: "image" },
        { id: "drivingVideo", label: t("wfPortDrivingVideo"), portType: "video" },
        { id: "mask", label: mode === "mix" ? t("wfPortMask") : t("wfPortMaskMixOnly"), portType: "video" },
      ]}
      outputs={[{ id: "video", label: t("wfPortVideo"), portType: "video" }]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-node-hint-banner">
          {engine === "steadydancer" ? t("wfMotionSteadyHint") : t("wfMotionL4Hint")}
        </div>
        {isLowVram ? (
          <div className="wf-node-warn-banner" role="status">
            {t("wfMotionLowVramWarn", { vram: Number(vramTotal).toFixed(1) })}
          </div>
        ) : null}

        <div className="wf-field">
          <label>{t("wfMotionEngineLabel")}</label>
          <div className="wf-seg-row" role="group" aria-label={t("wfMotionEngineLabel")}>
            {(
              [
                { id: "wan22_animate", label: t("wfMotionEngineWan22") },
                { id: "steadydancer", label: t("wfMotionEngineSteadyDancer") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={runtime.isPreset}
                className={cn("wf-seg-btn", engine === opt.id && "active")}
                onClick={() =>
                  runtime.onUpdateNodeConfig(id, (prev) => ({
                    ...prev,
                    engine: opt.id,
                    ...(opt.id === "steadydancer" ? { mode: "move" } : {}),
                  }))
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="wf-field">
          <label>{t("wfMotionModeLabel")}</label>
          <div className="wf-seg-row" role="group" aria-label={t("wfMotionModeLabel")}>
            {(
              [
                { id: "move", label: t("wfMotionModeMove") },
                { id: "mix", label: t("wfMotionModeMix") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={runtime.isPreset || (engine === "steadydancer" && opt.id === "mix")}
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

        {engine === "steadydancer" ? (
          <div className="wf-field-row-2">
            <div className="wf-field">
              <div className="row-between">
                <label>{t("wfMotionSpatialStrength")}</label>
                <span className="wf-mini-label tabular-nums">{poseStrengthSpatial.toFixed(2)}</span>
              </div>
              <input
                type="range"
                className="flow-range-slider"
                min={0.1}
                max={2.0}
                step={0.05}
                value={poseStrengthSpatial}
                disabled={runtime.isPreset}
                aria-label={t("wfMotionSpatialStrength")}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (!Number.isFinite(v)) return;
                  const clamped = Math.max(0.1, Math.min(2.0, Math.round(v * 100) / 100));
                  runtime.onUpdateNodeConfig(id, (prev) => ({
                    ...prev,
                    poseStrengthSpatial: clamped,
                  }));
                }}
              />
            </div>
            <div className="wf-field">
              <div className="row-between">
                <label>{t("wfMotionTemporalStrength")}</label>
                <span className="wf-mini-label tabular-nums">{poseStrengthTemporal.toFixed(2)}</span>
              </div>
              <input
                type="range"
                className="flow-range-slider"
                min={0.1}
                max={2.0}
                step={0.05}
                value={poseStrengthTemporal}
                disabled={runtime.isPreset}
                aria-label={t("wfMotionTemporalStrength")}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (!Number.isFinite(v)) return;
                  const clamped = Math.max(0.1, Math.min(2.0, Math.round(v * 100) / 100));
                  runtime.onUpdateNodeConfig(id, (prev) => ({
                    ...prev,
                    poseStrengthTemporal: clamped,
                  }));
                }}
              />
            </div>
          </div>
        ) : null}

        <div className="wf-field-row-2">
          <div className="wf-field">
            <label>{t("wfMotionResolutionLabel")}</label>
            <div className="wf-seg-row" role="group" aria-label={t("wfMotionResolutionLabel")}>
              {(["480p", "720p"] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  disabled={runtime.isPreset}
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
          <label>{t("wfMotionTransferStyleLabel")}</label>
          <div className="wf-seg-row" role="group" aria-label={t("wfMotionTransferStyleLabel")}>
            {(
              [
                { id: "general", label: t("wfMotionTransferStyleGeneral") },
                { id: "anime", label: t("wfMotionTransferStyleAnime") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={runtime.isPreset}
                className={cn("wf-seg-btn", stylePreset === opt.id && "active")}
                onClick={() =>
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, stylePreset: opt.id }))
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {mode === "mix" ? (
          <>
            <div className="wf-field">
              <div className="row-between">
                <label>{t("wfMotionMaskExpandLabel")}</label>
                <span className="wf-mini-label tabular-nums">{maskExpandPx}px</span>
              </div>
              <input
                type="range"
                className="flow-range-slider"
                min={0}
                max={64}
                step={2}
                value={maskExpandPx}
                disabled={runtime.isPreset}
                aria-label={t("wfMotionMaskExpandLabel")}
                onChange={(e) => {
                  const nextPx = Math.max(0, Math.min(64, Math.round(Number(e.target.value) || 0)));
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, maskExpandPx: nextPx }));
                }}
              />
            </div>

            <label className="wf-checkbox-row">
              <input
                type="checkbox"
                checked={useRelightLora}
                disabled={runtime.isPreset}
                onChange={(e) => {
                  const checked = e.target.checked;
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, useRelightLora: checked }));
                }}
              />
              <span>{t("wfMotionRelightLora")}</span>
            </label>
          </>
        ) : null}

        {engine === "wan22_animate" ? (
          <div className="wf-field">
            <div className="row-between">
              <label>{t("wfMotionFaceStrength")}</label>
              <span className="wf-mini-label tabular-nums">{faceStrength.toFixed(2)}</span>
            </div>
            <input
              type="range"
              className="flow-range-slider"
              min={0.0}
              max={1.5}
              step={0.05}
              value={faceStrength}
              disabled={runtime.isPreset}
              aria-label={t("wfMotionFaceStrength")}
              onChange={(e) => {
                const raw = Number(e.target.value);
                if (!Number.isFinite(raw)) return;
                const v = Math.max(0.0, Math.min(1.5, Math.round(raw * 100) / 100));
                runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, faceStrength: v }));
              }}
            />
          </div>
        ) : null}

        <div className="wf-field">
          <div className="row-between">
            <label>{t("wfMotionStepsLabel")}</label>
            <span className="wf-mini-label tabular-nums">{steps}</span>
          </div>
          <div className="wf-seg-row" role="group" aria-label={t("wfMotionStepsLabel")} style={{ marginBottom: 4 }}>
            {(
              [
                { v: 6, label: t("wfMotionStepsPresetFast") },
                { v: 10, label: t("wfMotionStepsPresetRefine") },
                { v: 16, label: t("wfMotionStepsPresetNative") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.v}
                type="button"
                disabled={runtime.isPreset}
                className={cn("wf-seg-btn", steps === opt.v && "active")}
                onClick={() =>
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, steps: opt.v }))
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
          <input
            type="range"
            className="flow-range-slider"
            min={4}
            max={50}
            step={1}
            value={steps}
            disabled={runtime.isPreset}
            aria-label={t("wfMotionStepsLabel")}
            onChange={(e) => {
              const nextSteps = Math.max(4, Math.min(50, Math.round(Number(e.target.value) || 6)));
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, steps: nextSteps }));
            }}
          />
        </div>

        <div className="wf-field">
          <label>{t("wfMotionPromptLabel")}</label>
          <textarea
            className="wf-textarea-sm"
            rows={2}
            value={promptVal}
            placeholder={t("wfMotionPromptPlaceholder")}
            disabled={runtime.isPreset}
            onChange={(e) => {
              const nextPrompt = e.target.value;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, prompt: nextPrompt }));
            }}
          />
        </div>

        <label className="wf-checkbox-row">
          <input
            type="checkbox"
            checked={poseSmooth}
            disabled={runtime.isPreset}
            onChange={(e) => {
              const checked = e.target.checked;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, poseSmooth: checked }));
            }}
          />
          <span>{t("wfMotionPoseSmooth")}</span>
        </label>

        {engine === "wan22_animate" ? (
          <label className="wf-checkbox-row">
            <input
              type="checkbox"
              checked={retargetPose}
              disabled={runtime.isPreset}
              onChange={(e) => {
                const checked = e.target.checked;
                runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, retargetPose: checked }));
              }}
            />
            <span>{t("wfMotionRetargetPose")}</span>
          </label>
        ) : null}

        <label className="wf-checkbox-row">
          <input
            type="checkbox"
            checked={autoSplit}
            disabled={runtime.isPreset}
            onChange={(e) => {
              const checked = e.target.checked;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, autoSplit: checked }));
            }}
          />
          <span>{t("wfMotionAutoSplit")}</span>
        </label>

        {autoSplit ? (
          <>
            <div className="wf-field-row-2">
              <div className="wf-field">
                <div className="row-between">
                  <label>{t("wfMotionMaxSegmentSec")}</label>
                  <span className="wf-mini-label tabular-nums">{maxSegmentSec}s</span>
                </div>
                <input
                  type="range"
                  className="flow-range-slider"
                  min={4}
                  max={15}
                  step={1}
                  value={maxSegmentSec}
                  disabled={runtime.isPreset}
                  aria-label={t("wfMotionMaxSegmentSec")}
                  onChange={(e) => {
                    const v = Math.max(4, Math.min(15, Math.round(Number(e.target.value) || 12)));
                    runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, maxSegmentSec: v }));
                  }}
                />
              </div>
              <div className="wf-field">
                <div className="row-between">
                  <label>{t("wfMotionSceneThreshold")}</label>
                  <span className="wf-mini-label tabular-nums">{sceneThreshold.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  className="flow-range-slider"
                  min={0.1}
                  max={0.8}
                  step={0.05}
                  value={sceneThreshold}
                  disabled={runtime.isPreset}
                  aria-label={t("wfMotionSceneThreshold")}
                  onChange={(e) => {
                    const raw = Number(e.target.value);
                    if (!Number.isFinite(raw)) return;
                    const v = Math.max(0.1, Math.min(0.8, Math.round(raw * 100) / 100));
                    runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, sceneThreshold: v }));
                  }}
                />
              </div>
            </div>
            <div className="wf-field">
              <div className="row-between">
                <label>{t("wfMotionSegmentOverlapSec")}</label>
                <span className="wf-mini-label tabular-nums">{segmentOverlapSec.toFixed(1)}s</span>
              </div>
              <input
                type="range"
                className="flow-range-slider"
                min={0.0}
                max={1.5}
                step={0.1}
                value={segmentOverlapSec}
                disabled={runtime.isPreset}
                aria-label={t("wfMotionSegmentOverlapSec")}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  if (!Number.isFinite(raw)) return;
                  const v = Math.max(0.0, Math.min(1.5, Math.round(raw * 10) / 10));
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, segmentOverlapSec: v }));
                }}
              />
            </div>
          </>
        ) : null}

        <label className="wf-checkbox-row">
          <input
            type="checkbox"
            checked={preserveAudio}
            disabled={runtime.isPreset}
            onChange={(e) => {
              const checked = e.target.checked;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, preserveAudio: checked }));
            }}
          />
          <span>{t("wfMotionPreserveAudio")}</span>
        </label>

        <label className="wf-checkbox-row">
          <input
            type="checkbox"
            checked={precompress}
            disabled={runtime.isPreset}
            onChange={(e) => {
              const checked = e.target.checked;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, precompress: checked }));
            }}
          />
          <span>{t("wfMotionPrecompress")}</span>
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
        </div>
      ) : null}
    </WorkflowNodeShell>
  );
};
