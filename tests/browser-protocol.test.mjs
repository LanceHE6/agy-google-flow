import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { FlowStore } from "../server/store.mjs";
import {
  FlowBrowserError,
  FlowBrowserManager,
  cleanupStaleSingletonLock,
  extractCreditsFromNzlxg,
  extractGenerationMedia,
  extractProjectsFromUpteDb,
  extractVideoStatusFromJwpduf,
  normalizeUserAgent,
  parseBatchExecuteResponse,
  parseCookiesInput,
  resolveProxyServer,
} from "../server/browser.mjs";
import { FlowJobRunner } from "../server/job-runner.mjs";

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
