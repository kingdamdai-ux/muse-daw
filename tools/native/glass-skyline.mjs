import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';

const bars = 32;
const sections = [
  ['Intro', 1, 4], ['Verse', 5, 12], ['Build', 13, 16], ['Chorus', 17, 28], ['Outro', 29, 32],
].map(([name, startBar, endBar]) => ({ id: name.toLowerCase(), name, startBar, endBar }));

// D minor. Keep the bass line below close inversions, resolving the raised C# on beat one.
const harmony = {
  d: [38, 'minor', [57, 62, 65]], b: [34, 'major', [58, 62, 65]],
  f: [41, 'major', [57, 60, 65]], c: [36, 'major', [55, 60, 64]],
  g: [43, 'minor', [55, 58, 62]], a: [33, 'major', [57, 61, 64]],
};
const changes = 'dbfc dbfc dbga gbca dbfc dbfc bfga dbad'.replaceAll(' ', '');
const hook = [
  [[0, 3, 81], [3, 1, 77], [4, 5, 74], [10, 2, 77], [13, 3, 81]],
  [[0, 6, 82], [7, 1, 81], [8, 3, 77], [12, 2, 74], [14, 2, 72]],
  [[0, 3, 69], [3, 1, 72], [4, 4, 77], [9, 3, 81], [12, 4, 84]],
  [[0, 6, 79], [7, 1, 76], [8, 3, 72], [12, 2, 76], [14, 2, 79]],
];

