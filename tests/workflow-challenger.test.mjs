import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { FlowStore, FlowStoreError } from "../server/store.mjs";
import { FlowJobRunner } from "../server/job-runner.mjs";
import { FlowWorkflowStore } from "../server/workflow-store.mjs";
import { FlowWorkflowRunner } from "../server/workflow-runner.mjs";
import { renderTemplate } from "../server/workflow-schemas.mjs";
import { extractVideoFrame } from "../server/frame-extractor.mjs";

function makeTempDir(prefix = "flow-wf-challenger-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("BUG-1 regression: frame_extract outputPath must stay inside workflowFramesDir even when node.id contains path traversal", async (t) => {
  const dir = makeTempDir();
  const escapeDir = makeTempDir("flow-wf-escape-");
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(escapeDir, { recursive: true, force: true });
  });

  const store = new FlowStore(dir);
  const workflowStore = new FlowWorkflowStore(dir);
  const vidPath = path.join(dir, "outputs", "vid.mp4");
  fs.mkdirSync(path.dirname(vidPath), { recursive: true });
  fs.writeFileSync(vidPath, Buffer.from("fake-mp4"));

  const jobRunner = new FlowJobRunner({
    store,
    executor: async () => ({ outputPaths: [vidPath], mediaIds: ["v1"], creditsCost: 1 }),
  });
  t.after(() => jobRunner.shutdown());

  let capturedOutputPath = null;
  const runner = new FlowWorkflowRunner({
    store,
    workflowStore,
    jobRunner,
    frameExtractor: async ({ outputPath }) => {
      capturedOutputPath = outputPath;
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from("png"));
      return { outputPath, method: "mock" };
    },
  });

  const evilNodeId = `/../../../../..${escapeDir}/pwned`;
  const wf = workflowStore.saveWorkflow({
    name: "Traversal NodeId",
    nodes: [
      {
        id: "vid1",
        type: "video_gen",
        position: { x: 0, y: 0 },
        data: {
          config: {
            prompt: "test",
            videoMode: "frames",
            model: "Omni 1.2 Flash",
            aspectRatio: "16:9",
            resolution: "720p",
            duration: 8,
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: evilNodeId,
        type: "frame_extract",
        position: { x: 200, y: 0 },
        data: { config: { mode: "last", percent: 50 } },
      },
    ],
    edges: [
      { id: "e1", source: "vid1", sourceHandle: "video", target: evilNodeId, targetHandle: "video" },
    ],
  });

  const { run } = runner.startRun({ workflowId: wf.id });
  const waited = await runner.waitForRun(run.id, 5000);
  assert.equal(waited.run.status, "completed");
  assert.ok(capturedOutputPath, "frameExtractor should have been invoked");

  const framesReal = fs.realpathSync(workflowStore.workflowFramesDir);
  const outReal = fs.realpathSync(capturedOutputPath);
  assert.ok(
    outReal.startsWith(framesReal + path.sep),
    `Expected extracted frame path inside ${framesReal}, got ${outReal}`
  );
  assert.equal(fs.readdirSync(escapeDir).length, 0);
});

test("BUG-2a regression: resuming a force:true run paused at picker must not re-run completed upstream image_gen or loop waiting_input", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const workflowStore = new FlowWorkflowStore(dir);
  let imgCalls = 0;
  let vidCalls = 0;

  const jobRunner = new FlowJobRunner({
    store,
    executor: async ({ job }) => {
      const outDir = path.join(dir, "outputs");
      fs.mkdirSync(outDir, { recursive: true });
      if (job.mode === "image") {
        imgCalls += 1;
        const p0 = path.join(outDir, `img_${imgCalls}_0.png`);
        const p1 = path.join(outDir, `img_${imgCalls}_1.png`);
        fs.writeFileSync(p0, "0");
        fs.writeFileSync(p1, "1");
        return { outputPaths: [p0, p1], mediaIds: ["m0", "m1"], creditsCost: 10 };
      }
      vidCalls += 1;
      const vp = path.join(outDir, `vid_${vidCalls}.mp4`);
      fs.writeFileSync(vp, "v");
      return { outputPaths: [vp], mediaIds: ["v1"], creditsCost: 20 };
    },
  });
  t.after(() => jobRunner.shutdown());

  const runner = new FlowWorkflowRunner({ store, workflowStore, jobRunner });
  const { run } = runner.startRun({ workflowId: "preset_t2i_pick_i2v", force: true });
  const paused = await runner.waitForRun(run.id, 5000);
  assert.equal(paused.run.status, "waiting_input");
  assert.equal(imgCalls, 1);

  runner.resumeRun({ runId: run.id, selectedIndices: [1] });
  const completed = await runner.waitForRun(run.id, 5000);
  assert.equal(completed.run.status, "completed");
  assert.equal(imgCalls, 1);
  assert.equal(vidCalls, 1);
});

