import * as React from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type EdgeChangeset,
  type EdgeTypes,
  type NodeChangeset,
  type NodeTypes,
} from "@xyflow/react";
import type {
  MediaPreviewEntry,
  ModelsState,
  RemoteHealthSnapshot,
  RemoteLedgerState,
} from "../../lib/studio-types";
import type { ThemeMode } from "../../lib/theme";
import type {
  WorkflowDefinition,
  WorkflowEdge,
  WorkflowGraphSnapshot,
  WorkflowNode,
  WorkflowNodeType,
  WorkflowRun,
  WorkflowRuntimeContextValue,
} from "../../lib/workflow-types";
import {
  createWorkflowNode,
  fromReactFlowEdges,
  fromReactFlowNodes,
  getNodePortSpec,
  isValidWorkflowConnection,
  toReactFlowEdges,
  toReactFlowNodes,
  WorkflowRuntimeContext,
  type RfWorkflowEdge,
  type RfWorkflowNode,
} from "../../lib/workflow-utils";
import { useI18n } from "../../lib/i18n";
import { TypedEdge } from "./TypedEdge";
import { WorkflowToolbar } from "./WorkflowToolbar";
import { PromptNode } from "./nodes/PromptNode";
import { TemplateNode } from "./nodes/TemplateNode";
import { MotionScriptNode } from "./nodes/MotionScriptNode";
import { MediaNode } from "./nodes/MediaNode";
import { ImageGenNode } from "./nodes/ImageGenNode";
import { VideoGenNode } from "./nodes/VideoGenNode";
import { PickerNode } from "./nodes/PickerNode";
import { FrameExtractNode } from "./nodes/FrameExtractNode";
import { VideoConcatNode } from "./nodes/VideoConcatNode";
import { OutputNode } from "./nodes/OutputNode";
import { BgmGenNode } from "./nodes/BgmGenNode";
import { VideoUpscaleNode } from "./nodes/VideoUpscaleNode";
import { VideoInputNode } from "./nodes/VideoInputNode";
import { MotionTransferNode } from "./nodes/MotionTransferNode";
import { SfxGenNode } from "./nodes/SfxGenNode";
import { TtsLipsyncNode } from "./nodes/TtsLipsyncNode";
import { VideoMattingNode } from "./nodes/VideoMattingNode";

const NODE_TYPES: NodeTypes = {
  prompt: PromptNode as NodeTypes[string],
  template: TemplateNode as NodeTypes[string],
  motion_script: MotionScriptNode as NodeTypes[string],
  media: MediaNode as NodeTypes[string],
  image_gen: ImageGenNode as NodeTypes[string],
  video_gen: VideoGenNode as NodeTypes[string],
  picker: PickerNode as NodeTypes[string],
  frame_extract: FrameExtractNode as NodeTypes[string],
  video_concat: VideoConcatNode as NodeTypes[string],
  output: OutputNode as NodeTypes[string],
  bgm_gen: BgmGenNode as NodeTypes[string],
  video_upscale: VideoUpscaleNode as NodeTypes[string],
  video_input: VideoInputNode as NodeTypes[string],
  motion_transfer: MotionTransferNode as NodeTypes[string],
  sfx_gen: SfxGenNode as NodeTypes[string],
  tts_lipsync: TtsLipsyncNode as NodeTypes[string],
  video_matting: VideoMattingNode as NodeTypes[string],
};

const EDGE_TYPES: EdgeTypes = {
  typed: TypedEdge as EdgeTypes[string],
};

const MAX_UNDO_HISTORY = 40;

