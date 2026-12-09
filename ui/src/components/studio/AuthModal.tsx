import * as React from "react";
import { KeyRound, Monitor, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { formatTime } from "../../lib/studio-utils";
import type { AuthState, ResolvedAlert } from "../../lib/studio-types";
import { Dialog } from "../ui/dialog";
import { InlineModalAlert } from "./ToastAlert";

export interface AuthModalProps {
  open: boolean;
  auth: AuthState;
  busyAuth: boolean;
  activeAlert: ResolvedAlert | null;
  onDismissAlert: (alert: ResolvedAlert) => void;
  onClose: () => void;
  onImportCookies: (cookiesText: string, accountsCookiesText?: string) => void;
  onOpenLoginWindow: () => void;
  onCheckAuth: () => void;
  onOpenExternalFlow: () => void;
  onClearAuth: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  open,
  auth,
  busyAuth,
  activeAlert,
  onDismissAlert,
  onClose,
  onImportCookies,
  onOpenLoginWindow,
  onCheckAuth,
  onOpenExternalFlow,
  onClearAuth,
}) => {
  const { t } = useI18n();
  // Standalone login window is first and default
  const [authTab, setAuthTab] = React.useState<"window" | "cookie">("window");
  const [cookieText, setCookieText] = React.useState("");
  const [accountsCookieText, setAccountsCookieText] = React.useState("");
  const inputRef = React.useRef<HTMLTextAreaElement | null>(null);
  const windowBtnRef = React.useRef<HTMLButtonElement | null>(null);

  const handleImport = () => {
    const trimmed = cookieText.trim();
    const trimmedAcc = accountsCookieText.trim();
    if (!trimmed) {
      onImportCookies("", trimmedAcc);
      inputRef.current?.focus();
      return;
    }
    setCookieText("");
    setAccountsCookieText("");
    onImportCookies(trimmed, trimmedAcc);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      backdropId="auth-modal-backdrop"
      modalId="auth-drawer"
      zIndex={80}
      ariaLabel={t("authTitle")}
      initialFocusRef={authTab === "cookie" ? inputRef : windowBtnRef}
    >
      <div className="modal-header">
        <h2 className="modal-title">{t("authTitle")}</h2>
        <button
          className="modal-close-btn"
          id="btn-close-auth-drawer"
          type="button"
          title={t("close")}
          aria-label={t("close")}
          onClick={onClose}
        >
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-body">
        <InlineModalAlert
          slotId="auth-inline-alert-slot"
          alert={activeAlert}
          onDismiss={onDismissAlert}
        />

        <div className="flow-mode-tabs" role="tablist" aria-label={t("loginMethod")}>
          <button
            id="auth-tab-window"
            className={cn("flow-mode-tab", authTab === "window" && "active")}
            type="button"
            role="tab"
            aria-selected={authTab === "window"}
            onClick={() => setAuthTab("window")}
          >
            <Monitor size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{t("tabWindowLogin")}</span>
          </button>
          <button
            id="auth-tab-cookie"
            className={cn("flow-mode-tab", authTab === "cookie" && "active")}
            type="button"
            role="tab"
            aria-selected={authTab === "cookie"}
            onClick={() => setAuthTab("cookie")}
          >
            <KeyRound size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{t("tabCookieImport")}</span>
          </button>
        </div>

        <div className="muted-text tabular-nums">
          {auth?.lastVerifiedAt
            ? t("lastVerified", { time: formatTime(auth.lastVerifiedAt) })
            : t("notVerifiedYet")}
        </div>

        {authTab === "window" ? (
          <div className="frames-hint">{t("windowLoginHint")}</div>
        ) : (
          <>
            <div className="frames-hint">{t("cookieImportHint")}</div>

            <div className="field">
              <label htmlFor="cookie-input">{t("flowCookieLabel")}</label>
              <textarea
                ref={inputRef}
                id="cookie-input"
                className="mono-textarea"
                value={cookieText}
                placeholder={t("flowCookiePlaceholder")}
                onChange={(e) => setCookieText(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="accounts-cookie-input">{t("accountsCookieLabel")}</label>
              <textarea
                id="accounts-cookie-input"
                className="mono-textarea"
                value={accountsCookieText}
                placeholder={t("accountsCookiePlaceholder")}
                onChange={(e) => setAccountsCookieText(e.target.value)}
              />
            </div>
          </>
        )}
      </div>

      <div className="modal-footer">
        <button
          className="btn btn-sm btn-danger"
          id="btn-clear-auth"
          type="button"
          disabled={busyAuth}
          onClick={onClearAuth}
        >
          {t("clearAuth")}
        </button>

        <div className="row">
          {authTab === "window" ? (
            <button
              className="btn btn-sm"
              id="btn-open-flow"
              type="button"
              disabled={busyAuth}
              onClick={onOpenExternalFlow}
            >
              {t("openFlowWeb")}
            </button>
          ) : null}
          <button
            className="btn btn-sm"
            id="btn-check-auth"
            type="button"
            disabled={busyAuth}
            onClick={onCheckAuth}
          >
            {t("checkSession")}
          </button>
          {authTab === "cookie" ? (
            <button
              className="btn btn-primary btn-sm"
              id="btn-import-cookies"
              type="button"
              disabled={busyAuth}
              onClick={handleImport}
            >
              {busyAuth ? t("verifying") : t("importAndVerify")}
            </button>
          ) : (
            <button
              ref={windowBtnRef}
              className="btn btn-primary btn-sm"
              id="btn-open-login-window"
              type="button"
              disabled={busyAuth}
              onClick={onOpenLoginWindow}
            >
              {busyAuth ? t("launching") : t("launchLoginWindow")}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
};
