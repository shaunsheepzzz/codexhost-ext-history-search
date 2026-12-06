import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseMappingRecord } from "../backend/codexhost-mappings.mjs";
import { mergeDuplicateSessions } from "../backend/indexer.mjs";
import { extractStepContent, parseAntigravityLines } from "../backend/sources/antigravity.mjs";
import { parseClaudeCodeRecords } from "../backend/sources/claude-code.mjs";
import { parseCodebuddyRecords } from "../backend/sources/codebuddy.mjs";
import { parseCodexRecords, scanCodex } from "../backend/sources/codex.mjs";
import { parseCodexHostAntigravityHistory } from "../backend/sources/codexhost-antigravity.mjs";

test("Codex parser indexes visible messages and strips injected blocks", () => {
  const session = parseCodexRecords([
    { type: "session_meta", timestamp: "2026-12-01T10:00:00Z", payload: { id: "c-1", cwd: "D:\\work" } },
    { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "hidden" }] } },
    {
      type: "response_item",
      timestamp: "2026-12-01T10:00:01Z",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "<environment_context>ctx</environment_context>\n如何修复余额重复？" }],
      },
    },
    {
      type: "response_item",
      timestamp: "2026-12-01T10:00:02Z",
      payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "检查 SQL 关联条件。" }] },
    },
  ]);
  assert.equal(session.nativeId, "c-1");
  assert.equal(session.cwd, "D:\\work");
  assert.equal(session.messages.length, 2);
  assert.equal(session.title, "如何修复余额重复？");
});

test("Codex scan includes SQLite history threads and native titles", async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "chs-codex-db-"));
  const root = path.join(temporary, "sessions");
  await mkdir(root);
  const state = new DatabaseSync(path.join(temporary, "state_5.sqlite"));
  const history = new DatabaseSync(path.join(temporary, "thread_history_1.sqlite"));
  try {
    state.exec("CREATE TABLE threads (id TEXT, title TEXT, cwd TEXT, updated_at_ms INTEGER, updated_at INTEGER, rollout_path TEXT)");
    history.exec("CREATE TABLE thread_items (thread_id TEXT, item_type TEXT, item_json TEXT, created_at_ms INTEGER, rollout_ordinal INTEGER)");
    state.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)").run("db-1", "数据库标题", "D:\\work", 2000, 0, "rollout.jsonl");
    const insert = history.prepare("INSERT INTO thread_items VALUES (?, ?, ?, ?, ?)");
    insert.run("db-1", "userMessage", JSON.stringify({ content: [{ type: "text", text: "查询订单视图" }] }), 1000, 1);
    insert.run("db-1", "reasoning", JSON.stringify({ text: "internal" }), 1500, 2);
    insert.run("db-1", "agentMessage", JSON.stringify({ text: "核对主键即可" }), 2000, 3);
    const [session] = await scanCodex([root]);
    assert.equal(session.title, "数据库标题");
    assert.equal(session.messages.length, 2);
  } finally {
    state.close();
    history.close();
    await rm(temporary, { recursive: true, force: true });
  }
});

function encodeVarint(value) {
  const bytes = [];
  let remaining = BigInt(value);
  do {
    let byte = Number(remaining & 0x7fn);
    remaining >>= 7n;
    if (remaining) byte |= 0x80;
    bytes.push(byte);
  } while (remaining);
  return Buffer.from(bytes);
}

function protobufField(field, value) {
  const body = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return Buffer.concat([encodeVarint(field * 8 + 2), encodeVarint(body.length), body]);
}

test("Antigravity parser strips USER_REQUEST, metadata, and settings tags", () => {
  const wrapped = [
    "<USER_REQUEST>",
    "排查增量索引耗时",
    "</USER_REQUEST>",
    "<ADDITIONAL_METADATA>",
    "The current local time is: 2026-12-06T13:18:18+08:00.",
    "</ADDITIONAL_METADATA>",
    "<USER_SETTINGS_CHANGE>",
    "Model changed.",
    "</USER_SETTINGS_CHANGE>",
  ].join("\n");
  const session = parseAntigravityLines([
    JSON.stringify({ type: "SYSTEM_MESSAGE", source: "SYSTEM", content: "hidden" }),
    JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", content: wrapped, created_at: "2026-12-06T05:18:18Z" }),
    JSON.stringify({ type: "PLANNER_RESPONSE", source: "MODEL", content: "已定位原因。", created_at: "2026-12-06T05:18:20Z" }),
  ], { nativeId: "agy-1" });
  assert.equal(session.title, "排查增量索引耗时");
  assert.equal(session.messages[0].content, "排查增量索引耗时");
  assert.equal(session.messages[1].role, "assistant");

  const payload = protobufField(19, protobufField(3, protobufField(1, wrapped)));
  assert.equal(extractStepContent(14, payload), "排查增量索引耗时");
});