export interface WorkflowWorkspaceProps {
  theme: ThemeMode;
  workflows: WorkflowDefinition[];
  presets: WorkflowDefinition[];
  activeWorkflow: WorkflowDefinition;
  workflowRevision: number;
  activeRun: WorkflowRun | null;
  previewCache: Record<string, MediaPreviewEntry>;
  modelsState: ModelsState | null;
  isDirty: boolean;
  busySave: boolean;
  busyRun: boolean;
  busyUpload: boolean;
  onSelectWorkflow: (id: string) => void;
  onChangeName: (name: string) => void;
  onChangeGraph: (nodes: WorkflowNode[], edges: WorkflowEdge[]) => void;
  onNewWorkflow: () => void;
  onOpenPresetsModal: () => void;
  onClonePreset: () => void;
  onSaveWorkflow: () => void;
  onDeleteWorkflow: () => void;
  onImportJson: (jsonText: string) => void;
  onExportJson: () => void;
  onRunFull: (force: boolean) => void;
  onRunFromNode: (nodeId: string, granularity: "node" | "from_node") => void;
  onCancelRun: () => void;
  onResumeRun: () => void;
  onResumePicker: (nodeId: string, selectedIndices: number[], selectedPaths: string[]) => void;
  onUploadMediaToNode: (nodeId: string, file: File) => void;
  onBrowseVideoFile: (nodeId: string) => void;
  onOpenGalleryPicker: (nodeId: string) => void;
  onOpenLightbox: (filePath: string, jobId?: string) => void;
  onSaveMediaCopy: (filePath: string) => void;
  onEnsurePreview: (filePath: string, isVideo?: boolean) => void;
  remoteWorkerConfigured?: boolean;
  remoteLedger?: RemoteLedgerState | null;
  remoteHealth?: RemoteHealthSnapshot | null;
  busyRemoteShutdown?: boolean;
  onShutdownRemoteWorker?: () => void;
}

