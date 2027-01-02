import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFile as nodeExecFile } from "node:child_process";
import { chromium } from "playwright-core";
import {
  FlowBrowserError,
  compareChromiumRevisionDirs,
  findChromeExecutable,
  normalizeExecutablePathInput,
  resolveExecutableFilePath,
} from "./browser.mjs";
import { FlowStoreError, guessMimeType } from "./store.mjs";
import { resolveFfmpegBinary } from "./video-concat.mjs";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function checkAborted(signal) {
  if (signal?.aborted) {
    throw new FlowStoreError("CANCELLED", "截帧任务已取消");
  }
}

function execFileAsync(cmd, args, { signal, timeout = 30000, execFileFn = nodeExecFile } = {}) {
  return new Promise((resolve, reject) => {
    checkAborted(signal);
    let onAbort = null;
    let settled = false;

    const child = execFileFn(
      cmd,
      args,
      { timeout, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" },
      (err, stdout, stderr) => {
        if (settled) return;
        settled = true;
        if (signal && onAbort) {
          signal.removeEventListener("abort", onAbort);
        }
        if (signal?.aborted) {
          reject(new FlowStoreError("CANCELLED", "截帧任务已取消"));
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

function clampPercent(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 50;
  return Math.max(0, Math.min(100, n));
}

function computeTargetTimestamp(duration, mode, percent, lastOffset = 0.1) {
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new FlowStoreError("FRAME_EXTRACT_FAILED", "无法获取有效的视频时长");
  }
  if (mode === "first") {
    return 0;
  }
  if (mode === "last") {
    return Math.max(0, duration - lastOffset);
  }
  const pct = clampPercent(percent);
  const raw = (duration * pct) / 100;
  if (pct >= 99.5) {
    return Math.max(0, Math.min(raw, duration - Math.min(lastOffset, duration * 0.1)));
  }
  return Math.max(0, Math.min(duration, raw));
}

function parseDurationFromFfmpegStderr(stderr = "") {
  const m = String(stderr).match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/i);
  if (!m) return null;
  const hrs = Number(m[1]);
  const mins = Number(m[2]);
  const secs = Number(m[3]);
  const total = hrs * 3600 + mins * 60 + secs;
  return Number.isFinite(total) && total > 0 ? total : null;
}

async function tryExtractWithFfmpeg({
  videoPath,
  mode,
  percent,
  outputPath,
  signal,
  execFileFn = nodeExecFile,
  ffmpegBin = "ffmpeg",
  ffprobeBin = "ffprobe",
}) {
  try {
    await execFileAsync(ffmpegBin, ["-version"], { signal, timeout: 5000, execFileFn });
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { available: false };
    }
    if (signal?.aborted) {
      throw new FlowStoreError("CANCELLED", "截帧任务已取消");
    }
    return { available: false };
  }

  let duration = null;
  try {
    const probe = await execFileAsync(
      ffprobeBin,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        videoPath,
      ],
      { signal, timeout: 15000, execFileFn }
    );
    const parsed = Number(String(probe.stdout || "").trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      duration = parsed;
    }
  } catch (err) {
    if (signal?.aborted) {
      throw new FlowStoreError("CANCELLED", "截帧任务已取消");
    }
    // Fallback to parsing `ffmpeg -i` stderr when ffprobe is missing
    try {
      await execFileAsync(ffmpegBin, ["-i", videoPath], { signal, timeout: 15000, execFileFn });
    } catch (ffErr) {
      if (signal?.aborted) {
        throw new FlowStoreError("CANCELLED", "截帧任务已取消");
      }
      duration = parseDurationFromFfmpegStderr(ffErr?.stderr || "");
    }
  }

  if (mode !== "first" && (!Number.isFinite(duration) || duration <= 0)) {
    throw new FlowStoreError("FRAME_EXTRACT_FAILED", "ffmpeg 无法读取视频时长");
  }

  const ts =
    mode === "first" ? 0 : computeTargetTimestamp(duration, mode, percent, 0.1);

  try {
    await execFileAsync(
      ffmpegBin,
      ["-y", "-ss", ts.toFixed(3), "-i", videoPath, "-vframes", "1", "-f", "image2", outputPath],
      { signal, timeout: 45000, execFileFn }
    );
  } catch (err) {
    if (err instanceof FlowStoreError) throw err;
    if (signal?.aborted) {
      throw new FlowStoreError("CANCELLED", "截帧任务已取消");
    }
    const detail = String(err?.stderr || err?.message || "ffmpeg 截帧失败")
      .trim()
      .slice(0, 300);
    throw new FlowStoreError("FRAME_EXTRACT_FAILED", `ffmpeg 截帧失败: ${detail}`);
  }

  if (!fs.existsSync(outputPath)) {
    throw new FlowStoreError("FRAME_EXTRACT_FAILED", "ffmpeg 未生成输出截帧文件");
  }
  const stat = fs.statSync(outputPath);
  if (!stat.isFile() || stat.size === 0) {
    throw new FlowStoreError("FRAME_EXTRACT_FAILED", "ffmpeg 生成的截帧文件为空");
  }

  return {
    available: true,
    outputPath,
    mode,
    percent: clampPercent(percent),
    timestamp: ts,
    duration,
    method: "ffmpeg",
  };
}

export function findLocalChromiumExecutable(options = {}) {
  const { customPath = "", findChromeFn = findChromeExecutable } = options || {};

  // 0. Explicit customPath (never silently ignore an invalid explicit path)
  const cleanedCustom = normalizeExecutablePathInput(customPath);
  if (cleanedCustom) {
    const resolvedCustom = resolveExecutableFilePath(cleanedCustom);
    if (resolvedCustom) return resolvedCustom;
    throw new FlowStoreError(
      "BROWSER_NOT_FOUND",
      `配置的浏览器可执行文件不存在或无效: ${cleanedCustom}。请在「设置 → 通用 → 浏览器路径」重新填写或清空以自动检测。`
    );
  }

  // 1. Environment variables
  const envCandidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    process.env.GOOGLE_FLOW_CHROME_PATH,
  ];
  for (const p of envCandidates) {
    const resolved = resolveExecutableFilePath(p);
    if (resolved) return resolved;
  }

  // 2. Playwright cached Chromium (including chromium_headless_shell-* & PLAYWRIGHT_BROWSERS_PATH)
  const pwCacheCandidates = [];
  const rawPwEnv = String(process.env.PLAYWRIGHT_BROWSERS_PATH || "");
  const wholePwNormalized = normalizeExecutablePathInput(rawPwEnv);
  if (wholePwNormalized && wholePwNormalized !== "0") {
    const delim = process.platform === "win32" ? ";" : ":";
    for (const entry of rawPwEnv.split(delim)) {
      const cleaned = normalizeExecutablePathInput(entry);
      if (cleaned && cleaned !== "0") pwCacheCandidates.push(cleaned);
    }
  }
  const defaultPwCaches =
    process.platform === "win32"
      ? [
          process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "ms-playwright") : "",
          path.join(os.homedir(), ".cache", "ms-playwright"),
        ].filter(Boolean)
      : process.platform === "darwin"
        ? [
            path.join(os.homedir(), "Library", "Caches", "ms-playwright"),
            path.join(os.homedir(), ".cache", "ms-playwright"),
          ]
        : [path.join(os.homedir(), ".cache", "ms-playwright")];
  for (const p of defaultPwCaches) {
    if (p && !pwCacheCandidates.includes(p)) pwCacheCandidates.push(p);
  }

  for (const pwCache of pwCacheCandidates) {
    let dirs = [];
    try {
      dirs = fs
        .readdirSync(pwCache)
        .filter((d) => d.startsWith("chromium-") || d.startsWith("chromium_headless_shell-"))
        .sort(compareChromiumRevisionDirs);
    } catch {
      continue;
    }
    for (const d of dirs) {
      const subpaths =
        process.platform === "win32"
          ? [
              path.join(pwCache, d, "chrome-win", "chrome.exe"),
              path.join(pwCache, d, "chrome-win64", "chrome.exe"),
              path.join(pwCache, d, "chrome-headless-shell-win64", "chrome-headless-shell.exe"),
            ]
          : process.platform === "darwin"
            ? [
                path.join(pwCache, d, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
                path.join(pwCache, d, "chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"),
                path.join(pwCache, d, "chrome-mac-x64", "Chromium.app", "Contents", "MacOS", "Chromium"),
              ]
            : [
                path.join(pwCache, d, "chrome-linux64", "chrome"),
                path.join(pwCache, d, "chrome-linux", "chrome"),
                path.join(pwCache, d, "chrome-headless-shell-linux64", "chrome-headless-shell"),
              ];
      for (const p of subpaths) {
        const resolved = resolveExecutableFilePath(p);
        if (resolved) return resolved;
      }
    }
  }

  // 3. System Chrome / Edge / Brave / Chromium fallback (shared discovery logic)
  try {
    return findChromeFn({ customPath: "" });
  } catch (err) {
    if (err instanceof FlowBrowserError || err?.code === "BROWSER_NOT_FOUND") {
      throw new FlowStoreError(
        "BROWSER_NOT_FOUND",
        "未找到可用的 Chrome/Chromium 可执行文件，无法执行视频截帧。"
      );
    }
    throw err;
  }
}

function startEphemeralVideoServer(videoPath) {
  const stat = fs.statSync(videoPath);
  const totalSize = stat.size;
  const mimeType = guessMimeType(videoPath);
  const videoExt = path.extname(videoPath) || ".mp4";
  const videoRoute = `/video${videoExt}`;

  const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Frame Extractor</title></head>
<body>
<video id="v" crossorigin="anonymous" muted playsinline preload="auto"></video>
<canvas id="c"></canvas>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const reqUrl = String(req.url || "/").split("?")[0];
    if (reqUrl === "/extract.html" || reqUrl === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(html);
      return;
    }

    if (reqUrl === videoRoute || reqUrl === "/video") {
      const rangeHeader = req.headers.range;
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Type", mimeType);
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "no-store");

      if (req.method === "HEAD") {
        res.writeHead(200, { "Content-Length": totalSize });
        res.end();
        return;
      }

      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
        if (!match) {
          res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
          res.end();
          return;
        }
        let start = match[1] ? Number(match[1]) : 0;
        let end = match[2] ? Number(match[2]) : totalSize - 1;
        if (!match[1] && match[2]) {
          // suffix-byte-range: bytes=-500
          const suffixLen = Number(match[2]);
          start = Math.max(0, totalSize - suffixLen);
          end = totalSize - 1;
        }
        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < 0 ||
          start >= totalSize ||
          end < start
        ) {
          res.writeHead(416, { "Content-Range": `bytes */${totalSize}` });
          res.end();
          return;
        }
        end = Math.min(end, totalSize - 1);
        const chunkSize = end - start + 1;
        res.writeHead(206, {
          "Content-Range": `bytes ${start}-${end}/${totalSize}`,
          "Content-Length": chunkSize,
        });
        fs.createReadStream(videoPath, { start, end }).pipe(res);
        return;
      }

      res.writeHead(200, { "Content-Length": totalSize });
      fs.createReadStream(videoPath).pipe(res);
      return;
    }

    res.writeHead(404);
    res.end("Not Found");
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        server,
        port,
        extractUrl: `http://127.0.0.1:${port}/extract.html`,
        videoUrl: `http://127.0.0.1:${port}${videoRoute}`,
        close: () =>
          new Promise((resClose) => {
            try {
              server.close(() => resClose());
            } catch {
              resClose();
            }
          }),
      });
    });
  });
}

