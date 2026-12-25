import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { resolveProxyServer, sanitizeErrorMessage } from "./browser.mjs";
import { FlowStoreError } from "./store.mjs";

export const ALLOWED_LOCAL_HTTP_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export const GPU_CU_RATES = Object.freeze({
  T4: 2,
  L4: 5,
  V100: 8,
  G4: 10,
  A100: 12,
  H100: 20,
  DEFAULT: 5,
});

export const CLOUDFLARE_MAX_UPLOAD_BYTES = 95 * 1024 * 1024;

const DEFAULT_REQUEST_TIMEOUT_MS = 15000;
const HEALTH_TIMEOUT_MS = 10000;
const CANCEL_TIMEOUT_MS = 8000;
const SHUTDOWN_TIMEOUT_MS = 10000;
const SUBMIT_TIMEOUT_MS = 300000;
const ARTIFACT_IDLE_TIMEOUT_MS = 60000;
const ARTIFACT_TOTAL_TIMEOUT_MS = 1800000;
const ARTIFACT_MAX_RESUME_ATTEMPTS = 3;

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex").toLowerCase()));
  });
}

export function isLoopbackHost(hostname = "") {
  const clean = String(hostname || "").trim().toLowerCase();
  return ALLOWED_LOCAL_HTTP_HOSTS.has(clean);
}

export function validateRemoteWorkerUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return "";

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new FlowStoreError(
      "INVALID_REMOTE_WORKER_URL",
      `无效的 Remote GPU Worker URL：${trimmed}`
    );
  }

  if (parsed.username || parsed.password) {
    throw new FlowStoreError(
      "INVALID_REMOTE_WORKER_URL",
      "Remote GPU Worker URL 不允许包含内嵌用户名或密码。"
    );
  }

  if (parsed.search || parsed.hash) {
    throw new FlowStoreError(
      "INVALID_REMOTE_WORKER_URL",
      "Remote GPU Worker URL 不允许包含查询参数或哈希片段。"
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new FlowStoreError(
      "INVALID_REMOTE_WORKER_URL",
      `不支持的 Remote GPU Worker 协议：${parsed.protocol}，仅允许 https:// 或本机 http://。`
    );
  }

  if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
    throw new FlowStoreError(
      "INVALID_REMOTE_WORKER_URL",
      `非本机地址不允许使用明文 http://（${parsed.hostname}），请使用 https:// 或本机回环地址。`
    );
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}

export function resolveRemoteWorkerProxy(settingsProxy = "", targetUrl = "", env = process.env) {
  const trimmedTarget = String(targetUrl || "").trim();
  if (trimmedTarget) {
    try {
      const parsed = new URL(trimmedTarget);
      if (isLoopbackHost(parsed.hostname)) {
        return "";
      }
    } catch {
      // fall through to standard proxy resolution
    }
  }
  return resolveProxyServer(settingsProxy, env);
}

