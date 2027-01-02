import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  FlowBrowserError,
  extractGenerationMedia,
  extractMediaIdMapFromBatchExecute,
  extractProjectsFromUpteDb,
  extractUuidFromText,
  extractVideoStatusFromJwpduf,
  getBatchExecuteRpcError,
  normalizeMediaUrlForSyncKey,
  parseBatchExecuteResponse,
} from "./browser.mjs";
import { validateMediaInputPaths } from "./store.mjs";
import { resolveFfmpegBinary } from "./video-concat.mjs";

const IMAGE_SUBMIT_RPCS = new Set(["ogiZ0b"]);
const VIDEO_SUBMIT_RPCS = new Set(["YhhmEf", "eb1hJf", "nprQif", "MZZa6b"]);
// Non-generation auxiliary RPCs that must not be mistaken for a generation submit response
const AUXILIARY_RPCS = new Set(["nzlxg", "UpteDb", "HTrJv", "jwpduf", "as29s", "CK0Pk"]);
const VIDEO_POLL_INTERVAL_MS = 5000;
const VIDEO_POLL_TIMEOUT_MS = 10 * 60 * 1000;
const IMAGE_SUBMIT_DOM_POLL_INTERVAL_MS = 3000;
export const UPLOAD_RPC_WAIT_TIMEOUT_MS = 90000;
export const UPLOAD_RPC_GRACE_AFTER_UI_MS = 2500;
export const DRAWER_ASSET_POLL_TIMEOUT_MS = 60000;
export const DRAWER_PENDING_SPINNER_EXTRA_MS = 60000;
export const DRAWER_ASSET_POLL_INTERVAL_MS = 300;
export const DRAWER_DEDUP_FALLBACK_WAIT_MS = 2500;
export const DRAWER_REFRESH_AFTER_MS = 5000;
export const DRAWER_STALE_REFRESH_AFTER_MS = 1200;
export const DRAWER_MAX_REFRESHES = 5;
export const PROMPT_CHIP_BIND_TIMEOUT_MS = 10000;
export const PROMPT_VERIFY_POLL_TIMEOUT_MS = 2500;
export const PROMPT_VERIFY_POLL_INTERVAL_MS = 250;
export const REFERENCE_COMPRESS_MAX_BYTES = 1536 * 1024;
export const REFERENCE_COMPRESS_MAX_DIM = 1600;

export function isAnimatedWebpFile(filePath) {
  if (path.extname(String(filePath || "")).toLowerCase() !== ".webp") return false;
  let fd = null;
  try {
    fd = fs.openSync(filePath, "r");
    const header = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, header, 0, 64, 0);
    if (bytesRead < 21) return false;
    if (header.toString("ascii", 0, 4) !== "RIFF") return false;
    if (header.toString("ascii", 8, 12) !== "WEBP") return false;
    if (header.toString("ascii", 12, 16) !== "VP8X") return false;
    return (header[20] & 0x02) !== 0;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

export function prepareReferenceImageForUpload(
  filePath,
  {
    enabled = false,
    maxBytes = REFERENCE_COMPRESS_MAX_BYTES,
    maxDimension = REFERENCE_COMPRESS_MAX_DIM,
    tempDir = os.tmpdir(),
    ffmpegBin = null,
    execFileSyncFn = execFileSync,
  } = {}
) {
  if (!enabled || !filePath) {
    return { path: filePath, tempFile: null, compressed: false, originalBytes: 0, outputBytes: 0 };
  }
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { path: filePath, tempFile: null, compressed: false, originalBytes: 0, outputBytes: 0 };
  }
  if (!stat.isFile()) {
    return { path: filePath, tempFile: null, compressed: false, originalBytes: 0, outputBytes: 0 };
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".gif" || (ext === ".webp" && isAnimatedWebpFile(filePath)) || stat.size <= maxBytes) {
    return {
      path: filePath,
      tempFile: null,
      compressed: false,
      originalBytes: stat.size,
      outputBytes: stat.size,
    };
  }
  let bin = "";
  try {
    bin = ffmpegBin || resolveFfmpegBinary();
  } catch {
    return {
      path: filePath,
      tempFile: null,
      compressed: false,
      originalBytes: stat.size,
      outputBytes: stat.size,
    };
  }
  if (!bin) {
    return {
      path: filePath,
      tempFile: null,
      compressed: false,
      originalBytes: stat.size,
      outputBytes: stat.size,
    };
  }
  const outPath = path.join(
    tempDir,
    `flow_ref_cmp_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.jpg`
  );
  // Composite RGBA onto opaque white before JPEG encoding so transparent cutouts
  // never flatten to black or uninitialized junk pixels while opaque RGBA PNGs still compress.
  const vfFilter =
    `format=rgba,scale='min(${maxDimension},iw)':'min(${maxDimension},ih)':force_original_aspect_ratio=decrease,` +
    `split[bg][fg];[bg]drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:replace=1[w];[w][fg]overlay=format=auto`;
  try {
    execFileSyncFn(
      bin,
      [
        "-y",
        "-v",
        "error",
        "-i",
        filePath,
        "-vf",
        vfFilter,
        "-q:v",
        "3",
        "-frames:v",
        "1",
        outPath,
      ],
      { timeout: 15000, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] }
    );
    const outStat = fs.statSync(outPath);
    if (outStat.isFile() && outStat.size > 0 && outStat.size < stat.size) {
      return {
        path: outPath,
        tempFile: outPath,
        compressed: true,
        originalBytes: stat.size,
        outputBytes: outStat.size,
      };
    }
    try {
      fs.rmSync(outPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  } catch {
    try {
      fs.rmSync(outPath, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
  return {
    path: filePath,
    tempFile: null,
    compressed: false,
    originalBytes: stat.size,
    outputBytes: stat.size,
  };
}

const UUID_ANY_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function extractNormalizedUuids(text, excludedProjectId = "") {
  const excluded = String(excludedProjectId || "").trim().toLowerCase();
  const matches = String(text || "").match(UUID_ANY_RE) || [];
  const out = [];
  for (const raw of matches) {
    const lower = raw.toLowerCase();
    if (lower && lower !== excluded) {
      out.push(lower);
    }
  }
  return out;
}

function normalizeIdSet(ids) {
  const set = new Set();
  if (!ids) return set;
  for (const id of ids) {
    const clean = String(id || "").trim().toLowerCase();
    if (clean) set.add(clean);
  }
  return set;
}

function urlMatchesExcludedMediaId(url, excludedIds, projectId = "") {
  if (!excludedIds || excludedIds.size === 0 || !url) return false;
  const uuids = extractNormalizedUuids(url, projectId);
  return uuids.some((u) => excludedIds.has(u));
}

export function inspectBatchExecuteSubmitCandidate(
  rawText,
  {
    mode = "image",
    targetRpcSet = null,
    projectId = "",
    existingUrls = null,
    existingMediaIds = null,
  } = {}
) {
  const effectiveTargets = targetRpcSet || (mode === "video" ? VIDEO_SUBMIT_RPCS : IMAGE_SUBMIT_RPCS);
  const excludedProject = String(projectId || "").trim().toLowerCase();
  const excludedIds = normalizeIdSet(existingMediaIds);
  const parsed = parseBatchExecuteResponse(rawText);
  if (parsed.errors.length > 0) {
    return {
      matched: true,
      hasError: true,
      isKnownTarget: false,
      reason: "public_error",
      discoveredRpcId: "",
      parsed,
      mediaIds: [],
      mediaUrls: [],
    };
  }

  // 1. Exact hit on known submit RPC IDs
  for (const frame of parsed.frames) {
    if (frame.rpcId && effectiveTargets.has(frame.rpcId)) {
      const extracted = frame.data ? extractGenerationMedia(frame.data) : { mediaIds: [], urls: [] };
      return {
        matched: true,
        hasError: false,
        isKnownTarget: true,
        reason: "known_rpc",
        discoveredRpcId: frame.rpcId,
        parsed,
        mediaIds: extracted.mediaIds.filter((id) => {
          const lower = String(id || "").trim().toLowerCase();
          return Boolean(lower) && lower !== excludedProject && !excludedIds.has(lower);
        }),
        mediaUrls: filterModeMediaUrls(extracted.urls, mode).filter(
          (u) => !urlMatchesExcludedMediaId(u, excludedIds, excludedProject)
        ),
      };
    }
  }

  // 2. Resilient auto-discovery: if Google rotates the generation RPC ID, detect any non-auxiliary
  //    batchexecute frame that yields new media URLs or fresh generation media UUIDs.
  const prevUrls = existingUrls instanceof Set ? existingUrls : new Set(existingUrls || []);
  for (const frame of parsed.frames) {
    if (!frame.data) continue;
    if (frame.rpcId && AUXILIARY_RPCS.has(frame.rpcId)) continue;
    const extracted = extractGenerationMedia(frame.data);
    const freshUrls = filterModeMediaUrls(extracted.urls, mode).filter(
      (u) => !prevUrls.has(u) && !urlMatchesExcludedMediaId(u, excludedIds, excludedProject)
    );
    const freshIds = extracted.mediaIds.filter((id) => {
      const lower = String(id || "").trim().toLowerCase();
      return Boolean(lower) && lower !== excludedProject && !excludedIds.has(lower);
    });
    if (freshUrls.length > 0 || freshIds.length > 0) {
      return {
        matched: true,
        hasError: false,
        isKnownTarget: false,
        reason: "discovered_rpc",
        discoveredRpcId: frame.rpcId || "",
        parsed,
        mediaIds: freshIds,
        mediaUrls: freshUrls,
      };
    }
  }

  return {
    matched: false,
    hasError: false,
    isKnownTarget: false,
    reason: "",
    discoveredRpcId: "",
    parsed,
    mediaIds: [],
    mediaUrls: [],
  };
}

function filterModeMediaUrls(urls, mode) {
  const unique = [...new Set((urls || []).filter(Boolean))];
  if (mode !== "video") return unique;
  // Exclude Flow's /image/ thumbnail URLs when collecting video outputs
  return unique.filter((u) => !/flow-content\.google\/image\//i.test(u));
}

function assertNotAborted(signal) {
  if (signal?.aborted) {
    throw new FlowBrowserError("CANCELLED", "任务已取消");
  }
}

async function waitVisible(locator, timeout = 1500) {
  return locator
    .first()
    .waitFor({ state: "visible", timeout })
    .then(() => true)
    .catch(() => false);
}

async function sleepAbortable(ms, signal) {
  if (ms <= 0) return;
  assertNotAborted(signal);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new FlowBrowserError("CANCELLED", "任务已取消"));
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export function classifyPublicError(errors = [], fallbackMessage = "") {
  const joined = `${errors.join(" ")} ${fallbackMessage}`;
  if (/PUBLIC_ERROR_UNUSUAL_ACTIVITY/i.test(joined)) {
    return {
      code: "CAPTCHA_OR_CHALLENGE",
      message:
        "Google Flow 返回异常活动校验 (PUBLIC_ERROR_UNUSUAL_ACTIVITY)，已暂停生成。请在本地浏览器手动完成验证或重新导入 Cookie。",
    };
  }
  if (/PUBLIC_ERROR_INSUFFICIENT|INSUFFICIENT_CREDITS/i.test(joined)) {
    return {
      code: "INSUFFICIENT_CREDITS",
      message: `积分不足，无法继续生成 (${errors.join(", ") || fallbackMessage})。`,
    };
  }
  if (/PUBLIC_ERROR_MINOR/i.test(joined)) {
    return {
      code: "POLICY_BLOCKED",
      message: `请求触发 Google Flow 安全策略拦截 (${errors.join(", ") || "PUBLIC_ERROR_MINOR"})：通常是动漫/年轻形象叠加亲密、贴身或敏感词（如 intimate、sheer 等）导致，请调整提示词或动作脚本表述后再试，避免原样重复提交。`,
    };
  }
  if (/PUBLIC_ERROR_/i.test(joined)) {
    return {
      code: "POLICY_BLOCKED",
      message: `请求被 Google Flow 策略或服务端拒绝 (${errors.join(", ")})。`,
    };
  }
  return null;
}

function extFromContentType(contentType = "", mode = "image") {
  const ct = String(contentType).toLowerCase();
  if (ct.includes("image/jpeg") || ct.includes("image/jpg")) return ".jpg";
  if (ct.includes("image/webp")) return ".webp";
  if (ct.includes("image/gif")) return ".gif";
  if (ct.includes("image/png")) return ".png";
  if (ct.includes("video/webm")) return ".webm";
  if (ct.includes("video/quicktime")) return ".mov";
  if (ct.includes("video/mp4")) return ".mp4";
  return mode === "video" ? ".mp4" : ".png";
}

async function dismissOverlays(page) {
  const selectors = [
    "flow-g1-promo-dialog button.close-button",
    "flow-g1-promo-dialog button[aria-label='Close']",
    "flow-change-log-modal button:has-text('Get started')",
    "flow-change-log-modal button.close-button",
    "flow-change-log-modal button[aria-label='Close']",
    "[role='region'] button:has-text('Decline')",
    "button:has-text('Reject all')",
  ];
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel).first();
      if (await waitVisible(loc, 450)) {
        await loc.click({ timeout: 1500 }).catch(() => {});
        await page.waitForTimeout(200);
      }
    } catch {
      // ignore missing overlay
    }
  }
}

async function switchToClassicComposer(page) {
  const settingsBtn = page.locator(".settings-trigger-button").first();
  if (await waitVisible(settingsBtn, 1500)) {
    return "classic";
  }

  // Close flow-agent-panel if open
  const closePanelSelectors = [
    "flow-agent-panel button:not(flow-creative-agent-prompt-box button):has(mat-icon:text-is('right_panel_close'))",
    "flow-agent-panel button[aria-label='Close']",
  ];
  for (const sel of closePanelSelectors) {
    try {
      const btn = page.locator(sel).first();
      if (await waitVisible(btn, 1200)) {
        await btn.click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(300);
      }
    } catch {
      // ignore
    }
  }

  // Toggle off flow-agent-mode-switch if active
  const switchSelectors = [
    "flow-agent-mode-switch button.switch[aria-pressed='true']",
    "button.agent-mode-chip[aria-pressed='true']",
  ];
  for (const sel of switchSelectors) {
    try {
      const sw = page.locator(sel).first();
      if (await waitVisible(sw, 1500)) {
        await sw.click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(400);
      }
    } catch {
      // ignore
    }
  }

  if (await waitVisible(settingsBtn, 10000)) {
    return "classic";
  }

  const agentBox = page.locator("flow-creative-agent-prompt-box").first();
  if (await waitVisible(agentBox, 1500)) {
    return "agent_only";
  }

  throw new FlowBrowserError(
    "UI_DRIFT",
    "未能定位 Flow Classic Composer (.settings-trigger-button) 或输入面板，页面结构可能已变更。"
  );
}

/**
 * Clicks a matching radio/menuitem/option inside an overlay pane,
 * stripping <mat-icon> ligatures (e.g. "image Image", "crop_16_9 16:9", "360p info"),
 * leading emojis ("🍌 Nano Banana 2.1"), and trailing badges ("Leaving Dec 7").
 */
async function clickOverlayItem(overlayLocator, targetText) {
  if (!targetText) return false;
  const target = String(targetText).trim();
  if (!target) return false;

  const idx = await overlayLocator
    .evaluate((pane, want) => {
      const stripDecorations = (el) => {
        const clone = el.cloneNode(true);
        for (const icon of clone.querySelectorAll("mat-icon, .mat-icon, svg")) {
          icon.remove();
        }
        return (clone.textContent || "")
          .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, " ")
          .replace(/\s+Leaving\s+.+$/i, "")
          .replace(/\s+/g, " ")
          .trim();
      };

      const wantLower = want.toLowerCase();
      const candidates = Array.from(
        pane.querySelectorAll("[role='radio'], [role='menuitemradio'], [role='menuitem'], [role='option'], button")
      );

      const visible = [];
      for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i];
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;
        const clean = stripDecorations(el);
        visible.push({ i, clean, lower: clean.toLowerCase() });
      }

      // 1. Exact match
      const exact = visible.find((v) => v.lower === wantLower);
      if (exact) return exact.i;

      // 2. Prefix token match (e.g. "16:9" matches "16:9 Widescreen", "Veo 3.1 - Fast" matches "Veo 3.1 - Fast ...")
      const prefix = visible.find(
        (v) =>
          v.lower.startsWith(wantLower) &&
          (v.lower.length === wantLower.length || /[\s·\-:(]/.test(v.lower[wantLower.length]))
      );
      if (prefix) return prefix.i;

      // 3. Word-boundary contains fallback
      const contains = visible.find((v) => v.lower.includes(wantLower));
      if (contains) return contains.i;

      // 4. Model suffix fallback (e.g. "Omni 1.2 Flash" -> "Omni 1.2")
      const strippedWant = wantLower.replace(/\s+flash$/i, "").trim();
      if (strippedWant && strippedWant !== wantLower) {
        const suffixMatch = visible.find(
          (v) => v.lower === strippedWant || v.lower.startsWith(strippedWant)
        );
        if (suffixMatch) return suffixMatch.i;
      }
      return -1;
    }, target)
    .catch(() => -1);

  if (idx < 0) return false;
  const item = overlayLocator
    .locator("[role='radio'], [role='menuitemradio'], [role='menuitem'], [role='option'], button")
    .nth(idx);
  await item.scrollIntoViewIfNeeded().catch(() => {});
  let clicked = false;
  try {
    await item.click({ timeout: 2500 });
    clicked = true;
  } catch {
    try {
      await item.click({ force: true, timeout: 2500 });
      clicked = true;
    } catch {
      try {
        await item.evaluate((el) => el.click());
        clicked = true;
      } catch {
        clicked = false;
      }
    }
  }
  if (clicked) {
    await overlayLocator.page().waitForTimeout(150).catch(() => {});
  }
  return clicked;
}

async function selectDropdownOption(page, settingsOverlay, triggerSelector, targetText) {
  if (!targetText) return false;
  const trigger = settingsOverlay.locator(triggerSelector).first();
  if (!(await waitVisible(trigger, 1200))) {
    return false;
  }

  await trigger.click({ timeout: 2500 });

  const menuPane = page
    .locator(".cdk-overlay-pane:visible")
    .filter({
      has: page.locator("[role='menuitem'], [role='menuitemradio'], [role='option']"),
    })
    .last();

  if (!(await waitVisible(menuPane, 4000))) {
    return false;
  }

  // Allow mat-menu entrance animation to settle before scrolling/clicking items
  await page.waitForTimeout(180);

  const clicked = await clickOverlayItem(menuPane, targetText);
  await menuPane.waitFor({ state: "hidden", timeout: 1200 }).catch(() => {});

  // Close secondary dropdown only if it remained visible
  if (await menuPane.isVisible().catch(() => false)) {
    await page.keyboard.press("Escape").catch(() => {});
    await menuPane.waitFor({ state: "hidden", timeout: 1000 }).catch(() => {});
  }
  await page.waitForTimeout(150);
  return clicked;
}

