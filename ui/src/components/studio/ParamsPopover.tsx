import * as React from "react";
import { motion } from "motion/react";
import {
  Check,
  ChevronDown,
  Clapperboard,
  Film,
  Frame,
  Image as ImageIcon,
  Info,
  Puzzle,
  Sparkles,
  X,
} from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n } from "../../lib/i18n";
import {
  estimateCreditsAmount,
  findRatioMeta,
  getModelCapabilityTags,
  getThinkingLevelCaption,
  getVideoDurationControlKind,
  supportsImageResolution,
  supportsThinkingLevel,
  supportsVideoResolution,
  THINKING_LEVEL_OPTIONS,
  VIDEO_RATIOS,
  type AspectRatioOption,
} from "../../lib/studio-utils";
import type {
  DraftState,
  ImageResolution,
  JobMode,
  ModelOption,
  ThinkingLevel,
  VideoMode,
} from "../../lib/studio-types";
import { RatioIcon } from "./StudioIcons";

export interface ParamsPopoverProps {
  draft: DraftState;
  models: ModelOption[];
  ratios: ReadonlyArray<AspectRatioOption>;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  onSwitchMode: (mode: JobMode) => void;
  onChangeVideoMode: (videoMode: VideoMode) => void;
  onChangeRatio: (ratio: string) => void;
  onChangeModel: (model: string) => void;
  onChangeImageResolution: (resolution: ImageResolution) => void;
  onChangeThinkingLevel: (level: ThinkingLevel) => void;
  onChangeResolution: (resolution: string) => void;
  onChangeDuration: (duration: string) => void;
  onChangeCount: (count: string) => void;
}

