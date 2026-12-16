import * as React from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  useReactFlow,
  type EdgeProps,
} from "@xyflow/react";
import { X } from "lucide-react";
import { useI18n } from "../../lib/i18n";
import { PORT_CSS_VARS, type RfWorkflowEdge } from "../../lib/workflow-utils";

export const TypedEdge: React.FC<EdgeProps<RfWorkflowEdge>> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data,
  markerEnd,
}) => {
  const { t } = useI18n();
  const { deleteElements } = useReactFlow();
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const portType = data?.portType || "text";
  const strokeColor = PORT_CSS_VARS[portType] || "var(--port-text)";
  const isRunning = Boolean(data?.isRunning);

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        interactionWidth={18}
        className={isRunning ? "wf-edge-running" : undefined}
        style={{
          stroke: strokeColor,
          strokeWidth: selected ? 3 : 2.25,
          opacity: selected ? 1 : 0.88,
          ...(isRunning ? { strokeDasharray: "6 4" } : {}),
        }}
      />
      {selected ? (
        <EdgeLabelRenderer>
          <div
            className="wf-edge-delete-wrap nodrag nopan"
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
          >
            <button
              type="button"
              className="wf-edge-delete-btn"
              title={t("wfDeleteConnection")}
              aria-label={t("wfDeleteConnection")}
              onClick={(e) => {
                e.stopPropagation();
                deleteElements({ edges: [{ id }] });
              }}
            >
              <X size={11} strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
};
