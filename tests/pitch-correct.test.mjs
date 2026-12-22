import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { encodeWav } from '../src/audio/render-engine.js';
import { correctAudioChannels, measurePitchDeviation } from '../src/audio/dsp/pitch-correct.js';

test('PSOLA preserves consonants and stereo and changes the session only on apply', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-vocal-'));
  const path = join(dir, 'voice.wav'), store = new SessionStore();
  t.after(async () => { await store.dispose(); await rm(dir, { recursive: true, force: true }); });
  const call = createToolHandler(store, {});
  let seed = 1;
  const pcm = Float32Array.from({ length: 96000 }, (_, i) => i > 42000 && i < 54000
    ? (seed = seed*16807%2147483647)/2147483647 - 0.5
    : 0.45*Math.sin(2*Math.PI*220*2**((i<48000 ? 38 : -42)/1200)*i/48000));
  const args = { strengthPct: 100, retuneSpeedMs: 5, followProjectKey: false };
  const [a,b] = correctAudioChannels([pcm,pcm.map(v => -v)],48000,args);
  assert.equal(a.length,pcm.length);
  assert.deepEqual(a.slice(43000,53000),pcm.slice(43000,53000));
  assert.ok(a.every((v,i) => v === -b[i]));
  assert.ok(measurePitchDeviation([a],48000).meanAbsCents < 6);
  const wav = encodeWav({ length: pcm.length, numberOfChannels: 2, sampleRate: 48000, getChannelData: () => pcm });
  await writeFile(path, new Uint8Array(await wav.arrayBuffer()));
  const { trackId } = await call('track_configure', { action: 'add', kind: 'audio' });
  await call('audio_clip_write', { trackId, path, startBar: 1 });
  const before = store.session.getProject();
  const result = await call('audio_pitch_correct', { ...args, trackId, dryRun: true });
  assert.ok(result.meanAbsCentsBefore > 30 && result.meanAbsCentsAfter < 6, JSON.stringify(result));
  assert.deepEqual(store.session.getProject(),before);
  assert.deepEqual(await call('audio_pitch_correct', { ...args, trackId }),result);
  store.session.undo();
  assert.deepEqual(store.session.getProject(),before);
});
