import * as React from "react";
import { Folder, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { buildDirBreadcrumbs } from "../../lib/studio-utils";
import type { DirBrowserState } from "../../lib/studio-types";
import { Dialog } from "../ui/dialog";

export interface DirBrowserModalProps {
  dirBrowser: DirBrowserState;
  onClose: () => void;
  onNavigate: (targetPath: string) => void;
  onCreateFolder: (name: string) => void;
  onChangeNewFolderName: (name: string) => void;
  onConfirm: () => void;
}

export const DirBrowserModal: React.FC<DirBrowserModalProps> = ({
  dirBrowser,
  onClose,
  onNavigate,
  onCreateFolder,
  onChangeNewFolderName,
  onConfirm,
}) => {
  const pathRef = React.useRef<HTMLSpanElement | null>(null);
  const crumbs = React.useMemo(
    () => buildDirBreadcrumbs(dirBrowser.currentPath),
    [dirBrowser.currentPath]
  );

  React.useEffect(() => {
    if (dirBrowser.open && pathRef.current) {
      pathRef.current.scrollLeft = pathRef.current.scrollWidth;
    }
  }, [dirBrowser.open, dirBrowser.currentPath]);

  const title =
    dirBrowser.mode === "download"
      ? `选择下载目录${dirBrowser.downloadPaths.length > 1 ? ` (${dirBrowser.downloadPaths.length} 项)` : ""}`
      : "选择输出目录";

  const handleCreateSubmit = () => {
    const name = dirBrowser.newFolderName.trim();
    if (!name || dirBrowser.loading) return;
    onCreateFolder(name);
  };

  return (
    <Dialog
      open={dirBrowser.open}
      onClose={onClose}
      backdropId="dir-browser-backdrop"
      modalId="dir-browser-modal"
      topLayer
      zIndex={120}
      className="dir-browser-dialog"
      ariaLabel="选择输出目录"
    >
      <div className="modal-header">
        <h2 className="modal-title">{title}</h2>
        <button
          className="modal-close-btn"
          id="btn-close-dir-browser"
          type="button"
          title="取消并关闭"
          aria-label="关闭目录选择"
          onClick={onClose}
        >
          <X size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-body">
        {dirBrowser.shortcuts.length > 0 ? (
          <div className="dir-shortcuts">
            {dirBrowser.shortcuts.map((s) => (
              <button
                key={s.path}
                className="btn btn-xs"
                data-dir-nav={s.path}
                type="button"
                disabled={dirBrowser.loading}
                onClick={() => onNavigate(s.path)}
              >
                {s.label}
              </button>
            ))}
          </div>
        ) : null}

        <div className="dir-path-bar">
          <button
            className="btn btn-xs"
            id="btn-dir-up"
            type="button"
            disabled={!dirBrowser.parentPath || dirBrowser.loading}
            onClick={() => {
              if (dirBrowser.parentPath && !dirBrowser.loading) {
                onNavigate(dirBrowser.parentPath);
              }
            }}
          >
            上一级
          </button>
          <span
            ref={pathRef}
            className="dir-current-path"
            title={dirBrowser.currentPath}
          >
            {dirBrowser.currentPath || "加载中…"}
          </span>
        </div>

        {crumbs.length > 0 ? (
          <nav className="dir-breadcrumbs" aria-label="目录路径导航">
            {crumbs.map((c, idx) => {
              const isLast = idx === crumbs.length - 1;
              const showSep = idx > 0 && crumbs[idx - 1].label !== "/";
              return (
                <React.Fragment key={c.path}>
                  {showSep ? (
                    <span className="dir-crumb-sep" aria-hidden="true">
                      /
                    </span>
                  ) : null}
                  <button
                    className={cn("dir-crumb-btn", isLast && "active")}
                    data-dir-nav={c.path}
                    type="button"
                    title={c.path}
                    disabled={dirBrowser.loading}
                    onClick={() => onNavigate(c.path)}
                  >
                    {c.label}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>
        ) : null}

        {dirBrowser.error ? <div className="job-error">{dirBrowser.error}</div> : null}

        <div className="dir-list">
          {dirBrowser.loading ? (
            <div className="muted-text" style={{ padding: 12, textAlign: "center" }}>
              正在读取目录…
            </div>
          ) : dirBrowser.directories.length === 0 ? (
            <div className="muted-text" style={{ padding: 12, textAlign: "center" }}>
              当前目录下无子文件夹
            </div>
          ) : (
            dirBrowser.directories.map((d) => (
              <button
                key={d.path}
                className="dir-item"
                data-dir-nav={d.path}
                type="button"
                disabled={dirBrowser.loading}
                onClick={() => onNavigate(d.path)}
              >
                <Folder size={14} strokeWidth={1.75} aria-hidden="true" />
                <span className="dir-item-name">{d.name}</span>
              </button>
            ))
          )}
        </div>

        <div className="ref-input-row">
          <input
            id="dir-new-folder-input"
            type="text"
            placeholder="新建子文件夹名称…"
            value={dirBrowser.newFolderName}
            onChange={(e) => onChangeNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleCreateSubmit();
              }
            }}
          />
          <button
            className="btn btn-xs"
            id="btn-dir-create-folder"
            type="button"
            disabled={dirBrowser.loading}
            onClick={handleCreateSubmit}
          >
            新建
          </button>
        </div>
      </div>

      <div className="modal-footer">
        <span className="muted-text">
          {dirBrowser.mode === "download"
            ? "选定后媒体文件将保存到此目录"
            : "选定后图片/视频将默认保存到此目录"}
        </span>
        <div className="row">
          <button
            className="btn btn-primary btn-sm"
            id="btn-dir-confirm"
            type="button"
            disabled={!dirBrowser.currentPath || dirBrowser.loading}
            onClick={onConfirm}
          >
            {dirBrowser.mode === "download" ? "下载到此目录" : "选择此目录"}
          </button>
        </div>
      </div>
    </Dialog>
  );
};
