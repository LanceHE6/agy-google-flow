import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { FlowStore, FlowStoreError, estimateJobCredits } from "../server/store.mjs";
import { detectBillingOrUpgradePrompt } from "../server/flow-driver.mjs";
import { FlowJobRunner } from "../server/job-runner.mjs";
import { CLOUDFLARE_MAX_UPLOAD_BYTES } from "../server/remote-worker.mjs";
import {
  concatVideos,
  detectMotionCurve,
  extractLastVideoFrame,
  parseMotionCurveFromFfmpegOutput,
  planVideoSegments,
  precompressVideo,
  resolveFfmpegBinary,
} from "../server/video-concat.mjs";
import { getPresetById } from "../server/workflow-presets.mjs";
import { FlowWorkflowRunner } from "../server/workflow-runner.mjs";
import {
  NODE_TYPES,
  PORT_COLORS,
  PORT_TYPES,
  projectSanitizedWorkflowForExport,
  validateWorkflowGraph,
} from "../server/workflow-schemas.mjs";
import { FlowWorkflowStore } from "../server/workflow-store.mjs";

function makeTempDir(prefix = "gf-wf-remote-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createSyntheticMp4(filePath, { width = 320, height = 240, duration = 0.8, color = "blue" } = {}) {
  const ffmpegBin = resolveFfmpegBinary();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync(
    ffmpegBin,
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=${color}:s=${width}x${height}:d=${duration}`,
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=440:duration=${duration}`,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      filePath,
    ],
    { stdio: "pipe", timeout: 20000 }
  );
}

function createSyntheticWav(filePath, duration = 0.8) {
  const ffmpegBin = resolveFfmpegBinary();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync(
    ffmpegBin,
    ["-y", "-f", "lavfi", "-i", `sine=frequency=330:sample_rate=16000:duration=${duration}`, filePath],
    { stdio: "pipe", timeout: 15000 }
  );
}

function setupRunnerEnv(t, { remoteWorkerClientFactory, videoPrecompressor, videoConcatenator, executor } = {}) {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  store.selectProject("proj_remote_1", "Remote GPU Project");
  store.updateSettings({
    remoteWorkerUrl: "http://127.0.0.1:8788",
    remoteWorkerToken: "tok_test_remote_1234",
  });
  const workflowStore = new FlowWorkflowStore(dir);

  const jobCalls = [];
  const jobRunner = new FlowJobRunner({
    store,
    executor:
      executor ||
      (async ({ job }) => {
        jobCalls.push(job);
        const p = path.join(dir, "outputs", `${job.id}.png`);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, Buffer.from(`mock-${job.id}`));
        return { outputPaths: [p], mediaIds: [`m_${job.id}`], creditsCost: 10 };
      }),
  });
  t.after(() => jobRunner.shutdown());

  const precompressCalls = [];
  const defaultPrecompressor = async ({ inputPath, outputPath, targetResolution, maxFps }) => {
    precompressCalls.push({ inputPath, outputPath, targetResolution, maxFps });
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, Buffer.from(`precompressed:${targetResolution}:${maxFps}:${path.basename(inputPath)}`));
    return {
      outputPath,
      originalBytes: fs.statSync(inputPath).size,
      compressedBytes: fs.statSync(outputPath).size,
      targetResolution,
      maxFps,
    };
  };

  const concatCalls = [];
  const defaultConcat = async (opts) => {
    concatCalls.push(opts);
    fs.mkdirSync(path.dirname(opts.outputPath), { recursive: true });
    fs.writeFileSync(opts.outputPath, Buffer.from(`concat:${opts.videoPaths.length}:${opts.bgmPath || ""}`));
    return {
      outputPath: opts.outputPath,
      engine: "mock-concat",
      clipCount: opts.videoPaths.length,
      transition: opts.transition || "none",
    };
  };

  const runner = new FlowWorkflowRunner({
    store,
    workflowStore,
    jobRunner,
    videoPrecompressor: videoPrecompressor || defaultPrecompressor,
    videoConcatenator: videoConcatenator || defaultConcat,
    remoteWorkerClientFactory,
  });
  t.after(() => runner.shutdown());

  return { dir, store, workflowStore, jobRunner, runner, jobCalls, precompressCalls, concatCalls };
}

test("Flow workflow budget guards: maxCreditsPerRun preflight, minCreditsReserve fuse, and detectBillingOrUpgradePrompt zero click", async (t) => {
  const { store, workflowStore, runner, jobCalls } = setupRunnerEnv(t);

  // Two uncached video_gen nodes (Omni 1.2 Flash, 720p, 8s, count 4: 4*8*4 = 128 credits each -> 256 total)
  const wf = workflowStore.saveWorkflow({
    name: "Budget Guard Workflow",
    nodes: [
      { id: "p1", type: "prompt", position: { x: 0, y: 0 }, data: { config: { text: "shot 1" } } },
      {
        id: "v1",
        type: "video_gen",
        position: { x: 200, y: 0 },
        data: { config: { prompt: "", videoMode: "frames", model: "Omni 1.2 Flash", aspectRatio: "16:9", resolution: "720p", duration: 8, count: 4 } },
      },
      {
        id: "v2",
        type: "video_gen",
        position: { x: 200, y: 150 },
        data: { config: { prompt: "", videoMode: "frames", model: "Omni 1.2 Flash", aspectRatio: "16:9", resolution: "720p", duration: 8, count: 4 } },
      },
      { id: "out", type: "output", position: { x: 450, y: 0 }, data: { config: { label: "out" } } },
    ],
    edges: [
      { id: "e1", source: "p1", sourceHandle: "out", target: "v1", targetHandle: "prompt" },
      { id: "e2", source: "p1", sourceHandle: "out", target: "v2", targetHandle: "prompt" },
      { id: "e3", source: "v1", sourceHandle: "video", target: "out", targetHandle: "media" },
    ],
  });

  assert.equal(
    estimateJobCredits({ mode: "video", model: "Omni 1.2 Flash", resolution: "720p", duration: 8, count: 4 }),
    128
  );
  store.updateSettings({ maxCreditsPerRun: 150, minCreditsReserve: 50 });

  const { run: capRun } = runner.startRun({ workflowId: wf.id });
  const capRes = await runner.waitForRun(capRun.id, { timeoutMs: 5000 });
  assert.equal(capRes.run.status, "failed");
  assert.equal(capRes.run.errorCode, "CREDIT_CAP_EXCEEDED");
  assert.equal(jobCalls.length, 0, "Preflight CREDIT_CAP_EXCEEDED must block before any job runs");

  // Raise maxCreditsPerRun, set account credits below minCreditsReserve
  store.updateSettings({ maxCreditsPerRun: 500, minCreditsReserve: 50 });
  store.updateAccount({ credits: 40 });
  const { run: resRun } = runner.startRun({ workflowId: wf.id });
  const resOut = await runner.waitForRun(resRun.id, { timeoutMs: 5000 });
  assert.equal(resOut.run.status, "failed");
  assert.equal(resOut.run.errorCode, "CREDIT_RESERVE_REACHED");
  assert.equal(jobCalls.length, 0, "minCreditsReserve must block before job submission");

  // detectBillingOrUpgradePrompt strictly read-only (never clicks)
  const mockBillingPage = {
    locator() {
      return {
        allInnerTexts: async () => ["You are out of credits. Buy credits to continue."],
        click: async () => {
          throw new Error("Must never click billing CTA");
        },
      };
    },
  };
  const billingHit = await detectBillingOrUpgradePrompt(mockBillingPage);
  assert.equal(billingHit.detected, true);
  assert.match(billingHit.reason, /out of credits|buy credits/i);

  const cleanPage = {
    locator() {
      return {
        allInnerTexts: async () => ["Veo 3.1 - Fast · 20 credits"],
      };
    },
  };
  const cleanHit = await detectBillingOrUpgradePrompt(cleanPage);
  assert.equal(cleanHit.detected, false);
});

