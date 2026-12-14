import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';

const bars = 16;
const sections = [
  { id: 'intro', name: 'Intro', startBar: 1, endBar: 4 },
  { id: 'build', name: 'Build', startBar: 5, endBar: 8 },
  { id: 'drop', name: 'Chorus / Drop', startBar: 9, endBar: 16 },
];
const changes = [
  [45, [57, 60, 64]], [41, [57, 60, 65]], [36, [55, 60, 64]], [43, [55, 59, 62]],
];
const pattern = [0, 1, 2, 3, 1, 3, 0, 3, 0, 1, 2, 3, 0, 1, 3, 0];
const hook = [
  [[0, 3, 76], [3, 1, 79], [4, 4, 81], [10, 2, 76], [13, 2, 72]],
  [[0, 4, 69], [6, 2, 72], [9, 3, 76], [12, 2, 74], [14, 2, 72]],
  [[0, 3, 67], [4, 2, 72], [6, 4, 76], [10, 2, 79], [13, 2, 84]],
  [[0, 5, 83], [6, 2, 79], [8, 2, 74], [11, 2, 76], [14, 1, 79]],
];

// Write on a sixteenth grid with short gaps before retriggers.
function score() {
  const parts = [
    ['Kit', 'drums', 'sfz-acoustic-kit', 0, -19],
    ['Bass', 'bass', 'synth-bass', 0, -19],
    ['Piano', 'harmony_keys', 'sfz-grand-piano', -0.23, -23],
    ['Strings', 'harmony', 'sfz-strings-ensemble', 0.28, -26],
    ['Pulse', 'rhythm', 'synth-pluck', -0.15, -23],
    ['Lead', 'lead', 'synth-lead', 0.1, -17],
  ].map(([name, role, patchId, pan, target]) => ({ name, role, patchId, pan, target, notes: [], controllers: {} }));
  const pedal = parts[2].controllers.cc64 = [];
  const bend = parts[5].controllers.pitch = [];
  const chords = [];
  for (const [bar, chord] of pattern.entries()) {
    const [root, voicing] = changes[chord];
    const tick = bar * 3840;
    const drop = bar >= 8, fill = bar % 4 === 3, last = bar === 15;
    const note = (part, step, length, pitch, velocity) => parts[part].notes.push({
      tick: tick + step * 240, duration: length * 240 - 36, pitch, velocity,
    });
    chords.push({ tick, duration: 3840, root: root % 12, quality: chord ? 'major' : 'minor' });
    if (bar >= 2) {
      for (const step of (drop ? [0, 4, 8, 12] : [0, 8])) note(0, step, 1, 36, 113);
      for (const step of [4, 12]) note(0, step, 1, 38, bar < 4 ? 62 : 104);
      for (let step = 0; step < (last ? 12 : 16); step += 2) {
        note(0, step, 1, step % 8 === 6 && drop ? 46 : 42, step % 4 ? 88 : 63);
      }
      if (fill && !last) for (const step of [11, 13, 14, 15]) note(0, step, 1, step === 11 ? 38 : 45, 65 + step * 3);
      if (bar === 7) for (const step of [6, 7, 9, 10]) note(0, step, 1, 38, 56 + step * 4);
    }
    if (bar >= 4) {
      for (const step of (drop ? [0, 3, 6, 8, 10, 14] : [0, 6, 8, 12])) {
        if (last && step > 9) break;
        note(1, step, drop ? 2 : 4, root + (step === 3 ? 12 : step === 6 ? 7 : 0), step % 4 ? 89 : 110);
      }
      for (const pitch of voicing) note(3, 0, last ? 12 : 16, pitch + 12, drop ? 76 : 62);
    }
    pedal.push({ tick, value: 127 }, { tick: tick + (last ? 2800 : 3690), value: 0 });
    for (const [i, pitch] of voicing.entries()) {
      note(2, bar < 4 ? i : 0, 5, pitch, drop ? 84 : 72);
      if (!last) note(2, 9, 3, pitch, 65);
    }
    for (const step of (drop ? [2, 5, 7, 10, 13, 15] : [2, 6, 10, 14])) {
      if (!last || step < 10) note(4, step, 1, voicing[(step + bar) % 3] + 12, step % 2 ? 78 : 101);
    }
    if (drop) {
      const line = last ? [[0, 3, 76], [3, 1, 79], [4, 7, 81]] : hook[chord];
      for (const [step, length, pitch] of line) note(5, step, length, pitch, length > 2 ? 106 : 88);
      bend.push({ tick, value: 6900, interp: 'bezier' }, { tick: tick + 160, value: 8192 });
    }
  }
  return { parts, chords };
}

function correction(part, rough, ids) {
  const stem = rough.stems.find(s => s.trackId === part.trackId);
  if (!Number.isFinite(stem?.integratedLufs) || !Number.isFinite(stem.truePeakDbtp)) {
    throw new Error('Missing signal: ' + part.name);
  }
  const conflicts = rough.masking.findings.filter(f => f.tracks.some(t => t.trackId === part.trackId));
  const bassConflict = conflicts.some(f => f.lowHz < 180);
  const delta = Math.min(part.target - stem.integratedLufs, -4 - stem.truePeakDbtp);
  const settings = { trackId: part.trackId, gainDb: Math.min(0, Math.floor((-10 + delta) * 10) / 10) };
  const highpass = freqHz => ({ enabled: true, bands: [{ type: 'highpass', freqHz, q: 0.707, gainDb: 0 }] });
  if (part.name === 'Piano') {
    settings.eq = highpass(bassConflict || stem.bandRmsDbfs.bass_60_150 > -45 ? 140 : 100);
  }
  if (part.name === 'Bass') {
    settings.eq = highpass(32);
    settings.sidechain = { enabled: true, sourceTrackId: ids.Kit, depthPct: bassConflict ? 74 : 58, releaseMs: 185 };
  }
  if (part.name === 'Pulse') {
    const overlap = conflicts.find(f => f.lowHz > 400 && f.tracks.some(t => t.trackId === ids.Lead));
    settings.inserts = [{ id: 'space', type: 'dynamic-eq', enabled: true, params: {
      frequencyHz: overlap ? (overlap.lowHz + overlap.highHz) / 2 : 1800,
      thresholdDb: -36, maxCutDb: overlap ? 6 : 3, q: 1.2,
    } }];
  }
  return settings;
}

