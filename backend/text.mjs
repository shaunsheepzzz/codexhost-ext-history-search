export function cleanText(value) {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
}

export function flattenText(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map(flattenText).filter(Boolean).join("\n");
  }
  if (!value || typeof value !== "object") return "";
  if (typeof value.text === "string") return value.text;
  if (typeof value.content === "string" || Array.isArray(value.content)) {
    return flattenText(value.content);
  }
  return "";
}

export function stripCodexBoilerplate(text) {
  let result = cleanText(text);
  const removable = ["recommended_plugins", "environment_context", "app-context"];
  let changed = true;
  while (changed) {
    changed = false;
    for (const tag of removable) {
      const pattern = new RegExp(`^<${tag}>[\\s\\S]*?</${tag}>\\s*`, "i");
      const next = result.replace(pattern, "");
      if (next !== result) {
        result = next.trim();
        changed = true;
      }
    }
  }
  return result;
}

export function stripAntigravityBoilerplate(text) {
  let result = cleanText(text);
  if (!result) return "";
  const requestMatches = [...result.matchAll(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/gi)];
  if (requestMatches.length > 0) {
    const extracted = requestMatches.map((match) => cleanText(match[1])).filter(Boolean).join("\n\n");
    if (extracted) return extracted;
  }
  for (const tag of ["ADDITIONAL_METADATA", "USER_SETTINGS_CHANGE", "SYSTEM_MESSAGE"]) {
    result = result.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, "gi"), "");
  }
  result = result.replace(/<\/?USER_REQUEST>/gi, "");
  return cleanText(result);
}

export function stripClaudeBoilerplate(text) {
  let result = cleanText(text);
  if (!result) return "";
  for (const tag of ["local-command-caveat", "command-name", "command-message", "command-args", "system-reminder"]) {
    result = result.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, "gi"), "");
  }
  return cleanText(result);
}

export function titleFrom(text, fallback) {
  const normalized = cleanText(text).replace(/\s+/g, " ");
  if (!normalized) return fallback;
  const firstLine = normalized.split(/(?<=[。！？!?])\s+/u)[0] || normalized;
  return firstLine.length > 100 ? `${firstLine.slice(0, 97)}…` : firstLine;
}

export function toTimestamp(value, fallback = Date.now()) {
  if (typeof value === "number") {
    return value < 10_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return toTimestamp(numeric, fallback);
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}
