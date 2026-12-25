import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyPluginUpdate,
  checkPluginUpdate,
  compareSemver,
  computeUpdateKey,
  createPluginUpdateChecker,
  getPluginInfo,
  isUpdateCacheFresh,
  parseGithubRepo,
} from "../server/updater.mjs";
import { FlowStore, FlowStoreError } from "../server/store.mjs";
import { sanitizeErrorMessage } from "../server/browser.mjs";

function makeTempDir(prefix = "flow-updater-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("parseGithubRepo and compareSemver parse repo URLs and semver strings accurately", () => {
  assert.deepEqual(parseGithubRepo("https://github.com/LanceHE6/agy-google-flow"), {
    owner: "LanceHE6",
    repo: "agy-google-flow",
    slug: "LanceHE6/agy-google-flow",
    url: "https://github.com/LanceHE6/agy-google-flow",
  });
  assert.deepEqual(
    parseGithubRepo({ type: "git", url: "git+https://github.com/LanceHE6/agy-google-flow.git" }),
    {
      owner: "LanceHE6",
      repo: "agy-google-flow",
      slug: "LanceHE6/agy-google-flow",
      url: "https://github.com/LanceHE6/agy-google-flow",
    }
  );
  assert.equal(parseGithubRepo("https://example.com/not-github"), null);

  assert.equal(compareSemver("v1.2.0", "1.1.9"), 1);
  assert.equal(compareSemver("1.0.0", "v1.0.0"), 0);
  assert.equal(compareSemver("1.0.1", "1.0.2"), -1);
});

test("checkPluginUpdate detects GitHub Release updates and falls back to branch plugin.json", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, "plugin.json"),
    JSON.stringify({
      name: "google-flow",
      version: "1.0.0",
      repository: "https://github.com/LanceHE6/agy-google-flow",
    })
  );
  fs.mkdirSync(path.join(dir, ".git"));

  const fakeExec = async (_cmd, args) => {
    if (args.includes("--abbrev-ref")) return { stdout: "main", stderr: "" };
    if (args.includes("HEAD")) return { stdout: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", stderr: "" };
    return { stdout: "", stderr: "" };
  };

  // Case 1: GitHub Release v1.1.0 available
  const releaseCheck = await checkPluginUpdate({
    pluginDir: dir,
    execCmd: fakeExec,
    fetchJson: async (url) => {
      if (url.endsWith("/repos/LanceHE6/agy-google-flow")) {
        return { ok: true, status: 200, data: { default_branch: "main" } };
      }
      if (url.endsWith("/releases/latest")) {
        return {
          ok: true,
          status: 200,
          data: {
            tag_name: "v1.1.0",
            html_url: "https://github.com/LanceHE6/agy-google-flow/releases/tag/v1.1.0",
            body: "修复远端删除并精简视频模型",
          },
        };
      }
      if (url.endsWith("/plugin.json")) {
        return { ok: true, status: 200, data: { version: "1.1.0" } };
      }
      if (url.includes("/commits/main")) {
        return {
          ok: true,
          status: 200,
          data: { sha: "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", commit: { message: "release 1.1.0" } },
        };
      }
      return { ok: false, status: 404, data: null };
    },
  });

  assert.equal(releaseCheck.hasUpdate, true);
  assert.equal(releaseCheck.latestVersion, "1.1.0");
  assert.equal(releaseCheck.updateSource, "release");
  assert.equal(releaseCheck.releaseNotes, "修复远端删除并精简视频模型");

  // Case 2: No release (404), same version, same commit -> up to date
  const upToDate = await checkPluginUpdate({
    pluginDir: dir,
    execCmd: fakeExec,
    fetchJson: async (url) => {
      if (url.endsWith("/repos/LanceHE6/agy-google-flow")) {
        return { ok: true, status: 200, data: { default_branch: "main" } };
      }
      if (url.endsWith("/releases/latest")) {
        return { ok: false, status: 404, data: null };
      }
      if (url.endsWith("/plugin.json")) {
        return { ok: true, status: 200, data: { version: "1.0.0" } };
      }
      if (url.includes("/commits/main")) {
        return {
          ok: true,
          status: 200,
          data: { sha: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", commit: { message: "init" } },
        };
      }
      return { ok: false, status: 404, data: null };
    },
  });

  assert.equal(upToDate.hasUpdate, false);
  assert.equal(upToDate.latestVersion, "1.0.0");
});

