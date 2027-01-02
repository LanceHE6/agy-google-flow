#!/usr/bin/env node
/**
 * Google Flow Studio — Pure Node.js Colab MCP Server.
 *
 * Protocol-compatible local WebSocket MCP proxy for Google Colab's native
 * browser MCP frontend (`#mcpProxyToken=...&mcpProxyPort=...`, subprotocol `mcp`),
 * with zero Python/uv dependencies and sub-200ms cold startup.
 *
 * Defaults `open_colab_browser_connection` to Google Flow Studio's L4-GPU-preconfigured
 * `colab/google_flow_worker.ipynb` instead of Colab's blank CPU `/notebooks/empty.ipynb`.
 */

import crypto from "node:crypto";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { WebSocketServer } from "ws";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

export const COLAB_REPO_BLOB_BASE_URL =
  "https://colab.research.google.com/github/LanceHE6/agy-google-flow/blob/main/colab";

export const DEFAULT_COLAB_GPU_PRIORITY = Object.freeze(["G4", "A100", "L4", "T4"]);

export const COLAB_NOTEBOOK_URLS_BY_GPU = Object.freeze({
  G4: `${COLAB_REPO_BLOB_BASE_URL}/google_flow_worker_g4.ipynb`,
  A100: `${COLAB_REPO_BLOB_BASE_URL}/google_flow_worker_a100.ipynb`,
  L4: `${COLAB_REPO_BLOB_BASE_URL}/google_flow_worker.ipynb`,
  T4: `${COLAB_REPO_BLOB_BASE_URL}/google_flow_worker_t4.ipynb`,
});

export const DEFAULT_COLAB_NOTEBOOK_URL =
  String(process.env.GOOGLE_FLOW_COLAB_NOTEBOOK_URL || "").trim() ||
  COLAB_NOTEBOOK_URLS_BY_GPU.L4;

export const ALLOWED_COLAB_ORIGINS = new Set([
  "https://colab.research.google.com",
  "https://colab.google.com",
]);

export const ALLOWED_COLAB_HOSTS = new Set([
  "colab.research.google.com",
  "colab.google.com",
]);

export const OPEN_COLAB_TOOL_NAME = "open_colab_browser_connection";
export const RUN_CELL_ASYNC_TOOL_NAME = "run_code_cell_async";
export const GET_ASYNC_CELL_TASK_TOOL_NAME = "get_async_cell_task";
export const RELEASE_COLAB_RUNTIME_TOOL_NAME = "release_colab_runtime";
export const COLAB_UNASSIGN_PYTHON_CODE = [
  "try:",
  "    from google.colab import runtime as _agy_colab_rt",
  '    print("[ColabMCP] Releasing current Colab runtime via unassign()...")',
  "    _agy_colab_rt.unassign()",
  '    print("[ColabMCP] Runtime unassign() completed.")',
  "except Exception as _agy_rt_err:",
  '    print(f"[ColabMCP] Runtime unassign() skipped/error: {_agy_rt_err}")',
].join("\n");
const UI_CONNECTION_TIMEOUT_MS = 60_000;
const DEFAULT_RELEASE_TIMEOUT_MS = 10_000;
const MIN_RELEASE_TIMEOUT_MS = 1_000;
const MAX_RELEASE_TIMEOUT_MS = 30_000;
const DEFAULT_POST_UNASSIGN_DELAY_MS = 1_500;
const MAX_POST_UNASSIGN_DELAY_MS = 10_000;
const DELETE_TEMP_CELL_TIMEOUT_MS = 2_000;
const LIST_TOOLS_TIMEOUT_MS = 5_000;
const DEFAULT_ASYNC_INITIAL_WAIT_MS = 3_000;
const MAX_ASYNC_INITIAL_WAIT_MS = 15_000;
const DEFAULT_ASYNC_TIMEOUT_MS = 20 * 60_000;
const MAX_ASYNC_TIMEOUT_MS = 60 * 60_000;
const DEFAULT_WATCH_POLL_INTERVAL_MS = 2_000;
const MIN_WATCH_POLL_INTERVAL_MS = 200;
const MAX_TASK_OUTPUT_CHARS = 12_000;
const MAX_RETAINED_TASKS = 32;
const THIS_FILE_PATH = fileURLToPath(import.meta.url);

