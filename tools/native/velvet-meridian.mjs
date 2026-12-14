import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';
import { registerSurge } from './register-surge.mjs';

const bars = 24, bpm = 118, measure = 3840;
const sections = [
  ['Intro', 1, 4], ['Verse', 5, 12], ['Build', 13, 16], ['Chorus', 17, 24],
].map(([name, startBar, endBar]) => ({ id: name.toLowerCase(), name, startBar, endBar }));

// Fmaj9 / E7 / Am9 / Gm7 turnaround. Upper voices move by step.
const changes = {
  f: [29, 'maj9', [57, 60, 64, 67]], e: [28, '7', [56, 59, 62, 64]],
  a: [33, 'min9', [55, 59, 60, 64]], g: [31, 'min7', [55, 58, 62, 65]],
  c: [36, '7', [55, 58, 60, 64]], d: [38, 'min9', [53, 57, 60, 64]],
  b: [35, 'm7b5', [53, 57, 59, 62]],
};
const form = 'feac feag feac dgbe feag feaa'.replaceAll(' ', '');
const refrain = [
  [[0, 3, 76], [3, 2, 74], [6, 4, 72], [11, 2, 69], [14, 2, 72]],
  [[0, 5, 71], [6, 2, 68], [9, 2, 71], [12, 3, 74]],
  [[0, 3, 76], [4, 2, 79], [6, 4, 83], [11, 2, 81], [13, 2, 79]],
  [[0, 4, 77], [6, 2, 74], [9, 3, 70], [13, 2, 74]],
];

function score() {
  const parts = [
    ['Kit', 'sfz-acoustic-kit', 'drum', 0, -19],
    ['Electric Bass', 'sfz-electric-bass', 'rhythm', 0, -22],
    ['Acoustic Guitar', 'sfz-acoustic-guitar', 'rhythm', -0.42, -24],
    ['Grand Piano', 'sfz-grand-piano', 'rhythm', 0.18, -24],
    ['Brass Section', 'sfz-brass-ensemble', 'rhythm', -0.18, -22],
    ['Strings', 'sfz-strings-ensemble', 'rhythm', 0.38, -25],
    ['Transition FX', 'audio-sample', 'synth', 0, -24],
    ['Midnight Bell', 'synth-pad', 'synth', -0.12, -25],
    ['Meridian', 'synth-bright-lead', 'synth', 0.08, -17],
  ].map(([name, patchId, bus, pan, target]) => ({ name, patchId, bus, pan, target, notes: [] }));
  const pedal = [];
  parts[3].controllers = { cc64: pedal };
  const chords = [];
  for (let bar = 0; bar < bars; bar++) {
    const [root, quality, voicing] = changes[form[bar]];
    const tick = bar * measure;
    const intro = bar < 4, build = bar >= 12 && bar < 16, chorus = bar >= 16, last = bar === 23;
    chords.push({ tick, duration: measure, root: root % 12, quality });
    function add(i, step, length, pitch, velocity, detuneCents) {
      if (last && step >= 10) return;
      const duration = Math.round(Math.min(length, (last ? 11 : 16) - step) * 240) - 15;
      parts[i].notes.push({ tick: tick + step * 240, duration, pitch, velocity,
        ...(detuneCents && { detuneCents }) });
    }
    const hit = (step, pitch, velocity) => add(0, step, 1, pitch, velocity);
    if (bar >= 2) {
      for (const s of chorus ? [0, 3, 6, 8, 11, 14] : [0, 6, 8, 13]) hit(s, 36, s % 4 ? 92 : 112);
      for (const s of [4, 12]) hit(s, 38, chorus ? 117 : 95);
      if (bar % 2) hit(10, 38, 43);
      for (let s = 0; s < 16; s += chorus || build ? 1 : 2) hit(s, s === 14 ? 46 : 42, [85, 47, 70, 44][s % 4]);
      if (bar % 4 === 3 && !last) [50, 47, 45].forEach((p, i) => hit(13 + i, p, 85 + 9 * i));
      if (bar === 16 || bar === 20 || last) hit(0, 49, 98);
      for (const [s, len, offset] of [[0, 3, 0], [3, 1, 12], [6, 2, 7], [8, 3, 0], [11, 1, 12], [14, 2, 7]]) {
        add(1, s, len, root + offset, s % 4 ? 89 : 113);
      }
    }
    for (const s of intro ? [0, 3, 6, 10, 13] : [2, 3, 6, 9, 10, 11, 14]) {
      const notes = intro ? [voicing[(s + bar) % 4]] : voicing.slice(0, 3);
      notes.forEach(p => add(2, s, intro ? 3 : 0.68, p, s % 2 ? 60 : 98));
    }
    pedal.push({ tick, value: 127 }, { tick: tick + (last ? 2300 : 3500), value: 0 });
    for (const s of [0, 7, 12]) voicing.forEach(p => add(3, s, s ? 1.6 : 4, p, s ? 66 : 89));
    if (build || chorus) {
      voicing.slice(0, 3).forEach(p => add(5, 0, 15, p, build ? 62 + 7 * (bar - 12) : 98));
      for (const s of build ? [12] : [2, 6, 11]) {
        voicing.slice(1).forEach(p => add(4, s, s === 11 ? 4.8 : 1.15, p, build ? 70 : 109));
      }
    }
    if (intro || build || chorus || bar % 2 === 0) {
      for (const p of voicing.slice(1, 3)) add(7, 0, 12, p + 12, 86);
    }
    if (chorus || bar % 4 === 3) {
      const melody = last ? [[0, 2, 76], [2, 2, 72], [4, 7, 69]] : refrain[bar % 4];
      for (const [s, length, p] of melody) {
        add(8, s, length, p, chorus ? 105 : 73, 9);
        add(8, s, length, p - 12, chorus ? 78 : 52, -9);
      }
    }
  }
  return { parts, chords };
}