export const ParamsPopover: React.FC<ParamsPopoverProps> = ({
  draft,
  models,
  ratios,
  popoverRef,
  onClose,
  onSwitchMode,
  onChangeVideoMode,
  onChangeRatio,
  onChangeModel,
  onChangeImageResolution,
  onChangeThinkingLevel,
  onChangeResolution,
  onChangeDuration,
  onChangeCount,
}) => {
  const { t, lang } = useI18n();
  const [openMenu, setOpenMenu] = React.useState<"ratio" | "model" | null>(null);
  const [show360pHint, setShow360pHint] = React.useState(false);

  // Close nested submenus when mode switches
  React.useEffect(() => {
    setOpenMenu(null);
  }, [draft.mode]);

  // Close floating upward submenu when clicking outside its picker
  React.useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest(".flow-picker-wrap")) {
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [openMenu]);

  const isVideo = draft.mode === "video";
  const showImageRes = !isVideo && supportsImageResolution(draft.model);
  const showThinking = !isVideo && supportsThinkingLevel(draft.model);
  const showVideoRes = isVideo && supportsVideoResolution(draft.model);
  const durKind = isVideo ? getVideoDurationControlKind(draft.model) : "none";

  const activeModelObj = models.find((m) => m.id === draft.model);
  const activeModelLabel = activeModelObj?.label || draft.model;
  const activeRatioMeta = findRatioMeta(draft.aspectRatio, draft.mode);

  const estimatedCredits = estimateCreditsAmount({
    mode: draft.mode,
    model: draft.model,
    count: draft.count,
    resolution: isVideo ? draft.resolution : draft.imageResolution,
    duration: draft.duration,
  });

  return (
    <motion.div
      ref={popoverRef}
      className="composer-popover flow-params-popover"
      id="composer-popover"
      role="dialog"
      aria-label="生成参数设置"
      initial={{ opacity: 0, y: 6, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.15, ease: "easeOut" }}
    >
      <div className="popover-header">
        <h3 className="popover-title">{t("genParams")}</h3>
        <button
          className="popover-close-btn"
          id="btn-close-popover"
          type="button"
          title={t("closeParams")}
          aria-label={t("closeParams")}
          onClick={onClose}
        >
          <X size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      {/* Row 1: Image / Video mode switch */}
      <div className="flow-mode-tabs" role="tablist" aria-label={t("genType")}>
        <button
          className={cn("flow-mode-tab", !isVideo && "active")}
          id="mode-image"
          role="tab"
          type="button"
          aria-selected={!isVideo}
          onClick={() => onSwitchMode("image")}
        >
          <ImageIcon size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{t("modeImage")}</span>
        </button>
        <button
          className={cn("flow-mode-tab", isVideo && "active")}
          id="mode-video"
          role="tab"
          type="button"
          aria-selected={isVideo}
          onClick={() => onSwitchMode("video")}
        >
          <Film size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{t("modeVideo")}</span>
        </button>
      </div>

      {/* Row 2 (Video only): Frames / Ingredients sub-mode */}
      {isVideo ? (
        <div className="flow-mode-tabs" role="tablist" aria-label={t("videoRefMode")}>
          <button
            className={cn("flow-mode-tab", draft.videoMode === "frames" && "active")}
            id="video-mode-frames"
            data-video-mode="frames"
            role="tab"
            type="button"
            aria-selected={draft.videoMode === "frames"}
            onClick={() => onChangeVideoMode("frames")}
          >
            <Frame size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{t("videoFrames")}</span>
          </button>
          <button
            className={cn("flow-mode-tab", draft.videoMode === "ingredients" && "active")}
            id="video-mode-ingredients"
            data-video-mode="ingredients"
            role="tab"
            type="button"
            aria-selected={draft.videoMode === "ingredients"}
            onClick={() => onChangeVideoMode("ingredients")}
          >
            <Puzzle size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{t("videoIngredients")}</span>
          </button>
        </div>
      ) : null}

      {/* Row 3: Aspect Ratio (Image: 2-column 14-ratio menu; Video: direct 16:9 | 9:16 stacked toggle) */}
      {isVideo ? (
        <div
          className="flow-video-ratio-grid"
          role="group"
          aria-label="视频画幅比例"
        >
          {VIDEO_RATIOS.map((r) => {
            const active = draft.aspectRatio === r.value;
            return (
              <button
                key={r.value}
                className={cn("flow-video-ratio-btn", active && "active")}
                data-select-ratio={r.value}
                type="button"
                aria-pressed={active}
                onClick={() => onChangeRatio(r.value)}
              >
                <RatioIcon ratio={r.value} size={16} />
                <span>{r.value}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flow-picker-wrap">
          <button
            id="ratio-picker-trigger"
            className="flow-dropdown-trigger"
            type="button"
            aria-haspopup="listbox"
            aria-expanded={openMenu === "ratio"}
            aria-label={`画幅比例：${activeRatioMeta.label}`}
            onClick={() =>
              setOpenMenu((prev) => (prev === "ratio" ? null : "ratio"))
            }
          >
            <span className="flow-dropdown-trigger-left">
              <RatioIcon ratio={draft.aspectRatio} size={16} />
              <span className="flow-dropdown-trigger-label tabular-nums">
                {draft.aspectRatio}
              </span>
              {activeRatioMeta.shortDesc ? (
                <span className="flow-dropdown-trigger-meta">
                  {lang === "en"
                    ? activeRatioMeta.shortDescEn || activeRatioMeta.shortDesc
                    : activeRatioMeta.shortDesc}
                </span>
              ) : null}
            </span>
            <ChevronDown
              size={14}
              strokeWidth={1.75}
              className="flow-dropdown-chevron"
              aria-hidden="true"
            />
          </button>

          {openMenu === "ratio" ? (
            <div
              id="ratio-picker-menu"
              className="flow-ratio-grid-menu"
              role="listbox"
              aria-label="选择画幅比例"
            >
              {ratios.map((r) => {
                const active = draft.aspectRatio === r.value;
                return (
                  <button
                    key={r.value}
                    className={cn("flow-ratio-option", active && "active")}
                    data-select-ratio={r.value}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => {
                      onChangeRatio(r.value);
                      setOpenMenu(null);
                    }}
                  >
                    <span className="flow-ratio-option-icon">
                      <RatioIcon ratio={r.value} size={16} />
                    </span>
                    <span className="flow-ratio-option-text">
                      <span className="flow-ratio-option-val">{r.value}</span>
                      <span className="flow-ratio-option-desc">
                        {lang === "en" ? r.shortDescEn || r.shortDesc : r.shortDesc}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      )}

      <div className="flow-popover-divider" />

      {/* Row 4: Model selector (custom crisp studio menu, no emoji icons) */}
      <div className="flow-picker-wrap">
        <button
          id="model-picker-trigger"
          className="flow-dropdown-trigger"
          type="button"
          aria-haspopup="listbox"
          aria-expanded={openMenu === "model"}
          aria-label={`生成模型：${activeModelLabel}`}
          onClick={() =>
            setOpenMenu((prev) => (prev === "model" ? null : "model"))
          }
        >
          <span className="flow-dropdown-trigger-left">
            {isVideo ? (
              <Clapperboard size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span className="flow-dropdown-trigger-label">{activeModelLabel}</span>
          </span>
          <ChevronDown
            size={14}
            strokeWidth={1.75}
            className="flow-dropdown-chevron"
            aria-hidden="true"
          />
        </button>

        {openMenu === "model" ? (
          <div
            id="model-picker-menu"
            className="flow-model-menu"
            role="listbox"
            aria-label="选择生成模型"
          >
            {models.map((m) => {
              const active = draft.model === m.id;
              const tags = getModelCapabilityTags(draft.mode, m.id, lang);
              return (
                <button
                  key={m.id}
                  className={cn("flow-model-option", active && "active")}
                  data-select-model={m.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onChangeModel(m.id);
                    setOpenMenu(null);
                  }}
                >
                  <span className="flow-model-option-main">
                    {isVideo ? (
                      <Clapperboard size={13.5} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Sparkles size={13.5} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span className="flow-model-option-name">{m.label}</span>
                  </span>
                  <span className="flow-model-option-tags">
                    {tags.map((t) => (
                      <span key={t} className="flow-model-tag">
                        {t}
                      </span>
                    ))}
                    {active ? (
                      <Check size={13} strokeWidth={2.2} aria-hidden="true" />
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* Row 5a: Image model resolution (Nano Banana 3 only: 1K / 2K) */}
      {showImageRes ? (
        <div className="flow-seg-bar" role="group" aria-label="输出画质">
          {(["1k", "2k"] as const).map((res) => {
            const active = draft.imageResolution === res;
            return (
              <button
                key={res}
                className={cn("flow-seg-btn", active && "active")}
                data-select-resolution={res}
                type="button"
                aria-pressed={active}
                onClick={() => onChangeImageResolution(res)}
              >
                {res.toUpperCase()}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Row 5b: Image thinking level (Nano Banana 3 & 2.1 only: Low / Medium / High) */}
      {showThinking ? (
        <div className="flow-sub-section">
          <div className="flow-sub-label">{t("thinkingLevel")}</div>
          <div className="flow-seg-bar" role="group" aria-label={t("thinkingLevel")}>
            {THINKING_LEVEL_OPTIONS.map((opt) => {
              const active = draft.thinkingLevel === opt.value;
              const optLabel =
                opt.value === "low"
                  ? t("thinkingLow")
                  : opt.value === "high"
                    ? t("thinkingHigh")
                    : t("thinkingMed");
              return (
                <button
                  key={opt.value}
                  className={cn("flow-seg-btn", active && "active")}
                  data-select-thinking={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChangeThinkingLevel(opt.value)}
                >
                  {optLabel}
                </button>
              );
            })}
          </div>
          <div className="flow-thinking-caption" id="thinking-level-caption">
            {draft.thinkingLevel === "low"
              ? t("thinkingLowDesc")
              : draft.thinkingLevel === "high"
                ? t("thinkingHighDesc")
                : t("thinkingMedDesc") || getThinkingLevelCaption(draft.thinkingLevel)}
          </div>
        </div>
      ) : null}

      {/* Row 5c: Video resolution (Omni series only: 360p (i) / 720p) */}
      {showVideoRes ? (
        <div className="flow-sub-section">
          <div className="flow-seg-bar" role="group" aria-label="视频分辨率">
            {(["360p", "720p"] as const).map((res) => {
              const active = draft.resolution === res;
              return (
                <button
                  key={res}
                  className={cn("flow-seg-btn", active && "active")}
                  data-select-resolution={res}
                  type="button"
                  aria-pressed={active}
                  title={res === "360p" ? "快速预览清晰度，积分消耗更低" : "标准高清输出"}
                  onClick={() => {
                    onChangeResolution(res);
                    if (res === "360p") setShow360pHint(true);
                    else setShow360pHint(false);
                  }}
                >
                  <span>{res}</span>
                  {res === "360p" ? (
                    <span className="flow-info-icon" aria-hidden="true">
                      <Info size={12} strokeWidth={1.75} />
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          {show360pHint || draft.resolution === "360p" ? (
            <div className="flow-res-hint">{t("res360pHint")}</div>
          ) : null}
        </div>
      ) : null}

      {/* Row 5d: Video duration (Omni 1.2: 3-15s slider; Omni 1.1: 4/6/8/10s tabs; Veo 3.1: hidden) */}
      {durKind === "slider" ? (
        <div className="flow-sub-section">
          <div className="flow-slider-header">
            <span className="flow-sub-label">{t("videoDuration")}</span>
            <span className="flow-slider-value" id="duration-slider-value">
              {draft.duration} {t("secondsUnit")}
            </span>
          </div>
          <div className="flow-slider-wrap">
            <span className="flow-slider-bound">3s</span>
            <input
              id="duration-slider"
              className="flow-range-slider"
              type="range"
              min={3}
              max={15}
              step={1}
              value={draft.duration}
              aria-label="视频时长"
              onChange={(e) => {
                const val = Math.max(
                  3,
                  Math.min(15, Math.round(Number(e.target.value) || 8))
                );
                onChangeDuration(String(val));
              }}
            />
            <span className="flow-slider-bound">15s</span>
          </div>
        </div>
      ) : durKind === "tabs" ? (
        <div className="flow-sub-section">
          <div className="flow-sub-label">视频时长</div>
          <div className="flow-seg-bar" role="group" aria-label="视频时长">
            {["4", "6", "8", "10"].map((sec) => {
              const active = draft.duration === sec;
              return (
                <button
                  key={sec}
                  className={cn("flow-seg-btn", active && "active")}
                  data-select-duration={sec}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChangeDuration(sec)}
                >
                  {sec}s
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Row 6: Generation count (x1 - x4) */}
      <div className="flow-seg-bar flow-count-bar" role="group" aria-label="生成数量">
        {["1", "2", "3", "4"].map((n) => {
          const active = draft.count === n;
          return (
            <button
              key={n}
              className={cn("flow-seg-btn", active && "active")}
              data-select-count={n}
              type="button"
              aria-pressed={active}
              onClick={() => onChangeCount(n)}
            >
              x{n}
            </button>
          );
        })}
      </div>

      {/* Footer: Live credits quote */}
      <div className="flow-popover-foot tabular-nums" id="params-credits-estimate">
        {t("estimatedCreditsPrefix")}{" "}
        <span className="flow-credits-underline">
          {estimatedCredits} {lang === "en" ? "credits" : "积分"}
        </span>
      </div>
    </motion.div>
  );
};