function score() {
  const parts = [
    ['Kit', 'drums', 'sfz-acoustic-kit', 0, -19, 'drum'],
    ['Piano', 'keys', 'sfz-grand-piano', -0.28, -23, 'acoustic'],
    ['Fingers', 'bass', 'sfz-electric-bass', 0, -23, 'acoustic'],
    ['Strings', 'harmony', 'sfz-strings-ensemble', 0.32, -24, 'acoustic'],
    ['Sub', 'sub_bass', 'synth-sub-bass', 0, -21, 'synth'],
    ['Prism', 'chords', 'synth-poly', -0.21, -23, 'synth'],
    ['Steps', 'rhythm', 'synth-arp', 0.24, -24, 'synth'],
    ['Halo', 'pad', 'synth-pad', -0.08, -24, 'synth'],
    ['Skyline', 'lead', 'synth-bright-lead', 0, -16, 'synth'],
    ['Glass', 'keys', 'wasm-fm-keys', 0.17, -24, 'synth'],
  ].map(([name, role, patchId, pan, target, bus]) =>
    ({ name, role, patchId, pan, target, bus, notes: [], controllers: {} }));
  const pedal = parts[1].controllers.cc64 = [];
  const bend = parts[8].controllers.pitch = [];
  parts[8].controllers.cc1 = [16, 20, 24, 27, 28].map((bar, i) =>
    ({ tick: bar * 3840, value: [8, 39, 12, 54, 0][i], interp: 'linear' }));
  const chords = [];
  for (let bar = 0; bar < bars; bar++) {
    const [root, quality, chord] = harmony[changes[bar]];
    const tick = bar * 3840;
    chords.push({ tick, duration: 3840, root: root % 12, quality });
    const note = (index, step, length, pitch, velocity) => parts[index].notes.push({
      tick: tick + step * 240, duration: length * 240 - 36, pitch, velocity,
    });
    const hit = (step, pitch, velocity) => note(0, step, 1, pitch, velocity);
    const verse = bar >= 4 && bar < 12, build = bar >= 12 && bar < 16;
    const chorus = bar >= 16 && bar < 28, last = bar === 31;
    if (verse || build || chorus) {
      for (const step of chorus ? [0, 4, 8, 12] : [0, 8]) hit(step, 36, chorus ? 119 : build ? 103 : 86);
      if (bar < 15 || chorus) for (const step of [4, 12]) hit(step, verse ? 37 : 38, chorus ? 118 : 102);
      for (let step = 0; step < 16; step += 2) {
        if (chorus && step === 14) {
          hit(step, 46, 100);
          hit(15, 44, 86);
        } else hit(step, chorus && step % 4 === 2 ? 51 : 42, step % 4 ? 82 : 68);
      }
      if (chorus && bar % 4 === 0) hit(0, 49, 108);
      if (bar === 15) {
        for (let i = 0; i < 12; i++) hit(i, 38, 62 + 5 * i);
        [50, 47, 45].forEach((pitch, i) => hit(12 + i, pitch, 104 + 4 * i));
      }
      if (bar === 23) [50, 47, 45].forEach((pitch, i) => hit(13 + i, pitch, 96));
      for (const step of chorus ? [0, 3, 6, 8, 11, 14] : [0, 6, 8, 14]) {
        note(2, step, step % 4 ? 2 : 3, root + (step === 6 ? 7 : step === 14 ? 12 : 0), chorus ? 106 : 78);
      }
    }
    pedal.push({ tick, value: 127 }, { tick: tick + (last ? 2000 : 3560), value: 0 });
    for (const [i, pitch] of chord.entries()) {
      note(1, chorus || last ? 0 : i * 2, last ? 6 : 4, pitch, chorus ? 94 : build ? 85 : 71);
      if (!last && bar < 28) note(1, 10, 3, pitch, chorus ? 74 : 56);
      if (build || chorus) note(3, 0, 16, pitch + 12, chorus ? 90 : 62 + (bar - 12) * 6);
      if (!verse || bar >= 8) note(7, 0, last ? 7 : 15, pitch, chorus ? 96 : 67);
      if (chorus) for (const step of [2, 6, 11, 14]) note(5, step, 2, pitch, 98 - step);
    }
    if (build || chorus) {
      for (const step of chorus ? [0, 4, 8, 12] : [0, 8]) note(4, step, 4, root + 12, chorus ? 106 : 76);
      for (const step of [0, 4, 8, 12]) note(6, step, 4, chord[(bar + step / 4) % 3], 94);
    }
    if (chorus) {
      const phrase = bar === 27 ? [[0, 6, 76], [6, 2, 73], [8, 6, 69]] : hook[bar % 4];
      for (const [step, length, pitch] of phrase) note(8, step, length, pitch, length > 2 ? 109 : 90);
      bend.push({ tick, value: 7100, interp: 'bezier' }, { tick: tick + 180, value: 8192 });
    }
    if (!chorus || bar % 2) {
      for (const step of last ? [0] : [2, 7, 11, 14]) {
        note(9, step, last ? 5 : 2, chord[(step + 1) % 3] + 12, step === 7 ? 98 : 77);
      }
    }
  }
  return { parts, chords };
}

const effect = (type, params) => ({ id: type, type, enabled: true, params });
const highpass = freqHz => ({ enabled: true, bands: [{ type: 'highpass', freqHz, gainDb: 0, q: 0.707 }] });
const lift = report => report.sections.find(s => s.id === 'chorus').integratedLufs -
  report.sections.find(s => s.id === 'verse').integratedLufs;