const WorkflowWorkspaceInner: React.FC<WorkflowWorkspaceProps> = ({
  theme,
  workflows,
  presets,
  activeWorkflow,
  workflowRevision,
  activeRun,
  previewCache,
  modelsState,
  isDirty,
  busySave,
  busyRun,
  busyUpload,
  onSelectWorkflow,
  onChangeName,
  onChangeGraph,
  onNewWorkflow,
  onOpenPresetsModal,
  onClonePreset,
  onSaveWorkflow,
  onDeleteWorkflow,
  onImportJson,
  onExportJson,
  onRunFull,
  onRunFromNode,
  onCancelRun,
  onResumeRun,
  onResumePicker,
  onUploadMediaToNode,
  onBrowseVideoFile,
  onOpenGalleryPicker,
  onOpenLightbox,
  onSaveMediaCopy,
  onEnsurePreview,
  remoteWorkerConfigured,
  remoteLedger,
  remoteHealth,
  busyRemoteShutdown,
  onShutdownRemoteWorker,
}) => {
  const { t, lang } = useI18n();
  const reactFlow = useReactFlow<RfWorkflowNode, RfWorkflowEdge>();
  const [showMinimap, setShowMinimap] = React.useState(true);
  const [undoStack, setUndoStack] = React.useState<WorkflowGraphSnapshot[]>([]);
  const [redoStack, setRedoStack] = React.useState<WorkflowGraphSnapshot[]>([]);

  const scopedActiveRun = React.useMemo(() => {
    if (!activeRun) return null;
    if (
      activeRun.workflowId &&
      activeWorkflow.id &&
      activeRun.workflowId !== activeWorkflow.id
    ) {
      return null;
    }
    return activeRun;
  }, [activeRun, activeWorkflow.id]);

  const runningNodeIds = React.useMemo(() => {
    const set = new Set<string>();
    if (scopedActiveRun?.nodeStates) {
      for (const [nid, ns] of Object.entries(scopedActiveRun.nodeStates)) {
        if (
          ns?.status === "running" ||
          ns?.status === "waiting_input" ||
          ns?.status === "waiting_worker"
        ) {
          set.add(nid);
        }
      }
    }
    return set;
  }, [scopedActiveRun]);

  const [rfNodes, setRfNodes] = React.useState<RfWorkflowNode[]>(() =>
    toReactFlowNodes(activeWorkflow.nodes)
  );
  const [rfEdges, setRfEdges] = React.useState<RfWorkflowEdge[]>(() =>
    toReactFlowEdges(activeWorkflow.edges, activeWorkflow.nodes, runningNodeIds)
  );

  const rfNodesRef = React.useRef(rfNodes);
  rfNodesRef.current = rfNodes;
  const rfEdgesRef = React.useRef(rfEdges);
  rfEdgesRef.current = rfEdges;
  const activeWorkflowRef = React.useRef(activeWorkflow);
  activeWorkflowRef.current = activeWorkflow;
  const dragSnapshotRef = React.useRef<WorkflowGraphSnapshot | null>(null);

  // Sync external workflow load/reset cleanly
  React.useEffect(() => {
    setRfNodes(toReactFlowNodes(activeWorkflow.nodes));
    setRfEdges(toReactFlowEdges(activeWorkflow.edges, activeWorkflow.nodes, runningNodeIds));
    setUndoStack([]);
    setRedoStack([]);
    const timer = setTimeout(() => {
      try {
        reactFlow.fitView({ padding: 0.16, duration: 180 });
      } catch {
        // ignore if canvas not yet measured
      }
    }, 30);
    return () => clearTimeout(timer);
    // Intentionally triggered only on explicit workflow load/switch revision
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflowRevision]);

  // Keep edge running animation state updated without resetting node positions/selections
  React.useEffect(() => {
    setRfEdges((prev) =>
      prev.map((edge) => {
        const isRunning = runningNodeIds.has(edge.source) || runningNodeIds.has(edge.target);
        if (Boolean(edge.animated) === isRunning && Boolean(edge.data?.isRunning) === isRunning) {
          return edge;
        }
        return {
          ...edge,
          animated: isRunning,
          data: {
            portType: edge.data?.portType || "text",
            isRunning,
          },
        };
      })
    );
  }, [runningNodeIds]);

  const pushUndoSnapshot = React.useCallback((snap: WorkflowGraphSnapshot) => {
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_HISTORY - 1)), structuredClone(snap)]);
    setRedoStack([]);
  }, []);

  const commitGraph = React.useCallback(
    (nextNodes: WorkflowNode[], nextEdges: WorkflowEdge[], recordSnap?: WorkflowGraphSnapshot) => {
      if (recordSnap) {
        pushUndoSnapshot(recordSnap);
      }
      setRfNodes((prevRf) => {
        const selectedIds = new Set(prevRf.filter((n) => n.selected).map((n) => n.id));
        return toReactFlowNodes(nextNodes).map((n) =>
          selectedIds.has(n.id) ? { ...n, selected: true } : n
        );
      });
      setRfEdges(toReactFlowEdges(nextEdges, nextNodes, runningNodeIds));
      onChangeGraph(nextNodes, nextEdges);
    },
    [onChangeGraph, pushUndoSnapshot, runningNodeIds]
  );

  const handleUndo = React.useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const target = prev[prev.length - 1];
      const currentSnap: WorkflowGraphSnapshot = {
        nodes: fromReactFlowNodes(rfNodesRef.current),
        edges: fromReactFlowEdges(rfEdgesRef.current),
      };
      setRedoStack((r) => [...r, currentSnap]);
      setRfNodes(toReactFlowNodes(target.nodes));
      setRfEdges(toReactFlowEdges(target.edges, target.nodes, runningNodeIds));
      onChangeGraph(target.nodes, target.edges);
      return prev.slice(0, -1);
    });
  }, [onChangeGraph, runningNodeIds]);

  const handleRedo = React.useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const target = prev[prev.length - 1];
      const currentSnap: WorkflowGraphSnapshot = {
        nodes: fromReactFlowNodes(rfNodesRef.current),
        edges: fromReactFlowEdges(rfEdgesRef.current),
      };
      setUndoStack((u) => [...u.slice(-(MAX_UNDO_HISTORY - 1)), currentSnap]);
      setRfNodes(toReactFlowNodes(target.nodes));
      setRfEdges(toReactFlowEdges(target.edges, target.nodes, runningNodeIds));
      onChangeGraph(target.nodes, target.edges);
      return prev.slice(0, -1);
    });
  }, [onChangeGraph, runningNodeIds]);

  const handleNodesChange = React.useCallback(
    (changes: NodeChangeset<RfWorkflowNode>) => {
      const nextRfNodes = changes.applyTo(rfNodesRef.current);
      setRfNodes(nextRfNodes);

      const changeList = changes.toArray();
      const hasRemove = changeList.some((c) => c.type === "remove");
      const hasDragEnd = changeList.some(
        (c) => c.type === "position" && c.dragging === false
      );

      if (hasRemove) {
        const snap: WorkflowGraphSnapshot = {
          nodes: fromReactFlowNodes(rfNodesRef.current),
          edges: fromReactFlowEdges(rfEdgesRef.current),
        };
        const remainingIds = new Set(nextRfNodes.map((n) => n.id));
        const nextNodes = fromReactFlowNodes(nextRfNodes);
        const nextEdges = fromReactFlowEdges(rfEdgesRef.current).filter(
          (e) => remainingIds.has(e.source) && remainingIds.has(e.target)
        );
        commitGraph(nextNodes, nextEdges, snap);
      } else if (hasDragEnd) {
        if (dragSnapshotRef.current) {
          pushUndoSnapshot(dragSnapshotRef.current);
          dragSnapshotRef.current = null;
        }
        onChangeGraph(
          fromReactFlowNodes(nextRfNodes),
          fromReactFlowEdges(rfEdgesRef.current)
        );
      }
    },
    [commitGraph, onChangeGraph, pushUndoSnapshot]
  );

  const handleEdgesChange = React.useCallback(
    (changes: EdgeChangeset<RfWorkflowEdge>) => {
      const nextRfEdges = changes.applyTo(rfEdgesRef.current);
      setRfEdges(nextRfEdges);
      if (changes.toArray().some((c) => c.type === "remove")) {
        const snap: WorkflowGraphSnapshot = {
          nodes: fromReactFlowNodes(rfNodesRef.current),
          edges: fromReactFlowEdges(rfEdgesRef.current),
        };
        pushUndoSnapshot(snap);
        onChangeGraph(
          fromReactFlowNodes(rfNodesRef.current),
          fromReactFlowEdges(nextRfEdges)
        );
      }
    },
    [onChangeGraph, pushUndoSnapshot]
  );

  const handleIsValidConnection = React.useCallback(
    (connection: Connection | RfWorkflowEdge) => {
      const nodes = fromReactFlowNodes(rfNodesRef.current);
      const edges = fromReactFlowEdges(rfEdgesRef.current);
      return isValidWorkflowConnection(connection, nodes, edges);
    },
    []
  );

  const handleConnect = React.useCallback(
    (connection: Connection) => {
      const nodes = fromReactFlowNodes(rfNodesRef.current);
      const edges = fromReactFlowEdges(rfEdgesRef.current);
      if (!isValidWorkflowConnection(connection, nodes, edges)) return;

      const dstNode = nodes.find((n) => n.id === connection.target);
      const dstSpec = dstNode ? getNodePortSpec(dstNode) : { inputs: [], outputs: [] };
      const dstPort = dstSpec.inputs.find((p) => p.id === connection.targetHandle);

      const snap: WorkflowGraphSnapshot = { nodes, edges };
      const filteredEdges = dstPort?.multiple
        ? edges
        : edges.filter(
            (e) =>
              !(
                e.target === connection.target &&
                e.targetHandle === connection.targetHandle
              )
          );

      const newEdge: WorkflowEdge = {
        id: `e_${connection.source}_${connection.sourceHandle}_${connection.target}_${connection.targetHandle}_${Date.now().toString(36)}`,
        source: connection.source!,
        sourceHandle: connection.sourceHandle!,
        target: connection.target!,
        targetHandle: connection.targetHandle!,
      };

      commitGraph(nodes, [...filteredEdges, newEdge], snap);
    },
    [commitGraph]
  );

  const handleAddNode = React.useCallback(
    (type: WorkflowNodeType) => {
      const nodes = fromReactFlowNodes(rfNodesRef.current);
      const edges = fromReactFlowEdges(rfEdgesRef.current);
      const snap: WorkflowGraphSnapshot = { nodes, edges };
      let pos = { x: 120 + nodes.length * 40, y: 120 + (nodes.length % 4) * 45 };
      try {
        const vp = reactFlow.getViewport();
        pos = {
          x: Math.round((-vp.x + 280 + (nodes.length % 3) * 35) / (vp.zoom || 1)),
          y: Math.round((-vp.y + 140 + (nodes.length % 3) * 35) / (vp.zoom || 1)),
        };
      } catch {
        // fallback position
      }
      const nextNode = createWorkflowNode(type, pos, nodes, lang);
      commitGraph([...nodes, nextNode], edges, snap);
    },
    [commitGraph, lang, reactFlow]
  );

  const handleUpdateNodeConfig = React.useCallback(
    (nodeId: string, updater: (prev: Record<string, unknown>) => Record<string, unknown>) => {
      const nodes = fromReactFlowNodes(rfNodesRef.current);
      const edges = fromReactFlowEdges(rfEdgesRef.current);
      const snap: WorkflowGraphSnapshot = { nodes, edges };
      let validHandleSet: Set<string> | null = null;
      const nextNodes = nodes.map((n) => {
        if (n.id !== nodeId) return n;
        const nextCfg = updater(
          (n.data?.config || {}) as unknown as Record<string, unknown>
        );
        const updatedNode: WorkflowNode = {
          ...n,
          data: {
            ...n.data,
            config: nextCfg as unknown as WorkflowNode["data"]["config"],
          },
        };
        if (n.type === "template") {
          validHandleSet = new Set(getNodePortSpec(updatedNode).inputs.map((p) => p.id));
        }
        return updatedNode;
      });
      const nextEdges = validHandleSet
        ? edges.filter((e) => e.target !== nodeId || validHandleSet!.has(e.targetHandle))
        : edges;

      commitGraph(nextNodes, nextEdges, snap);
    },
    [commitGraph]
  );

  const handleUpdateNodeLabel = React.useCallback(
    (nodeId: string, label: string) => {
      const nodes = fromReactFlowNodes(rfNodesRef.current);
      const edges = fromReactFlowEdges(rfEdgesRef.current);
      const snap: WorkflowGraphSnapshot = { nodes, edges };
      const nextNodes = nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, label } } : n
      );
      commitGraph(nextNodes, edges, snap);
    },
    [commitGraph]
  );

  const handleDeleteNode = React.useCallback(
    (nodeId: string) => {
      const nodes = fromReactFlowNodes(rfNodesRef.current);
      const edges = fromReactFlowEdges(rfEdgesRef.current);
      const snap: WorkflowGraphSnapshot = { nodes, edges };
      const nextNodes = nodes.filter((n) => n.id !== nodeId);
      const nextEdges = edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
      commitGraph(nextNodes, nextEdges, snap);
    },
    [commitGraph]
  );

  const handleDuplicateNode = React.useCallback(
    (nodeId: string) => {
      const nodes = fromReactFlowNodes(rfNodesRef.current);
      const edges = fromReactFlowEdges(rfEdgesRef.current);
      const target = nodes.find((n) => n.id === nodeId);
      if (!target) return;
      const snap: WorkflowGraphSnapshot = { nodes, edges };
      const copy = createWorkflowNode(
        target.type,
        { x: target.position.x + 48, y: target.position.y + 48 },
        nodes,
        lang,
        structuredClone(target.data.config) as unknown as Record<string, unknown>
      );
      if (target.data?.label) {
        copy.data.label = `${target.data.label}${t("wfCopySuffix")}`;
      }
      commitGraph([...nodes, copy], edges, snap);
    },
    [commitGraph, lang, t]
  );

  // Sync external node config updates (e.g., Gallery Picker selection or Send to Canvas)
  React.useEffect(() => {
    setRfNodes((prevRf) => {
      const prevMap = new Map(prevRf.map((n) => [n.id, n]));
      return toReactFlowNodes(activeWorkflow.nodes).map((n) => {
        const old = prevMap.get(n.id);
        return old
          ? {
              ...n,
              selected: old.selected,
              ...(old.measured ? { measured: old.measured } : {}),
            }
          : n;
      });
    });
    setRfEdges(toReactFlowEdges(activeWorkflow.edges, activeWorkflow.nodes, runningNodeIds));
  }, [activeWorkflow.nodes, activeWorkflow.edges, runningNodeIds]);

  const runtimeValue = React.useMemo<WorkflowRuntimeContextValue>(
    () => ({
      activeRun: scopedActiveRun,
      previewCache,
      modelsState,
      remoteHealth: remoteHealth || remoteLedger?.lastHealth || null,
      isPreset: Boolean(activeWorkflow.isPreset),
      busyRun,
      busyUpload,
      onUpdateNodeConfig: handleUpdateNodeConfig,
      onUpdateNodeLabel: handleUpdateNodeLabel,
      onDeleteNode: handleDeleteNode,
      onDuplicateNode: handleDuplicateNode,
      onRunFromNode,
      onResumePicker,
      onUploadMediaToNode,
      onBrowseVideoFile,
      onOpenGalleryPicker,
      onOpenLightbox,
      onSaveMediaCopy,
      onEnsurePreview,
    }),
    [
      scopedActiveRun,
      previewCache,
      modelsState,
      remoteHealth,
      remoteLedger?.lastHealth,
      activeWorkflow.isPreset,
      busyRun,
      busyUpload,
      handleUpdateNodeConfig,
      handleUpdateNodeLabel,
      handleDeleteNode,
      handleDuplicateNode,
      onRunFromNode,
      onResumePicker,
      onUploadMediaToNode,
      onBrowseVideoFile,
      onOpenGalleryPicker,
      onOpenLightbox,
      onSaveMediaCopy,
      onEnsurePreview,
    ]
  );

  return (
    <div className="wf-workspace" id="workflow-workspace">
      <WorkflowToolbar
        workflows={workflows}
        presets={presets}
        activeWorkflow={activeWorkflow}
        activeRun={scopedActiveRun}
        isDirty={isDirty}
        busySave={busySave}
        busyRun={busyRun}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        showMinimap={showMinimap}
        onSelectWorkflow={onSelectWorkflow}
        onChangeName={onChangeName}
        onNewWorkflow={onNewWorkflow}
        onOpenPresetsModal={onOpenPresetsModal}
        onClonePreset={onClonePreset}
        onSaveWorkflow={onSaveWorkflow}
        onDeleteWorkflow={onDeleteWorkflow}
        onAddNode={handleAddNode}
        onImportJson={onImportJson}
        onExportJson={onExportJson}
        onRunFull={onRunFull}
        onCancelRun={onCancelRun}
        onResumeRun={onResumeRun}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onFitView={() => {
          try {
            reactFlow.fitView({ padding: 0.16, duration: 220 });
          } catch {
            // ignore
          }
        }}
        onFocusNode={(nodeId) => {
          try {
            reactFlow.fitView({ nodes: [{ id: nodeId }], padding: 0.45, duration: 220 });
          } catch {
            // ignore
          }
        }}
        onToggleMinimap={() => setShowMinimap((v) => !v)}
        remoteWorkerConfigured={remoteWorkerConfigured}
        remoteLedger={remoteLedger}
        remoteHealth={remoteHealth}
        busyRemoteShutdown={busyRemoteShutdown}
        onShutdownRemoteWorker={onShutdownRemoteWorker}
      />

      <div className="wf-canvas-stage" id="wf-canvas-stage">
        <WorkflowRuntimeContext.Provider value={runtimeValue}>
          <ReactFlow<RfWorkflowNode, RfWorkflowEdge>
            className={theme === "dark" ? "dark" : "light"}
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            defaultEdgeOptions={{ type: "typed" }}
            onNodesChange={handleNodesChange}
            onEdgesChange={handleEdgesChange}
            onConnect={handleConnect}
            isValidConnection={handleIsValidConnection}
            onNodeDragStart={() => {
              dragSnapshotRef.current = {
                nodes: fromReactFlowNodes(rfNodesRef.current),
                edges: fromReactFlowEdges(rfEdgesRef.current),
              };
            }}
            deleteKeyCode={["Backspace", "Delete"]}
            fitView
            fitViewOptions={{ padding: 0.16 }}
            minZoom={0.2}
            maxZoom={2}
            proOptions={{ hideAttribution: true }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={18}
              size={1.25}
              color={theme === "dark" ? "rgba(255,255,255,0.14)" : "rgba(15,23,42,0.14)"}
            />
            <Controls showInteractive={false} />
            {showMinimap ? (
              <MiniMap
                pannable
                zoomable
                nodeStrokeWidth={2}
                nodeColor={() => (theme === "dark" ? "#3b3e48" : "#cbd5e1")}
              />
            ) : null}
          </ReactFlow>
        </WorkflowRuntimeContext.Provider>
      </div>
    </div>
  );
};

export const WorkflowWorkspace: React.FC<WorkflowWorkspaceProps> = (props) => {
  return (
    <ReactFlowProvider>
      <WorkflowWorkspaceInner {...props} />
    </ReactFlowProvider>
  );
};