// Reproducible stereo sweep, one continuous phase per side and a seeded noise bed.
function riser() {
  const frames = Math.ceil(8 * 60 / bpm * 48000);
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(192000, 28);
  wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  let seed = 8801;
  const phases = [0, 0];
  for (let i = 0; i < frames; i++) {
    const u = i / frames;
    for (let ch = 0; ch < 2; ch++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      phases[ch] += 2 * Math.PI * (220 + ch * 2) * 2 ** (3 * u) / 48000;
      wav.writeInt16LE(Math.round((Math.sin(phases[ch]) * 0.55 + seed / 2 ** 32 - 0.5) * 11500), 44 + 4 * i + 2 * ch);
    }
  }
  return wav;
}

async function arrange(call, parts, chords, audioPath) {
  const { sounds } = await call('catalog_search_sounds', {});
  const pad = sounds.find(p => p.patchId === 'synth-pad' && p.engine === 'clap');
  const macro = Object.entries(pad?.parameters ?? {}).find(([, p]) => /cutoff/i.test(p.label));
  if (!macro) throw new Error('Register the Surge XT Bell Pad with assigned macro labels');
  const [key, knob] = macro;
  await call('project_manage', { action: 'create', title: 'Velvet Meridian' });
  await call('arrangement_set_structure', { totalBars: bars, initialBpm: bpm,
    initialKey: { root: 9, scale: 'minor' }, sections, chords });
  for (const [busId, name] of [['drum', 'Drum Bus'], ['rhythm', 'Rhythm Bus'], ['synth', 'Synth Bus']]) {
    await call('bus_configure', { busId, name, kind: 'group' });
  }
  await call('bus_configure', { busId: 'room', name: 'Studio', kind: 'aux', gainDb: -8,
    inserts: [{ id: 'early', type: 'reverb', preset: 'openair-rymer', enabled: true }] });
  await call('master_set_chain', { gainDb: -10 });
  for (const part of parts) {
    const { name, patchId, notes, controllers, bus, pan } = part;
    const audio = patchId === 'audio-sample';
    const instrument = { patchId };
    if (patchId.startsWith('synth-') && !sounds.some(p => p.patchId === patchId && p.engine === 'clap')) {
      throw new Error('Missing CLAP patch ' + patchId);
    }
    if (patchId === pad.patchId) instrument.params = { [key]: knob.default };
    const { trackId } = await call('track_configure', { action: 'add', kind: audio ? 'audio' : 'instrument',
      name, outputBusId: bus, instrument });
    part.trackId = trackId;
    const sends = ['Brass Section', 'Grand Piano', 'Meridian'].includes(name) ? [{ busId: 'room', gainDb: -11 }] : [];
    await call('mixer_set_channel', { trackId, gainDb: -10, pan, sends });
    if (audio) {
      await call('audio_clip_write', { trackId, path: audioPath, startBar: 15, durationBeats: 8,
        fadeInSec: 3.85, fadeOutSec: 0.12 });
    } else {
      await call('clip_write', { trackId, startBar: 1, endBar: bars, notes, ...(controllers && { controllers }) });
    }
    if (patchId === pad.patchId) {
      await call('automation_write', { targetId: trackId, param: key, points: [
        { tick: 0, value: 0.28 }, { tick: 12 * measure, value: 0.18, interp: 'linear' },
        { tick: 16 * measure, value: 0.88 }, { tick: 23 * measure, value: 0.64 },
      ] });
    }
  }
}

