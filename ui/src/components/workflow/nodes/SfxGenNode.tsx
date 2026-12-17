import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { AudioLines, Music } from "lucide-react";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import { basenameOf, resolvePlayableAudioSrc } from "../../../lib/studio-utils";
import type { SfxGenNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const SfxGenNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {}) as Partial<SfxGenNodeConfig>;
  const alignment: "frame_sync" | "ambient" =
    cfg.alignment === "ambient" ? "ambient" : "frame_sync";
  const durVal =
    cfg.durationSec === null || cfg.durationSec === undefined ? "" : String(cfg.durationSec);
  const seedVal = cfg.seed === null || cfg.seed === undefined ? "" : String(cfg.seed);

  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const outAudio = typeof nodeState?.outputs?.audio === "string" ? nodeState.outputs.audio : "";

  React.useEffect(() => {
    if (outAudio) {
      runtime.onEnsurePreview(outAudio, false);
    }
  }, [outAudio, runtime]);

  const audioEntry = outAudio ? runtime.previewCache[outAudio] : undefined;
  const audioSrc = resolvePlayableAudioSrc(audioEntry);

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="sfx_gen"
      title={t("wfNodeSfxGen")}
      label={data?.label}
      selected={selected}
      icon={<AudioLines size={13} strokeWidth={2} />}
      inputs={[
        { id: "video", label: t("wfPortVideo"), portType: "video" },
        { id: "prompt", label: t("wfPortPrompt"), portType: "text" },
      ]}
      outputs={[{ id: "audio", label: t("wfPortAudio"), portType: "audio" }]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-field">
          <label>{t("wfFallbackPromptLabel")}</label>
          <textarea
            className="wf-textarea nodrag nopan nowheel"
            rows={3}
            value={cfg.prompt || ""}
            placeholder={t("wfSfxPromptPlaceholder")}
            disabled={runtime.isPreset}
            onWheel={(e) => e.stopPropagation()}
            onChange={(e) => {
              const val = e.target.value;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, prompt: val }));
            }}
          />
        </div>

        <div className="wf-field">
          <label>{t("wfSfxAlignmentLabel")}</label>
          <div className="wf-seg-row" role="group" aria-label={t("wfSfxAlignmentLabel")}>
            {(
              [
                { id: "frame_sync", label: t("wfSfxAlignFrameSync") },
                { id: "ambient", label: t("wfSfxAlignAmbient") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={runtime.isPreset}
                className={cn("wf-seg-btn", alignment === opt.id && "active")}
                onClick={() =>
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, alignment: opt.id }))
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="wf-field-row-2">
          <div className="wf-field">
            <label>{t("wfSfxDurationLabel")}</label>
            <input
              type="number"
              className="wf-input-sm"
              min={1}
              max={180}
              value={durVal}
              placeholder="auto"
              disabled={runtime.isPreset}
              onChange={(e) => {
                const raw = e.target.value.trim();
                const parsed = raw === "" ? null : Math.max(1, Math.min(180, Number(raw)));
                runtime.onUpdateNodeConfig(id, (prev) => ({
                  ...prev,
                  durationSec: parsed !== null && Number.isFinite(parsed) ? parsed : null,
                }));
              }}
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
      </div>

      {outAudio ? (
        <div className="wf-output-preview nodrag nopan" title={outAudio}>
          {audioSrc ? (
            <audio controls preload="metadata" className="wf-audio-player" src={audioSrc} />
          ) : (
            <div className="wf-concat-slot-row">
              <Music size={11} strokeWidth={2} aria-hidden="true" style={{ flexShrink: 0 }} />
              <span className="wf-concat-slot-name">{basenameOf(outAudio)}</span>
            </div>
          )}
        </div>
      ) : null}
    </WorkflowNodeShell>
  );
};
