import * as React from "react";
import { KeyRound, Monitor, X } from "lucide-react";
import { cn } from "../../lib/cn";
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
  const [authTab, setAuthTab] = React.useState<"cookie" | "window">("cookie");
  const [cookieText, setCookieText] = React.useState("");
  const [accountsCookieText, setAccountsCookieText] = React.useState("");
  const inputRef = React.useRef<HTMLTextAreaElement | null>(null);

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
      ariaLabel="账号与会话"
      initialFocusRef={inputRef}
    >
      <div className="modal-header">
        <h2 className="modal-title">账号与会话</h2>
        <button
          className="modal-close-btn"
          id="btn-close-auth-drawer"
          type="button"
          title="关闭"
          aria-label="关闭账号与会话"
          onClick={onClose}
        >
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-body">
        <InlineModalAlert
          slotId="auth-inline-alert-slot"
          alert={activeAlert}
          onDismiss={onDismissAlert}
        />

        <div className="flow-mode-tabs" role="tablist" aria-label="登录方式">
          <button
            id="auth-tab-cookie"
            className={cn("flow-mode-tab", authTab === "cookie" && "active")}
            type="button"
            role="tab"
            aria-selected={authTab === "cookie"}
            onClick={() => setAuthTab("cookie")}
          >
            <KeyRound size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>Cookie 导入</span>
          </button>
          <button
            id="auth-tab-window"
            className={cn("flow-mode-tab", authTab === "window" && "active")}
            type="button"
            role="tab"
            aria-selected={authTab === "window"}
            onClick={() => setAuthTab("window")}
          >
            <Monitor size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>独立窗口登录</span>
          </button>
        </div>

        <div className="muted-text tabular-nums">
          {auth?.lastVerifiedAt
            ? `上次验证：${formatTime(auth.lastVerifiedAt)}`
            : "当前尚未验证会话"}
        </div>

        {authTab === "cookie" ? (
          <>
            <div className="frames-hint">
              无桌面环境推荐：新开无痕窗口登录 Flow，第 1 框导出 <code>flow.google.com</code> 的 Cookie；第 2 框访问 <code>accounts.google.com/robots.txt</code>（200 不跳转）导出含 <code>LSID</code> / <code>__Host-1PLSID</code> 的 Cookie，导入验证后直接关闭无痕窗口（勿点击退出）。
            </div>

            <div className="field">
              <label htmlFor="cookie-input">
                flow.google.com Cookie（必填，提交后自动清空）
              </label>
              <textarea
                ref={inputRef}
                id="cookie-input"
                className="mono-textarea"
                value={cookieText}
                placeholder="粘贴导出的 JSON、Cookie 请求头或 cookies.txt"
                onChange={(e) => setCookieText(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="accounts-cookie-input">
                accounts.google.com 续期 Cookie（可选，建议填写以长期保活）
              </label>
              <textarea
                id="accounts-cookie-input"
                className="mono-textarea"
                value={accountsCookieText}
                placeholder="在同一无痕窗口打开 accounts.google.com/robots.txt 导出 Cookie（需包含 LSID / __Host-1PLSID）"
                onChange={(e) => setAccountsCookieText(e.target.value)}
              />
            </div>
          </>
        ) : (
          <div className="frames-hint">
            适用于带图形桌面的环境。点击下方按钮将使用独立浏览器配置文件启动 Chrome；完成登录后关闭窗口，再点击「检测会话」即可持续保活。
          </div>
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
          退出并清除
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
              打开 Flow 网页
            </button>
          ) : null}
          <button
            className="btn btn-sm"
            id="btn-check-auth"
            type="button"
            disabled={busyAuth}
            onClick={onCheckAuth}
          >
            检测会话
          </button>
          {authTab === "cookie" ? (
            <button
              className="btn btn-primary btn-sm"
              id="btn-import-cookies"
              type="button"
              disabled={busyAuth}
              onClick={handleImport}
            >
              {busyAuth ? "验证中…" : "导入并验证"}
            </button>
          ) : (
            <button
              className="btn btn-primary btn-sm"
              id="btn-open-login-window"
              type="button"
              disabled={busyAuth}
              onClick={onOpenLoginWindow}
            >
              {busyAuth ? "启动中…" : "启动登录窗口"}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
};