async function runPageFrameExtraction(page, { extractUrl, videoUrl, mode, percent, signal }) {
  checkAborted(signal);
  await page.goto(extractUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
  checkAborted(signal);

  const result = await page.evaluate(
    async ({ srcUrl, extractMode, extractPercent }) => {
      const video = document.getElementById("v");
      const canvas = document.getElementById("c");
      if (!(video instanceof HTMLVideoElement) || !(canvas instanceof HTMLCanvasElement)) {
        throw new Error("Missing video or canvas element");
      }

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error("Timed out loading video metadata"));
        }, 25000);

        const cleanup = () => {
          clearTimeout(timer);
          video.removeEventListener("loadedmetadata", onMeta);
          video.removeEventListener("error", onErr);
        };
        const onMeta = () => {
          cleanup();
          resolve();
        };
        const onErr = () => {
          cleanup();
          const code = video.error?.code;
          const msg = video.error?.message || "";
          reject(new Error(`Video load failed (code=${code || "unknown"} ${msg})`.trim()));
        };

        video.addEventListener("loadedmetadata", onMeta);
        video.addEventListener("error", onErr);
        video.src = srcUrl;
        video.load();
      });

      const duration = video.duration;
      if (!Number.isFinite(duration) || duration <= 0) {
        throw new Error(`Invalid video duration: ${duration}`);
      }

      let targetTime = 0;
      if (extractMode === "first") {
        targetTime = 0;
      } else if (extractMode === "last") {
        targetTime = Math.max(0, duration - 0.05);
      } else {
        const pct = Math.max(0, Math.min(100, Number(extractPercent) || 0));
        const raw = (duration * pct) / 100;
        targetTime = pct >= 99.5 ? Math.max(0, Math.min(raw, duration - Math.min(0.05, duration * 0.1))) : Math.max(0, Math.min(duration, raw));
      }

      if (Math.abs(video.currentTime - targetTime) > 0.001) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            cleanup();
            reject(new Error(`Timed out seeking to ${targetTime}s`));
          }, 20000);
          const cleanup = () => {
            clearTimeout(timer);
            video.removeEventListener("seeked", onSeeked);
            video.removeEventListener("error", onErr);
          };
          const onSeeked = () => {
            cleanup();
            resolve();
          };
          const onErr = () => {
            cleanup();
            reject(new Error("Video seek error"));
          };
          video.addEventListener("seeked", onSeeked);
          video.addEventListener("error", onErr);
          video.currentTime = targetTime;
        });
      }

      if (video.readyState < 2) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            cleanup();
            reject(new Error("Timed out waiting for decoded video frame"));
          }, 15000);
          const cleanup = () => {
            clearTimeout(timer);
            video.removeEventListener("canplay", onReady);
            video.removeEventListener("loadeddata", onReady);
          };
          const onReady = () => {
            if (video.readyState >= 2) {
              cleanup();
              resolve();
            }
          };
          video.addEventListener("canplay", onReady);
          video.addEventListener("loadeddata", onReady);
        });
      }

      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      );

      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!width || !height) {
        throw new Error(`Invalid video dimensions: ${width}x${height}`);
      }

      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("Unable to get 2D canvas context");
      }
      ctx.drawImage(video, 0, 0, width, height);
      const dataUrl = canvas.toDataURL("image/png");
      return { dataUrl, duration, targetTime, width, height };
    },
    { srcUrl: videoUrl, extractMode: mode, extractPercent: clampPercent(percent) }
  );

  checkAborted(signal);
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/i.exec(result?.dataUrl || "");
  if (!match) {
    throw new FlowStoreError("FRAME_EXTRACT_FAILED", "Chromium 截帧未返回有效的 PNG 数据");
  }
  const pngBuf = Buffer.from(match[1], "base64");
  if (pngBuf.length < PNG_SIGNATURE.length || !pngBuf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new FlowStoreError("FRAME_EXTRACT_FAILED", "Chromium 截帧生成的 PNG 文件签名无效");
  }
  return {
    pngBuf,
    duration: result.duration,
    timestamp: result.targetTime,
    width: result.width,
    height: result.height,
  };
}

