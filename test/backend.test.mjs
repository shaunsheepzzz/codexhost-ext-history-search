import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { activate } from "../backend/index.mjs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("manifest.json conforms to CodexHost manifestVersion 2 contract", async () => {
  const manifest = JSON.parse(await readFile(path.join(rootDir, "manifest.json"), "utf8"));
  assert.equal(manifest.manifestVersion, 2);
  assert.match(manifest.id, /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u);
  assert.ok(manifest.name.en && manifest.name["zh-CN"]);
  assert.ok(manifest.description.en && manifest.description["zh-CN"]);
  assert.ok(manifest.details.en && manifest.details["zh-CN"]);
  assert.ok(Array.isArray(manifest.categories) && manifest.categories.length > 0);
  assert.equal(manifest.page.apiVersion, 1);
  assert.equal(manifest.widget.apiVersion, 1);
  assert.equal(manifest.web.apiVersion, 1);
  assert.equal(manifest.desktop.apiVersion, 1);
  assert.equal(manifest.backend.apiVersion, 1);
  assert.notEqual(manifest.backend.entry, manifest.page.entry);
  assert.notEqual(manifest.backend.entry, manifest.widget.entry);
  assert.notEqual(manifest.backend.entry, manifest.web.entry);
  assert.equal(manifest.slots, undefined);

  for (const rel of [
    manifest.icon,
    ...manifest.screenshots,
    manifest.page.entry,
    manifest.page.style,
    manifest.widget.entry,
    manifest.widget.style,
    manifest.web.entry,
    manifest.web.style,
    manifest.desktop.script,
    manifest.backend.entry,
  ]) {
    const s = await stat(path.join(rootDir, rel));
    assert.ok(s.isFile() && s.size > 0, `Expected non-empty asset ${rel}`);
  }
});

test("backend activate registers status/search/getSession/reindex handlers and disposes cleanly", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "chs-backend-"));
  const handlers = new Map();
  let dispose;
  try {
    dispose = await activate({
      extensionId: "history-search",
      extensionDir: rootDir,
      dataDir,
      readSettings: async () => ({
        enableCodex: false,
        enableAntigravity: false,
        enableCodebuddy: false,
        enableClaudeCode: false,
        autoRefreshMinutes: 0,
      }),
      writeSettings: async () => {},
      handle(method, handler) {
        handlers.set(method, handler);
      },
    });

    assert.deepEqual([...handlers.keys()].sort(), ["getSession", "reindex", "search", "status"]);
    const reindexed = await handlers.get("reindex")();
    assert.equal(reindexed.indexing, false);
    assert.equal(reindexed.stats.sessions, 0);

    const searchResult = await handlers.get("search")({ query: "test", source: "all" });
    assert.deepEqual(searchResult, { results: [], hasMore: false });

    const missing = await handlers.get("getSession")({ id: "missing" });
    assert.equal(missing, null);
  } finally {
    dispose?.();
    await rm(dataDir, { recursive: true, force: true });
  }
});
