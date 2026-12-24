import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import {
  ColabWebSocketBridge,
  DEFAULT_COLAB_GPU_PRIORITY,
  GET_ASYNC_CELL_TASK_TOOL_NAME,
  OPEN_COLAB_TOOL_NAME,
  RUN_CELL_ASYNC_TOOL_NAME,
  buildColabFallbackCandidates,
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

test("run_code_cell_async supports fast inline completion, --wait CLI wakeups, watchOutputPattern for Cell 4, 401 auth, and disconnect fail-fast", async (t) => {
  const { server, bridge } = createColabMcpServer({
    host: "127.0.0.1",
    openBrowser: () => {},
  });
  const port = await bridge.start();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: "async-cell-test", version: "1.0.0" });

  t.after(async () => {
    await mcpClient.close().catch(() => {});
    await server.close().catch(() => {});
    await bridge.close().catch(() => {});
  });

  await server.connect(serverTransport);
  await mcpClient.connect(clientTransport);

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

  let cell4OutputText = "Starting uvicorn...";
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
              { name: "run_code_cell", inputSchema: { type: "object", properties: { cellId: { type: "string" } } } },
              { name: "get_cells", inputSchema: { type: "object", properties: { includeOutputs: { type: "boolean" } } } },
            ],
          },
        })
      );
    } else if (msg.method === "tools/call" && msg.params?.name === "run_code_cell") {
      const cellId = msg.params?.arguments?.cellId;
      if (cellId === "cell-fast") {
        setTimeout(() => {
          mockColabWs.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: { content: [{ type: "text", text: "fast ok" }] },
            })
          );
        }, 30);
      } else if (cellId === "cell-slow") {
        setTimeout(() => {
          mockColabWs.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: { content: [{ type: "text", text: "slow done" }] },
            })
          );
        }, 260);
      } else if (cellId === "cell-4-launch-tunnel") {
        // Non-terminating server cell: never replies to run_code_cell, emits URL/Token via get_cells
        setTimeout(() => {
          cell4OutputText = "Worker URL : https://demo-abc.trycloudflare.com\nBearer Token : tok_secret_123";
        }, 220);
      }
      // cell-hang intentionally never replies
    } else if (msg.method === "tools/call" && msg.params?.name === "get_cells") {
      mockColabWs.send(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify([
                  {
                    id: "cell-4-launch-tunnel",
                    outputs: [{ text: cell4OutputText }],
                  },
                ]),
              },
            ],
          },
        })
      );
    }
  });

  assert.equal(await bridge.waitForConnection(5000), true);

  // Connected tools include run_code_cell_async and get_async_cell_task
  const { tools } = await mcpClient.listTools();
  const toolNames = tools.map((item) => item.name);
  assert.ok(toolNames.includes(RUN_CELL_ASYNC_TOOL_NAME));
  assert.ok(toolNames.includes(GET_ASYNC_CELL_TASK_TOOL_NAME));

  // 1. Fast cell completes inline within initialWaitMs
  const fastRes = await mcpClient.callTool({
    name: RUN_CELL_ASYNC_TOOL_NAME,
    arguments: { cellId: "cell-fast", initialWaitMs: 500 },
  });
  const fastData = JSON.parse(fastRes.content[0].text);
  assert.equal(fastData.status, "completed");
  assert.equal(fastData.output, "fast ok");
  assert.equal(fastData.waitCommand, undefined);

  // 2. Slow cell returns running + waitUrl, rejects bad token (401), and wakes --wait CLI immediately on finish
  const slowRes = await mcpClient.callTool({
    name: RUN_CELL_ASYNC_TOOL_NAME,
    arguments: { cellId: "cell-slow", initialWaitMs: 40 },
  });
  const slowData = JSON.parse(slowRes.content[0].text);
  assert.equal(slowData.status, "running");
  assert.ok(slowData.waitUrl && slowData.waitCommand);

  const badStatus = await new Promise((resolve, reject) => {
    const badUrl = slowData.waitUrl.replace(/token=[^&]+/, "token=wrong_token");
    http.get(badUrl, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", reject);
  });
  assert.equal(badStatus, 401);

  const slowCliOut = await new Promise((resolve, reject) => {
    execFile(process.execPath, [COLAB_SERVER_PATH, "--wait", slowData.waitUrl], (err, stdout, stderr) => {
      if (err) reject(new Error(`--wait failed: ${err.message} stderr=${stderr}`));
      else resolve(JSON.parse(stdout));
    });
  });
  assert.equal(slowCliOut.status, "completed");
  assert.equal(slowCliOut.output, "slow done");

  const queried = await mcpClient.callTool({
    name: GET_ASYNC_CELL_TASK_TOOL_NAME,
    arguments: { taskId: slowData.taskId },
  });
  assert.equal(JSON.parse(queried.content[0].text).status, "completed");

  // 3. Non-terminating Cell 4 triggers early matched wakeup via watchOutputPattern
  const c4Res = await mcpClient.callTool({
    name: RUN_CELL_ASYNC_TOOL_NAME,
    arguments: {
      cellId: "cell-4-launch-tunnel",
      watchOutputPattern: "trycloudflare\\.com[\\s\\S]*Bearer Token",
      initialWaitMs: 40,
      pollIntervalMs: 200,
    },
  });
  const c4Data = JSON.parse(c4Res.content[0].text);
  assert.equal(c4Data.status, "running");

  const c4CliOut = await new Promise((resolve, reject) => {
    execFile(process.execPath, [COLAB_SERVER_PATH, "--wait", c4Data.waitUrl], (err, stdout, stderr) => {
      if (err) reject(new Error(`--wait cell4 failed: ${err.message} stderr=${stderr}`));
      else resolve(JSON.parse(stdout));
    });
  });
  assert.equal(c4CliOut.status, "matched");
  assert.ok(c4CliOut.output.includes("https://demo-abc.trycloudflare.com"));

  // 4. Closing Colab WebSocket immediately fails & wakes pending --wait CLI
  const hangRes = await mcpClient.callTool({
    name: RUN_CELL_ASYNC_TOOL_NAME,
    arguments: { cellId: "cell-hang", initialWaitMs: 20 },
  });
  const hangData = JSON.parse(hangRes.content[0].text);
  assert.equal(hangData.status, "running");

  const hangWaitPromise = new Promise((resolve) => {
    execFile(process.execPath, [COLAB_SERVER_PATH, "--wait", hangData.waitUrl], (err, stdout) => {
      resolve({ exitCode: err?.code ?? 0, data: JSON.parse(stdout) });
    });
  });
  setTimeout(() => mockColabWs.close(), 100);
  const hangOutcome = await hangWaitPromise;
  assert.equal(hangOutcome.exitCode, 1);
  assert.equal(hangOutcome.data.status, "failed");
  assert.match(hangOutcome.data.error, /connection closed/i);
});

