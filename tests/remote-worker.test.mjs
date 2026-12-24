import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { FlowStore, FlowStoreError } from "../server/store.mjs";
import {
  ALLOWED_LOCAL_HTTP_HOSTS,
  CLOUDFLARE_MAX_UPLOAD_BYTES,
  GPU_CU_RATES,
  RemoteWorkerClient,
  getGpuCuRatePerHour,
  isGpuAllowed,
  isLoopbackHost,
  redactWorkerSecrets,
  resolveRemoteWorkerProxy,
  timingSafeTokenEqual,
  validateRemoteWorkerUrl,
} from "../server/remote-worker.mjs";

function makeTempDir(prefix = "gf-remote-worker-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise((res) => {
            server.close(() => res());
          }),
      });
    });
  });
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseMultipartBody(contentType, bodyBuffer) {
  const match = String(contentType || "").match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  assert.ok(match, `Missing multipart boundary in Content-Type: ${contentType}`);
  const boundary = match[1] || match[2];
  const delimiter = Buffer.from(`--${boundary}`);
  const fields = new Map();
  const files = new Map();

  let cursor = bodyBuffer.indexOf(delimiter);
  assert.notEqual(cursor, -1, "Opening boundary not found in multipart payload");

  while (cursor !== -1) {
    const afterBoundary = cursor + delimiter.length;
    if (bodyBuffer.slice(afterBoundary, afterBoundary + 2).equals(Buffer.from("--"))) {
      break;
    }
    const headerStart = afterBoundary + 2; // skip \r\n
    const headerEnd = bodyBuffer.indexOf(Buffer.from("\r\n\r\n"), headerStart);
    if (headerEnd === -1) break;

    const headerText = bodyBuffer.slice(headerStart, headerEnd).toString("utf8");
    const contentStart = headerEnd + 4;
    const nextBoundary = bodyBuffer.indexOf(delimiter, contentStart);
    assert.notEqual(nextBoundary, -1, "Closing boundary missing after part");
    const content = bodyBuffer.slice(contentStart, nextBoundary - 2); // strip trailing \r\n

    const dispMatch = headerText.match(/Content-Disposition:\s*form-data;\s*([^;\r\n]+(?:;\s*[^\r\n]+)*)/i);
    assert.ok(dispMatch, `Missing Content-Disposition header: ${headerText}`);
    const nameMatch = dispMatch[1].match(/name="([^"]+)"/i);
    const filenameMatch = dispMatch[1].match(/filename="([^"]*)"/i);
    assert.ok(nameMatch, `Missing field name in Content-Disposition: ${dispMatch[1]}`);

    if (filenameMatch) {
      files.set(nameMatch[1], {
        filename: filenameMatch[1],
        data: content,
      });
    } else {
      fields.set(nameMatch[1], content.toString("utf8"));
    }

    cursor = nextBoundary;
  }

  return { fields, files };
}

test("validateRemoteWorkerUrl enforces SSRF allowlist and normalizes valid URLs", () => {
  assert.equal(validateRemoteWorkerUrl(""), "");
  assert.equal(validateRemoteWorkerUrl("   "), "");

  assert.equal(
    validateRemoteWorkerUrl("https://abc-123.trycloudflare.com/"),
    "https://abc-123.trycloudflare.com"
  );
  assert.equal(
    validateRemoteWorkerUrl("https://worker.example.com:8443/api///"),
    "https://worker.example.com:8443/api"
  );
  assert.equal(validateRemoteWorkerUrl("http://127.0.0.1:8788/"), "http://127.0.0.1:8788");
  assert.equal(validateRemoteWorkerUrl("http://localhost:8788"), "http://localhost:8788");
  assert.equal(validateRemoteWorkerUrl("http://[::1]:8788/"), "http://[::1]:8788");

  assert.ok(ALLOWED_LOCAL_HTTP_HOSTS.has("127.0.0.1"));
  assert.ok(ALLOWED_LOCAL_HTTP_HOSTS.has("localhost"));
  assert.equal(CLOUDFLARE_MAX_UPLOAD_BYTES, 95 * 1024 * 1024);

  const rejectedUrls = [
    "http://example.com:8788",
    "http://192.168.1.50:8788",
    "http://169.254.169.254/latest/meta-data",
    "https://user:pass@abc.trycloudflare.com",
    "https://user@abc.trycloudflare.com",
    "http://user:pass@127.0.0.1:8788",
    "https://abc.trycloudflare.com?token=leak",
    "https://abc.trycloudflare.com/#fragment",
    "file:///etc/passwd",
    "ftp://example.com/worker",
    "javascript:alert(1)",
    "not-a-valid-url",
  ];

  for (const bad of rejectedUrls) {
    assert.throws(
      () => validateRemoteWorkerUrl(bad),
      (err) => err instanceof FlowStoreError && err.code === "INVALID_REMOTE_WORKER_URL",
      `Expected INVALID_REMOTE_WORKER_URL for ${bad}`
    );
  }
});

