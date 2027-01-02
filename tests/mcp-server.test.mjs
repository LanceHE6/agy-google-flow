import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const SERVER_PATH = path.join(PLUGIN_ROOT, "server", "index.mjs");

const EXPECTED_TOOLS = [
  "open_studio",
  "set_auth_status",
  "create_job",
  "update_job",
  "get_state",
  "update_settings",
  "delete_job",
  "get_media_preview",
  "browser_import_cookies",
  "browser_check_auth",
  "browser_clear_auth",
  "browser_open_login_window",
  "flow_get_account_status",
  "flow_generate",
  "flow_get_job",
  "flow_cancel_job",
  "flow_list_models",
  "save_media_copy",
  "delete_media",
  "upload_reference_media",
  "browse_directories",
  "flow_list_projects",
  "flow_select_project",
  "flow_create_project",
  "flow_sync_project_media",
  "check_plugin_update",
  "apply_plugin_update",
  "flow_list_workflows",
  "flow_get_workflow",
  "flow_save_workflow",
  "flow_patch_workflow",
  "flow_delete_workflow",
  "flow_run_workflow",
  "flow_resume_workflow_run",
  "flow_get_workflow_run",
  "flow_cancel_workflow_run",
  "export_workflow",
  "import_workflow",
  "list_workflow_runs",
  "studio_check_revision",
  "flow_extract_keyframes",
  "flow_check_remote_worker",
  "flow_shutdown_remote_worker",
  "flow_configure_remote_worker",
];

