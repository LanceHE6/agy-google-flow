import * as React from "react";
import { AppWindow, FileVideo, Folder, HardDrive, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import { buildDirBreadcrumbs } from "../../lib/studio-utils";
import type { DirBrowserState } from "../../lib/studio-types";
import { Dialog } from "../ui/dialog";

export interface DirBrowserModalProps {
  dirBrowser: DirBrowserState;
  onClose: () => void;
  onNavigate: (targetPath: string) => void;
  onSelectFile?: (filePath: string) => void;
  onConfirmFile?: (filePath: string) => void;
  onCreateFolder: (name: string) => void;
  onChangeNewFolderName: (name: string) => void;
  onConfirm: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export const DirBrowserModal: React.FC<DirBrowserModalProps> = ({
  dirBrowser,
  onClose,
  onNavigate,
  onSelectFile,
  onConfirmFile,
  onCreateFolder,
  onChangeNewFolderName,
  onConfirm,
}) => {
  const { t } = useI18n();
  const pathRef = React.useRef<HTMLSpanElement | null>(null);
  const isDrivesRoot = dirBrowser.currentPath === "__DRIVES__";
  const crumbs = React.useMemo(
    () => buildDirBreadcrumbs(dirBrowser.currentPath),
    [dirBrowser.currentPath]
  );

  React.useEffect(() => {
    if (dirBrowser.open && pathRef.current) {
      pathRef.current.scrollLeft = pathRef.current.scrollWidth;
    }
  }, [dirBrowser.open, dirBrowser.currentPath]);

  const isVideoFileMode = dirBrowser.mode === "videoFile";
  const isExecutableFileMode = dirBrowser.mode === "executableFile";
  const isFileMode = isVideoFileMode || isExecutableFileMode;
  const files = Array.isArray(dirBrowser.files) ? dirBrowser.files : [];

  const title =
    dirBrowser.mode === "download"
      ? `${t("selectDownloadDir")}${dirBrowser.downloadPaths.length > 1 ? ` (${dirBrowser.downloadPaths.length})` : ""}`
      : isExecutableFileMode
        ? t("selectBrowserExecutable")
        : isVideoFileMode
          ? t("selectVideoFile")
          : t("selectOutputDir");

  const handleCreateSubmit = () => {
    const name = dirBrowser.newFolderName.trim();
    if (!name || dirBrowser.loading || isDrivesRoot) return;
    onCreateFolder(name);
  };

  const displayCurrentPath = isDrivesRoot
    ? t("thisPcDrives")
    : dirBrowser.currentPath || t("loading");

  return (
    <Dialog
      open={dirBrowser.open}
      onClose={onClose}
      backdropId="dir-browser-backdrop"
      modalId="dir-browser-modal"
      topLayer
      zIndex={120}
      className="dir-browser-dialog"
      ariaLabel={title}
    >
      <div className="modal-header">
        <h2 className="modal-title">{title}</h2>
        <button
          className="modal-close-btn"
          id="btn-close-dir-browser"
          type="button"
          title={t("close")}
          aria-label={t("close")}
          onClick={onClose}
        >
          <X size={15} strokeWidth={1.75} aria-hidden="true" />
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
                {s.path === "__DRIVES__" ? t("allDrives") : s.label}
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
            {t("parentDir")}
          </button>
          <span
            ref={pathRef}
            className="dir-current-path"
            title={displayCurrentPath}
          >
            {displayCurrentPath}
          </span>
        </div>

        {crumbs.length > 0 ? (
          <nav className="dir-breadcrumbs" aria-label="Breadcrumb">
            {crumbs.map((c, idx) => {
              const isLast = idx === crumbs.length - 1;
              const showSep = idx > 0 && crumbs[idx - 1].label !== "/";
              const crumbLabel = c.path === "__DRIVES__" ? t("allDrives") : c.label;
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
                    title={c.path === "__DRIVES__" ? t("allDrives") : c.path}
                    disabled={dirBrowser.loading}
                    onClick={() => onNavigate(c.path)}
                  >
                    {crumbLabel}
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
              {t("readingDir")}
            </div>
          ) : dirBrowser.directories.length === 0 && (!isFileMode || files.length === 0) ? (
            <div className="muted-text" style={{ padding: 12, textAlign: "center" }}>
              {isExecutableFileMode
                ? t("noExecutableFiles")
                : isVideoFileMode
                  ? t("noVideoFiles")
                  : t("noSubfolders")}
            </div>
          ) : (
            <>
              {dirBrowser.directories.map((d) => {
                const isDriveItem = /^[A-Za-z]:\\?$/.test(d.name);
                return (
                  <button
                    key={d.path}
                    className="dir-item"
                    data-dir-nav={d.path}
                    type="button"
                    disabled={dirBrowser.loading}
                    onClick={() => onNavigate(d.path)}
                  >
                    {isDriveItem ? (
                      <HardDrive size={15} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Folder size={15} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span className="dir-item-name">{d.name}</span>
                  </button>
                );
              })}

              {isFileMode && files.length > 0 ? (
                <>
                  <div className="dir-section-divider">
                    {isExecutableFileMode ? t("executableFilesDivider") : t("videoFilesDivider")}
                  </div>
                  {files.map((f) => {
                    const isSelected = dirBrowser.selectedFilePath === f.path;
                    return (
                      <button
                        key={f.path}
                        className={cn("dir-item", isSelected && "is-selected")}
                        data-dir-file={f.path}
                        type="button"
                        disabled={dirBrowser.loading}
                        onClick={() => onSelectFile?.(f.path)}
                        onDoubleClick={() => {
                          if (onConfirmFile) {
                            onConfirmFile(f.path);
                          } else {
                            onSelectFile?.(f.path);
                            onConfirm();
                          }
                        }}
                      >
                        {isExecutableFileMode ? (
                          <AppWindow size={15} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <FileVideo size={15} strokeWidth={1.75} aria-hidden="true" />
                        )}
                        <span className="dir-item-name">{f.name}</span>
                        {f.size > 0 ? (
                          <span className="dir-item-meta">{formatBytes(f.size)}</span>
                        ) : null}
                      </button>
                    );
                  })}
                </>
              ) : null}
            </>
          )}
        </div>

        {!isDrivesRoot && !isFileMode ? (
          <div className="ref-input-row">
            <input
              id="dir-new-folder-input"
              type="text"
              placeholder={t("newFolderPlaceholder")}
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
              {t("create")}
            </button>
          </div>
        ) : null}
      </div>

      <div className="modal-footer modal-footer-end">
        <div className="row">
          <button
            className="btn btn-primary btn-sm"
            id="btn-dir-confirm"
            type="button"
            disabled={
              dirBrowser.loading ||
              (isFileMode
                ? !dirBrowser.selectedFilePath
                : !dirBrowser.currentPath || isDrivesRoot)
            }
            onClick={onConfirm}
          >
            {dirBrowser.mode === "download"
              ? t("downloadToDir")
              : isFileMode
                ? t("selectThisFile")
                : t("selectThisDir")}
          </button>
        </div>
      </div>
    </Dialog>
  );
};
