import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';
import { encodeWav } from '../../src/audio/render-engine.js';
import { registerSurge } from './register-surge.mjs';

const bar = 3840, bars = 36;
const sections = [['Prelude', 1, 4], ['Verse', 5, 12], ['Lift / Pre-Chorus', 13, 16],
  ['Cathedral Drop', 17, 24], ['Modal Interlude', 25, 28], ['Radiant Finale', 29, 36]]
  .map(([name, startBar, endBar]) => ({ name, startBar, endBar, id: 'section-' + startBar }));
const progression = [[6, 'm9'], [2, 'maj9'], [11, 'm11'], [1, '7b9'],
  [9, 'maj9'], [6, 'm11'], [2, 'add9'], [4, '7sus4']];
const chords = Array.from({ length: bars }, (_, i) => {
  const [root, quality] = progression[i % 4 + (i >= 16 ? 4 : 0)];
  return { root, quality, duration: bar, tick: i * bar };
});

async function hat(path, seed, decay){
  const length = Math.ceil(48000 * decay * 6);
  let last = 0;
  const samples = Float32Array.from({ length }, (_, i) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const noise = seed / 4294967296 - 0.5;
    const value = (noise - last) * Math.exp(-i / (48000 * decay));
    last = noise;
    return value;
  });
  const wav = encodeWav({ length, numberOfChannels: 1, sampleRate: 48000, getChannelData: () => samples }, 'pcm24');
  await writeFile(path, new Uint8Array(await wav.arrayBuffer()));
}

const parts = [
  ['Vault', 'sfz-grand-piano', 'keys', 'choir', -0.22, -14],
  ['Bells', 'synth-arp', 'arp', 'light', 0.26, -18],
  ['Foundation', 'sfz-electric-bass', 'bass', 'pulse', 0, -12],
  ['Procession', 'sfz-acoustic-kit', 'rhythm_drums', 'pulse', 0, -12],
  ['Silver', 'sfz-demo', 'percussion', 'pulse', -0.24, -20],
  ['Pillars', 'sfz-strings-ensemble', 'strings', 'choir', -0.32, -19],
  ['Trumpets', 'sfz-brass-ensemble', 'brass', 'choir', 0.32, -18],
  ['Cantus', 'synth-bright-lead', 'lead', 'light', 0.06, -12],
  ['Halo', 'synth-pad', 'pad', 'light', 0, -16],
  ['Lattice', 'sfz-acoustic-guitar', 'guitar', 'choir', 0.44, -16],
  ['Rose window', 'wasm-fm-keys', 'keys', 'light', -0.4, -18],
];

