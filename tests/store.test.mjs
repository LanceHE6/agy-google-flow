import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  FlowStore,
  FlowStoreError,
  SUBTITLE_MAX_BYTES,
  guessMimeType,
  listModels,
  validateMediaInputPaths,
} from "../server/store.mjs";

function makeTempDir(prefix = "flow-store-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("legacy state.json migration preserves auth, settings, and jobs while merging defaults", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const legacyState = {
    auth: {
      status: "logged_in",
      accountHint: "hycerlance@gmail.com",
      lastVerifiedAt: "2026-12-07T12:37:05.937Z",
      notes: "已验证 Google Flow 登录成功，会话已持久化保存。",
    },
    settings: {
      flowUrl: "https://flow.google.com",
      defaultMode: "image",
      defaultAspectRatio: "16:9",
      defaultCount: 2,
      autoTranslatePrompt: false,
      outputDir: path.join(dir, "custom-outputs"),
    },
    jobs: [
      {
        id: "flow_legacy_1",
        mode: "image",
        prompt: "一只在星空下的猫",
        optimizedPrompt: "A cat under starry sky",
        aspectRatio: "1:1",
        count: 1,
        referenceImagePath: "/tmp/ref.png",
        autoTranslatePrompt: true,
        status: "completed",
        outputs: [
          {
            path: path.join(dir, "custom-outputs", "missing.png"),
            filename: "missing.png",
            mimeType: "image/png",
            exists: false,
          },
        ],
        error: "",
        createdAt: "2026-12-07T12:39:09.594Z",
        updatedAt: "2026-12-07T12:52:53.066Z",
      },
    ],
  };

  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(legacyState, null, 2), "utf8");

  const store = new FlowStore(dir);
  const state = store.getState();

  assert.equal(state.auth.status, "logged_in");
  assert.equal(state.auth.accountHint, "hycerlance@gmail.com");

  assert.equal(state.account.email, "");
  assert.equal(state.account.credits, null);
  assert.equal(state.account.recaptchaReady, null);

  assert.equal(state.settings.defaultCount, 2);
  assert.equal(state.settings.autoTranslatePrompt, false);
  assert.equal(state.settings.proxyServer, "");
  assert.equal(state.settings.defaultImageModel, "Nano Banana 3");
  assert.equal(state.settings.defaultVideoModel, "Omni 1.2 Flash");
  assert.equal(state.settings.defaultDuration, 8);
  assert.equal(state.settings.defaultResolution, "720p");
  assert.equal(state.settings.maxCreditsPerJob, null);
  assert.equal(state.settings.outputDir, path.join(dir, "custom-outputs"));

  assert.equal(state.jobs.length, 1);
  const job = state.jobs[0];
  assert.equal(job.id, "flow_legacy_1");
  assert.equal(job.status, "completed");
  assert.equal(job.optimizedPrompt, "A cat under starry sky");
  assert.deepEqual(job.referenceImagePaths, ["/tmp/ref.png"]);
  assert.deepEqual(job.progress, { stage: "completed", percent: 100, message: "已完成" });
  assert.equal(job.creditsCost, 0);
  assert.deepEqual(job.mediaIds, []);
});

test("startup recovery reconciles both running and queued jobs to failed", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const initial = {
    auth: { status: "logged_in", accountHint: "u@example.com", lastVerifiedAt: null, notes: "" },
    settings: { outputDir: path.join(dir, "outputs") },
    jobs: [
      { id: "job_running", mode: "video", prompt: "a", status: "running", createdAt: "2026-01-01T00:00:00Z" },
      { id: "job_queued", mode: "image", prompt: "b", status: "queued", createdAt: "2026-01-01T00:00:01Z" },
      { id: "job_done", mode: "image", prompt: "c", status: "completed", createdAt: "2026-01-01T00:00:02Z" },
      { id: "job_cancelled", mode: "image", prompt: "d", status: "cancelled", error: "任务已取消", createdAt: "2026-01-01T00:00:03Z" },
    ],
  };
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(initial, null, 2), "utf8");

  const store = new FlowStore(dir);
  const state = store.getState();

  const running = state.jobs.find((j) => j.id === "job_running");
  const queued = state.jobs.find((j) => j.id === "job_queued");
  const done = state.jobs.find((j) => j.id === "job_done");
  const cancelled = state.jobs.find((j) => j.id === "job_cancelled");

  assert.equal(running.status, "failed");
  assert.equal(running.error, "进程重启导致任务中断");
  assert.equal(running.progress.stage, "failed");
  assert.equal(running.progress.message, "进程重启导致任务中断");

  assert.equal(queued.status, "failed");
  assert.equal(queued.error, "进程重启导致任务中断");
  assert.equal(queued.progress.stage, "failed");

  assert.equal(done.status, "completed");
  assert.equal(cancelled.status, "cancelled");
});

