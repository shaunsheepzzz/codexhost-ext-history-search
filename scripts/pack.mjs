import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(here, "..");

const LIMITS = {
  zipMaxBytes: 64 * 1024 * 1024,
  manifestMaxBytes: 128 * 1024,
  scriptMaxBytes: 2 * 1024 * 1024,
  styleMaxBytes: 256 * 1024,
  iconMaxBytes: 128 * 1024,
  screenshotMaxBytes: 512 * 1024,
  screenshotCountMax: 4,
};

const INCLUDE_FILES = [
  "manifest.json",
  "LICENSE",
  "README.md",
  "assets/icon.png",
  "assets/preview-light.png",
  "assets/preview-dark.png",
  "backend/index.mjs",
  "backend/reindex-worker.mjs",
  "backend/config.mjs",
  "backend/history-database.mjs",
  "backend/indexer.mjs",
  "backend/codexhost-mappings.mjs",
  "backend/files.mjs",
  "backend/protobuf-text.mjs",
  "backend/text.mjs",
  "backend/sources/codex.mjs",
  "backend/sources/codex-history-db.mjs",
  "backend/sources/antigravity.mjs",
  "backend/sources/codexhost-antigravity.mjs",
  "backend/sources/codebuddy.mjs",
  "backend/sources/claude-code.mjs",
  "shared/i18n.mjs",
  "shared/search-ui.mjs",
  "page/index.mjs",
  "page/style.css",
  "widget/index.mjs",
  "widget/style.css",
  "web/index.mjs",
  "web/style.css",
  "desktop/index.js",
];

// Standard CRC-32 table for ZIP generation.
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, "utf8");
    const uncompressed = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const compressed = deflateRawSync(uncompressed, { level: 9 });
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBytes, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDir.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, endRecord]);
}

async function validatePackage() {
  const manifestPath = path.join(rootDir, "manifest.json");
  const manifestStat = await stat(manifestPath);
  if (manifestStat.size > LIMITS.manifestMaxBytes) {
    throw new Error(`manifest.json exceeds ${LIMITS.manifestMaxBytes} bytes`);
  }
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.manifestVersion !== 2) throw new Error("Expected manifestVersion: 2");
  if (!/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u.test(manifest.id)) {
    throw new Error(`Invalid extension id: ${manifest.id}`);
  }
  if (!manifest.name?.en || !manifest.name?.["zh-CN"]) {
    throw new Error("name must provide both en and zh-CN");
  }
  if (!manifest.description?.en || !manifest.description?.["zh-CN"]) {
    throw new Error("description must provide both en and zh-CN");
  }

  if (manifest.icon) {
    const iconStat = await stat(path.join(rootDir, manifest.icon));
    if (iconStat.size > LIMITS.iconMaxBytes) {
      throw new Error(`icon exceeds ${LIMITS.iconMaxBytes} bytes (${iconStat.size})`);
    }
  }
  if (Array.isArray(manifest.screenshots)) {
    if (manifest.screenshots.length > LIMITS.screenshotCountMax) {
      throw new Error(`Too many screenshots: ${manifest.screenshots.length}`);
    }
    for (const shot of manifest.screenshots) {
      const s = await stat(path.join(rootDir, shot));
      if (s.size > LIMITS.screenshotMaxBytes) {
        throw new Error(`screenshot ${shot} exceeds ${LIMITS.screenshotMaxBytes} bytes (${s.size})`);
      }
    }
  }
  for (const script of [
    manifest.page?.entry,
    manifest.widget?.entry,
    manifest.web?.entry,
    manifest.desktop?.script,
    manifest.backend?.entry,
  ]) {
    if (!script) continue;
    const s = await stat(path.join(rootDir, script));
    if (s.size > LIMITS.scriptMaxBytes) {
      throw new Error(`script ${script} exceeds ${LIMITS.scriptMaxBytes} bytes`);
    }
  }
  for (const style of [
    manifest.page?.style,
    manifest.widget?.style,
    manifest.web?.style,
    manifest.desktop?.style,
  ]) {
    if (!style) continue;
    const s = await stat(path.join(rootDir, style));
    if (s.size > LIMITS.styleMaxBytes) {
      throw new Error(`style ${style} exceeds ${LIMITS.styleMaxBytes} bytes`);
    }
  }
  return manifest;
}

const manifest = await validatePackage();
const entries = [];
for (const rel of INCLUDE_FILES) {
  const full = path.join(rootDir, rel);
  const data = await readFile(full);
  entries.push({ name: rel, data });
}

const zipBuffer = buildZip(entries);
if (zipBuffer.length > LIMITS.zipMaxBytes) {
  throw new Error(`ZIP exceeds ${LIMITS.zipMaxBytes} bytes (${zipBuffer.length})`);
}

const distDir = path.resolve(rootDir, "..", "codexhost-history-search-releases");
await mkdir(distDir, { recursive: true });
const outFile = path.join(distDir, `codexhost-${manifest.id}-${manifest.version}.zip`);
await writeFile(outFile, zipBuffer);

// Also mirror clean unpacked files (without .git/test/scripts) for 1-click CodexHost localDir import & update.
const unpackedDir = path.join(distDir, "unpacked");
await rm(unpackedDir, { recursive: true, force: true });
for (const { name, data } of entries) {
  const dest = path.join(unpackedDir, name);
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, data);
}
console.log(`Packed ${entries.length} files into ${outFile} (${(zipBuffer.length / 1024).toFixed(1)} KiB)`);
console.log(`Synced clean localDir at ${unpackedDir}`);
