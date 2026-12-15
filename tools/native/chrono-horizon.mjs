import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';
import { registerSurge } from './register-surge.mjs';

const bars = 24, bpm = 124, measure = 3840;
const sections = [
  ['Intro', 1, 4],
  ['Verse', 5, 12],
  ['Build', 13, 16],
  ['Chorus', 17, 22],
  ['Outro', 23, 24],
].map(([name, startBar, endBar]) => ({ id: name.toLowerCase(), name, startBar, endBar }));

// D minor / F major progression. All voicings stay inside every SFZ pack's recorded range (40..72).
const changes = {
  d: [38, 'min9', [53, 57, 60, 64]],
  b: [34, 'maj7', [53, 58, 62, 65]],
  c: [36, '7', [55, 58, 60, 64]],
  a: [33, 'min7', [55, 57, 60, 64]],
  g: [31, 'min9', [53, 55, 58, 62]],
  f: [41, 'maj7', [53, 57, 60, 65]],
};
const form = 'dbca dbca dbcf gbca bcdg dbdd'.replaceAll(' ', '');
const hook = [
  [[0, 3, 74], [3, 2, 72], [6, 4, 69], [11, 2, 72], [14, 2, 74]],
  [[0, 4, 77], [5, 2, 76], [8, 4, 74], [13, 3, 72]],
  [[0, 3, 76], [4, 2, 79], [7, 4, 77], [12, 3, 74]],
  [[0, 5, 72], [6, 3, 69], [10, 3, 67], [14, 2, 69]],
];

const kitBalance = {
  kick: { gainDb: 1.8, pan: 0 },
  snare: { gainDb: 1.2, pan: -0.04 },
  'closed-hihat': { gainDb: -2.6, pan: 0.36 },
  'open-hihat': { gainDb: -2.0, pan: 0.36 },
  ride: { gainDb: -2.4, pan: -0.34 },
  'high-tom': { gainDb: 0.5, pan: -0.26 },
  'mid-tom': { gainDb: 0.5, pan: 0.08 },
  'low-tom': { gainDb: 0.8, pan: 0.32 },
};

