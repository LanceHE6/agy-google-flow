import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { request as playwrightRequest } from "playwright-core";
import { resolveProxyServer, sanitizeErrorMessage } from "./browser.mjs";
import { FlowStoreError } from "./store.mjs";

const execFileAsync = promisify(execFile);

export const DEFAULT_GITHUB_REPO = "https://github.com/LanceHE6/agy-google-flow";
const REQUEST_TIMEOUT_MS = 12000;

export function sanitizeBranchName(raw, fallback = "alpha") {
  const s = String(raw || "").trim();
  if (
    s &&
    s.length <= 80 &&
    /^[A-Za-z0-9._/-]+$/.test(s) &&
    !s.startsWith("-") &&
    !s.startsWith("/") &&
    !s.endsWith("/") &&
    !s.includes("..")
  ) {
    return s;
  }
  return fallback;
}

export function parseGithubRepo(repoInput = "") {
  const raw =
    typeof repoInput === "string"
      ? repoInput
      : typeof repoInput?.url === "string"
        ? repoInput.url
        : "";
  const cleaned = raw.trim().replace(/^git\+/, "").replace(/\.git$/i, "");
  const m = cleaned.match(/github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/|$)/i);
  if (!m) return null;
  const owner = m[1];
  const repo = m[2];
  return {
    owner,
    repo,
    slug: `${owner}/${repo}`,
    url: `https://github.com/${owner}/${repo}`,
  };
}

export function normalizeSemver(v) {
  const cleaned = String(v || "")
    .trim()
    .replace(/^v/i, "")
    .split("-")[0];
  const parts = cleaned.split(".").map((n) => {
    const parsed = Number.parseInt(n, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  });
  while (parts.length < 3) parts.push(0);
  return parts.slice(0, 3);
}

export function compareSemver(a, b) {
  const pa = normalizeSemver(a);
  const pb = normalizeSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

async function runExec(cmd, args, cwd, timeout = 30000, extraEnv = null) {
  const env = extraEnv ? { ...process.env, ...extraEnv } : process.env;
  const { stdout, stderr } = await execFileAsync(cmd, args, {
    cwd,
    timeout,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
    env,
  });
  return {
    stdout: String(stdout || "").trim(),
    stderr: String(stderr || "").trim(),
  };
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return {};
  }
}

function fileHashSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return "";
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
  } catch {
    return "";
  }
}

function runtimeDepsFingerprint(pluginDir) {
  const pkg = readJsonSafe(path.join(pluginDir, "package.json"));
  const depsJson = JSON.stringify({
    dependencies: pkg.dependencies || {},
    optionalDependencies: pkg.optionalDependencies || {},
  });
  const depsHash = crypto.createHash("sha256").update(depsJson).digest("hex");
  const lockHash = fileHashSafe(path.join(pluginDir, "package-lock.json"));
  return `${depsHash}:${lockHash}`;
}

export async function getPluginInfo(pluginDir, { execCmd = runExec } = {}) {
  const manifest = readJsonSafe(path.join(pluginDir, "plugin.json"));
  const pkg = readJsonSafe(path.join(pluginDir, "package.json"));
  const version = String(manifest.version || pkg.version || "1.0.0").trim();
  const repoObj =
    parseGithubRepo(manifest.repository) ||
    parseGithubRepo(manifest.homepage) ||
    parseGithubRepo(DEFAULT_GITHUB_REPO);
  const isGitRepo = fs.existsSync(path.join(pluginDir, ".git"));

  let gitBranch = "";
  let localCommit = "";
  let localCommitShort = "";
  if (isGitRepo) {
    try {
      const [br, sha] = await Promise.all([
        execCmd("git", ["rev-parse", "--abbrev-ref", "HEAD"], pluginDir, 3000).catch(() => ({
          stdout: "",
        })),
        execCmd("git", ["rev-parse", "HEAD"], pluginDir, 3000).catch(() => ({ stdout: "" })),
      ]);
      gitBranch = br.stdout || "";
      localCommit = sha.stdout || "";
      localCommitShort = localCommit ? localCommit.slice(0, 7) : "";
    } catch {
      // non-fatal
    }
  }

  return {
    name: String(manifest.name || "google-flow"),
    displayName: String(manifest.displayName || "Google Flow Studio"),
    version,
    repository: repoObj ? repoObj.url : DEFAULT_GITHUB_REPO,
    repoSlug: repoObj ? repoObj.slug : "LanceHE6/agy-google-flow",
    isGitRepo,
    gitBranch,
    localCommit,
    localCommitShort,
  };
}

