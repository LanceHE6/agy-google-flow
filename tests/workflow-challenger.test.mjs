import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { FlowStore, FlowStoreError } from "../server/store.mjs";
import { FlowJobRunner } from "../server/job-runner.mjs";
import { LocalMediaServer } from "../server/media-server.mjs";
import { RemoteWorkerClient } from "../server/remote-worker.mjs";
import { concatVideos, resolveFfmpegBinary } from "../server/video-concat.mjs";
import { FlowWorkflowStore } from "../server/workflow-store.mjs";
import { FlowWorkflowRunner } from "../server/workflow-runner.mjs";
import { renderTemplate } from "../server/workflow-schemas.mjs";
import { extractVideoFrame } from "../server/frame-extractor.mjs";
import { execFileSync } from "node:child_process";
import http from "node:http";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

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

test("BUG-5 regression: video_concat with wired bgm port must invalidate cache when bgmVolume or bgmFadeOut changes", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  store.updateSettings({
    remoteWorkerUrl: "http://127.0.0.1:8788",
    remoteWorkerToken: "tok_bug5_test",
  });
  const workflowStore = new FlowWorkflowStore(dir);
  const jobRunner = new FlowJobRunner({ store, executor: async () => ({ outputPaths: [] }) });
  t.after(() => jobRunner.shutdown());

  const clip1 = path.join(dir, "clip1.mp4");
  const bgmSrc = path.join(dir, "bgm.wav");
  fs.writeFileSync(clip1, Buffer.from("fake-mp4"));
  fs.writeFileSync(bgmSrc, Buffer.from("fake-wav"));

  const concatCalls = [];
  const runner = new FlowWorkflowRunner({
    store,
    workflowStore,
    jobRunner,
    videoConcatenator: async (opts) => {
      concatCalls.push({ bgmVolume: opts.bgmVolume, bgmFadeOut: opts.bgmFadeOut, bgmPath: opts.bgmPath });
      fs.mkdirSync(path.dirname(opts.outputPath), { recursive: true });
      fs.writeFileSync(opts.outputPath, Buffer.from(`vol=${opts.bgmVolume},fade=${opts.bgmFadeOut}`));
      return { outputPath: opts.outputPath, engine: "mock", clipCount: opts.videoPaths.length };
    },
    remoteWorkerClientFactory: () => ({
      healthCheck: async () => ({ ok: true, gpuName: "NVIDIA L4", capabilities: ["bgm_gen"] }),
      submitJob: async () => ({ jobId: "rj_bgm_bug5", status: "queued" }),
      pollJobUntilDone: async () => ({
        jobId: "rj_bgm_bug5",
        status: "completed",
        runtimeSec: 2,
        outputMeta: { filename: "bgm.wav", mimeType: "audio/wav" },
      }),
      downloadArtifact: async (_jid, destPath) => {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.copyFileSync(bgmSrc, destPath);
        return { path: destPath, bytes: fs.statSync(destPath).size, sha256: "x", mimeType: "audio/wav" };
      },
      cancelJob: async () => ({ ok: true }),
    }),
  });
  t.after(() => runner.shutdown());

  const wf = workflowStore.saveWorkflow({
    name: "Wired BGM Fingerprint Test",
    nodes: [
      {
        id: "vin",
        type: "video_input",
        position: { x: 0, y: 0 },
        data: { config: { videoPath: clip1, precompress: false, targetResolution: "original" } },
      },
      {
        id: "bgm",
        type: "bgm_gen",
        position: { x: 0, y: 120 },
        data: { config: { prompt: "synth", durationSec: 10 } },
      },
      {
        id: "cat",
        type: "video_concat",
        position: { x: 240, y: 60 },
        data: {
          config: {
            slots: ["clip_1", "clip_2"],
            bgmPath: "",
            bgmVolume: 0.25,
            muteOriginalAudio: false,
            bgmFadeOut: 1.0,
          },
        },
      },
    ],
    edges: [
      { id: "e1", source: "vin", sourceHandle: "video", target: "cat", targetHandle: "clip_1" },
      { id: "e2", source: "bgm", sourceHandle: "audio", target: "cat", targetHandle: "bgm" },
    ],
  });

  const r1 = runner.startRun({ workflowId: wf.id });
  const w1 = await runner.waitForRun(r1.run.id, 5000);
  assert.equal(w1.run.status, "completed");
  assert.equal(concatCalls.length, 1);
  assert.equal(concatCalls[0].bgmVolume, 0.25);

  // Update bgmVolume & bgmFadeOut on video_concat while bgmPath remains "" and bgm port is wired
  workflowStore.saveWorkflow({
    id: wf.id,
    name: wf.name,
    nodes: wf.nodes.map((n) =>
      n.id === "cat"
        ? { ...n, data: { ...n.data, config: { ...n.data.config, bgmVolume: 0.95, bgmFadeOut: 3.0 } } }
        : n
    ),
    edges: wf.edges,
  });

  const r2 = runner.startRun({ workflowId: wf.id });
  const w2 = await runner.waitForRun(r2.run.id, 5000);
  assert.equal(w2.run.status, "completed");
  assert.notEqual(
    w2.run.nodeStates.cat.fingerprint,
    w1.run.nodeStates.cat.fingerprint,
    "video_concat fingerprint must change when bgmVolume/bgmFadeOut changes with wired BGM"
  );
  assert.equal(w2.run.nodeStates.cat.cached, false);
  assert.equal(concatCalls.length, 2);
  assert.equal(concatCalls[1].bgmVolume, 0.95);
  assert.equal(concatCalls[1].bgmFadeOut, 3.0);
});

