import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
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
  assert.deepEqual(studioRes._meta?.ui?.csp, {});
  assert.equal(studioRes._meta?.ui?.prefersBorder, false);

  const readRes = await client.readResource({ uri: "ui://google-flow/studio.html" });
  assert.ok(readRes.contents[0].text.includes("<!doctype html>") || readRes.contents[0].text.includes("<html"));
  assert.deepEqual(readRes.contents[0]._meta?.ui?.csp, {});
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
  assert.deepEqual(delMediaTool._meta?.ui?.visibility, ["app"]);
  assert.deepEqual(uploadRefTool._meta?.ui?.visibility, ["app"]);
  assert.deepEqual(browseDirTool._meta?.ui?.visibility, ["app"]);
  assert.deepEqual(openLoginTool._meta?.ui?.visibility, ["app"]);
  assert.deepEqual(checkUpdateTool._meta?.ui?.visibility, ["app"]);
  assert.deepEqual(applyUpdateTool._meta?.ui?.visibility, ["app"]);

  // Verify browse_directories lists and creates subdirectories safely
  const browseRes = await client.callTool({
    name: "browse_directories",
    arguments: { path: dataDir, createFolder: "custom_out" },
  });
  assert.equal(browseRes.structuredContent.ok, true);
  assert.equal(browseRes.structuredContent.currentPath, path.join(dataDir, "custom_out"));
  assert.ok(fs.existsSync(path.join(dataDir, "custom_out")));

  // 3. open_studio
  const openRes = await client.callTool({
    name: "open_studio",
    arguments: { notice: "ready" },
  });
  assert.equal(openRes.isError, undefined);
  assert.equal(openRes.structuredContent.ok, true);
  assert.equal(openRes.structuredContent.notice, "ready");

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
  assert.equal(vidPreviewDefault.structuredContent.previewable, false);
  assert.equal(vidPreviewDefault.structuredContent.dataUrl, null);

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
});
