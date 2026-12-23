import fs from "node:fs";
import path from "node:path";
import {
  FlowBrowserError,
  extractGenerationMedia,
  extractProjectsFromUpteDb,
  extractUuidFromText,
  extractVideoStatusFromJwpduf,
  normalizeMediaUrlForSyncKey,
  parseBatchExecuteResponse,
} from "./browser.mjs";
import { validateMediaInputPaths } from "./store.mjs";

const IMAGE_SUBMIT_RPCS = new Set(["ogiZ0b"]);
const VIDEO_SUBMIT_RPCS = new Set(["YhhmEf", "eb1hJf", "nprQif", "MZZa6b"]);
// Non-generation auxiliary RPCs that must not be mistaken for a generation submit response
const AUXILIARY_RPCS = new Set(["nzlxg", "UpteDb", "HTrJv", "jwpduf", "as29s", "CK0Pk"]);
const VIDEO_POLL_INTERVAL_MS = 5000;
const VIDEO_POLL_TIMEOUT_MS = 10 * 60 * 1000;
const IMAGE_SUBMIT_DOM_POLL_INTERVAL_MS = 3000;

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

export function pickUploadedAssetCandidate(
  assets = [],
  {
    beforeAssetKeys = null,
    beforeActiveKeys = null,
    beforeFirstKey = "",
    hasPreUploadSnapshot = false,
    uploadSucceeded = false,
    allowDedupFallback = false,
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

  // Priority 1: Exact match against mediaIds or normalized URLs returned by the maseQ upload RPC
  const idSet = normalizeIdSet(uploadedMediaIds);
  const urlSet = uploadedUrlKeys instanceof Set ? uploadedUrlKeys : new Set(uploadedUrlKeys || []);
  if (idSet.size > 0 || urlSet.size > 0) {
    const byRpc = assets.find((item) => {
      const itemKey = String(item?.normalizedKey || "").trim();
      if (itemKey && urlSet.has(itemKey)) return true;
      const itemIds = Array.isArray(item?.mediaIds) ? item.mediaIds : [];
      return itemIds.some((id) => idSet.has(String(id || "").trim().toLowerCase()));
    });
    if (byRpc) {
      return { ...byRpc, matchReason: "upload_rpc" };
    }
  }

  // Priority 2: Newly appeared asset item not present in the pre-upload drawer snapshot.
  // NOTE: In a brand-new empty project, beforeSet.size === 0 is a valid snapshot when hasPreUploadSnapshot is true!
  if (hasPreUploadSnapshot || beforeSet.size > 0) {
    const freshItems = assets.filter((item) => {
      const key = itemKeyOf(item);
      return Boolean(key) && !beforeSet.has(key);
    });
    if (freshItems.length > 0) {
      const freshActive = freshItems.find((item) => Boolean(item?.isActive)) || freshItems[0];
      return { ...freshActive, matchReason: "new_drawer_item" };
    }
  }

  // Priority 3: Active highlight ONLY when it is NOT a historical pre-upload residual item
  const active = assets.find((item) => Boolean(item?.isActive) && !isHistorical(item));
  if (active) {
    return { ...active, matchReason: "active_class" };
  }

  // Priority 4: Same-project deduplicated re-upload that Flow newly highlighted after upload
  // (was NOT active in pre-upload snapshot, so cannot be a stale residual .asset-item-active).
  if (uploadSucceeded && hasPreUploadSnapshot && beforeSet.size > 0) {
    const newlyActivated = assets.find((item) => {
      if (!item?.isActive) return false;
      const key = itemKeyOf(item);
      return Boolean(key) && beforeSet.has(key) && !beforeActiveSet.has(key);
    });
    if (newlyActivated) {
      return { ...newlyActivated, matchReason: "newly_activated_dedup" };
    }

    // Priority 5: Server-deduplicated re-upload promoted to index 0 (top of drawer)
    const prevFirst = String(beforeFirstKey || "").trim();
    const curFirst = itemKeyOf(assets[0]);
    if (assets.length > 1 && prevFirst && curFirst && curFirst !== prevFirst && beforeSet.has(curFirst)) {
      return { ...assets[0], matchReason: "dedup_promoted_top" };
    }
  }

  // Priority 6: Post-wait deduplicated re-upload fallback ONLY when upload succeeded and the drawer
  // count stayed identical to pre-upload (no new card added for an identical image).
  if (
    allowDedupFallback &&
    uploadSucceeded &&
    hasPreUploadSnapshot &&
    beforeSet.size > 0 &&
    assets.length === beforeSet.size
  ) {
    if (assets.length === 1) {
      return { ...assets[0], matchReason: "dedup_single_item" };
    }
    const dedupActive = assets.find((item) => Boolean(item?.isActive));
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

async function snapshotPromptBoxImages(page) {
  const raw = await page
    .evaluate(() => {
      const imgs = Array.from(document.querySelectorAll("flow-prompt-box img"));
      return imgs.map((img) => ({
        src: (img.currentSrc || img.src || img.getAttribute("src") || "").trim(),
      }));
    })
    .catch(() => []);
  return raw
    .filter((item) => Boolean(item.src))
    .map((item) => ({
      ...item,
      normalizedKey: normalizeMediaUrlForSyncKey(item.src),
      mediaIds: extractNormalizedUuids(item.src),
    }));
}

async function snapshotStableDrawerAssets(page, maxWaitMs = 1800) {
  const deadline = Date.now() + maxWaitMs;
  let lastCount = -1;
  let stableRounds = 0;
  let latest = [];
  while (Date.now() < deadline) {
    latest = await snapshotDrawerAssetItems(page);
    const loadedCount = latest.filter((item) => Boolean(item.src)).length;
    if (loadedCount > 0 && loadedCount === lastCount) {
      stableRounds += 1;
      if (stableRounds >= 2) break;
    } else {
      stableRounds = 0;
      lastCount = loadedCount;
    }
    await page.waitForTimeout(250);
  }
  return latest;
}

async function snapshotDrawerAssetItems(page) {
  const raw = await page
    .evaluate(() => {
      const btns = Array.from(document.querySelectorAll(".cdk-overlay-pane button.asset-item"));
      return btns.map((btn, index) => {
        const img = btn.querySelector("img");
        const src = (img?.currentSrc || img?.src || img?.getAttribute("src") || "").trim();
        const isActive =
          btn.classList.contains("asset-item-active") ||
          btn.getAttribute("aria-selected") === "true" ||
          btn.getAttribute("aria-pressed") === "true";
        return { index, isActive, src };
      });
    })
    .catch(() => []);

  return raw.map((item) => ({
    ...item,
    normalizedKey: item.src ? normalizeMediaUrlForSyncKey(item.src) : "",
    mediaIds: item.src ? extractNormalizedUuids(item.src) : [],
  }));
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

async function uploadSingleFileViaTrigger(page, triggerLocator, filePath, signal) {
  assertNotAborted(signal);

  const chipLocator = page.locator(PROMPT_CHIP_SELECTOR);
  const emptyChipLocator = page.locator("flow-prompt-box .empty-chip");
  const beforeChipCount = await chipLocator.count().catch(() => 0);
  const beforeEmptyChipCount = await emptyChipLocator.count().catch(() => 0);
  const beforePromptImgs = await snapshotPromptBoxImages(page);
  const beforePromptImgKeys = new Set(
    beforePromptImgs.map((img) => img.normalizedKey || img.src).filter(Boolean)
  );
  const beforeAssetKeys = new Set();
  const beforeAssetMediaIds = new Set();
  const beforeActiveKeys = new Set();
  let beforeFirstKey = "";
  let hasPreUploadSnapshot = false;
  let lastDrawerCount = 0;
  let picked = null;
  let bindResult = null;
  const uploadedMediaIds = new Set();
  const uploadedUrlKeys = new Set();

  const onAnyUploadResponse = async (res) => {
    try {
      if (res.request().method() !== "POST") return;
      const url = res.url();
      if (!url.includes("batchexecute") && !url.includes("upload")) return;
      const postData = res.request().postData() || "";
      const isMaseQ = url.includes("maseQ") || postData.includes("maseQ");
      const text = await res.text().catch(() => "");
      if (!text) return;
      const extracted = extractGenerationMedia(text);
      for (const id of extracted.mediaIds || []) {
        const lower = String(id || "").trim().toLowerCase();
        if (lower && (isMaseQ || !beforeAssetMediaIds.has(lower))) {
          uploadedMediaIds.add(lower);
        }
      }
      for (const u of extracted.urls || extracted.mediaUrls || []) {
        const norm = normalizeMediaUrlForSyncKey(u);
        if (norm && (isMaseQ || !beforeAssetKeys.has(norm))) {
          uploadedUrlKeys.add(norm);
        }
      }
      for (const uid of extractNormalizedUuids(text)) {
        if (uid && (isMaseQ || !beforeAssetMediaIds.has(uid))) {
          uploadedMediaIds.add(uid);
        }
      }
    } catch {
      // non-fatal
    }
  };
  page.on("response", onAnyUploadResponse);

  const uploadRpcPromise = page
    .waitForResponse(
      (res) => {
        if (res.request().method() !== "POST") return false;
        const url = res.url();
        const postData = res.request().postData() || "";
        if (url.includes("uploadUserImage") || /\/upload(?:[/?#]|$)/i.test(url)) {
          return true;
        }
        return (
          url.includes("batchexecute") &&
          (url.includes("maseQ") || postData.includes("maseQ"))
        );
      },
      { timeout: 15000 }
    )
    .catch(() => null);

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
      const preDrawerItems = await snapshotStableDrawerAssets(page, 1800);
      hasPreUploadSnapshot = true;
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
          page.waitForEvent("filechooser", { timeout: 5000 }).catch(() => null),
          uploadMenuBtn.click({ timeout: 2500 }).catch(() => {}),
        ]);
        if (chooser) {
          await chooser.setFiles(filePath);
        } else {
          fileInput = page.locator("input[type='file']").first();
          if ((await fileInput.count().catch(() => 0)) === 0) {
            throw new FlowBrowserError(
              "REFERENCE_ERROR",
              `点击 Upload 后未弹出文件选择器，无法上传: ${filePath}`
            );
          }
          await fileInput.setInputFiles(filePath);
        }
      } else if ((await fileInput.count().catch(() => 0)) > 0) {
        await fileInput.setInputFiles(filePath);
      } else {
        throw new FlowBrowserError(
          "REFERENCE_ERROR",
          `未找到参考图上传控件，无法上传文件: ${filePath}`
        );
      }
    } else if ((await fileInput.count().catch(() => 0)) > 0) {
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

    // Race uploadRpcPromise against verified drawer/chip changes so a rotated RPC ID never stalls 15s
    let uploadRes = null;
    let rpcSettled = false;
    uploadRpcPromise.then((res) => {
      uploadRes = res;
      rpcSettled = true;
    });
    const waitDeadline = Date.now() + 15000;
    while (!rpcSettled && Date.now() < waitDeadline && !signal?.aborted) {
      if ((await chipLocator.count().catch(() => 0)) > beforeChipCount) {
        break;
      }
      if (uploadedMediaIds.size > 0 || uploadedUrlKeys.size > 0) {
        break;
      }
      if (hasPreUploadSnapshot) {
        const probeItems = await snapshotDrawerAssetItems(page);
        const newItem = probeItems.find((item) => {
          const key = item.normalizedKey || item.src;
          return Boolean(key) && !beforeAssetKeys.has(key);
        });
        if (newItem) {
          break;
        }
      }
      await page.waitForTimeout(250);
    }
    if (uploadRes && !uploadRes.ok()) {
      throw new FlowBrowserError(
        "REFERENCE_ERROR",
        `参考图上传 RPC 返回 HTTP ${uploadRes.status()}`
      );
    }
    if (uploadRes) {
      const uploadText = await uploadRes.text().catch(() => "");
      if (uploadText) {
        const extracted = extractGenerationMedia(uploadText);
        for (const id of extracted.mediaIds || []) {
          const lower = String(id || "").trim().toLowerCase();
          if (lower) uploadedMediaIds.add(lower);
        }
        for (const u of extracted.urls || extracted.mediaUrls || []) {
          const norm = normalizeMediaUrlForSyncKey(u);
          if (norm) uploadedUrlKeys.add(norm);
        }
        for (const uid of extractNormalizedUuids(uploadText)) {
          uploadedMediaIds.add(uid);
        }
      }
    }

    const uploadSucceeded =
      Boolean(uploadRes && uploadRes.ok()) ||
      uploadedMediaIds.size > 0 ||
      uploadedUrlKeys.size > 0;

    await page.waitForTimeout(700);
    if ((await chipLocator.count().catch(() => 0)) <= beforeChipCount) {
      // Poll for the newly uploaded item in the drawer and match strictly via pickUploadedAssetCandidate
      // (Priority 1: upload RPC mediaId/URL -> Priority 2: pre-upload diff -> Priority 3: non-historical active
      //  -> Priority 4/5: newly-activated/promoted dedup -> Priority 6: post-wait unchanged dedup fallback).
      // Never blindly click stale `.asset-item-active` or pre-selected `Add to prompt` BEFORE selecting `picked`!
      const pollStart = Date.now();
      const deadline = pollStart + 6000;
      while (Date.now() < deadline && !signal?.aborted) {
        const drawerItems = await snapshotDrawerAssetItems(page);
        lastDrawerCount = drawerItems.length;
        picked = pickUploadedAssetCandidate(drawerItems, {
          beforeAssetKeys,
          beforeActiveKeys,
          beforeFirstKey,
          hasPreUploadSnapshot,
          uploadSucceeded,
          allowDedupFallback: false,
          uploadedMediaIds,
          uploadedUrlKeys,
        });
        if (picked) break;
        if (
          uploadSucceeded &&
          hasPreUploadSnapshot &&
          beforeAssetKeys.size > 0 &&
          drawerItems.length === beforeAssetKeys.size &&
          Date.now() - pollStart >= 2500
        ) {
          picked = pickUploadedAssetCandidate(drawerItems, {
            beforeAssetKeys,
            beforeActiveKeys,
            beforeFirstKey,
            hasPreUploadSnapshot,
            uploadSucceeded,
            allowDedupFallback: true,
            uploadedMediaIds,
            uploadedUrlKeys,
          });
          if (picked) break;
        }
        await page.waitForTimeout(300);
      }
      if (picked) {
        bindResult = await bindPickedAssetToPrompt(page, {
          picked,
          chipLocator,
          beforeChipCount,
        });
      }
    }

    const bound = await page
      .waitForFunction(
        ({ selector, prevCount }) => document.querySelectorAll(selector).length > prevCount,
        { selector: PROMPT_CHIP_SELECTOR, prevCount: beforeChipCount },
        { timeout: 6000 }
      )
      .then(() => true)
      .catch(() => false);

    const afterChipCount = await chipLocator.count().catch(() => 0);
    if (!bound && afterChipCount <= beforeChipCount) {
      const afterEmptyChipCount = await emptyChipLocator.count().catch(() => 0);
      const diag = formatReferenceBindDiagnostic({
        lastDrawerCount,
        beforeAssetCount: beforeAssetKeys.size,
        rpcIdCount: uploadedMediaIds.size,
        rpcUrlCount: uploadedUrlKeys.size,
        picked,
        beforeChipCount,
        afterChipCount,
        bindMethod: bindResult?.method || "",
        beforeEmptyChipCount,
        afterEmptyChipCount,
      });
      throw new FlowBrowserError(
        "REFERENCE_ERROR",
        `参考图已上传但未能在素材抽屉中匹配并绑定到提示框插槽，已中止提交以防误选旧图: ${path.basename(filePath)} (${diag})`
      );
    }

    // Verify that the newly bound <img> inside flow-prompt-box is NOT a stale historical drawer asset
    const afterPromptImgs = await snapshotPromptBoxImages(page);
    if (afterPromptImgs.length > beforePromptImgs.length) {
      const check = verifyBoundPromptImages(beforePromptImgKeys, afterPromptImgs, {
        beforeAssetKeys,
        uploadedMediaIds,
        uploadedUrlKeys,
        expectedAssetKey: picked?.normalizedKey || picked?.src || "",
      });
      if (!check.ok && check.reason === "stale_historical_asset") {
        await clearStalePromptAttachments(page);
        throw new FlowBrowserError(
          "REFERENCE_ERROR",
          `检测到提示框误绑定了历史素材而非本次上传的参考图，已中止提交以防串图: ${path.basename(filePath)}`
        );
      }
    }
  } finally {
    page.off("response", onAnyUploadResponse);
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
  { mode, videoMode, referenceImagePaths, endFramePath, signal }
) {
  // Clear any residual attachment chips left in flow-prompt-box from a previous run
  await clearStalePromptAttachments(page);

  const isFramesMode =
    mode === "video" &&
    (Boolean(endFramePath) ||
      (videoMode ? videoMode === "frames" : referenceImagePaths.length === 1));

  if (isFramesMode) {
    if (referenceImagePaths[0]) {
      const startChip = page.locator("flow-prompt-box .empty-chip:has-text('Start')").first();
      const fallbackAdd = page
        .locator("button[aria-label='Add ingredients to the prompt box'], flow-prompt-box button.add-menu-trigger")
        .first();
      const trigger = (await waitVisible(startChip, 1000)) ? startChip : fallbackAdd;
      await uploadSingleFileViaTrigger(page, trigger, referenceImagePaths[0], signal);
    }
    if (endFramePath) {
      const endChip = page.locator("flow-prompt-box .empty-chip:has-text('End')").first();
      if (!(await waitVisible(endChip, 1500))) {
        throw new FlowBrowserError(
          "REFERENCE_ERROR",
          "未找到 Video Frames 模式下的 End 尾帧插槽 (.empty-chip:has-text('End'))。"
        );
      }
      await uploadSingleFileViaTrigger(page, endChip, endFramePath, signal);
    }
  } else {
    const addBtn = page
      .locator(
        "button[aria-label='Add ingredients to the prompt box'], flow-prompt-box button.add-menu-trigger, flow-prompt-box button:has(mat-icon:text-is('add'))"
      )
      .first();
    for (const filePath of referenceImagePaths) {
      await uploadSingleFileViaTrigger(page, addBtn, filePath, signal);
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