test("Workflow schemas & video_concat support audio port (#ec4899), all 7 new nodes, and 1-video + BGM mixing", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.ok(PORT_TYPES.includes("audio"));
  assert.equal(PORT_COLORS.audio, "#ec4899");
  for (const nt of [
    "bgm_gen",
    "video_upscale",
    "video_input",
    "motion_transfer",
    "sfx_gen",
    "tts_lipsync",
    "video_matting",
  ]) {
    assert.ok(NODE_TYPES.includes(nt), `Missing NODE_TYPES entry: ${nt}`);
  }

  const clip1 = path.join(dir, "clip1.mp4");
  const bgm = path.join(dir, "bgm.wav");
  createSyntheticMp4(clip1, { width: 320, height: 240, duration: 0.7 });
  createSyntheticWav(bgm, 0.7);

  // 1-video without BGM and without muteOriginalAudio must still be rejected
  await assert.rejects(
    () => concatVideos({ videoPaths: [clip1], outputPath: path.join(dir, "fail.mp4") }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // 1-video + BGM succeeds cleanly with bundled ffmpeg
  const outWithBgm = path.join(dir, "single_with_bgm.mp4");
  const resBgm = await concatVideos({
    videoPaths: [clip1],
    bgmPath: bgm,
    bgmVolume: 0.5,
    bgmFadeOut: 0.2,
    outputPath: outWithBgm,
  });
  assert.equal(resBgm.clipCount, 1);
  assert.ok(fs.existsSync(outWithBgm) && fs.statSync(outWithBgm).size > 0);

  // 1-video + muteOriginalAudio succeeds cleanly
  const outMuted = path.join(dir, "single_muted.mp4");
  const resMuted = await concatVideos({
    videoPaths: [clip1],
    muteOriginalAudio: true,
    outputPath: outMuted,
  });
  assert.equal(resMuted.clipCount, 1);
  assert.ok(fs.existsSync(outMuted) && fs.statSync(outMuted).size > 0);

  // precompressVideo produces valid compressed 480p mp4
  const hdClip = path.join(dir, "hd720.mp4");
  const preOut = path.join(dir, "pre480.mp4");
  createSyntheticMp4(hdClip, { width: 1280, height: 720, duration: 0.6, color: "green" });
  const preRes = await precompressVideo({
    inputPath: hdClip,
    outputPath: preOut,
    targetResolution: "480p",
    maxFps: 24,
  });
  assert.equal(preRes.outputPath, preOut);
  assert.ok(preRes.compressedBytes > 0);
});

test("FlowWorkflowRunner executes all 6 remote GPU nodes, video_input precompression + skip double precompress, video_matting mask, and releaseGpuAfterRun", async (t) => {
  const submittedJobs = [];
  let shutdownCalls = 0;

  const mockFactory = () => ({
    healthCheck: async () => ({
      ok: true,
      gpuName: "NVIDIA L4",
      vramTotalGb: 24,
      vramFreeGb: 20,
      uptimeSec: 60,
      idleTimeoutSec: 900,
      idleRemainingSec: 840,
      maxSessionSec: 3600,
      capabilities: [
        "bgm_gen",
        "video_upscale",
        "motion_transfer",
        "sfx_gen",
        "tts_lipsync",
        "video_matting",
      ],
      activeJobId: null,
    }),
    submitJob: async ({ taskType, idempotencyKey, params, files }) => {
      const jobId = `rj_${submittedJobs.length + 1}_${taskType}`;
      submittedJobs.push({ jobId, taskType, idempotencyKey, params, files });
      return { jobId, status: "queued", deduplicated: false };
    },
    pollJobUntilDone: async (jobId, { onProgress }) => {
      onProgress?.({ progress: 60, message: "Halfway", status: "running", runtimeSec: 3.5 });
      const isAudio = jobId.includes("bgm_gen") || jobId.includes("sfx_gen");
      const isMatting = jobId.includes("video_matting");
      return {
        jobId,
        status: "completed",
        progress: 100,
        message: "Done",
        runtimeSec: 12,
        outputMeta: {
          filename: isAudio ? "out.wav" : "out.mp4",
          mimeType: isAudio ? "audio/wav" : "video/mp4",
          sha256: crypto.createHash("sha256").update(`primary:${jobId}`).digest("hex"),
          ...(isMatting
            ? {
                hasMask: true,
                maskFilename: "mask.mp4",
                maskMimeType: "video/mp4",
                maskSha256: crypto.createHash("sha256").update(`mask:${jobId}`).digest("hex"),
              }
            : {}),
        },
      };
    },
    downloadArtifact: async (jobId, destPath, { kind = "primary" } = {}) => {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      const payload = Buffer.from(`${kind}:${jobId}`);
      fs.writeFileSync(destPath, payload);
      return {
        path: destPath,
        bytes: payload.length,
        sha256: crypto.createHash("sha256").update(payload).digest("hex"),
        mimeType: destPath.endsWith(".wav") ? "audio/wav" : "video/mp4",
      };
    },
    cancelJob: async () => ({ ok: true }),
    getJob: async () => ({ status: "completed", runtimeSec: 12 }),
    shutdown: async () => {
      shutdownCalls += 1;
      return { ok: true, shuttingDown: true };
    },
  });

  const { dir, store, workflowStore, runner, precompressCalls, concatCalls } = setupRunnerEnv(t, {
    remoteWorkerClientFactory: mockFactory,
  });

  store.updateSettings({ remoteWorkerReleaseAfterRun: true });

  const charPng = path.join(dir, "char.png");
  const rawVideo = path.join(dir, "dance.mp4");
  const refWav = path.join(dir, "voice.wav");
  fs.writeFileSync(charPng, Buffer.from("png-char"));
  fs.writeFileSync(rawVideo, Buffer.from("mp4-dance-v1"));
  fs.writeFileSync(refWav, Buffer.from("wav-voice"));

  const wf = workflowStore.saveWorkflow({
    name: "Full Remote GPU Pipeline",
    nodes: [
      { id: "m_char", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [charPng], mode: "list" } } },
      { id: "v_in", type: "video_input", position: { x: 0, y: 120 }, data: { config: { videoPath: rawVideo, precompress: true, targetResolution: "480p", maxFps: 24 } } },
      { id: "mt", type: "motion_transfer", position: { x: 240, y: 60 }, data: { config: { mode: "move", resolution: "480p", steps: 16, precompress: true } } },
      { id: "up", type: "video_upscale", position: { x: 460, y: 60 }, data: { config: { scale: 2, targetFps: "60", denoise: 0.3 } } },
      { id: "mat", type: "video_matting", position: { x: 680, y: 60 }, data: { config: { mode: "matting", backgroundColor: "green", refineEdges: true } } },
      { id: "p_bgm", type: "prompt", position: { x: 0, y: 260 }, data: { config: { text: "epic synth" } } },
      { id: "bgm", type: "bgm_gen", position: { x: 240, y: 260 }, data: { config: { durationSec: 15, instrumental: true } } },
      { id: "sfx", type: "sfx_gen", position: { x: 460, y: 260 }, data: { config: { prompt: "footsteps", alignment: "frame_sync" } } },
      { id: "lip", type: "tts_lipsync", position: { x: 680, y: 260 }, data: { config: { text: "Hello", refAudioPath: refWav } } },
      { id: "cat", type: "video_concat", position: { x: 900, y: 120 }, data: { config: { slots: ["clip_1", "clip_2"], bgmVolume: 0.4 } } },
      { id: "out", type: "output", position: { x: 1120, y: 120 }, data: { config: { label: "Final" } } },
      { id: "out_sfx", type: "output", position: { x: 700, y: 380 }, data: { config: { label: "SFX" } } },
    ],
    edges: [
      { id: "e1", source: "m_char", sourceHandle: "image", target: "mt", targetHandle: "character" },
      { id: "e2", source: "v_in", sourceHandle: "video", target: "mt", targetHandle: "drivingVideo" },
      { id: "e3", source: "mt", sourceHandle: "video", target: "up", targetHandle: "video" },
      { id: "e4", source: "up", sourceHandle: "video", target: "mat", targetHandle: "video" },
      { id: "e5", source: "p_bgm", sourceHandle: "out", target: "bgm", targetHandle: "prompt" },
      { id: "e6", source: "mt", sourceHandle: "video", target: "sfx", targetHandle: "video" },
      { id: "e7", source: "mat", sourceHandle: "video", target: "lip", targetHandle: "video" },
      { id: "e8", source: "lip", sourceHandle: "video", target: "cat", targetHandle: "clip_1" },
      { id: "e9", source: "mat", sourceHandle: "mask", target: "cat", targetHandle: "clip_2" },
      { id: "e10", source: "bgm", sourceHandle: "audio", target: "cat", targetHandle: "bgm" },
      { id: "e11", source: "cat", sourceHandle: "video", target: "out", targetHandle: "media" },
      { id: "e12", source: "sfx", sourceHandle: "audio", target: "out_sfx", targetHandle: "media" },
    ],
  });

  const { run } = runner.startRun({ workflowId: wf.id });
  const waited = await runner.waitForRun(run.id, { timeoutMs: 10000 });
  assert.equal(waited.run.status, "completed", waited.run.error);

  // video_input precompressed once; motion_transfer skipped double precompression because file was in workflowPrecompressedDir
  assert.equal(precompressCalls.length, 1);
  assert.ok(
    precompressCalls[0].outputPath.startsWith(workflowStore.workflowPrecompressedDir + path.sep)
  );

  // All 6 remote tasks submitted with expected multipart field mappings
  const byType = new Map(submittedJobs.map((j) => [j.taskType, j]));
  assert.deepEqual([...byType.keys()].sort(), [
    "bgm_gen",
    "motion_transfer",
    "sfx_gen",
    "tts_lipsync",
    "video_matting",
    "video_upscale",
  ]);
  assert.ok(byType.get("motion_transfer").files.drivingVideo.startsWith(workflowStore.workflowPrecompressedDir));
  assert.equal(byType.get("tts_lipsync").files.refAudio, refWav);

  // video_matting downloaded both primary video and ?kind=mask into workflow-remote/
  const matOut = waited.run.nodeStates.mat.outputs;
  assert.ok(matOut.video.startsWith(workflowStore.workflowRemoteDir + path.sep));
  assert.ok(matOut.mask.startsWith(workflowStore.workflowRemoteDir + path.sep));
  assert.equal(fs.existsSync(matOut.video), true);
  assert.equal(fs.existsSync(matOut.mask), true);

  // isRecordedWorkflowMedia allows workflow-remote/ artifacts & precompressed/ video, rejects symlinks & non-media
  assert.equal(workflowStore.isRecordedWorkflowMedia(matOut.video), true);
  assert.equal(workflowStore.isRecordedWorkflowMedia(waited.run.nodeStates.bgm.outputs.audio), true);
  assert.equal(workflowStore.isRecordedWorkflowMedia(waited.run.nodeStates.v_in.outputs.video), true);
  const badRemoteTxt = path.join(workflowStore.workflowRemoteDir, "bad.txt");
  fs.writeFileSync(badRemoteTxt, "no");
  assert.equal(workflowStore.isRecordedWorkflowMedia(badRemoteTxt), false);
  const outsideImg = path.join(dir, "outside.png");
  fs.writeFileSync(outsideImg, "outside");
  const escapeLink = path.join(workflowStore.workflowRemoteDir, "escape.png");
  fs.symlinkSync(outsideImg, escapeLink);
  assert.equal(workflowStore.isRecordedWorkflowMedia(escapeLink), false);

  // video_concat received wired BGM path; output_sfx received audio mediaType
  assert.equal(concatCalls.length, 1);
  assert.equal(concatCalls[0].bgmPath, waited.run.nodeStates.bgm.outputs.audio);
  assert.equal(waited.run.nodeStates.out_sfx.outputs.mediaType, "audio");

  // CU ledger recorded 6 * 12s = 72s on L4 (5 CU/h -> ~0.1 CU)
  const ledger = store.getRemoteLedger();
  assert.equal(ledger.totalRuntimeSec, 72);
  assert.ok(Math.abs(ledger.estimatedCuUsed - 0.1) < 0.001, `Expected ~0.1 CU, got ${ledger.estimatedCuUsed}`);

  // releaseGpuAfterRun triggered shutdown() once in finally
  assert.equal(shutdownCalls, 1);
  assert.ok(ledger.lastShutdownAt);

  // Overwriting rawVideo at same path changes size/mtime -> invalidates video_input cache & re-precompresses
  fs.writeFileSync(rawVideo, Buffer.from("mp4-dance-v2-longer-payload"));
  const { run: run2 } = runner.startRun({ workflowId: wf.id });
  const waited2 = await runner.waitForRun(run2.id, { timeoutMs: 10000 });
  assert.equal(waited2.run.status, "completed");
  assert.equal(precompressCalls.length, 2);
  assert.equal(waited2.run.nodeStates.v_in.cached, false);
});

test("Remote payload > 95 MiB on non-loopback URL throws REMOTE_PAYLOAD_TOO_LARGE before healthCheck/submitJob", async (t) => {
  let healthCalls = 0;
  let submitCalls = 0;

  const { dir, store, workflowStore, runner } = setupRunnerEnv(t, {
    remoteWorkerClientFactory: () => ({
      healthCheck: async () => {
        healthCalls += 1;
        return { ok: true, gpuName: "NVIDIA L4", capabilities: ["video_upscale"] };
      },
      submitJob: async () => {
        submitCalls += 1;
        return { jobId: "never" };
      },
    }),
  });

  store.updateSettings({ remoteWorkerUrl: "https://remote-demo.trycloudflare.com" });

  // Create a 96 MiB sparse file so statSync.size > CLOUDFLARE_MAX_UPLOAD_BYTES with ~0 disk usage
  const hugeVideo = path.join(dir, "huge.mp4");
  const fd = fs.openSync(hugeVideo, "w");
  fs.ftruncateSync(fd, CLOUDFLARE_MAX_UPLOAD_BYTES + 1024 * 1024);
  fs.closeSync(fd);

  const wf = workflowStore.saveWorkflow({
    name: "Oversize Payload Test",
    nodes: [
      { id: "vin", type: "video_input", position: { x: 0, y: 0 }, data: { config: { videoPath: hugeVideo, precompress: false, targetResolution: "original" } } },
      { id: "up", type: "video_upscale", position: { x: 200, y: 0 }, data: { config: { scale: 2 } } },
    ],
    edges: [{ id: "e1", source: "vin", sourceHandle: "video", target: "up", targetHandle: "video" }],
  });

  const { run } = runner.startRun({ workflowId: wf.id });
  const waited = await runner.waitForRun(run.id, { timeoutMs: 5000 });
  assert.equal(waited.run.status, "failed");
  assert.equal(waited.run.errorCode, "REMOTE_PAYLOAD_TOO_LARGE");
  assert.equal(healthCalls, 0);
  assert.equal(submitCalls, 0);
});

