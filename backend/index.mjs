import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { normalizeSettings, resolveBackendConfig } from "./config.mjs";
import { HistoryDatabase } from "./history-database.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const workerPath = path.join(here, "reindex-worker.mjs");

function settingsSignature(settings) {
  return JSON.stringify([
    settings.enableCodex,
    settings.enableAntigravity,
    settings.enableCodebuddy,
    settings.enableClaudeCode,
  ]);
}

export async function activate(ctx) {
  const initialRawSettings = await ctx.readSettings().catch(() => ({}));
  let currentSettings = normalizeSettings(initialRawSettings);
  let lastIndexedSettingsSig = "";
  const databasePath = path.join(ctx.dataDir, "history.sqlite");
  const database = new HistoryDatabase(databasePath);

  let disposed = false;
  let indexing = false;
  let lastIndex = null;
  let lastError = null;
  let indexPromise = null;
  let activeWorker = null;
  let lastIndexAttemptAt = 0;

  async function refreshSettings() {
    try {
      const raw = await ctx.readSettings();
      currentSettings = normalizeSettings(raw);
    } catch {
      // Keep last known settings if Host settings read momentarily fails.
    }
    return currentSettings;
  }

  function runReindex() {
    if (disposed) return Promise.resolve(lastIndex);
    if (indexPromise) return indexPromise;
    indexing = true;
    lastIndexAttemptAt = Date.now();
    lastError = null;

    indexPromise = (async () => {
      try {
        const settings = await refreshSettings();
        const config = resolveBackendConfig({ dataDir: ctx.dataDir, settings });
        const appliedSig = settingsSignature(settings);
        const result = await new Promise((resolve, reject) => {
          const worker = new Worker(workerPath, { workerData: config });
          activeWorker = worker;
          let settled = false;

          const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            if (activeWorker === worker) activeWorker = null;
            fn(value);
          };

          worker.once("message", (payload) => {
            if (disposed) {
              finish(resolve, lastIndex);
              return;
            }
            if (payload?.ok) {
              finish(resolve, payload.result);
            } else {
              finish(reject, new Error(payload?.error || "Index worker failed"));
            }
          });

          worker.once("error", (err) => {
            if (disposed) finish(resolve, lastIndex);
            else finish(reject, err);
          });

          worker.once("exit", (code) => {
            if (disposed) {
              finish(resolve, lastIndex);
            } else if (code !== 0) {
              finish(reject, new Error(`Index worker exited with code ${code}`));
            } else {
              finish(reject, new Error("Index worker exited without returning results"));
            }
          });
        });

        if (result) {
          lastIndex = { ...result, completedAt: Date.now() };
          lastIndexedSettingsSig = appliedSig;
        }
        return lastIndex;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        throw error;
      } finally {
        indexing = false;
        indexPromise = null;
      }
    })();

    return indexPromise;
  }

  async function maybeScheduleAutoReindex() {
    if (disposed || indexing) return;
    const settings = await refreshSettings();
    const sigChanged = lastIndexedSettingsSig && settingsSignature(settings) !== lastIndexedSettingsSig;
    if (sigChanged) {
      void runReindex().catch(() => {});
      return;
    }
    if (settings.autoRefreshMinutes <= 0) return;
    const maxAgeMs = settings.autoRefreshMinutes * 60 * 1000;
    const now = Date.now();
    const stale = !lastIndex || now - lastIndex.completedAt >= maxAgeMs;
    const cooledDown = now - lastIndexAttemptAt >= Math.min(maxAgeMs, 60_000);
    if (stale && cooledDown) {
      void runReindex().catch(() => {});
    }
  }

  function buildStatus() {
    return {
      pid: process.pid,
      indexing,
      lastIndex,
      lastError,
      settings: currentSettings,
      stats: database.stats(),
    };
  }

  ctx.handle("status", async () => {
    await refreshSettings();
    return buildStatus();
  });

  ctx.handle("reindex", async () => {
    const result = await runReindex();
    return { ...buildStatus(), result };
  });

  ctx.handle("search", async (params = {}) => {
    await maybeScheduleAutoReindex();
    const query = typeof params?.query === "string" ? params.query : "";
    const source = typeof params?.source === "string" ? params.source : "all";
    const limit = Math.max(1, Math.min(Number(params?.limit) || 60, 100));
    const offset = Math.max(0, Math.floor(Number(params?.offset) || 0));
    const matches = database.search(query, source, limit + 1, offset);
    return {
      results: matches.slice(0, limit),
      hasMore: matches.length > limit,
    };
  });

  ctx.handle("getSession", async (params = {}) => {
    const id = typeof params?.id === "string" ? params.id : "";
    if (!id) return null;
    return database.getSession(id);
  });

  // Warm the index asynchronously on activation so first search is fast without delaying activation.
  void runReindex().catch(() => {});

  return async () => {
    disposed = true;
    const worker = activeWorker;
    activeWorker = null;
    if (worker) {
      await worker.terminate().catch(() => {});
    }
    try {
      database.close();
    } catch {
      // Ignore already closed DB.
    }
  };
}

export default { activate };