function timingSafeEqualStr(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function normalizeColabGpuType(gpuType = "") {
  const clean = String(gpuType || "").trim().toUpperCase().replace(/\s+/g, " ");
  if (!clean) return "";
  if (/(?:^|[^A-Z0-9])(?:G4|RTX\s+PRO\s+6000)(?:$|[^A-Z0-9])/.test(clean)) return "G4";
  if (/(?:^|[^A-Z0-9])A100(?:$|[^A-Z0-9])/.test(clean)) return "A100";
  if (/(?:^|[^A-Z0-9])L4(?:$|[^A-Z0-9])/.test(clean)) return "L4";
  if (/(?:^|[^A-Z0-9])T4(?:$|[^A-Z0-9])/.test(clean)) return "T4";
  throw new Error(`Unsupported gpu_type: "${gpuType}". Supported values: G4, A100, L4, T4.`);
}

export function resolveColabGpuNotebookUrl(gpuType = "L4") {
  const normalized = normalizeColabGpuType(gpuType) || "L4";
  return COLAB_NOTEBOOK_URLS_BY_GPU[normalized];
}

export function buildColabFallbackCandidates(
  allowedGpus = ["L4", "T4"],
  configuredColabUrl = "",
  defaultPriority = DEFAULT_COLAB_GPU_PRIORITY
) {
  const customUrl = String(configuredColabUrl || "").trim();
  if (customUrl) {
    return [{ gpuType: "CUSTOM", notebookUrl: customUrl }];
  }
  const normalizedAllowed = Array.isArray(allowedGpus)
    ? allowedGpus.map((g) => String(g || "").trim()).filter(Boolean)
    : [];
  const hasExplicitAllowlist = normalizedAllowed.length > 0;

  // List order of `allowedGpus` directly defines GPU startup priority;
  // when left empty (unrestricted), fall back to `defaultPriority`.
  const sourceOrder = hasExplicitAllowlist
    ? normalizedAllowed
    : Array.isArray(defaultPriority) && defaultPriority.length > 0
      ? defaultPriority
      : DEFAULT_COLAB_GPU_PRIORITY;

  const candidates = [];
  const seen = new Set();
  for (const rawTier of sourceOrder) {
    let tier;
    try {
      tier = normalizeColabGpuType(rawTier);
    } catch {
      continue;
    }
    if (!tier || seen.has(tier)) continue;
    seen.add(tier);
    candidates.push({
      gpuType: tier,
      notebookUrl: COLAB_NOTEBOOK_URLS_BY_GPU[tier],
    });
  }
  // Never silently fall back to L4 when the user explicitly configured an allowlist
  // that excludes all built-in Colab GPU tiers (e.g. ["H100"] or ["RTX 4090"]).
  if (candidates.length === 0 && !hasExplicitAllowlist) {
    candidates.push({
      gpuType: "L4",
      notebookUrl: DEFAULT_COLAB_NOTEBOOK_URL,
    });
  }
  return candidates;
}

export function resolveColabNotebookUrl(notebookUrl = "", gpuType = "") {
  const explicitUrl = String(notebookUrl || "").trim();
  const normalizedGpu = gpuType ? normalizeColabGpuType(gpuType) : "";
  const candidate =
    explicitUrl ||
    (normalizedGpu ? COLAB_NOTEBOOK_URLS_BY_GPU[normalizedGpu] : DEFAULT_COLAB_NOTEBOOK_URL);
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(
      "notebook_url must be a valid https://colab.research.google.com/... or https://colab.google.com/... URL"
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || !ALLOWED_COLAB_HOSTS.has(host)) {
    throw new Error(
      "notebook_url must be an https://colab.research.google.com/... or https://colab.google.com/... URL"
    );
  }
  parsed.hash = "";
  return parsed.toString();
}

export function openUrlInSystemBrowser(url) {
  const platform = process.platform;
  let cmd;
  let args;
  if (platform === "darwin") {
    cmd = "open";
    args = [url];
  } else if (platform === "win32") {
    // Use rundll32 url.dll,FileProtocolHandler to avoid cmd.exe '&' fragment/metacharacter splitting
    cmd = "rundll32";
    args = ["url.dll,FileProtocolHandler", url];
  } else {
    cmd = "xdg-open";
    args = [url];
  }
  const child = spawn(cmd, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => {});
  child.unref();
}

/**
 * MCP Client Transport backed by an accepted WebSocket connection from Google Colab's frontend.
 */
class ColabWebSocketClientTransport {
  constructor(ws) {
    this.ws = ws;
    this.onmessage = undefined;
    this.onerror = undefined;
    this.onclose = undefined;
    this._closed = false;
  }

  async start() {
    this.ws.on("message", (raw) => {
      try {
        const text = typeof raw === "string" ? raw : raw.toString("utf8");
        const msg = JSON.parse(text);
        if (typeof this.onmessage === "function") {
          this.onmessage(msg);
        }
      } catch (err) {
        if (typeof this.onerror === "function") {
          this.onerror(err instanceof Error ? err : new Error(String(err)));
        }
      }
    });

    this.ws.on("error", (err) => {
      if (typeof this.onerror === "function") {
        this.onerror(err instanceof Error ? err : new Error(String(err)));
      }
    });

    this.ws.on("close", () => {
      if (this._closed) return;
      this._closed = true;
      if (typeof this.onclose === "function") {
        this.onclose();
      }
    });
  }

  async send(message) {
    if (this._closed || this.ws.readyState !== 1) {
      throw new Error("Colab WebSocket is not open");
    }
    const payload = JSON.stringify(message);
    await new Promise((resolve, reject) => {
      this.ws.send(payload, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    try {
      this.ws.close(1000, "Closed");
    } catch {
      // ignore
    }
    if (typeof this.onclose === "function") {
      this.onclose();
    }
  }
}

/**
 * Localhost WebSocket server that accepts a single authenticated Google Colab frontend
 * connection and attaches an MCP Client to proxy notebook tools.
 */
export class ColabWebSocketBridge {
  constructor({ host = "localhost", onStateChange = null, onHttpRequest = null } = {}) {
    this.host = host;
    this.onStateChange = typeof onStateChange === "function" ? onStateChange : null;
    this.onHttpRequest = typeof onHttpRequest === "function" ? onHttpRequest : null;
    this.token = crypto.randomBytes(16).toString("base64url");
    this.port = 0;
    this.httpServer = null;
    this.wss = null;
    this.activeWs = null;
    this.proxyClient = null;
    this.connectingPromise = null;
    this._waiters = new Set();
  }

  isConnected() {
    return Boolean(this.activeWs && this.activeWs.readyState === 1 && this.proxyClient);
  }

  _notifyWaiters() {
    for (const cb of [...this._waiters]) {
      try {
        cb();
      } catch {
        // ignore
      }
    }
  }

  _notifyStateChange() {
    if (this.onStateChange) {
      try {
        this.onStateChange(this.isConnected());
      } catch {
        // ignore
      }
    }
  }

  _isAuthorizedRequest(req) {
    try {
      const urlObj = new URL(req.url || "/", `http://${this.host}:${this.port || 80}`);
      const queryToken = urlObj.searchParams.get("access_token");
      if (queryToken && timingSafeEqualStr(this.token, queryToken)) {
        return true;
      }
    } catch {
      // ignore malformed URL
    }

    const authHeader = String(req.headers.authorization || "").trim();
    if (authHeader) {
      const parts = authHeader.split(/\s+/);
      if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
        if (timingSafeEqualStr(this.token, parts[1])) {
          return true;
        }
      }
    }
    return false;
  }

  async start() {
    if (this.httpServer) return this.port;

    this.httpServer = http.createServer((req, res) => {
      if (this.onHttpRequest) {
        try {
          const handled = this.onHttpRequest(req, res);
          if (handled) return;
        } catch (err) {
          if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
          }
          return;
        }
      }
      res.writeHead(426, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Upgrade Required");
    });

    this.wss = new WebSocketServer({
      noServer: true,
      handleProtocols: (protocols) => (protocols.has("mcp") ? "mcp" : false),
    });

    this.httpServer.on("upgrade", (req, socket, head) => {
      const origin = String(req.headers.origin || "").trim();
      if (!ALLOWED_COLAB_ORIGINS.has(origin)) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      if (!this._isAuthorizedRequest(req)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit("connection", ws, req);
      });
    });

    this.wss.on("connection", (ws) => {
      if (this.activeWs && this.activeWs.readyState === 1) {
        ws.close(1013, "Server is busy");
        return;
      }

      this.activeWs = ws;
      const transport = new ColabWebSocketClientTransport(ws);
      const client = new Client(
        { name: "google-flow-colab-proxy", version: "1.4.3" },
        { capabilities: {} }
      );

      const cleanup = () => {
        if (this.activeWs === ws) {
          this.activeWs = null;
        }
        if (this.proxyClient === client) {
          this.proxyClient = null;
        }
        this._notifyStateChange();
      };

      ws.once("close", cleanup);

      this.connectingPromise = client
        .connect(transport)
        .then(() => {
          if (this.activeWs === ws && ws.readyState === 1) {
            this.proxyClient = client;
            this._notifyWaiters();
            this._notifyStateChange();
          } else {
            client.close().catch(() => {});
          }
        })
        .catch(() => {
          cleanup();
          try {
            ws.close(1011, "MCP handshake failed");
          } catch {
            // ignore
          }
        })
        .finally(() => {
          this.connectingPromise = null;
        });
    });

    await new Promise((resolve, reject) => {
      this.httpServer.once("error", reject);
      this.httpServer.listen(0, this.host, () => {
        this.httpServer.off("error", reject);
        resolve();
      });
    });

    const addr = this.httpServer.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind Colab WebSocket bridge");
    }
    this.port = addr.port;
    return this.port;
  }

  buildConnectionUrl(notebookUrl = "", gpuType = "") {
    const baseUrl = resolveColabNotebookUrl(notebookUrl, gpuType);
    return `${baseUrl}#mcpProxyToken=${encodeURIComponent(this.token)}&mcpProxyPort=${this.port}`;
  }

  async disconnectActiveClient(reason = "Reconnecting to another Colab notebook") {
    // Rotate token first so the previous browser tab cannot steal the slot during reconnect.
    this.token = crypto.randomBytes(16).toString("base64url");
    const client = this.proxyClient;
    const ws = this.activeWs;
    this.proxyClient = null;
    this.activeWs = null;
    if (client) {
      await client.close().catch(() => {});
    }
    if (ws) {
      try {
        ws.close(1000, reason);
      } catch {
        // ignore
      }
    }
    this._notifyStateChange();
  }

  async waitForConnection(timeoutMs = UI_CONNECTION_TIMEOUT_MS) {
    if (this.isConnected()) return true;
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this._waiters.delete(onCheck);
        resolve(ok);
      };
      const onCheck = () => {
        if (this.isConnected()) done(true);
      };
      const timer = setTimeout(() => done(this.isConnected()), Math.max(0, timeoutMs));
      this._waiters.add(onCheck);
      onCheck();
    });
  }

  async close() {
    const client = this.proxyClient;
    this.proxyClient = null;
    if (client) {
      await client.close().catch(() => {});
    }
    if (this.activeWs) {
      try {
        this.activeWs.close(1000, "Server shutting down");
      } catch {
        // ignore
      }
      this.activeWs = null;
    }
    if (this.wss) {
      await new Promise((resolve) => this.wss.close(() => resolve()));
      this.wss = null;
    }
    if (this.httpServer) {
      await new Promise((resolve) => this.httpServer.close(() => resolve()));
      this.httpServer = null;
    }
    this.port = 0;
  }
}