test("account, settings, models, and job lifecycle transitions work cleanly", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);

  const models = store.listModels();
  assert.equal(models.defaults.image, "Nano Banana 3");
  assert.equal(models.defaults.video, "Omni 1.2 Flash");
  assert.equal(models.image.length, 3);
  assert.deepEqual(
    models.video.map((m) => m.id),
    ["Omni 1.2 Flash", "Veo 3.1 - Lite"]
  );
  assert.equal(models.image[0].aspectRatios.length, 14);
  assert.deepEqual(models.image[0].resolutions, ["1k", "2k"]);
  assert.deepEqual(models.image[0].thinkingLevels, ["low", "medium", "high"]);
  assert.deepEqual(listModels().defaults, models.defaults);

  store.updateAccount({
    email: "creator@example.com",
    displayName: "Creator",
    credits: 1050,
    creditsResetAt: "2026-12-16T00:00:00Z",
    recaptchaReady: true,
    activeProjectId: "proj-123",
  });
  const acct = store.getAccount();
  assert.equal(acct.email, "creator@example.com");
  assert.equal(acct.credits, 1050);
  assert.equal(acct.recaptchaReady, true);
  assert.equal(acct.activeProjectId, "proj-123");
  assert.ok(acct.lastSyncedAt);

  // Explicit null recaptchaReady stays null
  store.updateAccount({ recaptchaReady: null });
  assert.equal(store.getAccount().recaptchaReady, null);

  const updatedState = store.updateSettings({
    proxyServer: " http://127.0.0.1:7890 ",
    maxCreditsPerJob: 60,
    defaultVideoModel: "Veo 3.1 - Lite",
    defaultResolution: "360p",
    defaultDuration: 8,
  });
  assert.equal(updatedState.settings.proxyServer, "http://127.0.0.1:7890");
  assert.equal(updatedState.settings.maxCreditsPerJob, 60);
  assert.equal(updatedState.settings.defaultVideoModel, "Veo 3.1 - Lite");

  const { job } = store.createJob({
    mode: "video",
    prompt: "海边日落镜头",
    referenceImagePaths: ["/tmp/start.png", "/tmp/style.png"],
    endFramePath: "/tmp/end.png",
    projectId: "proj-123",
  });
  assert.equal(job.status, "queued");
  assert.equal(job.model, "Veo 3.1 - Lite");
  assert.equal(job.referenceImagePath, "/tmp/start.png");
  assert.deepEqual(job.referenceImagePaths, ["/tmp/start.png", "/tmp/style.png"]);
  assert.equal(job.endFramePath, "/tmp/end.png");
  assert.deepEqual(job.progress, { stage: "queued", percent: 0, message: "等待执行" });

  store.updateJob({ jobId: job.id, status: "running", mediaIds: ["media-1"] });
  let cur = store.getJob(job.id);
  assert.equal(cur.status, "running");
  assert.equal(cur.progress.stage, "preparing");
  assert.deepEqual(cur.mediaIds, ["media-1"]);

  store.setJobProgress(job.id, { stage: "generating", percent: 55, message: "正在渲染视频…" });
  cur = store.getJob(job.id);
  assert.equal(cur.progress.stage, "generating");
  assert.equal(cur.progress.percent, 55);
  assert.equal(cur.progress.message, "正在渲染视频…");

  const outFile = path.join(dir, "outputs", "video.mp4");
  fs.writeFileSync(outFile, Buffer.from("fake-mp4-data"));
  store.updateJob({
    jobId: job.id,
    status: "completed",
    outputPaths: [outFile],
    creditsCost: 48,
  });
  cur = store.getJob(job.id);
  assert.equal(cur.status, "completed");
  assert.equal(cur.progress.percent, 100);
  assert.equal(cur.creditsCost, 48);
  assert.equal(cur.outputs[0].exists, true);
  assert.equal(cur.outputs[0].bytes, 13);

  // Cancelling a completed job does not overwrite terminal status
  const cancelCompleted = store.cancelJob(job.id);
  assert.equal(cancelCompleted.cancelled, false);
  assert.equal(cancelCompleted.alreadyTerminal, true);
  assert.equal(store.getJob(job.id).status, "completed");

  // Cancelling a queued job transitions cleanly to cancelled
  const { job: job2 } = store.createJob({ mode: "image", prompt: "test cancel" });
  const cancelRes = store.cancelJob(job2.id, "用户取消");
  assert.equal(cancelRes.cancelled, true);
  assert.equal(cancelRes.job.status, "cancelled");
  assert.equal(cancelRes.job.error, "用户取消");

  const delRes = store.deleteJob(job2.id);
  assert.equal(delRes.deleted, true);
  assert.equal(store.getJob(job2.id), null);
});

