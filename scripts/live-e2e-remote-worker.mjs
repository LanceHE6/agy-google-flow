#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { FlowJobRunner } from "../server/job-runner.mjs";
import { RemoteWorkerClient, redactWorkerSecrets, validateRemoteWorkerUrl } from "../server/remote-worker.mjs";
import { FlowStore } from "../server/store.mjs";
import { resolveFfmpegBinary } from "../server/video-concat.mjs";
import { getPresetById } from "../server/workflow-presets.mjs";
import { FlowWorkflowRunner } from "../server/workflow-runner.mjs";
import { FlowWorkflowStore } from "../server/workflow-store.mjs";

const PROFILE_TASKS = {
  Phase1_BGM_Upscale: ["bgm_gen", "video_upscale"],
  Phase2_MotionTransfer: ["motion_transfer", "bgm_gen"],
  Phase3_Audio_Matting: ["sfx_gen", "tts_lipsync", "video_matting"],
  all: ["bgm_gen", "video_upscale", "motion_transfer", "sfx_gen", "tts_lipsync", "video_matting"],
};

function printHelp() {
  console.log(`Google Flow Studio v1.2.0 — Live Remote GPU Worker E2E Verification Harness

Usage:
  node scripts/live-e2e-remote-worker.mjs --url <WORKER_URL> --token <TOKEN> [options]

Options:
  --url <url>             Worker base URL (or env REMOTE_WORKER_URL)
  --token <token>         Bearer token (or env REMOTE_WORKER_TOKEN)
  --profile <name>        auto | Phase1_BGM_Upscale | Phase2_MotionTransfer | Phase3_Audio_Matting | all (default: auto)
  --tasks <csv>           Explicit comma-separated taskType list (overrides --profile)
  --allow-gpu <csv|all>   Allowed GPU tokens (default: T4,L4; pass "all" to unlock all GPUs)
  --monthly-cu-cap <num>  Monthly CU safety cap (default: 160)
  --output-dir <dir>      Persist E2E artifacts & state in <dir> (default: temp dir, auto-cleaned)
  --shutdown              Call POST /v1/shutdown after checks complete
  -h, --help              Show this help message
`);
}