function score() {
  const parts = [
    ['Acoustic Kit', 'sfz-acoustic-kit', 'drum', 0, -18.5],
    ['Electric Bass', 'sfz-electric-bass', 'rhythm', 0, -21.5],
    ['Acoustic Guitar', 'sfz-acoustic-guitar', 'rhythm', -0.38, -24],
    ['Grand Piano', 'sfz-grand-piano', 'rhythm', 0.2, -23.5],
    ['Brass Section', 'sfz-brass-ensemble', 'rhythm', -0.16, -22.5],
    ['Strings', 'sfz-strings-ensemble', 'rhythm', 0.34, -24.5],
    ['Chrono Sweep', 'audio-sample', 'synth', 0, -24],
    ['Horizon Pad', 'synth-pad', 'synth', -0.14, -24.5],
    ['Chrono Lead', 'synth-bright-lead', 'synth', 0.08, -17.5],
  ].map(([name, patchId, bus, pan, target]) => ({ name, patchId, bus, pan, target, notes: [] }));
  const pedal = [];
  parts[3].controllers = { cc64: pedal };
  const chords = [];
  for (let bar = 0; bar < bars; bar++) {
    const [root, quality, voicing] = changes[form[bar]];
    const tick = bar * measure;
    const intro = bar < 4;
    const build = bar >= 12 && bar < 16;
    const chorus = bar >= 16 && bar < 22;
    const outro = bar >= 22;
    const last = bar === 23;
    chords.push({ tick, duration: measure, root: root % 12, quality });
    function add(i, step, length, pitch, velocity, detuneCents) {
      if (last && step >= 10) return;
      const duration = Math.round(Math.min(length, (last ? 11 : 16) - step) * 240) - 15;
      parts[i].notes.push({
        tick: tick + step * 240, duration, pitch, velocity,
        ...(detuneCents && { detuneCents }),
      });
    }
    const hit = (step, pitch, velocity) => add(0, step, 1, pitch, velocity);
    if (bar >= 2 && !last) {
      for (const s of chorus ? [0, 3, 6, 8, 10, 14] : [0, 6, 8, 13]) hit(s, 36, s % 4 ? 94 : 114);
      for (const s of [4, 12]) hit(s, 38, chorus ? 118 : 96);
      if (bar % 2) hit(9, 38, 46);
      if (chorus) {
        for (let s = 0; s < 16; s += 2) hit(s, 51, s % 4 === 0 ? 92 : 68);
      }
      for (let s = 0; s < 16; s += chorus || build ? 1 : 2) {
        hit(s, s === 14 ? 46 : 42, [86, 48, 72, 45][s % 4]);
      }
      if (bar % 4 === 3 && !outro) [50, 47, 45].forEach((p, idx) => hit(13 + idx, p, 88 + 8 * idx));
      if (bar === 16 || bar === 20) hit(0, 49, 102);
      for (const [s, len, offset] of [[0, 3, 0], [3, 1, 12], [6, 2, 7], [8, 3, 0], [11, 1, 12], [14, 2, 7]]) {
        add(1, s, len, root + offset, s % 4 ? 90 : 114);
      }
    } else if (last) {
      hit(0, 36, 108);
      hit(0, 49, 92);
      add(1, 0, 8, root, 104);
    }
    for (const s of intro || outro ? [0, 3, 6, 10, 13] : [2, 3, 6, 9, 10, 11, 14]) {
      const notes = intro || outro ? [voicing[(s + bar) % 4]] : voicing.slice(0, 3);
      notes.forEach(p => add(2, s, intro || outro ? 2.8 : 0.7, p, s % 2 ? 62 : 96));
    }
    pedal.push({ tick, value: 127 }, { tick: tick + (last ? 2400 : 3500), value: 0 });
    for (const s of [0, 6, 12]) voicing.forEach(p => add(3, s, s ? 1.8 : 3.6, p, s ? 68 : 90));
    if (build || chorus) {
      voicing.slice(0, 3).forEach(p => add(5, 0, 15, p, build ? 64 + 7 * (bar - 12) : 100));
      for (const s of build ? [12] : [2, 6, 11]) {
        voicing.slice(1).forEach(p => add(4, s, s === 11 ? 4.5 : 1.2, p, build ? 72 : 110));
      }
    }
    if (intro || build || chorus || outro) {
      for (const p of voicing.slice(1, 3)) add(7, 0, 12, p + 12, outro ? 72 : 88);
    }
    if (chorus || bar === 15 || bar === 22) {
      const melody = bar === 22 ? [[0, 3, 74], [4, 3, 72], [8, 6, 69]] : hook[bar % 4];
      for (const [s, length, p] of melody) {
        add(8, s, length, p, chorus ? 108 : 76, 10);
        add(8, s, length, p - 12, chorus ? 80 : 54, -10);
      }
    }
  }
  return { parts, chords };
}

function stereoSweep() {
  const frames = Math.ceil(8 * 60 / bpm * 48000);
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(192000, 28);
  wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  let seed = 9401;
  const phases = [0, 0];
  for (let i = 0; i < frames; i++) {
    const u = i / frames;
    for (let ch = 0; ch < 2; ch++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      phases[ch] += 2 * Math.PI * (240 + ch * 3) * 2 ** (3.1 * u) / 48000;
      const sample = (Math.sin(phases[ch]) * 0.55 + (seed / 2 ** 32 - 0.5) * 0.9) * (0.3 + 0.7 * u);
      wav.writeInt16LE(Math.round(sample * 12000), 44 + 4 * i + 2 * ch);
    }
  }
  return wav;
}

// Deterministic broadband tonal target for loudness-normalized spectral comparison.
export function referenceTargetWav() {
  const sr = 48000, frames = sr * 4;
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(sr, 24); wav.writeUInt32LE(sr * 4, 28);
  wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  const tones = [[55, 0.22, 0], [110, 0.25, 0], [293.66, 0.16, 0.1], [880, 0.12, -0.15],
    [3520, 0.075, 0.3], [8800, 0.045, -0.35], [14000, 0.025, 0.4]];
  for (let i = 0; i < frames; i++) {
    const env = 0.75 + 0.25 * Math.sin(2 * Math.PI * 0.5 * i / sr);
    let l = 0, r = 0;
    for (const [hz, amp, pan] of tones) {
      const s = amp * Math.sin(2 * Math.PI * hz * i / sr);
      l += s * (1 - Math.max(0, pan));
      r += s * (1 + Math.min(0, pan));
    }
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, l * env)) * 32767), 44 + i * 4);
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r * env)) * 32767), 46 + i * 4);
  }
  return wav;
}

