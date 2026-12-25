import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile as nodeExecFile } from "node:child_process";
import { createRequire } from "node:module";
import { FlowStoreError } from "./store.mjs";

const require = createRequire(import.meta.url);

export const VIDEO_CONCAT_TRANSITIONS = /** @type {const} */ (["none", "fade", "fadeblack"]);

function loadBundledFfmpegStaticPath() {
  try {
    const resolved = require("ffmpeg-static");
    if (typeof resolved === "string" && resolved.trim() && fs.existsSync(resolved)) {
      return resolved;
    }
  } catch {
    // Optional bundled dependency not installed yet — fall back to system ffmpeg gracefully
  }
  return "";
}

export function resolveFfmpegBinary() {
  const envPath = String(process.env.GOOGLE_FLOW_FFMPEG_PATH || "").trim();
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }
  const bundled = loadBundledFfmpegStaticPath();
  if (bundled) {
    return bundled;
  }
  return "ffmpeg";
}

export function parseVideoMetaFromFfmpegStderr(stderr = "") {
  const text = String(stderr || "");
  let duration = null;
  const durMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
  if (durMatch) {
    const h = Number(durMatch[1]);
    const m = Number(durMatch[2]);
    const s = Number(durMatch[3]);
    const total = h * 3600 + m * 60 + s;
    if (Number.isFinite(total) && total > 0) {
      duration = total;
    }
  }

  let width = null;
  let height = null;
  let codec = "";
  let pixFmt = "";
  let fps = null;
  const videoLineMatch = text.match(/Stream\s+#[^\n]*?Video:\s*([^\n]+)/i);
  if (videoLineMatch) {
    const line = videoLineMatch[1];
    const codecMatch = line.match(/^([a-zA-Z0-9_]+)/);
    if (codecMatch) codec = codecMatch[1].toLowerCase();
    const dimMatch = line.match(/,\s*(\d{2,5})x(\d{2,5})(?:\s|,|\[)/);
    if (dimMatch) {
      width = Number(dimMatch[1]);
      height = Number(dimMatch[2]);
    }
    const pixMatch = line.match(/\b(yuv[a-z0-9_]+|rgb[a-z0-9_]+|gbr[a-z0-9_]+|nv12)\b/i);
    if (pixMatch) {
      pixFmt = pixMatch[1].toLowerCase();
    }
    const fpsMatch = line.match(/,\s*(\d+(?:\.\d+)?)\s*fps\b/i);
    if (fpsMatch) {
      const parsedFps = Number(fpsMatch[1]);
      if (Number.isFinite(parsedFps) && parsedFps > 0 && parsedFps <= 240) {
        fps = parsedFps;
      }
    }
  }

  const hasAudio = /Stream\s+#[^\n]*?Audio:/i.test(text);
  const probed = duration !== null || (width !== null && height !== null);
  return {
    duration,
    width,
    height,
    codec,
    pixFmt,
    fps,
    hasAudio,
    probed,
  };
}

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

export async function probeVideoMeta(videoPath, { signal, execFileFn = nodeExecFile, ffmpegBin } = {}) {
  const effectiveFfmpegBin =
    typeof ffmpegBin === "string" && ffmpegBin.trim()
      ? ffmpegBin.trim()
      : execFileFn === nodeExecFile
        ? resolveFfmpegBinary()
        : "ffmpeg";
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
    let fps = null;
    for (const candidateRate of [vStream?.r_frame_rate, vStream?.avg_frame_rate]) {
      const rawRate = String(candidateRate || "").trim();
      if (!rawRate) continue;
      const fracMatch = rawRate.match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
      if (fracMatch) {
        const num = Number(fracMatch[1]);
        const den = Number(fracMatch[2]);
        if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
          const val = num / den;
          if (val > 0 && val <= 240) {
            fps = Math.round(val * 1000) / 1000;
            break;
          }
        }
      } else {
        const val = Number(rawRate);
        if (Number.isFinite(val) && val > 0 && val <= 240) {
          fps = Math.round(val * 1000) / 1000;
          break;
        }
      }
    }
    return {
      duration,
      width,
      height,
      codec,
      pixFmt,
      fps,
      hasAudio: Boolean(aStream),
      probed: true,
    };
  } catch (err) {
    if (err instanceof FlowStoreError && err.code === "CANCELLED") {
      throw err;
    }
  }

  // Fallback when system ffprobe is unavailable (e.g. bundled ffmpeg-static only ships ffmpeg):
  // parse Duration / resolution / codec / audio stream from `ffmpeg -hide_banner -i <videoPath>` stderr.
  try {
    await execFileAsync(effectiveFfmpegBin, ["-hide_banner", "-i", videoPath], {
      signal,
      timeout: 15000,
      execFileFn,
    });
  } catch (err) {
    if (err instanceof FlowStoreError && err.code === "CANCELLED") {
      throw err;
    }
    const parsed = parseVideoMetaFromFfmpegStderr(err?.stderr || err?.message || "");
    if (parsed.probed) {
      return parsed;
    }
  }

  return {
    duration: null,
    width: null,
    height: null,
    codec: "",
    pixFmt: "",
    fps: null,
    hasAudio: false,
    probed: false,
  };
}

function canUseStreamCopy(metas, { ignoreAudio = false } = {}) {
  if (!Array.isArray(metas) || metas.length < 2) return false;
  if (metas.some((m) => !m.probed)) return true; // optimistic try; auto-fallback to re-encode on failure
  const first = metas[0];
  return metas.every(
    (m) =>
      m.width === first.width &&
      m.height === first.height &&
      m.codec === first.codec &&
      m.pixFmt === first.pixFmt &&
      (ignoreAudio || m.hasAudio === first.hasAudio) &&
      (!first.fps || !m.fps || Math.abs(m.fps - first.fps) < 0.05)
  );
}

/**
 * Build ffmpeg filter_complex arguments for normalized concat or xfade/acrossfade transitions.
 */