test("BUG-6 regression: isSafeLocalStreamUrl & resolvePlayableAudioSrc must accept LocalMediaServer streamUrls when path contains spaces", async (t) => {
  const baseDir = makeTempDir("gf-space-");
  const spaceDataDir = path.join(baseDir, "My Flow Data");
  t.after(() => fs.rmSync(baseDir, { recursive: true, force: true }));

  const store = new FlowStore(spaceDataDir);
  const workflowStore = new FlowWorkflowStore(spaceDataDir);
  const mediaServer = new LocalMediaServer({
    store,
    allowPathCheck: (p) => workflowStore.isRecordedWorkflowMedia(p),
  });
  await mediaServer.start();
  t.after(() => mediaServer.close());

  const audioFile = path.join(workflowStore.workflowRemoteDir, "bgm track 1.wav");
  fs.writeFileSync(audioFile, Buffer.from("RIFF....WAVEfmt "));
  const streamUrl = mediaServer.buildMediaUrl(audioFile);
  assert.ok(streamUrl && streamUrl.includes("+"), "URLSearchParams encodes spaces as +");

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const studioUtilsPath = path.resolve(__dirname, "../ui/src/lib/studio-utils.ts");
  const built = esbuild.buildSync({
    entryPoints: [studioUtilsPath],
    bundle: true,
    format: "esm",
    platform: "neutral",
    write: false,
  });
  const tmpJs = path.join(baseDir, "studio-utils.mjs");
  fs.writeFileSync(tmpJs, built.outputFiles[0].text, "utf8");
  const studioUtils = await import(`file://${tmpJs}`);

  assert.equal(
    studioUtils.isSafeLocalStreamUrl(streamUrl),
    true,
    `isSafeLocalStreamUrl rejected LocalMediaServer URL with spaces: ${streamUrl}`
  );
  assert.equal(
    studioUtils.resolvePlayableAudioSrc({ previewable: true, streamUrl, dataUrl: null }),
    streamUrl
  );
});