async function arrange(call, parts, chords, sweepPath) {
  const { sounds } = await call('catalog_search_sounds', {});
  const pad = sounds.find(p => p.patchId === 'synth-pad' && p.engine === 'clap');
  const fxPatch = sounds.find(p => p.patchId === 'surge-xt-fx' && p.kind === 'effect');
  const macro = Object.entries(pad?.parameters ?? {}).find(([, p]) => /cutoff/i.test(p.label));
  if (!macro) throw new Error('Register Surge XT Bell Pad with macro labels');
  if (!fxPatch) throw new Error('Register Surge XT Effects.clap as surge-xt-fx');
  const [macroKey, knob] = macro;

  await call('project_manage', { action: 'create', title: 'Chrono Horizon' });
  await call('arrangement_set_structure', {
    totalBars: bars, initialBpm: bpm,
    initialKey: { root: 2, scale: 'minor' }, sections, chords,
  });
  await call('bus_configure', {
    busId: 'drum', name: 'Drum Bus', kind: 'group',
    inserts: [
      { id: 'snap', type: 'transient-shaper', enabled: true, params: { attackDb: 2.0, sustainDb: -1.0 } },
      { id: 'ny-comp', type: 'vca-compressor', enabled: true,
        params: { thresholdDb: -22, ratio: 6, attackMs: 8, releaseMs: 95, makeupDb: 3.5, driveDb: 1.5, mixPct: 45 } },
    ],
  });
  await call('bus_configure', { busId: 'rhythm', name: 'Rhythm Bus', kind: 'group' });
  await call('bus_configure', {
    busId: 'synth', name: 'Synth Bus', kind: 'group',
    inserts: [
      { id: 'glue', type: 'vca-compressor', enabled: true,
        params: { thresholdDb: -20, ratio: 2.5, attackMs: 15, releaseMs: 140, makeupDb: 1.0, mixPct: 65 } },
    ],
  });
  await call('bus_configure', {
    busId: 'room', name: 'Studio Room', kind: 'aux', gainDb: -9,
    inserts: [{ id: 'rymer', type: 'reverb', preset: 'openair-rymer', enabled: true }],
  });
  // Group bus, aux reverb, and master timeline automation (M9-1).
  await call('automation_write', {
    targetId: 'synth', param: 'vol',
    points: [
      { tick: 0, value: 0.84 },
      { tick: 12 * measure, value: 0.86, interp: 'linear' },
      { tick: 16 * measure, value: 1.0 },
      { tick: 22 * measure, value: 0.92 },
    ],
  });
  await call('automation_write', {
    targetId: 'room', param: 'vol',
    points: [
      { tick: 0, value: 0.28 },
      { tick: 12 * measure, value: 0.44, interp: 'linear' },
      { tick: 16 * measure, value: 0.34 },
    ],
  });
  await call('automation_write', {
    targetId: 'master', param: 'vol',
    points: [
      { tick: 0, value: 0.85 },
      { tick: 16 * measure, value: 0.92 },
      { tick: 22 * measure, value: 0.92, interp: 'linear' },
      { tick: 24 * measure - 240, value: 0.72 },
    ],
  });
  await call('master_set_chain', { gainDb: -10 });

  const fxParams = {};
  for (const [paramName, val] of [['Output Mix', 0.32], ['Delay Time Left', 0.52], ['Delay Time Right', 0.58]]) {
    if (Object.hasOwn(fxPatch.parameters ?? {}, paramName)) fxParams[paramName] = val;
  }

  for (const part of parts) {
    const { name, patchId, notes, controllers, bus, pan } = part;
    const audio = patchId === 'audio-sample';
    const instrument = { patchId };
    if (patchId.startsWith('synth-') && !sounds.some(p => p.patchId === patchId && p.engine === 'clap')) {
      throw new Error('Missing CLAP patch ' + patchId);
    }
    if (patchId === 'sfz-acoustic-kit') instrument.params = { kit: kitBalance };
    if (patchId === pad.patchId) instrument.params = { [macroKey]: knob.default };
    const { trackId } = await call('track_configure', {
      action: 'add', kind: audio ? 'audio' : 'instrument', name, outputBusId: bus, instrument,
    });
    part.trackId = trackId;
    const sends = ['Brass Section', 'Grand Piano', 'Chrono Lead'].includes(name)
      ? [{ busId: 'room', gainDb: -11 }] : [];
    const extraStrip = {};
    if (name === 'Electric Bass') {
      extraStrip.sidechain = { enabled: true, sourceTrackId: parts[0].trackId, depthPct: 34, releaseMs: 140 };
    }
    if (name === 'Horizon Pad') {
      extraStrip.eq = {
        enabled: true,
        bands: [{ type: 'highpass', channel: 'side', freqHz: 180, q: 0.707, gainDb: 0 }],
      };
    }
    if (name === 'Chrono Lead') {
      extraStrip.inserts = [{ id: 'lead-fx', type: 'clap-fx', preset: 'surge-xt-fx', enabled: true, params: fxParams }];
    }
    await call('mixer_set_channel', { trackId, gainDb: -10, pan, sends, ...extraStrip });
    if (audio) {
      await call('audio_clip_write', {
        trackId, path: sweepPath, startBar: 15, durationBeats: 8,
        fadeInSec: 3.6, fadeOutSec: 0.12, gainDb: -1.5,
      });
    } else {
      await call('clip_write', { trackId, startBar: 1, endBar: bars, notes, ...(controllers && { controllers }) });
    }
    if (patchId === pad.patchId) {
      await call('automation_write', {
        targetId: trackId, param: macroKey,
        points: [
          { tick: 0, value: 0.3 },
          { tick: 12 * measure, value: 0.2, interp: 'linear' },
          { tick: 16 * measure, value: 0.9 },
          { tick: 22 * measure, value: 0.55 },
        ],
      });
    }
  }
}

