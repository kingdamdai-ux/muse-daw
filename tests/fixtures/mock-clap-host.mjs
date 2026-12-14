// Process-level stand-in for the test instrument. No native code is loaded.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;
const { version, plugin, outputPath, sampleRate, blockSize, frames, tracks, events, trackGainDb, masterGainDb } = JSON.parse(input);
assert.ok(version === 1 || version === 2 || version === 4 || version === 5);
if (version >= 4) {
  assert.equal(masterGainDb, 0);
  for (const track of tracks) {
    assert.equal(track.trackGainDb, 0);
    assert.equal(track.pan, 0);
    assert.equal(track.inMix, false);
    assert.ok(track.stemPath);
  }
}
assert.equal(plugin.pluginId, 'org.muse-daw.test.sine');
assert.equal(sampleRate, 48000);
assert.equal(blockSize, 512);
const mode = process.argv[2];
if (mode === 'crash' || mode === 'hang') {
  await writeFile(outputPath, 'partial');
  if (mode === 'crash') process.exit(1);
  setInterval(() => {}, 1000);
}

function encode([left, right], gain) {
  const wav = Buffer.alloc(44 + frames * 6);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 6, 28);
  wav.writeUInt16LE(6, 32);
  wav.writeUInt16LE(mode === 'bad-header' ? 16 : 24, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(frames * 6, 40);
  const pcm = x => Math.max(-8388608, Math.min(8388607, Math.round(x * gain * 8388608)));
  for (let i = 0; i < frames; i++) {
    wav.writeIntLE(pcm(left[i]), 44 + i * 6, 3);
    wav.writeIntLE(pcm(mode === 'opposite' ? -right[i] : right[i]), 47 + i * 6, 3);
  }
  return wav;
}

const stereo = () => [new Float64Array(frames), new Float64Array(frames)];
function render({ events, trackGainDb, pan }) {
  const [left, right] = stereo();
  const active = new Map();
  const gain = 0.25 * 10 ** (trackGainDb / 20);
  let next = 0;
  for (let start = 0; start < frames; start += blockSize) {
    for (let offset = 0; offset < Math.min(blockSize, frames - start); offset++) {
      const frame = start + offset;
      while (events[next]?.frame === frame) {
        const event = events[next++];
        if (event.type === 'off') assert.ok(active.delete(event.noteId));
        else if (event.type === 'on') active.set(event.noteId, event);
      }
      let sample = 0;
      for (const note of active.values()) {
        const hz = 440 * 2 ** ((note.key - 69) / 12);
        sample += gain * note.velocity * Math.cos(2 * Math.PI * hz * (frame - note.frame) / sampleRate);
      }
      const angle = (pan + 1) * Math.PI / 4;
      left[frame] = sample * (pan === 1 ? 0 : Math.SQRT2 * Math.cos(angle));
      right[frame] = sample * Math.SQRT2 * Math.sin(angle);
    }
  }
  for (const event of events.slice(next)) {
    assert.equal(event.frame, frames);
    assert.equal(event.type, 'off');
    assert.ok(active.delete(event.noteId));
  }
  assert.equal(active.size, 0);
  return [left, right];
}

const mix = stereo();
const channels = version === 1 ? [{ events, trackGainDb, pan: 0, inMix: true }] : tracks;
assert.ok(channels.length >= 1 && channels.length <= (version === 5 ? 32 : 8));
for (const channel of channels) {
  const samples = render(channel);
  if (channel.stemPath) {
    const stem = encode(samples, 1);
    await writeFile(channel.stemPath, mode === 'bad-stem' ? stem.subarray(0, -1) : stem);
  }
  if (!channel.inMix) continue;
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < frames; i++) mix[c][i] += samples[c][i];
  }
}
const wav = encode(mix, 10 ** (masterGainDb / 20));
await writeFile(outputPath, mode === 'truncated' ? wav.subarray(0, -6) : wav);
const pluginId = mode === 'wrong-id' ? 'other' : plugin.pluginId;
console.log(mode === 'bad-json' ? 'invalid' : JSON.stringify({ version, pluginId, frames }));
