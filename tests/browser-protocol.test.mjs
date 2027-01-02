import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";

import { FlowStore } from "../server/store.mjs";
import {
  FLOW_NEW_PROJECT_RE,
  FLOW_PROJECTS_TAB_RE,
  FLOW_SKIP_OVERLAY_RE,
  FlowBrowserError,
  FlowBrowserManager,
  buildChromeLaunchArgs,
  classifyCookieAuthSnapshot,
  cleanupStaleSingletonLock,
  detectCookiesInputFormat,
  extractCreditsFromNzlxg,
  extractGenerationMedia,
  extractMediaIdMapFromBatchExecute,
  extractProjectsFromUpteDb,
  extractUuidFromText,
  extractVideoStatusFromJwpduf,
  findChromeExecutable,
  getBatchExecuteRpcError,
  mergeImportedCookies,
  normalizeExecutablePathInput,
  normalizeMediaUrlForSyncKey,
  normalizeUserAgent,
  parseBatchExecuteResponse,
  parseCookiesInput,
  parseWindowsRegAppPathOutput,
  resolveEffectiveBrowserMode,
  resolveExecutableFilePath,
  resolveProxyServer,
  sanitizeErrorMessage,
} from "../server/browser.mjs";
import { FlowJobRunner } from "../server/job-runner.mjs";
import {
  DRAWER_ASSET_POLL_TIMEOUT_MS,
  DRAWER_MAX_REFRESHES,
  DRAWER_PENDING_SPINNER_EXTRA_MS,
  DRAWER_REFRESH_AFTER_MS,
  DRAWER_STALE_REFRESH_AFTER_MS,
  PROMPT_CHIP_BIND_TIMEOUT_MS,
  PROMPT_CHIP_SELECTOR,
  REFERENCE_COMPRESS_MAX_BYTES,
  REFERENCE_COMPRESS_MAX_DIM,
  UPLOAD_RPC_WAIT_TIMEOUT_MS,
  bindPickedAssetToPrompt,
  classifyPublicError,
  extractConfirmedUploadIdentity,
  formatReferenceBindDiagnostic,
  identifyImagesFromGallery,
  inspectBatchExecuteSubmitCandidate,
  isAnimatedWebpFile,
  isFlowUploadRpcUrl,
  pickUploadedAssetCandidate,
  pollUploadedAssetCandidate,
  prepareReferenceImageForUpload,
  resolveMediaUrlsFromDom,
  snapshotDrawerAssetItems,
  verifyBoundPromptImages,
} from "../server/flow-driver.mjs";
import { resolveFfmpegBinary } from "../server/video-concat.mjs";

function makeTempDir(prefix = "flow-proto-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("parseCookiesInput supports JSON, storageState, cookies.txt, Cookie header, and __Host- cookies", () => {
  const jsonCookies = parseCookiesInput(
    JSON.stringify([
      { name: "SID", value: "abc", domain: ".google.com", sameSite: "lax" },
      { name: "__Host-next", value: "xyz", domain: ".flow.google.com", sameSite: "no_restriction" },
    ])
  );
  assert.equal(jsonCookies.length, 2);
  assert.equal(jsonCookies[0].domain, ".google.com");
  assert.equal(jsonCookies[1].domain, undefined);
  assert.equal(jsonCookies[1].path, undefined);
  assert.equal(jsonCookies[1].url, "https://flow.google.com/");
  assert.equal(jsonCookies[1].secure, true);
  assert.equal(jsonCookies[1].sameSite, "None");

  const storageCookies = parseCookiesInput(
    JSON.stringify({ cookies: [{ name: "SAPISID", value: "123", domain: ".google.com" }] })
  );
  assert.equal(storageCookies.length, 1);
  assert.equal(storageCookies[0].name, "SAPISID");

  const netscape = parseCookiesInput(
    [
      "# Netscape HTTP Cookie File",
      ".google.com\tTRUE\t/\tTRUE\t1800000000\tHSID\thsid-val",
      "flow.google.com\tFALSE\t/\tTRUE\t0\tOSID\tosid-val",
    ].join("\n")
  );
  assert.equal(netscape.length, 2);
  assert.equal(netscape[0].name, "HSID");
  assert.equal(netscape[1].name, "OSID");

  const headerCookies = parseCookiesInput("Cookie: SID=s1; __Secure-OSID=o1; __Secure-3PSID=p1");
  assert.equal(headerCookies.length, 3);
  assert.equal(headerCookies[1].domain, "flow.google.com");
  assert.equal(headerCookies[1].sameSite, "None");
  assert.equal(headerCookies[2].sameSite, "None");

  assert.throws(
    () => parseCookiesInput("   "),
    (err) => err instanceof FlowBrowserError && err.code === "INVALID_ARGUMENT"
  );
  assert.throws(
    () => parseCookiesInput("{bad json"),
    (err) => err instanceof FlowBrowserError && err.code === "INVALID_ARGUMENT"
  );
});

test("resolveProxyServer follows exact precedence order", () => {
  assert.equal(
    resolveProxyServer(" http://127.0.0.1:7890 ", {
      GOOGLE_FLOW_PROXY: "http://127.0.0.1:8888",
      HTTPS_PROXY: "http://127.0.0.1:9999",
    }),
    "http://127.0.0.1:7890"
  );
  assert.equal(
    resolveProxyServer("", {
      GOOGLE_FLOW_PROXY: "http://127.0.0.1:8888",
      HTTPS_PROXY: "http://127.0.0.1:9999",
    }),
    "http://127.0.0.1:8888"
  );
  assert.equal(
    resolveProxyServer("", {
      https_proxy: "http://127.0.0.1:8118",
      HTTP_PROXY: "http://127.0.0.1:8080",
    }),
    "http://127.0.0.1:8118"
  );
  assert.equal(resolveProxyServer("", { all_proxy: "socks5://127.0.0.1:1080" }), "socks5://127.0.0.1:1080");
  assert.equal(resolveProxyServer("", {}), "");
});

test("normalizeUserAgent strips HeadlessChrome fingerprint", () => {
  const ua = normalizeUserAgent(
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/135.0.7049.52 Safari/537.36"
  );
  assert.ok(!ua.includes("HeadlessChrome"));
  assert.ok(ua.includes("Chrome/135.0.7049.52"));
  assert.ok(normalizeUserAgent("").includes("Chrome/"));
});

test("parseBatchExecuteResponse parses nzlxg, UpteDb, ogiZ0b, jwpduf, and PUBLIC_ERROR_UNUSUAL_ACTIVITY", () => {
  const nzlxgRaw = [
    ")]}'",
    "",
    "78",
    JSON.stringify([
      ["wrb.fr", "nzlxg", "[1050,1,2,2,null,1050,[1797479873,341000000]]", null, null, null, "generic"],
    ]),
  ].join("\n");
  const parsedCredits = parseBatchExecuteResponse(nzlxgRaw);
  assert.equal(parsedCredits.errors.length, 0);
  const creditsInfo = extractCreditsFromNzlxg(parsedCredits.byRpcId.nzlxg.data);
  assert.equal(creditsInfo.credits, 1050);
  assert.equal(creditsInfo.creditsResetAt, new Date(1797479873 * 1000).toISOString());

  const projId = "900562ec-1eab-4619-9681-d7a16f938d56";
  const upteDbRaw = [
    ")]}'",
    JSON.stringify([
      ["wrb.fr", "UpteDb", JSON.stringify([[[projId, "Demo Project"]]]), null, null, null, "generic"],
    ]),
  ].join("\n");
  const parsedProj = parseBatchExecuteResponse(upteDbRaw);
  const projects = extractProjectsFromUpteDb(parsedProj.byRpcId.UpteDb.data);
  assert.deepEqual(projects, [{ id: projId, title: "Demo Project" }]);

  const mediaId = "11111111-2222-3333-4444-555555555555";
  const imgUrl = "https://flow-content.google/image/sample-123";
  const ogiZ0bRaw = [
    ")]}'",
    JSON.stringify([
      ["wrb.fr", "ogiZ0b", JSON.stringify([[mediaId, imgUrl]]), null, null, null, "generic"],
    ]),
  ].join("\n");
  const parsedImg = parseBatchExecuteResponse(ogiZ0bRaw);
  const media = extractGenerationMedia(parsedImg.byRpcId.ogiZ0b.data);
  assert.deepEqual(media.mediaIds, [mediaId]);
  assert.deepEqual(media.urls, [imgUrl]);

  const jwpdufPending = extractVideoStatusFromJwpduf([[mediaId, 1]]);
  assert.equal(jwpdufPending.done, false);
  assert.equal(jwpdufPending.failed, false);

  const videoUrl = "https://flow-content.google/video/sample-vid";
  const jwpdufDone = extractVideoStatusFromJwpduf([[mediaId, 3, videoUrl]]);
  assert.equal(jwpdufDone.done, true);
  assert.equal(jwpdufDone.failed, false);
  assert.deepEqual(jwpdufDone.urls, [videoUrl]);

  const unusualRaw = [
    ")]}'",
    JSON.stringify([
      ["wrb.fr", "ogiZ0b", null, null, null, [7, null, "PUBLIC_ERROR_UNUSUAL_ACTIVITY"], "generic"],
    ]),
  ].join("\n");
  const parsedErr = parseBatchExecuteResponse(unusualRaw);
  assert.deepEqual(parsedErr.errors, ["PUBLIC_ERROR_UNUSUAL_ACTIVITY"]);
});

test("cleanupStaleSingletonLock removes stale lock only when recorded PID is dead", (t) => {
  const dir = makeTempDir("flow-lock-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(cleanupStaleSingletonLock(dir).reason, "absent");

  const lock = path.join(dir, "SingletonLock");
  const socket = path.join(dir, "SingletonSocket");
  const cookie = path.join(dir, "SingletonCookie");
  fs.symlinkSync("localhost-999999", lock);
  fs.writeFileSync(socket, "");
  fs.writeFileSync(cookie, "");

  // Alive PID -> keep lock
  const aliveRes = cleanupStaleSingletonLock(dir, { isPidAlive: (pid) => pid === 999999 });
  assert.equal(aliveRes.cleaned, false);
  assert.equal(aliveRes.reason, "alive");
  assert.equal(aliveRes.pid, 999999);
  assert.doesNotThrow(() => fs.lstatSync(lock));

  // Dead PID -> clean lock + socket + cookie
  const deadRes = cleanupStaleSingletonLock(dir, { isPidAlive: () => false });
  assert.equal(deadRes.cleaned, true);
  assert.equal(deadRes.reason, "stale_pid");
  assert.equal(deadRes.pid, 999999);
  assert.throws(() => fs.lstatSync(lock));
  assert.equal(fs.existsSync(socket), false);
  assert.equal(fs.existsSync(cookie), false);
});

test("FlowBrowserManager runExclusive serializes concurrent operations", async (t) => {
  const dir = makeTempDir("flow-mutex-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const mgr = new FlowBrowserManager(store);

  const events = [];
  await Promise.all([
    mgr.runExclusive(async () => {
      events.push("start-1");
      await new Promise((r) => setTimeout(r, 30));
      events.push("end-1");
    }),
    mgr.runExclusive(async () => {
      events.push("start-2");
      await new Promise((r) => setTimeout(r, 10));
      events.push("end-2");
    }),
  ]);

  assert.deepEqual(events, ["start-1", "end-1", "start-2", "end-2"]);
});

test("FlowJobRunner executes FIFO, supports cancel, waitForJob timeout, and safe mid-run deletion", async (t) => {
  const dir = makeTempDir("flow-runner-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const executedOrder = [];

  const runner = new FlowJobRunner({
    store,
    browserMgr: null,
    executor: async ({ job, signal }) => {
      executedOrder.push(job.id);
      if (job.prompt === "slow-wait-timeout") {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 120);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new FlowBrowserError("CANCELLED", "任务已取消"));
          });
        });
      } else if (job.prompt === "delete-mid-run") {
        store.deleteJob(job.id);
        await new Promise((r) => setTimeout(r, 20));
      }
      const outPath = path.join(dir, "outputs", `${job.id}.png`);
      fs.writeFileSync(outPath, "ok");
      return { outputPaths: [outPath], mediaIds: ["m1"], creditsCost: 0 };
    },
  });

  // 1. FIFO ordering
  const { job: j1 } = store.createJob({ mode: "image", prompt: "first" });
  const { job: j2 } = store.createJob({ mode: "image", prompt: "second" });
  runner.enqueue(j1.id);
  runner.enqueue(j2.id);

  const r1 = await runner.waitForJob(j1.id, 2000);
  const r2 = await runner.waitForJob(j2.id, 2000);
  assert.equal(r1.timedOutWhileWaiting, false);
  assert.equal(r1.job.status, "completed");
  assert.equal(r2.job.status, "completed");
  assert.deepEqual(executedOrder, [j1.id, j2.id]);

  // 2. waitForJob timeout returns timedOutWhileWaiting: true without throwing, then completes
  const { job: jSlow } = store.createJob({ mode: "image", prompt: "slow-wait-timeout" });
  runner.enqueue(jSlow.id);
  const partial = await runner.waitForJob(jSlow.id, 30);
  assert.equal(partial.timedOutWhileWaiting, true);
  assert.ok(["queued", "running"].includes(partial.job.status));

  const finished = await runner.waitForJob(jSlow.id, 2000);
  assert.equal(finished.timedOutWhileWaiting, false);
  assert.equal(finished.job.status, "completed");

  // 3. Cancel active running job
  const { job: jCancel } = store.createJob({ mode: "image", prompt: "slow-wait-timeout" });
  runner.enqueue(jCancel.id);
  await new Promise((r) => setTimeout(r, 15));
  const cancelRes = runner.cancel(jCancel.id, "用户手动停止");
  assert.equal(cancelRes.cancelled, true);
  assert.equal(store.getJob(jCancel.id).status, "cancelled");

  // 4. Mid-run deletion does not crash runner
  const { job: jDel } = store.createJob({ mode: "image", prompt: "delete-mid-run" });
  runner.enqueue(jDel.id);
  const delWait = await runner.waitForJob(jDel.id, 2000);
  assert.equal(delWait.job, null);
  assert.equal(delWait.deleted, true);

  await runner.shutdown();
});

test("parseCookiesInput supports #HttpOnly_ Netscape lines and empty cookie values", () => {
  const netscapeHttpOnly = parseCookiesInput(
    [
      "# Netscape HTTP Cookie File",
      "#HttpOnly_.google.com\tTRUE\t/\tTRUE\t1800000000\tHSID\thsid-secret",
      ".google.com\tTRUE\t/\tTRUE\t1800000000\tPREF\t",
    ].join("\n")
  );
  assert.equal(netscapeHttpOnly.length, 2);
  assert.equal(netscapeHttpOnly[0].name, "HSID");
  assert.equal(netscapeHttpOnly[0].value, "hsid-secret");
  assert.equal(netscapeHttpOnly[0].httpOnly, true);
  assert.equal(netscapeHttpOnly[1].name, "PREF");
  assert.equal(netscapeHttpOnly[1].value, "");
});

test("parseCookiesInput routes accounts.google.com refresh cookies (LSID / __Host-1PLSID / __Host-3PLSID) as host-only URL cookies", () => {
  const headerCookies = parseCookiesInput(
    "Cookie: LSID=lsid_val; __Host-1PLSID=one_plsid; __Host-3PLSID=three_plsid; SID=sid_val",
    { defaultHost: "accounts.google.com" }
  );
  const byName = Object.fromEntries(headerCookies.map((c) => [c.name, c]));
  assert.equal(byName.LSID.url, "https://accounts.google.com/");
  assert.equal(byName.LSID.domain, undefined);
  assert.equal(byName["__Host-1PLSID"].url, "https://accounts.google.com/");
  assert.equal(byName["__Host-3PLSID"].url, "https://accounts.google.com/");
  assert.equal(byName["__Host-3PLSID"].sameSite, "None");
  assert.equal(byName.SID.domain, ".google.com");

  const jsonCookies = parseCookiesInput(
    JSON.stringify([
      {
        name: "LSID",
        value: "lsid_json",
        domain: "accounts.google.com",
        hostOnly: true,
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "unspecified",
      },
      {
        name: "__Host-1PLSID",
        value: "host_json",
        domain: "accounts.google.com",
        hostOnly: true,
        path: "/",
        secure: true,
        httpOnly: true,
      },
    ]),
    { defaultHost: "accounts.google.com" }
  );
  assert.equal(jsonCookies[0].url, "https://accounts.google.com/");
  assert.equal(jsonCookies[0].domain, undefined);
  assert.equal(jsonCookies[1].url, "https://accounts.google.com/");
});

test("checkAuthSilent does not falsely mark logged_in when proxy is unreachable (chrome-error://)", async (t) => {
  const closedPort = await new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });

  const dir = makeTempDir("flow-badproxy-");
  const store = new FlowStore(dir);
  store.setAuthStatus({ status: "logged_out", notes: "init" });
  store.updateSettings({
    flowUrl: "https://flow.google.com",
    proxyServer: `http://127.0.0.1:${closedPort}`,
  });
  const mgr = new FlowBrowserManager(store);

  t.after(async () => {
    await mgr.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let res = null;
  let err = null;
  try {
    res = await mgr.checkAuthSilent();
  } catch (e) {
    err = e;
  }
  assert.ok(
    err instanceof FlowBrowserError || (res && res.auth.status !== "logged_in"),
    `Expected error or non-logged_in status on unreachable proxy, got status=${res?.auth?.status} url=${res?.url}`
  );
});

test("extractVideoStatusFromJwpduf handles multi-clip partial progress and partial failures", () => {
  const m1 = "11111111-2222-3333-4444-555555555551";
  const m2 = "11111111-2222-3333-4444-555555555552";
  const url1 = "https://flow-content.google/video/clip-1";
  const url2 = "https://flow-content.google/video/clip-2";

  // Clip 1 finished (3) while clip 2 is still generating (1) -> NOT done
  const partialDone = extractVideoStatusFromJwpduf([
    [m1, 3, url1],
    [m2, 1],
  ]);
  assert.equal(partialDone.done, false);
  assert.equal(partialDone.failed, false);
  assert.deepEqual(partialDone.statusCodes, [3, 1]);

  // All clips finished (3) -> done
  const allDone = extractVideoStatusFromJwpduf([
    [m1, 3, url1],
    [m2, 3, url2],
  ]);
  assert.equal(allDone.done, true);
  assert.equal(allDone.failed, false);
  assert.deepEqual(allDone.urls, [url1, url2]);

  // One clip failed (4) while another is still pending (1) -> NOT done and NOT all-failed
  const partialFail = extractVideoStatusFromJwpduf([
    [m1, 4],
    [m2, 1],
  ]);
  assert.equal(partialFail.done, false);
  assert.equal(partialFail.failed, false);

  // All clips failed (4) -> failed
  const allFail = extractVideoStatusFromJwpduf([
    [m1, 4],
    [m2, 5],
  ]);
  assert.equal(allFail.done, false);
  assert.equal(allFail.failed, true);
});

