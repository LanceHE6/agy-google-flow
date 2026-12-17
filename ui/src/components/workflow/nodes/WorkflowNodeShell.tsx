import * as React from "react";
import { Handle, Position } from "@xyflow/react";
import {
  Copy,
  FastForward,
  Loader2,
  Play,
  Trash2,
} from "lucide-react";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import type {
  HandlePortType,
  WorkflowNodeRunState,
  WorkflowNodeType,
} from "../../../lib/workflow-types";
import { PORT_CSS_VARS, useWorkflowRuntime } from "../../../lib/workflow-utils";

export interface NodePortRenderItem {
  id: string;
  label: string;
  portType: HandlePortType;
  highlighted?: boolean;
  dimmed?: boolean;
}

export interface WorkflowNodeShellProps {
  id: string;
  nodeType: WorkflowNodeType;
  title: string;
  label?: string;
  selected?: boolean;
  icon: React.ReactNode;
  inputs?: NodePortRenderItem[];
  outputs?: NodePortRenderItem[];
  children: React.ReactNode;
}

function getStatusPillInfo(
  nodeState: WorkflowNodeRunState | undefined,
  t: ReturnType<typeof useI18n>["t"]
): { label: string; cls: string; spinning?: boolean } | null {
  if (!nodeState) return null;
  if (nodeState.status === "completed") {
    return {
      label: nodeState.cached ? t("wfNodeCached") : t("wfNodeCompleted"),
      cls: nodeState.cached ? "wf-status-cached" : "wf-status-ok",
    };
  }
  switch (nodeState.status) {
    case "running":
      return { label: t("wfNodeRunning"), cls: "wf-status-running", spinning: true };
    case "waiting_input":
      return { label: t("wfNodeWaitingInput"), cls: "wf-status-wait" };
    case "waiting_worker":
      return { label: t("wfNodeWaitingWorker"), cls: "wf-status-wait" };
    case "failed":
      return { label: t("wfNodeFailed"), cls: "wf-status-err" };
    case "cancelled":
      return { label: t("wfNodeCancelled"), cls: "wf-status-warn" };
    case "skipped":
      return { label: t("wfNodeSkipped"), cls: "wf-status-muted" };
    case "pending":
      return { label: t("wfNodePending"), cls: "wf-status-muted" };
    default:
      return null;
  }
}