test("resolveRemoteWorkerProxy bypasses proxy for loopback targets and applies precedence for HTTPS", () => {
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("localhost"), true);
  assert.equal(isLoopbackHost("LOCALHOST"), true);
  assert.equal(isLoopbackHost("::1"), true);
  assert.equal(isLoopbackHost("[::1]"), true);
  assert.equal(isLoopbackHost("169.254.169.254"), false);
  assert.equal(isLoopbackHost("abc.trycloudflare.com"), false);

  const env = {
    GOOGLE_FLOW_PROXY: "http://127.0.0.1:8888",
    HTTPS_PROXY: "http://127.0.0.1:9999",
  };
  assert.equal(resolveRemoteWorkerProxy("http://127.0.0.1:7890", "http://127.0.0.1:8788", env), "");
  assert.equal(resolveRemoteWorkerProxy("http://127.0.0.1:7890", "http://localhost:8788", env), "");
  assert.equal(resolveRemoteWorkerProxy("http://127.0.0.1:7890", "http://[::1]:8788", env), "");

  assert.equal(
    resolveRemoteWorkerProxy("http://127.0.0.1:7890", "https://abc.trycloudflare.com", env),
    "http://127.0.0.1:7890"
  );
  assert.equal(
    resolveRemoteWorkerProxy("", "https://abc.trycloudflare.com", env),
    "http://127.0.0.1:8888"
  );
  assert.equal(
    resolveRemoteWorkerProxy("", "https://abc.trycloudflare.com", { HTTPS_PROXY: "http://127.0.0.1:9999" }),
    "http://127.0.0.1:9999"
  );
  assert.equal(resolveRemoteWorkerProxy("", "https://abc.trycloudflare.com", {}), "");
});

test("timingSafeTokenEqual, GPU CU helpers, and redactWorkerSecrets behave deterministically", () => {
  assert.equal(timingSafeTokenEqual("secret-token-123", "secret-token-123"), true);
  assert.equal(timingSafeTokenEqual("secret-token-123", "secret-token-124"), false);
  assert.equal(timingSafeTokenEqual("secret-token-123", "short"), false);
  assert.equal(timingSafeTokenEqual("", ""), false);
  assert.equal(timingSafeTokenEqual(null, "abc"), false);
  assert.equal(timingSafeTokenEqual("abc", undefined), false);

  assert.equal(GPU_CU_RATES.T4, 2);
  assert.equal(GPU_CU_RATES.L4, 5);
  assert.equal(GPU_CU_RATES.G4, 10);
  assert.equal(GPU_CU_RATES.A100, 12);
  assert.equal(getGpuCuRatePerHour("Tesla T4"), 2);
  assert.equal(getGpuCuRatePerHour("NVIDIA L4"), 5);
  assert.equal(getGpuCuRatePerHour("NVIDIA V100-SXM2"), 8);
  assert.equal(getGpuCuRatePerHour("NVIDIA RTX PRO 6000 Blackwell Server Edition"), 10);
  assert.equal(getGpuCuRatePerHour("Colab G4"), 10);
  assert.equal(getGpuCuRatePerHour("NVIDIA A100-SXM4-40GB"), 12);
  assert.equal(getGpuCuRatePerHour("NVIDIA H100"), 20);
  assert.equal(getGpuCuRatePerHour("Unknown GPU"), 5);

  assert.equal(isGpuAllowed("Tesla T4", ["T4", "L4"]), true);
  assert.equal(isGpuAllowed("NVIDIA L4", ["T4", "L4"]), true);
  assert.equal(isGpuAllowed("NVIDIA A100-SXM4-40GB", ["T4", "L4"]), false);
  assert.equal(isGpuAllowed("NVIDIA RTX PRO 6000 Blackwell Server Edition", ["T4", "L4"]), false);
  assert.equal(isGpuAllowed("NVIDIA RTX PRO 6000 Blackwell Server Edition", ["T4", "L4", "G4", "A100"]), true);
  assert.equal(isGpuAllowed("NVIDIA RTX PRO 6000 Blackwell Server Edition", ["RTX PRO 6000"]), true);
  assert.equal(isGpuAllowed("Colab G4", ["G4"]), true);
  assert.equal(isGpuAllowed("", ["T4", "L4"]), false);
  assert.equal(isGpuAllowed("NVIDIA A100-SXM4-40GB", []), true);

  const secret = "tok_super_secret_9999";
  const redacted = redactWorkerSecrets(
    `Failed request Authorization: Bearer ${secret} with token=${secret}`,
    secret
  );
  assert.ok(!redacted.includes(secret));
  assert.ok(redacted.includes("[REDACTED]"));
});

