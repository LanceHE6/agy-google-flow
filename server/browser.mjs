import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { chromium, request as playwrightRequest } from "playwright-core";

const VIEWPORT = { width: 1280, height: 800 };
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const FALLBACK_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36";

export const FLOW_PROJECTS_TAB_RE =
  /^\s*(?:[a-z0-9_]+\s*)?(?:(?:My\s+)?Projects|我的项目|项目)\s*$/i;
export const FLOW_NEW_PROJECT_RE =
  /New project|Create project|Create new project|新建项目|创建项目/i;
export const FLOW_SKIP_OVERLAY_RE = /^\s*(?:Skip|跳过)\s*$/i;

export function sanitizeErrorMessage(msg = "") {
  let text = String(msg || "");
  const callLogIdx = text.indexOf("Call log:");
  if (callLogIdx !== -1) {
    text = text.slice(0, callLogIdx).trim();
  }
  text = text
    .replace(/(cookie|authorization|x-goog-api-key)\s*:\s*[^\r\n]+/gi, "$1: [REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(
      /\b(__Host-[A-Z0-9_-]+|__Secure-[A-Z0-9_-]+|OSID|SID|HSID|SSID|APISID|SAPISID|SIDCC|NID|1PSID|3PSID)=[^;\s]+/gi,
      "$1=[REDACTED]"
    )
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1[REDACTED]@")
    .replace(/([?&](?:at|key|token|access_token)=)[^&\s]+/gi, "$1[REDACTED]");
  return text.slice(0, 600).trim() || "请求失败";
}

export class FlowBrowserError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "FlowBrowserError";
    this.code = code;
    if (details !== null) {
      this.details = details;
    }
  }
}

export function resolveProxyServer(settingsProxy = "", env = process.env) {
  const candidates = [
    settingsProxy,
    env?.GOOGLE_FLOW_PROXY,
    env?.HTTPS_PROXY,
    env?.https_proxy,
    env?.HTTP_PROXY,
    env?.http_proxy,
    env?.ALL_PROXY,
    env?.all_proxy,
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return "";
}

export function normalizeUserAgent(rawUa = "") {
  const trimmed = String(rawUa || "").trim();
  if (!trimmed) {
    return FALLBACK_USER_AGENT;
  }
  return trimmed.replace(/HeadlessChrome\//gi, "Chrome/");
}

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err && err.code === "ESRCH") {
      return false;
    }
    return true;
  }
}

function parseSingletonLockPid(lockPath) {
  const stat = fs.lstatSync(lockPath);
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(lockPath);
    const match = String(target).match(/-(\d+)$/) || String(target).match(/^(\d+)$/);
    return match ? Number(match[1]) : null;
  }
  if (stat.isFile()) {
    const content = fs.readFileSync(lockPath, "utf8").trim();
    const match = content.match(/-(\d+)$/) || content.match(/(\d+)/);
    return match ? Number(match[1]) : null;
  }
  return null;
}

export function cleanupStaleSingletonLock(profileDir, { isPidAlive = defaultIsPidAlive } = {}) {
  const lockPath = path.join(profileDir, "SingletonLock");
  let exists = false;
  try {
    fs.lstatSync(lockPath);
    exists = true;
  } catch (err) {
    if (err && err.code === "ENOENT") {
      return { cleaned: false, pid: null, reason: "absent" };
    }
    throw err;
  }
  if (!exists) {
    return { cleaned: false, pid: null, reason: "absent" };
  }

  const pid = parseSingletonLockPid(lockPath);
  if (pid === null || !Number.isFinite(pid)) {
    return { cleaned: false, pid: null, reason: "unparseable" };
  }

  if (isPidAlive(pid)) {
    return { cleaned: false, pid, reason: "alive" };
  }

  for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
    const p = path.join(profileDir, name);
    try {
      fs.rmSync(p, { force: true });
    } catch {
      // ignore individual unlink failures
    }
  }
  return { cleaned: true, pid, reason: "stale_pid" };
}

function extractPublicErrors(val, out = new Set()) {
  if (typeof val === "string") {
    const matches = val.match(/PUBLIC_ERROR_[A-Z0-9_]+/g);
    if (matches) {
      for (const m of matches) out.add(m);
    }
    return out;
  }
  if (Array.isArray(val)) {
    for (const item of val) extractPublicErrors(item, out);
  } else if (val && typeof val === "object") {
    for (const item of Object.values(val)) extractPublicErrors(item, out);
  }
  return out;
}

export function parseBatchExecuteResponse(rawText) {
  const text = String(rawText || "").replace(/^\)\]\}'\s*/, "");
  const rawFrames = [];
  const frames = [];
  const byRpcId = {};
  const allPublicErrors = new Set();

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^\d+$/.test(line)) continue;
    if (!line.startsWith("[")) continue;
    try {
      const parsed = JSON.parse(line);
      if (Array.isArray(parsed)) {
        rawFrames.push(parsed);
      }
    } catch {
      // ignore non-JSON or truncated lines
    }
  }

  const collectFromEnvelope = (arr) => {
    if (!Array.isArray(arr)) return;
    if (typeof arr[0] === "string" && arr[0] === "wrb.fr") {
      const rpcId = String(arr[1] || "");
      const rawPayload = typeof arr[2] === "string" ? arr[2] : null;
      const frameError = arr[5] ?? null;
      let data = null;
      if (rawPayload) {
        try {
          data = JSON.parse(rawPayload);
        } catch {
          data = rawPayload;
        }
      }
      const errs = new Set();
      extractPublicErrors(frameError, errs);
      extractPublicErrors(data, errs);
      extractPublicErrors(rawPayload, errs);
      for (const e of errs) allPublicErrors.add(e);

      const entry = {
        type: "wrb.fr",
        rpcId,
        data,
        rawPayload,
        frameError,
        publicErrors: [...errs],
      };
      frames.push(entry);
      if (rpcId) {
        if (!byRpcId[rpcId]) {
          byRpcId[rpcId] = entry;
        } else {
          // Prefer frame with non-null data or merge errors
          if (entry.data !== null && byRpcId[rpcId].data === null) {
            byRpcId[rpcId] = entry;
          } else {
            const merged = new Set([...byRpcId[rpcId].publicErrors, ...entry.publicErrors]);
            byRpcId[rpcId].publicErrors = [...merged];
          }
        }
      }
      return;
    }

    if (typeof arr[0] === "string" && arr[0] === "er") {
      const errs = extractPublicErrors(arr);
      for (const e of errs) allPublicErrors.add(e);
      frames.push({
        type: "er",
        rpcId: String(arr[1] || ""),
        data: null,
        frameError: arr.slice(2),
        publicErrors: [...errs],
      });
      return;
    }

    for (const item of arr) {
      if (Array.isArray(item)) {
        collectFromEnvelope(item);
      }
    }
  };

  for (const chunk of rawFrames) {
    collectFromEnvelope(chunk);
  }

  return {
    frames,
    byRpcId,
    errors: [...allPublicErrors],
    rawFrames,
  };
}

