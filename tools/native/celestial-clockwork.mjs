import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';
import { registerSurge } from './register-surge.mjs';

const tick = bar => (bar - 1) * 3840 - Math.min(8, Math.max(0, bar - 25)) * 480;
const sections = [['Escapement', 1, 4], ['Orbit', 5, 12], ['Lift', 13, 16],
  ['Celestial Chorus', 17, 24], ['Clockwork Bridge', 25, 32], ['Grand Finale', 33, 40]]
  .map(([name, startBar, endBar]) => ({ name, startBar, endBar, id: 'section-' + startBar }));
const progression = [[9, 'm9'], [5, 'maj9'], [0, 'add9'], [7, '7sus4'],
  [2, 'm11'], [9, 'm7'], [5, 'maj7'], [7, 'major']];
const chords = Array.from({ length: 40 }, (_, i) => {
  const [root, quality] = progression[i % 8];
  return { root, quality, tick: tick(i + 1), duration: tick(i + 2) - tick(i + 1) };
});
const groove = { enabled: true, template: 'swing-54', amountPct: 60 };
const parts = [
  ['Ivory', 'sfz-grand-piano', 'keys', 'ensemble', -0.22, -14],
  ['Gears', 'synth-arp', 'arp', 'synths', 0.25, -18],
  ['Pendulum', 'sfz-electric-bass', 'bass', 'drums', 0, -12],
  ['Escapement', 'sfz-acoustic-kit', 'rhythm_drums', 'drums', 0, -12],
  ['Orbit', 'synth-lead', 'lead', 'synths', 0, -14],
  ['Chimes', 'wasm-fm-keys', 'keys', 'ensemble', -0.3, -18],
  ['Horizon', 'sfz-strings-ensemble', 'strings', 'ensemble', 0.18, -18],
  ['Corona', 'sfz-brass-ensemble', 'brass', 'ensemble', 0.33, -19],
  ['Nebula', 'synth-pad', 'pad', 'synths', 0, -16],
  ['Filigree', 'sfz-acoustic-guitar', 'guitar', 'ensemble', 0.4, -18],
];