export function buildConcatFilterComplex(
  metas,
  {
    transition = "none",
    transitionDuration = 0.5,
    hasBgm = false,
    bgmVolume = 0.35,
    muteOriginalAudio = false,
    bgmFadeOut = 1.0,
  } = {}
) {
  const n = metas.length;
  const firstWithDims = metas.find((m) => m.width && m.height) || { width: 1280, height: 720 };
  const firstWithFps = metas.find((m) => typeof m.fps === "number" && Number.isFinite(m.fps) && m.fps > 0);
  // Preserve source FPS when known (e.g. 16fps motion_transfer segments for downstream RIFE),
  // falling back to 30fps only when FPS cannot be probed.
  const targetFps = firstWithFps ? Math.round(firstWithFps.fps * 1000) / 1000 : 30;
  // Ensure even dimensions for libx264 yuv420p
  const targetW = Math.max(2, Math.floor(firstWithDims.width / 2) * 2);
  const targetH = Math.max(2, Math.floor(firstWithDims.height / 2) * 2);
  const anyOriginalAudio = !muteOriginalAudio && metas.some((m) => m.hasAudio);

  const filters = [];
  const origAudioLabel = hasBgm && anyOriginalAudio ? "[aorig]" : "[aout]";
  const effTransition = normalizeTransition(transition);
  const canXfade =
    n >= 2 &&
    effTransition !== "none" &&
    metas.every((m) => typeof m.duration === "number" && Number.isFinite(m.duration) && m.duration > 0.3);

  let effectiveTransition = "none";
  let effectiveDuration = 0;
  let totalVideoDuration = metas.every((m) => typeof m.duration === "number" && m.duration > 0)
    ? metas.reduce((acc, m) => acc + m.duration, 0)
    : null;

  if (n === 1) {
    filters.push(
      `[0:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,setpts=PTS-STARTPTS,fps=${targetFps},format=yuv420p[vout]`
    );
    if (anyOriginalAudio) {
      filters.push(
        `[0:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,asetpts=PTS-STARTPTS${origAudioLabel}`
      );
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      filters.push(
        `[${i}:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,setpts=PTS-STARTPTS,fps=${targetFps},format=yuv420p[v${i}]`
      );
      if (anyOriginalAudio) {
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

    if (!canXfade) {
      const concatInputs = [];
      for (let i = 0; i < n; i += 1) {
        concatInputs.push(`[v${i}]`);
        if (anyOriginalAudio) concatInputs.push(`[a${i}]`);
      }
      filters.push(
        `${concatInputs.join("")}concat=n=${n}:v=1:a=${anyOriginalAudio ? 1 : 0}[vout]${anyOriginalAudio ? origAudioLabel : ""}`
      );
    } else {
      // Clamp transition duration so xfade offset never goes negative even on short clips
      const minDur = Math.min(...metas.map((m) => m.duration));
      const effDur = Math.max(
        0.15,
        Math.min(normalizeTransitionDuration(transitionDuration), Number((minDur * 0.4).toFixed(3)))
      );
      effectiveTransition = effTransition;
      effectiveDuration = effDur;

      let prevV = "[v0]";
      let prevA = "[a0]";
      let timelineDur = metas[0].duration;

      for (let i = 1; i < n; i += 1) {
        const offset = Math.max(0, Number((timelineDur - effDur).toFixed(3)));
        const nextV = i === n - 1 ? "[vout]" : `[vx${i}]`;
        filters.push(
          `${prevV}[v${i}]xfade=transition=${effTransition}:duration=${effDur.toFixed(3)}:offset=${offset.toFixed(3)}${nextV}`
        );
        if (anyOriginalAudio) {
          const nextA = i === n - 1 ? origAudioLabel : `[ax${i}]`;
          filters.push(`${prevA}[a${i}]acrossfade=d=${effDur.toFixed(3)}:c1=tri:c2=tri${nextA}`);
          prevA = nextA;
        }
        prevV = nextV;
        timelineDur = Math.max(0.1, timelineDur + metas[i].duration - effDur);
      }
      totalVideoDuration = Number(timelineDur.toFixed(3));
    }
  }

  let audioMap = anyOriginalAudio ? "[aout]" : null;
  if (hasBgm) {
    const bgmIdx = n;
    const clampedVol = Math.max(0, Math.min(2, Number.isFinite(Number(bgmVolume)) ? Number(bgmVolume) : 0.35));
    const bgmChain = [
      `[${bgmIdx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo`,
      `volume=${clampedVol.toFixed(2)}`,
    ];
    if (totalVideoDuration && totalVideoDuration > 0) {
      bgmChain.push(`atrim=0:${totalVideoDuration.toFixed(3)}`);
      const reqFade = Math.max(0, Math.min(5, Number.isFinite(Number(bgmFadeOut)) ? Number(bgmFadeOut) : 1.0));
      const effFade = Math.min(reqFade, Number((totalVideoDuration * 0.5).toFixed(3)));
      if (effFade >= 0.05) {
        const fadeStart = Math.max(0, Number((totalVideoDuration - effFade).toFixed(3)));
        bgmChain.push(`afade=t=out:st=${fadeStart.toFixed(3)}:d=${effFade.toFixed(3)}`);
      }
    }
    bgmChain.push("asetpts=PTS-STARTPTS");

    if (anyOriginalAudio) {
      filters.push(`${bgmChain.join(",")}[abgm]`);
      filters.push(`${origAudioLabel}[abgm]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]`);
    } else {
      filters.push(`${bgmChain.join(",")}[aout]`);
    }
    audioMap = "[aout]";
  }

  return {
    filterComplex: filters.join(";"),
    videoMap: "[vout]",
    audioMap,
    effectiveTransition,
    effectiveDuration,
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
  bgmPath = "",
  bgmVolume = 0.35,
  muteOriginalAudio = false,
  bgmFadeOut = 1.0,
  signal,
  execFileFn = nodeExecFile,
  ffmpegBin,
} = {}) {
  checkAborted(signal);
  const resolvedBgm = String(bgmPath || "").trim() ? path.resolve(String(bgmPath).trim()) : "";
  if (resolvedBgm && !fs.existsSync(resolvedBgm)) {
    throw new FlowStoreError("NOT_FOUND", `找不到背景音乐文件：${resolvedBgm}`);
  }
  const hasBgm = Boolean(resolvedBgm);
  const effectiveFfmpegBin =
    typeof ffmpegBin === "string" && ffmpegBin.trim()
      ? ffmpegBin.trim()
      : execFileFn === nodeExecFile
        ? resolveFfmpegBinary()
        : "ffmpeg";
  if (!Array.isArray(videoPaths) || videoPaths.length === 0) {
    throw new FlowStoreError("INVALID_ARGUMENT", "至少需要 1 个有效的输入视频。");
  }
  if (videoPaths.length < 2 && !hasBgm && !muteOriginalAudio) {
    throw new FlowStoreError(
      "INVALID_ARGUMENT",
      "未提供背景音乐时，视频拼接节点至少需要 2 个有效的输入视频。"
    );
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
    metas.push(await probeVideoMeta(vp, { signal, execFileFn, ffmpegBin: effectiveFfmpegBin }));
  }

  // Fast path: lossless stream copy when no transition, no BGM, and specs appear compatible
  // (also supports muteOriginalAudio=true via `-c:v copy -an` so 16fps segments stay lossless)
  if (effTransition === "none" && !hasBgm && canUseStreamCopy(metas, { ignoreAudio: muteOriginalAudio })) {
    const listFile = path.join(
      os.tmpdir(),
      `flow-concat-${process.pid}-${crypto.randomBytes(4).toString("hex")}.txt`
    );
    try {
      const content = resolvedInputs.map((p) => `file '${escapeConcatListPath(p)}'`).join("\n") + "\n";
      fs.writeFileSync(listFile, content, "utf8");
      const copyArgs = [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listFile,
        ...(muteOriginalAudio ? ["-c:v", "copy", "-an"] : ["-c", "copy"]),
        "-movflags",
        "+faststart",
        resolvedOut,
      ];
      await execFileAsync(effectiveFfmpegBin, copyArgs, { signal, timeout: 180000, execFileFn });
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
          "未检测到内置或系统 ffmpeg，无法执行视频拼接。请在插件目录运行 `npm install --omit=dev` 安装内置 ffmpeg，或手动安装系统 ffmpeg 后重试。"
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

  // Normalized re-encode (required for transitions, BGM mixing, or mismatched input streams)
  const plan = buildConcatFilterComplex(metas, {
    transition: effTransition,
    transitionDuration: effDur,
    hasBgm,
    bgmVolume,
    muteOriginalAudio,
    bgmFadeOut,
  });

  const args = ["-hide_banner", "-loglevel", "error", "-y"];
  for (const vp of resolvedInputs) {
    args.push("-i", vp);
  }
  if (hasBgm) {
    args.push("-stream_loop", "-1", "-i", resolvedBgm);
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
    if (hasBgm) {
      args.push("-shortest");
    }
  } else {
    args.push("-an");
  }
  args.push("-movflags", "+faststart", resolvedOut);

  try {
    await execFileAsync(effectiveFfmpegBin, args, { signal, timeout: 300000, execFileFn });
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
        "未检测到内置或系统 ffmpeg，无法执行视频拼接。请在插件目录运行 `npm install --omit=dev` 安装内置 ffmpeg，或手动安装系统 ffmpeg 后重试。"
      );
    }
    const detail = String(err?.stderr || err?.message || "ffmpeg 执行失败").trim().slice(-300);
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

/**
 * Host-side video pre-compression helper to keep remote GPU uploads compact (and < 95 MiB for Cloudflare Quick Tunnel).
 */
export async function precompressVideo({
  inputPath,
  outputPath,
  targetResolution = "480p",
  maxFps = 24,
  crf = 23,
  signal,
  execFileFn = nodeExecFile,
  ffmpegBin,
} = {}) {
  checkAborted(signal);
  const cleanIn = String(inputPath || "").trim();
  if (!cleanIn || cleanIn.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "预压缩需要有效的输入视频路径 inputPath。");
  }
  const resolvedIn = path.resolve(cleanIn);
  if (!fs.existsSync(resolvedIn)) {
    throw new FlowStoreError("NOT_FOUND", `找不到要预压缩的视频文件：${resolvedIn}`);
  }
  let inStat;
  try {
    inStat = fs.statSync(resolvedIn);
  } catch (err) {
    throw new FlowStoreError("INVALID_ARGUMENT", `无法读取视频文件信息：${err.message}`);
  }
  if (!inStat.isFile() || inStat.size <= 0) {
    throw new FlowStoreError("INVALID_ARGUMENT", `输入视频不是有效的非空文件：${resolvedIn}`);
  }

  if (!outputPath || typeof outputPath !== "string" || outputPath.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "预压缩需要有效的输出路径 outputPath。");
  }
  const resolvedOut = path.resolve(outputPath);
  if (resolvedIn === resolvedOut) {
    throw new FlowStoreError("INVALID_ARGUMENT", "预压缩输入与输出路径不能相同。");
  }
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });

  const normRes =
    targetResolution === "720p" || targetResolution === "original" ? targetResolution : "480p";
  const effFps = Math.max(12, Math.min(60, Math.round(Number(maxFps) || 24)));
  const effCrf = Math.max(0, Math.min(51, Math.round(Number(crf ?? 23))));

  const maxShortSide = normRes === "720p" ? 720 : normRes === "480p" ? 480 : null;
  const vfFilter = maxShortSide
    ? `scale='if(gt(min(iw,ih),${maxShortSide}),if(lt(iw,ih),${maxShortSide},-2),trunc(iw/2)*2)':'if(gt(min(iw,ih),${maxShortSide}),if(lt(iw,ih),-2,${maxShortSide}),trunc(ih/2)*2)',fps=${effFps}`
    : `scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=${effFps}`;

  const effectiveFfmpegBin =
    typeof ffmpegBin === "string" && ffmpegBin.trim()
      ? ffmpegBin.trim()
      : execFileFn === nodeExecFile
        ? resolveFfmpegBinary()
        : "ffmpeg";

  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    resolvedIn,
    "-vf",
    vfFilter,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    String(effCrf),
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    resolvedOut,
  ];

  try {
    await execFileAsync(effectiveFfmpegBin, args, { signal, timeout: 300000, execFileFn });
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
        "未检测到内置或系统 ffmpeg，无法执行视频预压缩。请在插件目录运行 `npm install --omit=dev` 安装内置 ffmpeg，或手动安装系统 ffmpeg 后重试。"
      );
    }
    const detail = String(err?.stderr || err?.message || "ffmpeg 执行失败").trim().slice(-300);
    throw new FlowStoreError("VIDEO_PRECOMPRESS_FAILED", `视频预压缩失败：${detail}`);
  }

  if (!fs.existsSync(resolvedOut) || fs.statSync(resolvedOut).size === 0) {
    throw new FlowStoreError("VIDEO_PRECOMPRESS_FAILED", "ffmpeg 未生成有效的预压缩视频文件。");
  }

  return {
    outputPath: resolvedOut,
    originalBytes: inStat.size,
    compressedBytes: fs.statSync(resolvedOut).size,
    targetResolution: normRes,
    maxFps: effFps,
  };
}

