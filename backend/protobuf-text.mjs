function readVarint(bytes, offset) {
  let value = 0n;
  let shift = 0n;
  let cursor = offset;
  while (cursor < bytes.length && shift <= 63n) {
    const byte = bytes[cursor++];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value, offset: cursor };
    shift += 7n;
  }
  return null;
}

function isReadableText(bytes) {
  if (bytes.length === 0) return false;
  const text = Buffer.from(bytes).toString("utf8");
  if (text.includes("\uFFFD")) return false;
  let control = 0;
  for (const character of text) {
    const code = character.codePointAt(0);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) control += 1;
  }
  return control === 0 && text.trim().length > 0;
}

function walkMessage(bytes, prefix, results, depth) {
  if (depth > 8) return false;
  let offset = 0;
  let fields = 0;
  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    if (!tag || tag.value === 0n) return false;
    offset = tag.offset;
    const field = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (field <= 0 || field > 100000) return false;
    fields += 1;
    const key = prefix ? `${prefix}.${field}` : String(field);

    if (wire === 0) {
      const value = readVarint(bytes, offset);
      if (!value) return false;
      offset = value.offset;
    } else if (wire === 1) {
      offset += 8;
      if (offset > bytes.length) return false;
    } else if (wire === 2) {
      const length = readVarint(bytes, offset);
      if (!length || length.value > BigInt(bytes.length - length.offset)) return false;
      const start = length.offset;
      const end = start + Number(length.value);
      const slice = bytes.subarray(start, end);
      offset = end;

      const nested = [];
      if (slice.length > 0 && walkMessage(slice, key, nested, depth + 1)) {
        results.push(...nested);
      } else if (isReadableText(slice)) {
        results.push({ path: key, text: Buffer.from(slice).toString("utf8") });
      }
    } else if (wire === 5) {
      offset += 4;
      if (offset > bytes.length) return false;
    } else {
      return false;
    }
  }
  return fields > 0 && offset === bytes.length;
}

export function extractProtobufStrings(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : Buffer.from(buffer || []);
  const results = [];
  walkMessage(bytes, "", results, 0);
  return results;
}
