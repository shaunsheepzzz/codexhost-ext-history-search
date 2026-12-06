import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { cleanText, flattenText, titleFrom } from "../text.mjs";

export function parseCodexHostAntigravityHistory(value, fallback = {}) {
  if (!value || typeof value !== "object" || !Array.isArray(value.turns)) return null;
  const nativeId = typeof value.nativeSessionId === "string" ? value.nativeSessionId : "";
  if (!nativeId) return null;
  const messages = [];
  let ordinal = 0;
  for (const turn of value.turns) {
    if (!turn || typeof turn !== "object") continue;
    const input = cleanText(flattenText(turn.input));
    if (input) {
      messages.push({ role: "user", content: input, createdAt: (fallback.updatedAt || 0) + ordinal });
      ordinal += 1;
    }
    if (!Array.isArray(turn.items)) continue;
    for (const snapshot of turn.items) {
      const item = snapshot?.item;
      if (item?.type !== "agentMessage") continue;
      const content = cleanText(item.text);
      if (!content) continue;
      messages.push({ role: "assistant", content, createdAt: (fallback.updatedAt || 0) + ordinal });
      ordinal += 1;
    }
  }
  if (messages.length === 0) return null;
  const firstUser = messages.find((message) => message.role === "user")?.content;
  return {
    id: `antigravity:${nativeId}`,
    source: "antigravity",
    nativeId,
    title: titleFrom(firstUser, `Antigravity ${nativeId.slice(0, 8)}`),
    cwd: "",
    updatedAt: fallback.updatedAt || Date.now(),
    sourcePath: fallback.sourcePath || "",
    hostThreadId: fallback.hostThreadId || "",
    deepLink: fallback.hostThreadId ? `codex://threads/${fallback.hostThreadId}` : "",
    messages,
  };
}

export async function scanCodexHostAntigravity(root, mappings) {
  if (!root) return [];
  const sessions = [];
  let entries = [];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return sessions;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const filePath = path.join(root, entry.name);
    const hostThreadId = entry.name.slice(0, -5);
    try {
      const [raw, fileStat] = await Promise.all([readFile(filePath, "utf8"), stat(filePath)]);
      const session = parseCodexHostAntigravityHistory(JSON.parse(raw), {
        hostThreadId,
        updatedAt: fileStat.mtimeMs,
        sourcePath: filePath,
      });
      if (!session) continue;
      const mapping = mappings.get(`antigravity:${session.nativeId}`);
      if (mapping) {
        session.hostThreadId = mapping.hostThreadId;
        session.deepLink = mapping.deepLink;
        session.title = mapping.title || session.title;
        session.cwd = mapping.cwd || session.cwd;
      }
      sessions.push(session);
    } catch {
      // Skip changing or malformed sidecars until next refresh.
    }
  }
  return sessions;
}