const chorusLift = report => report.sections.find(s => s.id === 'chorus').integratedLufs -
  report.sections.find(s => s.id === 'verse').integratedLufs;

async function finishMix(call, parts, rough, referencePath) {
  for (const part of parts) {
    const stem = rough.stems.find(s => s.trackId === part.trackId);
    if (!Number.isFinite(stem.integratedLufs)) throw new Error('Silent part: ' + part.name);
    const gainDb = Math.min(0, -10 + Math.min(part.target - stem.integratedLufs, -4 - stem.truePeakDbtp));
    await call('mixer_set_channel', { trackId: part.trackId, gainDb });
    if (part.patchId === 'audio-sample') continue;
    const level = 10 ** (gainDb / 20);
    const verse = level * (chorusLift(rough) < 4 ? 0.45 : 0.6);
    await call('automation_write', {
      targetId: part.trackId, param: 'vol',
      points: [
        { tick: 0, value: verse * 0.88 },
        { tick: 4 * measure, value: verse },
        { tick: 12 * measure, value: verse, interp: 'linear' },
        { tick: 16 * measure, value: level },
        { tick: 22 * measure, value: verse * 0.95 },
      ],
    });
  }
  const overlap = rough.masking.findings.find(f => f.lowHz > 200 && f.highHz < 4000 &&
    f.tracks.some(t => parts.some(p => p.bus === 'rhythm' && p.trackId === t.trackId)));
  const frequencyHz = overlap ? Math.round(Math.sqrt(overlap.lowHz * overlap.highHz)) : 740;
  await call('bus_configure', {
    busId: 'rhythm',
    inserts: [
      { type: 'dynamic-eq', id: 'space', enabled: true,
        params: { frequencyHz, thresholdDb: -28, q: 1.3, maxCutDb: overlap ? 4 : 2.5 } },
    ],
  });

  // Measure loudness-normalized spectral delta against reference before sculpting Master M/S EQ.
  const preRef = await call('audio_compare_reference', { referencePath, startBar: 17, endBar: 22 });
  const highDeficit = -(preRef.delta.normalizedBandDeltaDb.brilliance_6k_12k ?? 0);
  const sideShelfDb = Math.max(0.8, Math.min(3.0, Number((1.4 + 0.25 * highDeficit).toFixed(2))));

  const eqBands = [
    { type: 'highpass', channel: 'stereo', freqHz: 28, q: 0.707, gainDb: 0 },
    { type: 'highpass', channel: 'side', freqHz: 160, q: 0.707, gainDb: 0 },
    { type: 'peaking', channel: 'mid', freqHz: 310, q: 1.2, gainDb: -1.3 },
    { type: 'highshelf', channel: 'side', freqHz: 8500, q: 0.707, gainDb: sideShelfDb },
  ];
  const multiband = {
    enabled: true, lowHz: 160, highHz: 2800,
    bands: [
      { threshold: -24, ratio: 2.2, attack: 18, release: 150, makeup: 0.5 },
      { threshold: -22, ratio: 1.8, attack: 12, release: 120, makeup: 0.4 },
      { threshold: -24, ratio: 2.0, attack: 8, release: 95, makeup: 0.6 },
    ],
  };
  await call('master_set_chain', { gainDb: -4, eq: { enabled: true, bands: eqBands }, multiband });

  let thresholdDb = -13;
  for (let pass = 0; pass < 5; pass++) {
    await call('master_set_chain', { maximizer: { enabled: true, thresholdDb, ceilingDbtp: -1.2, releaseMs: 45 } });
    const { master } = await call('audio_analyze_mix', { includeStems: false });
    const error = master.integratedLufs + 13;
    if (!Number.isFinite(error)) throw new Error('Unmeasurable master');
    if (Math.abs(error) <= 0.4) break;
    thresholdDb = Math.max(-30, Math.min(0, thresholdDb + 1.75 * error));
  }
}

