import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import {
  ColabWebSocketBridge,
  OPEN_COLAB_TOOL_NAME,
  createColabMcpServer,
  resolveColabNotebookUrl,
} from "../server/colab-mcp-server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const COLAB_SERVER_PATH = path.join(PLUGIN_ROOT, "server", "colab-mcp-server.mjs");

test("resolveColabNotebookUrl defaults to L4 worker notebook, strips fragments, and blocks non-Colab URLs", () => {
  const def = resolveColabNotebookUrl("");
  assert.ok(def.startsWith("https://colab.research.google.com/"));
  assert.ok(def.includes("google_flow_worker.ipynb"));

  const drive = resolveColabNotebookUrl("https://colab.research.google.com/drive/1abcXYZ#scrollTo=foo");
  assert.equal(drive, "https://colab.research.google.com/drive/1abcXYZ");

  const alt = resolveColabNotebookUrl("https://colab.google.com/drive/1abcXYZ");
  assert.equal(alt, "https://colab.google.com/drive/1abcXYZ");

  for (const bad of [
    "http://colab.research.google.com/drive/1abc",
    "https://evil.example.com/notebook.ipynb",
    "javascript:alert(1)",
    "file:///etc/passwd",
  ]) {
    assert.throws(() => resolveColabNotebookUrl(bad), /notebook_url must be/);
  }
});

test("ColabWebSocketBridge enforces Origin whitelist, Bearer/query token auth, mcp subprotocol, and single-client lock", async (t) => {
  const bridge = new ColabWebSocketBridge({ host: "127.0.0.1" });
  const port = await bridge.start();
  t.after(async () => {
    await bridge.close();
  });

  // 1. Rejects non-Colab Origin (403)
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?access_token=${bridge.token}`, ["mcp"], {
      headers: { Origin: "https://evil.example.com" },
    });
    ws.once("unexpected-response", (_req, res) => {
      assert.equal(res.statusCode, 403);
      resolve();
    });
    ws.once("open", () => reject(new Error("Should not accept untrusted origin")));
    ws.once("error", () => {});
  });

  // 2. Rejects bad token (401)
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?access_token=wrong_token`, ["mcp"], {
      headers: { Origin: "https://colab.research.google.com" },
    });
    ws.once("unexpected-response", (_req, res) => {
      assert.equal(res.statusCode, 401);
      resolve();
    });
    ws.once("open", () => reject(new Error("Should not accept bad token")));
    ws.once("error", () => {});
  });

  // 3. Accepts valid Colab Origin + token + mcp subprotocol, proxies MCP JSON-RPC, and rejects 2nd client (1013)
  const mockColabWs = new WebSocket(
    `ws://127.0.0.1:${port}/?access_token=${encodeURIComponent(bridge.token)}`,
    ["mcp"],
    { headers: { Origin: "https://colab.research.google.com" } }
  );
  t.after(() => {
    try {
      mockColabWs.close();
    } catch {
      // ignore
    }
  });

  mockColabWs.on("message", (raw) => {
    const msg = JSON.parse(raw.toString("utf8"));
    if (msg.method === "initialize") {
      mockColabWs.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: msg.params?.protocolVersion || "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "mock-colab-frontend", version: "1.0.0" },
          },
        })
      );
    } else if (msg.method === "tools/list") {
      mockColabWs.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            tools: [
              {
                name: "run_cell",
                description: "Run a cell in Colab",
                inputSchema: { type: "object", properties: { index: { type: "number" } } },
              },
            ],
          },
        })
      );
    } else if (msg.method === "tools/call" && msg.params?.name === "run_cell") {
      mockColabWs.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            content: [{ type: "text", text: `ran cell ${msg.params?.arguments?.index ?? 0}` }],
          },
        })
      );
    }
  });

  const connected = await bridge.waitForConnection(5000);
  assert.equal(connected, true);
  assert.equal(bridge.isConnected(), true);

  const remoteTools = await bridge.proxyClient.listTools();
  assert.equal(remoteTools.tools.length, 1);
  assert.equal(remoteTools.tools[0].name, "run_cell");

  const callRes = await bridge.proxyClient.callTool({ name: "run_cell", arguments: { index: 4 } });
  assert.equal(callRes.content[0].text, "ran cell 4");

  // 4. Second client gets rejected with 1013 Server is busy
  await new Promise((resolve) => {
    const ws2 = new WebSocket(
      `ws://127.0.0.1:${port}/`,
      ["mcp"],
      {
        headers: {
          Origin: "https://colab.google.com",
          Authorization: `Bearer ${bridge.token}`,
        },
      }
    );
    ws2.once("close", (code) => {
      assert.equal(code, 1013);
      resolve();
    });
    ws2.once("error", () => {});
  });
});

test("Pure Node.js colab-mcp-server.mjs boots over stdio in <2s and exposes open_colab_browser_connection(notebook_url)", async (t) => {
  const startedAt = Date.now();
  const client = new Client({ name: "colab-stdio-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [COLAB_SERVER_PATH],
    cwd: PLUGIN_ROOT,
    stderr: "pipe",
  });

  t.after(async () => {
    await client.close().catch(() => {});
  });

  await client.connect(transport);
  const { tools } = await client.listTools();
  const elapsedMs = Date.now() - startedAt;

  assert.ok(elapsedMs < 2000, `Expected fast startup (<2000ms), got ${elapsedMs}ms`);
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, OPEN_COLAB_TOOL_NAME);
  assert.ok("notebook_url" in (tools[0].inputSchema?.properties || {}));

  // Reject invalid notebook_url via MCP tool call without opening browser
  const badRes = await client.callTool({
    name: OPEN_COLAB_TOOL_NAME,
    arguments: { notebook_url: "https://evil.example.com/bad.ipynb" },
  });
  assert.equal(badRes.isError, true);
});
