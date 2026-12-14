import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const limit = 128 * 1024 ** 2;

function check(ok) {
  if (!ok) throw new Error('Invalid or unsupported WAV/FLAC file');
}

function wave(bytes) {
  const tag = i => bytes.toString('latin1', i, i + 4);
  check(tag(0) === 'RIFF' && tag(8) === 'WAVE');
  const end = bytes.readUInt32LE(4) + 8;
  check(end <= bytes.length);
  let channels, sampleRate, stride, length;
  for (let i = 12; i + 8 <= end;) {
    const size = bytes.readUInt32LE(i + 4);
    const start = i + 8;
    check(start + size <= end);
    if (tag(i) === 'fmt ') {
      check(size >= 16);
      let codec = bytes.readUInt16LE(start);
      if (codec === 65534 && size >= 40) codec = bytes.readUInt16LE(start + 24);
      channels = bytes.readUInt16LE(start + 2);
      sampleRate = bytes.readUInt32LE(start + 4);
      stride = bytes.readUInt16LE(start + 12);
      const bits = bytes.readUInt16LE(start + 14);
      check((codec === 1 && [8, 16, 24, 32].includes(bits) || codec === 3 && bits === 32) &&
        stride === channels * bits / 8 && bytes.readUInt32LE(start + 8) === sampleRate * stride);
    } else if (tag(i) === 'data') length = size;
    i = start + size + (size & 1);
  }
  return { channels, sampleRate, frames: length / stride };
}

function flac(bytes) {
  check(bytes.length > 42 && bytes.toString('latin1', 0, 4) === 'fLaC' &&
    (bytes[4] & 127) === 0 && bytes.readUIntBE(5, 3) === 34);
  let i = 4;
  for (;;) {
    check(i + 4 < bytes.length);
    const last = bytes[i] & 128;
    i += bytes.readUIntBE(i + 1, 3) + 4;
    if (last) break;
  }
  check(i + 6 < bytes.length && bytes[i] === 255 && (bytes[i + 1] & 254) === 248);
  return { sampleRate: bytes.readUInt32BE(18) >>> 12, channels: ((bytes[20] >> 1) & 7) + 1,
    frames: Number(bytes.readBigUInt64BE(18) & 0xfffffffffn) };
}

export async function inspectAudio(path) {
  const ext = extname(path).toLowerCase();
  check(ext === '.wav' || ext === '.flac');
  const file = await realpath(resolve(path));
  const handle = await open(file, 'r');
  let bytes;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new Error('Expected an audio file up to 128 MiB');
    bytes = Buffer.alloc(info.size);
    check(bytes.length >= 12);
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      check(bytesRead > 0);
      offset += bytesRead;
    }
  } finally {
    await handle.close();
  }
  const { sampleRate, channels, frames } = ext === '.wav' ? wave(bytes) : flac(bytes);
  check(sampleRate >= 8000 && sampleRate <= 192000 && [1, 2].includes(channels) && Number.isSafeInteger(frames) && frames > 0);
  const hash = createHash('sha256').update(bytes).digest('hex');
  const local = relative(root, file).split(sep).join('/');
  const uri = local.startsWith('assets/') ? local : 'muse-asset://' + hash + ext;
  return { file, hash, asset: { kind: 'audio', uri, sampleRate, channels, durationSec: frames / sampleRate } };
}

export async function previewAssets(base, paths) {
  if (!paths.size) return true;
  if (base.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) return false;
  const status = await fetch(new URL('/__muse_sync/status', base), { redirect: 'error', signal: AbortSignal.timeout(2000) });
  if (!status.ok || !(Number((await status.json()).clientCount) > 0)) return false;
  for (const [uri, file] of paths) {
    const url = new URL('/__muse_sync/assets/' + uri.slice('muse-asset://'.length), base);
    if ((await fetch(url, { method: 'HEAD', redirect: 'error' })).ok) continue;
    const size = (await stat(file)).size;
    const response = await fetch(url, { method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { 'Content-Type': 'audio/' + extname(file).slice(1).toLowerCase(), 'Content-Length': String(size) },
      body: createReadStream(file), duplex: 'half' });
    if (!response.ok) throw new Error('Preview audio upload failed');
  }
  return true;
}