export function timingSafeTokenEqual(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

const GPU_TOKEN_ALIASES = Object.freeze({
  g4: ["g4", "rtx pro 6000"],
  "rtx pro 6000": ["rtx pro 6000", "g4"],
  "rtx pro 6000 blackwell": ["rtx pro 6000", "g4"],
});

export function getGpuCuRatePerHour(gpuName = "") {
  const name = String(gpuName || "");
  if (/\bH100\b/i.test(name)) return GPU_CU_RATES.H100;
  if (/\bA100\b/i.test(name)) return GPU_CU_RATES.A100;
  if (/\b(?:G4|RTX\s+PRO\s+6000)\b/i.test(name)) return GPU_CU_RATES.G4;
  if (/\bV100\b/i.test(name)) return GPU_CU_RATES.V100;
  if (/\bL4\b/i.test(name)) return GPU_CU_RATES.L4;
  if (/\bT4\b/i.test(name)) return GPU_CU_RATES.T4;
  return GPU_CU_RATES.DEFAULT;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchGpuToken(actual, actualLower, token) {
  const tokLower = String(token || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!tokLower) return false;
  if (actualLower === tokLower) return true;
  const pattern = escapeRegExp(tokLower).replace(/\\ /g, "\\s+");
  const re = new RegExp(`(?:^|[^a-z0-9])${pattern}(?:$|[^a-z0-9])`, "i");
  return re.test(actual);
}

export function isGpuAllowed(gpuName = "", allowedGpus = ["T4", "L4"]) {
  if (Array.isArray(allowedGpus) && allowedGpus.length === 0) {
    return true;
  }
  const tokens = Array.isArray(allowedGpus)
    ? allowedGpus.map((t) => String(t || "").trim()).filter(Boolean)
    : [];
  if (tokens.length === 0) {
    return true;
  }
  const actual = String(gpuName || "").trim();
  if (!actual) return false;
  const actualLower = actual.toLowerCase().replace(/\s+/g, " ");

  return tokens.some((tok) => {
    const normalized = tok.toLowerCase().replace(/\s+/g, " ");
    const candidates = GPU_TOKEN_ALIASES[normalized] || [normalized];
    return candidates.some((cand) => matchGpuToken(actual, actualLower, cand));
  });
}

export function redactWorkerSecrets(msg, token = "") {
  let text = String(msg || "");
  const cleanToken = typeof token === "string" ? token.trim() : "";
  if (cleanToken.length >= 4) {
    text = text.split(cleanToken).join("[REDACTED]");
    try {
      const encoded = encodeURIComponent(cleanToken);
      if (encoded && encoded !== cleanToken) {
        text = text.split(encoded).join("[REDACTED]");
      }
    } catch {
      // ignore encodeURIComponent failure
    }
  }
  text = sanitizeErrorMessage(text);
  if (cleanToken.length >= 4) {
    text = text.split(cleanToken).join("[REDACTED]");
  }
  return text;
}

function guessUploadContentType(filePath) {
  const ext = path.extname(filePath || "").toLowerCase();
  switch (ext) {
    case ".mp4":
    case ".m4v":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mov":
      return "video/quicktime";
    case ".mkv":
      return "video/x-matroska";
    case ".avi":
      return "video/x-msvideo";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    case ".m4a":
      return "audio/mp4";
    case ".aac":
      return "audio/aac";
    case ".ogg":
      return "audio/ogg";
    case ".flac":
      return "audio/flac";
    default:
      return "application/octet-stream";
  }
}

function sanitizeMultipartFilename(filePath) {
  const base = path.basename(String(filePath || "file"));
  return base.replace(/["\r\n\\]/g, "_") || "file";
}

function parseProxyUrl(proxyStr) {
  if (!proxyStr) return null;
  let candidate = String(proxyStr).trim();
  if (!candidate) return null;
  if (!/^[a-z0-9+.-]+:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new FlowStoreError("REMOTE_WORKER_ERROR", `无效的代理服务器地址：${proxyStr}`);
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== "http:" && proto !== "https:" && proto !== "socks5:" && proto !== "socks5h:") {
    throw new FlowStoreError("REMOTE_WORKER_ERROR", `不支持的代理协议：${parsed.protocol}`);
  }
  const defaultPort = proto === "https:" ? 443 : proto.startsWith("socks5") ? 1080 : 8080;
  return {
    protocol: proto,
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : defaultPort,
    username: parsed.username ? decodeURIComponent(parsed.username) : "",
    password: parsed.password ? decodeURIComponent(parsed.password) : "",
  };
}

function unbracketHost(host) {
  const s = String(host || "");
  if (s.startsWith("[") && s.endsWith("]")) {
    return s.slice(1, -1);
  }
  return s;
}

function connectSocket(host, port, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new FlowStoreError("CANCELLED", "请求已取消"));
      return;
    }
    const socket = net.connect({ host: unbracketHost(host), port });
    let settled = false;

    const cleanup = () => {
      socket.off("connect", onConnect);
      socket.off("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };

    const onConnect = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(socket);
    };

    const onError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(err);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(new FlowStoreError("CANCELLED", "请求已取消"));
    };

    socket.once("connect", onConnect);
    socket.once("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function connectTlsOverSocket(socket, servername, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      socket.destroy();
      reject(new FlowStoreError("CANCELLED", "请求已取消"));
      return;
    }
    const cleanHost = unbracketHost(servername);
    const tlsSocket = tls.connect({
      socket,
      servername: net.isIP(cleanHost) ? undefined : cleanHost,
    });
    let settled = false;

    const cleanup = () => {
      tlsSocket.off("secureConnect", onSecure);
      tlsSocket.off("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };

    const onSecure = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(tlsSocket);
    };

    const onError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      tlsSocket.destroy();
      reject(err);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      tlsSocket.destroy();
      reject(new FlowStoreError("CANCELLED", "请求已取消"));
    };

    tlsSocket.once("secureConnect", onSecure);
    tlsSocket.once("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function readExactBytes(socket, n, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new FlowStoreError("CANCELLED", "请求已取消"));
      return;
    }
    const chunks = [];
    let total = 0;
    let settled = false;

    const cleanup = () => {
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };

    const onData = (chunk) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total >= n) {
        const combined = Buffer.concat(chunks, total);
        const result = combined.subarray(0, n);
        const leftover = combined.subarray(n);
        cleanup();
        if (leftover.length > 0) {
          socket.unshift(leftover);
        }
        settled = true;
        resolve(result);
      }
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Unexpected EOF while negotiating SOCKS5 tunnel"));
    };

    const onError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(new FlowStoreError("CANCELLED", "请求已取消"));
    };

    socket.on("data", onData);
    socket.once("end", onEnd);
    socket.once("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function openHttpConnectTunnel(proxy, targetHost, targetPort, isTargetHttps, signal) {
  const cleanTargetHost = unbracketHost(targetHost);
  const authority = `${cleanTargetHost.includes(":") ? `[${cleanTargetHost}]` : cleanTargetHost}:${targetPort}`;

  let socket = await connectSocket(proxy.host, proxy.port, signal);
  if (proxy.protocol === "https:") {
    socket = await connectTlsOverSocket(socket, proxy.host, signal);
  }

  try {
    await new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new FlowStoreError("CANCELLED", "请求已取消"));
        return;
      }
      let buf = Buffer.alloc(0);
      let settled = false;

      const cleanup = () => {
        socket.off("data", onData);
        socket.off("end", onEnd);
        socket.off("error", onError);
        signal?.removeEventListener("abort", onAbort);
      };

      const onData = (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const idx = buf.indexOf("\r\n\r\n");
        if (idx === -1) {
          if (buf.length > 16384) {
            settled = true;
            cleanup();
            reject(new Error("Proxy CONNECT response header too large"));
          }
          return;
        }
        const headerText = buf.subarray(0, idx).toString("latin1");
        const leftover = buf.subarray(idx + 4);
        cleanup();
        if (leftover.length > 0) {
          socket.unshift(leftover);
        }
        const statusLine = headerText.split("\r\n")[0] || "";
        const m = /^HTTP\/\d+\.\d+\s+(\d{3})/i.exec(statusLine);
        const status = m ? Number(m[1]) : 0;
        if (status >= 200 && status < 300) {
          settled = true;
          resolve();
        } else {
          settled = true;
          reject(new Error(`Proxy CONNECT failed with HTTP ${status || "UNKNOWN"} (${statusLine})`));
        }
      };

      const onEnd = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("Proxy closed connection during CONNECT"));
      };

      const onError = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        socket.destroy();
        reject(new FlowStoreError("CANCELLED", "请求已取消"));
      };

      socket.on("data", onData);
      socket.once("end", onEnd);
      socket.once("error", onError);
      signal?.addEventListener("abort", onAbort, { once: true });

      const headers = [
        `CONNECT ${authority} HTTP/1.1`,
        `Host: ${authority}`,
        "Proxy-Connection: keep-alive",
      ];
      if (proxy.username || proxy.password) {
        const auth = Buffer.from(`${proxy.username}:${proxy.password}`, "utf8").toString("base64");
        headers.push(`Proxy-Authorization: Basic ${auth}`);
      }
      socket.write(`${headers.join("\r\n")}\r\n\r\n`);
    });

    if (isTargetHttps) {
      return await connectTlsOverSocket(socket, cleanTargetHost, signal);
    }
    return socket;
  } catch (err) {
    socket.destroy();
    throw err;
  }
}

