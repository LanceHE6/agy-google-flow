import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { FlowStore, FlowStoreError } from "../server/store.mjs";
import {
  FlowWorkflowStore,
  collectOutputPathsFromNodeOutputs,
} from "../server/workflow-store.mjs";
import { autoLayoutWorkflowNodes, placeUnpositionedNodes } from "../server/workflow-layout.mjs";
import {
  MAX_VIDEO_CONCAT_SLOTS,
  extractTemplateVariables,
  normalizeTemplateVariables,
  normalizeVideoConcatSlots,
  renderTemplate,
} from "../server/workflow-schemas.mjs";

function makeTempDir(prefix = "flow-wf-store-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const FORBIDDEN_STEP_STRINGS = [
  "第一步",
  "第二步",
  "第三步",
  "Step 1",
  "Step 2",
  "Step 3",
];

test("FlowStore createJob & normalizeJob round-trip workflowId, workflowRunId, nodeId without breaking legacy jobs", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const { job: wfJob } = store.createJob({
    mode: "image",
    prompt: "cyberpunk skyline",
    workflowId: "wf_123",
    workflowRunId: "wfrun_abc",
    nodeId: "img1",
  });
  assert.equal(wfJob.workflowId, "wf_123");
  assert.equal(wfJob.workflowRunId, "wfrun_abc");
  assert.equal(wfJob.nodeId, "img1");

  const { job: plainJob } = store.createJob({
    mode: "image",
    prompt: "normal job",
  });
  assert.equal(plainJob.workflowId, "");
  assert.equal(plainJob.workflowRunId, "");
  assert.equal(plainJob.nodeId, "");

  // Reload from disk to verify persistence & normalizeJob
  const store2 = new FlowStore(dir);
  const loadedWfJob = store2.getJob(wfJob.id);
  assert.equal(loadedWfJob.workflowId, "wf_123");
  assert.equal(loadedWfJob.workflowRunId, "wfrun_abc");
  assert.equal(loadedWfJob.nodeId, "img1");

  const loadedPlainJob = store2.getJob(plainJob.id);
  assert.equal(loadedPlainJob.workflowId, "");
  assert.equal(loadedPlainJob.workflowRunId, "");
  assert.equal(loadedPlainJob.nodeId, "");
});

test("FlowStore allowPathCheck integrates with FlowWorkflowStore.isRecordedWorkflowMedia and rejects symlinks & unrecorded files", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const wfStore = new FlowWorkflowStore(dir);

  const uploadImg = path.join(dir, "uploads", "ref.png");
  const framePng = path.join(dir, "workflow-frames", "frame1.png");
  const frameTxt = path.join(dir, "workflow-frames", "not-png.txt");
  const outputImg = path.join(dir, "outputs", "wf-out.png");
  const unrecordedOutput = path.join(dir, "outputs", "secret-unrecorded.png");
  const outsideFile = path.join(dir, "outside.png");
  const symlinkInUploads = path.join(dir, "uploads", "escape.png");
  const symlinkInFrames = path.join(dir, "workflow-frames", "escape.png");

  fs.writeFileSync(uploadImg, Buffer.from("upload-png-bytes"));
  fs.writeFileSync(framePng, Buffer.from("frame-png-bytes"));
  fs.writeFileSync(frameTxt, Buffer.from("plain-text"));
  fs.writeFileSync(outputImg, Buffer.from("wf-output-bytes"));
  fs.writeFileSync(unrecordedOutput, Buffer.from("unrecorded"));
  fs.writeFileSync(outsideFile, Buffer.from("outside-secret"));
  fs.symlinkSync(outsideFile, symlinkInUploads);
  fs.symlinkSync(outsideFile, symlinkInFrames);

  const run = wfStore.createRun({
    workflowId: "preset_t2i_pick_i2v",
    workflowName: "Test",
    nodeStates: {
      img1: {
        status: "completed",
        fingerprint: "fp1",
        outputs: { images: [outputImg], first: outputImg },
      },
    },
  });
  assert.ok(run.id.startsWith("wfrun_"));

  assert.equal(wfStore.isRecordedWorkflowMedia(uploadImg), true);
  assert.equal(wfStore.isRecordedWorkflowMedia(framePng), true);
  assert.equal(wfStore.isRecordedWorkflowMedia(outputImg), true);

  // Rejected paths
  assert.equal(wfStore.isRecordedWorkflowMedia(frameTxt), false);
  assert.equal(wfStore.isRecordedWorkflowMedia(unrecordedOutput), false);
  assert.equal(wfStore.isRecordedWorkflowMedia(outsideFile), false);
  assert.equal(wfStore.isRecordedWorkflowMedia(symlinkInUploads), false);
  assert.equal(wfStore.isRecordedWorkflowMedia(symlinkInFrames), false);
  assert.equal(wfStore.isRecordedWorkflowMedia(""), false);
  assert.equal(wfStore.isRecordedWorkflowMedia(path.join(dir, "uploads", "missing.png")), false);

  // Without allowPathCheck -> existing FlowStore behavior rejects workflow frames & uploads
  assert.throws(
    () => store.readRecordedMediaPreview({ path: framePng }),
    (err) => err instanceof FlowStoreError && err.code === "ACCESS_DENIED"
  );
  assert.throws(
    () => store.saveMediaCopy({ sourcePath: uploadImg }),
    (err) => err instanceof FlowStoreError && err.code === "ACCESS_DENIED"
  );

  // With allowPathCheck -> permitted for recorded workflow media, still denied for unrecorded/symlinks
  const allowPathCheck = (p) => wfStore.isRecordedWorkflowMedia(p);
  const framePreview = store.readRecordedMediaPreview({ path: framePng, allowPathCheck });
  assert.equal(framePreview.previewable, true);
  assert.ok(framePreview.dataUrl.startsWith("data:image/png;base64,"));

  const destCopy = path.join(dir, "copied", "copied-frame.png");
  const copyRes = store.saveMediaCopy({
    sourcePath: outputImg,
    targetPath: destCopy,
    allowPathCheck,
  });
  assert.equal(copyRes.ok, true);
  assert.equal(fs.readFileSync(destCopy, "utf8"), "wf-output-bytes");

  assert.throws(
    () => store.readRecordedMediaPreview({ path: symlinkInUploads, allowPathCheck }),
    (err) => err instanceof FlowStoreError && err.code === "ACCESS_DENIED"
  );
  assert.throws(
    () => store.saveMediaCopy({ sourcePath: unrecordedOutput, allowPathCheck }),
    (err) => err instanceof FlowStoreError && err.code === "ACCESS_DENIED"
  );
});

