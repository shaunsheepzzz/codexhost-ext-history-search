import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { extractProtobufStrings } from "../protobuf-text.mjs";
import { cleanText, flattenText, stripAntigravityBoilerplate, titleFrom, toTimestamp } from "../text.mjs";

function parseJsonLine(line) {
  const start = line.indexOf("{");
  if (start < 0) return null;
  try {
    return JSON.parse(line.slice(start));
  } catch {
    return null;
  }
}

export function parseAntigravityLines(lines, fallback = {}) {
  const messages = [];
  const seen = new Set();
  let updatedAt = fallback.updatedAt || Date.now();

  for (const line of lines) {
    const record = typeof line === "string" ? parseJsonLine(line) : line;
    if (!record || typeof record !== "object") continue;
    let role = null;
    if (record.type === "USER_INPUT" && record.source === "USER_EXPLICIT") role = "user";
    if (record.source === "MODEL" && (record.type === "GENERIC" || record.type === "PLANNER_RESPONSE")) {
      role = "assistant";
    }
    if (!role) continue;
    let content = cleanText(flattenText(record.content));
    if (role === "user") content = stripAntigravityBoilerplate(content);
    if (!content) continue;
    const createdAt = toTimestamp(record.created_at, updatedAt);
    updatedAt = Math.max(updatedAt, createdAt);
    const key = `${role}\u0000${content}`;
    if (seen.has(key)) continue;
    seen.add(key);
    messages.push({ role, content, createdAt });
  }

  const nativeId = fallback.nativeId || "";
  const firstUser = messages.find((message) => message.role === "user")?.content;
  return {
    id: `antigravity:${nativeId}`,
    source: "antigravity",
    nativeId,
    title: titleFrom(firstUser, `Antigravity ${nativeId.slice(0, 8)}`),
    cwd: fallback.cwd || "",
    updatedAt,
    sourcePath: fallback.sourcePath || "",
    messages,
  };
}

const visibleStepPaths = new Map([
  [14, "19.3.1"],
  [15, "20.1"],
  [132, "140.2.1"],
]);

export function extractStepContent(stepType, payload) {
  const targetPath = visibleStepPaths.get(Number(stepType));
  if (!targetPath || !payload) return "";
  const candidates = extractProtobufStrings(payload)
    .filter((candidate) => candidate.path === targetPath)
    .map((candidate) => cleanText(candidate.text))
    .filter(Boolean)
    .sort((left, right) => right.length - left.length);
  const best = candidates[0] || "";
  return Number(stepType) === 14 ? stripAntigravityBoilerplate(best) : best;
}

function parseDatabase(filePath, nativeId, updatedAt) {
  const database = new DatabaseSync(filePath, { readOnly: true });
  try {
    const rows = database
      .prepare("SELECT idx, step_type, step_payload FROM steps WHERE step_type IN (14, 15, 132) ORDER BY idx")
      .all();
    const messages = [];
    for (const row of rows) {
      const content = extractStepContent(row.step_type, row.step_payload);
      if (!content) continue;
      messages.push({
        role: Number(row.step_type) === 14 ? "user" : "assistant",
        content,
        createdAt: updatedAt + Number(row.idx),
      });
    }
    const firstUser = messages.find((message) => message.role === "user")?.content;
    return {
      id: `antigravity:${nativeId}`,
      source: "antigravity",
      nativeId,
      title: titleFrom(firstUser, `Antigravity ${nativeId.slice(0, 8)}`),
      cwd: "",
      updatedAt,
      sourcePath: filePath,
      messages,
    };
  } finally {
    database.close();
  }
}

async function listTranscriptCandidates(logDirectory) {
  const candidates = [];
  for (const name of ["transcript_full.jsonl", "transcript.jsonl"]) {
    const filePath = path.join(logDirectory, name);
    try {
      const fileStat = await stat(filePath);
      if (fileStat.isFile() && fileStat.size > 0) {
        candidates.push({ filePath, fileStat });
      }
    } catch {
      // Missing transcript file is ignored.
    }
  }
  return candidates;
}

function isBetterSession(existing, candidate) {
  if (!existing) return true;
  if (candidate.updatedAt !== existing.updatedAt) {
    return candidate.updatedAt > existing.updatedAt;
  }
  return candidate.messages.length >= existing.messages.length;
}

async function effectiveDatabaseMtime(filePath, dbStat) {
  let mtime = dbStat.mtimeMs;
  try {
    const walStat = await stat(`${filePath}-wal`);
    if (walStat.size > 0) mtime = Math.max(mtime, walStat.mtimeMs);
  } catch {
    // No WAL sidecar.
  }
  return mtime;
}

export async function scanAntigravity(roots) {
  if (!Array.isArray(roots) || roots.length === 0) return [];
  const sessions = new Map();
  for (const root of roots) {
    const brainRoot = path.join(root, "brain");
    let entries = [];
    try {
      entries = await readdir(brainRoot, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const candidates = await listTranscriptCandidates(path.join(brainRoot, entry.name, ".system_generated", "logs"));
      for (const { filePath, fileStat } of candidates) {
        try {
          const raw = await readFile(filePath, "utf8");
          const session = parseAntigravityLines(raw.split(/\r?\n/), {
            nativeId: entry.name,
            updatedAt: fileStat.mtimeMs,
            sourcePath: filePath,
          });
          if (session.messages.length > 0) {
            if (isBetterSession(sessions.get(session.id), session)) {
              sessions.set(session.id, session);
            }
            break;
          }
        } catch {
          // Skip changing or malformed files until next refresh.
        }
      }
    }

    const conversationsRoot = path.join(root, "conversations");
    let databases = [];
    try {
      databases = await readdir(conversationsRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of databases) {
      if (!entry.isFile() || !entry.name.endsWith(".db")) continue;
      const nativeId = entry.name.slice(0, -3);
      const id = `antigravity:${nativeId}`;
      if (sessions.has(id)) continue;
      const filePath = path.join(conversationsRoot, entry.name);
      try {
        const fileStat = await stat(filePath);
        const updatedAt = await effectiveDatabaseMtime(filePath, fileStat);
        const session = parseDatabase(filePath, nativeId, updatedAt);
        if (session.messages.length > 0 && isBetterSession(sessions.get(id), session)) {
          sessions.set(id, session);
        }
      } catch {
        // Unknown or changing database schemas are ignored safely.
      }
    }
  }
  return [...sessions.values()];
}