async function defaultFetchJson(url, { proxyServer = "" } = {}) {
  const effectiveProxy = resolveProxyServer(proxyServer);
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "agy-google-flow-plugin",
  };

  if (effectiveProxy) {
    const reqCtx = await playwrightRequest.newContext({
      proxy: { server: effectiveProxy },
      extraHTTPHeaders: headers,
      timeout: REQUEST_TIMEOUT_MS,
    });
    try {
      const res = await reqCtx.get(url, { timeout: REQUEST_TIMEOUT_MS });
      const status = res.status();
      const text = await res.text().catch(() => "");
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      return { ok: res.ok(), status, data };
    } finally {
      await reqCtx.dispose().catch(() => {});
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    const text = await res.text().catch(() => "");
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkPluginUpdate({
  pluginDir,
  proxyServer = "",
  channel = "stable",
  previewBranch = "alpha",
  fetchJson = defaultFetchJson,
  execCmd = runExec,
} = {}) {
  const info = await getPluginInfo(pluginDir, { execCmd });
  const parsedRepo = parseGithubRepo(info.repository) || parseGithubRepo(DEFAULT_GITHUB_REPO);
  const { owner, repo, url: repoUrl } = parsedRepo;
  const effectiveChannel = channel === "preview" ? "preview" : "stable";

  const opts = { proxyServer };
  const repoApiUrl = `https://api.github.com/repos/${owner}/${repo}`;

  if (effectiveChannel === "preview") {
    const targetBranch = sanitizeBranchName(previewBranch, "alpha");
    const rawManifestUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(targetBranch)}/plugin.json`;
    const commitApiUrl = `https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(targetBranch)}`;

    let manifestRes;
    let commitRes;
    try {
      [manifestRes, commitRes] = await Promise.all([
        fetchJson(rawManifestUrl, opts).catch(() => ({ ok: false, status: 0, data: null })),
        fetchJson(commitApiUrl, opts).catch(() => ({ ok: false, status: 0, data: null })),
      ]);
    } catch (err) {
      throw new FlowStoreError(
        "UPDATE_CHECK_FAILED",
        `检查预览分支更新失败：${sanitizeErrorMessage(err?.message || err)}`
      );
    }

    if (!manifestRes?.ok && !commitRes?.ok) {
      if (commitRes?.status === 404 || manifestRes?.status === 404) {
        throw new FlowStoreError(
          "BRANCH_NOT_FOUND",
          `远端预览分支「${targetBranch}」不存在，请检查分支名称是否正确。`
        );
      }
      throw new FlowStoreError(
        "UPDATE_CHECK_FAILED",
        "无法连接到 GitHub 检查预览分支更新，请检查网络或代理服务器设置。"
      );
    }

    const branchVersion =
      manifestRes?.ok && manifestRes.data?.version
        ? String(manifestRes.data.version).trim().replace(/^v/i, "")
        : info.version;
    const remoteCommit =
      commitRes?.ok && typeof commitRes.data?.sha === "string" ? commitRes.data.sha.trim() : "";
    const remoteCommitShort = remoteCommit ? remoteCommit.slice(0, 7) : "";
    const remoteCommitMessage =
      commitRes?.ok && typeof commitRes.data?.commit?.message === "string"
        ? commitRes.data.commit.message.split(/\r?\n/)[0].trim()
        : "";

    const hasVersionUpdate = compareSemver(branchVersion, info.version) > 0;
    const hasBranchSwitch = Boolean(info.isGitRepo && info.gitBranch && info.gitBranch !== targetBranch);
    const hasCommitUpdate = Boolean(
      info.isGitRepo && info.localCommit && remoteCommit && info.localCommit !== remoteCommit
    );
    const hasUpdate = hasVersionUpdate || hasCommitUpdate || hasBranchSwitch;

    return {
      ok: true,
      checkedAt: new Date().toISOString(),
      currentVersion: info.version,
      latestVersion: branchVersion,
      hasUpdate,
      hasVersionUpdate,
      hasCommitUpdate,
      hasBranchSwitch,
      updateSource: "preview",
      updateChannel: "preview",
      targetBranch,
      defaultBranch: targetBranch,
      releaseUrl: `${repoUrl}/tree/${encodeURIComponent(targetBranch)}`,
      releaseNotes: remoteCommitMessage,
      repository: repoUrl,
      isGitRepo: info.isGitRepo,
      gitBranch: info.gitBranch,
      localCommit: info.localCommit,
      localCommitShort: info.localCommitShort,
      remoteCommit,
      remoteCommitShort,
    };
  }

  const releaseApiUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;

  let repoMeta = null;
  let releaseRes = null;
  try {
    [repoMeta, releaseRes] = await Promise.all([
      fetchJson(repoApiUrl, opts).catch(() => ({ ok: false, status: 0, data: null })),
      fetchJson(releaseApiUrl, opts).catch(() => ({ ok: false, status: 0, data: null })),
    ]);
  } catch (err) {
    throw new FlowStoreError(
      "UPDATE_CHECK_FAILED",
      `检查 GitHub 更新失败：${sanitizeErrorMessage(err?.message || err)}`
    );
  }

  const defaultBranch = String(repoMeta?.ok && repoMeta.data?.default_branch ? repoMeta.data.default_branch : "main");
  const rawManifestUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(defaultBranch)}/plugin.json`;
  const commitApiUrl = `https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(defaultBranch)}`;

  const [manifestRes, commitRes] = await Promise.all([
    fetchJson(rawManifestUrl, opts).catch(() => ({ ok: false, status: 0, data: null })),
    fetchJson(commitApiUrl, opts).catch(() => ({ ok: false, status: 0, data: null })),
  ]);

  if (!repoMeta?.ok && !releaseRes?.ok && !manifestRes?.ok && !commitRes?.ok) {
    throw new FlowStoreError(
      "UPDATE_CHECK_FAILED",
      "无法连接到 GitHub 检查更新，请检查网络或代理服务器设置。"
    );
  }

  const releaseVersion =
    releaseRes?.ok && releaseRes.data?.tag_name
      ? String(releaseRes.data.tag_name).trim().replace(/^v/i, "")
      : "";
  const branchVersion =
    manifestRes?.ok && manifestRes.data?.version
      ? String(manifestRes.data.version).trim().replace(/^v/i, "")
      : "";

  let latestVersion = info.version;
  let updateSource = "branch";
  if (releaseVersion && (!branchVersion || compareSemver(releaseVersion, branchVersion) >= 0)) {
    latestVersion = releaseVersion;
    updateSource = "release";
  } else if (branchVersion) {
    latestVersion = branchVersion;
    updateSource = "branch";
  }

  const remoteCommit =
    commitRes?.ok && typeof commitRes.data?.sha === "string" ? commitRes.data.sha.trim() : "";
  const remoteCommitShort = remoteCommit ? remoteCommit.slice(0, 7) : "";
  const remoteCommitMessage =
    commitRes?.ok && typeof commitRes.data?.commit?.message === "string"
      ? commitRes.data.commit.message.split(/\r?\n/)[0].trim()
      : "";

  const hasVersionUpdate = compareSemver(latestVersion, info.version) > 0;
  const hasBranchSwitch = Boolean(info.isGitRepo && info.gitBranch && info.gitBranch !== defaultBranch);
  const hasCommitUpdate = Boolean(
    info.isGitRepo &&
      info.localCommit &&
      remoteCommit &&
      info.localCommit !== remoteCommit &&
      (!info.gitBranch || info.gitBranch === defaultBranch)
  );
  const hasUpdate = hasVersionUpdate || hasCommitUpdate || hasBranchSwitch;

  const releaseUrl =
    updateSource === "release" && releaseRes?.data?.html_url
      ? String(releaseRes.data.html_url)
      : repoUrl;
  const rawNotes =
    updateSource === "release" && releaseRes?.data?.body
      ? String(releaseRes.data.body).trim()
      : remoteCommitMessage;
  const releaseNotes = rawNotes.length > 500 ? `${rawNotes.slice(0, 497)}…` : rawNotes;

  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    currentVersion: info.version,
    latestVersion,
    hasUpdate,
    hasVersionUpdate,
    hasCommitUpdate,
    hasBranchSwitch,
    updateSource,
    updateChannel: "stable",
    targetBranch: defaultBranch,
    defaultBranch,
    releaseUrl,
    releaseNotes,
    repository: repoUrl,
    isGitRepo: info.isGitRepo,
    gitBranch: info.gitBranch,
    localCommit: info.localCommit,
    localCommitShort: info.localCommitShort,
    remoteCommit,
    remoteCommitShort,
  };
}

