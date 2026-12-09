import * as React from "react";
import { X } from "lucide-react";
import { useI18n } from "../../lib/i18n";
import { Dialog } from "../ui/dialog";

export interface CreateProjectModalProps {
  open: boolean;
  titleDraft: string;
  busyProject: boolean;
  onChangeTitle: (val: string) => void;
  onClose: () => void;
  onConfirm: () => void;
}

export const CreateProjectModal: React.FC<CreateProjectModalProps> = ({
  open,
  titleDraft,
  busyProject,
  onChangeTitle,
  onClose,
  onConfirm,
}) => {
  const { t } = useI18n();
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!busyProject) onClose();
      }}
      backdropId="project-modal-backdrop"
      modalId="create-project-modal"
      topLayer
      zIndex={120}
      ariaLabel={t("createProjectTitle")}
      closeOnBackdropClick={!busyProject}
      initialFocusRef={inputRef}
    >
      <div className="modal-header">
        <h2 className="modal-title">{t("createProjectTitle")}</h2>
        <button
          className="modal-close-btn"
          id="btn-close-project-modal"
          type="button"
          title={t("close")}
          aria-label={t("close")}
          disabled={busyProject}
          onClick={onClose}
        >
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-body">
        <div className="field">
          <label htmlFor="new-project-title-input">{t("projectTitleLabel")}</label>
          <input
            ref={inputRef}
            id="new-project-title-input"
            type="text"
            placeholder={t("projectTitlePlaceholder")}
            value={titleDraft}
            disabled={busyProject}
            onChange={(e) => onChangeTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onConfirm();
              }
            }}
          />
        </div>
      </div>

      <div className="modal-footer">
        <span className="muted-text">{t("createProjectHint")}</span>
        <button
          className="btn btn-primary btn-sm"
          id="btn-confirm-create-project"
          type="button"
          disabled={busyProject}
          onClick={onConfirm}
        >
          {busyProject ? t("creating") : t("createAndSwitch")}
        </button>
      </div>
    </Dialog>
  );
};