test("RemoteWorkerClient rejects HTTP 3xx redirects without following or leaking Authorization", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let redirectTargetHits = 0;
  const redirectTarget = await startHttpServer((req, res) => {
    redirectTargetHits += 1;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  t.after(() => redirectTarget.close());

  let workerHits = 0;
  const worker = await startHttpServer((req, res) => {
    workerHits += 1;
    res.writeHead(302, {
      Location: `${redirectTarget.url}/steal-token`,
      "Content-Type": "application/json",
    });
    res.end(JSON.stringify({ error: "redirecting" }));
  });
  t.after(() => worker.close());

  const client = new RemoteWorkerClient({ url: worker.url, token: "my-secret-token" });

  await assert.rejects(
    () => client.healthCheck(),
    (err) =>
      err instanceof FlowStoreError &&
      err.code === "REMOTE_WORKER_ERROR" &&
      /redirect/i.test(err.message)
  );
  assert.equal(workerHits, 1);
  assert.equal(redirectTargetHits, 0);

  await assert.rejects(
    () => client.downloadArtifact("job_1", path.join(dir, "out.mp4")),
    (err) =>
      err instanceof FlowStoreError &&
      err.code === "REMOTE_WORKER_ERROR" &&
      /redirect/i.test(err.message)
  );
  assert.equal(workerHits, 2);
  assert.equal(redirectTargetHits, 0);
});

test("RemoteWorkerClient streams multipart upload with exact Content-Length and verifies primary/mask SHA-256 artifacts", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const token = "bearer-test-token-42";
  const videoBytes = Buffer.from("FAKE_MP4_HEADER_" + "A".repeat(4096));
  const imageBytes = Buffer.from("FAKE_PNG_HEADER_" + "B".repeat(2048));
  const videoPath = path.join(dir, "driving.mp4");
  const imagePath = path.join(dir, "char.png");
  fs.writeFileSync(videoPath, videoBytes);
  fs.writeFileSync(imagePath, imageBytes);

  const primaryArtifact = Buffer.from("RENDERED_VIDEO_BYTES_" + "V".repeat(1024));
  const primarySha = crypto.createHash("sha256").update(primaryArtifact).digest("hex");
  const maskArtifact = Buffer.from("RENDERED_MASK_BYTES_" + "M".repeat(512));
  const maskSha = crypto.createHash("sha256").update(maskArtifact).digest("hex");

  let capturedUpload = null;
  let pollCount = 0;

  const worker = await startHttpServer(async (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    const urlObj = new URL(req.url, "http://127.0.0.1");

    if (req.method === "GET" && urlObj.pathname === "/v1/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          gpuName: "NVIDIA L4",
          vramTotalGb: 24,
          vramFreeGb: 21.5,
          uptimeSec: 120,
          idleTimeoutSec: 900,
          idleRemainingSec: 840,
          maxSessionSec: 3600,
          capabilities: ["motion_transfer", "bgm_gen", "video_matting"],
          activeJobId: null,
        })
      );
      return;
    }

    if (req.method === "POST" && urlObj.pathname === "/v1/jobs") {
      const rawBody = await readRawBody(req);
      const declaredLen = Number(req.headers["content-length"]);
      assert.ok(Number.isInteger(declaredLen) && declaredLen > 0, "Exact Content-Length header required");
      assert.equal(rawBody.length, declaredLen, "Streamed multipart body length must match Content-Length");
      assert.equal(req.headers["transfer-encoding"], undefined, "Must not use chunked transfer-encoding");

      capturedUpload = parseMultipartBody(req.headers["content-type"], rawBody);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jobId: "rw_job_1", status: "queued", deduplicated: false }));
      return;
    }

    if (req.method === "GET" && urlObj.pathname === "/v1/jobs/rw_job_1") {
      pollCount += 1;
      if (pollCount === 1) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jobId: "rw_job_1",
            status: "running",
            progress: 50,
            message: "Denoising frame 12/24",
            runtimeSec: 4.2,
          })
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jobId: "rw_job_1",
          status: "completed",
          progress: 100,
          message: "Done",
          runtimeSec: 12.5,
          outputMeta: {
            filename: "out.mp4",
            mimeType: "video/mp4",
            sha256: primarySha,
            hasMask: true,
            maskFilename: "mask.mp4",
            maskMimeType: "video/mp4",
            maskSha256: maskSha,
          },
        })
      );
      return;
    }

    if (req.method === "GET" && urlObj.pathname === "/v1/jobs/rw_job_1/artifact") {
      const kind = urlObj.searchParams.get("kind") || "primary";
      if (kind === "mask") {
        res.writeHead(200, {
          "Content-Type": "video/mp4",
          "Content-Length": String(maskArtifact.length),
          "X-Artifact-SHA256": maskSha,
        });
        res.end(maskArtifact);
        return;
      }
      if (urlObj.searchParams.get("corrupt") === "1") {
        res.writeHead(200, {
          "Content-Type": "video/mp4",
          "Content-Length": String(primaryArtifact.length),
          "X-Artifact-SHA256": "0".repeat(64),
        });
        res.end(primaryArtifact);
        return;
      }
      res.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Length": String(primaryArtifact.length),
        "X-Artifact-SHA256": primarySha,
      });
      res.end(primaryArtifact);
      return;
    }

    res.writeHead(404);
    res.end("not found");
  });
  t.after(() => worker.close());

  const client = new RemoteWorkerClient({ url: worker.url, token });
  const health = await client.healthCheck();
  assert.equal(health.ok, true);
  assert.equal(health.gpuName, "NVIDIA L4");

  const submitRes = await client.submitJob({
    taskType: "motion_transfer",
    idempotencyKey: "idem_123",
    params: { mode: "move", resolution: "480p", steps: 20, seed: 7 },
    files: {
      referenceImage: imagePath,
      drivingVideo: videoPath,
    },
  });
  assert.deepEqual(submitRes, { jobId: "rw_job_1", status: "queued", deduplicated: false });
  assert.equal(capturedUpload.fields.get("taskType"), "motion_transfer");
  assert.equal(capturedUpload.fields.get("idempotencyKey"), "idem_123");
  assert.deepEqual(JSON.parse(capturedUpload.fields.get("params")), {
    mode: "move",
    resolution: "480p",
    steps: 20,
    seed: 7,
  });
  assert.equal(Buffer.compare(capturedUpload.files.get("referenceImage").data, imageBytes), 0);
  assert.equal(Buffer.compare(capturedUpload.files.get("drivingVideo").data, videoBytes), 0);

  const progressEvents = [];
  const finalStatus = await client.pollJobUntilDone("rw_job_1", {
    pollIntervalMs: 10,
    onProgress: (ev) => progressEvents.push(ev),
  });
  assert.equal(finalStatus.status, "completed");
  assert.ok(progressEvents.some((p) => p.progress === 50 && p.message === "Denoising frame 12/24"));

  const primaryDest = path.join(dir, "downloaded-primary.mp4");
  const primaryDl = await client.downloadArtifact("rw_job_1", primaryDest, {
    kind: "primary",
    expectedSha256: finalStatus.outputMeta.sha256,
  });
  assert.equal(primaryDl.sha256, primarySha);
  assert.equal(primaryDl.bytes, primaryArtifact.length);
  assert.equal(Buffer.compare(fs.readFileSync(primaryDest), primaryArtifact), 0);

  const maskDest = path.join(dir, "downloaded-mask.mp4");
  const maskDl = await client.downloadArtifact("rw_job_1", maskDest, {
    kind: "mask",
    expectedSha256: finalStatus.outputMeta.maskSha256,
  });
  assert.equal(maskDl.sha256, maskSha);
  assert.equal(Buffer.compare(fs.readFileSync(maskDest), maskArtifact), 0);

  // Corrupted SHA-256 rejection must clean up temp files and not create destination
  const badDest = path.join(dir, "corrupted.mp4");
  await assert.rejects(
    () =>
      client.downloadArtifact("rw_job_1", badDest, {
        kind: "primary",
        expectedSha256: "f".repeat(64),
      }),
    (err) => err instanceof FlowStoreError && err.code === "REMOTE_ARTIFACT_CORRUPTED"
  );
  assert.equal(fs.existsSync(badDest), false);
  const leftovers = fs.readdirSync(dir).filter((f) => f.includes(".tmp."));
  assert.deepEqual(leftovers, []);
});