test("BUG-2b regression: resuming a force:true run after downstream failure must not re-run already-completed upstream nodes", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const workflowStore = new FlowWorkflowStore(dir);
  let imgCalls = 0;
  let failVid = true;

  const jobRunner = new FlowJobRunner({
    store,
    executor: async ({ job }) => {
      const outDir = path.join(dir, "outputs");
      fs.mkdirSync(outDir, { recursive: true });
      if (job.mode === "image") {
        imgCalls += 1;
        const p = path.join(outDir, `img_${imgCalls}.png`);
        fs.writeFileSync(p, "0");
        return { outputPaths: [p], mediaIds: ["m0"], creditsCost: 10 };
      }
      if (failVid) {
        failVid = false;
        const err = new Error("transient error");
        err.code = "GENERATION_FAILED";
        throw err;
      }
      const vp = path.join(outDir, "vid.mp4");
      fs.writeFileSync(vp, "v");
      return { outputPaths: [vp], mediaIds: ["v1"], creditsCost: 20 };
    },
  });
  t.after(() => jobRunner.shutdown());

  const runner = new FlowWorkflowRunner({ store, workflowStore, jobRunner });
  const wf = workflowStore.saveWorkflow({
    name: "Force Fail Resume",
    nodes: [
      { id: "p", type: "prompt", position: { x: 0, y: 0 }, data: { config: { text: "sky" } } },
      {
        id: "img",
        type: "image_gen",
        position: { x: 100, y: 0 },
        data: {
          config: {
            prompt: "",
            model: "Nano Banana 3",
            aspectRatio: "16:9",
            resolution: "2k",
            thinkingLevel: "medium",
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "vid",
        type: "video_gen",
        position: { x: 200, y: 0 },
        data: {
          config: {
            prompt: "pan",
            videoMode: "frames",
            model: "Omni 1.2 Flash",
            aspectRatio: "16:9",
            resolution: "720p",
            duration: 8,
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
    ],
    edges: [
      { id: "e1", source: "p", sourceHandle: "out", target: "img", targetHandle: "prompt" },
      { id: "e2", source: "img", sourceHandle: "first", target: "vid", targetHandle: "startFrame" },
    ],
  });

  const { run } = runner.startRun({ workflowId: wf.id, force: true });
  const failed = await runner.waitForRun(run.id, 5000);
  assert.equal(failed.run.status, "failed");
  assert.equal(imgCalls, 1);

  runner.resumeRun({ runId: run.id });
  const completed = await runner.waitForRun(run.id, 5000);
  assert.equal(completed.run.status, "completed");
  assert.equal(imgCalls, 1);
});

test("BUG-3 regression: renderTemplate ignores Object.prototype keys when variable is unconnected", () => {
  const rendered = renderTemplate("Hello {{constructor}} and {{toString}} and {{subject}}", {
    subject: "world",
  });
  assert.equal(rendered, "Hello  and  and world");
});

test("BUG-4 regression: extractVideoFrame wraps ffmpeg execution failures and aborts in FlowStoreError", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const vid = path.join(dir, "corrupt.mp4");
  fs.writeFileSync(vid, Buffer.from("corrupt"));
  const out = path.join(dir, "out.png");

  const corruptExec = (cmd, args, opts, cb) => {
    if (cmd === "ffmpeg" && args[0] === "-version") {
      setImmediate(() => cb(null, "ffmpeg version 7.0", ""));
      return {};
    }
    if (cmd === "ffprobe") {
      setImmediate(() => cb(new Error("Invalid data"), "", "Invalid data"));
      return {};
    }
    if (cmd === "ffmpeg" && args[0] === "-i") {
      setImmediate(() => cb(new Error("Invalid data"), "", "Invalid data"));
      return {};
    }
    if (cmd === "ffmpeg" && args.includes("-vframes")) {
      const err = new Error("Invalid data found when processing input");
      err.code = 1;
      setImmediate(() => cb(err, "", "Invalid data"));
      return {};
    }
    setImmediate(() => cb(new Error("unexpected"), "", ""));
    return {};
  };

  await assert.rejects(
    () =>
      extractVideoFrame({
        videoPath: vid,
        mode: "first",
        outputPath: out,
        execFileFn: corruptExec,
      }),
    (err) => err instanceof FlowStoreError && err.code === "FRAME_EXTRACT_FAILED"
  );

  const ac = new AbortController();
  const slowExec = (cmd, args, opts, cb) => {
    if (cmd === "ffmpeg" && args[0] === "-version") {
      setImmediate(() => cb(null, "ffmpeg version 7.0", ""));
      return {};
    }
    if (cmd === "ffprobe") {
      setImmediate(() => cb(null, "10.0\n", ""));
      return {};
    }
    if (cmd === "ffmpeg" && args.includes("-vframes")) {
      const child = {
        kill(sig) {
          const err = new Error("Killed");
          err.killed = true;
          err.signal = sig;
          err.code = null;
          cb(err, "", "");
        },
      };
      setTimeout(() => ac.abort(), 10);
      return child;
    }
    setImmediate(() => cb(new Error("unexpected"), "", ""));
    return {};
  };

  await assert.rejects(
    () =>
      extractVideoFrame({
        videoPath: vid,
        mode: "last",
        outputPath: out,
        signal: ac.signal,
        execFileFn: slowExec,
      }),
    (err) => err instanceof FlowStoreError && err.code === "CANCELLED"
  );
});