export function extractCreditsFromNzlxg(data) {
  if (!Array.isArray(data)) {
    return { credits: null, creditsResetAt: null };
  }
  let credits = null;
  if (typeof data[0] === "number" && Number.isFinite(data[0])) {
    credits = data[0];
  } else if (typeof data[5] === "number" && Number.isFinite(data[5])) {
    credits = data[5];
  }

  let creditsResetAt = null;
  const tsTuple = Array.isArray(data[6]) ? data[6] : null;
  if (tsTuple && typeof tsTuple[0] === "number" && Number.isFinite(tsTuple[0])) {
    creditsResetAt = new Date(tsTuple[0] * 1000).toISOString();
  }
  return { credits, creditsResetAt };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function extractUuidFromText(text, excludeId = "") {
  const excluded = String(excludeId || "").trim().toLowerCase();
  const matches = String(text || "").match(UUID_GLOBAL_RE) || [];
  for (const m of matches) {
    if (m.toLowerCase() !== excluded) {
      return m;
    }
  }
  return "";
}

export function getBatchExecuteRpcError(res, rpcId = "") {
  if (!res) return "远端 RPC 未返回响应";
  if (res.ok === false || (typeof res.httpStatus === "number" && res.httpStatus >= 400)) {
    return `HTTP ${res.httpStatus || "ERROR"}`;
  }
  if (Array.isArray(res.errors) && res.errors.length > 0) {
    return res.errors.join(", ");
  }
  const erFrame = Array.isArray(res.frames)
    ? res.frames.find((f) => f && f.type === "er" && (!rpcId || !f.rpcId || f.rpcId === rpcId))
    : null;
  if (erFrame) {
    const detail = Array.isArray(erFrame.frameError)
      ? JSON.stringify(erFrame.frameError)
      : String(erFrame.frameError || "RPC_ERROR");
    return `RPC 错误 (${erFrame.rpcId || rpcId || "unknown"}): ${detail}`;
  }
  const targetFrame = (rpcId && res.byRpcId?.[rpcId]) || res.rpcResult || null;
  if (targetFrame && targetFrame.frameError !== null && targetFrame.frameError !== undefined) {
    const detail =
      typeof targetFrame.frameError === "string"
        ? targetFrame.frameError
        : JSON.stringify(targetFrame.frameError);
    return `RPC 帧错误 (${targetFrame.rpcId || rpcId || "unknown"}): ${detail}`;
  }
  if (rpcId && Array.isArray(res.frames) && res.frames.length > 0 && !res.byRpcId?.[rpcId]) {
    return `响应中缺少目标 RPC (${rpcId}) 确认帧`;
  }
  return null;
}

export function extractMediaIdMapFromBatchExecute(rawText, projectId = "") {
  const map = new Map();
  const excluded = String(projectId || "").trim().toLowerCase();
  const parsed = parseBatchExecuteResponse(rawText);

  const walk = (node, nearestUuid = "") => {
    if (!node) return;
    if (typeof node === "string") {
      if (FLOW_MEDIA_URL_RE.test(node)) {
        const ownUuid = extractUuidFromText(node, excluded);
        const id = ownUuid || nearestUuid;
        if (id) {
          map.set(normalizeMediaUrlForSyncKey(node), id);
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      let localUuid = nearestUuid;
      for (const item of node) {
        if (typeof item === "string" && UUID_RE.test(item) && item.toLowerCase() !== excluded) {
          localUuid = item;
          break;
        }
        if (
          Array.isArray(item) &&
          item.length > 0 &&
          typeof item[0] === "string" &&
          UUID_RE.test(item[0]) &&
          item[0].toLowerCase() !== excluded
        ) {
          localUuid = item[0];
          break;
        }
      }
      for (const item of node) {
        if (item && (typeof item === "string" || typeof item === "object")) {
          walk(item, localUuid);
        }
      }
      return;
    }
    if (typeof node === "object") {
      let localUuid = nearestUuid;
      for (const val of Object.values(node)) {
        if (typeof val === "string" && UUID_RE.test(val) && val.toLowerCase() !== excluded) {
          localUuid = val;
          break;
        }
      }
      for (const val of Object.values(node)) {
        if (val && (typeof val === "string" || typeof val === "object")) {
          walk(val, localUuid);
        }
      }
    }
  };

  for (const frame of parsed.frames) {
    if (frame?.data) {
      walk(frame.data, "");
    }
  }
  return map;
}

export function extractProjectsFromUpteDb(data) {
  const projects = [];
  const seen = new Set();

  const findTitleCandidate = (arr, depth = 0) => {
    if (!Array.isArray(arr) || depth > 3) return "";
    for (let idx = 0; idx < arr.length; idx += 1) {
      const item = arr[idx];
      if (depth === 0 && idx === 0) continue;
      if (typeof item === "string") {
        const s = item.trim();
        if (
          s &&
          s.length <= 120 &&
          !UUID_RE.test(s) &&
          !/^https?:\/\//i.test(s) &&
          !/^(image|video)\//i.test(s) &&
          !/^\d{4}-\d{2}-\d{2}T/.test(s)
        ) {
          return s;
        }
      }
    }
    for (let idx = 1; idx < arr.length; idx += 1) {
      if (Array.isArray(arr[idx])) {
        const nested = findTitleCandidate(arr[idx], depth + 1);
        if (nested) return nested;
      }
    }
    return "";
  };

  const walk = (node) => {
    if (!Array.isArray(node)) return;
    if (typeof node[0] === "string" && UUID_RE.test(node[0])) {
      const id = node[0];
      if (!seen.has(id)) {
        seen.add(id);
        const titleCandidate = findTitleCandidate(node, 0);
        projects.push({
          id,
          title: titleCandidate ? titleCandidate.trim() : "",
        });
      }
    }
    for (const child of node) {
      if (Array.isArray(child)) walk(child);
    }
  };

  walk(data);
  return projects;
}

const FLOW_MEDIA_URL_RE =
  /^https:\/\/(flow-content\.google|[a-z0-9-]+\.googleusercontent\.com|storage\.googleapis\.com|flow\.google\.com\/asb\/|labs\.google\/fx\/api\/trpc\/media\.getMediaUrlRedirect)/i;

export function extractGenerationMedia(data) {
  const mediaIds = new Set();
  const urls = new Set();
  const publicErrors = [...extractPublicErrors(data)];

  const walk = (node) => {
    if (typeof node === "string") {
      if (UUID_RE.test(node)) {
        mediaIds.add(node);
      } else if (FLOW_MEDIA_URL_RE.test(node)) {
        urls.add(node);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
    } else if (node && typeof node === "object") {
      for (const item of Object.values(node)) walk(item);
    }
  };

  walk(data);
  return {
    mediaIds: [...mediaIds],
    urls: [...urls],
    publicErrors,
  };
}

export function extractVideoStatusFromJwpduf(data) {
  const publicErrors = [...extractPublicErrors(data)];
  const urls = new Set();
  const mediaIds = new Set();
  const statusCodes = [];
  let statusCode = null;

  const walk = (node) => {
    if (typeof node === "string") {
      if (UUID_RE.test(node)) mediaIds.add(node);
      if (FLOW_MEDIA_URL_RE.test(node)) {
        urls.add(node);
      }
      return;
    }
    if (Array.isArray(node)) {
      // Often status tuple is [mediaId, statusCode, ...] or [statusCode, ..., mediaId]
      if (typeof node[0] === "string" && UUID_RE.test(node[0]) && typeof node[1] === "number") {
        statusCodes.push(node[1]);
        statusCode = node[1];
      } else if (
        node.length >= 2 &&
        typeof node[0] === "number" &&
        [1, 2, 3, 4, 5].includes(node[0]) &&
        node.some((x) => typeof x === "string" && UUID_RE.test(x))
      ) {
        statusCodes.push(node[0]);
        if (statusCode === null) {
          statusCode = node[0];
        }
      }
      for (const item of node) walk(item);
    }
  };

  walk(data);

  // Fallback status code scan if urls already arrived
  if (statusCode === null && urls.size > 0) {
    statusCode = 3;
  }

  const allTerminalSuccess =
    statusCodes.length > 0 ? statusCodes.every((c) => c === 3) : urls.size > 0;
  const anyFailureCode = statusCodes.some((c) => c >= 4);
  const allFailed =
    statusCodes.length > 0 ? statusCodes.every((c) => c >= 4) : anyFailureCode;

  return {
    statusCode,
    statusCodes,
    done: allTerminalSuccess || (statusCodes.length === 0 && urls.size > 0),
    failed: publicErrors.length > 0 || (allFailed && urls.size === 0),
    publicErrors,
    mediaIds: [...mediaIds],
    urls: [...urls],
  };
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export function normalizeExecutablePathInput(raw) {
  let s = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  while (
    s.length >= 2 &&
    ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

export function resolveExecutableFilePath(
  rawPath,
  { platform = process.platform, statSync = fs.statSync } = {}
) {
  const normalized = normalizeExecutablePathInput(rawPath);
  if (!normalized) return "";

  let stat;
  try {
    stat = statSync(normalized);
  } catch {
    return "";
  }

  if (stat?.isFile?.()) {
    return normalized;
  }

  if (stat?.isDirectory?.()) {
    const pathMod = platform === "win32" ? path.win32 : path.posix;
    const candidates = [];
    if (platform === "darwin") {
      const trimmedDir = normalized.replace(/[\\/]+$/, "");
      if (/\.app$/i.test(trimmedDir)) {
        const bundleBase = pathMod.basename(trimmedDir).replace(/\.app$/i, "");
        if (bundleBase) {
          candidates.push(pathMod.join(trimmedDir, "Contents", "MacOS", bundleBase));
        }
        for (const name of [
          "Google Chrome",
          "Microsoft Edge",
          "Brave Browser",
          "Chromium",
          "Arc",
          "Vivaldi",
        ]) {
          candidates.push(pathMod.join(trimmedDir, "Contents", "MacOS", name));
        }
      }
    } else if (platform === "win32") {
      for (const name of ["chrome.exe", "msedge.exe", "brave.exe", "chromium.exe"]) {
        candidates.push(pathMod.join(normalized, name));
      }
    } else {
      for (const name of ["chrome", "google-chrome", "chromium", "msedge", "brave"]) {
        candidates.push(pathMod.join(normalized, name));
      }
    }

    for (const cand of candidates) {
      try {
        if (statSync(cand)?.isFile?.()) {
          return cand;
        }
      } catch {
        // continue
      }
    }
  }

  return "";
}

export function compareChromiumRevisionDirs(a, b) {
  const ma = /-(\d+)/.exec(String(a || ""));
  const mb = /-(\d+)/.exec(String(b || ""));
  if (ma && mb) {
    const diff = Number(mb[1]) - Number(ma[1]);
    if (diff !== 0) return diff;
  }
  return String(b || "").localeCompare(String(a || ""));
}

export function parseWindowsRegAppPathOutput(stdout, env = process.env) {
  const lines = String(stdout ?? "").split(/\r?\n/);
  let envLookup = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /\b(REG_(?:EXPAND_)?SZ)\s+(.+)$/i.exec(line);
    if (!match) continue;
    const regType = match[1].toUpperCase();
    const rawVal = match[2].trim();
    if (/^\((?:value not set|数值未设置)\)$/i.test(rawVal)) continue;
    let normalized = normalizeExecutablePathInput(rawVal);
    if (!normalized) continue;
    if (regType === "REG_EXPAND_SZ" && normalized.includes("%")) {
      if (!envLookup) {
        envLookup = new Map();
        if (env && typeof env === "object") {
          for (const [k, v] of Object.entries(env)) {
            if (v !== undefined && v !== null) {
              envLookup.set(String(k).toLowerCase(), String(v));
            }
          }
        }
      }
      normalized = normalized.replace(/%([^%]+)%/g, (full, name) => {
        const key = String(name || "").toLowerCase();
        return envLookup.has(key) ? envLookup.get(key) : full;
      });
      normalized = normalizeExecutablePathInput(normalized);
    }
    if (normalized) return normalized;
  }
  return "";
}

export function findChromeExecutable(options = {}) {
  const {
    customPath = "",
    env = process.env,
    platform = process.platform,
    homedir = os.homedir(),
    statSync = fs.statSync,
    readdirSync = fs.readdirSync,
    execFileSyncFn = execFileSync,
  } = options || {};

  const pathMod = platform === "win32" ? path.win32 : path.posix;
  const tryCandidate = (p) => resolveExecutableFilePath(p, { platform, statSync });

  // 1. Explicit customPath (never silently ignore an invalid explicit path)
  const cleanedCustomPath = normalizeExecutablePathInput(customPath);
  if (cleanedCustomPath) {
    const resolvedCustom = tryCandidate(cleanedCustomPath);
    if (resolvedCustom) return resolvedCustom;
    throw new FlowBrowserError(
      "BROWSER_NOT_FOUND",
      `配置的浏览器可执行文件不存在或无效: ${cleanedCustomPath}。请在「设置 → 通用 → 浏览器路径」重新填写或清空以自动检测。`
    );
  }

  // 2. Environment variables
  for (const envCandidate of [
    env?.GOOGLE_FLOW_CHROME_PATH,
    env?.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  ]) {
    const resolved = tryCandidate(envCandidate);
    if (resolved) return resolved;
  }

  // 3. Platform-specific system Chrome / Edge / Brave / Chromium locations
  if (platform === "darwin") {
    const appNames = [
      "Google Chrome.app",
      "Google Chrome Beta.app",
      "Google Chrome Canary.app",
      "Microsoft Edge.app",
      "Brave Browser.app",
      "Chromium.app",
      "Arc.app",
      "Vivaldi.app",
    ];
    const roots = ["/Applications", pathMod.join(homedir, "Applications")];
    for (const root of roots) {
      for (const appName of appNames) {
        const resolved = tryCandidate(pathMod.join(root, appName));
        if (resolved) return resolved;
      }
    }
  } else if (platform === "win32") {
    const programFiles = env?.PROGRAMFILES || "C:\\Program Files";
    const programFilesX86 = env?.["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
    const localAppData = env?.LOCALAPPDATA || "";
    const baseDirs = [programFiles, programFilesX86, localAppData].filter(Boolean);
    const relPaths = [
      ["Google", "Chrome", "Application", "chrome.exe"],
      ["Google", "Chrome Beta", "Application", "chrome.exe"],
      ["Google", "Chrome SxS", "Application", "chrome.exe"],
      ["Microsoft", "Edge", "Application", "msedge.exe"],
      ["Microsoft", "Edge Beta", "Application", "msedge.exe"],
      ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"],
      ["Chromium", "Application", "chrome.exe"],
    ];
    for (const base of baseDirs) {
      for (const parts of relPaths) {
        const resolved = tryCandidate(pathMod.join(base, ...parts));
        if (resolved) return resolved;
      }
    }

    // Windows Registry App Paths (handles D:\ or custom install directories)
    for (const hive of ["HKCU", "HKLM"]) {
      for (const exe of ["chrome.exe", "msedge.exe", "brave.exe"]) {
        const key = `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`;
        try {
          const out = execFileSyncFn("reg", ["query", key, "/ve"], {
            encoding: "utf8",
            timeout: 2000,
            windowsHide: true,
            stdio: ["ignore", "pipe", "ignore"],
          });
          const parsed = parseWindowsRegAppPathOutput(out, env);
          const resolved = tryCandidate(parsed);
          if (resolved) return resolved;
        } catch {
          // continue
        }
      }
    }

    // Windows where.exe lookup
    for (const bin of ["chrome", "msedge", "brave", "chromium"]) {
      try {
        const out = execFileSyncFn("where.exe", [bin], {
          encoding: "utf8",
          timeout: 2000,
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        });
        for (const line of String(out ?? "").split(/\r?\n/)) {
          const resolved = tryCandidate(line);
          if (resolved) return resolved;
        }
      } catch {
        // continue
      }
    }
  } else {
    const candidates = [
      "google-chrome",
      "google-chrome-stable",
      "google-chrome-beta",
      "chromium",
      "chromium-browser",
      "microsoft-edge",
      "microsoft-edge-stable",
      "brave-browser",
    ];
    for (const bin of candidates) {
      try {
        const out = execFileSyncFn("which", [bin], {
          encoding: "utf8",
          timeout: 1500,
          stdio: ["ignore", "pipe", "ignore"],
        });
        for (const line of String(out ?? "").split(/\r?\n/)) {
          const resolved = tryCandidate(line);
          if (resolved) return resolved;
        }
      } catch {
        // ignore
      }
    }

    const fallbackPaths = [
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/usr/bin/microsoft-edge",
      "/usr/bin/brave-browser",
      "/snap/bin/chromium",
      "/usr/local/bin/chromium",
    ];
    for (const p of fallbackPaths) {
      const resolved = tryCandidate(p);
      if (resolved) return resolved;
    }
  }

  // 4. Playwright cached Chromium fallback (cross-platform)
  const pwCacheCandidates = [];
  const rawPwEnv = String(env?.PLAYWRIGHT_BROWSERS_PATH || "");
  const wholePwNormalized = normalizeExecutablePathInput(rawPwEnv);
  if (wholePwNormalized && wholePwNormalized !== "0") {
    const delim = platform === "win32" ? ";" : ":";
    for (const entry of rawPwEnv.split(delim)) {
      const cleaned = normalizeExecutablePathInput(entry);
      if (cleaned && cleaned !== "0") pwCacheCandidates.push(cleaned);
    }
  }
  const defaultPwCaches =
    platform === "win32"
      ? [
          env?.LOCALAPPDATA ? pathMod.join(env.LOCALAPPDATA, "ms-playwright") : "",
          pathMod.join(homedir, ".cache", "ms-playwright"),
        ]
      : platform === "darwin"
        ? [
            pathMod.join(homedir, "Library", "Caches", "ms-playwright"),
            pathMod.join(homedir, ".cache", "ms-playwright"),
          ]
        : [pathMod.join(homedir, ".cache", "ms-playwright")];
  for (const p of defaultPwCaches) {
    if (p && !pwCacheCandidates.includes(p)) pwCacheCandidates.push(p);
  }

  for (const pwCache of pwCacheCandidates) {
    let dirs = [];
    try {
      dirs = readdirSync(pwCache)
        .filter((d) => String(d).startsWith("chromium-"))
        .sort(compareChromiumRevisionDirs);
    } catch {
      continue;
    }
    for (const d of dirs) {
      const subpaths =
        platform === "win32"
          ? [
              pathMod.join(pwCache, d, "chrome-win", "chrome.exe"),
              pathMod.join(pwCache, d, "chrome-win64", "chrome.exe"),
            ]
          : platform === "darwin"
            ? [
                pathMod.join(pwCache, d, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
                pathMod.join(pwCache, d, "chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"),
                pathMod.join(pwCache, d, "chrome-mac-x64", "Chromium.app", "Contents", "MacOS", "Chromium"),
              ]
            : [
                pathMod.join(pwCache, d, "chrome-linux64", "chrome"),
                pathMod.join(pwCache, d, "chrome-linux", "chrome"),
              ];
      for (const p of subpaths) {
        const resolved = tryCandidate(p);
        if (resolved) return resolved;
      }
    }
  }

  throw new FlowBrowserError(
    "BROWSER_NOT_FOUND",
    "未找到可用的 Chrome/Edge/Chromium 可执行文件。请在「设置 → 通用 → 浏览器路径」填入 chrome.exe/msedge.exe 路径，或安装 Google Chrome / 设置环境变量 GOOGLE_FLOW_CHROME_PATH。"
  );
}

async function waitForCdp(port, timeoutMs = 15000) {
  const start = Date.now();
  const url = `http://127.0.0.1:${port}/json/version`;
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new FlowBrowserError("BROWSER_TIMEOUT", `等待 Chrome CDP (端口 ${port}) 启动超时`);
}

function normalizeSameSite(val) {
  const s = String(val || "").toLowerCase();
  if (s === "strict") return "Strict";
  if (s === "lax") return "Lax";
  if (s === "none" || s === "no_restriction") return "None";
  return "Lax";
}

const ACCOUNTS_HOST_ONLY_COOKIES = new Set([
  "LSID",
  "__Host-1PLSID",
  "__Host-3PLSID",
  "__Host-1PLSIDTS",
  "__Host-3PLSIDTS",
  "__Host-1PLSIDCC",
  "__Host-3PLSIDCC",
  "__Host-GAPS",
  "__Host-GAPSTS",
  "ACCOUNT_CHOOSER",
  "GAPS",
  "SMSV",
]);

// Google cookies that are natively HttpOnly in Chrome.
// Note: SID, APISID, SAPISID, __Secure-1PAPISID, __Secure-3PAPISID, SIDCC are intentionally
// NOT HttpOnly because Google frontends read SAPISID to compute SAPISIDHASH.
const GOOGLE_HTTP_ONLY_COOKIES = new Set([
  "HSID",
  "SSID",
  "__Secure-1PSID",
  "__Secure-3PSID",
  "__Secure-1PSIDTS",
  "__Secure-3PSIDTS",
  "__Secure-1PSIDCC",
  "__Secure-3PSIDCC",
  "OSID",
  "__Secure-OSID",
  "NID",
  ...ACCOUNTS_HOST_ONLY_COOKIES,
]);

const GOOGLE_REVOCATION_MESSAGE =
  "检测到导入的 Cookie 在加载后被 Google 服务端主动吊销（核心会话 Cookie 已被清空）。常见原因：① 原浏览器（如新版 Chrome）开启了设备绑定会话（DBSC），跨设备/跨 Profile 导出的 Cookie 会被 Google 撤回；② 本地与插件代理出口 IP 差异过大或双端同时在线触发轮换冲突；③ 粘贴的 Cookie 请求头缺少 domain/httpOnly/sameSite 属性。建议：桌面环境优先使用「独立窗口登录」；无桌面 Linux 建议在 Firefox 无痕窗口登录后用 Cookie-Editor 导出完整 JSON，确保与插件使用相同代理节点，导出后直接关闭无痕窗口。";

export function detectCookiesInputFormat(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return "empty";
  if (text.startsWith("[") || text.startsWith("{")) return "json";
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\r$/, ""))
    .filter((l) => l.trim() && (!l.trimStart().startsWith("#") || /^#HttpOnly_/i.test(l)));
  if (lines.length > 0 && lines.filter((l) => l.split("\t").length >= 7).length >= lines.length / 2) {
    return "netscape";
  }
  return "header";
}

export function classifyCookieAuthSnapshot(flowCookies = [], accCookies = []) {
  const flowNames = new Set((flowCookies || []).map((c) => c?.name).filter(Boolean));
  const accNames = new Set((accCookies || []).map((c) => c?.name).filter(Boolean));
  const hasGoogleAuthCookie = ["SID", "__Secure-1PSID", "__Secure-3PSID", "SAPISID"].some((n) =>
    flowNames.has(n)
  );
  const hasFlowOsid = ["OSID", "__Secure-OSID"].some((n) => flowNames.has(n));
  const accountsRefreshCookieNames = ["__Host-1PLSID", "__Host-3PLSID", "LSID"].filter((n) =>
    accNames.has(n)
  );
  const hasAccountsRefreshCookies = accountsRefreshCookieNames.length > 0;
  const hasRevocationResidue =
    !hasGoogleAuthCookie &&
    !hasAccountsRefreshCookies &&
    (hasFlowOsid ||
      flowNames.has("__Secure-1PSIDRTS") ||
      flowNames.has("__Secure-3PSIDRTS") ||
      accNames.has("ACCOUNT_CHOOSER") ||
      accNames.has("__Host-GAPS"));

  return {
    hasGoogleAuthCookie,
    hasFlowOsid,
    hasAccountsRefreshCookies,
    accountsRefreshCookieNames,
    hasRevocationResidue,
  };
}

export function mergeImportedCookies(primaryCookies = [], extraCookies = []) {
  const byKey = new Map();
  const keyOf = (c) => {
    const scope = c.url ? `url:${c.url}` : `dom:${c.domain || ""}|${c.path || "/"}`;
    return `${c.name}|${scope}`;
  };
  for (const c of extraCookies || []) {
    if (c && c.name) {
      byKey.set(keyOf(c), c);
    }
  }
  for (const c of primaryCookies || []) {
    if (c && c.name) {
      byKey.set(keyOf(c), c);
    }
  }
  return [...byKey.values()];
}

function normalizePlaywrightCookie(c, { defaultHost = "" } = {}) {
  const name = String(c.name || "").trim();
  const value = String(c.value ?? "");
  if (!name) return null;

  let domain = String(c.domain || "").trim();
  const pathVal = String(c.path || "/").trim() || "/";
  const isAccountsHostCookie = ACCOUNTS_HOST_ONLY_COOKIES.has(name);

  if (isAccountsHostCookie && (!domain || /^\.?google\.com$/i.test(domain))) {
    domain = "accounts.google.com";
  } else if (!domain) {
    domain = defaultHost || ".google.com";
  }

  // Strip leading dot when explicitly marked hostOnly so Chromium does not create a shadow domain cookie.
  if (c.hostOnly === true && domain.startsWith(".")) {
    domain = domain.replace(/^\./, "");
  }

  const secure =
    c.secure !== undefined
      ? Boolean(c.secure)
      : name.startsWith("__Secure-") || name.startsWith("__Host-") || isAccountsHostCookie;
  const sameSite =
    c.sameSite !== undefined && c.sameSite !== null && String(c.sameSite).toLowerCase() !== "unspecified"
      ? normalizeSameSite(c.sameSite)
      : name.startsWith("__Secure-3P") || name.startsWith("__Host-3P") || name === "__Secure-OSID"
        ? "None"
        : "Lax";
  const effectiveSecure = sameSite === "None" ? true : secure;

  const out = {
    name,
    value,
    domain,
    path: pathVal,
    httpOnly: c.httpOnly !== undefined ? Boolean(c.httpOnly) : GOOGLE_HTTP_ONLY_COOKIES.has(name),
    secure: effectiveSecure,
    sameSite,
  };

  const shouldUseHostOnlyUrl =
    name.startsWith("__Host-") ||
    isAccountsHostCookie ||
    (c.hostOnly === true && domain === "accounts.google.com");

  if (shouldUseHostOnlyUrl) {
    const fallbackHost = isAccountsHostCookie
      ? "accounts.google.com"
      : defaultHost
        ? defaultHost.replace(/^\./, "")
        : "labs.google";
    const cleanHost = domain.replace(/^\./, "") || fallbackHost;
    const normalizedPath = name.startsWith("__Host-") ? "/" : pathVal.startsWith("/") ? pathVal : `/${pathVal}`;
    delete out.domain;
    delete out.path;
    out.url = `https://${cleanHost}${normalizedPath}`;
    if (name.startsWith("__Host-")) {
      out.secure = true;
    }
  }

  const rawExp = c.expirationDate ?? c.expires;
  if (rawExp !== undefined && rawExp !== null && Number.isFinite(Number(rawExp)) && Number(rawExp) > 0) {
    const num = Number(rawExp);
    out.expires = Math.floor(num > 1e12 ? num / 1000 : num);
  } else {
    out.expires = Math.floor(Date.now() / 1000) + 180 * 86400;
  }
  return out;
}

export function parseCookiesInput(rawText, { defaultHost = "" } = {}) {
  const text = String(rawText || "").trim();
  if (!text) {
    throw new FlowBrowserError(
      "INVALID_ARGUMENT",
      "粘贴内容为空，请粘贴 Cookie JSON 或 Cookie 请求头。"
    );
  }

  // 1. JSON array or { cookies: [...] }
  if (text.startsWith("[") || text.startsWith("{")) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new FlowBrowserError(
        "INVALID_ARGUMENT",
        "JSON 格式解析失败，请确认完整复制了 Cookie JSON。"
      );
    }
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.cookies)
        ? parsed.cookies
        : null;
    if (!list) {
      throw new FlowBrowserError(
        "INVALID_ARGUMENT",
        "JSON 必须是 Cookie 数组或包含 cookies 数组的对象。"
      );
    }
    const cookies = list.map((item) => normalizePlaywrightCookie(item, { defaultHost })).filter(Boolean);
    if (cookies.length === 0) {
      throw new FlowBrowserError("INVALID_ARGUMENT", "JSON 中未解析到有效的 Cookie 条目。");
    }
    return cookies;
  }

  // 2. Netscape cookies.txt format (tab-separated 7 columns)
  // Do NOT .trim() lines before splitting on \t (empty cookie values have a trailing tab),
  // and preserve #HttpOnly_ lines as httpOnly: true.
  const rawLines = String(rawText || "").split(/\r?\n/);
  const netscapeEntries = [];
  let nonCommentCount = 0;
  for (const rawLine of rawLines) {
    if (!rawLine || !rawLine.trim()) continue;
    let line = rawLine.replace(/\r$/, "");
    let httpOnlyFlag = false;
    if (/^#HttpOnly_/i.test(line)) {
      httpOnlyFlag = true;
      line = line.replace(/^#HttpOnly_/i, "");
    } else if (line.trimStart().startsWith("#")) {
      continue;
    }
    nonCommentCount += 1;
    const parts = line.split("\t");
    if (parts.length >= 7) {
      netscapeEntries.push({ parts, httpOnlyFlag });
    }
  }
  if (netscapeEntries.length > 0 && netscapeEntries.length >= nonCommentCount / 2) {
    const cookies = [];
    for (const { parts, httpOnlyFlag } of netscapeEntries) {
      const [domain, includeSubdomains, pathVal, secureStr, expStr, name] = parts;
      const value = parts.slice(6).join("\t");
      const trimmedDomain = domain.trim();
      const hostOnly =
        String(includeSubdomains || "").trim().toUpperCase() === "FALSE" &&
        !trimmedDomain.startsWith(".");
      const c = normalizePlaywrightCookie(
        {
          domain: trimmedDomain,
          hostOnly,
          path: pathVal.trim(),
          secure: secureStr.trim().toUpperCase() === "TRUE",
          httpOnly: httpOnlyFlag,
          expires: Number(expStr.trim()),
          name: name.trim(),
          value,
        },
        { defaultHost }
      );
      if (c) cookies.push(c);
    }
    if (cookies.length > 0) return cookies;
  }

  // 3. Raw HTTP Cookie header string
  const headerBody = text.replace(/^cookie\s*:\s*/i, "").replace(/\r?\n/g, " ");
  const pairs = headerBody
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  const cookies = [];
  const seen = new Set();
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);

    let domain = ".google.com";
    let hostOnly = false;
    if (ACCOUNTS_HOST_ONLY_COOKIES.has(name)) {
      domain = "accounts.google.com";
      hostOnly = true;
    } else if (name === "OSID" || name === "__Secure-OSID") {
      domain = "flow.google.com";
    } else if (name === "_ga" || name.startsWith("_ga_")) {
      domain = ".flow.google.com";
    } else if (name.startsWith("__Host-") && defaultHost) {
      domain = defaultHost.replace(/^\./, "");
      hostOnly = true;
    }

    const needsNone =
      name.startsWith("__Secure-3P") ||
      name.startsWith("__Host-3P") ||
      name === "__Secure-OSID" ||
      name === "NID";

    const c = normalizePlaywrightCookie(
      {
        name,
        value,
        domain,
        hostOnly,
        path: "/",
        httpOnly: GOOGLE_HTTP_ONLY_COOKIES.has(name),
        secure:
          name.startsWith("__Secure-") ||
          name.startsWith("__Host-") ||
          needsNone ||
          ACCOUNTS_HOST_ONLY_COOKIES.has(name) ||
          name === "SSID" ||
          name === "SAPISID" ||
          name === "OSID",
        sameSite: needsNone ? "None" : "Lax",
      },
      { defaultHost }
    );
    if (c) cookies.push(c);
  }
  if (cookies.length === 0) {
    throw new FlowBrowserError(
      "INVALID_ARGUMENT",
      "未能识别 Cookie 格式。支持 Cookie-Editor JSON、F12 Cookie 请求头或 cookies.txt。"
    );
  }
  return cookies;
}

export function withEnglishLocaleUrl(rawUrl, fallback = "https://flow.google.com") {
  const input = String(rawUrl || "").trim() || fallback;
  try {
    const u = new URL(input);
    if (!u.searchParams.has("hl")) {
      u.searchParams.set("hl", "en");
    }
    return u.toString();
  } catch {
    return fallback;
  }
}

export class FlowBrowserManager {
  constructor(store, { idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS, postImportVerifyDelayMs = 3000 } = {}) {
    this.store = store;
    this.profileDir = path.join(store.dataDir, "chrome-profile");
    this.idleTimeoutMs = idleTimeoutMs;
    this.postImportVerifyDelayMs = Math.max(0, Number(postImportVerifyDelayMs) || 0);
    this.chromeProc = null;
    this.browser = null;
    this.context = null;
    this.page = null;
    this.cdpPort = null;
    this._activeProxy = "";
    this._activeChromePath = "";
    this._starting = null;
    this._mutex = Promise.resolve();
    this._idleTimer = null;
    this._busyCount = 0;
    this._syncProgress = {
      active: false,
      stage: "idle",
      current: 0,
      total: 0,
      syncedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      percent: 0,
      message: "",
    };
  }

  getSyncProgress() {
    return { ...this._syncProgress };
  }

  _setSyncProgress(patch = {}) {
    this._syncProgress = {
      ...this._syncProgress,
      ...patch,
    };
  }

  async _scrapeDomProjects(page) {
    return page
      .evaluate(() => {
        const links = Array.from(document.querySelectorAll('a[href*="/project/"]'));
        const out = [];
        const seen = new Set();
        for (const a of links) {
          const href = a.getAttribute("href") || "";
          const m = href.match(/\/project\/([0-9a-f-]{16,})/i);
          if (!m || seen.has(m[1])) continue;
          seen.add(m[1]);
          const card = a.closest("article, [role='listitem'], li, div") || a.parentElement;
          const aria = (a.getAttribute("aria-label") || "").trim();
          const titleFromAria = aria && !/^(open project|project)$/i.test(aria) ? aria : "";
          const titleFromText = (card?.innerText || "")
            .split("\n")
            .map((s) => s.trim())
            .find((s) => s && !/^(edit|delete|more_vert|open|share|\d+\s*(items?|assets?))$/i.test(s));
          const titleText = titleFromAria || titleFromText || "";
          out.push({ id: m[1], title: titleText.slice(0, 80) });
        }
        return out;
      })
      .catch(() => []);
  }

  _mergeProjectLists(rpcProjects, domProjects) {
    const domTitleById = new Map();
    for (const p of domProjects || []) {
      if (p?.id && p?.title) domTitleById.set(p.id, p.title);
    }
    const merged = [];
    const seen = new Set();
    for (const p of rpcProjects || []) {
      if (!p?.id || seen.has(p.id)) continue;
      seen.add(p.id);
      const title = (p.title && p.title.trim()) || domTitleById.get(p.id) || "";
      merged.push({ id: p.id, title });
    }
    for (const p of domProjects || []) {
      if (!p?.id || seen.has(p.id)) continue;
      seen.add(p.id);
      merged.push({ id: p.id, title: p.title || "" });
    }
    return merged;
  }

  isRunning() {
    return Boolean(
      this.browser &&
        (typeof this.browser.isConnected !== "function" || this.browser.isConnected()) &&
        this.page &&
        !this.page.isClosed()
    );
  }

  _clearIdleTimer() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  }

  _scheduleIdleClose() {
    this._clearIdleTimer();
    if (!this.isRunning() || this._busyCount > 0 || this.idleTimeoutMs <= 0) {
      return;
    }
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      if (this._busyCount === 0 && this.isRunning()) {
        this.close().catch(() => {});
      }
    }, this.idleTimeoutMs);
    if (typeof this._idleTimer.unref === "function") {
      this._idleTimer.unref();
    }
  }

  async runExclusive(fn) {
    const run = this._mutex.then(async () => {
      this._clearIdleTimer();
      this._busyCount += 1;
      try {
        return await fn();
      } finally {
        this._busyCount = Math.max(0, this._busyCount - 1);
        this._scheduleIdleClose();
      }
    });
    this._mutex = run.catch(() => {});
    return run;
  }

  async ensureStarted() {
    if (this._loginProc && this._loginProc.exitCode === null) {
      throw new FlowBrowserError(
        "LOGIN_WINDOW_OPEN",
        "独立 Chrome 登录窗口正在运行，请在窗口内完成 Google Flow 登录后关闭该窗口，再点击「检测会话」。"
      );
    }
    const settings = this.store.getState().settings || {};
    const settingsProxy = settings.proxyServer || "";
    const effectiveProxy = resolveProxyServer(settingsProxy);
    const effectiveBrowserMode = resolveEffectiveBrowserMode(settings.browserMode);
    const effectiveChromePath = normalizeExecutablePathInput(settings.chromeExecutablePath || "");

    if (
      this.isRunning() &&
      (this._activeProxy !== effectiveProxy ||
        this._activeBrowserMode !== effectiveBrowserMode ||
        this._activeChromePath !== effectiveChromePath)
    ) {
      await this.close();
    }

    if (this.isRunning()) {
      return { context: this.context, page: this.page };
    }
    if (this._starting) {
      return this._starting;
    }
    this._starting = this._launch(effectiveProxy, effectiveBrowserMode, effectiveChromePath).finally(() => {
      this._starting = null;
    });
    return this._starting;
  }

  async _launch(effectiveProxy = "", effectiveBrowserMode = "headless", customChromePath = "") {
    fs.mkdirSync(this.profileDir, { recursive: true });
    const lockCheck = cleanupStaleSingletonLock(this.profileDir);
    if (!lockCheck.cleaned && lockCheck.reason === "alive") {
      throw new FlowBrowserError(
        "BROWSER_LOCKED",
        `Chrome profile 正在被另一进程 (PID ${lockCheck.pid}) 占用，请稍后重试或先关闭该进程。`
      );
    }

    const chromePath = findChromeExecutable({ customPath: customChromePath });
    const port = await findFreePort();

    const args = buildChromeLaunchArgs({
      browserMode: effectiveBrowserMode,
      profileDir: this.profileDir,
      port,
      viewport: VIEWPORT,
      proxyServer: effectiveProxy,
      platform: process.platform,
    });

    const proc = spawn(chromePath, args, {
      stdio: "ignore",
      detached: false,
    });
    this.chromeProc = proc;
    this.cdpPort = port;
    this._activeProxy = effectiveProxy;
    this._activeBrowserMode = effectiveBrowserMode;
    this._activeChromePath = customChromePath;

    proc.on("exit", () => {
      if (this.chromeProc === proc) {
        this.chromeProc = null;
        this.browser = null;
        this.context = null;
        this.page = null;
        this.cdpPort = null;
      }
    });

    try {
      const versionInfo = await waitForCdp(port, 15000);
      const normalizedUa = normalizeUserAgent(versionInfo?.["User-Agent"] || "");

      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      this.browser = browser;

      const contexts = browser.contexts();
      const context = contexts[0] || (await browser.newContext({ viewport: VIEWPORT }));
      const pages = context.pages();
      const page = pages[0] || (await context.newPage());
      for (let i = 1; i < pages.length; i += 1) {
        await pages[i].close().catch(() => {});
      }
      await page.setViewportSize(VIEWPORT);

      try {
        const cdp = await context.newCDPSession(page);
        const navPlatform =
          process.platform === "win32"
            ? "Win32"
            : process.platform === "darwin"
              ? "MacIntel"
              : "Linux x86_64";
        await cdp.send("Emulation.setUserAgentOverride", {
          userAgent: normalizedUa,
          acceptLanguage: "en-US,en;q=0.9",
          platform: navPlatform,
        });
        if (effectiveBrowserMode === "headed") {
          const win = await cdp.send("Browser.getWindowForTarget").catch(() => null);
          if (win && typeof win.windowId === "number") {
            await cdp
              .send("Browser.setWindowBounds", {
                windowId: win.windowId,
                bounds: { windowState: "minimized" },
              })
              .catch(() => {});
          }
        }
      } catch {
        // non-fatal if CDP UA override or minimize fails
      }

      this.context = context;
      this.page = page;
      return { context, page };
    } catch (err) {
      await this.close().catch(() => {});
      throw err;
    }
  }

  async close() {
    this._clearIdleTimer();
    const proc = this.chromeProc;
    try {
      if (this.browser) {
        try {
          const cdp = await this.browser.newBrowserCDPSession();
          await cdp.send("Browser.close").catch(() => {});
        } catch {
          // ignore
        }
        await this.browser.close().catch(() => {});
      }
      if (proc && proc.exitCode === null) {
        await new Promise((resolve) => {
          const t = setTimeout(() => {
            try {
              proc.kill("SIGTERM");
            } catch {
              // ignore
            }
            resolve();
          }, 3000);
          proc.once("exit", () => {
            clearTimeout(t);
            resolve();
          });
        });
      }
    } finally {
      this.browser = null;
      this.context = null;
      this.page = null;
      if (this.chromeProc === proc) {
        this.chromeProc = null;
      }
      this.cdpPort = null;
      this._activeProxy = "";
      this._activeChromePath = "";
    }
    return { running: false };
  }

  async callBatchExecute(page, rpcId, payload, { sourcePath = "/" } = {}) {
    const raw = await page.evaluate(
      async ({ rpcId: id, payload: data, sourcePath: sp }) => {
        const wiz = window.WIZ_global_data || {};
        const at = wiz.SNlM0e || "";
        const bl = wiz.cfb2h || "";
        const fSid = wiz.FdrFJe || "";
        if (!at) {
          throw new Error("MISSING_WIZ_TOKEN");
        }
        const qs = new URLSearchParams({
          rpcids: id,
          "source-path": sp || "/",
          ...(bl ? { bl } : {}),
          ...(fSid ? { "f.sid": fSid } : {}),
          hl: "en",
          rt: "c",
        });
        const body = new URLSearchParams({
          "f.req": JSON.stringify([[[id, JSON.stringify(data), null, "generic"]]]),
          at,
        });
        const res = await fetch(
          `https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?${qs.toString()}`,
          {
            method: "POST",
            credentials: "include",
            headers: {
              "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
            },
            body: body.toString(),
          }
        );
        const text = await res.text();
        return { ok: res.ok, status: res.status, text };
      },
      { rpcId, payload, sourcePath }
    );

    const parsed = parseBatchExecuteResponse(raw.text);
    return {
      httpStatus: raw.status,
      ok: raw.ok,
      rawText: raw.text,
      ...parsed,
      rpcResult: parsed.byRpcId[rpcId] || parsed.frames[0] || null,
    };
  }

  async readWizGlobalData(page) {
    return page
      .evaluate(() => {
        const wiz = window.WIZ_global_data || {};
        return {
          hasToken: Boolean(wiz.SNlM0e),
          email: typeof wiz.oPEP7c === "string" ? wiz.oPEP7c : "",
          bl: typeof wiz.cfb2h === "string" ? wiz.cfb2h : "",
          fSid: typeof wiz.FdrFJe === "string" ? wiz.FdrFJe : "",
        };
      })
      .catch(() => ({ hasToken: false, email: "", bl: "", fSid: "" }));
  }

  async _gotoTarget(page, targetUrl, timeout = 30000) {
    let navError = null;
    try {
      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout });
    } catch (err) {
      navError = err;
    }
    const currentUrl = page.url() || "";
    if (
      navError ||
      currentUrl.startsWith("chrome-error://") ||
      !/^https?:\/\//i.test(currentUrl)
    ) {
      const rawReason = navError?.message || `无法访问目标页面 (${currentUrl || "blank"})`;
      const reason = sanitizeErrorMessage(rawReason);
      const msg = `网络或代理连接失败，无法访问 Google Flow (${reason})。请检查 Proxy Server 设置或网络连接。`;
      this.store.setAuthStatus({
        status: "needs_attention",
        notes: msg,
      });
      this.store.updateAccount({
        lastError: msg,
      });
      throw new FlowBrowserError("NETWORK_ERROR", msg);
    }
  }

  async detectChallengeOrAuthWall(page, { allowTransientRetry = true } = {}) {
    const url = page.url() || "";
    const title = await page.title().catch(() => "");

    if (url.startsWith("chrome-error://") || !/^https?:\/\//i.test(url)) {
      return {
        blocked: true,
        code: "NETWORK_ERROR",
        authStatus: "needs_attention",
        url,
        title,
        message: `浏览器未能正常加载页面 (${url || "about:blank"})，请检查 Proxy Server 设置或网络连接。`,
      };
    }

    if (
      url.includes("accounts.google.com") ||
      url.includes("ServiceLogin") ||
      url.includes("/signin") ||
      url.includes("/v3/signin")
    ) {
      const needsAttention =
        url.includes("challenge") || url.includes("AccountChooser") || url.includes("consent");
      return {
        blocked: true,
        code: needsAttention ? "NEEDS_ATTENTION" : "AUTH_REQUIRED",
        authStatus: needsAttention ? "needs_attention" : "logged_out",
        url,
        title,
        message: needsAttention
          ? "Google 账号需要选择或二次验证，请在本地浏览器手动完成后重新导入 Cookie。"
          : "当前登录态无效或已过期，请从本地浏览器重新导入 Cookie。",
      };
    }

    const domProbe = await page
      .evaluate(() => {
        const text = (document.body?.innerText || "").slice(0, 5000);
        const hasInteractiveCaptcha = Boolean(
          document.querySelector(
            'iframe[src*="recaptcha/api2/bframe"], iframe[src*="recaptcha/enterprise/bframe"], iframe[title*="recaptcha challenge"]'
          )
        );
        const hasChallengeText =
          /verify it['’]s you|unusual activity|2-step verification|complete the security check|人机身份验证|异常活动/i.test(
            text
          );
        const buttons = Array.from(document.querySelectorAll("button, a"))
          .map((el) => (el.textContent || el.getAttribute("aria-label") || "").trim())
          .filter(Boolean);
        const hasSignInCta = buttons.some((b) =>
          /^(sign in|log in|create with flow|get started|登录|使用\s*google\s*账号登录)$/i.test(b)
        );
        const accountEl = document.querySelector(
          'a[aria-label*="Google Account"], button[aria-label*="Google Account"], a[aria-label*="Google 账号"], button[aria-label*="Google 账号"], img[alt*="Google Account"]'
        );
        const accountLabel =
          accountEl?.getAttribute("aria-label") || accountEl?.getAttribute("alt") || "";
        const emailMatch = accountLabel.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
        const hasWorkspaceCue = Boolean(
          accountEl ||
            document.querySelector("flow-prompt-box, flow-agent-panel, .settings-trigger-button, [contenteditable='true'], textarea") ||
            /new project|my projects|credits|新建项目|积分/i.test(text)
        );

        return {
          hasInteractiveCaptcha,
          hasChallengeText,
          hasSignInCta,
          email: emailMatch ? emailMatch[0] : "",
          hasWorkspaceCue,
        };
      })
      .catch(() => ({
        hasInteractiveCaptcha: false,
        hasChallengeText: false,
        hasSignInCta: false,
        email: "",
        hasWorkspaceCue: false,
      }));

    if (domProbe.hasInteractiveCaptcha || domProbe.hasChallengeText) {
      return {
        blocked: true,
        code: "CAPTCHA_OR_CHALLENGE",
        authStatus: "needs_attention",
        url,
        title,
        message:
          "检测到 Google 人机验证或安全校验，已按安全策略立即暂停。请在本地浏览器手动完成验证后重新导入 Cookie。",
      };
    }

    const isAboutPage = /\/about(\/|$|\?)/i.test(url);
    if (isAboutPage || (domProbe.hasSignInCta && !domProbe.hasWorkspaceCue)) {
      let cookieSnap = classifyCookieAuthSnapshot([], []);
      if (this.context) {
        try {
          const [flowCookies, accCookies] = await Promise.all([
            this.context.cookies("https://flow.google.com").catch(() => []),
            this.context.cookies("https://accounts.google.com").catch(() => []),
          ]);
          cookieSnap = classifyCookieAuthSnapshot(flowCookies, accCookies);
        } catch {
          // ignore cookie inspection errors
        }
      }
      const hasGoogleAuthCookie = cookieSnap.hasGoogleAuthCookie;
      const hasAccountsRefreshCookie = cookieSnap.hasAccountsRefreshCookies;

      if (allowTransientRetry && this.context && (hasAccountsRefreshCookie || (isAboutPage && hasGoogleAuthCookie))) {
        try {
          const baseUrl = withEnglishLocaleUrl(
            this.store.getState().settings.flowUrl || "https://flow.google.com"
          );
          const isGoogleHost = /^https:\/\/(?:flow\.google\.com|labs\.google)\b/i.test(baseUrl);
          if (hasAccountsRefreshCookie && isGoogleHost) {
            // Trigger Google's standard passive session check/cookie rotation without bypassing any auth/challenge
            const passiveUrl = `https://accounts.google.com/ServiceLogin?passive=true&continue=${encodeURIComponent(baseUrl)}`;
            await page.goto(passiveUrl, { waitUntil: "domcontentloaded", timeout: 25000 }).catch(() => {});
            await page.waitForTimeout(2500);
            const afterPassiveUrl = page.url() || "";
            if (/^https:\/\/(?:flow\.google\.com|labs\.google)\b/i.test(afterPassiveUrl)) {
              return this.detectChallengeOrAuthWall(page, { allowTransientRetry: false });
            }
          } else if (isAboutPage && hasGoogleAuthCookie) {
            await page.waitForTimeout(1500);
            await this._gotoTarget(page, baseUrl, 25000);
            await page.waitForTimeout(1500);
            return this.detectChallengeOrAuthWall(page, { allowTransientRetry: false });
          }
        } catch {
          // fall through to AUTH_REQUIRED
        }
      }

      // Leave heavy /about landing page so headless Chrome does not burn CPU playing background animations
      if (isAboutPage) {
        await page.goto("about:blank", { waitUntil: "domcontentloaded", timeout: 5000 }).catch(() => {});
      }

      const message = cookieSnap.hasRevocationResidue
        ? GOOGLE_REVOCATION_MESSAGE
        : hasGoogleAuthCookie && !hasAccountsRefreshCookie
          ? "短期登录 Cookie 已过期（缺少 accounts.google.com 续期 Cookie）。建议使用「独立窗口登录」或同时导入 flow.google.com 与 accounts.google.com 的 Cookie 以长期保活。"
          : "当前页面显示未登录 Google Flow，请从本地浏览器重新登录或导入最新 Cookie。";

      return {
        blocked: true,
        code: "AUTH_REQUIRED",
        authStatus: "logged_out",
        sessionRevokedByGoogle: cookieSnap.hasRevocationResidue,
        url,
        title,
        message,
      };
    }

    return {
      blocked: false,
      code: null,
      authStatus: "logged_in",
      url,
      title,
      email: domProbe.email,
      hasWorkspaceCue: domProbe.hasWorkspaceCue,
    };
  }

  async _syncAccountFromFlowPage(page, { checkRecaptcha = false } = {}) {
    const probe = await this.detectChallengeOrAuthWall(page);
    if (probe.blocked) {
      const state = this.store.setAuthStatus({
        status: probe.authStatus,
        notes: probe.message,
      });
      this.store.updateAccount({
        lastError: probe.message,
      });
      return {
        loggedIn: false,
        blockedCode: probe.code,
        url: probe.url,
        title: probe.title,
        projects: [],
        models: null,
        state: this.store.getState(),
      };
    }

    const wiz = await this.readWizGlobalData(page);

    const email = wiz.email || probe.email || this.store.getAccount().email || "";
    let credits = this.store.getAccount().credits;
    let creditsResetAt = this.store.getAccount().creditsResetAt;
    let projects = [];
    let models = null;

    if (wiz.hasToken) {
      try {
        const creditRes = await this.callBatchExecute(page, "nzlxg", []);
        if (creditRes.rpcResult?.data) {
          const parsedCredits = extractCreditsFromNzlxg(creditRes.rpcResult.data);
          if (parsedCredits.credits !== null) credits = parsedCredits.credits;
          if (parsedCredits.creditsResetAt) creditsResetAt = parsedCredits.creditsResetAt;
        }
      } catch {
        // non-fatal
      }

      try {
        const projRes = await this.callBatchExecute(page, "UpteDb", []);
        if (projRes.rpcResult?.data) {
          projects = extractProjectsFromUpteDb(projRes.rpcResult.data);
        }
      } catch {
        // non-fatal
      }
      if (projects.length === 0 || projects.some((p) => !p.title)) {
        const domProjects = await this._scrapeDomProjects(page);
        if (domProjects.length > 0) {
          projects = this._mergeProjectLists(projects, domProjects);
        }
      }

      try {
        const modelsRes = await this.callBatchExecute(page, "HTrJv", []);
        if (modelsRes.rpcResult?.data) {
          models = modelsRes.rpcResult.data;
        }
      } catch {
        // non-fatal
      }
    }

    const currentAccount = this.store.getAccount();
    let avatarDataUrl = currentAccount.avatarDataUrl || "";
    let avatarRingDataUrl = currentAccount.avatarRingDataUrl || "";
    try {
      const { avatarSrc, ringSrc } = await page
        .evaluate(() => {
          const isProfilePhotoUrl = (src) =>
            /^https:\/\/[^/]*googleusercontent\.com\/(ogw|a\/|a-)/i.test(src);
          const isDecorativeRing = (img, src) => {
            const lower = String(src || "").toLowerCase();
            if (
              lower.includes("ring") ||
              lower.includes("googleone") ||
              lower.includes("badge") ||
              lower.includes("gstatic.com")
            ) {
              return true;
            }
            const cls = String(img?.className || "").toLowerCase();
            if (cls.includes("ring")) return true;
            const alt = String(img?.getAttribute?.("alt") || "").toLowerCase();
            if (alt.includes("ring") || alt.includes("google one")) return true;
            return false;
          };

          const accountImgs = Array.from(
            document.querySelectorAll(
              'a[aria-label*="Google Account"] img, button[aria-label*="Google Account"] img'
            )
          );
          const ringEl = accountImgs.find((img) => {
            const src = img.currentSrc || img.src || "";
            return /^https:\/\//i.test(src) && isDecorativeRing(img, src);
          });
          const ringUrl = ringEl?.currentSrc || ringEl?.src || "";

          const accountPhoto = accountImgs.find((img) => {
            const src = img.currentSrc || img.src || "";
            return isProfilePhotoUrl(src) && !isDecorativeRing(img, src);
          });
          if (accountPhoto) {
            return { avatarSrc: accountPhoto.currentSrc || accountPhoto.src || "", ringSrc: ringUrl };
          }

          const pagePhotos = Array.from(
            document.querySelectorAll(
              'img[src*="googleusercontent.com/ogw"], img[src*="googleusercontent.com/a/"], img[src*="googleusercontent.com/a-"]'
            )
          );
          const matchedPhoto = pagePhotos.find((img) => {
            const src = img.currentSrc || img.src || "";
            return isProfilePhotoUrl(src) && !isDecorativeRing(img, src);
          });
          if (matchedPhoto) {
            return { avatarSrc: matchedPhoto.currentSrc || matchedPhoto.src || "", ringSrc: ringUrl };
          }

          const fallback = accountImgs.find((img) => {
            const src = img.currentSrc || img.src || "";
            return /^https:\/\//i.test(src) && !isDecorativeRing(img, src);
          });
          return { avatarSrc: fallback?.currentSrc || fallback?.src || "", ringSrc: ringUrl };
        })
        .catch(() => ({ avatarSrc: "", ringSrc: "" }));

      if (avatarSrc && /^https:\/\//i.test(avatarSrc)) {
        const avResp = await this.downloadMedia(page, avatarSrc, { timeoutMs: 12000, retries: 0 }).catch(() => null);
        if (avResp?.ok && avResp.body && avResp.body.length > 0 && avResp.body.length <= 128 * 1024) {
          const ct = (avResp.headers?.["content-type"] || "image/png").split(";")[0].trim();
          if (ct.startsWith("image/")) {
            avatarDataUrl = `data:${ct};base64,${avResp.body.toString("base64")}`;
          }
        }
      }
      if (ringSrc && /^https:\/\//i.test(ringSrc)) {
        const ringResp = await this.downloadMedia(page, ringSrc, { timeoutMs: 12000, retries: 0 }).catch(() => null);
        if (ringResp?.ok && ringResp.body && ringResp.body.length > 0 && ringResp.body.length <= 128 * 1024) {
          const ct = (ringResp.headers?.["content-type"] || "image/png").split(";")[0].trim();
          if (ct.startsWith("image/")) {
            avatarRingDataUrl = `data:${ct};base64,${ringResp.body.toString("base64")}`;
          }
        }
      } else {
        avatarRingDataUrl = "";
      }
    } catch {
      // non-fatal
    }

    let activeProjectId = currentAccount.activeProjectId || "";
    if (projects.length > 0 && (!activeProjectId || !projects.some((p) => p.id === activeProjectId))) {
      activeProjectId = projects[0].id;
    }
    const activeProject = projects.find((p) => p.id === activeProjectId);
    const activeProjectTitle =
      activeProject?.title ||
      (activeProjectId === currentAccount.activeProjectId ? currentAccount.activeProjectTitle : "") ||
      "";

    // Only evaluate recaptchaReady when explicitly inspecting a /project/<id> route
    let recaptchaReady = currentAccount.recaptchaReady;
    if (checkRecaptcha && activeProjectId) {
      const flowOrigin = new URL(
        withEnglishLocaleUrl(this.store.getState().settings.flowUrl || "https://flow.google.com")
      ).origin;
      const projectUrl = `${flowOrigin}/project/${activeProjectId}?hl=en`;
      await this._gotoTarget(page, projectUrl, 30000);
      try {
        await page.waitForFunction(() => Boolean(window.grecaptcha && window.grecaptcha.enterprise), {
          timeout: 12000,
        });
        recaptchaReady = true;
      } catch {
        recaptchaReady = false;
      }
    }

    this.store.setAuthStatus({
      status: "logged_in",
      accountHint: email || undefined,
      notes: "已验证 Google Flow 登录成功，会话已持久化保存。",
    });
    const state = this.store.updateAccount({
      email,
      avatarDataUrl,
      avatarRingDataUrl,
      credits,
      creditsResetAt,
      activeProjectId,
      activeProjectTitle,
      projects: projects.length > 0 ? projects : currentAccount.projects || [],
      recaptchaReady,
      lastError: "",
    });

    return {
      loggedIn: true,
      blockedCode: null,
      url: page.url() || "",
      title: await page.title().catch(() => ""),
      projects,
      models,
      state,
    };
  }

  async inspectAuth(page) {
    const sync = await this._syncAccountFromFlowPage(page, { checkRecaptcha: false });
    return {
      url: sync.url,
      title: sync.title,
      auth: sync.state.auth,
      account: sync.state.account,
      state: sync.state,
    };
  }

  async _readCookieAuthSnapshot(context = this.context) {
    if (!context || typeof context.cookies !== "function") {
      return classifyCookieAuthSnapshot([], []);
    }
    const [flowCookies, accCookies] = await Promise.all([
      context.cookies("https://flow.google.com").catch(() => []),
      context.cookies("https://accounts.google.com").catch(() => []),
    ]);
    return classifyCookieAuthSnapshot(flowCookies, accCookies);
  }

  async getAccountStatus({ refresh = true, checkRecaptcha = false } = {}) {
    if (!refresh) {
      const state = this.store.getState();
      return {
        ok: true,
        auth: state.auth,
        account: state.account,
        queueSummary: summarizeQueue(state.jobs),
        state,
      };
    }

    return this.runExclusive(async () => {
      const { context, page } = await this.ensureStarted();
      const baseUrl = withEnglishLocaleUrl(
        this.store.getState().settings.flowUrl || "https://flow.google.com"
      );

      // Fast path: when already warm on an authenticated Flow page and not probing reCAPTCHA,
      // refresh credits & projects via batchexecute RPC without forcing a full page reload.
      if (!checkRecaptcha && page && typeof page.url === "function") {
        const currentUrl = page.url() || "";
        const isOnFlowApp =
          /^https:\/\/(?:flow\.google\.com|labs\.google)\b/i.test(currentUrl) &&
          !/\/about(\/|$|\?)/i.test(currentUrl) &&
          !currentUrl.includes("accounts.google.com");
        if (isOnFlowApp) {
          const cookieSnap = await this._readCookieAuthSnapshot(context);
          if (cookieSnap.hasGoogleAuthCookie) {
            const wiz = await this.readWizGlobalData(page);
            if (wiz.hasToken) {
              const creditRes = await this.callBatchExecute(page, "nzlxg", []).catch(() => null);
              const creditErr = creditRes ? getBatchExecuteRpcError(creditRes, "nzlxg") : "RPC_FAILED";
              if (!creditErr && creditRes?.rpcResult?.data) {
                const parsedCredits = extractCreditsFromNzlxg(creditRes.rpcResult.data);
                if (parsedCredits.credits !== null) {
                  let projects = [];
                  try {
                    const projRes = await this.callBatchExecute(page, "UpteDb", []);
                    if (!getBatchExecuteRpcError(projRes, "UpteDb") && projRes.rpcResult?.data) {
                      projects = extractProjectsFromUpteDb(projRes.rpcResult.data);
                    }
                  } catch {
                    // non-fatal
                  }

                  const cur = this.store.getAccount();
                  const mergedProjects =
                    projects.length > 0
                      ? this._mergeProjectLists(projects, cur.projects || [])
                      : cur.projects || [];
                  let activeProjectId = cur.activeProjectId || "";
                  if (
                    mergedProjects.length > 0 &&
                    (!activeProjectId || !mergedProjects.some((p) => p.id === activeProjectId))
                  ) {
                    activeProjectId = mergedProjects[0].id;
                  }
                  const activeObj = mergedProjects.find((p) => p.id === activeProjectId);
                  const activeProjectTitle =
                    activeObj?.title ||
                    (activeProjectId === cur.activeProjectId ? cur.activeProjectTitle : "") ||
                    "";

                  this.store.setAuthStatus({
                    status: "logged_in",
                    accountHint: wiz.email || cur.email || undefined,
                    notes: "已验证 Google Flow 登录成功，会话已持久化保存。",
                  });
                  const state = this.store.updateAccount({
                    email: wiz.email || cur.email || "",
                    credits: parsedCredits.credits,
                    ...(parsedCredits.creditsResetAt ? { creditsResetAt: parsedCredits.creditsResetAt } : {}),
                    projects: mergedProjects,
                    activeProjectId,
                    activeProjectTitle,
                    lastError: "",
                  });
                  return {
                    ok: true,
                    refreshedViaRpc: true,
                    auth: state.auth,
                    account: state.account,
                    projects: mergedProjects,
                    models: null,
                    queueSummary: summarizeQueue(state.jobs),
                    state,
                  };
                }
              }
            }
          }
        }
      }

      await this._gotoTarget(page, baseUrl, 30000);
      await page.waitForTimeout(1500);
      const sync = await this._syncAccountFromFlowPage(page, { checkRecaptcha });
      return {
        ok: true,
        auth: sync.state.auth,
        account: sync.state.account,
        projects: sync.projects,
        models: sync.models,
        queueSummary: summarizeQueue(sync.state.jobs),
        state: sync.state,
      };
    });
  }

  async refreshCreditsIfWarm() {
    if (!this.isRunning() || this._busyCount > 0) {
      return null;
    }
    return this.runExclusive(async () => {
      if (!this.isRunning()) return null;
      const wiz = await this.readWizGlobalData(this.page);
      if (!wiz.hasToken) return null;
      const creditRes = await this.callBatchExecute(this.page, "nzlxg", []).catch(() => null);
      if (!creditRes?.rpcResult?.data) return null;
      const parsed = extractCreditsFromNzlxg(creditRes.rpcResult.data);
      if (parsed.credits === null) return null;
      return this.store.updateAccount({
        credits: parsed.credits,
        ...(parsed.creditsResetAt ? { creditsResetAt: parsed.creditsResetAt } : {}),
      });
    });
  }

  async importCookiesAndVerify(
    rawText,
    targetUrl,
    { append = false, accountsCookiesText = "" } = {}
  ) {
    const primaryText = String(rawText || "").trim();
    const extraText = String(accountsCookiesText || "").trim();
    const primaryFormat = detectCookiesInputFormat(primaryText);
    const extraFormat = detectCookiesInputFormat(extraText);
    const usedHeaderFormat = primaryFormat === "header" || extraFormat === "header";

    const extraCookies = extraText
      ? parseCookiesInput(extraText, { defaultHost: "accounts.google.com" })
      : [];
    const primaryCookies = primaryText
      ? parseCookiesInput(primaryText, { defaultHost: "flow.google.com" })
      : [];
    const cookies = mergeImportedCookies(primaryCookies, extraCookies);
    if (cookies.length === 0) {
      throw new FlowBrowserError("INVALID_ARGUMENT", "请至少粘贴一份有效的 Cookie 内容。");
    }
    return this.runExclusive(async () => {
      const { context, page } = await this.ensureStarted();
      if (!append) {
        await context.clearCookies().catch(() => {});
      }
      let importedCount = 0;
      const errors = [];

      try {
        await context.addCookies(cookies);
        importedCount = cookies.length;
      } catch {
        for (const c of cookies) {
          try {
            await context.addCookies([c]);
            importedCount++;
          } catch (err) {
            errors.push(sanitizeErrorMessage(err?.message || "invalid cookie"));
          }
        }
      }

      if (importedCount === 0) {
        throw new FlowBrowserError(
          "INVALID_ARGUMENT",
          `未能导入任何 Cookie（${errors[0] || "格式不兼容"}）。`
        );
      }

      const beforeSnap = await this._readCookieAuthSnapshot(context);
      const hasFlowOsid = beforeSnap.hasFlowOsid;
      const accountsRefreshCookieNames = beforeSnap.accountsRefreshCookieNames;
      const hasAccountsRefreshCookies = beforeSnap.hasAccountsRefreshCookies;

      const flowUrl = withEnglishLocaleUrl(
        targetUrl || this.store.getState().settings.flowUrl || "https://flow.google.com"
      );
      await this._gotoTarget(page, flowUrl, 30000);
      await page.waitForTimeout(2000);
      const result = await this.inspectAuth(page);

      // Guard against false-positive login: Google's background accounts.google.com RotateCookies
      // check runs ~2-4s after initial load and can revoke cross-device/DBSC-bound cookies.
      let sessionRevokedByGoogle = false;
      if (result.auth?.status === "logged_in") {
        if (this.postImportVerifyDelayMs > 0) {
          await page.waitForTimeout(this.postImportVerifyDelayMs);
        }
        const afterSnap = await this._readCookieAuthSnapshot(context);
        if (
          (beforeSnap.hasGoogleAuthCookie && !afterSnap.hasGoogleAuthCookie) ||
          (beforeSnap.hasAccountsRefreshCookies &&
            !afterSnap.hasAccountsRefreshCookies &&
            !afterSnap.hasGoogleAuthCookie)
        ) {
          sessionRevokedByGoogle = true;
          const headerNote = usedHeaderFormat
            ? "（检测到本次使用 Cookie 请求头格式，丢失了 domain/httpOnly/sameSite 属性，建议改用完整 JSON 导出）"
            : "";
          const revokeMsg = `${GOOGLE_REVOCATION_MESSAGE}${headerNote}`;
          const updated = this.store.setAuthStatus({
            status: "logged_out",
            notes: revokeMsg,
          });
          this.store.updateAccount({ lastError: revokeMsg });
          result.auth = updated.auth;
          result.account = updated.account;
          result.state = this.store.getState();
        }
      } else {
        const afterSnap = await this._readCookieAuthSnapshot(context);
        sessionRevokedByGoogle =
          (beforeSnap.hasGoogleAuthCookie && !afterSnap.hasGoogleAuthCookie) ||
          afterSnap.hasRevocationResidue;
        if (sessionRevokedByGoogle) {
          const headerNote = usedHeaderFormat
            ? "（检测到本次使用 Cookie 请求头格式，丢失了 domain/httpOnly/sameSite 属性，建议改用完整 JSON 导出）"
            : "";
          const revokeMsg = `${GOOGLE_REVOCATION_MESSAGE}${headerNote}`;
          const updated = this.store.setAuthStatus({
            status: "logged_out",
            notes: revokeMsg,
          });
          this.store.updateAccount({ lastError: revokeMsg });
          result.auth = updated.auth;
          result.account = updated.account;
          result.state = this.store.getState();
        } else {
          const missing = [];
          if (!hasFlowOsid) missing.push("flow.google.com 的 OSID/__Secure-OSID");
          if (!hasAccountsRefreshCookies) missing.push("accounts.google.com 的 LSID/__Host-1PLSID");
          if (missing.length > 0) {
            const hint = `导入的 Cookie 缺少 ${missing.join("、")}。请确认第 1 框从已进入工作台的 flow.google.com 导出，第 2 框从同一无痕窗口的 accounts.google.com/robots.txt 导出。`;
            const updated = this.store.setAuthStatus({
              status: result.auth?.status || "logged_out",
              notes: hint,
            });
            this.store.updateAccount({ lastError: hint });
            result.auth = updated.auth;
            result.account = updated.account;
            result.state = this.store.getState();
          }
        }
      }

      return {
        importedCount,
        append: Boolean(append),
        hasFlowOsid,
        hasAccountsRefreshCookies,
        accountsRefreshCookieNames,
        sessionRevokedByGoogle,
        usedHeaderFormat,
        url: result.url,
        title: result.title,
        auth: result.auth,
        account: result.account,
        state: result.state,
      };
    });
  }

  async checkAuthSilent(targetUrl) {
    return this.runExclusive(async () => {
      const { page } = await this.ensureStarted();
      const flowUrl = withEnglishLocaleUrl(
        targetUrl || this.store.getState().settings.flowUrl || "https://flow.google.com"
      );
      await this._gotoTarget(page, flowUrl, 30000);
      await page.waitForTimeout(1500);
      const result = await this.inspectAuth(page);
      return {
        url: result.url,
        title: result.title,
        auth: result.auth,
        account: result.account,
        state: result.state,
      };
    });
  }

  async clearProfile() {
    return this.runExclusive(async () => {
      if (this._loginProc && this._loginProc.exitCode === null) {
        try {
          this._loginProc.kill("SIGTERM");
        } catch {
          // ignore
        }
        this._loginProc = null;
      }
      await this.close();
      fs.rmSync(this.profileDir, { recursive: true, force: true });
      this.store.setAuthStatus({
        status: "logged_out",
        accountHint: "",
        notes: "已清除本地浏览器登录态。",
      });
      const state = this.store.updateAccount({
        email: "",
        displayName: "",
        avatarDataUrl: "",
        avatarRingDataUrl: "",
        credits: null,
        creditsResetAt: null,
        recaptchaReady: null,
        activeProjectId: "",
        activeProjectTitle: "",
        projects: [],
        lastError: "",
      });
      return { cleared: true, state };
    });
  }

  async listProjects({ refresh = true } = {}) {
    if (!refresh) {
      const st = this.store.getState();
      return {
        projects: st.account.projects || [],
        activeProjectId: st.account.activeProjectId || "",
        activeProjectTitle: st.account.activeProjectTitle || "",
        state: st,
      };
    }

    return this.runExclusive(async () => {
      const { page } = await this.ensureStarted();
      const flowUrl = withEnglishLocaleUrl(
        this.store.getState().settings.flowUrl || "https://flow.google.com"
      );
      await this._gotoTarget(page, flowUrl, 30000);
      await page.waitForTimeout(2000);

      const challenge = await this.detectChallengeOrAuthWall(page);
      if (challenge.blocked) {
        this.store.setAuthStatus({ status: challenge.authStatus, notes: challenge.message });
        throw new FlowBrowserError(challenge.code, challenge.message);
      }

      let projects = [];
      try {
        const projRes = await this.callBatchExecute(page, "UpteDb", []);
        if (projRes.rpcResult?.data) {
          projects = extractProjectsFromUpteDb(projRes.rpcResult.data);
        }
      } catch {
        // fallback to DOM
      }

      if (projects.length === 0 || projects.some((p) => !p.title)) {
        const domProjects = await this._scrapeDomProjects(page);
        if (domProjects.length > 0) {
          projects = this._mergeProjectLists(projects, domProjects);
        }
      }

      const cur = this.store.getAccount();
      let activeProjectId = cur.activeProjectId || "";
      if (projects.length > 0 && (!activeProjectId || !projects.some((p) => p.id === activeProjectId))) {
        activeProjectId = projects[0].id;
      }
      const activeObj = projects.find((p) => p.id === activeProjectId);
      const activeProjectTitle =
        activeObj?.title ||
        (activeProjectId === cur.activeProjectId ? cur.activeProjectTitle : "") ||
        "";

      const state = this.store.updateAccount({
        projects,
        activeProjectId,
        activeProjectTitle,
      });

      return {
        projects: state.account.projects || [],
        activeProjectId: state.account.activeProjectId || "",
        activeProjectTitle: state.account.activeProjectTitle || "",
        state,
      };
    });
  }

  async createProject({ title = "" } = {}) {
    return this.runExclusive(async () => {
      const { page } = await this.ensureStarted();
      const flowUrl = withEnglishLocaleUrl(
        this.store.getState().settings.flowUrl || "https://flow.google.com"
      );
      await this._gotoTarget(page, flowUrl, 30000);
      await page.waitForTimeout(2000);

      const challenge = await this.detectChallengeOrAuthWall(page);
      if (challenge.blocked) {
        this.store.setAuthStatus({ status: challenge.authStatus, notes: challenge.message });
        throw new FlowBrowserError(challenge.code, challenge.message);
      }

      const dismissHomeOverlays = async () => {
        for (const sel of [
          "flow-g1-promo-dialog button.close-button",
          "flow-g1-promo-dialog button[aria-label='Close']",
          "flow-change-log-modal button:has-text('Get started')",
          "flow-change-log-modal button.close-button",
          "flow-change-log-modal button[aria-label='Close']",
          "button:has-text('Got it')",
          "button:has-text('知道了')",
        ]) {
          const overlayBtn = page.locator(sel).first();
          if (await overlayBtn.isVisible().catch(() => false)) {
            await overlayBtn.click({ timeout: 1500 }).catch(() => {});
            await page.waitForTimeout(200);
          }
        }
        const skipBtn = page
          .locator('button, [role="button"]')
          .filter({ hasText: FLOW_SKIP_OVERLAY_RE })
          .first();
        if (await skipBtn.isVisible().catch(() => false)) {
          await skipBtn.click({ timeout: 1500 }).catch(() => {});
          await page.waitForTimeout(250);
        }
      };

      const ensureProjectsTabSelected = async () => {
        const projectsTab = page
          .locator('[role="tab"], button, [role="button"], a')
          .filter({ hasText: FLOW_PROJECTS_TAB_RE })
          .first();
        if (await projectsTab.isVisible().catch(() => false)) {
          const alreadySelected =
            (await projectsTab.getAttribute("aria-selected").catch(() => "")) === "true";
          if (!alreadySelected) {
            await projectsTab.scrollIntoViewIfNeeded().catch(() => {});
            try {
              await projectsTab.click({ timeout: 3000 });
            } catch {
              await dismissHomeOverlays();
              await page.keyboard.press("Escape").catch(() => {});
              await page.waitForTimeout(200);
              await projectsTab.click({ timeout: 3000 }).catch(() => {});
            }
            await page.waitForTimeout(1000);
          }
        }
      };

      await dismissHomeOverlays();

      // If Flow redirected to a landing page CTA, enter the workspace first
      const landingCta = page
        .locator('button:has-text("Create with Flow"), a:has-text("Create with Flow"), button:has-text("Start creating")')
        .first();
      if (await landingCta.isVisible().catch(() => false)) {
        await landingCta.click({ timeout: 4000 }).catch(() => {});
        await page.waitForTimeout(1500);
        await dismissHomeOverlays();
      }

      // Switch to Projects tab first (handles Material icon ligatures like "grid_viewProjects"), then scroll to hydrate cards
      await ensureProjectsTabSelected();
      await page.evaluate(() => window.scrollBy(0, 480)).catch(() => {});
      await page.waitForTimeout(500);

      const NEW_PROJECT_SELECTOR = [
        'button:has-text("New project")',
        'button:has-text("Create project")',
        'button:has-text("Create new project")',
        'button:has-text("新建项目")',
        'button:has-text("创建项目")',
        'a:has-text("New project")',
        'a:has-text("Create project")',
        'a:has-text("新建项目")',
        '[role="button"]:has-text("New project")',
        '[role="button"]:has-text("Create project")',
        '[role="button"]:has-text("新建项目")',
        'button[aria-label*="New project" i]',
        'button[aria-label*="Create project" i]',
        'button[aria-label*="新建项目"]',
      ].join(", ");

      // Match redesigned Flow "+ New project" card even when prefixed by Material icon ligature text (e.g. "addNew project" / "add New project")
      const newProjectCardText = page.getByText(FLOW_NEW_PROJECT_RE).first();

      // If Flow auto-opened an existing project page, click the Flow home/projects link to return to dashboard
      if (/\/project\/[0-9a-f-]{16,}/i.test(page.url())) {
        const hasDirectBtn =
          (await page.locator(NEW_PROJECT_SELECTOR).first().isVisible().catch(() => false)) ||
          (await newProjectCardText.isVisible().catch(() => false));
        if (!hasDirectBtn) {
          const homeLink = page
            .locator('a[href="/"], a[href*="/fx/tools/flow"], button[aria-label*="Projects" i], button[aria-label*="Home" i], a[aria-label*="Flow" i]')
            .first();
          if (await homeLink.isVisible().catch(() => false)) {
            await homeLink.click({ timeout: 4000 }).catch(() => {});
            await page.waitForTimeout(1500);
            await dismissHomeOverlays();
            await ensureProjectsTabSelected();
            await page.evaluate(() => window.scrollBy(0, 480)).catch(() => {});
            await page.waitForTimeout(500);
          }
        }
      }

      const combinedNewProject = page.locator(NEW_PROJECT_SELECTOR).or(newProjectCardText).first();
      await combinedNewProject.waitFor({ state: "visible", timeout: 15000 }).catch(async () => {
        const currentUrl = page.url();
        const visibleBtns = await page
          .evaluate(() =>
            Array.from(document.querySelectorAll("button, a, [role='button'], [role='tab']"))
              .map((el) => (el.textContent || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim())
              .filter(Boolean)
              .slice(-18)
          )
          .catch(() => []);
        throw new FlowBrowserError(
          "UI_DRIFT",
          `未在 Flow 首页找到「New project / 新建项目」按钮（当前页: ${currentUrl}${visibleBtns.length ? `；页面操作项: ${visibleBtns.join(" | ")}` : ""}）。`
        );
      });
      await combinedNewProject.scrollIntoViewIfNeeded().catch(() => {});
      try {
        await combinedNewProject.click({ timeout: 5000 });
      } catch {
        await dismissHomeOverlays();
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(200);
        await combinedNewProject.scrollIntoViewIfNeeded().catch(() => {});
        await combinedNewProject.click({ timeout: 5000 });
      }

      await page.waitForURL(/\/project\/[0-9a-f-]{16,}/i, { timeout: 20000 }).catch(() => {
        throw new FlowBrowserError("UI_DRIFT", "点击新建项目后未跳转到新项目页面。");
      });
      await page.waitForTimeout(2000);

      const urlMatch = page.url().match(/\/project\/([0-9a-f-]{16,})/i);
      const projectId = urlMatch ? urlMatch[1] : "";
      if (!projectId) {
        throw new FlowBrowserError("UI_DRIFT", "无法从新项目 URL 解析项目 ID。");
      }

      let finalTitle = String(title || "").trim();
      const titleInput = page.locator('input[aria-label="Editable text"]').first();
      if (finalTitle && (await titleInput.isVisible().catch(() => false))) {
        await titleInput.click({ timeout: 2000 }).catch(() => {});
        await titleInput.fill(finalTitle).catch(() => {});
        await page.keyboard.press("Enter").catch(() => {});
        await titleInput.blur().catch(() => {});
        await page.waitForTimeout(800);
      } else if (await titleInput.isVisible().catch(() => false)) {
        finalTitle = (await titleInput.inputValue().catch(() => "")).trim();
      }
      if (!finalTitle) {
        finalTitle = `Project ${projectId.slice(0, 8)}`;
      }

      const state = this.store.selectProject(projectId, finalTitle);
      return {
        project: { id: projectId, title: finalTitle },
        activeProjectId: projectId,
        activeProjectTitle: finalTitle,
        projects: state.account.projects || [],
        state,
      };
    });
  }

  async _createMediaRequestContext(page) {
    const effectiveProxy =
      this._activeProxy || resolveProxyServer(this.store.getState().settings.proxyServer || "");
    const userAgent = await page
      .evaluate(() => navigator.userAgent)
      .catch(() => FALLBACK_USER_AGENT);
    const storageState = this.context
      ? await this.context.storageState().catch(() => undefined)
      : undefined;

    return playwrightRequest.newContext({
      proxy: effectiveProxy ? { server: effectiveProxy } : undefined,
      storageState,
      userAgent: normalizeUserAgent(userAgent),
      ignoreHTTPSErrors: false,
    });
  }

  async _downloadWithContext(reqCtx, url, { timeoutMs = 90000, retries = 2 } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const resp = await reqCtx.get(url, { timeout: timeoutMs });
        const status = resp.status();
        const headers = resp.headers();
        const body = await resp.body();
        return { ok: resp.ok(), status, headers, body };
      } catch (err) {
        lastErr = err;
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        }
      }
    }
    throw new FlowBrowserError(
      "DOWNLOAD_FAILED",
      `媒体下载请求失败: ${sanitizeErrorMessage(lastErr?.message || lastErr)}`
    );
  }

  async downloadMedia(page, url, { timeoutMs = 90000, retries = 2 } = {}) {
    const reqCtx = await this._createMediaRequestContext(page);
    try {
      return await this._downloadWithContext(reqCtx, url, { timeoutMs, retries });
    } finally {
      await reqCtx.dispose().catch(() => {});
    }
  }

  async syncProjectMedia({ projectId = "", limit = 30 } = {}) {
    const maxItems = Math.max(1, Math.min(100, Math.round(Number(limit) || 30)));
    return this.runExclusive(async () => {
      const { context, page } = await this.ensureStarted();
      const st = this.store.getState();
      const targetProjectId = String(projectId || st.account.activeProjectId || "").trim();
      if (!targetProjectId) {
        throw new FlowBrowserError("INVALID_ARGUMENT", "当前未选中任何 Flow 项目，请先刷新或新建项目。");
      }

      const flowOrigin = new URL(
        withEnglishLocaleUrl(st.settings.flowUrl || "https://flow.google.com")
      ).origin;
      const projectUrl = `${flowOrigin}/project/${targetProjectId}?hl=en`;

      const rpcUrlToMediaId = new Map();
      const pendingRpcReads = [];
      const onSyncResponse = (res) => {
        try {
          if (!res.url().includes("batchexecute") || res.request().method() !== "POST") return;
          if (pendingRpcReads.length >= 60) return;
          const p = res
            .text()
            .then((txt) => {
              if (!txt || txt.length > 2 * 1024 * 1024) return;
              const extracted = extractMediaIdMapFromBatchExecute(txt, targetProjectId);
              for (const [k, v] of extracted.entries()) {
                if (!rpcUrlToMediaId.has(k)) rpcUrlToMediaId.set(k, v);
              }
            })
            .catch(() => {});
          pendingRpcReads.push(p);
        } catch {
          // non-fatal
        }
      };
      page.on("response", onSyncResponse);

      try {
        this._setSyncProgress({
          active: true,
          stage: "loading",
          current: 0,
          total: 0,
          syncedCount: 0,
          skippedCount: 0,
          failedCount: 0,
          percent: 8,
          message: "正在打开项目页面…",
        });
        await this._gotoTarget(page, projectUrl, 30000);
        await page.waitForTimeout(3500);

        const challenge = await this.detectChallengeOrAuthWall(page);
        if (challenge.blocked) {
          this.store.setAuthStatus({ status: challenge.authStatus, notes: challenge.message });
          throw new FlowBrowserError(challenge.code, challenge.message);
        }

        // Sync project title from editable header if visible
        const titleInput = page.locator('input[aria-label="Editable text"]').first();
        if (await titleInput.isVisible().catch(() => false)) {
          const liveTitle = (await titleInput.inputValue().catch(() => "")).trim();
          if (liveTitle) {
            this.store.selectProject(targetProjectId, liveTitle);
          }
        }

        this._setSyncProgress({
          stage: "scanning",
          percent: 20,
          message: "正在扫描项目中的图片与视频…",
        });

        // Scroll slightly to trigger lazy loading of tiles
        for (let s = 0; s < 3; s++) {
          await page.mouse.wheel(0, 700).catch(() => {});
          await page.waitForTimeout(500);
        }
        await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
        await page.waitForTimeout(500);
        await Promise.allSettled(pendingRpcReads);

        // Collect video URLs via hover on flow-video-tile
        const mediaItems = [];
        const seenUrls = new Set();

        const videoTiles = page.locator("flow-video-tile");
        const vCount = await videoTiles.count().catch(() => 0);
        for (let i = 0; i < Math.min(vCount, maxItems); i++) {
          const tile = videoTiles.nth(i);
          await tile.scrollIntoViewIfNeeded().catch(() => {});
          if (await tile.isVisible().catch(() => false)) {
            await tile.hover({ timeout: 2000 }).catch(() => {});
            let vidMeta = { vidSrc: "", thumbSrc: "", mediaId: "", aspectRatio: "16:9", prompt: "" };
            for (let tick = 0; tick < 6; tick += 1) {
              await page.waitForTimeout(120);
              vidMeta = await tile
                .evaluate((root, projId) => {
                  const excluded = String(projId || "").toLowerCase();
                  const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
                  const pickUuid = (str) => {
                    const ms = String(str || "").match(uuidRe) || [];
                    return ms.find((m) => m.toLowerCase() !== excluded) || "";
                  };
                  let vidSrc = "";
                  for (const el of root.querySelectorAll("video, source")) {
                    const raw = el.currentSrc || el.src || el.getAttribute("src") || "";
                    if (!raw || raw.startsWith("blob:")) continue;
                    try {
                      vidSrc = new URL(raw, location.href).href;
                    } catch {
                      vidSrc = raw;
                    }
                    if (vidSrc) break;
                  }
                  const img = root.querySelector("img");
                  const thumbSrc = img?.currentSrc || img?.src || img?.getAttribute("src") || "";
                  const w = img?.naturalWidth || 0;
                  const h = img?.naturalHeight || 0;
                  const ratio = w > 0 && h > 0 ? (w < h ? "9:16" : "16:9") : "16:9";
                  const alt = (img?.alt || "").trim();
                  const container = root.closest("[data-media-id], [data-id], [role='listitem'], a[href]") || root;
                  const linkHrefs = [
                    root.closest("a[href]")?.getAttribute?.("href") || "",
                    ...Array.from(root.querySelectorAll("a[href]")).map((a) => a.getAttribute("href") || ""),
                  ].join(" ");
                  let ngUuid = "";
                  try {
                    const ctx = root.__ngContext__ || container.__ngContext__;
                    if (Array.isArray(ctx)) {
                      const scanNg = (val, depth) => {
                        if (ngUuid || !val || depth > 2) return;
                        if (typeof val === "string") {
                          const u = pickUuid(val);
                          if (u) ngUuid = u;
                          return;
                        }
                        if (Array.isArray(val)) {
                          for (let k = 0; k < Math.min(val.length, 60) && !ngUuid; k += 1) {
                            scanNg(val[k], depth + 1);
                          }
                        } else if (typeof val === "object" && !(val instanceof Node)) {
                          const keys = Object.keys(val);
                          for (let k = 0; k < Math.min(keys.length, 30) && !ngUuid; k += 1) {
                            const key = keys[k];
                            if (/id|media|name|url|src|asset|clip/i.test(key)) {
                              scanNg(val[key], depth + 1);
                            }
                          }
                        }
                      };
                      scanNg(ctx, 0);
                    }
                  } catch {
                    // ignore Angular internals
                  }
                  const mediaId =
                    pickUuid(vidSrc) ||
                    pickUuid(thumbSrc) ||
                    pickUuid(linkHrefs) ||
                    pickUuid(container.getAttribute?.("data-media-id")) ||
                    pickUuid(container.getAttribute?.("data-id")) ||
                    ngUuid ||
                    pickUuid(root.outerHTML?.slice(0, 6000));
                  return {
                    vidSrc,
                    thumbSrc,
                    mediaId,
                    aspectRatio: ratio,
                    prompt: alt && !/^generated (image|video)/i.test(alt) ? alt : "",
                  };
                }, targetProjectId)
                .catch(() => ({ vidSrc: "", thumbSrc: "", mediaId: "", aspectRatio: "16:9", prompt: "" }));
              if (vidMeta.vidSrc) break;
            }
            if (vidMeta.vidSrc && !seenUrls.has(vidMeta.vidSrc)) {
              seenUrls.add(vidMeta.vidSrc);
              mediaItems.push({
                mode: "video",
                url: vidMeta.vidSrc,
                thumbSrc: vidMeta.thumbSrc,
                mediaId: vidMeta.mediaId,
                aspectRatio: vidMeta.aspectRatio,
                prompt: vidMeta.prompt,
              });
            }
          }
        }

        // Wait for any hover-triggered batchexecute RPCs (e.g. video mediaId <-> URL resolution)
        await Promise.allSettled(pendingRpcReads);

        // Collect image URLs (excluding video tile thumbnails & icons)
        const imgList = await page
          .evaluate((projId) => {
            const excluded = String(projId || "").toLowerCase();
            const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
            const pickUuid = (str) => {
              const ms = String(str || "").match(uuidRe) || [];
              return ms.find((m) => m.toLowerCase() !== excluded) || "";
            };
            const out = [];
            const imgs = Array.from(document.querySelectorAll("img"));
            for (const img of imgs) {
              if (img.closest("flow-video-tile")) continue;
              const raw = img.currentSrc || img.src || img.getAttribute("src") || "";
              if (!raw) continue;
              if (
                raw.includes("zero_states") ||
                raw.includes("googleusercontent.com/ogw") ||
                raw.includes("googleusercontent.com/a/") ||
                raw.includes("gstatic.com")
              ) {
                continue;
              }
              const w = img.naturalWidth || 0;
              const h = img.naturalHeight || 0;
              if (w < 128 || h < 128) continue;
              let absUrl = raw;
              try {
                absUrl = new URL(raw, location.href).href;
              } catch {
                // keep raw
              }
              const ratio = w === h ? "1:1" : w > h ? "16:9" : "9:16";
              const alt = (img.alt || "").trim();
              const tile =
                img.closest("flow-image-tile, [data-media-id], [data-id], [role='listitem']") ||
                img.parentElement;
              const mediaId =
                pickUuid(absUrl) ||
                pickUuid(tile?.getAttribute?.("data-media-id")) ||
                pickUuid(tile?.getAttribute?.("data-id")) ||
                pickUuid(tile?.outerHTML?.slice(0, 4000));
              out.push({
                url: absUrl,
                mediaId,
                aspectRatio: ratio,
                prompt: alt && !/^generated image/i.test(alt) ? alt : "",
              });
            }
            return out;
          }, targetProjectId)
          .catch(() => []);

        for (const item of imgList) {
          if (mediaItems.length >= maxItems) break;
          if (!seenUrls.has(item.url)) {
            seenUrls.add(item.url);
            mediaItems.push({ mode: "image", ...item });
          }
        }

        const outputDir = this.store.getState().outputDir || this.store.defaultOutputDir;
        fs.mkdirSync(outputDir, { recursive: true });

        // Map existing local outputs (both content hashes and live mediaIds) for fast pre-download dedup & mediaId backfill
        const existingByContentHash = new Map();
        const existingLiveMediaIds = new Set();
        const existingJobs = this.store.getState().jobs || [];
        for (const j of existingJobs) {
          const outs = Array.isArray(j.outputs) ? j.outputs : [];
          let hasAnyLiveOutput = false;
          const liveOutputIdxSet = new Set();
          for (let oi = 0; oi < outs.length; oi += 1) {
            const p = outs[oi]?.path;
            if (!p) continue;
            try {
              if (fs.existsSync(p)) {
                hasAnyLiveOutput = true;
                liveOutputIdxSet.add(oi);
                const buf = fs.readFileSync(p);
                if (buf.length > 0) {
                  const h = crypto.createHash("sha256").update(buf).digest("hex");
                  if (!existingByContentHash.has(h)) {
                    existingByContentHash.set(h, { jobId: j.id, outputIdx: oi });
                  }
                }
              }
            } catch {
              // ignore unreadable files
            }
          }
          const mids = Array.isArray(j.mediaIds) ? j.mediaIds : [];
          if (mids.length > 0 && hasAnyLiveOutput) {
            if (mids.length === outs.length) {
              for (let mi = 0; mi < mids.length; mi += 1) {
                if (mids[mi] && liveOutputIdxSet.has(mi)) {
                  existingLiveMediaIds.add(String(mids[mi]).toLowerCase());
                }
              }
            } else {
              for (const mid of mids) {
                if (mid) existingLiveMediaIds.add(String(mid).toLowerCase());
              }
            }
          }
        }

        let syncedCount = 0;
        let skippedCount = 0;
        let failedCount = 0;

        const pendingDownloads = [];
        for (const item of mediaItems) {
          const stableUrl = normalizeMediaUrlForSyncKey(item.url);
          const stableThumbUrl = item.thumbSrc ? normalizeMediaUrlForSyncKey(item.thumbSrc) : "";
          const resolvedMediaId =
            item.mediaId ||
            rpcUrlToMediaId.get(stableUrl) ||
            (stableThumbUrl ? rpcUrlToMediaId.get(stableThumbUrl) : "") ||
            extractUuidFromText(item.url, targetProjectId) ||
            "";

          // Fast path 1: already stored locally with this exact Flow mediaId -> skip network download completely
          if (resolvedMediaId && existingLiveMediaIds.has(resolvedMediaId.toLowerCase())) {
            skippedCount += 1;
            continue;
          }

          // Fast path 2: already synced by URL hash -> backfill mediaId if needed & skip download
          const urlHash = crypto.createHash("sha256").update(stableUrl).digest("hex").slice(0, 12);
          const rawUrlHash = crypto.createHash("sha256").update(item.url).digest("hex").slice(0, 12);
          const existingSynced =
            this.store.getSyncedJobByKey(urlHash) || this.store.getSyncedJobByKey(rawUrlHash);
          if (existingSynced) {
            if (resolvedMediaId) {
              this.store.attachJobMediaId(existingSynced.id, resolvedMediaId);
              existingLiveMediaIds.add(resolvedMediaId.toLowerCase());
            }
            skippedCount += 1;
            continue;
          }

          pendingDownloads.push({ item, resolvedMediaId });
        }

        // Reuse ONE proxy/cookie-aware Playwright RequestContext and download with bounded concurrency (4)
        const totalFound = mediaItems.length;
        let processedCount = skippedCount;
        const updateDownloadProgress = () => {
          const pct =
            totalFound > 0
              ? Math.min(96, 28 + Math.round((processedCount / totalFound) * 68))
              : 96;
          this._setSyncProgress({
            stage: "downloading",
            current: processedCount,
            total: totalFound,
            syncedCount,
            skippedCount,
            failedCount,
            percent: pct,
            message: `正在同步素材 (${processedCount}/${totalFound})…`,
          });
        };
        updateDownloadProgress();

        if (pendingDownloads.length > 0) {
          const SYNC_DOWNLOAD_CONCURRENCY = 4;
          const sharedReqCtx = await this._createMediaRequestContext(page);
          let cursor = 0;
          const worker = async () => {
            while (cursor < pendingDownloads.length) {
              const idx = cursor;
              cursor += 1;
              const { item, resolvedMediaId } = pendingDownloads[idx];
              try {
                const resp = await this._downloadWithContext(sharedReqCtx, item.url, {
                  timeoutMs: 45000,
                  retries: 1,
                });
                if (!resp.ok) {
                  failedCount += 1;
                  continue;
                }
                const ct = (resp.headers["content-type"] || "").toLowerCase();
                if (ct.includes("text/html") || ct.includes("application/json")) {
                  failedCount += 1;
                  continue;
                }
                const body = resp.body;
                if (!body || body.length === 0) {
                  failedCount += 1;
                  continue;
                }

                // Deduplicate by exact file content hash AND backfill mediaId onto matched local jobs
                const fullContentHash = crypto.createHash("sha256").update(body).digest("hex");
                const contentKey = fullContentHash.slice(0, 12);
                const matchedLocal = existingByContentHash.get(fullContentHash);
                const matchedSynced = this.store.getSyncedJobByKey(contentKey);
                if (matchedLocal || matchedSynced) {
                  if (resolvedMediaId) {
                    if (matchedLocal) {
                      this.store.attachJobMediaId(
                        matchedLocal.jobId,
                        resolvedMediaId,
                        matchedLocal.outputIdx
                      );
                    }
                    if (matchedSynced) {
                      this.store.attachJobMediaId(matchedSynced.id, resolvedMediaId);
                    }
                    existingLiveMediaIds.add(resolvedMediaId.toLowerCase());
                  }
                  skippedCount += 1;
                  continue;
                }

                // Reserve hash synchronously before writing to prevent concurrent duplicate writes
                existingByContentHash.set(fullContentHash, { jobId: `sync_${contentKey}`, outputIdx: 0 });

                let ext = item.mode === "video" ? ".mp4" : ".png";
                if (ct.includes("image/webp")) ext = ".webp";
                else if (ct.includes("image/jpeg") || ct.includes("image/jpg")) ext = ".jpg";
                else if (ct.includes("image/gif")) ext = ".gif";
                else if (ct.includes("image/png")) ext = ".png";
                else if (ct.includes("video/webm")) ext = ".webm";
                else if (ct.includes("video/quicktime")) ext = ".mov";
                else if (ct.includes("video/mp4")) ext = ".mp4";

                const shortProj = targetProjectId.slice(0, 8);
                const destPath = path.join(outputDir, `sync_${shortProj}_${contentKey}${ext}`);
                fs.writeFileSync(destPath, body);

                const syncedMediaIds = resolvedMediaId ? [resolvedMediaId] : [];
                const upserted = this.store.upsertSyncedMediaJob({
                  syncKey: contentKey,
                  projectId: targetProjectId,
                  mode: item.mode,
                  outputPath: destPath,
                  prompt: item.prompt,
                  aspectRatio: item.aspectRatio,
                  mediaIds: syncedMediaIds,
                });
                existingByContentHash.set(fullContentHash, { jobId: upserted.job.id, outputIdx: 0 });
                if (resolvedMediaId) {
                  existingLiveMediaIds.add(resolvedMediaId.toLowerCase());
                }
                syncedCount += 1;
              } catch {
                failedCount += 1;
              } finally {
                processedCount += 1;
                updateDownloadProgress();
              }
            }
          };

          try {
            const workerCount = Math.min(SYNC_DOWNLOAD_CONCURRENCY, pendingDownloads.length);
            await Promise.all(Array.from({ length: workerCount }, () => worker()));
          } finally {
            await sharedReqCtx.dispose().catch(() => {});
          }
        }

        // Release heavy project page media decoders after sync completes
        await page.goto("about:blank", { waitUntil: "domcontentloaded", timeout: 5000 }).catch(() => {});

        this._setSyncProgress({
          active: false,
          stage: "done",
          current: totalFound,
          total: totalFound,
          syncedCount,
          skippedCount,
          failedCount,
          percent: 100,
          message: "",
        });

        return {
          projectId: targetProjectId,
          totalFound: mediaItems.length,
          syncedCount,
          skippedCount,
          failedCount,
          state: this.store.getState(),
        };
      } finally {
        page.off("response", onSyncResponse);
        this._setSyncProgress({ active: false });
      }
    });
  }

  async _deleteMediaTileViaUi(page, mediaId) {
    const cleanId = String(mediaId || "").trim();
    if (!cleanId) return { ok: false, found: false, error: "empty_media_id" };

    const markTileById = async () =>
      page
        .evaluate((targetId) => {
          for (const old of document.querySelectorAll("[data-gf-del-target]")) {
            old.removeAttribute("data-gf-del-target");
          }
          const lower = targetId.toLowerCase();
          const candidates = Array.from(
            document.querySelectorAll(
              "flow-image-tile, flow-video-tile, [data-media-id], [data-id], [role='listitem']"
            )
          );
          for (const el of candidates) {
            const attrMatch =
              String(el.getAttribute("data-media-id") || "").toLowerCase().includes(lower) ||
              String(el.getAttribute("data-id") || "").toLowerCase().includes(lower);
            let mediaMatch = false;
            if (!attrMatch) {
              for (const m of el.querySelectorAll("img, video, source, a")) {
                const val =
                  m.currentSrc ||
                  m.src ||
                  m.href ||
                  m.getAttribute("src") ||
                  m.getAttribute("href") ||
                  "";
                if (val.toLowerCase().includes(lower)) {
                  mediaMatch = true;
                  break;
                }
              }
            }
            const htmlMatch =
              !attrMatch && !mediaMatch && (el.outerHTML || "").toLowerCase().includes(lower);
            if (attrMatch || mediaMatch || htmlMatch) {
              el.setAttribute("data-gf-del-target", "1");
              return true;
            }
          }
          return false;
        }, cleanId)
        .catch(() => false);

    let found = await markTileById();
    if (!found) {
      // Scroll through the project grid to locate lazy-loaded tiles
      for (let s = 0; s < 4 && !found; s += 1) {
        await page.mouse.wheel(0, 900).catch(() => {});
        await page.waitForTimeout(450);
        found = await markTileById();
      }
    }
    if (!found) {
      // Video tiles lazily attach <video src> on hover; probe visible video tiles briefly
      const vTiles = page.locator("flow-video-tile");
      const vCount = await vTiles.count().catch(() => 0);
      for (let i = 0; i < Math.min(vCount, 12) && !found; i += 1) {
        const vt = vTiles.nth(i);
        await vt.scrollIntoViewIfNeeded().catch(() => {});
        if (await vt.isVisible().catch(() => false)) {
          await vt.hover({ timeout: 1500 }).catch(() => {});
          await page.waitForTimeout(350);
          found = await markTileById();
        }
      }
    }

    if (!found) {
      return { ok: false, found: false, error: "tile_not_found_in_dom" };
    }

    const tile = page.locator('[data-gf-del-target="1"]').first();
    const rpcResponses = [];
    const onDeleteResp = (res) => {
      try {
        if (!res.url().includes("batchexecute") || res.request().method() !== "POST") return;
        const p = res
          .text()
          .then((text) => ({
            httpStatus: res.status(),
            ok: res.ok(),
            ...parseBatchExecuteResponse(text),
          }))
          .catch(() => null);
        rpcResponses.push(p);
      } catch {
        // ignore
      }
    };
    page.on("response", onDeleteResp);

    try {
      await tile.scrollIntoViewIfNeeded().catch(() => {});
      await tile.hover({ timeout: 2500 }).catch(() => {});
      await page.waitForTimeout(300);

      // Try direct delete button inside tile first, otherwise open overflow menu (more_vert)
      const directDeleteBtn = tile
        .locator(
          'button[aria-label*="Delete" i], button[title*="Delete" i], button:has(mat-icon:text-is("delete")), button:has(mat-icon:text-is("delete_outline"))'
        )
        .first();
      let triggered = false;
      if (await directDeleteBtn.isVisible().catch(() => false)) {
        await directDeleteBtn.click({ timeout: 2500 });
        triggered = true;
      } else {
        const moreBtn = tile
          .locator(
            'button[aria-label*="More" i], button[aria-haspopup="menu"], button:has(mat-icon:text-is("more_vert")), button:has(mat-icon:text-is("more_horiz"))'
          )
          .first();
        if (await moreBtn.isVisible().catch(() => false)) {
          await moreBtn.click({ timeout: 2500 });
          await page.waitForTimeout(350);
          const deleteMenuItem = page
            .locator(
              '[role="menuitem"]:has-text("Move to trash"), [role="menuitem"]:has-text("Delete"), [role="menuitem"]:has-text("Remove"), .mat-mdc-menu-panel button:has-text("Move to trash"), .mat-mdc-menu-panel button:has-text("Delete"), .cdk-overlay-pane button:has-text("Move to trash"), .cdk-overlay-pane button:has-text("Delete"), .cdk-overlay-pane [role="menuitem"]:has(mat-icon:text-is("delete")), .cdk-overlay-pane [role="menuitem"]:has(mat-icon:text-is("delete_outline"))'
            )
            .first();
          if (await deleteMenuItem.isVisible().catch(() => false)) {
            await deleteMenuItem.click({ timeout: 2500 });
            triggered = true;
          }
        }
      }

      if (!triggered) {
        await page.keyboard.press("Escape").catch(() => {});
        return { ok: false, found: true, error: "delete_menu_not_found" };
      }

      // Confirm deletion dialog if Flow shows one
      await page.waitForTimeout(400);
      const confirmBtn = page
        .locator(
          '[role="dialog"] button:has-text("Move to trash"), [role="dialog"] button:has-text("Delete"), [role="alertdialog"] button:has-text("Delete"), mat-dialog-container button:has-text("Move to trash"), mat-dialog-container button:has-text("Delete"), [role="dialog"] button:has-text("Confirm"), [role="dialog"] button:has-text("Remove"), mat-dialog-container button:has-text("Confirm")'
        )
        .first();
      if (await confirmBtn.isVisible().catch(() => false)) {
        await confirmBtn.click({ timeout: 2500 });
      }

      // Wait for tile removal and RPC settlement
      const deadline = Date.now() + 4500;
      let detached = false;
      while (Date.now() < deadline) {
        const stillExists = await markTileById();
        if (!stillExists) {
          detached = true;
          break;
        }
        await page.waitForTimeout(300);
      }

      const settledRpcs = (await Promise.all(rpcResponses)).filter(Boolean);
      for (const r of settledRpcs) {
        const err = getBatchExecuteRpcError(r);
        if (err) {
          return { ok: false, found: true, error: `Flow 网页删除 RPC 失败：${err}` };
        }
      }

      if (detached) {
        return { ok: true, found: true, method: "ui" };
      }
      return { ok: false, found: true, error: "点击网页删除后素材仍存在于项目中" };
    } finally {
      page.off("response", onDeleteResp);
      await page
        .evaluate(() => {
          for (const old of document.querySelectorAll("[data-gf-del-target]")) {
            old.removeAttribute("data-gf-del-target");
          }
        })
        .catch(() => {});
    }
  }

  async deleteProjectMedia({ projectId = "", mediaIds = [] } = {}) {
    const account = this.store.getAccount();
    const targetProjectId = String(projectId || account.activeProjectId || "").trim();
    const uniqueIds = [
      ...new Set(
        (Array.isArray(mediaIds) ? mediaIds : [])
          .map((id) => String(id || "").trim())
          .filter((id) => UUID_RE.test(id) && id !== targetProjectId)
      ),
    ];
    if (!targetProjectId || uniqueIds.length === 0) {
      return {
        ok: true,
        attempted: false,
        deletedCount: 0,
        projectId: targetProjectId,
        mediaIds: [],
        reason: uniqueIds.length === 0 ? "no_remote_media_id" : "no_project_id",
      };
    }

    return this.runExclusive(async () => {
      const { page } = await this.ensureStarted();
      const flowOrigin = new URL(
        withEnglishLocaleUrl(this.store.getState().settings.flowUrl || "https://flow.google.com")
      ).origin;
      const projectUrl = `${flowOrigin}/project/${targetProjectId}?hl=en`;
      if (!page.url().includes(`/project/${targetProjectId}`)) {
        await this._gotoTarget(page, projectUrl, 30000);
        await page.waitForTimeout(2200);
      }

      const authCheck = await this.detectChallengeOrAuthWall(page);
      if (authCheck.blocked) {
        return {
          ok: false,
          attempted: true,
          deletedCount: 0,
          code: authCheck.code,
          error: authCheck.message,
        };
      }

      const deletedIds = [];
      const fallbackIds = [];
      const uiErrors = [];

      // 1. Prefer real Flow web UI delete (sends Flow's live RPC and verifies tile removal)
      for (const id of uniqueIds) {
        const uiRes = await this._deleteMediaTileViaUi(page, id).catch((err) => ({
          ok: false,
          found: false,
          error: err?.message || String(err),
        }));
        if (uiRes.ok) {
          deletedIds.push(id);
        } else {
          fallbackIds.push(id);
          if (uiRes.error && uiRes.error !== "tile_not_found_in_dom") {
            uiErrors.push(uiRes.error);
          }
        }
      }

      // 2. Fallback to pGCYOe RPC for any IDs not currently mounted in DOM, with strict RPC error checking
      if (fallbackIds.length > 0) {
        const entries = fallbackIds.map((id) => [id, null, null, [null, null, 1], targetProjectId]);
        const res = await this.callBatchExecute(
          page,
          "pGCYOe",
          [entries, [["metadata.archived"]]],
          { sourcePath: `/project/${targetProjectId}` }
        ).catch((err) => ({ ok: false, httpStatus: 0, errors: [err?.message || String(err)], frames: [] }));

        const rpcErr = getBatchExecuteRpcError(res, "pGCYOe");
        if (rpcErr) {
          const detail = uiErrors.length > 0 ? `${uiErrors[0]}；回退 RPC (pGCYOe) ${rpcErr}` : `远端删除 RPC (pGCYOe) 失败：${rpcErr}`;
          return {
            ok: false,
            attempted: true,
            deletedCount: deletedIds.length,
            projectId: targetProjectId,
            mediaIds: deletedIds,
            error: detail,
          };
        }
        deletedIds.push(...fallbackIds);
      }

      return {
        ok: deletedIds.length > 0,
        attempted: true,
        deletedCount: deletedIds.length,
        projectId: targetProjectId,
        mediaIds: deletedIds,
      };
    });
  }

  async deleteProjectMediaByContent({ projectId = "", filePath = "", mode = "video" } = {}) {
    const account = this.store.getAccount();
    const targetProjectId = String(projectId || account.activeProjectId || "").trim();
    if (!targetProjectId) {
      return {
        ok: true,
        attempted: false,
        deletedCount: 0,
        projectId: "",
        mediaIds: [],
        reason: "no_project_id",
      };
    }
    if (!filePath || !fs.existsSync(filePath)) {
      return {
        ok: true,
        attempted: false,
        deletedCount: 0,
        projectId: targetProjectId,
        mediaIds: [],
        reason: "no_remote_media_id",
      };
    }

    let targetHash = "";
    try {
      const localBuf = fs.readFileSync(filePath);
      if (localBuf.length > 0) {
        targetHash = crypto.createHash("sha256").update(localBuf).digest("hex");
      }
    } catch {
      // unreadable local file
    }
    if (!targetHash) {
      return {
        ok: true,
        attempted: false,
        deletedCount: 0,
        projectId: targetProjectId,
        mediaIds: [],
        reason: "no_remote_media_id",
      };
    }

    return this.runExclusive(async () => {
      const { page } = await this.ensureStarted();
      const flowOrigin = new URL(
        withEnglishLocaleUrl(this.store.getState().settings.flowUrl || "https://flow.google.com")
      ).origin;
      const projectUrl = `${flowOrigin}/project/${targetProjectId}?hl=en`;

      const rpcUrlToMediaId = new Map();
      const pendingRpcReads = [];
      const onResp = (res) => {
        try {
          if (!res.url().includes("batchexecute") || res.request().method() !== "POST") return;
          if (pendingRpcReads.length >= 60) return;
          const p = res
            .text()
            .then((txt) => {
              if (!txt || txt.length > 2 * 1024 * 1024) return;
              const extracted = extractMediaIdMapFromBatchExecute(txt, targetProjectId);
              for (const [k, v] of extracted.entries()) {
                if (!rpcUrlToMediaId.has(k)) rpcUrlToMediaId.set(k, v);
              }
            })
            .catch(() => {});
          pendingRpcReads.push(p);
        } catch {
          // ignore
        }
      };
      page.on("response", onResp);

      try {
        await this._gotoTarget(page, projectUrl, 30000);
        await page.waitForTimeout(2500);

        const authCheck = await this.detectChallengeOrAuthWall(page);
        if (authCheck.blocked) {
          return {
            ok: false,
            attempted: true,
            deletedCount: 0,
            code: authCheck.code,
            error: authCheck.message,
          };
        }

        for (let s = 0; s < 3; s += 1) {
          await page.mouse.wheel(0, 750).catch(() => {});
          await page.waitForTimeout(400);
        }
        await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
        await page.waitForTimeout(400);

        const candidates = [];
        const seen = new Set();

        if (mode === "video") {
          const videoTiles = page.locator("flow-video-tile");
          const vCount = await videoTiles.count().catch(() => 0);
          for (let i = 0; i < Math.min(vCount, 30); i += 1) {
            const tile = videoTiles.nth(i);
            await tile.scrollIntoViewIfNeeded().catch(() => {});
            if (!(await tile.isVisible().catch(() => false))) continue;
            await tile.hover({ timeout: 1800 }).catch(() => {});
            let info = { vidSrc: "", thumbSrc: "", mediaId: "" };
            for (let tick = 0; tick < 6; tick += 1) {
              await page.waitForTimeout(120);
              info = await tile
                .evaluate((root, projId) => {
                  const excluded = String(projId || "").toLowerCase();
                  const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
                  const pickUuid = (str) => {
                    const ms = String(str || "").match(uuidRe) || [];
                    return ms.find((m) => m.toLowerCase() !== excluded) || "";
                  };
                  let vidSrc = "";
                  for (const el of root.querySelectorAll("video, source")) {
                    const raw = el.currentSrc || el.src || el.getAttribute("src") || "";
                    if (!raw || raw.startsWith("blob:")) continue;
                    try {
                      vidSrc = new URL(raw, location.href).href;
                    } catch {
                      vidSrc = raw;
                    }
                    if (vidSrc) break;
                  }
                  const img = root.querySelector("img");
                  const thumbSrc = img?.currentSrc || img?.src || img?.getAttribute("src") || "";
                  const container =
                    root.closest("[data-media-id], [data-id], [role='listitem'], a[href]") || root;
                  const mediaId =
                    pickUuid(vidSrc) ||
                    pickUuid(thumbSrc) ||
                    pickUuid(container.getAttribute?.("data-media-id")) ||
                    pickUuid(container.getAttribute?.("data-id")) ||
                    pickUuid(root.outerHTML?.slice(0, 6000));
                  return { vidSrc, thumbSrc, mediaId };
                }, targetProjectId)
                .catch(() => ({ vidSrc: "", thumbSrc: "", mediaId: "" }));
              if (info.vidSrc) break;
            }
            if (info.vidSrc && !seen.has(info.vidSrc)) {
              seen.add(info.vidSrc);
              candidates.push({
                tileIndex: i,
                url: info.vidSrc,
                thumbSrc: info.thumbSrc,
                mediaId: info.mediaId,
              });
            }
          }
        } else {
          const imgs = await page
            .evaluate((projId) => {
              const excluded = String(projId || "").toLowerCase();
              const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
              const pickUuid = (str) => {
                const ms = String(str || "").match(uuidRe) || [];
                return ms.find((m) => m.toLowerCase() !== excluded) || "";
              };
              const list = [];
              const nodes = Array.from(document.querySelectorAll("img"));
              for (const img of nodes) {
                if (img.closest("flow-video-tile")) continue;
                const raw = img.currentSrc || img.src || img.getAttribute("src") || "";
                if (
                  !raw ||
                  raw.includes("zero_states") ||
                  raw.includes("googleusercontent.com/ogw") ||
                  raw.includes("googleusercontent.com/a/") ||
                  raw.includes("gstatic.com")
                ) {
                  continue;
                }
                if ((img.naturalWidth || 0) < 128 || (img.naturalHeight || 0) < 128) continue;
                let absUrl = raw;
                try {
                  absUrl = new URL(raw, location.href).href;
                } catch {
                  // keep raw
                }
                const tile =
                  img.closest("flow-image-tile, [data-media-id], [data-id], [role='listitem']") ||
                  img.parentElement;
                const mediaId =
                  pickUuid(absUrl) ||
                  pickUuid(tile?.getAttribute?.("data-media-id")) ||
                  pickUuid(tile?.getAttribute?.("data-id")) ||
                  pickUuid(tile?.outerHTML?.slice(0, 4000));
                list.push({ url: absUrl, mediaId });
              }
              return list;
            }, targetProjectId)
            .catch(() => []);
          for (const item of imgs) {
            if (item.url && !seen.has(item.url)) {
              seen.add(item.url);
              candidates.push(item);
            }
          }
        }

        await Promise.allSettled(pendingRpcReads);

        // Find exact SHA-256 match against the local file
        let matched = null;
        if (candidates.length > 0) {
          const sharedReqCtx = await this._createMediaRequestContext(page);
          let cursor = 0;
          const worker = async () => {
            while (!matched && cursor < candidates.length) {
              const idx = cursor;
              cursor += 1;
              const c = candidates[idx];
              try {
                const resp = await this._downloadWithContext(sharedReqCtx, c.url, {
                  timeoutMs: 30000,
                  retries: 0,
                });
                if (!resp.ok || !resp.body || resp.body.length === 0) continue;
                const h = crypto.createHash("sha256").update(resp.body).digest("hex");
                if (h === targetHash) {
                  const stableUrl = normalizeMediaUrlForSyncKey(c.url);
                  const stableThumb = c.thumbSrc ? normalizeMediaUrlForSyncKey(c.thumbSrc) : "";
                  const resolvedId =
                    c.mediaId ||
                    rpcUrlToMediaId.get(stableUrl) ||
                    (stableThumb ? rpcUrlToMediaId.get(stableThumb) : "") ||
                    extractUuidFromText(c.url, targetProjectId) ||
                    "";
                  matched = { ...c, resolvedId };
                  return;
                }
              } catch {
                // skip candidate
              }
            }
          };
          try {
            const count = Math.min(4, candidates.length);
            await Promise.all(Array.from({ length: count }, () => worker()));
          } finally {
            await sharedReqCtx.dispose().catch(() => {});
          }
        }

        if (!matched) {
          return {
            ok: true,
            attempted: true,
            deletedCount: 0,
            projectId: targetProjectId,
            mediaIds: [],
            reason: "not_found_on_remote",
          };
        }

        // 1. If we resolved a mediaId, try UI delete by ID then pGCYOe fallback
        if (matched.resolvedId) {
          const uiRes = await this._deleteMediaTileViaUi(page, matched.resolvedId).catch(() => ({
            ok: false,
          }));
          if (uiRes.ok) {
            return {
              ok: true,
              attempted: true,
              deletedCount: 1,
              projectId: targetProjectId,
              mediaIds: [matched.resolvedId],
              matchedBy: "sha256",
            };
          }
          const entries = [[matched.resolvedId, null, null, [null, null, 1], targetProjectId]];
          const rpcRes = await this.callBatchExecute(
            page,
            "pGCYOe",
            [entries, [["metadata.archived"]]],
            { sourcePath: `/project/${targetProjectId}` }
          ).catch(() => null);
          const rpcErr = getBatchExecuteRpcError(rpcRes, "pGCYOe");
          if (!rpcErr) {
            return {
              ok: true,
              attempted: true,
              deletedCount: 1,
              projectId: targetProjectId,
              mediaIds: [matched.resolvedId],
              matchedBy: "sha256",
            };
          }
        }

        // 2. Direct DOM UI delete on the matched tile (works even if tile exposes no UUID!)
        const targetTile =
          mode === "video" && typeof matched.tileIndex === "number"
            ? page.locator("flow-video-tile").nth(matched.tileIndex)
            : page.locator(`img[src="${matched.url.replace(/"/g, '\\"')}"]`).first().locator("xpath=ancestor::*[self::flow-image-tile or @role='listitem'][1]");

        if (await targetTile.isVisible().catch(() => false)) {
          await targetTile.scrollIntoViewIfNeeded().catch(() => {});
          await targetTile.hover({ timeout: 2500 }).catch(() => {});
          await page.waitForTimeout(300);
          const moreBtn = targetTile
            .locator(
              'button[aria-label*="More" i], button[aria-haspopup="menu"], button:has(mat-icon:text-is("more_vert")), button:has(mat-icon:text-is("more_horiz"))'
            )
            .first();
          if (await moreBtn.isVisible().catch(() => false)) {
            await moreBtn.click({ timeout: 2500 });
            await page.waitForTimeout(350);
            const deleteMenuItem = page
              .locator(
                '[role="menuitem"]:has-text("Move to trash"), [role="menuitem"]:has-text("Delete"), [role="menuitem"]:has-text("Remove"), .mat-mdc-menu-panel button:has-text("Move to trash"), .mat-mdc-menu-panel button:has-text("Delete"), .cdk-overlay-pane button:has-text("Move to trash"), .cdk-overlay-pane button:has-text("Delete")'
              )
              .first();
            if (await deleteMenuItem.isVisible().catch(() => false)) {
              await deleteMenuItem.click({ timeout: 2500 });
              await page.waitForTimeout(450);
              const confirmBtn = page
                .locator(
                  '[role="dialog"] button:has-text("Move to trash"), [role="dialog"] button:has-text("Delete"), [role="alertdialog"] button:has-text("Delete"), mat-dialog-container button:has-text("Move to trash"), mat-dialog-container button:has-text("Delete"), [role="dialog"] button:has-text("Confirm")'
                )
                .first();
              if (await confirmBtn.isVisible().catch(() => false)) {
                await confirmBtn.click({ timeout: 2500 });
              }
              await page.waitForTimeout(1000);
              return {
                ok: true,
                attempted: true,
                deletedCount: 1,
                projectId: targetProjectId,
                mediaIds: matched.resolvedId ? [matched.resolvedId] : [],
                matchedBy: "sha256-ui",
              };
            }
          }
        }

        return {
          ok: false,
          attempted: true,
          deletedCount: 0,
          projectId: targetProjectId,
          mediaIds: [],
          error: "已匹配到远端素材，但未能触发网页端删除按钮。",
        };
      } finally {
        page.off("response", onResp);
      }
    });
  }

  async openLoginWindow(targetUrl) {
    return this.runExclusive(async () => {
      if (this._loginProc && this._loginProc.exitCode === null) {
        return {
          ok: true,
          alreadyOpen: true,
          pid: this._loginProc.pid,
          message:
            "独立 Chrome 登录窗口已打开，请在窗口中完成 Google Flow 登录后关闭窗口，然后点击「检测会话」。",
        };
      }

      // Detect graphical display on Linux before releasing headless instance
      const env = { ...process.env };
      if (process.platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
        let detectedDisplay = "";
        let detectedWayland = "";
        try {
          const xEntries = fs.readdirSync("/tmp/.X11-unix").filter((f) => /^X\d+$/.test(f));
          if (xEntries.length > 0) {
            xEntries.sort();
            detectedDisplay = `:${xEntries[0].slice(1)}`;
          }
        } catch {
          // no X11 sockets
        }
        if (!detectedDisplay && env.XDG_RUNTIME_DIR) {
          try {
            const wEntries = fs
              .readdirSync(env.XDG_RUNTIME_DIR)
              .filter((f) => /^wayland-\d+$/.test(f));
            if (wEntries.length > 0) {
              wEntries.sort();
              detectedWayland = wEntries[0];
            }
          } catch {
            // no Wayland sockets
          }
        }
        if (detectedDisplay) {
          env.DISPLAY = detectedDisplay;
        } else if (detectedWayland) {
          env.WAYLAND_DISPLAY = detectedWayland;
        } else {
          throw new FlowBrowserError(
            "NO_DISPLAY",
            "当前服务器未检测到图形桌面环境（无 DISPLAY / WAYLAND_DISPLAY），无法弹出可视化 Chrome 窗口；请在带桌面/VNC 的环境使用，或改用 Cookie 导入。"
          );
        }
      }

      // Close headless browser cleanly so SingletonLock is released for the visible window
      await this.close();
      fs.mkdirSync(this.profileDir, { recursive: true });
      const lockCheck = cleanupStaleSingletonLock(this.profileDir);
      if (!lockCheck.cleaned && lockCheck.reason === "alive") {
        throw new FlowBrowserError(
          "BROWSER_LOCKED",
          `Chrome profile 正在被另一进程 (PID ${lockCheck.pid}) 占用，请先关闭该窗口后重试。`
        );
      }

      const customChromePath = normalizeExecutablePathInput(
        this.store.getState().settings.chromeExecutablePath || ""
      );
      const chromePath = findChromeExecutable({ customPath: customChromePath });
      const settingsProxy = this.store.getState().settings.proxyServer || "";
      const effectiveProxy = resolveProxyServer(settingsProxy);
      const flowUrl = withEnglishLocaleUrl(
        targetUrl || this.store.getState().settings.flowUrl || "https://flow.google.com"
      );

      const args = [
        `--user-data-dir=${this.profileDir}`,
        "--window-size=1200,820",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-blink-features=AutomationControlled",
        "--lang=en-US",
        ...(effectiveProxy ? [`--proxy-server=${effectiveProxy}`] : []),
        flowUrl,
      ];

      const proc = spawn(chromePath, args, {
        env,
        stdio: "ignore",
        detached: false,
      });
      this._loginProc = proc;
      proc.once("exit", () => {
        if (this._loginProc === proc) {
          this._loginProc = null;
        }
      });

      return {
        ok: true,
        alreadyOpen: false,
        pid: proc.pid,
        profileDir: this.profileDir,
        url: flowUrl,
        message:
          "已启动独立 Chrome 登录窗口。请在窗口内完成 Google Flow 登录后关闭该窗口，然后点击「检测会话」即可长期保活。",
      };
    });
  }
}