test("RemoteWorkerClient maps 404/502/530, 401/403, redacts secrets, and never retries on 500/OOM", async (t) => {
  const token = "secret-worker-token-7788";
  let nextStatus = 500;
  let nextBody = { error: `CUDA out of memory token=${token}` };
  let requestCount = 0;

  const worker = await startHttpServer((req, res) => {
    requestCount += 1;
    res.writeHead(nextStatus, { "Content-Type": "application/json" });
    res.end(JSON.stringify(nextBody));
  });
  t.after(() => worker.close());

  const client = new RemoteWorkerClient({ url: worker.url, token });

  for (const status of [404, 502, 530]) {
    requestCount = 0;
    nextStatus = status;
    nextBody = { detail: "Tunnel not found" };
    await assert.rejects(
      () => client.healthCheck(),
      (err) => err instanceof FlowStoreError && err.code === "REMOTE_WORKER_DISCONNECTED"
    );
    assert.equal(requestCount, 1, `HTTP ${status} must not auto-retry`);
  }

  for (const status of [401, 403]) {
    requestCount = 0;
    nextStatus = status;
    nextBody = { error: "Forbidden" };
    await assert.rejects(
      () => client.healthCheck(),
      (err) => err instanceof FlowStoreError && err.code === "REMOTE_WORKER_UNAUTHORIZED"
    );
    assert.equal(requestCount, 1, `HTTP ${status} must not auto-retry`);
  }

  requestCount = 0;
  nextStatus = 500;
  nextBody = { error: `CUDA out of memory with Bearer ${token}` };
  await assert.rejects(
    () => client.healthCheck(),
    (err) =>
      err instanceof FlowStoreError &&
      err.code === "REMOTE_WORKER_ERROR" &&
      !err.message.includes(token) &&
      err.message.includes("[REDACTED]")
  );
  assert.equal(requestCount, 1, "HTTP 500 / OOM must have zero automatic retry");
});

