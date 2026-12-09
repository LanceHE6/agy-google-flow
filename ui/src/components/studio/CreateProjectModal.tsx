import * as React from "react";
import { X } from "lucide-react";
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
      ariaLabel="新建项目"
      closeOnBackdropClick={!busyProject}
      initialFocusRef={inputRef}
    >
      <div className="modal-header">
        <h2 className="modal-title">新建项目</h2>
        <button
          className="modal-close-btn"
          id="btn-close-project-modal"
          type="button"
          title="关闭"
          aria-label="关闭新建项目窗口"
          disabled={busyProject}
          onClick={onClose}
        >
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-body">
        <div className="field">
          <label htmlFor="new-project-title-input">
            项目名称（可选，留空将由 Flow 自动命名）
          </label>
          <input
            ref={inputRef}
            id="new-project-title-input"
            type="text"
            placeholder="例如：角色设定集 / 短片分镜"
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
        <span className="muted-text">创建后将自动切换为当前项目</span>
        <button
          className="btn btn-primary btn-sm"
          id="btn-confirm-create-project"
          type="button"
          disabled={busyProject}
          onClick={onConfirm}
        >
          {busyProject ? "创建中…" : "创建并切换"}
        </button>
      </div>
    </Dialog>
  );
};
