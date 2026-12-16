import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFile as nodeExecFile } from "node:child_process";
import { guessMimeType } from "./store.mjs";
import { resolveFfmpegBinary } from "./video-concat.mjs";

const POSTER_MAX_BYTES = 256 * 1024;
const POSTER_TIMEOUT_MS = 8000;

function timingSafeTokenEqual(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || typeof rangeHeader !== "string") return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return { invalid: true };
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return { invalid: true };

  let start;
  let end;
  if (!startStr) {
    const suffixLength = Number(endStr);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr ? Number(endStr) : totalSize - 1;
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return { invalid: true };
  }

  return {
    invalid: false,
    start,
    end: Math.min(end, totalSize - 1),
  };
}

function execFileAsync(cmd, args, timeout = POSTER_TIMEOUT_MS, execFileFn = nodeExecFile) {
  return new Promise((resolve, reject) => {
    execFileFn(
      cmd,
      args,
      { timeout, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

/**
 * Extract or return a cached lightweight JPEG poster thumbnail (~15-45 KB) for a video file.
 * Returns null silently on any failure so preview rendering never blocks or crashes.
 */
export async function getOrCreateVideoPosterDataUrl({
  realTarget,
  stat,
  thumbnailsDir,
  ffmpegBin,
  execFileFn = nodeExecFile,
} = {}) {
  if (!realTarget || !stat || !thumbnailsDir) return null;
  try {
    fs.mkdirSync(thumbnailsDir, { recursive: true });
    const cacheKey = crypto
      .createHash("sha256")
      .update(`${realTarget}|${stat.size}|${Math.floor(stat.mtimeMs || 0)}`)
      .digest("hex")
      .slice(0, 24);
    const thumbPath = path.join(thumbnailsDir, `${cacheKey}.jpg`);

    if (!fs.existsSync(thumbPath)) {
      const bin = ffmpegBin || resolveFfmpegBinary();
      if (!bin) return null;
      const tmpPath = `${thumbPath}.${process.pid}.${Date.now()}.tmp.jpg`;
      try {
        await execFileAsync(
          bin,
          [
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            "0",
            "-i",
            realTarget,
            "-frames:v",
            "1",
            "-vf",
            "scale='min(480,iw)':-2",
            "-q:v",
            "6",
            "-f",
            "image2",
            tmpPath,
          ],
          POSTER_TIMEOUT_MS,
          execFileFn
        );
        if (fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0) {
          try {
            fs.renameSync(tmpPath, thumbPath);
          } catch {
            // Concurrent worker may have already written thumbPath
            if (!fs.existsSync(thumbPath)) {
              fs.copyFileSync(tmpPath, thumbPath);
            }
          }
        }
      } finally {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      }
    }

    if (!fs.existsSync(thumbPath)) return null;
    const thumbStat = fs.statSync(thumbPath);
    if (!thumbStat.isFile() || thumbStat.size <= 0 || thumbStat.size > POSTER_MAX_BYTES) {
      return null;
    }
    const buf = fs.readFileSync(thumbPath);
    return `data:image/jpeg;base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * Localhost-only read-only HTTP Range media streaming server.
 * Bound to 127.0.0.1 with an ephemeral port and per-session random 256-bit token.
 */
export class LocalMediaServer {
  constructor({ store, allowPathCheck } = {}) {
    this.store = store;
    this.allowPathCheck = typeof allowPathCheck === "function" ? allowPathCheck : undefined;
    this.token = crypto.randomBytes(32).toString("hex");
    this.server = null;
    this.port = 0;
    this.origin = "";
  }

  async start() {
    if (this.server) return this.origin;
    const server = http.createServer((req, res) => {
      this._handleRequest(req, res);
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });

    const addr = server.address();
    if (!addr || typeof addr === "string") {
      await new Promise((resolve) => server.close(resolve));
      throw new Error("Failed to bind local media server address");
    }

    this.server = server;
    this.port = addr.port;
    this.origin = `http://127.0.0.1:${addr.port}`;
    return this.origin;
  }

  buildMediaUrl(filePath) {
    if (!this.origin || !filePath) return null;
    const params = new URLSearchParams({
      token: this.token,
      path: String(filePath),
    });
    return `${this.origin}/media?${params.toString()}`;
  }

  async close() {
    const server = this.server;
    this.server = null;
    this.port = 0;
    this.origin = "";
    if (!server) return;
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  _handleRequest(req, res) {
    const method = (req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", Allow: "GET, HEAD" });
      res.end("Method Not Allowed");
      return;
    }

    let urlObj;
    try {
      urlObj = new URL(req.url || "/", this.origin || "http://127.0.0.1");
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }

    if (urlObj.pathname !== "/media") {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const token = urlObj.searchParams.get("token") || "";
    if (!timingSafeTokenEqual(this.token, token)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    const rawPath = urlObj.searchParams.get("path") || "";
    if (!rawPath) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Missing path");
      return;
    }

    let verified;
    try {
      verified = this.store.assertRecordedMediaPath(rawPath, {
        allowPathCheck: this.allowPathCheck,
      });
    } catch (err) {
      const code = err?.code;
      const status = code === "NOT_FOUND" ? 404 : code === "INVALID_ARGUMENT" ? 400 : 403;
      res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(status === 404 ? "Not Found" : "Forbidden");
      return;
    }

    const { realTarget, stat } = verified;
    const mimeType = guessMimeType(realTarget);
    const totalSize = stat.size;
    const baseHeaders = {
      "Content-Type": mimeType,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "cross-origin",
    };

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const range = parseByteRange(rangeHeader, totalSize);
      if (!range || range.invalid) {
        res.writeHead(416, {
          ...baseHeaders,
          "Content-Range": `bytes */${totalSize}`,
        });
        res.end();
        return;
      }

      const chunkLength = range.end - range.start + 1;
      res.writeHead(206, {
        ...baseHeaders,
        "Content-Range": `bytes ${range.start}-${range.end}/${totalSize}`,
        "Content-Length": String(chunkLength),
      });
      if (method === "HEAD") {
        res.end();
        return;
      }
      const stream = fs.createReadStream(realTarget, {
        start: range.start,
        end: range.end,
      });
      stream.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        }
        res.destroy();
      });
      stream.pipe(res);
      return;
    }

    res.writeHead(200, {
      ...baseHeaders,
      "Content-Length": String(totalSize),
    });
    if (method === "HEAD") {
      res.end();
      return;
    }
    const stream = fs.createReadStream(realTarget);
    stream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.destroy();
    });
    stream.pipe(res);
  }
}
