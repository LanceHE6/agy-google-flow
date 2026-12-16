import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Check, CheckSquare, Play } from "lucide-react";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import { basenameOf, isSafeDataUrl } from "../../../lib/studio-utils";
import type { PickerNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const PickerNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {
    pauseForSelection: true,
    selectedIndices: [0],
  }) as PickerNodeConfig;
  const pauseForSelection = cfg.pauseForSelection !== false;

  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const isWaitingInput = nodeState?.status === "waiting_input";

  const candidates = React.useMemo(() => {
    const raw = nodeState?.outputs?.candidates;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && Boolean(x)) : [];
  }, [nodeState?.outputs?.candidates]);

  const initialIndices = React.useMemo(() => {
    const confirmed = nodeState?.confirmedSelection?.selectedIndices;
    if (Array.isArray(confirmed) && confirmed.length > 0) return confirmed;
    if (Array.isArray(cfg.selectedIndices) && cfg.selectedIndices.length > 0) {
      return cfg.selectedIndices;
    }
    return [0];
  }, [nodeState?.confirmedSelection?.selectedIndices, cfg.selectedIndices]);

  const [localIndices, setLocalIndices] = React.useState<number[]>(initialIndices);

  React.useEffect(() => {
    setLocalIndices(initialIndices);
  }, [initialIndices]);

  React.useEffect(() => {
    for (const p of candidates) {
      runtime.onEnsurePreview(p, false);
    }
  }, [candidates, runtime]);

  const validIndices = React.useMemo(() => {
    if (candidates.length === 0) return localIndices;
    const filtered = localIndices.filter((i) => i >= 0 && i < candidates.length);
    return filtered.length > 0 ? filtered : [0];
  }, [candidates.length, localIndices]);

  const applySelection = (next: number[]) => {
    setLocalIndices(next);
    // Keep candidate selection transient during waiting_input or on read-only presets
    // so picking images to resume never mutates the graph or detaches the preset.
    if (!isWaitingInput && !runtime.isPreset) {
      runtime.onUpdateNodeConfig(id, (prev) => ({
        ...prev,
        selectedIndices: next,
      }));
    }
  };

  const toggleMultiIndex = (idx: number) => {
    if (validIndices.includes(idx)) {
      if (validIndices.length <= 1) return;
      applySelection(validIndices.filter((i) => i !== idx));
    } else {
      applySelection([...validIndices, idx]);
    }
  };

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="picker"
      title={t("wfNodePicker")}
      label={data?.label}
      selected={selected}
      icon={<CheckSquare size={13} strokeWidth={2} />}
      inputs={[{ id: "in", label: t("wfPortIn"), portType: "images" }]}
      outputs={[
        { id: "selected", label: t("wfPortSelected"), portType: "image" },
        { id: "selectedList", label: t("wfPortSelectedList"), portType: "images" },
      ]}
    >
      <label className="wf-checkbox-row nodrag nopan">
        <input
          type="checkbox"
          checked={pauseForSelection}
          onChange={(e) => {
            const checked = e.target.checked;
            runtime.onUpdateNodeConfig(id, (prev) => ({
              ...prev,
              pauseForSelection: checked,
            }));
          }}
        />
        <span>{t("wfPickerPauseToggle")}</span>
      </label>

      {isWaitingInput ? (
        <div className="wf-picker-waiting-banner nodrag nopan">
          <span>{t("wfPickerWaitingBadge")}</span>
          <span className="tabular-nums">
            {t("wfPickerSelectedCount", { n: validIndices.length })}
          </span>
        </div>
      ) : null}

      {candidates.length > 0 ? (
        <div className="wf-picker-grid nodrag nopan">
          {candidates.map((p, idx) => {
            const entry = runtime.previewCache[p];
            const isChosen = validIndices.includes(idx);
            const isPrimary = validIndices[0] === idx;
            const name = basenameOf(p);
            return (
              <div
                key={`${p}-${idx}`}
                className={cn(
                  "wf-picker-card",
                  isChosen && "is-chosen",
                  isPrimary && "is-primary"
                )}
                data-picker-candidate={idx}
                onClick={(e) => {
                  if (e.shiftKey || e.metaKey || e.ctrlKey) {
                    toggleMultiIndex(idx);
                  } else {
                    applySelection([idx]);
                  }
                }}
              >
                {entry?.previewable && isSafeDataUrl(entry.dataUrl) ? (
                  <img src={entry.dataUrl} alt={name} />
                ) : (
                  <span className="wf-thumb-fallback">{name}</span>
                )}
                <button
                  type="button"
                  className={cn("wf-picker-check", isChosen && "checked")}
                  title={name}
                  aria-label={`${idx + 1}: ${name}`}
                  aria-pressed={isChosen}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleMultiIndex(idx);
                  }}
                >
                  {isChosen ? <Check size={10} strokeWidth={2.5} aria-hidden="true" /> : null}
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="wf-mini-hint">{t("wfPickerEmptyCandidates")}</div>
      )}

      {isWaitingInput && candidates.length > 0 ? (
        <button
          type="button"
          className="btn btn-xs btn-primary wf-picker-continue-btn nodrag nopan"
          data-picker-continue={id}
          disabled={runtime.busyRun || validIndices.length === 0}
          onClick={() => {
            const selectedPaths = validIndices
              .map((i) => candidates[i])
              .filter((p): p is string => Boolean(p));
            runtime.onResumePicker(id, validIndices, selectedPaths);
          }}
        >
          <Play size={11} strokeWidth={2.2} aria-hidden="true" />
          <span>{t("wfPickerContinue")}</span>
        </button>
      ) : null}
    </WorkflowNodeShell>
  );
};
