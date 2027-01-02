import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";

import { FlowBrowserError } from "../server/browser.mjs";
import { FlowStoreError } from "../server/store.mjs";
import {
  extractVideoFrame,
  extractVideoKeyframes,
  findLocalChromiumExecutable,
} from "../server/frame-extractor.mjs";
import { resolveFfmpegBinary } from "../server/video-concat.mjs";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Real 1.0s 32x32 VP8 WebM fixture (first 0.5s solid red #ff0000, last 0.5s solid blue #0000ff)
const TEST_WEBM_BASE64 =
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAMOEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEnTbuMU6uEHFO7a1OsggLm7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuMS4xMDBXQYxMYXZmNjEuMS4xMDBEiYhAj0AAAAAAABZUrmvMrgEAAAAAAABD14EBc8WIaAyTWMs1SJ6cgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QF9eEA4JSwgSC6gSCagQJVsIhVt4ECVbiBAhJUw2f6c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2MS4xLjEwMHNz1WPAi2PFiGgMk1jLNUieZ8igRaOHRU5DT0RFUkSHk0xhdmM2MS4zLjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z1QTrngQCjvoEAAIAQAwCdASogACAAAEcIhYWIhYSIAgICdaoD+AP6AghZDL0A/v1u8//jmTcwxP+Obf/xYTwOKMj/8VEAo5WBAGQAsQEAARAQABgAGFgv9AAIcACjlYEAyACxAQABEBAAGAAYWC/0AAhwAKOVgQEsALEBAAEQEAAYABhYL/QACHAAo5WBAZAAsQEAARAQABgAGFgv9AAIcACjvYEB9IDQAgCdASogACAAAEcIhYWIhYSIAgICdaoD+AIIIQg9AP7/TRL//FhX8WFfxYV/8WFf/PzO7cX85gCjlYECWACxAQABEBAAGAAYWC/0AAhwAKOVgQK8ALEBAAEQEAAYABhYL/QACHAAo5WBAyAAsQEAARAQABgAGFgv9AAIcACjlYEDhACxAQABEBAAGAAYWC/0AAhwABxTu2uju4+zgQC3iveBAfGCAabwgQO7kLOCAfS3iveBAfGCAabwgZ8=";

function makeTempDir(prefix = "flow-frame-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("extractVideoFrame validates videoPath and outputPath", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  await assert.rejects(
    () =>
      extractVideoFrame({
        videoPath: path.join(dir, "missing.mp4"),
        outputPath: path.join(dir, "out.png"),
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  const emptyVid = path.join(dir, "empty.mp4");
  fs.writeFileSync(emptyVid, Buffer.alloc(0));
  await assert.rejects(
    () =>
      extractVideoFrame({
        videoPath: emptyVid,
        outputPath: path.join(dir, "out.png"),
      }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );
});

test("extractVideoFrame primary ffmpeg path computes timestamps and writes output PNG", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const videoPath = path.join(dir, "sample.mp4");
  const outPath = path.join(dir, "frames", "out.png");
  fs.writeFileSync(videoPath, Buffer.from("fake-video"));

  const calls = [];
  const mockExecFile = (cmd, args, opts, cb) => {
    calls.push({ cmd, args });
    if (cmd === "ffmpeg" && args[0] === "-version") {
      cb(null, "ffmpeg version 7.0", "");
      return {};
    }
    if (cmd === "ffprobe") {
      cb(null, "10.000\n", "");
      return {};
    }
    if (cmd === "ffmpeg" && args.includes("-vframes")) {
      const targetOut = args[args.length - 1];
      fs.mkdirSync(path.dirname(targetOut), { recursive: true });
      fs.writeFileSync(targetOut, Buffer.concat([PNG_SIGNATURE, Buffer.from("mock-png")]));
      cb(null, "", "");
      return {};
    }
    cb(new Error(`Unexpected cmd: ${cmd}`), "", "");
    return {};
  };

  const resLast = await extractVideoFrame({
    videoPath,
    mode: "last",
    outputPath: outPath,
    execFileFn: mockExecFile,
  });
  assert.equal(resLast.method, "ffmpeg");
  assert.equal(resLast.outputPath, outPath);
  assert.equal(fs.existsSync(outPath), true);
  const ssIdx = calls[2].args.indexOf("-ss");
  assert.equal(calls[2].args[ssIdx + 1], "9.900");

  const resPct = await extractVideoFrame({
    videoPath,
    mode: "percent",
    percent: 25,
    outputPath: outPath,
    execFileFn: mockExecFile,
  });
  assert.equal(resPct.timestamp, 2.5);
});

test("extractVideoFrame falls back to real headless Chromium when ffmpeg returns ENOENT and extracts distinct first/last PNG frames", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const webmPath = path.join(dir, "fixture.webm");
  fs.writeFileSync(webmPath, Buffer.from(TEST_WEBM_BASE64, "base64"));

  const firstPng = path.join(dir, "workflow-frames", "first.png");
  const lastPng = path.join(dir, "workflow-frames", "last.png");
  const midPng = path.join(dir, "workflow-frames", "mid.png");

  const enoentExec = (cmd, args, opts, cb) => {
    const err = new Error(`spawn ${cmd} ENOENT`);
    err.code = "ENOENT";
    cb(err, "", "");
    return {};
  };

  const resFirst = await extractVideoFrame({
    videoPath: webmPath,
    mode: "first",
    outputPath: firstPng,
    execFileFn: enoentExec,
  });
  assert.equal(resFirst.method, "chromium");
  assert.equal(resFirst.width, 32);
  assert.equal(resFirst.height, 32);
  assert.ok(resFirst.duration >= 0.9 && resFirst.duration <= 1.2);
  const firstBuf = fs.readFileSync(firstPng);
  assert.ok(firstBuf.subarray(0, 8).equals(PNG_SIGNATURE));

  const resLast = await extractVideoFrame({
    videoPath: webmPath,
    mode: "last",
    outputPath: lastPng,
    execFileFn: enoentExec,
  });
  assert.equal(resLast.method, "chromium");
  const lastBuf = fs.readFileSync(lastPng);
  assert.ok(lastBuf.subarray(0, 8).equals(PNG_SIGNATURE));
  assert.notEqual(firstBuf.toString("base64"), lastBuf.toString("base64"));

  const resMid = await extractVideoFrame({
    videoPath: webmPath,
    mode: "percent",
    percent: 50,
    outputPath: midPng,
    execFileFn: enoentExec,
  });
  assert.equal(resMid.method, "chromium");
  assert.ok(fs.readFileSync(midPng).subarray(0, 8).equals(PNG_SIGNATURE));
});

test("extractVideoFrame uses browserMgr.runExclusive + ephemeral page when browserMgr is supplied without touching primary page", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const webmPath = path.join(dir, "fixture.webm");
  fs.writeFileSync(webmPath, Buffer.from(TEST_WEBM_BASE64, "base64"));
  const outPng = path.join(dir, "frames", "via-mgr.png");

  const executablePath = findLocalChromiumExecutable();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  t.after(() => browser.close().catch(() => {}));

  const context = await browser.newContext({ viewport: { width: 640, height: 480 } });
  const primaryPage = await context.newPage();
  await primaryPage.setContent("<h1>Primary Session</h1>");

  let exclusiveCount = 0;
  const fakeBrowserMgr = {
    page: primaryPage,
    async runExclusive(fn) {
      exclusiveCount += 1;
      return fn();
    },
    async ensureStarted() {
      return { context, page: primaryPage };
    },
  };

  const res = await extractVideoFrame({
    videoPath: webmPath,
    mode: "last",
    outputPath: outPng,
    browserMgr: fakeBrowserMgr,
    forceFallback: true,
  });

  assert.equal(exclusiveCount, 1);
  assert.equal(res.method, "chromium");
  assert.equal(primaryPage.isClosed(), false);
  assert.equal(context.pages().length, 1);
  assert.ok(fs.readFileSync(outPng).subarray(0, 8).equals(PNG_SIGNATURE));

  // LOGIN_WINDOW_OPEN error propagates cleanly
  const blockedMgr = {
    async runExclusive(fn) {
      return fn();
    },
    async ensureStarted() {
      const err = new Error("login window open");
      err.code = "LOGIN_WINDOW_OPEN";
      throw err;
    },
  };
  await assert.rejects(
    () =>
      extractVideoFrame({
        videoPath: webmPath,
        mode: "first",
        outputPath: outPng,
        browserMgr: blockedMgr,
        forceFallback: true,
      }),
    (err) => err instanceof FlowStoreError && err.code === "LOGIN_WINDOW_OPEN"
  );
});