test("presets are immutable, valid DAGs without forbidden step labels, and can be duplicated", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const wfStore = new FlowWorkflowStore(dir);
  const { presets, workflows } = wfStore.listWorkflows();
  assert.deepEqual(workflows, []);
  assert.deepEqual(
    presets.map((p) => p.id),
    [
      "preset_minimax_h3_r2v",
      "preset_minimax_h3_keyframe_drama",
      "preset_t2i_pick_i2v",
      "preset_first_last_frames",
      "preset_character_multiscene",
      "preset_continuous_shot",
      "preset_mmd_motion_bgm",
    ]
  );

  // Verify preset_minimax_h3_keyframe_drama structure (homogeneous i2v FL2VA + tail-frame relay + loudnessNormalize)
  const dramaPreset = presets.find((p) => p.id === "preset_minimax_h3_keyframe_drama");
  assert.ok(dramaPreset, "preset_minimax_h3_keyframe_drama must exist");
  assert.equal(dramaPreset.nodes.length, 8);
  assert.equal(dramaPreset.edges.length, 8);
  assert.equal(dramaPreset.description.includes("·"), false);
  const dramaH3Nodes = dramaPreset.nodes.filter((n) => n.type === "minimax_h3_video");
  assert.equal(dramaH3Nodes.length, 2);
  for (const h3n of dramaH3Nodes) {
    assert.equal(h3n.data.config.mode, "i2v");
    assert.equal(h3n.data.config.durationSec, 5);
    assert.equal(h3n.data.config.seed, null);
  }
  const dramaFe = dramaPreset.nodes.find((n) => n.id === "fe_1");
  assert.equal(dramaFe?.type, "frame_extract");
  assert.equal(dramaFe?.data?.config?.mode, "last");
  const dramaConcat = dramaPreset.nodes.find((n) => n.id === "concat_1");
  assert.equal(dramaConcat?.data?.config?.loudnessNormalize, true);
  assert.equal(dramaConcat?.data?.config?.transition, "none");
  const dramaClone = wfStore.saveWorkflow({
    duplicateFromId: "preset_minimax_h3_keyframe_drama",
    name: "我的关键帧短剧",
  });
  assert.equal(dramaClone.isPreset, false);
  assert.equal(dramaClone.nodes.length, 8);
  assert.equal(dramaClone.edges.length, 8);
  wfStore.deleteWorkflow(dramaClone.id);

  for (const preset of presets) {
    assert.equal(preset.isPreset, true);
    const serialized = JSON.stringify(preset);
    for (const forbidden of FORBIDDEN_STEP_STRINGS) {
      assert.equal(
        serialized.includes(forbidden),
        false,
        `Preset ${preset.id} must not contain forbidden string "${forbidden}"`
      );
    }
  }

  // Cannot overwrite or delete presets
  const p0 = presets[0];
  assert.throws(
    () =>
      wfStore.saveWorkflow({
        id: p0.id,
        name: "Hacked",
        nodes: p0.nodes,
        edges: p0.edges,
      }),
    (err) => err instanceof FlowStoreError && err.code === "ACCESS_DENIED"
  );
  assert.throws(
    () => wfStore.deleteWorkflow(p0.id),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Duplicate preset into editable user workflow
  const dup = wfStore.saveWorkflow({
    duplicateFromId: p0.id,
    name: "我的分支工作流",
  });
  assert.ok(dup.id.startsWith("wf_"));
  assert.equal(dup.isPreset, false);
  assert.equal(dup.name, "我的分支工作流");
  assert.equal(dup.nodes.length, p0.nodes.length);

  // Update and delete user workflow
  const updated = wfStore.saveWorkflow({
    id: dup.id,
    name: "已编辑工作流",
    description: "desc",
    nodes: dup.nodes,
    edges: dup.edges,
  });
  assert.equal(updated.id, dup.id);
  assert.equal(updated.name, "已编辑工作流");

  const del = wfStore.deleteWorkflow(dup.id);
  assert.equal(del.deleted, true);
  assert.equal(wfStore.getWorkflow(dup.id), null);
});

