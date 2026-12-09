import * as React from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  Film,
  Image as ImageIcon,
  Loader2,
  Plus,
  X,
} from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import {
  basenameOf,
  getModelsForMode,
  getVideoDurationControlKind,
  IMAGE_RATIOS,
  isSafeDataUrl,
  supportsImageResolution,
  supportsVideoResolution,
  VIDEO_RATIOS,
} from "../../lib/studio-utils";
import type {
  DraftState,
  ImageResolution,
  JobMode,
  MediaPreviewEntry,
  ModelsState,
  ThinkingLevel,
  VideoMode,
} from "../../lib/studio-types";
import { ParamsPopover } from "./ParamsPopover";
import { RefsPopover } from "./RefsPopover";
import { RatioIcon } from "./StudioIcons";

export interface ComposerDockProps {
  draft: DraftState;
  modelsState: ModelsState | null;
  activePopover: "params" | "refs" | null;
  busyGenerate: boolean;
  busyUpload: boolean;
  previewCache: Record<string, MediaPreviewEntry>;
  promptInputRef: React.RefObject<HTMLTextAreaElement | null>;
  onTogglePopover: (target: "params" | "refs") => void;
  onClosePopover: () => void;
  onSwitchMode: (mode: JobMode) => void;
  onChangeVideoMode: (videoMode: VideoMode) => void;
  onChangePrompt: (prompt: string) => void;
  onClearPrompt: () => void;
  onChangeRatio: (ratio: string) => void;
  onChangeModel: (model: string) => void;
  onChangeImageResolution: (resolution: ImageResolution) => void;
  onChangeThinkingLevel: (level: ThinkingLevel) => void;
  onChangeResolution: (resolution: string) => void;
  onChangeDuration: (duration: string) => void;
  onChangeCount: (count: string) => void;
  onUploadFile: (file: File, target: "ref" | "endFrame") => void;
  onChangeRefPathInput: (val: string) => void;
  onAddRefPath: () => void;
  onRemoveRefPath: (index: number) => void;
  onChangeEndFramePath: (val: string) => void;
  onCommitEndFramePath: () => void;
  onClearEndFrame: () => void;
  onSwapFrames: () => void;
  onGenerate: () => void;
}

