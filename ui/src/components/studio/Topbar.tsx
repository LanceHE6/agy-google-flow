import * as React from "react";
import { Moon, PanelLeft, RefreshCw, Sparkles, Sun } from "lucide-react";
import { cn } from "../../lib/cn";
import { authBadgeInfo, formatCredits, isSafeAvatarUrl } from "../../lib/studio-utils";
import type { StudioState } from "../../lib/studio-types";
import type { ThemeMode } from "../../lib/theme";
import { StudioLogo } from "./StudioIcons";

export interface TopbarProps {
  state: StudioState;
  theme: ThemeMode;
  sidebarActive: boolean;
  busyCredits: boolean;
  showAuthDrawer: boolean;
  onToggleSidebar: () => void;
  onRefreshCredits: () => void;
  onToggleTheme: () => void;
  onToggleAuth: () => void;
}

export const Topbar: React.FC<TopbarProps> = ({
  state,
  theme,
  sidebarActive,
  busyCredits,
  showAuthDrawer,
  onToggleSidebar,
  onRefreshCredits,
  onToggleTheme,
  onToggleAuth,
}) => {
  const authInfo = authBadgeInfo(state.auth?.status);
  const rawAccountLabel = state.account?.email || state.auth?.accountHint || "";
  const accountLabel =
    rawAccountLabel || (state.auth?.status === "logged_in" ? "已登录账号" : "未登录");
  const avatarDataUrl = state.account?.avatarDataUrl || "";
  const avatarRingDataUrl = state.account?.avatarRingDataUrl || "";
  const [avatarFailedUrl, setAvatarFailedUrl] = React.useState("");
  const showAvatarImg = isSafeAvatarUrl(avatarDataUrl) && avatarFailedUrl !== avatarDataUrl;
  const showAvatarRing = isSafeAvatarUrl(avatarRingDataUrl);
  const avatarInitial = (rawAccountLabel || "U").trim().charAt(0).toUpperCase();
  const creditsLabel = formatCredits(state.account?.credits);

  return (
    <div id="topbar-slot">
      <header className="studio-topbar">
        <div className="topbar-left">
          <button
            className={cn("icon-btn", sidebarActive && "active-toggle")}
            id="btn-toggle-sidebar"
            type="button"
            title="展开或收起侧边栏"
            aria-label="展开或收起侧边栏"
            aria-pressed={sidebarActive}
            onClick={onToggleSidebar}
          >
            <PanelLeft size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <div className="brand">
            <div className="brand-logo">
              <StudioLogo />
            </div>
            <h1 className="brand-title">Google Flow Studio</h1>
          </div>
        </div>

        <div className="topbar-right">
          <div className="credits-pill" id="credits-pill">
            <span className="credits-pill-val">
              <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{creditsLabel}</span>
            </span>
            <button
              className={cn("credits-refresh-btn", busyCredits && "is-spinning")}
              id="btn-refresh-credits"
              type="button"
              title="同步账号状态与实时积分"
              aria-label="同步账号状态与实时积分"
              disabled={busyCredits}
              onClick={onRefreshCredits}
            >
              <RefreshCw size={12.5} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          <div className="topbar-actions">
            <button
              className="icon-btn"
              id="btn-toggle-theme"
              type="button"
              title={theme === "dark" ? "切换为浅色主题" : "切换为深色主题"}
              aria-label={theme === "dark" ? "切换为浅色主题" : "切换为深色主题"}
              onClick={onToggleTheme}
            >
              {theme === "dark" ? (
                <Sun size={14} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Moon size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>

            <button
              className={cn("user-account-pill", showAuthDrawer && "active-toggle")}
              id="btn-toggle-auth-drawer"
              type="button"
              title={`${accountLabel}${showAvatarRing ? " · Pro 会员" : ""} · 管理账号与会话`}
              aria-label={`账号管理：${accountLabel}，状态${authInfo.label}`}
              onClick={onToggleAuth}
            >
              <span className={cn("user-avatar-wrap", showAvatarRing && "has-ring")}>
                {showAvatarImg ? (
                  <img
                    className="user-avatar-img"
                    src={avatarDataUrl}
                    alt="账号头像"
                    onError={() => setAvatarFailedUrl(avatarDataUrl)}
                  />
                ) : (
                  <span className="user-avatar-fallback" aria-hidden="true">
                    {avatarInitial}
                  </span>
                )}
                {showAvatarRing ? (
                  <img
                    className="user-avatar-ring"
                    src={avatarRingDataUrl}
                    alt=""
                    aria-hidden="true"
                  />
                ) : null}
              </span>
              <span className="account-email">{accountLabel}</span>
              <span className={cn("badge", authInfo.cls)}>{authInfo.label}</span>
            </button>
          </div>
        </div>
      </header>
    </div>
  );
};
