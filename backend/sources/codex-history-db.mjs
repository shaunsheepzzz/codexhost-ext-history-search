import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { cleanText, flattenText, stripCodexBoilerplate, titleFrom } from "../text.mjs";

export function parseCodexHistoryItem(row) {
  let item;
  try {
    item = JSON.parse(row.item_json);
  } catch {
    return null;
  }
  const role = row.item_type === "userMessage" ? "user" : row.item_type === "agentMessage" ? "assistant" : null;
  if (!role) return null;
  let content = cleanText(role === "user" ? flattenText(item.content) : item.text);
  if (role === "user") content = stripCodexBoilerplate(content);
  if (!content) return null;
  return { role, content, createdAt: Number(row.created_at_ms) || 0 };
}

export function scanCodexHistoryDatabase(codexRoot, titles = new Map()) {
  const historyPath = path.join(codexRoot, "thread_history_1.sqlite");
  const statePath = path.join(codexRoot, "state_5.sqlite");
  let history;
  let state;
  try {
    history = new DatabaseSync(historyPath, { readOnly: true });
    state = new DatabaseSync(statePath, { readOnly: true });
    const metadata = new Map(
      state
        .prepare("SELECT id, title, cwd, updated_at_ms, updated_at, rollout_path FROM threads")
        .all()
        .map((row) => [row.id, row]),
    );
    const sessions = new Map();
    const items = history.prepare(`
      SELECT thread_id, item_type, item_json, created_at_ms
      FROM thread_items
      WHERE item_type IN ('userMessage', 'agentMessage')
      ORDER BY thread_id, rollout_ordinal, created_at_ms
    `);
    for (const row of items.iterate()) {
      const message = parseCodexHistoryItem(row);
      if (!message) continue;
      let session = sessions.get(row.thread_id);
      if (!session) {
        const meta = metadata.get(row.thread_id);
        session = {
          id: `codex:${row.thread_id}`,
          source: "codex",
          nativeId: row.thread_id,
          title: titles.get(row.thread_id) || meta?.title || "",
          cwd: meta?.cwd || "",
          updatedAt: Number(meta?.updated_at_ms) || Number(meta?.updated_at || 0) * 1000,
          sourcePath: meta?.rollout_path || historyPath,
          messages: [],
        };
        sessions.set(row.thread_id, session);
      }
      session.messages.push(message);
      session.updatedAt = Math.max(session.updatedAt, message.createdAt);
    }
    for (const session of sessions.values()) {
      if (!session.title) {
        const firstUser = session.messages.find((message) => message.role === "user")?.content;
        session.title = titleFrom(firstUser, `Codex ${session.nativeId.slice(0, 8)}`);
      }
    }
    return [...sessions.values()];
  } catch (error) {
    if (error?.code === "ERR_SQLITE_ERROR" && error?.message?.includes("unable to open database")) return [];
    if (error?.code === "ENOENT") return [];
    throw error;
  } finally {
    state?.close();
    history?.close();
  }
}