test("GPU tier notebook resolution, ordered allowedGpus priority, and force_reconnect token rotation", async (t) => {
  assert.deepEqual([...DEFAULT_COLAB_GPU_PRIORITY], ["G4", "A100", "L4", "T4"]);
  assert.ok(resolveColabNotebookUrl("", "G4").endsWith("/google_flow_worker_g4.ipynb"));
  assert.ok(resolveColabNotebookUrl("", "A100").endsWith("/google_flow_worker_a100.ipynb"));
  assert.ok(resolveColabNotebookUrl("", "L4").endsWith("/google_flow_worker.ipynb"));
  assert.ok(resolveColabNotebookUrl("", "T4").endsWith("/google_flow_worker_t4.ipynb"));
  assert.throws(() => resolveColabNotebookUrl("", "H999"), /Unsupported gpu_type/);

  // User list order directly controls GPU priority
  const customOrder = buildColabFallbackCandidates(["A100", "G4", "L4", "T4"]);
  assert.deepEqual(
    customOrder.map((c) => c.gpuType),
    ["A100", "G4", "L4", "T4"]
  );
  assert.ok(customOrder[0].notebookUrl.endsWith("/google_flow_worker_a100.ipynb"));

  const g4First = buildColabFallbackCandidates(["G4", "A100", "L4"]);
  assert.deepEqual(
    g4First.map((c) => c.gpuType),
    ["G4", "A100", "L4"]
  );
  assert.ok(g4First[0].notebookUrl.endsWith("/google_flow_worker_g4.ipynb"));

  const l4ThenT4 = buildColabFallbackCandidates(["L4", "T4"]);
  assert.deepEqual(
    l4ThenT4.map((c) => c.gpuType),
    ["L4", "T4"]
  );

  const t4ThenL4 = buildColabFallbackCandidates(["T4", "L4"]);
  assert.deepEqual(
    t4ThenL4.map((c) => c.gpuType),
    ["T4", "L4"]
  );

  const unrestricted = buildColabFallbackCandidates([]);
  assert.deepEqual(
    unrestricted.map((c) => c.gpuType),
    ["G4", "A100", "L4", "T4"]
  );

  // P1-5 regression: full GPU names match via word-boundary regex, and non-Colab allowlists NEVER silently fall back to L4
  const fullNames = buildColabFallbackCandidates([
    "NVIDIA RTX PRO 6000 Blackwell Server Edition",
    "NVIDIA A100-SXM4-40GB",
    "NVIDIA L4",
    "Tesla T4",
  ]);
  assert.deepEqual(
    fullNames.map((c) => c.gpuType),
    ["G4", "A100", "L4", "T4"]
  );
  const h100Only = buildColabFallbackCandidates(["H100", "RTX 4090"]);
  assert.deepEqual(h100Only, [], "Explicit non-Colab allowlist must not silently fall back to disallowed L4");

  const customDrive = buildColabFallbackCandidates(
    ["T4", "L4", "G4", "A100"],
    "https://colab.research.google.com/drive/1customId"
  );
  assert.equal(customDrive.length, 1);
  assert.equal(customDrive[0].gpuType, "CUSTOM");

  // force_reconnect rotates proxy token and opens next GPU notebook
  const openedUrls = [];
  const sockets = [];
  const { server, bridge } = createColabMcpServer({
    host: "127.0.0.1",
    connectionTimeoutMs: 5000,
    openBrowser: (url) => {
      openedUrls.push(url);
      const hash = new URL(url).hash.replace(/^#/, "");
      const params = new URLSearchParams(hash);
      const token = params.get("mcpProxyToken");
      const port = params.get("mcpProxyPort");
      const ws = new WebSocket(`ws://127.0.0.1:${port}/?access_token=${encodeURIComponent(token)}`, ["mcp"], {
        headers: { Origin: "https://colab.research.google.com" },
      });
      sockets.push(ws);
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg.method === "initialize") {
          ws.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocolVersion: "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: { name: "mock-colab", version: "1.0.0" },
              },
            })
          );
        }
      });
    },
  });
  await bridge.start();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const mcpClient = new Client({ name: "test-gpu-switch", version: "1.0.0" }, { capabilities: {} });
  await mcpClient.connect(clientTransport);
  t.after(async () => {
    for (const s of sockets) {
      try { s.close(); } catch {}
    }
    await mcpClient.close().catch(() => {});
    await bridge.close().catch(() => {});
  });

  const first = await mcpClient.callTool({
    name: OPEN_COLAB_TOOL_NAME,
    arguments: { gpu_type: "G4" },
  });
  assert.equal(first.structuredContent.result, true);
  assert.equal(first.structuredContent.gpuType, "G4");
  assert.ok(openedUrls[0].includes("google_flow_worker_g4.ipynb"));
  const firstToken = new URLSearchParams(new URL(openedUrls[0]).hash.slice(1)).get("mcpProxyToken");

  const second = await mcpClient.callTool({
    name: OPEN_COLAB_TOOL_NAME,
    arguments: { gpu_type: "A100", force_reconnect: true },
  });
  assert.equal(second.structuredContent.result, true);
  assert.equal(second.structuredContent.gpuType, "A100");
  assert.ok(openedUrls[1].includes("google_flow_worker_a100.ipynb"));
  const secondToken = new URLSearchParams(new URL(openedUrls[1]).hash.slice(1)).get("mcpProxyToken");
  assert.notEqual(firstToken, secondToken, "force_reconnect must rotate proxy token");

  // P1-4 regression: half-open / disconnected state with force_reconnect=true MUST still rotate token & close stale WS
  for (const s of sockets) {
    try { s.close(); } catch {}
  }
  await new Promise((r) => setTimeout(r, 40));
  const tokenBeforeHalfOpen = bridge.token;
  // Open raw WS without completing MCP initialize handshake (bridge.isConnected() stays false while activeWs is open)
  const halfOpenWs = new WebSocket(
    `ws://127.0.0.1:${bridge.port}/?access_token=${encodeURIComponent(tokenBeforeHalfOpen)}`,
    ["mcp"],
    { headers: { Origin: "https://colab.research.google.com" } }
  );
  await new Promise((resolve) => halfOpenWs.once("open", resolve));
  sockets.push(halfOpenWs);
  assert.equal(bridge.isConnected(), false);

  const third = await mcpClient.callTool({
    name: OPEN_COLAB_TOOL_NAME,
    arguments: { gpu_type: "L4", force_reconnect: true },
  });
  assert.equal(third.structuredContent.result, true);
  assert.equal(third.structuredContent.gpuType, "L4");
  const thirdToken = new URLSearchParams(new URL(openedUrls[2]).hash.slice(1)).get("mcpProxyToken");
  assert.notEqual(tokenBeforeHalfOpen, thirdToken, "force_reconnect must rotate token even when previous WS was half-open");
});