export async function applyPluginUpdate({
  pluginDir,
  proxyServer = "",
  channel = "stable",
  previewBranch = "alpha",
  execCmd = runExec,
  platform = process.platform,
} = {}) {
  const before = await getPluginInfo(pluginDir, { execCmd });
  if (!before.isGitRepo) {
    throw new FlowStoreError(
      "NOT_GIT_REPO",
      `当前插件目录不是 Git 仓库，无法自动拉取更新。请前往 ${before.repository} 下载新版或使用 git clone 安装。`
    );
  }

  // Never overwrite local uncommitted modifications
  const statusOut = await execCmd("git", ["status", "--porcelain"], pluginDir, 10000);
  if (statusOut.stdout) {
    throw new FlowStoreError(
      "DIRTY_WORKTREE",
      "检测到插件目录存在未提交的本地修改，已取消自动更新以防覆盖改动，请手动处理后再更新。"
    );
  }

  // Ensure origin remote exists
  const remotes = await execCmd("git", ["remote"], pluginDir, 5000).catch(() => ({ stdout: "" }));
  const remoteList = remotes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!remoteList.includes("origin")) {
    throw new FlowStoreError(
      "NO_GIT_REMOTE",
      `当前仓库未配置 origin 远端，请先执行：git remote add origin ${before.repository}.git`
    );
  }

  const effectiveChannel = channel === "preview" ? "preview" : "stable";
  const targetBranch =
    effectiveChannel === "preview" ? sanitizeBranchName(previewBranch, "alpha") : "main";
  const beforeDepsHash = runtimeDepsFingerprint(pluginDir);

  try {
    await execCmd("git", ["fetch", "--tags", "origin"], pluginDir, 30000);
    if (effectiveChannel === "preview") {
      try {
        await execCmd(
          "git",
          ["rev-parse", "--verify", `refs/remotes/origin/${targetBranch}`],
          pluginDir,
          10000
        );
      } catch {
        throw new FlowStoreError(
          "BRANCH_NOT_FOUND",
          `远端预览分支「${targetBranch}」不存在，请先推送该分支或检查分支名称。`
        );
      }

      if (before.gitBranch !== targetBranch) {
        await execCmd(
          "git",
          ["checkout", "-B", targetBranch, `origin/${targetBranch}`],
          pluginDir,
          30000
        );
      } else {
        try {
          await execCmd("git", ["pull", "--ff-only", "origin", targetBranch], pluginDir, 45000);
        } catch {
          // Worktree is guaranteed clean; align with force-pushed/rebased preview branch safely
          await execCmd("git", ["reset", "--hard", `origin/${targetBranch}`], pluginDir, 30000);
        }
      }
    } else if (before.gitBranch && before.gitBranch !== "main" && before.gitBranch !== "master") {
      // Switching back from a preview branch (e.g. alpha) to stable main
      await execCmd("git", ["checkout", "-B", "main", "origin/main"], pluginDir, 30000);
    } else {
      await execCmd("git", ["pull", "--ff-only"], pluginDir, 45000);
    }
  } catch (err) {
    if (err instanceof FlowStoreError) throw err;
    throw new FlowStoreError(
      "GIT_PULL_FAILED",
      `Git 拉取更新失败（仅允许快进更新 --ff-only）：${sanitizeErrorMessage(err?.stderr || err?.message || err)}`
    );
  }

  const after = await getPluginInfo(pluginDir, { execCmd });
  const afterDepsHash = runtimeDepsFingerprint(pluginDir);
  const nodeModulesMissing = !fs.existsSync(path.join(pluginDir, "node_modules"));
  let dependenciesUpdated = false;

  if (beforeDepsHash !== afterDepsHash || nodeModulesMissing) {
    const effectiveProxy = resolveProxyServer(proxyServer);
    const npmEnv = effectiveProxy
      ? {
          HTTP_PROXY: effectiveProxy,
          HTTPS_PROXY: effectiveProxy,
          http_proxy: effectiveProxy,
          https_proxy: effectiveProxy,
        }
      : null;
    try {
      if (platform === "win32") {
        // Node.js >=18.20/20.12/22+ throws EINVAL when execFile spawns .cmd directly (CVE-2024-27980)
        const comspec = process.env.ComSpec || "cmd.exe";
        await execCmd(comspec, ["/d", "/s", "/c", "npm", "install", "--omit=dev"], pluginDir, 300000, npmEnv);
      } else {
        await execCmd("npm", ["install", "--omit=dev"], pluginDir, 300000, npmEnv);
      }
      dependenciesUpdated = true;
    } catch (err) {
      throw new FlowStoreError(
        "NPM_INSTALL_FAILED",
        `代码已更新至 v${after.version}，但依赖安装失败，请手动执行 npm install --omit=dev：${sanitizeErrorMessage(err?.stderr || err?.message || err)}`
      );
    }
  }

  const updated =
    before.localCommit !== after.localCommit ||
    before.gitBranch !== after.gitBranch ||
    compareSemver(after.version, before.version) !== 0;

  const branchLabel = after.gitBranch ? ` [${after.gitBranch}]` : "";
  return {
    ok: true,
    updated,
    updateChannel: effectiveChannel,
    targetBranch: after.gitBranch || targetBranch,
    previousVersion: before.version,
    currentVersion: after.version,
    previousBranch: before.gitBranch,
    currentBranch: after.gitBranch,
    previousCommitShort: before.localCommitShort,
    currentCommitShort: after.localCommitShort,
    dependenciesUpdated,
    needsReload: updated,
    message: updated
      ? `已更新到 v${after.version}${branchLabel}${after.localCommitShort ? ` (${after.localCommitShort})` : ""}，请刷新 MCP 服务或重启 Antigravity 使新版本生效。`
      : `当前已是最新提交（v${after.version}${branchLabel}${after.localCommitShort ? ` · ${after.localCommitShort}` : ""}）。`,
  };
}
