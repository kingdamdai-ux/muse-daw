import { open, readFile, realpath } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { measureObjectiveAudioMetrics } from '../src/audio/analysis/diagnostics.js';
import { measure7BandRmsDbfs, measureLowBandSideDbfs } from '../src/audio/analysis/spectrum.js';
import { launchChromium } from '../tools/chromium.mjs';

const MAX_REFERENCE_BYTES = 128 * 1024 ** 2;
const libflacUrl = new URL('../vendor/libflac.js', import.meta.url);
let flacPromise = null;

function check(ok, message = 'Invalid or unsupported WAV/FLAC reference file') {
  if (!ok) throw new Error(message);
}

function delta(reference, current) {
  return Number.isFinite(reference) && Number.isFinite(current) ? current - reference : null;
}

async function readReferenceBytes(referencePath) {
  const ext = extname(referencePath).toLowerCase();
  check(ext === '.wav' || ext === '.flac', 'Reference file must be a .wav or .flac file');
  const file = await realpath(resolve(referencePath));
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    check(info.isFile() && info.size >= 12 && info.size <= MAX_REFERENCE_BYTES,
      'Expected a reference audio file up to 128 MiB');
    const bytes = Buffer.alloc(info.size);
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      check(bytesRead > 0);
      offset += bytesRead;
    }
    return { ext, bytes };
  } finally {
    await handle.close();
  }
}

function decodeWavReference(bytes, maxSeconds) {
  const tag = i => bytes.toString('latin1', i, i + 4);
  check(tag(0) === 'RIFF' && tag(8) === 'WAVE');
  const end = bytes.readUInt32LE(4) + 8;
  check(end <= bytes.length);
  let codec = 0, channelCount = 0, sampleRate = 0, stride = 0, bits = 0, dataOffset = -1, dataSize = 0;
  for (let i = 12; i + 8 <= end;) {
    const size = bytes.readUInt32LE(i + 4);
    const start = i + 8;
    check(start + size <= end);
    if (tag(i) === 'fmt ') {
      check(size >= 16);
      codec = bytes.readUInt16LE(start);
      if (codec === 0xfffe && size >= 40) codec = bytes.readUInt16LE(start + 24);
      channelCount = bytes.readUInt16LE(start + 2);
      sampleRate = bytes.readUInt32LE(start + 4);
      stride = bytes.readUInt16LE(start + 12);
      bits = bytes.readUInt16LE(start + 14);
      check(((codec === 1 && [8, 16, 24, 32].includes(bits)) || (codec === 3 && bits === 32)) &&
        stride === channelCount * (bits / 8) &&
        bytes.readUInt32LE(start + 8) === sampleRate * stride);
    } else if (tag(i) === 'data') {
      dataOffset = start;
      dataSize = size;
    }
    i = start + size + (size & 1);
  }
  check(dataOffset >= 0 && sampleRate >= 8000 && sampleRate <= 192000 && [1, 2].includes(channelCount));
  const totalFrames = Math.floor(dataSize / stride);
  check(totalFrames > 0);
  const frames = maxSeconds !== undefined
    ? Math.min(totalFrames, Math.max(1, Math.round(maxSeconds * sampleRate)))
    : totalFrames;
  const bytesPerSample = bits / 8;
  const channels = Array.from({ length: channelCount }, () => new Float32Array(frames));
  for (let f = 0; f < frames; f++) {
    const base = dataOffset + f * stride;
    for (let ch = 0; ch < channelCount; ch++) {
      const p = base + ch * bytesPerSample;
      let sample;
      if (codec === 3) sample = bytes.readFloatLE(p);
      else if (bits === 8) sample = (bytes[p] - 128) / 128;
      else if (bits === 16) sample = bytes.readInt16LE(p) / 32768;
      else if (bits === 24) sample = bytes.readIntLE(p, 3) / 8388608;
      else sample = bytes.readInt32LE(p) / 2147483648;
      channels[ch][f] = sample;
    }
  }
  return { channels, sampleRate, frames };
}

