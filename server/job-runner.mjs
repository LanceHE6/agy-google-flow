import { FlowStoreError } from "./store.mjs";
import { executeFlowGeneration } from "./flow-driver.mjs";
import { sanitizeErrorMessage } from "./browser.mjs";

const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

function sleepAbortable(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error("任务已取消");
      err.code = "CANCELLED";
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error("任务已取消");
      err.code = "CANCELLED";
      reject(err);
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export class FlowJobRunner {
  constructor({ store, browserMgr, executor = executeFlowGeneration, enforceCooldown } = {}) {
    if (!store) {
      throw new Error("FlowJobRunner requires store");
    }
    this.store = store;
    this.browserMgr = browserMgr;
    this.executor = executor;
    this.enforceCooldown =
      typeof enforceCooldown === "boolean"
        ? enforceCooldown
        : executor === executeFlowGeneration;
    this.queue = [];
    this.activeJobId = null;
    this.abortControllers = new Map();
    this.waiters = new Map();
    this._processing = false;
    this._shuttingDown = false;
    this._lastGenerationFinishedAt = 0;
  }

  hasActive(jobId) {
    return this.activeJobId === jobId || this.queue.includes(jobId);
  }

  enqueue(jobId) {
    if (this._shuttingDown) {
      return { enqueued: false, reason: "shutting_down" };
    }
    const job = this.store.getJob(jobId);
    if (!job) {
      throw new FlowStoreError("NOT_FOUND", `Job not found: ${jobId}`);
    }
    if (TERMINAL_STATUSES.has(job.status)) {
      return { enqueued: false, reason: "already_terminal", job };
    }
    if (this.hasActive(jobId)) {
      return { enqueued: true, alreadyQueued: true, job };
    }
    this.queue.push(jobId);
    queueMicrotask(() => {
      this._drain().catch(() => {});
    });
    return { enqueued: true, alreadyQueued: false, job };
  }

  cancel(jobId, reason = "任务已取消") {
    const idx = this.queue.indexOf(jobId);
    if (idx !== -1) {
      this.queue.splice(idx, 1);
    }

    const controller = this.abortControllers.get(jobId);
    if (controller && !controller.signal.aborted) {
      controller.abort();
    }

    let result = { cancelled: false, alreadyTerminal: false, job: null, state: this.store.getState() };
    if (this.store.getJob(jobId)) {
      result = this.store.cancelJob(jobId, reason);
    }
    this._notifyWaiters(jobId);
    return result;
  }

  notifyJobChanged(jobId) {
    this._notifyWaiters(jobId);
  }

  _notifyWaiters(jobId) {
    const set = this.waiters.get(jobId);
    if (!set || set.size === 0) return;
    for (const cb of [...set]) {
      try {
        cb();
      } catch {
        // ignore listener failure
      }
    }
  }

  async waitForJob(jobId, timeoutMs = 50000) {
    const initialJob = this.store.getJob(jobId);
    if (!initialJob) {
      throw new FlowStoreError("NOT_FOUND", `Job not found: ${jobId}`);
    }
    if (TERMINAL_STATUSES.has(initialJob.status)) {
      return {
        job: initialJob,
        timedOutWhileWaiting: false,
        state: this.store.getState(),
      };
    }

    const ms = Number.isFinite(Number(timeoutMs)) ? Math.max(0, Number(timeoutMs)) : 50000;
    if (ms === 0) {
      return {
        job: initialJob,
        timedOutWhileWaiting: true,
        state: this.store.getState(),
      };
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (timedOut) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const set = this.waiters.get(jobId);
        if (set) {
          set.delete(onNotify);
          if (set.size === 0) this.waiters.delete(jobId);
        }
        const latest = this.store.getJob(jobId);
        resolve({
          job: latest,
          deleted: !latest,
          timedOutWhileWaiting: timedOut,
          state: this.store.getState(),
        });
      };

      const onNotify = () => {
        const latest = this.store.getJob(jobId);
        if (!latest || TERMINAL_STATUSES.has(latest.status)) {
          finish(false);
        }
      };

      const timer = setTimeout(() => {
        const latest = this.store.getJob(jobId);
        const done = !latest || TERMINAL_STATUSES.has(latest.status);
        finish(!done);
      }, ms);
      if (typeof timer.unref === "function") {
        timer.unref();
      }

      if (!this.waiters.has(jobId)) {
        this.waiters.set(jobId, new Set());
      }
      this.waiters.get(jobId).add(onNotify);

      // Re-check immediately in case it transitioned between check and listener registration
      onNotify();
    });
  }

  async _drain() {
    if (this._processing || this._shuttingDown) {
      return;
    }
    this._processing = true;
    try {
      while (!this._shuttingDown && this.queue.length > 0) {
        const jobId = this.queue.shift();
        const currentJob = this.store.getJob(jobId);
        if (!currentJob || TERMINAL_STATUSES.has(currentJob.status)) {
          this._notifyWaiters(jobId);
          continue;
        }

        const controller = new AbortController();
        this.activeJobId = jobId;
        this.abortControllers.set(jobId, controller);

        let lastErrorCode = null;
        try {
          if (this.enforceCooldown && this._lastGenerationFinishedAt > 0) {
            const rawCooldown = Number(this.store.getState().settings?.jobCooldownSec ?? 10);
            const cooldownMs = Number.isFinite(rawCooldown)
              ? Math.max(0, Math.min(60, rawCooldown)) * 1000
              : 10000;
            const elapsed = Date.now() - this._lastGenerationFinishedAt;
            const remainingMs = cooldownMs - elapsed;
            if (remainingMs > 200) {
              const waitSec = Math.ceil(remainingMs / 1000);
              if (this.store.getJob(jobId)) {
                this.store.updateJob({
                  jobId,
                  status: "running",
                  progress: {
                    stage: "cooldown",
                    percent: 2,
                    message: `风控冷却等待 ${waitSec}s 后开始生成…`,
                  },
                });
              }
              await sleepAbortable(remainingMs, controller.signal);
            }
          }

          if (this.store.getJob(jobId)) {
            this.store.updateJob({
              jobId,
              status: "running",
              progress: { stage: "preparing", percent: 5, message: "正在准备任务…" },
            });
          }

          const result = await this.executor({
            browserMgr: this.browserMgr,
            store: this.store,
            job: this.store.getJob(jobId) || currentJob,
            signal: controller.signal,
          });

          const stillExists = this.store.getJob(jobId);
          if (stillExists && stillExists.status !== "cancelled" && !controller.signal.aborted) {
            this.store.updateJob({
              jobId,
              status: "completed",
              outputPaths: Array.isArray(result?.outputPaths) ? result.outputPaths : [],
              mediaIds: Array.isArray(result?.mediaIds) ? result.mediaIds : [],
              creditsCost: result?.creditsCost ?? stillExists.creditsCost ?? 0,
              projectId: result?.projectId ?? stillExists.projectId ?? "",
              error: "",
            });
          }
        } catch (err) {
          lastErrorCode = err?.code || null;
          const stillExists = this.store.getJob(jobId);
          if (stillExists && stillExists.status !== "cancelled") {
            if (controller.signal.aborted || err?.code === "CANCELLED") {
              this.store.cancelJob(jobId, sanitizeErrorMessage(err?.message || "任务已取消"));
            } else {
              const cleanErr = sanitizeErrorMessage(err?.message || "执行失败");
              const msg = err?.code ? `[${err.code}] ${cleanErr}` : cleanErr;
              this.store.updateJob({
                jobId,
                status: "failed",
                error: msg,
              });
            }
          }
        } finally {
          this._lastGenerationFinishedAt = Date.now();
          this.abortControllers.delete(jobId);
          if (this.activeJobId === jobId) {
            this.activeJobId = null;
          }
          this._notifyWaiters(jobId);

          // Refresh live credits if browser session is warm and not auth/challenge-blocked
          if (
            !this._shuttingDown &&
            this.browserMgr &&
            typeof this.browserMgr.refreshCreditsIfWarm === "function" &&
            lastErrorCode !== "AUTH_REQUIRED" &&
            lastErrorCode !== "NEEDS_ATTENTION" &&
            lastErrorCode !== "CAPTCHA_OR_CHALLENGE"
          ) {
            await this.browserMgr.refreshCreditsIfWarm().catch(() => {});
          }
        }
      }
    } finally {
      this._processing = false;
      if (!this._shuttingDown && this.queue.length > 0) {
        queueMicrotask(() => {
          this._drain().catch(() => {});
        });
      }
    }
  }

  async shutdown() {
    this._shuttingDown = true;
    const queued = [...this.queue];
    this.queue.length = 0;

    for (const [jobId, controller] of this.abortControllers.entries()) {
      if (!controller.signal.aborted) {
        controller.abort();
      }
      if (this.store.getJob(jobId)) {
        this.store.cancelJob(jobId, "服务关闭，任务已取消");
      }
      this._notifyWaiters(jobId);
    }

    for (const jobId of queued) {
      if (this.store.getJob(jobId)) {
        this.store.cancelJob(jobId, "服务关闭，任务已取消");
      }
      this._notifyWaiters(jobId);
    }
  }
}