export function parseMotionCurveFromFfmpegOutput(output = "") {
  const text = String(output || "");
  if (!text) return [];
  const samples = [];
  const lines = text.split(/\r?\n/);
  let currentTime = null;
  for (const line of lines) {
    const ptsMatch = line.match(/pts_time:\s*([0-9]+(?:\.[0-9]+)?)/);
    if (ptsMatch) {
      const t = Number(ptsMatch[1]);
      currentTime = Number.isFinite(t) && t >= 0 ? t : null;
      continue;
    }
    if (currentTime !== null) {
      const yavgMatch = line.match(/lavfi\.signalstats\.YAVG=\s*([0-9]+(?:\.[0-9]+)?)/);
      if (yavgMatch) {
        const energy = Number(yavgMatch[1]);
        if (Number.isFinite(energy) && energy >= 0) {
          samples.push({
            timeSec: Math.round(currentTime * 1000) / 1000,
            energy: Math.round(energy * 10000) / 10000,
          });
        }
        currentTime = null;
      }
    }
  }
  samples.sort((a, b) => a.timeSec - b.timeSec);
  const deduped = [];
  for (const s of samples) {
    if (deduped.length === 0 || s.timeSec - deduped[deduped.length - 1].timeSec >= 0.005) {
      deduped.push(s);
    }
  }
  return deduped;
}