test("idempotencyKey force bypass, post-submit AbortSignal cancel race, and onProgress terminal-run guard", async (t) => {
  const seenKeys = [];
  let cancelledJobs = [];
  let capturedOnProgress = null;
  let pollCalls = 0;

  let mode = "normal"; // "normal" | "post_submit_abort" | "mid_poll_abort"
  let currentRunId = "";

  const mockFactory = () => ({
    healthCheck: async () => ({
      ok: true,
      gpuName: "Tesla T4",
      capabilities: ["bgm_gen"],
    }),
    submitJob: async ({ idempotencyKey }) => {
      seenKeys.push(idempotencyKey);
      const jobId = `rj_${seenKeys.length}`;
      if (mode === "post_submit_abort") {
        // Simulate caller cancelling right as submitJob resolves
        runner.cancelRun(currentRunId);
      }
      return { jobId, status: "queued", deduplicated: false };
    },
    pollJobUntilDone: async (jobId, { signal, onProgress }) => {
      pollCalls += 1;
      capturedOnProgress = onProgress;
      onProgress?.({ progress: 40, message: "Generating", status: "running", runtimeSec: 2 });
      if (mode === "mid_poll_abort") {
        runner.cancelRun(currentRunId);
        await new Promise((resolve) => setTimeout(resolve, 30));
        if (signal.aborted) {
          const err = new FlowStoreError("CANCELLED", "工作流已取消");
          throw err;
        }
      }
      return {
        jobId,
        status: "completed",
        progress: 100,
        runtimeSec: 4,
        outputMeta: { filename: "out.wav", mimeType: "audio/wav" },
      };
    },
    downloadArtifact: async (_jobId, destPath) => {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, Buffer.from("wav-bytes"));
      return { path: destPath, bytes: 9, sha256: "abc", mimeType: "audio/wav" };
    },
    cancelJob: async (jobId) => {
      cancelledJobs.push(jobId);
      return { ok: true, cancelled: true, runtimeSec: 2 };
    },
    getJob: async () => ({ status: "cancelled", runtimeSec: 2 }),
    shutdown: async () => ({ ok: true }),
  });

  const { workflowStore, runner } = setupRunnerEnv(t, {
    remoteWorkerClientFactory: mockFactory,
  });

  const wf = workflowStore.saveWorkflow({
    name: "Idempotency & Cancel Race",
    nodes: [
      { id: "bgm", type: "bgm_gen", position: { x: 0, y: 0 }, data: { config: { prompt: "ambient", durationSec: 10 } } },
    ],
    edges: [],
  });

  // 1. Normal run -> plain fingerprint
  const r1 = runner.startRun({ workflowId: wf.id });
  const w1 = await runner.waitForRun(r1.run.id, { timeoutMs: 5000 });
  assert.equal(w1.run.status, "completed");
  assert.equal(seenKeys.length, 1);
  assert.ok(!seenKeys[0].includes(":force:"));

  // Verify onProgress ignores updates once run is already terminal
  capturedOnProgress({ progress: 12, message: "Late progress" });
  const afterLate = workflowStore.getRun(r1.run.id);
  assert.equal(afterLate.status, "completed");
  assert.equal(afterLate.nodeStates.bgm.progress, 100);

  // 2. Force run -> namespaced :force:<runId>
  const r2 = runner.startRun({ workflowId: wf.id, force: true });
  const w2 = await runner.waitForRun(r2.run.id, { timeoutMs: 5000 });
  assert.equal(w2.run.status, "completed");
  assert.equal(seenKeys.length, 2);
  assert.equal(seenKeys[1], `${w2.run.nodeStates.bgm.fingerprint}:force:${r2.run.id}`);

  // 3. Post-submit cancel race: cancelJob called immediately and pollJobUntilDone never invoked
  const pollsBefore = pollCalls;
  mode = "post_submit_abort";
  const r3 = runner.startRun({ workflowId: wf.id, force: true });
  currentRunId = r3.run.id;
  const w3 = await runner.waitForRun(r3.run.id, { timeoutMs: 5000 });
  assert.equal(w3.run.status, "cancelled");
  assert.equal(pollCalls, pollsBefore, "Post-submit aborted run must not start polling");
  assert.ok(cancelledJobs.includes("rj_3"));

  // 4. Mid-poll cancel invokes cancelJob and marks cancelled
  mode = "mid_poll_abort";
  const r4 = runner.startRun({ workflowId: wf.id, force: true });
  currentRunId = r4.run.id;
  const w4 = await runner.waitForRun(r4.run.id, { timeoutMs: 5000 });
  assert.equal(w4.run.status, "cancelled");
  assert.ok(cancelledJobs.includes("rj_4"));
});

test("preset_mmd_motion_bgm passes DAG validation & projectSanitizedWorkflowForExport strips video_input/tts_lipsync paths and worker secrets", () => {
  const preset = getPresetById("preset_mmd_motion_bgm");
  assert.ok(preset, "preset_mmd_motion_bgm must exist");
  assert.equal(preset.isPreset, true);
  const g = validateWorkflowGraph(preset);
  assert.ok(g.topoOrder.includes("drv_vid"));
  assert.ok(g.topoOrder.includes("motion_1"));
  assert.ok(g.topoOrder.includes("bgm_1"));
  assert.ok(g.topoOrder.includes("concat_1"));

  const sanitized = projectSanitizedWorkflowForExport({
    id: "wf_export_remote_1",
    name: "Remote Export",
    description: "test",
    isPreset: false,
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    remoteWorkerUrl: "https://secret.trycloudflare.com",
    remoteWorkerToken: "tok_never_export",
    nodes: [
      { id: "vin", type: "video_input", position: { x: 0, y: 0 }, data: { config: { videoPath: "/Users/alice/dance.mp4", precompress: true, targetResolution: "480p", maxFps: 24 } } },
      { id: "lip", type: "tts_lipsync", position: { x: 200, y: 0 }, data: { config: { text: "hi", refAudioPath: "C:\\Users\\alice\\voice.wav" } } },
      { id: "cat", type: "video_concat", position: { x: 400, y: 0 }, data: { config: { slots: ["clip_1", "clip_2"], bgmPath: "/tmp/bgm.mp3" } } },
    ],
    edges: [],
  });

  const wfOut = sanitized.workflow;
  const vin = wfOut.nodes.find((n) => n.id === "vin");
  const lip = wfOut.nodes.find((n) => n.id === "lip");
  const cat = wfOut.nodes.find((n) => n.id === "cat");
  assert.equal(vin.data.config.videoPath, "");
  assert.equal(vin.data.config.placeholderFilename, "dance.mp4");
  assert.equal(lip.data.config.refAudioPath, "");
  assert.equal(lip.data.config.refAudioPlaceholderFilename, "voice.wav");
  assert.equal(cat.data.config.bgmPath, "");
  assert.equal(cat.data.config.bgmPlaceholderFilename, "bgm.mp3");
  assert.equal("remoteWorkerUrl" in wfOut, false);
  assert.equal("remoteWorkerToken" in wfOut, false);
  assert.equal(JSON.stringify(sanitized).includes("tok_never_export"), false);
  assert.equal(JSON.stringify(sanitized).includes("secret.trycloudflare.com"), false);
});

test("waiting_worker lazy-start pause, resume after worker connects, and cancel from waiting_worker", async (t) => {
  const dataDir = makeTempDir("gf-wf-lazy-worker-");
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const store = new FlowStore(dataDir);
  const wfStore = new FlowWorkflowStore(dataDir);
  const jobRunner = new FlowJobRunner({ store, browserMgr: null });

  const fixtureWav = path.join(dataDir, "fixture.wav");
  createSyntheticWav(fixtureWav, 0.5);

  // 1. Unconfigured worker pauses cleanly at the first remote node (collecting remaining requiredCapabilities)
  const runnerNoFactory = new FlowWorkflowRunner({
    store,
    workflowStore: wfStore,
    jobRunner,
  });

  const wf = wfStore.saveWorkflow({
    name: "Lazy Start Worker Test",
    nodes: [
      { id: "p1", type: "prompt", position: { x: 0, y: 0 }, data: { config: { text: "cyberpunk synth" } } },
      { id: "bgm1", type: "bgm_gen", position: { x: 200, y: 0 }, data: { config: { prompt: "", durationSec: 10 } } },
      { id: "out1", type: "output", position: { x: 400, y: 0 }, data: { config: { label: "BGM" } } },
    ],
    edges: [
      { id: "e1", source: "p1", sourceHandle: "out", target: "bgm1", targetHandle: "prompt" },
      { id: "e2", source: "bgm1", sourceHandle: "audio", target: "out1", targetHandle: "media" },
    ],
  });

  const started = runnerNoFactory.startRun({ workflowId: wf.id });
  const waited = await runnerNoFactory.waitForRun(started.run.id, 5000);
  assert.equal(waited.run.status, "waiting_worker");
  assert.equal(waited.run.waitingNodeId, "bgm1");
  assert.equal(waited.run.nodeStates.p1.status, "completed");
  assert.equal(waited.run.nodeStates.bgm1.status, "waiting_worker");
  assert.deepEqual(waited.run.nodeStates.bgm1.outputs.requiredCapabilities, ["bgm_gen"]);
  assert.equal(waited.run.nodeStates.bgm1.outputs.reasonCode, "REMOTE_WORKER_NOT_CONFIGURED");
  assert.ok(String(waited.run.nodeStates.bgm1.outputs.colabNotebookUrl || "").includes("colab.research.google.com"));

  // Cancel from waiting_worker works cleanly
  const cancelled = runnerNoFactory.cancelRun(started.run.id, "取消等待 GPU");
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.run.status, "cancelled");
  assert.equal(cancelled.run.nodeStates.bgm1.status, "cancelled");

  // 2. Disconnected worker pauses as waiting_worker, then resumes to completion once worker is back online
  let workerOnline = false;
  let healthCalls = 0;
  const runnerWithFactory = new FlowWorkflowRunner({
    store,
    workflowStore: wfStore,
    jobRunner,
    remoteWorkerClientFactory: () => ({
      async healthCheck() {
        healthCalls += 1;
        if (!workerOnline) {
          throw new FlowStoreError("REMOTE_WORKER_DISCONNECTED", "Colab 会话已断开");
        }
        return {
          ok: true,
          gpuName: "NVIDIA L4",
          vramTotalGb: 22.5,
          vramFreeGb: 20.0,
          capabilities: ["bgm_gen"],
        };
      },
      async submitJob() {
        return { jobId: "rj_lazy_1", status: "queued" };
      },
      async pollJobUntilDone() {
        return { jobId: "rj_lazy_1", status: "completed", progress: 100, runtimeSec: 3.5 };
      },
      async downloadArtifact(_jobId, destPath) {
        fs.copyFileSync(fixtureWav, destPath);
        return { path: destPath, mimeType: "audio/wav", size: fs.statSync(destPath).size, sha256: "ok" };
      },
      async cancelJob() {
        return { ok: true, cancelled: true };
      },
      async shutdown() {
        return { ok: true, shuttingDown: true };
      },
    }),
  });

  const started2 = runnerWithFactory.startRun({ workflowId: wf.id });
  const waited2 = await runnerWithFactory.waitForRun(started2.run.id, 5000);
  assert.equal(waited2.run.status, "waiting_worker");
  assert.equal(waited2.run.nodeStates.bgm1.outputs.reasonCode, "REMOTE_WORKER_DISCONNECTED");
  assert.equal(healthCalls, 1);

  workerOnline = true;
  const resumed = runnerWithFactory.resumeRun({ runId: started2.run.id });
  const waited3 = await runnerWithFactory.waitForRun(resumed.run.id, 5000);
  assert.equal(waited3.run.status, "completed");
  assert.equal(waited3.run.nodeStates.bgm1.status, "completed");
  assert.equal(waited3.run.nodeStates.out1.status, "completed");
  assert.equal(waited3.run.nodeStates.out1.outputs.mediaType, "audio");
});