export async function createChronoHorizon(call, dir) {
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const path = suffix => join(dir, 'Chrono-Horizon' + suffix);
  const sweepPath = path('-sweep.wav');
  await writeFile(sweepPath, stereoSweep());
  const refTempDir = await mkdtemp(join(tmpdir(), 'muse-chrono-ref-'));
  const referencePath = join(refTempDir, 'target-reference.wav');
  try {
    await writeFile(referencePath, referenceTargetWav());
    const { parts, chords } = score();
    await arrange(call, parts, chords, sweepPath);
    const { snapshotId } = await call('project_manage', { action: 'snapshot' });
    const rough = await call('audio_analyze_mix', { includeStems: true, includeMasking: true, includeSections: true });
    await finishMix(call, parts, rough, referencePath);
    const comparison = await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
    const referenceComparison = await call('audio_compare_reference', { referencePath });
    const report = await call('audio_analyze_mix', { includeStems: true, includeSections: true });
    await call('project_manage', { action: 'save', path: path('.muse.json') });
    await writeFile(path('-analysis.json'), JSON.stringify(report, null, 2) + '\n');
    await writeFile(path('-comparison.json'), JSON.stringify(comparison, null, 2) + '\n');
    await writeFile(path('-reference.json'), JSON.stringify(referenceComparison, null, 2) + '\n');
    await call('audio_export', { outputPath: path('.wav'), format: 'wav24_48k' });
    await call('audio_export', { outputPath: path('-16bit-dithered.wav'), format: 'wav16', dither: true });
    await call('audio_export', { outputPath: path('.flac'), format: 'flac24' });
    await call('audio_export', { outputPath: path('-stems.zip'), format: 'wav24_48k', stems: true });
    return report;
  } finally {
    await rm(refTempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const local = await mkdtemp(join(tmpdir(), 'muse-chrono-'));
  const dir = resolve(process.argv[2] ?? '.tmp/Chrono-Horizon');
  let backend;
  try {
    backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
    const report = await createChronoHorizon(createToolHandler(new SessionStore(), backend), dir);
    console.log(dir, backend.cacheStats());
    console.table(report.sections, ['name', 'integratedLufs', 'truePeakDbtp']);
    console.table([{ name: 'Master', ...report.master }, ...report.stems], ['name', 'integratedLufs', 'truePeakDbtp']);
  } finally {
    await backend?.dispose();
    await rm(local, { recursive: true, force: true });
  }
}