test("sanitizeErrorMessage redacts Bearer tokens, __Host-*, 1PSID/3PSID cookies, and query secrets", () => {
  const raw =
    "Request failed: Authorization: Bearer ya29.super-secret_token.123 " +
    "with __Host-GAPS=host_secret_val; 1PSID=one_psid_secret; 3PSID=three_psid_secret " +
    "at https://flow.google.com/rpc?at=AT_SECRET_VAL&key=AIzaSecretKey&token=TOK123&safe=1\n" +
    "Call log:\n  - secret call log details";

  const cleaned = sanitizeErrorMessage(raw);
  assert.ok(!cleaned.includes("ya29.super-secret_token.123"), "Bearer token must be redacted");
  assert.ok(!cleaned.includes("host_secret_val"), "__Host-* cookie must be redacted");
  assert.ok(!cleaned.includes("one_psid_secret"), "1PSID must be redacted");
  assert.ok(!cleaned.includes("three_psid_secret"), "3PSID must be redacted");
  assert.ok(!cleaned.includes("AT_SECRET_VAL"), "?at= param must be redacted");
  assert.ok(!cleaned.includes("AIzaSecretKey"), "key= param must be redacted");
  assert.ok(!cleaned.includes("TOK123"), "token= param must be redacted");
  assert.ok(!cleaned.includes("Call log:"), "Playwright Call log must be stripped");

  // Also test standalone Bearer (without Authorization: header prefix)
  const standalone = sanitizeErrorMessage("Upstream rejected Bearer abcDEF_123.xyz?token=my_tok");
  assert.ok(!standalone.includes("abcDEF_123.xyz"));
  assert.ok(!standalone.includes("my_tok"));
  assert.ok(standalone.includes("Bearer [REDACTED]"));
  assert.ok(standalone.includes("token=[REDACTED]"));
});

test("normalizeMediaUrlForSyncKey strips volatile signed query tokens for stable dedup", () => {
  const a =
    "https://flow-content.google/video/6eb27046-e624-4df0-827f-004143265648?Expires=1796741530&KeyName=k1&Signature=sigA";
  const b =
    "https://flow-content.google/video/6eb27046-e624-4df0-827f-004143265648?Expires=1796799999&KeyName=k2&Signature=sigB";
  assert.equal(normalizeMediaUrlForSyncKey(a), normalizeMediaUrlForSyncKey(b));
  assert.equal(
    normalizeMediaUrlForSyncKey(a),
    "https://flow-content.google/video/6eb27046-e624-4df0-827f-004143265648"
  );
});

test("getBatchExecuteRpcError detects HTTP 200 RPC-level errors and extractMediaIdMapFromBatchExecute maps URLs to UUIDs", () => {
  const projId = "11111111-2222-3333-4444-555555555555";
  const mediaId = "6eb27046-e624-4df0-827f-004143265648";
  const signedUrl = `https://flow-content.google/image/${mediaId}?Signature=abc`;

  assert.equal(extractUuidFromText(signedUrl, projId), mediaId);
  assert.equal(extractUuidFromText(`https://flow.google.com/project/${projId}`, projId), "");

  // RPC frameError inside HTTP 200 must be flagged as an error
  const frameErrRaw = [
    ")]}'",
    "",
    JSON.stringify([
      ["wrb.fr", "pGCYOe", null, null, null, [3, null, "INVALID_ARGUMENT"], "generic"],
    ]),
  ].join("\n");
  const parsedErr = { ok: true, httpStatus: 200, ...parseBatchExecuteResponse(frameErrRaw) };
  assert.ok(getBatchExecuteRpcError(parsedErr, "pGCYOe"), "frameError must be reported");

  // Clean wrb.fr response succeeds
  const okRaw = [
    ")]}'",
    "",
    JSON.stringify([
      ["wrb.fr", "pGCYOe", JSON.stringify([[mediaId]]), null, null, null, "generic"],
    ]),
  ].join("\n");
  const parsedOk = { ok: true, httpStatus: 200, ...parseBatchExecuteResponse(okRaw) };
  assert.equal(getBatchExecuteRpcError(parsedOk, "pGCYOe"), null);

  // Project media map extraction pairs opaque URLs with sibling UUIDs
  const opaqueUrl = "https://lh3.googleusercontent.com/some-opaque-signed-image-token";
  const projLoadRaw = [
    ")]}'",
    "",
    JSON.stringify([
      ["wrb.fr", "projRpc", JSON.stringify([[[projId, [mediaId, [opaqueUrl]]]]]), null, null, null, "generic"],
    ]),
  ].join("\n");
  const urlMap = extractMediaIdMapFromBatchExecute(projLoadRaw, projId);
  assert.equal(urlMap.get(opaqueUrl), mediaId);

  // Nested video tuple where mediaId sits inside a child array [["<mediaId>"], ..., "https://storage.googleapis.com/..."]
  const vidMediaId = "7fc38157-f735-5eg1-9380-115254376759".replace("g", "f");
  const gcsVideoUrl = "https://storage.googleapis.com/ai-sandbox-videofx/video/opaque-clip.mp4";
  const nestedVidRaw = [
    ")]}'",
    "",
    JSON.stringify([
      ["wrb.fr", "vidRpc", JSON.stringify([[[vidMediaId], null, [`${gcsVideoUrl}?Expires=999`]]]), null, null, null, "generic"],
    ]),
  ].join("\n");
  const vidUrlMap = extractMediaIdMapFromBatchExecute(nestedVidRaw, projId);
  assert.equal(vidUrlMap.get(gcsVideoUrl), vidMediaId);
});

test("cookie normalization restores HttpOnly flags, strips hostOnly leading dots, and deduplicates merged boxes", () => {
  assert.equal(detectCookiesInputFormat('[{"name":"SID","value":"1"}]'), "json");
  assert.equal(detectCookiesInputFormat(".google.com\tTRUE\t/\tTRUE\t1800000000\tSID\t1"), "netscape");
  assert.equal(detectCookiesInputFormat("Cookie: SID=1; HSID=2"), "header");

  const header = parseCookiesInput(
    "Cookie: SID=s1; HSID=h1; SAPISID=sa1; __Secure-1PSID=p1; OSID=o1; __Host-GAPSTS=gt1; __Host-1PLSIDTS=lt1"
  );
  const byName = new Map(header.map((c) => [c.name, c]));
  assert.equal(byName.get("SID").httpOnly, false);
  assert.equal(byName.get("SAPISID").httpOnly, false);
  assert.equal(byName.get("HSID").httpOnly, true);
  assert.equal(byName.get("__Secure-1PSID").httpOnly, true);
  assert.equal(byName.get("OSID").httpOnly, true);
  assert.equal(byName.get("__Host-GAPSTS").url, "https://accounts.google.com/");
  assert.equal(byName.get("__Host-1PLSIDTS").url, "https://accounts.google.com/");

  const hostOnlyJson = parseCookiesInput(
    JSON.stringify([{ name: "OSID", value: "o2", domain: ".flow.google.com", hostOnly: true }])
  );
  assert.equal(hostOnlyJson[0].domain, "flow.google.com");

  const merged = mergeImportedCookies(
    parseCookiesInput("Cookie: SID=new-sid; OSID=o-flow", { defaultHost: "flow.google.com" }),
    parseCookiesInput("Cookie: SID=old-sid; LSID=l1; __Host-1PLSID=pl1", { defaultHost: "accounts.google.com" })
  );
  const sidEntries = merged.filter((c) => c.name === "SID");
  assert.equal(sidEntries.length, 1);
  assert.equal(sidEntries[0].value, "new-sid");
  assert.ok(merged.some((c) => c.name === "LSID" && c.url === "https://accounts.google.com/"));
  assert.ok(merged.some((c) => c.name === "__Host-1PLSID" && c.url === "https://accounts.google.com/"));
});

test("classifyCookieAuthSnapshot detects Google server-side revocation residue", () => {
  const active = classifyCookieAuthSnapshot(
    [{ name: "SID" }, { name: "OSID" }],
    [{ name: "__Host-1PLSID" }]
  );
  assert.equal(active.hasGoogleAuthCookie, true);
  assert.equal(active.hasAccountsRefreshCookies, true);
  assert.equal(active.hasRevocationResidue, false);

  const revoked = classifyCookieAuthSnapshot(
    [{ name: "OSID" }, { name: "__Secure-OSID" }, { name: "__Secure-1PSIDRTS" }],
    [{ name: "ACCOUNT_CHOOSER" }, { name: "__Host-GAPS" }]
  );
  assert.equal(revoked.hasGoogleAuthCookie, false);
  assert.equal(revoked.hasAccountsRefreshCookies, false);
  assert.equal(revoked.hasRevocationResidue, true);
});

