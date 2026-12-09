import * as React from "react";
import { X } from "lucide-react";
import type { ConfirmModalConfig } from "../../lib/studio-types";
import { Dialog } from "../ui/dialog";
import { useI18n } from "../../lib/i18n";

export interface ConfirmModalProps {
  config: ConfirmModalConfig | null;
  onClose: () => void;
  onConfirm: (checked?: boolean) => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  config,
  onClose,
  onConfirm,
}) => {
  const { t } = useI18n();
  const [checked, setChecked] = React.useState(false);

  React.useEffect(() => {
    setChecked(Boolean(config?.checkboxDefaultChecked));
  }, [config]);

  return (
    <Dialog
      open={Boolean(config)}
      onClose={onClose}
      backdropId="confirm-modal-backdrop"
      modalId="confirm-modal"
      topLayer
      zIndex={120}
      className="confirm-dialog"
      ariaLabel={config?.title || t("confirmAction")}
    >
      {config ? (
        <>
          <div className="modal-header">
            <h2 className="modal-title">{config.title}</h2>
            <button
              className="modal-close-btn"
              id="btn-confirm-cancel-x"
              type="button"
              aria-label={t("cancel")}
              onClick={onClose}
            >
              <X size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          <div className="modal-body">
            <p className="confirm-message">{config.message}</p>
            {config.checkboxLabel ? (
              <label
                className="row"
                htmlFor="confirm-modal-checkbox"
                style={{ cursor: "pointer", userSelect: "none", fontSize: "12px", color: "var(--fg-2)" }}
              >
                <input
                  id="confirm-modal-checkbox"
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => setChecked(e.target.checked)}
                />
                <span>{config.checkboxLabel}</span>
              </label>
            ) : null}
          </div>

          <div className="modal-footer">
            <button
              className="btn btn-sm"
              id="btn-confirm-cancel"
              type="button"
              onClick={onClose}
            >
              {t("cancel")}
            </button>
            <button
              className="btn btn-sm btn-danger"
              id="btn-confirm-ok"
              type="button"
              onClick={() => onConfirm(config.checkboxLabel ? checked : undefined)}
            >
              {config.confirmText || t("confirm")}
            </button>
          </div>
        </>
      ) : null}
    </Dialog>
  );
};
