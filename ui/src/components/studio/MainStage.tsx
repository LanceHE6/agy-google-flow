import * as React from "react";
import { useI18n } from "../../lib/i18n";
import { collectMediaItems } from "../../lib/studio-utils";
import type {
  BatchActionKind,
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
  hideFailedJobs?: boolean;
  hideWorkflowSteps?: boolean;
  failedOrCancelledCount?: number;
  busyClearFailed?: boolean;
  selectedMediaMap: Map<string, SelectedMediaItem>;
  busyBatchAction: BatchActionKind;
  deletingMediaMap: Record<string, "local" | "remote">;
  retryingJobIds: Record<string, boolean>;
  onSelectFilter: (filter: FilterView) => void;
  onToggleHideFailed?: () => void;
  onToggleHideWorkflowSteps?: () => void;
  onClearFailedJobs?: () => void;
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
  onRetryJob: (jobId: string) => void;
  onReuseJob: (jobId: string) => void;
  onSetRef: (path: string) => void;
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
  hideFailedJobs = false,
  hideWorkflowSteps = false,
  failedOrCancelledCount = 0,
  busyClearFailed = false,
  selectedMediaMap,
  busyBatchAction,
  deletingMediaMap,
  retryingJobIds,
  onSelectFilter,
  onToggleHideFailed,
  onToggleHideWorkflowSteps,
  onClearFailedJobs,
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
  onRetryJob,
  onReuseJob,
  onSetRef,
  onDeleteJob,
  onDeleteMedia,
}) => {
  const { t } = useI18n();
  const isBusyBatch = busyBatchAction !== null;
  const isDownloading = busyBatchAction === "download";
  const isDeleting = busyBatchAction === "delete";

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
      ? t("historyTitle")
      : activeFilter === "image"
        ? t("imageGalleryTitle")
        : activeFilter === "video"
          ? t("videoGalleryTitle")
          : t("allWorksTitle");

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
              {t("activeTasks")} ({visibleActiveJobs.length})
            </h2>
            <span className="badge badge-accent">{t("liveSync")}</span>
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
            <div className="row" style={{ gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
              {multiSelectMode ? (
                <>
                  <span className="muted-text tabular-nums" role="status" aria-live="polite">
                    {t("selectedCount", { n: selectedMediaMap.size })}
                  </span>
                  <button
                    className="btn btn-xs"
                    id="btn-select-all-media"
                    type="button"
                    disabled={isBusyBatch}
                    onClick={onSelectAllMedia}
                  >
                    {t("selectAll")}
                  </button>
                  <button
                    className="btn btn-xs"
                    id="btn-clear-selected-media"
                    type="button"
                    disabled={isBusyBatch || selectedMediaMap.size === 0}
                    onClick={onClearSelectedMedia}
                  >
                    {t("clearSelection")}
                  </button>
                  <button
                    className="btn btn-xs btn-tinted"
                    id="btn-batch-download"
                    type="button"
                    disabled={isBusyBatch || selectedMediaMap.size === 0}
                    onClick={onBatchDownload}
                  >
                    {isDownloading
                      ? t("batchDownloading")
                      : t("batchDownload", { n: selectedMediaMap.size })}
                  </button>
                  <button
                    className="btn btn-xs btn-danger"
                    id="btn-batch-delete"
                    type="button"
                    disabled={isBusyBatch || selectedMediaMap.size === 0}
                    onClick={onBatchDelete}
                  >
                    {isDeleting
                      ? t("batchDeleting")
                      : t("batchDelete", { n: selectedMediaMap.size })}
                  </button>
                  <button
                    className="btn btn-xs"
                    id="btn-toggle-multiselect"
                    type="button"
                    disabled={isBusyBatch}
                    onClick={onToggleMultiselect}
                  >
                    {t("done")}
                  </button>
                </>
              ) : (
                <>
                  {onToggleHideFailed ? (
                    <button
                      className={hideFailedJobs ? "btn btn-xs btn-tinted" : "btn btn-xs"}
                      id="btn-filter-hide-failed"
                      type="button"
                      aria-pressed={hideFailedJobs}
                      onClick={onToggleHideFailed}
                    >
                      {t("hideFailedJobs")}
                    </button>
                  ) : null}
                  {onToggleHideWorkflowSteps ? (
                    <button
                      className={hideWorkflowSteps ? "btn btn-xs btn-tinted" : "btn btn-xs"}
                      id="btn-filter-hide-wf-steps"
                      type="button"
                      aria-pressed={hideWorkflowSteps}
                      onClick={onToggleHideWorkflowSteps}
                    >
                      {t("hideWorkflowSteps")}
                    </button>
                  ) : null}
                  {onClearFailedJobs && failedOrCancelledCount > 0 ? (
                    <button
                      className="btn btn-xs btn-danger"
                      id="btn-clear-failed-jobs"
                      type="button"
                      disabled={busyClearFailed}
                      onClick={onClearFailedJobs}
                    >
                      {busyClearFailed
                        ? t("clearingFailedJobs")
                        : t("clearFailedJobs", { n: failedOrCancelledCount })}
                    </button>
                  ) : null}
                  <button
                    className="btn btn-xs btn-tinted"
                    id="btn-toggle-multiselect"
                    type="button"
                    onClick={onToggleMultiselect}
                  >
                    {t("multiSelect")}
                  </button>
                </>
              )}
            </div>
          ) : null}
        </div>

        {activeFilter === "queue" ? (
          historyJobs.length === 0 ? (
            <div className="empty-state">
              {visibleActiveJobs.length > 0 ? t("emptyQueueRunning") : t("emptyQueueIdle")}
            </div>
          ) : (
            <div className="jobs-list">
              {historyJobs.map((job) => (
                <JobCard
                  key={job.id}
                  job={job}
                  isFocus={Boolean(focusJobId && focusJobId === job.id)}
                  retrying={Boolean(retryingJobIds[job.id])}
                  previewCache={previewCache}
                  onOpenLightbox={onOpenLightbox}
                  onViewPrompt={onViewPrompt}
                  onCancelJob={onCancelJob}
                  onRetryJob={onRetryJob}
                  onReuseJob={onReuseJob}
                  onDeleteJob={onDeleteJob}
                />
              ))}
            </div>
          )
        ) : galleryItems.length === 0 ? (
          <div className="empty-state">
            {visibleActiveJobs.length > 0 ? t("emptyGalleryRunning") : t("emptyGalleryIdle")}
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
                  deletingMode={deletingMediaMap[item.out.path] || null}
                  cachedPreview={previewCache[item.out.path]}
                  onToggleSelect={onToggleSelectMedia}
                  onOpenLightbox={onOpenLightbox}
                  onPreviewVideo={onPreviewVideo}
                  onOpenInSidePane={onOpenInSidePane}
                  onDownloadMedia={onDownloadMedia}
                  onReuseJob={onReuseJob}
                  onSetRef={onSetRef}
                  onDeleteMedia={onDeleteMedia}
                />
              ) : (
                <GalleryStatusCard
                  key={item.key}
                  job={item.job}
                  isFocus={Boolean(focusJobId && focusJobId === item.job.id)}
                  retrying={Boolean(retryingJobIds[item.job.id])}
                  onRetryJob={onRetryJob}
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
