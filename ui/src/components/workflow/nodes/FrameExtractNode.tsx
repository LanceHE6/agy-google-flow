import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Scissors } from "lucide-react";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import { basenameOf, isSafeDataUrl } from "../../../lib/studio-utils";
import type { FrameExtractNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const FrameExtractNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || { mode: "last", percent: 50 }) as FrameExtractNodeConfig;
  const mode = cfg.mode === "first" || cfg.mode === "percent" ? cfg.mode : "last";
  const percent = Math.max(0, Math.min(100, Number(cfg.percent ?? 50)));

  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const framePath = typeof nodeState?.outputs?.frame === "string" ? nodeState.outputs.frame : "";

  React.useEffect(() => {
    if (framePath) {
      runtime.onEnsurePreview(framePath, false);
    }
  }, [framePath, runtime]);

  const entry = framePath ? runtime.previewCache[framePath] : undefined;

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="frame_extract"
      title={t("wfNodeFrameExtract")}
      label={data?.label}
      selected={selected}
      icon={<Scissors size={13} strokeWidth={2} />}
      inputs={[{ id: "video", label: t("wfPortVideo"), portType: "video" }]}
      outputs={[{ id: "frame", label: t("wfPortFrame"), portType: "image" }]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-seg-row" role="group" aria-label={t("wfNodeFrameExtract")}>
          {(
            [
              { id: "first", label: t("wfFrameModeFirst") },
              { id: "last", label: t("wfFrameModeLast") },
              { id: "percent", label: t("wfFrameModePercent") },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              className={cn("wf-seg-btn", mode === item.id && "active")}
              onClick={() =>
                runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, mode: item.id }))
              }
            >
              {item.label}
            </button>
          ))}
        </div>

        {mode === "percent" ? (
          <div className="wf-field">
            <div className="row-between">
              <label>{t("wfFramePercentLabel")}</label>
              <span className="wf-mini-label tabular-nums">{Math.round(percent)}%</span>
            </div>
            <input
              type="range"
              className="flow-range-slider"
              min={0}
              max={100}
              step={1}
              value={percent}
              aria-label={t("wfFramePercentLabel")}
              onChange={(e) => {
                const nextPct = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, percent: nextPct }));
              }}
            />
          </div>
        ) : null}
      </div>

      {framePath ? (
        <div className="wf-frame-preview-box nodrag nopan" title={framePath}>
          {entry?.previewable && isSafeDataUrl(entry.dataUrl) ? (
            <img
              src={entry.dataUrl}
              alt={basenameOf(framePath)}
              onClick={() => runtime.onOpenLightbox(framePath)}
            />
          ) : (
            <button
              type="button"
              className="wf-thumb-fallback-btn"
              onClick={() => runtime.onOpenLightbox(framePath)}
            >
              {basenameOf(framePath)}
            </button>
          )}
        </div>
      ) : (
        <div className="wf-mini-hint">{t("wfFramePreviewEmpty")}</div>
      )}
    </WorkflowNodeShell>
  );
};