function buildSmoothedMotionCurve(motionCurve = []) {
  if (!Array.isArray(motionCurve)) return [];
  const valid = motionCurve
    .map((pt) => ({
      timeSec: Number(pt?.timeSec),
      energy: Number(pt?.energy),
    }))
    .filter((pt) => Number.isFinite(pt.timeSec) && pt.timeSec >= 0 && Number.isFinite(pt.energy) && pt.energy >= 0)
    .sort((a, b) => a.timeSec - b.timeSec);
  if (valid.length < 3) return [];
  return valid.map((pt, idx) => {
    const prev = idx > 0 ? valid[idx - 1].energy : pt.energy;
    const next = idx < valid.length - 1 ? valid[idx + 1].energy : pt.energy;
    const count = idx > 0 && idx < valid.length - 1 ? 3 : 2;
    const sum = idx > 0 && idx < valid.length - 1 ? prev + pt.energy + next : pt.energy + (idx === 0 ? next : prev);
    return {
      timeSec: pt.timeSec,
      energy: sum / count,
    };
  });
}

function pickLowMotionCutPoint(smoothedCurve, { idealSec, loSec, hiSec, searchRadius }) {
  if (!Array.isArray(smoothedCurve) || smoothedCurve.length === 0 || loSec > hiSec) {
    return { cutSec: idealSec, isLowMotionCut: false };
  }
  const denom = Math.max(0.5, Number(searchRadius) || 1.5);
  let best = null;
  let bestScore = Infinity;
  let bestDist = Infinity;
  for (const pt of smoothedCurve) {
    if (pt.timeSec < loSec - 1e-6 || pt.timeSec > hiSec + 1e-6) continue;
    const dist = Math.abs(pt.timeSec - idealSec);
    const distPenalty = 1 + 0.15 * (dist / denom);
    const score = (pt.energy + 1e-4) * distPenalty;
    if (score < bestScore - 1e-9 || (Math.abs(score - bestScore) <= 1e-9 && dist < bestDist)) {
      bestScore = score;
      bestDist = dist;
      best = pt;
    }
  }
  if (!best) {
    return { cutSec: idealSec, isLowMotionCut: false };
  }
  const clamped = Math.max(loSec, Math.min(hiSec, best.timeSec));
  return {
    cutSec: Math.round(clamped * 1000) / 1000,
    isLowMotionCut: true,
  };
}

/**
 * Pure planner that splits a video timeline into segments without crossing detected scene cuts,
 * subdividing any long shot exceeding `maxSegmentSec` onto low-motion valleys when `motionCurve` is supplied.
 */
