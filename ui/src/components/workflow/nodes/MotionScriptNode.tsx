import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { ListVideo, Plus, Trash2 } from "lucide-react";
import { useI18n } from "../../../lib/i18n";
import type {
  MotionPacing,
  MotionScriptBeat,
  MotionScriptNodeConfig,
} from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { ThemedSelect } from "../../ui/themed-select";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

const DEFAULT_BEATS: MotionScriptBeat[] = [
  { startSec: 0, endSec: 3, action: "", camera: "", expression: "" },
  { startSec: 3, endSec: 6, action: "", camera: "", expression: "" },
];

export const MotionScriptNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {}) as Partial<MotionScriptNodeConfig>;
  const subject = typeof cfg.subject === "string" ? cfg.subject : "";
  const style = typeof cfg.style === "string" ? cfg.style : "";
  const pacing: MotionPacing =
    cfg.pacing === "slow" || cfg.pacing === "dynamic" || cfg.pacing === "fast"
      ? cfg.pacing
      : "normal";
  const beats: MotionScriptBeat[] =
    Array.isArray(cfg.beats) && cfg.beats.length > 0 ? cfg.beats : DEFAULT_BEATS;

  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const renderedOut =
    typeof nodeState?.outputs?.out === "string" ? nodeState.outputs.out : "";

  const updateBeat = (idx: number, patch: Partial<MotionScriptBeat>) => {
    const next = beats.map((b, i) => (i === idx ? { ...b, ...patch } : b));
    runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, beats: next }));
  };

  const addBeat = () => {
    if (beats.length >= 12) return;
    const last = beats[beats.length - 1];
    const startSec = Number.isFinite(Number(last?.endSec)) ? Number(last.endSec) : 0;
    const endSec = Math.min(60, startSec + 3);
    const next: MotionScriptBeat[] = [
      ...beats,
      { startSec, endSec, action: "", camera: "", expression: "" },
    ];
    runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, beats: next }));
  };

  const removeBeat = (idx: number) => {
    if (beats.length <= 1) return;
    const next = beats.filter((_, i) => i !== idx);
    runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, beats: next }));
  };

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="motion_script"
      title={t("wfNodeMotionScript")}
      label={data?.label}
      selected={selected}
      icon={<ListVideo size={13} strokeWidth={2} />}
      inputs={[{ id: "subject", label: t("wfPortSubject"), portType: "text" }]}
      outputs={[{ id: "out", label: t("wfPortOut"), portType: "text" }]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-field">
          <label>{t("wfMotionSubjectLabel")}</label>
          <input
            type="text"
            className="wf-input-sm"
            value={subject}
            placeholder={t("wfMotionSubjectPlaceholder")}
            onChange={(e) => {
              const val = e.target.value;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, subject: val }));
            }}
          />
        </div>

        <div className="wf-field-row-2">
          <div className="wf-field">
            <label>{t("wfMotionStyleLabel")}</label>
            <input
              type="text"
              className="wf-input-sm"
              value={style}
              placeholder={t("wfMotionStylePlaceholder")}
              onChange={(e) => {
                const val = e.target.value;
                runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, style: val }));
              }}
            />
          </div>
          <div className="wf-field">
            <label>{t("wfMotionPacingLabel")}</label>
            <ThemedSelect
              value={pacing}
              ariaLabel={t("wfMotionPacingLabel")}
              options={[
                { value: "slow", label: t("wfMotionPacingSlow") },
                { value: "normal", label: t("wfMotionPacingNormal") },
                { value: "dynamic", label: t("wfMotionPacingDynamic") },
                { value: "fast", label: t("wfMotionPacingFast") },
              ]}
              onChange={(val) =>
                runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, pacing: val }))
              }
            />
          </div>
        </div>

        <div className="wf-field">
          <div className="row-between">
            <label>{t("wfMotionBeatsLabel")}</label>
            <button
              type="button"
              className="btn btn-xs"
              disabled={runtime.isPreset || beats.length >= 12}
              onClick={addBeat}
            >
              <Plus size={11} strokeWidth={2} aria-hidden="true" />
              <span>{t("wfMotionAddBeat")}</span>
            </button>
          </div>

          <div
            className="wf-motion-beat-list nowheel"
            onWheel={(e) => e.stopPropagation()}
          >
            {beats.map((beat, idx) => (
              <div key={idx} className="wf-motion-beat-card">
                <div className="wf-motion-beat-head">
                  <div className="wf-motion-time-range">
                    <input
                      type="number"
                      className="wf-input-sm wf-motion-sec-input"
                      min={0}
                      max={60}
                      step={0.5}
                      value={beat.startSec}
                      aria-label={`Beat ${idx + 1} start`}
                      onChange={(e) =>
                        updateBeat(idx, { startSec: Math.max(0, Number(e.target.value) || 0) })
                      }
                    />
                    <span className="wf-motion-time-sep">-</span>
                    <input
                      type="number"
                      className="wf-input-sm wf-motion-sec-input"
                      min={0}
                      max={60}
                      step={0.5}
                      value={beat.endSec}
                      aria-label={`Beat ${idx + 1} end`}
                      onChange={(e) =>
                        updateBeat(idx, { endSec: Math.max(0, Number(e.target.value) || 0) })
                      }
                    />
                    <span className="wf-motion-time-unit">s</span>
                  </div>
                  <button
                    type="button"
                    className="wf-slot-icon-btn danger"
                    disabled={runtime.isPreset || beats.length <= 1}
                    aria-label="Remove beat"
                    onClick={() => removeBeat(idx)}
                  >
                    <Trash2 size={11} strokeWidth={1.85} />
                  </button>
                </div>

                <textarea
                  className="wf-textarea wf-motion-action-textarea nodrag nopan nowheel"
                  rows={2}
                  value={beat.action}
                  placeholder={t("wfMotionActionPlaceholder")}
                  onWheel={(e) => e.stopPropagation()}
                  onChange={(e) => updateBeat(idx, { action: e.target.value })}
                />

                <div className="wf-field-row-2">
                  <input
                    type="text"
                    className="wf-input-sm"
                    value={beat.camera}
                    placeholder={t("wfMotionCameraPlaceholder")}
                    onChange={(e) => updateBeat(idx, { camera: e.target.value })}
                  />
                  <input
                    type="text"
                    className="wf-input-sm"
                    value={beat.expression}
                    placeholder={t("wfMotionExpressionPlaceholder")}
                    onChange={(e) => updateBeat(idx, { expression: e.target.value })}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {renderedOut ? (
          <div
            className="wf-preview-text-box nodrag nopan nowheel"
            title={renderedOut}
            onWheel={(e) => e.stopPropagation()}
          >
            {renderedOut}
          </div>
        ) : null}
      </div>
    </WorkflowNodeShell>
  );
};
