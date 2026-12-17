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

export const DEFAULT_COLAB_NOTEBOOK_URL =
  String(process.env.GOOGLE_FLOW_COLAB_NOTEBOOK_URL || "").trim() ||
  "https://colab.research.google.com/github/LanceHE6/agy-google-flow/blob/feat/v1.2.0-remote-gpu-worker/colab/google_flow_worker.ipynb";

export const ALLOWED_COLAB_ORIGINS = new Set([
  "https://colab.research.google.com",
  "https://colab.google.com",
]);

export const ALLOWED_COLAB_HOSTS = new Set([
  "colab.research.google.com",
  "colab.google.com",
]);

export const OPEN_COLAB_TOOL_NAME = "open_colab_browser_connection";
const UI_CONNECTION_TIMEOUT_MS = 60_000;

function timingSafeEqualStr(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function resolveColabNotebookUrl(notebookUrl = "") {
  const candidate = String(notebookUrl || "").trim() || DEFAULT_COLAB_NOTEBOOK_URL;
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
  constructor({ host = "localhost", onStateChange = null } = {}) {
    this.host = host;
    this.onStateChange = typeof onStateChange === "function" ? onStateChange : null;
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

    this.httpServer = http.createServer((_req, res) => {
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
        { name: "google-flow-colab-proxy", version: "1.2.0" },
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

  buildConnectionUrl(notebookUrl = "") {
    const baseUrl = resolveColabNotebookUrl(notebookUrl);
    return `${baseUrl}#mcpProxyToken=${encodeURIComponent(this.token)}&mcpProxyPort=${this.port}`;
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

export function createColabMcpServer({
  openBrowser = openUrlInSystemBrowser,
  connectionTimeoutMs = UI_CONNECTION_TIMEOUT_MS,
  host = "localhost",
} = {}) {
  const server = new Server(
    {
      name: "google-flow-colab",
      version: "1.2.0",
    },
    {
      capabilities: {
        tools: {
          listChanged: true,
        },
      },
    }
  );

  const bridge = new ColabWebSocketBridge({
    host,
    onStateChange: () => {
      server.sendToolListChanged().catch(() => {});
    },
  });

  const openToolDef = {
    name: OPEN_COLAB_TOOL_NAME,
    description:
      "Opens a connection to a Google Colab browser session and unlocks notebook editing tools. " +
      "Optionally accepts `notebook_url` (https://colab.research.google.com/... or https://colab.google.com/...); " +
      "defaults to Google Flow Studio's L4-GPU-preconfigured `google_flow_worker.ipynb` so Colab allocates L4 GPU automatically. " +
      "Returns a boolean representing whether the connection attempt succeeded.",
    inputSchema: {
      type: "object",
      properties: {
        notebook_url: {
          type: "string",
          description:
            "Optional Google Colab notebook URL (https://colab.research.google.com/... or https://colab.google.com/...). Defaults to Google Flow Studio's L4-GPU worker notebook.",
        },
      },
    },
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = [openToolDef];
    if (bridge.isConnected() && bridge.proxyClient) {
      try {
        const remote = await bridge.proxyClient.listTools();
        if (Array.isArray(remote?.tools)) {
          for (const tool of remote.tools) {
            if (tool && tool.name && tool.name !== OPEN_COLAB_TOOL_NAME) {
              tools.push(tool);
            }
          }
        }
      } catch {
        // Fallback to only open_colab_browser_connection if remote disconnected mid-call
      }
    }
    return { tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;

    if (name === OPEN_COLAB_TOOL_NAME) {
      if (bridge.isConnected()) {
        return {
          content: [{ type: "text", text: "true" }],
          structuredContent: { result: true },
        };
      }

      let targetUrl;
      try {
        targetUrl = bridge.buildConnectionUrl(args?.notebook_url || "");
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        };
      }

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
        structuredContent: { result: connected },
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
  main().catch((err) => {
    console.error("[google-flow-colab] fatal:", err?.message || err);
    process.exit(1);
  });
}
