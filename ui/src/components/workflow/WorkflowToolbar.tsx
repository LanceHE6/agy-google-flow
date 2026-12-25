import * as React from "react";
import {
  AlertTriangle,
  Activity,
  AudioLines,
  Braces,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Clock,
  Copy,
  Cpu,
  Download,
  FileVideo,
  Film,
  FolderOpen,
  Images,
  Layers,
  LayoutGrid,
  Link2,
  ListVideo,
  Loader2,
  Map as MapIcon,
  Maximize2,
  MessageSquare,
  Mic,
  MonitorPlay,
  Music,
  Pencil,
  Play,
  Plus,
  Power,
  Redo2,
  RotateCcw,
  Save,
  Scissors,
  Send,
  Sparkles,
  Square,
  Trash2,
  Type,
  Undo2,
  Upload,
  UserCheck,
  X,
  XCircle,
} from "lucide-react";
import { cn } from "../../lib/cn";
import { useI18n, type I18nKey } from "../../lib/i18n";
import { type ThemedSelectOption } from "../ui/themed-select";
import type { RemoteHealthSnapshot, RemoteLedgerState } from "../../lib/studio-types";
import type {
  WorkflowDefinition,
  WorkflowNodeRunStatus,
  WorkflowNodeType,
  WorkflowRun,
} from "../../lib/workflow-types";

export interface WorkflowToolbarProps {
  workflows: WorkflowDefinition[];
  presets: WorkflowDefinition[];
  activeWorkflow: WorkflowDefinition;
  activeRun: WorkflowRun | null;
  isDirty: boolean;
  busySave: boolean;
  busyRun: boolean;
  canUndo: boolean;
  canRedo: boolean;
  showMinimap: boolean;
  onSelectWorkflow: (id: string) => void;
  onChangeName: (name: string) => void;
  onNewWorkflow: () => void;
  onOpenPresetsModal: () => void;
  onClonePreset: () => void;
  onSaveWorkflow: () => void;
  onDeleteWorkflow: () => void;
  onAddNode: (type: WorkflowNodeType) => void;
  onImportJson: (jsonText: string) => void;
  onExportJson: () => void;
  onRunFull: (force: boolean) => void;
  onCancelRun: () => void;
  onResumeRun: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onAutoLayout: () => void;
  onFitView: () => void;
  onFocusNode?: (nodeId: string) => void;
  onToggleMinimap: () => void;
  selectedNodeCount?: number;
  canUpdateModelContext?: boolean;
  canSendMessage?: boolean;
  contextSyncedToAi?: boolean;
  onToggleSyncContext?: () => void;
  onAskAi?: (instruction: string) => Promise<boolean> | boolean;
  hasExternalUpdate?: boolean;
  onLoadExternalUpdate?: () => void;
  onDismissExternalUpdate?: () => void;
  remoteWorkerConfigured?: boolean;
  remoteLedger?: RemoteLedgerState | null;
  remoteHealth?: RemoteHealthSnapshot | null;
  busyRemoteShutdown?: boolean;
  onShutdownRemoteWorker?: () => void;
}

const NODE_PALETTE: Array<{
  type: WorkflowNodeType;
  labelKey: I18nKey;
  Icon: React.FC<{ size?: number; strokeWidth?: number }>;
}> = [
  { type: "prompt", labelKey: "wfNodePrompt", Icon: Type },
  { type: "template", labelKey: "wfNodeTemplate", Icon: Braces },
  { type: "motion_script", labelKey: "wfNodeMotionScript", Icon: ListVideo },
  { type: "media", labelKey: "wfNodeMedia", Icon: Images },
  { type: "video_input", labelKey: "wfNodeVideoInput", Icon: FileVideo },
  { type: "image_gen", labelKey: "wfNodeImageGen", Icon: Sparkles },
  { type: "video_gen", labelKey: "wfNodeVideoGen", Icon: Clapperboard },
  { type: "picker", labelKey: "wfNodePicker", Icon: CheckSquare },
  { type: "frame_extract", labelKey: "wfNodeFrameExtract", Icon: Scissors },
  { type: "video_concat", labelKey: "wfNodeVideoConcat", Icon: Film },
  { type: "bgm_gen", labelKey: "wfNodeBgmGen", Icon: Music },
  { type: "video_upscale", labelKey: "wfNodeVideoUpscale", Icon: Sparkles },
  { type: "motion_transfer", labelKey: "wfNodeMotionTransfer", Icon: UserCheck },
  { type: "sfx_gen", labelKey: "wfNodeSfxGen", Icon: AudioLines },
  { type: "tts_lipsync", labelKey: "wfNodeTtsLipsync", Icon: Mic },
  { type: "video_matting", labelKey: "wfNodeVideoMatting", Icon: Layers },
  { type: "output", labelKey: "wfNodeOutput", Icon: MonitorPlay },
];

