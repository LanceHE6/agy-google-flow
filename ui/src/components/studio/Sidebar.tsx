import * as React from "react";
import {
  Check,
  ChevronDown,
  Film,
  FolderSync,
  Image as ImageIcon,
  Layers,
  ListChecks,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Workflow,
  X,
} from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n, type I18nKey } from "../../lib/i18n";
import type { FilterView, StudioState, StudioView, SyncProgress } from "../../lib/studio-types";
import type { WorkflowDefinition } from "../../lib/workflow-types";

export interface SidebarProps {
  state: StudioState;
  activeView: StudioView;
  activeFilter: FilterView;
  counts: { all: number; image: number; video: number; queue: number };
  workflows: WorkflowDefinition[];
  presets: WorkflowDefinition[];
  activeWorkflowId: string;
  isNarrow: boolean;
  sidebarCollapsedWide: boolean;
  sidebarOpenNarrow: boolean;
  busyProject: boolean;
  busySyncMedia: boolean;
  syncProgress?: SyncProgress | null;
  hasAvailableUpdate?: boolean;
  onCloseNarrow: () => void;
  onSelectFilter: (filter: FilterView) => void;
  onSelectWorkflow: (workflowId: string) => void;
  onCreateWorkflow: () => void;
  onOpenPresetsModal: () => void;
  onRefreshProjects: () => void;
  onOpenCreateProject: () => void;
  onSelectProject: (projectId: string) => void;
  onSyncProjectMedia: () => void;
  onOpenSettings: () => void;
}

const NAV_ITEMS: Array<{
  id: FilterView;
  labelKey: I18nKey;
  Icon: React.FC<{ size?: number; strokeWidth?: number }>;
}> = [
  { id: "all", labelKey: "filterAll", Icon: Layers },
  { id: "image", labelKey: "filterImage", Icon: ImageIcon },
  { id: "video", labelKey: "filterVideo", Icon: Film },
  { id: "queue", labelKey: "filterQueue", Icon: ListChecks },
];

