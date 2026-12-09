import * as React from "react";
import { X } from "lucide-react";
import { useI18n } from "../../lib/i18n";
import type { Job } from "../../lib/studio-types";
import { Dialog } from "../ui/dialog";

export interface PromptModalProps {
  job: Job | null;
  onClose: () => void;
  onReuseJob: (jobId: string) => void;
  onCopyPrompt: (text: string) => void;
}

export const PromptModal: React.FC<PromptModalProps> = ({
  job,
  onClose,
  onReuseJob,
  onCopyPrompt,
}) => {
  const { t } = useI18n();
  return (
    <Dialog
      open={Boolean(job)}
      onClose={onClose}
      backdropId="prompt-modal-backdrop"
      modalId="prompt-modal"
      zIndex={90}
      ariaLabel={t("promptModalTitle")}
    >
      {job ? (
        <>
          <div className="modal-header">
            <h2 className="modal-title">{t("promptModalTitle")}</h2>
            <button
              className="modal-close-btn"
              id="btn-close-prompt-modal"
              type="button"
              title={t("close")}
              aria-label={t("close")}
              onClick={onClose}
            >
              <X size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          <div className="modal-body">
            <div className="field">
              <label>{t("promptModalTitle")}</label>
              <div className="prompt-modal-box">{job.prompt || ""}</div>
            </div>
            {job.optimizedPrompt ? (
              <div className="field">
                <label>Optimized Prompt</label>
                <div className="prompt-modal-box">{job.optimizedPrompt}</div>
              </div>
            ) : null}
          </div>

          <div className="modal-footer">
            <button
              className="btn btn-sm"
              id="btn-prompt-reuse"
              type="button"
              onClick={() => onReuseJob(job.id)}
            >
              {t("reuseParams")}
            </button>
            <button
              className="btn btn-primary btn-sm"
              id="btn-prompt-copy"
              type="button"
              onClick={() => onCopyPrompt(job.prompt || "")}
            >
              {t("copyPrompt")}
            </button>
          </div>
        </>
      ) : null}
    </Dialog>
  );
};