async function arrange(call, parts, chords) {
  await call('project_manage', { action: 'create', title: 'Glass Skyline' });
  await call('arrangement_set_structure', { totalBars: bars, initialBpm: 124, initialTimeSignature: [4, 4],
    initialKey: { root: 2, scale: 'minor' }, sections, chords });
  for (const [busId, name, inserts] of [
    ['drum', 'Drum Bus', [effect('transient-shaper', { attackDb: 2, sustainDb: -1 }),
      effect('vca-compressor', { thresholdDb: -22, ratio: 3, attackMs: 13 })]],
    ['acoustic', 'Acoustic Bus', [effect('vca-compressor', { thresholdDb: -24, ratio: 2, attackMs: 20 })]],
    ['synth', 'Synth Bus', [effect('dynamic-eq', { frequencyHz: 1200, thresholdDb: -28, maxCutDb: 3 })]],
  ]) await call('bus_configure', { busId, kind: 'group', name, inserts });
  await call('bus_configure', { busId: 'reverb', kind: 'aux', name: 'Rymer', gainDb: -6,
    inserts: [{ id: 'early', type: 'reverb', preset: 'openair-rymer', enabled: true }] });
  await call('bus_configure', { busId: 'delay', kind: 'aux', name: 'Echo', gainDb: -8,
    inserts: [effect('delay', { delayDivision: 'dottedEighth', delayFeedback: 0.28 })] });
  await call('master_set_chain', { gainDb: -10 });
  for (const part of parts) {
    const { name, role, patchId, notes, controllers, bus, pan } = part;
    const instrument = { patchId };
    if (name === 'Halo') instrument.params = { macro1: 0.12, macro2: 0.18 };
    if (name === 'Glass') instrument.params = { ratio: 3, modulationIndex: 1.9, releaseMs: 240 };
    const { trackId } = await call('track_configure', { action: 'add', kind: 'instrument', name, role,
      outputBusId: bus, instrument });
    part.trackId = trackId;
    const sends = [];
    if (['Kit', 'Piano', 'Strings'].includes(name)) sends.push({ busId: 'reverb', gainDb: name === 'Kit' ? -14 : -9 });
    if (['Steps', 'Skyline', 'Glass'].includes(name)) sends.push({ busId: 'delay', gainDb: -12 });
    await call('mixer_set_channel', { trackId, gainDb: -10, pan, sends });
    await call('clip_write', { trackId, startBar: 1, endBar: bars, notes, controllers });
    if (name === 'Halo') {
      for (const [param, low, high, interp] of [['macro1', 0.12, 0.92, 'bezier'], ['macro2', 0.18, 0.58, 'linear']]) {
        await call('automation_write', { targetId: trackId, param, points: [
          { tick: 12 * 3840, value: low, interp }, { tick: 16 * 3840, value: high, interp: 'step' },
          { tick: 28 * 3840, value: high, interp }, { tick: 31 * 3840, value: low },
        ] });
      }
    }
  }
}

async function balance(call, parts, rough) {
  const findings = rough.masking.findings;
  const kit = parts.find(p => p.name === 'Kit');
  for (const part of parts) {
    const { trackId, target, name } = part;
    const stem = rough.stems.find(s => s.trackId === trackId);
    if (!Number.isFinite(stem?.integratedLufs) || !Number.isFinite(stem.truePeakDbtp)) {
      throw new Error('Missing signal in ' + name);
    }
    const lowOverlap = findings.some(f => f.lowHz < 180 && f.tracks.some(t => t.trackId === trackId));
    const delta = Math.min(target - stem.integratedLufs, -4 - stem.truePeakDbtp);
    const strip = { trackId, gainDb: Math.min(0, -10 + delta) };
    if (name === 'Sub') {
      strip.sidechain = { enabled: true, sourceTrackId: kit.trackId, depthPct: lowOverlap ? 78 : 62, releaseMs: 165 };
      strip.eq = highpass(28);
    }
    if (['Piano', 'Halo', 'Strings'].includes(name)) strip.eq = highpass(lowOverlap ? 155 : 105);
    if (name === 'Fingers') strip.eq = highpass(lowOverlap ? 85 : 60);
    await call('mixer_set_channel', strip);
    if (['Kit', 'Piano', 'Fingers', 'Glass', 'Halo'].includes(name)) {
      // Leave headroom in the verse and open the faders over the build.
      const level = 10 ** (strip.gainDb / 20);
      const verse = level * 10 ** (-(lift(rough) < 5 ? 6 : 4) / 20);
      await call('automation_write', { targetId: trackId, param: 'vol', points: [
        { tick: 0, value: verse * 0.92 }, { tick: 4 * 3840, value: verse },
        { tick: 12 * 3840, value: verse }, { tick: 16 * 3840, value: level },
        { tick: 28 * 3840, value: level }, { tick: 30 * 3840, value: verse },
      ] });
    }
  }
  const mids = findings.find(f => f.lowHz >= 400 && f.highHz <= 3000 &&
    f.tracks.some(t => parts.some(p => p.bus === 'synth' && p.trackId === t.trackId)));
  await call('bus_configure', { busId: 'synth', gainDb: lift(rough) < 3 ? 0 : -1,
    inserts: [effect('dynamic-eq', { frequencyHz: mids ? (mids.lowHz + mids.highHz) / 2 : 1250,
      thresholdDb: -31, q: 1.2, maxCutDb: mids ? 5 : 3 })] });
  await call('bus_configure', { busId: 'acoustic', gainDb: lift(rough) < 3 ? -3 : -1 });
  await call('master_set_chain', { gainDb: -4, quality: { imager: { enabled: true, widthPct: 50 } } });
  let thresholdDb = -13;
  for (let i = 0; i < 5; i++) {
    await call('master_set_chain', { maximizer: { enabled: true, thresholdDb, ceilingDbtp: -1.15, releaseMs: 45 } });
    const { master } = await call('audio_analyze_mix', { includeStems: false });
    const error = master.integratedLufs + 13;
    if (!Number.isFinite(error)) throw new Error('Missing master signal');
    if (Math.abs(error) < 0.35) break;
    thresholdDb = Math.max(-30, Math.min(0, thresholdDb + 2 * error));
  }
}