export async function createLuminousCathedral(call, dir){
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const file = suffix => join(dir, 'Luminous-Cathedral' + suffix);
  await call('project_manage', { action: 'create', title: 'Luminous Cathedral' });
  await call('arrangement_set_structure', { totalBars: bars, initialBpm: 124, sections, chords,
    initialKey: { root: 6, scale: 'dorian' }, modulations: [{ bar: 17, root: 9, scale: 'major' }] });
  const sweep = (targetId, param, values) => call('automation_write', { targetId, param,
    points: sections.map(({ startBar }, i) => ({ tick: (startBar - 1) * bar, value: values[i], interp: i === 2 ? 'bezier' : 'step' })) });
  for (const busId of ['pulse', 'choir', 'light']){
    await call('bus_configure', { busId, kind: 'group', name: busId,
      ...(busId === 'choir' && { inserts: [{ id: 'vault', type: 'stereo-chorus', enabled: true,
        params: { rateHz: 0.4, mixPct: 12 } }] }) });
    await sweep(busId, 'vol', [0.18, 0.52, 0.56, 1, 0.32, 0.95]);
  }
  await sweep('choir', 'fx:vault:mixPct', [10, 12, 18, 28, 16, 24]);
  const ids = [];
  for (const [name, patchId, role, outputBusId, pan, gainDb] of parts){
    const { trackId } = await call('track_configure', { action: 'add', name, role, outputBusId, instrument: { patchId } });
    ids.push(trackId);
    await call('mixer_set_channel', { trackId, pan, gainDb });
  }
  const generate = (index, startBar, endBar, pattern, params) => call('clip_generate',
    { trackId: ids[index], startBar, endBar, pattern, ...params });
  await generate(0, 1, 36, 'chords', { voicing: 'drop2', sustainPedal: true, registerMidi: 62, rhythm: 'strum' });
  await generate(1, 5, 24, 'arpeggio', { direction: 'upDown', rateBeats: 0.5, registerMidi: 71, velocity: 80 });
  await generate(1, 29, 36, 'arpeggio', { direction: 'down', rateBeats: 0.25, registerMidi: 71 });
  for (const [first, last] of [[5, 24], [29, 36]]){
    await generate(2, first, last, 'bassline', { style: 'octave', registerMidi: 36 });
    await generate(3, first, last, 'drums', { style: 'four_on_floor', fillEveryBars: 4 });
    await generate(5, first, last, 'chords', { rhythm: 'offbeat', articulation: 'staccato', voicing: 'shell' });
    await generate(9, first, last, 'chords', { rhythm: 'syncopated', voicing: 'shell', strumTicks: 32, velocity: 78 });
  }
  await generate(8, 1, 36, 'chords', { voicing: 'open', articulation: 'tenuto', registerMidi: 59, velocity: 74 });
  for (const first of [17, 29]){
    await generate(6, first, first + 7, 'chords', { rhythm: 'half', voicing: 'shell', articulation: 'marcato', registerMidi: 64 });
  }
  await generate(10, 1, 4, 'arpeggio', { registerMidi: 72, rateBeats: 1, direction: 'down' });
  await generate(10, 25, 36, 'arpeggio', { registerMidi: 73, rateBeats: 0.5, direction: 'upDown' });

  const zones = [];
  for (const pitch of [42, 46]) for (const seqPosition of [1, 2]){
    const path = file('-hat-' + pitch + '-' + seqPosition + '.wav');
    await hat(path, pitch * 123 + seqPosition, (pitch === 42 ? 0.028 : 0.21) * (0.9 + seqPosition / 14));
    zones.push({ path, rootPitch: pitch, lowPitch: pitch, highPitch: pitch, group: pitch === 42 ? 1 : 2,
      ...(pitch === 46 && { offBy: 1 }), seqLength: 2, seqPosition, oneShot: true });
  }
  await call('sampler_configure', { trackId: ids[4], zones });
  const hats = [], melody = [];
  const phrases = [[68,69,73,76,73], [69,66,64,61,64], [66,69,71,73,76], [68,65,61,59,61],
    [76,80,81,83,85], [81,80,76,73,76], [78,76,74,69,74], [76,74,71,69,76]];
  for (let i = 4; i < bars; i++){
    const peak = i >= 16 && i < 24 || i >= 28;
    if (i < 24 || i >= 28) for (const step of peak ? [2,3,6,7,10,11,14,15] : [2,6,10,14]){
      hats.push({ tick: i * bar + step * 240, pitch: step === 14 ? 46 : 42, duration: 96, velocity: step % 2 ? 65 : 98 });
    }
    if (peak || i >= 8 && i < 16 || i === 27){
      phrases[i % 4 + (i >= 16 ? 4 : 0)].forEach((pitch, j) => melody.push({
        pitch, tick: i * bar + [0,3,6,10,12][j] * 240, duration: [3,2,4,2,3][j] * 240,
        velocity: peak ? 100 : 73, articulation: j === 2 ? 'marcato' : 'legato',
      }));
    }
  }
  for (const [i, notes] of [[4, hats], [7, melody]]){
    await call('clip_write', { trackId: ids[i], startBar: 1, endBar: bars, notes });
  }
  const harmony = await call('harmony_analyze', {});
  const clashes = harmony.findings.filter(f => f.kind === 'avoid_b9');
  if (clashes.length) throw new Error('Short ninth: ' + JSON.stringify(clashes.slice(0, 3)));

  const bounce = await call('track_bounce', { sourceId: ids[0], startBar: 1, endBar: 2,
    targetStartBar: 15, name: 'Reverse nave' });
  await call('audio_clip_write', { trackId: bounce.trackId, assetId: bounce.assetId, startBar: 15,
    durationBeats: 8, reverse: true, warp: true, fadeInSec: 0.2, fadeOutSec: 0.06 });
  await call('mixer_set_channel', { trackId: bounce.trackId, gainDb: -24 });
  await call('bus_configure', { busId: 'cathedral', kind: 'aux', name: 'Cathedral', gainDb: -12,
    inserts: [{ id: 'space', type: 'clap-fx', preset: 'surge-xt-fx', enabled: true, sidechainSourceId: ids[3],
      params: { 'Output Mix': 1, 'Delay Time Left': 0.54, 'Delay Time Right': 0.62 } }] });
  for (const i of [0, 7, 8]) await call('mixer_set_channel', { trackId: ids[i], sends: [{ busId: 'cathedral', gainDb: -12 }] });
  await call('master_set_chain', { gainDb: 0, eq: { enabled: true,
    bands: [{ type: 'lowpass', freqHz: 18000, q: 0.707, gainDb: 0 }] },
    inserts: [{ id: 'warm', type: 'saturator', enabled: true, params: { driveDb: 3, mixPct: 15, bias: 0.04 } }] });
  await sweep('master', 'eq:0:freqHz', [4500, 12000, 5200, 19000, 6600, 19000]);
  await sweep('master', 'fx:warm:mixPct', [8, 12, 14, 22, 10, 18]);
  const mixing = await call('audio_auto_mix', {});
  const mastering = await call('audio_auto_master', { targetLufs: -13, ceilingDbtp: -1 });
  const report = await call('audio_analyze_mix', { includeSections: true, includeStems: true });
  for (const ext of ['.muse.json', '.musepack.zip']) await call('project_manage', { action: 'save', path: file(ext) });
  await writeFile(file('-analysis.json'), JSON.stringify({ ...report, mixing, mastering, harmony }, null, 2));
  for (const [suffix, format, options] of [
    ['.wav', 'wav24_48k'], ['-16bit-dithered.wav', 'wav16', { dither: true }], ['.flac', 'flac24'], ['.mid', 'midi'],
    ['-stems.zip', 'wav24_48k', { stems: true }],
    ['-bus-stems.zip', 'wav24_48k', { stems: true, stemMode: 'buses', includeReturns: true }],
  ]) await call('audio_export', { outputPath: file(suffix), format, ...options });
  return { ...report, harmony };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href){
  const local = await mkdtemp(join(tmpdir(), 'muse-cathedral-'));
  const store = new SessionStore();
  let backend;
  try {
    backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
    const report = await createLuminousCathedral(createToolHandler(store, backend), resolve(process.argv[2] ?? '.tmp/Luminous-Cathedral'));
    console.table(report.sections, ['name', 'integratedLufs', 'truePeakDbtp']);
    console.log(report.master.integratedLufs, report.master.truePeakDbtp, backend.cacheStats());
  } finally {
    await store.dispose();
    await backend?.dispose();
    await rm(local, { recursive: true, force: true });
  }
}
