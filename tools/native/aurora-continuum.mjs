import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';
import { registerSurge } from './register-surge.mjs';

const tick = bar => (bar - 1) * 3840 + Math.min(8, Math.max(0, bar - 29)) * 960;
const sections = [['Polar Dawn', 1, 4], ['Green Veil', 5, 12], ['Refraction', 13, 16],
  ['Solar Wind', 17, 28], ['Aurora Drift', 29, 36], ['Continuum Finale', 37, 44]]
  .map(([name, startBar, endBar]) => ({ name, startBar, endBar, id: 'section-' + startBar }));
const chords = Array.from({ length: 44 }, (_, i) => {
  const progression = i < 16 ? [2, 2, 7, 0] : i < 36 ? [5, 7, 9, 0] : [2, 10, 5, 0];
  const root = progression[i % 4], quality = [2,9].includes(root) ? 'minor' : 'major';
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

export async function createAuroraContinuum(call, dir){
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const file = suffix => join(dir, 'Aurora-Continuum' + suffix);
  await call('project_manage', { action: 'create', title: 'Aurora Continuum' });
  await call('arrangement_set_structure', { totalBars: 44, initialBpm: 122, initialKey: { root: 2, scale: 'dorian' },
    sections, chords, modulations: [{ bar: 17, root: 5, scale: 'lydian' }, { bar: 37, root: 2, scale: 'minor' }],
    timeSignatures: [{ bar: 29, numerator: 5, denominator: 4 }, { bar: 37, numerator: 4, denominator: 4 }],
    tempoMap: [{ tick: tick(37), bpm: 128, curve: 'step' }] });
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
  await generate(0, 1, 44, 'chords', { voicing: 'drop2', sustainPedal: true, rhythm: 'strum' });
  await generate(1, 5, 44, 'arpeggio', { direction: 'upDown', rateBeats: 0.5, registerMidi: 71, velocity: 80 });
  await generate(2, 5, 44, 'bassline', { style: 'octave', registerMidi: 36 });
  await generate(3, 5, 12, 'drums', { style: 'breakbeat' });
  for (const start of [17, 37]){
    await generate(3, start, start + 7, 'drums', { style: 'four_on_floor', fillEveryBars: 4 });
    await generate(7, start, start + 7, 'chords', { voicing: 'shell', rhythm: 'offbeat', articulation: 'marcato' });
    await generate(9, start, start + 7, 'chords', { voicing: 'shell', rhythm: 'syncopated', velocity: 80 });
  }
  await generate(4, 5, 44, 'melody', { registerMidi: 73, seed: 73, contour: 'wave', density: 0.61 });
  await generate(5, 5, 44, 'countermelody', { registerMidi: 66, seed: 98, referenceTrackId: ids[4], density: 0.85 });
  await generate(6, 1, 44, 'chords', { voicing: 'open', velocity: 72, registerMidi: 60 });
  await generate(8, 1, 44, 'chords', { voicing: 'open', velocity: 78, registerMidi: 62 });
  const pad = { trackId: ids[8], startBar: 1, endBar: 44 };
  const { notes } = await call('clip_read', pad);
  await call('clip_write', { ...pad, notes: notes.map((n, i) => notes[i + 1]?.tick === n.tick ? n :
    { ...n, pan: i % 2 ? -0.35 : 0.35, brightness: 0.62, pressure: 0.25, glideCents: i % 2 ? -38 : 45 }) });
  const { sounds } = await call('catalog_search_sounds', { patchId: 'synth-pad', paramQuery: 'global volume' });
  const control = sounds[0]?.synthParameters.find(p => !p.stepped);
  if (!control) throw new Error('Register Surge XT with named volume controls');
  await sweep(ids[8], control.param, [0.52, 0.58, 0.56, 0.69, 0.53, 0.72]);

  // Play three variations through the same voice, preserving each recording before the next pass.
  const voice = await call('track_configure', { action: 'add', name: 'Drift solo', role: 'lead', instrument: { patchId: 'basic-sine' } });
  const segments = [];
  for (let pass = 0; pass < 3; pass++){
    const notes = [];
    for (let bar = 29; bar <= 32; bar++){
      const root = chords[bar - 1].root + 60, third = bar === 31 ? 3 : 4;
      const motif = [[0, third, 7, 12, 7], [12, 7, third, 7, 12], [7, third, 0, 7, third]][pass];
      motif.forEach((n, i) => notes.push({ tick: tick(bar) + i * 960 + (i % 2 ? 274 : 0),
        pitch: root + n, duration: 470 + 60 * pass, velocity: 88 + (i * 13 + pass * 7) % 31 }));
    }
    await call('clip_write', { trackId: voice.trackId, startBar: 29, endBar: 32, notes });
    const take = await call('track_bounce', { sourceId: voice.trackId, startBar: 29, endBar: 32,
      name: 'Drift take ' + (pass + 1), muteSource: pass === 2 });
    segments.push({ sourceTrackId: take.trackId, startBar: 29 + pass, endBar: 29 + pass });
    if (!pass){
      const layer = await call('audio_to_midi', { assetId: take.assetId, patchId: 'wasm-fm-keys', startBar: 29,
        name: 'Reflected light', includeDetune: true, extractGroove: true, applyGrooveTrackIds: [ids[1], ids[3]] });
      await call('track_configure', { action: 'update', trackId: layer.trackId, role: 'keys', outputBusId: 'ensemble' });
    }
  }
  const comp = await call('track_comp', { segments, name: 'Drift composite', crossfadeMs: 25, fadeShape: 'equal_power', muteSources: true });
  await call('track_configure', { action: 'update', trackId: comp.trackId, role: 'lead', outputBusId: 'synths' });
  await call('bus_configure', { busId: 'tape', name: 'Polar echoes', kind: 'aux', gainDb: -9, inserts: [
    { id: 'echo', type: 'stereo-delay', enabled: true, params: { timeMs: 369, mixPct: 100, feedbackPct: 42 } },
    { id: 'warm', type: 'saturator', enabled: true },
    { id: 'key', type: 'vca-compressor', sidechainSourceId: ids[4], enabled: true, params: { thresholdDb: -32, ratio: 5 } },
  ] });
  const harmony = await call('harmony_analyze', {});
  const clashes = harmony.findings.filter(f => f.kind === 'avoid_b9');
  if (clashes.length) throw new Error(JSON.stringify(clashes.slice(0, 3)));
  // Surge XT Effects 1.3.4 reports Reverb 1 at normalized FX Type 0.04.
  await call('bus_configure', { busId: 'sky', kind: 'aux', name: 'Sky', gainDb: -16,
    inserts: [{ id: 'space', type: 'clap-fx', preset: 'surge-xt-fx', enabled: true,
      params: { 'Output Mix': 1, 'FX Type': 0.04 } }] });
  for (const i of [0, 4, 8]) await call('mixer_set_channel', { trackId: ids[i], sends: [{ busId: 'sky', gainDb: -14 }, { busId: 'tape', gainDb: -10 }] });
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
  const local = await mkdtemp(join(tmpdir(), 'muse-aurora-'));
  const store = new SessionStore();
  let backend;
  try {
    backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
    const report = await createAuroraContinuum(createToolHandler(store, backend), resolve(process.argv[2] ?? '.tmp/Aurora-Continuum'));
    console.table(report.sections, ['name', 'integratedLufs', 'truePeakDbtp']);
    console.log(report.master.integratedLufs, report.master.truePeakDbtp, backend.cacheStats());
  } finally {
    await store.dispose();
    await backend?.dispose();
    await rm(local, { recursive: true, force: true });
  }
}
