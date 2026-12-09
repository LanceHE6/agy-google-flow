import * as React from "react";
import { X } from "lucide-react";
import { cn } from "../../lib/cn";
import type { ResolvedAlert } from "../../lib/studio-types";

export interface ToastAlertProps {
  alert: ResolvedAlert | null;
  onDismiss: (alert: ResolvedAlert) => void;
}

export const ToastAlert: React.FC<ToastAlertProps> = ({ alert, onDismiss }) => {
  const isError = alert?.level === "err";
  return (
    <div id="alert-slot">
      {alert ? (
        <div
          className={cn("alert-banner", alert.level)}
          role={isError ? "alert" : "status"}
          aria-live={isError ? "assertive" : "polite"}
          aria-atomic="true"
        >
          <div className="alert-banner-text">{alert.text}</div>
          <button
            className="alert-dismiss"
            id="btn-dismiss-alert"
            type="button"
            aria-label="关闭提示"
            onClick={() => onDismiss(alert)}
          >
            <X size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
};

export interface InlineModalAlertProps {
  slotId?: string;
  alert: ResolvedAlert | null;
  onDismiss: (alert: ResolvedAlert) => void;
}

export const InlineModalAlert: React.FC<InlineModalAlertProps> = ({
  slotId,
  alert,
  onDismiss,
}) => {
  const isError = alert?.level === "err";
  return (
    <div id={slotId}>
      {alert ? (
        <div
          className={cn("modal-inline-alert", alert.level)}
          role={isError ? "alert" : "status"}
          aria-live={isError ? "assertive" : "polite"}
          aria-atomic="true"
        >
          <div className="modal-inline-alert-text">{alert.text}</div>
          <button
            className="modal-inline-alert-dismiss"
            type="button"
            aria-label="关闭提示"
            onClick={() => onDismiss(alert)}
          >
            <X size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
};
