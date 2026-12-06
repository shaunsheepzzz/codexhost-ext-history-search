import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { walkFiles } from "../files.mjs";
import { cleanText, flattenText, titleFrom, toTimestamp } from "../text.mjs";

function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

export function parseCodebuddyRecords(records, fallback = {}) {
  let nativeId = fallback.nativeId || "";
  let cwd = fallback.cwd || "";
  let aiTitle = "";
  let updatedAt = fallback.updatedAt || Date.now();
  const messages = [];

  for (const record of records) {
    if (!record || typeof record !== "object") continue;
    updatedAt = Math.max(updatedAt, toTimestamp(record.timestamp, updatedAt));
    if (typeof record.sessionId === "string" && record.sessionId) nativeId = record.sessionId;
    if (typeof record.cwd === "string" && record.cwd) cwd = record.cwd;
    if (record.type === "ai-title" && typeof record.aiTitle === "string") {
      aiTitle = record.aiTitle.trim() || aiTitle;
      continue;
    }
    if (record.type !== "message") continue;
    const role = record.role;
    if (role !== "user" && role !== "assistant") continue;
    const content = cleanText(flattenText(record.content));
    if (!content) continue;
    messages.push({ role, content, createdAt: toTimestamp(record.timestamp, updatedAt) });
  }

  const firstUser = messages.find((message) => message.role === "user")?.content;
  return {
    id: `codebuddy:${nativeId}`,
    source: "codebuddy",
    nativeId,
    title: aiTitle || titleFrom(firstUser, `CodeBuddy ${nativeId.slice(0, 8)}`),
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
  return parseCodebuddyRecords(records, {
    nativeId: path.basename(filePath, ".jsonl"),
    updatedAt: fileStat.mtimeMs,
    sourcePath: filePath,
  });
}

export async function scanCodebuddy(root) {
  if (!root) return [];
  const sessions = [];
  for await (const filePath of walkFiles(root, (file) => file.endsWith(".jsonl"))) {
    try {
      const session = await parseFile(filePath);
      if (session.nativeId && session.messages.length > 0) sessions.push(session);
    } catch {
      // Skip changing or malformed files until next refresh.
    }
  }
  return sessions;
}
