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

export function sanitizeErrorMessage(msg = "") {
  let text = String(msg || "");
  const callLogIdx = text.indexOf("Call log:");
  if (callLogIdx !== -1) {
    text = text.slice(0, callLogIdx).trim();
  }
  text = text
    .replace(/(cookie|authorization|x-goog-api-key)\s*:\s*[^\r\n]+/gi, "$1: [REDACTED]")
    .replace(/\b(__Secure-[A-Z0-9_-]+|OSID|SID|HSID|SSID|APISID|SAPISID|SIDCC|NID)=[^;\s]+/gi, "$1=[REDACTED]");
  return text.slice(0, 400).trim() || "请求失败";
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

export function extractProjectsFromUpteDb(data) {
  const projects = [];
  const seen = new Set();

  const walk = (node) => {
    if (!Array.isArray(node)) return;
    if (typeof node[0] === "string" && UUID_RE.test(node[0])) {
      const id = node[0];
      if (!seen.has(id)) {
        seen.add(id);
        const titleCandidate = node.find(
          (item, idx) => idx > 0 && typeof item === "string" && item.trim() && !UUID_RE.test(item)
        );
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

export function extractGenerationMedia(data) {
  const mediaIds = new Set();
  const urls = new Set();
  const publicErrors = [...extractPublicErrors(data)];

  const walk = (node) => {
    if (typeof node === "string") {
      if (UUID_RE.test(node)) {
        mediaIds.add(node);
      } else if (
        /^https:\/\/(flow-content\.google|lh\d+\.googleusercontent\.com|storage\.googleapis\.com|flow\.google\.com\/asb)\//i.test(
          node
        )
      ) {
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
  let statusCode = null;

  const walk = (node) => {
    if (typeof node === "string") {
      if (UUID_RE.test(node)) mediaIds.add(node);
      if (
        /^https:\/\/(flow-content\.google|lh\d+\.googleusercontent\.com|storage\.googleapis\.com|flow\.google\.com\/asb)\//i.test(
          node
        )
      ) {
        urls.add(node);
      }
      return;
    }
    if (Array.isArray(node)) {
      // Often status tuple is [mediaId, statusCode, ...] or [..., 3, ...]
      if (typeof node[0] === "string" && UUID_RE.test(node[0]) && typeof node[1] === "number") {
        statusCode = node[1];
      } else if (
        statusCode === null &&
        node.length >= 2 &&
        typeof node[0] === "number" &&
        [1, 2, 3, 4, 5].includes(node[0]) &&
        node.some((x) => typeof x === "string" && UUID_RE.test(x))
      ) {
        statusCode = node[0];
      }
      for (const item of node) walk(item);
    }
  };

  walk(data);

  // Fallback status code scan if urls already arrived
  if (statusCode === null && urls.size > 0) {
    statusCode = 3;
  }

  return {
    statusCode,
    done: statusCode === 3 || urls.size > 0,
    failed: publicErrors.length > 0 || (statusCode !== null && statusCode >= 4),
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

function findChromeExecutable() {
  if (process.env.GOOGLE_FLOW_CHROME_PATH && fs.existsSync(process.env.GOOGLE_FLOW_CHROME_PATH)) {
    return process.env.GOOGLE_FLOW_CHROME_PATH;
  }

  const candidates = [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "microsoft-edge",
  ];
  for (const bin of candidates) {
    try {
      const resolved = execFileSync("which", [bin], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (resolved && fs.existsSync(resolved)) {
        return resolved;
      }
    } catch {
      // ignore
    }
  }

  const pwCache = path.join(os.homedir(), ".cache", "ms-playwright");
  if (fs.existsSync(pwCache)) {
    const dirs = fs
      .readdirSync(pwCache)
      .filter((d) => d.startsWith("chromium-"))
      .sort()
      .reverse();
    for (const d of dirs) {
      const p1 = path.join(pwCache, d, "chrome-linux64", "chrome");
      const p2 = path.join(pwCache, d, "chrome-linux", "chrome");
      if (fs.existsSync(p1)) return p1;
      if (fs.existsSync(p2)) return p2;
    }
  }

  throw new FlowBrowserError(
    "BROWSER_NOT_FOUND",
    "未找到可用的 Chrome/Chromium 可执行文件。请安装 Chrome 或设置环境变量 GOOGLE_FLOW_CHROME_PATH。"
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

function normalizePlaywrightCookie(c) {
  const name = String(c.name || "").trim();
  const value = String(c.value ?? "");
  if (!name) return null;

  let domain = String(c.domain || "").trim();
  const pathVal = String(c.path || "/").trim() || "/";
  if (!domain) {
    domain = ".google.com";
  }

  const secure =
    c.secure !== undefined
      ? Boolean(c.secure)
      : name.startsWith("__Secure-") || name.startsWith("__Host-");
  const sameSite = normalizeSameSite(c.sameSite);
  const effectiveSecure = sameSite === "None" ? true : secure;

  const out = {
    name,
    value,
    domain,
    path: pathVal,
    httpOnly: Boolean(c.httpOnly),
    secure: effectiveSecure,
    sameSite,
  };

  if (name.startsWith("__Host-")) {
    const cleanHost = domain.replace(/^\./, "") || "labs.google";
    delete out.domain;
    delete out.path;
    out.url = `https://${cleanHost}/`;
    out.secure = true;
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

export function parseCookiesInput(rawText) {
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
    const cookies = list.map(normalizePlaywrightCookie).filter(Boolean);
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
      const [domain, , pathVal, secureStr, expStr, name] = parts;
      const value = parts.slice(6).join("\t");
      const c = normalizePlaywrightCookie({
        domain: domain.trim(),
        path: pathVal.trim(),
        secure: secureStr.trim().toUpperCase() === "TRUE",
        httpOnly: httpOnlyFlag,
        expires: Number(expStr.trim()),
        name: name.trim(),
        value,
      });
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
    if (name === "OSID" || name === "__Secure-OSID") {
      domain = "flow.google.com";
    } else if (name === "_ga" || name.startsWith("_ga_")) {
      domain = ".flow.google.com";
    }

    const needsNone =
      name.startsWith("__Secure-3P") || name === "__Secure-OSID" || name === "NID";

    const c = normalizePlaywrightCookie({
      name,
      value,
      domain,
      path: "/",
      httpOnly: false,
      secure:
        name.startsWith("__Secure-") ||
        name.startsWith("__Host-") ||
        needsNone ||
        name === "SSID" ||
        name === "SAPISID" ||
        name === "OSID",
      sameSite: needsNone ? "None" : "Lax",
    });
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
  constructor(store, { idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS } = {}) {
    this.store = store;
    this.profileDir = path.join(store.dataDir, "chrome-profile");
    this.idleTimeoutMs = idleTimeoutMs;
    this.chromeProc = null;
    this.browser = null;
    this.context = null;
    this.page = null;
    this.cdpPort = null;
    this._activeProxy = "";
    this._starting = null;
    this._mutex = Promise.resolve();
    this._idleTimer = null;
    this._busyCount = 0;
  }

  isRunning() {
    return Boolean(this.browser && this.page && !this.page.isClosed());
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
    const settingsProxy = this.store.getState().settings.proxyServer || "";
    const effectiveProxy = resolveProxyServer(settingsProxy);

    if (this.isRunning() && this._activeProxy !== effectiveProxy) {
      await this.close();
    }

    if (this.isRunning()) {
      return { context: this.context, page: this.page };
    }
    if (this._starting) {
      return this._starting;
    }
    this._starting = this._launch(effectiveProxy).finally(() => {
      this._starting = null;
    });
    return this._starting;
  }

  async _launch(effectiveProxy = "") {
    fs.mkdirSync(this.profileDir, { recursive: true });
    const lockCheck = cleanupStaleSingletonLock(this.profileDir);
    if (!lockCheck.cleaned && lockCheck.reason === "alive") {
      throw new FlowBrowserError(
        "BROWSER_LOCKED",
        `Chrome profile 正在被另一进程 (PID ${lockCheck.pid}) 占用，请稍后重试或先关闭该进程。`
      );
    }

    const chromePath = findChromeExecutable();
    const port = await findFreePort();

    const args = [
      "--headless=new",
      `--user-data-dir=${this.profileDir}`,
      `--remote-debugging-port=${port}`,
      `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-blink-features=AutomationControlled",
      "--lang=en-US",
      ...(effectiveProxy ? [`--proxy-server=${effectiveProxy}`] : []),
      "about:blank",
    ];

    const proc = spawn(chromePath, args, {
      stdio: "ignore",
      detached: false,
    });
    this.chromeProc = proc;
    this.cdpPort = port;
    this._activeProxy = effectiveProxy;

    proc.on("exit", () => {
      if (this.chromeProc === proc) {
        this.chromeProc = null;
        this.browser = null;
        this.context = null;
        this.page = null;
        this.cdpPort = null;
      }
    });

    const versionInfo = await waitForCdp(port, 15000);
    const normalizedUa = normalizeUserAgent(versionInfo?.["User-Agent"] || "");

    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    this.browser = browser;

    const contexts = browser.contexts();
    const context = contexts[0] || (await browser.newContext({ viewport: VIEWPORT }));
    const pages = context.pages();
    const page = pages[0] || (await context.newPage());
    await page.setViewportSize(VIEWPORT);

    try {
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setUserAgentOverride", {
        userAgent: normalizedUa,
        acceptLanguage: "en-US,en;q=0.9",
        platform: "Linux x86_64",
      });
    } catch {
      // non-fatal if CDP UA override fails
    }

    this.context = context;
    this.page = page;
    return { context, page };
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
      const reason = navError?.message || `无法访问目标页面 (${currentUrl || "blank"})`;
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

  async detectChallengeOrAuthWall(page) {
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
      return {
        blocked: true,
        code: "AUTH_REQUIRED",
        authStatus: "logged_out",
        url,
        title,
        message: "当前页面显示未登录 Google Flow，请从本地浏览器导入最新 Cookie。",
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
    const wiz = await this.readWizGlobalData(page);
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
    try {
      const avatarSrc = await page
        .evaluate(() => {
          const img =
            document.querySelector('a[aria-label*="Google Account"] img, button[aria-label*="Google Account"] img, img[src*="googleusercontent.com/ogw"], img[src*="googleusercontent.com/a/"]');
          return img?.currentSrc || img?.src || "";
        })
        .catch(() => "");
      if (avatarSrc && /^https:\/\//i.test(avatarSrc)) {
        const avResp = await this.downloadMedia(page, avatarSrc, { timeoutMs: 12000, retries: 0 }).catch(() => null);
        if (avResp?.ok && avResp.body && avResp.body.length > 0 && avResp.body.length <= 128 * 1024) {
          const ct = (avResp.headers?.["content-type"] || "image/png").split(";")[0].trim();
          if (ct.startsWith("image/")) {
            avatarDataUrl = `data:${ct};base64,${avResp.body.toString("base64")}`;
          }
        }
      }
    } catch {
      // non-fatal
    }

    let activeProjectId = currentAccount.activeProjectId || "";
    if (projects.length > 0 && (!activeProjectId || !projects.some((p) => p.id === activeProjectId))) {
      activeProjectId = projects[0].id;
    }
    const activeProject = projects.find((p) => p.id === activeProjectId);
    const activeProjectTitle = activeProject?.title || currentAccount.activeProjectTitle || "";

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
      const { page } = await this.ensureStarted();
      const baseUrl = withEnglishLocaleUrl(
        this.store.getState().settings.flowUrl || "https://flow.google.com"
      );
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

  async importCookiesAndVerify(rawText, targetUrl) {
    const cookies = parseCookiesInput(rawText);
    return this.runExclusive(async () => {
      const { context, page } = await this.ensureStarted();
      await context.clearCookies().catch(() => {});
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
            errors.push(err?.message || "invalid cookie");
          }
        }
      }

      if (importedCount === 0) {
        throw new FlowBrowserError(
          "INVALID_ARGUMENT",
          `未能导入任何 Cookie（${errors[0] || "格式不兼容"}）。`
        );
      }

      const flowUrl = withEnglishLocaleUrl(
        targetUrl || this.store.getState().settings.flowUrl || "https://flow.google.com"
      );
      await this._gotoTarget(page, flowUrl, 30000);
      await page.waitForTimeout(2000);
      const result = await this.inspectAuth(page);

      return {
        importedCount,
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

      if (projects.length === 0) {
        projects = await page
          .evaluate(() => {
            const links = Array.from(document.querySelectorAll('a[href*="/project/"]'));
            const out = [];
            const seen = new Set();
            for (const a of links) {
              const href = a.getAttribute("href") || "";
              const m = href.match(/\/project\/([0-9a-f-]{16,})/i);
              if (!m || seen.has(m[1])) continue;
              seen.add(m[1]);
              const card = a.closest("article, div, li") || a.parentElement;
              const titleText =
                (a.getAttribute("aria-label") && a.getAttribute("aria-label") !== "Open project"
                  ? a.getAttribute("aria-label")
                  : "") ||
                (card?.innerText || "").split("\n").map((s) => s.trim()).find((s) => s && !/^(edit|delete|more_vert)$/i.test(s)) ||
                "";
              out.push({ id: m[1], title: titleText.slice(0, 80) });
            }
            return out;
          })
          .catch(() => []);
      }

      const cur = this.store.getAccount();
      let activeProjectId = cur.activeProjectId || "";
      if (projects.length > 0 && (!activeProjectId || !projects.some((p) => p.id === activeProjectId))) {
        activeProjectId = projects[0].id;
      }
      const activeObj = projects.find((p) => p.id === activeProjectId);
      const activeProjectTitle = activeObj?.title || cur.activeProjectTitle || "";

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

      const newBtn = page
        .locator('button:has-text("New project"), button[aria-label*="New project" i], a:has-text("New project")')
        .first();
      await newBtn.waitFor({ state: "visible", timeout: 10000 }).catch(() => {
        throw new FlowBrowserError("UI_DRIFT", "未在 Flow 首页找到「New project」按钮。");
      });
      await newBtn.click({ timeout: 5000 });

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

  async downloadMedia(page, url, { timeoutMs = 90000, retries = 2 } = {}) {
    const effectiveProxy = this._activeProxy || resolveProxyServer(this.store.getState().settings.proxyServer || "");
    const userAgent = await page.evaluate(() => navigator.userAgent).catch(() => FALLBACK_USER_AGENT);
    const storageState = this.context
      ? await this.context.storageState().catch(() => undefined)
      : undefined;

    const reqCtx = await playwrightRequest.newContext({
      proxy: effectiveProxy ? { server: effectiveProxy } : undefined,
      storageState,
      userAgent: normalizeUserAgent(userAgent),
      ignoreHTTPSErrors: false,
    });

    let lastErr = null;
    try {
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

      // Scroll slightly to trigger lazy loading of tiles
      for (let s = 0; s < 3; s++) {
        await page.mouse.wheel(0, 700).catch(() => {});
        await page.waitForTimeout(500);
      }
      await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
      await page.waitForTimeout(500);

      // Collect video URLs via hover on flow-video-tile
      const mediaItems = [];
      const seenUrls = new Set();

      const videoTiles = page.locator("flow-video-tile");
      const vCount = await videoTiles.count().catch(() => 0);
      for (let i = 0; i < Math.min(vCount, maxItems); i++) {
        const tile = videoTiles.nth(i);
        if (await tile.isVisible().catch(() => false)) {
          await tile.hover({ timeout: 2000 }).catch(() => {});
          await page.waitForTimeout(700);
          const vidSrc = await tile
            .locator("video, video source")
            .first()
            .evaluate((el) => {
              const raw = el.currentSrc || el.src || el.getAttribute("src") || "";
              if (!raw) return "";
              try {
                return new URL(raw, location.href).href;
              } catch {
                return raw;
              }
            })
            .catch(() => "");
          if (vidSrc && !seenUrls.has(vidSrc)) {
            seenUrls.add(vidSrc);
            mediaItems.push({ mode: "video", url: vidSrc, aspectRatio: "16:9", prompt: "" });
          }
        }
      }

      // Collect image URLs (excluding video tile thumbnails & icons)
      const imgList = await page
        .evaluate(() => {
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
            out.push({
              url: absUrl,
              aspectRatio: ratio,
              prompt: alt && !/^generated image/i.test(alt) ? alt : "",
            });
          }
          return out;
        })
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

      let syncedCount = 0;
      let skippedCount = 0;
      let failedCount = 0;

      for (const item of mediaItems) {
        const hash = crypto.createHash("sha256").update(item.url).digest("hex").slice(0, 12);
        const existing = this.store.getSyncedJobByKey(hash);
        if (existing) {
          skippedCount += 1;
          continue;
        }
        try {
          const resp = await this.downloadMedia(page, item.url, { timeoutMs: 60000, retries: 1 });
          if (!resp.ok) {
            failedCount += 1;
            continue;
          }
          const ct = (resp.headers["content-type"] || "").toLowerCase();
          const body = resp.body;
          if (!body || body.length === 0) {
            failedCount += 1;
            continue;
          }
          let ext = item.mode === "video" ? ".mp4" : ".png";
          if (ct.includes("image/webp")) ext = ".webp";
          else if (ct.includes("image/jpeg") || ct.includes("image/jpg")) ext = ".jpg";
          else if (ct.includes("image/png")) ext = ".png";
          else if (ct.includes("video/webm")) ext = ".webm";
          else if (ct.includes("video/mp4")) ext = ".mp4";

          const shortProj = targetProjectId.slice(0, 8);
          const destPath = path.join(outputDir, `sync_${shortProj}_${hash}${ext}`);
          fs.writeFileSync(destPath, body);

          this.store.upsertSyncedMediaJob({
            syncKey: hash,
            projectId: targetProjectId,
            mode: item.mode,
            outputPath: destPath,
            prompt: item.prompt,
            aspectRatio: item.aspectRatio,
          });
          syncedCount += 1;
        } catch {
          failedCount += 1;
        }
      }

      return {
        projectId: targetProjectId,
        totalFound: mediaItems.length,
        syncedCount,
        skippedCount,
        failedCount,
        state: this.store.getState(),
      };
    });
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