export async function createCelestialClockwork(call, dir){
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const file = suffix => join(dir, 'Celestial-Clockwork' + suffix);
  await call('project_manage', { action: 'create', title: 'Celestial Clockwork' });
  await call('arrangement_set_structure', { totalBars: 32, initialBpm: 126, initialKey: { root: 9, scale: 'minor' },
    sections: [...sections.slice(0, 4), { ...sections[5], startBar: 25, endBar: 32 }],
    tempoMap: [{ tick: tick(25), bpm: 130, curve: 'step' }] });
  await call('arrangement_edit', { action: 'insert_bars', startBar: 25, barCount: 8 });
  await call('arrangement_set_structure', { sections, chords,
    timeSignatures: [{ bar: 25, numerator: 7, denominator: 8 }, { bar: 33, numerator: 4, denominator: 4 }],
    tempoMap: [{ tick: tick(25), bpm: 126, curve: 'linear' }, { tick: tick(33), bpm: 130, curve: 'step' }] });
  const sweep = (targetId, param, values) => call('automation_write', { targetId, param,
    points: sections.map(({ startBar }, i) => ({ tick: tick(startBar), value: values[i], interp: i === 2 ? 'linear' : 'step' })) });
  for (const busId of ['drums', 'ensemble', 'synths']){
    const inserts = busId === 'drums' ? [{ id: 'guard', type: 'bus-limiter', enabled: true,
      params: { thresholdDb: -5, ceilingDb: -2, softClipPct: 20 } }] :
      busId === 'synths' ? [{ id: 'width', type: 'stereo-imager', enabled: true,
        params: { crossoverHz: 150, lowWidthPct: 0, highWidthPct: 112 } }] : [];
    await call('bus_configure', { busId, kind: 'group', name: busId, inserts });
    await sweep(busId, 'vol', [0.17, 0.55, 0.6, 0.94, 0.44, 1]);
  }
  const ids = [];
  for (const [name, patchId, role, outputBusId, pan, gainDb] of parts){
    const { trackId } = await call('track_configure', { action: 'add', name, role, outputBusId, instrument: { patchId },
      ...(['bass','rhythm_drums','arp'].includes(role) && { groove }) });
    ids.push(trackId);
    await call('mixer_set_channel', { trackId, pan, gainDb });
  }
  const generate = (index, startBar, endBar, pattern, params) => call('clip_generate',
    { trackId: ids[index], startBar, endBar, pattern, ...params });
  await generate(0, 1, 40, 'chords', { voicing: 'drop2', sustainPedal: true, rhythm: 'strum' });
  await generate(1, 5, 40, 'arpeggio', { direction: 'upDown', rateBeats: 0.5, registerMidi: 71, velocity: 80 });
  await generate(2, 5, 40, 'bassline', { style: 'octave', registerMidi: 36 });
  await generate(3, 5, 12, 'drums', { style: 'breakbeat' });
  for (const start of [17, 33]){
    await generate(3, start, start + 7, 'drums', { style: 'four_on_floor', fillEveryBars: 4 });
    await generate(7, start, start + 7, 'chords', { voicing: 'shell', rhythm: 'offbeat', articulation: 'marcato' });
    await generate(9, start, start + 7, 'chords', { voicing: 'shell', rhythm: 'syncopated', velocity: 80 });
  }
  await generate(4, 5, 40, 'melody', { registerMidi: 73, seed: 73, contour: 'wave', density: 0.61 });
  await generate(5, 5, 40, 'countermelody', { registerMidi: 66, seed: 98, referenceTrackId: ids[4], density: 0.85 });
  await generate(6, 1, 40, 'chords', { voicing: 'open', velocity: 72, registerMidi: 60 });
  await generate(8, 1, 40, 'chords', { voicing: 'open', velocity: 78, registerMidi: 62 });
  const pad = { trackId: ids[8], startBar: 1, endBar: 40 };
  const { notes } = await call('clip_read', pad);
  await call('clip_write', { ...pad, notes: notes.map((n, i) => notes[i + 1]?.tick === n.tick ? n :
    { ...n, pan: i % 2 ? -0.35 : 0.35, brightness: 0.62, pressure: 0.25, glideCents: i % 2 ? -38 : 45 }) });
  await sweep(ids[8], 'synth:Global Volume', [0.52, 0.58, 0.56, 0.69, 0.53, 0.72]);
  const bounce = await call('track_bounce', { sourceId: ids[3], startBar: 5, endBar: 5, targetStartBar: 13, name: 'Drum print' });
  const cuts = { assetId: bounce.assetId, mode: 'grid', sourceBpm: 126, sliceBeats: 0.5 };
  const sampler = await call('audio_slice', { ...cuts, target: 'sampler', startBar: 25, writeMidiPattern: false });
  await call('track_configure', { action: 'update', trackId: sampler.trackId, name: 'Seven teeth', role: 'percussion', groove, outputBusId: 'drums' });
  const hits = [];
  for (let bar = 25; bar <= 32; bar++){
    const order = bar % 2 ? [0, 1, 2, 0, 5, 6, 7] : [0, 3, 2, 4, 1, 6, 2];
    order.forEach((slice, i) => hits.push({ pitch: 36 + slice, tick: tick(bar) + i * 480, velocity: i % 2 ? 78 : 106, duration: 96 }));
  }
  await call('clip_write', { trackId: sampler.trackId, startBar: 25, endBar: 32, notes: hits });
  const fill = await call('audio_slice', { ...cuts, target: 'timeline', startBar: 16, sliceBeats: 0.25 });
  await call('track_configure', { action: 'update', trackId: fill.trackId, name: 'Glitch fill' });
  // Stutter the snare in the last beat before the chorus, alternating pitch.
  for (let i = 0; i < 4; i++){
    await call('audio_clip_write', { trackId: fill.trackId, assetId: bounce.assetId, startBar: 16, beat: 4 + i / 4,
      audioOffsetSec: fill.slices[4].startSec, durationBeats: 0.25, pitchCents: i % 2 ? 500 : 0,
      fadeInSec: 0.002, fadeOutSec: 0.004 });
  }
  for (const trackId of [bounce.trackId, sampler.trackId, fill.trackId]) {
    await call('mixer_set_channel', { trackId, gainDb: -10 });
  }
  const harmony = await call('harmony_analyze', {});
  const clashes = harmony.findings.filter(f => f.kind === 'avoid_b9');
  if (clashes.length) throw new Error(JSON.stringify(clashes.slice(0, 3)));
  await call('bus_configure', { busId: 'sky', kind: 'aux', name: 'Sky', gainDb: -16,
    inserts: [{ id: 'space', type: 'clap-fx', preset: 'surge-xt-fx', enabled: true,
      params: { 'Output Mix': 1, 'Delay Time Left': 0.54, 'Delay Time Right': 0.62 } }] });
  for (const i of [0, 4, 8]) await call('mixer_set_channel', { trackId: ids[i], sends: [{ busId: 'sky', gainDb: -14 }] });
  const mixing = await call('audio_auto_mix', { autoMonoBass: true });
  const mastering = await call('audio_auto_master', { targetLufs: -13, ceilingDbtp: -1 });
  const report = await call('audio_analyze_mix', { includeSections: true, includeBarMetrics: true, includeStems: true });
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
  const local = await mkdtemp(join(tmpdir(), 'muse-clockwork-'));
  const store = new SessionStore();
  let backend;
  try {
    backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
    const report = await createCelestialClockwork(createToolHandler(store, backend), resolve(process.argv[2] ?? '.tmp/Celestial-Clockwork'));
    console.table(report.sections, ['name', 'integratedLufs', 'truePeakDbtp']);
    console.log(report.master.integratedLufs, report.master.truePeakDbtp, backend.cacheStats());
  } finally {
    await store.dispose();
    await backend?.dispose();
    await rm(local, { recursive: true, force: true });
  }
}