test("Gate2 probe: RemoteWorkerClient submitJob AbortSignal mid-upload & video_concat wired BGM overrides stale cfg.bgmPath", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 1. Real HTTP server: abort submitJob while streaming multipart payload
  const srv = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/v1/jobs") {
      req.on("data", () => {});
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => srv.close());
  const port = srv.address().port;

  const bigFile = path.join(dir, "upload.mp4");
  fs.writeFileSync(bigFile, Buffer.alloc(2 * 1024 * 1024, 0x55));
  const client = new RemoteWorkerClient({ url: `http://127.0.0.1:${port}`, token: "tok_abort_probe" });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 10);

  await assert.rejects(
    () =>
      client.submitJob({
        taskType: "video_upscale",
        params: { scale: 2 },
        files: { inputVideo: bigFile },
        signal: ac.signal,
      }),
    (err) => err instanceof FlowStoreError && err.code === "CANCELLED"
  );

  // 2. video_concat: wired BGM overrides non-existent cfg.bgmPath & 1 silent video + shorter BGM succeeds with ffmpeg
  const ffmpegBin = resolveFfmpegBinary();
  const silentClip = path.join(dir, "silent.mp4");
  const bgmWav = path.join(dir, "bgm_short.wav");
  execFileSync(
    ffmpegBin,
    ["-y", "-f", "lavfi", "-i", "color=c=black:s=320x240:d=0.6:r=24", "-c:v", "libx264", "-pix_fmt", "yuv420p", silentClip],
    { stdio: "pipe", timeout: 20000 }
  );
  execFileSync(
    ffmpegBin,
    ["-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000:duration=0.3", bgmWav],
    { stdio: "pipe", timeout: 15000 }
  );

  const outSilentMix = path.join(dir, "out_silent_mix.mp4");
  const mixRes = await concatVideos({
    videoPaths: [silentClip],
    bgmPath: bgmWav,
    bgmVolume: 0.5,
    bgmFadeOut: 0.2,
    outputPath: outSilentMix,
  });
  assert.equal(mixRes.clipCount, 1);
  assert.ok(fs.existsSync(outSilentMix) && fs.statSync(outSilentMix).size > 1000);

  const store = new FlowStore(dir);
  const workflowStore = new FlowWorkflowStore(dir);
  const jobRunner = new FlowJobRunner({ store, executor: async () => ({ outputPaths: [] }) });
  t.after(() => jobRunner.shutdown());

  store.updateSettings({ remoteWorkerUrl: "http://127.0.0.1:8788", remoteWorkerToken: "tok_cat" });
  const runner = new FlowWorkflowRunner({
    store,
    workflowStore,
    jobRunner,
    remoteWorkerClientFactory: () => ({
      healthCheck: async () => ({ ok: true, gpuName: "NVIDIA L4", capabilities: ["bgm_gen"] }),
      submitJob: async () => ({ jobId: "rj_bgm_override", status: "queued" }),
      pollJobUntilDone: async () => ({
        jobId: "rj_bgm_override",
        status: "completed",
        runtimeSec: 1,
        outputMeta: { filename: "bgm.wav", mimeType: "audio/wav" },
      }),
      downloadArtifact: async (_jid, destPath) => {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.copyFileSync(bgmWav, destPath);
        return { path: destPath, bytes: fs.statSync(destPath).size, sha256: "x", mimeType: "audio/wav" };
      },
      cancelJob: async () => ({ ok: true }),
    }),
  });
  t.after(() => runner.shutdown());

  const wf = workflowStore.saveWorkflow({
    name: "Wired BGM Override Stale Path",
    nodes: [
      { id: "vin", type: "video_input", position: { x: 0, y: 0 }, data: { config: { videoPath: silentClip, precompress: false, targetResolution: "original" } } },
      { id: "bgm", type: "bgm_gen", position: { x: 0, y: 120 }, data: { config: { prompt: "ambient", durationSec: 10 } } },
      {
        id: "cat",
        type: "video_concat",
        position: { x: 240, y: 60 },
        data: {
          config: {
            slots: ["clip_1", "clip_2"],
            bgmPath: path.join(dir, "does-not-exist-bgm.mp3"),
            bgmVolume: 0.4,
            muteOriginalAudio: false,
            bgmFadeOut: 0.2,
          },
        },
      },
    ],
    edges: [
      { id: "e1", source: "vin", sourceHandle: "video", target: "cat", targetHandle: "clip_1" },
      { id: "e2", source: "bgm", sourceHandle: "audio", target: "cat", targetHandle: "bgm" },
    ],
  });
  const { run } = runner.startRun({ workflowId: wf.id });
  const done = await runner.waitForRun(run.id, 10000);
  assert.equal(done.run.status, "completed", done.run.error);
  assert.ok(fs.existsSync(done.run.nodeStates.cat.outputs.video));

  // 3. isRecordedWorkflowMedia rejects symlinked subdir & internal symlinks inside workflow-remote/
  const outsideDir = makeTempDir("gf-outside-");
  t.after(() => fs.rmSync(outsideDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outsideDir, "secret.mp4"), "secret");
  fs.symlinkSync(outsideDir, path.join(workflowStore.workflowRemoteDir, "linked_subdir"));
  assert.equal(
    workflowStore.isRecordedWorkflowMedia(
      path.join(workflowStore.workflowRemoteDir, "linked_subdir", "secret.mp4")
    ),
    false
  );
  const realRemote = path.join(workflowStore.workflowRemoteDir, "real_artifact.mp4");
  fs.writeFileSync(realRemote, "ok");
  const internalLink = path.join(workflowStore.workflowRemoteDir, "internal_alias.mp4");
  fs.symlinkSync(realRemote, internalLink);
  assert.equal(workflowStore.isRecordedWorkflowMedia(realRemote), true);
  assert.equal(workflowStore.isRecordedWorkflowMedia(internalLink), false);
});
