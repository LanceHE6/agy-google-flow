import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { FlowStore } from "../server/store.mjs";
import { LocalMediaServer, getOrCreateVideoPosterDataUrl } from "../server/media-server.mjs";
import { resolveFfmpegBinary } from "../server/video-concat.mjs";
import { build as esbuild } from "esbuild";

function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("LocalMediaServer streams recorded media with 200/206/416/HEAD and enforces token + path security", async () => {
  const dataDir = mkTmpDir("gf-media-srv-");
  const store = new FlowStore(dataDir);
  const { job } = store.createJob({ mode: "video", prompt: "stream test" });

  const mediaFile = path.join(store.defaultOutputDir, "sample.mp4");
  const payload = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
  fs.writeFileSync(mediaFile, payload);
  store.updateJob({ jobId: job.id, status: "completed", outputPaths: [mediaFile] });

  const unrecordedFile = path.join(dataDir, "secret.txt");
  fs.writeFileSync(unrecordedFile, "top-secret");

  const mediaServer = new LocalMediaServer({ store });
  const origin = await mediaServer.start();
  try {
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const validUrl = mediaServer.buildMediaUrl(mediaFile);
    assert.ok(validUrl.startsWith(`${origin}/media?`));

    // Full GET 200
    const res200 = await fetch(validUrl);
    assert.equal(res200.status, 200);
    assert.equal(res200.headers.get("accept-ranges"), "bytes");
    assert.equal(res200.headers.get("content-type"), "video/mp4");
    assert.equal(res200.headers.get("content-length"), String(payload.length));
    assert.equal(await res200.text(), payload.toString("utf8"));

    // HEAD 200
    const resHead = await fetch(validUrl, { method: "HEAD" });
    assert.equal(resHead.status, 200);
    assert.equal(resHead.headers.get("content-length"), String(payload.length));
    assert.equal(await resHead.text(), "");

    // Byte Range 206
    const res206 = await fetch(validUrl, { headers: { Range: "bytes=10-15" } });
    assert.equal(res206.status, 206);
    assert.equal(res206.headers.get("content-range"), `bytes 10-15/${payload.length}`);
    assert.equal(res206.headers.get("content-length"), "6");
    assert.equal(await res206.text(), "ABCDEF");

    // Suffix Range 206
    const resSuffix = await fetch(validUrl, { headers: { Range: "bytes=-4" } });
    assert.equal(resSuffix.status, 206);
    assert.equal(await resSuffix.text(), "WXYZ");

    // Invalid Range 416
    const res416 = await fetch(validUrl, { headers: { Range: "bytes=999-1000" } });
    assert.equal(res416.status, 416);

    // Invalid/missing token -> 403
    const badTokenRes = await fetch(validUrl.replace(/token=[^&]+/, "token=wrong"));
    assert.equal(badTokenRes.status, 403);

    const noTokenRes = await fetch(`${origin}/media?path=${encodeURIComponent(mediaFile)}`);
    assert.equal(noTokenRes.status, 403);

    // Unrecorded file -> 403
    const unrecordedUrl = mediaServer.buildMediaUrl(unrecordedFile);
    const unrecordedRes = await fetch(unrecordedUrl);
    assert.equal(unrecordedRes.status, 403);

    // Disallowed method -> 405
    const postRes = await fetch(validUrl, { method: "POST" });
    assert.equal(postRes.status, 405);
  } finally {
    await mediaServer.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("getOrCreateVideoPosterDataUrl extracts lightweight cached JPEG poster via ffmpeg", async () => {
  const ffmpegBin = resolveFfmpegBinary();
  assert.ok(ffmpegBin, "bundled ffmpeg-static or system ffmpeg must be available");

  const tmpDir = mkTmpDir("gf-poster-");
  const videoPath = path.join(tmpDir, "clip.mp4");
  const thumbsDir = path.join(tmpDir, "thumbnails");
  try {
    execFileSync(
      ffmpegBin,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=blue:s=640x360:d=1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        videoPath,
      ],
      { stdio: "pipe", timeout: 15000 }
    );
    const stat = fs.statSync(videoPath);

    const poster1 = await getOrCreateVideoPosterDataUrl({
      realTarget: videoPath,
      stat,
      thumbnailsDir: thumbsDir,
      ffmpegBin,
    });
    assert.ok(poster1 && poster1.startsWith("data:image/jpeg;base64,"), "Must return JPEG data URL");
    assert.ok(poster1.length < 100 * 1024, "Poster thumbnail must stay lightweight (<100 KB)");

    // Second call must hit disk cache without invoking ffmpeg
    const poster2 = await getOrCreateVideoPosterDataUrl({
      realTarget: videoPath,
      stat,
      thumbnailsDir: thumbsDir,
      ffmpegBin: "/nonexistent/ffmpeg",
    });
    assert.equal(poster2, poster1, "Cached poster must be reused from disk");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("preview-cache LRU enforces image & video Base64 caps and releases video Base64 on close", async () => {
  const bundled = await esbuild({
    entryPoints: [path.resolve("ui/src/lib/preview-cache.ts")],
    bundle: true,
    format: "esm",
    write: false,
    platform: "neutral",
  });
  const code = bundled.outputFiles[0].text;
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
  const { setPreviewCacheEntry, releaseVideoDataUrls } = mod;

  // 1. Image LRU cap (max 3 for test) evicts oldest while preserving pinned path
  let cache = {};
  cache = setPreviewCacheEntry(cache, "/a.png", { previewable: true, dataUrl: "data:image/png;base64,AA==" }, { maxImageEntries: 3 });
  cache = setPreviewCacheEntry(cache, "/b.png", { previewable: true, dataUrl: "data:image/png;base64,BB==" }, { maxImageEntries: 3 });
  cache = setPreviewCacheEntry(cache, "/c.png", { previewable: true, dataUrl: "data:image/png;base64,CC==" }, { maxImageEntries: 3 });
  cache = setPreviewCacheEntry(
    cache,
    "/d.png",
    { previewable: true, dataUrl: "data:image/png;base64,DD==" },
    { maxImageEntries: 3, pinnedPaths: ["/a.png"] }
  );
  assert.ok(cache["/a.png"], "Pinned image must not be evicted");
  assert.equal(cache["/b.png"], undefined, "Oldest unpinned image must be evicted");
  assert.ok(cache["/c.png"] && cache["/d.png"]);

  // 2. Video Base64 cap (max 1) strips older video Base64 while preserving lightweight posterDataUrl & streamUrl
  let vCache = {};
  vCache = setPreviewCacheEntry(vCache, "/v1.mp4", {
    previewable: true,
    dataUrl: "data:video/mp4;base64,AAAA",
    posterDataUrl: "data:image/jpeg;base64,PP==",
    streamUrl: "http://127.0.0.1:9999/media?token=abc&path=%2Fv1.mp4",
  });
  vCache = setPreviewCacheEntry(vCache, "/v2.mp4", {
    previewable: true,
    dataUrl: "data:video/mp4;base64,BBBB",
    posterDataUrl: "data:image/jpeg;base64,QQ==",
  });
  assert.equal(vCache["/v1.mp4"].dataUrl, null, "Older video Base64 must be stripped");
  assert.equal(vCache["/v1.mp4"].posterDataUrl, "data:image/jpeg;base64,PP==", "Lightweight poster must remain");
  assert.equal(vCache["/v1.mp4"].previewable, true, "Entry with streamUrl stays previewable");
  assert.equal(vCache["/v2.mp4"].dataUrl, "data:video/mp4;base64,BBBB");

  // 3. releaseVideoDataUrls clears all remaining video Base64 on Lightbox close
  const released = releaseVideoDataUrls(vCache);
  assert.equal(released["/v2.mp4"].dataUrl, null, "Lightbox close must release video Base64 immediately");
  assert.equal(released["/v2.mp4"].posterDataUrl, "data:image/jpeg;base64,QQ==", "Poster thumbnail preserved after release");
});
