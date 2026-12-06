import { loadCodexHostMappings } from "./codexhost-mappings.mjs";
import { scanAntigravity } from "./sources/antigravity.mjs";
import { scanClaudeCode } from "./sources/claude-code.mjs";
import { scanCodebuddy } from "./sources/codebuddy.mjs";
import { scanCodex } from "./sources/codex.mjs";
import { scanCodexHostAntigravity } from "./sources/codexhost-antigravity.mjs";

export function mergeDuplicateSessions(existing, candidate) {
  if (!existing) return candidate;
  const preferCandidate =
    candidate.updatedAt > existing.updatedAt ||
    (candidate.updatedAt === existing.updatedAt && candidate.messages.length >= existing.messages.length);
  const primary = preferCandidate ? candidate : existing;
  const secondary = preferCandidate ? existing : candidate;
  return {
    ...primary,
    cwd: primary.cwd || secondary.cwd || "",
    hostThreadId: primary.hostThreadId || secondary.hostThreadId || "",
    deepLink: primary.deepLink || secondary.deepLink || "",
  };
}

export async function rebuildIndex(database, config) {
  const startedAt = Date.now();
  const [codex, antigravity, codebuddy, claudeCode, mappings] = await Promise.all([
    scanCodex(config.codexRoots),
    scanAntigravity(config.antigravityRoots),
    scanCodebuddy(config.codebuddyRoot),
    scanClaudeCode(config.claudeCodeRoot),
    loadCodexHostMappings(config.codexHostMappingRoot),
  ]);
  const hostedAntigravity = config.enableAntigravity !== false
    ? await scanCodexHostAntigravity(config.codexHostAntigravityRoot, mappings)
    : [];

  const unique = new Map();
  for (const session of [...codex, ...antigravity, ...hostedAntigravity, ...codebuddy, ...claudeCode]) {
    unique.set(session.id, mergeDuplicateSessions(unique.get(session.id), session));
  }

  const sessions = [...unique.values()].map((session) => {
    if (session.source === "codex") {
      return {
        ...session,
        hostThreadId: session.nativeId,
        deepLink: `codex://threads/${session.nativeId}`,
      };
    }
    const mapping = mappings.get(`${session.source}:${session.nativeId}`);
    if (!mapping) {
      return {
        ...session,
        hostThreadId: session.hostThreadId || "",
        deepLink: session.deepLink || "",
      };
    }
    return {
      ...session,
      hostThreadId: mapping.hostThreadId,
      deepLink: mapping.deepLink,
      title: mapping.title || session.title,
      cwd: mapping.cwd || session.cwd,
    };
  });

  const syncStats = database.syncSessions(sessions);
  return {
    ...database.stats(),
    ...syncStats,
    durationMs: Date.now() - startedAt,
  };
}