test("validateWorkflowGraph defers independent Remote GPU nodes behind Flow nodes and pauses on REMOTE_WORKER_TIMEOUT", async (t) => {
  const wfDef = {
    id: "wf_defer_remote",
    name: "Defer Remote Nodes",
    nodes: [
      { id: "bgm_prompt", type: "prompt", position: { x: 0, y: 0 }, data: { label: "BGM Prompt", config: { text: "calm piano" } } },
      { id: "bgm_node", type: "bgm_gen", position: { x: 200, y: 0 }, data: { label: "BGM", config: { prompt: "", duration: 10 } } },
      { id: "img_prompt", type: "prompt", position: { x: 0, y: 120 }, data: { label: "Img Prompt", config: { text: "cat" } } },
      { id: "kf_1", type: "image_gen", position: { x: 200, y: 120 }, data: { label: "KF1", config: { prompt: "" } } },
      { id: "vid_1", type: "video_gen", position: { x: 400, y: 120 }, data: { label: "Vid1", config: { prompt: "" } } },
      { id: "concat_final", type: "video_concat", position: { x: 600, y: 120 }, data: { label: "Concat", config: { slots: ["video_1"] } } },
    ],
    edges: [
      { id: "e1", source: "bgm_prompt", sourceHandle: "out", target: "bgm_node", targetHandle: "prompt" },
      { id: "e2", source: "img_prompt", sourceHandle: "out", target: "kf_1", targetHandle: "prompt" },
      { id: "e3", source: "kf_1", sourceHandle: "images", target: "vid_1", targetHandle: "startFrame" },
      { id: "e4", source: "vid_1", sourceHandle: "video", target: "concat_final", targetHandle: "video_1" },
      { id: "e5", source: "bgm_node", sourceHandle: "audio", target: "concat_final", targetHandle: "bgm" },
    ],
  };

  const graph = validateWorkflowGraph(wfDef);
  const bgmIdx = graph.topoOrder.indexOf("bgm_node");
  const kfIdx = graph.topoOrder.indexOf("kf_1");
  const vidIdx = graph.topoOrder.indexOf("vid_1");
  const concatIdx = graph.topoOrder.indexOf("concat_final");
  assert.ok(kfIdx < bgmIdx, `Expected kf_1 (${kfIdx}) before bgm_node (${bgmIdx})`);
  assert.ok(vidIdx < bgmIdx, `Expected vid_1 (${vidIdx}) before bgm_node (${bgmIdx})`);
  assert.ok(bgmIdx < concatIdx, `Expected bgm_node (${bgmIdx}) before concat_final (${concatIdx})`);

  // Also verify REMOTE_WORKER_TIMEOUT during healthCheck transitions cleanly to waiting_worker
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new FlowStore(dir);
  const wfStore = new FlowWorkflowStore(dir);
  const wf = wfStore.saveWorkflow({
    name: "Timeout Pause Test",
    nodes: [
      { id: "p1", type: "prompt", position: { x: 0, y: 0 }, data: { label: "P1", config: { text: "ambient" } } },
      { id: "bgm1", type: "bgm_gen", position: { x: 200, y: 0 }, data: { label: "BGM", config: { prompt: "", duration: 10 } } },
    ],
    edges: [
      { id: "e1", source: "p1", sourceHandle: "out", target: "bgm1", targetHandle: "prompt" },
    ],
  });
  const runner = new FlowWorkflowRunner({
    workflowStore: wfStore,
    store,
    jobRunner: { enqueue: () => { throw new Error("unexpected"); }, waitForJob: async () => ({}) },
    remoteWorkerClientFactory: () => ({
      async healthCheck() {
        throw new FlowStoreError("REMOTE_WORKER_TIMEOUT", "Remote GPU Worker 请求超时（10s）");
      },
    }),
  });
  const started = runner.startRun({ workflowId: wf.id });
  const waited = await runner.waitForRun(started.run.id, 5000);
  assert.equal(waited.run.status, "waiting_worker");
  assert.equal(waited.run.waitingNodeId, "bgm1");
  assert.equal(waited.run.nodeStates.bgm1.outputs.reasonCode, "REMOTE_WORKER_TIMEOUT");
});

test("VideoUpscaleConfigSchema defaults targetFps to keep and releaseAfterRun does not shutdown Colab on download failure", async (t) => {
  const { VideoUpscaleConfigSchema } = await import("../server/workflow-schemas.mjs");
  const parsedCfg = VideoUpscaleConfigSchema.parse({});
  assert.equal(parsedCfg.targetFps, "keep");

  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new FlowStore(dir);
  store.updateSettings({ remoteWorkerReleaseAfterRun: true });
  const wfStore = new FlowWorkflowStore(dir);
  const wf = wfStore.saveWorkflow({
    name: "Preserve Colab on Download Fail",
    nodes: [
      { id: "p1", type: "prompt", position: { x: 0, y: 0 }, data: { label: "P1", config: { text: "ambient" } } },
      { id: "bgm1", type: "bgm_gen", position: { x: 200, y: 0 }, data: { label: "BGM", config: { prompt: "", duration: 10 } } },
    ],
    edges: [
      { id: "e1", source: "p1", sourceHandle: "out", target: "bgm1", targetHandle: "prompt" },
    ],
  });

  let shutdownCalls = 0;
  const runner = new FlowWorkflowRunner({
    workflowStore: wfStore,
    store,
    jobRunner: { enqueue: () => { throw new Error("unexpected"); }, waitForJob: async () => ({}) },
    remoteWorkerClientFactory: () => ({
      async healthCheck() {
        return { ok: true, gpuName: "NVIDIA L4", capabilities: ["bgm_gen"] };
      },
      async submitJob() {
        return { jobId: "rj_dl_fail_1", status: "queued" };
      },
      async pollJobUntilDone() {
        return { jobId: "rj_dl_fail_1", status: "completed", progress: 100, runtimeSec: 4.0 };
      },
      async downloadArtifact() {
        throw new FlowStoreError("REMOTE_WORKER_TIMEOUT", "下载远程产物空闲超时（60s 无新数据）");
      },
      async cancelJob() {
        return { ok: true, cancelled: true };
      },
      async shutdown() {
        shutdownCalls += 1;
        return { ok: true, shuttingDown: true };
      },
    }),
  });

  const started = runner.startRun({ workflowId: wf.id });
  const waited = await runner.waitForRun(started.run.id, 5000);
  assert.equal(waited.run.status, "failed");
  assert.equal(shutdownCalls, 0, "Must NOT auto-shutdown Colab when run failed during download");
});

test("motion_transfer preserves backward-compatible wan22_animate fingerprints and forwards steadydancer params with mode normalized to move", async () => {
  const dir = makeTempDir();
  const store = new FlowStore(dir);
  store.updateSettings({
    remoteWorkerUrl: "https://worker.trycloudflare.com",
    remoteWorkerToken: "tok_mt_engines",
    remoteWorkerAllowedGpus: ["L4"],
  });
  const wfStore = new FlowWorkflowStore(dir);
  const charImg = path.join(dir, "char.png");
  const drvVid = path.join(dir, "drv.mp4");
  fs.writeFileSync(charImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.writeFileSync(drvVid, Buffer.from("fake-mp4-motion-transfer"));

  const submitted = [];
  const runner = new FlowWorkflowRunner({
    workflowStore: wfStore,
    store,
    jobRunner: { enqueue: () => { throw new Error("unexpected"); }, waitForJob: async () => ({}) },
    videoPrecompressor: async ({ inputPath }) => ({ outputPath: inputPath }),
    remoteWorkerClientFactory: () => ({
      async healthCheck() {
        return { ok: true, gpuName: "NVIDIA L4", capabilities: ["motion_transfer"] };
      },
      async submitJob({ taskType, params }) {
        submitted.push({ taskType, params });
        return { jobId: `rj_mt_${submitted.length}`, status: "queued" };
      },
      async pollJobUntilDone(jobId) {
        return { jobId, status: "completed", progress: 100, runtimeSec: 2.0 };
      },
      async downloadArtifact(_jobId, destPath) {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, Buffer.from("fake-mp4-out"));
        return { path: destPath, bytes: 12 };
      },
      async cancelJob() {
        return { ok: true, cancelled: true };
      },
      async shutdown() {
        return { ok: true, shuttingDown: true };
      },
    }),
  });

  // 1. Legacy wan22_animate workflow without engine/strength fields
  const wf = wfStore.saveWorkflow({
    name: "MT Engine Compat Test",
    nodes: [
      { id: "m_char", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [charImg], mode: "single" } } },
      { id: "v_in", type: "video_input", position: { x: 0, y: 120 }, data: { config: { videoPath: drvVid, precompress: false } } },
      { id: "mt", type: "motion_transfer", position: { x: 240, y: 60 }, data: { config: { prompt: "anime dance", mode: "move", resolution: "480p", steps: 6, precompress: false } } },
    ],
    edges: [
      { id: "e1", source: "m_char", sourceHandle: "image", target: "mt", targetHandle: "character" },
      { id: "e2", source: "v_in", sourceHandle: "video", target: "mt", targetHandle: "drivingVideo" },
    ],
  });

  const run1 = await runner.waitForRun(runner.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(run1.run.status, "completed", run1.run.error);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].params.engine, "wan22_animate");
  const fpWan22 = run1.run.nodeStates.mt.fingerprint;

  // 2. Updating irrelevant steadydancer strength fields on wan22_animate MUST hit cache (identical fingerprint)
  wfStore.saveWorkflow({
    ...wf,
    nodes: wf.nodes.map((n) =>
      n.id === "mt"
        ? { ...n, data: { ...n.data, config: { ...n.data.config, engine: "wan22_animate", poseStrengthSpatial: 1.7, poseStrengthTemporal: 0.6 } } }
        : n
    ),
  });
  const run2 = await runner.waitForRun(runner.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(run2.run.status, "completed", run2.run.error);
  assert.equal(run2.run.nodeStates.mt.cached, true);
  assert.equal(run2.run.nodeStates.mt.fingerprint, fpWan22);
  assert.equal(submitted.length, 1);

  // 3. Switching to steadydancer MUST invalidate cache, forward strengths, and normalize mode="mix" -> "move"
  wfStore.saveWorkflow({
    ...wf,
    nodes: wf.nodes.map((n) =>
      n.id === "mt"
        ? { ...n, data: { ...n.data, config: { ...n.data.config, engine: "steadydancer", mode: "mix", poseStrengthSpatial: 1.25, poseStrengthTemporal: 0.85 } } }
        : n
    ),
  });
  const run3 = await runner.waitForRun(runner.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(run3.run.status, "completed", run3.run.error);
  assert.equal(run3.run.nodeStates.mt.cached, false);
  assert.notEqual(run3.run.nodeStates.mt.fingerprint, fpWan22);
  assert.equal(submitted.length, 2);
  assert.equal(submitted[1].params.engine, "steadydancer");
  assert.equal(submitted[1].params.mode, "move");
  assert.equal(submitted[1].params.poseStrengthSpatial, 1.25);
  assert.equal(submitted[1].params.poseStrengthTemporal, 0.85);
});