test("RemoteWorkerClient AbortSignal triggers /cancel, wakes polling sleep immediately, and supports shutdown + CONNECT proxy", async (t) => {
  const token = "abort-test-token";
  let cancelCalled = 0;
  let shutdownCalled = 0;

  const worker = await startHttpServer((req, res) => {
    const urlObj = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && urlObj.pathname === "/v1/jobs/job_abort") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jobId: "job_abort",
          status: "running",
          progress: 15,
          message: "Processing",
          runtimeSec: 2,
        })
      );
      return;
    }
    if (req.method === "POST" && urlObj.pathname === "/v1/jobs/job_abort/cancel") {
      cancelCalled += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, cancelled: true, runtimeSec: 2.1 }));
      return;
    }
    if (req.method === "POST" && urlObj.pathname === "/v1/shutdown") {
      shutdownCalled += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, shuttingDown: true }));
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  t.after(() => worker.close());

  const client = new RemoteWorkerClient({ url: worker.url, token });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 50);

  const startedAt = Date.now();
  await assert.rejects(
    () =>
      client.pollJobUntilDone("job_abort", {
        signal: ac.signal,
        pollIntervalMs: 10000, // large interval proves abortable sleep wakes immediately
      }),
    (err) => err instanceof FlowStoreError && err.code === "CANCELLED"
  );
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 1500, `Expected immediate abort wakeup, got ${elapsed}ms`);
  assert.equal(cancelCalled, 1, "AbortSignal must invoke POST /v1/jobs/:id/cancel");

  const sd = await client.shutdown();
  assert.equal(sd.ok, true);
  assert.equal(shutdownCalled, 1);

  // Verify external HTTPS target uses HTTP CONNECT tunnel via configured proxy
  let connectTarget = "";
  const proxyServer = http.createServer((_req, res) => {
    res.writeHead(405);
    res.end();
  });
  proxyServer.on("connect", (req, clientSocket) => {
    connectTarget = req.url;
    clientSocket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    clientSocket.destroy();
  });
  await new Promise((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => proxyServer.close(() => resolve())));
  const proxyAddr = proxyServer.address();

  const proxiedClient = new RemoteWorkerClient({
    url: "https://colab-mock.trycloudflare.com",
    token,
    proxyServer: `http://127.0.0.1:${proxyAddr.port}`,
  });
  await assert.rejects(() => proxiedClient.healthCheck());
  assert.equal(connectTarget, "colab-mock.trycloudflare.com:443");
});

