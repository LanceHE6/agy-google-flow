import * as React from "react";
import { Images, Moon, PanelLeft, RefreshCw, Sparkles, Sun, Workflow } from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { authBadgeInfo, formatCredits, isSafeAvatarUrl } from "../../lib/studio-utils";
import type { StudioState, StudioView } from "../../lib/studio-types";
import type { ThemeMode } from "../../lib/theme";
import { StudioLogo } from "./StudioIcons";

export interface TopbarProps {
  state: StudioState;
  theme: ThemeMode;
  activeView: StudioView;
  sidebarActive: boolean;
  busyCredits: boolean;
  showAuthDrawer: boolean;
  onSwitchView: (view: StudioView) => void;
  onToggleSidebar: () => void;
  onRefreshCredits: () => void;
  onToggleTheme: () => void;
  onToggleAuth: () => void;
}

export const Topbar: React.FC<TopbarProps> = ({
  state,
  theme,
  activeView,
  sidebarActive,
  busyCredits,
  showAuthDrawer,
  onSwitchView,
  onToggleSidebar,
  onRefreshCredits,
  onToggleTheme,
  onToggleAuth,
}) => {
  const { t, lang } = useI18n();
  const authInfo = authBadgeInfo(state.auth?.status, lang);
  const rawAccountLabel = state.account?.email || state.auth?.accountHint || "";
  const accountLabel =
    rawAccountLabel ||
    (state.auth?.status === "logged_in" ? t("loggedInAccount") : t("notLoggedIn"));
  const avatarDataUrl = state.account?.avatarDataUrl || "";
  const avatarRingDataUrl = state.account?.avatarRingDataUrl || "";
  const [avatarFailedUrl, setAvatarFailedUrl] = React.useState("");
  const showAvatarImg = isSafeAvatarUrl(avatarDataUrl) && avatarFailedUrl !== avatarDataUrl;
  const showAvatarRing = isSafeAvatarUrl(avatarRingDataUrl);
  const avatarInitial = (rawAccountLabel || "U").trim().charAt(0).toUpperCase();
  const rawCredits = formatCredits(state.account?.credits);
  const creditsLabel =
    lang === "en" ? rawCredits.replace("积分", "credits") : rawCredits;

  return (
    <div id="topbar-slot">
      <header className="studio-topbar">
        <div className="topbar-left">
          <button
            className={cn("icon-btn", sidebarActive && "active-toggle")}
            id="btn-toggle-sidebar"
            type="button"
            title={t("toggleSidebar")}
            aria-label={t("toggleSidebar")}
            aria-pressed={sidebarActive}
            onClick={onToggleSidebar}
          >
            <PanelLeft size={16} strokeWidth={1.75} aria-hidden="true" />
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
              title={t("syncCreditsTitle")}
              aria-label={t("syncCreditsTitle")}
              disabled={busyCredits}
              onClick={onRefreshCredits}
            >
              <RefreshCw size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          <div className="topbar-actions">
            <div
              className="topbar-view-switch"
              id="view-switcher"
              role="tablist"
              aria-label={t("viewSwitchLabel")}
            >
              <button
                className={cn("topbar-view-btn", activeView === "gallery" && "active")}
                id="btn-view-gallery"
                type="button"
                role="tab"
                aria-selected={activeView === "gallery"}
                onClick={() => onSwitchView("gallery")}
              >
                <Images size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>{t("viewGallery")}</span>
              </button>
              <button
                className={cn("topbar-view-btn", activeView === "workflow" && "active")}
                id="btn-view-workflow"
                type="button"
                role="tab"
                aria-selected={activeView === "workflow"}
                onClick={() => onSwitchView("workflow")}
              >
                <Workflow size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>{t("viewWorkflow")}</span>
              </button>
            </div>

            <button
              className="icon-btn"
              id="btn-toggle-theme"
              type="button"
              title={theme === "dark" ? t("switchToLight") : t("switchToDark")}
              aria-label={theme === "dark" ? t("switchToLight") : t("switchToDark")}
              onClick={onToggleTheme}
            >
              {theme === "dark" ? (
                <Sun size={15} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Moon size={15} strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>

            <button
              className={cn("user-account-pill", showAuthDrawer && "active-toggle")}
              id="btn-toggle-auth-drawer"
              type="button"
              title={`${accountLabel}${showAvatarRing ? " · Pro" : ""} · ${t("manageAccountTitle")}`}
              aria-label={`${accountLabel}`}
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