export function resolveEffectiveBrowserMode(
  requestedMode,
  { platform = process.platform, env = process.env } = {}
) {
  if (requestedMode !== "headed") {
    return "headless";
  }
  if (platform === "linux" && !env?.DISPLAY && !env?.WAYLAND_DISPLAY) {
    return "headless";
  }
  return "headed";
}

export function buildChromeLaunchArgs({
  browserMode = "headless",
  profileDir,
  port,
  viewport = VIEWPORT,
  proxyServer = "",
  platform = process.platform,
} = {}) {
  const isHeaded = browserMode === "headed";
  const baseArgs = [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    `--window-size=${viewport.width},${viewport.height}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--mute-audio",
    "--disable-component-update",
    "--disable-sync",
    "--disable-session-crashed-bubble",
    "--disable-blink-features=AutomationControlled",
    "--lang=en-US",
  ];

  if (isHeaded) {
    return [
      ...baseArgs,
      "--start-minimized",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      ...(platform === "linux" ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
      ...(proxyServer ? [`--proxy-server=${proxyServer}`] : []),
      "about:blank",
    ];
  }

  return [
    "--headless=new",
    ...baseArgs,
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--renderer-process-limit=2",
    "--num-raster-threads=1",
    "--disable-extensions",
    ...(proxyServer ? [`--proxy-server=${proxyServer}`] : []),
    "about:blank",
  ];
}

export function normalizeMediaUrlForSyncKey(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ""));
    return `${u.origin}${u.pathname}`;
  } catch {
    return String(rawUrl || "").split("?")[0];
  }
}

function summarizeQueue(jobs = []) {
  return {
    total: jobs.length,
    queued: jobs.filter((j) => j.status === "queued").length,
    running: jobs.filter((j) => j.status === "running").length,
    completed: jobs.filter((j) => j.status === "completed").length,
    failed: jobs.filter((j) => j.status === "failed").length,
    cancelled: jobs.filter((j) => j.status === "cancelled").length,
  };
}
