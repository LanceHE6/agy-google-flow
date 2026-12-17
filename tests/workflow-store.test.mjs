import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { FlowStore, FlowStoreError } from "../server/store.mjs";
import { FlowWorkflowStore } from "../server/workflow-store.mjs";
import {
  extractTemplateVariables,
  normalizeTemplateVariables,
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
      "preset_t2i_pick_i2v",
      "preset_first_last_frames",
      "preset_character_multiscene",
      "preset_continuous_shot",
      "preset_mmd_motion_bgm",
    ]
  );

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