export function planVideoSegments({
  durationSec,
  sceneCuts = [],
  maxSegmentSec = 12,
  minSegmentSec = 1.5,
  motionCurve = [],
} = {}) {
  const total = Number(durationSec);
  if (!Number.isFinite(total) || total <= 0) {
    return [];
  }
  const effMax = Math.max(4, Math.min(15, Number(maxSegmentSec) || 12));
  const effMin = Math.max(0.5, Math.min(effMax / 2, Number(minSegmentSec) || 1.5));

  const sortedCuts = Array.isArray(sceneCuts)
    ? sceneCuts
        .map((v) => Number(v))
        .filter((v) => Number.isFinite(v) && v >= effMin && v <= total - effMin)
        .sort((a, b) => a - b)
    : [];

  const filteredCuts = [];
  let prevCut = 0;
  for (const t of sortedCuts) {
    if (t - prevCut >= effMin && total - t >= effMin) {
      filteredCuts.push(t);
      prevCut = t;
    }
  }

  const smoothedMotion = buildSmoothedMotionCurve(motionCurve);
  const searchRadius = Math.min(2.0, Math.max(0.5, (effMax - effMin) * 0.25));

  const shotBounds = [0, ...filteredCuts, total];
  const segments = [];
  for (let i = 0; i < shotBounds.length - 1; i += 1) {
    const shotStart = shotBounds[i];
    const shotEnd = shotBounds[i + 1];
    const shotLen = shotEnd - shotStart;
    if (shotLen <= 0.05) continue;

    const singleShotLimit = Math.min(15.0, effMax + 0.25);
    if (shotLen <= singleShotLimit) {
      segments.push({
        index: segments.length,
        startSec: Math.round(shotStart * 1000) / 1000,
        endSec: Math.round(shotEnd * 1000) / 1000,
        durationSec: Math.round(shotLen * 1000) / 1000,
        isSceneCutStart: i > 0,
        isLowMotionCut: false,
      });
    } else {
      const numParts = Math.max(2, Math.ceil(shotLen / effMax));
      const cutPoints = [shotStart];
      const cutIsLowMotion = [false];
      let curStart = shotStart;
      for (let p = 1; p < numParts; p += 1) {
        const remParts = numParts - p;
        const idealSec = curStart + (shotEnd - curStart) / (remParts + 1);
        const hardLo = Math.max(curStart + effMin, shotEnd - remParts * effMax);
        const hardHi = Math.min(curStart + effMax, shotEnd - remParts * effMin);
        const loBound = Math.ceil(hardLo * 1000 - 1e-9) / 1000;
        const hiBound = Math.floor(hardHi * 1000 + 1e-9) / 1000;
        const loSec = Math.max(loBound, Math.round((idealSec - searchRadius) * 1000) / 1000);
        const hiSec = Math.min(hiBound, Math.round((idealSec + searchRadius) * 1000) / 1000);
        const picked =
          smoothedMotion.length >= 3 && loSec <= hiSec
            ? pickLowMotionCutPoint(smoothedMotion, { idealSec, loSec, hiSec, searchRadius })
            : { cutSec: Math.round(idealSec * 1000) / 1000, isLowMotionCut: false };
        const clampedCut =
          loBound <= hiBound
            ? Math.max(loBound, Math.min(hiBound, picked.cutSec))
            : Math.max(hardLo, Math.min(hardHi, idealSec));
        const roundedCut = Math.round(clampedCut * 1000) / 1000;
        cutPoints.push(roundedCut);
        cutIsLowMotion.push(Boolean(picked.isLowMotionCut));
        curStart = roundedCut;
      }
      cutPoints.push(shotEnd);

      for (let p = 0; p < numParts; p += 1) {
        const s = cutPoints[p];
        const e = cutPoints[p + 1];
        const d = Math.max(0.1, e - s);
        segments.push({
          index: segments.length,
          startSec: Math.round(s * 1000) / 1000,
          endSec: Math.round(e * 1000) / 1000,
          durationSec: Math.round(d * 1000) / 1000,
          isSceneCutStart: i > 0 && p === 0,
          isLowMotionCut: p > 0 && Boolean(cutIsLowMotion[p]),
        });
      }
    }
  }

  return segments;
}

export function parseSceneCutsFromFfmpegStderr(stderr = "") {
  const text = String(stderr || "");
  const cuts = [];
  const re = /pts_time:\s*([0-9]+(?:\.[0-9]+)?)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0) {
      cuts.push(val);
    }
  }
  return cuts;
}

/**
 * Samples per-frame inter-frame luminance difference (`tblend=difference + signalstats YAVG`)
 * to build a lightweight motion-energy curve for placing continuous-shot splits on low-motion valleys.
 */
export async function detectMotionCurve({
  inputPath,
  sampleFps = 8,
  signal,
  execFileFn = nodeExecFile,
  ffmpegBin,
} = {}) {
  checkAborted(signal);
  const cleanIn = String(inputPath || "").trim();
  if (!cleanIn || cleanIn.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "运动曲线检测需要有效的输入视频路径 inputPath。");
  }
  const resolvedIn = path.resolve(cleanIn);
  if (!fs.existsSync(resolvedIn)) {
    throw new FlowStoreError("NOT_FOUND", `找不到要检测运动曲线的视频文件：${resolvedIn}`);
  }
  const effFps = Math.max(2, Math.min(16, Math.round(Number(sampleFps) || 8)));
  const effectiveFfmpegBin =
    typeof ffmpegBin === "string" && ffmpegBin.trim()
      ? ffmpegBin.trim()
      : execFileFn === nodeExecFile
        ? resolveFfmpegBinary()
        : "ffmpeg";

  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    resolvedIn,
    "-an",
    "-vf",
    `fps=${effFps},scale=160:90,tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-`,
    "-f",
    "null",
    "-",
  ];

  try {
    const res = await execFileAsync(effectiveFfmpegBin, args, {
      signal,
      timeout: 300000,
      execFileFn,
    });
    const combined = `${res?.stdout || ""}\n${res?.stderr || ""}`;
    return parseMotionCurveFromFfmpegOutput(combined);
  } catch (err) {
    if (err instanceof FlowStoreError) throw err;
    if (isFfmpegMissingError(err)) {
      return [];
    }
    const combined = `${err?.stdout || ""}\n${err?.stderr || ""}`;
    return parseMotionCurveFromFfmpegOutput(combined);
  }
}

/**
 * Detects hard scene-cut timestamps via FFmpeg `select='gt(scene,threshold)',showinfo`.
 */
