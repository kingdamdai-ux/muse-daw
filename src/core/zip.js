const table = Uint32Array.from({ length: 256 }, (_, byte) => {
  for (let bit = 0; bit < 8; bit++) byte = (byte >>> 1) ^ ((byte & 1) ? 0xedb88320 : 0);
  return byte;
});

export function updateCrc32(bytes, crc = 0xffffffff){
  for (const byte of bytes) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];
  return crc;
}

function check(ok, reason = 'invalid structure'){
  if (!ok) throw new Error('ZIP: ' + reason);
}

function safeName(name, seen){
  check(!/[:\\\x00-\x1f]/.test(name) && name.split('/').every(part => part && part !== '.' && part !== '..'),
    'unsafe path');
  check(!seen.has(name), 'duplicate name');
}

export function packZipEntries(entries){
  const files = [], directory = [], seen = new Set();
  let offset = 0, length = 0;
  check(entries.length < 65535);
  for (const { name, bytes } of entries){
    safeName(name, seen);
    seen.add(name);
    const filename = new TextEncoder().encode(name);
    check(bytes instanceof Uint8Array && filename.length <= 65535);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x800, true);
    local.setUint16(12, 0x21, true);
    local.setUint32(14, ~updateCrc32(bytes), true);
    local.setUint32(18, bytes.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, filename.length, true);
    const header = new DataView(new ArrayBuffer(46));
    header.setUint32(0, 0x02014b50, true);
    header.setUint16(4, 20, true);
    new Uint8Array(header.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
    header.setUint32(42, offset, true);
    files.push(new Uint8Array(local.buffer), filename, bytes);
    directory.push(new Uint8Array(header.buffer), filename);
    offset += 30 + filename.length + bytes.length;
    length += 46 + filename.length;
  }
  check(offset + length + 22 < 2 ** 32, 'too large');
  const result = new Uint8Array(offset + length + 22);
  let pos = 0;
  for (const bytes of [...files, ...directory]) { result.set(bytes, pos); pos += bytes.length; }
  const end = new DataView(result.buffer, pos);
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, length, true);
  end.setUint32(16, offset, true);
  return result;
}

async function inflate(bytes, size){
  const output = new Uint8Array(size);
  const stream = new ReadableStream({ start(controller){ controller.enqueue(bytes); controller.close(); } });
  const reader = stream.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  let pos = 0;
  try {
    for (;;){
      const { value, done } = await reader.read();
      if (done) break;
      check(pos + value.length <= size, 'expanded size exceeds limit');
      output.set(value, pos);
      pos += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  check(pos === size, 'incorrect expanded size');
  return output;
}

export async function unpackZipBytes(bytes, { maxEntries = 256, maxTotalBytes = 512 * 1024 ** 2 } = {}){
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = i => view.getUint16(i, true), u32 = i => view.getUint32(i, true);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) &&
      (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  check(end >= Math.max(0, bytes.length - 65557) && !u32(end + 4));
  const count = u16(end + 10);
  check(count === u16(end + 8) && count <= maxEntries && count < 65535, 'entry count');
  const directory = u32(end + 16);
  check(directory + u32(end + 12) === end);
  let pos = directory, total = 0;
  const files = new Map();
  for (let n = 0; n < count; n++){
    check(pos + 46 <= end && u32(pos) === 0x02014b50 && !u16(pos + 34));
    const method = u16(pos + 10), flags = u16(pos + 8);
    check(!(flags & 1) && (method === 0 || method === 8), 'unsupported compression or encryption');
    const crc = u32(pos + 16), packed = u32(pos + 20), size = u32(pos + 24);
    total += size;
    check(total <= maxTotalBytes, 'expanded size exceeds limit');
    const length = u16(pos + 28), local = u32(pos + 42);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + length));
    safeName(name, files);
    check(local + 30 <= directory && u32(local) === 0x04034b50 && u16(local + 6) === flags &&
      u16(local + 8) === method && u16(local + 26) === length);
    check(name === decoder.decode(bytes.subarray(local + 30, local + 30 + length)), 'name mismatch');
    if (!(flags & 8)) check(u32(local + 14) === crc && u32(local + 18) === packed && u32(local + 22) === size);
    const data = local + 30 + length + u16(local + 28);
    check(data + packed <= directory && (method || packed === size));
    const payload = bytes.subarray(data, data + packed);
    const content = method ? await inflate(payload, size) : payload;
    check((~updateCrc32(content) >>> 0) === crc, 'CRC mismatch');
    files.set(name, content);
    pos += 46 + length + u16(pos + 30) + u16(pos + 32);
  }
  check(pos === end);
  return files;
}