test("CodeBuddy parser prefers AI title and hides reasoning/tool records", () => {
  const session = parseCodebuddyRecords([
    { type: "session-meta", sessionId: "cb-1", cwd: "D:\\work", timestamp: 1790130540000 },
    { type: "reasoning", sessionId: "cb-1", timestamp: 1790130541000, text: "hidden" },
    { type: "message", sessionId: "cb-1", role: "user", timestamp: 1790130542000, content: [{ type: "input_text", text: "如何排查日志？" }] },
    { type: "message", sessionId: "cb-1", role: "assistant", timestamp: 1790130544000, content: [{ type: "output_text", text: "看 host-runtime 日志。" }] },
    { type: "ai-title", sessionId: "cb-1", timestamp: 1790130545000, aiTitle: "日志排查指南" },
  ], { nativeId: "cb-file", updatedAt: 1 });
  assert.equal(session.title, "日志排查指南");
  assert.equal(session.messages.length, 2);
});

test("Claude Code parser extracts visible user/assistant text and ignores meta/sidechain/tools", () => {
  const session = parseClaudeCodeRecords([
    { type: "user", sessionId: "cc-1", cwd: "D:\\repo", isMeta: true, timestamp: "2026-12-01T00:00:00Z", message: { role: "user", content: "<local-command-caveat>hidden</local-command-caveat>" } },
    { type: "user", sessionId: "cc-1", cwd: "D:\\repo", isSidechain: true, timestamp: "2026-12-01T00:00:01Z", message: { role: "user", content: "subagent prompt" } },
    { type: "user", sessionId: "cc-1", cwd: "D:\\repo", timestamp: "2026-12-01T00:00:02Z", message: { role: "user", content: "帮我检查部署脚本" } },
    {
      type: "assistant",
      sessionId: "cc-1",
      timestamp: "2026-12-01T00:00:03Z",
      message: {
        id: "msg-1",
        role: "assistant",
        content: [
          { type: "thinking", thinking: "secret" },
          { type: "tool_use", name: "Read", input: {} },
          { type: "text", text: "部署脚本缺少健康检查。" },
        ],
      },
    },
  ]);
  assert.equal(session.id, "claude-code:cc-1");
  assert.equal(session.title, "帮我检查部署脚本");
  assert.equal(session.cwd, "D:\\repo");
  assert.deepEqual(session.messages.map((m) => [m.role, m.content]), [
    ["user", "帮我检查部署脚本"],
    ["assistant", "部署脚本缺少健康检查。"],
  ]);
});

test("duplicate session merge keeps fresher content while preserving mapping metadata", () => {
  const nativeFresh = {
    id: "antigravity:s1",
    source: "antigravity",
    nativeId: "s1",
    title: "新提问",
    cwd: "",
    updatedAt: 2000,
    sourcePath: "cli.jsonl",
    messages: [{ role: "user", content: "第一轮" }, { role: "user", content: "第二轮" }],
  };
  const oldSidecar = parseCodexHostAntigravityHistory(
    {
      nativeSessionId: "s1",
      turns: [{ input: [{ type: "text", text: "第一轮" }], items: [{ item: { type: "agentMessage", text: "旧回答" } }] }],
    },
    { hostThreadId: "host-1", updatedAt: 1000, sourcePath: "sidecar.json" },
  );
  oldSidecar.cwd = "D:\\work";
  const merged = mergeDuplicateSessions(nativeFresh, oldSidecar);
  assert.equal(merged.updatedAt, 2000);
  assert.equal(merged.messages.length, 2);
  assert.equal(merged.hostThreadId, "host-1");
  assert.equal(merged.cwd, "D:\\work");

  const mapping = parseMappingRecord({
    state: "ready",
    hostThreadId: "host-cc-1",
    harnessId: "claude-code",
    nativeSessionRef: { nativeSessionId: "cc-1" },
    title: "映射标题",
    cwd: "D:\\repo",
    updatedAt: "2026-12-01T00:00:05Z",
  });
  assert.equal(mapping.key, "claude-code:cc-1");
  assert.equal(mapping.deepLink, "codex://threads/host-cc-1");
});