test("motion_transfer forwards auxCharacter, maskVideo, anime stylePreset, maskExpandPx, useRelightLora and video_upscale forwards anime+RIFE 24fps", async () => {
  const dir = makeTempDir();
  const store = new FlowStore(dir);
  store.updateSettings({
    remoteWorkerUrl: "https://worker.trycloudflare.com",
    remoteWorkerToken: "tok_mt_anime_rife",
    remoteWorkerAllowedGpus: ["L4"],
  });
  const wfStore = new FlowWorkflowStore(dir);
  const charImg = path.join(dir, "char_front.png");
  const auxImg = path.join(dir, "char_back.png");
  const drvVid = path.join(dir, "dance.mp4");
  const maskVid = path.join(dir, "sam2_mask.mp4");
  fs.writeFileSync(charImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.writeFileSync(auxImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.writeFileSync(drvVid, Buffer.from("mp4-drive"));
  fs.writeFileSync(maskVid, Buffer.from("mp4-mask"));

  const submitted = [];
  const runner = new FlowWorkflowRunner({
    store,
    workflowStore: wfStore,
    jobRunner: { enqueue() { throw new Error("unexpected flow job"); }, waitForJob: async () => ({}) },
    videoPrecompressor: async ({ inputPath }) => ({ outputPath: inputPath }),
    remoteWorkerClientFactory: () => ({
      async healthCheck() {
        return { ok: true, gpuName: "NVIDIA L4", capabilities: ["motion_transfer", "video_upscale"] };
      },
      async submitJob({ taskType, params, files }) {
        submitted.push({ taskType, params, files });
        return { jobId: `job_${submitted.length}`, status: "queued" };
      },
      async pollJobUntilDone(jobId) {
        return { jobId, status: "completed", progress: 100, runtimeSec: 2.0 };
      },
      async downloadArtifact(_jobId, destPath) {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, Buffer.from("fake-mp4-out"));
        return { path: destPath, bytes: 12 };
      },
      async cancelJob() { return { ok: true, cancelled: true }; },
      async shutdown() { return { ok: true, shuttingDown: true }; },
    }),
  });

  const wf = wfStore.saveWorkflow({
    name: "Anime Mix + Mask + Aux + RIFE Test",
    nodes: [
      { id: "m_front", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [charImg], mode: "single" } } },
      { id: "m_back", type: "media", position: { x: 0, y: 80 }, data: { config: { mediaPaths: [auxImg], mode: "single" } } },
      { id: "v_drv", type: "video_input", position: { x: 0, y: 160 }, data: { config: { videoPath: drvVid, precompress: false } } },
      { id: "v_mask", type: "video_input", position: { x: 0, y: 240 }, data: { config: { videoPath: maskVid, precompress: false } } },
      {
        id: "mt",
        type: "motion_transfer",
        position: { x: 260, y: 80 },
        data: {
          config: {
            engine: "wan22_animate",
            mode: "mix",
            resolution: "720p",
            steps: 16,
            stylePreset: "anime",
            poseSmooth: true,
            maskExpandPx: 24,
            useRelightLora: true,
            precompress: false,
          },
        },
      },
      {
        id: "up",
        type: "video_upscale",
        position: { x: 520, y: 80 },
        data: {
          config: {
            scale: 2,
            modelPreset: "anime",
            targetFps: "24",
            interpolator: "rife",
            denoise: 0.2,
          },
        },
      },
    ],
    edges: [
      { id: "e1", source: "m_front", sourceHandle: "image", target: "mt", targetHandle: "character" },
      { id: "e2", source: "m_back", sourceHandle: "image", target: "mt", targetHandle: "auxCharacter" },
      { id: "e3", source: "v_drv", sourceHandle: "video", target: "mt", targetHandle: "drivingVideo" },
      { id: "e4", source: "v_mask", sourceHandle: "video", target: "mt", targetHandle: "mask" },
      { id: "e5", source: "mt", sourceHandle: "video", target: "up", targetHandle: "video" },
    ],
  });

  const runRes = await runner.waitForRun(runner.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(runRes.run.status, "completed", runRes.run.error);
  assert.equal(submitted.length, 2);

  const mtSub = submitted[0];
  assert.equal(mtSub.taskType, "motion_transfer");
  assert.equal(mtSub.files.referenceImage, charImg);
  assert.equal(mtSub.files.auxReferenceImage, auxImg);
  assert.equal(mtSub.files.maskVideo, maskVid);
  assert.equal(mtSub.params.mode, "mix");
  assert.equal(mtSub.params.stylePreset, "anime");
  assert.equal(mtSub.params.poseSmooth, true);
  assert.equal(mtSub.params.maskExpandPx, 24);
  assert.equal(mtSub.params.useRelightLora, true);

  const upSub = submitted[1];
  assert.equal(upSub.taskType, "video_upscale");
  assert.equal(upSub.params.modelPreset, "anime");
  assert.equal(upSub.params.targetFps, "24");
  assert.equal(upSub.params.interpolator, "rife");
});

test("motion_transfer precompresses maskVideo in mix mode, strips mask/relight in move mode, and video_upscale separates rife vs minterpolate fingerprints when targetFps != keep", async () => {
  const dir = makeTempDir();
  const store = new FlowStore(dir);
  store.updateSettings({
    remoteWorkerUrl: "https://worker.trycloudflare.com",
    remoteWorkerToken: "tok_p1_regressions",
    remoteWorkerAllowedGpus: ["L4"],
  });
  const wfStore = new FlowWorkflowStore(dir);
  const charImg = path.join(dir, "char.png");
  const drvVid = path.join(dir, "drv.mp4");
  const maskVid = path.join(dir, "mask.mp4");
  fs.writeFileSync(charImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.writeFileSync(drvVid, Buffer.from("mp4-drive"));
  fs.writeFileSync(maskVid, Buffer.from("mp4-mask"));

  const precompressedInputs = [];
  const submitted = [];
  const runner = new FlowWorkflowRunner({
    store,
    workflowStore: wfStore,
    jobRunner: { enqueue() { throw new Error("unexpected flow job"); }, waitForJob: async () => ({}) },
    videoPrecompressor: async ({ inputPath, outputPath }) => {
      precompressedInputs.push(inputPath);
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from("precomp-mp4"));
      return { outputPath };
    },
    remoteWorkerClientFactory: () => ({
      async healthCheck() {
        return { ok: true, gpuName: "NVIDIA L4", capabilities: ["motion_transfer", "video_upscale"] };
      },
      async submitJob({ taskType, params, files }) {
        submitted.push({ taskType, params, files });
        return { jobId: `job_p1_${submitted.length}`, status: "queued" };
      },
      async pollJobUntilDone(jobId) {
        return { jobId, status: "completed", progress: 100, runtimeSec: 1.5 };
      },
      async downloadArtifact(_jobId, destPath) {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, Buffer.from("fake-mp4-out"));
        return { path: destPath, bytes: 12 };
      },
      async cancelJob() { return { ok: true, cancelled: true }; },
      async shutdown() { return { ok: true, shuttingDown: true }; },
    }),
  });

  // 1. Mix mode with precompress=true must precompress BOTH drivingVideo and maskVideo
  const wf = wfStore.saveWorkflow({
    name: "P1 Regression Test",
    nodes: [
      { id: "m_char", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [charImg], mode: "single" } } },
      { id: "v_drv", type: "video_input", position: { x: 0, y: 80 }, data: { config: { videoPath: drvVid, precompress: false } } },
      { id: "v_mask", type: "video_input", position: { x: 0, y: 160 }, data: { config: { videoPath: maskVid, precompress: false } } },
      {
        id: "mt",
        type: "motion_transfer",
        position: { x: 240, y: 80 },
        data: { config: { mode: "mix", resolution: "480p", steps: 6, precompress: true, useRelightLora: true } },
      },
      {
        id: "up",
        type: "video_upscale",
        position: { x: 480, y: 80 },
        data: { config: { scale: 2, targetFps: "60", interpolator: "rife", denoise: 0.3 } },
      },
    ],
    edges: [
      { id: "e1", source: "m_char", sourceHandle: "image", target: "mt", targetHandle: "character" },
      { id: "e2", source: "v_drv", sourceHandle: "video", target: "mt", targetHandle: "drivingVideo" },
      { id: "e3", source: "v_mask", sourceHandle: "video", target: "mt", targetHandle: "mask" },
      { id: "e4", source: "mt", sourceHandle: "video", target: "up", targetHandle: "video" },
    ],
  });

  const r1 = await runner.waitForRun(runner.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(r1.run.status, "completed", r1.run.error);
  assert.ok(precompressedInputs.includes(drvVid), "drivingVideo must be precompressed");
  assert.ok(precompressedInputs.includes(maskVid), "maskVideo must be precompressed in mix mode");
  assert.ok(submitted[0].files.maskVideo.includes("mt_mask_"));
  const fpUpRife60 = r1.run.nodeStates.up.fingerprint;

  // 2. Switching video_upscale targetFps=60 from rife -> minterpolate MUST change fingerprint (no cache collision)
  wfStore.saveWorkflow({
    ...wf,
    nodes: wf.nodes.map((n) =>
      n.id === "up"
        ? { ...n, data: { ...n.data, config: { ...n.data.config, interpolator: "minterpolate" } } }
        : n
    ),
  });
  const r2 = await runner.waitForRun(runner.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(r2.run.status, "completed", r2.run.error);
  assert.equal(r2.run.nodeStates.mt.cached, true);
  assert.equal(r2.run.nodeStates.up.cached, false);
  assert.notEqual(r2.run.nodeStates.up.fingerprint, fpUpRife60);

  // 3. Switching motion_transfer to move mode must strip maskVideo & useRelightLora, and ignoring mask edge changes
  wfStore.saveWorkflow({
    ...wf,
    nodes: wf.nodes.map((n) =>
      n.id === "mt"
        ? { ...n, data: { ...n.data, config: { ...n.data.config, mode: "move", useRelightLora: true } } }
        : n
    ),
  });
  const r3 = await runner.waitForRun(runner.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(r3.run.status, "completed", r3.run.error);
  const mtMoveSub = submitted.find((s) => s.taskType === "motion_transfer" && s.params.mode === "move");
  assert.ok(mtMoveSub);
  assert.equal(mtMoveSub.files.maskVideo, undefined);
  assert.equal(mtMoveSub.params.useRelightLora, false);
  const fpMoveWithMaskEdge = r3.run.nodeStates.mt.fingerprint;

  // Removing unused mask edge in move mode must keep identical fingerprint
  wfStore.saveWorkflow({
    ...wf,
    nodes: wf.nodes.map((n) =>
      n.id === "mt"
        ? { ...n, data: { ...n.data, config: { ...n.data.config, mode: "move", useRelightLora: true } } }
        : n
    ),
    edges: wf.edges.filter((e) => e.id !== "e3"),
  });
  const r4 = await runner.waitForRun(runner.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(r4.run.status, "completed", r4.run.error);
  assert.equal(r4.run.nodeStates.mt.fingerprint, fpMoveWithMaskEdge);
  assert.equal(r4.run.nodeStates.mt.cached, true);

  // 4. In move mode, even if upstream matte mask file disappears right before mt runs, mt MUST NOT fail (P1 #1)
  const wfDangling = wfStore.saveWorkflow({
    name: "Move Mode Ignores Stale Mask Test",
    nodes: [
      { id: "m_char", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [charImg], mode: "single" } } },
      { id: "v_drv", type: "video_input", position: { x: 0, y: 80 }, data: { config: { videoPath: drvVid, precompress: false } } },
      { id: "matte", type: "video_matting", position: { x: 0, y: 160 }, data: { config: { mode: "matting" } } },
      { id: "mt", type: "motion_transfer", position: { x: 240, y: 80 }, data: { config: { mode: "move", resolution: "480p", steps: 6, precompress: false } } },
    ],
    edges: [
      { id: "e1", source: "m_char", sourceHandle: "image", target: "mt", targetHandle: "character" },
      { id: "e2", source: "v_drv", sourceHandle: "video", target: "mt", targetHandle: "drivingVideo" },
      { id: "e3", source: "v_drv", sourceHandle: "video", target: "matte", targetHandle: "video" },
      { id: "e4", source: "matte", sourceHandle: "mask", target: "mt", targetHandle: "mask" },
    ],
  });
  let downloadedMaskPath = "";
  const runnerWithMatte = new FlowWorkflowRunner({
    store,
    workflowStore: wfStore,
    jobRunner: { enqueue() { throw new Error("unexpected flow job"); }, waitForJob: async () => ({}) },
    videoPrecompressor: async ({ inputPath }) => ({ outputPath: inputPath }),
    remoteWorkerClientFactory: () => ({
      async healthCheck() {
        return { ok: true, gpuName: "NVIDIA L4", capabilities: ["motion_transfer", "video_matting"] };
      },
      async submitJob({ taskType, params, files }) {
        submitted.push({ taskType, params, files });
        return { jobId: `job_matte_${submitted.length}`, status: "queued" };
      },
      async pollJobUntilDone(jobId) {
        return { jobId, status: "completed", progress: 100, runtimeSec: 1.0, outputMeta: { hasMask: true } };
      },
      async downloadArtifact(_jobId, destPath, opts) {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, Buffer.from("fake-mp4-out"));
        if (opts?.kind === "mask") {
          downloadedMaskPath = destPath;
          // Immediately remove mask file after matte download to test mt does not stat/validate mask in move mode
          fs.unlinkSync(destPath);
        }
        return { path: destPath, bytes: 12 };
      },
      async cancelJob() { return { ok: true, cancelled: true }; },
      async shutdown() { return { ok: true, shuttingDown: true }; },
    }),
  });
  const r5 = await runnerWithMatte.waitForRun(runnerWithMatte.startRun({ workflowId: wfDangling.id }).run.id, 5000);
  assert.ok(downloadedMaskPath && !fs.existsSync(downloadedMaskPath));
  assert.equal(r5.run.status, "completed", r5.run.error);
});

