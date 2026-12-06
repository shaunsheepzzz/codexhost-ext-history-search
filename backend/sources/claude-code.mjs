import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { walkFiles } from "../files.mjs";
import { cleanText, stripClaudeBoilerplate, titleFrom, toTimestamp } from "../text.mjs";

function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function extractVisibleClaudeContent(content, role) {
  if (typeof content === "string") {
    return role === "user" ? stripClaudeBoilerplate(content) : cleanText(content);
  }
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      const text = role === "user" ? stripClaudeBoilerplate(block.text) : cleanText(block.text);
      if (text) parts.push(text);
    }
  }
  return cleanText(parts.join("\n\n"));
}

export function parseClaudeCodeRecords(records, fallback = {}) {
  let nativeId = fallback.nativeId || "";
  let cwd = fallback.cwd || "";
  let updatedAt = fallback.updatedAt || Date.now();
  const messages = [];
  const byMessageId = new Map();
  const seen = new Set();

  for (const record of records) {
    if (!record || typeof record !== "object") continue;
    if (record.isSidechain === true) continue;
    updatedAt = Math.max(updatedAt, toTimestamp(record.timestamp, updatedAt));
    if (typeof record.sessionId === "string" && record.sessionId) nativeId = record.sessionId;
    if (typeof record.cwd === "string" && record.cwd) cwd = record.cwd;

    if (record.type !== "user" && record.type !== "assistant") continue;
    if (record.isMeta === true) continue;
    const role = record.message?.role === "assistant" || record.type === "assistant" ? "assistant" : "user";
    const content = extractVisibleClaudeContent(record.message?.content, role);
    if (!content) continue;
    const createdAt = toTimestamp(record.timestamp, updatedAt);
    updatedAt = Math.max(updatedAt, createdAt);

    const messageId = typeof record.message?.id === "string" ? record.message.id : "";
    if (messageId && byMessageId.has(messageId)) {
      const index = byMessageId.get(messageId);
      if (content.length >= messages[index].content.length) {
        messages[index] = { role, content, createdAt };
      }
      continue;
    }

    const dedupKey = `${role}\u0000${content}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    if (messageId) byMessageId.set(messageId, messages.length);
    messages.push({ role, content, createdAt });
  }

  const firstUser = messages.find((message) => message.role === "user")?.content;
  return {
    id: `claude-code:${nativeId}`,
    source: "claude-code",
    nativeId,
    title: titleFrom(firstUser, `Claude Code ${nativeId.slice(0, 8)}`),
    cwd,
    updatedAt,
    sourcePath: fallback.sourcePath || "",
    messages,
  };
}

async function parseFile(filePath) {
  const fileStat = await stat(filePath);
  const records = [];
  const input = createReadStream(filePath, { encoding: "utf8" });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    const record = parseLine(line);
    if (record) records.push(record);
  }
  return parseClaudeCodeRecords(records, {
    nativeId: path.basename(filePath, ".jsonl"),
    updatedAt: fileStat.mtimeMs,
    sourcePath: filePath,
  });
}

export async function scanClaudeCode(root) {
  if (!root) return [];
  const sessions = new Map();
  for await (const filePath of walkFiles(root, (fullPath, name) => {
    if (!name.endsWith(".jsonl")) return false;
    const normalized = fullPath.replaceAll("\\", "/");
    return !normalized.includes("/subagents/");
  })) {
    try {
      const session = await parseFile(filePath);
      if (session.nativeId && session.messages.length > 0) {
        const existing = sessions.get(session.nativeId);
        if (!existing || session.updatedAt >= existing.updatedAt) {
          sessions.set(session.nativeId, session);
        }
      }
    } catch {
      // Skip changing or malformed files until next refresh.
    }
  }
  return [...sessions.values()];
}
