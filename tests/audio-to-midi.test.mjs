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
  return { plan: args => call('harmony_plan', { ...args, path }), session: store.session, run: args => call('audio_to_midi', { ...args, path }) };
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

test('polyphonic chord WAV and antiphasic-safe pitch-class inference', async t => {
  const chords = [[50,53,57],[46,50,53],[53,57,60],[48,52,55]];
  const x = Float32Array.from({ length: 384000 }, (_,i) => chords[Math.floor(i/96000)]
    .reduce((s,n) => s + 0.2*Math.sin(2*Math.PI*440*2**((n-69)/12)*i/48000), 0));
  const { session, plan } = await fixture(t,x);
  session.setArrangementStructure({ totalBars: 4, initialBpm: 120 });
  const before = session.getProject();
  const result = await plan({ mode: 'detect_audio', dryRun: true });
  assert.deepEqual(result.chords.map(c => [c.root,c.quality]), [[2,'minor'],[10,'major'],[5,'major'],[0,'major']]);
  session.undo();
  assert.notDeepEqual(session.getProject(), before);
});

test('drum classification and custom groove share one undo', async t => {
  let seed = 1;
  const pcm = Float32Array.from({ length: 48000 }, (_,i) => {
    const s = (i%12000)/48000, hit = Math.floor(i/12000);
    const noise = (seed = seed*16807%2147483647)/2147483647-0.5;
    if (!hit) return 0.7*Math.sin(2*Math.PI*(80-100*s)*s)*Math.exp(-24*s);
    if (hit === 2) return (0.45*Math.sin(400*Math.PI*s)+noise)*Math.exp(-23*s);
    return (noise + 0.4*Math.sin(16000*Math.PI*s))*Math.exp(-(hit===1 ? 92 : 10)*s);
  });
  const { session, run } = await fixture(t,pcm);
  const args = { mode: 'drums', extractGroove: true };
  const before = session.getProject();
  const preview = await run({ ...args, dryRun: true });
  assert.deepEqual(preview.notes.map(n => n.pitch), [36,42,38,46]);
  assert.deepEqual(session.getProject(), before);
  await run(args);
  assert.equal(session.getProject().tracks.at(-1).role, 'rhythm_drums');
  session.undo();
  assert.deepEqual(session.getProject(), before);
});