export const WorkflowNodeShell: React.FC<WorkflowNodeShellProps> = ({
  id,
  nodeType,
  title,
  label,
  selected = false,
  icon,
  inputs = [],
  outputs = [],
  children,
}) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const statusPill = getStatusPillInfo(nodeState, t);
  const displayTitle = label && label.trim() ? label.trim() : title;

  const isRunning = nodeState?.status === "running";
  const isWaiting = nodeState?.status === "waiting_input" || nodeState?.status === "waiting_worker";
  const isFailed = nodeState?.status === "failed";
  const hasProgressPct =
    isRunning && typeof nodeState?.progress === "number" && Number.isFinite(nodeState.progress);
  const clampedProgress = hasProgressPct
    ? Math.max(0, Math.min(100, Math.round(nodeState!.progress!)))
    : 0;
  const progressMessage =
    isRunning && typeof nodeState?.progressMessage === "string" ? nodeState.progressMessage : "";

  return (
    <div
      className={cn(
        "wf-node-card",
        selected && "is-selected",
        isRunning && "is-running",
        isWaiting && "is-waiting",
        isFailed && "is-failed"
      )}
      data-wf-node-id={id}
      data-wf-node-type={nodeType}
    >
      <div className="wf-node-header">
        <div className="wf-node-title-wrap">
          <span className={cn("wf-node-icon", `type-${nodeType}`)} aria-hidden="true">
            {icon}
          </span>
          <div className="wf-node-titles">
            <span className="wf-node-title" title={displayTitle}>
              {displayTitle}
            </span>
            <span className="wf-node-subtitle">{title}</span>
          </div>
        </div>

        <div className="wf-node-header-right nodrag nopan">
          {statusPill ? (
            <span
              className={cn("wf-node-status-pill", statusPill.cls)}
              data-node-status={nodeState?.status}
            >
              {statusPill.spinning ? (
                <Loader2 size={10} strokeWidth={2.2} className="is-spinning" aria-hidden="true" />
              ) : null}
              <span>
                {statusPill.label}
                {hasProgressPct ? ` ${clampedProgress}%` : ""}
              </span>
            </span>
          ) : null}

          <div className="wf-node-actions">
            <button
              type="button"
              className="wf-node-icon-btn"
              data-run-node={id}
              title={t("wfRunSingleNode")}
              aria-label={t("wfRunSingleNode")}
              disabled={runtime.busyRun}
              onClick={(e) => {
                e.stopPropagation();
                runtime.onRunFromNode(id, "node");
              }}
            >
              <Play size={11} strokeWidth={2} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="wf-node-icon-btn"
              data-run-from-node={id}
              title={t("wfRunFromHere")}
              aria-label={t("wfRunFromHere")}
              disabled={runtime.busyRun}
              onClick={(e) => {
                e.stopPropagation();
                runtime.onRunFromNode(id, "from_node");
              }}
            >
              <FastForward size={11} strokeWidth={2} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="wf-node-icon-btn"
              data-duplicate-node={id}
              title={t("wfDuplicateNode")}
              aria-label={t("wfDuplicateNode")}
              onClick={(e) => {
                e.stopPropagation();
                runtime.onDuplicateNode(id);
              }}
            >
              <Copy size={11} strokeWidth={1.85} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="wf-node-icon-btn danger"
              data-delete-node={id}
              title={t("wfDeleteNode")}
              aria-label={t("wfDeleteNode")}
              onClick={(e) => {
                e.stopPropagation();
                runtime.onDeleteNode(id);
              }}
            >
              <Trash2 size={11} strokeWidth={1.85} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {inputs.length > 0 || outputs.length > 0 ? (
        <div className="wf-ports-band">
          <div className="wf-ports-col wf-ports-in">
            {inputs.map((port) => {
              const color = PORT_CSS_VARS[port.portType] || "var(--port-text)";
              return (
                <div
                  key={port.id}
                  className={cn(
                    "wf-port-row wf-port-row-in",
                    port.highlighted && "is-highlighted",
                    port.dimmed && "is-dimmed"
                  )}
                >
                  <Handle
                    id={port.id}
                    type="target"
                    position={Position.Left}
                    data-port-type={port.portType}
                    aria-label={`${port.label} (${port.portType})`}
                    title={`${port.label} · ${port.portType}`}
                    className={cn(
                      "wf-handle wf-handle-in",
                      `port-${port.portType}`,
                      port.highlighted && "is-highlighted"
                    )}
                    style={{
                      backgroundColor: color,
                      borderColor: "var(--bg-elevated)",
                    }}
                  />
                  <span className="wf-port-label" title={`${port.label} (${port.portType})`}>
                    <span
                      className="wf-port-dot-legend"
                      style={{ backgroundColor: color }}
                      aria-hidden="true"
                    />
                    <span>{port.label}</span>
                  </span>
                </div>
              );
            })}
          </div>

          <div className="wf-ports-col wf-ports-out">
            {outputs.map((port) => {
              const color = PORT_CSS_VARS[port.portType] || "var(--port-text)";
              return (
                <div
                  key={port.id}
                  className={cn(
                    "wf-port-row wf-port-row-out",
                    port.highlighted && "is-highlighted",
                    port.dimmed && "is-dimmed"
                  )}
                >
                  <span className="wf-port-label" title={`${port.label} (${port.portType})`}>
                    <span>{port.label}</span>
                    <span
                      className="wf-port-dot-legend"
                      style={{ backgroundColor: color }}
                      aria-hidden="true"
                    />
                  </span>
                  <Handle
                    id={port.id}
                    type="source"
                    position={Position.Right}
                    data-port-type={port.portType}
                    aria-label={`${port.label} (${port.portType})`}
                    title={`${port.label} · ${port.portType}`}
                    className={cn("wf-handle wf-handle-out", `port-${port.portType}`)}
                    style={{
                      backgroundColor: color,
                      borderColor: "var(--bg-elevated)",
                    }}
                  />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="wf-node-body nodrag nopan">{children}</div>

      {isRunning && (hasProgressPct || progressMessage) ? (
        <div className="wf-node-progress-wrap nodrag nopan" data-wf-node-progress={id}>
          <div className="wf-node-progress-head">
            <span className="wf-node-progress-msg" title={progressMessage || undefined}>
              {progressMessage || t("wfNodeRunning")}
            </span>
            {hasProgressPct ? (
              <span className="tabular-nums">{clampedProgress}%</span>
            ) : null}
          </div>
          {hasProgressPct ? (
            <div className="wf-node-progress-track" aria-hidden="true">
              <div
                className="wf-node-progress-bar"
                style={{ width: `${clampedProgress}%` }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {nodeState?.error ? (
        <div className="wf-node-error nodrag nopan" role="alert">
          {nodeState.error}
        </div>
      ) : null}
    </div>
  );
};
