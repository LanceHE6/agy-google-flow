import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
  concatVideos,
  detectSceneCuts,
  muxOriginalAudio,
  parseSceneCutsFromFfmpegStderr,
  planVideoSegments,
  probeVideoMeta,
  resolveFfmpegBinary,
  sliceVideoSegment,
  trimVideoHead,
} from "../server/video-concat.mjs";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "flow-video-seg-"));
}

test("planVideoSegments respects scene cuts, evenly subdivides long shots, and avoids tiny tails", () => {
  // Short clip without scene cuts -> single segment
  const shortSegs = planVideoSegments({ durationSec: 10.0, sceneCuts: [], maxSegmentSec: 12 });
  assert.equal(shortSegs.length, 1);
  assert.deepEqual(shortSegs[0], {
    index: 0,
    startSec: 0,
    endSec: 10,
    durationSec: 10,
    isSceneCutStart: false,
    isLowMotionCut: false,
  });

  // 97.6s Chika-dance-like structure: intro cuts at 4.5s, 9.2s, 15.0s, then 73s continuous shot to 88.0s, then outro
  const danceSegs = planVideoSegments({
    durationSec: 97.6,
    sceneCuts: [0.4, 4.5, 4.9, 9.2, 15.0, 88.0, 97.1],
    maxSegmentSec: 12,
    minSegmentSec: 1.5,
  });
  // Verify exact coverage with zero gaps or overlaps
  assert.equal(danceSegs[0].startSec, 0);
  assert.equal(danceSegs[danceSegs.length - 1].endSec, 97.6);
  for (let i = 0; i < danceSegs.length; i += 1) {
    assert.equal(danceSegs[i].index, i);
    assert.ok(danceSegs[i].durationSec <= 12.25, `segment ${i} too long: ${danceSegs[i].durationSec}`);
    assert.ok(danceSegs[i].durationSec >= 1.5, `segment ${i} too short: ${danceSegs[i].durationSec}`);
    if (i > 0) {
      assert.ok(Math.abs(danceSegs[i].startSec - danceSegs[i - 1].endSec) < 0.002);
    }
  }
  // Never crosses real scene cuts (4.5, 9.2, 15.0, 88.0)
  const starts = new Set(danceSegs.map((s) => s.startSec));
  for (const cut of [4.5, 9.2, 15.0, 88.0]) {
    assert.ok(starts.has(cut), `Expected segment boundary at scene cut ${cut}s`);
  }
  // 73s shot (15.0 -> 88.0) subdivided evenly into 7 parts (~10.43s each), no tiny tail
  const middleShotSegs = danceSegs.filter((s) => s.startSec >= 15.0 && s.endSec <= 88.0);
  assert.equal(middleShotSegs.length, 7);
  // maxSegmentSec=15 must never produce a single segment > 15.0s (241-frame Colab ceiling)
  const cap15Segs = planVideoSegments({ durationSec: 15.2, sceneCuts: [], maxSegmentSec: 15 });
  assert.equal(cap15Segs.length, 2);
  for (const s of cap15Segs) {
    assert.ok(s.durationSec <= 15.0, `Expected <=15.0s, got ${s.durationSec}`);
  }
});

test("parseSceneCutsFromFfmpegStderr extracts pts_time timestamps accurately", () => {
  const sample = [
    "[Parsed_showinfo_1 @ 0x1] n:   0 pts:  96000 pts_time:4.000   duration: 1001",
    "[Parsed_showinfo_1 @ 0x1] n:   1 pts: 216000 pts_time:9.250   duration: 1001",
  ].join("\n");
  assert.deepEqual(parseSceneCutsFromFfmpegStderr(sample), [4, 9.25]);
});