function getRunStatusBadge(
  run: WorkflowRun | null,
  t: ReturnType<typeof useI18n>["t"]
): { label: string; cls: string; spinning?: boolean } {
  if (!run) {
    return { label: t("wfStatusIdle"), cls: "badge-muted" };
  }
  switch (run.status) {
    case "queued":
      return { label: t("wfStatusQueued"), cls: "badge-muted", spinning: true };
    case "running":
      return { label: t("wfStatusRunning"), cls: "badge-accent", spinning: true };
    case "waiting_input":
      return { label: t("wfStatusWaitingInput"), cls: "badge-warn" };
    case "waiting_worker":
      return { label: t("wfStatusWaitingWorker"), cls: "badge-warn" };
    case "completed":
      return { label: t("wfStatusCompleted"), cls: "badge-ok" };
    case "failed":
      return { label: t("wfStatusFailed"), cls: "badge-err" };
    case "cancelled":
      return { label: t("wfStatusCancelled"), cls: "badge-warn" };
    default:
      return { label: t("wfStatusIdle"), cls: "badge-muted" };
  }
}

const NODE_TYPE_LABEL_KEY: Record<WorkflowNodeType, I18nKey> = {
  prompt: "wfNodePrompt",
  template: "wfNodeTemplate",
  motion_script: "wfNodeMotionScript",
  media: "wfNodeMedia",
  image_gen: "wfNodeImageGen",
  video_gen: "wfNodeVideoGen",
  picker: "wfNodePicker",
  frame_extract: "wfNodeFrameExtract",
  video_concat: "wfNodeVideoConcat",
  output: "wfNodeOutput",
  bgm_gen: "wfNodeBgmGen",
  video_upscale: "wfNodeVideoUpscale",
  video_input: "wfNodeVideoInput",
  motion_transfer: "wfNodeMotionTransfer",
  sfx_gen: "wfNodeSfxGen",
  tts_lipsync: "wfNodeTtsLipsync",
  video_matting: "wfNodeVideoMatting",
};

function getNodeStatusMeta(
  status: WorkflowNodeRunStatus | undefined,
  cached: boolean | undefined,
  t: ReturnType<typeof useI18n>["t"]
): { label: string; cls: string; spinning?: boolean } {
  switch (status) {
    case "running":
      return { label: t("wfNodeRunning"), cls: "badge-accent", spinning: true };
    case "waiting_input":
      return { label: t("wfStatusWaitingInput"), cls: "badge-warn" };
    case "waiting_worker":
      return { label: t("wfStatusWaitingWorker"), cls: "badge-warn" };
    case "completed":
      return { label: cached ? t("wfNodeCached") : t("wfNodeCompleted"), cls: "badge-ok" };
    case "failed":
      return { label: t("wfNodeFailed"), cls: "badge-err" };
    case "cancelled":
      return { label: t("wfNodeCancelled"), cls: "badge-warn" };
    case "skipped":
      return { label: t("wfNodeSkipped"), cls: "badge-muted" };
    default:
      return { label: t("wfNodePending"), cls: "badge-muted" };
  }
}