async function extractWithChromiumFallback({
  videoPath,
  mode,
  percent,
  outputPath,
  browserMgr,
  chromeExecutablePath = "",
  signal,
}) {
  checkAborted(signal);
  const srv = await startEphemeralVideoServer(videoPath);
  try {
    let extracted;
    if (browserMgr) {
      extracted = await browserMgr.runExclusive(async () => {
        checkAborted(signal);
        const { context } = await browserMgr.ensureStarted();
        const page = await context.newPage();
        try {
          return await runPageFrameExtraction(page, {
            extractUrl: srv.extractUrl,
            videoUrl: srv.videoUrl,
            mode,
            percent,
            signal,
          });
        } finally {
          await page.close().catch(() => {});
        }
      });
    } else {
      const executablePath = findLocalChromiumExecutable({ customPath: chromeExecutablePath });
      const browser = await chromium.launch({
        executablePath,
        headless: true,
        args: ["--no-sandbox", "--disable-dev-shm-usage", "--proxy-bypass-list=127.0.0.1"],
      });
      try {
        const context = await browser.newContext({ viewport: { width: 640, height: 480 } });
        const page = await context.newPage();
        try {
          extracted = await runPageFrameExtraction(page, {
            extractUrl: srv.extractUrl,
            videoUrl: srv.videoUrl,
            mode,
            percent,
            signal,
          });
        } finally {
          await page.close().catch(() => {});
          await context.close().catch(() => {});
        }
      } finally {
        await browser.close().catch(() => {});
      }
    }

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, extracted.pngBuf);

    const stat = fs.statSync(outputPath);
    if (!stat.isFile() || stat.size === 0) {
      throw new FlowStoreError("FRAME_EXTRACT_FAILED", "写入截帧 PNG 文件失败");
    }

    return {
      outputPath,
      mode,
      percent: clampPercent(percent),
      timestamp: extracted.timestamp,
      duration: extracted.duration,
      width: extracted.width,
      height: extracted.height,
      method: "chromium",
    };
  } catch (err) {
    if (err instanceof FlowStoreError) throw err;
    if (err?.code === "LOGIN_WINDOW_OPEN") {
      throw new FlowStoreError("LOGIN_WINDOW_OPEN", err.message);
    }
    throw new FlowStoreError(
      err?.code || "FRAME_EXTRACT_FAILED",
      err?.message || "Chromium 视频截帧失败"
    );
  } finally {
    await srv.close();
  }
}

