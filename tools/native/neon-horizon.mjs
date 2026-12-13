import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ClapBackend } from '../../mcp/backends/clap.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';
import { clapToolSchemas } from '../../mcp/tools/schemas.mjs';

// Am7 – F – C – G, repeated with a higher answer in the second phrase.
// Durations and offsets are in sixteenths. Leave beat four of bar eight for releases.
function arrange() {
  const bass = [], chords = [], lead = [], pad = [];
  const melody = [
    [[2, 3, 76], [5, 1, 79], [6, 4, 81], [11, 2, 76], [14, 2, 72]],
    [[0, 5, 69], [6, 2, 72], [9, 3, 76], [12, 2, 74], [14, 1, 72]],
    [[0, 3, 67], [4, 2, 72], [6, 5, 76], [12, 1, 74], [13, 2, 72]],
    [[0, 6, 71], [7, 1, 72], [8, 3, 74], [13, 2, 79]],
    [[0, 2, 76], [3, 2, 79], [6, 4, 81], [10, 1, 83], [11, 3, 84], [14, 1, 81]],
    [[0, 5, 81], [6, 2, 79], [9, 3, 76], [12, 2, 74], [14, 1, 72]],
    [[0, 3, 76], [4, 2, 79], [6, 5, 84], [11, 1, 83], [12, 2, 81], [14, 1, 79]],
    [[0, 2, 74], [2, 1, 76], [3, 2, 71], [5, 3, 67]],
  ];
  for (const [bar, phrase] of melody.entries()) {
    const i = bar % 4;
    const last = bar === 7;
    const note = (part, step, length, pitch, velocity) => part.push({
      tick: (bar * 16 + step) * 240, duration: length * 240 - 36, pitch, velocity,
    });
    const root = [45, 41, 36, 43][i];
    note(bass, 0, 3, root, 109);
    note(bass, 3, 1, root + 12, 75);
    note(bass, 6, 2, root + 7, 96);
    note(bass, 8, last ? 4 : 3, root, 104);
    if (!last) {
      note(bass, 12, 2, root + (bar < 4 ? 7 : 12), 88);
      note(bass, 15, 1, [43, 40, 38, 43][i], 70);
    }
    // Maj-Min Saw voices a major triad on one key. C over the A bass gives Am7.
    const key = [60, 65, 60, 67][i];
    note(chords, 2, 2, key, 89);
    note(chords, 6, 1, key, 74);
    note(chords, 10, 2, key, 95);
    if (!last && bar % 2) note(chords, 13, 2, key, 80);
    for (const pitch of [[57, 60, 64], [57, 60, 65], [55, 60, 64], [55, 59, 62]][i]) {
      note(pad, 0, last ? 4 : 15, pitch, 87);
    }
    for (const [step, length, pitch] of phrase) note(lead, step, length, pitch, length === 1 ? 76 : 101);
  }
  return [
    { name: 'Bass', role: 'bass', patchId: 'synth-bass', pan: 0, notes: bass, target: -19 },
    { name: 'Chords', role: 'harmony_keys', patchId: 'synth-chords', pan: -0.3, notes: chords, target: -23 },
    { name: 'Lead', role: 'lead', patchId: 'synth-lead', pan: 0.15, notes: lead, target: -18 },
    { name: 'Pad', role: 'harmony', patchId: 'synth-pad', pan: 0.35, notes: pad, target: -26 },
  ];
}

function adjustedGain({ integratedLufs, truePeakDbtp }, target) {
  if (![integratedLufs, truePeakDbtp].every(Number.isFinite)) throw new Error('Missing signal');
  // Start at −10 dB and keep headroom for differences between plugin runs.
  const gain = -10 + Math.min(target - integratedLufs, -3 - truePeakDbtp);
  return Math.min(12, Math.floor(gain * 10) / 10);
}

export async function createNeonHorizon(call, dir) {
  const parts = arrange();
  const { sounds } = await call('catalog_search_sounds', {});
  for (const { patchId } of parts) {
    if (!sounds.some(s => s.patchId === patchId)) throw new Error('Missing sound: ' + patchId);
  }
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir); // A new take must never overwrite an earlier export.
  const path = suffix => join(dir, 'Neon-Horizon' + suffix);
  const report = (suffix, result) => writeFile(path(suffix), JSON.stringify(result, null, 2) + '\n');
  await call('project_manage', { action: 'create', title: 'Neon Horizon' });
  await call('arrangement_set_structure', { initialBpm: 120, totalBars: 8 });
  await call('master_set_chain', { gainDb: -10 });
  for (const part of parts) {
    const { name, role, patchId, pan, notes } = part;
    const { trackId } = await call('track_configure', { action: 'add', kind: 'instrument', name, role,
      instrument: { patchId } });
    part.trackId = trackId;
    await call('mixer_set_channel', { trackId, gainDb: -10, pan });
    await call('clip_write', { trackId, startBar: 1, endBar: 8, notes });
  }
  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  const analyze = () => call('audio_analyze_mix', { includeStems: true });
  const before = await analyze();
  for (const { trackId, target } of parts) {
    const stem = before.stems.find(s => s.trackId === trackId);
    await call('mixer_set_channel', { trackId, gainDb: adjustedGain(stem, target) });
  }
  const { master } = await call('audio_analyze_mix', {});
  await call('master_set_chain', { gainDb: adjustedGain(master, -16) });
  await call('project_manage', { action: 'save', path: path('.muse.json') });
  const comparison = await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
  const analysis = await analyze();
  await report('-comparison.json', comparison);
  await report('-analysis.json', analysis);
  const format = 'wav24_48k';
  await call('audio_export', { format, outputPath: path('.wav') });
  await call('audio_export', { format, outputPath: path('-stems.zip'), stems: true });
  return analysis;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.env.MUSE_SURGE_ROOT;
  if (!root) throw new Error('Set MUSE_SURGE_ROOT first');
  const dir = resolve(process.argv[2] ?? '.tmp/Neon-Horizon');
  const backend = new ClapBackend({ mapPath: resolve(root, 'local', 'muse-daw', 'native-patch-map.json') });
  try {
    const call = createToolHandler(new SessionStore(), backend, clapToolSchemas);
    const { master, stems } = await createNeonHorizon(call, dir);
    console.log(dir);
    console.table([{ name: 'Master', ...master }, ...stems], ['name', 'integratedLufs', 'truePeakDbtp']);
  } finally {
    await backend.dispose();
  }
}