test("getAccountStatus uses warm RPC fast path without reloading when session is active", async (t) => {
  const dir = makeTempDir("flow-warm-rpc-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const mgr = new FlowBrowserManager(store, { postImportVerifyDelayMs: 0 });
  let gotoCalls = 0;
  const fakeContext = {
    cookies: async (url) =>
      url.includes("flow.google.com")
        ? [{ name: "SID" }, { name: "__Secure-1PSID" }, { name: "OSID" }]
        : [{ name: "__Host-1PLSID" }],
  };
  const fakePage = {
    url: () => "https://flow.google.com/?hl=en",
    isClosed: () => false,
    waitForTimeout: async () => {},
  };
  mgr.ensureStarted = async () => ({ context: fakeContext, page: fakePage });
  mgr._gotoTarget = async () => {
    gotoCalls += 1;
  };
  mgr.readWizGlobalData = async () => ({ hasToken: true, email: "user@example.com", bl: "b", fSid: "f" });
  mgr.callBatchExecute = async (_page, rpcId) => {
    if (rpcId === "nzlxg") {
      return {
        ok: true,
        httpStatus: 200,
        errors: [],
        frames: [{ type: "wrb.fr", rpcId: "nzlxg", data: [988], frameError: null }],
        byRpcId: { nzlxg: { type: "wrb.fr", rpcId: "nzlxg", data: [988], frameError: null } },
        rpcResult: { type: "wrb.fr", rpcId: "nzlxg", data: [988], frameError: null },
      };
    }
    return {
      ok: true,
      httpStatus: 200,
      errors: [],
      frames: [],
      byRpcId: {},
      rpcResult: null,
    };
  };

  const res = await mgr.getAccountStatus({ refresh: true });
  assert.equal(gotoCalls, 0);
  assert.equal(res.refreshedViaRpc, true);
  assert.equal(res.auth.status, "logged_in");
  assert.equal(res.account.credits, 988);
});

test("importCookiesAndVerify detects post-load Google session revocation instead of reporting false positive", async (t) => {
  const dir = makeTempDir("flow-revoke-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const mgr = new FlowBrowserManager(store, { postImportVerifyDelayMs: 0 });
  let cookieReadPhase = 0;

  const fakeContext = {
    clearCookies: async () => {},
    addCookies: async () => {},
    cookies: async (url) => {
      // First pair of calls: before navigation (cookies intact).
      // Subsequent calls: after navigation (Google cleared SID/LSID, leaving OSID/GAPS).
      cookieReadPhase += 1;
      if (cookieReadPhase <= 2) {
        return url.includes("flow.google.com")
          ? [{ name: "SID" }, { name: "__Secure-1PSID" }, { name: "OSID" }]
          : [{ name: "LSID" }, { name: "__Host-1PLSID" }, { name: "__Host-GAPS" }];
      }
      return url.includes("flow.google.com")
        ? [{ name: "OSID" }, { name: "__Secure-1PSIDRTS" }]
        : [{ name: "ACCOUNT_CHOOSER" }, { name: "__Host-GAPS" }];
    },
  };
  const fakePage = {
    url: () => "https://flow.google.com/?hl=en",
    isClosed: () => false,
    waitForTimeout: async () => {},
  };

  mgr.ensureStarted = async () => ({ context: fakeContext, page: fakePage });
  mgr._gotoTarget = async () => {};
  mgr.inspectAuth = async () => {
    store.setAuthStatus({ status: "logged_in", accountHint: "user@example.com", notes: "ok" });
    const st = store.updateAccount({ email: "user@example.com", credits: 988 });
    return {
      url: "https://flow.google.com/?hl=en",
      title: "Flow",
      auth: st.auth,
      account: st.account,
      state: st,
    };
  };

  const res = await mgr.importCookiesAndVerify(
    "Cookie: SID=s1; __Secure-1PSID=p1; OSID=o1",
    undefined,
    { accountsCookiesText: "Cookie: LSID=l1; __Host-1PLSID=pl1" }
  );

  assert.equal(res.sessionRevokedByGoogle, true);
  assert.equal(res.usedHeaderFormat, true);
  assert.equal(res.auth.status, "logged_out");
  assert.match(res.auth.notes, /主动吊销/);
  assert.match(res.auth.notes, /Cookie 请求头格式/);
});

test("inspectBatchExecuteSubmitCandidate auto-discovers rotated image RPC IDs while ignoring auxiliary RPCs", () => {
  const projectId = "3c53c662-2f72-4333-85d5-4ac283da5a89";
  const newMediaId = "11111111-2222-3333-4444-555555555555";
  const newImgUrl = "https://flow-content.google/image/new-whale-maid-1";
  const oldImgUrl = "https://flow-content.google/image/existing-old-1";

  // 1. Auxiliary RPC (nzlxg / UpteDb) must NOT match
  const auxRaw = [
    ")]}'",
    JSON.stringify([["wrb.fr", "UpteDb", JSON.stringify([[[projectId, "Demo"]]]), null, null, null, "generic"]]),
  ].join("\n");
  const auxRes = inspectBatchExecuteSubmitCandidate(auxRaw, {
    mode: "image",
    projectId,
    existingUrls: new Set([oldImgUrl]),
  });
  assert.equal(auxRes.matched, false);

  // 2. Rotated/unknown image generation RPC ID with fresh media URL & UUID must match
  const rotatedRaw = [
    ")]}'",
    JSON.stringify([
      ["wrb.fr", "XyZ99a", JSON.stringify([[newMediaId, newImgUrl]]), null, null, null, "generic"],
    ]),
  ].join("\n");
  const rotatedRes = inspectBatchExecuteSubmitCandidate(rotatedRaw, {
    mode: "image",
    projectId,
    existingUrls: new Set([oldImgUrl]),
  });
  assert.equal(rotatedRes.matched, true);
  assert.equal(rotatedRes.reason, "discovered_rpc");
  assert.equal(rotatedRes.discoveredRpcId, "XyZ99a");
  assert.deepEqual(rotatedRes.mediaIds, [newMediaId]);
  assert.deepEqual(rotatedRes.mediaUrls, [newImgUrl]);

  // 3. PUBLIC_ERROR_* inside any RPC immediately matches so errors are surfaced without waiting for timeout
  const errRaw = [
    ")]}'",
    JSON.stringify([
      ["wrb.fr", "XyZ99a", null, null, null, [7, null, "PUBLIC_ERROR_UNUSUAL_ACTIVITY"], "generic"],
    ]),
  ].join("\n");
  const errRes = inspectBatchExecuteSubmitCandidate(errRaw, { mode: "image", projectId });
  assert.equal(errRes.matched, true);
  assert.equal(errRes.reason, "public_error");

  // 4. Historical existingMediaIds & uploaded ref UUIDs must be strictly excluded even if URL query tokens change
  const histMediaId = "bb9a1228-ec4a-49f2-93bb-33f7c0339576";
  const histImgUrl = `https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=${histMediaId}&sig=newtoken`;
  const histOnlyRaw = [
    ")]}'",
    JSON.stringify([
      ["wrb.fr", "XyZ99a", JSON.stringify([[histMediaId, histImgUrl]]), null, null, null, "generic"],
    ]),
  ].join("\n");
  const histRes = inspectBatchExecuteSubmitCandidate(histOnlyRaw, {
    mode: "image",
    projectId,
    existingUrls: new Set([oldImgUrl]),
    existingMediaIds: new Set([histMediaId.toUpperCase()]),
  });
  assert.equal(histRes.matched, false, "Historical mediaId/URL must NOT match as fresh generation output");

  // Mixed payload containing both historical ID and fresh ID must return only the fresh ID/URL
  const mixedRaw = [
    ")]}'",
    JSON.stringify([
      ["wrb.fr", "ogiZ0b", JSON.stringify([[histMediaId, histImgUrl], [newMediaId, newImgUrl]]), null, null, null, "generic"],
    ]),
  ].join("\n");
  const mixedRes = inspectBatchExecuteSubmitCandidate(mixedRaw, {
    mode: "image",
    projectId,
    existingMediaIds: new Set([histMediaId]),
  });
  assert.equal(mixedRes.matched, true);
  assert.equal(mixedRes.isKnownTarget, true);
  assert.deepEqual(mixedRes.mediaIds, [newMediaId]);
  assert.deepEqual(mixedRes.mediaUrls, [newImgUrl]);
});

test("resolveEffectiveBrowserMode & buildChromeLaunchArgs handle headed minimized desktop mode and headless fallback", () => {
  assert.equal(resolveEffectiveBrowserMode("headless", { platform: "win32", env: {} }), "headless");
  assert.equal(resolveEffectiveBrowserMode("headed", { platform: "win32", env: {} }), "headed");
  assert.equal(resolveEffectiveBrowserMode("headed", { platform: "linux", env: {} }), "headless");
  assert.equal(
    resolveEffectiveBrowserMode("headed", { platform: "linux", env: { DISPLAY: ":0" } }),
    "headed"
  );

  const headedWinArgs = buildChromeLaunchArgs({
    browserMode: "headed",
    profileDir: "C:\\tmp\\profile",
    port: 9222,
    proxyServer: "http://127.0.0.1:7890",
    platform: "win32",
  });
  assert.ok(!headedWinArgs.includes("--headless=new"), "headed mode must not pass --headless=new");
  assert.ok(!headedWinArgs.includes("--disable-gpu"), "headed mode must preserve GPU rendering");
  assert.ok(headedWinArgs.includes("--start-minimized"), "headed mode must start minimized");
  assert.ok(headedWinArgs.includes("--disable-background-timer-throttling"));
  assert.ok(headedWinArgs.includes("--proxy-server=http://127.0.0.1:7890"));

  const headlessArgs = buildChromeLaunchArgs({
    browserMode: "headless",
    profileDir: "/tmp/profile",
    port: 9222,
    platform: "linux",
  });
  assert.ok(headlessArgs.includes("--headless=new"));
  assert.ok(headlessArgs.includes("--disable-gpu"));
});

test("FlowJobRunner enforces configurable jobCooldownSec between consecutive jobs and supports cancel during cooldown", async (t) => {
  const dir = makeTempDir("flow-cooldown-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  assert.equal(store.getState().settings.jobCooldownSec, 10, "Default jobCooldownSec must be 10s");
  store.updateSettings({ jobCooldownSec: 1 });

  const startTimes = [];
  const runner = new FlowJobRunner({
    store,
    enforceCooldown: true,
    executor: async () => {
      startTimes.push(Date.now());
      return { outputPaths: [], creditsCost: 0 };
    },
  });

  const j1 = store.createJob({ mode: "image", prompt: "first" }).job;
  const j2 = store.createJob({ mode: "image", prompt: "second" }).job;
  runner.enqueue(j1.id);
  runner.enqueue(j2.id);

  await runner.waitForJob(j1.id, 5000);
  await runner.waitForJob(j2.id, 5000);
  assert.equal(startTimes.length, 2);
  assert.ok(startTimes[1] - startTimes[0] >= 850, `Expected ~1s cooldown gap, got ${startTimes[1] - startTimes[0]}ms`);
  await runner.shutdown();
});

test("pickUploadedAssetCandidate prioritizes upload RPC match, then new drawer item, and rejects stale historical .asset-item-active", () => {
  const staleActiveOldItem = {
    index: 0,
    isActive: true,
    src: "https://lh3.googleusercontent.com/stale-old-cat?sig=1",
    normalizedKey: "https://lh3.googleusercontent.com/stale-old-cat",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const newlyUploadedItem = {
    index: 1,
    isActive: false,
    src: "https://lh3.googleusercontent.com/new-ref-id?sig=2",
    normalizedKey: "https://lh3.googleusercontent.com/new-ref-id",
    mediaIds: ["22222222-2222-4222-8222-222222222222"],
  };

  // 1. Regression: stale historical item has .asset-item-active, newly uploaded item matches RPC mediaId
  const pickedByRpc = pickUploadedAssetCandidate([staleActiveOldItem, newlyUploadedItem], {
    beforeAssetKeys: new Set([staleActiveOldItem.normalizedKey]),
    uploadedMediaIds: new Set(["22222222-2222-4222-8222-222222222222"]),
  });
  assert.equal(pickedByRpc?.index, 1, "Must pick RPC-matched upload over stale historical .asset-item-active");
  assert.equal(pickedByRpc?.matchReason, "upload_rpc");

  // 2. Without RPC ID, pick newly added item absent from pre-upload drawer snapshot even if old item is active
  const pickedByDiff = pickUploadedAssetCandidate([staleActiveOldItem, newlyUploadedItem], {
    beforeAssetKeys: new Set([staleActiveOldItem.normalizedKey]),
  });
  assert.equal(pickedByDiff?.index, 1, "Must pick new drawer item over stale historical .asset-item-active");
  assert.equal(pickedByDiff?.matchReason, "new_drawer_item");

  // 3. When drawer only contains historical items (even with stale .asset-item-active), return null
  const pickedNone = pickUploadedAssetCandidate([staleActiveOldItem], {
    beforeAssetKeys: new Set([staleActiveOldItem.normalizedKey]),
  });
  assert.equal(pickedNone, null, "Must never pick a stale historical .asset-item-active");

  // 4. When beforeAssetKeys is empty (fresh drawer), non-historical active item still works as Priority 3
  const freshActiveItem = { ...newlyUploadedItem, isActive: true };
  const pickedActive = pickUploadedAssetCandidate([freshActiveItem], {});
  assert.equal(pickedActive?.index, 1);
  assert.equal(pickedActive?.matchReason, "active_class");

  // 5. Regression: brand-new empty project (beforeAssetKeys.size === 0 with hasPreUploadSnapshot: true)
  // must match the newly uploaded non-active item via Priority 2 instead of returning null
  const pickedInEmptyProject = pickUploadedAssetCandidate([newlyUploadedItem], {
    beforeAssetKeys: new Set(),
    hasPreUploadSnapshot: true,
  });
  assert.equal(pickedInEmptyProject?.index, 1);
  assert.equal(pickedInEmptyProject?.matchReason, "new_drawer_item");
});

test("Flow home createProject regexes handle Material icon ligatures and Skip overlay accurately", () => {
  for (const ok of [
    "grid_viewProjects",
    "grid_view Projects",
    "Projects",
    "My Projects",
    "folderMy Projects",
    "项目",
    "我的项目",
    "grid_view项目",
  ]) {
    assert.equal(FLOW_PROJECTS_TAB_RE.test(ok), true, `FLOW_PROJECTS_TAB_RE should match "${ok}"`);
  }
  for (const bad of [
    "sparkQuick Flows",
    "New project",
    "Manage Projects and Settings",
  ]) {
    assert.equal(FLOW_PROJECTS_TAB_RE.test(bad), false, `FLOW_PROJECTS_TAB_RE must not match "${bad}"`);
  }

  for (const ok of ["addNew project", "New project", "新建项目"]) {
    assert.equal(FLOW_NEW_PROJECT_RE.test(ok), true, `FLOW_NEW_PROJECT_RE should match "${ok}"`);
  }

  for (const ok of ["Skip", " 跳过 "]) {
    assert.equal(FLOW_SKIP_OVERLAY_RE.test(ok), true, `FLOW_SKIP_OVERLAY_RE should match "${ok}"`);
  }
  assert.equal(FLOW_SKIP_OVERLAY_RE.test("Skip to content"), false);
});

test("classifyPublicError provides actionable guidance for PUBLIC_ERROR_MINOR", () => {
  const res = classifyPublicError(["PUBLIC_ERROR_MINOR"]);
  assert.ok(res);
  assert.equal(res.code, "POLICY_BLOCKED");
  assert.match(res.message, /PUBLIC_ERROR_MINOR/);
  assert.match(res.message, /提示词|动作脚本/);
});

test("verifyBoundPromptImages rejects stale historical drawer images bound into flow-prompt-box", () => {
  const oldCat = {
    src: "https://lh3.googleusercontent.com/old-cat?sig=1",
    normalizedKey: "https://lh3.googleusercontent.com/old-cat",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const newHero = {
    src: "https://lh3.googleusercontent.com/new-hero?sig=2",
    normalizedKey: "https://lh3.googleusercontent.com/new-hero",
    mediaIds: ["22222222-2222-4222-8222-222222222222"],
  };

  // 1. Stale historical asset accidentally bound -> must fail with stale_historical_asset
  const bad = verifyBoundPromptImages([], [oldCat], {
    beforeAssetKeys: new Set([oldCat.normalizedKey]),
    uploadedMediaIds: new Set(["22222222-2222-4222-8222-222222222222"]),
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "stale_historical_asset");

  // 2. Newly uploaded image matched by RPC mediaId -> passes
  const goodRpc = verifyBoundPromptImages([], [newHero], {
    beforeAssetKeys: new Set([oldCat.normalizedKey]),
    uploadedMediaIds: new Set(["22222222-2222-4222-8222-222222222222"]),
  });
  assert.equal(goodRpc.ok, true);
  assert.equal(goodRpc.reason, "matched_upload_rpc");

  // 3. Non-historical new image when RPC ID unavailable -> passes
  const goodDiff = verifyBoundPromptImages([], [newHero], {
    beforeAssetKeys: new Set([oldCat.normalizedKey]),
  });
  assert.equal(goodDiff.ok, true);
  assert.equal(goodDiff.reason, "non_historical_image");

  // 4. Re-uploading the exact same image (server deduplicates and maseQ returns existing mediaId) -> passes
  const dedupedPick = pickUploadedAssetCandidate([{ ...oldCat, index: 0 }], {
    beforeAssetKeys: new Set([oldCat.normalizedKey]),
    uploadedMediaIds: new Set(["11111111-1111-4111-8111-111111111111"]),
  });
  assert.equal(dedupedPick?.index, 0);
  assert.equal(dedupedPick?.matchReason, "upload_rpc");

  const dedupedVerify = verifyBoundPromptImages([], [oldCat], {
    beforeAssetKeys: new Set([oldCat.normalizedKey]),
    uploadedMediaIds: new Set(["11111111-1111-4111-8111-111111111111"]),
  });
  assert.equal(dedupedVerify.ok, true);
  assert.equal(dedupedVerify.reason, "matched_upload_rpc");
});

function createFakeLocator({
  visible = true,
  disabled = false,
  ariaDisabled = null,
  onClick = () => {},
  onEvaluateClick = () => {},
} = {}) {
  const loc = {
    first() {
      return loc;
    },
    nth() {
      return loc;
    },
    async waitFor() {
      if (!visible) throw new Error("not visible");
    },
    async isDisabled() {
      return typeof disabled === "function" ? disabled() : disabled;
    },
    async getAttribute(name) {
      if (name === "aria-disabled") {
        return typeof ariaDisabled === "function" ? ariaDisabled() : ariaDisabled;
      }
      return null;
    },
    async click() {
      await onClick();
    },
    async evaluate(fn) {
      await fn({ click: () => onEvaluateClick() });
    },
  };
  return loc;
}

test("bindPickedAssetToPrompt handles direct bind, Add to prompt confirmation, DOM click fallback, and toggle recovery", async () => {
  const picked = { index: 1, matchReason: "new_drawer_item" };

  // 1. Direct bind on first click -> does not click Add to prompt or DOM evaluate
  {
    let chips = 0;
    const events = [];
    const page = {
      async waitForTimeout() {},
      locator(sel) {
        if (sel.includes("button.asset-item")) {
          return createFakeLocator({
            onClick: () => {
              events.push("target_click");
              chips = 1;
            },
            onEvaluateClick: () => events.push("target_dom_click"),
          });
        }
        return createFakeLocator({
          onClick: () => events.push("add_to_prompt"),
        });
      },
    };
    const chipLocator = { async count() { return chips; } };
    const res = await bindPickedAssetToPrompt(page, { picked, chipLocator, beforeChipCount: 0, settleMs: 0 });
    assert.deepEqual(res, { attempted: true, method: "target_click", bound: true });
    assert.deepEqual(events, ["target_click"]);
  }

  // 2. First click only selects/highlights -> clicks visible Add to prompt button to bind
  {
    let chips = 0;
    let selected = false;
    const events = [];
    const page = {
      async waitForTimeout() {},
      locator(sel) {
        if (sel.includes("button.asset-item")) {
          return createFakeLocator({
            onClick: () => {
              events.push("target_click");
              selected = true;
            },
            onEvaluateClick: () => events.push("target_dom_click"),
          });
        }
        return createFakeLocator({
          visible: true,
          disabled: () => !selected,
          onClick: () => {
            events.push("add_to_prompt");
            if (selected) chips = 1;
          },
        });
      },
    };
    const chipLocator = { async count() { return chips; } };
    const res = await bindPickedAssetToPrompt(page, { picked, chipLocator, beforeChipCount: 0, settleMs: 0 });
    assert.deepEqual(res, { attempted: true, method: "target_click+add_to_prompt", bound: true });
    assert.deepEqual(events, ["target_click", "add_to_prompt"]);
  }

  // 3. Playwright click intercepted -> falls back to DOM click BEFORE clicking Add to prompt
  {
    let chips = 0;
    const events = [];
    const page = {
      async waitForTimeout() {},
      locator(sel) {
        if (sel.includes("button.asset-item")) {
          return createFakeLocator({
            onClick: () => {
              events.push("target_click_throw");
              throw new Error("intercepted");
            },
            onEvaluateClick: () => {
              events.push("target_dom_click");
            },
          });
        }
        return createFakeLocator({
          onClick: () => {
            events.push("add_to_prompt");
            chips = 1;
          },
        });
      },
    };
    const chipLocator = { async count() { return chips; } };
    const res = await bindPickedAssetToPrompt(page, { picked, chipLocator, beforeChipCount: 0, settleMs: 0 });
    assert.deepEqual(res, { attempted: true, method: "target_dom_click+add_to_prompt", bound: true });
    assert.deepEqual(events, ["target_click_throw", "target_dom_click", "add_to_prompt"]);
  }

  // 4. Both target clicks fail -> must NOT click Add to prompt (prevents binding stale pre-selected asset)
  {
    const events = [];
    const page = {
      async waitForTimeout() {},
      locator(sel) {
        if (sel.includes("button.asset-item")) {
          return createFakeLocator({
            onClick: () => {
              events.push("target_click_throw");
              throw new Error("intercepted");
            },
            onEvaluateClick: () => {
              events.push("target_dom_click_throw");
              throw new Error("detached");
            },
          });
        }
        return createFakeLocator({
          onClick: () => events.push("add_to_prompt"),
        });
      },
    };
    const chipLocator = { async count() { return 0; } };
    const res = await bindPickedAssetToPrompt(page, { picked, chipLocator, beforeChipCount: 0, settleMs: 0 });
    assert.deepEqual(res, { attempted: true, method: "target_click_failed", bound: false });
    assert.deepEqual(events, ["target_click_throw", "target_dom_click_throw"]);
  }

  // 5. Already-active item gets toggled off by first click (Add to prompt disabled) -> DOM click re-selects and binds
  {
    let chips = 0;
    let active = true;
    const events = [];
    const page = {
      async waitForTimeout() {},
      locator(sel) {
        if (sel.includes("button.asset-item")) {
          return createFakeLocator({
            onClick: () => {
              events.push("target_click");
              active = !active;
            },
            onEvaluateClick: () => {
              events.push("target_dom_click");
              active = !active;
            },
          });
        }
        return createFakeLocator({
          disabled: () => !active,
          onClick: () => {
            events.push("add_to_prompt");
            if (active) chips = 1;
          },
        });
      },
    };
    const chipLocator = { async count() { return chips; } };
    const res = await bindPickedAssetToPrompt(page, { picked, chipLocator, beforeChipCount: 0, settleMs: 0 });
    assert.deepEqual(res, {
      attempted: true,
      method: "target_click+target_dom_click+add_to_prompt",
      bound: true,
    });
    assert.deepEqual(events, ["target_click", "target_dom_click", "add_to_prompt"]);
  }

  // 6. No Add to prompt button; second click via DOM evaluate binds
  {
    let chips = 0;
    const events = [];
    const page = {
      async waitForTimeout() {},
      locator(sel) {
        if (sel.includes("button.asset-item")) {
          return createFakeLocator({
            onClick: () => events.push("target_click"),
            onEvaluateClick: () => {
              events.push("target_dom_click");
              chips = 1;
            },
          });
        }
        return createFakeLocator({ visible: false });
      },
    };
    const chipLocator = { async count() { return chips; } };
    const res = await bindPickedAssetToPrompt(page, { picked, chipLocator, beforeChipCount: 0, settleMs: 0 });
    assert.deepEqual(res, { attempted: true, method: "target_click+target_dom_click", bound: true });
    assert.deepEqual(events, ["target_click", "target_dom_click"]);
  }

  // 7. aria-disabled Add to prompt is skipped, and null picked never touches Add to prompt
  {
    const events = [];
    const page = {
      async waitForTimeout() {},
      locator(sel) {
        if (sel.includes("button.asset-item")) {
          return createFakeLocator({
            onClick: () => events.push("target_click"),
            onEvaluateClick: () => events.push("target_dom_click"),
          });
        }
        return createFakeLocator({
          ariaDisabled: "true",
          onClick: () => events.push("add_to_prompt"),
        });
      },
    };
    const chipLocator = { async count() { return 0; } };
    const resDisabled = await bindPickedAssetToPrompt(page, { picked, chipLocator, beforeChipCount: 0, settleMs: 0 });
    assert.equal(resDisabled.bound, false);
    assert.deepEqual(events, ["target_click", "target_dom_click"]);

    const resNull = await bindPickedAssetToPrompt(page, { picked: null, chipLocator, beforeChipCount: 0, settleMs: 0 });
    assert.deepEqual(resNull, { attempted: false, method: "none", bound: false });
  }
});

test("formatReferenceBindDiagnostic includes picked, chip counts, bind method, and empty-chip changes", () => {
  const withPicked = formatReferenceBindDiagnostic({
    lastDrawerCount: 2,
    beforeAssetCount: 1,
    rpcIdCount: 56,
    rpcUrlCount: 0,
    picked: { index: 1, matchReason: "new_drawer_item" },
    beforeChipCount: 0,
    afterChipCount: 0,
    bindMethod: "target_click+add_to_prompt",
    beforeEmptyChipCount: 2,
    afterEmptyChipCount: 1,
  });
  assert.equal(
    withPicked,
    "drawer=2, before=1, rpcIds=56, rpcUrls=0, picked=1:new_drawer_item, beforeChips=0, afterChips=0, bind=target_click+add_to_prompt, emptyChips=2->1"
  );

  const withoutPicked = formatReferenceBindDiagnostic({
    lastDrawerCount: 2,
    beforeAssetCount: 1,
    rpcIdCount: 0,
    rpcUrlCount: 0,
    picked: null,
    beforeChipCount: 0,
    afterChipCount: 0,
  });
  assert.equal(
    withoutPicked,
    "drawer=2, before=1, rpcIds=0, rpcUrls=0, picked=none, beforeChips=0, afterChips=0"
  );

  assert.match(PROMPT_CHIP_SELECTOR, /flow-prompt-box img/);
  assert.match(PROMPT_CHIP_SELECTOR, /\.attachment-chip/);
  assert.match(PROMPT_CHIP_SELECTOR, /ingredient/);
  assert.match(PROMPT_CHIP_SELECTOR, /\.frame-chip:not\(\.empty-chip\)/);
  assert.match(PROMPT_CHIP_SELECTOR, /\.filled-chip/);
  assert.match(PROMPT_CHIP_SELECTOR, /background-image/);
});

test("pickUploadedAssetCandidate and verifyBoundPromptImages handle same-project deduplicated re-uploads safely", () => {
  const oldCat = {
    index: 0,
    isActive: true,
    src: "https://lh3.googleusercontent.com/old-cat?sig=1",
    normalizedKey: "https://lh3.googleusercontent.com/old-cat",
    mediaIds: [],
  };
  const sameDog = {
    index: 1,
    isActive: false,
    src: "https://lh3.googleusercontent.com/same-dog?sig=2",
    normalizedKey: "https://lh3.googleusercontent.com/same-dog",
    mediaIds: [],
  };

  // 1. Re-uploading an inactive existing asset that Flow newly highlights as active -> newly_activated_dedup
  const newlyActivated = pickUploadedAssetCandidate(
    [{ ...oldCat, isActive: false }, { ...sameDog, isActive: true }],
    {
      beforeAssetKeys: new Set([oldCat.normalizedKey, sameDog.normalizedKey]),
      beforeActiveKeys: new Set([oldCat.normalizedKey]),
      beforeFirstKey: oldCat.normalizedKey,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
    }
  );
  assert.equal(newlyActivated?.index, 1);
  assert.equal(newlyActivated?.matchReason, "newly_activated_dedup");

  // 2. Re-uploading an existing asset that Flow promotes to index 0 -> dedup_promoted_top
  const promoted = pickUploadedAssetCandidate(
    [{ ...sameDog, index: 0, isActive: false }, { ...oldCat, index: 1, isActive: false }],
    {
      beforeAssetKeys: new Set([oldCat.normalizedKey, sameDog.normalizedKey]),
      beforeActiveKeys: new Set([oldCat.normalizedKey]),
      beforeFirstKey: oldCat.normalizedKey,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
    }
  );
  assert.equal(promoted?.index, 0);
  assert.equal(promoted?.matchReason, "dedup_promoted_top");

  // 3. Re-uploading sole asset in a 1-item drawer: blocked before allowDedupFallback, allowed after wait
  const blockedEarly = pickUploadedAssetCandidate([oldCat], {
    beforeAssetKeys: new Set([oldCat.normalizedKey]),
    beforeActiveKeys: new Set([oldCat.normalizedKey]),
    beforeFirstKey: oldCat.normalizedKey,
    hasPreUploadSnapshot: true,
    uploadSucceeded: true,
    allowDedupFallback: false,
  });
  assert.equal(blockedEarly, null, "Must wait before dedup fallback so a genuinely new card has time to render");

  const singleDedup = pickUploadedAssetCandidate([oldCat], {
    beforeAssetKeys: new Set([oldCat.normalizedKey]),
    beforeActiveKeys: new Set([oldCat.normalizedKey]),
    beforeFirstKey: oldCat.normalizedKey,
    hasPreUploadSnapshot: true,
    uploadSucceeded: true,
    allowDedupFallback: true,
  });
  assert.equal(singleDedup?.index, 0);
  assert.equal(singleDedup?.matchReason, "dedup_single_item");

  // 4. Re-uploading already-active item in multi-item drawer after wait -> dedup_active_fallback (only when uploadSucceeded)
  const activeDedup = pickUploadedAssetCandidate([oldCat, sameDog], {
    beforeAssetKeys: new Set([oldCat.normalizedKey, sameDog.normalizedKey]),
    beforeActiveKeys: new Set([oldCat.normalizedKey]),
    beforeFirstKey: oldCat.normalizedKey,
    hasPreUploadSnapshot: true,
    uploadSucceeded: true,
    allowDedupFallback: true,
  });
  assert.equal(activeDedup?.index, 0);
  assert.equal(activeDedup?.matchReason, "dedup_active_fallback");

  const activeDedupNoUpload = pickUploadedAssetCandidate([oldCat, sameDog], {
    beforeAssetKeys: new Set([oldCat.normalizedKey, sameDog.normalizedKey]),
    beforeActiveKeys: new Set([oldCat.normalizedKey]),
    beforeFirstKey: oldCat.normalizedKey,
    hasPreUploadSnapshot: true,
    uploadSucceeded: false,
    allowDedupFallback: true,
  });
  assert.equal(activeDedupNoUpload, null, "Never fall back to stale active item when upload did not succeed");

  // 5. verifyBoundPromptImages accepts deduplicated picked asset via expectedAssetKey, still rejects other stale asset
  const okPicked = verifyBoundPromptImages([], [sameDog], {
    beforeAssetKeys: new Set([oldCat.normalizedKey, sameDog.normalizedKey]),
    expectedAssetKey: sameDog.normalizedKey,
  });
  assert.equal(okPicked.ok, true);
  assert.equal(okPicked.reason, "matched_picked_asset");

  const wrongHistorical = verifyBoundPromptImages([], [oldCat], {
    beforeAssetKeys: new Set([oldCat.normalizedKey, sameDog.normalizedKey]),
    expectedAssetKey: sameDog.normalizedKey,
  });
  assert.equal(wrongHistorical.ok, false);
  assert.equal(wrongHistorical.reason, "stale_historical_asset");
});

test("resolveMediaUrlsFromDom includeUnloaded captures lazy-loading historical tiles for pre-submit baseline without polluting active polling", async () => {
  const lazyHistoricalUrl = "https://lh3.googleusercontent.com/lazy-historical-tile-11111111-2222-3333-4444-555555555555";
  const loadedHistoricalUrl = "https://lh3.googleusercontent.com/loaded-historical-tile-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const newGenUrl = "https://lh3.googleusercontent.com/newly-generated-tile-99999999-8888-7777-6666-555555555555";

  // Simulate page.evaluate returning loaded vs unloaded gallery images based on includeUnloaded flag
  let lazyFinishedLoading = false;
  const makeFakePage = () => ({
    async evaluate(_fn, arg) {
      const tiles = [
        { url: loadedHistoricalUrl, naturalWidth: 1024, naturalHeight: 1024 },
        { url: lazyHistoricalUrl, naturalWidth: lazyFinishedLoading ? 1024 : 0, naturalHeight: lazyFinishedLoading ? 1024 : 0 },
        ...(lazyFinishedLoading ? [{ url: newGenUrl, naturalWidth: 1024, naturalHeight: 1024 }] : []),
      ];
      return tiles
        .filter((t) => arg.includeUnloaded || (t.naturalWidth >= 128 && t.naturalHeight >= 128))
        .map((t) => t.url);
    },
  });

  const page = makeFakePage();

  // 1. Pre-submit baseline WITH includeUnloaded: true captures lazyHistoricalUrl even while naturalWidth === 0
  const baseline = new Set(
    await resolveMediaUrlsFromDom(page, "image", new Set(), null, null, "", { includeUnloaded: true })
  );
  assert.ok(baseline.has(loadedHistoricalUrl));
  assert.ok(baseline.has(lazyHistoricalUrl), "Pre-submit baseline must record still-decoding historical tiles");

  // 2. Active polling (default includeUnloaded: false) before lazy tile decodes still ignores unloaded tiles
  const activeBeforeLoad = await resolveMediaUrlsFromDom(page, "image", new Set());
  assert.deepEqual(activeBeforeLoad, [loadedHistoricalUrl]);

  // 3. After clicking Start, lazy historical tile finishes decoding alongside the real new output ->
  //    dom_fallback excludes lazyHistoricalUrl and returns ONLY newGenUrl
  lazyFinishedLoading = true;
  const baselineNorm = new Set([...baseline].map((u) => normalizeMediaUrlForSyncKey(u)));
  const polledNew = await resolveMediaUrlsFromDom(page, "image", baseline, baselineNorm, null, "");
  assert.deepEqual(polledNew, [newGenUrl]);
});

test("flow-driver.mjs uses extracted.urls in onUploadResponse and includeUnloaded: true for pre-submit DOM baselines", () => {
  const src = fs.readFileSync(new URL("../server/flow-driver.mjs", import.meta.url), "utf8");
  assert.equal(
    /for\s*\(\s*const\s+u\s+of\s+extracted\.mediaUrls\s*\|\|\s*\[\]\s*\)/.test(src),
    false,
    "onUploadResponse must read extracted.urls || extracted.mediaUrls || []"
  );
  const includeUnloadedMatches = src.match(/includeUnloaded:\s*true/g) || [];
  assert.ok(
    includeUnloadedMatches.length >= 2,
    "Both existingDomUrls and preClickDomUrls pre-submit baselines must pass includeUnloaded: true"
  );
  assert.ok(
    src.includes("leftoverChipRemoveBtns"),
    "Step 4 must clear leftover prompt attachment chips after Clear prompt"
  );
  assert.ok(
    src.includes("armUploadCapture()"),
    "uploadSingleFileViaTrigger must arm response listeners only right before submitting the file"
  );
  assert.equal(DRAWER_ASSET_POLL_TIMEOUT_MS, 60000);
  assert.equal(DRAWER_PENDING_SPINNER_EXTRA_MS, 60000);
  assert.equal(UPLOAD_RPC_WAIT_TIMEOUT_MS, 90000);
  assert.equal(PROMPT_CHIP_BIND_TIMEOUT_MS, 10000);
  assert.ok(
    src.includes("pendingSpinnerExtraMs: DRAWER_PENDING_SPINNER_EXTRA_MS") &&
      src.includes("getUploadState,"),
    "uploadSingleFileViaTrigger must pass DRAWER_PENDING_SPINNER_EXTRA_MS and getUploadState into pollUploadedAssetCandidate"
  );
  assert.ok(
    src.includes("timeout: PROMPT_CHIP_BIND_TIMEOUT_MS"),
    "uploadSingleFileViaTrigger must use PROMPT_CHIP_BIND_TIMEOUT_MS for chip-bind waitForFunction"
  );
  const uploadFnIdx = src.indexOf("async function uploadSingleFileViaTrigger(");
  const uploadFnSrc = uploadFnIdx >= 0 ? src.slice(uploadFnIdx) : src;
  const earlyFailIdx = uploadFnSrc.indexOf("await throwIfUploadFailed({");
  const sleep700Idx = uploadFnSrc.indexOf("await page.waitForTimeout(700);");
  assert.ok(
    earlyFailIdx > 0 && sleep700Idx > earlyFailIdx,
    "uploadSingleFileViaTrigger must check uploadFailed immediately after parsing uploadRes before the 700ms sleep"
  );
  const pollCallIdx = uploadFnSrc.indexOf("const pollResult = await pollUploadedAssetCandidate(");
  const postPollAbortIdx = uploadFnSrc.indexOf("assertNotAborted(signal);", pollCallIdx);
  const postPollFailIdx = uploadFnSrc.indexOf(
    "if (pollResult.uploadFailed || getUploadState().uploadFailed)",
    pollCallIdx
  );
  assert.ok(
    pollCallIdx > 0 && postPollAbortIdx > pollCallIdx && postPollFailIdx > postPollAbortIdx,
    "uploadSingleFileViaTrigger must call assertNotAborted(signal) before checking pollResult.uploadFailed"
  );
  const chipWaitIdx = uploadFnSrc.indexOf("timeout: PROMPT_CHIP_BIND_TIMEOUT_MS");
  const postChipFailIdx = uploadFnSrc.indexOf(
    "await throwIfUploadFailed({ clearAttachments: afterChipCount > beforeChipCount });",
    chipWaitIdx
  );
  assert.ok(
    chipWaitIdx > 0 && postChipFailIdx > chipWaitIdx,
    "uploadSingleFileViaTrigger must check uploadFailed after chip-bind waitForFunction"
  );
  assert.ok(
    uploadFnSrc.includes("if (verifyState.uploadFailed)") &&
      uploadFnSrc.includes("await throwIfUploadFailed({ clearAttachments: true });") &&
      uploadFnSrc.includes("let requireMatchDeadlineExtended = initialVerifyState.requireUploadMatch;"),
    "uploadSingleFileViaTrigger must guard verifyBoundPromptImages against uploadFailed and extend verifyDeadline when requireUploadMatch flips true"
  );
});

test("pollUploadedAssetCandidate waits past 6s for 2K placeholder card src and strictly rejects historical assets", async () => {
  const hist1 = {
    index: 1,
    isActive: true,
    src: "https://lh3.googleusercontent.com/hist-1?sig=1",
    normalizedKey: "https://lh3.googleusercontent.com/hist-1",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const hist2 = {
    index: 2,
    isActive: false,
    src: "https://lh3.googleusercontent.com/hist-2?sig=2",
    normalizedKey: "https://lh3.googleusercontent.com/hist-2",
    mediaIds: ["22222222-2222-4222-8222-222222222222"],
  };
  const hist3 = {
    index: 3,
    isActive: false,
    src: "https://lh3.googleusercontent.com/hist-3?sig=3",
    normalizedKey: "https://lh3.googleusercontent.com/hist-3",
    mediaIds: ["33333333-3333-4333-8333-333333333333"],
  };
  const beforeAssetKeys = new Set([hist1.normalizedKey, hist2.normalizedKey, hist3.normalizedKey]);
  const beforeActiveKeys = new Set([hist1.normalizedKey]);

  // 1. Placeholder card (drawer=4, before=3) has empty src for 10s (beyond old 6s cutoff),
  //    then CDN thumbnail src populates on poll 11 -> must patiently wait and pick the new card.
  {
    let virtualNow = 100000;
    let pollIdx = 0;
    const newLoaded = {
      index: 0,
      isActive: false,
      src: "https://lh3.googleusercontent.com/new-2k-ref?sig=9",
      normalizedKey: "https://lh3.googleusercontent.com/new-2k-ref",
      mediaIds: ["99999999-9999-4999-8999-999999999999"],
    };
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: DRAWER_ASSET_POLL_TIMEOUT_MS,
      pollIntervalMs: 1000,
      dedupFallbackAfterMs: 2500,
      beforeAssetKeys,
      beforeActiveKeys,
      beforeFirstKey: hist1.normalizedKey,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      snapshotDrawer: async () => {
        pollIdx += 1;
        if (pollIdx <= 10) {
          // Even if a historical item flips active while placeholder is loading, must NEVER pick old item
          return [
            { index: 0, isActive: false, src: "", normalizedKey: "", mediaIds: [] },
            { ...hist1, isActive: false },
            { ...hist2, isActive: true },
            hist3,
          ];
        }
        return [newLoaded, hist1, hist2, hist3];
      },
    });
    assert.equal(res.picked?.index, 0);
    assert.equal(res.picked?.matchReason, "new_drawer_item");
    assert.equal(res.picked?.normalizedKey, newLoaded.normalizedKey);
    assert.equal(res.polls, 11);
    assert.ok(virtualNow - 100000 >= 10000, "Must keep polling past the old 6s timeout");
  }

  // 2. Placeholder card never receives src before timeout (even if marked active) ->
  //    must return picked=null and NEVER click a historical card or unloaded placeholder.
  {
    let virtualNow = 200000;
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 5000,
      pollIntervalMs: 500,
      dedupFallbackAfterMs: 1000,
      beforeAssetKeys,
      beforeActiveKeys,
      beforeFirstKey: hist1.normalizedKey,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      snapshotDrawer: async () => [
        { index: 0, isActive: true, src: "", normalizedKey: "", mediaIds: [] },
        hist1,
        hist2,
        hist3,
      ],
    });
    assert.equal(res.picked, null, "Must never pick historical card or empty-src placeholder");
    assert.equal(res.lastDrawerCount, 4);
    assert.equal(res.lastPendingPlaceholderCount, 1);
    assert.equal(
      formatReferenceBindDiagnostic({
        lastDrawerCount: res.lastDrawerCount,
        beforeAssetCount: beforeAssetKeys.size,
        picked: res.picked,
        unloadedCount: res.lastPendingPlaceholderCount,
      }),
      "drawer=4, before=3, rpcIds=0, rpcUrls=0, picked=none, beforeChips=0, afterChips=0, unloaded=1"
    );
  }

  // 3. Same-count drawer where one card temporarily has empty src must NOT trigger early dedup fallback
  {
    let virtualNow = 300000;
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 4000,
      pollIntervalMs: 500,
      dedupFallbackAfterMs: 1000,
      beforeAssetKeys,
      beforeActiveKeys,
      beforeFirstKey: hist1.normalizedKey,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      snapshotDrawer: async () => [
        { index: 0, isActive: false, src: "", normalizedKey: "", mediaIds: [] },
        { ...hist1, index: 1 },
        { ...hist2, index: 2 },
      ],
    });
    assert.equal(res.picked, null, "Must suppress dedup fallback while any card has empty src");
  }

  // 4. Pre-existing permanently empty-src card in drawer (beforeDrawerCount=3, beforeUnloadedCount=1):
  //    server-deduplicated re-upload of hist1 must NOT be permanently blocked by the pre-existing empty card.
  {
    let virtualNow = 400000;
    const preLoadedKeys = new Set([hist1.normalizedKey, hist2.normalizedKey]);
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 5000,
      pollIntervalMs: 500,
      dedupFallbackAfterMs: 1000,
      beforeAssetKeys: preLoadedKeys,
      beforeActiveKeys: new Set([hist1.normalizedKey]),
      beforeFirstKey: hist1.normalizedKey,
      beforeDrawerCount: 3,
      beforeUnloadedCount: 1,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      snapshotDrawer: async () => [
        { ...hist1, index: 0, isActive: true },
        { ...hist2, index: 1, isActive: false },
        { index: 2, isActive: false, src: "", normalizedKey: "", mediaIds: [] },
      ],
    });
    assert.equal(res.picked?.index, 0);
    assert.equal(res.picked?.matchReason, "dedup_active_fallback");
    assert.equal(res.picked?.normalizedKey, hist1.normalizedKey);
  }
});

