import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { ArrowDown, ArrowUp, Download, Eye, Film, Plus, Trash2 } from "lucide-react";
import { useI18n } from "../../../lib/i18n";
import { basenameOf } from "../../../lib/studio-utils";
import type { VideoConcatNodeConfig, VideoConcatTransition } from "../../../lib/workflow-types";
import {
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
    if (slots.length >= 10) return;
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
      inputs={slots.map((slotId, idx) => ({
        id: slotId,
        label: `#${idx + 1} ${slotId}`,
        portType: "video",
      }))}
      outputs={[{ id: "video", label: t("wfPortVideo"), portType: "video" }]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-field">
          <div className="row-between">
            <label>{t("wfConcatClipsLabel")}</label>
            <button
              type="button"
              className="btn btn-xs"
              disabled={runtime.isPreset || slots.length >= 10}
              onClick={addSlot}
            >
              <Plus size={11} strokeWidth={2} aria-hidden="true" />
              <span>{t("wfConcatAddClip")}</span>
            </button>
          </div>
          <div className="wf-concat-slot-list">
            {slots.map((slotId, idx) => (
              <div key={slotId} className="wf-concat-slot-row">
                <span className="wf-concat-slot-index tabular-nums">#{idx + 1}</span>
                <span className="wf-concat-slot-name">{slotId}</span>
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