test("template variable normalization supports Unicode, whitespace, deduplication, and single-pass substitution", () => {
  const vars = extractTemplateVariables("{{ 角色 }}, {{scene}}, {{ 角色 }}, {{lighting_style}}");
  assert.deepEqual(vars, ["角色", "scene", "lighting_style"]);

  const normalized = normalizeTemplateVariables("{{scene}} in {{城市}}", ["character", "scene"]);
  assert.deepEqual(normalized, ["character", "scene", "城市"]);

  // Single-pass substitution: value containing {{scene}} must NOT be recursively expanded
  const rendered = renderTemplate("Hero: {{a}}, Place: {{b}}", {
    a: "Alice {{b}}",
    b: "Wonderland",
  });
  assert.equal(rendered, "Hero: Alice {{b}}, Place: Wonderland");
});

test("startup recovery reconciles running/queued runs to failed while preserving waiting_input and completed node caches", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const initialRuns = {
    runs: [
      {
        id: "wfrun_running",
        workflowId: "preset_t2i_pick_i2v",
        workflowName: "Running",
        status: "running",
        nodeStates: {
          p1: { status: "completed", cached: false, fingerprint: "fp_p1", outputs: { out: "hello" } },
          img1: { status: "running", cached: false, fingerprint: "fp_img1", outputs: {} },
        },
        createdAt: "2026-12-15T00:00:00.000Z",
        updatedAt: "2026-12-15T00:00:00.000Z",
      },
      {
        id: "wfrun_queued",
        workflowId: "preset_t2i_pick_i2v",
        workflowName: "Queued",
        status: "queued",
        nodeStates: {},
        createdAt: "2026-12-15T00:00:01.000Z",
        updatedAt: "2026-12-15T00:00:01.000Z",
      },
      {
        id: "wfrun_waiting",
        workflowId: "preset_t2i_pick_i2v",
        workflowName: "Waiting",
        status: "waiting_input",
        waitingNodeId: "pick1",
        nodeStates: {
          pick1: {
            status: "waiting_input",
            cached: false,
            fingerprint: "fp_pick1",
            outputs: { candidates: ["/tmp/a.png", "/tmp/b.png"], selected: null, selectedList: [] },
          },
        },
        createdAt: "2026-12-15T00:00:02.000Z",
        updatedAt: "2026-12-15T00:00:02.000Z",
      },
    ],
  };

  fs.writeFileSync(path.join(dir, "workflow-runs.json"), JSON.stringify(initialRuns, null, 2), "utf8");

  const wfStore = new FlowWorkflowStore(dir);
  const rRunning = wfStore.getRun("wfrun_running");
  const rQueued = wfStore.getRun("wfrun_queued");
  const rWaiting = wfStore.getRun("wfrun_waiting");

  assert.equal(rRunning.status, "failed");
  assert.equal(rRunning.error, "进程重启导致工作流中断");
  assert.equal(rRunning.nodeStates.p1.status, "completed");
  assert.equal(rRunning.nodeStates.p1.outputs.out, "hello");
  assert.equal(rRunning.nodeStates.img1.status, "failed");

  assert.equal(rQueued.status, "failed");
  assert.equal(rQueued.error, "进程重启导致工作流中断");

  assert.equal(rWaiting.status, "waiting_input");
  assert.equal(rWaiting.waitingNodeId, "pick1");
});

test("export sanitizes paths cross-platform and strips transient fields; import validates Zod + DAG", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const wfStore = new FlowWorkflowStore(dir);
  const saved = wfStore.saveWorkflow({
    name: "Export Test",
    description: "desc",
    nodes: [
      {
        id: "m1",
        type: "media",
        position: { x: 10, y: 20 },
        data: {
          label: "Ref",
          nodeState: { status: "completed" },
          previewDataUrl: "data:image/png;base64,abc",
          jobId: "secret-job-id",
          config: {
            mediaPaths: [
              "C:\\Users\\alice\\Pictures\\char_a.png",
              "/home/alice/shots/char_b.webp",
            ],
            mode: "list",
          },
        },
      },
      {
        id: "t1",
        type: "template",
        position: { x: 100, y: 20 },
        data: {
          label: "Tpl",
          config: {
            template: "{{角色}} in {{scene}}",
            variables: [],
          },
        },
      },
      {
        id: "o1",
        type: "output",
        position: { x: 300, y: 20 },
        data: { label: "Out", config: { label: "Out" } },
      },
    ],
    edges: [
      { id: "e1", source: "m1", sourceHandle: "images", target: "o1", targetHandle: "media" },
    ],
  });

  const exported = wfStore.exportWorkflow(saved.id);
  assert.equal(exported.format, "google-flow-workflow");
  assert.equal(exported.version, 1);
  assert.equal(exported.workflow.id, undefined);
  assert.equal(exported.workflow.isPreset, undefined);

  const m1 = exported.workflow.nodes.find((n) => n.id === "m1");
  assert.deepEqual(m1.data.config.mediaPaths, []);
  assert.deepEqual(m1.data.config.placeholderFilenames, ["char_a.png", "char_b.webp"]);
  assert.equal(m1.data.nodeState, undefined);
  assert.equal(m1.data.previewDataUrl, undefined);
  assert.equal(m1.data.jobId, undefined);

  // Import back
  const imported = wfStore.importWorkflow(JSON.stringify(exported));
  assert.notEqual(imported.id, saved.id);
  assert.ok(imported.id.startsWith("wf_"));
  assert.equal(imported.isPreset, false);
  assert.deepEqual(
    imported.nodes.find((n) => n.id === "t1").data.config.variables,
    ["角色", "scene"]
  );

  // Reject cyclic import
  const cyclicExport = structuredClone(exported);
  cyclicExport.workflow.nodes = [
    { id: "a", type: "template", position: { x: 0, y: 0 }, data: { config: { template: "{{x}}", variables: ["x"] } } },
    { id: "b", type: "template", position: { x: 100, y: 0 }, data: { config: { template: "{{y}}", variables: ["y"] } } },
  ];
  cyclicExport.workflow.edges = [
    { id: "e1", source: "a", sourceHandle: "out", target: "b", targetHandle: "var:y" },
    { id: "e2", source: "b", sourceHandle: "out", target: "a", targetHandle: "var:x" },
  ];
  assert.throws(
    () => wfStore.importWorkflow(cyclicExport),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Reject invalid JSON
  assert.throws(
    () => wfStore.importWorkflow("{bad json"),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
});

test("workflow runs history is capped at 50 while preserving waiting_input runs", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const wfStore = new FlowWorkflowStore(dir);
  const waitingRun = wfStore.createRun({
    workflowId: "preset_t2i_pick_i2v",
    status: "waiting_input",
    waitingNodeId: "pick1",
  });

  for (let i = 0; i < 55; i += 1) {
    wfStore.createRun({
      workflowId: "preset_t2i_pick_i2v",
      status: "completed",
    });
  }

  const runs = wfStore.listRuns();
  assert.equal(runs.length, 50);
  assert.ok(runs.some((r) => r.id === waitingRun.id));
});