test("applyPluginUpdate refuses non-git or dirty worktrees and fast-forward pulls clean repos", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, "plugin.json"),
    JSON.stringify({
      name: "google-flow",
      version: "1.0.0",
      repository: "https://github.com/LanceHE6/agy-google-flow",
    })
  );
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.0.0" }));

  // 1. Not a git repo
  await assert.rejects(
    () => applyPluginUpdate({ pluginDir: dir }),
    (err) => err instanceof FlowStoreError && err.code === "NOT_GIT_REPO"
  );

  // 2. Dirty git repo rejected
  fs.mkdirSync(path.join(dir, ".git"));
  fs.mkdirSync(path.join(dir, "node_modules"));
  await assert.rejects(
    () =>
      applyPluginUpdate({
        pluginDir: dir,
        execCmd: async (_cmd, args) => {
          if (args[0] === "status") return { stdout: " M server/index.mjs", stderr: "" };
          return { stdout: "main", stderr: "" };
        },
      }),
    (err) => err instanceof FlowStoreError && err.code === "DIRTY_WORKTREE"
  );

  // 3. Clean fast-forward pull updates version and triggers npm install ONLY when dependencies change (via cmd.exe on win32)
  let pulled = false;
  const commands = [];
  const res = await applyPluginUpdate({
    pluginDir: dir,
    platform: "win32",
    execCmd: async (cmd, args) => {
      commands.push([cmd, ...args]);
      if (args[0] === "status") return { stdout: "", stderr: "" };
      if (args[0] === "remote") return { stdout: "origin", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return { stdout: "main", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "HEAD") {
        return {
          stdout: pulled
            ? "bbbbbbb222222222222222222222222222222222"
            : "aaaaaaa111111111111111111111111111111111",
          stderr: "",
        };
      }
      if (args[0] === "pull") {
        pulled = true;
        fs.writeFileSync(
          path.join(dir, "plugin.json"),
          JSON.stringify({
            name: "google-flow",
            version: "1.2.0",
            repository: "https://github.com/LanceHE6/agy-google-flow",
          })
        );
        fs.writeFileSync(
          path.join(dir, "package.json"),
          JSON.stringify({ name: "x", version: "1.2.0", dependencies: { zod: "^3.25.0" } })
        );
        return { stdout: "Fast-forward", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.updated, true);
  assert.equal(res.previousVersion, "1.0.0");
  assert.equal(res.currentVersion, "1.2.0");
  assert.equal(res.dependenciesUpdated, true);
  assert.equal(res.needsReload, true);
  assert.ok(commands.some((c) => c[0] === "git" && c[1] === "pull" && c[2] === "--ff-only"));
  assert.ok(
    commands.some((c) => /cmd/i.test(c[0]) && c.includes("/c") && c.includes("npm") && c.includes("--omit=dev")),
    "win32 must invoke npm via cmd.exe /d /s /c to avoid spawn EINVAL"
  );

  // 4. Version-only bump with unchanged dependencies skips npm install
  let pulledPatch = false;
  const patchCmds = [];
  const patchRes = await applyPluginUpdate({
    pluginDir: dir,
    platform: "win32",
    execCmd: async (cmd, args) => {
      patchCmds.push([cmd, ...args]);
      if (args[0] === "status") return { stdout: "", stderr: "" };
      if (args[0] === "remote") return { stdout: "origin", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return { stdout: "main", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "HEAD") {
        return {
          stdout: pulledPatch
            ? "ccccccc333333333333333333333333333333333"
            : "bbbbbbb222222222222222222222222222222222",
          stderr: "",
        };
      }
      if (args[0] === "pull") {
        pulledPatch = true;
        fs.writeFileSync(
          path.join(dir, "plugin.json"),
          JSON.stringify({
            name: "google-flow",
            version: "1.2.1",
            repository: "https://github.com/LanceHE6/agy-google-flow",
          })
        );
        fs.writeFileSync(
          path.join(dir, "package.json"),
          JSON.stringify({ name: "x", version: "1.2.1", dependencies: { zod: "^3.25.0" } })
        );
        return { stdout: "Fast-forward", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    },
  });
  assert.equal(patchRes.ok, true);
  assert.equal(patchRes.updated, true);
  assert.equal(patchRes.dependenciesUpdated, false);
  assert.equal(
    patchCmds.some((c) => c.includes("npm")),
    false,
    "unchanged dependencies must not invoke npm install"
  );

  const info = await getPluginInfo(dir, {
    execCmd: async (_c, args) => ({ stdout: args.includes("HEAD") ? "ccccccc333" : "main", stderr: "" }),
  });
  assert.equal(info.version, "1.2.1");
});

test("preview update channel checks arbitrary remote branch commits without requiring version bump or tags and switches branches cleanly", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, ".git"));
  fs.mkdirSync(path.join(dir, "node_modules"));
  fs.writeFileSync(
    path.join(dir, "plugin.json"),
    JSON.stringify({
      name: "google-flow",
      version: "1.1.2",
      repository: "https://github.com/LanceHE6/agy-google-flow",
    })
  );
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "x", version: "1.1.2" }));

  // 1. Check preview branch 'dev' while currently on 'main' -> detects update even with identical version
  const checkRes = await checkPluginUpdate({
    pluginDir: dir,
    channel: "preview",
    previewBranch: "dev",
    fetchJson: async (url) => {
      if (url.includes("/dev/plugin.json")) {
        return { ok: true, status: 200, data: { version: "1.1.2" } };
      }
      if (url.includes("/commits/dev")) {
        return {
          ok: true,
          status: 200,
          data: {
            sha: "9999999abcdef1234567890",
            commit: { message: "wip: test remote worker on dev branch" },
          },
        };
      }
      return { ok: false, status: 404, data: null };
    },
    execCmd: async (_cmd, args) => {
      if (args.includes("--abbrev-ref")) return { stdout: "main", stderr: "" };
      if (args.includes("HEAD")) return { stdout: "1111111abcdef1234567890", stderr: "" };
      return { stdout: "", stderr: "" };
    },
  });

  assert.equal(checkRes.ok, true);
  assert.equal(checkRes.updateChannel, "preview");
  assert.equal(checkRes.targetBranch, "dev");
  assert.equal(checkRes.hasUpdate, true);
  assert.equal(checkRes.hasBranchSwitch, true);
  assert.equal(checkRes.hasCommitUpdate, true);
  assert.equal(checkRes.remoteCommitShort, "9999999");
  assert.equal(checkRes.releaseNotes, "wip: test remote worker on dev branch");

  // 2. Non-existent preview branch returns BRANCH_NOT_FOUND
  await assert.rejects(
    () =>
      checkPluginUpdate({
        pluginDir: dir,
        channel: "preview",
        previewBranch: "nonexistent-branch",
        fetchJson: async () => ({ ok: false, status: 404, data: null }),
        execCmd: async (_cmd, args) => ({
          stdout: args.includes("--abbrev-ref") ? "main" : "1111111",
          stderr: "",
        }),
      }),
    (err) => err instanceof FlowStoreError && err.code === "BRANCH_NOT_FOUND"
  );

  // 3. Apply preview update switches from main -> dev via git checkout -B dev origin/dev
  let currentBranch = "main";
  let currentSha = "1111111abcdef1234567890";
  const cmds = [];
  const applyRes = await applyPluginUpdate({
    pluginDir: dir,
    channel: "preview",
    previewBranch: "dev",
    execCmd: async (cmd, args) => {
      cmds.push([cmd, ...args]);
      if (args[0] === "status") return { stdout: "", stderr: "" };
      if (args[0] === "remote") return { stdout: "origin", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") return { stdout: currentBranch, stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "HEAD") return { stdout: currentSha, stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "--verify") return { stdout: "9999999abcdef1234567890", stderr: "" };
      if (args[0] === "checkout" && args[1] === "-B" && args[2] === "dev") {
        currentBranch = "dev";
        currentSha = "9999999abcdef1234567890";
        return { stdout: "Switched to branch 'dev'", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    },
  });

  assert.equal(applyRes.ok, true);
  assert.equal(applyRes.updated, true);
  assert.equal(applyRes.currentBranch, "dev");
  assert.equal(applyRes.currentCommitShort, "9999999");
  assert.ok(
    cmds.some((c) => c[0] === "git" && c[1] === "checkout" && c[2] === "-B" && c[3] === "dev" && c[4] === "origin/dev")
  );
});

test("createPluginUpdateChecker handles TTL caching, opt-out, dismissal, silent offline backoff, and local commit invalidation", async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new FlowStore(path.join(dir, "data"));
  let now = Date.parse("2026-12-25T10:00:00.000Z");
  let localInfo = {
    version: "1.2.0",
    repository: "https://github.com/LanceHE6/agy-google-flow",
    isGitRepo: true,
    gitBranch: "main",
    localCommit: "aaaaaaa111111111111111111111111111111111",
    localCommitShort: "aaaaaaa",
  };
  let remoteCalls = 0;
  let nextRemoteMode = "update_v1_3_0";

  const checker = createPluginUpdateChecker({
    pluginDir: dir,
    readCache: () => store.getUpdateCache(),
    writeCache: (entry) => store.setUpdateCache(entry),
    getInfoFn: async () => ({ ...localInfo }),
    nowFn: () => now,
    ttlMs: 6 * 60 * 60 * 1000,
    errorBackoffMs: 30 * 60 * 1000,
    checkFn: async ({ channel, previewBranch }) => {
      remoteCalls += 1;
      if (nextRemoteMode === "fail") {
        throw new FlowStoreError("UPDATE_CHECK_FAILED", "GitHub rate limit exceeded");
      }
      if (nextRemoteMode === "update_v1_4_0") {
        const res = {
          ok: true,
          checkedAt: new Date(now).toISOString(),
          currentVersion: localInfo.version,
          latestVersion: "1.4.0",
          hasUpdate: true,
          hasVersionUpdate: true,
          hasCommitUpdate: true,
          hasBranchSwitch: false,
          updateSource: "release",
          updateChannel: channel,
          targetBranch: channel === "preview" ? previewBranch : "main",
          defaultBranch: "main",
          releaseUrl: "https://github.com/LanceHE6/agy-google-flow/releases/tag/v1.4.0",
          releaseNotes: "v1.4.0 notes",
          repository: localInfo.repository,
          isGitRepo: true,
          gitBranch: localInfo.gitBranch,
          localCommit: localInfo.localCommit,
          localCommitShort: localInfo.localCommitShort,
          remoteCommit: "ddddddd444444444444444444444444444444444",
          remoteCommitShort: "ddddddd",
        };
        return { ...res, updateKey: computeUpdateKey(res) };
      }
      const res = {
        ok: true,
        checkedAt: new Date(now).toISOString(),
        currentVersion: localInfo.version,
        latestVersion: "1.3.0",
        hasUpdate: true,
        hasVersionUpdate: true,
        hasCommitUpdate: true,
        hasBranchSwitch: false,
        updateSource: "release",
        updateChannel: channel,
        targetBranch: channel === "preview" ? previewBranch : "main",
        defaultBranch: "main",
        releaseUrl: "https://github.com/LanceHE6/agy-google-flow/releases/tag/v1.3.0",
        releaseNotes: "Auto update check feature",
        repository: localInfo.repository,
        isGitRepo: true,
        gitBranch: localInfo.gitBranch,
        localCommit: localInfo.localCommit,
        localCommitShort: localInfo.localCommitShort,
        remoteCommit: "bbbbbbb222222222222222222222222222222222",
        remoteCommitShort: "bbbbbbb",
      };
      return { ...res, updateKey: computeUpdateKey(res) };
    },
  });

  // 1. Disabled autoCheckUpdates skips network completely when auto=true
  const skippedRes = await checker.check({ auto: true, autoCheckUpdates: false });
  assert.equal(skippedRes.ok, true);
  assert.equal(skippedRes.skipped, true);
  assert.equal(skippedRes.reason, "disabled");
  assert.equal(remoteCalls, 0);

  // 2. First auto check hits remote and caches result in FlowStore (kept out of public getState())
  const firstRes = await checker.check({ auto: true, autoCheckUpdates: true });
  assert.equal(firstRes.ok, true);
  assert.equal(firstRes.cached, false);
  assert.equal(firstRes.hasUpdate, true);
  assert.equal(firstRes.updateKey, "stable:main:1.3.0:bbbbbbb");
  assert.equal(remoteCalls, 1);
  assert.equal("updateCache" in store.getState(), false);
  assert.equal(store.getUpdateCache()?.updateKey, "stable:main:1.3.0:bbbbbbb");

  // 3. Second auto check within 6h serves cache with zero network calls and honors dismissedUpdateKey
  now += 60 * 60 * 1000; // +1h
  const cachedRes = await checker.check({
    auto: true,
    autoCheckUpdates: true,
    dismissedUpdateKey: "stable:main:1.3.0:bbbbbbb",
  });
  assert.equal(cachedRes.cached, true);
  assert.equal(cachedRes.hasUpdate, true);
  assert.equal(cachedRes.dismissed, true);
  assert.equal(remoteCalls, 1);

  // 4. Switching channel or changing local commit invalidates cache freshness
  assert.equal(
    isUpdateCacheFresh(store.getUpdateCache(), {
      channel: "preview",
      previewBranch: "alpha",
      pluginInfo: localInfo,
      nowMs: now,
    }),
    false
  );
  localInfo = {
    ...localInfo,
    localCommit: "ccccccc333333333333333333333333333333333",
    localCommitShort: "ccccccc",
  };
  assert.equal(
    isUpdateCacheFresh(store.getUpdateCache(), {
      channel: "stable",
      pluginInfo: localInfo,
      nowMs: now,
    }),
    false
  );

  // 5. Offline / rate-limit failure during auto check returns ok=false silently and backs off 30m
  nextRemoteMode = "fail";
  const failAuto1 = await checker.check({ auto: true, autoCheckUpdates: true });
  assert.equal(failAuto1.ok, false);
  assert.equal(failAuto1.skipped, false);
  assert.equal(failAuto1.hasUpdate, false);
  assert.equal(remoteCalls, 2);

  now += 5 * 60 * 1000; // +5m -> still within 30m error backoff
  const failAuto2 = await checker.check({ auto: true, autoCheckUpdates: true });
  assert.equal(failAuto2.ok, false);
  assert.equal(failAuto2.skipped, true);
  assert.equal(failAuto2.reason, "error_backoff");
  assert.equal(remoteCalls, 2);

  // 6. Manual force check bypasses error backoff and throws real error to UI
  await assert.rejects(
    () => checker.check({ auto: false, force: true }),
    (err) => err instanceof FlowStoreError && err.code === "UPDATE_CHECK_FAILED"
  );
  assert.equal(remoteCalls, 3);

  // 7. Newer remote version clears dismissal mismatch
  nextRemoteMode = "update_v1_4_0";
  const newerRes = await checker.check({
    auto: false,
    force: true,
    dismissedUpdateKey: "stable:main:1.3.0:bbbbbbb",
  });
  assert.equal(newerRes.ok, true);
  assert.equal(newerRes.hasUpdate, true);
  assert.equal(newerRes.updateKey, "stable:main:1.4.0:ddddddd");
  assert.equal(newerRes.dismissed, false);

  // 8. recordApplied resets cached hasUpdate to false
  checker.recordApplied({
    ...localInfo,
    version: "1.4.0",
    localCommit: "ddddddd444444444444444444444444444444444",
    localCommitShort: "ddddddd",
  });
  assert.equal(store.getUpdateCache()?.hasUpdate, false);
  assert.equal(store.getUpdateCache()?.currentVersion, "1.4.0");

  // 9. Store persists autoCheckUpdates and dismissedUpdateKey safely
  const updatedState = store.updateSettings({
    autoCheckUpdates: false,
    dismissedUpdateKey: "stable:main:1.4.0:ddddddd",
  });
  assert.equal(updatedState.settings.autoCheckUpdates, false);
  assert.equal(updatedState.settings.dismissedUpdateKey, "stable:main:1.4.0:ddddddd");

  // 10. TTL expiry boundary (6h) re-fetches and concurrent checks deduplicate into a single remote call
  const callsBeforeExpiry = remoteCalls;
  now += 6 * 60 * 60 * 1000; // exactly 6h -> expired
  const [c1, c2] = await Promise.all([
    checker.check({ auto: true, autoCheckUpdates: true }),
    checker.check({ auto: true, autoCheckUpdates: true }),
  ]);
  assert.equal(remoteCalls, callsBeforeExpiry + 1, "concurrent checks must share one in-flight call");
  assert.equal(c1.latestVersion, "1.4.0");
  assert.equal(c2.latestVersion, "1.4.0");

  // 11. Changing proxyServer bypasses prior direct error backoff
  nextRemoteMode = "fail";
  now += 6 * 60 * 60 * 1000;
  const directFail = await checker.check({ auto: true, autoCheckUpdates: true, proxyServer: "" });
  assert.equal(directFail.ok, false);
  assert.equal(directFail.skipped, false);
  nextRemoteMode = "update_v1_4_0";
  const proxyRetry = await checker.check({
    auto: true,
    autoCheckUpdates: true,
    proxyServer: "http://127.0.0.1:7890",
  });
  assert.equal(proxyRetry.ok, true);
  assert.equal(proxyRetry.skipped, false);
  assert.equal(proxyRetry.latestVersion, "1.4.0");

  // 12. sanitizeErrorMessage redacts proxy/git URL credentials
  const redacted = sanitizeErrorMessage(
    "fatal: unable to access 'https://ghp_secret123@github.com/org/repo.git' via http://alice:pw99@127.0.0.1:7890"
  );
  assert.equal(redacted.includes("ghp_secret123"), false);
  assert.equal(redacted.includes("alice:pw99"), false);
  assert.match(redacted, /https:\/\/\[REDACTED\]@github\.com/);
  assert.match(redacted, /http:\/\/\[REDACTED\]@127\.0\.0\.1:7890/);
});