test("snapshotDrawerAssetItems extracts img src, ignores empty-attr pageHref, and supports background-image url(...)", async () => {
  const pageHref = "https://flow.google.com/project/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const imgUrl = "https://lh3.googleusercontent.com/img-card-11111111-2222-4333-8444-555555555555?sig=1";
  const bgUrl = "https://lh3.googleusercontent.com/bg-card-66666666-7777-4888-8999-000000000000?sig=2";
  const computedBgUrl = "https://lh3.googleusercontent.com/computed-bg-12345678-1234-4123-8123-123456789abc?sig=3";
  const relativeMediaPath = "/fx/api/media/99999999-8888-4777-8666-555555555555.jpg";
  const resolvedRelativeUrl = "https://flow.google.com/fx/api/media/99999999-8888-4777-8666-555555555555.jpg";

  const makeEl = ({
    tagName = "",
    textContent = "",
    href = "",
    inlineBg = "",
    computedBg = "none",
    img = null,
    children = [],
    classes = [],
    attrs = {},
  } = {}) => ({
    tagName,
    textContent,
    href,
    style: { backgroundImage: inlineBg },
    _computedBg: computedBg,
    classList: { contains: (c) => classes.includes(c) },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    querySelector: (sel) => (sel === "img" ? img : null),
    querySelectorAll: () => children,
  });

  const btns = [
    // Card 0: normal <img>
    makeEl({
      classes: ["asset-item-active"],
      img: { currentSrc: imgUrl, src: imgUrl, getAttribute: () => imgUrl },
    }),
    // Card 1: empty <img src=""> resolving to pageHref + inline background-image url(...) on child
    makeEl({
      img: { currentSrc: "", src: pageHref, getAttribute: () => "" },
      children: [makeEl({ inlineBg: `url("${bgUrl}")` })],
    }),
    // Card 2: multi-layer CSS background-image (SVG spinner + real URL) on single element
    makeEl({
      children: [
        makeEl({
          computedBg: `url("data:image/svg+xml,<svg></svg>"), linear-gradient(transparent, black), url('${computedBgUrl}')`,
        }),
      ],
    }),
    // Card 3: unloaded placeholder where currentSrc AND src resolve to pageHref and computed bg is url("<pageHref>")
    makeEl({
      img: { currentSrc: pageHref, src: pageHref, getAttribute: () => "" },
      children: [makeEl({ computedBg: `url("${pageHref}")` })],
    }),
    // Card 4: relative URL in img attr + inline SVG fallback -> resolves against pageHref to absolute URL
    makeEl({
      img: { currentSrc: "", src: "", getAttribute: () => relativeMediaPath },
    }),
    // Card 5: relative URL inside multi-layer background-image
    makeEl({
      children: [
        makeEl({
          inlineBg: `url("data:image/svg+xml,<svg/>"), url("${relativeMediaPath}")`,
        }),
      ],
    }),
    // Card 6: unloaded placeholder with duplicate tags, illegal chars, and sensitive text/href that must never leak
    makeEl({
      children: [
        makeEl({ tagName: "DIV", textContent: "Bearer super_secret_token_999" }),
        makeEl({ tagName: "DIV", href: "https://private.example/?token=leak_me" }),
        makeEl({ tagName: "MAT-SPINNER" }),
        makeEl({ tagName: "svg!@#" }),
      ],
    }),
  ];

  const fakePage = {
    async evaluate(fn) {
      const prevWin = globalThis.window;
      const prevDoc = globalThis.document;
      globalThis.window = {
        location: { href: pageHref },
        getComputedStyle: (el) => ({ backgroundImage: el?._computedBg || "none" }),
      };
      globalThis.document = {
        querySelectorAll: () => btns,
      };
      try {
        return fn();
      } finally {
        if (prevWin === undefined) delete globalThis.window;
        else globalThis.window = prevWin;
        if (prevDoc === undefined) delete globalThis.document;
        else globalThis.document = prevDoc;
      }
    },
  };

  const items = await snapshotDrawerAssetItems(fakePage);
  assert.equal(items.length, 7);
  assert.equal(items[0].src, imgUrl);
  assert.equal(items[0].isActive, true);
  assert.deepEqual(items[0].mediaIds, ["11111111-2222-4333-8444-555555555555"]);

  assert.equal(items[1].src, bgUrl);
  assert.equal(items[1].normalizedKey, "https://lh3.googleusercontent.com/bg-card-66666666-7777-4888-8999-000000000000");
  assert.deepEqual(items[1].mediaIds, ["66666666-7777-4888-8999-000000000000"]);

  assert.equal(items[2].src, computedBgUrl, "Must skip leading SVG layer and pick real URL from multi-layer background-image");
  assert.deepEqual(items[2].mediaIds, ["12345678-1234-4123-8123-123456789abc"]);

  assert.equal(items[3].src, "", "currentSrc === pageHref and computed url(pageHref) must stay empty placeholder");
  assert.equal(items[3].normalizedKey, "");
  assert.equal(items[3].domSummary, "img", "Unloaded card must expose safe tag-only domSummary");
  assert.equal(items[0].domSummary, "", "Loaded card must have empty domSummary");

  assert.equal(items[4].src, resolvedRelativeUrl, "Relative img src must be absolutized against pageHref");
  assert.deepEqual(items[4].mediaIds, ["99999999-8888-4777-8666-555555555555"]);

  assert.equal(items[5].src, resolvedRelativeUrl, "Relative background-image url() must be absolutized against pageHref");
  assert.deepEqual(items[5].mediaIds, ["99999999-8888-4777-8666-555555555555"]);

  assert.equal(items[6].src, "");
  assert.equal(
    items[6].domSummary,
    "divx2+mat-spinner+svg",
    "Must aggregate repeated tagNames as tagxN, strip illegal chars, and leak zero text/href"
  );
  assert.equal(items[6].domSummary.includes("secret"), false);
  assert.equal(items[6].domSummary.includes("leak_me"), false);
});

