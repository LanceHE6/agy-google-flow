import * as React from "react";
import { Copy, Eye, Sparkles, X } from "lucide-react";
import { useI18n } from "../../lib/i18n";
import type { WorkflowDefinition } from "../../lib/workflow-types";
import { Dialog } from "../ui/dialog";

export interface WorkflowPresetsModalProps {
  open: boolean;
  presets: WorkflowDefinition[];
  onClose: () => void;
  onPreviewPreset: (presetId: string) => void;
  onClonePreset: (presetId: string) => void;
}

export const WorkflowPresetsModal: React.FC<WorkflowPresetsModalProps> = ({
  open,
  presets,
  onClose,
  onPreviewPreset,
  onClonePreset,
}) => {
  const { t } = useI18n();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      backdropId="wf-presets-backdrop"
      modalId="wf-presets-modal"
      topLayer
      zIndex={110}
      className="wf-presets-dialog"
      ariaLabel={t("wfPresetModalTitle")}
    >
      <div className="modal-header">
        <h2 className="modal-title">
          <Sparkles size={15} strokeWidth={1.85} style={{ display: "inline", marginRight: 6 }} />
          {t("wfPresetModalTitle")}
        </h2>
        <button
          className="modal-close-btn"
          id="btn-close-wf-presets"
          type="button"
          title={t("close")}
          aria-label={t("close")}
          onClick={onClose}
        >
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-body">
        <div className="muted-text">{t("wfPresetModalSubtitle")}</div>

        <div className="wf-presets-list">
          {presets.map((preset) => (
            <div key={preset.id} className="wf-preset-card" data-preset-card={preset.id}>
              <div className="wf-preset-card-head">
                <div className="wf-preset-card-title">{preset.name}</div>
                <div className="row" style={{ gap: 4 }}>
                  <span className="badge badge-muted">
                    {t("wfNodesCount", { n: preset.nodes.length })}
                  </span>
                  <span className="badge badge-muted">
                    {t("wfEdgesCount", { n: preset.edges.length })}
                  </span>
                </div>
              </div>
              {preset.description ? (
                <div className="wf-preset-card-desc">{preset.description}</div>
              ) : null}
              <div className="wf-preset-card-actions">
                <button
                  type="button"
                  className="btn btn-xs"
                  data-preview-preset={preset.id}
                  onClick={() => {
                    onPreviewPreset(preset.id);
                    onClose();
                  }}
                >
                  <Eye size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t("wfPreviewPreset")}</span>
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  data-clone-preset={preset.id}
                  onClick={() => {
                    onClonePreset(preset.id);
                    onClose();
                  }}
                >
                  <Copy size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t("wfUsePreset")}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
};
