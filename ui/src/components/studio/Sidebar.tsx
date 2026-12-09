import * as React from "react";
import {
  Film,
  FolderOpen,
  FolderSync,
  Image as ImageIcon,
  Layers,
  ListChecks,
  Plus,
  RefreshCw,
  Settings2,
  X,
} from "lucide-react";
import { cn } from "../../lib/cn";
import type { FilterView, StudioState } from "../../lib/studio-types";

export interface SidebarProps {
  state: StudioState;
  activeFilter: FilterView;
  counts: { all: number; image: number; video: number; queue: number };
  isNarrow: boolean;
  sidebarCollapsedWide: boolean;
  sidebarOpenNarrow: boolean;
  busyProject: boolean;
  busySyncMedia: boolean;
  onCloseNarrow: () => void;
  onSelectFilter: (filter: FilterView) => void;
  onRefreshProjects: () => void;
  onOpenCreateProject: () => void;
  onSelectProject: (projectId: string) => void;
  onSyncProjectMedia: () => void;
  onBrowseOutputDir: () => void;
  onOpenSettings: () => void;
}

const NAV_ITEMS: Array<{
  id: FilterView;
  label: string;
  Icon: React.FC<{ size?: number; strokeWidth?: number }>;
}> = [
  { id: "all", label: "全部作品", Icon: Layers },
  { id: "image", label: "图片", Icon: ImageIcon },
  { id: "video", label: "视频", Icon: Film },
  { id: "queue", label: "任务队列", Icon: ListChecks },
];

export const Sidebar: React.FC<SidebarProps> = ({
  state,
  activeFilter,
  counts,
  isNarrow,
  sidebarCollapsedWide,
  sidebarOpenNarrow,
  busyProject,
  busySyncMedia,
  onCloseNarrow,
  onSelectFilter,
  onRefreshProjects,
  onOpenCreateProject,
  onSelectProject,
  onSyncProjectMedia,
  onBrowseOutputDir,
  onOpenSettings,
}) => {
  const asideRef = React.useRef<HTMLElement | null>(null);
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

  const outDirSummary = state.outputDir || state.settings?.outputDir || "默认保存目录";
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

  const projectTooltip =
    projectTitle && projectId
      ? `${projectTitle} (${projectId})`
      : projectTitle || projectId;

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
        aria-label="素材库导航"
        aria-hidden={isHidden ? "true" : "false"}
      >
        <div className="sidebar-section">
          <div className="sidebar-section-header">
            <span className="sidebar-label">素材库</span>
            <button
              className="sidebar-close-btn"
              id="btn-close-sidebar"
              type="button"
              title="收起导航栏"
              aria-label="收起导航栏"
              onClick={onCloseNarrow}
            >
              <X size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <nav className="sidebar-nav" aria-label="媒体分类">
            {NAV_ITEMS.map(({ id, label, Icon }) => {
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
                    <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span>{label}</span>
                  </span>
                  <span className="sidebar-count">{counts[id]}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="sidebar-meta-box">
            <div className="row-between">
              <span className="sidebar-meta-title">当前项目</span>
              <div className="row" style={{ gap: 4 }}>
                <button
                  className="btn btn-xs"
                  id="btn-sidebar-refresh-projects"
                  type="button"
                  disabled={busyProject}
                  title="从 Google Flow 同步项目列表"
                  onClick={onRefreshProjects}
                >
                  <RefreshCw
                    size={11}
                    strokeWidth={1.75}
                    className={busyProject ? "is-spinning" : undefined}
                    aria-hidden="true"
                  />
                  <span>{busyProject ? "…" : "同步"}</span>
                </button>
                <button
                  className="btn btn-xs btn-tinted"
                  id="btn-sidebar-new-project"
                  type="button"
                  disabled={busyProject}
                  onClick={onOpenCreateProject}
                >
                  <Plus size={11} strokeWidth={1.75} aria-hidden="true" />
                  <span>新建</span>
                </button>
              </div>
            </div>

            {projectOptions.length > 0 ? (
              <select
                id="project-select"
                className="sidebar-project-select"
                aria-label="切换当前项目"
                title={projectTooltip}
                value={projectId}
                disabled={busyProject}
                onChange={(e) => {
                  const nextId = e.target.value;
                  if (nextId) onSelectProject(nextId);
                }}
              >
                {projectOptions.map((p) => {
                  const label = p.title ? p.title : `未命名项目 ${p.id.slice(0, 8)}`;
                  return (
                    <option key={p.id} value={p.id}>
                      {label}
                    </option>
                  );
                })}
              </select>
            ) : (
              <span className="sidebar-meta-val">暂无项目，点击「同步」或「新建」</span>
            )}

            {projectId ? (
              <span className="sidebar-meta-val" title={projectTooltip}>
                {projectId}
              </span>
            ) : null}

            <button
              className="btn btn-xs btn-tinted sidebar-full-btn"
              id="btn-sidebar-sync-media"
              type="button"
              disabled={busySyncMedia || !projectId}
              onClick={onSyncProjectMedia}
            >
              <FolderSync size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>{busySyncMedia ? "正在同步素材…" : "同步项目素材"}</span>
            </button>
          </div>

          <div className="sidebar-meta-box">
            <div className="row-between">
              <span className="sidebar-meta-title">保存目录</span>
              <button
                className="btn btn-xs btn-tinted"
                id="btn-sidebar-browse-outdir"
                type="button"
                onClick={onBrowseOutputDir}
              >
                <FolderOpen size={11} strokeWidth={1.75} aria-hidden="true" />
                <span>更改</span>
              </button>
            </div>
            <span className="sidebar-meta-val" title={outDirSummary}>
              {outDirSummary}
            </span>
          </div>

          <div className="sidebar-quick-actions">
            <button
              className="btn btn-xs btn-tinted"
              id="btn-sidebar-settings"
              type="button"
              onClick={onOpenSettings}
            >
              <Settings2 size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>偏好设置</span>
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
};
