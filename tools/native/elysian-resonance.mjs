import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';
import { registerSurge } from './register-surge.mjs';

const tick = bar => (bar - 1) * 3840 + Math.max(0, Math.min(8, bar - 25)) * 960 - Math.max(0, Math.min(8, bar - 33)) * 480;
const sections = [
  ['Mist', 1, 4], ['Pulse', 5, 12], ['Veil', 13, 16], ['Sanctuary', 17, 24],
  ['Quintet', 25, 32], ['Labyrinth', 33, 40], ['Threshold', 41, 42], ['Resonance', 43, 56],
].map(([name, startBar, endBar]) => ({ name, startBar, endBar, id: 'section-' + startBar }));
const groove = { enabled: true, template: 'swing-54', amountPct: 55 };
const parts = [
  ['Ivory', 'sfz-grand-piano', 'keys', 'ensemble', -0.2, -14],
  ['Astrolabe', 'synth-arp', 'arp', 'synths', 0.24, -18],
  ['Anchor', 'sfz-electric-bass', 'bass', 'drums-master', 0, -12],
  ['Chronometer', 'sfz-acoustic-kit', 'rhythm_drums', 'drums-core', 0, -12],
  ['Polyrhythm', 'drum-kit', 'rhythm_drums', 'drums-top', -0.18, -17],
  ['Solstice', 'synth-lead', 'lead', 'synths', 0, -14],
  ['Prism', 'wasm-fm-keys', 'keys', 'ensemble', -0.3, -18],
  ['Aether', 'sfz-strings-ensemble', 'strings', 'strings', 0.18, -18],
  ['Herald', 'sfz-brass-ensemble', 'brass', 'brass', 0.33, -19],
  ['Halo', 'synth-pad', 'pad', 'synths', 0, -16],
  ['Loom', 'sfz-acoustic-guitar', 'guitar', 'ensemble', 0.38, -18],
];

