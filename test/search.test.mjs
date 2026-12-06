import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HistoryDatabase } from "../backend/history-database.mjs";

test("HistoryDatabase supports search across all 4 sources with both-side excerpts", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "chs-db-"));
  const database = new HistoryDatabase(path.join(directory, "history.sqlite"));
  try {
    database.replaceAll([
      {
        id: "codex:t1",
        source: "codex",
        nativeId: "t1",
        title: "核对交易视图",
        cwd: "D:\\work",
        updatedAt: 1000,
        sourcePath: "t1.jsonl",
        hostThreadId: "t1",
        deepLink: "codex://threads/t1",
        messages: [
          { role: "user", content: `${"前文".repeat(180)}VC_TRADE_EN 出现重复`, createdAt: 100 },
          { role: "assistant", content: `${"分析".repeat(180)}请检查 VC_TRADE_EN 的关联条件`, createdAt: 200 },
        ],
      },
      {
        id: "claude-code:cc1",
        source: "claude-code",
        nativeId: "cc1",
        title: "Claude Code 部署排查",
        cwd: "D:\\work",
        updatedAt: 2000,
        sourcePath: "cc1.jsonl",
        hostThreadId: "host-cc1",
        deepLink: "codex://threads/host-cc1",
        messages: [
          { role: "user", content: "检查 Docker 健康探针", createdAt: 2000 },
        ],
      },
    ]);

    const [codexHit] = database.search("VC_TRADE_EN", "codex");
    assert.deepEqual(codexHit.matches.map((m) => m.role).sort(), ["assistant", "user"]);
    assert.equal(database.search("健康探针", "claude-code")[0].hostThreadId, "host-cc1");
    assert.equal(database.search("健康探针", "antigravity").length, 0);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("HistoryDatabase syncSessions incrementally adds, updates, deletes, and skips unchanged sessions", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "chs-sync-"));
  const database = new HistoryDatabase(path.join(directory, "history.sqlite"));
  try {
    const a = {
      id: "antigravity:a1",
      source: "antigravity",
      nativeId: "a1",
      title: "会话 A",
      cwd: "D:\\work",
      updatedAt: 1000,
      sourcePath: "a1.jsonl",
      hostThreadId: "host-a1",
      deepLink: "codex://threads/host-a1",
      messages: [{ role: "user", content: "初始关键词 alpha", createdAt: 1000 }],
    };
    const b = {
      id: "codebuddy:b1",
      source: "codebuddy",
      nativeId: "b1",
      title: "会话 B",
      cwd: "D:\\work",
      updatedAt: 2000,
      sourcePath: "b1.jsonl",
      hostThreadId: "",
      deepLink: "",
      messages: [{ role: "user", content: "第二关键词 beta", createdAt: 2000 }],
    };

    assert.deepEqual(database.syncSessions([a, b]), { added: 2, updated: 0, removed: 0, unchanged: 0 });
    assert.deepEqual(database.syncSessions([a, b]), { added: 0, updated: 0, removed: 0, unchanged: 2 });

    const updatedA = {
      ...a,
      updatedAt: 3000,
      messages: [...a.messages, { role: "assistant", content: "新增回复 gamma", createdAt: 3000 }],
    };
    assert.deepEqual(database.syncSessions([updatedA]), { added: 0, updated: 1, removed: 1, unchanged: 0 });
    assert.equal(database.search("gamma", "antigravity").length, 1);
    assert.equal(database.search("beta", "all").length, 0);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});
