import * as React from "react";
import type { NodeProps } from "@xyflow/react";
import { Sparkles } from "lucide-react";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import {
  basenameOf,
  getModelsForMode,
  IMAGE_RATIOS,
  isSafeDataUrl,
  supportsImageResolution,
  supportsThinkingLevel,
} from "../../../lib/studio-utils";
import type { ImageResolution, ThinkingLevel } from "../../../lib/studio-types";
import type { ImageGenNodeConfig } from "../../../lib/workflow-types";
import { type RfWorkflowNode, useWorkflowRuntime } from "../../../lib/workflow-utils";
import { WorkflowNodeShell } from "./WorkflowNodeShell";

export const ImageGenNode: React.FC<NodeProps<RfWorkflowNode>> = ({ id, data, selected }) => {
  const { t } = useI18n();
  const runtime = useWorkflowRuntime();
  const cfg = (data?.config || {}) as Partial<ImageGenNodeConfig>;
  const model = cfg.model || "Nano Banana 3";
  const aspectRatio = cfg.aspectRatio || "16:9";
  const resolution = (cfg.resolution || "2k") as ImageResolution;
  const thinkingLevel = (cfg.thinkingLevel || "medium") as ThinkingLevel;
  const count = Number(cfg.count || 1);
  const autoTranslatePrompt = cfg.autoTranslatePrompt !== false;

  const models = React.useMemo(
    () => getModelsForMode(runtime.modelsState, "image"),
    [runtime.modelsState]
  );

  const showRes = supportsImageResolution(model);
  const showThinking = supportsThinkingLevel(model);

  const nodeState = runtime.activeRun?.nodeStates?.[id];
  const outImages = React.useMemo(() => {
    const raw = nodeState?.outputs?.images;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && Boolean(x)) : [];
  }, [nodeState?.outputs?.images]);
  const jobId = typeof nodeState?.outputs?.jobId === "string" ? nodeState.outputs.jobId : nodeState?.jobId;

  React.useEffect(() => {
    for (const p of outImages) {
      runtime.onEnsurePreview(p, false);
    }
  }, [outImages, runtime]);

  return (
    <WorkflowNodeShell
      id={id}
      nodeType="image_gen"
      title={t("wfNodeImageGen")}
      label={data?.label}
      selected={selected}
      icon={<Sparkles size={13} strokeWidth={2} />}
      inputs={[
        { id: "prompt", label: t("wfPortPrompt"), portType: "text" },
        { id: "refs", label: t("wfPortRefs"), portType: "images" },
      ]}
      outputs={[
        { id: "images", label: t("wfPortImages"), portType: "images" },
        { id: "first", label: t("wfPortFirst"), portType: "image" },
      ]}
    >
      <div className="wf-form-grid nodrag nopan">
        <div className="wf-field">
          <label>{t("genModel")}</label>
          <select
            className="wf-select"
            value={model}
            aria-label={t("genModel")}
            onChange={(e) => {
              const nextModel = e.target.value;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, model: nextModel }));
            }}
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>

        <div className="wf-field-row-2">
          <div className="wf-field">
            <label>{t("aspectRatio")}</label>
            <select
              className="wf-select"
              value={aspectRatio}
              aria-label={t("aspectRatio")}
              onChange={(e) => {
                const val = e.target.value;
                runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, aspectRatio: val }));
              }}
            >
              {IMAGE_RATIOS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.value}
                </option>
              ))}
            </select>
          </div>

          <div className="wf-field">
            <label>{t("genCount")}</label>
            <div className="wf-seg-row" role="group" aria-label={t("genCount")}>
              {[1, 2, 3, 4].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={cn("wf-seg-btn", count === n && "active")}
                  onClick={() => runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, count: n }))}
                >
                  x{n}
                </button>
              ))}
            </div>
          </div>
        </div>

        {showRes || showThinking ? (
          <div className="wf-field-row-2">
            {showRes ? (
              <div className="wf-field">
                <label>{t("imageRes")}</label>
                <div className="wf-seg-row" role="group" aria-label={t("imageRes")}>
                  {(["1k", "2k"] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      className={cn("wf-seg-btn", resolution === r && "active")}
                      onClick={() =>
                        runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, resolution: r }))
                      }
                    >
                      {r.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {showThinking ? (
              <div className="wf-field">
                <label>{t("thinkingLevel")}</label>
                <div className="wf-seg-row" role="group" aria-label={t("thinkingLevel")}>
                  {(["low", "medium", "high"] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      className={cn("wf-seg-btn", thinkingLevel === lvl && "active")}
                      onClick={() =>
                        runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, thinkingLevel: lvl }))
                      }
                    >
                      {lvl === "low"
                        ? t("thinkingLow")
                        : lvl === "high"
                          ? t("thinkingHigh")
                          : t("thinkingMed")}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="wf-field">
          <label>{t("wfFallbackPromptLabel")}</label>
          <textarea
            className="wf-textarea"
            rows={2}
            value={cfg.prompt || ""}
            placeholder={t("wfPromptTextPlaceholder")}
            onChange={(e) => {
              const val = e.target.value;
              runtime.onUpdateNodeConfig(id, (prev) => ({ ...prev, prompt: val }));
            }}
          />
        </div>

        <label className="wf-checkbox-row">
          <input
            type="checkbox"
            checked={autoTranslatePrompt}
            onChange={(e) => {
              const checked = e.target.checked;
              runtime.onUpdateNodeConfig(id, (prev) => ({
                ...prev,
                autoTranslatePrompt: checked,
              }));
            }}
          />
          <span>{t("wfAutoTranslate")}</span>
        </label>
      </div>

      {outImages.length > 0 ? (
        <div className="wf-thumb-grid nodrag nopan">
          {outImages.map((p, idx) => {
            const entry = runtime.previewCache[p];
            const name = basenameOf(p);
            return (
              <div key={`${p}-${idx}`} className="wf-thumb-tile" title={p}>
                {entry?.previewable && isSafeDataUrl(entry.dataUrl) ? (
                  <img
                    src={entry.dataUrl}
                    alt={name}
                    onClick={() => runtime.onOpenLightbox(p, jobId)}
                  />
                ) : (
                  <button
                    type="button"
                    className="wf-thumb-fallback-btn"
                    onClick={() => runtime.onOpenLightbox(p, jobId)}
                  >
                    {name}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : null}
    </WorkflowNodeShell>
  );
};