async function openSocks5Tunnel(proxy, targetHost, targetPort, isTargetHttps, signal) {
  const cleanTargetHost = unbracketHost(targetHost);
  const socket = await connectSocket(proxy.host, proxy.port, signal);

  try {
    const hasAuth = Boolean(proxy.username || proxy.password);
    const methods = hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]);
    socket.write(methods);

    const methodReply = await readExactBytes(socket, 2, signal);
    if (methodReply[0] !== 0x05) {
      throw new Error(`Invalid SOCKS5 version: ${methodReply[0]}`);
    }
    const chosenMethod = methodReply[1];
    if (chosenMethod === 0xff) {
      throw new Error("SOCKS5 proxy rejected all authentication methods");
    }
    if (chosenMethod === 0x02) {
      if (!hasAuth) {
        throw new Error("SOCKS5 proxy requires username/password authentication");
      }
      const userBuf = Buffer.from(proxy.username, "utf8");
      const passBuf = Buffer.from(proxy.password, "utf8");
      if (userBuf.length > 255 || passBuf.length > 255) {
        throw new Error("SOCKS5 proxy credentials exceed 255 bytes");
      }
      const authReq = Buffer.concat([
        Buffer.from([0x01, userBuf.length]),
        userBuf,
        Buffer.from([passBuf.length]),
        passBuf,
      ]);
      socket.write(authReq);
      const authReply = await readExactBytes(socket, 2, signal);
      if (authReply[1] !== 0x00) {
        throw new Error("SOCKS5 username/password authentication failed");
      }
    } else if (chosenMethod !== 0x00) {
      throw new Error(`Unsupported SOCKS5 auth method: ${chosenMethod}`);
    }

    let addrPart;
    const ipVer = net.isIP(cleanTargetHost);
    if (ipVer === 4) {
      const octets = cleanTargetHost.split(".").map((x) => Number(x));
      addrPart = Buffer.from([0x01, ...octets]);
    } else {
      const hostBuf = Buffer.from(cleanTargetHost, "utf8");
      if (hostBuf.length > 255) {
        throw new Error("Target hostname too long for SOCKS5");
      }
      addrPart = Buffer.concat([Buffer.from([0x03, hostBuf.length]), hostBuf]);
    }
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);
    const connectReq = Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addrPart, portBuf]);
    socket.write(connectReq);

    const head = await readExactBytes(socket, 4, signal);
    if (head[0] !== 0x05) {
      throw new Error(`Invalid SOCKS5 connect response version: ${head[0]}`);
    }
    if (head[1] !== 0x00) {
      throw new Error(`SOCKS5 connect failed with reply code ${head[1]}`);
    }
    const atyp = head[3];
    if (atyp === 0x01) {
      await readExactBytes(socket, 6, signal);
    } else if (atyp === 0x03) {
      const lenBuf = await readExactBytes(socket, 1, signal);
      await readExactBytes(socket, lenBuf[0] + 2, signal);
    } else if (atyp === 0x04) {
      await readExactBytes(socket, 18, signal);
    } else {
      throw new Error(`Unknown SOCKS5 address type: ${atyp}`);
    }

    if (isTargetHttps) {
      return await connectTlsOverSocket(socket, cleanTargetHost, signal);
    }
    return socket;
  } catch (err) {
    socket.destroy();
    throw err;
  }
}

function createProxyAgent(proxy, targetParsed, signal) {
  const isTargetHttps = targetParsed.protocol === "https:";
  const targetPort = targetParsed.port
    ? Number(targetParsed.port)
    : isTargetHttps
      ? 443
      : 80;
  const BaseAgent = isTargetHttps ? https.Agent : http.Agent;
  const agent = new BaseAgent({ keepAlive: false });
  agent.createConnection = (_options, callback) => {
    const promise = proxy.protocol.startsWith("socks5")
      ? openSocks5Tunnel(proxy, targetParsed.hostname, targetPort, isTargetHttps, signal)
      : openHttpConnectTunnel(proxy, targetParsed.hostname, targetPort, isTargetHttps, signal);
    promise.then(
      (sock) => callback(null, sock),
      (err) => callback(err)
    );
  };
  return agent;
}

