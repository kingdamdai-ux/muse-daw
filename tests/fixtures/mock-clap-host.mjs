// Process-level stand-in for the test instrument. No native code is loaded.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;
const { version, plugin, outputPath, sampleRate, blockSize, frames, events, trackGainDb, masterGainDb } = JSON.parse(input);
assert.equal(version, 1);
assert.equal(plugin.pluginId, 'org.muse-daw.test.sine');
assert.equal(sampleRate, 48000);
assert.equal(blockSize, 512);
const mode = process.argv[2];
if (mode === 'crash' || mode === 'hang') {
  await writeFile(outputPath, 'partial');
  if (mode === 'crash') process.exit(1);
  setInterval(() => {}, 1000);
}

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

const active = new Map();
const gain = 0.25 * 10 ** ((trackGainDb + masterGainDb) / 20);
let next = 0;
for (let start = 0; start < frames; start += blockSize) {
  for (let offset = 0; offset < Math.min(blockSize, frames - start); offset++) {
    const frame = start + offset;
    while (events[next]?.frame === frame) {
      const event = events[next++];
      if (event.type === 'off') assert.ok(active.delete(event.noteId));
      else active.set(event.noteId, event);
    }
    let sample = 0;
    for (const note of active.values()) {
      const hz = 440 * 2 ** ((note.key - 69) / 12);
      sample += gain * note.velocity * Math.cos(2 * Math.PI * hz * (frame - note.frame) / sampleRate);
    }
    const pcm = Math.max(-8388608, Math.min(8388607, Math.round(sample * 8388608)));
    wav.writeIntLE(pcm, 44 + frame * 6, 3);
    wav.writeIntLE(mode === 'opposite' ? -pcm : pcm, 47 + frame * 6, 3);
  }
}
for (const event of events.slice(next)) {
  assert.equal(event.frame, frames);
  assert.equal(event.type, 'off');
  assert.ok(active.delete(event.noteId));
}
assert.equal(active.size, 0);
await writeFile(outputPath, mode === 'truncated' ? wav.subarray(0, -6) : wav);
const pluginId = mode === 'wrong-id' ? 'other' : plugin.pluginId;
console.log(mode === 'bad-json' ? 'invalid' : JSON.stringify({ version, pluginId, frames }));
