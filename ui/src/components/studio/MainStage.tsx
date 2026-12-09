import * as React from "react";
import { collectMediaItems } from "../../lib/studio-utils";
import type {
  FilterView,
  Job,
  MediaPreviewEntry,
  SelectedMediaItem,
} from "../../lib/studio-types";
import { GalleryMediaCard, GalleryStatusCard } from "./GalleryCard";
import { JobCard } from "./JobCard";
import { NarrowFilterBar } from "./NarrowFilterBar";

export interface MainStageProps {
  jobs: Job[];
  focusJobId?: string | null;
  activeFilter: FilterView;
  counts: { all: number; image: number; video: number; queue: number };
  previewCache: Record<string, MediaPreviewEntry>;
  multiSelectMode: boolean;
  selectedMediaMap: Map<string, SelectedMediaItem>;
  busyBatch: boolean;
  onSelectFilter: (filter: FilterView) => void;
  onToggleMultiselect: () => void;
  onSelectAllMedia: () => void;
  onClearSelectedMedia: () => void;
  onBatchDownload: () => void;
  onBatchDelete: () => void;
  onToggleSelectMedia: (path: string, jobId: string) => void;
  onOpenLightbox: (path: string, jobId: string) => void;
  onPreviewVideo: (path: string) => void;
  onOpenInSidePane: (path: string) => void;
  onDownloadMedia: (path: string) => void;
  onViewPrompt: (jobId: string) => void;
  onCancelJob: (jobId: string) => void;
  onReuseJob: (jobId: string) => void;
  onDeleteJob: (jobId: string) => void;
  onDeleteMedia: (path: string, jobId: string) => void;
}

