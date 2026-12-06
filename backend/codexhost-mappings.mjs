import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export function parseMappingRecord(value) {
  if (!value || typeof value !== "object" || value.state !== "ready") return null;
  const hostThreadId = typeof value.hostThreadId === "string" ? value.hostThreadId : "";
  const harnessId = typeof value.harnessId === "string" ? value.harnessId : "";
  const nativeSessionId =
    value.nativeSessionRef && typeof value.nativeSessionRef.nativeSessionId === "string"
      ? value.nativeSessionRef.nativeSessionId
      : "";
  if (!hostThreadId || !harnessId || !nativeSessionId) return null;
  return {
    key: `${harnessId}:${nativeSessionId}`,
    hostThreadId,
    deepLink: `codex://threads/${hostThreadId}`,
    title: typeof value.title === "string" ? value.title.trim() : "",
    cwd: typeof value.cwd === "string" ? value.cwd : "",
    updatedAt: Date.parse(value.updatedAt || "") || 0,
  };
}

export async function loadCodexHostMappings(mappingStoreRoot) {
  const mappings = new Map();
  const directory = path.join(mappingStoreRoot, "threads");
  let entries = [];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return mappings;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      const record = parseMappingRecord(JSON.parse(await readFile(path.join(directory, entry.name), "utf8")));
      if (!record) continue;
      const current = mappings.get(record.key);
      if (!current || record.updatedAt >= current.updatedAt) mappings.set(record.key, record);
    } catch {
      // Ignore provisional, stale, or malformed records without modifying the Host store.
    }
  }
  return mappings;
}
