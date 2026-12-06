import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { walkFiles } from "../files.mjs";
import { cleanText, flattenText, stripCodexBoilerplate, titleFrom, toTimestamp } from "../text.mjs";
import { scanCodexHistoryDatabase } from "./codex-history-db.mjs";

function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

export function parseCodexRecords(records, fallback = {}) {
  let nativeId = fallback.nativeId || "";
  let cwd = "";
  let updatedAt = fallback.updatedAt || Date.now();
  const messages = [];

  for (const record of records) {
    if (!record || typeof record !== "object") continue;
    updatedAt = Math.max(updatedAt, toTimestamp(record.timestamp, updatedAt));
    const payload = record.payload;
    if (record.type === "session_meta" && payload && typeof payload === "object") {
      nativeId = String(payload.id || payload.session_id || nativeId);
      cwd = typeof payload.cwd === "string" ? payload.cwd : cwd;
      updatedAt = Math.max(updatedAt, toTimestamp(payload.timestamp, updatedAt));
      continue;
    }
    if (record.type !== "response_item" || payload?.type !== "message") continue;
    const role = payload.role;
    if (role !== "user" && role !== "assistant") continue;
    let content = cleanText(flattenText(payload.content));
    if (role === "user") content = stripCodexBoilerplate(content);
    if (!content) continue;
    messages.push({ role, content, createdAt: toTimestamp(record.timestamp, updatedAt) });
  }

  const firstUser = messages.find((message) => message.role === "user")?.content;
  return {
    id: `codex:${nativeId}`,
    source: "codex",
    nativeId,
    title: titleFrom(firstUser, `Codex ${nativeId.slice(0, 8)}`),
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
  const fallbackId = path.basename(filePath, ".jsonl").replace(/^rollout-[^-]+-[^-]+-[^-]+-/, "");
  return parseCodexRecords(records, {
    nativeId: fallbackId,
    updatedAt: fileStat.mtimeMs,
    sourcePath: filePath,
  });
}

export function parseCodexSessionIndex(lines) {
  const titles = new Map();
  for (const line of lines) {
    const record = parseLine(line);
    if (
      typeof record?.id === "string" &&
      typeof record.thread_name === "string" &&
      record.thread_name.trim()
    ) {
      titles.set(record.id, record.thread_name.trim());
    }
  }
  return titles;
}

export async function scanCodex(roots) {
  if (!Array.isArray(roots) || roots.length === 0) return [];
  const sessions = new Map();
  let titles = new Map();
  if (roots[0]) {
    try {
      const indexPath = path.join(path.dirname(roots[0]), "session_index.jsonl");
      titles = parseCodexSessionIndex((await readFile(indexPath, "utf8")).split(/\r?\n/u));
    } catch {
      // Older Codex installations may not have a session title index.
    }
  }
  for (const root of roots) {
    for await (const filePath of walkFiles(root, (file) => file.endsWith(".jsonl"))) {
      try {
        const session = await parseFile(filePath);
        session.title = titles.get(session.nativeId) || session.title;
        if (session.nativeId && session.messages.length > 0) sessions.set(session.nativeId, session);
      } catch {
        // Skip changing or malformed files until next refresh.
      }
    }
  }
  if (roots[0]) {
    for (const session of scanCodexHistoryDatabase(path.dirname(roots[0]), titles)) {
      sessions.set(session.nativeId, session);
    }
  }
  return [...sessions.values()];
}