export async function createMidnightCircuit(call, dir) {
  const { parts, chords } = score();
  const { sounds } = await call('catalog_search_sounds', {});
  for (const { patchId } of parts) {
    const engine = patchId.startsWith('synth-') ? 'clap' : 'web';
    if (!sounds.some(s => s.patchId === patchId && s.engine === engine)) throw new Error('Missing ' + engine + ': ' + patchId);
  }
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const path = suffix => join(dir, 'Midnight-Circuit' + suffix);
  await call('project_manage', { action: 'create', title: 'Midnight Circuit' });
  await call('arrangement_set_structure', { totalBars: bars, initialBpm: 126, initialTimeSignature: [4, 4],
    initialKey: { root: 9, scale: 'minor' }, sections, chords });
  await call('bus_configure', { busId: 'reverb', kind: 'aux', name: 'Room', gainDb: -6,
    inserts: [{ id: 'room', type: 'reverb', preset: 'fdn-room', enabled: true, params: { decaySec: 1.7 } }] });
  await call('bus_configure', { busId: 'delay', kind: 'aux', name: 'Echo', gainDb: -7,
    inserts: [{ id: 'echo', type: 'delay', enabled: true, params: { delayDivision: 'dottedEighth', delayFeedback: 0.33 } }] });
  await call('master_set_chain', { gainDb: -8 });
  const ids = {};
  for (const part of parts) {
    const { patchId, name, role, pan, notes, controllers } = part;
    const { trackId } = await call('track_configure', { action: 'add', kind: 'instrument', name, role, instrument: { patchId } });
    ids[name] = part.trackId = trackId;
    const strip = { trackId, gainDb: -10, pan };
    if (name === 'Kit') strip.inserts = [
      { id: 'snap', enabled: true, type: 'transient-shaper', params: { attackDb: 2, sustainDb: -1 } },
      { id: 'glue', enabled: true, type: 'vca-compressor', params: { thresholdDb: -24, ratio: 3, attackMs: 15 } },
    ];
    if (name === 'Strings') strip.sends = [{ busId: 'reverb', gainDb: -9 }];
    if (name === 'Lead') strip.sends = [{ busId: 'reverb', gainDb: -14 }, { busId: 'delay', gainDb: -10 }];
    await call('mixer_set_channel', strip);
    await call('clip_write', { trackId, startBar: 1, endBar: bars, notes, controllers });
  }

  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  const analyze = () => call('audio_analyze_mix', { includeStems: true, includeMasking: true });
  const rough = await analyze();
  for (const part of parts) await call('mixer_set_channel', correction(part, rough, ids));
  await call('master_set_chain', { gainDb: -3, quality: { oversample: '4x',
    saturation: { enabled: true, warmth: 12 }, imager: { enabled: true, widthPct: 54 } },
    multiband: { enabled: true } });
  let thresholdDb = -6;
  for (let pass = 0; pass < 4; pass++) {
    await call('master_set_chain', { maximizer: { enabled: true, thresholdDb, ceilingDbtp: -1, releaseMs: 100 } });
    const { master } = await call('audio_analyze_mix', {});
    if (!Number.isFinite(master.integratedLufs)) throw new Error('Master has no signal');
    const error = master.integratedLufs + 13;
    if (Math.abs(error) < 0.35) break;
    thresholdDb = Math.max(-30, Math.min(0, thresholdDb + error));
  }
  const analysis = await analyze();
  const comparison = await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
  await call('project_manage', { action: 'save', path: path('.muse.json') });
  const save = (suffix, value) => writeFile(path(suffix), JSON.stringify(value, null, 2) + '\n');
  await save('-comparison.json', comparison);
  await save('-analysis.json', analysis);
  await call('audio_export', { outputPath: path('.wav'), format: 'wav24_48k' });
  await call('audio_export', { outputPath: path('.flac'), format: 'flac24' });
  await call('audio_export', { outputPath: path('-stems.zip'), format: 'wav24_48k', stems: true });
  return analysis;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.env.MUSE_SURGE_ROOT;
  if (!root) throw new Error('Set MUSE_SURGE_ROOT first');
  const dir = resolve(process.argv[2] ?? '.tmp/Midnight-Circuit');
  const backend = new HybridBackend({ mapPath: resolve(root, 'local', 'muse-daw', 'native-patch-map.json') });
  try {
    const call = createToolHandler(new SessionStore(), backend);
    const { master, stems } = await createMidnightCircuit(async (name, args) => {
      const result = await call(name, args);
      if (result.master?.integratedLufs != null) console.log(name, result.master.integratedLufs, 'LUFS');
      return result;
    }, dir);
    console.log(dir);
    console.table([{ name: 'Master', ...master }, ...stems], ['name', 'integratedLufs', 'truePeakDbtp']);
  } finally {
    await backend.dispose();
  }
}
