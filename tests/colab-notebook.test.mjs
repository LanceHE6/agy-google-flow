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
      codeText.includes('"colormatch": "mkl" if (aligned_frames > 77 and mode != "mix") else "disabled"') &&
      codeText.includes('det_root = LOCAL_CACHE_ROOT / "onnx_detection"'),
    "ComfyUI workflow must set VHS force_size/pix_fmt, multi-window mkl colormatch (disabled in mix mode), and keep 2.5GB ONNX weights on local NVMe"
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

test("motion_transfer, video_matting, and video_upscale support anime preset, RIFE scene-cut interpolation, SAM2 YOLO box, pixel maskVideo, auxReferenceImage, One-Euro smoothing, and T4 pose fallback", () => {
  const root = path.resolve(__dirname, "..");
  const schemaSrc = fs.readFileSync(path.join(root, "server/workflow-schemas.mjs"), "utf8");
  const runnerSrc = fs.readFileSync(path.join(root, "server/workflow-runner.mjs"), "utf8");
  const mtUiSrc = fs.readFileSync(path.join(root, "ui/src/components/workflow/nodes/MotionTransferNode.tsx"), "utf8");
  const upUiSrc = fs.readFileSync(path.join(root, "ui/src/components/workflow/nodes/VideoUpscaleNode.tsx"), "utf8");
  const nb = JSON.parse(fs.readFileSync(NOTEBOOK_PATH, "utf8"));
  const nbSrc = nb.cells
    .filter((c) => c.cell_type === "code")
    .map((c) => (Array.isArray(c.source) ? c.source.join("") : String(c.source || "")))
    .join("\n");

  // Schema & UI invariants
  assert.match(schemaSrc, /modelPreset:\s*z\.enum\(\["general",\s*"anime"\]\)\.default\("general"\)/);
  assert.match(schemaSrc, /targetFps:\s*z\.enum\(\["keep",\s*"24",\s*"30",\s*"60"\]\)\.default\("keep"\)/);
  assert.match(schemaSrc, /interpolator:\s*z\.enum\(\["rife",\s*"minterpolate"\]\)\.default\("rife"\)/);
  assert.match(schemaSrc, /stylePreset:\s*z\.enum\(\["general",\s*"anime"\]\)\.default\("general"\)/);
  assert.match(schemaSrc, /id:\s*"auxCharacter"/);
  assert.match(schemaSrc, /id:\s*"mask"/);
  assert.match(runnerSrc, /files\.auxReferenceImage/);
  assert.match(runnerSrc, /files\.maskVideo/);
  assert.match(mtUiSrc, /auxCharacter/);
  assert.match(mtUiSrc, /useRelightLora/);
  assert.match(mtUiSrc, /poseSmooth/);
  assert.match(upUiSrc, /wfUpscaleModelAnime/);
  assert.match(upUiSrc, /wfUpscaleInterpRife/);

  // Colab worker invariants (verified mirrors, O(1) RIFE, box-only SAM2, ONNX+IP-Adapter T4 fallback)
  assert.ok(nbSrc.includes("realesr-animevideov3.pth"));
  assert.ok(nbSrc.includes("RealESRGAN_x4plus_anime_6B.pth"));
  assert.ok(nbSrc.includes("marduk191/rife") && nbSrc.includes("rife49.pth"));
  assert.ok(nbSrc.includes('rife_mod.IFNet(arch_ver="4.7")'));
  assert.ok(nbSrc.includes("def _decide_fps_action("));
  assert.ok(nbSrc.includes("def _is_scene_cut_frame("));
  assert.ok(nbSrc.includes("def _interpolate_video_rife("));
  assert.ok(nbSrc.includes("def _ensure_yolo_det_weight("));
  assert.ok(nbSrc.includes("class _OneEuroScalarFilter"));
  assert.ok(nbSrc.includes("def _smooth_and_interpolate_boxes("));
  assert.ok(nbSrc.includes("def _expand_mask_fast("));
  assert.ok(nbSrc.includes("def _prepare_custom_mask_video("));
  assert.ok(nbSrc.includes('"auxReferenceImage"') && nbSrc.includes('"maskVideo"'));
  assert.ok(nbSrc.includes('workflow["7"]["inputs"]["image_2"] = ["22", 0]'));
  assert.ok(nbSrc.includes("WanAnimate_relight_lora_fp16_resized_from_128_to_dynamic_22.safetensors"));
  assert.ok(nbSrc.includes("SAM2 使用 YOLOv10m 人物框定位 (box-only)"));
  assert.ok(nbSrc.includes("AnimateDiffControlNetPipeline"));
  assert.ok(nbSrc.includes("ip_adapter_image=t4_ref_image"));
  assert.ok(nbSrc.includes("stable-diffusion-v1-5/stable-diffusion-v1-5"));
  assert.ok(nbSrc.includes('retarget_pose = bool(params.get("retargetPose", False))'));
  assert.ok(nbSrc.includes('"retarget_padding": 64 if retarget_pose else 0'));
  assert.ok(nbSrc.includes('blocks_to_swap = 32 if resolution == "720p"'));
  assert.equal(nbSrc.includes("from controlnet_aux import DWposeDetector\n            from diffusers import AnimateDiffControlNetPipeline"), false);
  assert.equal(nbSrc.includes("while len(raw_masks) < 600:"), false);
});