export async function extractVideoFrame({
  videoPath,
  mode = "last",
  percent = 50,
  outputPath,
  browserMgr = null,
  chromeExecutablePath = "",
  signal,
  forceFallback = false,
  execFileFn = nodeExecFile,
  ffmpegBin,
  ffprobeBin = "ffprobe",
} = {}) {
  checkAborted(signal);
  const resolvedFfmpegBin =
    typeof ffmpegBin === "string" && ffmpegBin.trim()
      ? ffmpegBin.trim()
      : execFileFn === nodeExecFile
        ? resolveFfmpegBinary()
        : "ffmpeg";

  if (typeof videoPath !== "string" || !videoPath.trim() || videoPath.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "视频路径无效");
  }
  if (typeof outputPath !== "string" || !outputPath.trim() || outputPath.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "截帧输出路径无效");
  }

  const resolvedVideo = path.resolve(videoPath.trim());
  const resolvedOut = path.resolve(outputPath.trim());

  if (!fs.existsSync(resolvedVideo)) {
    throw new FlowStoreError("INVALID_ARGUMENT", `视频文件不存在: ${resolvedVideo}`);
  }
  const vStat = fs.statSync(resolvedVideo);
  if (!vStat.isFile() || vStat.size === 0) {
    throw new FlowStoreError("INVALID_ARGUMENT", `目标不是有效的非空视频文件: ${resolvedVideo}`);
  }

  const normalizedMode = ["first", "last", "percent"].includes(mode) ? mode : "last";
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });

  if (!forceFallback) {
    const ffRes = await tryExtractWithFfmpeg({
      videoPath: resolvedVideo,
      mode: normalizedMode,
      percent,
      outputPath: resolvedOut,
      signal,
      execFileFn,
      ffmpegBin: resolvedFfmpegBin,
      ffprobeBin,
    });
    if (ffRes.available) {
      return ffRes;
    }
  }

  return extractWithChromiumFallback({
    videoPath: resolvedVideo,
    mode: normalizedMode,
    percent,
    outputPath: resolvedOut,
    browserMgr,
    chromeExecutablePath,
    signal,
  });
}

