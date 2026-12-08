import fs from "node:fs";
import path from "node:path";
import {
  FlowBrowserError,
  extractGenerationMedia,
  extractProjectsFromUpteDb,
  extractVideoStatusFromJwpduf,
  parseBatchExecuteResponse,
} from "./browser.mjs";
import { validateMediaInputPaths } from "./store.mjs";

const IMAGE_SUBMIT_RPCS = new Set(["ogiZ0b"]);
const VIDEO_SUBMIT_RPCS = new Set(["YhhmEf", "eb1hJf", "nprQif", "MZZa6b"]);
const VIDEO_POLL_INTERVAL_MS = 5000;
const VIDEO_POLL_TIMEOUT_MS = 10 * 60 * 1000;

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

function classifyPublicError(errors = [], fallbackMessage = "") {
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
      return contains ? contains.i : -1;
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

async function readCreditQuoteFromOverlay(page) {
  const quoteText = await page
    .locator("flow-credit-cost-label, .settings-credit-cost, .cdk-overlay-pane")
    .allInnerTexts()
    .then((arr) => arr.join("\n"))
    .catch(() => "");
  const match = quoteText.match(/Generating will use\s+(\d+)\s+credits?/i);
  const quote = match ? Number(match[1]) : null;
  const warningVisible = await waitVisible(
    page.locator("button.prompt-warning-button, .credits-warning"),
    350
  );
  return { quote, warningVisible };
}

async function uploadSingleFileViaTrigger(page, triggerLocator, filePath, signal) {
  assertNotAborted(signal);

  const uploadRpcPromise = page
    .waitForResponse(
      (res) =>
        res.url().includes("batchexecute") &&
        res.request().method() === "POST" &&
        (res.request().postData() || "").includes("maseQ"),
      { timeout: 25000 }
    )
    .catch(() => null);

  const agreeBtnSelector =
    ".cdk-overlay-pane button:has-text('I agree'), .cdk-overlay-pane button:has-text('Agree'), .cdk-overlay-pane button:has-text('Continue')";

  let fileInput = page.locator("input[type='file']").first();
  if (await waitVisible(triggerLocator, 2000)) {
    await triggerLocator.click({ timeout: 2500 }).catch(() => {});
    await page.waitForTimeout(300);

    const preAgreeBtn = page.locator(agreeBtnSelector).first();
    if (await waitVisible(preAgreeBtn, 500)) {
      await preAgreeBtn.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(300);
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

  const uploadRes = await uploadRpcPromise;
  if (uploadRes && !uploadRes.ok()) {
    throw new FlowBrowserError(
      "REFERENCE_ERROR",
      `参考图上传 RPC (maseQ) 返回 HTTP ${uploadRes.status()}`
    );
  }

  await page.waitForTimeout(700);
  const chipLocator = page.locator(
    "flow-prompt-box img, flow-prompt-box .attachment-chip, flow-prompt-box [data-testid*='ingredient' i]"
  );
  if ((await chipLocator.count().catch(() => 0)) === 0) {
    const addToPromptBtn = page
      .locator("button:has-text('Add to prompt'), button[aria-label*='Add to prompt' i]")
      .first();
    if (await waitVisible(addToPromptBtn, 1500)) {
      await addToPromptBtn.click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(500);
    }
  }
  await chipLocator.first().waitFor({ state: "visible", timeout: 4000 }).catch(() => {});
}

async function uploadReferenceFiles(page, { mode, referenceImagePaths, endFramePath, signal }) {
  const isFramesMode =
    mode === "video" && (Boolean(endFramePath) || referenceImagePaths.length === 1);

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
    .locator(
      "flow-prompt-box img, flow-prompt-box .attachment-chip, flow-prompt-box [data-testid*='ingredient' i]"
    )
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
    if (await tile.isVisible().catch(() => false)) {
      await tile.hover({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(800);
      const vidSrc = await tile
        .locator("video, video source")
        .first()
        .evaluate((el) => {
          const raw = el.currentSrc || el.src || el.getAttribute("src") || "";
          if (!raw) return "";
          try {
            return new URL(raw, location.href).href;
          } catch {
            return raw;
          }
        })
        .catch(() => "");
      if (vidSrc && !previousUrlsSet.has(vidSrc)) {
        collected.push(vidSrc);
      }
    }
  }
  return [...new Set(collected)];
}

async function resolveMediaUrlsFromDom(page, mode, previousUrlsSet) {
  const found = await page
    .evaluate((m) => {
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
        const els = document.querySelectorAll(
          "flow-image-tile img, img[src*='/asb/'], img[src*='flow-content'], img[src*='googleusercontent.com']"
        );
        for (const el of els) {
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
          if ((el.naturalWidth || 0) < 128 || (el.naturalHeight || 0) < 128) {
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
    }, mode)
    .catch(() => []);

  return found.filter((u) => !previousUrlsSet.has(u));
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

    let estimatedCreditsCost = 0;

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
          validated.referenceImagePaths.length > 1 && !validated.endFramePath;
        await clickOverlayItem(settingsOverlay, useIngredients ? "Ingredients" : "Frames");
        await page.waitForTimeout(200);

        if (job.model) {
          await selectDropdownOption(
            page,
            settingsOverlay,
            "button[aria-label='Select model family']",
            job.model
          );
        }
        if (job.aspectRatio) {
          await clickOverlayItem(settingsOverlay, job.aspectRatio);
        }
        if (job.resolution) {
          await clickOverlayItem(settingsOverlay, job.resolution);
        }
        if (job.duration) {
          await clickOverlayItem(settingsOverlay, `${job.duration}s`);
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
            "button[aria-label='Select model family']",
            job.model
          );
        }
        if (job.aspectRatio) {
          await selectDropdownOption(
            page,
            settingsOverlay,
            "button[aria-label^='Aspect ratio']",
            job.aspectRatio
          );
        }
        if (job.count) {
          await clickOverlayItem(settingsOverlay, `x${job.count}`);
        }
      }

      // Pre-submit credit guard using per-job maxCredits ?? settings.maxCreditsPerJob
      await page.waitForTimeout(150);
      const { quote, warningVisible } = await readCreditQuoteFromOverlay(page);
      const maxCredits =
        job.maxCredits !== null &&
        job.maxCredits !== undefined &&
        Number.isFinite(Number(job.maxCredits)) &&
        Number(job.maxCredits) >= 0
          ? Number(job.maxCredits)
          : state.settings.maxCreditsPerJob ?? 100;
      const liveCredits = store.getAccount().credits;

      if (quote !== null) {
        estimatedCreditsCost = quote;
        if (quote > maxCredits) {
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

    // Step 4: Clear prompt & attach reference images if any
    const clearBtn = page
      .locator("button.clear-button, button[aria-label='Clear prompt']")
      .first();
    if (await waitVisible(clearBtn, 450)) {
      await clearBtn.click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(200);
    }

    if (validated.referenceImagePaths.length > 0 || validated.endFramePath) {
      const totalFiles =
        validated.referenceImagePaths.length + (validated.endFramePath ? 1 : 0);
      updateProgress("uploading", 35, `正在上传 ${totalFiles} 张参考图…`);
      await uploadReferenceFiles(page, {
        mode: job.mode,
        referenceImagePaths: validated.referenceImagePaths,
        endFramePath: validated.endFramePath,
        signal,
      });
    }

    assertNotAborted(signal);

    // Step 5: Insert prompt & submit
    updateProgress("submitting", 50, "正在提交生成请求…");
    const finalPrompt = (job.optimizedPrompt && job.optimizedPrompt.trim()) || job.prompt;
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
      await resolveMediaUrlsFromDom(page, job.mode, new Set())
    );
    const existingVideoThumbs = new Set(
      job.mode === "video" ? await resolveVideoTileThumbs(page) : []
    );

    const targetRpcSet = job.mode === "video" ? VIDEO_SUBMIT_RPCS : IMAGE_SUBMIT_RPCS;
    let capturedSubmitResponse = null;

    const submitPromise = page
      .waitForResponse(
        async (res) => {
          if (!res.url().includes("batchexecute") || res.request().method() !== "POST") {
            return false;
          }
          const postData = res.request().postData() || "";
          for (const rpcId of targetRpcSet) {
            if (postData.includes(rpcId)) return true;
          }
          const qs = res.url();
          for (const rpcId of targetRpcSet) {
            if (qs.includes(rpcId)) return true;
          }
          return false;
        },
        { timeout: 45000 }
      )
      .then(async (res) => {
        const text = await res.text().catch(() => "");
        return { status: res.status(), text };
      })
      .catch(() => null);

    const startBtn = page
      .locator("button[aria-label='Start generation']:visible, button[aria-label*='Generate' i]:visible")
      .first();
    await startBtn.waitFor({ state: "visible", timeout: 5000 });
    await page
      .waitForFunction(
        (el) => el && !el.disabled && el.getAttribute("aria-disabled") !== "true",
        await startBtn.elementHandle(),
        { timeout: 5000 }
      )
      .catch(() => {});

    await startBtn.click({ timeout: 3000 });
    capturedSubmitResponse = await submitPromise;
    assertNotAborted(signal);

    if (!capturedSubmitResponse) {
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
        "点击 Start generation 后未捕获到生成 RPC 响应，请检查网络代理或页面状态。"
      );
    }

    const parsedSubmit = parseBatchExecuteResponse(capturedSubmitResponse.text);
    const submitErr = classifyPublicError(parsedSubmit.errors, capturedSubmitResponse.text);
    if (submitErr) {
      if (submitErr.code === "CAPTCHA_OR_CHALLENGE") {
        store.setAuthStatus({ status: "needs_attention", notes: submitErr.message });
      }
      throw new FlowBrowserError(submitErr.code, submitErr.message);
    }

    let mediaIds = [];
    let mediaUrls = [];
    for (const frame of parsedSubmit.frames) {
      if (targetRpcSet.has(frame.rpcId) && frame.data) {
        const extracted = extractGenerationMedia(frame.data);
        mediaIds.push(...extracted.mediaIds);
        mediaUrls.push(...extracted.urls);
      }
    }
    // Fallback: scan all frames if model used a newer/alternate RPC ID
    if (mediaIds.length === 0 && mediaUrls.length === 0) {
      for (const frame of parsedSubmit.frames) {
        if (frame.data) {
          const extracted = extractGenerationMedia(frame.data);
          mediaIds.push(...extracted.mediaIds);
          mediaUrls.push(...extracted.urls);
        }
      }
    }
    mediaIds = [...new Set(mediaIds)];
    mediaUrls = [...new Set(mediaUrls)];

    if (store.getJob(job.id) && mediaIds.length > 0) {
      store.updateJob({ jobId: job.id, mediaIds });
    }

    // Step 6: Video polling via jwpduf + DOM hover fallback (supports Veo & Omni models)
    if (job.mode === "video" && mediaUrls.length === 0) {
      updateProgress("generating", 60, "视频正在队列渲染中…");
      const deadline = Date.now() + VIDEO_POLL_TIMEOUT_MS;
      let pollCount = 0;

      while (Date.now() < deadline) {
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
              if (vStat.failed) {
                throw new FlowBrowserError("POLICY_BLOCKED", "视频生成失败或被策略拒绝。");
              }
              if (vStat.done && vStat.urls.length > 0) {
                mediaUrls.push(...vStat.urls);
                break;
              }
            }
          }
        }

        // Also check DOM tiles with hover fallback (essential when model omits UUID mediaId)
        const hoverUrls = await resolveVideoUrlsWithHover(page, existingDomUrls, existingVideoThumbs);
        if (hoverUrls.length > 0) {
          mediaUrls.push(...hoverUrls);
          break;
        }
      }

      if (mediaUrls.length === 0) {
        for (const id of mediaIds) {
          const mediaRes = await browserMgr
            .callBatchExecute(page, "as29s", [id], { sourcePath: `/project/${projectId}` })
            .catch(() => null);
          if (mediaRes?.rpcResult?.data) {
            const ex = extractGenerationMedia(mediaRes.rpcResult.data);
            mediaUrls.push(...ex.urls);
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
          if (mediaRes?.rpcResult?.data) {
            const ex = extractGenerationMedia(mediaRes.rpcResult.data);
            mediaUrls.push(...ex.urls);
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

        const domUrls = await resolveMediaUrlsFromDom(page, "image", existingDomUrls);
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
          const extraDom = await resolveMediaUrlsFromDom(page, "image", existingDomUrls);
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

    for (let idx = 0; idx < mediaUrls.length; idx++) {
      assertNotAborted(signal);
      const url = mediaUrls[idx];
      const resp = await context.request.get(url, { timeout: 60000 }).catch((err) => {
        throw new FlowBrowserError("DOWNLOAD_FAILED", `媒体下载请求失败: ${err.message}`);
      });
      if (!resp.ok()) {
        throw new FlowBrowserError(
          "DOWNLOAD_FAILED",
          `媒体下载返回 HTTP ${resp.status()} (${url})`
        );
      }
      const headers = resp.headers();
      const contentType = headers["content-type"] || "";
      if (job.mode === "video" && contentType && !contentType.toLowerCase().includes("video/")) {
        throw new FlowBrowserError(
          "DOWNLOAD_FAILED",
          `视频下载返回非视频 MIME 类型: ${contentType}`
        );
      }
      const body = await resp.body();
      if (!body || body.length === 0) {
        throw new FlowBrowserError("DOWNLOAD_FAILED", "下载到的媒体文件内容为空。");
      }

      const ext = extFromContentType(contentType, job.mode);
      const filename = `${job.id}_${idx + 1}${ext}`;
      const destPath = path.join(outputDir, filename);
      fs.writeFileSync(destPath, body);
      outputPaths.push(destPath);
    }

    return {
      outputPaths,
      mediaIds,
      creditsCost: estimatedCreditsCost,
      projectId,
    };
  });
}