function makeTempDir(prefix = "flow-mcp-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("MCP stdio server exposes resource + all 24 tools with unified error envelopes", async (t) => {
  const dataDir = makeTempDir();
  const mockServer = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<!doctype html><html><head><title>Mock Flow</title></head><body><button>Sign in</button></body></html>");
  });

  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const addr = mockServer.address();
  const mockUrl = `http://127.0.0.1:${addr.port}/`;

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH, `--data-dir=${dataDir}`],
    cwd: PLUGIN_ROOT,
    env: {
      ...process.env,
      DISPLAY: "",
      WAYLAND_DISPLAY: "",
    },
    stderr: "pipe",
  });

  const stderrChunks = [];
  if (transport.stderr) {
    transport.stderr.on("data", (d) => stderrChunks.push(d.toString("utf8")));
  }

  const client = new Client(
    { name: "mcp-server-test-client", version: "1.0.0" },
    { capabilities: {} }
  );

  t.after(async () => {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    await new Promise((resolve) => mockServer.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await client.connect(transport);

  // 1. Verify resource + CSP metadata
  const resourcesRes = await client.listResources();
  const studioRes = resourcesRes.resources.find((r) => r.uri === "ui://google-flow/studio.html");
  assert.ok(studioRes, "studio.html resource should be listed");
  assert.equal(studioRes.mimeType, "text/html;profile=mcp-app");
  const listDomains = studioRes._meta?.ui?.csp?.resourceDomains || [];
  assert.equal(listDomains.length, 1, "CSP resourceDomains must expose only the loopback media server origin");
  assert.match(listDomains[0], /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(studioRes._meta?.ui?.prefersBorder, false);

  const readRes = await client.readResource({ uri: "ui://google-flow/studio.html" });
  assert.ok(readRes.contents[0].text.includes("<!doctype html>") || readRes.contents[0].text.includes("<html"));
  assert.deepEqual(readRes.contents[0]._meta?.ui?.csp, studioRes._meta?.ui?.csp);
  assert.equal(readRes.contents[0]._meta?.ui?.prefersBorder, false);

  // 2. Verify all 24 tools & app-only visibility on new tools
  const toolsRes = await client.listTools();
  const toolNames = toolsRes.tools.map((tool) => tool.name).sort();
  assert.deepEqual(toolNames, [...EXPECTED_TOOLS].sort());
  const delMediaTool = toolsRes.tools.find((tool) => tool.name === "delete_media");
  const uploadRefTool = toolsRes.tools.find((tool) => tool.name === "upload_reference_media");
  const browseDirTool = toolsRes.tools.find((tool) => tool.name === "browse_directories");
  const openLoginTool = toolsRes.tools.find((tool) => tool.name === "browser_open_login_window");
  const checkUpdateTool = toolsRes.tools.find((tool) => tool.name === "check_plugin_update");
  const applyUpdateTool = toolsRes.tools.find((tool) => tool.name === "apply_plugin_update");
  const exportWfTool = toolsRes.tools.find((tool) => tool.name === "export_workflow");
  const importWfTool = toolsRes.tools.find((tool) => tool.name === "import_workflow");
  const listRunsTool = toolsRes.tools.find((tool) => tool.name === "list_workflow_runs");
  const patchWfTool = toolsRes.tools.find((tool) => tool.name === "flow_patch_workflow");
  const runWfTool = toolsRes.tools.find((tool) => tool.name === "flow_run_workflow");
  assert.deepEqual(delMediaTool._meta?.ui?.visibility, ["app"]);
  assert.deepEqual(uploadRefTool._meta?.ui?.visibility, ["app"]);
  assert.deepEqual(browseDirTool._meta?.ui?.visibility, ["app"]);
  assert.deepEqual(openLoginTool._meta?.ui?.visibility, ["app"]);
  assert.deepEqual(checkUpdateTool._meta?.ui?.visibility, ["app"]);
  assert.deepEqual(applyUpdateTool._meta?.ui?.visibility, ["app"]);
  assert.equal(exportWfTool._meta?.ui?.visibility, undefined);
  assert.equal(importWfTool._meta?.ui?.visibility, undefined);
  assert.equal(listRunsTool._meta?.ui?.visibility, undefined);
  assert.equal(patchWfTool._meta?.ui?.visibility, undefined);
  assert.equal(runWfTool._meta?.ui?.visibility, undefined);

  // Verify browse_directories lists and creates subdirectories safely
  const browseRes = await client.callTool({
    name: "browse_directories",
    arguments: { path: dataDir, createFolder: "custom_out" },
  });
  assert.equal(browseRes.structuredContent.ok, true);
  assert.equal(browseRes.structuredContent.currentPath, path.join(dataDir, "custom_out"));
  assert.ok(fs.existsSync(path.join(dataDir, "custom_out")));

  // 3. open_studio (gallery default + workflow view extension)
  const openRes = await client.callTool({
    name: "open_studio",
    arguments: { notice: "ready" },
  });
  assert.equal(openRes.isError, undefined);
  assert.equal(openRes.structuredContent.ok, true);
  assert.equal(openRes.structuredContent.notice, "ready");
  assert.equal(openRes.structuredContent.view, null);
  assert.equal(openRes.structuredContent.workflowId, null);

  const openWfRes = await client.callTool({
    name: "open_studio",
    arguments: { view: "workflow", workflowId: "preset_t2i_pick_i2v" },
  });
  assert.equal(openWfRes.isError, undefined);
  assert.equal(openWfRes.structuredContent.ok, true);
  assert.equal(openWfRes.structuredContent.view, "workflow");
  assert.equal(openWfRes.structuredContent.workflowId, "preset_t2i_pick_i2v");

  // 4. set_auth_status
  const authRes = await client.callTool({
    name: "set_auth_status",
    arguments: { status: "logged_in", accountHint: "tester@example.com", notes: "ok" },
  });
  assert.equal(authRes.structuredContent.ok, true);
  assert.equal(authRes.structuredContent.auth.status, "logged_in");

  // 5. update_settings
  const settingsRes = await client.callTool({
    name: "update_settings",
    arguments: {
      proxyServer: "http://127.0.0.1:7890",
      maxCreditsPerJob: 80,
      defaultVideoModel: "Veo 3.1 - Lite",
    },
  });
  assert.equal(settingsRes.structuredContent.ok, true);
  assert.equal(settingsRes.structuredContent.settings.proxyServer, "http://127.0.0.1:7890");
  assert.equal(settingsRes.structuredContent.settings.maxCreditsPerJob, 80);

  // Clear proxy before local mock URL browser checks
  await client.callTool({
    name: "update_settings",
    arguments: { proxyServer: "" },
  });

  // 6. get_state
  const stateRes = await client.callTool({ name: "get_state", arguments: {} });
  assert.equal(stateRes.structuredContent.ok, true);
  assert.equal(stateRes.structuredContent.auth.accountHint, "tester@example.com");

  // 7. flow_list_models
  const modelsRes = await client.callTool({ name: "flow_list_models", arguments: {} });
  assert.equal(modelsRes.structuredContent.ok, true);
  assert.equal(modelsRes.structuredContent.defaults.image, "Nano Banana 3");
  assert.equal(modelsRes.structuredContent.defaults.video, "Omni 1.2 Flash");

  // 8. flow_get_account_status (offline cached)
  const acctRes = await client.callTool({
    name: "flow_get_account_status",
    arguments: { refresh: false },
  });
  assert.equal(acctRes.structuredContent.ok, true);
  assert.equal(acctRes.structuredContent.auth.status, "logged_in");

  // 9. create_job + update_job + get_media_preview + save_media_copy
  const imgFile = path.join(dataDir, "outputs", "sample.png");
  const vidFile = path.join(dataDir, "outputs", "sample.mp4");
  fs.writeFileSync(imgFile, Buffer.from("png-content"));
  fs.writeFileSync(vidFile, Buffer.from("mp4-content"));

  const createRes = await client.callTool({
    name: "create_job",
    arguments: { mode: "image", prompt: "test prompt", count: 1 },
  });
  assert.equal(createRes.structuredContent.ok, true);
  const createdJobId = createRes.structuredContent.job.id;

  const updateRes = await client.callTool({
    name: "update_job",
    arguments: {
      jobId: createdJobId,
      status: "completed",
      outputPaths: [imgFile, vidFile],
      creditsCost: 0,
    },
  });
  assert.equal(updateRes.structuredContent.ok, true);
  assert.equal(updateRes.structuredContent.job.status, "completed");

  const imgPreview = await client.callTool({
    name: "get_media_preview",
    arguments: { path: imgFile },
  });
  assert.equal(imgPreview.structuredContent.ok, true);
  assert.equal(imgPreview.structuredContent.previewable, true);
  assert.ok(imgPreview.structuredContent.dataUrl.startsWith("data:image/png;base64,"));

  const vidPreviewDefault = await client.callTool({
    name: "get_media_preview",
    arguments: { path: vidFile },
  });
  assert.equal(vidPreviewDefault.structuredContent.dataUrl, null, "Default video preview must not inline video base64");
  assert.equal(vidPreviewDefault.structuredContent.previewable, true, "Default video preview exposes localhost streamUrl");
  assert.match(vidPreviewDefault.structuredContent.streamUrl, /^http:\/\/127\.0\.0\.1:\d+\/media\?token=/);

  // Verify the localhost streamUrl serves byte ranges and rejects invalid tokens
  const rangeRes = await fetch(vidPreviewDefault.structuredContent.streamUrl, {
    headers: { Range: "bytes=0-3" },
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(await rangeRes.text(), "mp4-");

  const badTokenUrl = vidPreviewDefault.structuredContent.streamUrl.replace(/token=[^&]+/, "token=invalid");
  const forbiddenRes = await fetch(badTokenUrl);
  assert.equal(forbiddenRes.status, 403);

  const vidPreviewInline = await client.callTool({
    name: "get_media_preview",
    arguments: { path: vidFile, includeVideoDataUrl: true },
  });
  assert.equal(vidPreviewInline.structuredContent.previewable, true);
  assert.ok(vidPreviewInline.structuredContent.dataUrl.startsWith("data:video/mp4;base64,"));

  const exportTarget = path.join(dataDir, "exported-copy.png");
  const copyRes = await client.callTool({
    name: "save_media_copy",
    arguments: { sourcePath: imgFile, targetPath: exportTarget },
  });
  assert.equal(copyRes.structuredContent.ok, true);
  assert.equal(copyRes.structuredContent.savedPath, exportTarget);
  assert.equal(fs.readFileSync(exportTarget, "utf8"), "png-content");

  // 10. flow_generate (wait: false) -> flow_get_job -> flow_cancel_job -> delete_job
  const genRes = await client.callTool({
    name: "flow_generate",
    arguments: { mode: "image", prompt: "async queued test", wait: false },
  });
  assert.equal(genRes.structuredContent.ok, true);
  const genJobId = genRes.structuredContent.job.id;

  const getJobRes = await client.callTool({
    name: "flow_get_job",
    arguments: { jobId: genJobId },
  });
  assert.equal(getJobRes.structuredContent.ok, true);
  assert.equal(getJobRes.structuredContent.job.id, genJobId);

  const cancelRes = await client.callTool({
    name: "flow_cancel_job",
    arguments: { jobId: genJobId },
  });
  assert.equal(cancelRes.structuredContent.ok, true);

  const delRes = await client.callTool({
    name: "delete_job",
    arguments: { jobId: genJobId },
  });
  assert.equal(delRes.structuredContent.ok, true);
  assert.equal(delRes.structuredContent.deleted, true);

  // 11. browser_import_cookies + browser_check_auth + browser_clear_auth against local 127.0.0.1 server
  const importRes = await client.callTool({
    name: "browser_import_cookies",
    arguments: { cookiesText: "SID=localtest; HSID=localtest2", url: mockUrl },
  });
  assert.equal(importRes.isError, undefined);
  assert.equal(importRes.structuredContent.ok, true);
  assert.equal(importRes.structuredContent.importedCount, 2);

  const checkAuthRes = await client.callTool({
    name: "browser_check_auth",
    arguments: { url: mockUrl },
  });
  assert.equal(checkAuthRes.isError, undefined);
  assert.equal(checkAuthRes.structuredContent.ok, true);

  const clearAuthRes = await client.callTool({
    name: "browser_clear_auth",
    arguments: {},
  });
  assert.equal(clearAuthRes.structuredContent.ok, true);
  assert.equal(clearAuthRes.structuredContent.cleared, true);
  assert.equal(clearAuthRes.structuredContent.state.auth.status, "logged_out");

  // 12. Structured error envelopes (must never throw raw uncaught errors)
  const missingRefErr = await client.callTool({
    name: "flow_generate",
    arguments: { mode: "image", prompt: "bad ref", referenceImagePath: path.join(dataDir, "missing.png") },
  });
  assert.equal(missingRefErr.isError, true);
  assert.equal(missingRefErr.structuredContent.ok, false);
  assert.equal(missingRefErr.structuredContent.code, "INVALID_ARGUMENT");

  const badVideoArErr = await client.callTool({
    name: "flow_generate",
    arguments: { mode: "video", prompt: "bad ar", aspectRatio: "1:1" },
  });
  assert.equal(badVideoArErr.isError, true);
  assert.equal(badVideoArErr.structuredContent.ok, false);
  assert.equal(badVideoArErr.structuredContent.code, "INVALID_ARGUMENT");

  const badCookieErr = await client.callTool({
    name: "browser_import_cookies",
    arguments: { cookiesText: "{invalid-json" },
  });
  assert.equal(badCookieErr.isError, true);
  assert.equal(badCookieErr.structuredContent.ok, false);
  assert.equal(badCookieErr.structuredContent.code, "INVALID_ARGUMENT");

  const unknownJobErr = await client.callTool({
    name: "flow_get_job",
    arguments: { jobId: "non_existent_job" },
  });
  assert.equal(unknownJobErr.isError, true);
  assert.equal(unknownJobErr.structuredContent.ok, false);
  assert.equal(unknownJobErr.structuredContent.code, "NOT_FOUND");

  const traversalErr = await client.callTool({
    name: "save_media_copy",
    arguments: { sourcePath: "/etc/passwd" },
  });
  assert.equal(traversalErr.isError, true);
  assert.equal(traversalErr.structuredContent.ok, false);
  assert.equal(traversalErr.structuredContent.code, "ACCESS_DENIED");

  // 13. upload_reference_media + create_job integration + validation errors
  const sampleRefB64 = Buffer.from("uploaded-png-bytes").toString("base64");
  const uploadRes = await client.callTool({
    name: "upload_reference_media",
    arguments: {
      filename: "../bad-dir/ref-photo.png",
      mimeType: "image/png",
      dataBase64: `data:image/png;base64,${sampleRefB64}`,
    },
  });
  assert.equal(uploadRes.isError, undefined);
  assert.equal(uploadRes.structuredContent.ok, true);
  assert.ok(uploadRes.structuredContent.path.startsWith(path.join(dataDir, "uploads") + path.sep));
  assert.equal(uploadRes.structuredContent.mimeType, "image/png");
  assert.equal(uploadRes.structuredContent.bytes, 18);

  const refJobRes = await client.callTool({
    name: "create_job",
    arguments: {
      mode: "image",
      prompt: "use uploaded ref",
      referenceImagePaths: [uploadRes.structuredContent.path],
    },
  });
  assert.equal(refJobRes.isError, undefined);
  assert.equal(refJobRes.structuredContent.ok, true);
  assert.deepEqual(refJobRes.structuredContent.job.referenceImagePaths, [
    uploadRes.structuredContent.path,
  ]);

  const badUploadExtErr = await client.callTool({
    name: "upload_reference_media",
    arguments: {
      filename: "photo.bmp",
      mimeType: "image/png",
      dataBase64: sampleRefB64,
    },
  });
  assert.equal(badUploadExtErr.isError, true);
  assert.equal(badUploadExtErr.structuredContent.ok, false);
  assert.equal(badUploadExtErr.structuredContent.code, "INVALID_ARGUMENT");

  // 14. delete_media (single output removal, missing file cleanup, unrecorded rejection) + delete_job({ deleteFiles })
  const delImgRes = await client.callTool({
    name: "delete_media",
    arguments: { path: imgFile, jobId: createdJobId },
  });
  assert.equal(delImgRes.isError, undefined);
  assert.equal(delImgRes.structuredContent.ok, true);
  assert.equal(delImgRes.structuredContent.deleted, true);
  assert.equal(delImgRes.structuredContent.deletedFile, true);
  assert.equal(delImgRes.structuredContent.removedJob, false);
  assert.equal(fs.existsSync(imgFile), false);
  assert.equal(fs.existsSync(vidFile), true);

  // Remove vidFile on disk manually first, then call delete_media -> cleans stale DB record & empty job
  fs.unlinkSync(vidFile);
  const delMissingVidRes = await client.callTool({
    name: "delete_media",
    arguments: { path: vidFile, jobId: createdJobId },
  });
  assert.equal(delMissingVidRes.isError, undefined);
  assert.equal(delMissingVidRes.structuredContent.ok, true);
  assert.equal(delMissingVidRes.structuredContent.deleted, true);
  assert.equal(delMissingVidRes.structuredContent.deletedFile, false);
  assert.equal(delMissingVidRes.structuredContent.removedJob, true);

  const delMediaDenied = await client.callTool({
    name: "delete_media",
    arguments: { path: "/etc/passwd" },
  });
  assert.equal(delMediaDenied.isError, true);
  assert.equal(delMediaDenied.structuredContent.code, "ACCESS_DENIED");

  const delMediaMissingJob = await client.callTool({
    name: "delete_media",
    arguments: { path: imgFile, jobId: "no_such_job" },
  });
  assert.equal(delMediaMissingJob.isError, true);
  assert.equal(delMediaMissingJob.structuredContent.code, "NOT_FOUND");

  // delete_job with deleteFiles: true removes unreferenced output on disk
  const tempOut = path.join(dataDir, "outputs", "to-wipe.png");
  fs.writeFileSync(tempOut, Buffer.from("wipe-me"));
  const wipeJobCreate = await client.callTool({
    name: "create_job",
    arguments: { mode: "image", prompt: "wipe test" },
  });
  const wipeJobId = wipeJobCreate.structuredContent.job.id;
  await client.callTool({
    name: "update_job",
    arguments: { jobId: wipeJobId, status: "completed", outputPaths: [tempOut] },
  });
  const wipeDelRes = await client.callTool({
    name: "delete_job",
    arguments: { jobId: wipeJobId, deleteFiles: true },
  });
  assert.equal(wipeDelRes.structuredContent.ok, true);
  assert.equal(wipeDelRes.structuredContent.deleted, true);
  assert.equal(fs.existsSync(tempOut), false);

  // 15. Large upload_reference_media payloads over StdioServerTransport (8 MiB succeeds, 10 MiB + 1 B rejects cleanly without closing transport)
  const eightMiBBytes = Buffer.alloc(8 * 1024 * 1024, 0x41);
  const eightMiBRes = await client.callTool({
    name: "upload_reference_media",
    arguments: {
      filename: "large-8mb.png",
      mimeType: "image/png",
      dataBase64: eightMiBBytes.toString("base64"),
    },
  });
  assert.equal(eightMiBRes.isError, undefined);
  assert.equal(eightMiBRes.structuredContent.ok, true);
  assert.equal(eightMiBRes.structuredContent.bytes, 8 * 1024 * 1024);
  assert.equal(fs.existsSync(eightMiBRes.structuredContent.path), true);

  const overLimitBytes = Buffer.alloc(10 * 1024 * 1024 + 1, 0x42);
  const overLimitRes = await client.callTool({
    name: "upload_reference_media",
    arguments: {
      filename: "too-big.png",
      mimeType: "image/png",
      dataBase64: overLimitBytes.toString("base64"),
    },
  });
  assert.equal(overLimitRes.isError, true);
  assert.equal(overLimitRes.structuredContent.ok, false);
  assert.equal(overLimitRes.structuredContent.code, "INVALID_ARGUMENT");

  // Confirm stdio transport remains open after large payload & rejection
  const afterLargeState = await client.callTool({ name: "get_state", arguments: {} });
  assert.equal(afterLargeState.structuredContent.ok, true);

  // 16. Workflow MCP tools (presets, save/duplicate, export/import, picker waiting_input + resume, cancel, failure envelope, media preview/copy hook)
  const listWfRes = await client.callTool({ name: "flow_list_workflows", arguments: {} });
  assert.equal(listWfRes.isError, undefined);
  assert.equal(listWfRes.structuredContent.ok, true);
  assert.equal(listWfRes.structuredContent.presets.length, 7);
  assert.ok(
    listWfRes.structuredContent.presets.some((p) => p.id === "preset_minimax_h3_r2v"),
    "preset_minimax_h3_r2v should be listed in presets"
  );
  assert.ok(
    listWfRes.structuredContent.presets.some((p) => p.id === "preset_minimax_h3_keyframe_drama"),
    "preset_minimax_h3_keyframe_drama should be listed in presets"
  );
  assert.equal(listWfRes.structuredContent.workflows.length, 0);

  const getPresetRes = await client.callTool({
    name: "flow_get_workflow",
    arguments: { id: "preset_continuous_shot" },
  });
  assert.equal(getPresetRes.isError, undefined);
  assert.equal(getPresetRes.structuredContent.workflow.isPreset, true);

  const missingWfErr = await client.callTool({
    name: "flow_get_workflow",
    arguments: { id: "wf_does_not_exist" },
  });
  assert.equal(missingWfErr.isError, true);
  assert.equal(missingWfErr.structuredContent.code, "NOT_FOUND");

  // Read-only preset cannot be overwritten
  const overwritePresetErr = await client.callTool({
    name: "flow_save_workflow",
    arguments: {
      id: "preset_t2i_pick_i2v",
      name: "Illegal Edit",
      nodes: [],
      edges: [],
    },
  });
  assert.equal(overwritePresetErr.isError, true);
  assert.equal(overwritePresetErr.structuredContent.code, "ACCESS_DENIED");

  // Duplicate preset
  const dupRes = await client.callTool({
    name: "flow_save_workflow",
    arguments: {
      duplicateFromId: "preset_t2i_pick_i2v",
      name: "Duplicated Workflow",
    },
  });
  assert.equal(dupRes.isError, undefined);
  assert.equal(dupRes.structuredContent.ok, true);
  const dupId = dupRes.structuredContent.workflow.id;
  assert.equal(dupRes.structuredContent.workflow.isPreset, false);

  // Cyclic graph rejected with INVALID_ARGUMENT
  const cycleErr = await client.callTool({
    name: "flow_save_workflow",
    arguments: {
      name: "Cycle",
      nodes: [
        { id: "t1", type: "template", position: { x: 0, y: 0 }, data: { config: { template: "{{a}}", variables: ["a"] } } },
        { id: "t2", type: "template", position: { x: 200, y: 0 }, data: { config: { template: "{{b}}", variables: ["b"] } } },
      ],
      edges: [
        { id: "e1", source: "t1", sourceHandle: "out", target: "t2", targetHandle: "var:b" },
        { id: "e2", source: "t2", sourceHandle: "out", target: "t1", targetHandle: "var:a" },
      ],
    },
  });
  assert.equal(cycleErr.isError, true);
  assert.equal(cycleErr.structuredContent.code, "INVALID_ARGUMENT");

  // Upload 2 candidate images & build media -> picker(pauseForSelection:true) -> output workflow
  const cand1Res = await client.callTool({
    name: "upload_reference_media",
    arguments: { filename: "cand-1.png", mimeType: "image/png", dataBase64: sampleRefB64 },
  });
  const cand2Res = await client.callTool({
    name: "upload_reference_media",
    arguments: { filename: "cand-2.png", mimeType: "image/png", dataBase64: sampleRefB64 },
  });
  const cand1Path = cand1Res.structuredContent.path;
  const cand2Path = cand2Res.structuredContent.path;

  const savePickerWfRes = await client.callTool({
    name: "flow_save_workflow",
    arguments: {
      name: "Picker Pause Resume Flow",
      description: "Tests waiting_input wake and resume",
      nodes: [
        {
          id: "m1",
          type: "media",
          position: { x: 0, y: 0 },
          data: { config: { mediaPaths: [cand1Path, cand2Path], mode: "list" } },
        },
        {
          id: "pick1",
          type: "picker",
          position: { x: 240, y: 0 },
          data: { config: { pauseForSelection: true, selectedIndices: [0] } },
        },
        {
          id: "out1",
          type: "output",
          position: { x: 480, y: 0 },
          data: { config: { label: "Final" } },
        },
      ],
      edges: [
        { id: "e_m_p", source: "m1", sourceHandle: "images", target: "pick1", targetHandle: "in" },
        { id: "e_p_o", source: "pick1", sourceHandle: "selected", target: "out1", targetHandle: "media" },
      ],
    },
  });
  assert.equal(savePickerWfRes.isError, undefined);
  const pickerWfId = savePickerWfRes.structuredContent.workflow.id;

  // Run workflow -> wakes immediately on waiting_input (within short timeout)
  const runPauseRes = await client.callTool({
    name: "flow_run_workflow",
    arguments: { workflowId: pickerWfId, wait: true, waitTimeoutMs: 5000 },
  });
  assert.equal(runPauseRes.isError, undefined);
  assert.equal(runPauseRes.structuredContent.ok, true);
  assert.equal(runPauseRes.structuredContent.timedOutWhileWaiting, false);
  assert.equal(runPauseRes.structuredContent.waitingForInput, true);
  assert.equal(runPauseRes.structuredContent.waitingNodeId, "pick1");
  assert.deepEqual(runPauseRes.structuredContent.candidates, [cand1Path, cand2Path]);
  const pausedRunId = runPauseRes.structuredContent.run.id;

  const getRunRes = await client.callTool({
    name: "flow_get_workflow_run",
    arguments: { runId: pausedRunId },
  });
  assert.equal(getRunRes.isError, undefined);
  assert.equal(getRunRes.structuredContent.run.status, "waiting_input");

  const listRunsRes = await client.callTool({
    name: "list_workflow_runs",
    arguments: { workflowId: pickerWfId, limit: 10 },
  });
  assert.equal(listRunsRes.isError, undefined);
  assert.equal(listRunsRes.structuredContent.runs.length, 1);
  assert.equal(listRunsRes.structuredContent.runs[0].nodeStates, undefined, "compact list omits nodeStates by default when limit > 1");
  assert.ok(
    listRunsRes.content[0].text.includes(pausedRunId),
    "list_workflow_runs text summary should expose runId to model"
  );

  // limit=1 includes full nodeStates for Studio canvas sync
  const listLatestRunRes = await client.callTool({
    name: "list_workflow_runs",
    arguments: { workflowId: pickerWfId, limit: 1 },
  });
  assert.equal(listLatestRunRes.isError, undefined);
  assert.ok(listLatestRunRes.structuredContent.runs[0].nodeStates?.pick1);

  // Patch workflow incrementally via flow_patch_workflow (without sending full graph)
  const patchRes = await client.callTool({
    name: "flow_patch_workflow",
    arguments: {
      id: pickerWfId,
      updateNodes: [{ id: "out1", label: "最终成果", configPatch: { label: "Updated Final" } }],
      autoLayout: true,
    },
  });
  assert.equal(patchRes.isError, undefined);
  assert.equal(patchRes.structuredContent.ok, true);
  assert.equal(patchRes.structuredContent.summary.autoLayoutApplied, true);
  assert.deepEqual(patchRes.structuredContent.summary.updatedNodeIds, ["out1"]);
  assert.equal(
    patchRes.structuredContent.workflow.nodes.find((n) => n.id === "out1").data.config.label,
    "Updated Final"
  );

  // Patch read-only preset without autoDuplicate -> ACCESS_DENIED
  const patchPresetErr = await client.callTool({
    name: "flow_patch_workflow",
    arguments: {
      id: "preset_t2i_pick_i2v",
      updateNodes: [{ id: "p1", configPatch: { text: "blocked" } }],
    },
  });
  assert.equal(patchPresetErr.isError, true);
  assert.equal(patchPresetErr.structuredContent.code, "ACCESS_DENIED");

  // Resume with second candidate -> completes immediately
  const resumeRes = await client.callTool({
    name: "flow_resume_workflow_run",
    arguments: { runId: pausedRunId, selectedIndices: [1], wait: true, waitTimeoutMs: 5000 },
  });
  assert.equal(resumeRes.isError, undefined);
  assert.equal(resumeRes.structuredContent.ok, true);
  assert.equal(resumeRes.structuredContent.timedOutWhileWaiting, false);
  assert.equal(resumeRes.structuredContent.run.status, "completed");
  assert.deepEqual(resumeRes.structuredContent.run.nodeStates.out1.outputs.items, [cand2Path]);

  // Cancel a waiting_input run
  const runPause2Res = await client.callTool({
    name: "flow_run_workflow",
    arguments: { workflowId: pickerWfId, force: true, wait: true, waitTimeoutMs: 5000 },
  });
  assert.equal(runPause2Res.structuredContent.waitingForInput, true);
  const pausedRun2Id = runPause2Res.structuredContent.run.id;
  const cancelWfRunRes = await client.callTool({
    name: "flow_cancel_workflow_run",
    arguments: { runId: pausedRun2Id },
  });
  assert.equal(cancelWfRunRes.isError, undefined);
  assert.equal(cancelWfRunRes.structuredContent.cancelled, true);
  assert.equal(cancelWfRunRes.structuredContent.run.status, "cancelled");

  // Failed workflow run returns structured errorEnvelope with run
  const emptyPromptWf = await client.callTool({
    name: "flow_save_workflow",
    arguments: {
      name: "Failing Flow",
      nodes: [
        { id: "p_empty", type: "prompt", position: { x: 0, y: 0 }, data: { config: { text: "" } } },
        { id: "img_fail", type: "image_gen", position: { x: 200, y: 0 }, data: { config: { prompt: "" } } },
      ],
      edges: [
        { id: "e_pf", source: "p_empty", sourceHandle: "out", target: "img_fail", targetHandle: "prompt" },
      ],
    },
  });
  const failWfId = emptyPromptWf.structuredContent.workflow.id;
  const failRunRes = await client.callTool({
    name: "flow_run_workflow",
    arguments: { workflowId: failWfId, wait: true, waitTimeoutMs: 5000 },
  });
  assert.equal(failRunRes.isError, true);
  assert.equal(failRunRes.structuredContent.ok, false);
  assert.equal(failRunRes.structuredContent.code, "INVALID_ARGUMENT");
  assert.equal(failRunRes.structuredContent.run.status, "failed");

  // Export & import sanitization round-trip
  const exportRes = await client.callTool({
    name: "export_workflow",
    arguments: { id: pickerWfId },
  });
  assert.equal(exportRes.isError, undefined);
  assert.equal(exportRes.structuredContent.ok, true);
  assert.equal(exportRes.structuredContent.format, "google-flow-workflow");
  assert.equal(exportRes.structuredContent.version, 1);
  assert.ok(
    exportRes.content[0].text.includes('"format": "google-flow-workflow"'),
    "export_workflow text content should include sanitized JSON for model callers"
  );
  const exportedMediaNode = exportRes.structuredContent.workflow.nodes.find((n) => n.id === "m1");
  assert.deepEqual(exportedMediaNode.data.config.mediaPaths, []);
  assert.equal(exportedMediaNode.data.config.placeholderFilenames.length, 2);
  assert.ok(!JSON.stringify(exportRes.structuredContent.workflow).includes(dataDir));

  const importRes2 = await client.callTool({
    name: "import_workflow",
    arguments: { jsonText: exportRes.structuredContent.jsonText },
  });
  assert.equal(importRes2.isError, undefined);
  assert.equal(importRes2.structuredContent.ok, true);
  const importedId = importRes2.structuredContent.workflow.id;
  assert.notEqual(importedId, pickerWfId);

  const badImportErr = await client.callTool({
    name: "import_workflow",
    arguments: { jsonText: "{not-json" },
  });
  assert.equal(badImportErr.isError, true);
  assert.equal(badImportErr.structuredContent.code, "INVALID_ARGUMENT");

  // Delete user workflows & reject preset deletion
  const delPresetErr = await client.callTool({
    name: "flow_delete_workflow",
    arguments: { id: "preset_t2i_pick_i2v" },
  });
  assert.equal(delPresetErr.isError, true);
  assert.equal(delPresetErr.structuredContent.code, "INVALID_ARGUMENT");

  for (const idToDel of [dupId, pickerWfId, failWfId, importedId]) {
    const delWfRes = await client.callTool({
      name: "flow_delete_workflow",
      arguments: { id: idToDel },
    });
    assert.equal(delWfRes.isError, undefined);
    assert.equal(delWfRes.structuredContent.deleted, true);
  }

  // get_media_preview & save_media_copy allow workflow-frames & uploaded media while rejecting unrecorded outputs & escaping symlinks
  const wfFramesDir = path.join(dataDir, "workflow-frames");
  fs.mkdirSync(wfFramesDir, { recursive: true });
  const framePng = path.join(wfFramesDir, "frame_sample.png");
  fs.writeFileSync(framePng, Buffer.from("frame-png-bytes"));

  const framePreview = await client.callTool({
    name: "get_media_preview",
    arguments: { path: framePng },
  });
  assert.equal(framePreview.isError, undefined);
  assert.equal(framePreview.structuredContent.previewable, true);
  assert.ok(framePreview.structuredContent.dataUrl.startsWith("data:image/png;base64,"));

  const frameCopyTarget = path.join(dataDir, "copied-frame.png");
  const frameCopyRes = await client.callTool({
    name: "save_media_copy",
    arguments: { sourcePath: framePng, targetPath: frameCopyTarget },
  });
  assert.equal(frameCopyRes.isError, undefined);
  assert.equal(fs.readFileSync(frameCopyTarget, "utf8"), "frame-png-bytes");

  const unrecordedOut = path.join(dataDir, "outputs", "unrecorded.png");
  fs.writeFileSync(unrecordedOut, Buffer.from("secret"));
  const unrecordedErr = await client.callTool({
    name: "get_media_preview",
    arguments: { path: unrecordedOut },
  });
  assert.equal(unrecordedErr.isError, true);
  assert.equal(unrecordedErr.structuredContent.code, "ACCESS_DENIED");

  const outsideFile = path.join(os.tmpdir(), `outside-wf-${Date.now()}.png`);
  fs.writeFileSync(outsideFile, Buffer.from("outside"));
  const symlinkFrame = path.join(wfFramesDir, "symlink-escape.png");
  fs.symlinkSync(outsideFile, symlinkFrame);
  t.after(() => fs.rmSync(outsideFile, { force: true }));

  const symlinkPreviewErr = await client.callTool({
    name: "get_media_preview",
    arguments: { path: symlinkFrame },
  });
  assert.equal(symlinkPreviewErr.isError, true);
  assert.equal(symlinkPreviewErr.structuredContent.code, "ACCESS_DENIED");

  const symlinkCopyErr = await client.callTool({
    name: "save_media_copy",
    arguments: { sourcePath: symlinkFrame },
  });
  assert.equal(symlinkCopyErr.isError, true);
  assert.equal(symlinkCopyErr.structuredContent.code, "ACCESS_DENIED");

  // 17. v1.2.0 Remote GPU Worker MCP tools, masked token invariants, browse_directories includeFiles, and audio preview
  const rawWorkerToken = "tok_mcp_super_secret_8899";
  let workerShutdownSeen = false;
  const remoteWorkerSrv = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${rawWorkerToken}`);
    if (req.method === "GET" && req.url === "/v1/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          gpuName: "NVIDIA L4",
          vramTotalGb: 24,
          vramFreeGb: 20,
          uptimeSec: 30,
          idleTimeoutSec: 900,
          idleRemainingSec: 870,
          maxSessionSec: 3600,
          capabilities: ["motion_transfer", "bgm_gen"],
          activeJobId: null,
        })
      );
      return;
    }
    if (req.method === "POST" && req.url === "/v1/shutdown") {
      workerShutdownSeen = true;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, shuttingDown: true }));
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise((resolve) => remoteWorkerSrv.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => remoteWorkerSrv.close(() => resolve())));
  const workerUrl = `http://127.0.0.1:${remoteWorkerSrv.address().port}`;

  const saveRemoteCfg = await client.callTool({
    name: "update_settings",
    arguments: {
      maxCreditsPerRun: 200,
      minCreditsReserve: 40,
      remoteWorkerUrl: workerUrl,
      remoteWorkerToken: rawWorkerToken,
      remoteWorkerAllowedGpus: ["T4", "L4"],
    },
  });
  assert.equal(saveRemoteCfg.isError, undefined);
  assert.equal(saveRemoteCfg.structuredContent.settings.remoteWorkerTokenSet, true);
  assert.equal(saveRemoteCfg.structuredContent.settings.remoteWorkerTokenMask, "••••8899");
  assert.equal("remoteWorkerToken" in saveRemoteCfg.structuredContent.settings, false);
  assert.equal(JSON.stringify(saveRemoteCfg).includes(rawWorkerToken), false);

  const remoteState = await client.callTool({ name: "get_state", arguments: {} });
  assert.equal("remoteWorkerToken" in remoteState.structuredContent.settings, false);
  assert.equal(remoteState.structuredContent.settings.remoteWorkerTokenMask, "••••8899");
  assert.equal(JSON.stringify(remoteState).includes(rawWorkerToken), false);

  const checkRemoteRes = await client.callTool({
    name: "flow_check_remote_worker",
    arguments: {},
  });
  assert.equal(checkRemoteRes.isError, undefined);
  assert.equal(checkRemoteRes.structuredContent.ok, true);
  assert.equal(checkRemoteRes.structuredContent.connected, true);
  assert.equal(checkRemoteRes.structuredContent.gpuAllowed, true);
  assert.equal(checkRemoteRes.structuredContent.cuGuardOk, true);
  assert.equal(checkRemoteRes.structuredContent.health.gpuName, "NVIDIA L4");
  assert.equal(JSON.stringify(checkRemoteRes).includes(rawWorkerToken), false);

  const shutdownRemoteRes = await client.callTool({
    name: "flow_shutdown_remote_worker",
    arguments: {},
  });
  assert.equal(shutdownRemoteRes.isError, undefined);
  assert.equal(shutdownRemoteRes.structuredContent.ok, true);
  assert.equal(shutdownRemoteRes.structuredContent.shuttingDown, true);
  assert.equal(workerShutdownSeen, true);
  assert.equal(JSON.stringify(shutdownRemoteRes).includes(rawWorkerToken), false);

  // browse_directories({ includeFiles: true })
  const vidBrowseDir = path.join(dataDir, "video_pick_dir");
  fs.mkdirSync(vidBrowseDir, { recursive: true });
  fs.writeFileSync(path.join(vidBrowseDir, "b_clip.mp4"), Buffer.from("mp4"));
  fs.writeFileSync(path.join(vidBrowseDir, "a_clip.mov"), Buffer.from("mov"));
  fs.writeFileSync(path.join(vidBrowseDir, ".hidden.mp4"), Buffer.from("hidden"));
  fs.writeFileSync(path.join(vidBrowseDir, "notes.txt"), Buffer.from("txt"));
  const browseFilesRes = await client.callTool({
    name: "browse_directories",
    arguments: { path: vidBrowseDir, includeFiles: true },
  });
  assert.equal(browseFilesRes.isError, undefined);
  assert.deepEqual(
    browseFilesRes.structuredContent.files.map((f) => f.name),
    ["a_clip.mov", "b_clip.mp4"]
  );

  // get_media_preview({ includeAudioDataUrl: true }) on audio inside workflow-remote/
  const wfRemoteDir = path.join(dataDir, "workflow-remote");
  fs.mkdirSync(wfRemoteDir, { recursive: true });
  const remoteWav = path.join(wfRemoteDir, "bgm_sample.wav");
  fs.writeFileSync(remoteWav, Buffer.from("RIFFfakewavdata"));
  const audioPreviewRes = await client.callTool({
    name: "get_media_preview",
    arguments: { path: remoteWav, includeAudioDataUrl: true },
  });
  assert.equal(audioPreviewRes.isError, undefined);
  assert.equal(audioPreviewRes.structuredContent.previewable, true);
  assert.match(audioPreviewRes.structuredContent.streamUrl, /^http:\/\/127\.0\.0\.1:\d+\/media\?token=/);
  assert.ok(audioPreviewRes.structuredContent.dataUrl.startsWith("data:audio/wav;base64,"));
});

test("MCP update_settings maxCreditsPerJob null & browse_directories security boundaries", async (t) => {
  const dataDir = makeTempDir("flow-mcp-sec-");
  const fakeHome = makeTempDir("flow-mcp-home-");
  const sshDir = path.join(fakeHome, ".ssh");
  const gnupgDir = path.join(fakeHome, ".gnupg");
  const awsDir = path.join(fakeHome, ".aws");
  const ghDir = path.join(fakeHome, ".config", "gh");
  fs.mkdirSync(sshDir, { recursive: true });
  fs.mkdirSync(gnupgDir, { recursive: true });
  fs.mkdirSync(awsDir, { recursive: true });
  fs.mkdirSync(ghDir, { recursive: true });
  const symlinkToSsh = path.join(dataDir, "ssh-link");
  fs.symlinkSync(sshDir, symlinkToSsh);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH, `--data-dir=${dataDir}`],
    cwd: PLUGIN_ROOT,
    env: {
      ...process.env,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      DISPLAY: "",
      WAYLAND_DISPLAY: "",
    },
    stderr: "pipe",
  });

  const client = new Client(
    { name: "mcp-sec-test-client", version: "1.0.0" },
    { capabilities: {} }
  );

  t.after(async () => {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  });

  await client.connect(transport);

  // 1. update_settings accepts numeric and null maxCreditsPerJob, preserving null across partial updates
  const setNumRes = await client.callTool({
    name: "update_settings",
    arguments: { maxCreditsPerJob: 120 },
  });
  assert.equal(setNumRes.isError, undefined);
  assert.equal(setNumRes.structuredContent.ok, true);
  assert.equal(setNumRes.structuredContent.settings.maxCreditsPerJob, 120);

  const setNullRes = await client.callTool({
    name: "update_settings",
    arguments: { maxCreditsPerJob: null },
  });
  assert.equal(setNullRes.isError, undefined);
  assert.equal(setNullRes.structuredContent.ok, true);
  assert.equal(setNullRes.structuredContent.settings.maxCreditsPerJob, null);

  const partialRes = await client.callTool({
    name: "update_settings",
    arguments: { defaultCount: 2 },
  });
  assert.equal(partialRes.isError, undefined);
  assert.equal(partialRes.structuredContent.ok, true);
  assert.equal(partialRes.structuredContent.settings.defaultCount, 2);
  assert.equal(partialRes.structuredContent.settings.maxCreditsPerJob, null);

  // 2. browse_directories rejects null bytes with INVALID_ARGUMENT
  for (const args of [
    { path: `${dataDir}\0evil` },
    { path: dataDir, createFolder: "bad\0name" },
  ]) {
    const errRes = await client.callTool({
      name: "browse_directories",
      arguments: args,
    });
    assert.equal(errRes.isError, true);
    assert.equal(errRes.structuredContent.ok, false);
    assert.equal(errRes.structuredContent.code, "INVALID_ARGUMENT");
  }

  // 3. browse_directories rejects sensitive roots (~/.ssh, ~/.gnupg, ~/.aws, ~/.config/gh) and symlinks to them
  for (const blockedPath of [
    "~/.ssh",
    "~/.gnupg",
    "~/.aws",
    "~/.config/gh",
    path.join(sshDir, "subdir"),
    symlinkToSsh,
  ]) {
    const deniedRes = await client.callTool({
      name: "browse_directories",
      arguments: { path: blockedPath },
    });
    assert.equal(deniedRes.isError, true, `Expected ACCESS_DENIED for ${blockedPath}`);
    assert.equal(deniedRes.structuredContent.ok, false);
    assert.equal(deniedRes.structuredContent.code, "ACCESS_DENIED");
  }

  // 4. browse_directories with fileFilter: "executable"
  const execBrowseDir = path.join(dataDir, "exec_pick_dir");
  const execSubDir = path.join(execBrowseDir, "subdir");
  fs.mkdirSync(execSubDir, { recursive: true });
  const fakeExecName = process.platform === "win32" ? "chrome.exe" : "chrome";
  const fakeExecPath = path.join(execBrowseDir, fakeExecName);
  fs.writeFileSync(fakeExecPath, Buffer.from("#!/bin/sh\necho ok\n"));
  if (process.platform !== "win32") {
    fs.chmodSync(fakeExecPath, 0o755);
  }
  const fakeNonExec = path.join(execBrowseDir, "readme.txt");
  fs.writeFileSync(fakeNonExec, Buffer.from("not executable"));
  const fakeHidden = path.join(
    execBrowseDir,
    process.platform === "win32" ? ".hidden.exe" : ".hidden"
  );
  fs.writeFileSync(fakeHidden, Buffer.from("hidden"));
  if (process.platform !== "win32") {
    fs.chmodSync(fakeHidden, 0o755);
  }

  const execRes = await client.callTool({
    name: "browse_directories",
    arguments: { path: execBrowseDir, fileFilter: "executable" },
  });
  assert.equal(execRes.isError, undefined);
  assert.deepEqual(
    execRes.structuredContent.directories.map((d) => d.name),
    ["subdir"]
  );
  assert.deepEqual(
    execRes.structuredContent.files.map((f) => f.name),
    [fakeExecName]
  );

  // Passing the file path itself (even quoted) navigates to its parent directory
  const fromFileRes = await client.callTool({
    name: "browse_directories",
    arguments: { path: ` "${fakeExecPath}" `, fileFilter: "executable" },
  });
  assert.equal(fromFileRes.isError, undefined);
  assert.equal(fromFileRes.structuredContent.currentPath, execBrowseDir);
  assert.deepEqual(
    fromFileRes.structuredContent.files.map((f) => f.name),
    [fakeExecName]
  );

  // Sensitive root is still rejected when fileFilter: "executable"
  const execDeniedRes = await client.callTool({
    name: "browse_directories",
    arguments: { path: "~/.ssh", fileFilter: "executable" },
  });
  assert.equal(execDeniedRes.isError, true);
  assert.equal(execDeniedRes.structuredContent.ok, false);
  assert.equal(execDeniedRes.structuredContent.code, "ACCESS_DENIED");
});

test("MCP server: mcp_config.json registers colab-mcp and flow_configure_remote_worker saves & verifies without leaking token", async (t) => {
  const mcpConfig = JSON.parse(
    fs.readFileSync(path.join(PLUGIN_ROOT, "mcp_config.json"), "utf8")
  );
  assert.ok(mcpConfig?.mcpServers?.studio, "mcp_config.json must include studio server");
  assert.ok(mcpConfig?.mcpServers?.colab, "mcp_config.json must include colab server");
  assert.equal(mcpConfig.mcpServers.colab.command, "node");
  assert.ok(
    Array.isArray(mcpConfig.mcpServers.colab.args) &&
      mcpConfig.mcpServers.colab.args.some((a) => String(a).includes("colab-mcp-server.mjs"))
  );
  assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, "server", "colab-mcp-server.mjs")));

  const dataDir = makeTempDir("gf-mcp-cfg-worker-");
  const secretToken = "tok_live_secret_9876543210";

  const mockWorker = http.createServer((req, res) => {
    if (req.url === "/v1/health") {
      if (req.headers.authorization !== `Bearer ${secretToken}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "Unauthorized" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          gpuName: "NVIDIA L4",
          vramTotalGb: 22.5,
          vramFreeGb: 21.0,
          capabilities: ["bgm_gen", "video_upscale"],
          idleTimeoutSec: 900,
          idleRemainingSec: 890,
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockWorker.listen(0, "127.0.0.1", resolve));
  const workerAddr = mockWorker.address();
  const workerUrl = `http://127.0.0.1:${workerAddr.port}`;

  const client = new Client({ name: "test-client", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH, `--data-dir=${dataDir}`],
    cwd: PLUGIN_ROOT,
    stderr: "pipe",
  });

  t.after(async () => {
    await client.close().catch(() => {});
    await new Promise((resolve) => mockWorker.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await client.connect(transport);

  const cfgRes = await client.callTool({
    name: "flow_configure_remote_worker",
    arguments: {
      url: workerUrl,
      token: secretToken,
      releaseAfterRun: true,
      colabNotebookUrl: "https://colab.research.google.com/drive/1abcTestNotebook#scrollTo=x",
      verify: true,
    },
  });
  assert.equal(cfgRes.isError, undefined);
  assert.equal(cfgRes.structuredContent.ok, true);
  assert.equal(cfgRes.structuredContent.configured, true);
  assert.equal(cfgRes.structuredContent.connected, true);
  assert.equal(cfgRes.structuredContent.gpuAllowed, true);
  assert.equal(cfgRes.structuredContent.remoteWorkerTokenSet, true);
  assert.equal(JSON.stringify(cfgRes).includes(secretToken), false, "Must never echo plaintext token");

  // Reject non-Colab notebook URL
  const badColabRes = await client.callTool({
    name: "update_settings",
    arguments: { remoteWorkerColabUrl: "https://evil.example.com/notebook.ipynb" },
  });
  assert.equal(badColabRes.isError, true);
  assert.equal(badColabRes.structuredContent.code, "INVALID_ARGUMENT");
});

test("MCP flow_run_workflow returns waitUrl & waitCommand on timedOutWhileWaiting and wakes instantly via --wait-url", async (t) => {
  const dataDir = makeTempDir("gf-mcp-waitcmd-");
  const secretToken = "tok_mcp_wait_secret_7766";
  let shouldFailJob = false;

  const mockWorker = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${secretToken}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detail: "Unauthorized" }));
      return;
    }
    if (req.method === "GET" && req.url === "/v1/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          gpuName: "NVIDIA L4",
          vramTotalGb: 24,
          vramFreeGb: 22,
          capabilities: ["bgm_gen"],
          idleTimeoutSec: 900,
          idleRemainingSec: 890,
        })
      );
      return;
    }
    if (req.method === "POST" && req.url === "/v1/jobs") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jobId: "rjob_wait_1", status: "queued" }));
      });
      return;
    }
    if (req.method === "GET" && req.url === "/v1/jobs/rjob_wait_1") {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (shouldFailJob) {
        res.end(
          JSON.stringify({
            jobId: "rjob_wait_1",
            status: "failed",
            error: `Mock GPU OOM (leaked=${secretToken})`,
            runtimeSec: 1.2,
          })
        );
      } else {
        res.end(
          JSON.stringify({
            jobId: "rjob_wait_1",
            status: "running",
            progress: 15,
            message: "Generating audio...",
            runtimeSec: 0.4,
          })
        );
      }
      return;
    }
    if (req.method === "POST" && req.url === "/v1/jobs/rjob_wait_1/cancel") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, cancelled: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockWorker.listen(0, "127.0.0.1", resolve));
  const workerUrl = `http://127.0.0.1:${mockWorker.address().port}`;

  const client = new Client({ name: "waitcmd-test-client", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH, `--data-dir=${dataDir}`],
    cwd: PLUGIN_ROOT,
    stderr: "pipe",
  });

  t.after(async () => {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    await new Promise((resolve) => mockWorker.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await client.connect(transport);

  // Configure remote worker
  const cfgRes = await client.callTool({
    name: "flow_configure_remote_worker",
    arguments: { url: workerUrl, token: secretToken, verify: true },
  });
  assert.equal(cfgRes.isError, undefined);
  assert.equal(cfgRes.structuredContent.connected, true);

  // Save simple bgm_gen workflow
  const saveRes = await client.callTool({
    name: "flow_save_workflow",
    arguments: {
      name: "TimedOut WaitCommand Flow",
      nodes: [
        {
          id: "bgm1",
          type: "bgm_gen",
          position: { x: 0, y: 0 },
          data: { config: { prompt: "upbeat chiptune", durationSec: 5 } },
        },
        {
          id: "out1",
          type: "output",
          position: { x: 260, y: 0 },
          data: { config: { label: "Audio Out" } },
        },
      ],
      edges: [
        { id: "e_bgm_out", source: "bgm1", sourceHandle: "audio", target: "out1", targetHandle: "media" },
      ],
    },
  });
  assert.equal(saveRes.isError, undefined);
  const wfId = saveRes.structuredContent.workflow.id;

  // Run with short waitTimeoutMs so it returns timedOutWhileWaiting: true with waitUrl & waitCommand
  const runRes = await client.callTool({
    name: "flow_run_workflow",
    arguments: { workflowId: wfId, wait: true, waitTimeoutMs: 120 },
  });
  assert.equal(runRes.isError, undefined);
  assert.equal(runRes.structuredContent.ok, true);
  assert.equal(runRes.structuredContent.timedOutWhileWaiting, true);
  const { waitUrl, waitCommand, hint, run } = runRes.structuredContent;
  assert.match(waitUrl, /^http:\/\/127\.0\.0\.1:\d+\/__workflow_wait\/.+?\?token=[a-f0-9]{64}$/);
  assert.ok(waitCommand.includes("--wait-url"), "waitCommand must invoke --wait-url");
  assert.ok(waitCommand.includes(waitUrl), "waitCommand must include waitUrl");
  assert.ok(!waitCommand.includes("\\"), "waitCommand script path must use forward slashes");
  assert.ok(typeof hint === "string" && hint.includes("waitCommand"));
  assert.ok(runRes.content[0].text.includes(waitCommand), "Text content must include waitCommand");
  assert.ok(runRes.content[0].text.includes(waitUrl), "Text content must include waitUrl");

  // Spawn real `--wait-url` child process against the live MCP server and trigger failure shortly after
  const cliPromise = new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER_PATH, "--wait-url", waitUrl], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = [];
    const err = [];
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    child.on("close", (code) => {
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });

  setTimeout(() => {
    shouldFailJob = true;
  }, 150);

  const cliRes = await cliPromise;
  assert.equal(cliRes.code, 0, `Expected --wait-url CLI exit 0, stderr=${cliRes.stderr}`);
  const summary = JSON.parse(cliRes.stdout.trim());
  assert.equal(summary.ok, true);
  assert.equal(summary.runId, run.id);
  assert.equal(summary.workflowId, wfId);
  assert.equal(summary.status, "failed");
  assert.equal(summary.failedNodeId, "bgm1");
  assert.match(summary.error || "", /Mock GPU OOM/);
  assert.equal(
    cliRes.stdout.includes(secretToken),
    false,
    "Remote worker bearer token must be redacted from --wait-url stdout"
  );
});