function abortableSleep(ms, signal) {
  if (ms <= 0) {
    if (signal?.aborted) {
      return Promise.reject(new FlowStoreError("CANCELLED", "工作流已取消"));
    }
    return Promise.resolve();
  }
  if (signal?.aborted) {
    return Promise.reject(new FlowStoreError("CANCELLED", "工作流已取消"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new FlowStoreError("CANCELLED", "工作流已取消"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function streamFileIntoRequest(filePath, req, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new FlowStoreError("CANCELLED", "请求已取消"));
      return;
    }
    const stream = fs.createReadStream(filePath);
    let settled = false;

    const cleanup = () => {
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
      req.off("drain", onDrain);
      req.off("error", onReqError);
      signal?.removeEventListener("abort", onAbort);
    };

    const onDrain = () => {
      stream.resume();
    };

    const onData = (chunk) => {
      if (req.destroyed || signal?.aborted) {
        stream.destroy();
        return;
      }
      const ok = req.write(chunk);
      if (!ok) {
        stream.pause();
      }
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const onError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onReqError = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      stream.destroy();
      reject(err);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      stream.destroy();
      reject(new FlowStoreError("CANCELLED", "请求已取消"));
    };

    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("error", onError);
    req.on("drain", onDrain);
    req.once("error", onReqError);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function writeBufferToRequest(req, buf, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new FlowStoreError("CANCELLED", "请求已取消"));
      return;
    }
    if (req.destroyed) {
      reject(new Error("Request stream destroyed"));
      return;
    }
    const ok = req.write(buf);
    if (ok) {
      resolve();
      return;
    }
    const onDrain = () => {
      req.off("error", onError);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onError = (err) => {
      req.off("drain", onDrain);
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    };
    const onAbort = () => {
      req.off("drain", onDrain);
      req.off("error", onError);
      reject(new FlowStoreError("CANCELLED", "请求已取消"));
    };
    req.once("drain", onDrain);
    req.once("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class RemoteWorkerClient {
  constructor({ url = "", token = "", proxyServer = "" } = {}) {
    this.baseUrl = validateRemoteWorkerUrl(url);
    this.token = typeof token === "string" ? token.trim() : "";
    this.proxyServer = typeof proxyServer === "string" ? proxyServer.trim() : "";
    this.proxyUrl = this.baseUrl
      ? resolveRemoteWorkerProxy(this.proxyServer, this.baseUrl)
      : "";
  }

  _requireConfiguredUrl() {
    if (!this.baseUrl) {
      throw new FlowStoreError(
        "REMOTE_WORKER_NOT_CONFIGURED",
        "尚未配置 Remote GPU Worker URL，请先在设置中填写并测试连接。"
      );
    }
    return this.baseUrl;
  }

  _buildEndpointUrl(pathnameAndQuery) {
    const base = this._requireConfiguredUrl();
    const rel = pathnameAndQuery.startsWith("/") ? pathnameAndQuery : `/${pathnameAndQuery}`;
    return new URL(`${base}${rel}`);
  }

  _mapHttpError(status, rawBodyText = "") {
    if (status >= 300 && status <= 399) {
      return new FlowStoreError(
        "REMOTE_WORKER_ERROR",
        `Remote worker returned unexpected redirect (HTTP ${status}); redirects are disabled for security.`
      );
    }
    if (status === 404 || status === 502 || status === 530) {
      return new FlowStoreError(
        "REMOTE_WORKER_DISCONNECTED",
        `Colab 会话可能已断开或回收（HTTP ${status}），请重新运行 Notebook 并更新 Worker URL。`
      );
    }
    if (status === 401 || status === 403) {
      return new FlowStoreError(
        "REMOTE_WORKER_UNAUTHORIZED",
        `Remote GPU Worker Token 验证失败（HTTP ${status}），请检查设置中的 Bearer Token。`
      );
    }

    let detail = "";
    if (rawBodyText) {
      try {
        const parsed = JSON.parse(rawBodyText);
        if (parsed && typeof parsed === "object") {
          detail = String(parsed.error || parsed.detail || parsed.message || "");
        }
      } catch {
        detail = rawBodyText;
      }
    }
    const safeDetail = redactWorkerSecrets(detail || `HTTP ${status}`, this.token);
    return new FlowStoreError(
      "REMOTE_WORKER_ERROR",
      `Remote GPU Worker 请求失败（HTTP ${status}）：${safeDetail}`
    );
  }

  _mapTransportError(err) {
    if (err instanceof FlowStoreError) return err;
    const safe = redactWorkerSecrets(err?.message || err || "Network error", this.token);
    return new FlowStoreError("REMOTE_WORKER_NETWORK_ERROR", `Remote GPU Worker 连接失败：${safe}`);
  }

  async _requestJson(method, pathnameAndQuery, { body = null, headers = {}, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, signal } = {}) {
    const targetUrl = this._buildEndpointUrl(pathnameAndQuery);
    if (signal?.aborted) {
      throw new FlowStoreError("CANCELLED", "请求已取消");
    }

    const proxy = this.proxyUrl ? parseProxyUrl(this.proxyUrl) : null;
    const agent = proxy ? createProxyAgent(proxy, targetUrl, signal) : undefined;
    const transport = targetUrl.protocol === "https:" ? https : http;

    const reqHeaders = {
      Accept: "application/json",
      "ngrok-skip-browser-warning": "1",
      ...headers,
    };
    if (this.token) {
      reqHeaders.Authorization = `Bearer ${this.token}`;
    }

    let payloadBuf = null;
    if (body !== null && body !== undefined) {
      payloadBuf = typeof body === "string" || Buffer.isBuffer(body)
        ? Buffer.from(body)
        : Buffer.from(JSON.stringify(body), "utf8");
      if (!reqHeaders["Content-Type"] && !reqHeaders["content-type"]) {
        reqHeaders["Content-Type"] = "application/json";
      }
      reqHeaders["Content-Length"] = String(payloadBuf.length);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;

      const req = transport.request(
        {
          protocol: targetUrl.protocol,
          hostname: unbracketHost(targetUrl.hostname),
          port: targetUrl.port ? Number(targetUrl.port) : targetUrl.protocol === "https:" ? 443 : 80,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method,
          headers: reqHeaders,
          agent,
        },
        (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status <= 399) {
            res.resume();
            finishReject(this._mapHttpError(status, ""));
            return;
          }
          const chunks = [];
          let resEnded = false;
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            resEnded = true;
            if (res.complete === false) {
              finishReject(new FlowStoreError("REMOTE_WORKER_ERROR", "Remote GPU Worker 响应被意外截断"));
              return;
            }
            const rawText = Buffer.concat(chunks).toString("utf8");
            if (status >= 400 || status < 200) {
              finishReject(this._mapHttpError(status, rawText));
              return;
            }
            if (!rawText.trim()) {
              finishResolve({});
              return;
            }
            try {
              finishResolve(JSON.parse(rawText));
            } catch {
              finishReject(
                new FlowStoreError(
                  "REMOTE_WORKER_ERROR",
                  `Remote GPU Worker 返回了无效的 JSON 响应：${redactWorkerSecrets(rawText.slice(0, 200), this.token)}`
                )
              );
            }
          });
          res.once("close", () => {
            if (!resEnded && !settled) {
              finishReject(new FlowStoreError("REMOTE_WORKER_ERROR", "Remote GPU Worker 连接意外关闭"));
            }
          });
          res.on("error", (err) => finishReject(this._mapTransportError(err)));
        }
      );

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        signal?.removeEventListener("abort", onAbort);
        agent?.destroy();
      };

      const finishResolve = (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      };

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onAbort = () => {
        req.destroy();
        finishReject(new FlowStoreError("CANCELLED", "请求已取消"));
      };

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          req.destroy();
          finishReject(
            new FlowStoreError(
              "REMOTE_WORKER_TIMEOUT",
              `Remote GPU Worker 请求超时（${Math.round(timeoutMs / 1000)}s）`
            )
          );
        }, timeoutMs);
        if (typeof timer.unref === "function") {
          timer.unref();
        }
      }

      signal?.addEventListener("abort", onAbort, { once: true });
      req.on("error", (err) => finishReject(this._mapTransportError(err)));

      if (payloadBuf) {
        req.end(payloadBuf);
      } else {
        req.end();
      }
    });
  }

  async healthCheck({ signal } = {}) {
    const data = await this._requestJson("GET", "/v1/health", {
      timeoutMs: HEALTH_TIMEOUT_MS,
      signal,
    });
    if (!data || data.ok !== true) {
      throw new FlowStoreError(
        "REMOTE_WORKER_ERROR",
        redactWorkerSecrets(data?.error || data?.message || "Remote GPU Worker 健康检查返回异常状态", this.token)
      );
    }
    return {
      ok: true,
      gpuName: String(data.gpuName || ""),
      vramTotalGb: Number.isFinite(Number(data.vramTotalGb)) ? Number(data.vramTotalGb) : 0,
      vramFreeGb: Number.isFinite(Number(data.vramFreeGb)) ? Number(data.vramFreeGb) : 0,
      uptimeSec: Number.isFinite(Number(data.uptimeSec)) ? Number(data.uptimeSec) : 0,
      idleTimeoutSec: Number.isFinite(Number(data.idleTimeoutSec)) ? Number(data.idleTimeoutSec) : 0,
      idleRemainingSec: Number.isFinite(Number(data.idleRemainingSec))
        ? Number(data.idleRemainingSec)
        : 0,
      maxSessionSec: Number.isFinite(Number(data.maxSessionSec)) ? Number(data.maxSessionSec) : 0,
      capabilities: Array.isArray(data.capabilities)
        ? data.capabilities.map((c) => String(c || "").trim()).filter(Boolean)
        : [],
      workerFeatures: Array.isArray(data.workerFeatures)
        ? data.workerFeatures.map((f) => String(f || "").trim()).filter(Boolean)
        : [],
      activeJobId: data.activeJobId ? String(data.activeJobId) : null,
    };
  }

  async submitJob({ taskType, idempotencyKey = "", params = {}, files = {}, signal } = {}) {
    const targetUrl = this._buildEndpointUrl("/v1/jobs");
    if (signal?.aborted) {
      throw new FlowStoreError("CANCELLED", "请求已取消");
    }

    const boundary = `----GoogleFlowWorkerBoundary${crypto.randomBytes(16).toString("hex")}`;
    const textFields = [
      { name: "taskType", value: String(taskType || "") },
      ...(idempotencyKey ? [{ name: "idempotencyKey", value: String(idempotencyKey) }] : []),
      { name: "params", value: JSON.stringify(params && typeof params === "object" ? params : {}) },
    ];

    const textParts = textFields.map((f) =>
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.name}"\r\n\r\n${f.value}\r\n`,
        "utf8"
      )
    );

    const fileEntries = [];
    for (const [fieldName, rawFilePath] of Object.entries(files || {})) {
      if (!rawFilePath) continue;
      const absPath = path.resolve(String(rawFilePath));
      const stat = fs.statSync(absPath);
      if (!stat.isFile()) {
        throw new FlowStoreError("INVALID_ARGUMENT", `上传文件不是常规文件：${absPath}`);
      }
      const filename = sanitizeMultipartFilename(absPath);
      const contentType = guessUploadContentType(absPath);
      const headerBuf = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
        "utf8"
      );
      const trailerBuf = Buffer.from("\r\n", "utf8");
      fileEntries.push({
        filePath: absPath,
        size: stat.size,
        headerBuf,
        trailerBuf,
      });
    }

    const closingBuf = Buffer.from(`--${boundary}--\r\n`, "utf8");
    let contentLength = closingBuf.length;
    for (const buf of textParts) {
      contentLength += buf.length;
    }
    for (const entry of fileEntries) {
      contentLength += entry.headerBuf.length + entry.size + entry.trailerBuf.length;
    }

    const proxy = this.proxyUrl ? parseProxyUrl(this.proxyUrl) : null;
    const agent = proxy ? createProxyAgent(proxy, targetUrl, signal) : undefined;
    const transport = targetUrl.protocol === "https:" ? https : http;

    const reqHeaders = {
      Accept: "application/json",
      "ngrok-skip-browser-warning": "1",
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
      "Content-Length": String(contentLength),
    };
    if (this.token) {
      reqHeaders.Authorization = `Bearer ${this.token}`;
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;

      const req = transport.request(
        {
          protocol: targetUrl.protocol,
          hostname: unbracketHost(targetUrl.hostname),
          port: targetUrl.port ? Number(targetUrl.port) : targetUrl.protocol === "https:" ? 443 : 80,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method: "POST",
          headers: reqHeaders,
          agent,
        },
        (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status <= 399) {
            res.resume();
            finishReject(this._mapHttpError(status, ""));
            return;
          }
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const rawText = Buffer.concat(chunks).toString("utf8");
            if (status >= 400 || status < 200) {
              finishReject(this._mapHttpError(status, rawText));
              return;
            }
            let data;
            try {
              data = rawText.trim() ? JSON.parse(rawText) : {};
            } catch {
              finishReject(
                new FlowStoreError(
                  "REMOTE_WORKER_ERROR",
                  `Remote GPU Worker 返回无效 JSON：${redactWorkerSecrets(rawText.slice(0, 200), this.token)}`
                )
              );
              return;
            }
            if (!data || !data.jobId) {
              finishReject(
                new FlowStoreError("REMOTE_WORKER_ERROR", "Remote GPU Worker 提交任务未返回 jobId")
              );
              return;
            }
            finishResolve({
              jobId: String(data.jobId),
              status: String(data.status || "queued"),
              deduplicated: Boolean(data.deduplicated),
            });
          });
          res.on("error", (err) => finishReject(this._mapTransportError(err)));
        }
      );

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        signal?.removeEventListener("abort", onAbort);
        agent?.destroy();
      };

      const finishResolve = (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      };

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onAbort = () => {
        req.destroy();
        finishReject(new FlowStoreError("CANCELLED", "请求已取消"));
      };

      timer = setTimeout(() => {
        req.destroy();
        finishReject(
          new FlowStoreError(
            "REMOTE_WORKER_ERROR",
            `Remote GPU Worker 提交任务超时（${Math.round(SUBMIT_TIMEOUT_MS / 1000)}s）`
          )
        );
      }, SUBMIT_TIMEOUT_MS);
      if (typeof timer.unref === "function") {
        timer.unref();
      }

      signal?.addEventListener("abort", onAbort, { once: true });
      req.on("error", (err) => finishReject(this._mapTransportError(err)));

      (async () => {
        for (const buf of textParts) {
          await writeBufferToRequest(req, buf, signal);
        }
        for (const entry of fileEntries) {
          await writeBufferToRequest(req, entry.headerBuf, signal);
          await streamFileIntoRequest(entry.filePath, req, signal);
          await writeBufferToRequest(req, entry.trailerBuf, signal);
        }
        await writeBufferToRequest(req, closingBuf, signal);
        req.end();
      })().catch((err) => {
        req.destroy();
        finishReject(this._mapTransportError(err));
      });
    });
  }

  async getJob(jobId, { signal } = {}) {
    return this._requestJson("GET", `/v1/jobs/${encodeURIComponent(String(jobId || ""))}`, {
      timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
      signal,
    });
  }

  async cancelJob(jobId) {
    return this._requestJson(
      "POST",
      `/v1/jobs/${encodeURIComponent(String(jobId || ""))}/cancel`,
      {
        timeoutMs: CANCEL_TIMEOUT_MS,
      }
    );
  }

  async downloadArtifact(
    jobId,
    destPath,
    {
      kind = "primary",
      expectedSha256 = "",
      signal,
      idleTimeoutMs = ARTIFACT_IDLE_TIMEOUT_MS,
      totalTimeoutMs = ARTIFACT_TOTAL_TIMEOUT_MS,
      maxResumeAttempts = ARTIFACT_MAX_RESUME_ATTEMPTS,
    } = {}
  ) {
    const query = kind && kind !== "primary" ? `?kind=${encodeURIComponent(kind)}` : "";
    const targetUrl = this._buildEndpointUrl(
      `/v1/jobs/${encodeURIComponent(String(jobId || ""))}/artifact${query}`
    );
    if (signal?.aborted) {
      throw new FlowStoreError("CANCELLED", "请求已取消");
    }

    const absDest = path.resolve(String(destPath));
    fs.mkdirSync(path.dirname(absDest), { recursive: true });
    const tmpPath = `${absDest}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;

    const unlinkTmp = () => {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure
      }
    };

    const effectiveIdleMs = Math.max(50, Number(idleTimeoutMs) || ARTIFACT_IDLE_TIMEOUT_MS);
    const effectiveTotalMs = Math.max(effectiveIdleMs, Number(totalTimeoutMs) || ARTIFACT_TOTAL_TIMEOUT_MS);
    const maxAttempts = Math.max(0, Number.isFinite(Number(maxResumeAttempts)) ? Number(maxResumeAttempts) : ARTIFACT_MAX_RESUME_ATTEMPTS);
    const deadline = Date.now() + effectiveTotalMs;
    const proxy = this.proxyUrl ? parseProxyUrl(this.proxyUrl) : null;
    const transport = targetUrl.protocol === "https:" ? https : http;

    let observedHeaderSha = "";
    let observedMimeType = "application/octet-stream";

    const downloadOnce = (offset) =>
      new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new FlowStoreError("CANCELLED", "下载已取消"));
          return;
        }
        const remainingTotalMs = deadline - Date.now();
        if (remainingTotalMs <= 0) {
          reject(
            new FlowStoreError(
              "REMOTE_WORKER_TIMEOUT",
              `下载远程产物超过总时长上限（${Math.round(effectiveTotalMs / 1000)}s）`
            )
          );
          return;
        }

        const agent = proxy ? createProxyAgent(proxy, targetUrl, signal) : undefined;
        const reqHeaders = {
          "ngrok-skip-browser-warning": "1",
        };
        if (this.token) {
          reqHeaders.Authorization = `Bearer ${this.token}`;
        }
        if (offset > 0) {
          reqHeaders.Range = `bytes=${offset}-`;
        }

        let settled = false;
        let idleTimer = null;
        let totalTimer = null;
        let writeStream = null;
        let req = null;

        const clearTimers = () => {
          if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
          }
          if (totalTimer) {
            clearTimeout(totalTimer);
            totalTimer = null;
          }
        };

        const cleanup = () => {
          clearTimers();
          signal?.removeEventListener("abort", onAbort);
          agent?.destroy();
        };

        const finishResolve = (val) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(val);
        };

        const finishReject = (err, { resumable = false } = {}) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (writeStream) {
            try {
              writeStream.destroy();
            } catch {
              // ignore
            }
          }
          if (err && typeof err === "object") {
            err._resumable = Boolean(resumable);
          }
          reject(err);
        };

        const resetIdleTimer = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            req?.destroy();
            finishReject(
              new FlowStoreError(
                "REMOTE_WORKER_TIMEOUT",
                `下载远程产物空闲超时（${Math.round(effectiveIdleMs / 1000)}s 无新数据）`
              ),
              { resumable: true }
            );
          }, effectiveIdleMs);
          if (typeof idleTimer.unref === "function") idleTimer.unref();
        };

        totalTimer = setTimeout(() => {
          req?.destroy();
          finishReject(
            new FlowStoreError(
              "REMOTE_WORKER_TIMEOUT",
              `下载远程产物超过总时长上限（${Math.round(effectiveTotalMs / 1000)}s）`
            ),
            { resumable: false }
          );
        }, remainingTotalMs);
        if (typeof totalTimer.unref === "function") totalTimer.unref();

        const onAbort = () => {
          req?.destroy();
          finishReject(new FlowStoreError("CANCELLED", "下载已取消"), { resumable: false });
        };

        req = transport.request(
          {
            protocol: targetUrl.protocol,
            hostname: unbracketHost(targetUrl.hostname),
            port: targetUrl.port ? Number(targetUrl.port) : targetUrl.protocol === "https:" ? 443 : 80,
            path: `${targetUrl.pathname}${targetUrl.search}`,
            method: "GET",
            headers: reqHeaders,
            agent,
          },
          (res) => {
            const status = res.statusCode || 0;
            if (status >= 300 && status <= 399) {
              res.resume();
              finishReject(this._mapHttpError(status, ""), { resumable: false });
              return;
            }
            if (status === 416 && offset > 0) {
              res.resume();
              unlinkTmp();
              finishReject(
                new FlowStoreError("REMOTE_WORKER_ERROR", "Range 续传偏移无效，将重新下载"),
                { resumable: true }
              );
              return;
            }
            if (status < 200 || status >= 400) {
              const errChunks = [];
              res.on("data", (c) => {
                resetIdleTimer();
                if (errChunks.reduce((acc, b) => acc + b.length, 0) < 65536) {
                  errChunks.push(c);
                }
              });
              res.on("end", () => {
                finishReject(this._mapHttpError(status, Buffer.concat(errChunks).toString("utf8")), {
                  resumable: false,
                });
              });
              res.on("error", (err) => finishReject(this._mapTransportError(err), { resumable: true }));
              return;
            }

            let resEnded = false;
            const mimeType = String(res.headers["content-type"] || "application/octet-stream")
              .split(";")[0]
              .trim();
            if (mimeType) observedMimeType = mimeType;
            const headerSha = String(res.headers["x-artifact-sha256"] || "").trim().toLowerCase();
            if (headerSha) observedHeaderSha = headerSha;

            const isAppend = status === 206 && offset > 0;
            writeStream = fs.createWriteStream(tmpPath, { flags: isAppend ? "a" : "w" });
            writeStream.on("error", (err) =>
              finishReject(this._mapTransportError(err), { resumable: false })
            );
            res.on("error", (err) => finishReject(this._mapTransportError(err), { resumable: true }));
            res.once("close", () => {
              if (!resEnded && !settled) {
                finishReject(
                  new FlowStoreError("REMOTE_WORKER_NETWORK_ERROR", "下载远程产物连接意外关闭"),
                  { resumable: true }
                );
              }
            });

            resetIdleTimer();
            res.on("data", (chunk) => {
              resetIdleTimer();
              if (!writeStream.write(chunk)) {
                res.pause();
              }
            });
            writeStream.on("drain", () => {
              res.resume();
            });

            res.on("end", () => {
              resEnded = true;
              if (res.complete === false) {
                finishReject(
                  new FlowStoreError("REMOTE_WORKER_NETWORK_ERROR", "下载远程产物连接意外中断"),
                  { resumable: true }
                );
                return;
              }
              writeStream.end(() => {
                if (settled) return;
                finishResolve({ mimeType: observedMimeType, headerSha: observedHeaderSha });
              });
            });
          }
        );

        resetIdleTimer();
        signal?.addEventListener("abort", onAbort, { once: true });
        req.on("error", (err) => finishReject(this._mapTransportError(err), { resumable: true }));
        req.end();
      });

    try {
      for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
        let offset = 0;
        if (attempt > 0 && fs.existsSync(tmpPath)) {
          try {
            offset = fs.statSync(tmpPath).size;
          } catch {
            offset = 0;
          }
        }
        try {
          await downloadOnce(offset);
          break;
        } catch (err) {
          const canResume =
            Boolean(err?._resumable) &&
            !signal?.aborted &&
            attempt < maxAttempts &&
            Date.now() < deadline;
          if (!canResume) {
            throw err;
          }
          await abortableSleep(Math.min(500 * (attempt + 1), 1500), signal);
        }
      }

      const actualSha = await computeFileSha256(tmpPath);
      const wantSha = String(expectedSha256 || observedHeaderSha || "").trim().toLowerCase();
      if (wantSha && actualSha !== wantSha) {
        throw new FlowStoreError(
          "REMOTE_ARTIFACT_CORRUPTED",
          `远程产物 SHA-256 校验失败（期望 ${wantSha.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…）`
        );
      }
      const bytes = fs.statSync(tmpPath).size;
      fs.renameSync(tmpPath, absDest);
      return {
        path: absDest,
        bytes,
        sha256: actualSha,
        mimeType: observedMimeType,
      };
    } catch (err) {
      unlinkTmp();
      throw err;
    }
  }

  async pollJobUntilDone(
    jobId,
    {
      signal,
      onProgress,
      pollIntervalMs = 2000,
      maxWaitMs = 7200000,
      maxNetworkRetries = 12,
    } = {}
  ) {
    const deadline = Date.now() + Math.max(1000, Number(maxWaitMs || 7200000));
    const interval = Math.max(50, Number(pollIntervalMs || 2000));
    const netRetryLimit = Math.max(3, Number(maxNetworkRetries || 12));
    let consecutiveHttpErrors = 0;
    let consecutiveNetworkErrors = 0;

    while (true) {
      if (signal?.aborted) {
        await this.cancelJob(jobId).catch(() => {});
        throw new FlowStoreError("CANCELLED", "工作流已取消");
      }

      let data;
      try {
        data = await this.getJob(jobId, { signal });
        consecutiveHttpErrors = 0;
        consecutiveNetworkErrors = 0;
      } catch (err) {
        if (err instanceof FlowStoreError && err.code === "CANCELLED") {
          await this.cancelJob(jobId).catch(() => {});
          throw err;
        }
        if (
          err instanceof FlowStoreError &&
          (err.code === "REMOTE_WORKER_UNAUTHORIZED" ||
            err.code === "REMOTE_WORKER_DISCONNECTED")
        ) {
          throw err;
        }
        const isNetworkTransient =
          err instanceof FlowStoreError &&
          (err.code === "REMOTE_WORKER_TIMEOUT" || err.code === "REMOTE_WORKER_NETWORK_ERROR");
        const isHttpTransient = err instanceof FlowStoreError && err.code === "REMOTE_WORKER_ERROR";
        const canRetryNetwork = isNetworkTransient && consecutiveNetworkErrors < netRetryLimit;
        const canRetryHttp = isHttpTransient && consecutiveHttpErrors < 3;
        if ((canRetryNetwork || canRetryHttp) && !signal?.aborted && Date.now() < deadline) {
          let sleepMs = interval;
          if (isNetworkTransient) {
            consecutiveNetworkErrors += 1;
            if (interval >= 500) {
              sleepMs = Math.min(15000, interval * Math.min(4, consecutiveNetworkErrors));
            }
          } else {
            consecutiveHttpErrors += 1;
          }
          try {
            await abortableSleep(sleepMs, signal);
          } catch (sleepErr) {
            if (sleepErr instanceof FlowStoreError && sleepErr.code === "CANCELLED") {
              await this.cancelJob(jobId).catch(() => {});
            }
            throw sleepErr;
          }
          continue;
        }
        throw err;
      }

      const status = String(data?.status || "");
      const progress = Number.isFinite(Number(data?.progress)) ? Number(data.progress) : 0;
      const message = typeof data?.message === "string" ? data.message : "";
      const runtimeSec = Number.isFinite(Number(data?.runtimeSec)) ? Number(data.runtimeSec) : 0;

      if (typeof onProgress === "function") {
        try {
          onProgress({ progress, message, status, runtimeSec });
        } catch {
          // ignore progress callback error
        }
      }

      if (status === "failed") {
        throw new FlowStoreError(
          "REMOTE_WORKER_JOB_FAILED",
          redactWorkerSecrets(data?.error || data?.message || "远程 GPU 任务失败", this.token)
        );
      }

      if (status === "cancelled") {
        throw new FlowStoreError("CANCELLED", "远程 GPU 任务已取消");
      }

      if (status === "completed") {
        return {
          jobId: String(data?.jobId || jobId),
          status: "completed",
          progress,
          message,
          runtimeSec,
          outputMeta: data?.outputMeta && typeof data.outputMeta === "object" ? data.outputMeta : null,
        };
      }

      if (Date.now() >= deadline) {
        await this.cancelJob(jobId).catch(() => {});
        throw new FlowStoreError("REMOTE_WORKER_ERROR", "远程 GPU 任务轮询超时");
      }

      try {
        await abortableSleep(interval, signal);
      } catch (err) {
        if (err instanceof FlowStoreError && err.code === "CANCELLED") {
          await this.cancelJob(jobId).catch(() => {});
        }
        throw err;
      }
    }
  }

  async shutdown({ signal } = {}) {
    return this._requestJson("POST", "/v1/shutdown", {
      timeoutMs: SHUTDOWN_TIMEOUT_MS,
      signal,
    });
  }
}
