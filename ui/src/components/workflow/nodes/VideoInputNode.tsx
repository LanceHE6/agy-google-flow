import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { FileVideo, FolderOpen } from "lucide-react";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import { basenameOf } from "../../../lib/studio-utils";
import type { VideoInputNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const VideoInputNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {}) as Partial<VideoInputNodeConfig>;
  const videoPath = typeof cfg.videoPath === "string" ? cfg.videoPath : "";
  const precompress = cfg.precompress !== false;
  const targetResolution: "480p" | "720p" | "original" =
    cfg.targetResolution === "720p" || cfg.targetResolution === "original"
      ? cfg.targetResolution
      : "480p";
  const maxFps = Math.max(12, Math.min(60, Math.round(Number(cfg.maxFps ?? 24))));
  const placeholderFilename =
    typeof cfg.placeholderFilename === "string" ? cfg.placeholderFilename : "";

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="video_input"
      title={t("wfNodeVideoInput")}
      label={data?.label}
      selected={selected}
      icon={<FileVideo size={13} strokeWidth={2} />}
      outputs={[{ id: "video", label: t("wfPortVideo"), portType: "video" }]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-inline-input-row">
          <input
            type="text"
            className="wf-input-sm"
            value={videoPath}
            placeholder={t("wfVideoInputPathPlaceholder")}
            disabled={runtime.isPreset}
            aria-label={t("wfVideoInputPathPlaceholder")}
            onChange={(e) => {
              const val = e.target.value;
              runtime.onUpdateNodeConfig(id, (prev) => ({
                ...prev,
                videoPath: val,
                placeholderFilename: undefined,
              }));
            }}
          />
          <button
            type="button"
            className="btn btn-xs btn-tinted"
            data-browse-video={id}
            disabled={runtime.isPreset}
            onClick={() => runtime.onBrowseVideoFile(id)}
          >
            <FolderOpen size={11} strokeWidth={2} aria-hidden="true" />
            <span>{t("wfVideoInputBrowseBtn")}</span>
          </button>
        </div>

        {!videoPath && placeholderFilename ? (
          <div className="wf-mini-hint">
            {t("wfMediaPlaceholderHint", { names: placeholderFilename })}
          </div>
        ) : !videoPath ? (
          <div className="wf-mini-hint">{t("wfVideoInputEmptyHint")}</div>
        ) : (
          <div className="wf-mini-hint" title={videoPath}>
            {basenameOf(videoPath)}
          </div>
        )}

        <label className="wf-checkbox-row">
          <input
            type="checkbox"
            checked={precompress}
            disabled={runtime.isPreset}
            onChange={(e) => {
              const checked = e.target.checked;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, precompress: checked }));
            }}
          />
          <span>{t("wfVideoInputPrecompress")}</span>
        </label>

        {precompress ? (
          <div className="wf-field-row-2">
            <div className="wf-field">
              <label>{t("wfVideoInputResolutionLabel")}</label>
              <div className="wf-seg-row" role="group" aria-label={t("wfVideoInputResolutionLabel")}>
                {(
                  [
                    { id: "480p", label: "480p" },
                    { id: "720p", label: "720p" },
                    { id: "original", label: t("wfVideoInputResolutionOriginal") },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={runtime.isPreset}
                    className={cn("wf-seg-btn", targetResolution === opt.id && "active")}
                    onClick={() =>
                      runtime.onUpdateNodeConfig(id, (prev) => ({
                        ...prev,
                        targetResolution: opt.id,
                      }))
                    }
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="wf-field">
              <label>{t("wfVideoInputMaxFpsLabel")}</label>
              <input
                type="number"
                className="wf-input-sm"
                min={12}
                max={60}
                step={1}
                value={maxFps}
                disabled={runtime.isPreset}
                aria-label={t("wfVideoInputMaxFpsLabel")}
                onChange={(e) => {
                  const nextFps = Math.max(
                    12,
                    Math.min(60, Math.round(Number(e.target.value) || 24))
                  );
                  runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, maxFps: nextFps }));
                }}
              />
            </div>
          </div>
        ) : null}
      </div>
    </WorkflowNodeShell>
  );
};