async function closeSettingsOverlay(page) {
  for (let i = 0; i < 3; i++) {
    const settingsPane = page
      .locator(".cdk-overlay-pane:visible")
      .filter({ has: page.locator("[role='radio'], [role='menuitem'], flow-prompt-box-settings") })
      .first();
    if (!(await waitVisible(settingsPane, 300))) return;
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(200);
  }
}

async function setVideoDuration(page, settingsOverlay, durationSeconds) {
  const raw = Number(durationSeconds);
  if (!Number.isFinite(raw) || raw <= 0) {
    return { ok: false, actualSec: null, clamped: null, method: "invalid" };
  }
  const targetDur = Math.max(3, Math.min(15, Math.round(raw)));

  // 1. Button / radio selection (e.g. Omni 1.1: 4s, 6s, 8s, 10s)
  if (await clickOverlayItem(settingsOverlay, `${targetDur}s`)) {
    return { ok: true, actualSec: targetDur, clamped: targetDur, method: "button" };
  }

  // 1.5 Dropdown menu selection (if Flow renders duration as a mat-select / mat-menu button)
  if (
    await selectDropdownOption(
      page,
      settingsOverlay,
      "button[aria-label*='duration' i], button[aria-label*='length' i]",
      `${targetDur}s`
    )
  ) {
    return { ok: true, actualSec: targetDur, clamped: targetDur, method: "dropdown" };
  }

  // Helper: read actual Angular-bound duration from visible slider label (e.g. "15s")
  // or aria-valuenow, instead of trusting a raw JS el.value assignment.
  const readEffectiveSliderState = async (sliderLocator) =>
    sliderLocator
      .evaluate((el) => {
        const min = Number.isFinite(Number(el.min || el.getAttribute("aria-valuemin")))
          ? Number(el.min || el.getAttribute("aria-valuemin"))
          : 3;
        const max = Number.isFinite(Number(el.max || el.getAttribute("aria-valuemax")))
          ? Number(el.max || el.getAttribute("aria-valuemax"))
          : 15;
        const ariaNowRaw = el.getAttribute("aria-valuenow");
        const ariaNow =
          ariaNowRaw !== null && ariaNowRaw !== "" && Number.isFinite(Number(ariaNowRaw))
            ? Number(ariaNowRaw)
            : NaN;
        const inputVal =
          el.value !== undefined && el.value !== "" && Number.isFinite(Number(el.value))
            ? Number(el.value)
            : NaN;

        let labelSec = NaN;
        const host =
          el.closest("mat-slider")?.parentElement ||
          el.parentElement?.parentElement ||
          el.parentElement;
        if (host) {
          const text = String(host.innerText || host.textContent || "");
          const matches = [...text.matchAll(/\b(\d{1,2})\s*s\b/gi)]
            .map((m) => Number(m[1]))
            .filter((n) => Number.isFinite(n) && n >= min && n <= max);
          if (matches.length === 1) {
            labelSec = matches[0];
          } else if (matches.length > 1) {
            const nonEndpoints = matches.filter((n) => n !== min && n !== max);
            if (nonEndpoints.length === 1) {
              labelSec = nonEndpoints[0];
            }
          }
        }

        const effective = Number.isFinite(labelSec)
          ? labelSec
          : Number.isFinite(ariaNow)
            ? ariaNow
            : inputVal;
        return { min, max, labelSec, ariaNow, inputVal, effective };
      })
      .catch(() => null);

  // 2. Native range slider (e.g. Omni 1.2: <mat-slider><input type="range"> 3-15s)
  const rangeInput = settingsOverlay.locator("input[type='range'], mat-slider input").first();
  if ((await rangeInput.count().catch(() => 0)) > 0) {
    await rangeInput.scrollIntoViewIfNeeded().catch(() => {});
    const initial = await readEffectiveSliderState(rangeInput);
    const min = initial?.min ?? 3;
    const max = initial?.max ?? 15;
    const clamped = Math.max(min, Math.min(max, targetDur));

    if (initial && initial.effective === clamped) {
      return { ok: true, actualSec: clamped, clamped, min, max, method: "slider_already_set" };
    }

    // 2a. Real pointer click on mat-slider / range track so Angular Material updates internal model
    const matSlider = settingsOverlay.locator("mat-slider").first();
    const trackTarget = (await matSlider.count().catch(() => 0)) > 0 ? matSlider : rangeInput;
    const box = await trackTarget.boundingBox().catch(() => null);
    if (box && box.width > 10 && max > min) {
      const ratio = (clamped - min) / (max - min);
      const clickX = box.x + Math.max(2, Math.min(box.width - 2, box.width * ratio));
      const clickY = box.y + box.height / 2;
      await page.mouse.click(clickX, clickY).catch(() => {});
      await page.waitForTimeout(180);
      const afterClick = await readEffectiveSliderState(rangeInput);
      if (afterClick && afterClick.effective === clamped) {
        return { ok: true, actualSec: clamped, clamped, min, max, method: "slider_click" };
      }
    }

    // 2b. Focus + keyboard ArrowRight/ArrowLeft stepping until Angular visible label / aria-valuenow matches clamped
    await rangeInput.click({ force: true, timeout: 1500 }).catch(() => {});
    await rangeInput.focus().catch(() => {});
    let stagnantSteps = 0;
    let prevEffective = NaN;
    for (let step = 0; step < 30; step++) {
      const state = await readEffectiveSliderState(rangeInput);
      const cur = state?.effective ?? NaN;
      if (!Number.isFinite(cur)) break;
      if (cur === clamped) {
        await page.waitForTimeout(150);
        return { ok: true, actualSec: clamped, clamped, min, max, method: "slider_keys" };
      }
      if (cur === prevEffective) {
        stagnantSteps += 1;
        if (stagnantSteps >= 3) break;
      } else {
        stagnantSteps = 0;
        prevEffective = cur;
      }
      await page.keyboard.press(cur < clamped ? "ArrowRight" : "ArrowLeft").catch(() => {});
      await page.waitForTimeout(60);
    }

    const finalState = await readEffectiveSliderState(rangeInput);
    const actualSec = Number.isFinite(finalState?.effective) ? finalState.effective : null;
    return { ok: actualSec === clamped, actualSec, clamped, min, max, method: "slider_failed" };
  }

  // 3. ARIA role="slider" fallback without <input type="range">
  const ariaSlider = settingsOverlay.locator("[role='slider']").first();
  if (await waitVisible(ariaSlider, 400)) {
    await ariaSlider.scrollIntoViewIfNeeded().catch(() => {});
    await ariaSlider.focus().catch(() => {});
    for (let step = 0; step < 30; step++) {
      const state = await readEffectiveSliderState(ariaSlider);
      if (!state || !Number.isFinite(state.effective)) break;
      const clamped = Math.max(state.min, Math.min(state.max, targetDur));
      if (state.effective === clamped) {
        await page.waitForTimeout(150);
        return { ok: true, actualSec: clamped, clamped, min: state.min, max: state.max, method: "aria_slider" };
      }
      await page.keyboard.press(state.effective < clamped ? "ArrowRight" : "ArrowLeft").catch(() => {});
      await page.waitForTimeout(60);
    }
  }

  return { ok: false, actualSec: null, clamped: targetDur, method: "not_found" };
}

const BILLING_UPGRADE_CTA_RE =
  /buy\s+credits|purchase\s+credits|get\s+more\s+credits|upgrade\s+(?:plan|to\s+pro|membership)|subscribe\s+now|out\s+of\s+credits/i;

export async function detectBillingOrUpgradePrompt(page) {
  if (!page) return { detected: false, reason: "" };
  try {
    let texts = [];
    if (typeof page.locator === "function") {
      const loc = page.locator(
        ".cdk-overlay-pane:visible, [role='dialog']:visible, flow-g1-promo-dialog:visible"
      );
      if (typeof loc.allInnerTexts === "function") {
        texts = await loc.allInnerTexts().catch(() => []);
      }
    } else if (typeof page.evaluate === "function") {
      texts = await page
        .evaluate(() => {
          const els = document.querySelectorAll(
            ".cdk-overlay-pane, [role='dialog'], flow-g1-promo-dialog"
          );
          return Array.from(els)
            .filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            })
            .map((el) => el.innerText || el.textContent || "");
        })
        .catch(() => []);
    }
    for (const raw of texts) {
      const text = String(raw || "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const match = BILLING_UPGRADE_CTA_RE.exec(text);
      if (match) {
        return { detected: true, reason: match[0] };
      }
    }
  } catch {
    // strictly read-only inspection; ignore DOM errors
  }
  return { detected: false, reason: "" };
}

async function readCreditQuoteFromOverlay(page) {
  const quoteText = await page
    .locator("flow-credit-cost-label, .settings-credit-cost, .cdk-overlay-pane, flow-prompt-box")
    .allInnerTexts()
    .then((arr) => arr.join("\n"))
    .catch(() => "");
  const match =
    quoteText.match(/(?:Generating will use|will use|Uses|Cost:?)\s*(\d+)\s*credits?/i) ||
    quoteText.match(/\b(\d+)\s*credits?\b/i);
  const quote = match ? Number(match[1]) : null;
  const warningVisible = await waitVisible(
    page.locator("button.prompt-warning-button, .credits-warning"),
    350
  );
  return { quote, warningVisible };
}

function hasContradictoryUploadIdentity(item, idSet, urlSet) {
  if (urlSet.size > 0) {
    const key = String(item?.normalizedKey || item?.src || "").trim();
    if (!key || !urlSet.has(key)) return true;
  }
  const itemIds = Array.isArray(item?.mediaIds)
    ? item.mediaIds.map((id) => String(id || "").trim().toLowerCase()).filter(Boolean)
    : [];
  if (itemIds.length > 0 && !itemIds.some((id) => idSet.has(id))) {
    return true;
  }
  return false;
}

export function pickUploadedAssetCandidate(
  assets = [],
  {
    beforeAssetKeys = null,
    beforeActiveKeys = null,
    beforeFirstKey = "",
    beforeDrawerCount = null,
    beforeUnloadedCount = 0,
    hasPreUploadSnapshot = false,
    uploadSucceeded = false,
    allowDedupFallback = false,
    requireUploadMatch = false,
    uploadedMediaIds = null,
    uploadedUrlKeys = null,
  } = {}
) {
  if (!Array.isArray(assets) || assets.length === 0) return null;

  const beforeSet =
    beforeAssetKeys instanceof Set ? beforeAssetKeys : new Set(beforeAssetKeys || []);
  const beforeActiveSet =
    beforeActiveKeys instanceof Set ? beforeActiveKeys : new Set(beforeActiveKeys || []);
  const itemKeyOf = (item) => String(item?.normalizedKey || item?.src || "").trim();
  const isHistorical = (item) => {
    const key = itemKeyOf(item);
    return Boolean(key) && beforeSet.size > 0 && beforeSet.has(key);
  };
  const baselineDrawerCount = Number.isFinite(beforeDrawerCount)
    ? beforeDrawerCount
    : beforeSet.size;
  const baselineUnloadedCount =
    Number.isFinite(beforeUnloadedCount) && beforeUnloadedCount > 0 ? beforeUnloadedCount : 0;
  const currentUnloadedCount = assets.filter((item) => !itemKeyOf(item)).length;
  const hasPendingPlaceholder =
    currentUnloadedCount > baselineUnloadedCount ||
    (hasPreUploadSnapshot && assets.length > baselineDrawerCount);

  // Priority 1: Exact match against mediaIds or normalized URLs returned by the maseQ upload RPC
  const idSet = normalizeIdSet(uploadedMediaIds);
  const urlSet = uploadedUrlKeys instanceof Set ? uploadedUrlKeys : new Set(uploadedUrlKeys || []);
  if (idSet.size > 0 || urlSet.size > 0) {
    const byRpc = assets.find((item) => {
      const itemKey = itemKeyOf(item);
      if (itemKey && urlSet.has(itemKey)) return true;
      const itemIds = Array.isArray(item?.mediaIds) ? item.mediaIds : [];
      return itemIds.some((id) => idSet.has(String(id || "").trim().toLowerCase()));
    });
    if (byRpc) {
      return { ...byRpc, matchReason: "upload_rpc" };
    }
  }

  // When requireUploadMatch is active and the upload RPC only returned UUIDs (no URLs), an
  // uploaded drawer thumbnail may have an opaque CDN URL with mediaIds === [] (not rendered in
  // gallery tiles). Allow verified fresh/dedup fallbacks ONLY for non-contradictory opaque items.
  const allowsIdentityFallback = (item) =>
    !requireUploadMatch || !hasContradictoryUploadIdentity(item, idSet, urlSet);

  // Priority 2: Newly appeared asset item not present in the pre-upload drawer snapshot.
  // NOTE: In a brand-new empty project, beforeSet.size === 0 is a valid snapshot when hasPreUploadSnapshot is true!
  if (hasPreUploadSnapshot || beforeSet.size > 0) {
    const freshItems = assets.filter((item) => {
      const key = itemKeyOf(item);
      return Boolean(key) && !beforeSet.has(key) && allowsIdentityFallback(item);
    });
    if (freshItems.length > 0) {
      const freshActive = freshItems.find((item) => Boolean(item?.isActive)) || freshItems[0];
      return { ...freshActive, matchReason: "new_drawer_item" };
    }
  }

  // Priority 3: Active highlight ONLY when it has a loaded src/key and is NOT a historical pre-upload residual item.
  // Strictly disabled under requireUploadMatch because without a pre-upload snapshot an active highlight may be stale.
  if (!requireUploadMatch) {
    const active = assets.find(
      (item) => Boolean(item?.isActive) && Boolean(itemKeyOf(item)) && !isHistorical(item)
    );
    if (active) {
      return { ...active, matchReason: "active_class" };
    }
  }

  // Priority 4: Same-project deduplicated re-upload that Flow newly highlighted after upload
  // (was NOT active in pre-upload snapshot, so cannot be a stale residual .asset-item-active).
  // Never fire while a newly inserted placeholder card is still loading its thumbnail src.
  if (!hasPendingPlaceholder && uploadSucceeded && hasPreUploadSnapshot && beforeSet.size > 0) {
    const newlyActivated = assets.find((item) => {
      if (!item?.isActive) return false;
      const key = itemKeyOf(item);
      return (
        Boolean(key) &&
        beforeSet.has(key) &&
        !beforeActiveSet.has(key) &&
        allowsIdentityFallback(item)
      );
    });
    if (newlyActivated) {
      return { ...newlyActivated, matchReason: "newly_activated_dedup" };
    }

    // Priority 5: Server-deduplicated re-upload promoted to index 0 (top of drawer)
    const prevFirst = String(beforeFirstKey || "").trim();
    const curFirst = itemKeyOf(assets[0]);
    if (
      assets.length > 1 &&
      prevFirst &&
      curFirst &&
      curFirst !== prevFirst &&
      beforeSet.has(curFirst) &&
      (!requireUploadMatch || !beforeActiveSet.has(curFirst)) &&
      allowsIdentityFallback(assets[0])
    ) {
      return { ...assets[0], matchReason: "dedup_promoted_top" };
    }
  }

  // Priority 6: Post-wait deduplicated re-upload fallback ONLY when upload succeeded, no new
  // placeholder card is still loading, and the drawer count stayed identical to pre-upload.
  // Strictly disabled under requireUploadMatch to avoid picking an unverified historical item.
  if (
    !requireUploadMatch &&
    !hasPendingPlaceholder &&
    allowDedupFallback &&
    uploadSucceeded &&
    hasPreUploadSnapshot &&
    beforeSet.size > 0 &&
    assets.length === baselineDrawerCount
  ) {
    if (assets.length === 1 && Boolean(itemKeyOf(assets[0]))) {
      return { ...assets[0], matchReason: "dedup_single_item" };
    }
    const dedupActive = assets.find((item) => Boolean(item?.isActive) && Boolean(itemKeyOf(item)));
    if (dedupActive) {
      return { ...dedupActive, matchReason: "dedup_active_fallback" };
    }
  }

  // Never blindly fall back to index 0 or a stale historical .asset-item-active
  return null;
}

export function verifyBoundPromptImages(
  beforePromptImgKeys = [],
  afterPromptImgs = [],
  {
    beforeAssetKeys = null,
    uploadedMediaIds = null,
    uploadedUrlKeys = null,
    expectedAssetKey = "",
    expectedIsDedup = false,
    hasPreUploadSnapshot = false,
    requireUploadMatch = false,
  } = {}
) {
  const beforePromptSet =
    beforePromptImgKeys instanceof Set
      ? beforePromptImgKeys
      : new Set(beforePromptImgKeys || []);
  const beforeDrawerSet =
    beforeAssetKeys instanceof Set ? beforeAssetKeys : new Set(beforeAssetKeys || []);
  const idSet = normalizeIdSet(uploadedMediaIds);
  const urlSet = uploadedUrlKeys instanceof Set ? uploadedUrlKeys : new Set(uploadedUrlKeys || []);

  const addedImgs = (afterPromptImgs || []).filter((img) => {
    const key = String(img?.normalizedKey || img?.src || "").trim();
    return Boolean(key) && !beforePromptSet.has(key);
  });
  if (addedImgs.length === 0) {
    return { ok: false, reason: "no_new_prompt_image", boundImg: null };
  }

  for (const img of addedImgs) {
    const key = String(img?.normalizedKey || img?.src || "").trim();
    const imgIds = Array.isArray(img?.mediaIds) ? img.mediaIds : [];
    const matchedRpc =
      (key && urlSet.has(key)) ||
      imgIds.some((id) => idSet.has(String(id || "").trim().toLowerCase()));
    if (matchedRpc) {
      return { ok: true, reason: "matched_upload_rpc", boundImg: img };
    }
  }

  const expectedKey = String(expectedAssetKey || "").trim();

  if (requireUploadMatch) {
    const nonContradictoryImgs = addedImgs.filter(
      (img) => !hasContradictoryUploadIdentity(img, idSet, urlSet)
    );
    if (expectedKey) {
      const matchedExpected = nonContradictoryImgs.find((img) => {
        const key = String(img?.normalizedKey || img?.src || "").trim();
        return (
          Boolean(key) &&
          key === expectedKey &&
          (!beforeDrawerSet.has(key) || Boolean(expectedIsDedup))
        );
      });
      if (matchedExpected) {
        return { ok: true, reason: "matched_picked_asset", boundImg: matchedExpected };
      }
    }
    if (hasPreUploadSnapshot || beforeDrawerSet.size > 0) {
      const nonHistorical = nonContradictoryImgs.find((img) => {
        const key = String(img?.normalizedKey || img?.src || "").trim();
        return Boolean(key) && !beforeDrawerSet.has(key);
      });
      if (nonHistorical) {
        return { ok: true, reason: "non_historical_image", boundImg: nonHistorical };
      }
    }
    return { ok: false, reason: "upload_identity_mismatch", boundImg: addedImgs[0] };
  }

  if (expectedKey) {
    const matchedExpected = addedImgs.find((img) => {
      const key = String(img?.normalizedKey || img?.src || "").trim();
      return Boolean(key) && key === expectedKey;
    });
    if (matchedExpected) {
      return { ok: true, reason: "matched_picked_asset", boundImg: matchedExpected };
    }
  }

  const nonHistorical = addedImgs.find((img) => {
    const key = String(img?.normalizedKey || img?.src || "").trim();
    return Boolean(key) && !beforeDrawerSet.has(key);
  });
  if (nonHistorical) {
    return { ok: true, reason: "non_historical_image", boundImg: nonHistorical };
  }

  return { ok: false, reason: "stale_historical_asset", boundImg: addedImgs[0] };
}