export const MainStage: React.FC<MainStageProps> = ({
  jobs,
  focusJobId,
  activeFilter,
  counts,
  previewCache,
  multiSelectMode,
  selectedMediaMap,
  busyBatch,
  onSelectFilter,
  onToggleMultiselect,
  onSelectAllMedia,
  onClearSelectedMedia,
  onBatchDownload,
  onBatchDelete,
  onToggleSelectMedia,
  onOpenLightbox,
  onPreviewVideo,
  onOpenInSidePane,
  onDownloadMedia,
  onViewPrompt,
  onCancelJob,
  onReuseJob,
  onDeleteJob,
  onDeleteMedia,
}) => {
  const allActiveJobs = React.useMemo(
    () => (jobs || []).filter((j) => j.status === "queued" || j.status === "running"),
    [jobs]
  );

  const visibleActiveJobs = React.useMemo(
    () =>
      activeFilter === "image" || activeFilter === "video"
        ? allActiveJobs.filter((j) => j.mode === activeFilter)
        : allActiveJobs,
    [allActiveJobs, activeFilter]
  );

  const historyJobs = React.useMemo(
    () =>
      activeFilter === "queue"
        ? (jobs || []).filter((j) => j.status !== "queued" && j.status !== "running")
        : [],
    [jobs, activeFilter]
  );

  const galleryItems = React.useMemo(
    () => (activeFilter === "queue" ? [] : collectMediaItems(jobs || [], activeFilter)),
    [jobs, activeFilter]
  );

  const galleryTitle =
    activeFilter === "queue"
      ? "历史记录"
      : activeFilter === "image"
        ? "图片画廊"
        : activeFilter === "video"
          ? "视频画廊"
          : "全部作品";

  const galleryCount = activeFilter === "queue" ? historyJobs.length : galleryItems.length;

  return (
    <main id="main-stage-slot">
      <NarrowFilterBar
        activeFilter={activeFilter}
        counts={counts}
        onSelectFilter={onSelectFilter}
      />

      {visibleActiveJobs.length > 0 ? (
        <section className="queue-section-card" id="active-queue-section">
          <div className="stage-section-header">
            <h2 className="stage-section-title tabular-nums">
              进行中任务 ({visibleActiveJobs.length})
            </h2>
            <span className="badge badge-accent">实时同步</span>
          </div>
          <div className="jobs-list">
            {visibleActiveJobs.map((job) => (
              <JobCard
                key={job.id}
                job={job}
                isFocus={Boolean(focusJobId && focusJobId === job.id)}
                previewCache={previewCache}
                onOpenLightbox={onOpenLightbox}
                onViewPrompt={onViewPrompt}
                onCancelJob={onCancelJob}
                onReuseJob={onReuseJob}
                onDeleteJob={onDeleteJob}
              />
            ))}
          </div>
        </section>
      ) : null}

      <section className="stage-section" id="gallery-section">
        <div className="stage-section-header">
          <h2 className="stage-section-title tabular-nums">
            {galleryTitle} ({galleryCount})
          </h2>

          {activeFilter !== "queue" ? (
            <div className="row" style={{ gap: 6 }}>
              {multiSelectMode ? (
                <>
                  <span className="muted-text tabular-nums" role="status" aria-live="polite">
                    {busyBatch ? "处理中…" : `已选 ${selectedMediaMap.size} 项`}
                  </span>
                  <button
                    className="btn btn-xs"
                    id="btn-select-all-media"
                    type="button"
                    disabled={busyBatch}
                    onClick={onSelectAllMedia}
                  >
                    全选
                  </button>
                  <button
                    className="btn btn-xs"
                    id="btn-clear-selected-media"
                    type="button"
                    disabled={busyBatch || selectedMediaMap.size === 0}
                    onClick={onClearSelectedMedia}
                  >
                    取消全选
                  </button>
                  <button
                    className="btn btn-xs btn-tinted"
                    id="btn-batch-download"
                    type="button"
                    disabled={busyBatch || selectedMediaMap.size === 0}
                    onClick={onBatchDownload}
                  >
                    {busyBatch ? "下载中…" : `批量下载 (${selectedMediaMap.size})`}
                  </button>
                  <button
                    className="btn btn-xs btn-danger"
                    id="btn-batch-delete"
                    type="button"
                    disabled={busyBatch || selectedMediaMap.size === 0}
                    onClick={onBatchDelete}
                  >
                    {busyBatch ? "删除中…" : `批量删除 (${selectedMediaMap.size})`}
                  </button>
                  <button
                    className="btn btn-xs"
                    id="btn-toggle-multiselect"
                    type="button"
                    disabled={busyBatch}
                    onClick={onToggleMultiselect}
                  >
                    完成
                  </button>
                </>
              ) : (
                <button
                  className="btn btn-xs btn-tinted"
                  id="btn-toggle-multiselect"
                  type="button"
                  onClick={onToggleMultiselect}
                >
                  多选
                </button>
              )}
            </div>
          ) : null}
        </div>

        {activeFilter === "queue" ? (
          historyJobs.length === 0 ? (
            <div className="empty-state">
              {visibleActiveJobs.length > 0
                ? "任务正在执行中，完成后将归档至历史记录。"
                : "暂无历史记录，在下方输入提示词即可开始创作。"}
            </div>
          ) : (
            <div className="jobs-list">
              {historyJobs.map((job) => (
                <JobCard
                  key={job.id}
                  job={job}
                  isFocus={Boolean(focusJobId && focusJobId === job.id)}
                  previewCache={previewCache}
                  onOpenLightbox={onOpenLightbox}
                  onViewPrompt={onViewPrompt}
                  onCancelJob={onCancelJob}
                  onReuseJob={onReuseJob}
                  onDeleteJob={onDeleteJob}
                />
              ))}
            </div>
          )
        ) : galleryItems.length === 0 ? (
          <div className="empty-state">
            {visibleActiveJobs.length > 0
              ? "任务正在生成中，完成后作品将自动展示在此处。"
              : "暂无作品，在下方输入提示词即可生成图片或视频。"}
          </div>
        ) : (
          <div className="gallery-grid">
            {galleryItems.map((item) =>
              item.type === "media" ? (
                <GalleryMediaCard
                  key={item.key}
                  out={item.out}
                  job={item.job}
                  isFocus={Boolean(focusJobId && focusJobId === item.job.id)}
                  multiSelectMode={multiSelectMode}
                  isSelected={multiSelectMode && selectedMediaMap.has(item.out.path)}
                  cachedPreview={previewCache[item.out.path]}
                  onToggleSelect={onToggleSelectMedia}
                  onOpenLightbox={onOpenLightbox}
                  onPreviewVideo={onPreviewVideo}
                  onOpenInSidePane={onOpenInSidePane}
                  onDownloadMedia={onDownloadMedia}
                  onReuseJob={onReuseJob}
                  onDeleteMedia={onDeleteMedia}
                />
              ) : (
                <GalleryStatusCard
                  key={item.key}
                  job={item.job}
                  isFocus={Boolean(focusJobId && focusJobId === item.job.id)}
                  onReuseJob={onReuseJob}
                  onDeleteJob={onDeleteJob}
                />
              )
            )}
          </div>
        )}
      </section>
    </main>
  );
};
