import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { FlowStoreError } from "../server/store.mjs";
import {
  buildConcatFilterComplex,
  concatVideos,
  parseVideoMetaFromFfmpegStderr,
  resolveFfmpegBinary,
} from "../server/video-concat.mjs";

function makeTempDir(prefix = "flow-concat-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function getAvailableFfmpeg() {
  const bin = resolveFfmpegBinary();
  try {
    execFileSync(bin, ["-version"], { stdio: "ignore", timeout: 5000 });
    return bin;
  } catch {
    return null;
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

test("parseVideoMetaFromFfmpegStderr extracts duration, resolution, codec, pixel format, and audio", () => {
  const sample = [
    "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'clip.mp4':",
    "  Duration: 00:00:08.24, start: 0.000000, bitrate: 1450 kb/s",
    "  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1280x720 [SAR 1:1 DAR 16:9], 1320 kb/s, 24 fps",
    "  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 128 kb/s",
  ].join("\n");
  const meta = parseVideoMetaFromFfmpegStderr(sample);
  assert.equal(meta.probed, true);
  assert.equal(meta.duration, 8.24);
  assert.equal(meta.width, 1280);
  assert.equal(meta.height, 720);
  assert.equal(meta.codec, "h264");
  assert.equal(meta.pixFmt, "yuv420p");
  assert.equal(meta.hasAudio, true);
});

test("concatVideos integrates with bundled/system ffmpeg (hard cut, fade & fadeblack transitions)", async (t) => {
  const ffmpegBin = getAvailableFfmpeg();
  if (!ffmpegBin) {
    t.skip("neither bundled ffmpeg-static nor system ffmpeg is available");
    return;
  }

  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clip1 = path.join(dir, "clip1.mp4");
  const clip2 = path.join(dir, "clip2.mp4");
  execFileSync(
    ffmpegBin,
    ["-y", "-f", "lavfi", "-i", "color=c=red:s=320x180:d=1:r=24", "-c:v", "libx264", "-pix_fmt", "yuv420p", clip1],
    { stdio: "ignore", timeout: 20000 }
  );
  execFileSync(
    ffmpegBin,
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

  const outBlack = path.join(dir, "merged_black.mp4");
  const blackRes = await concatVideos({
    videoPaths: [clip1, clip2],
    outputPath: outBlack,
    transition: "fadeblack",
    transitionDuration: 0.3,
  });
  assert.equal(blackRes.transition, "fadeblack");
  assert.equal(blackRes.engine, "ffmpeg-fadeblack");
  assert.ok(fs.statSync(outBlack).size > 1000);

  // Mix a generated BGM audio track with fade-out onto concatenated clips
  const bgmWav = path.join(dir, "bgm.wav");
  execFileSync(
    ffmpegBin,
    ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:a", "pcm_s16le", bgmWav],
    { stdio: "ignore", timeout: 20000 }
  );
  const outBgm = path.join(dir, "merged_bgm.mp4");
  const bgmRes = await concatVideos({
    videoPaths: [clip1, clip2],
    outputPath: outBgm,
    transition: "fade",
    transitionDuration: 0.3,
    bgmPath: bgmWav,
    bgmVolume: 0.4,
    muteOriginalAudio: false,
    bgmFadeOut: 0.5,
  });
  assert.equal(bgmRes.clipCount, 2);
  assert.ok(fs.statSync(outBgm).size > 2000);
});