test("saveWorkflow auto-layouts nodes when positions are omitted or autoLayout=true", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const wfStore = new FlowWorkflowStore(dir);
  const saved = wfStore.saveWorkflow({
    name: "Omitted Positions Flow",
    nodes: [
      { id: "p1", type: "prompt", data: { config: { text: "hero" } } },
      { id: "p2", type: "prompt", data: { config: { text: "city" } } },
      { id: "tpl", type: "template", data: { config: { template: "{{a}} in {{b}}" } } },
      { id: "img", type: "image_gen", data: { config: { prompt: "" } } },
      { id: "out", type: "output", data: { config: { label: "Done" } } },
    ],
    edges: [
      { id: "e1", source: "p1", sourceHandle: "out", target: "tpl", targetHandle: "var:a" },
      { id: "e2", source: "p2", sourceHandle: "out", target: "tpl", targetHandle: "var:b" },
      { id: "e3", source: "tpl", sourceHandle: "out", target: "img", targetHandle: "prompt" },
      { id: "e4", source: "img", sourceHandle: "images", target: "out", targetHandle: "media" },
    ],
  });

  const byId = Object.fromEntries(saved.nodes.map((n) => [n.id, n.position]));
  assert.ok(byId.p1.x < byId.tpl.x, "parent p1 must be left of child tpl");
  assert.ok(byId.tpl.x < byId.img.x, "tpl must be left of img");
  assert.ok(byId.img.x < byId.out.x, "img must be left of out");
  assert.equal(byId.p1.x, byId.p2.x, "sibling roots should share layer x");
  assert.ok(Math.abs(byId.p1.y - byId.p2.y) >= 180, "sibling nodes must not overlap vertically");

  // Explicit autoLayout=true also overrides overlapping manual coordinates
  const laidOut = autoLayoutWorkflowNodes(
    saved.nodes.map((n) => ({ ...n, position: { x: 0, y: 0 } })),
    saved.edges
  );
  const laidById = Object.fromEntries(laidOut.map((n) => [n.id, n.position]));
  assert.ok(laidById.p1.x < laidById.tpl.x && laidById.tpl.x < laidById.img.x);
});

