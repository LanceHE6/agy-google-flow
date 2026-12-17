import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Music } from "lucide-react";
import { useI18n } from "../../../lib/i18n";
import { basenameOf, resolvePlayableAudioSrc } from "../../../lib/studio-utils";
import type { BgmGenNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const BgmGenNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {}) as Partial<BgmGenNodeConfig>;
  const durationSec = Math.max(5, Math.min(180, Math.round(Number(cfg.durationSec ?? 15))));
  const instrumental = cfg.instrumental !== false;
  const tags = typeof cfg.tags === "string" ? cfg.tags : "";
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
      nodeType="bgm_gen"
      title={t("wfNodeBgmGen")}
      label={data?.label}
      selected={selected}
      icon={<Music size={13} strokeWidth={2} />}
      inputs={[{ id: "prompt", label: t("wfPortPrompt"), portType: "text" }]}
      outputs={[{ id: "audio", label: t("wfPortAudio"), portType: "audio" }]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-field">
          <label>{t("wfFallbackPromptLabel")}</label>
          <textarea
            className="wf-textarea nodrag nopan nowheel"
            rows={3}
            value={cfg.prompt || ""}
            placeholder={t("wfBgmPromptPlaceholder")}
            disabled={runtime.isPreset}
            onWheel={(e) => e.stopPropagation()}
            onChange={(e) => {
              const val = e.target.value;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, prompt: val }));
            }}
          />
        </div>

        <div className="wf-field">
          <div className="row-between">
            <label>{t("wfBgmDurationLabel")}</label>
            <span className="wf-mini-label tabular-nums">{durationSec}s</span>
          </div>
          <input
            type="range"
            className="flow-range-slider"
            min={5}
            max={180}
            step={5}
            value={durationSec}
            disabled={runtime.isPreset}
            aria-label={t("wfBgmDurationLabel")}
            onChange={(e) => {
              const nextDur = Math.max(5, Math.min(180, Math.round(Number(e.target.value) || 15)));
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, durationSec: nextDur }));
            }}
          />
        </div>

        <div className="wf-field-row-2">
          <div className="wf-field">
            <label>{t("wfBgmTagsLabel")}</label>
            <input
              type="text"
              className="wf-input-sm"
              value={tags}
              placeholder={t("wfBgmTagsPlaceholder")}
              disabled={runtime.isPreset}
              onChange={(e) => {
                const val = e.target.value;
                runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, tags: val }));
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

        <label className="wf-checkbox-row">
          <input
            type="checkbox"
            checked={instrumental}
            disabled={runtime.isPreset}
            onChange={(e) => {
              const checked = e.target.checked;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, instrumental: checked }));
            }}
          />
          <span>{t("wfBgmInstrumental")}</span>
        </label>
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