test("waiting_worker returns fallback candidates following exact remoteWorkerAllowedGpus priority order", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const wfStore = new FlowWorkflowStore(dir);
  const wf = wfStore.saveWorkflow({
    name: "GPU Priority Fallback Check",
    nodes: [
      { id: "p1", type: "prompt", position: { x: 0, y: 0 }, data: { config: { text: "chill beat" } } },
      { id: "bgm", type: "bgm_gen", position: { x: 200, y: 0 }, data: { config: { durationSec: 15 } } },
    ],
    edges: [{ id: "e1", source: "p1", sourceHandle: "out", target: "bgm", targetHandle: "prompt" }],
  });

  // 1. Default allowedGpus ["L4", "T4"] -> L4 then T4
  const runnerDefault = new FlowWorkflowRunner({
    store,
    workflowStore: wfStore,
    jobRunner: { enqueue() { throw new Error("unexpected"); }, waitForJob: async () => ({}) },
  });
  const resDefault = await runnerDefault.waitForRun(runnerDefault.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(resDefault.run.status, "waiting_worker");
  const outDefault = resDefault.run.nodeStates.bgm.outputs;
  assert.ok(outDefault.colabNotebookUrl.endsWith("/google_flow_worker.ipynb"));
  assert.deepEqual(
    outDefault.colabFallbackCandidates.map((c) => c.gpuType),
    ["L4", "T4"]
  );

  // 2. User-ordered ["G4", "A100", "L4", "T4"] -> G4 -> A100 -> L4 -> T4
  store.updateSettings({ remoteWorkerAllowedGpus: ["G4", "A100", "L4", "T4"] });
  const resMulti = await runnerDefault.waitForRun(runnerDefault.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(resMulti.run.status, "waiting_worker");
  const outMulti = resMulti.run.nodeStates.bgm.outputs;
  assert.ok(outMulti.colabNotebookUrl.endsWith("/google_flow_worker_g4.ipynb"));
  assert.deepEqual(
    outMulti.colabFallbackCandidates.map((c) => c.gpuType),
    ["G4", "A100", "L4", "T4"]
  );

  // 3. Reordered ["A100", "L4", "G4"] -> A100 -> L4 -> G4
  store.updateSettings({ remoteWorkerAllowedGpus: ["A100", "L4", "G4"] });
  const resReordered = await runnerDefault.waitForRun(runnerDefault.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(resReordered.run.status, "waiting_worker");
  const outReordered = resReordered.run.nodeStates.bgm.outputs;
  assert.ok(outReordered.colabNotebookUrl.endsWith("/google_flow_worker_a100.ipynb"));
  assert.deepEqual(
    outReordered.colabFallbackCandidates.map((c) => c.gpuType),
    ["A100", "L4", "G4"]
  );
});

test("motion_transfer auto-splits long video on scene cuts, resumes cached segments after mid-run disconnect, concats, and muxes original audio", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  store.updateSettings({
    remoteWorkerUrl: "https://worker.trycloudflare.com",
    remoteWorkerToken: "tok_seg_resume",
    remoteWorkerAllowedGpus: ["L4"],
  });
  const wfStore = new FlowWorkflowStore(dir);
  const charImg = path.join(dir, "char.png");
  const drvVid = path.join(dir, "long_dance.mp4");
  fs.writeFileSync(charImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.writeFileSync(drvVid, Buffer.from("fake-long-dance-26s"));

  const wf = wfStore.saveWorkflow({
    name: "Long Dance Auto-Split Test",
    nodes: [
      { id: "c1", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [charImg] } } },
      { id: "v1", type: "video_input", position: { x: 0, y: 120 }, data: { config: { videoPath: drvVid, precompress: false } } },
      {
        id: "mt",
        type: "motion_transfer",
        position: { x: 260, y: 60 },
        data: {
          config: {
            resolution: "720p",
            steps: 6,
            autoSplit: true,
            maxSegmentSec: 12,
            sceneThreshold: 0.35,
            preserveAudio: true,
          },
        },
      },
    ],
    edges: [
      { id: "e1", source: "c1", sourceHandle: "image", target: "mt", targetHandle: "character" },
      { id: "e2", source: "v1", sourceHandle: "video", target: "mt", targetHandle: "drivingVideo" },
    ],
  });

  const slicedCalls = [];
  const trimmedCalls = [];
  const submittedSegKeys = [];
  const submittedParams = [];
  const concatCalls = [];
  const muxCalls = [];
  let failSecondSegOnce = true;

  const runner = new FlowWorkflowRunner({
    store,
    workflowStore: wfStore,
    jobRunner: { enqueue() { throw new Error("unexpected"); }, waitForJob: async () => ({}) },
    sceneCutDetector: async () => ({
      duration: 26.0,
      hasAudio: true,
      width: 1280,
      height: 720,
      sceneCuts: [8.0],
    }),
    videoSlicer: async ({ outputPath, startSec, durationSec }) => {
      slicedCalls.push({ startSec, durationSec });
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from(`slice:${startSec}:${durationSec}`));
      return { outputPath, startSec, durationSec, bytes: 20 };
    },
    videoHeadTrimmer: async ({ inputPath, outputPath, trimStartSec, targetDurationSec }) => {
      trimmedCalls.push({ trimStartSec, targetDurationSec });
      fs.copyFileSync(inputPath, outputPath);
      return { outputPath, trimmedSec: trimStartSec, targetFrames: Math.round(targetDurationSec * 16) };
    },
    videoConcatenator: async ({ videoPaths, outputPath }) => {
      concatCalls.push(videoPaths.slice());
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from(`concat:${videoPaths.length}`));
      return { outputPath, engine: "mock", clipCount: videoPaths.length };
    },
    audioMuxer: async ({ videoPath, audioSourcePath, outputPath }) => {
      muxCalls.push({ videoPath, audioSourcePath, outputPath });
      return { outputPath, audioMuxed: true, audioCodec: "copy" };
    },
    remoteWorkerClientFactory: () => ({
      async healthCheck() {
        return { ok: true, gpuName: "NVIDIA L4", capabilities: ["motion_transfer"] };
      },
      async submitJob({ idempotencyKey, params }) {
        submittedSegKeys.push(idempotencyKey);
        submittedParams.push(params);
        if (submittedSegKeys.length === 2 && failSecondSegOnce) {
          failSecondSegOnce = false;
          throw new FlowStoreError("REMOTE_WORKER_TIMEOUT", "Colab 断线超时");
        }
        return { jobId: `job_seg_${submittedSegKeys.length}`, status: "queued" };
      },
      async pollJobUntilDone(jobId) {
        return { jobId, status: "completed", progress: 100, runtimeSec: 36.0, outputMeta: { mimeType: "video/mp4" } };
      },
      async downloadArtifact(jobId, destPath) {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, Buffer.from(`rendered:${jobId}`));
        return { path: destPath, bytes: 18 };
      },
      async cancelJob() { return { ok: true, cancelled: true }; },
      async shutdown() { return { ok: true, shuttingDown: true }; },
    }),
  });

  // First attempt: segment 1 succeeds and caches, segment 2 disconnects -> waiting_worker
  const run1 = runner.startRun({ workflowId: wf.id }).run;
  const paused = await runner.waitForRun(run1.id, 5000);
  assert.equal(paused.run.status, "waiting_worker", paused.run.error);
  assert.equal(paused.run.nodeStates.mt.outputs.completedSegmentCount, 1);
  assert.equal(paused.run.nodeStates.mt.outputs.totalSegmentCount, 3);
  assert.equal(submittedSegKeys.length, 2); // seg0 succeeded, seg1 timed out

  // Resume run: segment 1 MUST hit disk cache (not re-submitted!), segments 2 & 3 run, concat + audio mux
  const resumed = await runner.waitForRun(runner.resumeRun({ runId: run1.id }).run.id, 5000);
  assert.equal(resumed.run.status, "completed", resumed.run.error);
  assert.equal(submittedSegKeys.length, 4); // seg0(ok), seg1(fail), seg1(ok), seg2(ok) -> seg0 never retried!
  assert.equal(resumed.run.nodeStates.mt.outputs.segmentCount, 3);
  assert.equal(resumed.run.nodeStates.mt.outputs.cachedSegmentCount, 1);
  assert.equal(resumed.run.nodeStates.mt.outputs.audioMuxed, true);
  assert.equal(concatCalls.length, 1);
  assert.equal(concatCalls[0].length, 3);
  assert.equal(muxCalls.length, 1);
  assert.equal(muxCalls[0].audioSourcePath, drvVid);
  // Continuous-shot seg 2 (index=2, !isSceneCutStart) must slice with 0.5s leading overlap (16.5s, 9.5s)
  // and call videoHeadTrimmer to discard 0.5s cold-start lead; scene-cut seg 1 must NOT overlap
  assert.equal(slicedCalls[0].startSec, 0);
  assert.equal(slicedCalls[1].startSec, 8);
  assert.equal(slicedCalls[2].startSec, 16.5);
  assert.equal(slicedCalls[2].durationSec, 9.5);
  assert.equal(trimmedCalls.length, 1);
  assert.equal(trimmedCalls[0].trimStartSec, 0.5);
  assert.equal(trimmedCalls[0].targetDurationSec, 9);
  // P1-1 regression: default faceStrength=1.0 is omitted so Colab can adapt to occluded/back-view faceRatio
  assert.equal("faceStrength" in submittedParams[0], false);

  // Verify CU ledger recorded all 3 completed segments (3 * 36s = 108s on L4 @ 5 CU/h = 0.15 CU)
  const ledger = store.getRemoteLedger();
  assert.equal(ledger.totalRuntimeSec, 108);

  // Explicit non-default faceStrength=1.2 MUST be forwarded to remote params
  const wfCustomFace = wfStore.saveWorkflow({
    name: "Explicit faceStrength Test",
    nodes: [
      { id: "c1", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [charImg] } } },
      { id: "v1", type: "video_input", position: { x: 0, y: 120 }, data: { config: { videoPath: drvVid, precompress: false } } },
      {
        id: "mt",
        type: "motion_transfer",
        position: { x: 260, y: 60 },
        data: { config: { resolution: "720p", steps: 6, autoSplit: false, precompress: false, faceStrength: 1.2 } },
      },
    ],
    edges: [
      { id: "e1", source: "c1", sourceHandle: "image", target: "mt", targetHandle: "character" },
      { id: "e2", source: "v1", sourceHandle: "video", target: "mt", targetHandle: "drivingVideo" },
    ],
  });
  const rFace = await runner.waitForRun(runner.startRun({ workflowId: wfCustomFace.id }).run.id, 5000);
  assert.equal(rFace.run.status, "completed", rFace.run.error);
  assert.equal(submittedParams[submittedParams.length - 1].faceStrength, 1.2);

  // P1-3 regression: force:true run interrupted mid-way MUST NOT reuse Run 1's disk cache on resume,
  // and a second waiting_worker pause during healthCheck MUST preserve Run 2's completedSegments
  let failForceSeg1Once = true;
  let failHealthCheckOnce = true;
  const forceSubmitted = [];
  const forceRunner = new FlowWorkflowRunner({
    store,
    workflowStore: wfStore,
    jobRunner: { enqueue() { throw new Error("unexpected"); }, waitForJob: async () => ({}) },
    sceneCutDetector: async () => ({
      duration: 26.0,
      hasAudio: true,
      width: 1280,
      height: 720,
      sceneCuts: [8.0],
    }),
    videoSlicer: async ({ outputPath, startSec, durationSec }) => {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from(`slice:${startSec}:${durationSec}`));
      return { outputPath, startSec, durationSec, bytes: 20 };
    },
    videoHeadTrimmer: async ({ inputPath, outputPath, trimStartSec }) => {
      fs.copyFileSync(inputPath, outputPath);
      return { outputPath, trimmedSec: trimStartSec, targetFrames: 144 };
    },
    videoConcatenator: async ({ videoPaths, outputPath }) => {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from(`concat:${videoPaths.length}`));
      return { outputPath, engine: "mock", clipCount: videoPaths.length };
    },
    audioMuxer: async ({ outputPath }) => ({ outputPath, audioMuxed: true, audioCodec: "copy" }),
    remoteWorkerClientFactory: () => ({
      async healthCheck() {
        if (!failForceSeg1Once && failHealthCheckOnce) {
          failHealthCheckOnce = false;
          throw new FlowStoreError("REMOTE_WORKER_TIMEOUT", "第二次暂停健康检查超时");
        }
        return { ok: true, gpuName: "NVIDIA L4", capabilities: ["motion_transfer"] };
      },
      async submitJob({ idempotencyKey }) {
        forceSubmitted.push(idempotencyKey);
        if (forceSubmitted.length === 2 && failForceSeg1Once) {
          failForceSeg1Once = false;
          throw new FlowStoreError("REMOTE_WORKER_TIMEOUT", "force run seg1 断线");
        }
        return { jobId: `job_force_${forceSubmitted.length}`, status: "queued" };
      },
      async pollJobUntilDone(jobId) {
        return { jobId, status: "completed", progress: 100, runtimeSec: 10.0, outputMeta: { mimeType: "video/mp4" } };
      },
      async downloadArtifact(jobId, destPath) {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, Buffer.from(`rendered:${jobId}`));
        return { path: destPath, bytes: 20 };
      },
      async cancelJob() { return { ok: true, cancelled: true }; },
      async shutdown() { return { ok: true, shuttingDown: true }; },
    }),
  });

  const forceRun = forceRunner.startRun({ workflowId: wf.id, force: true }).run;
  const forcePause1 = await forceRunner.waitForRun(forceRun.id, 5000);
  assert.equal(forcePause1.run.status, "waiting_worker");
  assert.equal(forcePause1.run.nodeStates.mt.outputs.forcedSegmentRun, true);
  assert.equal(forceSubmitted.length, 2); // seg0 re-ran despite Run 1 disk cache, seg1 timed out

  // Resume #1 fails in healthCheck -> second waiting_worker pause MUST preserve completedSegments + forcedSegmentRun
  const forcePause2 = await forceRunner.waitForRun(forceRunner.resumeRun({ runId: forceRun.id }).run.id, 5000);
  assert.equal(forcePause2.run.status, "waiting_worker");
  assert.equal(forcePause2.run.nodeStates.mt.outputs.forcedSegmentRun, true);
  assert.ok(forcePause2.run.nodeStates.mt.outputs.completedSegments["0"], "completedSegments must survive 2nd waiting_worker");

  // Resume #2 completes: seg0 hits Run 2's completedSegments, seg1 & seg2 MUST re-run (NOT reuse Run 1 cache!)
  const forceDone = await forceRunner.waitForRun(forceRunner.resumeRun({ runId: forceRun.id }).run.id, 5000);
  assert.equal(forceDone.run.status, "completed", forceDone.run.error);
  assert.equal(forceSubmitted.length, 4); // seg0(ok), seg1(fail), seg1(ok), seg2(ok)
  assert.equal(forceDone.run.nodeStates.mt.outputs.cachedSegmentCount, 1);

  // Mid-segment CU cap enforcement test
  store.updateSettings({ remoteWorkerMonthlyCuCap: 1 });
  store.recordRemoteUsage({ gpuName: "NVIDIA L4", runtimeSec: 720 }); // +1.0 CU -> exceeds cap=1
  const overCapRun = forceRunner.startRun({ workflowId: wf.id, force: true }).run;
  const overCapRes = await forceRunner.waitForRun(overCapRun.id, 5000);
  assert.equal(overCapRes.run.status, "failed");
  assert.equal(overCapRes.run.errorCode, "CU_CAP_EXCEEDED");
});

