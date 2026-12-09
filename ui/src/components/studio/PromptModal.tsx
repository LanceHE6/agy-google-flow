import * as React from "react";
import { X } from "lucide-react";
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
  return (
    <Dialog
      open={Boolean(job)}
      onClose={onClose}
      backdropId="prompt-modal-backdrop"
      modalId="prompt-modal"
      zIndex={90}
      ariaLabel="完整提示词"
    >
      {job ? (
        <>
          <div className="modal-header">
            <h2 className="modal-title">完整提示词</h2>
            <button
              className="modal-close-btn"
              id="btn-close-prompt-modal"
              type="button"
              title="关闭"
              aria-label="关闭完整提示词"
              onClick={onClose}
            >
              <X size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          <div className="modal-body">
            <div className="field">
              <label>原始提示词</label>
              <div className="prompt-modal-box">{job.prompt || ""}</div>
            </div>
            {job.optimizedPrompt ? (
              <div className="field">
                <label>润色后执行提示词</label>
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
              复用参数
            </button>
            <button
              className="btn btn-primary btn-sm"
              id="btn-prompt-copy"
              type="button"
              onClick={() => onCopyPrompt(job.prompt || "")}
            >
              复制提示词
            </button>
          </div>
        </>
      ) : null}
    </Dialog>
  );
};
