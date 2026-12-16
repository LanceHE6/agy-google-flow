import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile as nodeExecFile } from "node:child_process";
import { FlowStoreError } from "./store.mjs";

export const VIDEO_CONCAT_TRANSITIONS = /** @type {const} */ (["none", "fade", "fadeblack"]);

function checkAborted(signal) {
  if (signal?.aborted) {
    throw new FlowStoreError("CANCELLED", "视频拼接任务已取消");
  }
}

function execFileAsync(cmd, args, { signal, timeout = 300000, execFileFn = nodeExecFile } = {}) {
  return new Promise((resolve, reject) => {
    checkAborted(signal);
    let onAbort = null;
    let settled = false;

    const child = execFileFn(
      cmd,
      args,
      { timeout, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
      (err, stdout, stderr) => {
        if (settled) return;
        settled = true;
        if (signal && onAbort) {
          signal.removeEventListener("abort", onAbort);
        }
        if (signal?.aborted) {
          reject(new FlowStoreError("CANCELLED", "视频拼接任务已取消"));
          return;
        }
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
      }
    );

    if (signal && child && typeof child.kill === "function" && !settled) {
      onAbort = () => {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function isFfmpegMissingError(err) {
  if (!err) return false;
  if (err.code === "ENOENT") return true;
  const msg = String(err.message || "");
  return /ENOENT|not recognized|command not found/i.test(msg);
}

function normalizeTransition(val) {
  const s = String(val || "none").trim().toLowerCase();
  return VIDEO_CONCAT_TRANSITIONS.includes(s) ? s : "none";
}

function normalizeTransitionDuration(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0.5;
  return Math.max(0.2, Math.min(2.0, Math.round(n * 10) / 10));
}

async function probeVideoMeta(videoPath, { signal, execFileFn = nodeExecFile } = {}) {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        videoPath,
      ],
      { signal, timeout: 15000, execFileFn }
    );
    const parsed = JSON.parse(stdout || "{}");
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s && s.codec_type === "video") || null;
    const aStream = streams.find((s) => s && s.codec_type === "audio") || null;
    const durationRaw = Number(parsed?.format?.duration ?? vStream?.duration);
    const duration = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null;
    const width = Number(vStream?.width) || null;
    const height = Number(vStream?.height) || null;
    const codec = typeof vStream?.codec_name === "string" ? vStream.codec_name : "";
    const pixFmt = typeof vStream?.pix_fmt === "string" ? vStream.pix_fmt : "";
    return {
      duration,
      width,
      height,
      codec,
      pixFmt,
      hasAudio: Boolean(aStream),
      probed: true,
    };
  } catch (err) {
    if (err instanceof FlowStoreError && err.code === "CANCELLED") {
      throw err;
    }
    return {
      duration: null,
      width: null,
      height: null,
      codec: "",
      pixFmt: "",
      hasAudio: false,
      probed: false,
    };
  }
}

function canUseStreamCopy(metas) {
  if (!Array.isArray(metas) || metas.length < 2) return false;
  if (metas.some((m) => !m.probed)) return true; // optimistic try; auto-fallback to re-encode on failure
  const first = metas[0];
  return metas.every(
    (m) =>
      m.width === first.width &&
      m.height === first.height &&
      m.codec === first.codec &&
      m.pixFmt === first.pixFmt &&
      m.hasAudio === first.hasAudio
  );
}

/**
 * Build ffmpeg filter_complex arguments for normalized concat or xfade/acrossfade transitions.
 */
export function buildConcatFilterComplex(metas, { transition = "none", transitionDuration = 0.5 } = {}) {
  const n = metas.length;
  const firstWithDims = metas.find((m) => m.width && m.height) || { width: 1280, height: 720 };
  // Ensure even dimensions for libx264 yuv420p
  const targetW = Math.max(2, Math.floor(firstWithDims.width / 2) * 2);
  const targetH = Math.max(2, Math.floor(firstWithDims.height / 2) * 2);
  const anyAudio = metas.some((m) => m.hasAudio);

  const filters = [];
  for (let i = 0; i < n; i += 1) {
    filters.push(
      `[${i}:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`
    );
    if (anyAudio) {
      if (metas[i].hasAudio) {
        filters.push(
          `[${i}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}]`
        );
      } else {
        const dur = metas[i].duration && metas[i].duration > 0 ? metas[i].duration.toFixed(3) : "5.000";
        filters.push(
          `anullsrc=channel_layout=stereo:sample_rate=44100,atrim=0:${dur},asetpts=PTS-STARTPTS[a${i}]`
        );
      }
    }
  }

  const effTransition = normalizeTransition(transition);
  const canXfade =
    effTransition !== "none" &&
    metas.every((m) => typeof m.duration === "number" && Number.isFinite(m.duration) && m.duration > 0.3);

  if (!canXfade) {
    const concatInputs = [];
    for (let i = 0; i < n; i += 1) {
      concatInputs.push(`[v${i}]`);
      if (anyAudio) concatInputs.push(`[a${i}]`);
    }
    filters.push(`${concatInputs.join("")}concat=n=${n}:v=1:a=${anyAudio ? 1 : 0}[vout]${anyAudio ? "[aout]" : ""}`);
    return {
      filterComplex: filters.join(";"),
      videoMap: "[vout]",
      audioMap: anyAudio ? "[aout]" : null,
      effectiveTransition: "none",
      effectiveDuration: 0,
    };
  }

  // Clamp transition duration so xfade offset never goes negative even on short clips
  const minDur = Math.min(...metas.map((m) => m.duration));
  const effDur = Math.max(0.15, Math.min(normalizeTransitionDuration(transitionDuration), Number((minDur * 0.4).toFixed(3))));

  let prevV = "[v0]";
  let prevA = "[a0]";
  let timelineDur = metas[0].duration;

  for (let i = 1; i < n; i += 1) {
    const offset = Math.max(0, Number((timelineDur - effDur).toFixed(3)));
    const nextV = i === n - 1 ? "[vout]" : `[vx${i}]`;
    filters.push(
      `${prevV}[v${i}]xfade=transition=${effTransition}:duration=${effDur.toFixed(3)}:offset=${offset.toFixed(3)}${nextV}`
    );
    if (anyAudio) {
      const nextA = i === n - 1 ? "[aout]" : `[ax${i}]`;
      filters.push(`${prevA}[a${i}]acrossfade=d=${effDur.toFixed(3)}:c1=tri:c2=tri${nextA}`);
      prevA = nextA;
    }
    prevV = nextV;
    timelineDur = Math.max(0.1, timelineDur + metas[i].duration - effDur);
  }

  return {
    filterComplex: filters.join(";"),
    videoMap: "[vout]",
    audioMap: anyAudio ? "[aout]" : null,
    effectiveTransition: effTransition,
    effectiveDuration: effDur,
  };
}

function escapeConcatListPath(filePath) {
  return String(filePath).replace(/'/g, "'\\''");
}

/**
 * Concatenate 2..N local video files into a single MP4 using system ffmpeg.
 * - transition === "none": attempts fast lossless stream copy first, falling back to normalized re-encode.
 * - transition === "fade" | "fadeblack": normalizes streams and chains xfade + acrossfade transitions.
 */
export async function concatVideos({
  videoPaths,
  outputPath,
  transition = "none",
  transitionDuration = 0.5,
  signal,
  execFileFn = nodeExecFile,
} = {}) {
  checkAborted(signal);
  if (!Array.isArray(videoPaths) || videoPaths.length < 2) {
    throw new FlowStoreError("INVALID_ARGUMENT", "视频拼接节点至少需要 2 个有效的输入视频。");
  }
  const resolvedInputs = videoPaths.map((p) => {
    const clean = String(p || "").trim();
    if (!clean || !fs.existsSync(clean)) {
      throw new FlowStoreError("NOT_FOUND", `找不到要拼接的视频文件：${clean || "(空)"}`);
    }
    return path.resolve(clean);
  });

  if (!outputPath || typeof outputPath !== "string") {
    throw new FlowStoreError("INVALID_ARGUMENT", "video_concat 需要有效的输出路径 outputPath。");
  }
  const resolvedOut = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });

  const effTransition = normalizeTransition(transition);
  const effDur = normalizeTransitionDuration(transitionDuration);

  const metas = [];
  for (const vp of resolvedInputs) {
    checkAborted(signal);
    metas.push(await probeVideoMeta(vp, { signal, execFileFn }));
  }

  // Fast path: lossless stream copy when no transition and specs appear compatible
  if (effTransition === "none" && canUseStreamCopy(metas)) {
    const listFile = path.join(
      os.tmpdir(),
      `flow-concat-${process.pid}-${crypto.randomBytes(4).toString("hex")}.txt`
    );
    try {
      const content = resolvedInputs.map((p) => `file '${escapeConcatListPath(p)}'`).join("\n") + "\n";
      fs.writeFileSync(listFile, content, "utf8");
      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          listFile,
          "-c",
          "copy",
          "-movflags",
          "+faststart",
          resolvedOut,
        ],
        { signal, timeout: 180000, execFileFn }
      );
      if (fs.existsSync(resolvedOut) && fs.statSync(resolvedOut).size > 0) {
        return {
          outputPath: resolvedOut,
          engine: "ffmpeg-copy",
          clipCount: resolvedInputs.length,
          transition: "none",
          transitionDuration: 0,
        };
      }
    } catch (err) {
      if (err instanceof FlowStoreError && err.code === "CANCELLED") {
        throw err;
      }
      if (isFfmpegMissingError(err)) {
        throw new FlowStoreError(
          "FFMPEG_NOT_FOUND",
          "未检测到系统 ffmpeg，无法执行视频拼接。请先安装 ffmpeg 并将其加入系统 PATH 后重试。"
        );
      }
      // Fall through to normalized re-encode if stream copy fails due to mismatched codecs/resolutions
      try {
        if (fs.existsSync(resolvedOut)) fs.unlinkSync(resolvedOut);
      } catch {
        // ignore
      }
    } finally {
      try {
        if (fs.existsSync(listFile)) fs.unlinkSync(listFile);
      } catch {
        // ignore
      }
    }
  }

  // Normalized re-encode (required for transitions or mismatched input streams)
  const plan = buildConcatFilterComplex(metas, {
    transition: effTransition,
    transitionDuration: effDur,
  });

  const args = ["-y"];
  for (const vp of resolvedInputs) {
    args.push("-i", vp);
  }
  args.push("-filter_complex", plan.filterComplex);
  args.push("-map", plan.videoMap);
  if (plan.audioMap) {
    args.push("-map", plan.audioMap);
  }
  args.push(
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p"
  );
  if (plan.audioMap) {
    args.push("-c:a", "aac", "-b:a", "192k");
  } else {
    args.push("-an");
  }
  args.push("-movflags", "+faststart", resolvedOut);

  try {
    await execFileAsync("ffmpeg", args, { signal, timeout: 300000, execFileFn });
  } catch (err) {
    try {
      if (fs.existsSync(resolvedOut)) fs.unlinkSync(resolvedOut);
    } catch {
      // ignore
    }
    if (err instanceof FlowStoreError) {
      throw err;
    }
    if (isFfmpegMissingError(err)) {
      throw new FlowStoreError(
        "FFMPEG_NOT_FOUND",
        "未检测到系统 ffmpeg，无法执行视频拼接。请先安装 ffmpeg 并将其加入系统 PATH 后重试。"
      );
    }
    const detail = String(err?.stderr || err?.message || "ffmpeg 执行失败").slice(0, 300);
    throw new FlowStoreError("VIDEO_CONCAT_FAILED", `视频拼接失败：${detail}`);
  }

  if (!fs.existsSync(resolvedOut) || fs.statSync(resolvedOut).size === 0) {
    throw new FlowStoreError("VIDEO_CONCAT_FAILED", "ffmpeg 未生成有效的拼接视频文件。");
  }

  return {
    outputPath: resolvedOut,
    engine: plan.effectiveTransition === "none" ? "ffmpeg-reencode" : `ffmpeg-${plan.effectiveTransition}`,
    clipCount: resolvedInputs.length,
    transition: plan.effectiveTransition,
    transitionDuration: plan.effectiveDuration,
  };
}