function inspectFlacHeader(bytes) {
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
  const sampleRate = bytes.readUInt32BE(18) >>> 12;
  const channelCount = ((bytes[20] >> 1) & 7) + 1;
  const bitsPerSample = (((bytes[20] & 1) << 4) | (bytes[21] >> 4)) + 1;
  const totalFrames = Number(bytes.readBigUInt64BE(18) & 0xfffffffffn);
  check(sampleRate >= 8000 && sampleRate <= 192000 && [1, 2].includes(channelCount) &&
    bitsPerSample >= 8 && bitsPerSample <= 32);
  return { sampleRate, channelCount, bitsPerSample, totalFrames };
}

function getLibFlac() {
  if (!flacPromise) {
    flacPromise = (async () => {
      const source = await readFile(libflacUrl, 'utf8');
      const context = {
        console, setTimeout, clearTimeout,
        Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array,
        Float32Array, Float64Array, ArrayBuffer, DataView,
        Math, Date, Error, TypeError, RangeError, Object, Array, String, Number, Boolean,
        Promise, WebAssembly,
      };
      context.self = context;
      runInNewContext(source, context);
      const flac = context.Flac;
      if (!flac.isReady()) await new Promise(resolveReady => { flac.onready = resolveReady; });
      return flac;
    })().catch(error => {
      flacPromise = null;
      throw error;
    });
  }
  return flacPromise;
}

async function decodeFlac24Node(bytes, header, maxSeconds) {
  const flac = await getLibFlac();
  const maxFrames = maxSeconds !== undefined
    ? Math.max(1, Math.round(maxSeconds * header.sampleRate))
    : Infinity;
  const knownFrames = header.totalFrames > 0 ? Math.min(header.totalFrames, maxFrames) : 0;
  const prealloc = knownFrames > 0
    ? Array.from({ length: header.channelCount }, () => new Float32Array(knownFrames))
    : null;
  const chunks = prealloc ? null : Array.from({ length: header.channelCount }, () => []);
  let readPos = 0, written = 0, decodeError = null, stoppedEarly = false;

  const decoder = flac.create_libflac_decoder(maxFrames === Infinity);
  check(decoder !== 0, 'Could not initialize FLAC decoder');
  try {
    const status = flac.init_decoder_stream(
      decoder,
      requested => {
        const slice = bytes.subarray(readPos, readPos + requested);
        readPos += slice.length;
        return { buffer: slice, readDataLength: slice.length, error: false };
      },
      (data, info) => {
        check(info.channels === header.channelCount && info.bitsPerSample === 24);
        const remaining = (knownFrames || maxFrames) - written;
        const count = Math.min(info.blocksize, remaining);
        if (count <= 0) {
          stoppedEarly = true;
          return false;
        }
        for (let ch = 0; ch < header.channelCount; ch++) {
          const view = new DataView(data[ch].buffer, data[ch].byteOffset, data[ch].byteLength);
          if (prealloc) {
            const dst = prealloc[ch];
            for (let i = 0; i < count; i++) dst[written + i] = view.getInt32(i * 4, true) / 0x800000;
          } else {
            const block = new Float32Array(count);
            for (let i = 0; i < count; i++) block[i] = view.getInt32(i * 4, true) / 0x800000;
            chunks[ch].push(block);
          }
        }
        written += count;
        if (written >= (knownFrames || maxFrames) && count < info.blocksize) {
          stoppedEarly = true;
          return false;
        }
      },
      (_code, description) => { decodeError = description; },
    );
    check(status === 0, 'FLAC decoder stream initialization failed');
    const processed = flac.FLAC__stream_decoder_process_until_end_of_stream(decoder);
    const finished = flac.FLAC__stream_decoder_finish(decoder);
    check(!decodeError, `Corrupt FLAC stream: ${decodeError}`);
    if (!stoppedEarly) check(Boolean(processed) && Boolean(finished), 'Corrupt or incomplete FLAC stream');
  } finally {
    flac.FLAC__stream_decoder_delete(decoder);
  }
  check(written > 0, 'FLAC file contains no audio samples');
  const channels = prealloc
    ? prealloc.map(ch => (written === ch.length ? ch : ch.subarray(0, written)))
    : chunks.map(parts => {
      const merged = new Float32Array(written);
      let offset = 0;
      for (const part of parts) {
        merged.set(part, offset);
        offset += part.length;
      }
      return merged;
    });
  return { channels, sampleRate: header.sampleRate, frames: written };
}