test("FlowStore masks remoteWorkerToken, tracks CU ledger with monthly rollover, and enforces GPU model lock", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const initial = store.getState();
  assert.equal("remoteWorkerToken" in initial.settings, false);
  assert.equal(initial.settings.remoteWorkerTokenSet, false);
  assert.equal(initial.settings.remoteWorkerTokenMask, "");
  assert.deepEqual(initial.settings.remoteWorkerAllowedGpus, ["T4", "L4"]);
  assert.equal(initial.settings.remoteWorkerMonthlyCuCap, 160);
  assert.equal(initial.settings.maxCreditsPerRun, 150);
  assert.equal(initial.settings.minCreditsReserve, 50);

  // Saving URL + token masks token in getState() while persisting raw token internally
  const updated = store.updateSettings({
    remoteWorkerUrl: "https://demo-worker.trycloudflare.com/",
    remoteWorkerToken: "tok_abc123_XYZ9",
  });
  assert.equal(updated.settings.remoteWorkerUrl, "https://demo-worker.trycloudflare.com");
  assert.equal("remoteWorkerToken" in updated.settings, false);
  assert.equal(updated.settings.remoteWorkerTokenSet, true);
  assert.equal(updated.settings.remoteWorkerTokenMask, "••••XYZ9");
  assert.deepEqual(store.getRemoteWorkerCredentials(), {
    url: "https://demo-worker.trycloudflare.com",
    token: "tok_abc123_XYZ9",
  });

  // Updating other settings or passing mask string preserves stored token
  const afterMaskSubmit = store.updateSettings({
    remoteWorkerToken: "••••XYZ9",
    remoteWorkerMonthlyCuCap: 180,
  });
  assert.equal(afterMaskSubmit.settings.remoteWorkerTokenSet, true);
  assert.equal(afterMaskSubmit.settings.remoteWorkerMonthlyCuCap, 180);
  assert.equal(store.getRemoteWorkerCredentials().token, "tok_abc123_XYZ9");

  // Explicit empty string clears stored token
  const afterClear = store.updateSettings({ remoteWorkerToken: "" });
  assert.equal(afterClear.settings.remoteWorkerTokenSet, false);
  assert.equal(afterClear.settings.remoteWorkerTokenMask, "");
  assert.equal(store.getRemoteWorkerCredentials().token, "");

  // GPU model lock: T4/L4 allowed, A100 blocked, [] unlocks all
  store.assertRemoteBudget({ gpuName: "Tesla T4" });
  store.assertRemoteBudget({ gpuName: "NVIDIA L4" });
  assert.throws(
    () => store.assertRemoteBudget({ gpuName: "NVIDIA A100-SXM4-40GB" }),
    (err) => err instanceof FlowStoreError && err.code === "GPU_MODEL_BLOCKED"
  );

  store.updateSettings({ remoteWorkerAllowedGpus: [] });
  assert.deepEqual(store.getState().settings.remoteWorkerAllowedGpus, []);
  store.assertRemoteBudget({ gpuName: "NVIDIA A100-SXM4-40GB" });

  // CU ledger recording & cap guard
  store.updateSettings({ remoteWorkerAllowedGpus: ["T4", "L4"], remoteWorkerMonthlyCuCap: 5 });
  const l1 = store.recordRemoteUsage({ gpuName: "Tesla T4", runtimeSec: 1800 }); // 0.5h * 2 = 1 CU
  assert.equal(l1.estimatedCuUsed, 1);
  assert.equal(l1.totalRuntimeSec, 1800);

  const l2 = store.recordRemoteUsage({ gpuName: "NVIDIA L4", runtimeSec: 3600 }); // 1h * 5 = 5 CU -> total 6 >= 5
  assert.equal(l2.estimatedCuUsed, 6);
  assert.throws(
    () => store.assertRemoteBudget({ gpuName: "Tesla T4" }),
    (err) => err instanceof FlowStoreError && err.code === "CU_CAP_EXCEEDED"
  );

  // Month rollover resets estimatedCuUsed and totalRuntimeSec automatically
  const statePath = path.join(dir, "state.json");
  const diskState = JSON.parse(fs.readFileSync(statePath, "utf8"));
  diskState.remoteLedger.monthKey = "2020-01";
  diskState.remoteLedger.estimatedCuUsed = 199;
  diskState.remoteLedger.totalRuntimeSec = 99999;
  fs.writeFileSync(statePath, JSON.stringify(diskState, null, 2), "utf8");

  const rolled = store.getRemoteLedger();
  const expectedMonth = new Date().toISOString().slice(0, 7);
  assert.equal(rolled.monthKey, expectedMonth);
  assert.equal(rolled.estimatedCuUsed, 0);
  assert.equal(rolled.totalRuntimeSec, 0);
  store.assertRemoteBudget({ gpuName: "NVIDIA L4" });
});

