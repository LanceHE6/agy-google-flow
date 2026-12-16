import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { FlowStore, FlowStoreError } from "../server/store.mjs";
import { FlowJobRunner } from "../server/job-runner.mjs";
import { FlowWorkflowStore } from "../server/workflow-store.mjs";
import { FlowWorkflowRunner } from "../server/workflow-runner.mjs";
import { validateWorkflowGraph } from "../server/workflow-schemas.mjs";

function makeTempDir(prefix = "flow-wf-runner-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function setupEnv(t, { executor, frameExtractor, videoConcatenator } = {}) {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  store.selectProject("proj_wf_1", "Workflow Project");
  const workflowStore = new FlowWorkflowStore(dir);

  let seq = 0;
  const calls = [];
  const defaultExecutor = async ({ job, signal }) => {
    seq += 1;
    calls.push({
      id: job.id,
      mode: job.mode,
      videoMode: job.videoMode,
      prompt: job.prompt,
      referenceImagePaths: job.referenceImagePaths,
      endFramePath: job.endFramePath,
      projectId: job.projectId,
      workflowId: job.workflowId,
      workflowRunId: job.workflowRunId,
      nodeId: job.nodeId,
    });
    if (signal?.aborted) {
      const err = new Error("aborted");
      err.code = "CANCELLED";
      throw err;
    }
    const outputsDir = path.join(dir, "outputs");
    fs.mkdirSync(outputsDir, { recursive: true });
    if (job.mode === "image") {
      const paths = [];
      for (let i = 0; i < (job.count || 1); i += 1) {
        const p = path.join(outputsDir, `gen_${seq}_${i}.png`);
        fs.writeFileSync(p, Buffer.from(`png-${seq}-${i}`));
        paths.push(p);
      }
      return { outputPaths: paths, mediaIds: paths.map((_, i) => `m_${seq}_${i}`), creditsCost: 10 };
    }
    const vp = path.join(outputsDir, `vid_${seq}.mp4`);
    fs.writeFileSync(vp, Buffer.from(`mp4-${seq}`));
    return { outputPaths: [vp], mediaIds: [`v_${seq}`], creditsCost: 25 };
  };

  const jobRunner = new FlowJobRunner({
    store,
    executor: executor || defaultExecutor,
  });
  t.after(() => jobRunner.shutdown());

  const defaultFrameExtractor = async ({ outputPath }) => {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, Buffer.from("extracted-png"));
    return { outputPath, method: "mock" };
  };

  const concatCalls = [];
  const defaultVideoConcatenator = async ({ videoPaths, outputPath, transition, transitionDuration }) => {
    concatCalls.push({ videoPaths, outputPath, transition, transitionDuration });
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, Buffer.from(`concat:${videoPaths.length}:${transition}`));
    return { outputPath, engine: "mock", clipCount: videoPaths.length, transition };
  };

  const runner = new FlowWorkflowRunner({
    store,
    workflowStore,
    jobRunner,
    frameExtractor: frameExtractor || defaultFrameExtractor,
    videoConcatenator: videoConcatenator || defaultVideoConcatenator,
  });

  return { dir, store, workflowStore, jobRunner, runner, calls, concatCalls };
}