export async function detectSceneCuts({
  inputPath,
  threshold = 0.35,
  minSegmentSec = 1.5,
  includeMotionCurve = false,
  maxSegmentSec = null,
  signal,
  execFileFn = nodeExecFile,
  ffmpegBin,
} = {}) {
  checkAborted(signal);
  const cleanIn = String(inputPath || "").trim();
  if (!cleanIn || cleanIn.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "切镜检测需要有效的输入视频路径 inputPath。");
  }
  const resolvedIn = path.resolve(cleanIn);
  if (!fs.existsSync(resolvedIn)) {
    throw new FlowStoreError("NOT_FOUND", `找不到要检测切镜的视频文件：${resolvedIn}`);
  }

  const meta = await probeVideoMeta(resolvedIn, { signal, execFileFn, ffmpegBin });
  if (!meta?.probed || !Number.isFinite(meta.duration) || meta.duration <= 0) {
    return {
      duration: null,
      hasAudio: Boolean(meta?.hasAudio),
      width: meta?.width ?? null,
      height: meta?.height ?? null,
      sceneCuts: [],
    };
  }

  const effThr = Math.max(0.1, Math.min(0.8, Number(threshold) || 0.35));
  const effMin = Math.max(0.5, Number(minSegmentSec) || 1.5);
  const effectiveFfmpegBin =
    typeof ffmpegBin === "string" && ffmpegBin.trim()
      ? ffmpegBin.trim()
      : execFileFn === nodeExecFile
        ? resolveFfmpegBinary()
        : "ffmpeg";

  const args = [
    "-hide_banner",
    "-loglevel",
    "info",
    "-i",
    resolvedIn,
    "-an",
    "-vf",
    `select='gt(scene,${effThr.toFixed(2)})',showinfo`,
    "-vsync",
    "vfr",
    "-f",
    "null",
    "-",
  ];

  let stderr = "";
  try {
    const res = await execFileAsync(effectiveFfmpegBin, args, {
      signal,
      timeout: 300000,
      execFileFn,
    });
    stderr = res?.stderr || "";
  } catch (err) {
    if (err instanceof FlowStoreError) throw err;
    if (isFfmpegMissingError(err)) {
      throw new FlowStoreError(
        "FFMPEG_NOT_FOUND",
        "未检测到内置或系统 ffmpeg，无法执行视频切镜检测。"
      );
    }
    // Non-fatal fallback: keep whatever showinfo lines were printed before failure
    stderr = String(err?.stderr || "");
  }

  const rawCuts = parseSceneCutsFromFfmpegStderr(stderr);
  const filtered = [];
  let prev = 0;
  for (const t of rawCuts.sort((a, b) => a - b)) {
    if (t >= effMin && t - prev >= effMin && meta.duration - t >= effMin) {
      filtered.push(Math.round(t * 1000) / 1000);
      prev = t;
    }
  }

  let motionCurve = [];
  let needsSubdivision = meta.duration > 4;
  if (includeMotionCurve && needsSubdivision && Number.isFinite(Number(maxSegmentSec)) && Number(maxSegmentSec) > 0) {
    const effMaxSeg = Math.max(4, Math.min(15, Number(maxSegmentSec)));
    const singleLimit = Math.min(15.0, effMaxSeg + 0.25);
    const bounds = [0, ...filtered, meta.duration];
    needsSubdivision = false;
    for (let bi = 0; bi < bounds.length - 1; bi += 1) {
      if (bounds[bi + 1] - bounds[bi] > singleLimit) {
        needsSubdivision = true;
        break;
      }
    }
  }
  if (includeMotionCurve && needsSubdivision) {
    try {
      motionCurve = await detectMotionCurve({
        inputPath: resolvedIn,
        sampleFps: 8,
        signal,
        execFileFn,
        ffmpegBin: effectiveFfmpegBin,
      });
    } catch (err) {
      if (err instanceof FlowStoreError && err.code === "CANCELLED") {
        throw err;
      }
      motionCurve = [];
    }
  }

  return {
    duration: meta.duration,
    hasAudio: Boolean(meta.hasAudio),
    width: meta.width,
    height: meta.height,
    sceneCuts: filtered,
    ...(includeMotionCurve ? { motionCurve } : {}),
  };
}

/**
 * Extracts the exact final decoded frame of a video to a lossless PNG file
 * (used as `start_ref_image` pixel-locked continuation anchor for the next segment).
 */
export async function extractLastVideoFrame({
  inputPath,
  outputPath,
  signal,
  execFileFn = nodeExecFile,
  ffmpegBin,
} = {}) {
  checkAborted(signal);
  const rawIn = String(inputPath || "").trim();
  if (!rawIn || rawIn.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "提取尾帧需要有效的输入视频路径 inputPath。");
  }
  const resolvedIn = path.resolve(rawIn);
  if (!fs.existsSync(resolvedIn) || !fs.statSync(resolvedIn).isFile()) {
    throw new FlowStoreError("NOT_FOUND", `找不到要提取尾帧的视频文件：${resolvedIn}`);
  }
  const rawOut = String(outputPath || "").trim();
  if (!rawOut || rawOut.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "提取尾帧需要有效的输出图片路径 outputPath。");
  }
  const resolvedOut = path.resolve(rawOut);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });

  const effectiveFfmpegBin =
    typeof ffmpegBin === "string" && ffmpegBin.trim()
      ? ffmpegBin.trim()
      : execFileFn === nodeExecFile
        ? resolveFfmpegBinary()
        : "ffmpeg";

  const tmpOut = path.join(
    path.dirname(resolvedOut),
    `.lastframe_${crypto.randomBytes(4).toString("hex")}_${path.basename(resolvedOut)}`
  );

  const runExtract = async (useFastSeek) => {
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      ...(useFastSeek ? ["-sseof", "-0.5"] : []),
      "-i",
      resolvedIn,
      "-vsync",
      "0",
      "-update",
      "1",
      tmpOut,
    ];
    await execFileAsync(effectiveFfmpegBin, args, { signal, timeout: 60000, execFileFn });
  };

  try {
    try {
      await runExtract(true);
    } catch (fastErr) {
      if (fastErr instanceof FlowStoreError || isFfmpegMissingError(fastErr)) {
        throw fastErr;
      }
      try {
        if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
      } catch {
        // ignore
      }
      await runExtract(false);
    }
    if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size === 0) {
      await runExtract(false);
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch {
      // ignore
    }
    if (err instanceof FlowStoreError) throw err;
    if (isFfmpegMissingError(err)) {
      throw new FlowStoreError("FFMPEG_NOT_FOUND", "未检测到内置或系统 ffmpeg，无法提取视频尾帧。");
    }
    const detail = String(err?.stderr || err?.message || "ffmpeg 尾帧提取失败").trim().slice(-300);
    throw new FlowStoreError("VIDEO_FRAME_EXTRACT_FAILED", `提取视频尾帧失败：${detail}`);
  }

  if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size === 0) {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch {
      // ignore
    }
    throw new FlowStoreError("VIDEO_FRAME_EXTRACT_FAILED", "ffmpeg 未生成有效的尾帧图片文件。");
  }
  fs.renameSync(tmpOut, resolvedOut);
  return { outputPath: resolvedOut, bytes: fs.statSync(resolvedOut).size };
}

/**
 * Slices a frame-accurate segment from an input video (optionally scaling/capping FPS).
 */
