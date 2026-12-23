import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NOTEBOOK_PATH = path.resolve(__dirname, "../colab/google_flow_worker.ipynb");

function loadNotebook() {
  assert.ok(fs.existsSync(NOTEBOOK_PATH), `Notebook missing at ${NOTEBOOK_PATH}`);
  const raw = fs.readFileSync(NOTEBOOK_PATH, "utf8");
  const nb = JSON.parse(raw);
  return { raw, nb };
}

function getCellSource(cell) {
  return Array.isArray(cell?.source) ? cell.source.join("") : String(cell?.source || "");
}

test("colab/google_flow_worker.ipynb is valid nbformat 4 JSON and all Python code cells pass ast.parse", () => {
  const { nb } = loadNotebook();

  assert.equal(nb.nbformat, 4);
  assert.ok(Number.isInteger(nb.nbformat_minor) && nb.nbformat_minor >= 0);
  assert.ok(Array.isArray(nb.cells) && nb.cells.length >= 5);

  const markdownCells = nb.cells.filter((c) => c.cell_type === "markdown");
  const codeCells = nb.cells.filter((c) => c.cell_type === "code");
  assert.ok(markdownCells.length >= 1, "Expected at least 1 markdown intro cell");
  assert.ok(codeCells.length >= 4, "Expected at least 4 Python code cells");

  const pySources = codeCells.map((c) => getCellSource(c));
  const checkScript = [
    "import ast, json, sys",
    "cells = json.loads(sys.stdin.read())",
    "for idx, src in enumerate(cells):",
    "    ast.parse(src, filename=f'cell_{idx}')",
    "print(f'AST_OK:{len(cells)}')",
  ].join("\n");

  let stdout = "";
  let lastErr = null;
  for (const pyBin of ["python3", "python"]) {
    try {
      stdout = execFileSync(pyBin, ["-c", checkScript], {
        input: JSON.stringify(pySources),
        encoding: "utf8",
      });
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  assert.match(stdout.trim(), /^AST_OK:\d+$/);
});

test("colab/google_flow_worker.ipynb implements all 6 taskTypes, profiles (Phase2 includes bgm_gen), security & streaming protocol", () => {
  const { nb } = loadNotebook();
  const codeText = nb.cells
    .filter((c) => c.cell_type === "code")
    .map((c) => getCellSource(c))
    .join("\n\n");

  // All 6 taskTypes
  for (const taskType of [
    "bgm_gen",
    "video_upscale",
    "motion_transfer",
    "sfx_gen",
    "tts_lipsync",
    "video_matting",
  ]) {
    assert.ok(codeText.includes(taskType), `Missing taskType handler/reference: ${taskType}`);
  }

  // Profiles & Phase2_MotionTransfer includes bgm_gen
  for (const profile of [
    "Phase1_BGM_Upscale",
    "Phase2_MotionTransfer",
    "Phase3_Audio_Matting",
    "Custom",
  ]) {
    assert.ok(codeText.includes(profile), `Missing Colab profile: ${profile}`);
  }
  const phase2LineMatch = codeText.match(/Phase2_MotionTransfer[\s\S]{0,200}/);
  assert.ok(phase2LineMatch, "Phase2_MotionTransfer mapping block missing");
  assert.ok(
    phase2LineMatch[0].includes("motion_transfer") && phase2LineMatch[0].includes("bgm_gen"),
    "Phase2_MotionTransfer must enable both motion_transfer and bgm_gen"
  );
  assert.ok(
    codeText.includes('"ftfy"'),
    "motion_transfer dependencies must include ftfy for WanPipeline text preprocessing"
  );
  assert.ok(
    codeText.includes('"torchao>=0.15.0"'),
    "motion_transfer dependencies must require torchao>=0.15.0 for diffusers compatibility"
  );
  assert.ok(
    codeText.includes('"sageattention>=2.1.1"'),
    "motion_transfer dependencies must require sageattention>=2.1.1"
  );
  assert.ok(
    codeText.includes("PYTORCH_CUDA_ALLOC_CONF") &&
      codeText.includes("expandable_segments:True") &&
      codeText.includes("HF_XET_HIGH_PERFORMANCE"),
    "Colab notebook must set PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True and HF_XET_HIGH_PERFORMANCE=1"
  );
  assert.ok(
    codeText.includes("MAX_SESSION_MINUTES = 180") && codeText.includes("busy_grace_sec"),
    "Watchdog must default MAX_SESSION_MINUTES to 180 and defer unassign while jobs are busy"
  );
  assert.ok(
    codeText.includes("ENV_DEP_MANIFEST") &&
      codeText.includes("dep_hash") &&
      codeText.includes("COMFYUI_PINNED_REPOS") &&
      codeText.includes("motion_transfer_comfy"),
    "EnvCache key must hash the full dependency manifest including pinned ComfyUI repo SHAs"
  );
  assert.ok(
    codeText.includes("probe_system_ram_gb") && codeText.includes('"systemRamGb"'),
    "Notebook must probe system RAM"
  );
  assert.ok(
    codeText.includes("PIP_TARGET_DIR") &&
      codeText.includes('"--target"') &&
      !codeText.includes('"-m", "venv"'),
    "EnvCache must use pip --target overlay instead of venv (Colab Python 3.13 lacks ensurepip)"
  );
  assert.ok(
    codeText.includes("sys.version_info >= (3, 13)") &&
      codeText.includes("no wheel for Python"),
    "Cell 2 must skip redundant sageattention installs on Python >= 3.13"
  );
  // Architecture A invariants: headless ComfyUI + Kijai WanVideoWrapper + 2-stage ONNX gate + FP8 Scaled + LightX2V
  assert.ok(
    codeText.includes("class ComfyUIBridge") &&
      codeText.includes('env["PYTHONPATH"]') &&
      codeText.includes("bridge.stop()") &&
      codeText.includes("bridge.free_vram") &&
      codeText.includes("/interrupt") &&
      codeText.includes("execution_error") &&
      codeText.includes("execution_interrupted") &&
      codeText.includes('job.get("cancel_event")') &&
      !codeText.includes("cancelRequested") &&
      codeText.includes("import socket") &&
      codeText.includes("_prune_conflicting_target_packages") &&
      codeText.includes('"torchsde"') &&
      codeText.includes('"color-matcher"'),
    "ComfyUIBridge & Cell 2 must propagate PYTHONPATH, use cancel_event with 10s stop fallback, include torchsde, and prune conflicting torch/nvidia overlay packages"
  );
  assert.equal(
    /if _pkg_name in \([^)]*"torchsde"[^)]*\):/.test(codeText),
    false,
    "Cell 2 must not filter out torchsde from ComfyUI requirements"
  );
  assert.ok(
    codeText.includes('"force_size": "Custom"') &&
      codeText.includes('"pix_fmt": "yuv420p"') &&
      codeText.includes('"colormatch": "mkl" if aligned_frames > 77 else "disabled"') &&
      codeText.includes('det_root = LOCAL_CACHE_ROOT / "onnx_detection"'),
    "ComfyUI workflow must set VHS force_size/pix_fmt, multi-window mkl colormatch, and keep 2.5GB ONNX weights on local NVMe"
  );
  assert.ok(
    codeText.includes("Wan2_2-Animate-14B_fp8_e4m3fn_scaled_KJ.safetensors") &&
      codeText.includes("lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors") &&
      codeText.includes("umt5-xxl-enc-fp8_e4m3fn.safetensors") &&
      codeText.includes("Wan2_1_VAE_bf16.safetensors") &&
      codeText.includes("clip_vision_h.safetensors") &&
      codeText.includes("symlink_to"),
    "Stage 2 must symlink pre-quantized FP8 Scaled Wan 2.2 Animate + LightX2V LoRA + UMT5/VAE/CLIP weights without double disk usage"
  );
  assert.ok(
    codeText.includes("use_lightx2v") &&
      codeText.includes("elif steps <= 8:") &&
      codeText.includes("elif steps <= 12:") &&
      codeText.includes("eff_face_strength") &&
      codeText.includes("exact_duration_sec") &&
      codeText.includes("WanVideoBlockSwap") &&
      codeText.includes("blocks_to_swap") &&
      codeText.includes("WanVideoAnimateEmbeds") &&
      codeText.includes('mode == "mix"') &&
      codeText.includes("ImageToMask"),
    "Wan 2.2 ComfyUI workflow must support 3-tier LightX2V/CFG split, adaptive face_strength, exact duration trim, WanVideoBlockSwap, and mix mode masks"
  );
  assert.ok(
    codeText.includes("_stage1_onnx_preprocess_and_gate") &&
      codeText.includes("CUDAExecutionProvider") &&
      codeText.includes("[ONNX_CUDA_FALLBACK]") &&
      codeText.includes("[PREPROCESS_QUALITY_GATE]") &&
      codeText.includes("yolov10m.onnx") &&
      codeText.includes("vitpose_h_wholebody_model.onnx") &&
      codeText.includes("minFaceHitRatio") &&
      codeText.includes("allowLowQualityFallback"),
    "Stage 1 must enforce CUDAExecutionProvider on YOLOv10m/ViTPose ONNX and fail fast via PREPROCESS_QUALITY_GATE"
  );
  const stage1CallIdx = codeText.indexOf("stage1 = _stage1_onnx_preprocess_and_gate(");
  const stage2LinkIdx = codeText.indexOf('_link_hf_model_to_comfy("Kijai/WanVideo_comfy_fp8_scaled"');
  assert.ok(
    stage1CallIdx > 0 && stage2LinkIdx > stage1CallIdx,
    "Stage 1 ONNX preprocess quality gate must execute BEFORE downloading/linking 22 GB Wan 2.2 main weights"
  );
  assert.ok(
    codeText.includes("_compute_wan_dimensions") &&
      codeText.includes("_resize_crop_to_fill") &&
      codeText.includes('params.get("prompt")') &&
      codeText.includes("总进度"),
    "motion_transfer must preserve adaptive crop-to-fill aspect ratio, custom prompt passthrough, and overall progress reporting"
  );

  // Constant-time auth & strong random token
  assert.ok(codeText.includes("hmac.compare_digest"), "Must verify Bearer token with hmac.compare_digest");
  assert.ok(codeText.includes("token_urlsafe"), "Must generate random Bearer token via secrets.token_urlsafe");

  // Streaming upload (chunked read, not full await file.read()) & artifact primary/mask + Range + SHA-256
  assert.match(codeText, /\.read\(\s*(?:1024\s*\*\s*1024|1048576|CHUNK_SIZE)/);
  assert.equal(/await\s+\w+\.read\(\s*\)/.test(codeText), false, "Must not buffer entire upload with await file.read()");
  assert.ok(codeText.includes("/v1/health"), "Missing /v1/health endpoint");
  assert.ok(codeText.includes("/v1/jobs"), "Missing /v1/jobs endpoint");
  assert.ok(codeText.includes("/artifact"), "Missing /artifact endpoint");
  assert.ok(codeText.includes("primary") && codeText.includes("mask"), "Artifact endpoint must support ?kind=primary|mask");
  assert.ok(codeText.includes("206") || codeText.includes("Content-Range"), "Artifact endpoint must support HTTP Range 206");
  assert.ok(codeText.includes("X-Artifact-SHA256"), "Artifact endpoint must emit X-Artifact-SHA256 header");
  assert.ok(codeText.includes("idempotencyKey"), "Must support idempotencyKey deduplication");

  // Watchdog idle reset on job finish & 1.5s shutdown grace delay
  assert.ok(codeText.includes("runtime.unassign"), "Watchdog/shutdown must call google.colab.runtime.unassign()");
  assert.match(codeText, /last_activity_ts\s*=\s*time\.time\(\)/);
  assert.ok(codeText.includes("/v1/shutdown"), "Missing /v1/shutdown endpoint");
  assert.match(codeText, /(?:Timer\(\s*1\.5|sleep\(\s*1\.5)/, "/v1/shutdown must delay ~1.5s before runtime.unassign()");

  // Compatibility hardening & Drive cache
  assert.ok(
    codeText.includes("functional_tensor") && codeText.includes("torchvision"),
    "Must include basicsr torchvision.transforms.functional_tensor compatibility shim"
  );
  assert.ok(
    codeText.includes("sm_75") || codeText.includes("T4"),
    "Must detect T4 / sm_75 GPU capability"
  );
  assert.ok(
    codeText.includes("float16") && codeText.includes("sdpa"),
    "Must fall back to float16 + sdpa on T4"
  );
  assert.ok(
    codeText.includes("google_flow_worker_cache") && codeText.includes("HF_HOME") && codeText.includes("TORCH_HOME"),
    "Must configure Drive HF_HOME/TORCH_HOME cache"
  );
  assert.ok(
    codeText.includes("cloudflared") && codeText.includes("trycloudflare.com"),
    "Must launch cloudflared quick tunnel"
  );
  assert.ok(
    codeText.includes("TUNNEL_PROVIDER") &&
      codeText.includes("NGROK_AUTHTOKEN") &&
      codeText.includes("ngrok-v3-stable-linux-amd64"),
    "Must support ngrok v3 as alternate tunnel provider"
  );
});

test("motion_transfer default steps=6 is consistent across schema, presets, runner, and UI", () => {
  const root = path.resolve(__dirname, "..");
  const schemaSrc = fs.readFileSync(path.join(root, "server/workflow-schemas.mjs"), "utf8");
  const presetSrc = fs.readFileSync(path.join(root, "server/workflow-presets.mjs"), "utf8");
  const runnerSrc = fs.readFileSync(path.join(root, "server/workflow-runner.mjs"), "utf8");
  const utilsSrc = fs.readFileSync(path.join(root, "ui/src/lib/workflow-utils.ts"), "utf8");
  const nodeUiSrc = fs.readFileSync(path.join(root, "ui/src/components/workflow/nodes/MotionTransferNode.tsx"), "utf8");

  assert.match(schemaSrc, /MotionTransferConfigSchema[\s\S]{0,400}steps:[\s\S]{0,120}\.default\(6\)/);
  assert.match(presetSrc, /type:\s*"motion_transfer"[\s\S]{0,300}steps:\s*6/);
  assert.match(runnerSrc, /steps:\s*cfg\.steps\s*\?\?\s*6/);
  assert.match(utilsSrc, /case "motion_transfer":[\s\S]{0,200}steps:\s*6/);
  assert.match(nodeUiSrc, /cfg\.steps\s*\?\?\s*6/);
});

test("motion_transfer supports pluggable engines (wan22_animate + steadydancer) across schema, runner, UI, and Colab notebook", () => {
  const root = path.resolve(__dirname, "..");
  const schemaSrc = fs.readFileSync(path.join(root, "server/workflow-schemas.mjs"), "utf8");
  const runnerSrc = fs.readFileSync(path.join(root, "server/workflow-runner.mjs"), "utf8");
  const nodeUiSrc = fs.readFileSync(path.join(root, "ui/src/components/workflow/nodes/MotionTransferNode.tsx"), "utf8");
  const nb = JSON.parse(fs.readFileSync(NOTEBOOK_PATH, "utf8"));
  const nbSrc = nb.cells
    .filter((c) => c.cell_type === "code")
    .map((c) => (Array.isArray(c.source) ? c.source.join("") : String(c.source || "")))
    .join("\n");

  assert.match(schemaSrc, /engine:\s*z\.enum\(\["wan22_animate",\s*"steadydancer"\]\)\.default\("wan22_animate"\)/);
  assert.match(schemaSrc, /poseStrengthSpatial:/);
  assert.match(schemaSrc, /poseStrengthTemporal:/);
  assert.match(runnerSrc, /engine === "steadydancer"/);
  assert.match(runnerSrc, /poseStrengthSpatial:/);
  assert.match(runnerSrc, /poseStrengthTemporal:/);
  assert.match(nodeUiSrc, /wfMotionEngineSteadyDancer/);
  assert.match(nodeUiSrc, /poseStrengthSpatial/);
  assert.ok(nbSrc.includes("Wan21_SteadyDancer_fp8_e4m3fn_scaled_KJ.safetensors"));
  assert.ok(nbSrc.includes("WanVideoImageToVideoEncode"));
  assert.ok(nbSrc.includes("WanVideoAddSteadyDancerEmbeds"));
  assert.ok(nbSrc.includes('workflow["4"]["inputs"].pop("retarget_image", None)'));
  assert.ok(nbSrc.includes('sd_embed_inputs["pose_latents_negative"] = ["19", 0]'));
  assert.ok(nbSrc.includes("WanVideoContextOptions"));
  assert.ok(nbSrc.includes('f"motion_transfer_comfy:{engine}"'));
  assert.ok(nbSrc.includes("free_vram(unload_models=True)"));
  assert.ok(nbSrc.includes('engine != "steadydancer" and face_ratio < min_face_ratio'));
  assert.match(nbSrc, /"WanVideoImageToVideoEncode"[\s\S]{0,400}"tiled_vae":\s*True/);
});
