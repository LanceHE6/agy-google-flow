import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { FlowStoreError } from "../server/store.mjs";
import { buildConcatFilterComplex, concatVideos } from "../server/video-concat.mjs";

function makeTempDir(prefix = "flow-concat-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function hasSystemFfmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

test("concatVideos validates input videoPaths and outputPath", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const v1 = path.join(dir, "v1.mp4");
  fs.writeFileSync(v1, "fake");

  await assert.rejects(
    () => concatVideos({ videoPaths: [v1], outputPath: path.join(dir, "out.mp4") }),
    (err) => err instanceof FlowStoreError && err.code === "INVALID_ARGUMENT"
  );

  await assert.rejects(
    () => concatVideos({ videoPaths: [v1, path.join(dir, "missing.mp4")], outputPath: path.join(dir, "out.mp4") }),
    (err) => err instanceof FlowStoreError && err.code === "NOT_FOUND"
  );
});

test("buildConcatFilterComplex builds normalized concat and xfade/acrossfade filter chains", () => {
  const metas = [
    { duration: 4.0, width: 1280, height: 720, hasAudio: true },
    { duration: 3.0, width: 1920, height: 1080, hasAudio: false },
    { duration: 5.0, width: 1280, height: 720, hasAudio: true },
  ];

  const hardCut = buildConcatFilterComplex(metas, { transition: "none", transitionDuration: 0.5 });
  assert.equal(hardCut.effectiveTransition, "none");
  assert.equal(hardCut.audioMap, "[aout]");
  assert.ok(hardCut.filterComplex.includes("anullsrc"));
  assert.ok(hardCut.filterComplex.includes("concat=n=3:v=1:a=1"));

  const fadePlan = buildConcatFilterComplex(metas, { transition: "fade", transitionDuration: 0.6 });
  assert.equal(fadePlan.effectiveTransition, "fade");
  assert.equal(fadePlan.effectiveDuration, 0.6);
  assert.ok(fadePlan.filterComplex.includes("xfade=transition=fade:duration=0.600:offset=3.400"));
  assert.ok(fadePlan.filterComplex.includes("xfade=transition=fade:duration=0.600:offset=5.800"));
  assert.ok(fadePlan.filterComplex.includes("acrossfade=d=0.600"));

  // Very short clip clamps transition duration to <= 40% of min duration
  const shortFade = buildConcatFilterComplex(
    [
      { duration: 1.0, width: 640, height: 360, hasAudio: false },
      { duration: 1.0, width: 640, height: 360, hasAudio: false },
    ],
    { transition: "fadeblack", transitionDuration: 1.5 }
  );
  assert.equal(shortFade.effectiveTransition, "fadeblack");
  assert.equal(shortFade.effectiveDuration, 0.4);
  assert.equal(shortFade.audioMap, null);
  assert.ok(shortFade.filterComplex.includes("xfade=transition=fadeblack:duration=0.400:offset=0.600"));
});

test("concatVideos reports FFMPEG_NOT_FOUND on ENOENT and falls back to re-encode when stream copy fails", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const v1 = path.join(dir, "a.mp4");
  const v2 = path.join(dir, "b.mp4");
  const out = path.join(dir, "out.mp4");
  fs.writeFileSync(v1, "mp4a");
  fs.writeFileSync(v2, "mp4b");

  // 1. Missing ffmpeg -> FFMPEG_NOT_FOUND
  await assert.rejects(
    () =>
      concatVideos({
        videoPaths: [v1, v2],
        outputPath: out,
        execFileFn: (_cmd, _args, _opts, cb) => {
          const err = new Error("spawn ffmpeg ENOENT");
          err.code = "ENOENT";
          cb(err, "", "");
        },
      }),
    (err) => err instanceof FlowStoreError && err.code === "FFMPEG_NOT_FOUND"
  );

  // 2. Stream copy fails -> falls back to normalized re-encode and succeeds
  const ffmpegCalls = [];
  const res = await concatVideos({
    videoPaths: [v1, v2],
    outputPath: out,
    transition: "none",
    execFileFn: (cmd, args, _opts, cb) => {
      if (cmd === "ffprobe") {
        cb(
          null,
          JSON.stringify({
            format: { duration: "2.0" },
            streams: [{ codec_type: "video", width: 1280, height: 720, codec_name: "h264", pix_fmt: "yuv420p" }],
          }),
          ""
        );
        return;
      }
      ffmpegCalls.push(args);
      if (args.includes("copy")) {
        const err = new Error("codec mismatch");
        err.stderr = "Non-monotonous DTS";
        cb(err, "", "Non-monotonous DTS");
        return;
      }
      fs.writeFileSync(out, Buffer.from("reencoded-mp4-bytes"));
      cb(null, "", "");
    },
  });

  assert.equal(ffmpegCalls.length, 2);
  assert.equal(res.engine, "ffmpeg-reencode");
  assert.equal(res.clipCount, 2);
  assert.equal(fs.existsSync(out), true);
});

test("concatVideos integrates with real ffmpeg when available (hard cut & fade transition)", async (t) => {
  if (!hasSystemFfmpeg()) {
    t.skip("system ffmpeg not installed in test environment");
    return;
  }

  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clip1 = path.join(dir, "clip1.mp4");
  const clip2 = path.join(dir, "clip2.mp4");
  execFileSync(
    "ffmpeg",
    ["-y", "-f", "lavfi", "-i", "color=c=red:s=320x180:d=1:r=24", "-c:v", "libx264", "-pix_fmt", "yuv420p", clip1],
    { stdio: "ignore", timeout: 20000 }
  );
  execFileSync(
    "ffmpeg",
    ["-y", "-f", "lavfi", "-i", "color=c=blue:s=320x180:d=1:r=24", "-c:v", "libx264", "-pix_fmt", "yuv420p", clip2],
    { stdio: "ignore", timeout: 20000 }
  );

  const outCut = path.join(dir, "merged_cut.mp4");
  const cutRes = await concatVideos({ videoPaths: [clip1, clip2], outputPath: outCut, transition: "none" });
  assert.equal(cutRes.clipCount, 2);
  assert.ok(fs.statSync(outCut).size > 1000);

  const outFade = path.join(dir, "merged_fade.mp4");
  const fadeRes = await concatVideos({
    videoPaths: [clip1, clip2],
    outputPath: outFade,
    transition: "fade",
    transitionDuration: 0.4,
  });
  assert.equal(fadeRes.transition, "fade");
  assert.equal(fadeRes.engine, "ffmpeg-fade");
  assert.ok(fs.statSync(outFade).size > 1000);
});