export async function createElysianResonance(call, dir) {
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const file = suffix => join(dir, 'Elysian-Resonance' + suffix);
  await call('project_manage', { action: 'create', title: 'Elysian Resonance' });
  await call('arrangement_set_structure', {
    totalBars: 56, initialBpm: 118, initialKey: { root: 5, scale: 'minor' }, sections,
    modulations: [
      { bar: 17, root: 8, scale: 'lydian' },
      { bar: 33, root: 1, scale: 'major' },
      { bar: 43, root: 5, scale: 'major' },
    ],
    timeSignatures: [
      { bar: 25, numerator: 5, denominator: 4 },
      { bar: 33, numerator: 7, denominator: 8 },
      { bar: 41, numerator: 4, denominator: 4 },
    ],
    tempoMap: [
      { tick: tick(25), bpm: 118, curve: 'linear' },
      { tick: tick(41), bpm: 126, curve: 'step' },
    ],
  });
  const chords = [];
  for (let bar = 1; bar <= 56; bar++) {
    const cycle = bar < 17 ? [[5, 'm7'], [1, 'maj7'], [8, 'maj7'], [3, '7']]
      : bar < 33 ? [[8, 'maj7'], [10, '7'], [0, 'm7'], [5, 'm7']]
      : bar < 43 ? [[1, 'maj7'], [8, '7'], [10, 'm7'], [6, 'maj7']]
      : [[5, 'maj7'], [0, '7'], [2, 'm7'], [10, 'maj7']];
    const [root, quality] = bar === 41 ? [1, 'maj7'] : bar === 56 ? [5, 'major'] : cycle[(bar - 1) % 4];
    chords.push({ tick: tick(bar), duration: tick(bar + 1) - tick(bar), root, quality });
  }
  await call('arrangement_set_structure', { chords });

  const fx = (type, params = {}) => ({ id: type, type, enabled: true, params });
  const sweep = (targetId, param, values) => call('automation_write', {
    targetId, param,
    points: sections.map(({ startBar }, i) => ({ tick: tick(startBar), value: values[i], interp: i === 2 || i === 6 ? 'linear' : 'step' })),
  });
  for (const busId of ['drums-master', 'ensemble', 'synths']) {
    const inserts = busId === 'drums-master' ? [fx('bus-limiter', { thresholdDb: -5, ceilingDb: -2, softClipPct: 20 })]
      : busId === 'synths' ? [fx('stereo-imager', { crossoverHz: 150, lowWidthPct: 0, highWidthPct: 112 })] : [];
    await call('bus_configure', { busId, kind: 'group', name: busId, inserts });
    await sweep(busId, 'vol', [0.08, 0.56, 0.62, 0.92, 0.52, 0.68, 0.76, 1]);
  }
  for (const [busId, outputBusId] of [
    ['drums-core', 'drums-master'], ['drums-top', 'drums-master'],
    ['orchestra', 'ensemble'], ['strings', 'orchestra'], ['brass', 'orchestra'], ['vocals', 'ensemble'],
  ]) await call('bus_configure', { busId, outputBusId, kind: 'group' });

  const ids = [];
  for (const [name, patchId, role, outputBusId, pan, gainDb] of parts) {
    const { trackId } = await call('track_configure', {
      action: 'add', name, role, outputBusId, instrument: { patchId },
      ...(['bass', 'rhythm_drums', 'arp'].includes(role) && { groove }),
    });
    ids.push(trackId);
    await call('mixer_set_channel', { trackId, pan, gainDb });
  }
  const generate = (index, startBar, endBar, pattern, params = {}) =>
    call('clip_generate', { trackId: ids[index], startBar, endBar, pattern, ...params });

  await generate(0, 1, 56, 'chords', { voicing: 'drop2', sustainPedal: true, rhythm: 'strum' });
  for (const [start, end] of [[5, 24], [43, 56]]) {
    await generate(1, start, end, 'arpeggio', { direction: 'upDown', rateBeats: 0.5, registerMidi: 70, velocity: 80 });
  }
  await generate(1, 25, 40, 'euclidean', { pulses: 5, steps: 8, rotation: 1, registerMidi: 68, velocity: 82 });
  await generate(2, 5, 56, 'bassline', { style: 'octave', registerMidi: 36 });

  await generate(3, 5, 12, 'drums', { style: 'dnb', fillEveryBars: 4, fillStyle: 'tom_cascade' });
  await generate(3, 17, 24, 'drums', { style: 'four_on_floor', fillEveryBars: 4, fillStyle: 'syncopated_kick' });
  await generate(3, 25, 32, 'drums', { style: 'jazz_ride', fillEveryBars: 4, fillStyle: 'tom_cascade' });
  await generate(3, 33, 40, 'drums', { style: 'cinematic_taiko', fillEveryBars: 4, fillStyle: 'snare_roll' });
  await generate(3, 41, 42, 'transition', { transitionKind: 'snare_buildup' });
  await generate(3, 43, 56, 'drums', { style: 'four_on_floor', fillEveryBars: 4, fillStyle: 'tom_cascade' });
  await generate(3, 43, 43, 'transition', { transitionKind: 'crash_impact', mode: 'merge' });
  await generate(4, 25, 40, 'euclidean', { pulses: 5, steps: 12, rotation: 2, registerMidi: 42, accentPct: 28, velocity: 76 });

  await call('clip_write', {
    trackId: ids[5], startBar: 5, endBar: 5,
    notes: [65, 72, 68, 67, 65].map((pitch, i) => ({
      pitch, tick: tick(5) + [0, 720, 1440, 2160, 2880][i], duration: 560, velocity: 106 - i * 5,
    })),
  });
  for (const [startBar, endBar, variation] of [[6, 24, 'sequence'], [25, 40, 'call_response'], [43, 56, 'embellish']]) {
    await generate(5, startBar, endBar, 'motif_develop', { referenceTrackId: ids[5], motifStartBar: 5, variation });
  }
  await generate(5, 42, 42, 'transition', { transitionKind: 'harmonic_pickup', registerMidi: 69 });

  await generate(6, 5, 56, 'countermelody', { registerMidi: 66, seed: 77, referenceTrackId: ids[5], density: 0.82 });
  await generate(7, 5, 56, 'ostinato', { articulation: 'staccato', velocity: 78, registerMidi: 60 });
  for (const [start, end] of [[17, 24], [43, 56]]) {
    await generate(8, start, end, 'chords', { voicing: 'quartal', rhythm: 'offbeat', articulation: 'marcato' });
    await call('clip_transform', { trackId: ids[8], startBar: start, endBar: end, avoidClashes: true });
    await generate(10, start, end, 'chords', { voicing: 'shell', rhythm: 'syncopated', velocity: 80 });
  }
  for (const [start, end] of [[1, 40], [43, 56]]) {
    await generate(9, start, end, 'chords', { voicing: 'spread', velocity: 76, registerMidi: 61 });
  }
  await generate(9, 41, 41, 'transition', { transitionKind: 'riser_swell', registerMidi: 61 });
  const pad = { trackId: ids[9], startBar: 1, endBar: 40 };
  const { notes } = await call('clip_read', pad);
  await call('clip_write', {
    ...pad,
    notes: notes.map((n, i) => notes[i + 1]?.tick === n.tick ? n
      : { ...n, pan: i % 2 ? -0.35 : 0.35, brightness: 0.64, pressure: 0.28, glideCents: i % 2 ? -34 : 42 }),
  });

  const { sounds } = await call('catalog_search_sounds', { patchId: 'synth-pad', paramQuery: 'global volume' });
  const control = sounds[0]?.synthParameters.find(p => !p.stepped);
  if (!control) throw new Error('Register Surge XT with named volume controls');
  await call('automation_write', {
    targetId: ids[9], param: control.param,
    generator: { startBar: 33, endBar: 40, shape: 'exp_rise', minValue: 0.45, maxValue: 0.74 },
  });
  await call('automation_write', {
    targetId: ids[1], param: 'pan',
    generator: { startBar: 25, endBar: 40, shape: 'sine', rateBeats: 4, minValue: -0.6, maxValue: 0.6 },
  });

  await call('bus_configure', {
    busId: 'synths', inserts: [
      fx('stereo-imager', { crossoverHz: 150, lowWidthPct: 0, highWidthPct: 112 }),
      { ...fx('multiband-compressor', { lowThresholdDb: -34, midThresholdDb: 0, highThresholdDb: 0 }), sidechainSourceId: ids[3] },
    ],
  });
  await call('mixer_set_channel', { trackId: ids[5], inserts: [fx('dynamic-eq', { frequencyHz: 2400, maxBoostDb: 3, thresholdDb: -36 })] });
  await call('mixer_set_channel', { trackId: ids[6], inserts: [fx('stereo-flanger', { mixPct: 26, feedbackPct: 48 })] });

  // Bounce the lead across the bar-17 modulation, restore it, add a formant-preserved double, and build a 3-part choir.
  const take = await call('track_bounce', { sourceId: ids[5], startBar: 15, endBar: 20, targetStartBar: 15, mode: 'dry', name: 'Cantus Raw' });
  const restoration = await call('audio_clean', { trackId: take.trackId, removeDc: true, highpassHz: 45, declick: true, denoiseDb: 6 });
  await call('mixer_set_channel', { trackId: take.trackId, mute: true });
  const cleanedClip = restoration.clips[0];
  const doubleTrack = await call('track_configure', { action: 'add', name: 'Cantus Formant', kind: 'audio', role: 'vocal', outputBusId: 'vocals' });
  await call('audio_clip_write', {
    trackId: doubleTrack.trackId, assetId: cleanedClip.assetId, startBar: 15,
    pitchCents: 0, formantCents: 120, preserveFormants: true, gainDb: -6, fadeInSec: 0.03, fadeOutSec: 0.08, fadeShape: 'equal_power',
  });
  await call('mixer_set_channel', { trackId: doubleTrack.trackId, gainDb: -16, pan: 0.12 });
  const harmonies = await call('audio_harmonize', {
    sourceTrackId: take.trackId, startBar: 15, endBar: 20, voicing: 'triad', avoidClashes: true,
    outputBusId: 'vocals', namePrefix: 'Seraph',
  });

  const impulse = await call('ir_configure', {
    busId: 'cathedral-ir', name: 'Elysian Nave', space: 'cathedral', decaySec: 3.4, preDelayMs: 28, gainDb: -18,
  });
  await call('bus_configure', {
    busId: 'shimmer', name: 'Aether Shimmer', kind: 'aux', gainDb: -21,
    inserts: [fx('shimmer-reverb', { decaySec: 3.2, shimmerPct: 48, pitchSemitones: 12 })],
  });
  await call('bus_configure', {
    busId: 'tape', name: 'Polar Echoes', kind: 'aux', gainDb: -10, inserts: [
      fx('stereo-delay', { timeMs: 381, mixPct: 100, feedbackPct: 40 }),
      fx('saturator'),
      { ...fx('vca-compressor', { thresholdDb: -32, ratio: 5 }), sidechainSourceId: ids[5] },
    ],
  });
  await call('bus_configure', {
    busId: 'sky', kind: 'aux', name: 'Sky', gainDb: -16,
    inserts: [{ id: 'space', type: 'clap-fx', preset: 'surge-xt-fx', enabled: true, params: { 'Output Mix': 1, 'FX Type': 0.04 } }],
  });

  for (const { trackId } of harmonies.tracks) {
    await call('mixer_set_channel', {
      trackId, gainDb: -17,
      inserts: [fx('stereo-flanger', { mixPct: 18 })],
      sends: [{ busId: impulse.busId, gainDb: -11 }, { busId: 'shimmer', gainDb: -13 }],
    });
  }
  await call('bus_configure', { busId: 'ensemble', sends: [{ busId: impulse.busId, gainDb: -14 }, { busId: 'sky', gainDb: -15 }] });
  await call('bus_configure', { busId: 'synths', sends: [{ busId: 'sky', gainDb: -14 }, { busId: 'tape', gainDb: -15 }, { busId: 'shimmer', gainDb: -16 }] });
  await call('automation_write', {
    targetId: 'synths', param: 'send:tape',
    generator: { startBar: 33, endBar: 40, shape: 'exp_rise', minValue: 0.08, maxValue: 0.42 },
  });

  const harmony = await call('harmony_analyze', {});
  const clashes = harmony.findings.filter(f => f.kind === 'avoid_b9');
  if (clashes.length) throw new Error(JSON.stringify(clashes.slice(0, 3)));

  const mixing = await call('audio_auto_mix', { autoMonoBass: true, autoDeEss: true, autoSectionRide: true });
  const mastering = await call('audio_auto_master', { profile: 'streaming', warmthPct: 22 });
  const report = await call('audio_analyze_mix', { includeDelivery: true, includeSections: true, includeBarMetrics: true, includeStems: true });

  for (const ext of ['.muse.json', '.musepack.zip']) await call('project_manage', { action: 'save', path: file(ext) });
  const result = { ...report, mixing, mastering, harmony, restoration, harmonies, impulse };
  await writeFile(file('-analysis.json'), JSON.stringify(result, null, 2));
  for (const [suffix, format, options] of [
    ['.wav', 'wav24_48k'], ['-16bit-dithered.wav', 'wav16', { dither: true }], ['.flac', 'flac24'], ['.mid', 'midi'],
    ['-stems.zip', 'wav24_48k', { stems: true }],
    ['-bus-stems.zip', 'wav24_48k', { stems: true, stemMode: 'buses', includeReturns: true }],
  ]) await call('audio_export', { outputPath: file(suffix), format, ...options });
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const local = await mkdtemp(join(tmpdir(), 'muse-elysian-')), store = new SessionStore();
  let backend;
  try {
    backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
    const report = await createElysianResonance(createToolHandler(store, backend), resolve(process.argv[2] ?? '.tmp/Elysian-Resonance'));
    console.table(report.sections, ['name', 'integratedLufs', 'truePeakDbtp']);
    console.log(report.master.integratedLufs, report.master.truePeakDbtp, backend.cacheStats());
  } finally {
    await store.dispose();
    await backend?.dispose();
    await rm(local, { recursive: true, force: true });
  }
}