function parseArgs(argv) {
  const opts = {
    url: process.env.REMOTE_WORKER_URL || "",
    token: process.env.REMOTE_WORKER_TOKEN || "",
    profile: "auto",
    tasks: null,
    allowGpu: "T4,L4",
    monthlyCuCap: 160,
    outputDir: "",
    shutdown: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--shutdown") {
      opts.shutdown = true;
    } else if (arg === "--url" && i + 1 < argv.length) {
      opts.url = argv[++i];
    } else if (arg === "--token" && i + 1 < argv.length) {
      opts.token = argv[++i];
    } else if (arg === "--profile" && i + 1 < argv.length) {
      opts.profile = argv[++i];
    } else if (arg === "--tasks" && i + 1 < argv.length) {
      opts.tasks = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--allow-gpu" && i + 1 < argv.length) {
      opts.allowGpu = argv[++i];
    } else if (arg === "--monthly-cu-cap" && i + 1 < argv.length) {
      opts.monthlyCuCap = Number(argv[++i]);
    } else if (arg === "--output-dir" && i + 1 < argv.length) {
      opts.outputDir = argv[++i];
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return opts;
}

function generateTestFixtures(fixturesDir) {
  const ffmpegBin = resolveFfmpegBinary();
  fs.mkdirSync(fixturesDir, { recursive: true });

  const imagePath = path.join(fixturesDir, "character.png");
  const videoPath = path.join(fixturesDir, "driving.mp4");
  const audioPath = path.join(fixturesDir, "ref_voice.wav");

  // 512x512 synthetic PNG
  execFileSync(
    ffmpegBin,
    ["-y", "-f", "lavfi", "-i", "color=c=#3b82f6:s=512x512:d=1", "-frames:v", "1", imagePath],
    { stdio: "pipe", timeout: 15000 }
  );

  // 2s 480x270 synthetic MP4 with sine wave audio
  execFileSync(
    ffmpegBin,
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=2:size=480x270:rate=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      videoPath,
    ],
    { stdio: "pipe", timeout: 20000 }
  );

  // 2s 16kHz mono WAV
  execFileSync(
    ffmpegBin,
    ["-y", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=16000:duration=2", audioPath],
    { stdio: "pipe", timeout: 15000 }
  );

  return { imagePath, videoPath, audioPath };
}

function verifyMediaArtifact(filePath, label) {
  assert.ok(fs.existsSync(filePath), `${label} artifact missing: ${filePath}`);
  const stat = fs.statSync(filePath);
  assert.ok(stat.isFile() && stat.size > 0, `${label} artifact is empty: ${filePath}`);

  const ffmpegBin = resolveFfmpegBinary();
  try {
    execFileSync(ffmpegBin, ["-v", "error", "-i", filePath, "-f", "null", "-"], {
      stdio: "pipe",
      timeout: 30000,
    });
  } catch (err) {
    throw new Error(`${label} ffmpeg decode verification failed: ${err.message}`);
  }
  return stat.size;
}

async function runSingleTaskCheck({ client, store, gpuName, taskType, fixtures, artifactsDir }) {
  const startedAt = Date.now();
  let params = {};
  let files = {};
  let ext = ".mp4";

  switch (taskType) {
    case "bgm_gen":
      params = {
        prompt: "upbeat electronic synthwave groove, clean mix",
        durationSec: 6,
        instrumental: true,
        tags: "synthwave, electronic",
        seed: 42,
      };
      ext = ".wav";
      break;
    case "video_upscale":
      params = { scale: 2, targetFps: "keep", denoise: 0.2 };
      files = { inputVideo: fixtures.videoPath };
      ext = ".mp4";
      break;
    case "motion_transfer":
      params = { mode: "move", resolution: "480p", steps: 8, seed: 42 };
      files = { referenceImage: fixtures.imagePath, drivingVideo: fixtures.videoPath };
      ext = ".mp4";
      break;
    case "sfx_gen":
      params = {
        prompt: "soft footstep and ambient room tone",
        alignment: "frame_sync",
        durationSec: 2,
        seed: 42,
      };
      files = { inputVideo: fixtures.videoPath };
      ext = ".wav";
      break;
    case "tts_lipsync":
      params = {
        text: "Hello from Google Flow Studio remote GPU worker.",
        voicePreset: "default",
        speed: 1.0,
        seed: 42,
      };
      files = { inputVideo: fixtures.videoPath, refAudio: fixtures.audioPath };
      ext = ".mp4";
      break;
    case "video_matting":
      params = { mode: "matting", backgroundColor: "green", refineEdges: true };
      files = { inputVideo: fixtures.videoPath };
      ext = ".mp4";
      break;
    default:
      throw new Error(`Unsupported taskType: ${taskType}`);
  }

  console.log(`\n[E2E] Submitting ${taskType}...`);
  const submitRes = await client.submitJob({
    taskType,
    idempotencyKey: `e2e_${taskType}_${Date.now()}`,
    params,
    files,
  });
  assert.ok(submitRes.jobId, `${taskType} submitJob did not return jobId`);

  let lastProgress = -1;
  const finalStatus = await client.pollJobUntilDone(submitRes.jobId, {
    pollIntervalMs: 2000,
    maxWaitMs: 3600000,
    onProgress: (ev) => {
      if (typeof ev.progress === "number" && ev.progress !== lastProgress) {
        lastProgress = ev.progress;
        console.log(`  [${taskType}] ${ev.progress}% ${ev.message || ""}`.trim());
      }
    },
  });

  const runtimeSec = Number(finalStatus.runtimeSec || (Date.now() - startedAt) / 1000);
  store.recordRemoteUsage({ gpuName, runtimeSec });

  const primaryOut = path.join(artifactsDir, `${taskType}_primary${ext}`);
  const dlPrimary = await client.downloadArtifact(submitRes.jobId, primaryOut, {
    kind: "primary",
    expectedSha256: finalStatus.outputMeta?.sha256 || "",
  });
  const primaryBytes = verifyMediaArtifact(dlPrimary.path, `${taskType}:primary`);
  console.log(`  [PASS] ${taskType} primary artifact (${primaryBytes} bytes, sha256=${dlPrimary.sha256.slice(0, 12)}...)`);

  if (taskType === "video_matting" && finalStatus.outputMeta?.hasMask) {
    const maskOut = path.join(artifactsDir, `${taskType}_mask.mp4`);
    const dlMask = await client.downloadArtifact(submitRes.jobId, maskOut, {
      kind: "mask",
      expectedSha256: finalStatus.outputMeta?.maskSha256 || "",
    });
    const maskBytes = verifyMediaArtifact(dlMask.path, `${taskType}:mask`);
    console.log(`  [PASS] ${taskType} mask artifact (${maskBytes} bytes, sha256=${dlMask.sha256.slice(0, 12)}...)`);
  }
}

async function runPresetMmdCheck({ store, workflowStore, runner, fixtures }) {
  console.log("\n[E2E] Running preset_mmd_motion_bgm end-to-end via FlowWorkflowRunner...");
  const preset = getPresetById("preset_mmd_motion_bgm");
  assert.ok(preset, "preset_mmd_motion_bgm must exist in workflow-presets");

  const wf = structuredClone(preset);
  wf.id = `wf_e2e_mmd_${Date.now()}`;
  wf.isPreset = false;

  for (const node of wf.nodes) {
    if (node.id === "char_ref" && node.type === "media") {
      node.data.config.mediaPaths = [fixtures.imagePath];
    }
    if (node.id === "drv_vid" && node.type === "video_input") {
      node.data.config.videoPath = fixtures.videoPath;
      node.data.config.precompress = true;
      node.data.config.targetResolution = "480p";
    }
    if (node.id === "motion_1" && node.type === "motion_transfer") {
      node.data.config.steps = 8;
      node.data.config.resolution = "480p";
    }
    if (node.id === "bgm_1" && node.type === "bgm_gen") {
      node.data.config.durationSec = 6;
    }
    if (node.id === "concat_1" && node.type === "video_concat") {
      node.data.config.slots = ["clip_1"];
    }
  }
  wf.edges = wf.edges.filter((e) => e.targetHandle !== "clip_2");

  const saved = workflowStore.saveWorkflow(wf);
  const { run } = runner.startRun({ workflowId: saved.id, force: true });
  const waited = await runner.waitForRun(run.id, { timeoutMs: 3600000 });
  assert.equal(waited.timedOutWhileWaiting, false, "preset_mmd_motion_bgm timed out");
  assert.equal(
    waited.run?.status,
    "completed",
    `preset_mmd_motion_bgm failed: ${waited.run?.error || waited.run?.status}`
  );

  const outState = waited.run.nodeStates?.out_1;
  const finalVideo = outState?.outputs?.items?.[0];
  assert.ok(finalVideo, "preset_mmd_motion_bgm produced no output video item");
  const bytes = verifyMediaArtifact(finalVideo, "preset_mmd_motion_bgm:output");
  console.log(`  [PASS] preset_mmd_motion_bgm completed -> ${finalVideo} (${bytes} bytes)`);
  console.log(`  [CU] Ledger after preset: ${JSON.stringify(store.getRemoteLedger())}`);
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    printHelp();
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (!opts.url || !opts.token) {
    console.error("[ERROR] Both --url (or REMOTE_WORKER_URL) and --token (or REMOTE_WORKER_TOKEN) are required.");
    printHelp();
    process.exit(1);
  }

  const normalizedUrl = validateRemoteWorkerUrl(opts.url);
  const allowedGpus =
    opts.allowGpu.trim().toLowerCase() === "all"
      ? []
      : opts.allowGpu
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

  const persistDir = Boolean(opts.outputDir);
  const workDir = persistDir
    ? path.resolve(opts.outputDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), "gf-live-e2e-"));
  fs.mkdirSync(workDir, { recursive: true });

  const fixturesDir = path.join(workDir, "fixtures");
  const artifactsDir = path.join(workDir, "artifacts");
  fs.mkdirSync(artifactsDir, { recursive: true });

  const store = new FlowStore(workDir);
  store.updateSettings({
    remoteWorkerUrl: normalizedUrl,
    remoteWorkerToken: opts.token,
    remoteWorkerAllowedGpus: allowedGpus,
    remoteWorkerMonthlyCuCap: opts.monthlyCuCap,
  });
  const workflowStore = new FlowWorkflowStore(workDir);
  const jobRunner = new FlowJobRunner({ store });
  const runner = new FlowWorkflowRunner({ store, workflowStore, jobRunner });

  const client = new RemoteWorkerClient({
    url: normalizedUrl,
    token: opts.token,
    proxyServer: store.getState().settings.proxyServer,
  });

  try {
    console.log(`[E2E] Probing ${normalizedUrl}/v1/health ...`);
    const health = await client.healthCheck();
    assert.equal(health.ok, true, "Health check did not return ok: true");
    store.assertRemoteBudget({ gpuName: health.gpuName });
    store.updateRemoteHealthSnapshot(health);

    console.log(
      `[E2E] Connected: GPU=${health.gpuName} VRAM=${health.vramFreeGb}/${health.vramTotalGb}GB ` +
        `capabilities=[${(health.capabilities || []).join(", ")}] idleRemaining=${health.idleRemainingSec}s`
    );

    const capabilities = new Set(health.capabilities || []);
    let targetTasks = [];
    if (opts.tasks && opts.tasks.length > 0) {
      targetTasks = opts.tasks;
    } else if (opts.profile === "auto") {
      targetTasks = PROFILE_TASKS.all.filter((t) => capabilities.has(t));
    } else if (PROFILE_TASKS[opts.profile]) {
      targetTasks = PROFILE_TASKS[opts.profile];
    } else {
      throw new Error(`Unknown profile: ${opts.profile}`);
    }

    assert.ok(targetTasks.length > 0, "No capabilities matched target tasks to test.");
    for (const task of targetTasks) {
      assert.ok(
        capabilities.has(task),
        `Worker does not advertise capability "${task}" (available: ${[...capabilities].join(", ")})`
      );
    }

    const fixtures = generateTestFixtures(fixturesDir);
    for (const taskType of targetTasks) {
      store.assertRemoteBudget({ gpuName: health.gpuName });
      await runSingleTaskCheck({
        client,
        store,
        gpuName: health.gpuName,
        taskType,
        fixtures,
        artifactsDir,
      });
    }

    if (targetTasks.includes("motion_transfer") && targetTasks.includes("bgm_gen")) {
      store.assertRemoteBudget({ gpuName: health.gpuName });
      await runPresetMmdCheck({ store, workflowStore, runner, fixtures });
    }

    console.log(`\n[E2E] Final CU Ledger: ${JSON.stringify(store.getRemoteLedger())}`);

    if (opts.shutdown) {
      console.log("[E2E] Sending POST /v1/shutdown ...");
      const sd = await client.shutdown();
      assert.equal(sd.ok, true);
      store.markRemoteShutdown();
      console.log("[E2E] Remote GPU shutdown acknowledged.");
    }

    console.log("\n[E2E] ALL CHECKS PASSED.");
  } catch (err) {
    console.error(`\n[E2E FAILED] ${redactWorkerSecrets(err?.message || String(err), opts.token)}`);
    process.exitCode = 1;
  } finally {
    await runner.shutdown().catch(() => {});
    jobRunner.shutdown();
    if (!persistDir) {
      fs.rmSync(workDir, { recursive: true, force: true });
    } else {
      console.log(`[E2E] Artifacts preserved at ${workDir}`);
    }
  }
}

await main();