test("patchWorkflow applies atomic incremental edits, auto-places new nodes, supports autoDuplicate on presets, and rolls back on errors", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const wfStore = new FlowWorkflowStore(dir);

  // Preset rejected without autoDuplicate
  assert.throws(
    () =>
      wfStore.patchWorkflow({
        id: "preset_t2i_pick_i2v",
        updateNodes: [{ id: "p1", configPatch: { text: "new prompt" } }],
      }),
    (err) => err instanceof FlowStoreError && err.code === "ACCESS_DENIED"
  );

  // Preset auto-duplicated when autoDuplicate=true
  const { workflow: clonedWf, summary: cloneSummary } = wfStore.patchWorkflow({
    id: "preset_t2i_pick_i2v",
    autoDuplicate: true,
    name: "Patched Preset Copy",
    updateNodes: [
      { id: "p1", label: "主图提示词", configPatch: { text: "cyberpunk samurai in rain" } },
    ],
  });
  assert.equal(cloneSummary.autoDuplicatedFrom, "preset_t2i_pick_i2v");
  assert.deepEqual(cloneSummary.updatedNodeIds, ["p1"]);
  assert.equal(clonedWf.isPreset, false);
  assert.equal(clonedWf.name, "Patched Preset Copy");
  assert.equal(
    clonedWf.nodes.find((n) => n.id === "p1").data.config.text,
    "cyberpunk samurai in rain"
  );
  assert.equal(clonedWf.nodes.find((n) => n.id === "p1").data.label, "主图提示词");

  const origImgPos = structuredClone(clonedWf.nodes.find((n) => n.id === "img1").position);

  // Add new prompt + replace existing edge without moving existing nodes
  const { workflow: patched2, summary: sum2 } = wfStore.patchWorkflow({
    id: clonedWf.id,
    addNodes: [{ type: "prompt", label: "动态新增提示词", config: { text: "neon street" } }],
    addEdges: [
      {
        source: "prompt_1",
        sourceHandle: "out",
        target: "img1",
        targetHandle: "prompt",
        replaceExisting: true,
      },
    ],
  });
  assert.deepEqual(sum2.addedNodeIds, ["prompt_1"]);
  assert.equal(sum2.addedEdgeIds.length, 1);
  assert.ok(sum2.removedEdgeIds.length >= 1, "replaceExisting should remove previous edge on img1.prompt");
  assert.deepEqual(
    patched2.nodes.find((n) => n.id === "img1").position,
    origImgPos,
    "existing nodes keep their positions when autoLayout is not enabled"
  );
  const newNodePos = patched2.nodes.find((n) => n.id === "prompt_1").position;
  assert.ok(newNodePos.x < origImgPos.x, "newly added parent prompt should be auto-placed left of target");

  // Cascade remove node removes incident edges
  const { workflow: patched3, summary: sum3 } = wfStore.patchWorkflow({
    id: clonedWf.id,
    removeNodeIds: ["prompt_1"],
    autoLayout: true,
  });
  assert.deepEqual(sum3.removedNodeIds, ["prompt_1"]);
  assert.equal(sum3.autoLayoutApplied, true);
  assert.equal(patched3.nodes.some((n) => n.id === "prompt_1"), false);
  assert.equal(patched3.edges.some((e) => e.source === "prompt_1" || e.target === "prompt_1"), false);

  // Atomic rollback: invalid port / unknown node leaves persisted workflow untouched
  const beforeErr = wfStore.getWorkflow(clonedWf.id);
  assert.throws(
    () =>
      wfStore.patchWorkflow({
        id: clonedWf.id,
        updateNodes: [{ id: "p1", configPatch: { text: "should rollback" } }],
        addEdges: [
          {
            source: "p1",
            sourceHandle: "out",
            target: "img1",
            targetHandle: "refs", // text -> images incompatible!
          },
        ],
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
  const afterErr = wfStore.getWorkflow(clonedWf.id);
  assert.deepEqual(afterErr, beforeErr, "failed patch must not mutate persisted workflow");

  // No-op patch does not mutate updatedAt or bump workflowsRevision
  const revBeforeNoop = wfStore.getRevisions().workflowsRevision;
  const { workflow: noopWf, summary: noopSum } = wfStore.patchWorkflow({ id: clonedWf.id });
  assert.equal(noopSum.noOp, true);
  assert.equal(wfStore.getRevisions().workflowsRevision, revBeforeNoop);
  assert.equal(noopWf.updatedAt, beforeErr.updatedAt);

  // Duplicate updateNodes ID is rejected instead of silently overwriting
  assert.throws(
    () =>
      wfStore.patchWorkflow({
        id: clonedWf.id,
        updateNodes: [
          { id: "p1", label: "A" },
          { id: "p1", configPatch: { text: "B" } },
        ],
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
});

test("patchWorkflow handles multi-input replaceExisting batch, duplicate 4-tuple edge rejection, template variable refresh, and import sanitization", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const wfStore = new FlowWorkflowStore(dir);
  const base = wfStore.saveWorkflow({
    name: "Multi-Ref & Template Flow",
    nodes: [
      { id: "m_old", type: "media", position: { x: 60, y: 80 }, data: { config: { mediaPaths: [], mode: "single" } } },
      { id: "m_new1", type: "media", position: { x: 60, y: 380 }, data: { config: { mediaPaths: [], mode: "single" } } },
      { id: "m_new2", type: "media", position: { x: 60, y: 680 }, data: { config: { mediaPaths: [], mode: "single" } } },
      { id: "p_sub", type: "prompt", position: { x: 60, y: 980 }, data: { config: { text: "cat" } } },
      { id: "tpl1", type: "template", position: { x: 420, y: 980 }, data: { config: { template: "{{oldvar}}", variables: ["oldvar"] } } },
      { id: "img1", type: "image_gen", position: { x: 780, y: 380 }, data: { config: { prompt: "" } } },
    ],
    edges: [
      { id: "e_old_ref", source: "m_old", sourceHandle: "image", target: "img1", targetHandle: "refs" },
      { id: "e_tpl_old", source: "p_sub", sourceHandle: "out", target: "tpl1", targetHandle: "var:oldvar" },
      { id: "e_tpl_img", source: "tpl1", sourceHandle: "out", target: "img1", targetHandle: "prompt" },
    ],
  });

  // Same-batch replaceExisting=true on multi-input port keeps BOTH new edges and removes ONLY pre-existing e_old_ref
  const { workflow: multiRes, summary: multiSum } = wfStore.patchWorkflow({
    id: base.id,
    addEdges: [
      { source: "m_new1", sourceHandle: "image", target: "img1", targetHandle: "refs", replaceExisting: true },
      { source: "m_new2", sourceHandle: "image", target: "img1", targetHandle: "refs", replaceExisting: true },
    ],
  });
  const refEdges = multiRes.edges.filter((e) => e.target === "img1" && e.targetHandle === "refs");
  assert.equal(refEdges.length, 2, "both same-batch replaceExisting edges must survive");
  assert.deepEqual(multiSum.removedEdgeIds, ["e_old_ref"]);
  assert.equal(multiSum.addedEdgeIds.length, 2);
  for (const addedId of multiSum.addedEdgeIds) {
    assert.equal(multiSum.removedEdgeIds.includes(addedId), false);
  }

  // Exact duplicate 4-tuple edge on multi-input port is rejected
  assert.throws(
    () =>
      wfStore.patchWorkflow({
        id: base.id,
        addEdges: [{ source: "m_new1", sourceHandle: "image", target: "img1", targetHandle: "refs" }],
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Rewriting template via configPatch without explicit variables refreshes variables and cleans stale var:oldvar edge
  const { workflow: tplRes, summary: tplSum } = wfStore.patchWorkflow({
    id: base.id,
    updateNodes: [{ id: "tpl1", configPatch: { template: "{{hero}} in {{city}}" } }],
  });
  const tplNode = tplRes.nodes.find((n) => n.id === "tpl1");
  assert.deepEqual(tplNode.data.config.variables, ["hero", "city"]);
  assert.ok(tplSum.removedEdgeIds.includes("e_tpl_old"));
  assert.equal(tplRes.edges.some((e) => e.id === "e_tpl_old"), false);

  // importWorkflow sanitizes untrusted local paths and enforces size limit
  const dirtyExport = {
    format: "google-flow-workflow",
    version: 1,
    exportedAt: new Date().toISOString(),
    workflow: {
      name: "Untrusted Shared JSON",
      description: "",
      nodes: [
        {
          id: "m1",
          type: "media",
          position: { x: 0, y: 0 },
          data: { config: { mediaPaths: ["/etc/passwd.png"], mode: "single" } },
        },
        {
          id: "v1",
          type: "video_input",
          position: { x: 0, y: 300 },
          data: { config: { videoPath: "C:\\Users\\victim\\secret.mp4" } },
        },
      ],
      edges: [],
    },
  };
  const sanitizedImported = wfStore.importWorkflow(JSON.stringify(dirtyExport));
  assert.deepEqual(sanitizedImported.nodes.find((n) => n.id === "m1").data.config.mediaPaths, []);
  assert.deepEqual(sanitizedImported.nodes.find((n) => n.id === "m1").data.config.placeholderFilenames, ["passwd.png"]);
  assert.equal(sanitizedImported.nodes.find((n) => n.id === "v1").data.config.videoPath, "");
  assert.equal(sanitizedImported.nodes.find((n) => n.id === "v1").data.config.placeholderFilename, "secret.mp4");

  assert.throws(
    () => wfStore.importWorkflow(" ".repeat(520 * 1024)),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
});

test("workflow-layout handles multi-hop upstream placement, AABB collision avoidance, and WCC separation", () => {
  // Multi-hop unpositioned upstream chain: new_p -> new_tpl -> existing_img
  const placed = placeUnpositionedNodes(
    [
      { id: "existing_img", type: "image_gen", position: { x: 900, y: 120 }, data: { config: {} } },
      { id: "new_p", type: "prompt", position: { x: 0, y: 0 }, data: { config: {} } },
      { id: "new_tpl", type: "template", position: { x: 0, y: 0 }, data: { config: {} } },
    ],
    [
      { id: "e1", source: "new_p", sourceHandle: "out", target: "new_tpl", targetHandle: "var:a" },
      { id: "e2", source: "new_tpl", sourceHandle: "out", target: "existing_img", targetHandle: "prompt" },
    ],
    new Set(["new_p", "new_tpl"])
  );
  const pMap = Object.fromEntries(placed.map((n) => [n.id, n.position]));
  assert.ok(
    pMap.new_p.x < pMap.new_tpl.x && pMap.new_tpl.x < pMap.existing_img.x,
    `Expected left-to-right upstream chain, got ${JSON.stringify(pMap)}`
  );

  // Two independent pipelines (WCC) are stacked vertically without vertical interleaving
  const wcc = autoLayoutWorkflowNodes(
    [
      { id: "a1", type: "prompt", position: { x: 0, y: 0 }, data: { config: {} } },
      { id: "a2", type: "image_gen", position: { x: 0, y: 0 }, data: { config: {} } },
      { id: "b1", type: "prompt", position: { x: 0, y: 10 }, data: { config: {} } },
      { id: "b2", type: "output", position: { x: 0, y: 10 }, data: { config: {} } },
    ],
    [
      { id: "ea", source: "a1", sourceHandle: "out", target: "a2", targetHandle: "prompt" },
      { id: "eb", source: "b1", sourceHandle: "out", target: "b2", targetHandle: "media" },
    ]
  );
  const wMap = Object.fromEntries(wcc.map((n) => [n.id, n.position]));
  const compAMaxY = Math.max(wMap.a1.y, wMap.a2.y);
  const compBMinY = Math.min(wMap.b1.y, wMap.b2.y);
  assert.ok(compBMinY > compAMaxY, `Expected WCC pipelines stacked separately, got ${JSON.stringify(wMap)}`);

  // Tiny rowGap (< padY = 24) must still escape AABB collision without overlapping
  const tightPlaced = placeUnpositionedNodes(
    [
      { id: "p_anchor", type: "prompt", position: { x: 100, y: 100 }, data: { config: {} } },
      { id: "p_block", type: "prompt", position: { x: 460, y: 100 }, data: { config: {} } },
      { id: "p_new", type: "prompt", position: { x: 0, y: 0 }, data: { config: {} } },
    ],
    [{ id: "e_ab", source: "p_anchor", sourceHandle: "out", target: "p_new", targetHandle: "in" }],
    new Set(["p_new"]),
    { rowGap: 0 }
  );
  const blockPos = tightPlaced.find((n) => n.id === "p_block").position;
  const newPos = tightPlaced.find((n) => n.id === "p_new").position;
  assert.ok(
    newPos.y >= blockPos.y + 180 + 24,
    `Expected p_new to clear p_block even with rowGap=0, got block=${JSON.stringify(blockPos)}, new=${JSON.stringify(newPos)}`
  );

  // Reverse-pull auxiliary source branch: aux root connected directly to layer-2 img pulls right to layer 1
  const pulled = autoLayoutWorkflowNodes(
    [
      { id: "p0", type: "prompt", position: { x: 0, y: 0 }, data: { config: {} } },
      { id: "t1", type: "template", position: { x: 0, y: 0 }, data: { config: {} } },
      { id: "aux", type: "media", position: { x: 0, y: 0 }, data: { config: {} } },
      { id: "img2", type: "image_gen", position: { x: 0, y: 0 }, data: { config: {} } },
    ],
    [
      { id: "e1", source: "p0", sourceHandle: "out", target: "t1", targetHandle: "var:a" },
      { id: "e2", source: "t1", sourceHandle: "out", target: "img2", targetHandle: "prompt" },
      { id: "e3", source: "aux", sourceHandle: "image", target: "img2", targetHandle: "refs" },
    ]
  );
  const pullMap = Object.fromEntries(pulled.map((n) => [n.id, n.position]));
  assert.equal(pullMap.aux.x, pullMap.t1.x, "auxiliary source should pull right next to its consumer");
  assert.ok(pullMap.p0.x < pullMap.aux.x && pullMap.aux.x < pullMap.img2.x);

  // Cyclic graph fallback terminates cleanly with finite coordinates
  const cyclicLaid = autoLayoutWorkflowNodes(
    [
      { id: "c1", type: "prompt", position: { x: 0, y: 0 }, data: { config: {} } },
      { id: "c2", type: "prompt", position: { x: 0, y: 0 }, data: { config: {} } },
    ],
    [
      { id: "ec1", source: "c1", sourceHandle: "out", target: "c2", targetHandle: "in" },
      { id: "ec2", source: "c2", sourceHandle: "out", target: "c1", targetHandle: "in" },
    ]
  );
  assert.equal(cyclicLaid.length, 2);
  for (const n of cyclicLaid) {
    assert.ok(Number.isFinite(n.position.x) && Number.isFinite(n.position.y));
  }
});

test("patchWorkflow cleans stale video_concat slots and importWorkflow enforces node/edge caps and audio path sanitization", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const wfStore = new FlowWorkflowStore(dir);
  const vcWf = wfStore.saveWorkflow({
    name: "Concat Slots Shrink",
    nodes: [
      { id: "v1", type: "video_input", position: { x: 60, y: 80 }, data: { config: { videoPath: "" } } },
      { id: "v2", type: "video_input", position: { x: 60, y: 360 }, data: { config: { videoPath: "" } } },
      { id: "v3", type: "video_input", position: { x: 60, y: 640 }, data: { config: { videoPath: "" } } },
      { id: "cat", type: "video_concat", position: { x: 480, y: 360 }, data: { config: { slots: ["clip_1", "clip_2", "clip_3"] } } },
    ],
    edges: [
      { id: "e_c1", source: "v1", sourceHandle: "video", target: "cat", targetHandle: "clip_1" },
      { id: "e_c2", source: "v2", sourceHandle: "video", target: "cat", targetHandle: "clip_2" },
      { id: "e_c3", source: "v3", sourceHandle: "video", target: "cat", targetHandle: "clip_3" },
    ],
  });

  const { workflow: shrunk, summary: shrunkSum } = wfStore.patchWorkflow({
    id: vcWf.id,
    updateNodes: [{ id: "cat", configPatch: { slots: ["clip_1", "clip_2"] } }],
  });
  assert.ok(shrunkSum.removedEdgeIds.includes("e_c3"));
  assert.equal(shrunk.edges.some((e) => e.id === "e_c3"), false);
  assert.equal(shrunk.edges.length, 2);

  // Import sanitization for video_concat.bgmPath, video_concat.subtitlePath & tts_lipsync.refAudioPath
  const audioDirty = {
    format: "google-flow-workflow",
    version: 1,
    exportedAt: new Date().toISOString(),
    workflow: {
      name: "Audio Sanitization",
      description: "",
      nodes: [
        {
          id: "cat1",
          type: "video_concat",
          position: { x: 0, y: 0 },
          data: {
            config: {
              slots: ["clip_1", "clip_2"],
              bgmPath: "C:\\Users\\alice\\music\\track.mp3",
              loudnessNormalize: true,
              bgmDucking: true,
              subtitlePath: "C:\\Users\\alice\\subs\\ep01.srt",
              subtitleText: "1\n00:00:00,000 --> 00:00:02,000\n你好",
            },
          },
        },
        {
          id: "tts1",
          type: "tts_lipsync",
          position: { x: 360, y: 0 },
          data: { config: { refAudioPath: "/home/alice/voice/sample.wav" } },
        },
      ],
      edges: [],
    },
  };
  const importedAudio = wfStore.importWorkflow(JSON.stringify(audioDirty));
  const impCat = importedAudio.nodes.find((n) => n.id === "cat1");
  const impTts = importedAudio.nodes.find((n) => n.id === "tts1");
  assert.equal(impCat.data.config.bgmPath, "");
  assert.equal(impCat.data.config.bgmPlaceholderFilename, "track.mp3");
  assert.equal(impCat.data.config.subtitlePath, "");
  assert.equal(impCat.data.config.subtitlePlaceholderFilename, "ep01.srt");
  assert.equal(impCat.data.config.subtitleText, "1\n00:00:00,000 --> 00:00:02,000\n你好");
  assert.equal(impCat.data.config.loudnessNormalize, true);
  assert.equal(impCat.data.config.bgmDucking, true);
  assert.equal(impTts.data.config.refAudioPath, "");
  assert.equal(impTts.data.config.refAudioPlaceholderFilename, "sample.wav");

  // Export also strips video_concat.subtitlePath while keeping subtitlePlaceholderFilename & subtitleText
  const exportedAudio = wfStore.exportWorkflow(importedAudio.id);
  const expCat = exportedAudio.workflow.nodes.find((n) => n.id === "cat1");
  assert.equal(expCat.data.config.subtitlePath, "");
  assert.equal(expCat.data.config.subtitlePlaceholderFilename, "ep01.srt");
  assert.equal(expCat.data.config.subtitleText, "1\n00:00:00,000 --> 00:00:02,000\n你好");

  // Import rejects > 100 nodes
  const tooManyNodes = {
    format: "google-flow-workflow",
    version: 1,
    exportedAt: new Date().toISOString(),
    workflow: {
      name: "Too Many Nodes",
      description: "",
      nodes: Array.from({ length: 101 }, (_, i) => ({
        id: `n_${i}`,
        type: "prompt",
        position: { x: i * 10, y: 0 },
        data: { config: { text: "x" } },
      })),
      edges: [],
    },
  };
  assert.throws(
    () => wfStore.importWorkflow(JSON.stringify(tooManyNodes)),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Import rejects > 200 edges
  const tooManyEdges = {
    format: "google-flow-workflow",
    version: 1,
    exportedAt: new Date().toISOString(),
    workflow: {
      name: "Too Many Edges",
      description: "",
      nodes: [
        { id: "m1", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [], mode: "single" } } },
        { id: "o1", type: "output", position: { x: 300, y: 0 }, data: { config: { label: "Out" } } },
      ],
      edges: Array.from({ length: 201 }, (_, i) => ({
        id: `e_${i}`,
        source: "m1",
        sourceHandle: "images",
        target: "o1",
        targetHandle: "media",
      })),
    },
  };
  assert.throws(
    () => wfStore.importWorkflow(JSON.stringify(tooManyEdges)),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
});

test("collectOutputPathsFromNodeOutputs skips voice_gen subtitles SRT text while preserving audio path", (t) => {
  const dir = makeTempDir("flow-wf-voice-store-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const wfStore = new FlowWorkflowStore(dir);
  const voiceAudio = path.join(dir, "outputs", "voice_dialogue.wav");
  fs.mkdirSync(path.dirname(voiceAudio), { recursive: true });
  fs.writeFileSync(voiceAudio, Buffer.from("wav-voice-data"));

  const multilineSrt = [
    "1",
    "00:00:00,250 --> 00:00:02,000",
    "林深：今晚月色很美。",
    "",
    "2",
    "00:00:05,400 --> 00:00:07,200",
    "苏晚：风也温柔。",
  ].join("\n");

  const extracted = collectOutputPathsFromNodeOutputs({
    audio: voiceAudio,
    subtitles: multilineSrt,
    seed: 42,
    jobId: "rj_voice_1",
  });
  assert.deepEqual(extracted, [voiceAudio]);

  // Verify isRecordedWorkflowMedia accepts voiceAudio and never breaks on multiline SRT subtitles in runs
  wfStore.createRun({
    workflowId: "wf_voice_test",
    workflowName: "Voice Run",
    status: "completed",
    nodeStates: {
      voice_1: {
        status: "completed",
        fingerprint: "fp_voice_1",
        outputs: {
          audio: voiceAudio,
          subtitles: multilineSrt,
          jobId: "rj_voice_1",
        },
      },
    },
  });
  assert.equal(wfStore.isRecordedWorkflowMedia(voiceAudio), true);

  // Verify NODE_ID_PREFIX assigns voice_1 for voice_gen
  const baseWf = wfStore.saveWorkflow({
    name: "Voice Prefix Test",
    nodes: [],
    edges: [],
  });
  const { summary } = wfStore.patchWorkflow({
    id: baseWf.id,
    addNodes: [{ type: "voice_gen", config: { mode: "single", text: "你好" } }],
  });
  assert.deepEqual(summary.addedNodeIds, ["voice_1"]);
});

test("video_concat MAX_VIDEO_CONCAT_SLOTS is 24 and normalizeVideoConcatSlots preserves order, deduplicates, and caps at 24", () => {
  assert.equal(MAX_VIDEO_CONCAT_SLOTS, 24);

  // 12 slots pass straight through without truncation
  const twelve = Array.from({ length: 12 }, (_, i) => `clip_${i + 1}`);
  assert.deepEqual(normalizeVideoConcatSlots(twelve), twelve);

  // Duplicates removed preserving first-seen order
  assert.deepEqual(
    normalizeVideoConcatSlots(["clip_a", "clip_b", "clip_a", " clip_c ", "clip_b", ""]),
    ["clip_a", "clip_b", "clip_c"]
  );

  // >24 slots truncate cleanly to 24
  const thirty = Array.from({ length: 30 }, (_, i) => `clip_${i + 1}`);
  const capped = normalizeVideoConcatSlots(thirty);
  assert.equal(capped.length, 24);
  assert.deepEqual(capped, thirty.slice(0, 24));
});