test("validateMediaInputPaths rejects missing, directory, unsupported ext, and invalid video aspect ratio", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const validImg = path.join(dir, "ref.png");
  const txtFile = path.join(dir, "note.txt");
  const subDir = path.join(dir, "subdir");
  fs.writeFileSync(validImg, "png");
  fs.writeFileSync(txtFile, "text");
  fs.mkdirSync(subDir);

  const ok = validateMediaInputPaths({
    mode: "video",
    aspectRatio: "9:16",
    referenceImagePaths: [validImg],
    endFramePath: validImg,
  });
  assert.deepEqual(ok.referenceImagePaths, [validImg]);
  assert.equal(ok.endFramePath, validImg);

  assert.throws(
    () => validateMediaInputPaths({ referenceImagePath: path.join(dir, "nope.png") }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
  assert.throws(
    () => validateMediaInputPaths({ referenceImagePath: subDir }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
  assert.throws(
    () => validateMediaInputPaths({ referenceImagePath: txtFile }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
  assert.throws(
    () => validateMediaInputPaths({ mode: "video", aspectRatio: "1:1" }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
});

test("readRecordedMediaPreview enforces recorded outputs, rejects traversal, and honors size limits", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const outputsDir = path.join(dir, "outputs");

  const smallImg = path.join(outputsDir, "small.png");
  const bigImg = path.join(outputsDir, "big.png");
  const smallVid = path.join(outputsDir, "small.mp4");
  const bigVid = path.join(outputsDir, "big.mp4");
  const unrecordedImg = path.join(outputsDir, "unrecorded.png");

  fs.writeFileSync(smallImg, Buffer.from("hello-png"));
  fs.writeFileSync(bigImg, Buffer.alloc(4 * 1024 * 1024 + 1));
  fs.writeFileSync(smallVid, Buffer.from("hello-mp4"));
  fs.writeFileSync(bigVid, Buffer.alloc(8 * 1024 * 1024 + 1));
  fs.writeFileSync(unrecordedImg, Buffer.from("secret"));

  const { job } = store.createJob({ mode: "image", prompt: "media test" });
  store.updateJob({
    jobId: job.id,
    status: "completed",
    outputPaths: [smallImg, bigImg, smallVid, bigVid],
  });

  // Backwards-compatible string call
  const imgPreview = store.readRecordedMediaPreview(smallImg);
  assert.equal(imgPreview.previewable, true);
  assert.ok(imgPreview.dataUrl.startsWith("data:image/png;base64,"));
  assert.ok(!imgPreview.dataUrl.startsWith("file://"));

  // > 4 MiB image rejected for inline dataUrl
  const bigImgPreview = store.readRecordedMediaPreview({ path: bigImg });
  assert.equal(bigImgPreview.previewable, false);
  assert.equal(bigImgPreview.dataUrl, null);

  // Video default: metadata only, no inline dataUrl
  const vidMeta = store.readRecordedMediaPreview({ path: smallVid });
  assert.equal(vidMeta.previewable, false);
  assert.equal(vidMeta.dataUrl, null);
  assert.equal(vidMeta.mimeType, "video/mp4");

  // Video with includeVideoDataUrl: true <= 8 MiB
  const vidInline = store.readRecordedMediaPreview({ path: smallVid, includeVideoDataUrl: true });
  assert.equal(vidInline.previewable, true);
  assert.ok(vidInline.dataUrl.startsWith("data:video/mp4;base64,"));

  // Video > 8 MiB even with includeVideoDataUrl: true
  const bigVidPreview = store.readRecordedMediaPreview({ path: bigVid, includeVideoDataUrl: true });
  assert.equal(bigVidPreview.previewable, false);
  assert.equal(bigVidPreview.dataUrl, null);

  // Non-recorded & traversal attempts rejected
  assert.throws(
    () => store.readRecordedMediaPreview({ path: unrecordedImg }),
    (err) => err.code === "ACCESS_DENIED"
  );
  assert.throws(
    () => store.readRecordedMediaPreview({ path: path.join(outputsDir, "..", "state.json") }),
    (err) => err.code === "ACCESS_DENIED"
  );
  assert.throws(
    () => store.readRecordedMediaPreview({ path: "/etc/passwd" }),
    (err) => err.code === "ACCESS_DENIED"
  );
});

test("saveMediaCopy validates recorded outputs, handles collisions, and supports Downloads + exports fallback", (t) => {
  const dir = makeTempDir();
  const fakeHome = makeTempDir("flow-home-");
  const origHome = process.env.HOME;
  const origUserProfile = process.env.USERPROFILE;
  t.after(() => {
    if (origHome === undefined) delete process.env.HOME;
    else process.env.HOME = origHome;
    if (origUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = origUserProfile;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  });

  const store = new FlowStore(dir);
  const src = path.join(dir, "outputs", "render.png");
  const unrecorded = path.join(dir, "outputs", "other.png");
  fs.writeFileSync(src, Buffer.from("png-bytes"));
  fs.writeFileSync(unrecorded, Buffer.from("secret"));

  const { job } = store.createJob({ mode: "image", prompt: "copy test" });
  store.updateJob({ jobId: job.id, status: "completed", outputPaths: [src] });

  // Reject unrecorded & traversal
  assert.throws(
    () => store.saveMediaCopy({ sourcePath: unrecorded }),
    (err) => err.code === "ACCESS_DENIED"
  );
  assert.throws(
    () => store.saveMediaCopy({ sourcePath: path.join(dir, "outputs", "..", "state.json") }),
    (err) => err.code === "ACCESS_DENIED"
  );

  // Default target -> ~/Downloads with collision suffix
  process.env.HOME = fakeHome;
  process.env.USERPROFILE = fakeHome;
  const firstCopy = store.saveMediaCopy({ sourcePath: src });
  assert.equal(firstCopy.ok, true);
  assert.equal(firstCopy.savedPath, path.join(fakeHome, "Downloads", "render.png"));
  assert.equal(fs.readFileSync(firstCopy.savedPath, "utf8"), "png-bytes");

  const secondCopy = store.saveMediaCopy({ sourcePath: src });
  assert.equal(secondCopy.ok, true);
  assert.notEqual(secondCopy.savedPath, firstCopy.savedPath);
  assert.match(path.basename(secondCopy.savedPath), /^render-\d+.*\.png$/);
  assert.equal(fs.readFileSync(secondCopy.savedPath, "utf8"), "png-bytes");

  // Explicit targetPath
  const customDest = path.join(dir, "custom-copy", "my-art.png");
  const thirdCopy = store.saveMediaCopy({ sourcePath: src, targetPath: customDest });
  assert.equal(thirdCopy.savedPath, customDest);
  assert.equal(fs.existsSync(customDest), true);

  // Fallback to <dataDir>/exports when ~/Downloads cannot be created (HOME is a regular file)
  const fileAsHome = path.join(dir, "not-a-dir-home");
  fs.writeFileSync(fileAsHome, "block");
  process.env.HOME = fileAsHome;
  process.env.USERPROFILE = fileAsHome;
  const fallbackCopy = store.saveMediaCopy({ sourcePath: src });
  assert.equal(fallbackCopy.ok, true);
  assert.equal(fallbackCopy.savedPath, path.join(dir, "exports", "render.png"));
  assert.equal(fs.readFileSync(fallbackCopy.savedPath, "utf8"), "png-bytes");
});

test("guessMimeType maps supported media extensions cleanly", () => {
  assert.equal(guessMimeType("a.png"), "image/png");
  assert.equal(guessMimeType("a.JPEG"), "image/jpeg");
  assert.equal(guessMimeType("a.webp"), "image/webp");
  assert.equal(guessMimeType("a.mp4"), "video/mp4");
  assert.equal(guessMimeType("a.unknown"), "application/octet-stream");
});

test("deleteMedia removes output records, cleans empty completed jobs, handles missing files, and respects cross-job references", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const outputsDir = path.join(dir, "outputs");
  const img1 = path.join(outputsDir, "img1.png");
  const img2 = path.join(outputsDir, "img2.png");
  const shared = path.join(outputsDir, "shared.png");
  const missing = path.join(outputsDir, "missing.png");
  const externalSecret = path.join(dir, "external.png");
  const symlinkOut = path.join(outputsDir, "sym.png");

  fs.writeFileSync(img1, Buffer.from("img1"));
  fs.writeFileSync(img2, Buffer.from("img2"));
  fs.writeFileSync(shared, Buffer.from("shared"));
  fs.writeFileSync(missing, Buffer.from("temp"));
  fs.writeFileSync(externalSecret, Buffer.from("keep-me"));
  fs.symlinkSync(externalSecret, symlinkOut);

  // Job A: 2 outputs
  const { job: jobA } = store.createJob({ mode: "image", prompt: "multi" });
  store.updateJob({ jobId: jobA.id, status: "completed", outputPaths: [img1, img2] });

  // Delete img1 only -> jobA remains with img2
  const res1 = store.deleteMedia({ path: img1, jobId: jobA.id });
  assert.equal(res1.ok, true);
  assert.equal(res1.deleted, true);
  assert.equal(res1.deletedFile, true);
  assert.equal(res1.removedJob, false);
  assert.equal(fs.existsSync(img1), false);
  assert.equal(fs.existsSync(img2), true);
  assert.equal(store.getJob(jobA.id).outputs.length, 1);

  // Delete img2 with deleteFile: false -> jobA removed, img2 kept on disk
  const res2 = store.deleteMedia({ path: img2, jobId: jobA.id, deleteFile: false });
  assert.equal(res2.deletedFile, false);
  assert.equal(res2.removedJob, true);
  assert.equal(store.getJob(jobA.id), null);
  assert.equal(fs.existsSync(img2), true);

  // Missing file on disk -> DB cleaned cleanly without NOT_FOUND throw
  const { job: jobMissing } = store.createJob({ mode: "image", prompt: "stale" });
  store.updateJob({ jobId: jobMissing.id, status: "completed", outputPaths: [missing] });
  fs.unlinkSync(missing);
  const resMissing = store.deleteMedia({ path: missing, jobId: jobMissing.id });
  assert.equal(resMissing.ok, true);
  assert.equal(resMissing.deleted, true);
  assert.equal(resMissing.deletedFile, false);
  assert.equal(resMissing.removedJob, true);
  assert.equal(store.getJob(jobMissing.id), null);

  // Cross-job reference counting
  const { job: jobShared1 } = store.createJob({ mode: "image", prompt: "shared 1" });
  const { job: jobShared2 } = store.createJob({ mode: "image", prompt: "shared 2" });
  store.updateJob({ jobId: jobShared1.id, status: "completed", outputPaths: [shared] });
  store.updateJob({ jobId: jobShared2.id, status: "completed", outputPaths: [shared] });

  const resShared1 = store.deleteMedia({ path: shared, jobId: jobShared1.id });
  assert.equal(resShared1.removedJob, true);
  assert.equal(resShared1.deletedFile, false);
  assert.equal(fs.existsSync(shared), true);

  const resShared2 = store.deleteMedia({ path: shared, jobId: jobShared2.id });
  assert.equal(resShared2.removedJob, true);
  assert.equal(resShared2.deletedFile, true);
  assert.equal(fs.existsSync(shared), false);

  // Symlink output is never unlinked (lstat.isFile() is false)
  const { job: jobSym } = store.createJob({ mode: "image", prompt: "symlink" });
  store.updateJob({ jobId: jobSym.id, status: "completed", outputPaths: [symlinkOut] });
  const resSym = store.deleteMedia({ path: symlinkOut, jobId: jobSym.id });
  assert.equal(resSym.deleted, true);
  assert.equal(resSym.deletedFile, false);
  assert.equal(resSym.removedJob, true);
  assert.equal(fs.existsSync(externalSecret), true);

  // Error envelopes
  const { job: jobOther } = store.createJob({ mode: "image", prompt: "other" });
  store.updateJob({ jobId: jobOther.id, status: "completed", outputPaths: [img2] });

  assert.throws(
    () => store.deleteMedia({ path: img2, jobId: "no_such_job" }),
    (err) => err instanceof FlowStoreError && err.code === "NOT_FOUND"
  );
  assert.throws(
    () => store.deleteMedia({ path: externalSecret, jobId: jobOther.id }),
    (err) => err instanceof FlowStoreError && err.code === "ACCESS_DENIED"
  );
  assert.throws(
    () => store.deleteMedia({ path: "/etc/passwd" }),
    (err) => err instanceof FlowStoreError && err.code === "ACCESS_DENIED"
  );
  assert.throws(
    () => store.deleteMedia({ path: "" }),
    (err) => err instanceof FlowStoreError && err.code === "ACCESS_DENIED"
  );
});

test("deleteJob supports optional deleteFiles with cross-job reference counting", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const outputsDir = path.join(dir, "outputs");
  const fileKeep = path.join(outputsDir, "keep.png");
  const fileUnique = path.join(outputsDir, "unique.png");
  const fileShared = path.join(outputsDir, "shared.png");
  fs.writeFileSync(fileKeep, Buffer.from("keep"));
  fs.writeFileSync(fileUnique, Buffer.from("unique"));
  fs.writeFileSync(fileShared, Buffer.from("shared"));

  const { job: jKeep } = store.createJob({ mode: "image", prompt: "keep" });
  store.updateJob({ jobId: jKeep.id, status: "completed", outputPaths: [fileKeep] });
  const delDefault = store.deleteJob(jKeep.id);
  assert.equal(delDefault.deleted, true);
  assert.equal(fs.existsSync(fileKeep), true);

  const { job: j1 } = store.createJob({ mode: "image", prompt: "j1" });
  const { job: j2 } = store.createJob({ mode: "image", prompt: "j2" });
  store.updateJob({ jobId: j1.id, status: "completed", outputPaths: [fileUnique, fileShared] });
  store.updateJob({ jobId: j2.id, status: "completed", outputPaths: [fileShared] });

  const delJ1 = store.deleteJob(j1.id, { deleteFiles: true });
  assert.equal(delJ1.deleted, true);
  assert.equal(fs.existsSync(fileUnique), false);
  assert.equal(fs.existsSync(fileShared), true);

  const delJ2 = store.deleteJob(j2.id, { deleteFiles: true });
  assert.equal(delJ2.deleted, true);
  assert.equal(fs.existsSync(fileShared), false);
});

test("saveUploadedReference validates payloads, extensions, sizes, and prevents traversal", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const sampleBytes = Buffer.from("fake-png-binary-payload");
  const sampleB64 = sampleBytes.toString("base64");

  // Raw base64 with explicit extension
  const up1 = store.saveUploadedReference({
    filename: "hero image (1).png",
    dataBase64: sampleB64,
  });
  assert.equal(up1.ok, true);
  assert.ok(up1.path.startsWith(path.join(dir, "uploads") + path.sep));
  assert.equal(up1.mimeType, "image/png");
  assert.equal(up1.bytes, sampleBytes.length);
  assert.deepEqual(fs.readFileSync(up1.path), sampleBytes);

  // Validated as reference path
  const validated = validateMediaInputPaths({ referenceImagePaths: [up1.path] });
  assert.deepEqual(validated.referenceImagePaths, [up1.path]);

  // Data URL with whitespace & traversal filename -> sanitized inside uploads/
  const up2 = store.saveUploadedReference({
    filename: "../../../etc/passwd.JPG",
    dataBase64: `data:image/jpeg;base64, ${sampleB64.slice(0, 8)}\n${sampleB64.slice(8)}`,
  });
  assert.ok(up2.path.startsWith(path.join(dir, "uploads") + path.sep));
  assert.equal(path.dirname(up2.path), path.join(dir, "uploads"));
  assert.equal(up2.mimeType, "image/jpeg");

  // Missing extension falls back to mimeType
  const up3 = store.saveUploadedReference({
    filename: "pasted-blob",
    mimeType: "image/webp",
    dataBase64: sampleB64,
  });
  assert.ok(up3.path.endsWith(".webp"));
  assert.equal(up3.mimeType, "image/webp");

  // Explicit unsupported extension must NOT fall back to mimeType
  assert.throws(
    () =>
      store.saveUploadedReference({
        filename: "photo.bmp",
        mimeType: "image/png",
        dataBase64: sampleB64,
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // No extension and unsupported/missing mimeType rejected
  assert.throws(
    () =>
      store.saveUploadedReference({
        filename: "blob",
        mimeType: "application/octet-stream",
        dataBase64: sampleB64,
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Invalid base64 syntax & empty payload rejected
  for (const bad of ["", "   ", "not-valid-b64!", "ab", "====", "data:image/png;base64,"]) {
    assert.throws(
      () => store.saveUploadedReference({ filename: "a.png", dataBase64: bad }),
      (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
    );
  }

  // Over-length base64 string guard (> 14 MiB chars)
  const hugeString = "A".repeat(14 * 1024 * 1024 + 4);
  assert.throws(
    () => store.saveUploadedReference({ filename: "huge.png", dataBase64: hugeString }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Decoded > 10 MiB rejected (10 MiB + 1 byte = 10,485,761 bytes -> 13,981,016 base64 chars < 14 MiB)
  const over10MiBB64 = Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64");
  assert.throws(
    () => store.saveUploadedReference({ filename: "over10m.png", dataBase64: over10MiBB64 }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Subtitle upload validation: subtitleOnly rejects images, enforces UTF-8, rejects null bytes, empty text, and > SUBTITLE_MAX_BYTES
  const validSrtB64 = Buffer.from("1\n00:00:00,000 --> 00:00:02,000\n你好世界\n", "utf8").toString("base64");
  const upSub = store.saveUploadedReference({
    filename: "dialogue.srt",
    dataBase64: validSrtB64,
    allowSubtitle: true,
    subtitleOnly: true,
  });
  assert.equal(upSub.ok, true);
  assert.ok(upSub.path.endsWith(".srt"));

  // Image rejected when subtitleOnly: true
  assert.throws(
    () =>
      store.saveUploadedReference({
        filename: "pic.png",
        dataBase64: sampleB64,
        allowSubtitle: true,
        subtitleOnly: true,
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Binary null-byte garbage .srt rejected
  const nullByteSrtB64 = Buffer.from([0x31, 0x0a, 0x00, 0x41, 0x42]).toString("base64");
  assert.throws(
    () =>
      store.saveUploadedReference({
        filename: "nulls.srt",
        dataBase64: nullByteSrtB64,
        allowSubtitle: true,
        subtitleOnly: true,
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Invalid UTF-8 byte sequence .srt rejected
  const invalidUtf8B64 = Buffer.from([0xff, 0xfe, 0x80, 0x81]).toString("base64");
  assert.throws(
    () =>
      store.saveUploadedReference({
        filename: "badutf8.srt",
        dataBase64: invalidUtf8B64,
        allowSubtitle: true,
        subtitleOnly: true,
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Whitespace-only .srt rejected
  const blankSrtB64 = Buffer.from("   \r\n\t  ", "utf8").toString("base64");
  assert.throws(
    () =>
      store.saveUploadedReference({
        filename: "blank.srt",
        dataBase64: blankSrtB64,
        allowSubtitle: true,
        subtitleOnly: true,
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  // Oversized .srt (> SUBTITLE_MAX_BYTES) rejected
  const hugeSrtB64 = Buffer.alloc(SUBTITLE_MAX_BYTES + 1, 0x41).toString("base64");
  assert.throws(
    () =>
      store.saveUploadedReference({
        filename: "huge.srt",
        dataBase64: hugeSrtB64,
        allowSubtitle: true,
        subtitleOnly: true,
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
});

test("FlowStore.selectProject creates projects and updates existing project title when explicit non-empty title is provided", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);

  const s1 = store.selectProject("proj_alpha", "Initial Alpha");
  assert.equal(s1.account.activeProjectId, "proj_alpha");
  assert.equal(s1.account.activeProjectTitle, "Initial Alpha");
  assert.deepEqual(s1.account.projects, [{ id: "proj_alpha", title: "Initial Alpha" }]);

  // Empty title preserves existing title
  const s2 = store.selectProject("proj_alpha", "");
  assert.equal(s2.account.activeProjectTitle, "Initial Alpha");
  assert.deepEqual(s2.account.projects, [{ id: "proj_alpha", title: "Initial Alpha" }]);

  // Explicit non-empty title updates existing project entry and activeProjectTitle
  const s3 = store.selectProject("proj_alpha", "Renamed Alpha");
  assert.equal(s3.account.activeProjectTitle, "Renamed Alpha");
  assert.deepEqual(s3.account.projects, [{ id: "proj_alpha", title: "Renamed Alpha" }]);

  assert.throws(
    () => store.selectProject("   ", "No ID"),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
});

test("FlowStore.attachJobMediaId backfills IDs and deleteMedia keeps mediaIds aligned with outputs", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  const f1 = path.join(dir, "outputs", "out1.png");
  const f2 = path.join(dir, "outputs", "out2.png");
  fs.mkdirSync(path.dirname(f1), { recursive: true });
  fs.writeFileSync(f1, Buffer.from("img1"));
  fs.writeFileSync(f2, Buffer.from("img2"));

  const { job } = store.createJob({ mode: "image", prompt: "dual", count: 2 });
  store.updateJob({ jobId: job.id, status: "completed", outputPaths: [f1, f2] });

  assert.equal(store.attachJobMediaId(job.id, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", 0), true);
  assert.equal(store.attachJobMediaId(job.id, "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", 1), true);
  assert.deepEqual(store.getJob(job.id).mediaIds, [
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
  ]);

  store.deleteMedia({ path: f1, jobId: job.id, deleteFile: true });
  const remaining = store.getJob(job.id);
  assert.equal(remaining.outputs.length, 1);
  assert.deepEqual(remaining.mediaIds, ["bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"]);
});

test("FlowStore settings chromeExecutablePath defaults empty, sanitizes quotes/control chars, clamps length, and persists", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  assert.equal(store.getState().settings.chromeExecutablePath, "");

  store.updateSettings({
    chromeExecutablePath: '  "D:\\Portable\u0000Chrome\\chrome.exe"  ',
  });
  assert.equal(store.getState().settings.chromeExecutablePath, "D:\\PortableChrome\\chrome.exe");

  // Reload from disk to confirm persistence
  const reloaded = new FlowStore(dir);
  assert.equal(reloaded.getState().settings.chromeExecutablePath, "D:\\PortableChrome\\chrome.exe");

  // Clamp max length to 1024
  const longPath = "C:\\" + "a".repeat(1200);
  reloaded.updateSettings({ chromeExecutablePath: longPath });
  assert.equal(reloaded.getState().settings.chromeExecutablePath.length, 1024);

  // Clearing persists empty string
  reloaded.updateSettings({ chromeExecutablePath: "   " });
  assert.equal(new FlowStore(dir).getState().settings.chromeExecutablePath, "");
});

test("FlowStore settings compressLargeReferenceImages defaults true, migrates legacy state, toggles, and persists", (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(dir);
  assert.equal(store.getState().settings.compressLargeReferenceImages, true);

  store.updateSettings({ compressLargeReferenceImages: false });
  assert.equal(store.getState().settings.compressLargeReferenceImages, false);

  const reloadedFalse = new FlowStore(dir);
  assert.equal(reloadedFalse.getState().settings.compressLargeReferenceImages, false);

  reloadedFalse.updateSettings({ compressLargeReferenceImages: true });
  assert.equal(new FlowStore(dir).getState().settings.compressLargeReferenceImages, true);

  // Legacy state.json missing compressLargeReferenceImages should default to true
  const statePath = path.join(dir, "state.json");
  const raw = JSON.parse(fs.readFileSync(statePath, "utf8"));
  delete raw.settings.compressLargeReferenceImages;
  fs.writeFileSync(statePath, JSON.stringify(raw, null, 2), "utf8");
  assert.equal(new FlowStore(dir).getState().settings.compressLargeReferenceImages, true);
});
