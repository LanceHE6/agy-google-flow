import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyPluginUpdate,
  checkPluginUpdate,
  compareSemver,
  getPluginInfo,
  parseGithubRepo,
} from "../server/updater.mjs";
import { FlowStoreError } from "../server/store.mjs";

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