export async function sliceVideoSegment({
  inputPath,
  outputPath,
  startSec = 0,
  durationSec,
  targetResolution = "480p",
  maxFps = 24,
  crf = 22,
  includeAudio = false,
  signal,
  execFileFn = nodeExecFile,
  ffmpegBin,
} = {}) {
  checkAborted(signal);
  const cleanIn = String(inputPath || "").trim();
  if (!cleanIn || cleanIn.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "视频切片需要有效的输入路径 inputPath。");
  }
  const resolvedIn = path.resolve(cleanIn);
  if (!fs.existsSync(resolvedIn)) {
    throw new FlowStoreError("NOT_FOUND", `找不到要切片的视频文件：${resolvedIn}`);
  }
  if (!outputPath || typeof outputPath !== "string" || outputPath.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "视频切片需要有效的输出路径 outputPath。");
  }
  const resolvedOut = path.resolve(outputPath);
  if (resolvedIn === resolvedOut) {
    throw new FlowStoreError("INVALID_ARGUMENT", "视频切片输入与输出路径不能相同。");
  }
  const effStart = Math.max(0, Number(startSec) || 0);
  const effDur = Number(durationSec);
  if (!Number.isFinite(effDur) || effDur <= 0.05) {
    throw new FlowStoreError("INVALID_ARGUMENT", "视频切片需要有效的时长 durationSec (> 0.05s)。");
  }

  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  const normRes =
    targetResolution === "720p" || targetResolution === "original" ? targetResolution : "480p";
  const effFps = Math.max(12, Math.min(60, Math.round(Number(maxFps) || 24)));
  const effCrf = Math.max(0, Math.min(51, Math.round(Number(crf ?? 22))));
  const maxShortSide = normRes === "720p" ? 720 : normRes === "480p" ? 480 : null;
  const vfFilter = maxShortSide
    ? `scale='if(gt(min(iw,ih),${maxShortSide}),if(lt(iw,ih),${maxShortSide},-2),trunc(iw/2)*2)':'if(gt(min(iw,ih),${maxShortSide}),if(lt(iw,ih),-2,${maxShortSide}),trunc(ih/2)*2)',fps=${effFps}`
    : `scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=${effFps}`;

  const effectiveFfmpegBin =
    typeof ffmpegBin === "string" && ffmpegBin.trim()
      ? ffmpegBin.trim()
      : execFileFn === nodeExecFile
        ? resolveFfmpegBinary()
        : "ffmpeg";

  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-ss",
    effStart.toFixed(4),
    "-i",
    resolvedIn,
    "-t",
    effDur.toFixed(4),
    "-vf",
    vfFilter,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    String(effCrf),
    "-pix_fmt",
    "yuv420p",
  ];
  if (includeAudio) {
    args.push("-c:a", "aac", "-b:a", "128k");
  } else {
    args.push("-an");
  }
  args.push("-movflags", "+faststart", resolvedOut);

  try {
    await execFileAsync(effectiveFfmpegBin, args, { signal, timeout: 300000, execFileFn });
  } catch (err) {
    try {
      if (fs.existsSync(resolvedOut)) fs.unlinkSync(resolvedOut);
    } catch {
      // ignore
    }
    if (err instanceof FlowStoreError) throw err;
    if (isFfmpegMissingError(err)) {
      throw new FlowStoreError(
        "FFMPEG_NOT_FOUND",
        "未检测到内置或系统 ffmpeg，无法执行视频切片。"
      );
    }
    const detail = String(err?.stderr || err?.message || "ffmpeg 执行失败").trim().slice(-300);
    throw new FlowStoreError("VIDEO_SLICE_FAILED", `视频切片失败：${detail}`);
  }

  if (!fs.existsSync(resolvedOut) || fs.statSync(resolvedOut).size === 0) {
    throw new FlowStoreError("VIDEO_SLICE_FAILED", "ffmpeg 未生成有效的切片视频文件。");
  }

  return {
    outputPath: resolvedOut,
    startSec: effStart,
    durationSec: effDur,
    bytes: fs.statSync(resolvedOut).size,
  };
}

/**
 * Frame-accurately trims leading overlap seconds from a rendered video segment
 * (discarding cold-start frames on continuous-shot splits) while keeping 16fps/h264/yuv420p
 * compatible with lossless concat stream-copy.
 */