export const Sidebar: React.FC<SidebarProps> = ({
  state,
  activeView,
  activeFilter,
  counts,
  workflows,
  presets,
  activeWorkflowId,
  isNarrow,
  sidebarCollapsedWide,
  sidebarOpenNarrow,
  busyProject,
  busySyncMedia,
  syncProgress,
  hasAvailableUpdate = false,
  onCloseNarrow,
  onSelectFilter,
  onSelectWorkflow,
  onCreateWorkflow,
  onOpenPresetsModal,
  onRefreshProjects,
  onOpenCreateProject,
  onSelectProject,
  onSyncProjectMedia,
  onOpenSettings,
}) => {
  const { t } = useI18n();
  const asideRef = React.useRef<HTMLElement | null>(null);
  const projectMenuWrapRef = React.useRef<HTMLDivElement | null>(null);
  const [projectMenuOpen, setProjectMenuOpen] = React.useState(false);
  const isHidden = isNarrow ? !sidebarOpenNarrow : sidebarCollapsedWide;

  React.useEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    if (isHidden) {
      el.setAttribute("inert", "");
    } else {
      el.removeAttribute("inert");
    }
  }, [isHidden]);

  React.useEffect(() => {
    if (!projectMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        projectMenuWrapRef.current &&
        !projectMenuWrapRef.current.contains(e.target as Node)
      ) {
        setProjectMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setProjectMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [projectMenuOpen]);

  const projectId = state.account?.activeProjectId || "";
  const projectTitle = state.account?.activeProjectTitle || "";
  const projectList = Array.isArray(state.account?.projects) ? state.account.projects : [];
  const projectOptions = React.useMemo(() => {
    const list = [...projectList];
    if (projectId && !list.some((p) => p.id === projectId)) {
      list.unshift({ id: projectId, title: projectTitle });
    }
    return list;
  }, [projectList, projectId, projectTitle]);

  const activeProjectObj = projectOptions.find((p) => p.id === projectId);
  const activeProjectLabel = activeProjectObj
    ? activeProjectObj.title || `${t("unnamedProject")} ${activeProjectObj.id.slice(0, 8)}`
    : projectTitle || (projectId ? `${t("unnamedProject")} ${projectId.slice(0, 8)}` : "");

  const projectTooltip =
    activeProjectLabel && projectId
      ? `${activeProjectLabel} (${projectId})`
      : activeProjectLabel || projectId;

  const showSyncProgress = busySyncMedia || Boolean(syncProgress?.active);
  const syncPct = Math.max(4, Math.min(100, Math.round(syncProgress?.percent ?? 10)));
  const syncLabel =
    syncProgress?.total && syncProgress.total > 0
      ? `${syncProgress.current}/${syncProgress.total} · ${syncPct}%`
      : syncProgress?.message || t("syncingMedia");

  return (
    <div id="sidebar-slot">
      {isNarrow && sidebarOpenNarrow ? (
        <div
          className="sidebar-backdrop"
          id="sidebar-backdrop"
          onClick={onCloseNarrow}
        />
      ) : null}
      <aside
        ref={asideRef}
        id="studio-sidebar"
        className={cn(
          "studio-sidebar",
          !isNarrow && sidebarCollapsedWide && "collapsed-wide",
          isNarrow && sidebarOpenNarrow && "open-narrow"
        )}
        aria-label={t("navLabel")}
        aria-hidden={isHidden ? "true" : "false"}
      >
        {activeView === "workflow" ? (
          <div className="sidebar-section">
            <div className="sidebar-section-header">
              <span className="sidebar-label">{t("wfListTitle")}</span>
              <div className="row" style={{ gap: 4 }}>
                <button
                  className="btn btn-xs btn-tinted"
                  id="btn-sidebar-new-workflow"
                  type="button"
                  title={t("wfNew")}
                  onClick={() => {
                    onCreateWorkflow();
                    if (isNarrow) onCloseNarrow();
                  }}
                >
                  <Plus size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t("wfNew")}</span>
                </button>
                <button
                  className="sidebar-close-btn"
                  id="btn-close-sidebar"
                  type="button"
                  title={t("collapseSidebar")}
                  aria-label={t("collapseSidebar")}
                  onClick={onCloseNarrow}
                >
                  <X size={15} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            </div>

            <nav className="sidebar-nav" aria-label={t("wfListTitle")}>
              {workflows.length === 0 ? (
                <div className="sidebar-empty-hint">{t("wfNoUserWorkflows")}</div>
              ) : (
                workflows.map((wf) => {
                  const isActive = activeWorkflowId === wf.id;
                  return (
                    <button
                      key={wf.id}
                      className={cn("sidebar-nav-item", isActive && "active")}
                      data-sidebar-workflow={wf.id}
                      type="button"
                      title={wf.name}
                      onClick={() => {
                        onSelectWorkflow(wf.id);
                        if (isNarrow) onCloseNarrow();
                      }}
                    >
                      <span className="sidebar-nav-left">
                        <Workflow size={14} strokeWidth={1.75} aria-hidden="true" />
                        <span className="sidebar-wf-name">{wf.name}</span>
                      </span>
                      <span className="sidebar-count">{wf.nodes.length}</span>
                    </button>
                  );
                })
              )}
            </nav>

            <div className="sidebar-section-header" style={{ marginTop: 8 }}>
              <span className="sidebar-label">{t("wfPresetsTitle")}</span>
              <button
                className="btn btn-xs"
                id="btn-sidebar-presets"
                type="button"
                onClick={() => {
                  onOpenPresetsModal();
                  if (isNarrow) onCloseNarrow();
                }}
              >
                <Sparkles size={11} strokeWidth={1.75} aria-hidden="true" />
                <span>{t("details")}</span>
              </button>
            </div>
            <nav className="sidebar-nav" aria-label={t("wfPresetsTitle")}>
              {presets.map((preset) => {
                const isActive = activeWorkflowId === preset.id;
                return (
                  <button
                    key={preset.id}
                    className={cn("sidebar-nav-item", isActive && "active")}
                    data-sidebar-workflow={preset.id}
                    type="button"
                    title={preset.description || preset.name}
                    onClick={() => {
                      onSelectWorkflow(preset.id);
                      if (isNarrow) onCloseNarrow();
                    }}
                  >
                    <span className="sidebar-nav-left">
                      <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
                      <span className="sidebar-wf-name">{preset.name}</span>
                    </span>
                    <span className="sidebar-count">{t("wfPresetBadge")}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        ) : (
          <div className="sidebar-section">
            <div className="sidebar-section-header">
              <span className="sidebar-label">{t("library")}</span>
              <button
                className="sidebar-close-btn"
                id="btn-close-sidebar"
                type="button"
                title={t("collapseSidebar")}
                aria-label={t("collapseSidebar")}
                onClick={onCloseNarrow}
              >
                <X size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
            <nav className="sidebar-nav" aria-label={t("mediaCategories")}>
              {NAV_ITEMS.map(({ id, labelKey, Icon }) => {
                const isActive = activeFilter === id;
                return (
                  <button
                    key={id}
                    className={cn("sidebar-nav-item", isActive && "active")}
                    id={`sidebar-filter-${id}`}
                    data-filter={id}
                    type="button"
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => onSelectFilter(id)}
                  >
                    <span className="sidebar-nav-left">
                      <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
                      <span>{t(labelKey)}</span>
                    </span>
                    <span className="sidebar-count">{counts[id]}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        )}

        <div className="sidebar-footer">
          <div className="sidebar-meta-box">
            <div className="row-between">
              <span className="sidebar-meta-title">{t("currentProject")}</span>
              <div className="row" style={{ gap: 4 }}>
                <button
                  className="btn btn-xs"
                  id="btn-sidebar-refresh-projects"
                  type="button"
                  disabled={busyProject}
                  title={t("syncProjectsTitle")}
                  onClick={onRefreshProjects}
                >
                  <RefreshCw
                    size={12}
                    strokeWidth={1.75}
                    className={busyProject ? "is-spinning" : undefined}
                    aria-hidden="true"
                  />
                  <span>{busyProject ? "…" : t("sync")}</span>
                </button>
                <button
                  className="btn btn-xs btn-tinted"
                  id="btn-sidebar-new-project"
                  type="button"
                  disabled={busyProject}
                  onClick={onOpenCreateProject}
                >
                  <Plus size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>{t("newProject")}</span>
                </button>
              </div>
            </div>

            {projectOptions.length > 0 ? (
              <div className="sidebar-project-dropdown" ref={projectMenuWrapRef}>
                <button
                  id="project-select"
                  className="sidebar-project-trigger"
                  type="button"
                  data-current-project-id={projectId}
                  aria-haspopup="listbox"
                  aria-expanded={projectMenuOpen}
                  aria-label={t("switchProjectLabel")}
                  title={projectTooltip}
                  disabled={busyProject}
                  onClick={() => setProjectMenuOpen((prev) => !prev)}
                >
                  <span className="sidebar-project-trigger-text">
                    {activeProjectLabel}
                  </span>
                  <ChevronDown
                    size={14}
                    strokeWidth={1.75}
                    className={cn(
                      "sidebar-project-chevron",
                      projectMenuOpen && "is-open"
                    )}
                    aria-hidden="true"
                  />
                </button>

                {projectMenuOpen ? (
                  <div
                    id="project-select-menu"
                    className="sidebar-project-menu"
                    role="listbox"
                    aria-label={t("switchProjectLabel")}
                  >
                    {projectOptions.map((p) => {
                      const label = p.title || `${t("unnamedProject")} ${p.id.slice(0, 8)}`;
                      const isActive = p.id === projectId;
                      return (
                        <button
                          key={p.id}
                          className={cn("sidebar-project-option", isActive && "active")}
                          data-select-project={p.id}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          title={`${label} (${p.id})`}
                          onClick={() => {
                            setProjectMenuOpen(false);
                            if (p.id && p.id !== projectId) {
                              onSelectProject(p.id);
                            }
                          }}
                        >
                          <span className="sidebar-project-option-label">{label}</span>
                          {isActive ? (
                            <Check size={13} strokeWidth={2} aria-hidden="true" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : (
              <span className="sidebar-meta-val">{t("noProjectsHint")}</span>
            )}

            <button
              className="btn btn-xs btn-tinted sidebar-full-btn"
              id="btn-sidebar-sync-media"
              type="button"
              disabled={busySyncMedia || !projectId}
              onClick={onSyncProjectMedia}
            >
              <FolderSync size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{busySyncMedia ? t("syncingMedia") : t("syncProjectMedia")}</span>
            </button>

            {showSyncProgress ? (
              <div className="sync-progress-wrap" id="sync-progress-bar" role="progressbar" aria-valuenow={syncPct} aria-valuemin={0} aria-valuemax={100}>
                <div className="sync-progress-meta tabular-nums">
                  <span>{syncProgress?.message || t("syncingMedia")}</span>
                  <span>{syncLabel}</span>
                </div>
                <div className="sync-progress-track">
                  <div className="sync-progress-fill" style={{ width: `${syncPct}%` }} />
                </div>
              </div>
            ) : null}
          </div>

          <div className="sidebar-quick-actions">
            <button
              className="btn btn-sm btn-tinted"
              id="btn-sidebar-settings"
              type="button"
              onClick={onOpenSettings}
            >
              <Settings2 size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{t("settings")}</span>
              {hasAvailableUpdate ? (
                <span
                  className="settings-update-dot"
                  id="sidebar-settings-update-dot"
                  title={t("settingsUpdateBadgeTitle")}
                  aria-label={t("settingsUpdateBadgeTitle")}
                />
              ) : null}
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
};