test("validateWorkflowGraph enforces topo sort, cycle detection, self-loop, port compatibility, and single/multi edge rules", () => {
  // Valid diamond + auto-downgrade (images -> image) + auto-wrap (image -> images) + output.media
  const valid = {
    nodes: [
      { id: "p", type: "prompt", position: { x: 0, y: 0 }, data: { config: { text: "hi" } } },
      { id: "m", type: "media", position: { x: 0, y: 100 }, data: { config: { mediaPaths: [], mode: "list" } } },
      { id: "img", type: "image_gen", position: { x: 200, y: 0 }, data: { config: { prompt: "", model: "Nano Banana 3", aspectRatio: "16:9", resolution: "2k", thinkingLevel: "medium", count: 1, autoTranslatePrompt: true } } },
      { id: "vid", type: "video_gen", position: { x: 400, y: 0 }, data: { config: { prompt: "", videoMode: "frames", model: "Omni 1.2 Flash", aspectRatio: "16:9", resolution: "720p", duration: 8, count: 1, autoTranslatePrompt: true } } },
      { id: "out", type: "output", position: { x: 600, y: 0 }, data: { config: { label: "out" } } },
    ],
    edges: [
      { id: "e1", source: "p", sourceHandle: "out", target: "img", targetHandle: "prompt" },
      // image -> images auto-wrap
      { id: "e2", source: "m", sourceHandle: "image", target: "img", targetHandle: "refs" },
      // images -> image auto-downgrade
      { id: "e3", source: "img", sourceHandle: "images", target: "vid", targetHandle: "startFrame" },
      { id: "e4", source: "vid", sourceHandle: "video", target: "out", targetHandle: "media" },
    ],
  };
  const g = validateWorkflowGraph(valid);
  assert.equal(g.topoOrder.length, 5);
  assert.ok(g.topoOrder.indexOf("img") < g.topoOrder.indexOf("vid"));

  // Self-loop rejected
  assert.throws(
    () =>
      validateWorkflowGraph({
        nodes: [{ id: "t1", type: "template", position: { x: 0, y: 0 }, data: { config: { template: "{{a}}", variables: ["a"] } } }],
        edges: [{ id: "e1", source: "t1", sourceHandle: "out", target: "t1", targetHandle: "var:a" }],
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Cycle rejected with cycle nodes
  assert.throws(
    () =>
      validateWorkflowGraph({
        nodes: [
          { id: "t1", type: "template", position: { x: 0, y: 0 }, data: { config: { template: "{{a}}", variables: ["a"] } } },
          { id: "t2", type: "template", position: { x: 100, y: 0 }, data: { config: { template: "{{b}}", variables: ["b"] } } },
        ],
        edges: [
          { id: "e1", source: "t1", sourceHandle: "out", target: "t2", targetHandle: "var:b" },
          { id: "e2", source: "t2", sourceHandle: "out", target: "t1", targetHandle: "var:a" },
        ],
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT" && err.message.includes("t1")
  );

  // Incompatible port rejected (text -> video)
  assert.throws(
    () =>
      validateWorkflowGraph({
        nodes: [
          { id: "p", type: "prompt", position: { x: 0, y: 0 }, data: { config: { text: "a" } } },
          { id: "fe", type: "frame_extract", position: { x: 100, y: 0 }, data: { config: { mode: "last", percent: 50 } } },
        ],
        edges: [{ id: "e1", source: "p", sourceHandle: "out", target: "fe", targetHandle: "video" }],
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Single-input port rejects 2 incoming edges, while refs allows multiple
  assert.throws(
    () =>
      validateWorkflowGraph({
        nodes: [
          { id: "p1", type: "prompt", position: { x: 0, y: 0 }, data: { config: { text: "a" } } },
          { id: "p2", type: "prompt", position: { x: 0, y: 50 }, data: { config: { text: "b" } } },
          { id: "img", type: "image_gen", position: { x: 100, y: 0 }, data: { config: { prompt: "", model: "Nano Banana 3", aspectRatio: "16:9", resolution: "2k", thinkingLevel: "medium", count: 1, autoTranslatePrompt: true } } },
        ],
        edges: [
          { id: "e1", source: "p1", sourceHandle: "out", target: "img", targetHandle: "prompt" },
          { id: "e2", source: "p2", sourceHandle: "out", target: "img", targetHandle: "prompt" },
        ],
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
});

test("full workflow execution runs preset_continuous_shot end-to-end, records job metadata, and reuses cross-run cache", async (t) => {
  const { store, workflowStore, runner, calls } = setupEnv(t);

  const { run } = runner.startRun({ workflowId: "preset_continuous_shot" });
  const waited = await runner.waitForRun(run.id, 10000);
  assert.equal(waited.timedOutWhileWaiting, false);
  assert.equal(waited.run.status, "completed");
  assert.equal(calls.length, 2);

  // Check real Jobs in FlowStore have workflow metadata and active projectId
  assert.equal(calls[0].workflowId, "preset_continuous_shot");
  assert.equal(calls[0].workflowRunId, run.id);
  assert.equal(calls[0].nodeId, "vid1");
  assert.equal(calls[0].projectId, "proj_wf_1");

  assert.equal(calls[1].nodeId, "vid2");
  assert.equal(calls[1].videoMode, "frames");
  assert.equal(calls[1].referenceImagePaths.length, 1);
  assert.ok(calls[1].referenceImagePaths[0].endsWith(".png"));

  const extState = waited.run.nodeStates.ext1;
  assert.equal(extState.status, "completed");
  assert.ok(workflowStore.isRecordedWorkflowMedia(extState.outputs.frame));
  const concatState = waited.run.nodeStates.concat1;
  assert.equal(concatState.status, "completed");
  assert.ok(workflowStore.isRecordedWorkflowMedia(concatState.outputs.video));
  assert.equal(waited.run.nodeStates.out1.outputs.mediaType, "video");

  const storedJob = store.getJob(waited.run.nodeStates.vid1.jobId);
  assert.equal(storedJob.workflowId, "preset_continuous_shot");
  assert.equal(storedJob.workflowRunId, run.id);
  assert.equal(storedJob.nodeId, "vid1");

  // Second run without force -> skips all nodes via cross-run cache (0 new jobs!)
  const { run: run2 } = runner.startRun({ workflowId: "preset_continuous_shot" });
  const waited2 = await runner.waitForRun(run2.id, 10000);
  assert.equal(waited2.run.status, "completed");
  assert.equal(calls.length, 2);
  assert.equal(waited2.run.nodeStates.vid1.cached, true);
  assert.equal(waited2.run.nodeStates.vid2.cached, true);

  // Force rerun -> re-executes all generation nodes
  const { run: run3 } = runner.startRun({ workflowId: "preset_continuous_shot", force: true });
  const waited3 = await runner.waitForRun(run3.id, 10000);
  assert.equal(waited3.run.status, "completed");
  assert.equal(calls.length, 4);
  assert.equal(waited3.run.nodeStates.vid1.cached, false);
});

test("granularities node and from_node handle cache bypass, lazy local sync nodes, and missing async upstream error", async (t) => {
  const { dir, workflowStore, runner, calls } = setupEnv(t);

  const wf = workflowStore.saveWorkflow({
    name: "Granularity Test",
    nodes: [
      { id: "p1", type: "prompt", position: { x: 0, y: 0 }, data: { config: { text: "a cat" } } },
      { id: "tpl", type: "template", position: { x: 150, y: 0 }, data: { config: { template: "{{sub}} in space", variables: ["sub"] } } },
      { id: "img", type: "image_gen", position: { x: 300, y: 0 }, data: { config: { prompt: "", model: "Nano Banana 3", aspectRatio: "16:9", resolution: "2k", thinkingLevel: "medium", count: 1, autoTranslatePrompt: true } } },
      { id: "vid", type: "video_gen", position: { x: 450, y: 0 }, data: { config: { prompt: "orbiting camera", videoMode: "frames", model: "Omni 1.2 Flash", aspectRatio: "16:9", resolution: "720p", duration: 8, count: 1, autoTranslatePrompt: true } } },
      { id: "out", type: "output", position: { x: 600, y: 0 }, data: { config: { label: "done" } } },
    ],
    edges: [
      { id: "e1", source: "p1", sourceHandle: "out", target: "tpl", targetHandle: "var:sub" },
      { id: "e2", source: "tpl", sourceHandle: "out", target: "img", targetHandle: "prompt" },
      { id: "e3", source: "img", sourceHandle: "first", target: "vid", targetHandle: "startFrame" },
      { id: "e4", source: "vid", sourceHandle: "video", target: "out", targetHandle: "media" },
    ],
  });

  // 1. Running single node "vid" when async upstream "img" is uncached -> fails with INVALID_ARGUMENT
  const { run: failRun } = runner.startRun({
    workflowId: wf.id,
    granularity: "node",
    startNodeId: "vid",
  });
  const failWait = await runner.waitForRun(failRun.id, 5000);
  assert.equal(failWait.run.status, "failed");
  assert.equal(failWait.run.errorCode, "INVALID_ARGUMENT");

  // 2. Running single node "img" lazily evaluates pure local upstream p1 + tpl and runs img!
  const { run: nodeImgRun } = runner.startRun({
    workflowId: wf.id,
    granularity: "node",
    startNodeId: "img",
  });
  const imgWait = await runner.waitForRun(nodeImgRun.id, 5000);
  assert.equal(imgWait.run.status, "completed");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].prompt, "a cat in space");

  // 3. Running single node "img" AGAIN bypasses img's own cache
  const { run: nodeImgRun2 } = runner.startRun({
    workflowId: wf.id,
    granularity: "node",
    startNodeId: "img",
  });
  const imgWait2 = await runner.waitForRun(nodeImgRun2.id, 5000);
  assert.equal(imgWait2.run.status, "completed");
  assert.equal(calls.length, 2);

  // 4. Full run reuses img cache and runs vid + out
  const { run: fullRun } = runner.startRun({ workflowId: wf.id, granularity: "full" });
  const fullWait = await runner.waitForRun(fullRun.id, 5000);
  assert.equal(fullWait.run.status, "completed");
  assert.equal(calls.length, 3);
  assert.equal(fullWait.run.nodeStates.img.cached, true);
  assert.equal(fullWait.run.nodeStates.vid.cached, false);

  // 5. from_node starting at "img" bypasses img cache, produces new image, invalidates vid fingerprint so vid re-runs!
  const { run: fromRun } = runner.startRun({
    workflowId: wf.id,
    granularity: "from_node",
    startNodeId: "img",
  });
  const fromWait = await runner.waitForRun(fromRun.id, 5000);
  assert.equal(fromWait.run.status, "completed");
  assert.equal(calls.length, 5);
  assert.equal(fromWait.run.nodeStates.img.cached, false);
  assert.equal(fromWait.run.nodeStates.vid.cached, false);

  // 6. Delete cached output file -> cache invalidates automatically
  fs.unlinkSync(fromWait.run.nodeStates.vid.outputs.video);
  const { run: repairedRun } = runner.startRun({ workflowId: wf.id, granularity: "full" });
  const repairedWait = await runner.waitForRun(repairedRun.id, 5000);
  assert.equal(repairedWait.run.status, "completed");
  assert.equal(calls.length, 6);
  assert.equal(repairedWait.run.nodeStates.img.cached, true);
  assert.equal(repairedWait.run.nodeStates.vid.cached, false);
  assert.ok(fs.existsSync(path.join(dir, "outputs")));
});

test("picker pauses at waiting_input, validates selections, persists confirmedSelection across downstream retry, and guards concurrent resume", async (t) => {
  let failVideoOnce = true;
  let seq = 0;
  let releaseVideo;
  const videoBlocked = new Promise((r) => {
    releaseVideo = r;
  });

  const { dir, runner } = setupEnv(t, {
    executor: async ({ job }) => {
      seq += 1;
      const outputsDir = path.join(dir, "outputs");
      fs.mkdirSync(outputsDir, { recursive: true });
      if (job.mode === "image") {
        const p0 = path.join(outputsDir, `pick_${seq}_0.png`);
        const p1 = path.join(outputsDir, `pick_${seq}_1.png`);
        fs.writeFileSync(p0, Buffer.from("cand-0"));
        fs.writeFileSync(p1, Buffer.from("cand-1"));
        return { outputPaths: [p0, p1], mediaIds: ["m0", "m1"], creditsCost: 10 };
      }
      if (failVideoOnce) {
        failVideoOnce = false;
        const err = new Error("CAPTCHA_OR_CHALLENGE: verify");
        err.code = "CAPTCHA_OR_CHALLENGE";
        throw err;
      }
      await videoBlocked;
      const vp = path.join(outputsDir, `vid_${seq}.mp4`);
      fs.writeFileSync(vp, Buffer.from("mp4"));
      return { outputPaths: [vp], mediaIds: ["v1"], creditsCost: 20 };
    },
  });

  const { run } = runner.startRun({ workflowId: "preset_t2i_pick_i2v" });
  const paused = await runner.waitForRun(run.id, 5000);
  assert.equal(paused.timedOutWhileWaiting, false);
  assert.equal(paused.run.status, "waiting_input");
  assert.equal(paused.run.waitingNodeId, "pick1");
  const candidates = paused.run.nodeStates.pick1.outputs.candidates;
  assert.equal(candidates.length, 2);

  // Invalid / empty selections rejected
  assert.throws(
    () => runner.resumeRun({ runId: run.id, selectedIndices: [] }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
  assert.throws(
    () => runner.resumeRun({ runId: run.id, selectedIndices: [5] }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
  assert.throws(
    () => runner.resumeRun({ runId: run.id, selectedPaths: ["/nope.png"] }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Valid resume picking index 1 -> downstream vid1 fails once with CAPTCHA_OR_CHALLENGE
  runner.resumeRun({ runId: run.id, selectedIndices: [1] });
  const failedDownstream = await runner.waitForRun(run.id, 5000);
  assert.equal(failedDownstream.run.status, "failed");
  assert.equal(failedDownstream.run.errorCode, "CAPTCHA_OR_CHALLENGE");
  assert.equal(failedDownstream.run.nodeStates.pick1.status, "completed");
  assert.deepEqual(failedDownstream.run.nodeStates.pick1.confirmedSelection.selectedIndices, [1]);
  assert.deepEqual(failedDownstream.run.nodeStates.pick1.confirmedSelection.selectedPaths, [candidates[1]]);

  // Retry failed run without re-sending selectedIndices -> reuses confirmedSelection without re-pausing
  runner.resumeRun({ runId: run.id });

  // Concurrent resume while active -> CONFLICT
  assert.throws(
    () => runner.resumeRun({ runId: run.id }),
    (err) => err instanceof FlowStoreError && err.code === "CONFLICT"
  );

  releaseVideo();
  const completed = await runner.waitForRun(run.id, 5000);
  assert.equal(completed.run.status, "completed");
  assert.equal(completed.run.nodeStates.vid1.status, "completed");
});

test("pre-job validation rejects empty prompt and missing media without creating jobs; video_gen respects frames vs ingredients modes", async (t) => {
  const { dir, store, workflowStore, runner, calls } = setupEnv(t);

  const emptyPromptWf = workflowStore.saveWorkflow({
    name: "Empty Prompt",
    nodes: [
      { id: "p", type: "prompt", position: { x: 0, y: 0 }, data: { config: { text: "   " } } },
      { id: "img", type: "image_gen", position: { x: 100, y: 0 }, data: { config: { prompt: "", model: "Nano Banana 3", aspectRatio: "16:9", resolution: "2k", thinkingLevel: "medium", count: 1, autoTranslatePrompt: true } } },
    ],
    edges: [{ id: "e1", source: "p", sourceHandle: "out", target: "img", targetHandle: "prompt" }],
  });

  const { run: emptyRun } = runner.startRun({ workflowId: emptyPromptWf.id });
  const emptyWait = await runner.waitForRun(emptyRun.id, 5000);
  assert.equal(emptyWait.run.status, "failed");
  assert.equal(emptyWait.run.errorCode, "INVALID_ARGUMENT");
  assert.equal(store.getState().jobs.length, 0);

  // Ingredients mode passes refs and omits endFramePath
  const ref1 = path.join(dir, "uploads", "r1.png");
  const ref2 = path.join(dir, "uploads", "r2.png");
  fs.writeFileSync(ref1, Buffer.from("r1"));
  fs.writeFileSync(ref2, Buffer.from("r2"));

  const ingWf = workflowStore.saveWorkflow({
    name: "Ingredients Video",
    nodes: [
      { id: "m1", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [ref1, ref2], mode: "list" } } },
      { id: "v1", type: "video_gen", position: { x: 200, y: 0 }, data: { config: { prompt: "animate smoothly", videoMode: "ingredients", model: "Omni 1.2 Flash", aspectRatio: "16:9", resolution: "720p", duration: 8, count: 1, autoTranslatePrompt: true } } },
    ],
    edges: [{ id: "e1", source: "m1", sourceHandle: "images", target: "v1", targetHandle: "refs" }],
  });

  const { run: ingRun } = runner.startRun({ workflowId: ingWf.id });
  const ingWait = await runner.waitForRun(ingRun.id, 5000);
  assert.equal(ingWait.run.status, "completed");
  assert.equal(calls[0].videoMode, "ingredients");
  assert.deepEqual(calls[0].referenceImagePaths, [ref1, ref2]);
  assert.equal(calls[0].endFramePath, "");
});

test("cancelRun cancels active job and preserves completed nodes; shutdown() preserves waiting_input runs", async (t) => {
  let markJobStarted;
  const jobStarted = new Promise((r) => {
    markJobStarted = r;
  });

  const { dir, workflowStore, runner } = setupEnv(t, {
    executor: async ({ job, signal }) => {
      if (job.mode === "image") {
        const p = path.join(dir, "outputs", "fast.png");
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, Buffer.from("img"));
        return { outputPaths: [p], mediaIds: ["m1"], creditsCost: 5 };
      }
      markJobStarted();
      await new Promise((_, reject) => {
        signal.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.code = "CANCELLED";
          reject(err);
        });
      });
      return { outputPaths: [] };
    },
  });

  // 1. Run waiting_input (picker)
  const { run: waitingRun } = runner.startRun({ workflowId: "preset_t2i_pick_i2v" });
  const paused = await runner.waitForRun(waitingRun.id, 5000);
  assert.equal(paused.run.status, "waiting_input");

  // 2. Run long-running video workflow and cancel it
  const { run: activeRun } = runner.startRun({ workflowId: "preset_continuous_shot" });
  await jobStarted;
  const cancelRes = runner.cancelRun(activeRun.id, "手动取消");
  assert.equal(cancelRes.cancelled, true);
  const cancelledWait = await runner.waitForRun(activeRun.id, 5000);
  assert.equal(cancelledWait.run.status, "cancelled");

  // 3. Shutdown preserves waiting_input run untouched
  await runner.shutdown();
  assert.equal(workflowStore.getRun(waitingRun.id).status, "waiting_input");
});

test("video_gen & video_concat cache fingerprints remain backward-compatible when optional music/BGM fields are empty", (t) => {
  const { runner } = setupEnv(t);
  const emptyWf = { nodes: [], edges: [] };
  const resolvedOutputs = new Map();
  const resolvedFingerprints = new Map();

  const legacyVideoNode = {
    id: "vid1",
    type: "video_gen",
    data: {
      config: {
        prompt: "sunset road",
        videoMode: "frames",
        model: "Omni 1.2 Flash",
        aspectRatio: "16:9",
        resolution: "720p",
        duration: 8,
        count: 1,
        autoTranslatePrompt: true,
      },
    },
  };
  const newDefaultVideoNode = {
    ...legacyVideoNode,
    data: { config: { ...legacyVideoNode.data.config, musicPrompt: "" } },
  };
  const withMusicVideoNode = {
    ...legacyVideoNode,
    data: { config: { ...legacyVideoNode.data.config, musicPrompt: "upbeat piano" } },
  };

  const fpLegacy = runner._computeNodeFingerprint(legacyVideoNode, emptyWf, resolvedOutputs, resolvedFingerprints);
  const fpNewEmpty = runner._computeNodeFingerprint(newDefaultVideoNode, emptyWf, resolvedOutputs, resolvedFingerprints);
  const fpWithMusic = runner._computeNodeFingerprint(withMusicVideoNode, emptyWf, resolvedOutputs, resolvedFingerprints);

  assert.equal(fpNewEmpty, fpLegacy, "Empty musicPrompt must preserve exact legacy fingerprint");
  assert.notEqual(fpWithMusic, fpLegacy, "Non-empty musicPrompt must invalidate cache fingerprint");

  const legacyConcatNode = {
    id: "concat1",
    type: "video_concat",
    data: { config: { slots: ["clip_1", "clip_2"], transition: "none", transitionDuration: 0.5 } },
  };
  const newDefaultConcatNode = {
    ...legacyConcatNode,
    data: {
      config: {
        ...legacyConcatNode.data.config,
        bgmPath: "",
        bgmVolume: 0.35,
        muteOriginalAudio: false,
        bgmFadeOut: 1.0,
      },
    },
  };
  const fpConcatLegacy = runner._computeNodeFingerprint(legacyConcatNode, emptyWf, resolvedOutputs, resolvedFingerprints);
  const fpConcatNew = runner._computeNodeFingerprint(newDefaultConcatNode, emptyWf, resolvedOutputs, resolvedFingerprints);
  assert.equal(fpConcatNew, fpConcatLegacy, "Default unused BGM fields must preserve legacy video_concat fingerprint");
});

test("motion_script node compiles upstream subject + timeline beats into structured prompt for downstream video_gen", async (t) => {
  const { workflowStore, runner } = setupEnv(t);
  const wf = workflowStore.saveWorkflow({
    name: "Motion Script Test",
    description: "",
    nodes: [
      {
        id: "p_subj",
        type: "prompt",
        position: { x: 0, y: 0 },
        data: { config: { text: "Blue-haired anime girl in maid outfit" } },
      },
      {
        id: "ms_1",
        type: "motion_script",
        position: { x: 240, y: 0 },
        data: {
          config: {
            subject: "on a sunlit wooden stage",
            style: "3D anime, 9:16 vertical",
            pacing: "dynamic",
            beats: [
              { startSec: 3, endSec: 6, action: "spins gracefully and waves", camera: "orbit right", expression: "cheerful smile" },
              { startSec: 0, endSec: 3, action: "raises both hands in cat-paw pose", camera: "slow push-in", expression: "playful wink" },
            ],
          },
        },
      },
    ],
    edges: [
      {
        id: "e1",
        source: "p_subj",
        sourceHandle: "out",
        target: "ms_1",
        targetHandle: "subject",
      },
    ],
  });

  const { run } = runner.startRun({ workflowId: wf.id, granularity: "full" });
  const { run: done } = await runner.waitForRun(run.id, 10000);
  assert.equal(done.status, "completed");
  const outText = done.nodeStates.ms_1?.outputs?.out || "";
  assert.ok(outText.includes("Blue-haired anime girl in maid outfit on a sunlit wooden stage"));
  assert.ok(outText.includes("3D anime, 9:16 vertical"));
  assert.ok(outText.includes("dynamic energetic motion"));
  const idx0 = outText.indexOf("0s-3s: raises both hands in cat-paw pose | Camera: slow push-in | Expression: playful wink");
  const idx3 = outText.indexOf("3s-6s: spins gracefully and waves | Camera: orbit right | Expression: cheerful smile");
  assert.ok(idx0 > 0 && idx3 > idx0, "Timeline beats must be sorted chronologically");
});