test("planVideoSegments places continuous-shot splits on low-motion valleys while enforcing min/max bounds and preserving scene cuts", () => {
  const sampleLog = [
    "frame:0    pts:1       pts_time:0.125",
    "lavfi.signalstats.YAVG=2.500",
    "frame:1    pts:2       pts_time:0.25",
    "lavfi.signalstats.YAVG=1.250",
    "frame:2    pts:2       pts_time:0.25",
    "lavfi.signalstats.YAVG=9.999", // duplicate timestamp < 0.005s ignored
    "frame:3    pts:3       pts_time:0.375",
    "lavfi.signalstats.YAVG=4.000",
  ].join("\n");
  const parsed = parseMotionCurveFromFfmpegOutput(sampleLog);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].timeSec, 0.125);
  assert.equal(parsed[1].energy, 1.25);
  assert.equal(parsed[2].timeSec, 0.375);

  // Build a 30s timeline with a hard scene cut at 22.0s; the first 22.0s shot splits into 2 parts (ideal cut = 11.0s).
  // Put a high-motion spin peak around 10.5..11.8s (energy=28) and a calm pause valley around 9.75s (energy=0.6).
  const curve = [];
  for (let t = 0.125; t <= 30.0; t += 0.125) {
    let energy = 10.0;
    if (t >= 10.5 && t <= 11.8) energy = 28.0;
    else if (t >= 9.5 && t <= 10.0) energy = 0.6;
    curve.push({ timeSec: Math.round(t * 1000) / 1000, energy });
  }

  const segs = planVideoSegments({
    durationSec: 30.0,
    sceneCuts: [22.0],
    maxSegmentSec: 12,
    minSegmentSec: 1.5,
    motionCurve: curve,
  });

  assert.equal(segs.length, 3);
  assert.equal(segs[0].startSec, 0);
  assert.equal(segs[1].isSceneCutStart, false);
  assert.equal(segs[1].isLowMotionCut, true);
  // Valley pick must land inside the calm 9.5..10.0s window (not the 11.0s spin peak)
  assert.ok(
    segs[1].startSec >= 9.5 && segs[1].startSec <= 10.1,
    `expected low-motion cut near 9.75s, got ${segs[1].startSec}`
  );
  // Hard scene cut at 22.0s must remain untouched
  assert.equal(segs[2].startSec, 22.0);
  assert.equal(segs[2].isSceneCutStart, true);
  assert.equal(segs[2].isLowMotionCut, false);
  // Every segment must strictly obey min/max duration bounds and tile [0, 30.0] seamlessly
  let cursor = 0;
  for (const s of segs) {
    assert.ok(Math.abs(s.startSec - cursor) <= 0.002);
    assert.ok(s.durationSec >= 1.5 - 0.002 && s.durationSec <= 12.0 + 0.002);
    cursor = s.endSec;
  }
  assert.ok(Math.abs(cursor - 30.0) <= 0.002);

  // P1-4 regression: all-zero motion energy curve MUST center around ideal cuts (10s, 20s) instead of left-biasing to loSec (8s)
  const zeroCurve = [];
  for (let t = 0.125; t <= 30.0; t += 0.125) {
    zeroCurve.push({ timeSec: Math.round(t * 1000) / 1000, energy: 0 });
  }
  const zeroSegs = planVideoSegments({
    durationSec: 30.0,
    sceneCuts: [],
    maxSegmentSec: 12,
    minSegmentSec: 1.5,
    motionCurve: zeroCurve,
  });
  assert.equal(zeroSegs.length, 3);
  assert.ok(Math.abs(zeroSegs[0].durationSec - 10.0) <= 0.25, `expected ~10s, got ${zeroSegs[0].durationSec}`);
  assert.ok(Math.abs(zeroSegs[1].durationSec - 10.0) <= 0.25, `expected ~10s, got ${zeroSegs[1].durationSec}`);
  assert.ok(Math.abs(zeroSegs[2].durationSec - 10.0) <= 0.25, `expected ~10s, got ${zeroSegs[2].durationSec}`);

  // P2-2 regression: arbitrary fractional maxSegmentSec (e.g. 5.374494) must never exceed effMax on tail segment
  for (const fracMax of [5.374494, 6.123456, 7.777777, 11.491234]) {
    const fSegs = planVideoSegments({
      durationSec: 30.0,
      sceneCuts: [],
      maxSegmentSec: fracMax,
      minSegmentSec: 1.5,
      motionCurve: zeroCurve,
    });
    for (const fsItem of fSegs) {
      assert.ok(
        fsItem.durationSec <= fracMax + 0.0011,
        `fractional max=${fracMax}: seg ${fsItem.index} duration ${fsItem.durationSec} exceeded bound`
      );
      assert.ok(fsItem.durationSec >= 1.5 - 0.0011);
    }
  }
});

