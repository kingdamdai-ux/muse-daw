import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { encodeWav } from '../src/audio/render-engine.js';
import { transcribeAudioToMidi } from '../src/audio/analysis/pitch.js';

async function fixture(t, pcm){
  const dir = await mkdtemp(join(tmpdir(), 'muse-yin-'));
  const path = join(dir, 'input.wav'), store = new SessionStore();
  t.after(async () => { await store.dispose(); await rm(dir, { recursive: true, force: true }); });
  const wav = encodeWav({ length: pcm.length, numberOfChannels: 2, sampleRate: 48000, getChannelData: () => pcm });
  await writeFile(path, new Uint8Array(await wav.arrayBuffer()));
  const call = createToolHandler(store, {});
  return { session: store.session, run: args => call('audio_to_midi', { ...args, path }) };
}

test('YIN resolves detuned notes and anti-phase stereo, preview is read only', async t => {
  const tones = [220, 261.63 * 2 ** (22 / 1200), 293.66, 329.63];
  const pcm = Float32Array.from({ length: 48000 }, (_, i) =>
    0.4 * Math.sin(2 * Math.PI * tones[Math.floor(i / 12000)] * i / 48000));
  const { session, run } = await fixture(t, pcm);
  const before = session.getProject();
  const { notes } = await run({ dryRun: true, includeDetune: true });
  assert.deepEqual(notes.map(n => n.pitch), [57, 60, 62, 64]);
  assert.ok(Math.abs(notes[1].detuneCents - 22) <= 3);
  assert.deepEqual(session.getProject(), before);
  assert.deepEqual(transcribeAudioToMidi([pcm, pcm.map(v => -v)], 48000, { allowedPitchClasses: new Set([0]) })
    .map(n => n.pitch), [60,60,60,60]);
  await run({ snapToKey: true });
  assert.equal(session.getProject().tracks.at(-1).clips[0].notes.length, 4);
  session.undo();
  assert.deepEqual(session.getProject(), before);
});

test('percussive sixteenths update the transport groove atomically', async t => {
  const pcm = new Float32Array(48000);
  for (let i = 0; i < 8; i++) pcm.fill(0.5, i * 6000 + i % 2 * 900, i * 6000 + i % 2 * 900 + 480);
  const { session, run } = await fixture(t, pcm);
  const before = session.getProject();
  const { groove } = await run({ mode: 'groove_only', grooveSteps: 4, sourceBpm: 120 });
  assert.ok(groove.steps[1] > 0.1 && Math.abs(groove.steps[0]) < 0.03);
  assert.deepEqual(session.getProject().transport.groove, groove);
  session.undo();
  assert.deepEqual(session.getProject(), before);
});
