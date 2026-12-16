import * as React from "react";
import { useUpdateNodeInternals, type NodeProps } from "@xyflow/react";
import { Braces } from "lucide-react";
import { useI18n } from "../../../lib/i18n";
import type { TemplateNodeConfig } from "../../../lib/workflow-types";
import {
  extractTemplateVariables,
  normalizeTemplateVariables,
  type RfWorkflowNode,
  useWorkflowRuntime,
} from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const TemplateNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const updateNodeInternals = useUpdateNodeInternals();
  const cfg = (data?.config || { template: "", variables: [] }) as TemplateNodeConfig;

  const variables = React.useMemo(
    () => normalizeTemplateVariables(cfg.template || "", cfg.variables || []),
    [cfg.template, cfg.variables]
  );

  React.useEffect(() => {
    updateNodeInternals(id);
  }, [id, variables, updateNodeInternals]);

  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const renderedOut =
    typeof nodeState?.outputs?.out === "string" ? nodeState.outputs.out : "";

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="template"
      title={t("wfNodeTemplate")}
      label={data?.label}
      selected={selected}
      icon={<Braces size={13} strokeWidth={2} />}
      inputs={variables.map((name) => ({
        id: `var:${name}`,
        label: name,
        portType: "text",
      }))}
      outputs={[{ id: "out", label: t("wfPortOut"), portType: "text" }]}
    >
      <textarea
        className="wf-textarea wf-textarea-lg nodrag nopan nowheel"
        rows={6}
        value={cfg.template || ""}
        placeholder={t("wfTemplateTextPlaceholder")}
        aria-label={t("wfNodeTemplate")}
        onWheel={(e) => e.stopPropagation()}
        onChange={(e) => {
          const nextTemplate = e.target.value;
          const nextVars = extractTemplateVariables(nextTemplate);
          runtime.onUpdateNodeConfig(id, (prev) => ({
            ...prev,
            template: nextTemplate,
            variables: nextVars,
          }));
        }}
      />

      <div className="wf-template-vars">
        {variables.length > 0 ? (
          <>
            <span className="wf-mini-label">{t("wfTemplateVarsLabel")}</span>
            <div className="wf-chip-row">
              {variables.map((v) => (
                <span key={v} className="wf-var-pill">
                  {`{{${v}}}`}
                </span>
              ))}
            </div>
          </>
        ) : (
          <span className="wf-mini-hint">{t("wfTemplateNoVars")}</span>
        )}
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
    </WorkflowNodeShell>
  );
};