async function probeVideoDurationWithFfmpeg(videoPath, ffmpegBin, { signal, execFileFn = nodeExecFile } = {}) {
  try {
    await execFileAsync(ffmpegBin, ["-hide_banner", "-i", videoPath], {
      signal,
      timeout: 15000,
      execFileFn,
    });
  } catch (err) {
    if (err instanceof FlowStoreError) throw err;
    if (err?.code === "ENOENT") {
      throw new FlowStoreError("FFMPEG_NOT_FOUND", "未检测到可用的 ffmpeg，无法批量抽取关键帧");
    }
    const parsed = parseDurationFromFfmpegStderr(err?.stderr || err?.message || "");
    if (parsed !== null) {
      return parsed;
    }
  }
  throw new FlowStoreError("FRAME_EXTRACT_FAILED", "无法解析视频时长，请确认文件为有效视频");
}

function buildKeyframeTimestamps({ duration, timestamps, count = 4 }) {
  const maxTs = Math.max(0, Number((duration - 0.1).toFixed(3)));
  if (Array.isArray(timestamps) && timestamps.length > 0) {
    const cleaned = timestamps
      .map((t) => Number(t))
      .filter((t) => Number.isFinite(t) && t >= 0)
      .map((t) => Number(Math.min(t, maxTs).toFixed(3)));
    if (cleaned.length === 0) {
      throw new FlowStoreError("INVALID_ARGUMENT", "timestamps 至少需要一个有效的非负秒数");
    }
    const dedup = [...new Set(cleaned)].sort((a, b) => a - b);
    return dedup.slice(0, 12);
  }

  const n = Math.max(2, Math.min(12, Math.round(Number(count) || 4)));
  if (maxTs <= 0.05) {
    return [0];
  }
  const result = [];
  for (let i = 0; i < n; i += 1) {
    const ratio = i / (n - 1);
    const ts = Number((maxTs * ratio).toFixed(3));
    if (result.length === 0 || ts > result[result.length - 1] + 0.01) {
      result.push(ts);
    }
  }
  return result;
}

