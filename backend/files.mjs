import { readdir } from "node:fs/promises";
import path from "node:path";

export async function* walkFiles(root, predicate) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      yield* walkFiles(fullPath, predicate);
    } else if (entry.isFile() && predicate(fullPath, entry.name)) {
      yield fullPath;
    }
  }
}
