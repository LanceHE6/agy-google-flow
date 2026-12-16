import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Type } from "lucide-react";
import { useI18n } from "../../../lib/i18n";
import type { PromptNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const PromptNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || { text: "" }) as PromptNodeConfig;

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="prompt"
      title={t("wfNodePrompt")}
      label={data?.label}
      selected={selected}
      icon={<Type size={13} strokeWidth={2} />}
      outputs={[{ id: "out", label: t("wfPortOut"), portType: "text" }]}
    >
      <textarea
        className="wf-textarea wf-textarea-lg nodrag nopan nowheel"
        rows={6}
        value={cfg.text || ""}
        placeholder={t("wfPromptTextPlaceholder")}
        aria-label={t("wfNodePrompt")}
        onWheel={(e) => e.stopPropagation()}
        onChange={(e) => {
          const val = e.target.value;
          runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, text: val }));
        }}
      />
    </WorkflowNodeShell>
  );
};
