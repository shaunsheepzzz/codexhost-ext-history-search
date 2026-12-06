import os from "node:os";
import path from "node:path";

export const DEFAULT_SETTINGS = {
  enableCodex: true,
  enableAntigravity: true,
  enableCodebuddy: true,
  enableClaudeCode: true,
  autoRefreshMinutes: 10,
};

export function normalizeSettings(raw) {
  const input = raw && typeof raw === "object" ? raw : {};
  const minutes = Number(input.autoRefreshMinutes);
  return {
    enableCodex: input.enableCodex !== false,
    enableAntigravity: input.enableAntigravity !== false,
    enableCodebuddy: input.enableCodebuddy !== false,
    enableClaudeCode: input.enableClaudeCode !== false,
    autoRefreshMinutes:
      Number.isFinite(minutes) && minutes >= 0 && minutes <= 1440
        ? Math.floor(minutes)
        : DEFAULT_SETTINGS.autoRefreshMinutes,
  };
}

export function resolveBackendConfig({ dataDir, settings, env = process.env, homedir = os.homedir() }) {
  const normalized = normalizeSettings(settings);
  const codexHostRoot = env.CODEXHOST_DATA_DIR
    ? path.resolve(env.CODEXHOST_DATA_DIR)
    : path.join(homedir, ".codexhost");

  return {
    databasePath: path.join(dataDir, "history.sqlite"),
    codexHostMappingRoot: path.join(codexHostRoot, "mapping-store"),
    codexHostAntigravityRoot: path.join(codexHostRoot, "antigravity-history"),
    codexRoots: normalized.enableCodex
      ? [path.join(homedir, ".codex", "sessions"), path.join(homedir, ".codex", "archived_sessions")]
      : [],
    antigravityRoots: normalized.enableAntigravity
      ? [
          path.join(homedir, ".gemini", "antigravity-cli"),
          path.join(homedir, ".gemini", "antigravity"),
          path.join(homedir, ".gemini", "antigravity-ide"),
        ]
      : [],
    codebuddyRoot: normalized.enableCodebuddy ? path.join(homedir, ".codebuddy", "projects") : "",
    claudeCodeRoot: normalized.enableClaudeCode ? path.join(homedir, ".claude", "projects") : "",
    enableCodex: normalized.enableCodex,
    enableAntigravity: normalized.enableAntigravity,
    enableCodebuddy: normalized.enableCodebuddy,
    enableClaudeCode: normalized.enableClaudeCode,
    autoRefreshMinutes: normalized.autoRefreshMinutes,
  };
}