test("pollUploadedAssetCandidate triggers drawer refresh after refreshAfterMs to hydrate stuck 2K placeholders and respects maxRefreshes", async () => {
  assert.equal(DRAWER_REFRESH_AFTER_MS, 5000);
  assert.equal(DRAWER_MAX_REFRESHES, 5);

  const hist1 = {
    index: 1,
    isActive: true,
    src: "https://lh3.googleusercontent.com/hist-1?sig=1",
    normalizedKey: "https://lh3.googleusercontent.com/hist-1",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const hist2 = {
    index: 2,
    isActive: false,
    src: "https://lh3.googleusercontent.com/hist-2?sig=2",
    normalizedKey: "https://lh3.googleusercontent.com/hist-2",
    mediaIds: ["22222222-2222-4222-8222-222222222222"],
  };
  const beforeAssetKeys = new Set([hist1.normalizedKey, hist2.normalizedKey]);
  const beforeActiveKeys = new Set([hist1.normalizedKey]);
  const newMediaId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const hydratedCard = {
    index: 0,
    isActive: false,
    src: `https://lh3.googleusercontent.com/hydrated-2k-${newMediaId}?sig=9`,
    normalizedKey: `https://lh3.googleusercontent.com/hydrated-2k-${newMediaId}`,
    mediaIds: [newMediaId],
    domSummary: "",
  };

  // 1. Unloaded placeholder stays stuck for 5s -> refreshDrawerFn fires once -> card hydrates -> matched by upload_rpc/new_drawer_item
  for (const useRpcId of [false, true]) {
    let virtualNow = 500000;
    let hydrated = false;
    const refreshCalls = [];

    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 25000,
      pollIntervalMs: 1000,
      refreshAfterMs: 5000,
      maxRefreshes: 2,
      beforeAssetKeys,
      beforeActiveKeys,
      beforeFirstKey: hist1.normalizedKey,
      beforeDrawerCount: 2,
      beforeUnloadedCount: 0,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      uploadedMediaIds: useRpcId ? new Set([newMediaId]) : new Set(),
      refreshDrawerFn: async (ctx) => {
        refreshCalls.push({ at: virtualNow, ...ctx });
        virtualNow += 500;
        hydrated = true;
      },
      snapshotDrawer: async () =>
        hydrated
          ? [hydratedCard, hist1, hist2]
          : [
              {
                index: 0,
                isActive: false,
                src: "",
                normalizedKey: "",
                mediaIds: [],
                domSummary: "img+mat-spinner",
              },
              hist1,
              hist2,
            ],
    });

    assert.equal(res.refreshCount, 1, "Must trigger exactly one drawer refresh once 5s elapsed");
    assert.equal(refreshCalls.length, 1);
    assert.equal(refreshCalls[0].at - 500000, 5000);
    assert.deepEqual(refreshCalls[0].unloadedIndices, [0]);
    assert.equal(res.picked?.index, 0);
    assert.equal(res.picked?.matchReason, useRpcId ? "upload_rpc" : "new_drawer_item");
    assert.equal(res.picked?.normalizedKey, hydratedCard.normalizedKey);
  }

  // 2. Placeholder stays unloaded even after maxRefreshes=2 -> strictly returns null & records safe unloadedDom summary
  {
    let virtualNow = 600000;
    let refreshCalls = 0;
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 20000,
      pollIntervalMs: 1000,
      refreshAfterMs: 5000,
      maxRefreshes: 2,
      beforeAssetKeys,
      beforeActiveKeys,
      beforeFirstKey: hist1.normalizedKey,
      beforeDrawerCount: 2,
      beforeUnloadedCount: 0,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      refreshDrawerFn: async () => {
        refreshCalls += 1;
        virtualNow += 500;
      },
      snapshotDrawer: async () => [
        {
          index: 0,
          isActive: false,
          src: "",
          normalizedKey: "",
          mediaIds: [],
          domSummary: "img+mat-spinner",
        },
        hist1,
        hist2,
      ],
    });

    assert.equal(res.picked, null, "Must strictly refuse to click historical assets when still unloaded");
    assert.equal(res.refreshCount, 2, "Must stop refreshing after maxRefreshes");
    assert.equal(refreshCalls, 2);
    assert.deepEqual(res.lastUnloadedSummaries, ["#0(img+mat-spinner)"]);
    assert.equal(
      formatReferenceBindDiagnostic({
        lastDrawerCount: res.lastDrawerCount,
        beforeAssetCount: beforeAssetKeys.size,
        picked: res.picked,
        unloadedCount: res.lastPendingPlaceholderCount,
        unloadedSummaries: res.lastUnloadedSummaries,
      }),
      "drawer=3, before=2, rpcIds=0, rpcUrls=0, picked=none, beforeChips=0, afterChips=0, unloaded=1, unloadedDom=#0(img+mat-spinner)"
    );
  }

  // 3. Early exit when hasBoundChipFn reports prompt chip was already auto-bound
  {
    let virtualNow = 700000;
    let checks = 0;
    let refreshCalls = 0;
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 15000,
      pollIntervalMs: 1000,
      refreshAfterMs: 5000,
      maxRefreshes: 2,
      hasBoundChipFn: async () => {
        checks += 1;
        return checks >= 2;
      },
      refreshDrawerFn: async () => {
        refreshCalls += 1;
      },
      beforeAssetKeys,
      beforeDrawerCount: 2,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      snapshotDrawer: async () => [
        { index: 0, isActive: false, src: "", normalizedKey: "", mediaIds: [], domSummary: "img" },
        hist1,
        hist2,
      ],
    });
    assert.equal(res.boundEarly, true);
    assert.equal(res.picked, null);
    assert.equal(refreshCalls, 0);
  }

  // 4. uploadSucceeded: false must NEVER trigger refreshDrawerFn even past refreshAfterMs
  {
    let virtualNow = 800000;
    let refreshCalls = 0;
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 12000,
      pollIntervalMs: 1000,
      refreshAfterMs: 5000,
      maxRefreshes: 2,
      beforeAssetKeys,
      beforeDrawerCount: 2,
      hasPreUploadSnapshot: true,
      uploadSucceeded: false,
      refreshDrawerFn: async () => {
        refreshCalls += 1;
      },
      snapshotDrawer: async () => [
        { index: 0, isActive: false, src: "", normalizedKey: "", mediaIds: [], domSummary: "img" },
        hist1,
        hist2,
      ],
    });
    assert.equal(res.picked, null);
    assert.equal(res.refreshCount, 0);
    assert.equal(refreshCalls, 0, "Must not refresh drawer when uploadSucceeded is false");
  }

  // 5. Aborting signal immediately stops polling without invoking refreshDrawerFn
  {
    let virtualNow = 900000;
    let refreshCalls = 0;
    const ac = new AbortController();
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
        if (virtualNow - 900000 >= 2000) ac.abort();
      },
      timeoutMs: 20000,
      pollIntervalMs: 1000,
      refreshAfterMs: 5000,
      maxRefreshes: 2,
      signal: ac.signal,
      beforeAssetKeys,
      beforeDrawerCount: 2,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      refreshDrawerFn: async () => {
        refreshCalls += 1;
      },
      snapshotDrawer: async () => [
        { index: 0, isActive: false, src: "", normalizedKey: "", mediaIds: [], domSummary: "img" },
        hist1,
        hist2,
      ],
    });
    assert.equal(res.picked, null);
    assert.equal(res.polls, 2, "Must stop immediately once signal.aborted becomes true");
    assert.equal(refreshCalls, 0);
  }
});

test("verified image references reject a highlighted old output and require upload identity in the prompt", () => {
  const oldOutput = {
    index: 0,
    isActive: true,
    normalizedKey: "https://flow.google.com/asb/previous-generation",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const newUpload = {
    index: 1,
    isActive: false,
    normalizedKey: "https://flow.google.com/asb/uploaded-reference",
    mediaIds: ["22222222-2222-4222-8222-222222222222"],
  };
  const identity = { requireUploadMatch: true, uploadedMediaIds: newUpload.mediaIds };
  const drawerOptions = {
    ...identity,
    beforeAssetKeys: new Set([oldOutput.normalizedKey]),
    hasPreUploadSnapshot: true,
    uploadSucceeded: true,
    allowDedupFallback: true,
  };
  assert.equal(pickUploadedAssetCandidate([oldOutput], drawerOptions), null);
  assert.equal(pickUploadedAssetCandidate([oldOutput, newUpload], drawerOptions)?.index, 1);
  assert.equal(
    verifyBoundPromptImages([], [oldOutput], {
      ...identity,
      expectedAssetKey: oldOutput.normalizedKey,
    }).reason,
    "upload_identity_mismatch"
  );
  assert.equal(verifyBoundPromptImages([], [newUpload], identity).reason, "matched_upload_rpc");
});

test("extractConfirmedUploadIdentity parses maseQ batchexecute frame, multi-frame maseQ, XSSI JSON, and missing maseQ while excluding projectId", () => {
  const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const uploadedId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const uploadedId2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const unrelatedId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const uploadedUrl = "https://flow.google.com/asb/new-ref-token?sig=abc";
  const uploadedUrl2 = "https://flow.google.com/asb/new-ref-token-2?sig=xyz";

  const batchRaw = [
    ")]}'",
    "123",
    JSON.stringify([
      ["wrb.fr", "UpteDb", JSON.stringify([[unrelatedId, "https://flow.google.com/asb/stale-list"]]), null, null, null, "generic"],
      ["wrb.fr", "maseQ", JSON.stringify([[projectId, uploadedId, uploadedUrl]]), null, null, null, "generic"],
      ["wrb.fr", "maseQ", JSON.stringify([[uploadedId2, uploadedUrl2]]), null, null, null, "generic"],
    ]),
  ].join("\n");

  const fromBatch = extractConfirmedUploadIdentity(batchRaw, {
    url: "https://flow.google.com/_/FlowUi/data/batchexecute?rpcids=maseQ",
    projectId,
  });
  assert.deepEqual([...fromBatch.mediaIds], [uploadedId, uploadedId2]);
  assert.deepEqual([...fromBatch.urlKeys], [
    "https://flow.google.com/asb/new-ref-token",
    "https://flow.google.com/asb/new-ref-token-2",
  ]);

  const missingMaseQRaw = [
    ")]}'",
    "45",
    JSON.stringify([
      ["wrb.fr", "UpteDb", JSON.stringify([[unrelatedId, "https://flow.google.com/asb/stale-list"]]), null, null, null, "generic"],
    ]),
  ].join("\n");
  const fromMissing = extractConfirmedUploadIdentity(missingMaseQRaw, {
    url: "https://flow.google.com/_/FlowUi/data/batchexecute",
    projectId,
  });
  assert.deepEqual([...fromMissing.mediaIds], []);
  assert.deepEqual([...fromMissing.urlKeys], []);

  const fromXssiJson = extractConfirmedUploadIdentity(
    `)]}'\n${JSON.stringify({ projectId, mediaId: uploadedId, url: uploadedUrl })}`,
    { url: "https://flow.google.com/fx/api/uploadUserImage", projectId }
  );
  assert.deepEqual([...fromXssiJson.mediaIds], [uploadedId]);
  assert.deepEqual([...fromXssiJson.urlKeys], ["https://flow.google.com/asb/new-ref-token"]);
});

test("identifyImagesFromGallery queries flow-image-tile img, normalizes extraUrlToIds query strings, and supports multi-image prompt verification", async () => {
  const asbUrl = "https://flow.google.com/asb/opaque-thumb-1?sig=1";
  const asbKey = normalizeMediaUrlForSyncKey(asbUrl);
  const rpcOnlyUrl = "https://flow.google.com/asb/opaque-thumb-2?sig=2";
  const rpcOnlyKey = normalizeMediaUrlForSyncKey(rpcOnlyUrl);

  const seenSelectors = [];
  const fakePage = {
    locator(selector) {
      seenSelectors.push(selector);
      return {
        async evaluateAll(fn) {
          const prevWin = globalThis.window;
          globalThis.window = {
            location: { href: "https://flow.google.com/project/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" },
          };
          try {
            // Simulate <flow-image-tile data-media-id="..."><img src="/asb/opaque-thumb-1?sig=other"></flow-image-tile>
            const fakeTileAncestor = {
              getAttribute: (name) =>
                name === "data-media-id" ? "22222222-2222-4222-8222-222222222222" : null,
            };
            const fakeImg = {
              currentSrc: "",
              src: "",
              getAttribute: (name) => (name === "src" ? "/asb/opaque-thumb-1?sig=other" : null),
              closest: (sel) => (sel === "[data-media-id]" ? fakeTileAncestor : null),
            };
            return fn([fakeImg, fakeImg]);
          } finally {
            if (prevWin === undefined) delete globalThis.window;
            else globalThis.window = prevWin;
          }
        },
      };
    },
  };

  // Deliberately pass unnormalized URL with query token as extraUrlToIds key
  const rpcMap = new Map([[`${rpcOnlyKey}?sig=stale-token`, new Set(["33333333-3333-4333-8333-333333333333"])]]);
  const resolved = await identifyImagesFromGallery(
    fakePage,
    [
      { index: 0, src: asbUrl, normalizedKey: asbKey, mediaIds: [] },
      { index: 1, src: rpcOnlyUrl, normalizedKey: "", mediaIds: [] },
      { index: 2, src: "", normalizedKey: "", mediaIds: [] },
    ],
    rpcMap
  );

  assert.deepEqual(seenSelectors, ["flow-image-tile img"]);
  assert.deepEqual(resolved[0].mediaIds, ["22222222-2222-4222-8222-222222222222"]);
  assert.deepEqual(resolved[1].mediaIds, ["33333333-3333-4333-8333-333333333333"]);
  assert.deepEqual(resolved[2].mediaIds, []);

  // Multi-image prompt verification: ref1 already bound, uploading ref2 must reject old output and accept ref2
  const ref1 = {
    src: "https://flow.google.com/asb/ref-1",
    normalizedKey: "https://flow.google.com/asb/ref-1",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const oldOutput = {
    src: "https://flow.google.com/asb/old-gen",
    normalizedKey: "https://flow.google.com/asb/old-gen",
    mediaIds: ["99999999-9999-4999-8999-999999999999"],
  };
  const ref2 = {
    src: "https://flow.google.com/asb/ref-2",
    normalizedKey: "https://flow.google.com/asb/ref-2",
    mediaIds: ["22222222-2222-4222-8222-222222222222"],
  };
  const beforePromptKeys = new Set([ref1.normalizedKey]);
  const ref2Identity = { requireUploadMatch: true, uploadedMediaIds: new Set(ref2.mediaIds) };
  assert.equal(
    verifyBoundPromptImages(beforePromptKeys, [ref1, oldOutput], ref2Identity).reason,
    "upload_identity_mismatch"
  );
  assert.equal(
    verifyBoundPromptImages(beforePromptKeys, [ref1, ref2], ref2Identity).reason,
    "matched_upload_rpc"
  );
});

test("pollUploadedAssetCandidate refreshes stale drawer (incl. empty project) at staleRefreshAfterMs while preserving 5000ms wait for 2K placeholders", async () => {
  assert.equal(DRAWER_STALE_REFRESH_AFTER_MS, 1200);
  const oldOutput = {
    index: 0,
    isActive: true,
    src: "https://flow.google.com/asb/old-output",
    normalizedKey: "https://flow.google.com/asb/old-output",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const newUpload = {
    index: 0,
    isActive: false,
    src: "https://flow.google.com/asb/new-upload",
    normalizedKey: "https://flow.google.com/asb/new-upload",
    mediaIds: ["22222222-2222-4222-8222-222222222222"],
  };

  // 1. Existing project with stale highlighted old output: refreshes at 1200ms without dedup fallback
  {
    let virtualNow = 1000000;
    let refreshed = false;
    const refreshCalls = [];
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 10000,
      pollIntervalMs: 300,
      dedupFallbackAfterMs: 600,
      refreshAfterMs: 5000,
      staleRefreshAfterMs: 1200,
      maxRefreshes: 2,
      beforeAssetKeys: new Set([oldOutput.normalizedKey]),
      beforeActiveKeys: new Set([oldOutput.normalizedKey]),
      beforeFirstKey: oldOutput.normalizedKey,
      beforeDrawerCount: 1,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      requireUploadMatch: true,
      uploadedMediaIds: new Set(["22222222-2222-4222-8222-222222222222"]),
      refreshDrawerFn: async (ctx) => {
        refreshCalls.push({ at: virtualNow, ...ctx });
        virtualNow += 300;
        refreshed = true;
      },
      snapshotDrawer: async () => (refreshed ? [newUpload, { ...oldOutput, index: 1 }] : [oldOutput]),
    });

    assert.equal(refreshCalls.length, 1, "Must refresh stale drawer once staleRefreshAfterMs elapses");
    assert.equal(refreshCalls[0].at - 1000000, 1200);
    assert.deepEqual(refreshCalls[0].unloadedIndices, []);
    assert.equal(res.picked?.index, 0);
    assert.equal(res.picked?.matchReason, "upload_rpc");
    assert.equal(res.picked?.normalizedKey, newUpload.normalizedKey);
  }

  // 2. Brand-new empty project (beforeDrawerCount=0, drawer stays empty): refreshes at 1200ms and matches upload
  {
    let virtualNow = 2000000;
    let refreshed = false;
    const refreshCalls = [];
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 10000,
      pollIntervalMs: 300,
      refreshAfterMs: 5000,
      staleRefreshAfterMs: 1200,
      maxRefreshes: 2,
      beforeAssetKeys: new Set(),
      beforeDrawerCount: 0,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      requireUploadMatch: true,
      uploadedMediaIds: new Set(["22222222-2222-4222-8222-222222222222"]),
      refreshDrawerFn: async (ctx) => {
        refreshCalls.push({ at: virtualNow, ...ctx });
        virtualNow += 300;
        refreshed = true;
      },
      snapshotDrawer: async () => (refreshed ? [newUpload] : []),
    });

    assert.equal(refreshCalls.length, 1, "Empty project stale drawer must trigger refresh at 1200ms");
    assert.equal(refreshCalls[0].at - 2000000, 1200);
    assert.equal(res.picked?.matchReason, "upload_rpc");
    assert.equal(res.picked?.normalizedKey, newUpload.normalizedKey);
  }

  // 3. requireUploadMatch: true + 2K loading placeholder (hasPendingPlaceholder=true) must wait full 5000ms
  {
    let virtualNow = 3000000;
    let hydrated = false;
    const refreshCalls = [];
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 15000,
      pollIntervalMs: 500,
      refreshAfterMs: 5000,
      staleRefreshAfterMs: 1200,
      maxRefreshes: 2,
      beforeAssetKeys: new Set([oldOutput.normalizedKey]),
      beforeDrawerCount: 1,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      requireUploadMatch: true,
      uploadedMediaIds: new Set(["22222222-2222-4222-8222-222222222222"]),
      refreshDrawerFn: async (ctx) => {
        refreshCalls.push({ at: virtualNow, ...ctx });
        virtualNow += 300;
        hydrated = true;
      },
      snapshotDrawer: async () =>
        hydrated
          ? [newUpload, { ...oldOutput, index: 1 }]
          : [
              { index: 0, isActive: false, src: "", normalizedKey: "", mediaIds: [], domSummary: "img" },
              { ...oldOutput, index: 1 },
            ],
    });

    assert.equal(refreshCalls.length, 1);
    assert.equal(
      refreshCalls[0].at - 3000000,
      5000,
      "Pending 2K placeholder must wait refreshAfterMs (5000ms), not staleRefreshAfterMs (1200ms)"
    );
    assert.deepEqual(refreshCalls[0].unloadedIndices, [0]);
    assert.equal(res.picked?.matchReason, "upload_rpc");
  }
});