test("motion_transfer uses start_ref_image pixel-locked continuation on continuous shots, skips scene cuts, invalidates cache on upstream change, and handles T4 fallback", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  store.updateSettings({
    remoteWorkerUrl: "http://127.0.0.1:8788",
    remoteWorkerToken: "startref_tok_1234",
    remoteWorkerAllowedGpus: ["L4", "A100"],
    remoteWorkerMonthlyCuCap: 160,
    remoteWorkerReleaseAfterRun: false,
  });
  const wfStore = new FlowWorkflowStore(dir);

  const charImg = path.join(dir, "char.png");
  const drvVid = path.join(dir, "long_dance.mp4");
  fs.writeFileSync(charImg, Buffer.from("char-img"));
  fs.writeFileSync(drvVid, Buffer.from("long-dance-video"));

  const wf = wfStore.saveWorkflow({
    name: "StartRef Pixel-Lock Segmented Test",
    nodes: [
      { id: "c1", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [charImg] } } },
      { id: "v1", type: "video_input", position: { x: 0, y: 120 }, data: { config: { videoPath: drvVid, precompress: false } } },
      {
        id: "mt",
        type: "motion_transfer",
        position: { x: 260, y: 60 },
        data: {
          config: {
            engine: "wan22_animate",
            resolution: "720p",
            steps: 10,
            autoSplit: true,
            maxSegmentSec: 12,
            segmentOverlapSec: 0.5,
            preserveAudio: false,
            precompress: false,
          },
        },
      },
    ],
    edges: [
      { id: "e1", source: "c1", sourceHandle: "image", target: "mt", targetHandle: "character" },
      { id: "e2", source: "v1", sourceHandle: "video", target: "mt", targetHandle: "drivingVideo" },
    ],
  });

  const slicedCalls = [];
  const trimmedCalls = [];
  const lastFrameCalls = [];
  const submittedCalls = [];
  let segRenderEpoch = 1;
  let forceStartRefAppliedFalse = false;

  const runner = new FlowWorkflowRunner({
    store,
    workflowStore: wfStore,
    jobRunner: { enqueue() { throw new Error("unexpected"); }, waitForJob: async () => ({}) },
    sceneCutDetector: async ({ includeMotionCurve }) => {
      assert.equal(includeMotionCurve, true);
      // 26s total with hard cut at 8.0s -> seg0: 0..8 (start), seg1: 8..17 (scene cut), seg2: 17..26 (continuous!)
      return {
        duration: 26.0,
        hasAudio: false,
        width: 1280,
        height: 720,
        sceneCuts: [8.0],
        motionCurve: [],
      };
    },
    videoSlicer: async ({ inputPath, outputPath, startSec, durationSec }) => {
      slicedCalls.push({ inputPath, startSec, durationSec });
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from(`slice:${startSec}:${durationSec}`));
      return { outputPath, startSec, durationSec, bytes: 24 };
    },
    videoHeadTrimmer: async ({ inputPath, outputPath, trimStartSec, targetDurationSec }) => {
      trimmedCalls.push({ trimStartSec, targetDurationSec });
      fs.copyFileSync(inputPath, outputPath);
      return { outputPath, trimmedSec: trimStartSec, targetFrames: 144 };
    },
    lastFrameExtractor: async ({ inputPath, outputPath }) => {
      lastFrameCalls.push({ inputPath, outputPath });
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from(`tail-png:${path.basename(inputPath)}:${fs.readFileSync(inputPath).toString()}`));
      return { outputPath, bytes: 32 };
    },
    videoConcatenator: async ({ videoPaths, outputPath }) => {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, Buffer.from(`concat:${videoPaths.length}`));
      return { outputPath, engine: "mock", clipCount: videoPaths.length };
    },
    remoteWorkerClientFactory: () => ({
      async healthCheck() {
        return {
          ok: true,
          gpuName: "NVIDIA A100-SXM4-40GB",
          capabilities: ["motion_transfer"],
          workerFeatures: ["start_ref_image"],
        };
      },
      async submitJob({ idempotencyKey, params, files }) {
        submittedCalls.push({
          idempotencyKey,
          hasStartRefParam: Boolean(params.hasStartRefImage),
          targetOutFrames: params.targetOutFrames,
          startRefFile: files.startRefImage || null,
          maskFile: files.maskVideo || null,
        });
        return { jobId: `job_sr_${submittedCalls.length}`, status: "queued" };
      },
      async pollJobUntilDone(jobId) {
        return {
          jobId,
          status: "completed",
          progress: 100,
          runtimeSec: 12.0,
          outputMeta: {
            mimeType: "video/mp4",
            startRefApplied: !forceStartRefAppliedFalse,
          },
        };
      },
      async downloadArtifact(jobId, destPath) {
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, Buffer.from(`rendered:${jobId}:epoch${segRenderEpoch}`));
        return { path: destPath, bytes: 32 };
      },
      async cancelJob() { return { ok: true, cancelled: true }; },
      async shutdown() { return { ok: true, shuttingDown: true }; },
    }),
  });

  // Run 1: seg0 (no startRef), seg1 (hard scene cut -> MUST NOT pass startRef), seg2 (continuous -> MUST pass startRef + 1-frame 0.0625s lead + skip trimVideoHead!)
  const run1 = await runner.waitForRun(runner.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(run1.run.status, "completed", run1.run.error);
  assert.equal(run1.run.nodeStates.mt.outputs.startRefContinuedCount, 1);
  assert.equal(submittedCalls.length, 3);
  assert.equal(submittedCalls[0].startRefFile, null);
  assert.equal(submittedCalls[0].targetOutFrames, 128);
  assert.equal(submittedCalls[1].startRefFile, null, "hard scene-cut seg1 must NOT receive startRefImage");
  assert.ok(submittedCalls[2].startRefFile, "continuous seg2 MUST receive startRefImage from seg1");
  assert.equal(submittedCalls[2].hasStartRefParam, true);
  assert.equal(submittedCalls[2].targetOutFrames, 144);
  assert.equal(lastFrameCalls.length, 1);
  assert.equal(slicedCalls[2].startSec, 16.9375); // exact 4-decimal 17.0 - 0.0625
  assert.equal(slicedCalls[2].durationSec, 9.0625); // exact 4-decimal 9.0 + 0.0625
  assert.equal(trimmedCalls.length, 0, "Colab already strips refert_num=1 frame when startRefApplied=true");

  // Run 2 (force:true, epoch=2, T4 fallback startRefApplied=false):
  // Seg2 MUST invalidate disk cache because seg1 content changed, MUST NOT count as startRefContinuedCount,
  // MUST invoke videoHeadTrimmer(0.0625s), and MUST NOT pollute the pixel_lock cache file.
  segRenderEpoch = 2;
  forceStartRefAppliedFalse = true;
  const run2 = await runner.waitForRun(runner.startRun({ workflowId: wf.id, force: true }).run.id, 5000);
  assert.equal(run2.run.status, "completed", run2.run.error);
  assert.equal(run2.run.nodeStates.mt.outputs.startRefContinuedCount, 0, "fallback seg must not increment startRefContinuedCount");
  assert.equal(submittedCalls.length, 6);
  assert.equal(lastFrameCalls.length, 2, "changed upstream seg1 must extract a fresh tail frame");
  assert.equal(trimmedCalls.length, 1, "when Worker reports startRefApplied=false, runner must trim the 1-frame lead");
  assert.equal(trimmedCalls[0].trimStartSec, 0.0625);

  // Run 3 (normal non-force run after removing Run 1 & Run 2's concatenated node outputs and switching back to capable worker):
  // Must enter segmented execution, reuse seg0/seg1 caches, and NOT reuse Run 2's fallback artifact for seg2!
  fs.unlinkSync(run1.run.nodeStates.mt.outputs.video);
  fs.unlinkSync(run2.run.nodeStates.mt.outputs.video);
  forceStartRefAppliedFalse = false;
  const run3 = await runner.waitForRun(runner.startRun({ workflowId: wf.id }).run.id, 5000);
  assert.equal(run3.run.status, "completed", run3.run.error);
  assert.equal(submittedCalls.length, 7, "only seg2 should run (seg0/seg1 cached, Run 2 fallback did not pollute seg2 pixel_lock cache)");
  assert.equal(run3.run.nodeStates.mt.outputs.cachedSegmentCount, 2);
  assert.equal(run3.run.nodeStates.mt.outputs.startRefContinuedCount, 1);

  // Mix mode + SteadyDancer isolation + lastFrameExtractor failure fallback verification
  const maskVid = path.join(dir, "mask.mp4");
  fs.writeFileSync(maskVid, Buffer.from("mask-video"));
  const wfMix = wfStore.saveWorkflow({
    name: "Mix StartRef Alignment Test",
    nodes: [
      { id: "c1", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [charImg] } } },
      { id: "v1", type: "video_input", position: { x: 0, y: 120 }, data: { config: { videoPath: drvVid, precompress: false } } },
      { id: "m1", type: "video_input", position: { x: 0, y: 240 }, data: { config: { videoPath: maskVid, precompress: false } } },
      {
        id: "mt",
        type: "motion_transfer",
        position: { x: 260, y: 60 },
        data: {
          config: {
            engine: "wan22_animate",
            mode: "mix",
            resolution: "720p",
            steps: 6,
            autoSplit: true,
            maxSegmentSec: 12,
            segmentOverlapSec: 0.5,
            preserveAudio: false,
            precompress: false,
          },
        },
      },
    ],
    edges: [
      { id: "e1", source: "c1", sourceHandle: "image", target: "mt", targetHandle: "character" },
      { id: "e2", source: "v1", sourceHandle: "video", target: "mt", targetHandle: "drivingVideo" },
      { id: "e3", source: "m1", sourceHandle: "video", target: "mt", targetHandle: "mask" },
    ],
  });
  const mixSlicesBefore = slicedCalls.length;
  const subBeforeMix = submittedCalls.length;
  const runMix = await runner.waitForRun(runner.startRun({ workflowId: wfMix.id }).run.id, 5000);
  assert.equal(runMix.run.status, "completed", runMix.run.error);
  const mixMaskSeg2 = slicedCalls
    .slice(mixSlicesBefore)
    .filter((s) => s.inputPath === maskVid && s.startSec === 16.9375 && s.durationSec === 9.0625);
  assert.equal(mixMaskSeg2.length, 1, "maskVideo for seg2 must slice with exact 1-frame 0.0625s lead");
  const mixSubs = submittedCalls.slice(subBeforeMix);
  assert.ok(mixSubs[2].startRefFile && mixSubs[2].maskFile, "mix seg2 must upload both startRefImage and maskVideo");

  // SteadyDancer must NOT use startRefImage even when Worker advertises start_ref_image
  const wfSteady = wfStore.saveWorkflow({
    name: "SteadyDancer Isolation Test",
    nodes: [
      { id: "c1", type: "media", position: { x: 0, y: 0 }, data: { config: { mediaPaths: [charImg] } } },
      { id: "v1", type: "video_input", position: { x: 0, y: 120 }, data: { config: { videoPath: drvVid, precompress: false } } },
      {
        id: "mt",
        type: "motion_transfer",
        position: { x: 260, y: 60 },
        data: {
          config: {
            engine: "steadydancer",
            resolution: "720p",
            steps: 6,
            autoSplit: true,
            maxSegmentSec: 12,
            segmentOverlapSec: 0.5,
            preserveAudio: false,
            precompress: false,
          },
        },
      },
    ],
    edges: [
      { id: "e1", source: "c1", sourceHandle: "image", target: "mt", targetHandle: "character" },
      { id: "e2", source: "v1", sourceHandle: "video", target: "mt", targetHandle: "drivingVideo" },
    ],
  });
  const subBeforeSteady = submittedCalls.length;
  const trimBeforeSteady = trimmedCalls.length;
  const runSteady = await runner.waitForRun(runner.startRun({ workflowId: wfSteady.id }).run.id, 5000);
  assert.equal(runSteady.run.status, "completed", runSteady.run.error);
  const steadySubs = submittedCalls.slice(subBeforeSteady);
  assert.ok(steadySubs.every((c) => c.startRefFile === null), "steadydancer must never upload startRefImage");
  assert.equal(steadySubs[2].targetOutFrames, 152, "0.5s overlap fallback must request (9.0+0.5)*16 = 152 frames");
  assert.equal(trimmedCalls.length - trimBeforeSteady, 1);
  assert.equal(trimmedCalls[trimmedCalls.length - 1].trimStartSec, 0.5);
});

test("real ffmpeg detectMotionCurve and extractLastVideoFrame work end-to-end on a synthetic video", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const ffmpegBin = resolveFfmpegBinary();
  const clipPath = path.join(dir, "synth_3s.mp4");
  const pngPath = path.join(dir, "last_frame.png");
  execFileSync(ffmpegBin, [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x180:rate=16:duration=3",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    clipPath,
  ]);

  const curve = await detectMotionCurve({ inputPath: clipPath, sampleFps: 8, ffmpegBin });
  assert.ok(curve.length >= 10, `expected >=10 motion samples, got ${curve.length}`);
  assert.ok(curve.every((p) => Number.isFinite(p.timeSec) && Number.isFinite(p.energy)));

  const frameRes = await extractLastVideoFrame({ inputPath: clipPath, outputPath: pngPath, ffmpegBin });
  assert.equal(frameRes.outputPath, pngPath);
  assert.ok(frameRes.bytes > 500, "extracted last-frame PNG must be non-empty");
  const header = fs.readFileSync(pngPath).subarray(0, 8);
  assert.equal(header.toString("hex"), "89504e470d0a1a0a", "output must be a valid PNG file");
});