export async function trimVideoHead({
  inputPath,
  outputPath,
  trimStartSec = 0,
  targetDurationSec = null,
  crf = 17,
  signal,
  execFileFn = nodeExecFile,
  ffmpegBin,
} = {}) {
  checkAborted(signal);
  const rawIn = String(inputPath || "").trim();
  if (!rawIn || rawIn.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "视频去重叠裁切需要有效的输入路径 inputPath。");
  }
  const resolvedIn = path.resolve(rawIn);
  if (!fs.existsSync(resolvedIn) || !fs.statSync(resolvedIn).isFile()) {
    throw new FlowStoreError("NOT_FOUND", `找不到待裁切的视频文件：${resolvedIn}`);
  }
  const effTrim = Math.max(0, Number(trimStartSec) || 0);
  const resolvedOut = outputPath ? path.resolve(String(outputPath).trim()) : resolvedIn;
  if (!resolvedOut || resolvedOut.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "视频去重叠裁切需要有效的输出路径 outputPath。");
  }
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });

  if (effTrim <= 0.005) {
    if (resolvedIn !== resolvedOut) {
      fs.copyFileSync(resolvedIn, resolvedOut);
    }
    return { outputPath: resolvedOut, trimmedSec: 0, targetFrames: null };
  }

  const effectiveFfmpegBin =
    typeof ffmpegBin === "string" && ffmpegBin.trim()
      ? ffmpegBin.trim()
      : execFileFn === nodeExecFile
        ? resolveFfmpegBinary()
        : "ffmpeg";

  const meta = await probeVideoMeta(resolvedIn, { signal, execFileFn, ffmpegBin: effectiveFfmpegBin });
  const effFps =
    typeof meta?.fps === "number" && Number.isFinite(meta.fps) && meta.fps > 0 ? meta.fps : 16;
  const skipFrames = Math.round(effTrim * effFps);
  const effTargetDur =
    targetDurationSec !== null &&
    targetDurationSec !== undefined &&
    targetDurationSec !== "" &&
    Number.isFinite(Number(targetDurationSec)) &&
    Number(targetDurationSec) > 0.05
      ? Number(targetDurationSec)
      : null;
  const targetFrames = effTargetDur ? Math.max(1, Math.round(effTargetDur * effFps)) : null;

  if (skipFrames <= 0 && !targetFrames) {
    if (resolvedIn !== resolvedOut) {
      fs.copyFileSync(resolvedIn, resolvedOut);
    }
    return { outputPath: resolvedOut, trimmedSec: 0, targetFrames: null };
  }

  const inPlace = resolvedOut === resolvedIn;
  const tmpOut = inPlace
    ? path.join(path.dirname(resolvedOut), `.trim_${crypto.randomBytes(4).toString("hex")}_${path.basename(resolvedOut)}`)
    : resolvedOut;

  const effCrf = Math.max(0, Math.min(51, Math.round(Number(crf ?? 17))));
  const trimFilter = targetFrames
    ? `trim=start_frame=${skipFrames}:end_frame=${skipFrames + targetFrames},setpts=PTS-STARTPTS`
    : `trim=start_frame=${skipFrames},setpts=PTS-STARTPTS`;
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    resolvedIn,
    "-vf",
    trimFilter,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    String(effCrf),
    "-pix_fmt",
    "yuv420p",
    "-video_track_timescale",
    "16384",
    "-an",
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    tmpOut,
  ];

  try {
    await execFileAsync(effectiveFfmpegBin, args, { signal, timeout: 300000, execFileFn });
  } catch (err) {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch {
      // ignore
    }
    if (err instanceof FlowStoreError) throw err;
    if (isFfmpegMissingError(err)) {
      throw new FlowStoreError(
        "FFMPEG_NOT_FOUND",
        "未检测到内置或系统 ffmpeg，无法执行分段前重叠裁切。"
      );
    }
    const detail = String(err?.stderr || err?.message || "ffmpeg 裁切失败").trim().slice(-300);
    throw new FlowStoreError("VIDEO_TRIM_FAILED", `分段前重叠裁切失败：${detail}`);
  }

  if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size === 0) {
    throw new FlowStoreError("VIDEO_TRIM_FAILED", "ffmpeg 未生成有效的裁切视频文件。");
  }
  if (inPlace) {
    fs.renameSync(tmpOut, resolvedOut);
  }
  return { outputPath: resolvedOut, trimmedSec: effTrim, targetFrames };
}

/**
 * Losslessly muxes the original audio track from `audioSourcePath` onto `videoPath`.
 * Falls back to AAC 192k re-encode if the source audio codec is incompatible with MP4.
 */
export async function muxOriginalAudio({
  videoPath,
  audioSourcePath,
  outputPath,
  signal,
  execFileFn = nodeExecFile,
  ffmpegBin,
} = {}) {
  checkAborted(signal);
  const rawVideo = String(videoPath || "").trim();
  const rawAudioSrc = String(audioSourcePath || "").trim();
  if (!rawVideo || rawVideo.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "回贴音轨需要有效的视频路径 videoPath。");
  }
  if (!rawAudioSrc || rawAudioSrc.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "回贴音轨需要有效的原音轨来源路径 audioSourcePath。");
  }
  const resolvedVideo = path.resolve(rawVideo);
  const resolvedAudioSrc = path.resolve(rawAudioSrc);
  if (!fs.existsSync(resolvedVideo) || !fs.statSync(resolvedVideo).isFile()) {
    throw new FlowStoreError("NOT_FOUND", `找不到待回贴音轨的视频：${resolvedVideo}`);
  }
  if (!fs.existsSync(resolvedAudioSrc) || !fs.statSync(resolvedAudioSrc).isFile()) {
    throw new FlowStoreError("NOT_FOUND", `找不到原音轨来源视频：${resolvedAudioSrc}`);
  }

  const audioMeta = await probeVideoMeta(resolvedAudioSrc, { signal, execFileFn, ffmpegBin });
  if (!audioMeta?.hasAudio) {
    return { outputPath: resolvedVideo, audioMuxed: false, audioCodec: null };
  }

  const resolvedOut = outputPath ? path.resolve(String(outputPath).trim()) : resolvedVideo;
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  const inPlace = resolvedOut === resolvedVideo;
  const tmpOut = inPlace
    ? path.join(path.dirname(resolvedOut), `.mux_${crypto.randomBytes(4).toString("hex")}_${path.basename(resolvedOut)}`)
    : resolvedOut;

  const effectiveFfmpegBin =
    typeof ffmpegBin === "string" && ffmpegBin.trim()
      ? ffmpegBin.trim()
      : execFileFn === nodeExecFile
        ? resolveFfmpegBinary()
        : "ffmpeg";

  const runMux = async (audioArgs) => {
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      resolvedVideo,
      "-i",
      resolvedAudioSrc,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      ...audioArgs,
      "-shortest",
      "-movflags",
      "+faststart",
      tmpOut,
    ];
    await execFileAsync(effectiveFfmpegBin, args, { signal, timeout: 300000, execFileFn });
  };

  let usedCodec = "copy";
  try {
    try {
      await runMux(["-c:a", "copy"]);
    } catch (copyErr) {
      if (copyErr instanceof FlowStoreError || isFfmpegMissingError(copyErr)) {
        throw copyErr;
      }
      usedCodec = "aac";
      await runMux(["-c:a", "aac", "-b:a", "192k"]);
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch {
      // ignore
    }
    if (err instanceof FlowStoreError) throw err;
    if (isFfmpegMissingError(err)) {
      throw new FlowStoreError(
        "FFMPEG_NOT_FOUND",
        "未检测到内置或系统 ffmpeg，无法回贴原视频音轨。"
      );
    }
    const detail = String(err?.stderr || err?.message || "ffmpeg 混流失败").trim().slice(-300);
    throw new FlowStoreError("AUDIO_MUX_FAILED", `回贴原视频音轨失败：${detail}`);
  }

  if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size === 0) {
    throw new FlowStoreError("AUDIO_MUX_FAILED", "ffmpeg 未生成有效的带音轨视频。");
  }
  if (inPlace) {
    fs.renameSync(tmpOut, resolvedOut);
  }

  return { outputPath: resolvedOut, audioMuxed: true, audioCodec: usedCodec };
}