export function extractConfirmedUploadIdentity(rawText, { url = "", projectId = "" } = {}) {
  const mediaIds = new Set();
  const urlKeys = new Set();
  const text = String(rawText || "");
  if (!text) return { mediaIds, urlKeys };

  const excludedProject = String(projectId || "").trim().toLowerCase();
  let isBatchExecute = false;
  if (url) {
    try {
      isBatchExecute = new URL(url).pathname.endsWith("/batchexecute");
    } catch {
      isBatchExecute = String(url).includes("/batchexecute");
    }
  }

  const payloads = [];
  if (isBatchExecute) {
    const parsed = parseBatchExecuteResponse(text);
    for (const frame of parsed.frames) {
      if (frame.rpcId === "maseQ" && frame.data !== null && frame.data !== undefined) {
        payloads.push(frame.data);
      }
    }
  } else {
    try {
      const cleaned = text.replace(/^\)\]\}'\s*/, "");
      const parsedJson = JSON.parse(cleaned);
      if (parsedJson !== null && parsedJson !== undefined) {
        payloads.push(parsedJson);
      }
    } catch {
      // non-JSON upload response
    }
  }

  for (const uploadData of payloads) {
    const confirmed = extractGenerationMedia(uploadData);
    for (const id of normalizeIdSet(confirmed.mediaIds)) {
      if (id && id !== excludedProject) mediaIds.add(id);
    }
    for (const source of confirmed.urls || []) {
      const key = normalizeMediaUrlForSyncKey(source);
      if (key) urlKeys.add(key);
    }
  }
  return { mediaIds, urlKeys };
}

export async function identifyImagesFromGallery(page, images = [], extraUrlToIds = null) {
  if (!Array.isArray(images) || images.length === 0) return [];
  const idsByUrl = new Map();
  const record = (rawUrl, rawId) => {
    const id = String(rawId || "").trim().toLowerCase();
    const src = String(rawUrl || "").trim();
    if (!id || !src || /^(?:https?:|data:|blob:|\/)/i.test(id)) return;
    const key = normalizeMediaUrlForSyncKey(src);
    if (!key) return;
    let bucket = idsByUrl.get(key);
    if (!bucket) {
      bucket = new Set();
      idsByUrl.set(key, bucket);
    }
    bucket.add(id);
  };

  if (extraUrlToIds instanceof Map) {
    for (const [rawKey, val] of extraUrlToIds.entries()) {
      if (!rawKey) continue;
      const items =
        typeof val === "string"
          ? [val]
          : Array.isArray(val) || val instanceof Set
            ? [...val]
            : [];
      for (const id of items) {
        record(rawKey, id);
      }
    }
  }

  if (page && typeof page.locator === "function") {
    const galleryImages = await page
      .locator("flow-image-tile img")
      .evaluateAll((imgs) => {
        const pageHref =
          typeof window !== "undefined" && window.location
            ? String(window.location.href || "")
            : "";
        const toAbsUrl = (raw) => {
          const s = String(raw || "").trim();
          if (!s || /^data:image\/svg/i.test(s)) return "";
          if (/^(?:data:|blob:)/i.test(s)) return s;
          if (pageHref) {
            try {
              const abs = new URL(s, pageHref).href;
              return abs === pageHref ? "" : abs;
            } catch {
              return s === pageHref ? "" : s;
            }
          }
          return s === pageHref ? "" : s;
        };
        return imgs.map((img) => ({
          id:
            img.getAttribute?.("data-media-id") ||
            img.closest?.("[data-media-id]")?.getAttribute?.("data-media-id") ||
            "",
          src:
            toAbsUrl(img.currentSrc) ||
            toAbsUrl(img.src) ||
            toAbsUrl(img.getAttribute?.("src")),
        }));
      })
      .catch(() => []);
    for (const { id, src } of galleryImages) {
      record(src, id);
    }
  }

  return images.map((image) => {
    const merged = new Set(
      (Array.isArray(image?.mediaIds) ? image.mediaIds : [])
        .map((id) => String(id || "").trim().toLowerCase())
        .filter(Boolean)
    );
    const key = String(
      image?.normalizedKey || (image?.src ? normalizeMediaUrlForSyncKey(image.src) : "")
    ).trim();
    const matchedIds = key ? idsByUrl.get(key) : null;
    if (matchedIds) {
      for (const id of matchedIds) merged.add(id);
    }
    return {
      ...image,
      mediaIds: [...merged],
    };
  });
}

async function snapshotPromptBoxImages(page, projectId = "") {
  const excludedProject = String(projectId || "").trim().toLowerCase();
  const raw = await page
    .evaluate(() => {
      const pageHref =
        typeof window !== "undefined" && window.location ? String(window.location.href || "") : "";
      const normalizeCandidateUrl = (rawUrl) => {
        const s = String(rawUrl || "").trim();
        if (!s || /^data:image\/svg/i.test(s)) return "";
        if (/^(?:data:|blob:)/i.test(s)) return s;
        if (pageHref) {
          try {
            const abs = new URL(s, pageHref).href;
            return abs === pageHref ? "" : abs;
          } catch {
            return s === pageHref ? "" : s;
          }
        }
        return s === pageHref ? "" : s;
      };

      const results = [];
      const seenSrc = new Set();
      const pushCandidate = (rawSrc, dataMediaId = "") => {
        const src = normalizeCandidateUrl(rawSrc);
        if (!src || seenSrc.has(src)) return;
        seenSrc.add(src);
        results.push({ src, dataMediaId: String(dataMediaId || "").trim() });
      };

      const imgs = Array.from(document.querySelectorAll("flow-prompt-box img"));
      for (const img of imgs) {
        const src =
          normalizeCandidateUrl(img.currentSrc) ||
          normalizeCandidateUrl(img.src) ||
          normalizeCandidateUrl(img.getAttribute?.("src"));
        const mediaId =
          img.getAttribute?.("data-media-id") ||
          img.closest?.("[data-media-id]")?.getAttribute?.("data-media-id") ||
          "";
        pushCandidate(src, mediaId);
      }

      const bgEls = Array.from(
        document.querySelectorAll("flow-prompt-box [style*='background-image' i]")
      );
      for (const el of bgEls) {
        const bg = String(el.style?.backgroundImage || "").trim();
        if (!bg || bg === "none") continue;
        const mediaId =
          el.getAttribute?.("data-media-id") ||
          el.closest?.("[data-media-id]")?.getAttribute?.("data-media-id") ||
          "";
        for (const m of bg.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
          pushCandidate(m?.[2], mediaId);
        }
      }
      return results;
    })
    .catch(() => []);
  return raw
    .filter((item) => Boolean(item.src))
    .map((item) => {
      const ids = new Set(extractNormalizedUuids(item.src, excludedProject));
      const directId = String(item.dataMediaId || "").trim().toLowerCase();
      if (
        directId &&
        directId !== excludedProject &&
        !/^(?:https?:|data:|blob:|\/)/i.test(directId)
      ) {
        ids.add(directId);
      }
      return {
        src: item.src,
        normalizedKey: normalizeMediaUrlForSyncKey(item.src),
        mediaIds: [...ids],
      };
    });
}

async function snapshotStableDrawerAssets(page, maxWaitMs = 1800, signal = null) {
  const deadline = Date.now() + maxWaitMs;
  let lastCount = -1;
  let stableRounds = 0;
  let latest = [];
  while (Date.now() < deadline && !signal?.aborted) {
    latest = await snapshotDrawerAssetItems(page);
    const loadedCount = latest.filter((item) => Boolean(item.src)).length;
    if (loadedCount > 0 && loadedCount === lastCount) {
      stableRounds += 1;
      if (stableRounds >= 2) break;
    } else {
      stableRounds = 0;
      lastCount = loadedCount;
    }
    if (signal?.aborted) break;
    await page.waitForTimeout(250);
  }
  return latest;
}

export async function snapshotDrawerAssetItems(page) {
  const raw = await page
    .evaluate(() => {
      const pageHref =
        typeof window !== "undefined" && window.location ? String(window.location.href || "") : "";
      const normalizeCandidateUrl = (rawUrl) => {
        const s = String(rawUrl || "").trim();
        if (!s || /^data:image\/svg/i.test(s)) return "";
        if (/^(?:data:|blob:)/i.test(s)) return s;
        if (pageHref) {
          try {
            const abs = new URL(s, pageHref).href;
            return abs === pageHref ? "" : abs;
          } catch {
            return s === pageHref ? "" : s;
          }
        }
        return s === pageHref ? "" : s;
      };
      const extractBgUrl = (el) => {
        if (!el) return "";
        const bgValues = [];
        const inlineBg = String(el.style?.backgroundImage || "").trim();
        if (inlineBg && inlineBg !== "none") bgValues.push(inlineBg);
        if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
          try {
            const computedBg = String(window.getComputedStyle(el)?.backgroundImage || "").trim();
            if (computedBg && computedBg !== "none" && computedBg !== inlineBg) {
              bgValues.push(computedBg);
            }
          } catch {
            // ignore style lookup errors
          }
        }
        for (const rawBg of bgValues) {
          for (const m of rawBg.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
            const candidate = normalizeCandidateUrl(m?.[2]);
            if (candidate) return candidate;
          }
        }
        return "";
      };

      const btns = Array.from(document.querySelectorAll(".cdk-overlay-pane button.asset-item"));
      return btns.map((btn, index) => {
        const img = btn.querySelector("img");
        let src =
          normalizeCandidateUrl(img?.currentSrc) ||
          normalizeCandidateUrl(img?.src) ||
          normalizeCandidateUrl(img?.getAttribute?.("src"));
        if (!src) {
          const targets = [btn, ...Array.from(btn.querySelectorAll("*"))];
          for (const el of targets) {
            const bgUrl = extractBgUrl(el);
            if (bgUrl) {
              src = bgUrl;
              break;
            }
          }
        }
        let domSummary = "";
        if (!src) {
          const tagCounts = new Map();
          const descendants = Array.from(btn.querySelectorAll("*"));
          for (const el of descendants) {
            const tag = String(el?.tagName || "")
              .toLowerCase()
              .replace(/[^a-z0-9-]/g, "");
            if (!tag) continue;
            tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
          }
          if (tagCounts.size === 0 && img) {
            tagCounts.set("img", 1);
          }
          domSummary =
            tagCounts.size > 0
              ? Array.from(tagCounts.entries())
                  .slice(0, 6)
                  .map(([tag, count]) => (count > 1 ? `${tag}x${count}` : tag))
                  .join("+")
              : "empty";
        }
        const isActive =
          btn.classList.contains("asset-item-active") ||
          btn.getAttribute("aria-selected") === "true" ||
          btn.getAttribute("aria-pressed") === "true";
        const dataMediaId = String(
          img?.getAttribute?.("data-media-id") ||
            img?.closest?.("[data-media-id]")?.getAttribute?.("data-media-id") ||
            btn.getAttribute?.("data-media-id") ||
            ""
        ).trim();
        return { index, isActive, src, domSummary, dataMediaId };
      });
    })
    .catch(() => []);

  return raw.map((item) => {
    const ids = new Set(item.src ? extractNormalizedUuids(item.src) : []);
    const directId = String(item.dataMediaId || "").trim().toLowerCase();
    if (directId && !/^(?:https?:|data:|blob:|\/)/i.test(directId)) {
      ids.add(directId);
    }
    return {
      index: item.index,
      isActive: item.isActive,
      src: item.src,
      domSummary: item.domSummary,
      normalizedKey: item.src ? normalizeMediaUrlForSyncKey(item.src) : "",
      mediaIds: [...ids],
    };
  });
}