test("RemoteWorkerClient.pollJobUntilDone tolerates transient GET poll errors while failing fast on job failure, 401/404, and >3 consecutive poll errors", async (t) => {
  const token = "poll-retry-token";
  let scenario = "";
  let getCalls = 0;

  const worker = await startHttpServer((req, res) => {
    const urlObj = new URL(req.url, "http://127.0.0.1");
    if (req.method !== "GET" || urlObj.pathname !== "/v1/jobs/job_poll") {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    getCalls += 1;

    if (scenario === "transient_2_then_complete") {
      if (getCalls <= 2) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "transient 500" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jobId: "job_poll",
          status: "completed",
          progress: 100,
          message: "Done after transient poll errors",
          runtimeSec: 8,
        })
      );
      return;
    }

    if (scenario === "job_failed") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jobId: "job_poll",
          status: "failed",
          error: "CUDA out of memory",
          runtimeSec: 3,
        })
      );
      return;
    }

    if (scenario === "http_401") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    if (scenario === "http_404") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Tunnel missing" }));
      return;
    }

    if (scenario === "persistent_500") {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Upstream unavailable" }));
      return;
    }

    res.writeHead(500);
    res.end();
  });
  t.after(() => worker.close());

  const client = new RemoteWorkerClient({ url: worker.url, token });

  // 1. Tolerates 2 transient REMOTE_WORKER_ERROR responses on GET poll and completes cleanly
  scenario = "transient_2_then_complete";
  getCalls = 0;
  const okRes = await client.pollJobUntilDone("job_poll", { pollIntervalMs: 50 });
  assert.equal(okRes.status, "completed");
  assert.equal(getCalls, 3);

  // 2. Zero retry on status === "failed"
  scenario = "job_failed";
  getCalls = 0;
  await assert.rejects(
    () => client.pollJobUntilDone("job_poll", { pollIntervalMs: 50 }),
    (err) => err instanceof FlowStoreError && err.code === "REMOTE_WORKER_JOB_FAILED"
  );
  assert.equal(getCalls, 1, "Job failure must not retry polling");

  // 3. Zero retry on 401
  scenario = "http_401";
  getCalls = 0;
  await assert.rejects(
    () => client.pollJobUntilDone("job_poll", { pollIntervalMs: 50 }),
    (err) => err instanceof FlowStoreError && err.code === "REMOTE_WORKER_UNAUTHORIZED"
  );
  assert.equal(getCalls, 1, "HTTP 401 on poll must fail immediately");

  // 4. Zero retry on 404
  scenario = "http_404";
  getCalls = 0;
  await assert.rejects(
    () => client.pollJobUntilDone("job_poll", { pollIntervalMs: 50 }),
    (err) => err instanceof FlowStoreError && err.code === "REMOTE_WORKER_DISCONNECTED"
  );
  assert.equal(getCalls, 1, "HTTP 404 on poll must fail immediately");

  // 5. Fails after >3 consecutive transient REMOTE_WORKER_ERROR poll failures (1 initial + 3 retries = 4 calls)
  scenario = "persistent_500";
  getCalls = 0;
  await assert.rejects(
    () => client.pollJobUntilDone("job_poll", { pollIntervalMs: 50 }),
    (err) => err instanceof FlowStoreError && err.code === "REMOTE_WORKER_ERROR"
  );
  assert.equal(getCalls, 4, "Must fail after >3 consecutive getJob poll errors");

  // 6. Tolerates >3 transient REMOTE_WORKER_NETWORK_ERROR (e.g. TLS socket reset) up to maxNetworkRetries
  let netCalls = 0;
  const origGetJob = client.getJob.bind(client);
  client.getJob = async (id, opts) => {
    netCalls += 1;
    if (netCalls <= 5) {
      throw new FlowStoreError("REMOTE_WORKER_NETWORK_ERROR", "TLS socket reset");
    }
    return { jobId: id, status: "completed", progress: 100, message: "ok", runtimeSec: 12 };
  };
  try {
    const netOk = await client.pollJobUntilDone("job_net", { pollIntervalMs: 50 });
    assert.equal(netOk.status, "completed");
    assert.equal(netCalls, 6, "Must recover after 5 transient network errors");
  } finally {
    client.getJob = origGetJob;
  }
});