test("extractVideoKeyframes batch-extracts PNG keyframes by count and explicit timestamps", async () => {
  const ffmpegBin = resolveFfmpegBinary();
  assert.ok(ffmpegBin, "ffmpeg-static or system ffmpeg must be available");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gf-kf-test-"));
  const videoPath = path.join(tmpDir, "dance.mp4");
  const outDir = path.join(tmpDir, "frames");
  try {
    execFileSync(
      ffmpegBin,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=3:size=320x180:rate=10",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        videoPath,
      ],
      { stdio: "pipe", timeout: 15000 }
    );

    const byCount = await extractVideoKeyframes({
      videoPath,
      count: 4,
      outputDir: outDir,
      prefix: "ref",
      ffmpegBin,
    });
    assert.equal(byCount.count, 4);
    assert.ok(byCount.duration >= 2.8);
    for (const f of byCount.frames) {
      assert.ok(fs.existsSync(f.path));
      assert.ok(fs.readFileSync(f.path).subarray(0, 8).equals(PNG_SIGNATURE));
    }

    const byTs = await extractVideoKeyframes({
      videoPath,
      timestamps: [0, 1.5, 99],
      outputDir: outDir,
      prefix: "ts",
      ffmpegBin,
    });
    assert.equal(byTs.count, 3);
    assert.equal(byTs.frames[0].timestampSec, 0);
    assert.equal(byTs.frames[1].timestampSec, 1.5);
    assert.ok(byTs.frames[2].timestampSec <= byTs.duration);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("findLocalChromiumExecutable rejects invalid customPath and wraps FlowBrowserError as FlowStoreError", () => {
  assert.throws(
    () => findLocalChromiumExecutable({ customPath: "/nonexistent/browser" }),
    (err) =>
      err instanceof FlowStoreError &&
      err.code === "BROWSER_NOT_FOUND" &&
      err.message.includes("/nonexistent/browser")
  );

  // Temporarily clear env & Playwright cache path to exercise the fallback wrapper path
  const prevEnv = {
    PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    GOOGLE_FLOW_CHROME_PATH: process.env.GOOGLE_FLOW_CHROME_PATH,
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
  };
  const emptyTmp = makeTempDir("flow-empty-cache-");
  try {
    delete process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    delete process.env.GOOGLE_FLOW_CHROME_PATH;
    process.env.PLAYWRIGHT_BROWSERS_PATH = emptyTmp;
    process.env.LOCALAPPDATA = emptyTmp;

    assert.throws(
      () =>
        findLocalChromiumExecutable({
          findChromeFn: () => {
            throw new FlowBrowserError("BROWSER_NOT_FOUND", "mock missing");
          },
        }),
      (err) =>
        err instanceof FlowStoreError &&
        err.code === "BROWSER_NOT_FOUND" &&
        err.message === "未找到可用的 Chrome/Chromium 可执行文件，无法执行视频截帧。"
    );
  } finally {
    fs.rmSync(emptyTmp, { recursive: true, force: true });
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