async function decodeFlacBrowser(bytes, header, maxSeconds) {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    const base64 = bytes.toString('base64');
    const maxFrames = maxSeconds !== undefined
      ? Math.max(1, Math.round(maxSeconds * header.sampleRate))
      : 0;
    const rawChannels = await page.evaluate(async ({ base64Data, sampleRate, channelCount, limitFrames }) => {
      const bin = atob(base64Data);
      const buf = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      const ctx = new OfflineAudioContext(channelCount, 1, sampleRate);
      const decoded = await ctx.decodeAudioData(buf.buffer);
      const count = limitFrames > 0 ? Math.min(decoded.length, limitFrames) : decoded.length;
      return Array.from({ length: decoded.numberOfChannels }, (_, ch) =>
        Array.from(decoded.getChannelData(ch).subarray(0, count)));
    }, { base64Data: base64, sampleRate: header.sampleRate, channelCount: header.channelCount, limitFrames: maxFrames });
    const channels = rawChannels.map(arr => Float32Array.from(arr));
    check(channels[0]?.length > 0);
    return { channels, sampleRate: header.sampleRate, frames: channels[0].length };
  } finally {
    await browser.close();
  }
}

export async function decodeAudioFilePcm(referencePath, { maxSeconds } = {}) {
  const { ext, bytes } = await readReferenceBytes(referencePath);
  const { channels, sampleRate, frames } = ext === '.wav'
    ? decodeWavReference(bytes, maxSeconds)
    : await (async () => {
      const header = inspectFlacHeader(bytes);
      return header.bitsPerSample === 24
        ? decodeFlac24Node(bytes, header, maxSeconds)
        : decodeFlacBrowser(bytes, header, maxSeconds);
    })();
  return { channels, sampleRate, frames };
}

export async function analyzeReferenceAudio(referencePath, options) {
  const { channels, sampleRate, frames } = await decodeAudioFilePcm(referencePath, options);
  const { shortTermLufs: _st, phaseCorrelation, ...metrics } = measureObjectiveAudioMetrics(channels, sampleRate);
  const lowBandSideDbfs = measureLowBandSideDbfs(channels, sampleRate);
  const bandRmsDbfs = measure7BandRmsDbfs(channels, sampleRate);
  return {
    sampleRate,
    channels: channels.length,
    durationSec: frames / sampleRate,
    ...metrics,
    stereo: {
      phaseCorrelation,
      lowBandSideDbfs,
    },
    bandRmsDbfs,
  };
}

export async function compareMixToReference(analyzeMix, project, { referencePath, startBar, endBar, maxSeconds }) {
  const reference = await analyzeReferenceAudio(referencePath, { maxSeconds });
  const currentReport = await analyzeMix({
    project,
    ...(startBar !== undefined && { startBar }),
    ...(endBar !== undefined && { endBar }),
    includeStems: false,
  });
  const cur = currentReport.master;
  const lufsDelta = delta(reference.integratedLufs, cur.integratedLufs);
  const bands = Object.keys(cur.bandRmsDbfs);
  const rawBandDeltaDb = Object.fromEntries(bands.map(band =>
    [band, delta(reference.bandRmsDbfs[band], cur.bandRmsDbfs[band])]));
  const normalizedBandDeltaDb = Object.fromEntries(bands.map(band => {
    const raw = rawBandDeltaDb[band];
    return [band, raw !== null && lufsDelta !== null ? raw - lufsDelta : null];
  }));
  return {
    reference,
    current: {
      range: currentReport.range,
      master: cur,
    },
    delta: {
      integratedLufs: lufsDelta,
      lraDeltaLu: delta(reference.lraLu, cur.lraLu),
      crestDeltaDb: delta(reference.crestFactorDb, cur.crestFactorDb),
      truePeakDeltaDb: delta(reference.truePeakDbtp, cur.truePeakDbtp),
      rmsDeltaDb: delta(reference.rmsDbfs, cur.rmsDbfs),
      phaseCorrelationDelta: delta(reference.stereo.phaseCorrelation, cur.stereo.phaseCorrelation),
      lowBandSideDeltaDb: delta(reference.stereo.lowBandSideDbfs, cur.stereo.lowBandSideDbfs),
      bandRmsDbfs: rawBandDeltaDb,
      normalizedBandDeltaDb,
    },
  };
}