function truncateOutput(text, maxChars = MAX_TASK_OUTPUT_CHARS) {
  const s = String(text ?? "");
  if (s.length <= maxChars) return s;
  return `...[truncated ${s.length - maxChars} chars]...\n${s.slice(-maxChars)}`;
}

function flattenCellOutputs(outputs) {
  if (!Array.isArray(outputs)) return "";
  const chunks = [];
  for (const out of outputs) {
    if (!out || typeof out !== "object") continue;
    if (typeof out.text === "string") {
      chunks.push(out.text);
    } else if (Array.isArray(out.text)) {
      chunks.push(out.text.join(""));
    }
    if (out.data && typeof out.data === "object") {
      const plain = out.data["text/plain"];
      if (typeof plain === "string") chunks.push(plain);
      else if (Array.isArray(plain)) chunks.push(plain.join(""));
    }
    if (typeof out.evalue === "string") {
      chunks.push(`${out.ename || "Error"}: ${out.evalue}`);
    }
    if (Array.isArray(out.traceback)) {
      chunks.push(out.traceback.join("\n"));
    }
  }
  return chunks.join("\n").trim();
}

export function extractTextFromToolResult(result) {
  if (!result || typeof result !== "object") return "";
  if (Array.isArray(result.content)) {
    return result.content
      .map((item) => (item && typeof item.text === "string" ? item.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

export function extractCellOutputFromGetCells(result, cellId) {
  const rawText = extractTextFromToolResult(result).trim();
  if (!rawText) return "";
  try {
    const parsed = JSON.parse(rawText);
    const cells = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.cells)
        ? parsed.cells
        : [];
    const target = cells.find((c) => {
      if (!c || typeof c !== "object") return false;
      return (
        c.id === cellId ||
        c.cellId === cellId ||
        c.cell_id === cellId ||
        c?.metadata?.id === cellId
      );
    });
    if (!target) return "";
    if (typeof target.output === "string") return target.output;
    if (Array.isArray(target.outputs)) return flattenCellOutputs(target.outputs);
    return "";
  } catch {
    return rawText;
  }
}

export function buildWaitCommand(waitUrl, scriptPath = THIS_FILE_PATH) {
  const safeScript = String(scriptPath).replace(/\\/g, "/");
  return `node "${safeScript}" --wait "${waitUrl}"`;
}

export async function runWaitCli(waitUrl) {
  let parsed;
  try {
    parsed = new URL(String(waitUrl || "").trim());
  } catch {
    console.error(JSON.stringify({ ok: false, status: "failed", error: "Invalid wait URL" }));
    process.exit(2);
    return;
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "http:" || (host !== "127.0.0.1" && host !== "localhost")) {
    console.error(JSON.stringify({ ok: false, status: "failed", error: "Wait URL must target localhost" }));
    process.exit(2);
    return;
  }

  const body = await new Promise((resolve, reject) => {
    const req = http.get(parsed, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolve({
          statusCode: res.statusCode || 0,
          text: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.setTimeout(0);
    req.on("error", reject);
  });

  if (body.statusCode !== 200) {
    console.error(body.text || JSON.stringify({ ok: false, status: "failed", error: `HTTP ${body.statusCode}` }));
    process.exit(1);
    return;
  }

  process.stdout.write(body.text.endsWith("\n") ? body.text : `${body.text}\n`);
  try {
    const data = JSON.parse(body.text);
    const ok = data.status === "completed" || data.status === "matched";
    process.exit(ok ? 0 : 1);
  } catch {
    process.exit(0);
  }
}

function parseToolJsonPayload(result) {
  if (result?.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent;
  }
  const rawText = extractTextFromToolResult(result).trim();
  if (!rawText) return null;
  try {
    return JSON.parse(rawText);
  } catch {
    return null;
  }
}

function getSchemaProperties(tool) {
  return tool?.inputSchema?.properties && typeof tool.inputSchema.properties === "object"
    ? tool.inputSchema.properties
    : {};
}

function findToolByNames(tools, candidateNames) {
  if (!Array.isArray(tools)) return null;
  for (const name of candidateNames) {
    const match = tools.find((t) => t && t.name === name);
    if (match) return match;
  }
  return null;
}

function extractCellsFromGetCells(result) {
  const parsed = parseToolJsonPayload(result);
  const cells = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.cells)
      ? parsed.cells
      : [];
  return cells.filter((c) => c && typeof c === "object");
}

function extractCellId(cell) {
  if (!cell || typeof cell !== "object") return "";
  const id = cell.id ?? cell.cellId ?? cell.cell_id ?? cell?.metadata?.id;
  return typeof id === "string" ? id.trim() : "";
}

function extractCellSourceText(cell) {
  if (!cell || typeof cell !== "object") return "";
  for (const field of ["code", "source", "content", "text"]) {
    const val = cell[field];
    if (typeof val === "string") return val;
    if (Array.isArray(val)) return val.join("");
  }
  return "";
}

function extractCellIdsFromGetCells(result) {
  return extractCellsFromGetCells(result)
    .map((c) => extractCellId(c))
    .filter(Boolean);
}

function extractCreatedCellId(result) {
  const parsed = parseToolJsonPayload(result);
  if (parsed && typeof parsed === "object") {
    const direct =
      parsed.newCellId ??
      parsed.new_cell_id ??
      parsed.cellId ??
      parsed.cell_id ??
      parsed.id ??
      parsed.cell?.id ??
      parsed.cell?.cellId ??
      parsed.cell?.cell_id;
    if (typeof direct === "string" && direct.trim()) {
      return direct.trim();
    }
  }
  return "";
}

function buildAddCellArguments(addTool, code, insertIndex) {
  const props = getSchemaProperties(addTool);
  const hasExplicitProps = Object.keys(props).length > 0;
  const args = {};

  let codeKey = "";
  for (const key of ["code", "content", "source", "text"]) {
    if (key in props) {
      codeKey = key;
      break;
    }
  }
  if (codeKey) {
    args[codeKey] = code;
  } else if (!hasExplicitProps) {
    args.code = code;
  } else {
    return null;
  }

  for (const key of ["cellIndex", "cell_index", "index", "position", "atIndex"]) {
    if (key in props) {
      args[key] = Math.max(0, Number.isInteger(insertIndex) ? insertIndex : 0);
      break;
    }
  }

  if ("language" in props) {
    args.language = "python";
  }

  for (const key of ["cellType", "cell_type", "type"]) {
    if (key in props) {
      args[key] = "code";
      break;
    }
  }

  return args;
}

function runToolAcceptsCellId(runTool) {
  const props = getSchemaProperties(runTool);
  const keys = Object.keys(props);
  if (keys.length === 0) return true;
  return ["cellId", "cell_id", "id"].some((k) => k in props);
}

function isSupportedRunToolSchema(runTool) {
  const props = getSchemaProperties(runTool);
  const keys = Object.keys(props);
  if (keys.length === 0) return true;
  return ["cellId", "cell_id", "id", "cellIndex", "cell_index", "index"].some((k) => k in props);
}

function buildRunCellArguments(runTool, cellId, cellIndex) {
  const props = getSchemaProperties(runTool);
  const hasExplicitProps = Object.keys(props).length > 0;
  for (const key of ["cellId", "cell_id", "id"]) {
    if (key in props) {
      return cellId ? { [key]: cellId } : null;
    }
  }
  for (const key of ["cellIndex", "cell_index", "index"]) {
    if (key in props && Number.isInteger(cellIndex) && cellIndex >= 0) {
      return { [key]: cellIndex };
    }
  }
  if (!hasExplicitProps && cellId) {
    return { cellId };
  }
  return null;
}

function buildDeleteCellArguments(deleteTool, cellId, cellIndex) {
  const props = getSchemaProperties(deleteTool);
  const hasExplicitProps = Object.keys(props).length > 0;
  for (const key of ["cellId", "cell_id", "id"]) {
    if (key in props) {
      return cellId ? { [key]: cellId } : null;
    }
  }
  for (const key of ["cellIds", "cell_ids"]) {
    if (key in props) {
      return cellId ? { [key]: [cellId] } : null;
    }
  }
  for (const key of ["cellIndex", "cell_index", "index"]) {
    if (key in props && Number.isInteger(cellIndex) && cellIndex >= 0) {
      return { [key]: cellIndex };
    }
  }
  if (!hasExplicitProps && cellId) {
    return { cellId };
  }
  return null;
}

function isTimeoutError(err) {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return /timed?\s*out|timeout|-32001/i.test(msg);
}

const NON_DISCONNECT_ERROR_RE =
  /(?:kernel\s+is\s+busy|\bbusy\b|skipped\/error|cannot\s+connect|failed\s+to\s+(?:establish\s+)?connect|unable\s+to\s+connect|permission\s+denied|no\s+runtime|not\s+found|invalid\s+(?:arg|param|cell))/i;

const KERNEL_DISCONNECT_ERROR_RE =
  /(?:kernel\s+(?:died|dead|disconnected|terminated|restarting|closed|shut\s*down|stopped)|runtime\s+(?:disconnected|terminated|unassigned|reset|closed|shut\s*down)|websocket\s+(?:closed|not\s+open|disconnected)|connection\s+(?:closed|reset|lost|dropped|terminated)|transport\s+(?:closed|disconnected)|socket\s+(?:closed|hang\s*up|ended|reset)|\beof\b|not\s+open)/i;

function isKernelDisconnectError(msg) {
  const text = String(msg || "");
  if (!text) return false;
  if (NON_DISCONNECT_ERROR_RE.test(text)) return false;
  return KERNEL_DISCONNECT_ERROR_RE.test(text);
}

async function raceWithTimeout(promise, timeoutMs) {
  const safeMs = Math.max(1, Number(timeoutMs) || 1);
  // Prevent unhandled rejections if timeout wins before the underlying promise rejects
  Promise.resolve(promise).catch(() => {});
  let timer = null;
  try {
    return await new Promise((resolve) => {
      let settled = false;
      const done = (outcome) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve(outcome);
      };
      timer = setTimeout(() => done({ timedOut: true }), safeMs);
      Promise.resolve(promise).then(
        (value) => done({ timedOut: false, value }),
        (error) => done({ timedOut: false, error })
      );
    });
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }
}

/**
 * Best-effort release of the currently attached Colab VM via `google.colab.runtime.unassign()`
 * using dynamically discovered remote Colab browser MCP tools.
 */
export async function releaseColabRuntime({
  bridge,
  timeoutMs = DEFAULT_RELEASE_TIMEOUT_MS,
  postUnassignDelayMs = DEFAULT_POST_UNASSIGN_DELAY_MS,
} = {}) {
  if (!bridge || !bridge.isConnected() || !bridge.proxyClient) {
    return { ok: false, released: false, reason: "not_connected" };
  }

  const hasNumericTimeout = typeof timeoutMs === "number" && Number.isFinite(timeoutMs);
  const effectiveTimeoutMs = Math.max(
    50,
    Math.min(MAX_RELEASE_TIMEOUT_MS, hasNumericTimeout ? timeoutMs : DEFAULT_RELEASE_TIMEOUT_MS)
  );
  const hasNumericPostDelay = typeof postUnassignDelayMs === "number" && Number.isFinite(postUnassignDelayMs);
  const effectivePostDelayMs = Math.max(
    0,
    Math.min(MAX_POST_UNASSIGN_DELAY_MS, hasNumericPostDelay ? postUnassignDelayMs : DEFAULT_POST_UNASSIGN_DELAY_MS)
  );

  const proxyClient = bridge.proxyClient;
  const isSameSessionConnected = () =>
    Boolean(bridge.isConnected() && bridge.proxyClient === proxyClient);
  const deadline = Date.now() + effectiveTimeoutMs;
  const remainingMs = (capMs = effectiveTimeoutMs) =>
    Math.max(50, Math.min(capMs, deadline - Date.now()));

  // 1. Dynamically discover remote Colab browser MCP tools and their input schemas
  const listTimeout = remainingMs(LIST_TOOLS_TIMEOUT_MS);
  const listOutcome = await raceWithTimeout(
    proxyClient.listTools(undefined, { timeout: listTimeout }),
    listTimeout
  );
  if (listOutcome.timedOut || isTimeoutError(listOutcome.error)) {
    return { ok: false, released: false, reason: "timeout" };
  }
  if (listOutcome.error) {
    if (!isSameSessionConnected()) {
      return { ok: false, released: false, reason: "not_connected" };
    }
    return {
      ok: false,
      released: false,
      reason: "list_tools_failed",
      error: listOutcome.error instanceof Error ? listOutcome.error.message : String(listOutcome.error),
    };
  }

  const remoteTools = Array.isArray(listOutcome.value?.tools) ? listOutcome.value.tools : [];
  const addTool = findToolByNames(remoteTools, [
    "add_code_cell",
    "add_cell",
    "insert_code_cell",
    "create_code_cell",
    "create_cell",
  ]);
  const runTool = findToolByNames(remoteTools, [
    "run_code_cell",
    "execute_code_cell",
    "run_cell",
  ]);
  const getCellsTool = findToolByNames(remoteTools, ["get_cells", "list_cells"]);
  const deleteTool = findToolByNames(remoteTools, [
    "delete_cell",
    "remove_cell",
    "delete_cells",
  ]);

  if (!addTool || !runTool || !isSupportedRunToolSchema(runTool)) {
    return { ok: false, released: false, reason: "unsupported_remote_tools" };
  }

  // 2. Snapshot current cell IDs so we append cleanly and can safely diff if add_code_cell returns {}
  let beforeCellIds = null;
  let insertIndex = 0;
  if (getCellsTool && Date.now() < deadline) {
    const getProps = getSchemaProperties(getCellsTool);
    const getArgs = {};
    if ("includeOutputs" in getProps) getArgs.includeOutputs = false;
    const getTimeout = remainingMs(3_000);
    const beforeOutcome = await raceWithTimeout(
      proxyClient.callTool({ name: getCellsTool.name, arguments: getArgs }, undefined, { timeout: getTimeout }),
      getTimeout
    );
    if (!beforeOutcome.timedOut && !beforeOutcome.error && !beforeOutcome.value?.isError) {
      beforeCellIds = extractCellIdsFromGetCells(beforeOutcome.value);
      insertIndex = beforeCellIds.length;
    }
  }

  // 3. Insert temporary unassign() code cell with a unique per-call marker without mutating existing cells
  const cellMarker = `# __agy_colab_unassign_${crypto.randomBytes(8).toString("hex")}__`;
  const unassignCode = `${cellMarker}\n${COLAB_UNASSIGN_PYTHON_CODE}`;
  const addArgs = buildAddCellArguments(addTool, unassignCode, insertIndex);
  if (!addArgs) {
    return { ok: false, released: false, reason: "unsupported_remote_tools" };
  }
  if (Date.now() >= deadline) {
    return { ok: false, released: false, reason: "timeout" };
  }
  const addTimeout = remainingMs(5_000);
  const addOutcome = await raceWithTimeout(
    proxyClient.callTool({ name: addTool.name, arguments: addArgs }, undefined, { timeout: addTimeout }),
    addTimeout
  );
  if (addOutcome.timedOut || isTimeoutError(addOutcome.error)) {
    return { ok: false, released: false, reason: "timeout" };
  }
  if (addOutcome.error || addOutcome.value?.isError) {
    const errText = addOutcome.error
      ? addOutcome.error instanceof Error
        ? addOutcome.error.message
        : String(addOutcome.error)
      : extractTextFromToolResult(addOutcome.value);
    return {
      ok: false,
      released: false,
      reason: "add_cell_failed",
      ...(errText ? { error: truncateOutput(errText, 1_000) } : {}),
    };
  }

  let createdCellId = extractCreatedCellId(addOutcome.value);
  let verifiedCellIndex = createdCellId && Array.isArray(beforeCellIds) ? insertIndex : -1;

  const needsAfterLookup =
    !createdCellId || (verifiedCellIndex < 0 && !runToolAcceptsCellId(runTool));

  if (needsAfterLookup && getCellsTool && Date.now() < deadline) {
    const getProps = getSchemaProperties(getCellsTool);
    const getArgs = {};
    if ("includeOutputs" in getProps) getArgs.includeOutputs = false;
    const afterTimeout = remainingMs(3_000);
    const afterOutcome = await raceWithTimeout(
      proxyClient.callTool({ name: getCellsTool.name, arguments: getArgs }, undefined, { timeout: afterTimeout }),
      afterTimeout
    );
    if (!afterOutcome.timedOut && !afterOutcome.error && !afterOutcome.value?.isError) {
      const afterCells = extractCellsFromGetCells(afterOutcome.value);

      // 3a. First match by unique per-call code marker (safe even when initial get_cells failed)
      const markerIdx = afterCells.findIndex((c) => extractCellSourceText(c).includes(cellMarker));
      if (markerIdx >= 0) {
        const matchedId = extractCellId(afterCells[markerIdx]);
        if (matchedId) createdCellId = matchedId;
        verifiedCellIndex = markerIdx;
      } else if (createdCellId) {
        const idIdx = afterCells.findIndex((c) => extractCellId(c) === createdCellId);
        if (idIdx >= 0) verifiedCellIndex = idIdx;
      } else if (Array.isArray(beforeCellIds)) {
        // 3b. Only diff against beforeCellIds when the pre-insert snapshot actually succeeded
        const beforeSet = new Set(beforeCellIds);
        const newEntries = [];
        for (let i = 0; i < afterCells.length; i += 1) {
          const id = extractCellId(afterCells[i]);
          if (id && !beforeSet.has(id)) {
            newEntries.push({ id, index: i });
          }
        }
        if (newEntries.length > 0) {
          const atInsert = newEntries.find((entry) => entry.index === insertIndex);
          const picked = atInsert || newEntries[newEntries.length - 1];
          createdCellId = picked.id;
          verifiedCellIndex = picked.index;
        }
      }
    }
  }

  // Shared best-effort cleanup helper pinned to the original session's proxyClient
  const cleanupTempCell = async () => {
    if (!deleteTool || !isSameSessionConnected()) return false;
    if (!createdCellId && verifiedCellIndex < 0) return false;
    const deleteArgs = buildDeleteCellArguments(deleteTool, createdCellId, verifiedCellIndex);
    if (!deleteArgs) return false;
    const delOutcome = await raceWithTimeout(
      proxyClient.callTool(
        { name: deleteTool.name, arguments: deleteArgs },
        undefined,
        { timeout: DELETE_TEMP_CELL_TIMEOUT_MS }
      ),
      DELETE_TEMP_CELL_TIMEOUT_MS
    );
    return !delOutcome.timedOut && !delOutcome.error && !delOutcome.value?.isError;
  };

  const runArgs = buildRunCellArguments(runTool, createdCellId, verifiedCellIndex);
  if (!runArgs) {
    const tempCellDeleted = await cleanupTempCell();
    return {
      ok: false,
      released: false,
      reason: createdCellId || verifiedCellIndex >= 0 ? "unsupported_remote_tools" : "missing_cell_id",
      ...(createdCellId ? { tempCellId: createdCellId, tempCellDeleted } : {}),
    };
  }

  // 4. Execute temporary cell; genuine kernel/WS disconnect during unassign() counts as released
  if (Date.now() >= deadline) {
    const tempCellDeleted = await cleanupTempCell();
    return {
      ok: false,
      released: false,
      reason: "timeout",
      ...(createdCellId ? { tempCellId: createdCellId, tempCellDeleted } : {}),
    };
  }

  const runTimeout = remainingMs(effectiveTimeoutMs);
  const runOutcome = await raceWithTimeout(
    proxyClient.callTool({ name: runTool.name, arguments: runArgs }, undefined, { timeout: runTimeout }),
    runTimeout
  );

  let released = false;
  let reason = "unknown";
  let output = "";
  let error = "";

  if (runOutcome.timedOut || isTimeoutError(runOutcome.error)) {
    released = false;
    reason = "timeout";
  } else if (runOutcome.error) {
    const errMsg = runOutcome.error instanceof Error ? runOutcome.error.message : String(runOutcome.error);
    if (!isSameSessionConnected() || isKernelDisconnectError(errMsg)) {
      released = true;
      reason = "kernel_disconnected";
    } else {
      released = false;
      reason = "run_failed";
      error = errMsg;
    }
  } else {
    output = extractTextFromToolResult(runOutcome.value);
    if (runOutcome.value?.isError) {
      if (!isSameSessionConnected() || isKernelDisconnectError(output)) {
        released = true;
        reason = "kernel_disconnected";
      } else {
        released = false;
        reason = "run_error";
        error = output || "run_code_cell returned an error";
      }
    } else if (
      output.includes("Runtime unassign() skipped/error:") &&
      !output.includes("Runtime unassign() completed.")
    ) {
      released = false;
      reason = "unassign_exception";
    } else {
      released = true;
      reason = "unassigned";
    }
  }

  // 5. Best-effort cleanup of the temporary cell if the SAME WS session is still open
  const tempCellDeleted = await cleanupTempCell();

  // 6. Brief cooldown so Colab backend frees the GPU quota slot before opening the next notebook
  if (released && effectivePostDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, effectivePostDelayMs));
  }

  return {
    ok: released,
    released,
    reason,
    ...(createdCellId ? { tempCellId: createdCellId, tempCellDeleted } : {}),
    ...(output ? { output: truncateOutput(output, 2_000) } : {}),
    ...(error ? { error: truncateOutput(error, 1_000) } : {}),
  };
}

export function createColabMcpServer({
  openBrowser = openUrlInSystemBrowser,
  connectionTimeoutMs = UI_CONNECTION_TIMEOUT_MS,
  releaseTimeoutMs = DEFAULT_RELEASE_TIMEOUT_MS,
  postUnassignDelayMs = DEFAULT_POST_UNASSIGN_DELAY_MS,
  host = "localhost",
} = {}) {
  const server = new Server(
    {
      name: "google-flow-colab",
      version: "1.4.3",
    },
    {
      capabilities: {
        tools: {
          listChanged: true,
        },
      },
    }
  );

  const asyncTasks = new Map();

  function pruneOldTasks() {
    if (asyncTasks.size <= MAX_RETAINED_TASKS) return;
    for (const [id, task] of asyncTasks) {
      if (asyncTasks.size <= MAX_RETAINED_TASKS) break;
      if (task.status !== "running" && task.httpWaiters.size === 0) {
        asyncTasks.delete(id);
      }
    }
  }

  function serializeTask(task) {
    return {
      ok: task.status === "completed" || task.status === "matched",
      taskId: task.id,
      cellId: task.cellId,
      status: task.status,
      elapsedMs: (task.finishedAt || Date.now()) - task.startedAt,
      matchedPattern: task.matchedPattern || null,
      output: truncateOutput(task.output || ""),
      error: task.error || null,
    };
  }

  function settleTask(task, { status, output, error = null, matchedPattern = null }) {
    if (task.status !== "running") return;
    task.status = status;
    if (typeof output === "string") task.output = output;
    task.error = error;
    task.matchedPattern = matchedPattern;
    task.finishedAt = Date.now();
    if (task.timeoutTimer) {
      clearTimeout(task.timeoutTimer);
      task.timeoutTimer = null;
    }
    if (task.pollTimer) {
      clearInterval(task.pollTimer);
      task.pollTimer = null;
    }
    const payload = JSON.stringify(serializeTask(task));
    for (const res of [...task.httpWaiters]) {
      task.httpWaiters.delete(res);
      try {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(payload);
        }
      } catch {
        // ignore broken pipe
      }
    }
    for (const resolveFn of [...task.promiseWaiters]) {
      task.promiseWaiters.delete(resolveFn);
      try {
        resolveFn(task);
      } catch {
        // ignore
      }
    }
    pruneOldTasks();
  }

  function failAllRunningTasks(reason) {
    for (const task of asyncTasks.values()) {
      if (task.status === "running") {
        settleTask(task, { status: "failed", error: reason });
      }
    }
  }

  function handleWaitHttpRequest(req, res) {
    let urlObj;
    try {
      urlObj = new URL(req.url || "/", `http://${host}:${bridge.port || 80}`);
    } catch {
      return false;
    }
    if (req.method !== "GET" || !urlObj.pathname.startsWith("/__colab_wait/")) {
      return false;
    }
    const taskId = decodeURIComponent(urlObj.pathname.slice("/__colab_wait/".length)).trim();
    const task = asyncTasks.get(taskId);
    if (!task) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, status: "failed", error: `Unknown async task: ${taskId}` }));
      return true;
    }

    let providedToken = urlObj.searchParams.get("token") || "";
    if (!providedToken) {
      const auth = String(req.headers.authorization || "").trim();
      const parts = auth.split(/\s+/);
      if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
        providedToken = parts[1];
      }
    }
    if (!timingSafeEqualStr(task.waitToken, providedToken)) {
      res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ok: false, status: "failed", error: "Unauthorized wait token" }));
      return true;
    }

    if (task.status !== "running") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(serializeTask(task)));
      return true;
    }

    task.httpWaiters.add(res);
    req.once("close", () => {
      task.httpWaiters.delete(res);
    });
    return true;
  }

  const bridge = new ColabWebSocketBridge({
    host,
    onStateChange: (connected) => {
      if (!connected) {
        failAllRunningTasks("Colab browser connection closed");
      }
      server.sendToolListChanged().catch(() => {});
    },
    onHttpRequest: handleWaitHttpRequest,
  });

  const defaultReleaseTimeoutMs = Math.max(
    50,
    Math.min(
      MAX_RELEASE_TIMEOUT_MS,
      typeof releaseTimeoutMs === "number" && Number.isFinite(releaseTimeoutMs)
        ? releaseTimeoutMs
        : DEFAULT_RELEASE_TIMEOUT_MS
    )
  );
  const defaultPostUnassignDelayMs = Math.max(
    0,
    Math.min(
      MAX_POST_UNASSIGN_DELAY_MS,
      typeof postUnassignDelayMs === "number" && Number.isFinite(postUnassignDelayMs)
        ? postUnassignDelayMs
        : DEFAULT_POST_UNASSIGN_DELAY_MS
    )
  );

  const openToolDef = {
    name: OPEN_COLAB_TOOL_NAME,
    description:
      "Opens a connection to a Google Colab browser session and unlocks notebook editing tools. " +
      "Accepts optional `notebook_url`, `gpu_type` (`G4` | `A100` | `L4` | `T4`), `force_reconnect` (boolean), and `release_current_runtime` (boolean, default true). " +
      "GPU fallback order follows the user's `remoteWorkerAllowedGpus` priority list; if a GPU tier is unavailable or downgraded, " +
      "call again with the next `gpu_type` and `force_reconnect: true` — by default this releases the current Colab runtime via `google.colab.runtime.unassign()` before disconnecting and opening the next GPU notebook. " +
      "Returns a boolean representing whether the connection attempt succeeded.",
    inputSchema: {
      type: "object",
      properties: {
        notebook_url: {
          type: "string",
          description:
            "Optional Google Colab notebook URL (https://colab.research.google.com/... or https://colab.google.com/...). Overrides `gpu_type` when set.",
        },
        gpu_type: {
          type: "string",
          enum: ["G4", "A100", "L4", "T4"],
          description:
            "Optional Colab GPU tier notebook to open (`G4` = RTX PRO 6000 96GB, `A100` = 40/80GB, `L4` = 24GB, `T4` = 16GB). Ignored when `notebook_url` is set.",
        },
        force_reconnect: {
          type: "boolean",
          description:
            "When true, disconnects any active Colab WebSocket session (rotating the proxy token) and opens the requested notebook URL/GPU tier.",
        },
        release_current_runtime: {
          type: "boolean",
          description:
            "When true (default) and force_reconnect is true while a Colab session is connected, calls google.colab.runtime.unassign() in the current notebook before disconnecting and opening the next GPU notebook, preventing Colab concurrent-GPU-session limits and idle CU burn.",
        },
      },
    },
  };

  const runCellAsyncToolDef = {
    name: RUN_CELL_ASYNC_TOOL_NAME,
    description:
      "Starts executing a Google Colab code cell asynchronously without hitting MCP tool-call timeouts, " +
      "and returns a zero-polling `waitCommand` that exits immediately when the cell finishes or matches `watchOutputPattern` " +
      "(e.g. `trycloudflare\\\\.com` for long-running Cell 4). Run `waitCommand` as a background shell task so Antigravity wakes you automatically on completion.",
    inputSchema: {
      type: "object",
      properties: {
        cellId: {
          type: "string",
          description: "The ID of the code cell to execute.",
        },
        watchOutputPattern: {
          type: "string",
          description:
            "Optional JS RegExp pattern. When provided, triggers early completion (`status: \"matched\"`) as soon as the cell's live output matches this regex (ideal for non-terminating server cells like Cell 4).",
        },
        initialWaitMs: {
          type: "number",
          description:
            "Milliseconds to wait inline before returning `status: \"running\"` (default 3000, range 0..15000). Fast cells finish immediately without needing `waitCommand`.",
        },
        timeoutMs: {
          type: "number",
          description:
            "Overall timeout in milliseconds for the async cell task (default 1200000 = 20 min, max 3600000).",
        },
        pollIntervalMs: {
          type: "number",
          description:
            "Output check interval in milliseconds when `watchOutputPattern` is set (default 2000, min 200).",
        },
      },
      required: ["cellId"],
    },
  };

  const getAsyncCellTaskToolDef = {
    name: GET_ASYNC_CELL_TASK_TOOL_NAME,
    description: "Returns the latest status and captured output of a task started by `run_code_cell_async`.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: {
          type: "string",
          description: "Task ID returned by `run_code_cell_async`.",
        },
      },
      required: ["taskId"],
    },
  };

  const releaseColabRuntimeToolDef = {
    name: RELEASE_COLAB_RUNTIME_TOOL_NAME,
    description:
      "Releases the currently connected Google Colab runtime via `google.colab.runtime.unassign()` by inserting and executing a temporary code cell (and cleaning it up best-effort). " +
      "Use this to immediately free a downgraded or unused Colab GPU runtime before Cell 4 Worker is online, preventing Colab concurrent-session blocks and idle Compute Unit burn.",
    inputSchema: {
      type: "object",
      properties: {
        timeoutMs: {
          type: "number",
          description:
            "Maximum time in milliseconds to wait for runtime release (default 10000, range 1000..30000).",
        },
        postUnassignDelayMs: {
          type: "number",
          description:
            "Optional post-unassign cooldown delay in milliseconds so Colab backend releases the GPU quota slot (default 1500, range 0..10000).",
        },
      },
    },
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = [openToolDef];
    if (bridge.isConnected() && bridge.proxyClient) {
      tools.push(runCellAsyncToolDef, getAsyncCellTaskToolDef, releaseColabRuntimeToolDef);
      try {
        const remote = await bridge.proxyClient.listTools();
        if (Array.isArray(remote?.tools)) {
          for (const tool of remote.tools) {
            if (
              tool &&
              tool.name &&
              tool.name !== OPEN_COLAB_TOOL_NAME &&
              tool.name !== RUN_CELL_ASYNC_TOOL_NAME &&
              tool.name !== GET_ASYNC_CELL_TASK_TOOL_NAME &&
              tool.name !== RELEASE_COLAB_RUNTIME_TOOL_NAME
            ) {
              tools.push(tool);
            }
          }
        }
      } catch {
        // Fallback to local tools if remote disconnected mid-call
      }
    }
    return { tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;

    if (name === OPEN_COLAB_TOOL_NAME) {
      const requestedUrl = typeof args?.notebook_url === "string" ? args.notebook_url.trim() : "";
      const requestedGpu = typeof args?.gpu_type === "string" ? args.gpu_type.trim() : "";
      const forceReconnect = Boolean(args?.force_reconnect);
      const releaseCurrentRuntime = args?.release_current_runtime !== false;

      let resolvedBaseUrl;
      let normalizedGpu = "";
      try {
        normalizedGpu = requestedGpu ? normalizeColabGpuType(requestedGpu) : "";
        resolvedBaseUrl = resolveColabNotebookUrl(requestedUrl, normalizedGpu);
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }

      let previousRuntimeReleased;
      let previousRuntimeReleaseReason;

      if (forceReconnect) {
        previousRuntimeReleased = false;
        // Fail in-flight async cell tasks first so watchOutputPattern polling stops immediately
        // and --wait callers receive a consistent switching reason before release/disconnect.
        failAllRunningTasks("Switching Colab GPU notebook");
        if (releaseCurrentRuntime && bridge.isConnected() && bridge.proxyClient) {
          try {
            const releaseResult = await releaseColabRuntime({
              bridge,
              timeoutMs: defaultReleaseTimeoutMs,
              postUnassignDelayMs: defaultPostUnassignDelayMs,
            });
            previousRuntimeReleased = Boolean(releaseResult.released);
            previousRuntimeReleaseReason = String(
              releaseResult.reason || (previousRuntimeReleased ? "unassigned" : "unknown")
            );
          } catch (err) {
            previousRuntimeReleased = false;
            previousRuntimeReleaseReason = err instanceof Error ? err.message : String(err);
          }
        }
        // Unconditionally rotate proxy token & close any active or half-open WS
        await bridge.disconnectActiveClient("Switching Colab GPU notebook");
      } else if (bridge.isConnected()) {
        return {
          content: [{ type: "text", text: "true" }],
          structuredContent: { result: true },
        };
      }

      const targetUrl = bridge.buildConnectionUrl(resolvedBaseUrl);

      try {
        openBrowser(targetUrl);
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Failed to open browser for Colab: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        };
      }

      const connected = await bridge.waitForConnection(connectionTimeoutMs);
      if (connected) {
        server.sendToolListChanged().catch(() => {});
      }
      return {
        content: [{ type: "text", text: connected ? "true" : "false" }],
        structuredContent: {
          result: connected,
          notebookUrl: resolvedBaseUrl,
          ...(normalizedGpu ? { gpuType: normalizedGpu } : {}),
          ...(forceReconnect ? { previousRuntimeReleased: Boolean(previousRuntimeReleased) } : {}),
          ...(previousRuntimeReleaseReason ? { previousRuntimeReleaseReason } : {}),
        },
      };
    }

    if (name === RELEASE_COLAB_RUNTIME_TOOL_NAME) {
      const requestedTimeout =
        typeof args?.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
          ? Math.max(MIN_RELEASE_TIMEOUT_MS, Math.min(MAX_RELEASE_TIMEOUT_MS, args.timeoutMs))
          : defaultReleaseTimeoutMs;
      const requestedPostDelay =
        typeof args?.postUnassignDelayMs === "number" && Number.isFinite(args.postUnassignDelayMs)
          ? Math.max(0, Math.min(MAX_POST_UNASSIGN_DELAY_MS, args.postUnassignDelayMs))
          : defaultPostUnassignDelayMs;

      const releaseResult = await releaseColabRuntime({
        bridge,
        timeoutMs: requestedTimeout,
        postUnassignDelayMs: requestedPostDelay,
      });
      return {
        isError: !releaseResult.ok,
        content: [{ type: "text", text: JSON.stringify(releaseResult, null, 2) }],
        structuredContent: releaseResult,
      };
    }

    if (name === GET_ASYNC_CELL_TASK_TOOL_NAME) {
      const taskId = String(args?.taskId || "").trim();
      const task = asyncTasks.get(taskId);
      if (!task) {
        return {
          isError: true,
          content: [{ type: "text", text: `Unknown async cell task: ${taskId}` }],
        };
      }
      const data = serializeTask(task);
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        structuredContent: data,
      };
    }

    if (!bridge.isConnected() || !bridge.proxyClient) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "Not connected to a Google Colab browser session. Call open_colab_browser_connection first.",
          },
        ],
      };
    }

    if (name === RUN_CELL_ASYNC_TOOL_NAME) {
      const cellId = String(args?.cellId || "").trim();
      if (!cellId) {
        return {
          isError: true,
          content: [{ type: "text", text: "cellId is required" }],
        };
      }

      const patternStr = typeof args?.watchOutputPattern === "string" ? args.watchOutputPattern : "";
      let watchRegex = null;
      if (patternStr) {
        try {
          watchRegex = new RegExp(patternStr);
        } catch (err) {
          return {
            isError: true,
            content: [{ type: "text", text: `Invalid watchOutputPattern regex: ${err instanceof Error ? err.message : String(err)}` }],
          };
        }
      }

      const initialWaitMs = Math.max(
        0,
        Math.min(
          MAX_ASYNC_INITIAL_WAIT_MS,
          Number.isFinite(Number(args?.initialWaitMs)) ? Number(args.initialWaitMs) : DEFAULT_ASYNC_INITIAL_WAIT_MS
        )
      );
      const timeoutMs = Math.max(
        1_000,
        Math.min(
          MAX_ASYNC_TIMEOUT_MS,
          Number.isFinite(Number(args?.timeoutMs)) ? Number(args.timeoutMs) : DEFAULT_ASYNC_TIMEOUT_MS
        )
      );
      const pollIntervalMs = Math.max(
        MIN_WATCH_POLL_INTERVAL_MS,
        Number.isFinite(Number(args?.pollIntervalMs)) ? Number(args.pollIntervalMs) : DEFAULT_WATCH_POLL_INTERVAL_MS
      );

      const taskId = `cell_${crypto.randomBytes(6).toString("hex")}`;
      const waitToken = crypto.randomBytes(16).toString("base64url");
      const task = {
        id: taskId,
        cellId,
        waitToken,
        status: "running",
        startedAt: Date.now(),
        finishedAt: null,
        output: "",
        error: null,
        matchedPattern: null,
        httpWaiters: new Set(),
        promiseWaiters: new Set(),
        timeoutTimer: null,
        pollTimer: null,
      };
      asyncTasks.set(taskId, task);

      task.timeoutTimer = setTimeout(() => {
        settleTask(task, {
          status: "timeout",
          error: `Cell ${cellId} timed out after ${timeoutMs}ms`,
        });
      }, timeoutMs);

      const proxyClient = bridge.proxyClient;
      proxyClient
        .callTool(
          { name: "run_code_cell", arguments: { cellId } },
          undefined,
          { timeout: timeoutMs }
        )
        .then((res) => {
          const text = extractTextFromToolResult(res);
          if (res?.isError) {
            settleTask(task, {
              status: "failed",
              output: text,
              error: text || "Cell execution returned an error",
            });
          } else {
            settleTask(task, {
              status: "completed",
              output: text,
            });
          }
        })
        .catch((err) => {
          settleTask(task, {
            status: "failed",
            error: err instanceof Error ? err.message : String(err),
          });
        });

      if (watchRegex) {
        let polling = false;
        const checkOutput = async () => {
          if (polling || task.status !== "running" || !bridge.isConnected() || !bridge.proxyClient) return;
          polling = true;
          try {
            const cellsRes = await bridge.proxyClient.callTool(
              { name: "get_cells", arguments: { includeOutputs: true } },
              undefined,
              { timeout: 15_000 }
            );
            const cellOut = extractCellOutputFromGetCells(cellsRes, cellId);
            if (cellOut) {
              task.output = cellOut;
              if (watchRegex.test(cellOut)) {
                settleTask(task, {
                  status: "matched",
                  output: cellOut,
                  matchedPattern: patternStr,
                });
              }
            }
          } catch {
            // Ignore transient get_cells errors while cell is running
          } finally {
            polling = false;
          }
        };
        task.pollTimer = setInterval(checkOutput, pollIntervalMs);
      }

      if (initialWaitMs > 0 && task.status === "running") {
        await new Promise((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            task.promiseWaiters.delete(finish);
            resolve();
          };
          const timer = setTimeout(finish, initialWaitMs);
          task.promiseWaiters.add(finish);
          if (task.status !== "running") finish();
        });
      }

      const waitHost = host === "0.0.0.0" ? "127.0.0.1" : host;
      const waitUrl = `http://${waitHost}:${bridge.port}/__colab_wait/${encodeURIComponent(taskId)}?token=${encodeURIComponent(waitToken)}`;
      const result = {
        ...serializeTask(task),
        ...(task.status === "running"
          ? {
              waitUrl,
              waitCommand: buildWaitCommand(waitUrl),
              hint: "Run waitCommand in a background shell task (WaitMsBeforeAsync: 500) and end your turn to be woken up automatically when the cell finishes or matches.",
            }
          : {}),
      };
      return {
        isError: task.status === "failed" || task.status === "timeout",
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
      };
    }

    return bridge.proxyClient.callTool({
      name,
      arguments: args,
    });
  });

  return { server, bridge };
}

async function main() {
  const { server, bridge } = createColabMcpServer();
  await bridge.start();

  const transport = new StdioServerTransport();
  await server.connect(transport);

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await bridge.close().catch(() => {});
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("close", shutdown);
}

const isEntrypoint =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isEntrypoint) {
  if (process.argv[2] === "--wait") {
    runWaitCli(process.argv[3]).catch((err) => {
      console.error(JSON.stringify({ ok: false, status: "failed", error: err?.message || String(err) }));
      process.exit(1);
    });
  } else {
    main().catch((err) => {
      console.error("[google-flow-colab] fatal:", err?.message || err);
      process.exit(1);
    });
  }
}