test("detectSceneCuts, sliceVideoSegment, concatVideos, and muxOriginalAudio work end-to-end with real ffmpeg", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const ffmpegBin = resolveFfmpegBinary();
  const srcVideo = path.join(dir, "scene_audio_src.mp4");

  // Generate 6s synthetic video with a hard color cut at t=3.0s (red -> blue) + sine audio track
  execFileSync(
    ffmpegBin,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=red:s=320x240:r=24:d=3",
      "-f",
      "lavfi",
      "-i",
      "color=c=blue:s=320x240:r=24:d=3",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=44100:duration=6",
      "-filter_complex",
      "[0:v][1:v]concat=n=2:v=1:a=0[v]",
      "-map",
      "[v]",
      "-map",
      "2:a:0",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "96k",
      "-shortest",
      srcVideo,
    ],
    { timeout: 30000 }
  );

  const detected = await detectSceneCuts({
    inputPath: srcVideo,
    threshold: 0.3,
    minSegmentSec: 1.5,
  });
  assert.ok(detected.duration >= 5.5 && detected.duration <= 6.5, `Unexpected duration ${detected.duration}`);
  assert.equal(detected.hasAudio, true);
  assert.ok(
    detected.sceneCuts.some((tCut) => Math.abs(tCut - 3.0) <= 0.2),
    `Expected scene cut near 3.0s, got ${JSON.stringify(detected.sceneCuts)}`
  );

  const segs = planVideoSegments({
    durationSec: detected.duration,
    sceneCuts: detected.sceneCuts,
    maxSegmentSec: 12,
    minSegmentSec: 1.5,
  });
  assert.equal(segs.length, 2);

  const slicePaths = [];
  for (const s of segs) {
    const outSlice = path.join(dir, `slice_${s.index}.mp4`);
    await sliceVideoSegment({
      inputPath: srcVideo,
      outputPath: outSlice,
      startSec: s.startSec,
      durationSec: s.durationSec,
      targetResolution: "480p",
      maxFps: 16,
      includeAudio: false,
    });
    const m = await probeVideoMeta(outSlice);
    assert.equal(m.hasAudio, false);
    slicePaths.push(outSlice);
  }

  const stitched = path.join(dir, "stitched.mp4");
  const concatRes = await concatVideos({
    videoPaths: slicePaths,
    outputPath: stitched,
    transition: "none",
    muteOriginalAudio: true,
  });
  // P1-2 regression: muteOriginalAudio=true MUST use lossless stream copy and preserve 16fps (never force 30fps)
  assert.equal(concatRes.engine, "ffmpeg-copy");
  const stitchedBefore = await probeVideoMeta(stitched);
  assert.equal(stitchedBefore.hasAudio, false);
  assert.ok(
    stitchedBefore.fps && Math.abs(stitchedBefore.fps - 16) < 0.2,
    `Expected lossless 16fps preserved for downstream RIFE, got ${stitchedBefore.fps}`
  );

  const muxRes = await muxOriginalAudio({
    videoPath: stitched,
    audioSourcePath: srcVideo,
    outputPath: stitched,
  });
  assert.equal(muxRes.audioMuxed, true);
  const stitchedAfter = await probeVideoMeta(stitched);
  assert.equal(stitchedAfter.hasAudio, true);
  assert.ok(stitchedAfter.fps && Math.abs(stitchedAfter.fps - 16) < 0.2);

  // Silent source video safely skips muxing; empty paths reject cleanly
  const silentMux = await muxOriginalAudio({
    videoPath: stitched,
    audioSourcePath: slicePaths[0],
    outputPath: stitched,
  });
  assert.equal(silentMux.audioMuxed, false);
  await assert.rejects(
    () => muxOriginalAudio({ videoPath: "", audioSourcePath: srcVideo }),
    /INVALID_ARGUMENT|有效的视频路径/
  );

  // P0 + P1-2 regression:
  // 1) outputPath WITHOUT .mp4 suffix (e.g. .trim_abc123) must succeed via explicit `-f mp4`
  // 2) non-multiple-of-1/16s overlaps (0.2, 0.4, 0.5, 0.7s) must preserve exact 48 frames (3.0s @ 16fps) with zero drift
  for (const ov of [0.2, 0.4, 0.5, 0.7]) {
    const ovIn = path.join(dir, `ov_in_${String(ov).replace(".", "_")}.mp4`);
    const totalFrames = Math.round((3.0 + ov) * 16);
    execFileSync(
      ffmpegBin,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        `color=c=blue:s=320x240:r=16`,
        "-frames:v",
        String(totalFrames),
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-video_track_timescale",
        "16384",
        ovIn,
      ],
      { timeout: 30000 }
    );
    const noExtOut = path.join(dir, `seg_ov_${String(ov).replace(".", "_")}.mp4.trim_abc123`);
    const trimRes = await trimVideoHead({
      inputPath: ovIn,
      outputPath: noExtOut,
      trimStartSec: ov,
      targetDurationSec: 3.0,
    });
    assert.equal(trimRes.targetFrames, 48);
    const trimmedMeta = await probeVideoMeta(noExtOut);
    assert.ok(trimmedMeta.fps && Math.abs(trimmedMeta.fps - 16) < 0.2, `Expected 16fps for ov=${ov}, got ${trimmedMeta.fps}`);
    assert.ok(
      trimmedMeta.duration >= 2.95 && trimmedMeta.duration <= 3.05,
      `Expected exact 3.0s (48 frames) for ov=${ov}, got ${trimmedMeta.duration}`
    );
    if (ov === 0.5) {
      const seamConcat = path.join(dir, "seam_concat.mp4");
      const seamRes = await concatVideos({
        videoPaths: [slicePaths[0], noExtOut],
        outputPath: seamConcat,
        transition: "none",
        muteOriginalAudio: true,
      });
      assert.equal(seamRes.engine, "ffmpeg-copy");
    }
  }
});