export const ComposerDock: React.FC<ComposerDockProps> = ({
  draft,
  modelsState,
  activePopover,
  busyGenerate,
  busyUpload,
  previewCache,
  promptInputRef,
  onTogglePopover,
  onClosePopover,
  onSwitchMode,
  onChangeVideoMode,
  onChangePrompt,
  onClearPrompt,
  onChangeRatio,
  onChangeModel,
  onChangeImageResolution,
  onChangeThinkingLevel,
  onChangeResolution,
  onChangeDuration,
  onChangeCount,
  onUploadFile,
  onChangeRefPathInput,
  onAddRefPath,
  onRemoveRefPath,
  onChangeEndFramePath,
  onCommitEndFramePath,
  onClearEndFrame,
  onSwapFrames,
  onGenerate,
}) => {
  const { t } = useI18n();
  const dockRef = React.useRef<HTMLElement | null>(null);
  const popoverRef = React.useRef<HTMLDivElement | null>(null);
  const refsBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const paramsBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const isComposingRef = React.useRef(false);

  const models = React.useMemo(
    () => getModelsForMode(modelsState, draft.mode),
    [modelsState, draft.mode]
  );
  const ratios = draft.mode === "video" ? VIDEO_RATIOS : IMAGE_RATIOS;

  const effectiveModel = models.some((m) => m.id === draft.model)
    ? draft.model
    : models[0]?.id || draft.model;
  const effectiveRatio = ratios.some((r) => r.value === draft.aspectRatio)
    ? draft.aspectRatio
    : ratios[0].value;

  const isVideoFrames = draft.mode === "video" && draft.videoMode === "frames";
  const hasStartFrame = draft.referenceImagePaths.length > 0;
  const hasEndFrame = draft.mode === "video" && Boolean(draft.endFramePath.trim());
  const refCount = draft.referenceImagePaths.length + (hasEndFrame ? 1 : 0);

  // Build concise parameter summary chip matching Screenshot 5
  const triggerMetaSummary = React.useMemo(() => {
    const parts: string[] = [];
    if (draft.mode === "image") {
      if (supportsImageResolution(effectiveModel)) {
        parts.push(draft.imageResolution.toUpperCase());
      }
    } else {
      if (supportsVideoResolution(effectiveModel) && draft.resolution) {
        parts.push(draft.resolution);
      }
      if (getVideoDurationControlKind(effectiveModel) !== "none" && draft.duration) {
        parts.push(`${draft.duration}s`);
      }
    }
    return parts.join(" · ");
  }, [draft.mode, draft.imageResolution, draft.resolution, draft.duration, effectiveModel]);

  // Auto-resize prompt textarea
  const resizeTextarea = React.useCallback(() => {
    const el = promptInputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(110, Math.max(36, el.scrollHeight || 36));
    el.style.height = `${nextHeight}px`;
  }, [promptInputRef]);

  React.useLayoutEffect(() => {
    resizeTextarea();
  }, [draft.prompt, resizeTextarea]);

  // Clamp popover height dynamically against topbar bottom
  const clampPopoverHeight = React.useCallback(() => {
    const popoverEl = popoverRef.current;
    if (!popoverEl) return;
    const dockEl = dockRef.current;
    const topbarEl = document.querySelector(".studio-topbar");
    const dockTop = dockEl
      ? dockEl.getBoundingClientRect().top
      : window.innerHeight - 160;
    const topbarBottom = topbarEl ? topbarEl.getBoundingClientRect().bottom : 0;
    const available = Math.floor(dockTop - topbarBottom - 16);
    const maxH =
      available >= 80
        ? Math.min(available, Math.floor(window.innerHeight * 0.64))
        : Math.max(48, available);
    popoverEl.style.maxHeight = `${maxH}px`;
  }, []);

  React.useLayoutEffect(() => {
    if (!activePopover) return;
    clampPopoverHeight();
    const rafId = requestAnimationFrame(() => {
      clampPopoverHeight();
    });
    return () => cancelAnimationFrame(rafId);
  }, [
    activePopover,
    draft.mode,
    draft.videoMode,
    draft.model,
    draft.referenceImagePaths.length,
    draft.endFramePath,
    clampPopoverHeight,
  ]);

  React.useEffect(() => {
    if (!activePopover) return;
    const onResize = () => clampPopoverHeight();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [activePopover, clampPopoverHeight]);

  // Click-outside close for composer popover
  React.useEffect(() => {
    if (!activePopover) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target || !document.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      if (refsBtnRef.current?.contains(target)) return;
      if (paramsBtnRef.current?.contains(target)) return;
      onClosePopover();
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, [activePopover, onClosePopover]);

  return (
    <div id="composer-slot">
      <section
        ref={dockRef}
        className="composer-dock"
        id="creation-workbench"
        aria-label="创作工作栏"
      >
        {activePopover === "params" ? (
          <ParamsPopover
            draft={{ ...draft, model: effectiveModel, aspectRatio: effectiveRatio }}
            models={models}
            ratios={ratios}
            popoverRef={popoverRef}
            onClose={onClosePopover}
            onSwitchMode={onSwitchMode}
            onChangeVideoMode={onChangeVideoMode}
            onChangeRatio={onChangeRatio}
            onChangeModel={onChangeModel}
            onChangeImageResolution={onChangeImageResolution}
            onChangeThinkingLevel={onChangeThinkingLevel}
            onChangeResolution={onChangeResolution}
            onChangeDuration={onChangeDuration}
            onChangeCount={onChangeCount}
          />
        ) : activePopover === "refs" ? (
          <RefsPopover
            draft={draft}
            busyUpload={busyUpload}
            previewCache={previewCache}
            popoverRef={popoverRef}
            onClose={onClosePopover}
            onUploadFile={onUploadFile}
            onChangeRefPathInput={onChangeRefPathInput}
            onAddRefPath={onAddRefPath}
            onRemoveRefPath={onRemoveRefPath}
            onChangeEndFramePath={onChangeEndFramePath}
            onCommitEndFramePath={onCommitEndFramePath}
            onClearEndFrame={onClearEndFrame}
          />
        ) : null}

        {refCount > 0 ? (
          <div className="composer-attachments">
            {draft.referenceImagePaths.map((p, idx) => {
              const cached = previewCache[p];
              const prefix =
                (hasEndFrame || isVideoFrames) && idx === 0 ? "首帧: " : "";
              const name = basenameOf(p);
              return (
                <span key={p} className="chip" title={p}>
                  {cached?.previewable && isSafeDataUrl(cached.dataUrl) ? (
                    <img className="chip-thumb" src={cached.dataUrl} alt={name} />
                  ) : null}
                  <span className="chip-text">
                    {prefix}
                    {name}
                  </span>
                  <button
                    className="chip-remove"
                    data-remove-ref={idx}
                    type="button"
                    aria-label="移除参考图"
                    onClick={() => onRemoveRefPath(idx)}
                  >
                    <X size={11} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </span>
              );
            })}

            {isVideoFrames && (hasStartFrame || hasEndFrame) ? (
              <button
                className="frame-swap-btn"
                id="btn-swap-frames"
                type="button"
                title="互换首帧与尾帧"
                aria-label="互换首帧与尾帧"
                disabled={!hasStartFrame && !hasEndFrame}
                onClick={onSwapFrames}
              >
                <ArrowLeftRight size={12} strokeWidth={1.75} aria-hidden="true" />
              </button>
            ) : null}

            {hasEndFrame ? (
              <span className="chip" title={draft.endFramePath}>
                {(() => {
                  const endCached = previewCache[draft.endFramePath];
                  const endName = basenameOf(draft.endFramePath);
                  return (
                    <>
                      {endCached?.previewable && isSafeDataUrl(endCached.dataUrl) ? (
                        <img
                          className="chip-thumb"
                          src={endCached.dataUrl}
                          alt={endName}
                        />
                      ) : null}
                      <span className="chip-text">尾帧: {endName}</span>
                    </>
                  );
                })()}
                <button
                  className="chip-remove"
                  id="btn-chip-clear-end-frame"
                  type="button"
                  aria-label="移除尾帧"
                  onClick={onClearEndFrame}
                >
                  <X size={11} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </span>
            ) : null}
          </div>
        ) : null}

        <div className="composer-bar">
          <button
            ref={refsBtnRef}
            className={cn("composer-icon-btn", activePopover === "refs" && "active")}
            id="btn-popover-refs"
            type="button"
            title={
              draft.mode === "video"
                ? isVideoFrames
                  ? "设置首帧与尾帧"
                  : "添加参考素材"
                : "添加参考图"
            }
            aria-label={
              draft.mode === "video"
                ? isVideoFrames
                  ? "设置首帧与尾帧"
                  : "添加参考素材"
                : "添加参考图"
            }
            aria-expanded={activePopover === "refs"}
            onClick={() => onTogglePopover("refs")}
          >
            <Plus size={15} strokeWidth={2} aria-hidden="true" />
            {refCount > 0 ? (
              <span className="composer-ref-badge">{refCount}</span>
            ) : null}
          </button>

          <div className="prompt-input-wrap">
            <textarea
              ref={promptInputRef}
              id="prompt-input"
              aria-label="创作提示词"
              rows={1}
              value={draft.prompt}
              placeholder={
                draft.mode === "video"
                  ? t("promptPlaceholderVideo")
                  : t("promptPlaceholderImage")
              }
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={(e) => {
                isComposingRef.current = false;
                onChangePrompt(e.currentTarget.value);
              }}
              onChange={(e) => {
                onChangePrompt(e.target.value);
              }}
              onKeyDown={(e) => {
                if (
                  (e.ctrlKey || e.metaKey) &&
                  e.key === "Enter" &&
                  !isComposingRef.current &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  onGenerate();
                }
              }}
            />
            <button
              className={cn("prompt-clear-x", !draft.prompt && "is-hidden")}
              id="btn-clear-prompt"
              type="button"
              title="清空提示词"
              aria-label="清空提示词"
              disabled={!draft.prompt}
              onClick={() => {
                onClearPrompt();
                promptInputRef.current?.focus();
              }}
            >
              <X size={12} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>

          <div className="composer-bar-right">
            <button
              ref={paramsBtnRef}
              className={cn(
                "flow-params-trigger",
                activePopover === "params" && "active"
              )}
              id="btn-popover-params"
              type="button"
              title="调整生成类型、模型、画幅比例与参数"
              aria-expanded={activePopover === "params"}
              onClick={() => onTogglePopover("params")}
            >
              <span className="flow-trigger-icon">
                {draft.mode === "video" ? (
                  <Film size={13.5} strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <ImageIcon size={13.5} strokeWidth={1.75} aria-hidden="true" />
                )}
              </span>
              <span className="flow-trigger-model">{effectiveModel}</span>
              {triggerMetaSummary ? (
                <span className="flow-trigger-meta">{triggerMetaSummary}</span>
              ) : null}
              <span className="flow-trigger-ratio">
                <RatioIcon ratio={effectiveRatio} size={14} />
              </span>
              <span className="flow-trigger-count">x{draft.count}</span>
            </button>

            <button
              className="composer-send-btn"
              id="btn-generate"
              type="button"
              title={draft.mode === "video" ? "开始生成视频" : "开始生成图片"}
              aria-label={draft.mode === "video" ? "开始生成视频" : "开始生成图片"}
              disabled={busyGenerate}
              onClick={onGenerate}
            >
              {busyGenerate ? (
                <Loader2
                  size={15}
                  strokeWidth={2}
                  className="is-spinning"
                  aria-hidden="true"
                />
              ) : (
                <ArrowRight size={16} strokeWidth={2.2} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
