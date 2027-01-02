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

test("colab/google_flow_worker.ipynb implements all 7 taskTypes (v1.4.0), profiles (Phase2 includes bgm_gen, Phase4 MiniMax-H3), security & streaming protocol", () => {
  const { nb } = loadNotebook();
  const codeText = nb.cells
    .filter((c) => c.cell_type === "code")
    .map((c) => getCellSource(c))
    .join("\n\n");

  // All 7 taskTypes + version 1.4.0
  for (const taskType of [
    "bgm_gen",
    "video_upscale",
    "motion_transfer",
    "minimax_h3_video",
    "sfx_gen",
    "tts_lipsync",
    "video_matting",
  ]) {
    assert.ok(codeText.includes(taskType), `Missing taskType handler/reference: ${taskType}`);
  }
  assert.ok(codeText.includes('version="1.4.0"'), "FastAPI worker app must declare version 1.4.0");

  // Profiles & Phase2_MotionTransfer includes bgm_gen, Phase4_MiniMaxH3 includes minimax_h3
  for (const profile of [
    "Phase1_BGM_Upscale",
    "Phase2_MotionTransfer",
    "Phase3_Audio_Matting",
    "Phase4_MiniMaxH3",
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
  const phase4LineMatch = codeText.match(/"Phase4_MiniMaxH3"\s*:\s*\[[^\]]+\]/);
  assert.ok(phase4LineMatch, "Phase4_MiniMaxH3 mapping block missing");
  assert.ok(
    phase4LineMatch[0].includes("minimax_h3") && phase4LineMatch[0].includes("bgm_gen"),
    "Phase4_MiniMaxH3 must enable both minimax_h3 and bgm_gen"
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

test("motion_transfer default steps=6 and minimax_h3 defaults are consistent across schema, presets, runner, and UI", () => {
  const root = path.resolve(__dirname, "..");
  const schemaSrc = fs.readFileSync(path.join(root, "server/workflow-schemas.mjs"), "utf8");
  const presetSrc = fs.readFileSync(path.join(root, "server/workflow-presets.mjs"), "utf8");
  const runnerSrc = fs.readFileSync(path.join(root, "server/workflow-runner.mjs"), "utf8");
  const utilsSrc = fs.readFileSync(path.join(root, "ui/src/lib/workflow-utils.ts"), "utf8");
  const nodeUiSrc = fs.readFileSync(path.join(root, "ui/src/components/workflow/nodes/MotionTransferNode.tsx"), "utf8");

  assert.match(schemaSrc, /MotionTransferConfigSchema[\s\S]{0,1200}steps:[\s\S]{0,120}\.default\(6\)/);
  assert.match(presetSrc, /id:\s*"preset_mmd_motion_bgm"[\s\S]{0,2200}type:\s*"motion_transfer"[\s\S]{0,400}engine:\s*"minimax_h3"[\s\S]{0,300}steps:\s*6/);
  assert.match(runnerSrc, /steps:\s*cfg\.steps\s*\?\?\s*6/);
  assert.match(utilsSrc, /case "motion_transfer":[\s\S]{0,300}engine:\s*"minimax_h3"[\s\S]{0,300}steps:\s*6/);
  assert.match(nodeUiSrc, /cfg\.steps\s*\?\?\s*6/);
});

test("motion_transfer supports pluggable engines (minimax_h3 default + wan22_animate + steadydancer) across schema, runner, UI, and Colab notebook", () => {
  const root = path.resolve(__dirname, "..");
  const schemaSrc = fs.readFileSync(path.join(root, "server/workflow-schemas.mjs"), "utf8");
  const runnerSrc = fs.readFileSync(path.join(root, "server/workflow-runner.mjs"), "utf8");
  const nodeUiSrc = fs.readFileSync(path.join(root, "ui/src/components/workflow/nodes/MotionTransferNode.tsx"), "utf8");
  const nb = JSON.parse(fs.readFileSync(NOTEBOOK_PATH, "utf8"));
  const nbSrc = nb.cells
    .filter((c) => c.cell_type === "code")
    .map((c) => (Array.isArray(c.source) ? c.source.join("") : String(c.source || "")))
    .join("\n");

  assert.match(
    schemaSrc,
    /engine:\s*z\.enum\(\["wan22_animate",\s*"steadydancer",\s*"minimax_h3"\]\)\.default\("minimax_h3"\)/
  );
  assert.match(schemaSrc, /poseStrengthSpatial:/);
  assert.match(schemaSrc, /poseStrengthTemporal:/);
  assert.match(runnerSrc, /engine === "steadydancer"/);
  assert.match(runnerSrc, /engine === "minimax_h3"/);
  assert.match(runnerSrc, /poseStrengthSpatial:/);
  assert.match(runnerSrc, /poseStrengthTemporal:/);
  assert.match(nodeUiSrc, /wfMotionEngineSteadyDancer/);
  assert.match(nodeUiSrc, /wfMotionEngineMinimaxH3/);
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

test("MiniMax-H3 dual-directory isolation, single-process VRAM mutex, NORMAL_VRAM launch flags, and AST-extracted Python pure helper behavior", () => {
  const { nb } = loadNotebook();
  const cell2 = nb.cells.find((c) => c.id === "cell-2-setup");
  const cell3 = nb.cells.find((c) => c.id === "cell-3-worker-app");
  assert.ok(cell2, "cell-2-setup missing");
  assert.ok(cell3, "cell-3-worker-app missing");
  const cell2Src = getCellSource(cell2);
  const cell3Src = getCellSource(cell3);

  // Structural invariants: dual-directory isolation, single-process VRAM mutex, NORMAL_VRAM (no --lowvram/--novram/--disable-smart-memory)
  assert.ok(
    cell2Src.includes('"908b255d84823bcd8449ce149bdd1ef3706a6490"') &&
      cell2Src.includes('COMFYUI_H3_COMMIT = "3640a9f"') &&
      cell2Src.includes('COMFYUI_H3_DIR = LOCAL_CACHE_ROOT / "ComfyUI_H3"'),
    "Cell 2 must isolate ComfyUI_H3@3640a9f from Wan ComfyUI@908b255d"
  );
  assert.ok(
    cell3Src.includes("_ACTIVE_COMFY_FLAVOR") &&
      cell3Src.includes("def get_comfy_bridge(") &&
      cell3Src.includes("other.stop()"),
    "Cell 3 must enforce single-process VRAM mutual exclusion via _ACTIVE_COMFY_FLAVOR and get_comfy_bridge"
  );
  const popenBlock = cell3Src.match(/self\.proc\s*=\s*subprocess\.Popen\([\s\S]{0,400}\)/);
  assert.ok(popenBlock, "ComfyUIBridge.start subprocess.Popen call not found");
  for (const forbiddenFlag of ["--lowvram", "--novram", "--disable-smart-memory"]) {
    assert.equal(
      popenBlock[0].includes(forbiddenFlag),
      false,
      `ComfyUIBridge.start must NOT pass ${forbiddenFlag} to ComfyUI / ComfyUI_H3`
    );
  }
  // Cross-module multipart upload alignment: /v1/jobs and _handle_motion_transfer_minimax_h3 must accept 'character'
  assert.ok(
    cell3Src.includes('if "character" not in saved_files and "referenceImage" not in saved_files:') &&
      cell3Src.includes('primary_keys=("character", "referenceImage", "auxCharacter", "auxReferenceImage")'),
    "Colab worker must accept character + auxCharacter multipart keys from workflow-runner for MiniMax-H3"
  );
  // P1-2: submit_job_endpoint synchronously validates MiniMax-H3 hardware and returns 400 GPU_VRAM_OR_RAM_INSUFFICIENT
  assert.ok(
    cell3Src.includes('if required_capability == "minimax_h3":') &&
      cell3Src.includes('status_code=400,') &&
      cell3Src.includes('content={"errorCode": err_code, "error": str(exc)}'),
    "submit_job_endpoint must synchronously check MiniMax-H3 hardware and return HTTP 400 GPU_VRAM_OR_RAM_INSUFFICIENT"
  );
  // P1-1: _handle_motion_transfer_minimax_h3 passes target_frames=num_frames_24, pad_to_frames=aligned_frames and trims tail
  assert.ok(
    cell3Src.includes("target_frames=num_frames_24,") &&
      cell3Src.includes("pad_to_frames=aligned_frames,") &&
      cell3Src.includes('"-frames:v", str(int(num_frames_24))'),
    "_handle_motion_transfer_minimax_h3 must preserve 1:1 speed with tail padding and trim back to num_frames_24"
  );
  // P2-5: Colab default controlNetStrength aligned to 0.8 (same as Schema/Runner/UI)
  assert.equal(
    cell3Src.includes("controlnet_strength: float = 0.85") ||
      cell3Src.includes('params.get("controlNetStrength") is not None else 0.85'),
    false,
    "Colab default controlNetStrength must be 0.8, not 0.85"
  );
  // P2-6: _generate_openpose_control_video must re-raise JobCancelledError before except Exception
  assert.match(
    cell3Src,
    /except JobCancelledError:\s*\n\s*raise\s*\n\s*except Exception as exc:/,
    "_generate_openpose_control_video must re-raise JobCancelledError before catching Exception"
  );
  // v1.4 Phase 2: true random seed + effectiveSeed returned in outputMeta and /v1/jobs/{job_id}
  assert.ok(
    cell3Src.includes("def resolve_minimax_h3_seed(") &&
      cell3Src.includes("secrets.randbelow(_MINIMAX_H3_MAX_SEED) + 1") &&
      cell3Src.includes('"effectiveSeed": effective_seed') &&
      cell3Src.includes('resp_payload["effectiveSeed"] = meta_obj["effectiveSeed"]'),
    "Cell 3 must resolve true random MiniMax-H3 seeds and return effectiveSeed in outputMeta & /v1/jobs/{job_id}"
  );

  // AST-extracted real Python subprocess behavior tests for Cell 2 (filter_h3_requirements_lines + check_minimax_h3_hardware)
  const cell2PyTest = `
import ast, sys
src = sys.stdin.read()
tree = ast.parse(src)
wanted = {"filter_h3_requirements_lines", "check_minimax_h3_hardware"}
ns = {}
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name in wanted:
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<cell2>", "exec"), ns)

assert wanted.issubset(ns.keys()), f"Missing helpers in cell2: {wanted - set(ns.keys())}"

filt = ns["filter_h3_requirements_lines"]
raw_lines = [
    "# comment line",
    "",
    "--extra-index-url https://download.pytorch.org/whl/cu130",
    "torch",
    "torch>=2.5.0",
    "torch==2.6.0+cu124",
    "torchvision>=0.20.0",
    "torchaudio",
    "torchsde",
    "torchao>=0.15.0",
    "comfy-aimdo>=0.1.0",
    "av>=17.1.0",
    "einops>=0.8.0",
    "torchsde",  # duplicate
]
res = filt(raw_lines)
assert res == ["torchsde", "torchao>=0.15.0", "comfy-aimdo>=0.1.0", "av>=17.1.0", "einops>=0.8.0"], f"Unexpected filtered reqs: {res}"
res_bgm = filt(["transformers>=4.50.0", "transformers", "torchsde", "torch>=2.5.0"], preserve_bgm_transformers=True)
assert res_bgm == ["transformers>=4.51.0,<4.58.0", "torchsde"], f"Unexpected bgm-safe filtered reqs: {res_bgm}"
res_bgm_hf = filt(
    ["transformers>=4.50.0", "huggingface-hub>=0.30.0", "huggingface_hub==2.8.0", "huggingface-hub", "torchsde", "torch>=2.5.0"],
    preserve_bgm_transformers=True,
)
assert res_bgm_hf == ["transformers>=4.51.0,<4.58.0", "huggingface-hub>=0.34.0,<1.0", "torchsde"], f"Unexpected bgm-safe hf filtered reqs: {res_bgm_hf}"
res_nobgm_hf = filt(["huggingface-hub>=0.30.0", "torchsde"], preserve_bgm_transformers=False)
assert res_nobgm_hf == ["huggingface-hub>=0.30.0", "torchsde"], f"Unexpected non-bgm hf filtered reqs: {res_nobgm_hf}"

# check_minimax_h3_hardware in cell 2
chk = ns["check_minimax_h3_hardware"]
for bad_gpu in [
    {"gpuName": "Tesla T4", "isT4": True, "vramTotalGb": 15.0, "systemRamGb": 12.7},
    {"gpuName": "LowVRAM", "isT4": False, "vramTotalGb": 19.5, "systemRamGb": 64.0},
    {"gpuName": "LowRAM", "isT4": False, "vramTotalGb": 24.0, "systemRamGb": 23.5},
]:
    raised = False
    try:
        chk(bad_gpu)
    except RuntimeError as e:
        raised = True
        assert getattr(e, "error_code", None) == "GPU_VRAM_OR_RAM_INSUFFICIENT", f"Missing error_code: {e}"
        assert "GPU_VRAM_OR_RAM_INSUFFICIENT" in str(e)
    assert raised, f"Expected GPU_VRAM_OR_RAM_INSUFFICIENT for {bad_gpu}"

for good_gpu in [
    {"gpuName": "NVIDIA L4", "isT4": False, "isL4": True, "vramTotalGb": 24.0, "systemRamGb": 53.0},
    {"gpuName": "NVIDIA A100-SXM4-40GB", "isT4": False, "isA100": True, "vramTotalGb": 40.0, "systemRamGb": 83.0},
    {"gpuName": "NVIDIA RTX PRO 6000", "isT4": False, "isG4": True, "vramTotalGb": 96.0, "systemRamGb": 180.0},
]:
    chk(good_gpu)

print("CELL2_H3_OK")
`;

  // AST-extracted real Python subprocess behavior tests for Cell 3 (all MiniMax-H3 pure functions)
  const cell3PyTest = `
import ast, re, sys, tempfile
from pathlib import Path
from typing import Any

src = sys.stdin.read()
tree = ast.parse(src)
wanted = {
    "check_minimax_h3_hardware",
    "select_minimax_h3_weights",
    "align_minimax_h3_frames",
    "resolve_minimax_h3_resolution",
    "resolve_minimax_h3_seed",
    "build_minimax_h3_motion_prompt",
    "build_minimax_h3_ref2va_workflow",
    "build_minimax_h3_fl2va_workflow",
    "_collect_numbered_file_paths",
    "_prepare_h3_video_24fps",
    "_resolve_h3_audio_mime_type",
    "_infer_h3_video_portrait",
    "_compute_h3_ref_video_frames",
}
ns = {"Any": Any, "Path": Path, "re": re, "secrets": __import__("secrets"), "shutil": __import__("shutil"), "subprocess": __import__("subprocess")}
for node in tree.body:
    if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.target.id == "_H3_AUDIO_MIME_BY_EXT":
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<cell3>", "exec"), ns)
    elif isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "_MINIMAX_H3_MAX_SEED" for t in node.targets):
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<cell3>", "exec"), ns)
    elif isinstance(node, ast.FunctionDef) and node.name in wanted:
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<cell3>", "exec"), ns)

assert wanted.issubset(ns.keys()), f"Missing helpers in cell3: {wanted - set(ns.keys())}"

# 1. check_minimax_h3_hardware (Cell 3)
chk = ns["check_minimax_h3_hardware"]
for bad in [
    {"gpuName": "Tesla T4", "isT4": True, "vramTotalGb": 16.0, "systemRamGb": 12.7},
    {"gpuName": "SmallGPU", "isT4": False, "vramTotalGb": 16.0, "systemRamGb": 40.0},
    {"gpuName": "SmallRAM", "isT4": False, "vramTotalGb": 24.0, "systemRamGb": 16.0},
]:
    ok = False
    try:
        chk(bad)
    except RuntimeError as e:
        ok = getattr(e, "error_code", None) == "GPU_VRAM_OR_RAM_INSUFFICIENT"
    assert ok, f"Cell3 check_minimax_h3_hardware failed for {bad}"

for good in [
    {"gpuName": "NVIDIA L4", "isT4": False, "isL4": True, "vramTotalGb": 24.0, "systemRamGb": 53.0},
    {"gpuName": "NVIDIA A100-SXM4-40GB", "isT4": False, "isA100": True, "vramTotalGb": 40.0, "systemRamGb": 83.0},
    {"gpuName": "NVIDIA RTX PRO 6000", "isT4": False, "isG4": True, "vramTotalGb": 96.0, "systemRamGb": 180.0},
]:
    chk(good)

# 2. select_minimax_h3_weights full matrix: G4 / A100 / L4 x cu130 / cu124 x ref2va / fl2va x low_vram_w6a8
sel = ns["select_minimax_h3_weights"]
g4 = {"isG4": True, "vramTotalGb": 96.0}
a100 = {"isA100": True, "vramTotalGb": 40.0}
l4 = {"isL4": True, "vramTotalGb": 24.0}

matrix_cases = [
    # (gpu, family, cuda, low_vram_w6a8, expected_quant, expected_dit, expected_cn)
    (g4,   "ref2va", "cu130", False, "int8_convrot", "minimax_h3_ref2va_pruned_int8_convrot.safetensors", "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors"),
    (g4,   "ref2va", "cu124", False, "bf16",         "minimax_h3_ref2va_pruned_bf16.safetensors",         "minimax_h3_fun_controlnet_union_2.0_bf16.safetensors"),
    (g4,   "fl2va",  "cu130", False, "int8_convrot", "minimax_h3_fl2va_pruned_int8_convrot.safetensors",  "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors"),
    (g4,   "fl2va",  "cu124", False, "bf16",         "minimax_h3_fl2va_pruned_bf16.safetensors",          "minimax_h3_fun_controlnet_union_2.0_bf16.safetensors"),
    (a100, "ref2va", "cu130", False, "int8_convrot", "minimax_h3_ref2va_pruned_int8_convrot.safetensors", "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors"),
    (a100, "ref2va", "cu130", True,  "int8_convrot", "minimax_h3_ref2va_pruned_int8_convrot.safetensors", "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors"),
    (a100, "ref2va", "cu124", False, "fp8_scaled",   "minimax_h3_ref2va_pruned_fp8_scaled.safetensors",   "minimax_h3_fun_controlnet_union_2.0_bf16.safetensors"),
    (a100, "fl2va",  "cu124", False, "fp8_scaled",   "minimax_h3_fl2va_pruned_fp8_scaled.safetensors",    "minimax_h3_fun_controlnet_union_2.0_bf16.safetensors"),
    (l4,   "ref2va", "cu130", False, "int8_convrot", "minimax_h3_ref2va_pruned_int8_convrot.safetensors", "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors"),
    (l4,   "ref2va", "cu130", True,  "w6a8",         "minimax_h3_ref2va_pruned_w6a8.safetensors",         "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors"),
    (l4,   "fl2va",  "cu130", True,  "w6a8",         "minimax_h3_fl2va_pruned_w6a8.safetensors",          "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors"),
    (l4,   "ref2va", "cu124", False, "fp8_scaled",   "minimax_h3_ref2va_pruned_fp8_scaled.safetensors",   "minimax_h3_fun_controlnet_union_2.0_bf16.safetensors"),
    (l4,   "fl2va",  "cu124", True,  "fp8_scaled",   "minimax_h3_fl2va_pruned_fp8_scaled.safetensors",    "minimax_h3_fun_controlnet_union_2.0_bf16.safetensors"),
]
for gpu, fam, cuda, w6a8, exp_q, exp_dit, exp_cn in matrix_cases:
    w = sel(gpu, fam, cuda_version=cuda, low_vram_w6a8=w6a8)
    assert w["ditQuant"] == exp_q, f"{gpu}/{fam}/{cuda}/w6a8={w6a8}: got {w['ditQuant']} != {exp_q}"
    assert w["dit"]["filename"] == exp_dit, f"dit filename mismatch: {w['dit']['filename']} != {exp_dit}"
    assert w["dit"]["repo"] == "Comfy-Org/MiniMax-H3"
    assert w["controlNet"]["filename"] == exp_cn
    assert w["controlNet"]["repo"] == "Comfy-Org/MiniMax-H3"
    assert w["textEncoder"]["repo"] == "Comfy-Org/MiniMax-H3"
    assert w["textEncoder"]["filename"] == "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"
    assert w["loras"]["characterSwap"]["repo"] == "akatz-ai/MiniMax-H3-Character-Swap-LoRA"
    assert w["loras"]["characterSwap"]["filename"] == "h3_character_swap_v1.5.safetensors"
    assert w["loras"]["ref2vaTurbo4Step"]["filename"] == "minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors"
    assert w["loras"]["fl2vaTurbo4Step"]["filename"] == "minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors"
    assert w["loras"]["fl2vaTurbo8Step"]["filename"] == "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors"

# 3. align_minimax_h3_frames (5 + 17*k)
align_f = ns["align_minimax_h3_frames"]
for inp, exp in [(1, 5), (5, 5), (120, 124), (124, 124), (192, 192), (240, 243), (360, 362), (500, 362)]:
    got = align_f(inp)
    assert got == exp, f"align_minimax_h3_frames({inp}) = {got}, expected {exp}"
    assert (got - 5) % 17 == 0

# 4. resolve_minimax_h3_resolution (all multiples of 32)
res_fn = ns["resolve_minimax_h3_resolution"]
for preset, exp in [("480p", (864, 480)), ("576p", (1024, 576)), ("768p", (1344, 768))]:
    w, h = res_fn(preset, portrait=False)
    assert (w, h) == exp, f"{preset} -> {(w, h)} != {exp}"
    assert w % 32 == 0 and h % 32 == 0
    pw, ph = res_fn(preset, portrait=True)
    assert (pw, ph) == (exp[1], exp[0])
    assert pw % 32 == 0 and ph % 32 == 0

# 5. resolve_minimax_h3_seed (true random on None/empty, explicit int/string, clamping, clear error on non-integers)
seed_fn = ns["resolve_minimax_h3_seed"]
rand_samples = {seed_fn(None) for _ in range(16)}
assert len(rand_samples) > 1, f"Expected true random seeds, got constant: {rand_samples}"
for s in rand_samples:
    assert isinstance(s, int) and 1 <= s <= 2147483647, f"Random seed out of range: {s}"
blank_samples = {seed_fn("   ") for _ in range(8)}
assert all(isinstance(s, int) and 1 <= s <= 2147483647 for s in blank_samples)
assert seed_fn(0) == 0
assert seed_fn(42) == 42
assert seed_fn(2147483647) == 2147483647
assert seed_fn("987654") == 987654
assert seed_fn(" 0 ") == 0
assert seed_fn(-10) == 0
assert seed_fn(9999999999) == 2147483647
assert seed_fn(123.0) == 123
for bad_seed in ["abc", "12.5", 1.5, True, False, [], {}]:
    raised_bad = False
    try:
        seed_fn(bad_seed)
    except ValueError:
        raised_bad = True
    assert raised_bad, f"Expected ValueError for bad seed {bad_seed!r}"

# 5b. build_minimax_h3_motion_prompt
prompt_fn = ns["build_minimax_h3_motion_prompt"]
mp = prompt_fn("cyberpunk neon lighting", ref_count=3)
assert "<Video 1>" in mp
assert "<Picture 1>" in mp and "<Picture 2>" in mp and "<Picture 3>" in mp
assert "<Picture 4>" not in mp
assert "禁止额外自由发挥" in mp
assert "cyberpunk neon lighting" in mp

# 6. _collect_numbered_file_paths handles character + auxCharacter + auxCharacter_1..7
collect_fn = ns["_collect_numbered_file_paths"]
with tempfile.TemporaryDirectory() as td:
    td_p = Path(td)
    fmap = {}
    for k in ["character", "auxCharacter", "auxCharacter_1", "auxCharacter_2"]:
        fp = td_p / f"{k}.png"
        fp.write_bytes(b"png")
        fmap[k] = fp
    collected = collect_fn(
        fmap,
        primary_keys=("character", "referenceImage", "auxCharacter", "auxReferenceImage"),
        prefix_patterns=("auxCharacter", "auxReferenceImage", "refImage"),
        limit=9,
    )
    assert [p.name for p in collected] == ["character.png", "auxCharacter.png", "auxCharacter_1.png", "auxCharacter_2.png"]

# 7. build_minimax_h3_ref2va_workflow wiring assertions
build_r2v = ns["build_minimax_h3_ref2va_workflow"]

# 7a. Standard 124f + CharacterSwap + Turbo + multi-view refs + ControlNet + latent_upscale=True
wf_full = build_r2v(
    prompt="test dance <Video 1>",
    dit_filename="minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    width=864,
    height=480,
    length=124,
    steps=4,
    seed=123,
    ref_image_filenames=["c0.png", "c1.png", "c2.png"],
    ref_video_filename="drv.mp4",
    ref_audio_filename="voice.wav",
    character_swap_lora="h3_character_swap_v1.5.safetensors",
    turbo_lora="minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors",
    use_controlnet=True,
    controlnet_filename="minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors",
    control_video_filename="drv.mp4",
    controlnet_strength=0.85,
    latent_upscale=True,
    save_audio=True,
)
assert wf_full["2"]["class_type"] == "CLIPLoader"
assert wf_full["2"]["inputs"]["type"] == "minimax"
# LoRA order: Character Swap (5) takes UNET (1), Turbo (6) takes Character Swap (5)
assert wf_full["5"]["class_type"] == "LoraLoaderModelOnly"
assert wf_full["5"]["inputs"]["lora_name"] == "h3_character_swap_v1.5.safetensors"
assert wf_full["5"]["inputs"]["model"] == ["1", 0]
assert wf_full["6"]["class_type"] == "LoraLoaderModelOnly"
assert wf_full["6"]["inputs"]["lora_name"] == "minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors"
assert wf_full["6"]["inputs"]["model"] == ["5", 0]
# ControlNet: ModelPatchLoader uses 'name' key, MiniMaxH3FunControlNetApply feeds BOTH BasicGuider.model AND BasicScheduler.model
assert wf_full["7"]["class_type"] == "ModelPatchLoader"
assert wf_full["7"]["inputs"] == {"name": "minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors"}
assert wf_full["10"]["class_type"] == "MiniMaxH3FunControlNetApply"
assert wf_full["10"]["inputs"]["model"] == ["6", 0]
assert wf_full["10"]["inputs"]["model_patch"] == ["7", 0]
assert wf_full["30"]["class_type"] == "BasicGuider"
assert wf_full["30"]["inputs"]["model"] == ["10", 0]
assert wf_full["31"]["class_type"] == "KSamplerSelect"
assert wf_full["31"]["inputs"]["sampler_name"] == "res_multistep"
assert wf_full["32"]["class_type"] == "BasicScheduler"
assert wf_full["32"]["inputs"]["scheduler"] == "simple"
assert wf_full["32"]["inputs"]["model"] == ["10", 0]
# length <= 124 -> NO MiniMaxH3ContextWindows
assert "24" not in wf_full
assert not any(n.get("class_type") == "MiniMaxH3ContextWindows" for n in wf_full.values())
# MiniMaxH3ReferenceToVideo ref_image_size == 'match' & ref_images.ref_image_0..2
r2v_node = wf_full["25"]
assert r2v_node["class_type"] == "MiniMaxH3ReferenceToVideo"
assert r2v_node["inputs"]["ref_image_size"] == "match"
assert r2v_node["inputs"]["ref_images.ref_image_0"] == ["11", 0]
assert r2v_node["inputs"]["ref_images.ref_image_1"] == ["12", 0]
assert r2v_node["inputs"]["ref_images.ref_image_2"] == ["13", 0]
assert r2v_node["inputs"]["ref_videos.ref_video_0"] == ["21", 0]
assert r2v_node["inputs"]["ref_audios.ref_audio_0"] == ["22", 0]
# latent_upscale=True -> LatentUpscaleModelLoader(35) + MiniMaxH3LatentUpscaleWithModel(36) + SplitSigmas(37) + Pass2 SamplerCustomAdvanced(39)
# P0-1: When use_controlnet=True + latent_upscale=True, Pass 2 MUST use a dedicated BasicGuider(45) bound to uncontrolled_model_ref (NOT MiniMaxH3FunControlNetApply!)
# VAEDecode(40) MUST wire Pass 2 ["39", 0], while VAEDecodeAudio(41) MUST wire Pass 1 ["34", 0]!
assert wf_full["35"]["class_type"] == "LatentUpscaleModelLoader"
assert wf_full["36"]["class_type"] == "MiniMaxH3LatentUpscaleWithModel"
assert wf_full["36"]["inputs"]["samples"] == ["34", 0]
assert wf_full["37"]["class_type"] == "SplitSigmas"
assert wf_full["34"]["inputs"]["guider"] == ["30", 0]
assert wf_full["39"]["class_type"] == "SamplerCustomAdvanced"
assert wf_full["39"]["inputs"]["latent_image"] == ["36", 0]
assert wf_full["39"]["inputs"]["sigmas"] == ["37", 1]
pass2_guider_id = wf_full["39"]["inputs"]["guider"][0]
assert pass2_guider_id != "30", "Pass 2 must NOT reuse ControlNet-bound Pass 1 BasicGuider"
assert wf_full[pass2_guider_id]["class_type"] == "BasicGuider"
pass2_model_id = wf_full[pass2_guider_id]["inputs"]["model"][0]
assert wf_full[pass2_model_id]["class_type"] != "MiniMaxH3FunControlNetApply", "Pass 2 Guider must NOT point to MiniMaxH3FunControlNetApply"
assert pass2_model_id == "6", f"Expected Pass 2 Guider to bind LoRA model ['6', 0], got {pass2_model_id}"
assert wf_full["40"]["class_type"] == "VAEDecode"
assert wf_full["40"]["inputs"]["samples"] == ["39", 0]
assert wf_full["41"]["class_type"] == "VAEDecodeAudio"
assert wf_full["41"]["inputs"]["samples"] == ["34", 0]
assert wf_full["44"]["class_type"] == "SaveAudio"

# 7a-2. P0-1 with length > 124 + use_controlnet=True + latent_upscale=True -> Pass 2 Guider binds MiniMaxH3ContextWindows (24), NOT ControlNet (10)
wf_long_cn_up = build_r2v(
    prompt="long dance with cn and upscale",
    dit_filename="minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    length=243,
    steps=4,
    character_swap_lora="h3_character_swap_v1.5.safetensors",
    turbo_lora="minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors",
    use_controlnet=True,
    controlnet_filename="minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors",
    control_video_filename="drv.mp4",
    latent_upscale=True,
)
assert wf_long_cn_up["24"]["class_type"] == "MiniMaxH3ContextWindows"
assert wf_long_cn_up["24"]["inputs"]["model"] == ["6", 0]
assert wf_long_cn_up["10"]["inputs"]["model"] == ["24", 0]
assert wf_long_cn_up["30"]["inputs"]["model"] == ["10", 0]
p2_gid_long = wf_long_cn_up["39"]["inputs"]["guider"][0]
assert p2_gid_long != "30"
assert wf_long_cn_up[p2_gid_long]["class_type"] == "BasicGuider"
assert wf_long_cn_up[p2_gid_long]["inputs"]["model"] == ["24", 0]
assert wf_long_cn_up["10"]["inputs"]["strength"] == 0.8

# 7a-3. use_controlnet=False + latent_upscale=True -> Pass 2 reuses Pass 1 BasicGuider ["30", 0]
wf_nocn_up = build_r2v(
    prompt="no cn upscale",
    dit_filename="minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    length=124,
    steps=4,
    use_controlnet=False,
    latent_upscale=True,
)
assert wf_nocn_up["39"]["inputs"]["guider"] == ["30", 0]
assert "45" not in wf_nocn_up

# 7b. length > 124 (e.g. 243) -> MUST mount MiniMaxH3ContextWindows; latent_upscale=False -> VAEDecode wires Pass 1 ["34", 0]
wf_long = build_r2v(
    prompt="long clip",
    dit_filename="minimax_h3_ref2va_pruned_fp8_scaled.safetensors",
    length=243,
    steps=4,
    latent_upscale=False,
)
assert wf_long["24"]["class_type"] == "MiniMaxH3ContextWindows"
assert wf_long["24"]["inputs"]["context_length"] == 124
assert wf_long["30"]["inputs"]["model"] == ["24", 0]
assert wf_long["32"]["inputs"]["model"] == ["24", 0]
assert "35" not in wf_long and "39" not in wf_long
assert wf_long["40"]["inputs"]["samples"] == ["34", 0]
assert wf_long["41"]["inputs"]["samples"] == ["34", 0]

# 8. build_minimax_h3_fl2va_workflow: MiniMaxH3ImageToVideo, first_frame / last_frame, 4-step / 8-step / native 20-step LoRA switching
build_fl2v = ns["build_minimax_h3_fl2va_workflow"]
wf_fl4 = build_fl2v(
    prompt="dawn to night",
    dit_filename="minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    first_frame_filename="first.png",
    last_frame_filename="last.png",
    steps=4,
    turbo_lora="minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors",
)
assert wf_fl4["25"]["class_type"] == "MiniMaxH3ImageToVideo"
assert wf_fl4["25"]["inputs"]["first_frame"] == ["11", 0]
assert wf_fl4["25"]["inputs"]["last_frame"] == ["12", 0]
assert wf_fl4["6"]["class_type"] == "LoraLoaderModelOnly"
assert wf_fl4["6"]["inputs"]["lora_name"] == "minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors"
assert wf_fl4["32"]["inputs"]["steps"] == 4

wf_fl8 = build_fl2v(
    prompt="smooth camera",
    dit_filename="minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    first_frame_filename="first.png",
    steps=8,
    turbo_lora="minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
    latent_upscale=True,
)
assert wf_fl8["25"]["class_type"] == "MiniMaxH3ImageToVideo"
assert "first_frame" in wf_fl8["25"]["inputs"] and "last_frame" not in wf_fl8["25"]["inputs"]
assert wf_fl8["6"]["inputs"]["lora_name"] == "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors"
assert wf_fl8["32"]["inputs"]["steps"] == 8
assert wf_fl8["40"]["inputs"]["samples"] == ["39", 0]
assert wf_fl8["41"]["inputs"]["samples"] == ["34", 0]

wf_fl20 = build_fl2v(
    prompt="native 20 step",
    dit_filename="minimax_h3_fl2va_pruned_bf16.safetensors",
    first_frame_filename="first.png",
    steps=20,
    turbo_lora=None,
)
assert "6" not in wf_fl20
assert wf_fl20["30"]["inputs"]["model"] == ["1", 0]
assert wf_fl20["32"]["inputs"]["steps"] == 20

# 8b. Workflow builders with seed=None generate genuine random noise_seed & max-seed Pass2 wraps safely
wf_rand_a = build_r2v(prompt="rand a", dit_filename="d.safetensors", seed=None)
wf_rand_b = build_r2v(prompt="rand b", dit_filename="d.safetensors", seed=None)
ns_a = wf_rand_a["33"]["inputs"]["noise_seed"]
ns_b = wf_rand_b["33"]["inputs"]["noise_seed"]
assert isinstance(ns_a, int) and 1 <= ns_a <= 2147483647
assert isinstance(ns_b, int) and 1 <= ns_b <= 2147483647
wf_max_seed = build_fl2v(
    prompt="max seed upscale",
    dit_filename="d.safetensors",
    first_frame_filename="first.png",
    seed=2147483647,
    latent_upscale=True,
)
assert wf_max_seed["33"]["inputs"]["noise_seed"] == 2147483647
assert wf_max_seed["38"]["inputs"]["noise_seed"] == 1

# 9. P2-6: _resolve_h3_audio_mime_type standard mapping
mime_fn = ns["_resolve_h3_audio_mime_type"]
assert mime_fn(Path("a.flac")) == "audio/flac"
assert mime_fn(Path("a.wav")) == "audio/wav"
assert mime_fn(Path("a.mp3")) == "audio/mpeg"
assert mime_fn(Path("a.ogg")) == "audio/ogg"
assert mime_fn(Path("a.unknown")) == "audio/wav"

# 10. P1-1 & P2-3: _prepare_h3_video_24fps tail-padding (96 real frames + 11 static tail frames -> 107),
#     _infer_h3_video_portrait, and _compute_h3_ref_video_frames (using lightweight cv2/PIL/numpy stubs)
import types
written_frames = []

class _FakeArr:
    def __init__(self, frame_id, shape=(480, 864, 3)):
        self.frame_id = frame_id
        self.shape = shape
    def __getitem__(self, sl):
        return _FakeArr(self.frame_id, self.shape)

class _FakeLinspace:
    def __init__(self, vals):
        self._vals = vals
    def round(self):
        return _FakeLinspace([round(v) for v in self._vals])
    def astype(self, _t):
        return [int(v) for v in self._vals]

fake_np = types.ModuleType("numpy")
def _fake_linspace(a, b, n):
    if n <= 1:
        return _FakeLinspace([float(a)])
    step = float(b - a) / float(n - 1)
    return _FakeLinspace([a + i * step for i in range(n)])
fake_np.linspace = _fake_linspace
fake_np.ndarray = _FakeArr

class _FakeCap:
    def __init__(self, path_str):
        self._path = str(path_str)
        self._idx = 0
        self._total = 96 if "4s" in self._path else 90
        self._fps = 24.0 if "4s" in self._path else 30.0
        self._w, self._h = (720, 1280) if "portrait" in self._path else (1280, 720)
    def get(self, prop):
        if prop == 5: return self._fps
        if prop == 7: return self._total
        if prop == 3: return self._w
        if prop == 4: return self._h
        return 0
    def read(self):
        if self._idx >= self._total:
            return False, None
        fr = _FakeArr(self._idx, (self._h, self._w, 3))
        self._idx += 1
        return True, fr
    def release(self):
        pass

class _FakeWriter:
    def __init__(self, out_p, *_args):
        self._out = Path(out_p)
    def write(self, frame):
        written_frames.append(frame.frame_id)
    def release(self):
        self._out.write_bytes(b"mp4-stub")

fake_cv2 = types.ModuleType("cv2")
fake_cv2.CAP_PROP_FPS = 5
fake_cv2.CAP_PROP_FRAME_COUNT = 7
fake_cv2.CAP_PROP_FRAME_WIDTH = 3
fake_cv2.CAP_PROP_FRAME_HEIGHT = 4
fake_cv2.INTER_AREA = 1
fake_cv2.INTER_CUBIC = 2
fake_cv2.COLOR_BGR2RGB = 4
fake_cv2.VideoCapture = _FakeCap
fake_cv2.VideoWriter = _FakeWriter
fake_cv2.VideoWriter_fourcc = lambda *a: 0
fake_cv2.resize = lambda bgr, size, interpolation=None: _FakeArr(bgr.frame_id, (size[1], size[0], 3))
fake_cv2.cvtColor = lambda bgr, code: bgr

class _FakePILImg:
    def __init__(self, frame_id=0, size=(864, 480)):
        self.frame_id = frame_id
        self.size = size
    def copy(self):
        return _FakePILImg(self.frame_id, self.size)
    def __enter__(self):
        return self
    def __exit__(self, *a):
        return False

fake_pil = types.ModuleType("PIL")
fake_pil_image = types.ModuleType("PIL.Image")
fake_pil_image.fromarray = lambda arr: _FakePILImg(arr.frame_id)
fake_pil_image.open = lambda p: _FakePILImg(0, (720, 1280) if "portrait" in str(p) else (1280, 720))
fake_pil.Image = fake_pil_image

saved_mods = {k: sys.modules.get(k) for k in ("cv2", "numpy", "PIL", "PIL.Image")}
sys.modules["cv2"] = fake_cv2
sys.modules["numpy"] = fake_np
sys.modules["PIL"] = fake_pil
sys.modules["PIL.Image"] = fake_pil_image
orig_which = ns["shutil"].which
ns["shutil"].which = lambda _cmd: None
try:
    with tempfile.TemporaryDirectory() as td:
        td_p = Path(td)
        src_4s = td_p / "dance_4s.mp4"
        src_4s.write_bytes(b"stub")
        dst_mp4 = td_p / "out24.mp4"
        _, pil_frames = ns["_prepare_h3_video_24fps"](
            src_4s, dst_mp4, width=864, height=480, target_frames=96, target_fps=24.0, pad_to_frames=107
        )
        assert len(pil_frames) == 107, f"Expected 107 padded frames, got {len(pil_frames)}"
        assert len(written_frames) == 107
        # First 96 frames must be exact 1:1 indices 0..95 (no slow-motion stretch!)
        assert written_frames[:96] == list(range(96)), f"Expected 1:1 0..95, got {written_frames[:10]}..{written_frames[90:96]}"
        # Tail 11 frames must be static copies of frame 95
        assert written_frames[96:] == [95] * 11, f"Expected 11 static tail copies of 95, got {written_frames[96:]}"

        # P2-3: _compute_h3_ref_video_frames: 3.0s @ 30fps (90f) with max_frames=362 -> 72 frames (NOT 362!)
        ref_3s = td_p / "ref_3s_landscape.mp4"
        ref_3s.write_bytes(b"stub")
        assert ns["_compute_h3_ref_video_frames"](ref_3s, max_frames=362, target_fps=24.0) == 72
        assert ns["_compute_h3_ref_video_frames"](ref_3s, max_frames=50, target_fps=24.0) == 50

        # P2-3: _infer_h3_video_portrait
        p_img = td_p / "portrait_char.png"
        l_img = td_p / "landscape_char.png"
        p_vid = td_p / "portrait_ref.mp4"
        p_img.write_bytes(b"stub")
        l_img.write_bytes(b"stub")
        p_vid.write_bytes(b"stub")
        infer = ns["_infer_h3_video_portrait"]
        assert infer("i2v", "", start_frame_path=p_img) is True
        assert infer("i2v", "", start_frame_path=l_img) is False
        assert infer("i2v", "16:9", start_frame_path=p_img) is False
        assert infer("flf2v", "", start_frame_path=None, end_frame_path=p_img) is True
        assert infer("r2v", "", ref_vid_path=p_vid, ref_img_paths=[l_img]) is True
        assert infer("r2v", "", ref_vid_path=None, ref_img_paths=[p_img]) is True
        assert infer("r2v", "", ref_vid_path=None, ref_img_paths=[l_img]) is False
finally:
    ns["shutil"].which = orig_which
    for k, v in saved_mods.items():
        if v is None:
            sys.modules.pop(k, None)
        else:
            sys.modules[k] = v

print("CELL3_H3_OK")
`;

  const runPy = (script, stdinData) => {
    let lastErr = null;
    for (const pyBin of ["python3", "python"]) {
      try {
        return execFileSync(pyBin, ["-c", script], { input: stdinData, encoding: "utf8" }).trim();
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr;
  };

  assert.equal(runPy(cell2PyTest, cell2Src), "CELL2_H3_OK");
  assert.equal(runPy(cell3PyTest, cell3Src), "CELL3_H3_OK");
});

test("bgm_gen dual-engine (ACE-Step 1.5 + DiffRhythm 2) Cell 2/3 invariants, _DR2_INFER_RUNNER_SCRIPT AST check, motion_transfer default minimax_h3, and AST-extracted Python pure helper behavior", () => {
  const { nb } = loadNotebook();
  const cell2 = nb.cells.find((c) => c.id === "cell-2-setup");
  const cell3 = nb.cells.find((c) => c.id === "cell-3-worker-app");
  assert.ok(cell2, "cell-2-setup missing");
  assert.ok(cell3, "cell-3-worker-app missing");
  const cell2Src = getCellSource(cell2);
  const cell3Src = getCellSource(cell3);

  // Cell 2: ACE-Step-1.5 installed with --no-deps --ignore-requires-python, pinned commit, diskcache & EnvCache checks
  assert.ok(
    cell2Src.includes("ACE-Step-1.5") &&
      cell2Src.includes("ACESTEP15_COMMIT") &&
      cell2Src.includes('"--no-deps"') &&
      cell2Src.includes('"--ignore-requires-python"') &&
      cell2Src.includes('"diskcache"') &&
      cell2Src.includes('"vector_quantize_pytorch"') &&
      cell2Src.includes('"numba"') &&
      cell2Src.includes("def ensure_acestep15_repo("),
    "Cell 2 must install pinned ACE-Step-1.5 with --no-deps --ignore-requires-python, diskcache, and full EnvCache checks"
  );
  // Cell 2: ENV_DEP_MANIFEST["bgm_gen"] & pip_install & EnvCache & guardrail must pin huggingface_hub>=0.34.0,<1.0 and explicit einx/torch-einops-utils
  const envManifestBgmMatch = cell2Src.match(/ENV_DEP_MANIFEST[\s\S]{0,600}"bgm_gen"\s*:\s*\[[\s\S]*?\n\s*\],/);
  assert.ok(envManifestBgmMatch, 'ENV_DEP_MANIFEST["bgm_gen"] block missing');
  assert.ok(
    envManifestBgmMatch[0].includes('"huggingface_hub>=0.34.0,<1.0"') &&
      envManifestBgmMatch[0].includes('"einx>=0.3.0"') &&
      envManifestBgmMatch[0].includes('"torch-einops-utils>=0.1.42"'),
    'ENV_DEP_MANIFEST["bgm_gen"] must pin huggingface_hub>=0.34.0,<1.0, einx>=0.3.0, and torch-einops-utils>=0.1.42'
  );
  assert.ok(
    cell2Src.includes('_HF_HUB_SPEC = "huggingface_hub>=0.34.0,<1.0" if _BGM_ACTIVE else "huggingface_hub"') &&
      cell2Src.includes('_hf_parts >= (1, 0)') &&
      cell2Src.includes('["transformers>=4.51.0,<4.58.0", "huggingface-hub>=0.34.0,<1.0"]') &&
      cell2Src.includes('"einx", "torch_einops_utils"') &&
      cell2Src.includes('sys.modules.pop(_mname, None)') &&
      cell2Src.includes('_evict_prefixes = ('),
    "Cell 2 must guard huggingface_hub<1.0, check einx/torch_einops_utils in EnvCache, and evict sys.modules on EnvCache fallback"
  );

  // AST-extracted real Python behavior test for _prune_conflicting_target_packages
  const prunePyTest = `
import ast, re, shutil, sys, tempfile
from pathlib import Path

src = sys.stdin.read()
tree = ast.parse(src)
ns = {"Path": Path, "re": re, "shutil": shutil}
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name == "_prune_conflicting_target_packages":
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<cell2_prune>", "exec"), ns)

assert "_prune_conflicting_target_packages" in ns, "_prune_conflicting_target_packages not found in cell-2-setup"
prune_fn = ns["_prune_conflicting_target_packages"]

must_delete = [
    "torch",
    "torch-2.10.0.dist-info",
    "torch-2.10.0+cu128.dist-info",
    "torch.libs",
    "torchvision",
    "torchaudio-2.10.0.dist-info",
    "functorch",
    "torchgen",
    "nvidia",
    "nvidia_cublas_cu12-12.1.dist-info",
    "triton-3.0.dist-info",
]
must_keep = [
    "torch_einops_utils",
    "torch_einops_utils-0.1.42.dist-info",
    "torch-einops-utils-0.1.42.dist-info",
    "torchsde",
    "torchsde-0.2.6.dist-info",
    "torchao",
    "torchdiffeq",
    "vector_quantize_pytorch",
]

with tempfile.TemporaryDirectory() as td:
    root = Path(td)
    for name in must_delete + must_keep:
        d = root / name
        d.mkdir(parents=True, exist_ok=True)
        (d / "__init__.py").write_text("# stub\\n", encoding="utf-8")

    prune_fn(root)

    for name in must_delete:
        assert not (root / name).exists(), f"Conflicting system package should have been pruned: {name}"
    for name in must_keep:
        assert (root / name).is_dir(), f"Third-party package must NOT be pruned: {name}"

print("PRUNE_TARGET_OK")
`;
  let pruneOut = "";
  let pruneErr = null;
  for (const pyBin of ["python3", "python"]) {
    try {
      pruneOut = execFileSync(pyBin, ["-c", prunePyTest], { input: cell2Src, encoding: "utf8" }).trim();
      pruneErr = null;
      break;
    } catch (err) {
      pruneErr = err;
    }
  }
  if (pruneErr) throw pruneErr;
  assert.ok(pruneOut.endsWith("PRUNE_TARGET_OK"), `Unexpected prune test output: ${pruneOut}`);

  // Cell 3: DiffRhythm 2 isolated venv + transformers==4.47.1 + huggingface-hub==0.31.1 + full deps + g2p self-check + espeak guard + process group timeout
  assert.ok(
    cell3Src.includes("dr2_venv") &&
      cell3Src.includes("DIFFRHYTHM2_COMMIT") &&
      cell3Src.includes('"transformers==4.47.1"') &&
      cell3Src.includes('"huggingface-hub==0.31.1"') &&
      cell3Src.includes('"numpy<2"') &&
      cell3Src.includes('"scipy"') &&
      cell3Src.includes('"tqdm"') &&
      cell3Src.includes('"Jinja2"') &&
      cell3Src.includes('"pyparsing"') &&
      cell3Src.includes('"inflect"') &&
      cell3Src.includes('"PyYAML"') &&
      cell3Src.includes('"onnx"') &&
      cell3Src.includes('"--no-upgrade"') &&
      cell3Src.includes("ready:{DIFFRHYTHM2_COMMIT}:hf0311") &&
      cell3Src.includes("ready_marker.unlink(missing_ok=True)") &&
      cell3Src.includes("import numpy, torch, transformers, huggingface_hub, muq, inflect, phonemizer, yaml, onnx;") &&
      cell3Src.includes("from g2p.g2p_generation import chn_eng_g2p;") &&
      cell3Src.includes("assert transformers.__version__ == '4.47.1'") &&
      cell3Src.includes("assert int(numpy.__version__.split('.')[0]) < 2") &&
      cell3Src.includes("PHONEMIZER_ESPEAK_LIBRARY") &&
      cell3Src.includes("dr2_inf.lrc_tokenizer = lrc_tokenizer") &&
      cell3Src.includes('mulan.to("cpu")') &&
      cell3Src.includes("start_new_session") &&
      cell3Src.includes("killpg") &&
      cell3Src.includes("timeout_sec"),
    "Cell 3 must isolate DiffRhythm 2 with huggingface-hub==0.31.1, full deps, --no-upgrade, versioned .dr2_ready, g2p/CUDA self-check, lrc_tokenizer binding, mulan CPU offload, and killpg timeout"
  );

  // Cell 3: handle_motion_transfer defaults engine to minimax_h3
  assert.match(
    cell3Src,
    /def handle_motion_transfer\([\s\S]{0,300}params\.get\("engine"\)\s*or\s*"minimax_h3"/,
    "Cell 3 handle_motion_transfer must default engine to minimax_h3"
  );

  // AST-extracted real Python subprocess behavior tests for ACE-Step 1.5, DiffRhythm 2, and _DR2_INFER_RUNNER_SCRIPT syntax
  const bgmPyTest = `
import ast, sys
from typing import Any

src = sys.stdin.read()
tree = ast.parse(src)
wanted_fns = {
    "select_acestep15_runtime_config",
    "build_acestep15_generation_kwargs",
    "format_diffrhythm2_lyrics",
}
ns = {"Any": Any}
runner_script_val = None
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name in wanted_fns:
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<cell3_bgm>", "exec"), ns)
    elif isinstance(node, ast.Assign):
        for tgt in node.targets:
            if isinstance(tgt, ast.Name) and tgt.id == "_DR2_INFER_RUNNER_SCRIPT":
                runner_script_val = ast.literal_eval(node.value)

assert wanted_fns.issubset(ns.keys()), f"Missing BGM helpers: {wanted_fns - set(ns.keys())}"
assert isinstance(runner_script_val, str) and len(runner_script_val) > 100, "_DR2_INFER_RUNNER_SCRIPT missing"
# Verify embedded DiffRhythm 2 runner script is valid Python syntax
ast.parse(runner_script_val, filename="_dr2_infer_runner.py")
assert "dr2_inf.lrc_tokenizer = lrc_tokenizer" in runner_script_val
assert 'mulan.to("cpu")' in runner_script_val

# 1. select_acestep15_runtime_config
sel_rt = ns["select_acestep15_runtime_config"]
t4_rt = sel_rt({"vramTotalGb": 15, "ccMajor": 7, "isT4": True})
assert t4_rt["lm_model_path"] == "acestep-5Hz-lm-0.6B"
assert t4_rt["lm_repo_id"] == "ACE-Step/acestep-5Hz-lm-0.6B"
assert t4_rt["lm_dtype"] == "bfloat16"
assert t4_rt["lm_backend"] == "pt"
assert t4_rt["offload_to_cpu"] is True

for high_gpu in [
    {"vramTotalGb": 24, "ccMajor": 8, "isT4": False, "isL4": True},
    {"vramTotalGb": 40, "ccMajor": 8, "isT4": False, "isA100": True},
]:
    rt = sel_rt(high_gpu)
    assert rt["lm_model_path"] == "acestep-5Hz-lm-1.7B", f"Unexpected LM for {high_gpu}: {rt}"
    assert rt["lm_repo_id"] is None
    assert rt["lm_dtype"] == "bfloat16"
    assert rt["lm_backend"] == "pt"
    assert rt["offload_to_cpu"] is False

# 2. build_acestep15_generation_kwargs
build_kw = ns["build_acestep15_generation_kwargs"]
kw_inst = build_kw({"prompt": "epic strings", "tags": "cinematic", "instrumental": True, "lyrics": "should be ignored"})
assert kw_inst["lyrics"] == "[Instrumental]"
assert kw_inst["caption"] == "epic strings, cinematic"
assert kw_inst["vocal_language"] == "unknown"
assert kw_inst["bpm"] is None
assert kw_inst["duration"] == 15.0
assert kw_inst["use_random_seed"] is True

kw_vocal = build_kw({
    "prompt": "city pop",
    "instrumental": False,
    "lyrics": "[verse]\\nNeon night",
    "vocalLanguage": "auto",
    "bpm": 128,
    "durationSec": 210,
    "seed": 42,
})
assert kw_vocal["lyrics"] == "[verse]\\nNeon night"
assert kw_vocal["vocal_language"] == "unknown"
assert kw_vocal["bpm"] == 128
assert kw_vocal["duration"] == 210.0
assert kw_vocal["seed"] == 42
assert kw_vocal["use_random_seed"] is False

kw_ja = build_kw({"instrumental": False, "lyrics": "光の中へ", "vocalLanguage": "ja", "bpm": 500, "durationSec": 999})
assert kw_ja["vocal_language"] == "ja"
assert kw_ja["bpm"] == 300
assert kw_ja["duration"] == 210.0

kw_low = build_kw({"bpm": 10, "durationSec": 1})
assert kw_low["bpm"] == 30
assert kw_low["duration"] == 5.0

# 3. format_diffrhythm2_lyrics
fmt_lrc = ns["format_diffrhythm2_lyrics"]
raw_lrc = """
[00:12.34][Verse 1]
[00:14.50]Midnight lights are glowing bright
[00:20.00][Chorus]
[00:22.10]Dancing through the neon rain
"""
formatted = fmt_lrc(raw_lrc, instrumental=False)
assert formatted == "[start]\\n[verse]\\nMidnight lights are glowing bright\\n[chorus]\\nDancing through the neon rain\\n[end]", f"Unexpected formatted lyrics: {formatted!r}"

plain = fmt_lrc("Just a simple melody\\nUnder silver stars", instrumental=False)
assert plain == "[start]\\n[verse]\\nJust a simple melody\\nUnder silver stars\\n[end]", f"Unexpected plain lyrics: {plain!r}"

inst_fb = fmt_lrc("", instrumental=True)
assert inst_fb == "[start]\\n[intro]\\n[inst]\\n[outro]\\n[end]", f"Unexpected instrumental fallback: {inst_fb!r}"
inst_override = fmt_lrc("[verse]\\nLeftover lyrics should never sing", instrumental=True)
assert inst_override == "[start]\\n[intro]\\n[inst]\\n[outro]\\n[end]", f"instrumental=True must ignore leftover lyrics: {inst_override!r}"

# 4. P1-5 & P2-4: unload_current_model cleanup & run_cancellable_subproc timeout_sec
import os, signal, subprocess, threading, time
ns2 = {
    "Any": Any, "os": os, "signal": signal, "subprocess": subprocess,
    "threading": threading, "time": time, "Path": __import__("pathlib").Path,
    "LOADED_MODEL_TAG": "bgm_gen:acestep_15",
    "LOADED_MODEL_REFS": {},
    "_ACTIVE_COMFY_FLAVOR": None,
}
rel_called = []
ns2["release_gpu_memory"] = lambda: rel_called.append(True)
for node in tree.body:
    if isinstance(node, (ast.FunctionDef, ast.ClassDef)) and node.name in {
        "_cleanup_model_ref", "unload_current_model", "_terminate_proc_tree",
        "_terminate_job_process", "JobCancelledError", "is_job_cancelled",
        "run_cancellable_subproc",
    }:
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<cell3_cleanup>", "exec"), ns2)

unloaded_flags = []
class _FakeHandler:
    def __init__(self):
        self.model = object()
        self.vae = object()
        self.text_encoder = object()
    def unload(self):
        unloaded_flags.append("unload")
    def cleanup(self):
        unloaded_flags.append("cleanup")

fh = _FakeHandler()
ns2["LOADED_MODEL_REFS"]["dit_handler"] = fh
ns2["unload_current_model"]()
assert "unload" in unloaded_flags and "cleanup" in unloaded_flags
assert fh.model is None and fh.vae is None and fh.text_encoder is None
assert len(ns2["LOADED_MODEL_REFS"]) == 0 and len(rel_called) == 1

timed_out = False
try:
    ns2["run_cancellable_subproc"](
        {"cancel_event": threading.Event()},
        [sys.executable, "-c", "import time; time.sleep(10)"],
        timeout_sec=0.3,
    )
except TimeoutError:
    timed_out = True
assert timed_out, "run_cancellable_subproc must enforce timeout_sec"

# 5. P0-1 / P0-3 / P1-4 / P2-3: Real mocked execution of _DR2_INFER_RUNNER_SCRIPT
import json, tempfile, types
from pathlib import Path

with tempfile.TemporaryDirectory() as td:
    td_p = Path(td)
    runner_file = td_p / "_dr2_infer_runner.py"
    runner_file.write_text(runner_script_val.lstrip("\\n"), encoding="utf-8")

    # Build lightweight pure-Python stubs for numpy, torch, torchaudio, soundfile, inference
    events = {
        "dit_half": False,
        "dec_half": False,
        "mulan_cpu": False,
        "empty_cache": False,
        "lrc_tok_bound": False,
        "sample_text_shape": None,
        "sample_text_vals": None,
        "sample_text_dtype": None,
        "sample_style_dtype": None,
        "decode_dtype": None,
        "fake_stereo_called": False,
        "written_sr": None,
        "written_shape": None,
        "ffmpeg_called": False,
        "mulan_wavs_shape": None,
    }

    class _FakeTensor:
        def __init__(self, data, dtype="float32", device="cpu", shape=None):
            self.data = data
            self.dtype = dtype
            self.device = device
            if shape is not None:
                self.shape = tuple(shape)
            else:
                self.shape = self._infer_shape(data)

        @staticmethod
        def _infer_shape(d):
            if isinstance(d, _FakeTensor):
                return d.shape
            if isinstance(d, (list, tuple)):
                if not d:
                    return (0,)
                if isinstance(d[0], (list, tuple)):
                    lens = {len(x) for x in d}
                    if len(lens) > 1:
                        raise ValueError("expected sequence of length mismatch (ragged nested list)")
                    return (len(d),) + _FakeTensor._infer_shape(d[0])
                return (len(d),)
            return ()

        @property
        def ndim(self):
            return len(self.shape)

        def _flatten(self, d):
            if isinstance(d, (list, tuple)):
                out = []
                for x in d:
                    out.extend(self._flatten(x))
                return out
            return [d]

        def reshape(self, *dims):
            if dims == (-1,):
                flat = self._flatten(self.data)
                return _FakeTensor(flat, dtype=self.dtype, device=self.device, shape=(len(flat),))
            return _FakeTensor(self.data, dtype=self.dtype, device=self.device, shape=dims)

        def to(self, device=None, dtype=None):
            return _FakeTensor(
                self.data,
                dtype=dtype or self.dtype,
                device=device or self.device,
                shape=self.shape,
            )

        def detach(self):
            return self

        def float(self):
            return _FakeTensor(self.data, dtype="float32", device=self.device, shape=self.shape)

        def cpu(self):
            return _FakeTensor(self.data, dtype=self.dtype, device="cpu", shape=self.shape)

        def squeeze(self, dim=0):
            if self.ndim > dim and self.shape[dim] == 1:
                new_shape = self.shape[:dim] + self.shape[dim + 1:]
                new_data = self.data[0] if dim == 0 and isinstance(self.data, list) and len(self.data) == 1 else self.data
                return _FakeTensor(new_data, dtype=self.dtype, device=self.device, shape=new_shape)
            return self

        def unsqueeze(self, dim=0):
            new_shape = self.shape[:dim] + (1,) + self.shape[dim:]
            new_data = [self.data] if dim == 0 else self.data
            return _FakeTensor(new_data, dtype=self.dtype, device=self.device, shape=new_shape)

        def transpose(self, d0, d1):
            sh = list(self.shape)
            sh[d0], sh[d1] = sh[d1], sh[d0]
            return _FakeTensor(self.data, dtype=self.dtype, device=self.device, shape=tuple(sh))

        def __getitem__(self, idx):
            if isinstance(idx, tuple) and len(idx) == 2 and isinstance(idx[1], slice):
                start, stop, step = idx[1].indices(self.shape[-1])
                new_len = max(0, (stop - start + (step - 1)) // step)
                return _FakeTensor([0.1] * new_len, dtype=self.dtype, device=self.device, shape=(self.shape[0], new_len))
            if isinstance(idx, int) and self.ndim >= 2:
                return _FakeTensor(self.data, dtype=self.dtype, device=self.device, shape=self.shape[1:])
            return self

        def numpy(self):
            return _FakeNpArr(self.data, self.shape)

    class _FakeNpArr:
        def __init__(self, data, shape):
            self.data = data
            self.shape = tuple(shape)
        @property
        def ndim(self):
            return len(self.shape)
        @property
        def size(self):
            p = 1
            for s in self.shape:
                p *= s
            return p
        @property
        def T(self):
            return _FakeNpArr(self.data, tuple(reversed(self.shape)))
        def __getitem__(self, idx):
            if isinstance(idx, tuple) and len(idx) == 2 and idx[0] is None and isinstance(idx[1], slice):
                return _FakeNpArr([self.data], (1,) + self.shape)
            return self
        def mean(self, axis=1):
            return _FakeNpArr(self.data, (self.shape[0],))

    fake_np = types.ModuleType("numpy")
    fake_np.float32 = "float32"
    fake_np.random = types.SimpleNamespace(seed=lambda s: None)
    fake_np.asarray = lambda x, dtype=None: x if isinstance(x, _FakeNpArr) else _FakeNpArr(x, (2, 100))
    fake_np.clip = lambda a, lo, hi: a

    class _NoGrad:
        def __enter__(self): return None
        def __exit__(self, *a): return False

    fake_torch = types.ModuleType("torch")
    fake_torch.Tensor = _FakeTensor
    fake_torch.long = "int64"
    fake_torch.float16 = "float16"
    fake_torch.float32 = "float32"
    fake_torch.manual_seed = lambda s: None
    fake_torch.inference_mode = _NoGrad
    fake_torch.tensor = lambda data, dtype=None: _FakeTensor(data, dtype=dtype or "float32")
    fake_torch.from_numpy = lambda arr: _FakeTensor(arr.data, dtype="float32", shape=arr.shape)
    fake_torch.cuda = types.SimpleNamespace(
        is_available=lambda: True,
        manual_seed_all=lambda s: None,
        empty_cache=lambda: events.__setitem__("empty_cache", True),
    )

    fake_torchaudio = types.ModuleType("torchaudio")
    fake_torchaudio.functional = types.SimpleNamespace(
        resample=lambda t, orig_freq, new_freq: _FakeTensor(t.data, dtype=t.dtype, device=t.device, shape=(t.shape[0], max(1, int(t.shape[-1] * new_freq / orig_freq))))
    )

    fake_sf = types.ModuleType("soundfile")
    def _fake_sf_read(path_str, dtype="float32", always_2d=True):
        if str(path_str).endswith(".m4a"):
            raise RuntimeError("libsndfile unsupported m4a")
        if "empty" in str(path_str):
            return _FakeNpArr([], (0, 1)), 24000
        return _FakeNpArr([0.1] * 4800, (4800, 2)), 48000
    def _fake_sf_write(path_str, data, sr, subtype=None):
        events["written_sr"] = sr
        events["written_shape"] = data.shape
        Path(path_str).write_bytes(b"RIFF_FAKE_WAV")
    fake_sf.read = _fake_sf_read
    fake_sf.write = _fake_sf_write

    class _FakeDiT:
        def __init__(self):
            self._dtype = "float32"
        def half(self):
            events["dit_half"] = True
            self._dtype = "float16"
            return self
        def parameters(self):
            return iter([_FakeTensor([1.0], dtype=self._dtype)])
        def sample_block_cache(self, text, duration, style_prompt, steps, cfg_strength, process_bar=False):
            events["sample_text_shape"] = text.shape
            events["sample_text_vals"] = text.data
            events["sample_text_dtype"] = text.dtype
            events["sample_style_dtype"] = style_prompt.dtype
            return (_FakeTensor([0.2] * 32, dtype=self._dtype, device="cuda", shape=(1, duration, 64)),)

    class _FakeMulan:
        def __call__(self, wavs=None, texts=None):
            if wavs is not None:
                events["mulan_wavs_shape"] = wavs.shape
            return _FakeTensor([0.5] * 16, dtype="float32", device="cuda", shape=(1, 16))
        def to(self, dev):
            if dev == "cpu":
                events["mulan_cpu"] = True
            return self

    class _FakeDecoder:
        def __init__(self):
            self._dtype = "float32"
            self.h = types.SimpleNamespace(sampling_rate=44100)
        def half(self):
            events["dec_half"] = True
            self._dtype = "float16"
            return self
        def parameters(self):
            return iter([_FakeTensor([1.0], dtype=self._dtype)])
        def decode_audio(self, lat, overlap=5, chunk_size=20):
            events["decode_dtype"] = lat.dtype
            return _FakeTensor([0.1] * 100, dtype=self._dtype, device="cuda", shape=(1, 1, 100))

    fake_inf = types.ModuleType("inference")
    fake_inf.lrc_tokenizer = None
    fake_inf.prepare_model = lambda repo, device: (_FakeDiT(), _FakeMulan(), object(), _FakeDecoder())
    def _fake_parse_lyrics(txt):
        events["lrc_tok_bound"] = fake_inf.lrc_tokenizer is not None
        # Ragged nested list[list[int]] like real DiffRhythm 2 parse_lyrics!
        return [[1, 2, 3], [4, 5], [6, 7, 8, 9]]
    fake_inf.parse_lyrics = _fake_parse_lyrics
    def _fake_make_stereo(mono_np, sr):
        events["fake_stereo_called"] = True
        assert sr == 44100
        assert mono_np.ndim == 2 and mono_np.shape[0] == 1, f"Expected (1, T) 2D input for make_fake_stereo, got {mono_np.shape}"
        return _FakeNpArr(mono_np.data, (2, mono_np.shape[1]))
    fake_inf.make_fake_stereo = _fake_make_stereo

    # Monkeypatch subprocess.run for ffmpeg transcode fallback
    orig_subproc_run = subprocess.run
    def _fake_subproc_run(cmd, *a, **kw):
        if cmd and cmd[0] == "ffmpeg":
            events["ffmpeg_called"] = True
            Path(cmd[-1]).write_bytes(b"RIFF_TMP")
            return types.SimpleNamespace(returncode=0)
        return orig_subproc_run(cmd, *a, **kw)

    saved = {k: sys.modules.get(k) for k in ("numpy", "torch", "torchaudio", "soundfile", "inference")}
    sys.modules["numpy"] = fake_np
    sys.modules["torch"] = fake_torch
    sys.modules["torchaudio"] = fake_torchaudio
    sys.modules["soundfile"] = fake_sf
    sys.modules["inference"] = fake_inf
    subprocess.run = _fake_subproc_run
    orig_argv = list(sys.argv)
    try:
        # Case A: Text style + ragged nested lyrics + CUDA fp16 + custom 44100Hz + make_fake_stereo
        req_a = td_p / "req_a.json"
        out_a = td_p / "out_a.wav"
        meta_a = td_p / "meta_a.json"
        req_a.write_text(json.dumps({
            "lyrics": "[start]\\n[verse]\\nHello\\nWorld\\n[end]",
            "style_text": "synth pop",
            "ref_audio": "",
            "duration_sec": 10.0,
            "steps": 8,
            "seed": 42,
            "out_wav": str(out_a),
            "meta_out": str(meta_a),
        }), encoding="utf-8")
        sys.argv = [str(runner_file), str(req_a)]
        run_ns = {"__name__": "__main__"}
        exec(compile(runner_file.read_text(encoding="utf-8"), str(runner_file), "exec"), run_ns)
        assert events["lrc_tok_bound"] is True
        assert events["dit_half"] is True and events["dec_half"] is True
        assert events["mulan_cpu"] is True and events["empty_cache"] is True
        assert events["sample_text_shape"] == (1, 9), f"Unexpected lyrics tensor shape: {events['sample_text_shape']}"
        assert events["sample_text_vals"] == [[1, 2, 3, 4, 5, 6, 7, 8, 9]]
        assert events["sample_text_dtype"] == "int64"
        assert events["sample_style_dtype"] == "float16"
        assert events["decode_dtype"] == "float16"
        assert events["fake_stereo_called"] is True
        assert events["written_sr"] == 44100
        assert events["written_shape"] == (100, 2)
        assert out_a.is_file()
        meta_a_data = json.loads(meta_a.read_text(encoding="utf-8"))
        assert meta_a_data["sampleRate"] == 44100

        # Case B: .m4a ref_audio fails sf.read -> falls back to ffmpeg transcode -> resampled to 24kHz
        ref_m4a = td_p / "ref_style.m4a"
        ref_m4a.write_bytes(b"m4a-stub")
        req_b = td_p / "req_b.json"
        out_b = td_p / "out_b.wav"
        meta_b = td_p / "meta_b.json"
        req_b.write_text(json.dumps({
            "lyrics": "[start]\\n[inst]\\n[end]",
            "style_text": "",
            "ref_audio": str(ref_m4a),
            "duration_sec": 10.0,
            "steps": 8,
            "seed": 7,
            "out_wav": str(out_b),
            "meta_out": str(meta_b),
        }), encoding="utf-8")
        sys.argv = [str(runner_file), str(req_b)]
        exec(compile(runner_file.read_text(encoding="utf-8"), str(runner_file), "exec"), {"__name__": "__main__"})
        assert events["ffmpeg_called"] is True
        assert events["mulan_wavs_shape"] == (1, 2400), f"Unexpected resampled wav shape: {events['mulan_wavs_shape']}"

        # Case C: Empty ref_audio raises clear RuntimeError
        empty_wav = td_p / "empty.wav"
        empty_wav.write_bytes(b"empty")
        req_c = td_p / "req_c.json"
        req_c.write_text(json.dumps({
            "lyrics": "[start]\\n[inst]\\n[end]",
            "style_text": "",
            "ref_audio": str(empty_wav),
            "duration_sec": 10.0,
            "steps": 8,
            "seed": 7,
            "out_wav": str(td_p / "out_c.wav"),
            "meta_out": str(td_p / "meta_c.json"),
        }), encoding="utf-8")
        sys.argv = [str(runner_file), str(req_c)]
        empty_err = False
        try:
            exec(compile(runner_file.read_text(encoding="utf-8"), str(runner_file), "exec"), {"__name__": "__main__"})
        except RuntimeError as exc:
            empty_err = "为空" in str(exc)
        assert empty_err, "Empty ref_audio must raise clear RuntimeError"

        # Case D: Japanese kana / Korean hangul & unknown-language lyrics fallback via g2p.g2p_generation.text_tokenizer.tokenize(..., "auto")
        auto_tok_calls = []
        orig_tok_calls = []

        class _FakeTextTokenizer:
            def tokenize(self, raw_text, norm_text, lang):
                auto_tok_calls.append((raw_text, lang))
                return (f"auto:{raw_text}", [77, 88])

        fake_g2p = types.ModuleType("g2p")
        fake_g2p_gen = types.ModuleType("g2p.g2p_generation")
        fake_g2p_gen.text_tokenizer = _FakeTextTokenizer()
        fake_g2p.g2p_generation = fake_g2p_gen

        class _FakeLrcTokenizer:
            def tokenizer(self, line):
                orig_tok_calls.append(line)
                if any(ch in line for ch in ("の", "へ", "빛", "é", "'")):
                    raise ValueError("Unknown language: other")
                return (f"orig:{line}", [11, 22])

        saved_g2p = {k: sys.modules.get(k) for k in ("g2p", "g2p.g2p_generation")}
        orig_prepare = fake_inf.prepare_model
        orig_parse = fake_inf.parse_lyrics
        sys.modules["g2p"] = fake_g2p
        sys.modules["g2p.g2p_generation"] = fake_g2p_gen
        try:
            fake_inf.prepare_model = lambda repo, device: (_FakeDiT(), _FakeMulan(), _FakeLrcTokenizer(), _FakeDecoder())
            def _parse_lyrics_via_tok(txt):
                out_tokens = []
                for ln in txt.splitlines():
                    ln = ln.strip()
                    if not ln or ln.startswith("["):
                        continue
                    _ph, toks = fake_inf.lrc_tokenizer.tokenizer(ln)
                    out_tokens.append(toks)
                return out_tokens
            fake_inf.parse_lyrics = _parse_lyrics_via_tok

            req_d = td_p / "req_d.json"
            out_d = td_p / "out_d.wav"
            meta_d = td_p / "meta_d.json"
            req_d.write_text(json.dumps({
                "lyrics": "[start]\\n[verse]\\n光の中へ 君と歩く\\n빛 속으로 달려가\\nHello neon night\\nC'est la vie\\n[end]",
                "style_text": "j-pop anime rock",
                "ref_audio": "",
                "duration_sec": 10.0,
                "steps": 8,
                "seed": 99,
                "out_wav": str(out_d),
                "meta_out": str(meta_d),
            }), encoding="utf-8")
            sys.argv = [str(runner_file), str(req_d)]
            exec(compile(runner_file.read_text(encoding="utf-8"), str(runner_file), "exec"), {"__name__": "__main__"})

            assert ("光の中へ 君と歩く", "auto") in auto_tok_calls, f"Japanese line must route to auto tokenizer: {auto_tok_calls}"
            assert ("빛 속으로 달려가", "auto") in auto_tok_calls, f"Korean line must route to auto tokenizer: {auto_tok_calls}"
            assert ("C'est la vie", "auto") in auto_tok_calls, f"Failed non-zh/en line must fall back to auto tokenizer: {auto_tok_calls}"
            assert "Hello neon night" in orig_tok_calls, f"English line should use original tokenizer: {orig_tok_calls}"
            assert "光の中へ 君と歩く" not in orig_tok_calls, f"Japanese kana line should bypass failing orig_tok: {orig_tok_calls}"
            assert events["sample_text_vals"] == [[77, 88, 77, 88, 11, 22, 77, 88]], f"Unexpected multilingual tokens: {events['sample_text_vals']}"
            assert out_d.is_file()

            # Case D-2: When auto tokenizer raises real error (e.g. pyopenjtalk missing) AND fallback also fails, surface root _auto_exc
            class _BrokenTextTokenizer:
                def tokenize(self, raw_text, norm_text, lang):
                    raise RuntimeError("pyopenjtalk dictionary missing")
            fake_g2p_gen.text_tokenizer = _BrokenTextTokenizer()
            req_d2 = td_p / "req_d2.json"
            req_d2.write_text(json.dumps({
                "lyrics": "[start]\\n[verse]\\n光の中へ\\n[end]",
                "style_text": "j-pop",
                "ref_audio": "",
                "duration_sec": 10.0,
                "steps": 8,
                "seed": 99,
                "out_wav": str(td_p / "out_d2.wav"),
                "meta_out": str(td_p / "meta_d2.json"),
            }), encoding="utf-8")
            sys.argv = [str(runner_file), str(req_d2)]
            caught_msg = ""
            caught_cause = None
            try:
                exec(compile(runner_file.read_text(encoding="utf-8"), str(runner_file), "exec"), {"__name__": "__main__"})
            except RuntimeError as exc:
                caught_msg = str(exc)
                caught_cause = exc.__cause__
            assert "auto tokenizer failed (pyopenjtalk dictionary missing)" in caught_msg, f"Root cause masked: {caught_msg!r}"
            assert "Unknown language: other" in caught_msg, f"Fallback error missing: {caught_msg!r}"
            assert isinstance(caught_cause, RuntimeError) and "pyopenjtalk" in str(caught_cause)
        finally:
            fake_inf.prepare_model = orig_prepare
            fake_inf.parse_lyrics = orig_parse
            for k, v in saved_g2p.items():
                if v is None:
                    sys.modules.pop(k, None)
                else:
                    sys.modules[k] = v
    finally:
        sys.argv = orig_argv
        subprocess.run = orig_subproc_run
        for k, v in saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v

print("CELL3_BGM_OK")
`;

  let bgmOut = "";
  let lastErr = null;
  for (const pyBin of ["python3", "python"]) {
    try {
      bgmOut = execFileSync(pyBin, ["-c", bgmPyTest], { input: cell3Src, encoding: "utf8" }).trim();
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  assert.equal(bgmOut, "CELL3_BGM_OK");

  // Verify all 4 notebook variants remain strictly identical in cells
  const colabDir = path.dirname(NOTEBOOK_PATH);
  for (const file of ["google_flow_worker_g4.ipynb", "google_flow_worker_a100.ipynb", "google_flow_worker_t4.ipynb"]) {
    const variantNb = JSON.parse(fs.readFileSync(path.join(colabDir, file), "utf8"));
    assert.deepEqual(variantNb.cells, nb.cells, `${file} cells drifted from google_flow_worker.ipynb`);
  }
});

test("bgm_gen + video_upscale + minimax_h3 dependency collision guards: --no-deps legacy upscalers, PIL/numpy pruning, AutoImageProcessor/AutoencoderOobleck checks, post-prune shim ordering, and 4-variant sync", () => {
  const { nb } = loadNotebook();
  const cell2 = nb.cells.find((c) => c.id === "cell-2-setup");
  assert.ok(cell2, "cell-2-setup missing");
  const cell2Src = getCellSource(cell2);

  // 1. video_upscale optional legacy packages (facexlib, gfpgan, realesrgan) + spandrel/basicsr must use --no-deps
  assert.ok(
    cell2Src.includes('pip_install(["facexlib", "gfpgan", "realesrgan"], extra_args=["--no-deps"], required=False, capability="video_upscale")'),
    "facexlib, gfpgan, realesrgan must always be installed with extra_args=['--no-deps']"
  );
  assert.ok(
    cell2Src.includes('pip_install(["spandrel"], extra_args=["--no-deps"], required=False, capability="video_upscale")') &&
      cell2Src.includes('pip_install(["basicsr-fixed"], extra_args=["--no-deps"], required=False, capability="video_upscale")') &&
      cell2Src.includes('pip_install(["basicsr>=1.4.2"], extra_args=["--no-deps"], required=False, capability="video_upscale")'),
    "spandrel and basicsr installs in video_upscale must pass extra_args=['--no-deps'] to avoid pulling conflicting torch/torchvision/Pillow/numpy"
  );
  // ENV_DEP_MANIFEST["video_upscale"] bumped with --no-deps markers so broken cached EnvCache tarballs never collide
  const upscaleManifestMatch = cell2Src.match(/"video_upscale"\s*:\s*\[[^\]]+\]/);
  assert.ok(upscaleManifestMatch, 'ENV_DEP_MANIFEST["video_upscale"] entry missing');
  for (const marker of ["spandrel(--no-deps)", "basicsr-fixed(--no-deps)", "facexlib(--no-deps)", "gfpgan(--no-deps)", "realesrgan(--no-deps)"]) {
    assert.ok(
      upscaleManifestMatch[0].includes(marker),
      `ENV_DEP_MANIFEST["video_upscale"] must include ${marker} to invalidate old EnvCache keys`
    );
  }

  // 2. bgm_gen EnvCache hit validation AND # 5.8 post-install guard must verify AutoImageProcessor + AutoencoderOobleck
  const envCacheBlockMatch = cell2Src.match(/if DRIVE_ENV_ARCHIVE\.is_file\(\)[\s\S]*?except Exception as _exc:/);
  assert.ok(envCacheBlockMatch, "EnvCache hit validation block missing");
  assert.ok(
    envCacheBlockMatch[0].includes("from transformers import AutoImageProcessor") &&
      envCacheBlockMatch[0].includes("from diffusers.models.autoencoders.autoencoder_oobleck import AutoencoderOobleck"),
    "bgm_gen EnvCache hit validation must explicitly import AutoImageProcessor and AutoencoderOobleck"
  );

  const guard58Match = cell2Src.match(/# 5\.8 bgm_gen[\s\S]*?# 5\.9 video_upscale/);
  assert.ok(guard58Match, "# 5.8 bgm_gen post-install guard block missing");
  assert.ok(
    guard58Match[0].includes("_prune_conflicting_target_packages(PIP_TARGET_DIR)") &&
      guard58Match[0].includes("from transformers import AutoImageProcessor") &&
      guard58Match[0].includes("from diffusers.models.autoencoders.autoencoder_oobleck import AutoencoderOobleck") &&
      guard58Match[0].includes("_ENV_CACHE_SAVE_OK = False"),
    "# 5.8 guard must prune PIP_TARGET_DIR, verify AutoImageProcessor + AutoencoderOobleck, and block EnvCache write on failure"
  );

  // 3. apply_basicsr_torchvision_shim() must NOT be called before _prune_conflicting_target_packages (or inside section 5 video_upscale install)
  const videoUpscaleInstallMatch = cell2Src.match(/if "video_upscale" in ACTIVE_CAPABILITIES:\s*\n\s*print\("\[Install\][\s\S]*?if "motion_transfer" in ACTIVE_CAPABILITIES:/);
  assert.ok(videoUpscaleInstallMatch, "Section 5 video_upscale install block missing");
  assert.equal(
    videoUpscaleInstallMatch[0].includes("apply_basicsr_torchvision_shim()"),
    false,
    "apply_basicsr_torchvision_shim() must NOT be called inside section 5 video_upscale install before pruning"
  );
  const firstPruneCallIdx = cell2Src.indexOf("_prune_conflicting_target_packages(PIP_TARGET_DIR)");
  const guard58Idx = cell2Src.indexOf("# 5.8 bgm_gen");
  const shimCallMatches = [...cell2Src.matchAll(/^\s*apply_basicsr_torchvision_shim\(\)/gm)];
  assert.ok(shimCallMatches.length === 1, `Expected exactly 1 top-level call to apply_basicsr_torchvision_shim() in Cell 2, found ${shimCallMatches.length}`);
  const shimCallIdx = shimCallMatches[0].index;
  assert.ok(
    firstPruneCallIdx > 0 && shimCallIdx > firstPruneCallIdx && shimCallIdx > guard58Idx,
    "apply_basicsr_torchvision_shim() in Cell 2 must only run AFTER _prune_conflicting_target_packages(PIP_TARGET_DIR) and # 5.8"
  );

  // 4. AST-extracted real Python behavior test: _prune_conflicting_target_packages prunes PIL/pillow/numpy + torch/torchvision/torchaudio/triton/nvidia* while preserving third-party packages
  const pruneCollisionPy = `
import ast, re, shutil, sys, tempfile
from pathlib import Path

src = sys.stdin.read()
tree = ast.parse(src)
ns = {"Path": Path, "re": re, "shutil": shutil}
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name == "_prune_conflicting_target_packages":
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<cell2_prune_collision>", "exec"), ns)

prune_fn = ns["_prune_conflicting_target_packages"]

must_delete = [
    "torch",
    "torch-2.16.0.dist-info",
    "torch.libs",
    "torchvision",
    "torchvision-0.29.2.dist-info",
    "torchaudio",
    "torchaudio-2.10.0.dist-info",
    "triton",
    "triton-3.2.0.dist-info",
    "functorch",
    "torchgen",
    "nvidia",
    "nvidia_cudnn_cu12-9.5.0.dist-info",
    "PIL",
    "pillow-13.0.0.dist-info",
    "Pillow-12.1.0.dist-info",
    "pillow.libs",
    "numpy",
    "numpy-2.6.0.dist-info",
    "numpy.libs",
]
must_keep = [
    "torch_einops_utils",
    "torch_einops_utils-0.1.42.dist-info",
    "torch-einops-utils-0.1.42.dist-info",
    "torchsde",
    "torchsde-0.2.6.dist-info",
    "torchao",
    "pillow_heif",
    "pillow_heif-0.18.0.dist-info",
    "numpydoc",
    "spandrel",
    "transformers",
    "diffusers",
]

with tempfile.TemporaryDirectory() as td:
    root = Path(td)
    for name in must_delete + must_keep:
        d = root / name
        d.mkdir(parents=True, exist_ok=True)
        (d / "__init__.py").write_text("# stub\\n", encoding="utf-8")

    prune_fn(root)

    for name in must_delete:
        assert not (root / name).exists(), f"Conflicting overlay package should have been pruned: {name}"
    for name in must_keep:
        assert (root / name).is_dir(), f"Non-conflicting package must NOT be pruned: {name}"

print("PRUNE_COLLISION_OK")
`;
  let pruneOut = "";
  let pruneErr = null;
  for (const pyBin of ["python3", "python"]) {
    try {
      pruneOut = execFileSync(pyBin, ["-c", pruneCollisionPy], { input: cell2Src, encoding: "utf8" }).trim();
      pruneErr = null;
      break;
    } catch (err) {
      pruneErr = err;
    }
  }
  if (pruneErr) throw pruneErr;
  assert.ok(pruneOut.endsWith("PRUNE_COLLISION_OK"), `Unexpected prune test output: ${pruneOut}`);

  // 5. All 4 GPU notebook variants must match byte-for-byte in cells
  const colabDir = path.dirname(NOTEBOOK_PATH);
  for (const { file, gpuType } of [
    { file: "google_flow_worker_g4.ipynb", gpuType: "G4" },
    { file: "google_flow_worker_a100.ipynb", gpuType: "A100" },
    { file: "google_flow_worker_t4.ipynb", gpuType: "T4" },
  ]) {
    const variantNb = JSON.parse(fs.readFileSync(path.join(colabDir, file), "utf8"));
    assert.equal(variantNb.metadata?.colab?.gpuType, gpuType);
    assert.deepEqual(variantNb.cells, nb.cells, `${file} cells drifted from google_flow_worker.ipynb`);
  }
});

test("voice_gen (Qwen3-TTS 1.7B VoiceDesign + Base Cloning) Cell 0/1/2/3 invariants, dependency harmony with bgm_gen/H3, AST-extracted Python behavior, and 4-variant sync", () => {
  const { nb } = loadNotebook();
  const cell0 = nb.cells.find((c) => c.id === "cell-intro-md");
  const cell1 = nb.cells.find((c) => c.id === "cell-1-params");
  const cell2 = nb.cells.find((c) => c.id === "cell-2-setup");
  const cell3 = nb.cells.find((c) => c.id === "cell-3-worker-app");
  assert.ok(cell0 && cell1 && cell2 && cell3, "Missing core notebook cells");

  const cell0Src = getCellSource(cell0);
  const cell1Src = getCellSource(cell1);
  const cell2Src = getCellSource(cell2);
  const cell3Src = getCellSource(cell3);

  // 1. Cell 0 & Cell 1 invariants
  assert.ok(
    cell0Src.includes("voice_gen") && cell0Src.includes("Qwen3-TTS 1.7B"),
    "Cell 0 Profile table must document voice_gen (Qwen3-TTS 1.7B)"
  );
  assert.ok(
    cell1Src.includes('ENABLE_VOICE_GEN = False #@param {type:"boolean"}') &&
      cell1Src.includes('if ENABLE_VOICE_GEN:') &&
      cell1Src.includes('caps.append("voice_gen")'),
    "Cell 1 must expose ENABLE_VOICE_GEN and resolve 'voice_gen' in resolve_capabilities"
  );
  const phase4Match = cell1Src.match(/"Phase4_MiniMaxH3"\s*:\s*\[[^\]]+\]/);
  assert.ok(phase4Match && phase4Match[0].includes('"voice_gen"'), "Phase4_MiniMaxH3 must include voice_gen");

  // 2. Cell 2 invariants: ENV_DEP_MANIFEST, dependency harmony, sox, EnvCache, # 5.8 guard
  const vgManifestMatch = cell2Src.match(/"voice_gen"\s*:\s*\[[\s\S]*?\n\s*\],/);
  assert.ok(vgManifestMatch, 'ENV_DEP_MANIFEST["voice_gen"] entry missing');
  for (const dep of [
    '"qwen-tts"',
    '"transformers==4.57.3"',
    '"huggingface-hub>=0.34.0,<1.0"',
    '"soundfile>=0.13.1"',
    '"librosa"',
    '"accelerate>=1.0.0"',
    '"einops"',
    '"scipy"',
  ]) {
    assert.ok(vgManifestMatch[0].includes(dep), `ENV_DEP_MANIFEST["voice_gen"] missing ${dep}`);
  }
  assert.ok(
    cell2Src.includes('"sox", "libsox-fmt-all"') &&
      cell2Src.includes('_TF_PIN_SPEC = "transformers==4.57.3" if _VOICE_GEN_ACTIVE else "transformers>=4.51.0,<4.58.0"'),
    "Cell 2 must install sox for voice_gen and pin _TF_PIN_SPEC=transformers==4.57.3 when voice_gen is active"
  );
  const vgInstallBlock = cell2Src.match(/if "voice_gen" in ACTIVE_CAPABILITIES:\s*\n\s*print\("\[Install\][\s\S]*?# 5\.5/);
  assert.ok(vgInstallBlock, "Cell 2 voice_gen install block missing");
  assert.ok(
    vgInstallBlock[0].includes('("motion_transfer", "minimax_h3", "tts_lipsync", "video_matting")') &&
      vgInstallBlock[0].includes('"--no-deps"') &&
      vgInstallBlock[0].includes('"onnxruntime-gpu"'),
    "Cell 2 voice_gen install must restore onnxruntime-gpu with --no-deps when GPU ONNX capabilities are active"
  );
  const envCacheBlock = cell2Src.match(/if DRIVE_ENV_ARCHIVE\.is_file\(\)[\s\S]*?except Exception as _exc:/);
  assert.ok(envCacheBlock, "EnvCache hit block missing");
  assert.ok(
    envCacheBlock[0].includes('if "voice_gen" in ACTIVE_CAPABILITIES:') &&
      envCacheBlock[0].includes('importlib.import_module("qwen_tts")') &&
      envCacheBlock[0].includes("from qwen_tts import Qwen3TTSModel") &&
      envCacheBlock[0].includes('importlib.import_module("soundfile")'),
    "EnvCache hit check must validate qwen_tts, Qwen3TTSModel, soundfile, and transformers compatibility"
  );
  assert.ok(cell2Src.includes('"qwen_tts"'), "Cell 2 _evict_prefixes must include qwen_tts");

  const guard58Block = cell2Src.match(/# 5\.8 bgm_gen[\s\S]*?# 5\.9 video_upscale/);
  assert.ok(guard58Block, "# 5.8 guard block missing");
  assert.ok(
    guard58Block[0].includes('"voice_gen" in ACTIVE_CAPABILITIES') &&
      guard58Block[0].includes('["transformers==4.57.3", "huggingface-hub>=0.34.0,<1.0"]') &&
      guard58Block[0].includes("from qwen_tts import Qwen3TTSModel"),
    "# 5.8 guard must validate voice_gen transformers==4.57.3 + huggingface-hub<1.0 and smoke-import Qwen3TTSModel"
  );

  // 3. Cell 3 structural invariants
  const handleVgMatch = cell3Src.match(/def handle_voice_gen\([\s\S]*?TASK_HANDLERS\s*=/);
  assert.ok(handleVgMatch, "handle_voice_gen body missing");
  const handleVgSrc = handleVgMatch[0];
  const designReleaseIdx = handleVgSrc.indexOf("design_model = None");
  const phaseBUnloadIdx = handleVgSrc.indexOf("unload_current_model()", designReleaseIdx);
  const customReleaseIdx = handleVgSrc.indexOf("custom_model = None");
  const phase0UnloadIdx = handleVgSrc.indexOf("unload_current_model()");
  assert.ok(
    customReleaseIdx > 0 && phase0UnloadIdx > customReleaseIdx && phase0UnloadIdx < designReleaseIdx,
    "handle_voice_gen must set custom_model = None after Phase 0 BEFORE calling unload_current_model()"
  );
  assert.ok(
    designReleaseIdx > 0 && phaseBUnloadIdx > designReleaseIdx,
    "handle_voice_gen must set design_model = None after Phase A BEFORE calling unload_current_model() in Phase B"
  );
  assert.ok(handleVgSrc.includes("base_model = None"), "handle_voice_gen must release base_model = None after Phase B");
  assert.match(
    handleVgSrc,
    /finally:\s*\n\s*shutil\.rmtree\(tmp_dir,\s*ignore_errors=True\)/,
    "handle_voice_gen must clean up tmp_dir inside a finally block"
  );
  assert.ok(
    cell3Src.includes('"voice_gen": handle_voice_gen') &&
      cell3Src.includes('"voice_gen": ()') &&
      cell3Src.includes('version="1.4.0"') &&
      cell3Src.includes("Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign") &&
      cell3Src.includes("Qwen/Qwen3-TTS-12Hz-1.7B-Base") &&
      cell3Src.includes("Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice") &&
      cell3Src.includes("generate_custom_voice") &&
      cell3Src.includes("create_voice_clone_prompt") &&
      cell3Src.includes("generate_voice_clone") &&
      cell3Src.includes("generate_voice_design") &&
      cell3Src.includes("unload_current_model()"),
    "Cell 3 must register handle_voice_gen, preserve FastAPI v1.4.0, enforce unload_current_model(), and support CustomVoice + VoiceDesign + Base cloning"
  );

  // 4. Real Python AST-extracted tests for Cell 1 resolve_capabilities & Cell 2 filter_h3_requirements_lines
  const runPy = (script, stdinData) => {
    let lastErr = null;
    for (const pyBin of ["python3", "python"]) {
      try {
        return execFileSync(pyBin, ["-c", script], { input: stdinData, encoding: "utf8" }).trim();
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr;
  };

  const cell1PyTest = `
import ast, sys
src = sys.stdin.read()
tree = ast.parse(src)
ns = {}
for node in tree.body:
    if isinstance(node, ast.Assign):
        for tgt in node.targets:
            if isinstance(tgt, ast.Name) and (tgt.id == "PROFILE_CAPABILITIES" or tgt.id.startswith("ENABLE_")):
                mod = ast.Module(body=[node], type_ignores=[])
                exec(compile(mod, "<cell1>", "exec"), ns)
    elif isinstance(node, ast.FunctionDef) and node.name == "resolve_capabilities":
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<cell1>", "exec"), ns)

fn = ns["resolve_capabilities"]
assert "voice_gen" in fn("Phase4_MiniMaxH3")
assert "minimax_h3" in fn("Phase4_MiniMaxH3") and "bgm_gen" in fn("Phase4_MiniMaxH3")
assert "voice_gen" in fn("Phase3_Audio_Matting")
ns["ENABLE_BGM_GEN"] = False
ns["ENABLE_VIDEO_UPSCALE"] = False
ns["ENABLE_VOICE_GEN"] = True
assert fn("Custom") == ["voice_gen"]
print("CELL1_VOICE_GEN_OK")
`;
  assert.equal(runPy(cell1PyTest, cell1Src), "CELL1_VOICE_GEN_OK");

  const cell2PyTest = `
import ast, sys
src = sys.stdin.read()
tree = ast.parse(src)
ns = {}
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name == "filter_h3_requirements_lines":
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<cell2>", "exec"), ns)

filt = ns["filter_h3_requirements_lines"]
res_vg = filt(
    ["transformers>=4.50.0", "huggingface-hub>=0.30.0", "torch>=2.5.0", "torchsde"],
    preserve_bgm_transformers=True,
    transformers_pin="transformers==4.57.3",
)
assert res_vg == ["transformers==4.57.3", "huggingface-hub>=0.34.0,<1.0", "torchsde"], f"Unexpected: {res_vg}"
print("CELL2_VOICE_GEN_OK")
`;
  assert.equal(runPy(cell2PyTest, cell2Src), "CELL2_VOICE_GEN_OK");

  // 5. Real Python AST-extracted behavior tests for Cell 3 voice_gen helpers + end-to-end mocked handle_voice_gen
  const cell3PyTest = `
import ast, hashlib, json, math, os, random, re, shutil, subprocess, sys, tempfile, threading, types
from pathlib import Path
from typing import Any

src = sys.stdin.read()
tree = ast.parse(src)
wanted_assigns = {"_QWEN_TTS_LANG_MAP", "_VOICE_GEN_MAX_SEED", "_DEFAULT_VOICE_DESIGN_INSTRUCT", "_QWEN_TTS_CUSTOM_SPEAKERS"}
wanted_defs = {
    "JobCancelledError",
    "is_job_cancelled",
    "check_cancelled",
    "map_qwen_tts_language",
    "_normalize_qwen_speaker",
    "_resolve_voice_source",
    "resolve_voice_gen_seed",
    "format_srt_timestamp",
    "build_voice_gen_srt",
    "_build_voice_anchor_text",
    "_plan_script_timeline",
    "_extract_qwen_wav_1d",
    "_trim_audio_silence",
    "_normalize_voice_peak",
    "_resample_audio_1d",
    "_apply_voice_speed",
    "_ensure_wav_ref_audio",
    "_apply_voice_gen_seed",
    "_load_qwen3_tts_model",
    "handle_voice_gen",
}

events = {
    "unloaded": 0,
    "loaded_repos": [],
    "loaded_dtypes": [],
    "custom_calls": [],
    "design_calls": [],
    "clone_prompt_calls": [],
    "clone_gen_calls": [],
    "written_wavs": [],
    "progress": [],
}

ns: dict[str, Any] = {
    "Any": Any,
    "Path": Path,
    "random": random,
    "re": re,
    "shutil": shutil,
    "subprocess": subprocess,
    "GPU_INFO": {"isT4": False, "vramTotalGb": 24.0},
    "LOADED_MODEL_TAG": None,
    "LOADED_MODEL_REFS": {},
}

def _fake_unload():
    events["unloaded"] += 1
    ns["LOADED_MODEL_REFS"].clear()
    ns["LOADED_MODEL_TAG"] = None

def _fake_set_progress(job, pct, msg):
    events["progress"].append((pct, msg))

def _fake_sha256(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()

ns["unload_current_model"] = _fake_unload
ns["set_job_progress"] = _fake_set_progress
ns["compute_sha256"] = _fake_sha256

for node in tree.body:
    if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.target.id in wanted_assigns:
        exec(compile(ast.Module(body=[node], type_ignores=[]), "<cell3_vg>", "exec"), ns)
    elif isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id in wanted_assigns for t in node.targets):
        exec(compile(ast.Module(body=[node], type_ignores=[]), "<cell3_vg>", "exec"), ns)
    elif isinstance(node, (ast.FunctionDef, ast.ClassDef)) and node.name in wanted_defs:
        exec(compile(ast.Module(body=[node], type_ignores=[]), "<cell3_vg>", "exec"), ns)

assert wanted_defs.issubset(ns.keys()), f"Missing voice_gen defs: {wanted_defs - set(ns.keys())}"

# 5a. map_qwen_tts_language
lang_fn = ns["map_qwen_tts_language"]
assert lang_fn("zh") == "Chinese"
assert lang_fn("ZH-CN") == "Chinese"
assert lang_fn("ja") == "Japanese"
assert lang_fn("EN") == "English"
assert lang_fn("ko") == "Korean"
assert lang_fn("auto") == "Auto"
assert lang_fn("unknown_lang") == "Auto"
assert lang_fn(None) == "Auto"

# 5a-2. _normalize_qwen_speaker & _resolve_voice_source
norm_spk = ns["_normalize_qwen_speaker"]
assert norm_spk("") == ""
assert norm_spk("  serena ") == "Serena"
assert norm_spk("uncle_fu") == "Uncle_Fu"
raised_spk = False
try:
    norm_spk("FakeSpeaker")
except ValueError:
    raised_spk = True
assert raised_spk, "Unknown speaker must raise ValueError"

res_src = ns["_resolve_voice_source"]
assert res_src("auto", True, "Serena") == "clone"
assert res_src("auto", False, "Serena") == "preset"
assert res_src("auto", False, "") == "design"
assert res_src("preset", False, "Vivian") == "preset"
assert res_src("design", True, "Vivian") == "design"
assert res_src("clone", True, "Vivian") == "clone"
for bad_args in [("preset", False, ""), ("clone", False, "Serena"), ("invalid", False, "")]:
    raised_src = False
    try:
        res_src(*bad_args)
    except ValueError:
        raised_src = True
    assert raised_src, f"Expected ValueError for _resolve_voice_source{bad_args!r}"

# 5b. resolve_voice_gen_seed
seed_fn = ns["resolve_voice_gen_seed"]
rset = {seed_fn(None) for _ in range(16)}
assert len(rset) > 1 and all(1 <= s <= 2147483647 for s in rset)
assert seed_fn(42) == 42
assert seed_fn(" 12345 ") == 12345
assert seed_fn(-5) == 0
assert seed_fn(9999999999) == 2147483647
for bad in [True, False, "abc", 1.5]:
    ok = False
    try:
        seed_fn(bad)
    except ValueError:
        ok = True
    assert ok, f"Expected ValueError for seed {bad!r}"

# 5c. format_srt_timestamp & build_voice_gen_srt
ts_fn = ns["format_srt_timestamp"]
assert ts_fn(0.0) == "00:00:00,000"
assert ts_fn(1.9999) == "00:00:02,000"  # must roll over cleanly, never 00:00:01,1000
assert ts_fn(3661.257) == "01:01:01,257"

srt_fn = ns["build_voice_gen_srt"]
srt_out = srt_fn([
    {"startSec": 0.25, "endSec": 2.8, "speaker": "林岚", "text": "出发吧！"},
    {"startSec": 5.42, "endSec": 7.1, "speaker": "夜刃", "text": "小心前方。"},
], speaker_prefix=True)
assert "1\\n00:00:00,250 --> 00:00:02,800\\n林岚：出发吧！" in srt_out
assert "2\\n00:00:05,420 --> 00:00:07,100\\n夜刃：小心前方。" in srt_out
srt_no_prefix = srt_fn([{"startSec": 0.0, "endSec": 1.5, "speaker": "林岚", "text": "独白"}], speaker_prefix=False)
assert srt_no_prefix.strip().endswith("独白") and "林岚：" not in srt_no_prefix

# 5d. _plan_script_timeline: sorting, fit_to_clip_slot (clamped <= 1.28x), non-overlap >= 0.08s
plan_fn = ns["_plan_script_timeline"]
plan = plan_fn([
    {"clipIndex": 2, "offsetSec": 0.25, "character": "b", "speaker": "B", "text": "第二句", "durationSec": 2.0},
    {"clipIndex": 1, "offsetSec": 0.25, "character": "a", "speaker": "A", "text": "第一句很长", "durationSec": 7.0},
    {"clipIndex": 1, "offsetSec": 4.0,  "character": "b", "speaker": "B", "text": "紧接其后", "durationSec": 1.5},
], clip_duration_sec=5.17, fit_to_clip_slot=True, max_fit_speed=1.28)
pl = plan["placed"]
assert [p["text"] for p in pl] == ["第一句很长", "紧接其后", "第二句"]
assert pl[0]["fitSpeed"] == 1.28  # clamped at max 1.28x
assert pl[1]["actualStartSec"] >= pl[0]["actualEndSec"] + 0.079
assert pl[2]["actualStartSec"] >= pl[1]["actualEndSec"] + 0.079
assert plan["totalDurationSec"] >= 2 * 5.17

# 5e. End-to-end mocked handle_voice_gen (single VoiceDesign, single Base clone, script multi-character)
# Use lightweight pure-Python stubs when numpy/torch/soundfile aren't installed, or real numpy if present
try:
    import numpy as _real_np
    has_np = True
except ImportError:
    has_np = False

if has_np:
    saved_mods = {k: sys.modules.get(k) for k in ("torch", "soundfile", "qwen_tts")}
    fake_torch = types.ModuleType("torch")
    fake_torch.float16 = "float16"
    fake_torch.bfloat16 = "bfloat16"
    fake_torch.manual_seed = lambda s: None
    fake_torch.cuda = types.SimpleNamespace(is_available=lambda: True, manual_seed_all=lambda s: None)

    fake_sf = types.ModuleType("soundfile")
    def _fake_write(path_str, data, sr, subtype=None):
        events["written_wavs"].append((Path(path_str).name, int(sr), int(len(data)), subtype))
        Path(path_str).write_bytes(b"RIFF_MOCK_WAV_" + str(len(data)).encode("ascii"))
    fake_sf.write = _fake_write

    class _FakeQwenModel:
        def __init__(self, repo_id):
            self.repo_id = repo_id
        @classmethod
        def from_pretrained(cls, repo_id, **kwargs):
            # Simulate a version requiring torch_dtype on the 2nd call to test fallback
            if "dtype" in kwargs and len(events["loaded_repos"]) == 1:
                raise TypeError("unexpected keyword argument 'dtype'")
            events["loaded_repos"].append(repo_id)
            events["loaded_dtypes"].append(kwargs.get("dtype") or kwargs.get("torch_dtype"))
            return cls(repo_id)
        def generate_voice_design(self, text, language, instruct):
            events["design_calls"].append((text, language, instruct))
            # 1.2s active sine wave padded with 0.2s silence on both ends @ 24000Hz
            sr = 24000
            t = _real_np.linspace(0.0, 1.2, int(sr * 1.2), dtype=_real_np.float32)
            tone = 0.5 * _real_np.sin(2.0 * math.pi * 440.0 * t)
            pad = _real_np.zeros(int(sr * 0.2), dtype=_real_np.float32)
            return [_real_np.concatenate([pad, tone, pad])], sr
        def generate_custom_voice(self, text, language, speaker, instruct=""):
            events["custom_calls"].append((text, language, speaker, instruct))
            sr = 24000
            t = _real_np.linspace(0.0, 1.0, sr, dtype=_real_np.float32)
            tone = 0.55 * _real_np.sin(2.0 * math.pi * 392.0 * t)
            return [tone], sr
        def create_voice_clone_prompt(self, ref_audio, ref_text=None, x_vector_only_mode=False):
            events["clone_prompt_calls"].append((Path(ref_audio).name, ref_text, bool(x_vector_only_mode)))
            return {"ref": ref_audio, "xvec": bool(x_vector_only_mode)}
        def generate_voice_clone(self, text, language, voice_clone_prompt):
            events["clone_gen_calls"].append((text, language, voice_clone_prompt["xvec"]))
            sr = 24000
            t = _real_np.linspace(0.0, 1.0, sr, dtype=_real_np.float32)
            tone = 0.6 * _real_np.sin(2.0 * math.pi * 330.0 * t)
            return [tone], sr

    fake_qwen = types.ModuleType("qwen_tts")
    fake_qwen.Qwen3TTSModel = _FakeQwenModel

    sys.modules["torch"] = fake_torch
    sys.modules["soundfile"] = fake_sf
    sys.modules["qwen_tts"] = fake_qwen
    orig_which = shutil.which
    shutil.which = lambda _cmd: None  # avoid invoking external ffmpeg in unit test
    try:
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            job = {"cancel_event": threading.Event()}

            # Case 1: Single mode VoiceDesign on L4 (bfloat16)
            out1 = td_p / "single_vd"
            out1.mkdir()
            res1 = ns["handle_voice_gen"](job, {
                "mode": "single",
                "text": "你好，欢迎来到流光工作室。",
                "language": "zh",
                "voiceInstruct": "清亮温柔的少女音",
                "seed": None,
            }, {}, out1)
            assert res1["primaryPath"].is_file()
            m1 = res1["outputMeta"]
            assert m1["mimeType"] == "audio/wav" and m1["sampleRate"] == 24000
            assert 1 <= m1["effectiveSeed"] <= 2147483647
            assert "00:00:00,000 -->" in m1["subtitles"] and "你好，欢迎来到流光工作室。" in m1["subtitles"]
            assert events["loaded_repos"][-1] == "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign"
            assert events["loaded_dtypes"][-1] == "bfloat16"
            assert events["unloaded"] >= 1

            # Case 2: Single mode Base clone on T4 (float16 + torch_dtype fallback + x_vector_only_mode=True)
            ns["GPU_INFO"] = {"isT4": True, "vramTotalGb": 16.0}
            ref_wav = td_p / "ref_sample.wav"
            ref_wav.write_bytes(b"RIFF_REF")
            out2 = td_p / "single_clone"
            out2.mkdir()
            res2 = ns["handle_voice_gen"](job, {
                "mode": "single",
                "text": "Testing cloned voice.",
                "language": "en",
                "seed": 777,
            }, {"refAudio": ref_wav}, out2)
            assert res2["outputMeta"]["effectiveSeed"] == 777
            assert events["loaded_repos"][-1] == "Qwen/Qwen3-TTS-12Hz-1.7B-Base"
            assert events["loaded_dtypes"][-1] == "float16"
            assert events["clone_prompt_calls"][-1] == ("ref_sample.wav", None, True)
            assert events["clone_gen_calls"][-1] == ("Testing cloned voice.", "English", True)

            # Case 3: Script mode multi-character dubbing desk
            # Hero (VoiceDesign, 2 lines -> Phase A anchor + Phase B Base clone)
            # Villain (uploaded refAudio + refText -> Phase B Base clone with x_vector_only=False)
            # Guide (VoiceDesign, 1 line >= 6 chars -> Phase A anchor reused directly!)
            events["loaded_repos"].clear()
            events["design_calls"].clear()
            events["clone_prompt_calls"].clear()
            events["clone_gen_calls"].clear()
            unloads_before = events["unloaded"]
            ns["GPU_INFO"] = {"isT4": False, "vramTotalGb": 24.0}
            villain_ref = td_p / "villain.wav"
            villain_ref.write_bytes(b"RIFF_VIL")
            out3 = td_p / "script_out"
            out3.mkdir()
            res3 = ns["handle_voice_gen"](job, {
                "mode": "script",
                "clipDurationSec": 5.17,
                "seed": 2026,
                "characters": [
                    {"id": "hero", "name": "林岚", "language": "zh", "instruct": "热血少年音"},
                    {"id": "villain", "name": "黑曜", "language": "zh", "refAudioField": "charRef_villain", "refText": "哼，不自量力。"},
                    {"id": "guide", "name": "旁白", "language": "zh", "instruct": "沉稳磁性旁白"},
                ],
                "lines": [
                    {"clipIndex": 1, "offsetSec": 0.25, "character": "guide", "text": "故事从黎明前的废墟开始。"},
                    {"clipIndex": 1, "offsetSec": 2.00, "character": "hero", "text": "绝不能在这里停下！"},
                    {"clipIndex": 2, "offsetSec": 0.30, "character": "villain", "text": "那就让我看看你的觉悟。"},
                    {"clipIndex": 2, "offsetSec": 2.20, "character": "hero", "text": "接招吧，烈风斩！"},
                ],
            }, {"charRef_villain": villain_ref}, out3)
            m3 = res3["outputMeta"]
            assert res3["primaryPath"].is_file()
            assert m3["effectiveSeed"] == 2026
            assert m3["sampleRate"] == 24000
            assert m3["durationSec"] >= 2 * 5.17 - 0.01
            assert len(m3["lineTimings"]) == 4
            # Verify Phase A loaded VoiceDesign once, unloaded, then Phase B loaded Base once
            assert events["loaded_repos"] == [
                "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign",
                "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
            ], f"Unexpected model load sequence: {events['loaded_repos']}"
            assert events["unloaded"] >= unloads_before + 2
            # Phase A designed 2 anchors (guide + hero); Phase B cloned 3 lines (hero x2 + villain x1), NOT guide!
            assert len(events["design_calls"]) == 2
            assert len(events["clone_prompt_calls"]) == 2  # hero + villain (once per character)
            assert len(events["clone_gen_calls"]) == 3
            # Verify non-overlapping timings & SRT speaker prefixes
            lt = m3["lineTimings"]
            for i in range(1, len(lt)):
                assert lt[i]["startSec"] >= lt[i - 1]["endSec"] + 0.075, f"Overlap between lines {i-1} and {i}: {lt}"
            assert "旁白：故事从黎明前的废墟开始。" in m3["subtitles"]
            assert "林岚：绝不能在这里停下！" in m3["subtitles"]
            assert "黑曜：那就让我看看你的觉悟。" in m3["subtitles"]
            assert "林岚：接招吧，烈风斩！" in m3["subtitles"]
            assert not (out3 / "_tmp_voice").exists(), "tmp_dir must be cleaned up after script success"

            # Case 4: Error / cancellation path must still clean up tmp_dir via finally
            out4 = td_p / "err_cleanup"
            out4.mkdir()
            raised_err = False
            try:
                ns["handle_voice_gen"](job, {"mode": "single", "text": ""}, {}, out4)
            except ValueError:
                raised_err = True
            assert raised_err, "Empty text in single mode must raise ValueError"
            assert not (out4 / "_tmp_voice").exists(), "tmp_dir must be cleaned up even on error"

            out5 = td_p / "cancel_cleanup"
            out5.mkdir()
            cancelled_job = {"cancel_event": threading.Event()}
            cancelled_job["cancel_event"].set()
            raised_cancel = False
            try:
                ns["handle_voice_gen"](cancelled_job, {"mode": "single", "text": "cancelled"}, {}, out5)
            except ns["JobCancelledError"]:
                raised_cancel = True
            assert raised_cancel, "Cancelled job must raise JobCancelledError"
            assert not (out5 / "_tmp_voice").exists(), "tmp_dir must be cleaned up on cancellation"

            # Case 6: Single preset (CustomVoice) loads 1.7B-CustomVoice & passes voiceInstruct verbatim (including empty string)
            events["loaded_repos"].clear()
            events["custom_calls"].clear()
            events["design_calls"].clear()
            events["clone_gen_calls"].clear()
            ns["GPU_INFO"] = {"isT4": False, "vramTotalGb": 24.0}
            out6 = td_p / "single_preset"
            out6.mkdir()
            res6 = ns["handle_voice_gen"](job, {
                "mode": "single",
                "text": "你好，我是预设声优。",
                "language": "zh",
                "voiceSource": "preset",
                "speaker": "serena",
                "voiceInstruct": "温柔而坚定的语气",
                "seed": 101,
            }, {"refAudio": ref_wav}, out6)
            assert res6["primaryPath"].is_file()
            assert events["loaded_repos"] == ["Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"], f"Unexpected repos: {events['loaded_repos']}"
            assert events["custom_calls"] == [("你好，我是预设声优。", "Chinese", "Serena", "温柔而坚定的语气")]
            assert len(events["clone_gen_calls"]) == 0 and len(events["design_calls"]) == 0

            # Empty voiceInstruct stays empty (never injects _DEFAULT_VOICE_DESIGN_INSTRUCT)
            out6b = td_p / "single_preset_empty_inst"
            out6b.mkdir()
            ns["handle_voice_gen"](job, {
                "mode": "single",
                "text": "原声朗读。",
                "language": "zh",
                "voiceSource": "preset",
                "speaker": "Vivian",
                "voiceInstruct": "",
                "seed": 102,
            }, {}, out6b)
            assert events["custom_calls"][-1] == ("原声朗读。", "Chinese", "Vivian", "")

            # Case 7: Pure preset multi-character script loads ONLY 1.7B-CustomVoice once & preserves per-line instruct
            events["loaded_repos"].clear()
            events["custom_calls"].clear()
            events["design_calls"].clear()
            events["clone_prompt_calls"].clear()
            events["clone_gen_calls"].clear()
            ns["LOADED_MODEL_TAG"] = None
            ns["LOADED_MODEL_REFS"].clear()
            out7 = td_p / "script_pure_preset"
            out7.mkdir()
            res7 = ns["handle_voice_gen"](job, {
                "mode": "script",
                "clipDurationSec": 5.17,
                "seed": 303,
                "characters": [
                    {"id": "c_s", "name": "小雪", "language": "zh", "voiceSource": "preset", "speaker": "Serena", "instruct": "角色默认语气"},
                    {"id": "c_v", "name": "小青", "language": "zh", "voiceSource": "auto", "speaker": "Vivian", "instruct": ""},
                ],
                "lines": [
                    {"clipIndex": 1, "offsetSec": 0.25, "character": "c_s", "text": "快看那边！", "instruct": "惊喜兴奋"},
                    {"clipIndex": 1, "offsetSec": 2.00, "character": "c_v", "text": "真安静啊。", "instruct": ""},
                    {"clipIndex": 2, "offsetSec": 0.30, "character": "c_s", "text": "走吧。", "instruct": ""},
                ],
            }, {}, out7)
            assert res7["primaryPath"].is_file()
            assert events["loaded_repos"] == ["Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"], f"Pure preset must load only CustomVoice: {events['loaded_repos']}"
            assert len(events["design_calls"]) == 0 and len(events["clone_gen_calls"]) == 0
            assert events["custom_calls"] == [
                ("快看那边！", "Chinese", "Serena", "惊喜兴奋"),
                ("真安静啊。", "Chinese", "Vivian", ""),
                ("走吧。", "Chinese", "Serena", "角色默认语气"),
            ], f"Unexpected custom_calls: {events['custom_calls']}"
            for item in events["custom_calls"]:
                assert ns["_DEFAULT_VOICE_DESIGN_INSTRUCT"] not in item[3]
            assert "小雪：快看那边！" in res7["outputMeta"]["subtitles"]
            assert "小青：真安静啊。" in res7["outputMeta"]["subtitles"]

            # Case 8: Mixed preset + design + clone multi-character script verifies 3-phase load/unload sequence & non-overlapping SRT
            events["loaded_repos"].clear()
            events["custom_calls"].clear()
            events["design_calls"].clear()
            events["clone_prompt_calls"].clear()
            events["clone_gen_calls"].clear()
            unloads_before_mix = events["unloaded"]
            ns["LOADED_MODEL_TAG"] = None
            ns["LOADED_MODEL_REFS"].clear()
            events["progress"].clear()
            out8 = td_p / "script_mixed_3phase"
            out8.mkdir()
            res8 = ns["handle_voice_gen"](job, {
                "mode": "script",
                "clipDurationSec": 5.17,
                "seed": 404,
                "characters": [
                    {"id": "p1", "name": "预设女", "language": "zh", "voiceSource": "preset", "speaker": "Serena"},
                    {"id": "d1", "name": "捏声男", "language": "zh", "voiceSource": "design", "instruct": "沉稳低音"},
                    {"id": "k1", "name": "克隆反派", "language": "zh", "voiceSource": "clone", "refAudioField": "charRef_k1", "refText": "哼。"},
                ],
                "lines": [
                    {"clipIndex": 1, "offsetSec": 0.25, "character": "p1", "text": "你终于来了。", "instruct": "冷静"},
                    {"clipIndex": 1, "offsetSec": 2.00, "character": "d1", "text": "一直都在这里。"},
                    {"clipIndex": 2, "offsetSec": 0.25, "character": "k1", "text": "游戏结束了。"},
                    {"clipIndex": 2, "offsetSec": 2.00, "character": "d1", "text": "还没完呢！"},
                ],
            }, {"charRef_k1": villain_ref}, out8)
            assert res8["primaryPath"].is_file()
            mix_pcts = [p for p, _ in events["progress"]]
            assert mix_pcts == sorted(mix_pcts), f"Mixed 3-phase progress must be monotonically non-decreasing: {events['progress']}"
            assert events["loaded_repos"] == [
                "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice",
                "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign",
                "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
            ], f"Unexpected 3-phase model load sequence: {events['loaded_repos']}"
            assert events["unloaded"] >= unloads_before_mix + 3
            assert len(events["custom_calls"]) == 1
            assert len(events["design_calls"]) == 1
            assert len(events["clone_prompt_calls"]) == 2  # d1 anchor + k1 ref
            assert len(events["clone_gen_calls"]) == 3  # d1 x2 + k1 x1
            lt8 = res8["outputMeta"]["lineTimings"]
            assert len(lt8) == 4
            for i in range(1, len(lt8)):
                assert lt8[i]["startSec"] >= lt8[i - 1]["endSec"] + 0.075, f"Overlap in mixed 3-phase output: {lt8}"
            assert "预设女：你终于来了。" in res8["outputMeta"]["subtitles"]
            assert "捏声男：一直都在这里。" in res8["outputMeta"]["subtitles"]
            assert "克隆反派：游戏结束了。" in res8["outputMeta"]["subtitles"]
            assert "捏声男：还没完呢！" in res8["outputMeta"]["subtitles"]
    finally:
        shutil.which = orig_which
        for k, v in saved_mods.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v

print("CELL3_VOICE_GEN_OK")
`;
  assert.equal(runPy(cell3PyTest, cell3Src), "CELL3_VOICE_GEN_OK");

  // 6. All 4 GPU notebook variants must stay byte-identical in cells
  const colabDir = path.dirname(NOTEBOOK_PATH);
  for (const { file, gpuType } of [
    { file: "google_flow_worker_g4.ipynb", gpuType: "G4" },
    { file: "google_flow_worker_a100.ipynb", gpuType: "A100" },
    { file: "google_flow_worker_t4.ipynb", gpuType: "T4" },
  ]) {
    const variantNb = JSON.parse(fs.readFileSync(path.join(colabDir, file), "utf8"));
    assert.equal(variantNb.metadata?.colab?.gpuType, gpuType);
    assert.deepEqual(variantNb.cells, nb.cells, `${file} cells drifted from google_flow_worker.ipynb`);
  }
});

test("Colab Cell 4 tunnel reachability check, retry, ngrok auto-fallback, and variant sync", () => {
  const { nb } = loadNotebook();
  const cell4 = nb.cells.find((c) => c.id === "cell-4-launch-tunnel");
  assert.ok(cell4, "cell-4-launch-tunnel missing");
  const cell4Src = getCellSource(cell4);

  const testPy = `
import ast, io, json, subprocess, sys, urllib.error, urllib.request

src = sys.stdin.read()
tree = ast.parse(src)
wanted = {
    "_terminate_proc_safely",
    "_verify_tunnel_public_reachability",
    "_start_ngrok_once",
    "_select_tunnel_with_fallback",
}
ns = {"subprocess": subprocess, "json": json, "urllib": urllib, "time": __import__("time")}
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name in wanted:
        mod = ast.Module(body=[node], type_ignores=[])
        exec(compile(mod, "<cell4>", "exec"), ns)

assert wanted.issubset(ns.keys()), f"Missing helpers in cell4: {wanted - set(ns.keys())}"

terminate = ns["_terminate_proc_safely"]
verify = ns["_verify_tunnel_public_reachability"]
start_ngrok_once = ns["_start_ngrok_once"]
select = ns["_select_tunnel_with_fallback"]

class FakeResp:
    def __init__(self, body, status=200):
        self._body = body.encode("utf-8") if isinstance(body, str) else body
        self.status = status
    def read(self):
        return self._body
    def __enter__(self):
        return self
    def __exit__(self, *args):
        return False

class TrackingHTTPError(urllib.error.HTTPError):
    def __init__(self, url, code, msg):
        super().__init__(url, code, msg, hdrs=None, fp=io.BytesIO(b""))
        self.closed = False
    def close(self):
        self.closed = True
        super().close()

# 1. Invalid URL
assert verify("") == (False, "invalid_url")

# 2. DoH NXDOMAIN (Status: 3) -> (False, "nxdomain")
def doh_nxdomain(req, timeout=3):
    assert isinstance(req, str) and "dns.google/resolve" in req
    return FakeResp(json.dumps({"Status": 3}))

assert verify("https://dead.trycloudflare.com", timeout_sec=0.5, poll_interval=0.05, urlopen_fn=doh_nxdomain) == (False, "nxdomain")

# 3. DoH failure falls back to direct HTTPS probe; 401 and 200 both count as (True, "ok"); HTTPError.close() called
err_401_box = []
def doh_fail_then_401(req, timeout=3):
    if isinstance(req, str) and "dns.google/resolve" in req:
        raise OSError("dns blocked")
    assert isinstance(req, urllib.request.Request)
    assert req.full_url == "https://live-401.trycloudflare.com/v1/health"
    assert req.get_header("Ngrok-skip-browser-warning") == "1"
    e = TrackingHTTPError(req.full_url, 401, "Unauthorized")
    err_401_box.append(e)
    raise e

assert verify("https://live-401.trycloudflare.com/", timeout_sec=1.0, poll_interval=0.05, urlopen_fn=doh_fail_then_401) == (True, "ok")
assert len(err_401_box) == 1 and err_401_box[0].closed is True, "HTTPError.close() not called on 401"

# Non-401 HTTPError also calls close()
err_502_box = []
def doh_fail_then_502(req, timeout=3):
    if isinstance(req, str) and "dns.google/resolve" in req:
        raise OSError("dns blocked")
    e = TrackingHTTPError(req.full_url, 502, "Bad Gateway")
    err_502_box.append(e)
    raise e

assert verify("https://bad-502.trycloudflare.com", timeout_sec=0.5, poll_interval=0.05, urlopen_fn=doh_fail_then_502) == (False, "http_502")
assert len(err_502_box) >= 1 and all(e.closed is True for e in err_502_box), "HTTPError.close() not called on non-401"

def doh_fail_then_200(req, timeout=3):
    if isinstance(req, str) and "dns.google/resolve" in req:
        raise OSError("dns blocked")
    return FakeResp('{"status":"ok"}', status=200)

assert verify("https://live-200.trycloudflare.com", timeout_sec=1.0, poll_interval=0.05, urlopen_fn=doh_fail_then_200) == (True, "ok")

# 4. DoH Status: 0 with Answer + HTTPS 401 -> (True, "ok")
def doh_ok_then_401(req, timeout=3):
    if isinstance(req, str) and "dns.google/resolve" in req:
        return FakeResp(json.dumps({"Status": 0, "Answer": [{"name": "ok.trycloudflare.com", "data": "104.16.0.1"}]}))
    raise TrackingHTTPError(req.full_url, 401, "Unauthorized")

assert verify("https://ok.trycloudflare.com", timeout_sec=1.0, poll_interval=0.05, urlopen_fn=doh_ok_then_401) == (True, "ok")

# 5. _start_ngrok_once uses timeout=15 and suppresses exception chaining via 'from None'
captured_run_kwargs = {}
secret_ng_tok = "ng_secret_no_leak_xyz_123"
class FakeSubprocess:
    CalledProcessError = subprocess.CalledProcessError
    TimeoutExpired = subprocess.TimeoutExpired
    DEVNULL = subprocess.DEVNULL
    PIPE = subprocess.PIPE
    STDOUT = subprocess.STDOUT
    @staticmethod
    def run(cmd, **kwargs):
        captured_run_kwargs.update(kwargs)
        raise subprocess.CalledProcessError(1, cmd, stderr=f"bad token {secret_ng_tok}")

ns["_ensure_ngrok_bin"] = lambda: "/content/ngrok"
ns["subprocess"] = FakeSubprocess
ng_err = None
try:
    start_ngrok_once(8788, secret_ng_tok)
except RuntimeError as exc:
    ng_err = exc
finally:
    ns["subprocess"] = subprocess

assert ng_err is not None, "Expected RuntimeError from _start_ngrok_once"
assert captured_run_kwargs.get("timeout") == 15, f"Expected timeout=15, got {captured_run_kwargs}"
assert secret_ng_tok not in str(ng_err), "NGROK_AUTHTOKEN leaked in RuntimeError message!"
assert ng_err.__cause__ is None, "Expected __cause__ to be None"
assert getattr(ng_err, "__suppress_context__", False) is True, "__suppress_context__ must be True!"
import traceback as _tb
_formatted_tb = "".join(_tb.format_exception(type(ng_err), ng_err, ng_err.__traceback__))
assert secret_ng_tok not in _formatted_tb, "NGROK_AUTHTOKEN leaked in formatted traceback!"

# 6. _terminate_proc_safely: TimeoutExpired -> kill() -> wait(timeout=2.0) and closes stdout
class FakeStdout:
    def __init__(self):
        self.closed = False
    def close(self):
        self.closed = True

class StubbornProc:
    def __init__(self):
        self.events = []
        self.stdout = FakeStdout()
        self.wait_calls = 0
    def poll(self):
        return None
    def terminate(self):
        self.events.append("terminate")
    def kill(self):
        self.events.append("kill")
    def wait(self, timeout=None):
        self.wait_calls += 1
        self.events.append(("wait", timeout))
        if self.wait_calls == 1:
            raise subprocess.TimeoutExpired(cmd="cloudflared", timeout=timeout)
        return 0

sp = StubbornProc()
terminate(sp)
assert sp.events == ["terminate", ("wait", 3.0), "kill", ("wait", 2.0)], f"Unexpected reap sequence: {sp.events}"
assert sp.stdout.closed is True, "proc.stdout was not closed"

# 7. _select_tunnel_with_fallback: 1st cloudflared fails, 2nd succeeds (terminates 1st)
class FakeProc:
    def __init__(self, name):
        self.name = name
        self.terminated = False
    def poll(self):
        return 0 if self.terminated else None
    def terminate(self):
        self.terminated = True

cf_procs = []
cf_urls = ["https://cf1.trycloudflare.com", "https://cf2.trycloudflare.com"]
terminated = []
logs = []

def start_cf_1(port, cf_bin):
    p = FakeProc(f"cf_{len(cf_procs)+1}")
    cf_procs.append(p)
    return (p, cf_urls[len(cf_procs)-1])

def verify_cf_2nd_ok(url, timeout_sec=12.0):
    return (True, "ok") if url == "https://cf2.trycloudflare.com" else (False, "nxdomain")

proc, url, active = select(
    8788, "/content/cloudflared", "cloudflared",
    lambda: "",
    start_cf_1,
    lambda port, tok: (_ for _ in ()).throw(AssertionError("should not call ngrok")),
    verify_cf_2nd_ok,
    terminate_fn=lambda p: terminated.append(p.name),
    log_fn=logs.append,
)
assert active == "cloudflared" and url == "https://cf2.trycloudflare.com"
assert proc is cf_procs[1]
assert terminated == ["cf_1"], f"Expected only cf_1 terminated, got {terminated}"
assert any("自动重试换新域名" in msg for msg in logs)

# 8. 2 cloudflared fail + ngrok token present -> auto-falls back to ngrok (terminates both cf procs, never leaks token)
cf_procs2 = []
terminated2 = []
logs2 = []
secret_tok = "ngrok_super_secret_token_987654"
ngrok_seen = []

def start_cf_fail(port, cf_bin):
    p = FakeProc(f"cf_{len(cf_procs2)+1}")
    cf_procs2.append(p)
    return (p, f"https://dead{len(cf_procs2)}.trycloudflare.com")

def start_ng_ok(port, tok):
    ngrok_seen.append(tok)
    return (FakeProc("ngrok_1"), "https://fb.ngrok-free.app")

proc2, url2, active2 = select(
    8788, "/content/cloudflared", "cloudflared",
    lambda: secret_tok,
    start_cf_fail,
    start_ng_ok,
    lambda u, timeout_sec=12.0: (True, "ok") if "ngrok" in u else (False, "nxdomain"),
    terminate_fn=lambda p: terminated2.append(p.name),
    log_fn=logs2.append,
)
assert active2 == "ngrok" and url2 == "https://fb.ngrok-free.app"
assert ngrok_seen == [secret_tok]
assert terminated2 == ["cf_1", "cf_2"], f"Expected both cf procs terminated, got {terminated2}"
assert all(secret_tok not in m for m in logs2), "NGROK_AUTHTOKEN leaked in logs!"

# 9. start_cloudflared_fn raising RuntimeError retries on attempt 2 and falls back to ngrok when token exists
cf_start_calls = []
logs_err = []
def start_cf_raises(port, cf_bin):
    cf_start_calls.append(len(cf_start_calls) + 1)
    raise RuntimeError("cloudflared exit=1")

proc_e, url_e, active_e = select(
    8788, "/content/cloudflared", "cloudflared",
    lambda: secret_tok,
    start_cf_raises,
    lambda port, tok: (FakeProc("ng_fb"), "https://fb-after-crash.ngrok-free.app"),
    lambda u, timeout_sec=12.0: (True, "ok"),
    terminate_fn=lambda p: None,
    log_fn=logs_err.append,
)
assert cf_start_calls == [1, 2], f"Expected 2 cloudflared attempts, got {cf_start_calls}"
assert active_e == "ngrok" and url_e == "https://fb-after-crash.ngrok-free.app"
assert all(secret_tok not in m for m in logs_err)

# 10. Both cloudflared + fallback ngrok failing terminates fallback ngrok proc
term_both_fail = []
both_fail_msg = ""
try:
    select(
        8788, "/content/cloudflared", "cloudflared",
        lambda: secret_tok,
        lambda port, cf_bin: (FakeProc("cf_x"), "https://dead.trycloudflare.com"),
        lambda port, tok: (FakeProc("ng_fb_fail"), "https://dead.ngrok-free.app"),
        lambda u, timeout_sec=12.0: (False, "unreachable"),
        terminate_fn=lambda p: term_both_fail.append(p.name),
        log_fn=lambda m: None,
    )
except RuntimeError as exc:
    both_fail_msg = str(exc)

assert term_both_fail == ["cf_x", "cf_x", "ng_fb_fail"], f"Expected fallback ngrok terminated, got {term_both_fail}"
assert secret_tok not in both_fail_msg and "ngrok" in both_fail_msg.lower()

# 11. Direct provider="ngrok" succeeds when reachable and terminates+raises when unreachable
proc_ng_dir, url_ng_dir, act_ng_dir = select(
    8788, "/content/cloudflared", "ngrok",
    lambda: secret_tok,
    lambda port, cf_bin: (_ for _ in ()).throw(AssertionError("should not call cloudflared")),
    lambda port, tok: (FakeProc("ng_direct_ok"), "https://direct.ngrok-free.app"),
    lambda u, timeout_sec=12.0: (True, "ok"),
    terminate_fn=lambda p: None,
    log_fn=lambda m: None,
)
assert act_ng_dir == "ngrok" and url_ng_dir == "https://direct.ngrok-free.app" and proc_ng_dir.name == "ng_direct_ok"

term_ng_dir = []
ng_dir_err = ""
try:
    select(
        8788, "/content/cloudflared", "ngrok",
        lambda: secret_tok,
        lambda port, cf_bin: (_ for _ in ()).throw(AssertionError("should not call cloudflared")),
        lambda port, tok: (FakeProc("ng_direct_bad"), "https://bad.ngrok-free.app"),
        lambda u, timeout_sec=12.0: (False, "http_502"),
        terminate_fn=lambda p: term_ng_dir.append(p.name),
        log_fn=lambda m: None,
    )
except RuntimeError as exc:
    ng_dir_err = str(exc)

assert term_ng_dir == ["ng_direct_bad"]
assert "http_502" in ng_dir_err and secret_tok not in ng_dir_err

# 12. 2 cloudflared fail + no ngrok token -> raises RuntimeError mentioning NGROK_AUTHTOKEN
cf_procs3 = []
terminated3 = []
raised_msg = ""
try:
    select(
        8788, "/content/cloudflared", "cloudflared",
        lambda: "",
        lambda port, cf_bin: (cf_procs3.append(FakeProc(f"cf_{len(cf_procs3)+1}")) or cf_procs3[-1], f"https://dead{len(cf_procs3)}.trycloudflare.com"),
        lambda port, tok: (_ for _ in ()).throw(AssertionError("should not call ngrok")),
        lambda u, timeout_sec=12.0: (False, "nxdomain"),
        terminate_fn=lambda p: terminated3.append(p.name),
        log_fn=lambda m: None,
    )
except RuntimeError as exc:
    raised_msg = str(exc)

assert "NGROK_AUTHTOKEN" in raised_msg, f"Expected NGROK_AUTHTOKEN hint, got: {raised_msg}"
assert terminated3 == ["cf_1", "cf_2"]

print("CELL4_TUNNEL_OK")
`;

  let stdout = "";
  let lastErr = null;
  for (const pyBin of ["python3", "python"]) {
    try {
      stdout = execFileSync(pyBin, ["-c", testPy], {
        input: cell4Src,
        encoding: "utf8",
      });
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  assert.equal(stdout.trim(), "CELL4_TUNNEL_OK");

  // Ensure banner preserves watchOutputPattern compatibility & token is never printed
  assert.ok(cell4Src.includes("Worker URL        : {tunnel_url}"));
  assert.ok(cell4Src.includes("Bearer Token      : {WORKER_TOKEN}"));
  assert.ok(cell4Src.includes("[Tunnel] {active_provider} 进程已退出"));
  assert.equal(/print\([^)]*(?:ngrok_tok|fallback_tok|NGROK_AUTHTOKEN)/.test(cell4Src), false);

  // All 4 GPU notebook variants must stay byte-identical in cells
  const colabDir = path.dirname(NOTEBOOK_PATH);
  for (const { file, gpuType } of [
    { file: "google_flow_worker_g4.ipynb", gpuType: "G4" },
    { file: "google_flow_worker_a100.ipynb", gpuType: "A100" },
    { file: "google_flow_worker_t4.ipynb", gpuType: "T4" },
  ]) {
    const variantNb = JSON.parse(fs.readFileSync(path.join(colabDir, file), "utf8"));
    assert.equal(variantNb.metadata?.colab?.gpuType, gpuType);
    assert.deepEqual(variantNb.cells, nb.cells, `${file} cells drifted from google_flow_worker.ipynb`);
  }
});