test("colab worker pure Python helpers behave correctly (_decide_fps_action, _OneEuroScalarFilter, _smooth_and_interpolate_boxes)", () => {
  const { nb } = loadNotebook();
  const cell3 = nb.cells.find((c) => c.id === "cell-3-worker-app");
  assert.ok(cell3, "cell-3-worker-app missing");
  const cell3Src = getCellSource(cell3);

  const testPy = `
import ast, json, sys
src = sys.stdin.read()
tree = ast.parse(src)
wanted = {"_decide_fps_action", "_OneEuroScalarFilter", "_smooth_and_interpolate_boxes", "_compute_timestamp_aligned_mask_indices"}
ns = {}
for node in tree.body:
    if isinstance(node, (ast.FunctionDef, ast.ClassDef)) and node.name in wanted:
        seg = ast.get_source_segment(src, node)
        exec(compile(seg, node.name, "exec"), ns)

assert wanted.issubset(ns.keys()), f"Missing helpers: {wanted - set(ns.keys())}"

# 0. _compute_timestamp_aligned_mask_indices: long mask (30s@24fps=720f) with 15s@16fps (240f) driving clip MUST align to first 15s (~360f), NOT stretch to 719
align = ns["_compute_timestamp_aligned_mask_indices"]
idxs_long = align(720, 24.0, 240, 16.0)
assert len(idxs_long) == 240
assert idxs_long[0] == 0
assert 355 <= idxs_long[-1] <= 365, f"Mask stretched instead of timestamp-aligned: last={idxs_long[-1]}"
# Short mask clamps safely to last frame
idxs_short = align(100, 24.0, 240, 16.0)
assert idxs_short[-1] == 99

# 1. _decide_fps_action must never invoke minterpolate when downsampling or equal FPS
decide = ns["_decide_fps_action"]
assert decide(24.0, "keep", "rife") == "keep"
assert decide(24.0, "24", "rife") == "keep"
assert decide(30.0, "24", "rife") == "ffmpeg_fps"
assert decide(30.0, "24", "minterpolate") == "ffmpeg_fps"
assert decide(16.0, "24", "rife") == "rife"
assert decide(16.0, "60", "minterpolate") == "minterpolate"

# 2. _smooth_and_interpolate_boxes: short gap linear interpolation + long gap filter reset
smooth = ns["_smooth_and_interpolate_boxes"]
seq = [
    (10.0, 20.0, 50.0, 80.0),
    None,
    None,
    (40.0, 50.0, 80.0, 110.0),
    None, None, None, None, None, None, None,  # 7-frame gap > max_gap=6
    (500.0, 500.0, 600.0, 620.0),
]
res = smooth(seq, fps=16.0, max_gap=6)
assert len(res) == len(seq)
# Short gap (indices 1, 2) must be filled and monotonically between start & end
assert res[1] is not None and res[2] is not None
assert 10.0 < res[1][0] < res[2][0] < 40.0
# Long gap must remain None
assert all(res[i] is None for i in range(4, 11))
# After long gap, filter MUST reset so first frame lands exactly on (500, 500, 600, 620)
assert res[11] == (500.0, 500.0, 600.0, 620.0), f"Filter did not reset after gap: {res[11]}"
print("BEHAVIOR_OK")
`;

  let stdout = "";
  let lastErr = null;
  for (const pyBin of ["python3", "python"]) {
    try {
      stdout = execFileSync(pyBin, ["-c", testPy], {
        input: cell3Src,
        encoding: "utf8",
      });
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  assert.equal(stdout.trim(), "BEHAVIOR_OK");
});

test("GPU-variant notebooks (G4 / A100) stay byte-identical to base L4 cells and include G4/Blackwell guards", () => {
  const baseNb = JSON.parse(fs.readFileSync(NOTEBOOK_PATH, "utf8"));
  assert.equal(baseNb.metadata?.colab?.gpuType, "L4");

  const cell1Src = baseNb.cells.find((c) => c.id === "cell-1-params").source.join("");
  const cell2Src = baseNb.cells.find((c) => c.id === "cell-2-setup").source.join("");
  const cell3Src = baseNb.cells.find((c) => c.id === "cell-3-worker-app").source.join("");
  assert.ok(cell1Src.includes("[Runtime GPU]"), "Cell 1 must probe and print [Runtime GPU]");
  assert.ok(cell2Src.includes("RTX PRO 6000"), "Cell 2 must detect Colab G4 (RTX PRO 6000)");
  assert.ok(cell2Src.includes('"isG4": is_g4'), "Cell 2 GPU_INFO must expose isG4");
  assert.ok(cell2Src.includes("cc_major < 12"), "Cell 2 must guard Blackwell sm_120 from Triton SageAttention");
  assert.ok(cell3Src.includes("def _compute_aligned_frames_up("), "Cell 3 must upward-align 4n+1 frames");
  assert.ok(
    cell3Src.includes('_pad_mp4_tail_frames(Path(stage1["maskMp4"])'),
    "Cell 3 must call _pad_mp4_tail_frames in mix mode when aligned_frames != num_frames"
  );
  assert.ok(
    cell3Src.includes('target_out_frames = max(1, num_frames - 1) if start_ref_applied else num_frames') &&
      cell3Src.includes('"-frames:v", str(int(target_out_frames))'),
    "Cell 3 must frame-accurately trim padded tail frames (and subtract 1 frame when start_ref_image is applied)"
  );
  assert.ok(
    cell3Src.includes('else ["start_ref_image"]') &&
      cell3Src.includes('"startRefImage"') &&
      cell3Src.includes('params.get("targetOutFrames")') &&
      cell3Src.includes('mode != "mix"') &&
      cell3Src.includes('workflow["13"]["inputs"]["start_ref_image"] = ["23", 0]') &&
      cell3Src.includes('"startRefApplied": bool(start_ref_applied)'),
    "Cell 3 must gate start_ref_image workerFeature on >=20GB non-T4 GPUs, respect targetOutFrames, guard mix colormatch, wire node 23 into WanVideoAnimateEmbeds, and report startRefApplied"
  );
  assert.ok(cell3Src.includes('"face_padding": 0'), "Cell 3 PoseAndFaceDetection must keep face_padding=0 for crisp face crops");
  assert.ok(cell3Src.includes('"hand_stick_width": -1'), "Cell 3 DrawViTPose must keep hand_stick_width=-1 (1px at 720p)");
  assert.ok(cell2Src.includes("def patch_wan_animate_hand_threshold("), "Cell 2 must provide dynamic anime hand threshold patch");

  // Behavior test for Cell 2 patch_wan_animate_hand_threshold (idempotency + runtime override)
  const handPatchTestPy = `
import ast, os, sys, tempfile
from pathlib import Path
src = sys.stdin.read()
tree = ast.parse(src)
ns = {"Path": Path}
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name == "patch_wan_animate_hand_threshold":
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<nb2>", "exec"), ns)
patch_fn = ns["patch_wan_animate_hand_threshold"]
with tempfile.TemporaryDirectory() as td:
    hv = Path(td) / "custom_nodes" / "ComfyUI-WanAnimatePreprocess" / "pose_utils" / "human_visualization.py"
    hv.parent.mkdir(parents=True, exist_ok=True)
    hv.write_text(
        "def draw_handpose_new(canvas, keypoints, stickwidth_type='v2', hand_score_th=0.6, hand_stick_width=4):\\n"
        "    eps = 0.01\\n"
        "    return hand_score_th\\n",
        encoding="utf-8",
    )
    assert patch_fn(Path(td)) is True
    assert patch_fn(Path(td)) is True  # idempotent
    patched_src = hv.read_text(encoding="utf-8")
    th_file = Path(td) / "th.txt"
    th_file.write_text("0.35", encoding="utf-8")
    os.environ["GF_HAND_SCORE_TH_FILE"] = str(th_file)
    mod_ns = {}
    exec(compile(patched_src, str(hv), "exec"), mod_ns)
    assert abs(mod_ns["draw_handpose_new"](None, None, hand_score_th=0.5) - 0.35) < 1e-6
print("HAND_PATCH_OK")
`;
  let handPatchOut = "";
  for (const pyBin of ["python3", "python"]) {
    try {
      handPatchOut = execFileSync(pyBin, ["-c", handPatchTestPy], { input: cell2Src, encoding: "utf8" });
      break;
    } catch {}
  }
  assert.ok(handPatchOut.trim().endsWith("HAND_PATCH_OK"), `Unexpected output: ${handPatchOut}`);

  // Behavior test for _compute_aligned_frames_up
  const alignTestPy = `
import ast, sys
src = sys.stdin.read()
tree = ast.parse(src)
ns = {}
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name == "_compute_aligned_frames_up":
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<nb>", "exec"), ns)
fn = ns["_compute_aligned_frames_up"]
assert fn(1) == 5
assert fn(5) == 5
assert fn(6) == 9
assert fn(160) == 161
assert fn(161) == 161
assert fn(162) == 165
assert fn(180) == 181
assert fn(240) == 241
assert fn(241) == 241
assert fn(250) == 241
print("ALIGN_UP_OK")
`;
  let alignOut = "";
  for (const pyBin of ["python3", "python"]) {
    try {
      alignOut = execFileSync(pyBin, ["-c", alignTestPy], { input: cell3Src, encoding: "utf8" });
      break;
    } catch {}
  }
  assert.equal(alignOut.trim(), "ALIGN_UP_OK");

  const colabDir = path.dirname(NOTEBOOK_PATH);
  for (const { file, gpuType } of [
    { file: "google_flow_worker_g4.ipynb", gpuType: "G4" },
    { file: "google_flow_worker_a100.ipynb", gpuType: "A100" },
    { file: "google_flow_worker_t4.ipynb", gpuType: "T4" },
  ]) {
    const variantPath = path.join(colabDir, file);
    assert.ok(fs.existsSync(variantPath), `Missing GPU variant notebook: ${file}`);
    const variantNb = JSON.parse(fs.readFileSync(variantPath, "utf8"));
    assert.equal(variantNb.metadata?.colab?.gpuType, gpuType);
    assert.deepEqual(variantNb.cells, baseNb.cells, `${file} cells drifted from google_flow_worker.ipynb`);
  }
});