test("RemoteWorkerClient maps request timeout to REMOTE_WORKER_TIMEOUT and transport failures to REMOTE_WORKER_NETWORK_ERROR", async (t) => {
  // 1. Timeout -> REMOTE_WORKER_TIMEOUT
  const slowWorker = await startHttpServer((_req, _res) => {
    // intentionally hang without responding
  });
  t.after(() => slowWorker.close());

  const slowClient = new RemoteWorkerClient({ url: slowWorker.url, token: "t_timeout" });
  await assert.rejects(
    () => slowClient._requestJson("GET", "/v1/health", { timeoutMs: 80 }),
    (err) => err instanceof FlowStoreError && err.code === "REMOTE_WORKER_TIMEOUT"
  );

  // 2. Closed port / refused connection -> REMOTE_WORKER_NETWORK_ERROR
  const closedWorker = await startHttpServer((_req, res) => {
    res.writeHead(200);
    res.end("{}");
  });
  const deadUrl = closedWorker.url;
  await closedWorker.close();

  const deadClient = new RemoteWorkerClient({ url: deadUrl, token: "t_net" });
  await assert.rejects(
    () => deadClient.healthCheck(),
    (err) => err instanceof FlowStoreError && err.code === "REMOTE_WORKER_NETWORK_ERROR"
  );
});

test("RemoteWorkerClient.downloadArtifact resumes via HTTP Range after mid-stream drop and resets idle timer on data chunks", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const payload = Buffer.concat([
    Buffer.alloc(32 * 1024, 0x61),
    Buffer.alloc(32 * 1024, 0x62),
  ]);
  const expectedSha = crypto.createHash("sha256").update(payload).digest("hex");
  const seenRanges = [];
  let attemptCount = 0;

  const worker = await startHttpServer((req, res) => {
    attemptCount += 1;
    const range = req.headers.range || "";
    seenRanges.push(range);

    if (attemptCount === 1) {
      // First attempt: send half payload then abruptly drop connection
      res.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Length": String(payload.length),
        "X-Artifact-Sha256": expectedSha,
      });
      res.write(payload.subarray(0, 32 * 1024));
      setTimeout(() => req.socket.destroy(), 30);
      return;
    }

    // Second attempt: honor Range header and stream remaining bytes slowly (resetting idleTimer)
    const m = /^bytes=(\d+)-$/.exec(range);
    const start = m ? Number(m[1]) : 0;
    const rest = payload.subarray(start);
    res.writeHead(206, {
      "Content-Type": "video/mp4",
      "Content-Length": String(rest.length),
      "Content-Range": `bytes ${start}-${payload.length - 1}/${payload.length}`,
      "X-Artifact-Sha256": expectedSha,
    });
    // Send in 4 chunks spaced 60ms apart (total 240ms > idleTimeoutMs=150ms, must NOT time out!)
    const chunkSize = Math.ceil(rest.length / 4);
    let idx = 0;
    const sendNext = () => {
      const slice = rest.subarray(idx, idx + chunkSize);
      if (slice.length === 0) {
        res.end();
        return;
      }
      res.write(slice);
      idx += slice.length;
      setTimeout(sendNext, 60);
    };
    sendNext();
  });
  t.after(() => worker.close());

  const client = new RemoteWorkerClient({ url: worker.url, token: "t_range" });
  const dest = path.join(dir, "resumed.mp4");
  const result = await client.downloadArtifact("job_range_1", dest, {
    expectedSha256: expectedSha,
    idleTimeoutMs: 150,
    totalTimeoutMs: 5000,
    maxResumeAttempts: 3,
  });

  assert.equal(attemptCount, 2, "Should resume once via HTTP Range");
  assert.equal(seenRanges[0], "");
  assert.equal(seenRanges[1], `bytes=${32 * 1024}-`);
  assert.equal(result.bytes, payload.length);
  assert.equal(result.sha256, expectedSha);
  assert.deepEqual(fs.readFileSync(dest), payload);
});