const lift = report => report.sections.find(s => s.id === 'chorus').integratedLufs -
  report.sections.find(s => s.id === 'verse').integratedLufs;

async function finishMix(call, parts, rough) {
  for (const part of parts) {
    const stem = rough.stems.find(s => s.trackId === part.trackId);
    if (!Number.isFinite(stem.integratedLufs)) throw new Error('Silent part: ' + part.name);
    const gainDb = Math.min(0, -10 + Math.min(part.target - stem.integratedLufs, -4 - stem.truePeakDbtp));
    await call('mixer_set_channel', { trackId: part.trackId, gainDb });
    if (part.patchId === 'audio-sample') continue;
    const level = 10 ** (gainDb / 20);
    const verse = level * (lift(rough) < 4 ? 0.45 : 0.6);
    await call('automation_write', { targetId: part.trackId, param: 'vol', points: [
      { tick: 0, value: verse * 0.9 }, { tick: 4 * measure, value: verse },
      { tick: 12 * measure, value: verse, interp: 'linear' }, { tick: 16 * measure, value: level },
    ] });
  }
  const overlap = rough.masking.findings.find(f => f.lowHz > 200 && f.highHz < 4000 &&
    f.tracks.some(t => parts.some(p => p.bus === 'rhythm' && p.trackId === t.trackId)));
  const frequencyHz = overlap ? Math.round(Math.sqrt(overlap.lowHz * overlap.highHz)) : 780;
  await call('bus_configure', { busId: 'rhythm', inserts: [
    { type: 'dynamic-eq', id: 'space', enabled: true,
      params: { frequencyHz, thresholdDb: -29, q: 1.3, maxCutDb: overlap ? 4 : 2 } },
  ] });
  const bands = [
    ['highpass', 28, 0, 0.707], ['peaking', 310, -1.2, 1.1], ['highshelf', 10000, 1.4, 0.707],
  ].map(([type, freqHz, gainDb, q]) => ({ type, freqHz, gainDb, q }));
  await call('master_set_chain', { gainDb: -4, eq: { enabled: true, bands } });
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

export async function createVelvetMeridian(call, dir) {
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const path = suffix => join(dir, 'Velvet-Meridian' + suffix);
  const audioPath = path('-riser.wav');
  await writeFile(audioPath, riser());
  const { parts, chords } = score();
  await arrange(call, parts, chords, audioPath);
  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  const rough = await call('audio_analyze_mix', { includeStems: true, includeMasking: true, includeSections: true });
  await finishMix(call, parts, rough);
  const comparison = await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
  const report = await call('audio_analyze_mix', { includeStems: true, includeSections: true });
  await call('project_manage', { action: 'save', path: path('.muse.json') });
  await writeFile(path('-analysis.json'), JSON.stringify(report, null, 2) + '\n');
  await writeFile(path('-comparison.json'), JSON.stringify(comparison, null, 2) + '\n');
  await call('audio_export', { outputPath: path('.wav'), format: 'wav24_48k' });
  await call('audio_export', { outputPath: path('.flac'), format: 'flac24' });
  await call('audio_export', { outputPath: path('-stems.zip'), format: 'wav24_48k', stems: true });
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const local = await mkdtemp(join(tmpdir(), 'muse-meridian-'));
  const dir = resolve(process.argv[2] ?? '.tmp/Velvet-Meridian');
  let backend;
  try {
    backend = new HybridBackend({ mapPath: await registerSurge(local) });
    const report = await createVelvetMeridian(createToolHandler(new SessionStore(), backend), dir);
    console.log(dir, backend.cacheStats());
    console.table(report.sections, ['name', 'integratedLufs', 'truePeakDbtp']);
    console.table([{ name: 'Master', ...report.master }, ...report.stems], ['name', 'integratedLufs', 'truePeakDbtp']);
  } finally {
    await backend?.dispose();
    await rm(local, { recursive: true, force: true });
  }
}