export async function createGlassSkyline(call, dir) {
  const { parts, chords } = score();
  const { sounds } = await call('catalog_search_sounds', {});
  for (const { patchId } of parts) {
    const engine = patchId.startsWith('synth-') ? 'clap' : 'web';
    if (!sounds.some(s => s.patchId === patchId && s.engine === engine)) throw new Error('Missing ' + engine + ': ' + patchId);
  }
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const path = suffix => join(dir, 'Glass-Skyline' + suffix);
  await arrange(call, parts, chords);
  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  const rough = await call('audio_analyze_mix', { includeStems: true, includeMasking: true, includeSections: true });
  await balance(call, parts, rough);
  const analysis = await call('audio_analyze_mix', { includeStems: true, includeSections: true });
  const comparison = await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
  await call('project_manage', { action: 'save', path: path('.muse.json') });
  const save = (suffix, value) => writeFile(path(suffix), JSON.stringify(value, null, 2) + '\n');
  await save('-analysis.json', analysis);
  await save('-comparison.json', { ...comparison, roughSections: rough.sections, roughMasking: rough.masking });
  await call('audio_export', { outputPath: path('.wav'), format: 'wav24_48k' });
  await call('audio_export', { outputPath: path('.flac'), format: 'flac24' });
  await call('audio_export', { outputPath: path('-stems.zip'), format: 'wav24_48k', stems: true });
  return analysis;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.env.MUSE_SURGE_ROOT;
  if (!root) throw new Error('Set MUSE_SURGE_ROOT first');
  const dir = resolve(process.argv[2] ?? '.tmp/Glass-Skyline');
  const backend = new HybridBackend({ mapPath: resolve(root, 'local', 'muse-daw', 'native-patch-map.json') });
  try {
    const call = createToolHandler(new SessionStore(), backend);
    const report = await createGlassSkyline(async (name, args) => {
      const result = await call(name, args);
      if (result.master?.integratedLufs != null) console.log(name, result.master.integratedLufs, 'LUFS');
      if (result.sections?.length && name === 'audio_analyze_mix') console.table(result.sections, ['name', 'integratedLufs', 'truePeakDbtp']);
      return result;
    }, dir);
    console.log(dir, backend.cacheStats());
    console.table([{ name: 'Master', ...report.master }, ...report.stems], ['name', 'integratedLufs', 'truePeakDbtp']);
  } finally {
    await backend.dispose();
  }
}