const UPLOAD_HOST_RE = /(?:^|\.)(?:google\.com|googleusercontent\.com|labs\.google)$/i;
const UPLOAD_TELEMETRY_PATH_RE = /\/(?:log|telemetry|analytics|beacon|metrics|csp)(?:[/?#_-]|$)/i;

export function isFlowUploadRpcUrl(url, pageUrl = "", postData = "", method = "POST") {
  if (String(method || "").toUpperCase() !== "POST") return false;
  const rawUrl = String(url || "");
  if (!rawUrl) return false;
  const rawPost = String(postData || "");
  if (rawUrl.includes("uploadUserImage")) return true;
  if (
    rawUrl.includes("batchexecute") &&
    (rawUrl.includes("maseQ") || rawPost.includes("maseQ"))
  ) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl);
    if (!/\/upload(?:[/?#]|$)/i.test(parsed.pathname)) return false;
    if (UPLOAD_TELEMETRY_PATH_RE.test(parsed.pathname)) return false;
    const host = parsed.hostname.toLowerCase();
    let sameOrigin = false;
    if (pageUrl) {
      try {
        sameOrigin = new URL(pageUrl).origin === parsed.origin;
      } catch {
        sameOrigin = false;
      }
    }
    return sameOrigin || UPLOAD_HOST_RE.test(host);
  } catch {
    return false;
  }
}

export async function pollUploadedAssetCandidate({
  snapshotDrawer,
  waitFn = async (ms) => new Promise((r) => setTimeout(r, ms)),
  nowFn = () => Date.now(),
  timeoutMs = DRAWER_ASSET_POLL_TIMEOUT_MS,
  pendingSpinnerExtraMs = 0,
  pollIntervalMs = DRAWER_ASSET_POLL_INTERVAL_MS,
  dedupFallbackAfterMs = DRAWER_DEDUP_FALLBACK_WAIT_MS,
  refreshDrawerFn = null,
  refreshAfterMs = DRAWER_REFRESH_AFTER_MS,
  staleRefreshAfterMs = DRAWER_STALE_REFRESH_AFTER_MS,
  maxRefreshes = DRAWER_MAX_REFRESHES,
  hasBoundChipFn = null,
  getUploadState = null,
  signal = null,
  beforeAssetKeys = null,
  beforeActiveKeys = null,
  beforeFirstKey = "",
  beforeDrawerCount = null,
  beforeUnloadedCount = 0,
  hasPreUploadSnapshot = false,
  uploadSucceeded = false,
  requireUploadMatch = false,
  uploadedMediaIds = null,
  uploadedUrlKeys = null,
} = {}) {
  const beforeSet =
    beforeAssetKeys instanceof Set ? beforeAssetKeys : new Set(beforeAssetKeys || []);
  const baselineDrawerCount = Number.isFinite(beforeDrawerCount)
    ? beforeDrawerCount
    : beforeSet.size;
  const baselineUnloadedCount =
    Number.isFinite(beforeUnloadedCount) && beforeUnloadedCount > 0 ? beforeUnloadedCount : 0;
  const effectiveMaxRefreshes =
    Number.isFinite(maxRefreshes) && maxRefreshes > 0 ? Math.floor(maxRefreshes) : 0;
  const effectiveRefreshAfterMs =
    Number.isFinite(refreshAfterMs) && refreshAfterMs >= 0
      ? refreshAfterMs
      : DRAWER_REFRESH_AFTER_MS;
  const effectiveStaleRefreshAfterMs =
    Number.isFinite(staleRefreshAfterMs) && staleRefreshAfterMs >= 0
      ? staleRefreshAfterMs
      : DRAWER_STALE_REFRESH_AFTER_MS;

  const pollStart = nowFn();
  const baseDeadline = pollStart + Math.max(0, timeoutMs);
  const extraSpinnerMs =
    Number.isFinite(pendingSpinnerExtraMs) && pendingSpinnerExtraMs > 0
      ? pendingSpinnerExtraMs
      : 0;
  const maxDeadline = baseDeadline + extraSpinnerMs;
  let lastRefreshAt = pollStart;
  let refreshCount = 0;
  let lastDrawerCount = 0;
  let lastLoadedCount = 0;
  let lastPendingPlaceholderCount = 0;
  let lastUnloadedSummaries = [];
  let polls = 0;
  let picked = null;
  let boundEarly = false;
  let uploadFailed = false;

  const resolveUploadState = () => {
    if (typeof getUploadState === "function") {
      const live = getUploadState() || {};
      return {
        curUploadSucceeded:
          live.uploadSucceeded !== undefined ? Boolean(live.uploadSucceeded) : uploadSucceeded,
        curUploadFailed: live.uploadFailed === true,
        curRequireUploadMatch:
          live.requireUploadMatch !== undefined
            ? Boolean(live.requireUploadMatch)
            : requireUploadMatch,
        curUploadedMediaIds:
          live.uploadedMediaIds !== undefined ? live.uploadedMediaIds : uploadedMediaIds,
        curUploadedUrlKeys:
          live.uploadedUrlKeys !== undefined ? live.uploadedUrlKeys : uploadedUrlKeys,
      };
    }
    return {
      curUploadSucceeded: uploadSucceeded,
      curUploadFailed: false,
      curRequireUploadMatch: requireUploadMatch,
      curUploadedMediaIds: uploadedMediaIds,
      curUploadedUrlKeys: uploadedUrlKeys,
    };
  };

  while (!signal?.aborted) {
    let {
      curUploadSucceeded,
      curUploadFailed,
      curRequireUploadMatch,
      curUploadedMediaIds,
      curUploadedUrlKeys,
    } = resolveUploadState();
    if (curUploadFailed) {
      uploadFailed = true;
      break;
    }

    if (typeof hasBoundChipFn === "function") {
      const alreadyBound = await Promise.resolve(hasBoundChipFn()).catch(() => false);
      ({
        curUploadSucceeded,
        curUploadFailed,
        curRequireUploadMatch,
        curUploadedMediaIds,
        curUploadedUrlKeys,
      } = resolveUploadState());
      if (curUploadFailed) {
        uploadFailed = true;
        break;
      }
      if (alreadyBound) {
        boundEarly = true;
        break;
      }
    }

    polls += 1;
    const prevRequireUploadMatch = curRequireUploadMatch;
    let drawerItems = (await snapshotDrawer({ requireUploadMatch: curRequireUploadMatch })) || [];
    ({
      curUploadSucceeded,
      curUploadFailed,
      curRequireUploadMatch,
      curUploadedMediaIds,
      curUploadedUrlKeys,
    } = resolveUploadState());
    if (curUploadFailed) {
      uploadFailed = true;
      break;
    }
    if (!prevRequireUploadMatch && curRequireUploadMatch) {
      drawerItems = (await snapshotDrawer({ requireUploadMatch: curRequireUploadMatch })) || [];
      ({
        curUploadSucceeded,
        curUploadFailed,
        curRequireUploadMatch,
        curUploadedMediaIds,
        curUploadedUrlKeys,
      } = resolveUploadState());
      if (curUploadFailed) {
        uploadFailed = true;
        break;
      }
    }

    lastDrawerCount = drawerItems.length;
    const unloadedItems = drawerItems.filter(
      (item) => !String(item?.normalizedKey || item?.src || "").trim()
    );
    lastPendingPlaceholderCount = unloadedItems.length;
    lastLoadedCount = drawerItems.length - lastPendingPlaceholderCount;
    lastUnloadedSummaries = unloadedItems
      .map((item) => {
        const tagSummary = String(item?.domSummary || "").trim();
        return tagSummary ? `#${item.index}(${tagSummary})` : "";
      })
      .filter(Boolean)
      .slice(0, 3);

    picked = pickUploadedAssetCandidate(drawerItems, {
      beforeAssetKeys: beforeSet,
      beforeActiveKeys,
      beforeFirstKey,
      beforeDrawerCount: baselineDrawerCount,
      beforeUnloadedCount: baselineUnloadedCount,
      hasPreUploadSnapshot,
      uploadSucceeded: curUploadSucceeded,
      allowDedupFallback: false,
      requireUploadMatch: curRequireUploadMatch,
      uploadedMediaIds: curUploadedMediaIds,
      uploadedUrlKeys: curUploadedUrlKeys,
    });
    if (picked) break;

    const hasPendingPlaceholder =
      lastPendingPlaceholderCount > baselineUnloadedCount ||
      (hasPreUploadSnapshot && drawerItems.length > baselineDrawerCount);
    const effectiveDeadline = hasPendingPlaceholder ? maxDeadline : baseDeadline;

    const now = nowFn();
    const elapsedMs = now - pollStart;
    const neededRefreshWaitMs = hasPendingPlaceholder
      ? effectiveRefreshAfterMs
      : effectiveStaleRefreshAfterMs;
    const refreshWaitMs = neededRefreshWaitMs * Math.min(refreshCount + 1, 3);

    // Google Flow frontend quirks:
    // 1. Uploading a 2K image while the drawer stays open can leave the new button.asset-item
    //    card unhydrated (empty src) indefinitely until scrolled or closed & reopened.
    // 2. An already-open drawer can retain its pre-upload asset list without inserting the newly
    //    uploaded media ID until closed & reopened.
    // Refresh the drawer without overwriting pre-upload baselines.
    if (
      (hasPendingPlaceholder || curRequireUploadMatch) &&
      curUploadSucceeded &&
      typeof refreshDrawerFn === "function" &&
      refreshCount < effectiveMaxRefreshes &&
      now - lastRefreshAt >= refreshWaitMs &&
      now < effectiveDeadline
    ) {
      refreshCount += 1;
      try {
        await refreshDrawerFn({
          attempt: refreshCount,
          drawerItems,
          unloadedIndices: unloadedItems
            .map((item) => item?.index)
            .filter((idx) => typeof idx === "number" && idx >= 0),
        });
      } catch {
        // non-fatal: continue polling safely
      }
      lastRefreshAt = nowFn();
      if (!signal?.aborted) {
        continue;
      }
      break;
    }

    if (
      !curRequireUploadMatch &&
      !hasPendingPlaceholder &&
      curUploadSucceeded &&
      hasPreUploadSnapshot &&
      beforeSet.size > 0 &&
      drawerItems.length === baselineDrawerCount &&
      elapsedMs >= dedupFallbackAfterMs
    ) {
      picked = pickUploadedAssetCandidate(drawerItems, {
        beforeAssetKeys: beforeSet,
        beforeActiveKeys,
        beforeFirstKey,
        beforeDrawerCount: baselineDrawerCount,
        beforeUnloadedCount: baselineUnloadedCount,
        hasPreUploadSnapshot,
        uploadSucceeded: curUploadSucceeded,
        allowDedupFallback: true,
        requireUploadMatch: curRequireUploadMatch,
        uploadedMediaIds: curUploadedMediaIds,
        uploadedUrlKeys: curUploadedUrlKeys,
      });
      if (picked) break;
    }

    if (nowFn() >= effectiveDeadline) break;
    const remainingMs = effectiveDeadline - nowFn();
    await waitFn(Math.min(pollIntervalMs, Math.max(0, remainingMs)));
  }

  return {
    picked,
    boundEarly,
    uploadFailed,
    lastDrawerCount,
    lastLoadedCount,
    lastPendingPlaceholderCount,
    lastUnloadedSummaries,
    refreshCount,
    polls,
  };
}

export const PROMPT_CHIP_SELECTOR = [
  "flow-prompt-box img",
  "flow-prompt-box .attachment-chip",
  "flow-prompt-box [data-testid*='ingredient' i]",
  "flow-prompt-box [data-testid*='frame-chip' i]",
  "flow-prompt-box .frame-chip:not(.empty-chip)",
  "flow-prompt-box .filled-chip",
  "flow-prompt-box [style*='background-image' i][style*='url(' i]",
].join(", ");

const ADD_TO_PROMPT_SELECTOR =
  ".cdk-overlay-pane button:has-text('Add to prompt'), .cdk-overlay-pane button[aria-label*='Add to prompt' i]";

export function formatReferenceBindDiagnostic({
  lastDrawerCount = 0,
  beforeAssetCount = 0,
  rpcIdCount = 0,
  rpcUrlCount = 0,
  picked = null,
  beforeChipCount = 0,
  afterChipCount = 0,
  bindMethod = "",
  beforeEmptyChipCount = 0,
  afterEmptyChipCount = 0,
  unloadedCount = 0,
  unloadedSummaries = [],
} = {}) {
  const pickedInfo = picked
    ? `${picked.index}:${picked.matchReason || "unknown"}`
    : "none";
  const parts = [
    `drawer=${lastDrawerCount}`,
    `before=${beforeAssetCount}`,
    `rpcIds=${rpcIdCount}`,
    `rpcUrls=${rpcUrlCount}`,
    `picked=${pickedInfo}`,
    `beforeChips=${beforeChipCount}`,
    `afterChips=${afterChipCount}`,
  ];
  if (unloadedCount > 0) {
    parts.push(`unloaded=${unloadedCount}`);
    if (Array.isArray(unloadedSummaries) && unloadedSummaries.length > 0) {
      parts.push(`unloadedDom=${unloadedSummaries.join(",")}`);
    }
  }
  if (bindMethod) {
    parts.push(`bind=${bindMethod}`);
  }
  if (beforeEmptyChipCount > 0 || afterEmptyChipCount > 0) {
    parts.push(`emptyChips=${beforeEmptyChipCount}->${afterEmptyChipCount}`);
  }
  return parts.join(", ");
}

export async function bindPickedAssetToPrompt(
  page,
  { picked, chipLocator, beforeChipCount = 0, settleMs = 500 } = {}
) {
  if (!picked || typeof picked.index !== "number" || picked.index < 0) {
    return { attempted: false, method: "none", bound: false };
  }

  const targetBtn = page.locator(".cdk-overlay-pane button.asset-item").nth(picked.index);
  if (!(await waitVisible(targetBtn, 1500))) {
    return { attempted: false, method: "target_not_visible", bound: false };
  }

  const isBoundNow = async () => (await chipLocator.count().catch(() => 0)) > beforeChipCount;
  const waitSettle = async () => {
    if (settleMs > 0) {
      await page.waitForTimeout(settleMs);
    }
  };

  const tryClickAddToPrompt = async (timeoutMs = 1500) => {
    const addToPromptBtn = page.locator(ADD_TO_PROMPT_SELECTOR).first();
    if (!(await waitVisible(addToPromptBtn, timeoutMs))) {
      return false;
    }
    const disabled = await addToPromptBtn.isDisabled().catch(() => false);
    const ariaDisabled = await addToPromptBtn
      .getAttribute("aria-disabled")
      .then((val) => val === "true")
      .catch(() => false);
    if (disabled || ariaDisabled) {
      return false;
    }
    const clicked = await addToPromptBtn
      .click({ timeout: 2500 })
      .then(() => true)
      .catch(() => false);
    if (!clicked) {
      return false;
    }
    await waitSettle();
    return true;
  };

  // Step 1: Click the exact matched asset-item chosen by pickUploadedAssetCandidate.
  let targetClicked = await targetBtn
    .click({ timeout: 3000 })
    .then(() => true)
    .catch(() => false);

  if (!targetClicked) {
    // Playwright click failed (e.g. intercepted/animation); try a native DOM click BEFORE
    // touching Add to prompt so we never confirm a stale pre-selected asset.
    targetClicked = await targetBtn
      .evaluate((el) => el.click())
      .then(() => true)
      .catch(() => false);
    if (!targetClicked) {
      return { attempted: true, method: "target_click_failed", bound: await isBoundNow() };
    }
    await waitSettle();
    if (await isBoundNow()) {
      return { attempted: true, method: "target_dom_click", bound: true };
    }
    const addClicked = await tryClickAddToPrompt(1500);
    return {
      attempted: true,
      method: addClicked ? "target_dom_click+add_to_prompt" : "target_dom_click",
      bound: await isBoundNow(),
    };
  }

  await waitSettle();
  if (await isBoundNow()) {
    return { attempted: true, method: "target_click", bound: true };
  }

  // Step 2: In Flow drawers (incl. Frames Start/End), clicking button.asset-item often only
  // selects/highlights the item and requires clicking "Add to prompt" to bind into flow-prompt-box.
  // Safe here because we explicitly clicked `picked`'s targetBtn above.
  const addClickedAfterSelect = await tryClickAddToPrompt(1500);
  if (await isBoundNow()) {
    return { attempted: true, method: "target_click+add_to_prompt", bound: true };
  }

  // Step 3: If still unbound and the drawer stayed open, fall back to a native DOM click on targetBtn
  // (covers dropped pointer clicks, double-click confirmation, or toggling back an already-active item).
  let usedDomFallback = false;
  let addClickedAfterDom = false;
  if (await waitVisible(targetBtn, 500)) {
    usedDomFallback = await targetBtn
      .evaluate((el) => el.click())
      .then(() => true)
      .catch(() => false);
    if (usedDomFallback) {
      await waitSettle();
      if (await isBoundNow()) {
        const methods = ["target_click"];
        if (addClickedAfterSelect) methods.push("add_to_prompt");
        methods.push("target_dom_click");
        return { attempted: true, method: methods.join("+"), bound: true };
      }
      if (!addClickedAfterSelect) {
        addClickedAfterDom = await tryClickAddToPrompt(800);
      }
    }
  }

  const methods = ["target_click"];
  if (addClickedAfterSelect) methods.push("add_to_prompt");
  if (usedDomFallback) methods.push("target_dom_click");
  if (addClickedAfterDom) methods.push("add_to_prompt");
  return {
    attempted: true,
    method: methods.join("+"),
    bound: await isBoundNow(),
  };
}

async function uploadSingleFileViaTrigger(
  page,
  triggerLocator,
  filePath,
  signal,
  { verifyImageIdentity = false } = {}
) {
  assertNotAborted(signal);

  const projectId = extractUuidFromText(page.url())?.toLowerCase() || "";
  const chipLocator = page.locator(PROMPT_CHIP_SELECTOR);
  const emptyChipLocator = page.locator("flow-prompt-box .empty-chip");
  const beforeChipCount = await chipLocator.count().catch(() => 0);
  const beforeEmptyChipCount = await emptyChipLocator.count().catch(() => 0);
  const beforePromptImgs = await snapshotPromptBoxImages(page, projectId);
  const beforePromptImgKeys = new Set(
    beforePromptImgs.map((img) => img.normalizedKey || img.src).filter(Boolean)
  );
  const beforeAssetKeys = new Set();
  const beforeAssetMediaIds = new Set();
  const beforeActiveKeys = new Set();
  let beforeFirstKey = "";
  let beforeDrawerCount = null;
  let beforeUnloadedCount = 0;
  let hasPreUploadSnapshot = false;
  let lastDrawerCount = 0;
  let lastUnloadedCount = 0;
  let lastUnloadedSummaries = [];
  let picked = null;
  let bindResult = null;
  const uploadedMediaIds = new Set();
  const uploadedUrlKeys = new Set();
  const confirmedUploadIds = new Set();
  const confirmedUploadUrls = new Set();
  const rpcUrlToMediaIds = new Map();
  let uploadCaptureArmed = false;
  let uploadRpcPromise = Promise.resolve(null);
  let uploadRes = null;
  let uploadRpcSeq = 0;
  let lastUploadRpcErrorSeq = 0;
  let lastUploadRpcOkSeq = 0;
  const uploadResSeqMap = new WeakMap();
  let uploadRpcHasError = false;
  let lateUploadRpcOk = false;
  let lateUploadRpcError = false;
  let lateUploadHttpStatus = 0;

  const isExplicitUploadPath = (rawUrl) => {
    const u = String(rawUrl || "");
    if (u.includes("uploadUserImage")) return true;
    try {
      return /\/upload(?:[/?#]|$)/i.test(new URL(u).pathname);
    } catch {
      return false;
    }
  };

  const getUploadState = () => {
    const uploadFailed = Boolean(uploadRpcHasError || lateUploadRpcError);
    const uploadSucceeded =
      !uploadFailed &&
      (lateUploadRpcOk || uploadedMediaIds.size > 0 || uploadedUrlKeys.size > 0);
    const requireUploadMatch =
      Boolean(verifyImageIdentity) &&
      (confirmedUploadIds.size > 0 || confirmedUploadUrls.size > 0);
    return {
      uploadSucceeded,
      uploadFailed,
      uploadHttpStatus:
        lateUploadHttpStatus || (uploadRes && !uploadRes.ok() ? uploadRes.status() : 0),
      requireUploadMatch,
      uploadedMediaIds: requireUploadMatch ? confirmedUploadIds : uploadedMediaIds,
      uploadedUrlKeys: requireUploadMatch ? confirmedUploadUrls : uploadedUrlKeys,
    };
  };

  const throwIfUploadFailed = async ({ force = false, clearAttachments = false } = {}) => {
    const failedState = getUploadState();
    if (!force && !failedState.uploadFailed) return;
    if (clearAttachments) {
      await clearStalePromptAttachments(page);
    }
    const statusDetail = failedState.uploadHttpStatus
      ? `HTTP ${failedState.uploadHttpStatus}`
      : "RPC 返回错误";
    throw new FlowBrowserError(
      "REFERENCE_ERROR",
      `参考图上传失败 (${statusDetail})，已中止提交: ${path.basename(filePath)}`
    );
  };

  const recordRpcUrlMediaId = (urlKey, mediaId) => {
    const key = String(urlKey || "").trim();
    const id = String(mediaId || "").trim().toLowerCase();
    if (!key || !id || id === projectId) return;
    let bucket = rpcUrlToMediaIds.get(key);
    if (!bucket) {
      bucket = new Set();
      rpcUrlToMediaIds.set(key, bucket);
    }
    bucket.add(id);
  };

  const isUploadRpcResponse = (res) =>
    isFlowUploadRpcUrl(res.url(), page.url(), res.request().postData() || "", res.request().method());

  const onAnyUploadResponse = async (res) => {
    try {
      const isMatchedUploadRpc = isUploadRpcResponse(res);
      const attemptSeq = isMatchedUploadRpc ? ++uploadRpcSeq : 0;
      if (isMatchedUploadRpc) {
        uploadResSeqMap.set(res, attemptSeq);
      }
      if (!res.ok()) {
        if (isMatchedUploadRpc && attemptSeq >= lastUploadRpcOkSeq) {
          lastUploadRpcErrorSeq = attemptSeq;
          lateUploadRpcError = true;
          lateUploadHttpStatus = res.status();
        }
        return;
      }
      if (res.request().method() !== "POST") return;
      const url = res.url();
      if (!url.includes("batchexecute") && !url.includes("upload")) return;
      const postData = res.request().postData() || "";
      const isMaseQ = url.includes("maseQ") || postData.includes("maseQ");
      const text = await res.text().catch(() => "");
      if (!text) return;
      let parsedBatch = null;
      if (url.includes("batchexecute")) {
        parsedBatch = parseBatchExecuteResponse(text);
        for (const [mappedUrl, mappedId] of extractMediaIdMapFromBatchExecute(text, projectId)) {
          recordRpcUrlMediaId(mappedUrl, mappedId);
        }
        if (
          !isMaseQ &&
          parsedBatch.frames.length > 0 &&
          parsedBatch.frames.every((f) => f.rpcId && AUXILIARY_RPCS.has(f.rpcId))
        ) {
          return;
        }
      }

      if (isMatchedUploadRpc) {
        if (parsedBatch && getBatchExecuteRpcError(parsedBatch, "maseQ")) {
          if (attemptSeq >= lastUploadRpcOkSeq) {
            lastUploadRpcErrorSeq = attemptSeq;
            lateUploadRpcError = true;
          }
          return;
        }
        const confirmed = extractConfirmedUploadIdentity(text, {
          url,
          projectId,
        });
        for (const id of confirmed.mediaIds) {
          uploadedMediaIds.add(id);
          if (verifyImageIdentity) confirmedUploadIds.add(id);
        }
        for (const norm of confirmed.urlKeys) {
          uploadedUrlKeys.add(norm);
          if (verifyImageIdentity) confirmedUploadUrls.add(norm);
        }
        const hasConfirmedIdentity = confirmed.mediaIds.size > 0 || confirmed.urlKeys.size > 0;
        if (
          (hasConfirmedIdentity || isExplicitUploadPath(url)) &&
          attemptSeq >= lastUploadRpcErrorSeq
        ) {
          lastUploadRpcOkSeq = attemptSeq;
          lateUploadRpcError = false;
          lateUploadHttpStatus = 0;
          uploadRpcHasError = false;
          lateUploadRpcOk = true;
        }
      }

      const dataPayloads = [];
      if (parsedBatch) {
        const hasMaseQFrame =
          isMaseQ && parsedBatch.frames.some((f) => f.rpcId === "maseQ" && f.data !== null);
        for (const frame of parsedBatch.frames) {
          if (!frame?.data) continue;
          if (frame.rpcId && AUXILIARY_RPCS.has(frame.rpcId)) continue;
          if (hasMaseQFrame && frame.rpcId !== "maseQ") continue;
          dataPayloads.push(frame.data);
        }
      } else {
        try {
          dataPayloads.push(JSON.parse(text.replace(/^\)\]\}'\s*/, "")));
        } catch {
          dataPayloads.push(text);
        }
      }

      for (const payload of dataPayloads) {
        const extracted = extractGenerationMedia(payload);
        for (const id of extracted.mediaIds || []) {
          const lower = String(id || "").trim().toLowerCase();
          if (lower && lower !== projectId && (isMaseQ || !beforeAssetMediaIds.has(lower))) {
            uploadedMediaIds.add(lower);
          }
        }
        for (const u of extracted.urls || extracted.mediaUrls || []) {
          const norm = normalizeMediaUrlForSyncKey(u);
          if (norm && (isMaseQ || !beforeAssetKeys.has(norm))) {
            uploadedUrlKeys.add(norm);
          }
        }
      }
      if (!parsedBatch) {
        for (const uid of extractNormalizedUuids(text, projectId)) {
          if (uid && (isMaseQ || !beforeAssetMediaIds.has(uid))) {
            uploadedMediaIds.add(uid);
          }
        }
      }
    } catch {
      // non-fatal
    }
  };

  // Arm response listeners ONLY right before submitting the file, so drawer-opening asset-list RPCs
  // cannot pollute uploadedMediaIds or prematurely consume uploadRpcPromise.
  const armUploadCapture = () => {
    if (uploadCaptureArmed) return;
    uploadCaptureArmed = true;
    page.on("response", onAnyUploadResponse);
    uploadRpcPromise = page
      .waitForResponse(isUploadRpcResponse, { timeout: UPLOAD_RPC_WAIT_TIMEOUT_MS })
      .catch(() => null);
  };

  const agreeBtnSelector =
    ".cdk-overlay-pane button:has-text('I agree'), .cdk-overlay-pane button:has-text('Agree'), .cdk-overlay-pane button:has-text('Continue')";

  try {
    let fileInput = page.locator("input[type='file']").first();
    if (await waitVisible(triggerLocator, 2000)) {
      await triggerLocator.click({ timeout: 2500 }).catch(() => {});
      await page.waitForTimeout(300);

      const preAgreeBtn = page.locator(agreeBtnSelector).first();
      if (await waitVisible(preAgreeBtn, 500)) {
        await preAgreeBtn.click({ timeout: 1500 }).catch(() => {});
        await page.waitForTimeout(300);
      }

      // Wait for drawer thumbnails to finish rendering before snapshotting historical assets
      const preDrawerItems = await snapshotStableDrawerAssets(page, 1800, signal);
      hasPreUploadSnapshot = true;
      beforeDrawerCount = preDrawerItems.length;
      beforeUnloadedCount = preDrawerItems.filter(
        (item) => !String(item?.normalizedKey || item?.src || "").trim()
      ).length;
      beforeFirstKey = String(preDrawerItems[0]?.normalizedKey || preDrawerItems[0]?.src || "").trim();
      for (const item of preDrawerItems) {
        const key = item.normalizedKey || item.src;
        if (key) {
          beforeAssetKeys.add(key);
          if (item.isActive) beforeActiveKeys.add(key);
        }
        for (const mid of item.mediaIds || []) {
          if (mid) beforeAssetMediaIds.add(mid);
        }
      }

      const uploadMenuBtn = page
        .locator(
          ".cdk-overlay-pane button:has-text('Upload media'), .cdk-overlay-pane button:has-text('Upload'), .cdk-overlay-pane [role='menuitem']:has-text('Upload')"
        )
        .first();

      if (await waitVisible(uploadMenuBtn, 2000)) {
        const [chooser] = await Promise.all([
          page.waitForEvent("filechooser", { timeout: 8000 }).catch(() => null),
          uploadMenuBtn.click({ timeout: 2500 }).catch(() => {}),
        ]);
        if (chooser) {
          armUploadCapture();
          await chooser.setFiles(filePath);
        } else {
          fileInput = page.locator("input[type='file']").first();
          if ((await fileInput.count().catch(() => 0)) === 0) {
            throw new FlowBrowserError(
              "REFERENCE_ERROR",
              `点击 Upload 后未弹出文件选择器，无法上传: ${filePath}`
            );
          }
          armUploadCapture();
          await fileInput.setInputFiles(filePath);
        }
      } else if ((await fileInput.count().catch(() => 0)) > 0) {
        armUploadCapture();
        await fileInput.setInputFiles(filePath);
      } else {
        throw new FlowBrowserError(
          "REFERENCE_ERROR",
          `未找到参考图上传控件，无法上传文件: ${filePath}`
        );
      }
    } else if ((await fileInput.count().catch(() => 0)) > 0) {
      armUploadCapture();
      await fileInput.setInputFiles(filePath);
    } else {
      throw new FlowBrowserError(
        "REFERENCE_ERROR",
        `未找到参考图添加按钮，无法上传文件: ${filePath}`
      );
    }

    // Flow shows "Rights to use this image -> I agree" AFTER selecting a file for the first time
    const postAgreeBtn = page.locator(agreeBtnSelector).first();
    if (await waitVisible(postAgreeBtn, 1500)) {
      await postAgreeBtn.click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(400);
    }

    // Race uploadRpcPromise against verified drawer/chip changes so a rotated RPC ID never stalls.
    // When verifyImageIdentity is active, grant a short grace window after UI changes so the
    // maseQ upload response can settle and supply confirmed media IDs without stalling 90s if rotated.
    let rpcSettled = false;
    uploadRpcPromise.then((res) => {
      uploadRes = res;
      rpcSettled = true;
    });
    const isRemoteAssetKey = (key) => Boolean(key) && !/^(?:blob:|data:)/i.test(key);
    const waitDeadline = Date.now() + UPLOAD_RPC_WAIT_TIMEOUT_MS;
    let uiObservedAt = 0;
    while (!rpcSettled && Date.now() < waitDeadline && !signal?.aborted) {
      let uiChanged = false;
      if (verifyImageIdentity) {
        if ((await chipLocator.count().catch(() => 0)) > beforeChipCount) {
          const probePromptImgs = await snapshotPromptBoxImages(page, projectId);
          const hasRemotePromptImg = probePromptImgs.some((img) => {
            const key = img.normalizedKey || img.src;
            return isRemoteAssetKey(key) && !beforePromptImgKeys.has(key);
          });
          if (hasRemotePromptImg) {
            uiChanged = true;
          }
        }
        if (!uiChanged && hasPreUploadSnapshot && beforeUnloadedCount === 0) {
          const probeItems = await snapshotDrawerAssetItems(page);
          const newRemoteItem = probeItems.find((item) => {
            const key = item.normalizedKey || item.src;
            return isRemoteAssetKey(key) && !beforeAssetKeys.has(key);
          });
          if (newRemoteItem) {
            uiChanged = true;
          }
        }
      } else {
        if ((await chipLocator.count().catch(() => 0)) > beforeChipCount) {
          uiChanged = true;
        } else if (uploadedMediaIds.size > 0 || uploadedUrlKeys.size > 0) {
          uiChanged = true;
        } else if (hasPreUploadSnapshot) {
          const probeItems = await snapshotDrawerAssetItems(page);
          const newItem = probeItems.find((item) => {
            const key = item.normalizedKey || item.src;
            return Boolean(key) && !beforeAssetKeys.has(key);
          });
          if (newItem) {
            uiChanged = true;
          }
        }
      }
      if (uiChanged) {
        if (!verifyImageIdentity) {
          break;
        }
        if (!uiObservedAt) {
          uiObservedAt = Date.now();
        } else if (Date.now() - uiObservedAt >= UPLOAD_RPC_GRACE_AFTER_UI_MS) {
          break;
        }
      }
      await page.waitForTimeout(250);
    }
    assertNotAborted(signal);
    if (uploadRes && !uploadRes.ok()) {
      throw new FlowBrowserError(
        "REFERENCE_ERROR",
        `参考图上传 RPC 返回 HTTP ${uploadRes.status()}`
      );
    }
    if (uploadRes) {
      const uploadResSeq = uploadResSeqMap.get(uploadRes) || ++uploadRpcSeq;
      const uploadText = await uploadRes.text().catch(() => "");
      if (uploadText) {
        const uploadUrl = uploadRes.url();
        const isBatchUpload = uploadUrl.includes("batchexecute");
        let thisUploadHasError = false;
        if (isBatchUpload) {
          const parsedUpload = parseBatchExecuteResponse(uploadText);
          if (getBatchExecuteRpcError(parsedUpload, "maseQ")) {
            if (uploadResSeq >= lastUploadRpcOkSeq) {
              lastUploadRpcErrorSeq = uploadResSeq;
              uploadRpcHasError = true;
              lateUploadRpcError = true;
            }
            thisUploadHasError = true;
          }
        }
        if (!thisUploadHasError) {
          const confirmed = extractConfirmedUploadIdentity(uploadText, {
            url: uploadUrl,
            projectId,
          });
          for (const id of confirmed.mediaIds) {
            uploadedMediaIds.add(id);
            if (verifyImageIdentity) confirmedUploadIds.add(id);
          }
          for (const norm of confirmed.urlKeys) {
            uploadedUrlKeys.add(norm);
            if (verifyImageIdentity) confirmedUploadUrls.add(norm);
          }
          for (const [mappedUrl, mappedId] of extractMediaIdMapFromBatchExecute(
            uploadText,
            projectId
          )) {
            recordRpcUrlMediaId(mappedUrl, mappedId);
          }
          if (!isBatchUpload) {
            for (const uid of extractNormalizedUuids(uploadText, projectId)) {
              uploadedMediaIds.add(uid);
            }
          }
          const hasConfirmedIdentity = confirmed.mediaIds.size > 0 || confirmed.urlKeys.size > 0;
          if (
            (hasConfirmedIdentity || isExplicitUploadPath(uploadUrl)) &&
            uploadResSeq >= lastUploadRpcErrorSeq
          ) {
            lastUploadRpcOkSeq = uploadResSeq;
            lateUploadRpcError = false;
            lateUploadHttpStatus = 0;
            uploadRpcHasError = false;
            lateUploadRpcOk = true;
          }
        }
      }
    }

    assertNotAborted(signal);
    await throwIfUploadFailed({
      clearAttachments: (await chipLocator.count().catch(() => 0)) > beforeChipCount,
    });

    const snapshotDrawerWithIdentity = async ({ requireUploadMatch: overrideRequireMatch } = {}) => {
      const drawerSnapshot = await snapshotDrawerAssetItems(page);
      const shouldIdentify =
        overrideRequireMatch !== undefined
          ? Boolean(overrideRequireMatch)
          : getUploadState().requireUploadMatch;
      return shouldIdentify
        ? identifyImagesFromGallery(page, drawerSnapshot, rpcUrlToMediaIds)
        : drawerSnapshot;
    };

    await page.waitForTimeout(700);
    if ((await chipLocator.count().catch(() => 0)) <= beforeChipCount) {
      const hasBoundChipFn = async () => (await chipLocator.count().catch(() => 0)) > beforeChipCount;
      const refreshDrawerFn = triggerLocator
        ? async ({ unloadedIndices = [] } = {}) => {
            try {
              if (signal?.aborted || (await hasBoundChipFn())) return;

              // First try scrolling the unloaded placeholder card into view inside the open overlay
              // in case IntersectionObserver lazy-loading paused thumbnail hydration.
              const assetBtns = page.locator(".cdk-overlay-pane button.asset-item");
              if (unloadedIndices.length > 0 && (await assetBtns.count().catch(() => 0)) > unloadedIndices[0]) {
                await assetBtns
                  .nth(unloadedIndices[0])
                  .scrollIntoViewIfNeeded({ timeout: 1000 })
                  .catch(() => {});
                if (signal?.aborted) return;
                await page.waitForTimeout(300);
                if (signal?.aborted) return;
                const afterScroll = await snapshotDrawerWithIdentity();
                const curState = getUploadState();
                const scrollPicked = pickUploadedAssetCandidate(afterScroll, {
                  beforeAssetKeys,
                  beforeActiveKeys,
                  beforeFirstKey,
                  beforeDrawerCount,
                  beforeUnloadedCount,
                  hasPreUploadSnapshot,
                  uploadSucceeded: curState.uploadSucceeded,
                  allowDedupFallback: false,
                  requireUploadMatch: curState.requireUploadMatch,
                  uploadedMediaIds: curState.uploadedMediaIds,
                  uploadedUrlKeys: curState.uploadedUrlKeys,
                });
                if (
                  scrollPicked &&
                  (scrollPicked.matchReason === "upload_rpc" ||
                    scrollPicked.matchReason === "new_drawer_item")
                ) {
                  return;
                }
              }

              if (signal?.aborted || (await hasBoundChipFn())) return;

              // Guard: we need a valid triggerLocator to reopen the drawer.
              if ((await triggerLocator.count().catch(() => 0)) === 0) {
                return;
              }

              // If an overlay / drawer is currently open (including an empty project drawer with
              // 0 asset-items), close it and explicitly confirm it is hidden before touching triggerLocator.
              const overlayPane = page.locator(".cdk-overlay-pane:visible");
              const isOverlayOpen = async () =>
                (await assetBtns.count().catch(() => 0)) > 0 ||
                (await overlayPane.count().catch(() => 0)) > 0;

              if (await isOverlayOpen()) {
                await page.keyboard.press("Escape").catch(() => {});
                await overlayPane
                  .first()
                  .waitFor({ state: "hidden", timeout: 1500 })
                  .catch(() => {});
                await assetBtns
                  .first()
                  .waitFor({ state: "hidden", timeout: 500 })
                  .catch(() => {});

                if (signal?.aborted) return;
                if (await isOverlayOpen()) {
                  const backdrop = page.locator(".cdk-overlay-backdrop").first();
                  if (await waitVisible(backdrop, 300)) {
                    await backdrop.click({ timeout: 1000, force: true }).catch(() => {});
                    await overlayPane
                      .first()
                      .waitFor({ state: "hidden", timeout: 1000 })
                      .catch(() => {});
                    await assetBtns
                      .first()
                      .waitFor({ state: "hidden", timeout: 500 })
                      .catch(() => {});
                  }
                }
                if (await isOverlayOpen()) {
                  // Drawer did not close; never click triggerLocator while overlay is still open.
                  return;
                }
              }

              await page.waitForTimeout(200);
              if (signal?.aborted || (await hasBoundChipFn())) return;

              if (await waitVisible(triggerLocator, 2000)) {
                if (signal?.aborted) return;
                await triggerLocator.click({ timeout: 2500 }).catch(() => {});
                await page.waitForTimeout(500);
                if (signal?.aborted) return;

                const reopenAgreeBtn = page.locator(agreeBtnSelector).first();
                if (await waitVisible(reopenAgreeBtn, 500)) {
                  if (signal?.aborted) return;
                  await reopenAgreeBtn.click({ timeout: 1500 }).catch(() => {});
                  await page.waitForTimeout(300);
                }

                if (signal?.aborted) return;
                await snapshotStableDrawerAssets(page, 1800, signal);
              }
            } catch {
              // non-fatal: let polling continue safely
            }
          }
        : null;

      // Poll for the newly uploaded item in the drawer (waiting up to 60s, plus up to 60s extra
      // while a pending placeholder/spinner is visible) and match strictly via pickUploadedAssetCandidate.
      // Never blindly click stale `.asset-item-active` or pre-selected `Add to prompt` BEFORE selecting `picked`!
      const pollResult = await pollUploadedAssetCandidate({
        snapshotDrawer: snapshotDrawerWithIdentity,
        waitFn: (ms) => page.waitForTimeout(ms),
        timeoutMs: DRAWER_ASSET_POLL_TIMEOUT_MS,
        pendingSpinnerExtraMs: DRAWER_PENDING_SPINNER_EXTRA_MS,
        pollIntervalMs: DRAWER_ASSET_POLL_INTERVAL_MS,
        dedupFallbackAfterMs: DRAWER_DEDUP_FALLBACK_WAIT_MS,
        refreshDrawerFn,
        refreshAfterMs: DRAWER_REFRESH_AFTER_MS,
        staleRefreshAfterMs: DRAWER_STALE_REFRESH_AFTER_MS,
        maxRefreshes: DRAWER_MAX_REFRESHES,
        hasBoundChipFn,
        getUploadState,
        signal,
        beforeAssetKeys,
        beforeActiveKeys,
        beforeFirstKey,
        beforeDrawerCount,
        beforeUnloadedCount,
        hasPreUploadSnapshot,
      });
      assertNotAborted(signal);
      if (pollResult.uploadFailed || getUploadState().uploadFailed) {
        await throwIfUploadFailed({
          force: true,
          clearAttachments: (await chipLocator.count().catch(() => 0)) > beforeChipCount,
        });
      }
      lastDrawerCount = pollResult.lastDrawerCount;
      lastUnloadedCount = pollResult.lastPendingPlaceholderCount;
      lastUnloadedSummaries = pollResult.lastUnloadedSummaries || [];
      picked = pollResult.picked;
      if (picked && !pollResult.boundEarly) {
        bindResult = await bindPickedAssetToPrompt(page, {
          picked,
          chipLocator,
          beforeChipCount,
        });
      }
    }

    assertNotAborted(signal);
    const bound = await page
      .waitForFunction(
        ({ selector, prevCount }) => document.querySelectorAll(selector).length > prevCount,
        { selector: PROMPT_CHIP_SELECTOR, prevCount: beforeChipCount },
        { timeout: PROMPT_CHIP_BIND_TIMEOUT_MS }
      )
      .then(() => true)
      .catch(() => false);

    assertNotAborted(signal);
    const afterChipCount = await chipLocator.count().catch(() => 0);
    await throwIfUploadFailed({ clearAttachments: afterChipCount > beforeChipCount });
    if (!bound && afterChipCount <= beforeChipCount) {
      const afterEmptyChipCount = await emptyChipLocator.count().catch(() => 0);
      const diagUploadState = getUploadState();
      const diag = formatReferenceBindDiagnostic({
        lastDrawerCount,
        beforeAssetCount: beforeAssetKeys.size,
        rpcIdCount: diagUploadState.uploadedMediaIds.size,
        rpcUrlCount: diagUploadState.uploadedUrlKeys.size,
        picked,
        beforeChipCount,
        afterChipCount,
        bindMethod: bindResult?.method || "",
        beforeEmptyChipCount,
        afterEmptyChipCount,
        unloadedCount: lastUnloadedCount,
        unloadedSummaries: lastUnloadedSummaries,
      });
      throw new FlowBrowserError(
        "REFERENCE_ERROR",
        `参考图已上传但未能在素材抽屉中匹配并绑定到提示框插槽，已中止提交以防误选旧图: ${path.basename(filePath)} (${diag})`
      );
    }

    // Verify that the newly bound image inside flow-prompt-box matches the uploaded reference
    // and is NOT a stale historical drawer asset.
    // Under requireUploadMatch, allow a brief bounded poll for chip <img> / gallery data-media-id
    // hydration while failing fast whenever a confirmed historical asset is detected.
    const initialVerifyState = getUploadState();
    let verifyDeadline = initialVerifyState.requireUploadMatch
      ? Date.now() + PROMPT_VERIFY_POLL_TIMEOUT_MS
      : Date.now();
    let requireMatchDeadlineExtended = initialVerifyState.requireUploadMatch;
    let finalCheck = null;
    let finalRequireUploadMatch = initialVerifyState.requireUploadMatch;
    while (true) {
      assertNotAborted(signal);
      const verifyState = getUploadState();
      if (verifyState.uploadFailed) {
        await throwIfUploadFailed({ clearAttachments: true });
      }
      if (!requireMatchDeadlineExtended && verifyState.requireUploadMatch) {
        verifyDeadline = Date.now() + PROMPT_VERIFY_POLL_TIMEOUT_MS;
        requireMatchDeadlineExtended = true;
      }
      finalRequireUploadMatch = verifyState.requireUploadMatch;
      const promptSnapshot = await snapshotPromptBoxImages(page, projectId);
      const afterPromptImgs = verifyState.requireUploadMatch
        ? await identifyImagesFromGallery(page, promptSnapshot, rpcUrlToMediaIds)
        : promptSnapshot;
      if (!verifyState.requireUploadMatch && afterPromptImgs.length <= beforePromptImgs.length) {
        finalCheck = null;
        break;
      }
      const expectedIsDedup =
        picked?.matchReason === "newly_activated_dedup" ||
        picked?.matchReason === "dedup_promoted_top";
      finalCheck = verifyBoundPromptImages(beforePromptImgKeys, afterPromptImgs, {
        beforeAssetKeys,
        hasPreUploadSnapshot,
        expectedIsDedup,
        requireUploadMatch: verifyState.requireUploadMatch,
        uploadedMediaIds: verifyState.uploadedMediaIds,
        uploadedUrlKeys: verifyState.uploadedUrlKeys,
        expectedAssetKey: picked?.normalizedKey || picked?.src || "",
      });
      if (finalCheck.ok || !verifyState.requireUploadMatch) {
        break;
      }
      const boundKey = String(
        finalCheck.boundImg?.normalizedKey || finalCheck.boundImg?.src || ""
      ).trim();
      const boundIds = Array.isArray(finalCheck.boundImg?.mediaIds)
        ? finalCheck.boundImg.mediaIds
        : [];
      const confirmedHistoricalMismatch =
        finalCheck.reason === "upload_identity_mismatch" &&
        ((boundKey && beforeAssetKeys.has(boundKey)) || boundIds.length > 0);
      if (confirmedHistoricalMismatch || Date.now() >= verifyDeadline) {
        break;
      }
      await page.waitForTimeout(PROMPT_VERIFY_POLL_INTERVAL_MS);
    }

    assertNotAborted(signal);
    await throwIfUploadFailed({ clearAttachments: true });
    if (finalCheck && !finalCheck.ok && (finalRequireUploadMatch || finalCheck.reason === "stale_historical_asset")) {
      await clearStalePromptAttachments(page);
      throw new FlowBrowserError(
        "REFERENCE_ERROR",
        finalRequireUploadMatch
          ? `无法确认提示框中绑定的是本次上传的参考图，已中止提交以防串图: ${path.basename(filePath)}`
          : `检测到提示框误绑定了历史素材而非本次上传的参考图，已中止提交以防串图: ${path.basename(filePath)}`
      );
    }
  } finally {
    if (uploadCaptureArmed) {
      page.off("response", onAnyUploadResponse);
    }
  }
}

async function clearStalePromptAttachments(page) {
  const removeBtnLocator = page.locator(
    "flow-prompt-box .attachment-chip button, flow-prompt-box [data-testid*='ingredient' i] button, flow-prompt-box button[aria-label*='Remove' i], flow-prompt-box button[aria-label*='Delete' i]"
  );
  for (let i = 0; i < 8; i++) {
    const btn = removeBtnLocator.first();
    if (!(await waitVisible(btn, 250))) break;
    await btn.click({ timeout: 1500 }).catch(() => {});
    await page.waitForTimeout(150);
  }
}

async function uploadReferenceFiles(
  page,
  {
    mode,
    videoMode,
    referenceImagePaths,
    endFramePath,
    signal,
    compressLargeReferenceImages = false,
  }
) {
  const tempFiles = [];
  try {
    const preparedRefs = (referenceImagePaths || []).map((filePath) => {
      const res = prepareReferenceImageForUpload(filePath, {
        enabled: compressLargeReferenceImages,
      });
      if (res.tempFile) tempFiles.push(res.tempFile);
      return res.path;
    });
    let preparedEndFrame = endFramePath;
    if (endFramePath) {
      const res = prepareReferenceImageForUpload(endFramePath, {
        enabled: compressLargeReferenceImages,
      });
      if (res.tempFile) tempFiles.push(res.tempFile);
      preparedEndFrame = res.path;
    }

    // Clear any residual attachment chips left in flow-prompt-box from a previous run
    await clearStalePromptAttachments(page);

    const isFramesMode =
      mode === "video" &&
      (Boolean(preparedEndFrame) ||
        (videoMode ? videoMode === "frames" : preparedRefs.length === 1));

    if (isFramesMode) {
      if (preparedRefs[0]) {
        const startChip = page.locator("flow-prompt-box .empty-chip:has-text('Start')").first();
        const fallbackAdd = page
          .locator("button[aria-label='Add ingredients to the prompt box'], flow-prompt-box button.add-menu-trigger")
          .first();
        const trigger = (await waitVisible(startChip, 1000)) ? startChip : fallbackAdd;
        await uploadSingleFileViaTrigger(page, trigger, preparedRefs[0], signal);
      }
      if (preparedEndFrame) {
        const endChip = page.locator("flow-prompt-box .empty-chip:has-text('End')").first();
        if (!(await waitVisible(endChip, 1500))) {
          throw new FlowBrowserError(
            "REFERENCE_ERROR",
            "未找到 Video Frames 模式下的 End 尾帧插槽 (.empty-chip:has-text('End'))。"
          );
        }
        await uploadSingleFileViaTrigger(page, endChip, preparedEndFrame, signal);
      }
    } else {
      const addBtn = page
        .locator(
          "button[aria-label='Add ingredients to the prompt box'], flow-prompt-box button.add-menu-trigger, flow-prompt-box button:has(mat-icon:text-is('add'))"
        )
        .first();
      for (const filePath of preparedRefs) {
        await uploadSingleFileViaTrigger(page, addBtn, filePath, signal, {
          verifyImageIdentity: mode === "image",
        });
      }
    }

    const chipCount = await page
      .locator(PROMPT_CHIP_SELECTOR)
      .count()
      .catch(() => 0);
    if (chipCount === 0) {
      throw new FlowBrowserError(
        "REFERENCE_ERROR",
        "参考图上传后未能确认绑定到提示词输入框 (未检测到附件 Chip)。"
      );
    }
  } finally {
    for (const tmp of tempFiles) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // ignore temp cleanup errors
      }
    }
  }
}

async function resolveVideoTileThumbs(page) {
  return page
    .evaluate(() => {
      return Array.from(document.querySelectorAll("flow-video-tile img.thumbnail, flow-video-tile img"))
        .map((img) => img.currentSrc || img.src || img.getAttribute("src") || "")
        .filter(Boolean);
    })
    .catch(() => []);
}

async function resolveVideoUrlsWithHover(page, previousUrlsSet, previousThumbsSet) {
  const direct = await resolveMediaUrlsFromDom(page, "video", previousUrlsSet);
  if (direct.length > 0) return direct;

  // flow-video-tile lazily mounts <video src> on hover
  const tiles = page.locator("flow-video-tile");
  const count = await tiles.count().catch(() => 0);
  const collected = [];
  for (let i = 0; i < Math.min(count, 8); i++) {
    const tile = tiles.nth(i);
    const thumbSrc = await tile
      .locator("img")
      .first()
      .evaluate((img) => img.currentSrc || img.src || img.getAttribute("src") || "")
      .catch(() => "");
    if (thumbSrc && previousThumbsSet.has(thumbSrc)) {
      continue;
    }
    await tile.scrollIntoViewIfNeeded().catch(() => {});
    if (await tile.isVisible().catch(() => false)) {
      await tile.hover({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(800);
      const vidSrc = await tile
        .evaluate((root) => {
          for (const el of root.querySelectorAll("video, source")) {
            const raw = el.currentSrc || el.src || el.getAttribute("src") || "";
            if (!raw || raw.startsWith("blob:")) continue;
            try {
              return new URL(raw, location.href).href;
            } catch {
              return raw;
            }
          }
          return "";
        })
        .catch(() => "");
      if (vidSrc && !previousUrlsSet.has(vidSrc)) {
        collected.push(vidSrc);
      }
    }
  }
  return [...new Set(collected)];
}

export async function resolveMediaUrlsFromDom(
  page,
  mode,
  previousUrlsSet,
  previousNormalizedKeys = null,
  excludedMediaIds = null,
  projectId = "",
  { includeUnloaded = false } = {}
) {
  const found = await page
    .evaluate(
      ({ m, includeUnloaded: allowUnloaded }) => {
        const urls = [];
        if (m === "video") {
          const els = document.querySelectorAll(
            "flow-video-tile video, flow-video-tile source, video[src*='/asb/'], video[src*='flow-content']"
          );
          for (const el of els) {
            const raw = el.currentSrc || el.src || el.getAttribute("src") || "";
            if (!raw) continue;
            try {
              urls.push(new URL(raw, location.href).href);
            } catch {
              // ignore
            }
          }
        } else {
          const EXCLUDED_ANCESTOR_SELECTOR = [
            "flow-prompt-box",
            "[role='dialog']",
            "[aria-modal='true']",
            "[class*='prompt' i]",
            "[class*='composer' i]",
            "[class*='reference' i]",
            "[class*='ingredient' i]",
            "[class*='upload' i]",
            "[class*='attachment' i]",
            "[class*='chip' i]",
          ].join(", ");
          const els = document.querySelectorAll(
            "flow-image-tile img, img[src*='/asb/'], img[src*='flow-content'], img[src*='googleusercontent.com']"
          );
          for (const el of els) {
            // Exclude uploaded reference thumbnails / composer chips / picker dialogs
            if (!el.closest("flow-image-tile") && el.closest(EXCLUDED_ANCESTOR_SELECTOR)) {
              continue;
            }
            const raw = el.currentSrc || el.src || el.getAttribute("src") || "";
            if (!raw) continue;
            if (
              raw.includes("zero_states") ||
              raw.includes("googleusercontent.com/ogw") ||
              raw.includes("googleusercontent.com/a/") ||
              raw.includes("gstatic.com")
            ) {
              continue;
            }
            if (!allowUnloaded && ((el.naturalWidth || 0) < 128 || (el.naturalHeight || 0) < 128)) {
              continue;
            }
            try {
              urls.push(new URL(raw, location.href).href);
            } catch {
              // ignore
            }
          }
        }
        return [...new Set(urls)];
      },
      { m: mode, includeUnloaded: Boolean(includeUnloaded) }
    )
    .catch(() => []);

  const prev = previousUrlsSet instanceof Set ? previousUrlsSet : new Set();
  const prevNorm = previousNormalizedKeys instanceof Set ? previousNormalizedKeys : new Set();
  const prevIds = normalizeIdSet(excludedMediaIds);
  return found.filter((u) => {
    if (prev.has(u)) return false;
    const norm = normalizeMediaUrlForSyncKey(u);
    if (norm && prevNorm.has(norm)) return false;
    if (urlMatchesExcludedMediaId(u, prevIds, projectId)) return false;
    return true;
  });
}

export async function executeFlowGeneration({ browserMgr, store, job, signal }) {
  assertNotAborted(signal);

  const validated = validateMediaInputPaths({
    mode: job.mode,
    aspectRatio: job.aspectRatio,
    referenceImagePath: job.referenceImagePath,
    referenceImagePaths: job.referenceImagePaths,
    endFramePath: job.endFramePath,
  });

  const preSettings = store.getState().settings || {};
  const reserveFloor = Number(preSettings.minCreditsReserve ?? 50);
  const preLiveCredits = store.getAccount().credits;
  if (
    typeof preLiveCredits === "number" &&
    Number.isFinite(preLiveCredits) &&
    Number.isFinite(reserveFloor) &&
    reserveFloor > 0 &&
    preLiveCredits < reserveFloor
  ) {
    throw new FlowBrowserError(
      "CREDIT_RESERVE_REACHED",
      `当前剩余积分 (${preLiveCredits}) 低于安全保留底线 (${reserveFloor})，已阻止提交以防止耗尽积分。`
    );
  }

  const updateProgress = (stage, percent, message) => {
    if (store.getJob(job.id)) {
      store.setJobProgress(job.id, { stage, percent, message });
    }
  };

  updateProgress("preparing", 5, "正在启动浏览器并检查登录态…");

  return browserMgr.runExclusive(async () => {
    assertNotAborted(signal);
    const { context, page } = await browserMgr.ensureStarted();
    const state = store.getState();
    const flowOrigin = new URL(state.settings.flowUrl || "https://flow.google.com").origin;

    // Step 1: Open Flow & check authentication
    await browserMgr._gotoTarget(page, `${flowOrigin}/?hl=en`, 30000);
    await page.waitForTimeout(1200);
    assertNotAborted(signal);

    const authCheck = await browserMgr.detectChallengeOrAuthWall(page);
    if (authCheck.blocked) {
      store.setAuthStatus({ status: authCheck.authStatus, notes: authCheck.message });
      store.updateAccount({ lastError: authCheck.message });
      throw new FlowBrowserError(authCheck.code, authCheck.message);
    }

    const wiz = await browserMgr.readWizGlobalData(page);
    let projectId = job.projectId || state.account.activeProjectId || "";
    if (!projectId && wiz.hasToken) {
      const projRes = await browserMgr.callBatchExecute(page, "UpteDb", []).catch(() => null);
      const projects = projRes?.rpcResult?.data
        ? extractProjectsFromUpteDb(projRes.rpcResult.data)
        : [];
      if (projects.length > 0) {
        projectId = projects[0].id;
      } else {
        const created = await browserMgr
          .callBatchExecute(page, "jHPbke", ["Untitled Project"])
          .catch(() => null);
        const createdProjects = created?.rpcResult?.data
          ? extractProjectsFromUpteDb(created.rpcResult.data)
          : [];
        if (createdProjects.length > 0) {
          projectId = createdProjects[0].id;
        }
      }
    }

    if (!projectId) {
      throw new FlowBrowserError(
        "UI_DRIFT",
        "无法获取或创建 Google Flow 项目 ID，请先在网页端打开一次 Flow 工作台或检查登录状态。"
      );
    }

    store.updateAccount({ activeProjectId: projectId });
    if (store.getJob(job.id)) {
      store.updateJob({ jobId: job.id, projectId });
    }

    // Step 2: Navigate to /project/<projectId>?hl=en & pre-flight reCAPTCHA Enterprise
    updateProgress("preparing", 12, "正在进入项目工作台并检查 reCAPTCHA 环境…");
    let recaptchaNetworkError = "";
    const onReqFailed = (req) => {
      if (req.url().includes("recaptcha/enterprise.js")) {
        recaptchaNetworkError = req.failure()?.errorText || "request_failed";
      }
    };
    const onResp = (res) => {
      if (res.url().includes("recaptcha/enterprise.js") && res.status() >= 400) {
        recaptchaNetworkError = `HTTP ${res.status()}`;
      }
    };
    page.on("requestfailed", onReqFailed);
    page.on("response", onResp);

    try {
      await browserMgr._gotoTarget(page, `${flowOrigin}/project/${projectId}?hl=en`, 30000);

      const projectAuthCheck = await browserMgr.detectChallengeOrAuthWall(page);
      if (projectAuthCheck.blocked) {
        store.setAuthStatus({
          status: projectAuthCheck.authStatus,
          notes: projectAuthCheck.message,
        });
        store.updateAccount({ lastError: projectAuthCheck.message });
        throw new FlowBrowserError(projectAuthCheck.code, projectAuthCheck.message);
      }

      try {
        await page.waitForFunction(
          () => Boolean(window.grecaptcha && window.grecaptcha.enterprise),
          { timeout: 12000 }
        );
        store.updateAccount({ recaptchaReady: true, lastError: "" });
      } catch {
        const detail = recaptchaNetworkError ? ` (${recaptchaNetworkError})` : "";
        const msg =
          `无法加载 Google reCAPTCHA Enterprise${detail}，直接点击生成会卡在“•••”。请在设置中配置 Proxy Server（例如 http://127.0.0.1:7890）或设置环境变量 GOOGLE_FLOW_PROXY / HTTPS_PROXY。`;
        store.updateAccount({ recaptchaReady: false, lastError: msg });
        throw new FlowBrowserError("RECAPTCHA_UNAVAILABLE", msg);
      }
    } finally {
      page.off("requestfailed", onReqFailed);
      page.off("response", onResp);
    }

    assertNotAborted(signal);

    // Wait for Angular workspace UI to render after grecaptcha initializes
    await waitVisible(
      page.locator(
        ".settings-trigger-button, flow-creative-agent-prompt-box, flow-agent-panel, flow-g1-promo-dialog, flow-change-log-modal"
      ),
      10000
    );
    await dismissOverlays(page);

    // Step 3: Switch to Classic Composer
    updateProgress("configuring", 20, "正在切换至 Classic Composer 并配置参数…");
    const composerMode = await switchToClassicComposer(page);

    const preOverlayBilling = await detectBillingOrUpgradePrompt(page);
    if (preOverlayBilling.detected) {
      throw new FlowBrowserError(
        "INSUFFICIENT_CREDITS",
        `检测到 Google Flow 付费或升级提示 (${preOverlayBilling.reason})，已立即中止以避免额外费用。`
      );
    }

    let estimatedCreditsCost = 0;
    let initialDurationResult = null;

    if (composerMode === "classic") {
      const settingsBtn = page.locator(".settings-trigger-button").first();
      await settingsBtn.click({ timeout: 3000 });
      const settingsOverlay = page
        .locator(".cdk-overlay-pane:visible")
        .filter({ has: page.locator("flow-prompt-box-settings, [role='radio']") })
        .last();
      await settingsOverlay.waitFor({ state: "visible", timeout: 5000 });

      if (job.mode === "video") {
        await clickOverlayItem(settingsOverlay, "Video");
        await page.waitForTimeout(250);
        const useIngredients =
          !validated.endFramePath &&
          (job.videoMode === "ingredients" ||
            (!job.videoMode && validated.referenceImagePaths.length > 1));
        await clickOverlayItem(settingsOverlay, useIngredients ? "Ingredients" : "Frames");
        await page.waitForTimeout(200);

        if (job.model) {
          await selectDropdownOption(
            page,
            settingsOverlay,
            "button[aria-label='Select model family'], button[aria-label*='model' i]",
            job.model
          );
        }
        if (job.aspectRatio) {
          const arClicked = await clickOverlayItem(settingsOverlay, job.aspectRatio);
          if (!arClicked) {
            await selectDropdownOption(
              page,
              settingsOverlay,
              "button[aria-label^='Aspect ratio']",
              job.aspectRatio
            );
          }
        }
        const modelSupportsVideoControls = /omni\s*1\./i.test(job.model || "");
        if (modelSupportsVideoControls && job.resolution) {
          const resClicked = await clickOverlayItem(settingsOverlay, job.resolution);
          if (!resClicked) {
            await selectDropdownOption(
              page,
              settingsOverlay,
              "button[aria-label*='resolution' i]",
              job.resolution
            );
          }
        }
        if (modelSupportsVideoControls && job.duration) {
          initialDurationResult = await setVideoDuration(page, settingsOverlay, job.duration);
        }
        if (job.count) {
          await clickOverlayItem(settingsOverlay, `x${job.count}`);
        }
      } else {
        await clickOverlayItem(settingsOverlay, "Image");
        await page.waitForTimeout(250);
        if (job.model) {
          await selectDropdownOption(
            page,
            settingsOverlay,
            "button[aria-label='Select model family'], button[aria-label*='model' i]",
            job.model
          );
        }
        if (job.aspectRatio) {
          const arSelected = await selectDropdownOption(
            page,
            settingsOverlay,
            "button[aria-label^='Aspect ratio']",
            job.aspectRatio
          );
          if (!arSelected) {
            await clickOverlayItem(settingsOverlay, job.aspectRatio);
          }
        }
        if (/nano\s*banana\s*3/i.test(job.model || "") && job.resolution) {
          await clickOverlayItem(settingsOverlay, job.resolution);
        }
        if (/nano\s*banana\s*(3|2\.1)/i.test(job.model || "") && job.thinkingLevel) {
          const thinkingLabel =
            job.thinkingLevel.charAt(0).toUpperCase() + job.thinkingLevel.slice(1).toLowerCase();
          await clickOverlayItem(settingsOverlay, thinkingLabel);
        }
        if (job.count) {
          await clickOverlayItem(settingsOverlay, `x${job.count}`);
        }
      }

      // Pre-submit credit guard & zero-billing-UI check
      await page.waitForTimeout(150);
      const overlayBilling = await detectBillingOrUpgradePrompt(page);
      if (overlayBilling.detected) {
        await closeSettingsOverlay(page);
        throw new FlowBrowserError(
          "INSUFFICIENT_CREDITS",
          `检测到 Google Flow 付费或升级提示 (${overlayBilling.reason})，已立即中止以避免额外费用。`
        );
      }

      const { quote, warningVisible } = await readCreditQuoteFromOverlay(page);
      const maxCredits =
        job.maxCredits !== null &&
        job.maxCredits !== undefined &&
        Number.isFinite(Number(job.maxCredits)) &&
        Number(job.maxCredits) >= 0
          ? Number(job.maxCredits)
          : null;
      const liveCredits = store.getAccount().credits;
      const reserve = Number(store.getState().settings?.minCreditsReserve ?? 50);

      if (
        typeof liveCredits === "number" &&
        Number.isFinite(liveCredits) &&
        Number.isFinite(reserve) &&
        reserve > 0
      ) {
        if (liveCredits < reserve) {
          await closeSettingsOverlay(page);
          throw new FlowBrowserError(
            "CREDIT_RESERVE_REACHED",
            `当前剩余积分 (${liveCredits}) 低于安全保留底线 (${reserve})，已中止提交。`
          );
        }
        if (quote !== null && liveCredits - quote < reserve) {
          await closeSettingsOverlay(page);
          throw new FlowBrowserError(
            "CREDIT_RESERVE_REACHED",
            `本次预计消耗 ${quote} 积分，提交后剩余 (${liveCredits - quote}) 将低于安全保留底线 (${reserve})，已中止提交。`
          );
        }
      }

      if (quote !== null) {
        estimatedCreditsCost = quote;
        if (maxCredits !== null && quote > maxCredits) {
          await closeSettingsOverlay(page);
          throw new FlowBrowserError(
            "CREDIT_CAP_EXCEEDED",
            `预估消耗 ${quote} 积分，超出单次上限 (${maxCredits} 积分)，已中止提交。`
          );
        }
        if (liveCredits !== null && quote > liveCredits) {
          await closeSettingsOverlay(page);
          throw new FlowBrowserError(
            "INSUFFICIENT_CREDITS",
            `当前剩余积分 (${liveCredits}) 不足以支付本次生成 (${quote} 积分)。`
          );
        }
      }
      if (warningVisible) {
        await closeSettingsOverlay(page);
        throw new FlowBrowserError(
          "INSUFFICIENT_CREDITS",
          "Google Flow 页面提示积分不足或受限，已中止提交。"
        );
      }

      await closeSettingsOverlay(page);
    }

    assertNotAborted(signal);

    // Step 4: Clear prompt & any leftover attachment chips restored by Flow draft
    const clearBtn = page
      .locator("button.clear-button, button[aria-label='Clear prompt']")
      .first();
    if (await waitVisible(clearBtn, 450)) {
      await clearBtn.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(200);
    }
    const leftoverChipRemoveBtns = page.locator(
      [
        "flow-prompt-box [class*='chip' i] button[aria-label*='remove' i]",
        "flow-prompt-box [class*='chip' i] button[aria-label*='delete' i]",
        "flow-prompt-box [class*='attachment' i] button[aria-label*='remove' i]",
        "flow-prompt-box [class*='ingredient' i] button[aria-label*='remove' i]",
        "flow-prompt-box [class*='reference' i] button[aria-label*='remove' i]",
        "flow-prompt-box [class*='chip' i] button:has(mat-icon:text-is('close'))",
        "flow-prompt-box [class*='attachment' i] button:has(mat-icon:text-is('close'))",
      ].join(", ")
    );
    for (let c = 0; c < 8; c++) {
      const btn = leftoverChipRemoveBtns.first();
      if (!(await waitVisible(btn, 180))) break;
      await btn.click({ timeout: 1200 }).catch(() => {});
      await page.waitForTimeout(150);
    }

    const uploadedRefUrlKeys = new Set();
    const uploadedRefMediaIds = new Set();
    if (validated.referenceImagePaths.length > 0 || validated.endFramePath) {
      const totalFiles =
        validated.referenceImagePaths.length + (validated.endFramePath ? 1 : 0);
      updateProgress("uploading", 35, `正在上传 ${totalFiles} 张参考图…`);
      const UPLOAD_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
      const onUploadResponse = async (res) => {
        try {
          if (!res.url().includes("batchexecute") && !res.url().includes("upload")) return;
          const text = await res.text().catch(() => "");
          if (!text) return;
          const extracted = extractGenerationMedia(text);
          for (const u of extracted.urls || extracted.mediaUrls || []) {
            const norm = normalizeMediaUrlForSyncKey(u);
            if (norm) uploadedRefUrlKeys.add(norm);
          }
          for (const id of extracted.mediaIds || []) {
            if (id && id !== projectId) uploadedRefMediaIds.add(id);
          }
          const ids = text.match(UPLOAD_UUID_RE) || [];
          for (const id of ids) {
            if (id && id !== projectId) uploadedRefMediaIds.add(id);
          }
        } catch {
          // non-fatal
        }
      };
      page.on("response", onUploadResponse);
      try {
        await uploadReferenceFiles(page, {
          mode: job.mode,
          videoMode: job.videoMode,
          referenceImagePaths: validated.referenceImagePaths,
          endFramePath: validated.endFramePath,
          signal,
          compressLargeReferenceImages:
            store.getState().settings?.compressLargeReferenceImages !== false,
        });
        await dismissOverlays(page);
        // Allow uploaded reference thumbnails to settle in DOM before taking pre-submit snapshot
        await page.waitForTimeout(800);
      } finally {
        page.off("response", onUploadResponse);
      }

      // Re-verify video duration AFTER attaching references: Flow's Ingredients/Frames mode
      // can reset duration back to 10s when prompt attachments change.
      if (
        composerMode === "classic" &&
        job.mode === "video" &&
        /omni\s*1\./i.test(job.model || "") &&
        job.duration
      ) {
        const settingsBtn = page.locator(".settings-trigger-button").first();
        if (await waitVisible(settingsBtn, 1500)) {
          await settingsBtn.click({ timeout: 2500 }).catch(() => {});
          const settingsOverlay = page
            .locator(".cdk-overlay-pane:visible")
            .filter({ has: page.locator("flow-prompt-box-settings, [role='radio']") })
            .last();
          if (await waitVisible(settingsOverlay, 3000)) {
            const postRefDuration = await setVideoDuration(page, settingsOverlay, job.duration);
            const postQuote = await readCreditQuoteFromOverlay(page);
            if (postQuote.quote !== null) {
              estimatedCreditsCost = postQuote.quote;
            }
            // Close via trigger button click so Angular commits overlay state cleanly
            await settingsBtn.click({ timeout: 1500 }).catch(() => {});
            await page.waitForTimeout(150);
            await closeSettingsOverlay(page);
            if (!postRefDuration?.ok && !initialDurationResult?.ok) {
              updateProgress(
                "configuring",
                45,
                `提示：页面视频时长控件未能确认切换至 ${job.duration}s（实际 ${postRefDuration?.actualSec ?? "未知"}s）`
              );
            }
          }
        }
      }
    }

    assertNotAborted(signal);

    // Step 5: Insert prompt & submit
    updateProgress("submitting", 50, "正在提交生成请求…");
    const basePrompt = (job.optimizedPrompt && job.optimizedPrompt.trim()) || job.prompt;
    const musicDesc =
      job.mode === "video" && typeof job.musicPrompt === "string" ? job.musicPrompt.trim() : "";
    const finalPrompt = musicDesc
      ? `${basePrompt}\nBackground music and audio style: ${musicDesc}`
      : basePrompt;
    const promptInput = page
      .locator(
        "flow-prompt-box [contenteditable='true']:visible, [contenteditable='true']:visible, textarea:visible"
      )
      .first();
    await promptInput.waitFor({ state: "visible", timeout: 5000 });
    await promptInput.click({ timeout: 2000 });
    await page.keyboard.insertText(finalPrompt);
    await page.waitForTimeout(250);

    const existingDomUrls = new Set(
      await resolveMediaUrlsFromDom(page, job.mode, new Set(), null, null, "", {
        includeUnloaded: true,
      })
    );
    const existingNormalizedUrlKeys = new Set(uploadedRefUrlKeys);
    const existingMediaIds = new Set();
    const projectIdLower = String(projectId || "").trim().toLowerCase();
    for (const id of uploadedRefMediaIds) {
      const lower = String(id || "").trim().toLowerCase();
      if (lower && lower !== projectIdLower) existingMediaIds.add(lower);
    }
    for (const histJob of store.getState().jobs || []) {
      const hpid = String(histJob?.projectId || "").trim().toLowerCase();
      if (hpid && projectIdLower && hpid !== projectIdLower) continue;
      for (const mid of histJob?.mediaIds || []) {
        const lower = String(mid || "").trim().toLowerCase();
        if (lower && lower !== projectIdLower) existingMediaIds.add(lower);
      }
    }
    for (const u of existingDomUrls) {
      const norm = normalizeMediaUrlForSyncKey(u);
      if (norm) existingNormalizedUrlKeys.add(norm);
      for (const uid of extractNormalizedUuids(u, projectIdLower)) {
        existingMediaIds.add(uid);
      }
    }
    const existingVideoThumbs = new Set(
      job.mode === "video" ? await resolveVideoTileThumbs(page) : []
    );

    const targetRpcSet = job.mode === "video" ? VIDEO_SUBMIT_RPCS : IMAGE_SUBMIT_RPCS;
    let capturedSubmitResponse = null;
    let submitClicked = false;
    const observedPollMediaIds = new Set();
    const UUID_GLOBAL_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
    const onFlowRequest = (req) => {
      try {
        if (req.method() !== "POST" || !req.url().includes("batchexecute")) return;
        const url = req.url();
        const postData = req.postData() || "";
        const isJwpduf = url.includes("jwpduf") || postData.includes("jwpduf");
        const isAs29s = url.includes("as29s") || postData.includes("as29s");
        if (!isJwpduf && !isAs29s) {
          return;
        }
        let decoded = postData;
        try {
          decoded = decodeURIComponent(postData);
        } catch {
          // keep raw
        }
        const matches = decoded.match(UUID_GLOBAL_RE) || [];
        if (!submitClicked) {
          // Any lazy-loaded gallery detail/poll UUID before clicking Start belongs to history
          for (const id of matches) {
            const lower = id.toLowerCase();
            if (lower && lower !== projectIdLower) {
              existingMediaIds.add(lower);
            }
          }
          return;
        }
        // In image mode, NEVER hijack submit wait on as29s gallery lazy-load detail queries
        if (job.mode === "image" && !isJwpduf) {
          return;
        }
        for (const id of matches) {
          const lower = id.toLowerCase();
          if (lower && lower !== projectIdLower && !existingMediaIds.has(lower)) {
            observedPollMediaIds.add(id);
          }
        }
      } catch {
        // non-fatal
      }
    };
    page.on("request", onFlowRequest);
    try {

    const startBtn = page
      .locator("button[aria-label='Start generation']:visible, button[aria-label*='Generate' i]:visible")
      .first();
    await startBtn.waitFor({ state: "visible", timeout: 8000 });
    await page
      .waitForFunction(
        (el) => el && !el.disabled && el.getAttribute("aria-disabled") !== "true",
        await startBtn.elementHandle(),
        { timeout: 15000 }
      )
      .catch(() => {});

    // Refresh DOM snapshot right before clicking Start so any late-settling uploaded
    // reference thumbnails or lazy-loading historical gallery cards are strictly excluded from new outputs
    const preClickDomUrls = await resolveMediaUrlsFromDom(page, job.mode, new Set(), null, null, "", {
      includeUnloaded: true,
    });
    for (const u of preClickDomUrls) {
      existingDomUrls.add(u);
      const norm = normalizeMediaUrlForSyncKey(u);
      if (norm) existingNormalizedUrlKeys.add(norm);
      for (const uid of extractNormalizedUuids(u, projectIdLower)) {
        existingMediaIds.add(uid);
      }
    }

    // Three-layer resilient submit capture right before click:
    //   1. Known submit RPC IDs (ogiZ0b / video RPCs) OR any non-auxiliary batchexecute frame returning new media/errors
    //   2. Observed jwpduf/as29s poll mediaIds (handles async image/video submission even if submit RPC ID rotates)
    //   3. Parallel DOM new-image polling fallback (image mode) so rendered images finish immediately instead of timing out
    const submitRpcTimeoutMs = job.mode === "image" ? 180000 : 60000;
    const targetCount = Math.max(1, Number(job.count || 1));
    let submitCaptureDone = false;
    let domFallbackUrls = [];
    let resolveSubmitSignal = null;
    const submitSignalPromise = new Promise((resolve) => {
      resolveSubmitSignal = resolve;
    });
    const finishSubmitSignal = (payload) => {
      if (submitCaptureDone) return;
      submitCaptureDone = true;
      if (resolveSubmitSignal) {
        resolveSubmitSignal(payload);
      }
    };

    const onFlowResponse = async (res) => {
      try {
        if (submitCaptureDone) return;
        if (!res.url().includes("batchexecute") || res.request().method() !== "POST") {
          return;
        }
        const postData = res.request().postData() || "";
        const qs = res.url();
        let isKnownTarget = false;
        for (const rpcId of targetRpcSet) {
          if (postData.includes(rpcId) || qs.includes(rpcId)) {
            isKnownTarget = true;
            break;
          }
        }
        // Skip clearly auxiliary single-RPC calls quickly without reading body unless target matched
        if (!isKnownTarget) {
          let allAux = true;
          const rpcMatches = qs.match(/rpcids=([^&]+)/i);
          if (rpcMatches && rpcMatches[1]) {
            const ids = decodeURIComponent(rpcMatches[1]).split(",").filter(Boolean);
            allAux = ids.length > 0 && ids.every((id) => AUXILIARY_RPCS.has(id));
          } else {
            allAux = false;
          }
          if (allAux) return;
        }
        const text = await res.text().catch(() => "");
        if (!text || submitCaptureDone) return;
        const candidate = inspectBatchExecuteSubmitCandidate(text, {
          mode: job.mode,
          targetRpcSet,
          projectId,
          existingUrls: existingDomUrls,
          existingMediaIds,
        });
        if (candidate.matched) {
          const filteredMediaUrls = (candidate.mediaUrls || []).filter((u) => {
            const norm = normalizeMediaUrlForSyncKey(u);
            return (
              !existingDomUrls.has(u) &&
              (!norm || !existingNormalizedUrlKeys.has(norm)) &&
              !urlMatchesExcludedMediaId(u, existingMediaIds, projectIdLower)
            );
          });
          const filteredMediaIds = (candidate.mediaIds || []).filter((id) => {
            const lower = String(id || "").trim().toLowerCase();
            return Boolean(lower) && lower !== projectIdLower && !existingMediaIds.has(lower);
          });
          if (
            candidate.isKnownTarget ||
            candidate.hasError ||
            filteredMediaUrls.length > 0 ||
            filteredMediaIds.length > 0
          ) {
            finishSubmitSignal({
              source: "rpc",
              status: res.status(),
              text,
              candidate: {
                ...candidate,
                mediaUrls: filteredMediaUrls,
                mediaIds: filteredMediaIds,
              },
            });
          }
        }
      } catch {
        // non-fatal response inspection error
      }
    };

    page.on("response", onFlowResponse);

    const submitTimer = setTimeout(() => {
      finishSubmitSignal(null);
    }, submitRpcTimeoutMs);
    if (typeof submitTimer.unref === "function") {
      submitTimer.unref();
    }

    let domPollStopped = false;
    const domPollLoop = (async () => {
      if (job.mode !== "image") return;
      // Give the real submit RPC priority before falling back to DOM scraping
      await new Promise((r) => setTimeout(r, 8000));
      let stableCount = 0;
      let lastFoundLen = 0;
      while (!submitCaptureDone && !domPollStopped && !signal?.aborted) {
        await new Promise((r) => setTimeout(r, IMAGE_SUBMIT_DOM_POLL_INTERVAL_MS));
        if (submitCaptureDone || domPollStopped || signal?.aborted) break;

        if (observedPollMediaIds.size > 0) {
          const freshObserved = [...observedPollMediaIds].filter(
            (id) => !existingMediaIds.has(String(id || "").trim().toLowerCase())
          );
          if (freshObserved.length > 0) {
            finishSubmitSignal({
              source: "observed_poll_ids",
              mediaIds: freshObserved,
            });
            break;
          }
        }

        const freshDom = await resolveMediaUrlsFromDom(
          page,
          "image",
          existingDomUrls,
          existingNormalizedUrlKeys,
          existingMediaIds,
          projectIdLower
        );
        if (freshDom.length > 0) {
          domFallbackUrls = filterModeMediaUrls([...domFallbackUrls, ...freshDom], "image");
          if (domFallbackUrls.length >= targetCount) {
            finishSubmitSignal({
              source: "dom_fallback",
              mediaUrls: [...domFallbackUrls],
            });
            break;
          }
          if (domFallbackUrls.length === lastFoundLen) {
            stableCount += 1;
          } else {
            lastFoundLen = domFallbackUrls.length;
            stableCount = 0;
          }
          // If at least 1 new image rendered and count stays stable for 2 polls (~6s), resolve early
          if (stableCount >= 2) {
            finishSubmitSignal({
              source: "dom_fallback",
              mediaUrls: [...domFallbackUrls],
            });
            break;
          }
        }
      }
    })();

    let submitSignal = null;
    try {
      submitClicked = true;
      await dismissOverlays(page);
      try {
        await startBtn.click({ timeout: 8000 });
      } catch (firstClickErr) {
        if (signal?.aborted) throw firstClickErr;
        // Mode switch (e.g. video -> image) or reference upload can leave a transient overlay
        // or briefly re-render/disable the submit button; clear overlays and retry once.
        await dismissOverlays(page);
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(250);
        const retryBtn = page
          .locator("button[aria-label='Start generation']:visible, button[aria-label*='Generate' i]:visible")
          .first();
        await retryBtn.waitFor({ state: "visible", timeout: 5000 });
        await retryBtn.scrollIntoViewIfNeeded().catch(() => {});
        await page
          .waitForFunction(
            (el) => el && !el.disabled && el.getAttribute("aria-disabled") !== "true",
            await retryBtn.elementHandle(),
            { timeout: 8000 }
          )
          .catch(() => {});
        try {
          await retryBtn.click({ timeout: 8000 });
        } catch (retryClickErr) {
          throw new FlowBrowserError(
            "GENERATION_FAILED",
            `点击 Start generation 按钮超时（可能模式切换未完成或被弹窗遮挡）：${retryClickErr?.message || firstClickErr?.message || retryClickErr}`
          );
        }
      }
      if (signal) {
        let onAbort = null;
        const abortRace = new Promise((_, reject) => {
          if (signal.aborted) {
            reject(new FlowBrowserError("CANCELLED", "任务已取消"));
            return;
          }
          onAbort = () => reject(new FlowBrowserError("CANCELLED", "任务已取消"));
          signal.addEventListener("abort", onAbort, { once: true });
        });
        try {
          submitSignal = await Promise.race([submitSignalPromise, abortRace]);
        } finally {
          if (onAbort) {
            signal.removeEventListener("abort", onAbort);
          }
        }
      } else {
        submitSignal = await submitSignalPromise;
      }
    } finally {
      domPollStopped = true;
      clearTimeout(submitTimer);
      page.off("response", onFlowResponse);
      await domPollLoop.catch(() => {});
    }
    assertNotAborted(signal);

    // Last-chance DOM check before declaring timeout (in case image appeared right as timer fired)
    if (!submitSignal && job.mode === "image") {
      const lastDom = await resolveMediaUrlsFromDom(
        page,
        "image",
        existingDomUrls,
        existingNormalizedUrlKeys,
        existingMediaIds,
        projectIdLower
      );
      if (lastDom.length > 0) {
        submitSignal = {
          source: "dom_fallback",
          mediaUrls: filterModeMediaUrls(lastDom, "image"),
        };
      } else if (observedPollMediaIds.size > 0) {
        submitSignal = {
          source: "observed_poll_ids",
          mediaIds: [...observedPollMediaIds],
        };
      }
    }

    if (!submitSignal) {
      const challengeAfterClick = await browserMgr.detectChallengeOrAuthWall(page);
      if (challengeAfterClick.blocked) {
        store.setAuthStatus({
          status: challengeAfterClick.authStatus,
          notes: challengeAfterClick.message,
        });
        throw new FlowBrowserError(challengeAfterClick.code, challengeAfterClick.message);
      }
      throw new FlowBrowserError(
        "GENERATION_TIMEOUT",
        "点击 Start generation 后未捕获到生成 RPC 响应或新媒体输出，请检查网络代理或页面状态。"
      );
    }

    let mediaIds = [];
    let mediaUrls = [];

    if (submitSignal.source === "rpc") {
      capturedSubmitResponse = submitSignal;
      const parsedSubmit = submitSignal.candidate?.parsed || parseBatchExecuteResponse(capturedSubmitResponse.text);
      const submitErr = classifyPublicError(parsedSubmit.errors, capturedSubmitResponse.text);
      if (submitErr) {
        if (submitErr.code === "CAPTCHA_OR_CHALLENGE") {
          store.setAuthStatus({ status: "needs_attention", notes: submitErr.message });
        }
        throw new FlowBrowserError(submitErr.code, submitErr.message);
      }

      if (submitSignal.candidate?.mediaIds?.length || submitSignal.candidate?.mediaUrls?.length) {
        mediaIds.push(...(submitSignal.candidate.mediaIds || []));
        mediaUrls.push(...(submitSignal.candidate.mediaUrls || []));
      }
      for (const frame of parsedSubmit.frames) {
        if (targetRpcSet.has(frame.rpcId) && frame.data) {
          const extracted = extractGenerationMedia(frame.data);
          mediaIds.push(...extracted.mediaIds);
          mediaUrls.push(...extracted.urls);
        }
      }
      // Fallback: scan all non-auxiliary frames if model used a newer/alternate RPC ID
      if (mediaIds.length === 0 && mediaUrls.length === 0) {
        for (const frame of parsedSubmit.frames) {
          if (frame.data && !(frame.rpcId && AUXILIARY_RPCS.has(frame.rpcId))) {
            const extracted = extractGenerationMedia(frame.data);
            mediaIds.push(...extracted.mediaIds);
            mediaUrls.push(...extracted.urls);
          }
        }
      }
    } else if (submitSignal.source === "dom_fallback") {
      mediaUrls.push(...(submitSignal.mediaUrls || []));
      updateProgress("generating", 82, `已从页面捕获到 ${mediaUrls.length} 张新生成图片…`);
    } else if (submitSignal.source === "observed_poll_ids") {
      mediaIds.push(...(submitSignal.mediaIds || []));
      updateProgress("generating", 60, "已捕获到异步生成任务 ID，正在轮询渲染结果…");
    }

    mediaIds = [...new Set([...mediaIds, ...observedPollMediaIds])].filter((id) => {
      const lower = String(id || "").trim().toLowerCase();
      return Boolean(lower) && lower !== projectIdLower && !existingMediaIds.has(lower);
    });
    mediaUrls = filterModeMediaUrls(mediaUrls, job.mode).filter((u) => {
      const norm = normalizeMediaUrlForSyncKey(u);
      return (
        !existingDomUrls.has(u) &&
        (!norm || !existingNormalizedUrlKeys.has(norm)) &&
        !urlMatchesExcludedMediaId(u, existingMediaIds, projectIdLower)
      );
    });

    if (store.getJob(job.id) && mediaIds.length > 0) {
      store.updateJob({ jobId: job.id, mediaIds });
    }

    // Step 6: Video polling via jwpduf + DOM hover fallback (supports Veo & Omni models)
    if (job.mode === "video" && mediaUrls.length === 0) {
      const targetVideoCount = Math.max(1, Number(job.count || 1));
      updateProgress("generating", 60, "视频正在队列渲染中…");
      const deadline = Date.now() + VIDEO_POLL_TIMEOUT_MS;
      let pollCount = 0;

      if (job.mode === "video") {
        // Merge any mediaIds observed from Flow's own jwpduf poll requests (immune to CDP res.text() failures)
        if (mediaIds.length === 0 && observedPollMediaIds.size > 0) {
          mediaIds = [...observedPollMediaIds];
          if (store.getJob(job.id)) {
            store.updateJob({ jobId: job.id, mediaIds });
          }
        }
      }

      while (Date.now() < deadline) {
        if (mediaIds.length === 0 && observedPollMediaIds.size > 0) {
          mediaIds = [...observedPollMediaIds];
          if (store.getJob(job.id)) {
            store.updateJob({ jobId: job.id, mediaIds });
          }
        }
        if (signal?.aborted) {
          if (mediaIds.length > 0) {
            await browserMgr
              .callBatchExecute(page, "CK0Pk", [mediaIds.map((id) => [id])], {
                sourcePath: `/project/${projectId}`,
              })
              .catch(() => {});
          }
          throw new FlowBrowserError("CANCELLED", "任务已取消");
        }

        await sleepAbortable(VIDEO_POLL_INTERVAL_MS, signal).catch(async (err) => {
          if (err?.code === "CANCELLED" && mediaIds.length > 0) {
            await browserMgr
              .callBatchExecute(page, "CK0Pk", [mediaIds.map((id) => [id])], {
                sourcePath: `/project/${projectId}`,
              })
              .catch(() => {});
          }
          throw err;
        });

        pollCount += 1;
        const pct = Math.min(88, 60 + pollCount * 2);
        updateProgress("generating", pct, `正在渲染视频 (第 ${pollCount} 次轮询)…`);

        if (mediaIds.length > 0) {
          const pollRes = await browserMgr
            .callBatchExecute(page, "jwpduf", [null, null, mediaIds.map((id) => [id])], {
              sourcePath: `/project/${projectId}`,
            })
            .catch(() => null);

          if (pollRes) {
            const pollErr = classifyPublicError(pollRes.errors, pollRes.rawText);
            if (pollErr) {
              if (pollErr.code === "CAPTCHA_OR_CHALLENGE") {
                store.setAuthStatus({ status: "needs_attention", notes: pollErr.message });
              }
              throw new FlowBrowserError(pollErr.code, pollErr.message);
            }

            if (pollRes.rpcResult?.data) {
              const vStat = extractVideoStatusFromJwpduf(pollRes.rpcResult.data);
              const vErr = classifyPublicError(vStat.publicErrors);
              if (vErr) {
                throw new FlowBrowserError(vErr.code, vErr.message);
              }
              if (vStat.urls.length > 0) {
                mediaUrls = filterModeMediaUrls([...mediaUrls, ...vStat.urls], "video");
              }
              if (vStat.failed && mediaUrls.length === 0) {
                throw new FlowBrowserError("POLICY_BLOCKED", "视频生成失败或被策略拒绝。");
              }
            }
          }

          // Query as29s directly for each mediaId on every poll (fast in-page fetch; returns flow-content.google/video/<id> as soon as rendering finishes)
          if (mediaUrls.length < targetVideoCount) {
            for (const id of mediaIds) {
              const mediaRes = await browserMgr
                .callBatchExecute(page, "as29s", [id], { sourcePath: `/project/${projectId}` })
                .catch(() => null);
              if (mediaRes) {
                const mediaErr = classifyPublicError(mediaRes.errors, mediaRes.rawText);
                if (mediaErr) {
                  if (mediaErr.code === "CAPTCHA_OR_CHALLENGE") {
                    store.setAuthStatus({ status: "needs_attention", notes: mediaErr.message });
                  }
                  throw new FlowBrowserError(mediaErr.code, mediaErr.message);
                }
                if (mediaRes.rpcResult?.data) {
                  const ex = extractGenerationMedia(mediaRes.rpcResult.data);
                  const vidUrls = filterModeMediaUrls(ex.urls, "video");
                  if (vidUrls.length > 0) {
                    mediaUrls = [...new Set([...mediaUrls, ...vidUrls])];
                  }
                }
              }
            }
          }

          if (mediaUrls.length >= targetVideoCount) {
            break;
          }
        }

        // Only run DOM hover fallback when we don't have mediaIds yet (avoids 25s/poll hover overhead)
        if (mediaIds.length === 0) {
          const hoverUrls = await resolveVideoUrlsWithHover(page, existingDomUrls, existingVideoThumbs);
          if (hoverUrls.length > 0) {
            mediaUrls = filterModeMediaUrls([...mediaUrls, ...hoverUrls], "video");
            if (mediaUrls.length >= targetVideoCount) {
              break;
            }
          }
        }
      }

      if (mediaUrls.length === 0) {
        for (const id of mediaIds) {
          const mediaRes = await browserMgr
            .callBatchExecute(page, "as29s", [id], { sourcePath: `/project/${projectId}` })
            .catch(() => null);
          if (mediaRes) {
            const mediaErr = classifyPublicError(mediaRes.errors, mediaRes.rawText);
            if (mediaErr) {
              if (mediaErr.code === "CAPTCHA_OR_CHALLENGE") {
                store.setAuthStatus({ status: "needs_attention", notes: mediaErr.message });
              }
              throw new FlowBrowserError(mediaErr.code, mediaErr.message);
            }
            if (mediaRes.rpcResult?.data) {
              const ex = extractGenerationMedia(mediaRes.rpcResult.data);
              mediaUrls.push(...ex.urls);
            }
          }
        }
        if (mediaUrls.length === 0) {
          const domUrls = await resolveVideoUrlsWithHover(page, existingDomUrls, existingVideoThumbs);
          mediaUrls.push(...domUrls);
        }
      }

      if (mediaUrls.length === 0) {
        throw new FlowBrowserError(
          "GENERATION_TIMEOUT",
          "视频生成超时（超过 10 分钟仍未返回成品链接）。"
        );
      }

      if (mediaIds.length === 0 && mediaUrls.length > 0) {
        const extractedFromUrls = [
          ...new Set(mediaUrls.map((u) => extractUuidFromText(u, projectId)).filter(Boolean)),
        ];
        if (extractedFromUrls.length > 0) {
          mediaIds = extractedFromUrls;
          if (store.getJob(job.id)) {
            store.updateJob({ jobId: job.id, mediaIds });
          }
        }
      }
    }

    // Image async polling & fallback URL resolution (as29s / jwpduf / DOM tiles / redirect endpoint)
    if (job.mode === "image" && mediaUrls.length === 0) {
      const targetCount = Math.max(1, Number(job.count || 1));
      const imgDeadline = Date.now() + 120000;
      let imgPoll = 0;

      while (Date.now() < imgDeadline) {
        assertNotAborted(signal);
        imgPoll += 1;
        const pct = Math.min(86, 55 + imgPoll * 3);
        updateProgress("generating", pct, `正在等待图片渲染完成 (第 ${imgPoll} 次检查)…`);

        for (const id of mediaIds) {
          const mediaRes = await browserMgr
            .callBatchExecute(page, "as29s", [id], { sourcePath: `/project/${projectId}` })
            .catch(() => null);
          if (mediaRes) {
            const mediaErr = classifyPublicError(mediaRes.errors, mediaRes.rawText);
            if (mediaErr) {
              if (mediaErr.code === "CAPTCHA_OR_CHALLENGE") {
                store.setAuthStatus({ status: "needs_attention", notes: mediaErr.message });
              }
              throw new FlowBrowserError(mediaErr.code, mediaErr.message);
            }
            if (mediaRes.rpcResult?.data) {
              const ex = extractGenerationMedia(mediaRes.rpcResult.data);
              mediaUrls.push(...ex.urls);
            }
          }
        }

        if (mediaUrls.length === 0 && mediaIds.length > 0) {
          const pollRes = await browserMgr
            .callBatchExecute(page, "jwpduf", [null, null, mediaIds.map((id) => [id])], {
              sourcePath: `/project/${projectId}`,
            })
            .catch(() => null);
          if (pollRes?.rpcResult?.data) {
            const st = extractVideoStatusFromJwpduf(pollRes.rpcResult.data);
            const stErr = classifyPublicError(st.publicErrors);
            if (stErr) {
              throw new FlowBrowserError(stErr.code, stErr.message);
            }
            if (st.failed) {
              throw new FlowBrowserError("POLICY_BLOCKED", "图片生成失败或被策略拒绝。");
            }
            if (st.urls.length > 0) {
              mediaUrls.push(...st.urls);
            }
          }
        }

        const domUrls = await resolveMediaUrlsFromDom(
          page,
          "image",
          existingDomUrls,
          existingNormalizedUrlKeys,
          existingMediaIds,
          projectIdLower
        );
        if (domUrls.length > 0) {
          mediaUrls.push(...domUrls);
        }

        mediaUrls = [...new Set(mediaUrls)];
        if (mediaUrls.length >= targetCount) {
          break;
        }
        if (mediaUrls.length > 0 && imgPoll >= 2) {
          // Give a brief moment for any remaining batch images, then proceed
          await sleepAbortable(2000, signal);
          const extraDom = await resolveMediaUrlsFromDom(
            page,
            "image",
            existingDomUrls,
            existingNormalizedUrlKeys,
            existingMediaIds,
            projectIdLower
          );
          mediaUrls = [...new Set([...mediaUrls, ...extraDom])];
          break;
        }

        await sleepAbortable(2500, signal);
      }

      if (mediaUrls.length === 0 && mediaIds.length > 0) {
        for (const id of mediaIds) {
          mediaUrls.push(
            `https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=${encodeURIComponent(id)}`
          );
        }
      }
    }

    mediaUrls = [...new Set(mediaUrls)];
    if (mediaUrls.length === 0) {
      throw new FlowBrowserError(
        "DOWNLOAD_FAILED",
        "生成完成但未找到可下载的媒体 URL。"
      );
    }

    // Step 7: Download outputs
    assertNotAborted(signal);
    updateProgress("downloading", 90, `正在下载 ${mediaUrls.length} 个媒体文件…`);

    const outputDir = state.settings.outputDir || store.defaultOutputDir;
    fs.mkdirSync(outputDir, { recursive: true });
    const outputPaths = [];

    try {
      for (let idx = 0; idx < mediaUrls.length; idx++) {
        assertNotAborted(signal);
        const url = mediaUrls[idx];
        const resp = await browserMgr.downloadMedia(page, url, { timeoutMs: 90000, retries: 2 });
        assertNotAborted(signal);
        if (!resp.ok) {
          throw new FlowBrowserError(
            "DOWNLOAD_FAILED",
            `媒体下载返回 HTTP ${resp.status}`
          );
        }
        const headers = resp.headers || {};
        const contentType = headers["content-type"] || "";
        const ctLower = contentType.toLowerCase();
        if (ctLower.includes("text/html") || ctLower.includes("application/json")) {
          throw new FlowBrowserError(
            "DOWNLOAD_FAILED",
            `媒体下载返回无效内容类型: ${contentType}`
          );
        }
        if (job.mode === "video" && contentType && !ctLower.includes("video/")) {
          throw new FlowBrowserError(
            "DOWNLOAD_FAILED",
            `视频下载返回非视频 MIME 类型: ${contentType}`
          );
        }
        const body = resp.body;
        if (!body || body.length === 0) {
          throw new FlowBrowserError("DOWNLOAD_FAILED", "下载到的媒体文件内容为空。");
        }

        const ext = extFromContentType(contentType, job.mode);
        const filename = `${job.id}_${idx + 1}${ext}`;
        const destPath = path.join(outputDir, filename);
        fs.writeFileSync(destPath, body);
        outputPaths.push(destPath);
      }
    } catch (err) {
      for (const p of outputPaths) {
        try {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        } catch {
          // ignore partial file cleanup failure
        }
      }
      throw err;
    }

    // Finalize 1-to-1 mediaIds aligned with mediaUrls whenever URLs contain Flow media UUIDs
    const urlDerivedIds = mediaUrls.map((u) => extractUuidFromText(u, projectId));
    if (
      urlDerivedIds.length > 0 &&
      urlDerivedIds.length === outputPaths.length &&
      urlDerivedIds.every(Boolean)
    ) {
      mediaIds = urlDerivedIds;
    } else {
      mediaIds = [
        ...new Set([
          ...urlDerivedIds.filter(Boolean),
          ...mediaIds,
          ...observedPollMediaIds,
        ]),
      ].filter((id) => id && id !== projectId);
    }
    if (store.getJob(job.id) && mediaIds.length > 0) {
      store.updateJob({ jobId: job.id, mediaIds });
    }

    return {
      outputPaths,
      mediaIds,
      creditsCost: estimatedCreditsCost,
      projectId,
    };
    } finally {
      page.off("request", onFlowRequest);
    }
  });
}