/**
 * Batch-extract multiple keyframe PNGs from a local video at explicit timestamps
 * or evenly spaced intervals using bundled ffmpeg-static / system ffmpeg.
 */
export async function extractVideoKeyframes({
  videoPath,
  timestamps,
  count = 4,
  outputDir,
  prefix = "kf",
  signal,
  execFileFn = nodeExecFile,
  ffmpegBin,
} = {}) {
  checkAborted(signal);
  if (typeof videoPath !== "string" || !videoPath.trim() || videoPath.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "视频路径无效");
  }
  if (typeof outputDir !== "string" || !outputDir.trim() || outputDir.includes("\0")) {
    throw new FlowStoreError("INVALID_ARGUMENT", "关键帧输出目录无效");
  }

  const resolvedVideo = path.resolve(videoPath.trim());
  const resolvedOutDir = path.resolve(outputDir.trim());
  if (!fs.existsSync(resolvedVideo)) {
    throw new FlowStoreError("INVALID_ARGUMENT", `视频文件不存在: ${resolvedVideo}`);
  }
  const vStat = fs.statSync(resolvedVideo);
  if (!vStat.isFile() || vStat.size === 0) {
    throw new FlowStoreError("INVALID_ARGUMENT", `目标不是有效的非空视频文件: ${resolvedVideo}`);
  }
  const mime = guessMimeType(resolvedVideo);
  if (!mime.startsWith("video/")) {
    throw new FlowStoreError("INVALID_ARGUMENT", `不支持的视频格式: ${path.extname(resolvedVideo) || "(none)"}`);
  }

  const resolvedFfmpegBin =
    typeof ffmpegBin === "string" && ffmpegBin.trim()
      ? ffmpegBin.trim()
      : execFileFn === nodeExecFile
        ? resolveFfmpegBinary()
        : "ffmpeg";
  if (!resolvedFfmpegBin) {
    throw new FlowStoreError("FFMPEG_NOT_FOUND", "未检测到可用的 ffmpeg，无法批量抽取关键帧");
  }

  const duration = await probeVideoDurationWithFfmpeg(resolvedVideo, resolvedFfmpegBin, {
    signal,
    execFileFn,
  });
  const targetTimestamps = buildKeyframeTimestamps({ duration, timestamps, count });

  fs.mkdirSync(resolvedOutDir, { recursive: true });
  const safePrefix = String(prefix || "kf").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40) || "kf";
  const stamp = Date.now().toString(36);
  const frames = [];

  for (let i = 0; i < targetTimestamps.length; i += 1) {
    checkAborted(signal);
    const ts = targetTimestamps[i];
    const tsTag = String(ts).replace(".", "p");
    const filename = `${safePrefix}_${stamp}_${String(i + 1).padStart(2, "0")}_${tsTag}s.png`;
    const outPath = path.join(resolvedOutDir, filename);
    try {
      await execFileAsync(
        resolvedFfmpegBin,
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-ss",
          String(ts),
          "-i",
          resolvedVideo,
          "-frames:v",
          "1",
          "-f",
          "image2",
          outPath,
        ],
        { signal, timeout: 25000, execFileFn }
      );
    } catch (err) {
      if (err instanceof FlowStoreError) throw err;
      throw new FlowStoreError(
        "FRAME_EXTRACT_FAILED",
        `抽取第 ${i + 1} 帧 (${ts}s) 失败: ${err?.stderr || err?.message || err}`
      );
    }

    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
      throw new FlowStoreError("FRAME_EXTRACT_FAILED", `第 ${i + 1} 帧 (${ts}s) 输出文件为空`);
    }
    const stat = fs.statSync(outPath);
    frames.push({
      index: i,
      timestampSec: ts,
      path: outPath,
      filename,
      size: stat.size,
    });
  }

  return {
    videoPath: resolvedVideo,
    duration: Number(duration.toFixed(3)),
    count: frames.length,
    frames,
  };
}