test("requireUploadMatch accepts fresh opaque-URL upload in empty project when maseQ returns only UUIDs (rpcUrls=0)", () => {
  const opaqueRef = {
    index: 0,
    isActive: false,
    src: "https://lh3.googleusercontent.com/fx/opaque-dafeiyu-ref=s512",
    normalizedKey: "https://lh3.googleusercontent.com/fx/opaque-dafeiyu-ref=s512",
    mediaIds: [],
  };
  const identity = {
    requireUploadMatch: true,
    uploadedMediaIds: new Set([
      "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
      "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb",
    ]),
    uploadedUrlKeys: new Set(),
  };

  const picked = pickUploadedAssetCandidate([opaqueRef], {
    ...identity,
    beforeAssetKeys: new Set(),
    beforeActiveKeys: new Set(),
    beforeDrawerCount: 0,
    hasPreUploadSnapshot: true,
    uploadSucceeded: true,
    allowDedupFallback: false,
  });
  assert.equal(picked?.index, 0);
  assert.equal(picked?.matchReason, "new_drawer_item");

  const verified = verifyBoundPromptImages([], [opaqueRef], {
    ...identity,
    beforeAssetKeys: new Set(),
    hasPreUploadSnapshot: true,
    expectedAssetKey: picked.normalizedKey,
    expectedIsDedup: false,
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.reason, "matched_picked_asset");
  assert.equal(verified.boundImg?.normalizedKey, opaqueRef.normalizedKey);
});

test("requireUploadMatch with opaque-URL fresh ref still rejects historical gallery oldOutput while accepting new ref", () => {
  const oldOutput = {
    index: 0,
    isActive: true,
    src: "https://flow.google.com/asb/old-gen-output",
    normalizedKey: "https://flow.google.com/asb/old-gen-output",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const freshOpaqueRef = {
    index: 0,
    isActive: false,
    src: "https://lh3.googleusercontent.com/fx/fresh-opaque-ref=s512",
    normalizedKey: "https://lh3.googleusercontent.com/fx/fresh-opaque-ref=s512",
    mediaIds: [],
  };
  const identity = {
    requireUploadMatch: true,
    uploadedMediaIds: new Set(["22222222-2222-4222-8222-222222222222"]),
    uploadedUrlKeys: new Set(),
  };
  const drawerOptions = {
    ...identity,
    beforeAssetKeys: new Set([oldOutput.normalizedKey]),
    beforeActiveKeys: new Set([oldOutput.normalizedKey]),
    beforeFirstKey: oldOutput.normalizedKey,
    beforeDrawerCount: 1,
    hasPreUploadSnapshot: true,
    uploadSucceeded: true,
    allowDedupFallback: true,
  };

  // Before the new ref arrives, oldOutput alone must be rejected
  assert.equal(pickUploadedAssetCandidate([oldOutput], drawerOptions), null);

  // Once the fresh opaque ref appears, it is picked as new_drawer_item
  const picked = pickUploadedAssetCandidate([freshOpaqueRef, { ...oldOutput, index: 1 }], drawerOptions);
  assert.equal(picked?.index, 0);
  assert.equal(picked?.matchReason, "new_drawer_item");
  assert.equal(picked?.normalizedKey, freshOpaqueRef.normalizedKey);

  // Prompt verification rejects oldOutput and accepts freshOpaqueRef
  assert.deepEqual(
    verifyBoundPromptImages([], [oldOutput], {
      ...identity,
      beforeAssetKeys: new Set([oldOutput.normalizedKey]),
      hasPreUploadSnapshot: true,
      expectedAssetKey: oldOutput.normalizedKey,
    }),
    { ok: false, reason: "upload_identity_mismatch", boundImg: oldOutput }
  );

  const verified = verifyBoundPromptImages([], [freshOpaqueRef], {
    ...identity,
    beforeAssetKeys: new Set([oldOutput.normalizedKey]),
    hasPreUploadSnapshot: true,
    expectedAssetKey: picked.normalizedKey,
    expectedIsDedup: false,
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.reason, "matched_picked_asset");
});

test("requireUploadMatch supports opaque-URL dedup re-upload (promoted/newly activated) while rejecting contradictory or pre-active stale outputs", () => {
  const oldOutput = {
    index: 0,
    isActive: true,
    src: "https://flow.google.com/asb/old-gen",
    normalizedKey: "https://flow.google.com/asb/old-gen",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const existingOpaqueRef = {
    index: 1,
    isActive: false,
    src: "https://lh3.googleusercontent.com/fx/existing-dafeiyu-ref=s512",
    normalizedKey: "https://lh3.googleusercontent.com/fx/existing-dafeiyu-ref=s512",
    mediaIds: [],
  };
  const preActiveOpaqueItem = {
    index: 2,
    isActive: true,
    src: "https://lh3.googleusercontent.com/fx/pre-active-opaque=s512",
    normalizedKey: "https://lh3.googleusercontent.com/fx/pre-active-opaque=s512",
    mediaIds: [],
  };
  const identity = {
    requireUploadMatch: true,
    uploadedMediaIds: new Set(["33333333-3333-4333-8333-333333333333"]),
    uploadedUrlKeys: new Set(),
  };
  const beforeAssetKeys = new Set([
    oldOutput.normalizedKey,
    existingOpaqueRef.normalizedKey,
    preActiveOpaqueItem.normalizedKey,
  ]);
  const beforeActiveKeys = new Set([oldOutput.normalizedKey, preActiveOpaqueItem.normalizedKey]);
  const baseDrawerOptions = {
    ...identity,
    beforeAssetKeys,
    beforeActiveKeys,
    beforeFirstKey: oldOutput.normalizedKey,
    beforeDrawerCount: 3,
    hasPreUploadSnapshot: true,
    uploadSucceeded: true,
    allowDedupFallback: true,
  };

  // 1. Dedup promoted to top (index 0) with opaque URL (mediaIds: []) succeeds
  const promotedPicked = pickUploadedAssetCandidate(
    [
      { ...existingOpaqueRef, index: 0 },
      { ...oldOutput, index: 1 },
      preActiveOpaqueItem,
    ],
    baseDrawerOptions
  );
  assert.equal(promotedPicked?.index, 0);
  assert.equal(promotedPicked?.matchReason, "dedup_promoted_top");
  assert.equal(
    verifyBoundPromptImages([], [existingOpaqueRef], {
      ...identity,
      beforeAssetKeys,
      hasPreUploadSnapshot: true,
      expectedAssetKey: promotedPicked.normalizedKey,
      expectedIsDedup: true,
    }).reason,
    "matched_picked_asset"
  );

  // 2. Newly activated dedup (was NOT in beforeActiveKeys) with opaque URL succeeds
  const activatedPicked = pickUploadedAssetCandidate(
    [
      oldOutput,
      { ...existingOpaqueRef, index: 1, isActive: true },
      preActiveOpaqueItem,
    ],
    baseDrawerOptions
  );
  assert.equal(activatedPicked?.index, 1);
  assert.equal(activatedPicked?.matchReason, "newly_activated_dedup");
  assert.equal(
    verifyBoundPromptImages([], [existingOpaqueRef], {
      ...identity,
      beforeAssetKeys,
      hasPreUploadSnapshot: true,
      expectedAssetKey: activatedPicked.normalizedKey,
      expectedIsDedup: true,
    }).reason,
    "matched_picked_asset"
  );

  // 3. Stale output with contradictory mediaIds promoted to top or newly activated MUST be rejected
  const staleGalleryItem = {
    index: 0,
    isActive: true,
    src: "https://flow.google.com/asb/other-old-gen",
    normalizedKey: "https://flow.google.com/asb/other-old-gen",
    mediaIds: ["99999999-9999-4999-8999-999999999999"],
  };
  assert.equal(
    pickUploadedAssetCandidate(
      [staleGalleryItem, { ...oldOutput, index: 1 }],
      {
        ...baseDrawerOptions,
        beforeAssetKeys: new Set([oldOutput.normalizedKey, staleGalleryItem.normalizedKey]),
        beforeActiveKeys: new Set([oldOutput.normalizedKey]),
        beforeDrawerCount: 2,
      }
    ),
    null
  );

  // 4. Pre-active opaque item promoted to top MUST still be rejected under requireUploadMatch
  assert.equal(
    pickUploadedAssetCandidate(
      [
        { ...preActiveOpaqueItem, index: 0 },
        { ...oldOutput, index: 1 },
        { ...existingOpaqueRef, index: 2 },
      ],
      baseDrawerOptions
    ),
    null
  );

  // 5. Unchanged drawer (no newly activated, no promotion) MUST NOT trigger Priority 6 fallback
  assert.equal(
    pickUploadedAssetCandidate([oldOutput, existingOpaqueRef, preActiveOpaqueItem], baseDrawerOptions),
    null
  );
});

test("requireUploadMatch still rejects fresh non-matching URL when uploadedUrlKeys is non-empty", () => {
  const nonMatchingFresh = {
    index: 0,
    isActive: false,
    src: "https://lh3.googleusercontent.com/fx/wrong-fresh-image=s512",
    normalizedKey: "https://lh3.googleusercontent.com/fx/wrong-fresh-image=s512",
    mediaIds: [],
  };
  const identity = {
    requireUploadMatch: true,
    uploadedMediaIds: new Set(["44444444-4444-4444-8444-444444444444"]),
    uploadedUrlKeys: new Set(["https://flow.google.com/asb/confirmed-upload-url"]),
  };

  assert.equal(
    pickUploadedAssetCandidate([nonMatchingFresh], {
      ...identity,
      beforeAssetKeys: new Set(),
      beforeDrawerCount: 0,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      allowDedupFallback: true,
    }),
    null
  );

  const verified = verifyBoundPromptImages([], [nonMatchingFresh], {
    ...identity,
    beforeAssetKeys: new Set(),
    hasPreUploadSnapshot: true,
    expectedAssetKey: nonMatchingFresh.normalizedKey,
    expectedIsDedup: false,
  });
  assert.equal(verified.ok, false);
  assert.equal(verified.reason, "upload_identity_mismatch");
});

test("pollUploadedAssetCandidate supports late RPC arrival via getUploadState", async () => {
  const hist = {
    index: 0,
    isActive: true,
    src: "https://flow.google.com/asb/hist-old",
    normalizedKey: "https://flow.google.com/asb/hist-old",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const newMediaId = "55555555-5555-4555-8555-555555555555";
  const newUpload = {
    index: 0,
    isActive: false,
    src: "https://flow.google.com/asb/late-rpc-upload",
    normalizedKey: "https://flow.google.com/asb/late-rpc-upload",
    mediaIds: [newMediaId],
  };

  let virtualNow = 1000000;
  let refreshed = false;
  const refreshTimes = [];
  const res = await pollUploadedAssetCandidate({
    nowFn: () => virtualNow,
    waitFn: async (ms) => {
      virtualNow += ms;
    },
    timeoutMs: 25000,
    pollIntervalMs: 1000,
    refreshAfterMs: 5000,
    staleRefreshAfterMs: 1200,
    maxRefreshes: 5,
    beforeAssetKeys: new Set([hist.normalizedKey]),
    beforeActiveKeys: new Set([hist.normalizedKey]),
    beforeFirstKey: hist.normalizedKey,
    beforeDrawerCount: 1,
    hasPreUploadSnapshot: true,
    getUploadState: () =>
      virtualNow - 1000000 >= 8000
        ? {
            uploadSucceeded: true,
            uploadFailed: false,
            requireUploadMatch: true,
            uploadedMediaIds: new Set([newMediaId]),
            uploadedUrlKeys: new Set(),
          }
        : {
            uploadSucceeded: false,
            uploadFailed: false,
            requireUploadMatch: false,
            uploadedMediaIds: new Set(),
            uploadedUrlKeys: new Set(),
          },
    refreshDrawerFn: async () => {
      refreshTimes.push(virtualNow - 1000000);
      virtualNow += 200;
      refreshed = true;
    },
    snapshotDrawer: async () => (refreshed ? [newUpload, { ...hist, index: 1 }] : [hist]),
  });

  assert.equal(res.uploadFailed, false);
  assert.deepEqual(refreshTimes, [8000], "Refresh must unlock right away once late RPC succeeds past refresh wait");
  assert.equal(res.picked?.matchReason, "upload_rpc");
  assert.equal(res.picked?.normalizedKey, newUpload.normalizedKey);
});

test("pollUploadedAssetCandidate extends deadline dynamically only while pending placeholder is present", async () => {
  const hist = {
    index: 1,
    isActive: true,
    src: "https://lh3.googleusercontent.com/hist-static",
    normalizedKey: "https://lh3.googleusercontent.com/hist-static",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  const newMediaId = "66666666-6666-4666-8666-666666666666";
  const hydrated = {
    index: 0,
    isActive: false,
    src: `https://lh3.googleusercontent.com/slow-2k-${newMediaId}`,
    normalizedKey: `https://lh3.googleusercontent.com/slow-2k-${newMediaId}`,
    mediaIds: [newMediaId],
    domSummary: "",
  };

  // 1. Pending placeholder (img+mat-spinner) stays until t=18000 (> base timeoutMs 10000, < max 25000)
  {
    let virtualNow = 2000000;
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 10000,
      pendingSpinnerExtraMs: 15000,
      pollIntervalMs: 1000,
      beforeAssetKeys: new Set([hist.normalizedKey]),
      beforeDrawerCount: 1,
      beforeUnloadedCount: 0,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      requireUploadMatch: true,
      uploadedMediaIds: new Set([newMediaId]),
      snapshotDrawer: async () =>
        virtualNow - 2000000 >= 18000
          ? [hydrated, hist]
          : [
              { index: 0, isActive: false, src: "", normalizedKey: "", mediaIds: [], domSummary: "img+mat-spinner" },
              hist,
            ],
    });
    assert.equal(res.picked?.matchReason, "upload_rpc");
    assert.equal(virtualNow - 2000000, 18000);
  }

  // 2. NO pending placeholder (stale drawer): stops strictly at baseDeadline (10000ms)
  {
    let virtualNow = 3000000;
    const res = await pollUploadedAssetCandidate({
      nowFn: () => virtualNow,
      waitFn: async (ms) => {
        virtualNow += ms;
      },
      timeoutMs: 10000,
      pendingSpinnerExtraMs: 15000,
      pollIntervalMs: 1000,
      beforeAssetKeys: new Set([hist.normalizedKey]),
      beforeDrawerCount: 1,
      beforeUnloadedCount: 0,
      hasPreUploadSnapshot: true,
      uploadSucceeded: true,
      requireUploadMatch: true,
      uploadedMediaIds: new Set([newMediaId]),
      snapshotDrawer: async () => [{ ...hist, index: 0 }],
    });
    assert.equal(res.picked, null);
    assert.equal(virtualNow - 3000000, 10000, "Must stop strictly at baseDeadline when no placeholder is pending");
  }
});

test("pollUploadedAssetCandidate fails fast when getUploadState reports uploadFailed", async () => {
  const hist = {
    index: 0,
    isActive: true,
    src: "https://lh3.googleusercontent.com/hist-fail",
    normalizedKey: "https://lh3.googleusercontent.com/hist-fail",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  let virtualNow = 4000000;
  let refreshCalls = 0;
  const res = await pollUploadedAssetCandidate({
    nowFn: () => virtualNow,
    waitFn: async (ms) => {
      virtualNow += ms;
    },
    timeoutMs: 60000,
    pendingSpinnerExtraMs: 60000,
    pollIntervalMs: 1000,
    refreshAfterMs: 5000,
    staleRefreshAfterMs: 1200,
    maxRefreshes: 5,
    beforeAssetKeys: new Set([hist.normalizedKey]),
    beforeDrawerCount: 1,
    hasPreUploadSnapshot: true,
    getUploadState: () => ({
      uploadSucceeded: false,
      uploadFailed: virtualNow - 4000000 >= 3000,
      requireUploadMatch: false,
      uploadedMediaIds: new Set(),
      uploadedUrlKeys: new Set(),
    }),
    refreshDrawerFn: async () => {
      refreshCalls += 1;
    },
    snapshotDrawer: async () => [
      { index: 0, isActive: false, src: "", normalizedKey: "", mediaIds: [], domSummary: "img+mat-spinner" },
      { ...hist, index: 1 },
    ],
  });

  assert.equal(res.uploadFailed, true);
  assert.equal(res.picked, null);
  assert.equal(refreshCalls, 0);
  assert.equal(virtualNow - 4000000, 3000, "Must exit immediately once uploadFailed flips true");
});

test("pollUploadedAssetCandidate spaces multi-round refreshes progressively (5s, 10s, 15s, 15s, 15s) up to maxRefreshes=5", async () => {
  const hist = {
    index: 1,
    isActive: true,
    src: "https://lh3.googleusercontent.com/hist-prog",
    normalizedKey: "https://lh3.googleusercontent.com/hist-prog",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  let virtualNow = 5000000;
  const refreshTimes = [];
  const res = await pollUploadedAssetCandidate({
    nowFn: () => virtualNow,
    waitFn: async (ms) => {
      virtualNow += ms;
    },
    timeoutMs: 90000,
    pollIntervalMs: 1000,
    refreshAfterMs: 5000,
    maxRefreshes: 5,
    beforeAssetKeys: new Set([hist.normalizedKey]),
    beforeDrawerCount: 1,
    beforeUnloadedCount: 0,
    hasPreUploadSnapshot: true,
    uploadSucceeded: true,
    refreshDrawerFn: async () => {
      refreshTimes.push(virtualNow - 5000000);
    },
    snapshotDrawer: async () => [
      { index: 0, isActive: false, src: "", normalizedKey: "", mediaIds: [], domSummary: "img+mat-spinner" },
      hist,
    ],
  });

  assert.equal(res.picked, null);
  assert.equal(res.refreshCount, 5);
  assert.deepEqual(refreshTimes, [5000, 15000, 30000, 45000, 60000]);
});

test("pollUploadedAssetCandidate prioritizes uploadFailed over concurrent hasBoundChipFn=true", async () => {
  let virtualNow = 6000000;
  let failed = false;
  const res = await pollUploadedAssetCandidate({
    nowFn: () => virtualNow,
    waitFn: async (ms) => {
      virtualNow += ms;
    },
    timeoutMs: 10000,
    pollIntervalMs: 1000,
    hasBoundChipFn: async () => {
      // Simulate upload failure flipping true on the exact same tick a chip appears
      failed = true;
      return true;
    },
    getUploadState: () => ({
      uploadSucceeded: false,
      uploadFailed: failed,
      requireUploadMatch: false,
      uploadedMediaIds: new Set(),
      uploadedUrlKeys: new Set(),
    }),
    snapshotDrawer: async () => {
      throw new Error("snapshotDrawer must not be called after uploadFailed");
    },
  });

  assert.equal(res.uploadFailed, true);
  assert.equal(res.boundEarly, false);
  assert.equal(res.picked, null);
});

test("pollUploadedAssetCandidate re-snapshots drawer when requireUploadMatch flips true mid-snapshot", async () => {
  const newMediaId = "77777777-7777-4777-8777-777777777777";
  let liveRequireMatch = false;
  const seenFlags = [];
  const res = await pollUploadedAssetCandidate({
    nowFn: () => 6100000,
    waitFn: async () => {},
    timeoutMs: 5000,
    beforeAssetKeys: new Set(["https://flow.google.com/asb/old"]),
    beforeDrawerCount: 1,
    hasPreUploadSnapshot: true,
    getUploadState: () => ({
      uploadSucceeded: liveRequireMatch,
      uploadFailed: false,
      requireUploadMatch: liveRequireMatch,
      uploadedMediaIds: liveRequireMatch ? new Set([newMediaId]) : new Set(),
      uploadedUrlKeys: new Set(),
    }),
    snapshotDrawer: async (opts = {}) => {
      seenFlags.push(opts.requireUploadMatch);
      if (!liveRequireMatch) {
        liveRequireMatch = true;
        return [
          {
            index: 0,
            isActive: false,
            src: "https://flow.google.com/asb/unidentified-on-first-pass",
            normalizedKey: "https://flow.google.com/asb/unidentified-on-first-pass",
            mediaIds: [],
          },
        ];
      }
      return [
        {
          index: 0,
          isActive: false,
          src: "https://flow.google.com/asb/identified-on-resnapshot",
          normalizedKey: "https://flow.google.com/asb/identified-on-resnapshot",
          mediaIds: [newMediaId],
        },
      ];
    },
  });

  assert.deepEqual(seenFlags, [false, true]);
  assert.equal(res.picked?.matchReason, "upload_rpc");
  assert.equal(res.picked?.normalizedKey, "https://flow.google.com/asb/identified-on-resnapshot");
});

test("pollUploadedAssetCandidate exits immediately if pending placeholder disappears past baseDeadline", async () => {
  const hist = {
    index: 0,
    isActive: true,
    src: "https://lh3.googleusercontent.com/hist-vanish",
    normalizedKey: "https://lh3.googleusercontent.com/hist-vanish",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  let virtualNow = 7000000;
  const res = await pollUploadedAssetCandidate({
    nowFn: () => virtualNow,
    waitFn: async (ms) => {
      virtualNow += ms;
    },
    timeoutMs: 10000,
    pendingSpinnerExtraMs: 15000,
    pollIntervalMs: 1000,
    beforeAssetKeys: new Set([hist.normalizedKey]),
    beforeDrawerCount: 1,
    beforeUnloadedCount: 0,
    hasPreUploadSnapshot: true,
    uploadSucceeded: true,
    requireUploadMatch: true,
    uploadedMediaIds: new Set(["88888888-8888-4888-8888-888888888888"]),
    snapshotDrawer: async () =>
      virtualNow - 7000000 < 14000
        ? [
            { index: 0, isActive: false, src: "", normalizedKey: "", mediaIds: [], domSummary: "img+mat-spinner" },
            { ...hist, index: 1 },
          ]
        : [hist],
  });

  assert.equal(res.picked, null);
  assert.equal(
    virtualNow - 7000000,
    14000,
    "Must exit immediately when placeholder disappears past baseDeadline instead of waiting until maxDeadline"
  );
});

test("pollUploadedAssetCandidate spaces stale 1200ms refreshes progressively (1200, 3600, 7200, 10800, 14400)", async () => {
  const hist = {
    index: 0,
    isActive: true,
    src: "https://flow.google.com/asb/hist-stale-prog",
    normalizedKey: "https://flow.google.com/asb/hist-stale-prog",
    mediaIds: ["11111111-1111-4111-8111-111111111111"],
  };
  let virtualNow = 8000000;
  const refreshTimes = [];
  const res = await pollUploadedAssetCandidate({
    nowFn: () => virtualNow,
    waitFn: async (ms) => {
      virtualNow += ms;
    },
    timeoutMs: 25000,
    pollIntervalMs: 300,
    staleRefreshAfterMs: 1200,
    refreshAfterMs: 5000,
    maxRefreshes: 5,
    beforeAssetKeys: new Set([hist.normalizedKey]),
    beforeDrawerCount: 1,
    hasPreUploadSnapshot: true,
    uploadSucceeded: true,
    requireUploadMatch: true,
    uploadedMediaIds: new Set(["99999999-9999-4999-8999-999999999999"]),
    refreshDrawerFn: async () => {
      refreshTimes.push(virtualNow - 8000000);
    },
    snapshotDrawer: async () => [hist],
  });

  assert.equal(res.picked, null);
  assert.equal(res.refreshCount, 5);
  assert.deepEqual(refreshTimes, [1200, 3600, 7200, 10800, 14400]);
});

test("isFlowUploadRpcUrl anchors upload endpoints to Flow/Google hosts and excludes telemetry/non-POST", () => {
  const pageUrl = "https://flow.google.com/project/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  // Reject unrelated third-party upload, Google telemetry/log upload, and non-POST
  assert.equal(isFlowUploadRpcUrl("https://analytics.example.com/v1/upload", pageUrl, "", "POST"), false);
  assert.equal(isFlowUploadRpcUrl("https://google.com/log/upload", pageUrl, "", "POST"), false);
  assert.equal(isFlowUploadRpcUrl("https://flow.google.com/telemetry/upload", pageUrl, "", "POST"), false);
  assert.equal(isFlowUploadRpcUrl("https://flow.google.com/v1/upload", pageUrl, "", "GET"), false);
  assert.equal(
    isFlowUploadRpcUrl("https://flow.google.com/_/FlowUi/data/batchexecute?rpcids=UpteDb", pageUrl, "f.req=UpteDb", "POST"),
    false
  );

  // Accept Flow batchexecute maseQ, uploadUserImage, Google/Labs hosts, and same-origin /upload
  assert.equal(
    isFlowUploadRpcUrl("https://flow.google.com/_/FlowUi/data/batchexecute?rpcids=maseQ", pageUrl, "", "POST"),
    true
  );
  assert.equal(
    isFlowUploadRpcUrl("https://flow.google.com/_/FlowUi/data/batchexecute", pageUrl, "f.req=maseQ", "POST"),
    true
  );
  assert.equal(
    isFlowUploadRpcUrl("https://labs.google/fx/api/uploadUserImage", pageUrl, "", "POST"),
    true
  );
  assert.equal(
    isFlowUploadRpcUrl("https://flow.google.com/fx/api/upload?alt=media", pageUrl, "", "POST"),
    true
  );
  assert.equal(
    isFlowUploadRpcUrl("https://custom-flow.internal/api/upload", "https://custom-flow.internal/project/1", "", "POST"),
    true
  );
  assert.equal(
    isFlowUploadRpcUrl("https://other.internal/api/upload", "https://custom-flow.internal/project/1", "", "POST"),
    false
  );
});

test("normalizeExecutablePathInput strips whitespace, control chars, and matching outer quotes", () => {
  assert.equal(normalizeExecutablePathInput("  "), "");
  assert.equal(
    normalizeExecutablePathInput('  "C:\\Program Files\\Google\\Chrome\\chrome.exe"  '),
    "C:\\Program Files\\Google\\Chrome\\chrome.exe"
  );
  assert.equal(
    normalizeExecutablePathInput("'/Applications/Google Chrome.app'"),
    "/Applications/Google Chrome.app"
  );
  assert.equal(
    normalizeExecutablePathInput('"\'D:\\Browser\\chrome.exe\'"'),
    "D:\\Browser\\chrome.exe"
  );
  assert.equal(
    normalizeExecutablePathInput("  C:\\bad\u0000\u0007path\r\n\\chrome.exe  "),
    "C:\\badpath\\chrome.exe"
  );
  // Mismatched quotes should be preserved
  assert.equal(
    normalizeExecutablePathInput('"C:\\Chrome\\chrome.exe'),
    '"C:\\Chrome\\chrome.exe'
  );
  assert.equal(
    normalizeExecutablePathInput("'C:\\Chrome\\chrome.exe\""),
    "'C:\\Chrome\\chrome.exe\""
  );
});

test("resolveExecutableFilePath resolves direct files, Windows dirs, and macOS .app bundles", () => {
  const mkStatSync = (files, dirs) => (p) => {
    if (files.has(p)) return { isFile: () => true, isDirectory: () => false };
    const dirKey = String(p).replace(/[\\/]+$/, "");
    if (dirs.has(p) || dirs.has(dirKey)) return { isFile: () => false, isDirectory: () => true };
    const err = new Error(`ENOENT: ${p}`);
    err.code = "ENOENT";
    throw err;
  };

  const winStat = mkStatSync(
    new Set([
      "D:\\Apps\\Chrome\\chrome.exe",
      "D:\\Apps\\EdgeDir\\msedge.exe",
    ]),
    new Set(["D:\\Apps\\Chrome", "D:\\Apps\\EdgeDir", "D:\\Apps\\EmptyDir"])
  );
  assert.equal(
    resolveExecutableFilePath('"D:\\Apps\\Chrome\\chrome.exe"', {
      platform: "win32",
      statSync: winStat,
    }),
    "D:\\Apps\\Chrome\\chrome.exe"
  );
  assert.equal(
    resolveExecutableFilePath("D:\\Apps\\Chrome", { platform: "win32", statSync: winStat }),
    "D:\\Apps\\Chrome\\chrome.exe"
  );
  assert.equal(
    resolveExecutableFilePath("D:\\Apps\\EdgeDir", { platform: "win32", statSync: winStat }),
    "D:\\Apps\\EdgeDir\\msedge.exe"
  );
  assert.equal(
    resolveExecutableFilePath("D:\\Apps\\EmptyDir", { platform: "win32", statSync: winStat }),
    ""
  );
  assert.equal(
    resolveExecutableFilePath("D:\\Apps\\Missing\\chrome.exe", {
      platform: "win32",
      statSync: winStat,
    }),
    ""
  );

  const macStat = mkStatSync(
    new Set([
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/CustomBrowser.app/Contents/MacOS/Chromium",
    ]),
    new Set(["/Applications/Google Chrome.app", "/Applications/CustomBrowser.app"])
  );
  assert.equal(
    resolveExecutableFilePath("/Applications/Google Chrome.app", {
      platform: "darwin",
      statSync: macStat,
    }),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  );
  assert.equal(
    resolveExecutableFilePath("/Applications/Google Chrome.app/", {
      platform: "darwin",
      statSync: macStat,
    }),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  );
  assert.equal(
    resolveExecutableFilePath("/Applications/CustomBrowser.app", {
      platform: "darwin",
      statSync: macStat,
    }),
    "/Applications/CustomBrowser.app/Contents/MacOS/Chromium"
  );
});

test("parseWindowsRegAppPathOutput parses English, localized, REG_EXPAND_SZ, quoted, and unset values", () => {
  assert.equal(
    parseWindowsRegAppPathOutput(
      [
        "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe",
        '    (Default)    REG_SZ    "D:\\PortableChrome\\chrome.exe"',
        "",
      ].join("\r\n")
    ),
    "D:\\PortableChrome\\chrome.exe"
  );
  assert.equal(
    parseWindowsRegAppPathOutput(
      "HKEY_CURRENT_USER\\SOFTWARE\\...\r\n    (默认)    REG_SZ    D:\\Apps\\Edge\\msedge.exe\r\n"
    ),
    "D:\\Apps\\Edge\\msedge.exe"
  );
  assert.equal(
    parseWindowsRegAppPathOutput(
      "    (Default)    REG_EXPAND_SZ    C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"
    ),
    "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"
  );
  assert.equal(
    parseWindowsRegAppPathOutput(
      '    (Default)    REG_EXPAND_SZ    "%localappdata%\\Google\\Chrome\\Application\\chrome.exe"',
      { LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" }
    ),
    "C:\\Users\\Alice\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe"
  );
  assert.equal(
    parseWindowsRegAppPathOutput(
      "    (Default)    REG_EXPAND_SZ    %UNKNOWN_VAR%\\chrome.exe",
      { LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" }
    ),
    "%UNKNOWN_VAR%\\chrome.exe"
  );
  assert.equal(
    parseWindowsRegAppPathOutput("    (Default)    REG_EXPAND_SZ    (value not set)"),
    ""
  );
  assert.equal(
    parseWindowsRegAppPathOutput("    (Default)    REG_SZ    (value not set)"),
    ""
  );
  assert.equal(
    parseWindowsRegAppPathOutput("    (默认)    REG_SZ    (数值未设置)"),
    ""
  );
  assert.equal(parseWindowsRegAppPathOutput(""), "");
});

test("findChromeExecutable handles customPath, env vars, Registry, where.exe, Linux fallbacks, PLAYWRIGHT_BROWSERS_PATH, and missing error", () => {
  const mkStatSync = (files, dirs = new Set()) => (p) => {
    if (files.has(p)) return { isFile: () => true, isDirectory: () => false };
    if (dirs.has(p)) return { isFile: () => false, isDirectory: () => true };
    const err = new Error(`ENOENT: ${p}`);
    err.code = "ENOENT";
    throw err;
  };
  const noopExec = () => {
    throw new Error("not found");
  };
  const noopReaddir = () => {
    throw new Error("ENOENT");
  };

  // 1. Valid customPath (quoted directory) takes precedence over env vars
  assert.equal(
    findChromeExecutable({
      customPath: '"D:\\CustomDir"',
      env: { GOOGLE_FLOW_CHROME_PATH: "C:\\Env\\chrome.exe" },
      platform: "win32",
      statSync: mkStatSync(
        new Set(["D:\\CustomDir\\chrome.exe", "C:\\Env\\chrome.exe"]),
        new Set(["D:\\CustomDir"])
      ),
      readdirSync: noopReaddir,
      execFileSyncFn: noopExec,
    }),
    "D:\\CustomDir\\chrome.exe"
  );

  // 2. Invalid customPath throws BROWSER_NOT_FOUND immediately without falling through
  assert.throws(
    () =>
      findChromeExecutable({
        customPath: "D:\\DoesNotExist\\chrome.exe",
        env: { GOOGLE_FLOW_CHROME_PATH: "C:\\Env\\chrome.exe" },
        platform: "win32",
        statSync: mkStatSync(new Set(["C:\\Env\\chrome.exe"])),
        readdirSync: noopReaddir,
        execFileSyncFn: noopExec,
      }),
    (err) =>
      err instanceof FlowBrowserError &&
      err.code === "BROWSER_NOT_FOUND" &&
      err.message.includes("D:\\DoesNotExist\\chrome.exe")
  );

  // 3. Env vars: GOOGLE_FLOW_CHROME_PATH and PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  assert.equal(
    findChromeExecutable({
      env: {
        GOOGLE_FLOW_CHROME_PATH: "",
        PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: '"/opt/pw/chrome"',
      },
      platform: "linux",
      statSync: mkStatSync(new Set(["/opt/pw/chrome"])),
      readdirSync: noopReaddir,
      execFileSyncFn: noopExec,
    }),
    "/opt/pw/chrome"
  );

  // 4. Windows Registry App Paths fallback
  assert.equal(
    findChromeExecutable({
      env: {},
      platform: "win32",
      statSync: mkStatSync(new Set(["D:\\PortableChrome\\chrome.exe"])),
      readdirSync: noopReaddir,
      execFileSyncFn: (cmd, args) => {
        if (cmd === "reg" && args[1]?.endsWith("App Paths\\chrome.exe")) {
          return 'HKEY_LOCAL_MACHINE\\...\r\n    (默认)    REG_SZ    "D:\\PortableChrome\\chrome.exe"\r\n';
        }
        throw new Error("missing");
      },
    }),
    "D:\\PortableChrome\\chrome.exe"
  );

  // 5. Windows where.exe fallback
  assert.equal(
    findChromeExecutable({
      env: {},
      platform: "win32",
      statSync: mkStatSync(new Set(["E:\\Tools\\brave.exe"])),
      readdirSync: noopReaddir,
      execFileSyncFn: (cmd, args) => {
        if (cmd === "where.exe" && args[0] === "brave") {
          return "E:\\Tools\\brave.exe\r\n";
        }
        throw new Error("missing");
      },
    }),
    "E:\\Tools\\brave.exe"
  );

  // 6. Linux absolute path fallback when `which` fails
  assert.equal(
    findChromeExecutable({
      env: {},
      platform: "linux",
      statSync: mkStatSync(new Set(["/usr/bin/brave-browser"])),
      readdirSync: noopReaddir,
      execFileSyncFn: noopExec,
    }),
    "/usr/bin/brave-browser"
  );

  // 7. PLAYWRIGHT_BROWSERS_PATH multi-segment quoted cache dirs + numeric revision sorting (1200 > 999)
  assert.equal(
    findChromeExecutable({
      env: { PLAYWRIGHT_BROWSERS_PATH: '"/custom/a":"/custom/b"' },
      platform: "linux",
      statSync: mkStatSync(
        new Set([
          "/custom/b/chromium-999/chrome-linux64/chrome",
          "/custom/b/chromium-1200/chrome-linux64/chrome",
        ])
      ),
      readdirSync: (dir) => {
        if (dir === "/custom/b") return ["chromium-999", "chromium-1200"];
        throw new Error("ENOENT");
      },
      execFileSyncFn: noopExec,
    }),
    "/custom/b/chromium-1200/chrome-linux64/chrome"
  );
  assert.equal(
    findChromeExecutable({
      env: { PLAYWRIGHT_BROWSERS_PATH: '"D:\\a";"D:\\b"' },
      platform: "win32",
      statSync: mkStatSync(
        new Set([
          "D:\\b\\chromium-999\\chrome-win64\\chrome.exe",
          "D:\\b\\chromium-1200\\chrome-win64\\chrome.exe",
        ])
      ),
      readdirSync: (dir) => {
        if (dir === "D:\\b") return ["chromium-999", "chromium-1200"];
        throw new Error("ENOENT");
      },
      execFileSyncFn: noopExec,
    }),
    "D:\\b\\chromium-1200\\chrome-win64\\chrome.exe"
  );
  // Windows Registry REG_EXPAND_SZ expansion passes env through
  assert.equal(
    findChromeExecutable({
      env: { LOCALAPPDATA: "C:\\Users\\Bob\\AppData\\Local" },
      platform: "win32",
      statSync: mkStatSync(
        new Set(["C:\\Users\\Bob\\AppData\\Local\\Portable\\chrome.exe"])
      ),
      readdirSync: noopReaddir,
      execFileSyncFn: (cmd, args) => {
        if (cmd === "reg" && args[1]?.endsWith("App Paths\\chrome.exe")) {
          return '    (Default)    REG_EXPAND_SZ    "%localappdata%\\Portable\\chrome.exe"\r\n';
        }
        throw new Error("missing");
      },
    }),
    "C:\\Users\\Bob\\AppData\\Local\\Portable\\chrome.exe"
  );

  // 8. Missing everywhere throws actionable BROWSER_NOT_FOUND
  assert.throws(
    () =>
      findChromeExecutable({
        env: {},
        platform: "win32",
        statSync: mkStatSync(new Set()),
        readdirSync: noopReaddir,
        execFileSyncFn: noopExec,
      }),
    (err) =>
      err instanceof FlowBrowserError &&
      err.code === "BROWSER_NOT_FOUND" &&
      err.message.includes("设置 → 通用 → 浏览器路径") &&
      err.message.includes("GOOGLE_FLOW_CHROME_PATH")
  );
});

test("prepareReferenceImageForUpload skips disabled, small, and GIF inputs, compresses oversized images, and cleans up temp files", (t) => {
  const dir = makeTempDir("flow-ref-cmp-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(REFERENCE_COMPRESS_MAX_BYTES, 1536 * 1024);
  assert.equal(REFERENCE_COMPRESS_MAX_DIM, 1600);

  const smallPng = path.join(dir, "small.png");
  fs.writeFileSync(smallPng, Buffer.alloc(1024, 1));
  const largePng = path.join(dir, "large.png");
  fs.writeFileSync(largePng, Buffer.alloc(2048, 2));
  const largeGif = path.join(dir, "anim.gif");
  fs.writeFileSync(largeGif, Buffer.alloc(2048, 3));

  let ffmpegCalls = 0;
  const unexpectedExec = () => {
    ffmpegCalls += 1;
    throw new Error("should not run ffmpeg");
  };

  // 1. Disabled skips
  assert.deepEqual(
    prepareReferenceImageForUpload(largePng, {
      enabled: false,
      maxBytes: 1500,
      tempDir: dir,
      ffmpegBin: "ffmpeg-stub",
      execFileSyncFn: unexpectedExec,
    }),
    { path: largePng, tempFile: null, compressed: false, originalBytes: 0, outputBytes: 0 }
  );

  // 2. Missing file / directory skips
  assert.deepEqual(
    prepareReferenceImageForUpload(path.join(dir, "missing.png"), {
      enabled: true,
      maxBytes: 1500,
      tempDir: dir,
      ffmpegBin: "ffmpeg-stub",
      execFileSyncFn: unexpectedExec,
    }),
    {
      path: path.join(dir, "missing.png"),
      tempFile: null,
      compressed: false,
      originalBytes: 0,
      outputBytes: 0,
    }
  );
  assert.deepEqual(
    prepareReferenceImageForUpload(dir, {
      enabled: true,
      maxBytes: 1500,
      tempDir: dir,
      ffmpegBin: "ffmpeg-stub",
      execFileSyncFn: unexpectedExec,
    }),
    { path: dir, tempFile: null, compressed: false, originalBytes: 0, outputBytes: 0 }
  );

  // 3. <= maxBytes skips
  assert.deepEqual(
    prepareReferenceImageForUpload(smallPng, {
      enabled: true,
      maxBytes: 1500,
      tempDir: dir,
      ffmpegBin: "ffmpeg-stub",
      execFileSyncFn: unexpectedExec,
    }),
    { path: smallPng, tempFile: null, compressed: false, originalBytes: 1024, outputBytes: 1024 }
  );

  // 4. Animated .gif skips even when > maxBytes
  assert.deepEqual(
    prepareReferenceImageForUpload(largeGif, {
      enabled: true,
      maxBytes: 1500,
      tempDir: dir,
      ffmpegBin: "ffmpeg-stub",
      execFileSyncFn: unexpectedExec,
    }),
    { path: largeGif, tempFile: null, compressed: false, originalBytes: 2048, outputBytes: 2048 }
  );
  assert.equal(ffmpegCalls, 0);

  // 5. > maxBytes compresses and returns smaller temp JPEG
  let capturedBin = "";
  let capturedArgs = [];
  const compressedRes = prepareReferenceImageForUpload(largePng, {
    enabled: true,
    maxBytes: 1500,
    maxDimension: 1200,
    tempDir: dir,
    ffmpegBin: "ffmpeg-stub",
    execFileSyncFn: (bin, args) => {
      capturedBin = bin;
      capturedArgs = args;
      const outPath = args[args.length - 1];
      fs.writeFileSync(outPath, Buffer.alloc(600, 9));
    },
  });
  assert.equal(capturedBin, "ffmpeg-stub");
  assert.equal(
    capturedArgs.includes(
      "format=rgba,scale='min(1200,iw)':'min(1200,ih)':force_original_aspect_ratio=decrease,split[bg][fg];[bg]drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:replace=1[w];[w][fg]overlay=format=auto"
    ),
    true
  );
  assert.equal(capturedArgs.includes("-q:v"), true);
  assert.equal(capturedArgs.includes("-frames:v"), true);
  assert.equal(compressedRes.compressed, true);
  assert.equal(compressedRes.originalBytes, 2048);
  assert.equal(compressedRes.outputBytes, 600);
  assert.equal(compressedRes.path, compressedRes.tempFile);
  assert.equal(path.extname(compressedRes.tempFile), ".jpg");
  assert.equal(fs.existsSync(compressedRes.tempFile), true);
  fs.rmSync(compressedRes.tempFile, { force: true });

  // 6. Non-smaller output removes temp file and falls back to original
  let nonSmallerOut = "";
  const nonSmallerRes = prepareReferenceImageForUpload(largePng, {
    enabled: true,
    maxBytes: 1500,
    tempDir: dir,
    ffmpegBin: "ffmpeg-stub",
    execFileSyncFn: (_bin, args) => {
      nonSmallerOut = args[args.length - 1];
      fs.writeFileSync(nonSmallerOut, Buffer.alloc(2048, 8));
    },
  });
  assert.deepEqual(nonSmallerRes, {
    path: largePng,
    tempFile: null,
    compressed: false,
    originalBytes: 2048,
    outputBytes: 2048,
  });
  assert.equal(fs.existsSync(nonSmallerOut), false);

  // 7. ffmpeg error removes partial temp file and falls back to original
  let failedOut = "";
  const failedRes = prepareReferenceImageForUpload(largePng, {
    enabled: true,
    maxBytes: 1500,
    tempDir: dir,
    ffmpegBin: "ffmpeg-stub",
    execFileSyncFn: (_bin, args) => {
      failedOut = args[args.length - 1];
      fs.writeFileSync(failedOut, Buffer.alloc(128, 7));
      throw new Error("ffmpeg failed");
    },
  });
  assert.deepEqual(failedRes, {
    path: largePng,
    tempFile: null,
    compressed: false,
    originalBytes: 2048,
    outputBytes: 2048,
  });
  assert.equal(fs.existsSync(failedOut), false);
});

test("prepareReferenceImageForUpload skips animated WebP and composites transparent PNG onto white with real ffmpeg", (t) => {
  const dir = makeTempDir("flow-ref-alpha-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  function makeWebpHeader(flags) {
    const buf = Buffer.alloc(2048, 0);
    buf.write("RIFF", 0, "ascii");
    buf.writeUInt32LE(buf.length - 8, 4);
    buf.write("WEBP", 8, "ascii");
    buf.write("VP8X", 12, "ascii");
    buf.writeUInt32LE(10, 16);
    buf[20] = flags;
    return buf;
  }

  const animWebp = path.join(dir, "anim.webp");
  fs.writeFileSync(animWebp, makeWebpHeader(0x02));
  const staticAlphaWebp = path.join(dir, "static-alpha.webp");
  fs.writeFileSync(staticAlphaWebp, makeWebpHeader(0x10));

  assert.equal(isAnimatedWebpFile(animWebp), true);
  assert.equal(isAnimatedWebpFile(staticAlphaWebp), false);

  let ffmpegCalls = 0;
  const animRes = prepareReferenceImageForUpload(animWebp, {
    enabled: true,
    maxBytes: 1024,
    tempDir: dir,
    ffmpegBin: "ffmpeg-stub",
    execFileSyncFn: () => {
      ffmpegCalls += 1;
      throw new Error("should not compress animated WebP");
    },
  });
  assert.equal(ffmpegCalls, 0);
  assert.equal(animRes.compressed, false);
  assert.equal(animRes.path, animWebp);

  // Real ffmpeg-static integration test: transparent RGBA(255,0,0,0) PNG -> solid white JPEG
  function crc32(buf) {
    let c = -1;
    for (let i = 0; i < buf.length; i += 1) {
      c ^= buf[i];
      for (let k = 0; k < 8; k += 1) {
        c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
      }
    }
    return (c ^ -1) >>> 0;
  }
  function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  }
  function makeUncompressedRgbaPng(w, h, rgba) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    const raw = Buffer.alloc(h * (1 + w * 4));
    for (let y = 0; y < h; y += 1) {
      const row = y * (1 + w * 4);
      raw[row] = 0;
      for (let x = 0; x < w; x += 1) {
        const p = row + 1 + x * 4;
        raw[p] = rgba[0];
        raw[p + 1] = rgba[1];
        raw[p + 2] = rgba[2];
        raw[p + 3] = rgba[3];
      }
    }
    // level: 0 keeps the PNG uncompressed (> maxBytes) so compression is guaranteed to shrink it
    const idat = zlib.deflateSync(raw, { level: 0 });
    return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
  }

  const ffmpegBin = resolveFfmpegBinary();
  const transPng = path.join(dir, "transparent-cutout.png");
  const bluePng = path.join(dir, "opaque-blue.png");
  fs.writeFileSync(transPng, makeUncompressedRgbaPng(64, 64, [255, 0, 0, 0]));
  fs.writeFileSync(bluePng, makeUncompressedRgbaPng(64, 64, [10, 60, 220, 255]));

  const transRes = prepareReferenceImageForUpload(transPng, {
    enabled: true,
    maxBytes: 1024,
    tempDir: dir,
    ffmpegBin,
  });
  t.after(() => {
    if (transRes.tempFile) fs.rmSync(transRes.tempFile, { force: true });
  });
  assert.equal(transRes.compressed, true);
  assert.ok(transRes.outputBytes < transRes.originalBytes);
  const transRgb = execFileSync(ffmpegBin, [
    "-v",
    "error",
    "-i",
    transRes.path,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);
  assert.ok(
    transRgb[0] >= 245 && transRgb[1] >= 245 && transRgb[2] >= 245,
    `Expected transparent PNG to composite onto white, got RGB(${transRgb[0]}, ${transRgb[1]}, ${transRgb[2]})`
  );

  const blueRes = prepareReferenceImageForUpload(bluePng, {
    enabled: true,
    maxBytes: 1024,
    tempDir: dir,
    ffmpegBin,
  });
  t.after(() => {
    if (blueRes.tempFile) fs.rmSync(blueRes.tempFile, { force: true });
  });
  assert.equal(blueRes.compressed, true);
  const blueRgb = execFileSync(ffmpegBin, [
    "-v",
    "error",
    "-i",
    blueRes.path,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);
  assert.ok(
    blueRgb[0] <= 30 && blueRgb[1] >= 40 && blueRgb[1] <= 80 && blueRgb[2] >= 200,
    `Expected opaque blue PNG to preserve blue, got RGB(${blueRgb[0]}, ${blueRgb[1]}, ${blueRgb[2]})`
  );
});

test("flow-driver.mjs cleans up compressed reference temp files in finally and reads compressLargeReferenceImages", () => {
  const src = fs.readFileSync(
    path.join(import.meta.dirname, "..", "server", "flow-driver.mjs"),
    "utf8"
  );
  const uploadFnMatch = src.match(/async function uploadReferenceFiles\([\s\S]*?\n\}/);
  assert.ok(uploadFnMatch, "uploadReferenceFiles function must exist");
  const uploadFnBody = uploadFnMatch[0];
  assert.match(
    uploadFnBody,
    /const tempFiles = \[\];\s*try\s*\{[\s\S]*?prepareReferenceImageForUpload\([\s\S]*?finally\s*\{[\s\S]*?fs\.rmSync\(tmp,\s*\{\s*force:\s*true\s*\}\)/
  );
  assert.match(
    src,
    /uploadReferenceFiles\(page,\s*\{[\s\S]*?compressLargeReferenceImages:\s*store\.getState\(\)\.settings\?\.compressLargeReferenceImages\s*!==\s*false/
  );
});
