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
    codeText.includes("PYTORCH_CUDA_ALLOC_CONF") && codeText.includes("expandable_segments:True"),
    "Colab notebook must set PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True"
  );
  assert.ok(
    codeText.includes("enable_sequential_cpu_offload"),
    "motion_transfer must support enable_sequential_cpu_offload for L4 22GB VRAM"
  );
  assert.ok(
    codeText.includes("MAX_SESSION_MINUTES = 180") && codeText.includes("busy_grace_sec"),
    "Watchdog must default MAX_SESSION_MINUTES to 180 and defer unassign while jobs are busy"
  );
  assert.ok(
    codeText.includes("ENV_DEP_MANIFEST") && codeText.includes("dep_hash"),
    "EnvCache key must hash the full dependency manifest"
  );
  assert.ok(
    codeText.includes("probe_system_ram_gb") && codeText.includes('"systemRamGb"'),
    "Notebook must probe system RAM so group_offload can disable use_stream on <=64GB hosts"
  );
  assert.ok(
    codeText.includes('"useFp8"') &&
      codeText.includes('"useSageAttention"') &&
      codeText.includes("_can_use_torchao_fp8"),
    "torchao FP8 quantization must be decoupled from SageAttention installation status"
  );
  assert.equal(
    /if not ok_sage:[\s\S]{0,200}GPU_INFO\["useFp8Sage"\]\s*=\s*False/.test(codeText),
    false,
    "SageAttention install failure must not disable FP8 via useFp8Sage"
  );
  assert.ok(
    codeText.includes("PipelineQuantizationConfig") &&
      codeText.includes("TorchAoConfig") &&
      codeText.includes("Float8WeightOnlyConfig") &&
      codeText.includes("float8wo") &&
      codeText.includes("low_cpu_mem_usage=True"),
    "Wan 2.2 loader must quantize transformer/text_encoder on load with low_cpu_mem_usage=True"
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
  assert.ok(
    codeText.includes('if GPU_INFO.get("vramTotalGb", 0.0) <= 26.0:') &&
      codeText.includes('if GPU_INFO["vramTotalGb"] <= 26.0:') &&
      codeText.includes("has_fp8_quant = bool(quantized_fp8 or text_encoder_fp8)") &&
      codeText.includes('if has_fp8_quant and hasattr(pipe, "enable_group_offload"):') &&
      codeText.includes('offload_type="leaf_level"') &&
      codeText.includes("pipe.enable_sequential_cpu_offload()") &&
      codeText.includes("use_group_stream = system_ram_gb > 64.0") &&
      codeText.includes("use_stream=use_group_stream") &&
      codeText.includes("DWposeDetector()"),
    "Wan 2.2 on L4 (<=26GB VRAM) must disable TorchAoConfig FP8 so bfloat16 + sequential_cpu_offload avoids 17.7GB GPU residency, and construct DWposeDetector() without from_pretrained"
  );
  assert.ok(
    codeText.includes("_compute_wan_dimensions") &&
      codeText.includes("_resize_crop_to_fill") &&
      codeText.includes("_extract_pose_video") &&
      codeText.includes("_extract_face_video") &&
      codeText.includes("_to_pil_rgb") &&
      codeText.includes("_append_with_overlap_blend") &&
      codeText.includes("prev_segment_conditioning_frames") &&
      codeText.includes('params.get("prompt")'),
    "Wan 2.2 motion_transfer must support adaptive crop-to-fill aspect ratio, pose/face preprocessing, float32->PIL normalization, cross-segment overlap blending, and custom prompt passthrough"
  );
  assert.ok(
    codeText.includes("lbpcascade_animeface.xml") &&
      codeText.includes("hand_and_face") &&
      codeText.includes("[PREPROCESS_QUALITY_GATE]") &&
      codeText.includes("minFaceHitRatio") &&
      codeText.includes("allowLowQualityFallback"),
    "motion_transfer must support anime face detection, hand_and_face pose extraction, and PREPROCESS_QUALITY_GATE fail-fast before loading Wan 2.2 14B"
  );
  const preprocessCallIdx = codeText.indexOf("all_face_frames, face_stats = _extract_face_video(");
  const wanLoadCallIdx = codeText.indexOf("use_fp8_quant = _can_use_torchao_fp8()");
  assert.ok(
    preprocessCallIdx > 0 && wanLoadCallIdx > preprocessCallIdx,
    "pose/face preprocessing and quality gate must execute BEFORE loading Wan 2.2 14B weights"
  );
  assert.equal(
    codeText.includes("use_stream=True"),
    false,
    "Wan 2.2 must never hardcode use_stream=True (causes pinned CPU RAM OOM on Colab L4)"
  );
  assert.ok(
    codeText.includes("motion_segments") && codeText.includes("_load_cached_seg_frames"),
    "Wan 2.2 chunked inference must persist and reuse per-segment checkpoints"
  );
  assert.ok(
    codeText.includes("总进度"),
    "Wan 2.2 progress callback must emit overall progress alongside seg/step"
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
});