export const WorkflowToolbar: React.FC<WorkflowToolbarProps> = ({
  workflows,
  presets,
  activeWorkflow,
  activeRun,
  isDirty,
  busySave,
  busyRun,
  canUndo,
  canRedo,
  showMinimap,
  onSelectWorkflow,
  onChangeName,
  onNewWorkflow,
  onOpenPresetsModal,
  onClonePreset,
  onSaveWorkflow,
  onDeleteWorkflow,
  onAddNode,
  onImportJson,
  onExportJson,
  onRunFull,
  onCancelRun,
  onResumeRun,
  onUndo,
  onRedo,
  onAutoLayout,
  onFitView,
  onFocusNode,
  onToggleMinimap,
  selectedNodeCount = 0,
  canUpdateModelContext = false,
  canSendMessage = false,
  contextSyncedToAi = false,
  onToggleSyncContext,
  onAskAi,
  hasExternalUpdate = false,
  onLoadExternalUpdate,
  onDismissExternalUpdate,
  remoteWorkerConfigured = false,
  remoteLedger,
  remoteHealth,
  busyRemoteShutdown = false,
  onShutdownRemoteWorker,
}) => {
  const { t } = useI18n();
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [progressExpanded, setProgressExpanded] = React.useState(false);
  const [editingName, setEditingName] = React.useState(false);
  const [switcherOpen, setSwitcherOpen] = React.useState(false);
  const [askAiOpen, setAskAiOpen] = React.useState(false);
  const [askAiText, setAskAiText] = React.useState("");
  const [busyAskAi, setBusyAskAi] = React.useState(false);
  const [askAiOffsetX, setAskAiOffsetX] = React.useState(0);
  const paletteWrapRef = React.useRef<HTMLDivElement | null>(null);
  const nameInputRef = React.useRef<HTMLInputElement | null>(null);
  const switcherRef = React.useRef<HTMLDivElement | null>(null);
  const askAiWrapRef = React.useRef<HTMLDivElement | null>(null);
  const askAiBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const askAiInputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    setEditingName(false);
    setSwitcherOpen(false);
    setAskAiOpen(false);
  }, [activeWorkflow.id]);

  React.useEffect(() => {
    if (!askAiOpen) {
      setAskAiOffsetX(0);
      return;
    }
    askAiInputRef.current?.focus();
    const updatePopoverPosition = () => {
      const wrap = askAiWrapRef.current;
      if (!wrap || typeof window === "undefined") return;
      const rect = wrap.getBoundingClientRect();
      const popWidth = Math.min(300, Math.max(200, window.innerWidth - 24));
      const overflowRight = rect.left + popWidth - (window.innerWidth - 12);
      if (overflowRight > 0) {
        const minShift = -(rect.left - 12);
        setAskAiOffsetX(Math.round(Math.max(minShift, -overflowRight)));
      } else {
        setAskAiOffsetX(0);
      }
    };
    updatePopoverPosition();
    window.addEventListener("resize", updatePopoverPosition);
    return () => window.removeEventListener("resize", updatePopoverPosition);
  }, [askAiOpen, selectedNodeCount, contextSyncedToAi]);

  React.useEffect(() => {
    if (!askAiOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (askAiWrapRef.current && !askAiWrapRef.current.contains(e.target as Node)) {
        setAskAiOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        setAskAiOpen(false);
        askAiBtnRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [askAiOpen]);

  const handleSubmitAskAi = React.useCallback(async () => {
    const clean = askAiText.trim();
    if (!clean || !onAskAi || busyAskAi) return;
    setBusyAskAi(true);
    try {
      const ok = await onAskAi(clean);
      if (ok) {
        setAskAiText("");
        setAskAiOpen(false);
        askAiBtnRef.current?.focus();
      }
    } finally {
      setBusyAskAi(false);
    }
  }, [askAiText, busyAskAi, onAskAi]);

  React.useEffect(() => {
    if (editingName) {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    }
  }, [editingName]);

  React.useEffect(() => {
    if (!switcherOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!switcherRef.current?.contains(e.target as Node)) {
        setSwitcherOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSwitcherOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [switcherOpen]);

  React.useEffect(() => {
    if (!paletteOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (paletteWrapRef.current && !paletteWrapRef.current.contains(e.target as Node)) {
        setPaletteOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [paletteOpen]);

  const isPreset = Boolean(activeWorkflow.isPreset);
  const effectiveHealth = remoteHealth || remoteLedger?.lastHealth || null;
  const showRemoteGpuControl = Boolean(remoteWorkerConfigured || effectiveHealth?.ok);
  const remoteGpuName =
    effectiveHealth?.gpuName || remoteLedger?.lastGpuName || "Remote GPU";
  const remoteBusy = Boolean(effectiveHealth?.activeJobId);
  const isRunning = activeRun?.status === "running" || activeRun?.status === "queued";
  const canResume =
    !isRunning &&
    (activeRun?.status === "failed" || activeRun?.status === "cancelled");
  const statusBadge = getRunStatusBadge(activeRun, t);

  const selectorOptions = React.useMemo<ThemedSelectOption[]>(() => {
    const opts: ThemedSelectOption[] = [];
    if (!activeWorkflow.id) {
      opts.push({
        value: "__draft__",
        label: activeWorkflow.name || t("wfNewPromptName"),
      });
    }
    for (const wf of workflows) {
      opts.push({
        value: wf.id,
        label: wf.name,
        group: t("wfUserBadge"),
      });
    }
    for (const p of presets) {
      opts.push({
        value: p.id,
        label: `[${t("wfPresetBadge")}] ${p.name}`,
        group: t("wfPresetsTitle"),
      });
    }
    return opts;
  }, [activeWorkflow.id, activeWorkflow.name, workflows, presets, t]);

  const runProgress = React.useMemo(() => {
    if (!activeRun) return null;
    if (
      activeRun.workflowId &&
      activeWorkflow.id &&
      activeRun.workflowId !== activeWorkflow.id
    ) {
      return null;
    }
    const nodes = activeWorkflow.nodes || [];
    const edges = activeWorkflow.edges || [];
    const states = activeRun.nodeStates || {};
    const rows = nodes.map((node) => {
      const ns = states[node.id];
      const title =
        (typeof node.data?.label === "string" && node.data.label.trim()) ||
        t(NODE_TYPE_LABEL_KEY[node.type] || "wfNodePrompt");
      return {
        id: node.id,
        type: node.type,
        title,
        status: ns?.status || ("pending" as WorkflowNodeRunStatus),
        cached: Boolean(ns?.cached),
        error: ns?.error || "",
        progressPercent:
          typeof ns?.progressPercent === "number" && Number.isFinite(ns.progressPercent)
            ? Math.max(0, Math.min(100, Math.round(ns.progressPercent)))
            : null,
        progressMessage: typeof ns?.progressMessage === "string" ? ns.progressMessage.trim() : "",
      };
    });

    const nodeIdSet = new Set(nodes.map((n) => n.id));
    let scopedNodeIds: Set<string> | null = null;
    if (activeRun.granularity === "node") {
      scopedNodeIds = new Set<string>();
      if (activeRun.startNodeId && nodeIdSet.has(activeRun.startNodeId)) {
        scopedNodeIds.add(activeRun.startNodeId);
      } else {
        for (const nid of Object.keys(states)) {
          if (nodeIdSet.has(nid)) scopedNodeIds.add(nid);
        }
      }
    } else if (activeRun.granularity === "from_node") {
      scopedNodeIds = new Set<string>();
      if (activeRun.startNodeId && nodeIdSet.has(activeRun.startNodeId)) {
        const outgoing = new Map<string, string[]>();
        for (const edge of edges) {
          if (!outgoing.has(edge.source)) outgoing.set(edge.source, []);
          outgoing.get(edge.source)!.push(edge.target);
        }
        const queue: string[] = [activeRun.startNodeId];
        scopedNodeIds.add(activeRun.startNodeId);
        while (queue.length > 0) {
          const cur = queue.shift()!;
          for (const next of outgoing.get(cur) || []) {
            if (nodeIdSet.has(next) && !scopedNodeIds.has(next)) {
              scopedNodeIds.add(next);
              queue.push(next);
            }
          }
        }
      } else {
        for (const nid of Object.keys(states)) {
          if (nodeIdSet.has(nid)) scopedNodeIds.add(nid);
        }
      }
    }

    const scopedRows = scopedNodeIds
      ? rows.filter((r) => scopedNodeIds!.has(r.id))
      : rows;
    const total = scopedRows.length;
    const doneCount = scopedRows.filter(
      (r) => r.status === "completed" || r.status === "skipped"
    ).length;
    const runningRow = scopedRows.find((r) => r.status === "running") || null;
    const waitingRow =
      scopedRows.find(
        (r) =>
          r.id === activeRun.waitingNodeId ||
          r.status === "waiting_input" ||
          r.status === "waiting_worker"
      ) || null;
    const failedRow = scopedRows.find((r) => r.status === "failed") || null;
    const runningFraction =
      runningRow && runningRow.progressPercent !== null ? runningRow.progressPercent / 100 : 0;
    let percent = total > 0 ? Math.round(((doneCount + runningFraction) / total) * 100) : 0;
    if (activeRun.status === "running" && percent === 0 && total > 0) {
      percent = 8;
    }
    return {
      rows,
      total,
      doneCount,
      percent: Math.max(0, Math.min(100, percent)),
      runningRow,
      waitingRow,
      failedRow,
    };
  }, [activeRun, activeWorkflow.id, activeWorkflow.nodes, activeWorkflow.edges, t]);

  return (
    <div className="wf-toolbar" id="wf-toolbar" role="toolbar" aria-label={t("wfListTitle")}>
      {/* Row 1: Workflow title/switcher, inline rename, CRUD & Run controls */}
      <div className="wf-toolbar-row">
        <div className="wf-toolbar-group">
          <div className="wf-title-bar" ref={switcherRef}>
            {editingName && !isPreset ? (
              <div className="wf-title-edit-wrap">
                <input
                  ref={nameInputRef}
                  id="wf-name-input"
                  className="wf-toolbar-name-input"
                  type="text"
                  value={activeWorkflow.name}
                  placeholder={t("wfNamePlaceholder")}
                  aria-label={t("wfNamePlaceholder")}
                  onChange={(e) => onChangeName(e.target.value)}
                  onBlur={() => setEditingName(false)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === "Escape") {
                      e.preventDefault();
                      setEditingName(false);
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-xs btn-icon"
                  id="btn-wf-rename-confirm"
                  title={t("wfRenameDone")}
                  aria-label={t("wfRenameDone")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setEditingName(false)}
                >
                  <Check size={12} strokeWidth={2.2} aria-hidden="true" />
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  id="wf-selector"
                  className="wf-title-display-btn"
                  data-value={activeWorkflow.id || "__draft__"}
                  aria-haspopup="listbox"
                  aria-expanded={switcherOpen}
                  aria-label={t("wfSelectPlaceholder")}
                  title={activeWorkflow.name || t("wfNamePlaceholder")}
                  onClick={() => setSwitcherOpen((v) => !v)}
                >
                  <span className="wf-title-display-text" id="wf-title-display">
                    {activeWorkflow.name || t("wfNamePlaceholder")}
                  </span>
                  <ChevronDown
                    size={13}
                    strokeWidth={1.85}
                    className={cn("wf-title-chevron", switcherOpen && "is-open")}
                    aria-hidden="true"
                  />
                </button>
                {!isPreset ? (
                  <button
                    type="button"
                    className="btn btn-xs btn-icon wf-title-rename-btn"
                    id="btn-wf-rename"
                    title={t("wfRenameBtn")}
                    aria-label={t("wfRenameBtn")}
                    onClick={() => {
                      setSwitcherOpen(false);
                      setEditingName(true);
                    }}
                  >
                    <Pencil size={12} strokeWidth={1.85} aria-hidden="true" />
                  </button>
                ) : (
                  <span className="badge badge-muted">{t("wfPresetBadge")}</span>
                )}
              </>
            )}

            {switcherOpen ? (
              <div
                id="wf-selector-menu"
                className="wf-title-switcher-menu"
                role="listbox"
                aria-label={t("wfSelectPlaceholder")}
              >
                {selectorOptions.map((opt) => {
                  const isSelected = opt.value === (activeWorkflow.id || "__draft__");
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-select-option={opt.value}
                      className={cn("wf-title-switcher-option", isSelected && "active")}
                      onClick={() => {
                        setSwitcherOpen(false);
                        if (opt.value === "__draft__") {
                          onNewWorkflow();
                        } else {
                          onSelectWorkflow(opt.value);
                        }
                      }}
                    >
                      <span className="wf-title-switcher-label">{opt.label}</span>
                      {isSelected ? (
                        <Check size={12} strokeWidth={2.2} aria-hidden="true" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className="btn btn-xs"
            id="btn-wf-presets"
            title={t("wfPresetsBtn")}
            onClick={onOpenPresetsModal}
          >
            <Sparkles size={12} strokeWidth={1.85} aria-hidden="true" />
            <span>{t("wfPresetsBtn")}</span>
          </button>

          {isPreset ? (
            <button
              type="button"
              className="btn btn-xs btn-tinted"
              id="btn-wf-clone-preset"
              disabled={busySave}
              onClick={onClonePreset}
            >
              <Copy size={12} strokeWidth={1.85} aria-hidden="true" />
              <span>{t("wfClonePreset")}</span>
            </button>
          ) : (
            <button
              type="button"
              className={cn("btn btn-xs", isDirty ? "btn-primary" : "btn-tinted")}
              id="btn-wf-save"
              disabled={busySave}
              onClick={onSaveWorkflow}
            >
              <Save size={12} strokeWidth={1.85} aria-hidden="true" />
              <span>
                {busySave
                  ? t("wfSaving")
                  : isDirty
                    ? `${t("wfSave")} *`
                    : t("wfSave")}
              </span>
            </button>
          )}

          {!isPreset && activeWorkflow.id ? (
            <button
              type="button"
              className="btn btn-xs btn-danger"
              id="btn-wf-delete"
              title={t("wfDelete")}
              aria-label={t("wfDelete")}
              disabled={busySave || isRunning}
              onClick={onDeleteWorkflow}
            >
              <Trash2 size={12} strokeWidth={1.85} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="wf-toolbar-group wf-toolbar-right">
          <button
            type="button"
            className={cn("badge wf-status-badge-btn", statusBadge.cls)}
            id="wf-run-status-badge"
            data-run-status={activeRun?.status || "idle"}
            aria-expanded={progressExpanded}
            title={t("wfRunProgressTitle")}
            onClick={() => setProgressExpanded((v) => !v)}
          >
            {statusBadge.spinning ? (
              <Loader2 size={11} strokeWidth={2} className="is-spinning" aria-hidden="true" />
            ) : (
              <Activity size={11} strokeWidth={2} aria-hidden="true" />
            )}
            <span>{statusBadge.label}</span>
            {runProgress && runProgress.total > 0 ? (
              <span className="wf-status-count tabular-nums">
                {runProgress.doneCount}/{runProgress.total}
              </span>
            ) : null}
          </button>

          {isRunning ? (
            <button
              type="button"
              className="btn btn-xs btn-danger"
              id="btn-wf-cancel"
              onClick={onCancelRun}
            >
              <Square size={11} strokeWidth={2} aria-hidden="true" />
              <span>{t("wfCancelRun")}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-xs btn-primary"
                id="btn-wf-run-full"
                disabled={busyRun}
                onClick={() => onRunFull(false)}
              >
                <Play size={11} strokeWidth={2.2} aria-hidden="true" />
                <span>{t("wfRunFull")}</span>
              </button>
              <button
                type="button"
                className="btn btn-xs"
                id="btn-wf-force-rerun"
                disabled={busyRun}
                title={t("wfForceRerun")}
                onClick={() => onRunFull(true)}
              >
                <RotateCcw size={11} strokeWidth={1.85} aria-hidden="true" />
                <span>{t("wfForceRerun")}</span>
              </button>
              {canResume ? (
                <button
                  type="button"
                  className="btn btn-xs btn-tinted"
                  id="btn-wf-resume"
                  disabled={busyRun}
                  onClick={onResumeRun}
                >
                  <Play size={11} strokeWidth={2} aria-hidden="true" />
                  <span>{t("wfResumeFailed")}</span>
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* Row 2: Add Node palette, Import/Export, Undo/Redo, FitView/MiniMap */}
      <div className="wf-toolbar-row wf-toolbar-row-sub">
        <div className="wf-toolbar-group">
          <div className="wf-palette-wrap" ref={paletteWrapRef}>
            <button
              type="button"
              className={cn("btn btn-xs btn-tinted", paletteOpen && "active-toggle")}
              id="btn-wf-add-node"
              aria-expanded={paletteOpen}
              aria-haspopup="menu"
              onClick={() => setPaletteOpen((prev) => !prev)}
            >
              <Plus size={12} strokeWidth={2} aria-hidden="true" />
              <span>{t("wfAddNode")}</span>
            </button>

            {paletteOpen ? (
              <div className="wf-palette-menu" id="wf-node-palette-menu" role="menu">
                {NODE_PALETTE.map(({ type, labelKey, Icon }) => (
                  <button
                    key={type}
                    type="button"
                    role="menuitem"
                    className="wf-palette-item"
                    data-add-node={type}
                    onClick={() => {
                      onAddNode(type);
                      setPaletteOpen(false);
                    }}
                  >
                    <Icon size={13} strokeWidth={1.85} aria-hidden="true" />
                    <span>{t(labelKey)}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {canUpdateModelContext && onToggleSyncContext ? (
            <button
              type="button"
              className={cn("btn btn-xs", contextSyncedToAi && "btn-tinted active-toggle")}
              id="btn-wf-sync-context"
              aria-pressed={contextSyncedToAi}
              title={
                contextSyncedToAi
                  ? t("wfSyncContextClearTitle")
                  : t("wfSyncContextToAi")
              }
              onClick={onToggleSyncContext}
            >
              <Link2 size={12} strokeWidth={1.9} aria-hidden="true" />
              <span>
                {contextSyncedToAi
                  ? selectedNodeCount > 0
                    ? t("wfSyncContextSelected", { n: selectedNodeCount })
                    : t("wfSyncContextActive")
                  : t("wfSyncContextToAi")}
              </span>
              {contextSyncedToAi ? (
                <X size={11} strokeWidth={2.2} aria-hidden="true" />
              ) : null}
            </button>
          ) : null}

          {canSendMessage && onAskAi ? (
            <div className="wf-ai-popover-wrap" ref={askAiWrapRef}>
              <button
                ref={askAiBtnRef}
                type="button"
                className={cn("btn btn-xs", askAiOpen && "active-toggle")}
                id="btn-wf-ask-ai"
                aria-expanded={askAiOpen}
                aria-haspopup="dialog"
                onClick={() => setAskAiOpen((v) => !v)}
              >
                <MessageSquare size={12} strokeWidth={1.9} aria-hidden="true" />
                <span>{t("wfAskAiBtn")}</span>
              </button>
              {askAiOpen ? (
                <div
                  className="wf-ai-popover"
                  id="wf-ask-ai-popover"
                  role="dialog"
                  aria-label={t("wfAskAiBtn")}
                  style={askAiOffsetX !== 0 ? { left: `${askAiOffsetX}px` } : undefined}
                >
                  <div className="wf-ai-popover-hint">
                    {selectedNodeCount > 0
                      ? t("wfAskAiSelectedHint", { n: selectedNodeCount })
                      : t("wfAskAiCanvasHint")}
                  </div>
                  <div className="wf-ai-popover-row">
                    <input
                      ref={askAiInputRef}
                      id="wf-ask-ai-input"
                      type="text"
                      className="wf-ai-popover-input"
                      value={askAiText}
                      placeholder={t("wfAskAiPlaceholder")}
                      aria-label={t("wfAskAiPlaceholder")}
                      disabled={busyAskAi}
                      onChange={(e) => setAskAiText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229) {
                          return;
                        }
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleSubmitAskAi();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      id="btn-wf-ask-ai-send"
                      disabled={busyAskAi || !askAiText.trim()}
                      onClick={handleSubmitAskAi}
                    >
                      <Send size={11} strokeWidth={2} aria-hidden="true" />
                      <span>{t("wfAskAiSend")}</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="wf-toolbar-group wf-toolbar-right">
          {showRemoteGpuControl ? (
            <div className="wf-gpu-status-wrap" id="wf-remote-gpu-status">
              <span
                className={cn(
                  "wf-gpu-status-pill",
                  effectiveHealth?.ok ? (remoteBusy ? "is-warn" : "is-online") : ""
                )}
                title={
                  typeof effectiveHealth?.idleRemainingSec === "number"
                    ? `${remoteGpuName} · ${Math.max(0, Math.round(effectiveHealth.idleRemainingSec / 60))}m`
                    : remoteGpuName
                }
              >
                <Cpu size={11} strokeWidth={2} aria-hidden="true" />
                <span>{remoteGpuName}</span>
                {effectiveHealth?.ok ? (
                  <span>· {remoteBusy ? t("wfToolbarGpuBusy") : t("wfToolbarGpuIdle")}</span>
                ) : null}
              </span>
              {onShutdownRemoteWorker ? (
                <button
                  type="button"
                  className="btn btn-xs btn-danger"
                  id="btn-wf-shutdown-gpu"
                  disabled={busyRemoteShutdown}
                  title={t("wfToolbarReleaseGpu")}
                  onClick={onShutdownRemoteWorker}
                >
                  <Power size={11} strokeWidth={2} aria-hidden="true" />
                  <span>
                    {busyRemoteShutdown
                      ? t("remoteWorkerShuttingDown")
                      : t("wfToolbarReleaseGpu")}
                  </span>
                </button>
              ) : null}
            </div>
          ) : null}

          <label
            htmlFor="wf-import-json-input"
            className="btn btn-xs"
            id="btn-wf-import"
            title={t("wfImportJson")}
          >
            <Upload size={11} strokeWidth={1.85} aria-hidden="true" />
            <span>{t("wfImportJson")}</span>
          </label>
          <input
            id="wf-import-json-input"
            className="hidden-file-input"
            type="file"
            accept=".json,application/json"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              try {
                const text = await file.text();
                onImportJson(text);
              } catch {
                // ignore file read failure
              }
            }}
          />
          <button
            type="button"
            className="btn btn-xs"
            id="btn-wf-export"
            disabled={!activeWorkflow.id}
            title={t("wfExportJson")}
            onClick={onExportJson}
          >
            <Download size={11} strokeWidth={1.85} aria-hidden="true" />
            <span>{t("wfExportJson")}</span>
          </button>

          <button
            type="button"
            className="btn btn-xs"
            id="btn-wf-undo"
            disabled={!canUndo}
            title={t("wfUndo")}
            aria-label={t("wfUndo")}
            onClick={onUndo}
          >
            <Undo2 size={12} strokeWidth={1.85} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn-xs"
            id="btn-wf-redo"
            disabled={!canRedo}
            title={t("wfRedo")}
            aria-label={t("wfRedo")}
            onClick={onRedo}
          >
            <Redo2 size={12} strokeWidth={1.85} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn-xs"
            id="btn-wf-auto-layout"
            disabled={isPreset || (activeWorkflow.nodes?.length || 0) < 2}
            title={t("wfAutoLayout")}
            aria-label={t("wfAutoLayout")}
            onClick={onAutoLayout}
          >
            <LayoutGrid size={12} strokeWidth={1.85} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn-xs"
            id="btn-wf-fit-view"
            title={t("wfFitView")}
            aria-label={t("wfFitView")}
            onClick={onFitView}
          >
            <Maximize2 size={12} strokeWidth={1.85} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={cn("btn btn-xs", showMinimap && "active-toggle")}
            id="btn-wf-toggle-minimap"
            title={t("wfToggleMinimap")}
            aria-label={t("wfToggleMinimap")}
            aria-pressed={showMinimap}
            onClick={onToggleMinimap}
          >
            <MapIcon size={12} strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>
      </div>

      {runProgress ? (
        <div
          className={cn(
            "wf-run-progress-bar",
            activeRun?.status === "failed" && "is-failed",
            (activeRun?.status === "waiting_input" || activeRun?.status === "waiting_worker") &&
              "is-waiting",
            activeRun?.status === "completed" && "is-completed"
          )}
          id="wf-run-progress-bar"
        >
          <div className="wf-run-progress-summary">
            <span className="wf-run-progress-text tabular-nums">
              {t("wfRunProgressSummary", {
                done: runProgress.doneCount,
                total: runProgress.total,
              })}
              {" · "}
              {runProgress.percent}%
            </span>
            {runProgress.runningRow ? (
              <span
                className="wf-run-progress-current"
                title={runProgress.runningRow.progressMessage || runProgress.runningRow.title}
              >
                {t("wfRunCurrentNode", { name: runProgress.runningRow.title })}
                {runProgress.runningRow.progressMessage
                  ? ` · ${runProgress.runningRow.progressMessage}`
                  : runProgress.runningRow.progressPercent !== null
                    ? ` (${runProgress.runningRow.progressPercent}%)`
                    : ""}
              </span>
            ) : runProgress.waitingRow ? (
              <span className="wf-run-progress-current is-warn">
                {activeRun?.status === "waiting_worker"
                  ? t("wfStatusWaitingWorker")
                  : t("wfStatusWaitingInput")}{" "}
                · {runProgress.waitingRow.title}
              </span>
            ) : runProgress.failedRow ? (
              <span className="wf-run-progress-current is-err" title={runProgress.failedRow.error || activeRun?.error || ""}>
                {runProgress.failedRow.title}
                {runProgress.failedRow.error || activeRun?.error
                  ? `: ${runProgress.failedRow.error || activeRun?.error}`
                  : ""}
              </span>
            ) : null}
            <div className="wf-run-progress-track" aria-hidden="true">
              <div
                className="wf-run-progress-fill"
                style={{ width: `${runProgress.percent}%` }}
              />
            </div>
            <button
              type="button"
              className="btn btn-xs wf-run-details-toggle"
              id="btn-wf-run-details"
              aria-expanded={progressExpanded}
              onClick={() => setProgressExpanded((v) => !v)}
            >
              <span>{progressExpanded ? t("wfRunHideDetails") : t("wfRunDetails")}</span>
              {progressExpanded ? (
                <ChevronUp size={12} strokeWidth={2} aria-hidden="true" />
              ) : (
                <ChevronDown size={12} strokeWidth={2} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      ) : null}

      {progressExpanded ? (
        <div className="wf-run-progress-panel" id="wf-run-progress-panel">
          {!runProgress ? (
            <div className="wf-run-progress-empty">{t("wfRunNoActiveRun")}</div>
          ) : (
            <div className="wf-run-node-list">
              {runProgress.rows.map((row) => {
                const meta = getNodeStatusMeta(row.status, row.cached, t);
                return (
                  <button
                    key={row.id}
                    type="button"
                    className="wf-run-node-row"
                    data-run-node-id={row.id}
                    data-run-node-status={row.status}
                    onClick={() => onFocusNode?.(row.id)}
                  >
                    <span className="wf-run-node-icon" aria-hidden="true">
                      {row.status === "running" ? (
                        <Loader2 size={12} strokeWidth={2} className="is-spinning" />
                      ) : row.status === "completed" ? (
                        <CheckCircle2 size={12} strokeWidth={2} />
                      ) : row.status === "failed" ? (
                        <XCircle size={12} strokeWidth={2} />
                      ) : (
                        <Clock size={12} strokeWidth={2} />
                      )}
                    </span>
                    <span className="wf-run-node-title">{row.title}</span>
                    {row.status === "running" && row.progressMessage ? (
                      <span
                        className="wf-run-progress-current"
                        title={row.progressMessage}
                      >
                        {row.progressMessage}
                      </span>
                    ) : null}
                    {row.error ? (
                      <span className="wf-run-node-err" title={row.error}>
                        {row.error}
                      </span>
                    ) : null}
                    <span className={cn("badge", meta.cls)}>
                      {row.status === "running" && row.progressPercent !== null
                        ? `${row.progressPercent}%`
                        : meta.label}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {hasExternalUpdate && onLoadExternalUpdate && onDismissExternalUpdate ? (
        <div className="wf-conflict-bar" id="wf-external-update-banner" role="status">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <AlertTriangle size={13} strokeWidth={2} aria-hidden="true" />
            <span>{t("wfExternalUpdateBanner")}</span>
          </span>
          <span className="wf-conflict-bar-actions">
            <button
              type="button"
              className="btn btn-xs btn-primary"
              id="btn-wf-load-external"
              onClick={onLoadExternalUpdate}
            >
              {t("wfExternalUpdateLoad")}
            </button>
            <button
              type="button"
              className="btn btn-xs"
              id="btn-wf-keep-draft"
              onClick={onDismissExternalUpdate}
            >
              {t("wfExternalUpdateKeep")}
            </button>
          </span>
        </div>
      ) : null}

      {isPreset ? (
        <div className="wf-readonly-bar" id="wf-readonly-banner">
          <FolderOpen size={13} strokeWidth={1.85} aria-hidden="true" />
          <span>{t("wfReadonlyBanner")}</span>
        </div>
      ) : null}
    </div>
  );
};
