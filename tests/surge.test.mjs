import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { surgePatches } from '../tools/native/surge.mjs';
import { createNeonHorizon } from '../tools/native/neon-horizon.mjs';
import { HybridBackend } from '../mcp/backends/hybrid.mjs';
import { prepareClapRenderV4, prepareClapRenderV5 } from '../mcp/backends/clap-render.mjs';
import { createEmptyProjectV2 } from '../src/core/schema-v2.js';
import { registerSurge, checkCatalog } from '../tools/native/register-surge.mjs';
import { startClient } from './mcp-client.mjs';
import { readStemArchive } from './stem-archive.mjs';
import { measureObjectiveAudioMetrics } from '../src/audio/analysis/diagnostics.js';
import { measure7BandRmsDbfs } from '../src/audio/analysis/spectrum.js';

const host = fileURLToPath(new URL('../tools/native/build/Release/muse-clap-host.exe', import.meta.url));
const rate = 48000;

function decodeWav(wav, seconds) {
  assert.equal(wav.length, 44 + 6 * seconds * rate);
  assert.equal(wav.readUInt32LE(24), rate);
  assert.equal(wav.readUInt16LE(34), 24);
  return [0, 1].map(c => Float32Array.from({ length: seconds * rate }, (_, i) =>
    wav.readIntLE(44 + 6 * i + 3 * c, 3) / 8388608));
}

test('protocol v3 isolates four presets and refuses corrupt files before publishing', async t => {
  const entries = Object.values(await surgePatches()).slice(0, 4);
  const dir = await mkdtemp(join(tmpdir(), 'Surge 検証 '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { path, pluginId, sha256 } = entries[0];
  const tracks = entries.map(({ preset }, i) => ({
    preset, trackGainDb: -6, pan: 0, inMix: true, stemPath: join(dir, i + '.wav'),
    events: ['on', 'off'].map((type, k) => ({ frame: k * rate, type, noteId: 0, key: 60, velocity: k ? 0 : 0.8 })),
  }));
  const outputPath = join(dir, 'master.wav');
  const render = () => spawnSync(host, [], {
    input: JSON.stringify({ version: 3, tracks, plugin: { path, pluginId, sha256 }, outputPath,
      sampleRate: rate, blockSize: 512, frames: 96000, masterGainDb: -12 }),
    encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  const saved = tracks[3].preset;
  await writeFile(outputPath, 'previous');
  tracks[3].preset = { ...saved, sha256: '0'.repeat(64) };
  assert.match(render().stderr, /hash mismatch/);
  const bad = join(dir, 'broken.fxp');
  const data = Buffer.alloc(100);
  await writeFile(bad, data);
  tracks[3].preset = { path: bad, sha256: createHash('sha256').update(data).digest('hex') };
  assert.match(render().stderr, /Invalid Surge preset/);
  assert.equal(await readFile(outputPath, 'utf8'), 'previous');
  await rm(outputPath);
  tracks[3].preset = saved;
  const result = render();
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).version, 3);
  const expected = [-19.99, -20.46, -19.13, -32.17];
  for (const [i, track] of tracks.entries()) {
    const wav = await readFile(track.stemPath);
    const channels = decodeWav(wav, 2);
    const { integratedLufs } = measureObjectiveAudioMetrics(channels, rate);
    assert.ok(Math.abs(integratedLufs - expected[i]) < 0.5, 'unexpected preset level ' + integratedLufs);
  }
});

test('MCP searches sixteen registered patches and round-trips only portable IDs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'Muse catalog '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const map = await registerSurge(dir);
  await assert.rejects(registerSurge(dir), { code: 'EEXIST' });
  const patches = await checkCatalog(map);
  const { call } = startClient(t, { LOCALAPPDATA: dir, MUSE_AUDIO_BACKEND: 'clap' });
  const { sounds } = await call('catalog_search_sounds', {});
  assert.deepEqual(sounds, patches);
  assert.ok(sounds.every(s => !s.synthParameters));
  const result = await call('catalog_search_sounds', { patchId: 'synth-lead', paramQuery: 'filter cutoff', maxSynthParams: 10 });
  assert.equal(result.sounds.length, 1);
  const [lead] = result.sounds;
  assert.ok(lead.totalSynthParams > 10 && lead.synthParameters.length > 0 && lead.synthParameters.length <= 10);
  for (const p of lead.synthParameters) {
    assert.match(p.param, /^synth:.*filter.*cutoff/i);
    assert.ok(p.default >= 0 && p.default <= 1);
  }
  assert.doesNotMatch(JSON.stringify(result), /pluginId|sha256|\.clap|\.fxp/i);
  assert.equal(sounds.length, 16);
  const { parameters } = sounds.find(sound => sound.patchId === 'synth-pad');
  assert.equal(parameters.macro1.label, 'Cutoff');
  assert.equal(parameters.macro1.default, 0);
  assert.ok(Math.abs(parameters.macro8.default - 0.49) < 1e-6);
  assert.equal((await call('catalog_search_sounds', { query: 'bell' })).sounds[0].patchId, 'synth-pad');
  const path = join(dir, 'song.json');
  await call('project_manage', { action: 'create' });
  for (const { patchId, name } of sounds) {
    await call('track_configure', { action: 'add', name, instrument: { patchId } });
  }
  await call('project_manage', { action: 'save', path });
  const project = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(project.tracks.map(track => track.instrument), sounds.map(({ patchId }) => ({ patchId })));
  assert.doesNotMatch(JSON.stringify({ project, sounds }), /pluginId|sha256|\.fxp|\.clap|bindings/);
  await call('project_manage', { action: 'load', path });
  const copy = join(dir, 'copy.json');
  await call('project_manage', { action: 'save', path: copy });
  assert.deepEqual(JSON.parse(await readFile(copy, 'utf8')), project);
});

test('MCP renders, compares and restores registered Surge sounds and recovers from map errors', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'Muse Surge MCP '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const map = await registerSurge(dir);
  const { call } = startClient(t, { LOCALAPPDATA: dir, MUSE_AUDIO_BACKEND: 'clap' });
  await call('project_manage', { action: 'create' });
  await call('arrangement_set_structure', { initialBpm: 120, totalBars: 1 });
  await call('master_set_chain', { gainDb: -12 });
  const ids = [];
  for (const { patchId, name } of (await call('catalog_search_sounds', {})).sounds.slice(0, 4)) {
    const { trackId } = await call('track_configure', { action: 'add', name, instrument: { patchId } });
    ids.push(trackId);
    await call('mixer_set_channel', { trackId, gainDb: -6, pan: 0 });
    await call('clip_write', { trackId, startBar: 1, endBar: 1,
      notes: [{ tick: 0, duration: 1920, pitch: [48, 55, 64, 72][ids.length - 1], velocity: 102 }] });
  }
  const analyze = () => call('audio_analyze_mix', { includeStems: true });
  const before = await analyze();
  assert.deepEqual(before.stems.map(s => s.trackId), ids);
  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  await call('master_set_chain', { gainDb: -18 });
  const { delta } = await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
  assert.ok(Math.abs(delta.integratedLufs + 6) < 0.5);
  await call('track_configure', { action: 'update', trackId: ids[0], instrument: { patchId: 'synth-pad' } });
  const edited = await analyze();
  assert.ok(edited.stems[0].integratedLufs < before.stems[0].integratedLufs - 6);
  await call('project_manage', { action: 'restore', snapshotId });
  const restored = await analyze();
  for (const [i, stem] of restored.stems.entries()) {
    assert.ok(Math.abs(stem.integratedLufs - before.stems[i].integratedLufs) < 0.5);
  }
  assert.ok(Math.abs(restored.master.integratedLufs - before.master.integratedLufs) < 0.5);
  const outputPath = join(dir, 'parts.zip');
  const exportParts = () => call('audio_export', { outputPath, format: 'wav24_48k', stems: true });
  const saved = await readFile(map, 'utf8');
  const broken = JSON.parse(saved);
  broken.patches[3].preset.sha256 = '0'.repeat(64);
  await writeFile(outputPath, 'previous');
  await writeFile(map, JSON.stringify(broken));
  await assert.rejects(exportParts(), /preset SHA-256 mismatch/);
  assert.equal(await readFile(outputPath, 'utf8'), 'previous');
  await writeFile(map, saved);
  assert.deepEqual((await exportParts()).stems.map(s => s.trackId), ids);
  assert.equal(readStemArchive(await readFile(outputPath)).size, 4);
});

test('Neon Horizon: MCP balances four parts and exports eight bars with space for releases', { timeout: 120000 }, async t => {
  const local = await mkdtemp(join(tmpdir(), 'Muse 曲 '));
  t.after(() => rm(local, { recursive: true, force: true }));
  await registerSurge(local);
  const { call } = startClient(t, { LOCALAPPDATA: local, MUSE_AUDIO_BACKEND: 'clap' });
  const dir = join(local, 'take');
  await createNeonHorizon(call, dir);
  await assert.rejects(createNeonHorizon(call, dir), { code: 'EEXIST' });
  const read = suffix => readFile(join(dir, 'Neon-Horizon' + suffix));
  const project = JSON.parse(await read('.muse.json'));
  const analysis = JSON.parse(await read('-analysis.json'));
  const comparison = JSON.parse(await read('-comparison.json'));
  assert.deepEqual(project.tracks.map(t => t.instrument.patchId),
    ['synth-bass', 'synth-chords', 'synth-lead', 'synth-pad']);
  assert.deepEqual(project.tracks.map(t => t.channel.pan), [0, -0.3, 0.15, 0.35]);
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      assert.ok(clip.notes.every(n => clip.startTick + n.tick + n.duration <= 8 * 3840 - 960));
    }
  }
  assert.deepEqual(analysis.range, { startBar: 1, endBar: 8, sampleRate: rate, durationSec: 16 });
  // The last half-second is intentionally reserved for the synth tails.
  for (const finding of analysis.master.findings) {
    assert.ok(['quiet', 'silence'].includes(finding.kind) && finding.first >= 15.5 * rate);
  }
  assert.ok(comparison.delta.integratedLufs > 0);
  assert.ok(Math.abs(comparison.current.master.integratedLufs - analysis.master.integratedLufs) < 0.5);
  const stems = readStemArchive(await read('-stems.zip'));
  assert.deepEqual([...stems.keys()], ['1_Bass.wav', '2_Chords.wav', '3_Lead.wav', '4_Pad.wav']);
  assert.deepEqual(analysis.stems.map(s => s.trackId), project.tracks.map(t => t.id));
  // Each export is a new plugin run. Verify the actual PCM as well as the MCP report.
  const reports = [analysis.master, ...analysis.stems];
  for (const [i, wav] of [await read('.wav'), ...stems.values()].entries()) {
    const { integratedLufs, truePeakDbtp } = measureObjectiveAudioMetrics(decodeWav(wav, 16), rate);
    assert.ok(Math.abs(integratedLufs - reports[i].integratedLufs) < 0.5);
    assert.ok(Math.abs(integratedLufs - [-16, -19, -23, -18, -26][i]) < 1);
    assert.ok(truePeakDbtp <= -1);
  }
});

test('Surge XT loads sixteen factory presets with stable loudness', async t => {
  const patches = await surgePatches();
  const dir = await mkdtemp(join(tmpdir(), 'Muse Surge '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const signatures = [];
  for (const [id, { path, pluginId, sha256, preset }] of Object.entries(patches)) {
    const levels = [];
    for (let take = 0; take < 3; take++) {
      const outputPath = join(dir, id + take + '.wav');
      const request = {
        plugin: { path, pluginId, sha256 }, preset, outputPath, version: 1,
        sampleRate: rate, frames: 2 * rate, blockSize: 512, trackGainDb: -6, masterGainDb: 0,
        events: ['on', 'off'].map((type, i) => ({ frame: i * rate, type, noteId: 0, key: 60, velocity: i ? 0 : 0.8 })),
      };
      const result = spawnSync(host, ['--probe-surge'], {
        input: JSON.stringify(request), encoding: 'utf8', windowsHide: true, timeout: 30000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).pluginId, pluginId);
      assert.match(result.stderr, /inputs=1 outputs=3 notes=1/);
      assert.match(result.stderr, /preset=1 state=1 render=1/);
      assert.match(result.stderr, /latency=0/);
      const wav = await readFile(outputPath);
      const channels = decodeWav(wav, 2);
      const { integratedLufs } = measureObjectiveAudioMetrics(channels, rate);
      assert.ok(Number.isFinite(integratedLufs) && integratedLufs > -60, id);
      levels.push(integratedLufs);
      if (!take) signatures.push(Object.values(measure7BandRmsDbfs(channels, rate)));
    }
    t.diagnostic(id + ' LUFS ' + levels.map(v => v.toFixed(3)).join(', '));
    assert.ok(Math.max(...levels) - Math.min(...levels) <= 0.5, id);
  }
  assert.equal(signatures.length, 16);
  for (const [i, bands] of signatures.slice(0, 4).entries()) {
    for (const other of signatures.slice(0, i)) {
      assert.ok(bands.some((value, j) => Math.abs(value - other[j]) > 3), 'indistinguishable patches');
    }
  }
});

test('v4: Surge responds to MIDI bend, modulation and releases beyond bar nine', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'Muse v4 '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { preset, path, pluginId, sha256 } = (await surgePatches())['synth-lead'];
  for (const initialBpm of [96, 140]) {
    const project = createEmptyProjectV2();
    Object.assign(project.transport, { totalBars: 9, initialBpm });
    const clip = { id: 'a', startTick: 0, durationTicks: 34560,
      notes: [0, 3840, 30720].map(tick => ({ tick, duration: 3840, pitch: 69, velocity: 100 })),
      controllers: { pitch: { points: [{ tick: 3840, value: 16383 }] },
        cc1: { points: [{ tick: 7680, value: 85 }] }, cc64: { points: [{ tick: 7000, value: 127 }, { tick: 9600, value: 0 }] } } };
    project.tracks.push({ id: 's', name: 'Lead', kind: 'instrument', clips: [clip],
      instrument: { patchId: 'synth-lead' }, channel: { gainDb: -6, pan: 0, mute: false, solo: false } });
    const plan = prepareClapRenderV4({ project, tailSeconds: 1 });
    plan.tracks[0].preset = preset;
    const outputPath = join(dir, initialBpm + '.wav');
    const result = spawnSync(host, [], { input: JSON.stringify({ ...plan, outputPath, plugin: { path, pluginId, sha256 } }),
      windowsHide: true, encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.stderr);
    const wav = await readFile(outputPath);
    assert.equal(wav.length, 44 + 6 * Math.ceil((36 * 60 / initialBpm + 1) * rate));
    const sample = i => wav.readIntLE(44 + 6 * i, 3) / 8388608;
    function crossings(start) {
      let n = 0;
      for (let i = start + 9600; i < start + 33600; i++) if (sample(i) < 0 && sample(i + 1) >= 0) n++;
      return n;
    }
    assert.ok(crossings(plan.barFrames[1]) > crossings(0) * 1.05);
    assert.ok(Array.from({ length: 4800 }, (_, i) => sample(plan.frames - rate + i)).some(v => Math.abs(v) > 0.001));
  }
});

test('local custom ID can be searched and rendered while unsafe IDs are rejected', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse local '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = await registerSurge(dir);
  const map = JSON.parse(await readFile(path));
  const entry = { ...map.patches[0], patchId: 'my_custom-bass' };
  map.patches.push(entry);
  await writeFile(path, JSON.stringify(map));
  const { call } = startClient(t, { LOCALAPPDATA: dir, MUSE_AUDIO_BACKEND: 'clap' });
  const { sounds } = await call('catalog_search_sounds', { query: entry.patchId });
  assert.equal(sounds[0].patchId, entry.patchId);
  await call('project_manage', { action: 'create' });
  const { trackId } = await call('track_configure', { action: 'add', name: 'Local', instrument: { patchId: entry.patchId } });
  await call('clip_write', { trackId, startBar: 1, endBar: 1, notes: [{ tick: 0, duration: 960, pitch: 60, velocity: 95 }] });
  assert.ok(Number.isFinite((await call('audio_analyze_mix', {})).master.integratedLufs));
  for (const patchId of ['../oops', 'A', 'a'.repeat(65)]) {
    entry.patchId = patchId;
    await writeFile(path, JSON.stringify(map));
    await assert.rejects(call('catalog_search_sounds', {}), /patch map/);
  }
});

test('hybrid stdio mixes SFZ kit and piano with Surge bass and lead, FDN and sidechain', { timeout: 120000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'Muse Hybrid '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await registerSurge(dir);
  const { call } = startClient(t, { LOCALAPPDATA: dir, MUSE_AUDIO_BACKEND: 'hybrid' });
  await call('project_manage', { action: 'create' });
  await call('arrangement_set_structure', { totalBars: 1, initialBpm: 126 });
  const ids = [];
  for (const [patchId, pitch] of [['sfz-acoustic-kit', 36], ['sfz-grand-piano', 60], ['synth-bass', 36], ['synth-lead', 72]]) {
    const { trackId } = await call('track_configure', { action: 'add', name: patchId, instrument: { patchId } });
    ids.push(trackId);
    await call('mixer_set_channel', { trackId, gainDb: -10 });
    const notes = patchId === 'sfz-acoustic-kit'
      ? [0, 960, 1920, 2880].map(tick => ({ tick, duration: 120, pitch, velocity: 112 }))
      : [{ tick: 0, duration: 3840, pitch, velocity: 100 }];
    await call('clip_write', { trackId, startBar: 1, endBar: 1, notes });
  }
  const before = await call('audio_analyze_mix', { includeStems: true });
  const { busId } = await call('bus_configure', { kind: 'aux', gainDb: -4,
    inserts: [{ id: 'room', type: 'reverb', enabled: true, preset: 'fdn-room', params: { decaySec: 3 } }] });
  await call('mixer_set_channel', { trackId: ids[3], sends: [{ busId, gainDb: -6 }] });
  await call('mixer_set_channel', { trackId: ids[2],
    sidechain: { enabled: true, sourceTrackId: ids[0], depthPct: 95, releaseMs: 450 } });
  const after = await call('audio_analyze_mix', { includeStems: true, includeMasking: true });
  assert.ok(after.range.durationSec > before.range.durationSec);
  assert.ok(after.stems[2].integratedLufs < before.stems[2].integratedLufs - 2);
  assert.ok(after.stems.every(s => Number.isFinite(s.integratedLufs)));
  assert.ok(Array.isArray(after.masking.findings));
  for (const [format, header] of [['wav24_48k', 'RIFF'], ['flac24', 'fLaC']]) {
    const outputPath = join(dir, format);
    await call('audio_export', { outputPath, format });
    assert.equal((await readFile(outputPath)).toString('ascii', 0, 4), header);
  }
});

test('v5 binds Bell Pad Cutoff by initial macro ID and mixes two CLAP binaries', { timeout: 90000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-v5-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const patch = (await surgePatches())['synth-pad'];
  const { path, pluginId, sha256, preset } = patch;
  const project = createEmptyProjectV2();
  const track = { id: 'pad', name: 'Pad', kind: 'instrument', instrument: { patchId: 'synth-pad' },
    channel: { gainDb: -6, pan: 0, mute: false, solo: false }, clips: [{ id: 'a', startTick: 0, durationTicks: 3840,
      notes: [0, 1920].map(tick => ({ tick, duration: 1860, pitch: 57, velocity: 114 })) }] };
  project.tracks.push(track);
  async function presence(macro1, sweep = false) {
    track.instrument.params = { macro1 };
    if (sweep) track.automation = { macro1: { points: [
      { tick: 0, value: 0, interp: 'linear' }, { tick: 1920, value: 1 },
    ] } };
    const plan = prepareClapRenderV5({ project, tailSeconds: 0 });
    plan.tracks[0].preset = preset;
    const outputPath = join(dir, macro1 + '-' + sweep + '.wav');
    const result = spawnSync(host, [], { input: JSON.stringify({ ...plan, outputPath, plugin: { path, pluginId, sha256 } }),
      windowsHide: true, encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Macro 1=M1: Cutoff/);
    const channels = decodeWav(await readFile(outputPath), 2);
    return measure7BandRmsDbfs(channels, rate).presence_2k_6k;
  }
  const closed = await presence(0);
  assert.ok(await presence(1) > closed + 8);
  assert.ok(await presence(0, true) > closed + 5);
  const sine = fileURLToPath(new URL('../tools/native/build/Release/reference-sine.clap', import.meta.url));
  const mapPath = join(dir, 'map.json');
  await writeFile(mapPath, JSON.stringify({ version: 2, patches: [{ ...patch, patchId: 'synth-pad' },
    { patchId: 'basic-sine', path: sine, pluginId: 'org.muse-daw.test.sine',
      sha256: createHash('sha256').update(await readFile(sine)).digest('hex') }] }));
  project.tracks.push({ ...structuredClone(track), id: 'ref', instrument: { patchId: 'basic-sine' } });
  const backend = new HybridBackend({ mapPath });
  t.after(() => backend.dispose());
  const report = await backend.analyzeMix({ project, includeStems: true });
  assert.equal(report.stems.length, 2);
  assert.ok(report.stems.every(s => Number.isFinite(s.integratedLufs) && s.integratedLufs > -70));
});

test('register-clap adds a local patch, preserves Surge and tunes its lead by one octave', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-register-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const map = await registerSurge(dir);
  const plugin = join(host, '..', 'reference-sine.clap');
  const result = spawnSync(process.execPath, ['tools/native/register-clap.mjs', '--plugin', plugin,
    '--map', map, '--patch-id', 'my-sine', '--name', 'My Sine', '--category', 'keys'],
  { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const { call } = startClient(t, { LOCALAPPDATA: dir, MUSE_AUDIO_BACKEND: 'clap' });
  const { sounds } = await call('catalog_search_sounds', {});
  assert.equal(sounds.length, 17);
  assert.equal(sounds.at(-1).patchId, 'my-sine');
  for (const patchId of ['my-sine', 'synth-lead']) {
    await call('project_manage', { action: 'create' });
    const { trackId } = await call('track_configure', { action: 'add', name: 'Voice', instrument: { patchId } });
    await call('clip_write', { trackId, startBar: 1, endBar: 1, notes: [0, 1200].map((detuneCents, i) =>
      ({ tick: 1920 * i, duration: 1800, pitch: 69, velocity: 100, detuneCents })) });
    const path = join(dir, patchId + '.wav');
    await call('audio_export', { outputPath: path, format: 'wav24_48k' });
    const wav = await readFile(path);
    const crossings = start => {
      let count = 0;
      const sample = i => wav.readIntLE(44 + 6 * i, 3);
      for (let i = start + 9600; i < start + 33600; i++) if (sample(i) < 0 && sample(i + 1) >= 0) count++;
      return count;
    };
    const ratio = crossings(rate) / crossings(0);
    assert.ok(ratio > 1.7 && ratio < 2.3, patchId + ' pitch ratio ' + ratio);
  }
});

test('Surge XT Effects.clap processes both CLAP and audio stems in HybridBackend with caching', { timeout: 120000 }, async t => {
  const { surgeEffects } = await import('../tools/native/surge.mjs');
  const { SessionStore } = await import('../mcp/session-store.mjs');
  const { createToolHandler } = await import('../mcp/tools/index.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'muse-surge-fx-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mapPath = join(dir, 'native-patch-map.json');
  const entries = { ...await surgePatches(), ...await surgeEffects() };
  await writeFile(mapPath, JSON.stringify({
    version: 2,
    patches: Object.entries(entries).map(([patchId, settings]) => ({ patchId, ...settings })),
  }));
  const backend = new HybridBackend({ mapPath });
  t.after(() => backend.dispose());
  const store = new SessionStore();
  t.after(() => store.dispose());
  const call = createToolHandler(store, backend);

  const { sounds } = await call('catalog_search_sounds', { kind: 'effect' });
  assert.equal(sounds[0].patchId, 'surge-xt-fx');

  // Create a short 1 kHz burst WAV for an audio track processed by Surge XT Effects.
  const burstPath = join(dir, 'burst.wav');
  const frames = 24000;
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(192000, 28);
  wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < 6000; i++) {
    const s = Math.round(0.35 * Math.sin(2 * Math.PI * 1000 * i / 48000) * 32767);
    wav.writeInt16LE(s, 44 + i * 4);
    wav.writeInt16LE(s, 46 + i * 4);
  }
  await writeFile(burstPath, wav);

  await call('project_manage', { action: 'create', title: 'Surge FX Mix' });
  await call('arrangement_set_structure', { totalBars: 2, initialBpm: 120 });
  const { trackId: leadId } = await call('track_configure', { action: 'add', name: 'Pluck', instrument: { patchId: 'synth-pluck' } });
  await call('clip_write', { trackId: leadId, startBar: 1, endBar: 1, notes: [{ tick: 0, duration: 960, pitch: 64, velocity: 100 }] });
  const { trackId: audioId } = await call('track_configure', { action: 'add', kind: 'audio', name: 'Hit' });
  await call('audio_clip_write', { trackId: audioId, path: burstPath, startBar: 1 });

  let dry;
  try {
    dry = await call('audio_analyze_mix', { startBar: 2, endBar: 2, includeStems: false });
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    return t.skip(error.message);
  }
  const fx = [{ id: 'delay', type: 'clap-fx', preset: 'surge-xt-fx', enabled: true,
    params: { 'Output Mix': 0.85, 'Delay Time Left': 0.65, 'Delay Time Right': 0.7 } }];
  await call('mixer_set_channel', { trackId: leadId, inserts: fx });
  await call('mixer_set_channel', { trackId: audioId, inserts: fx });
  const wet = await call('audio_analyze_mix', { startBar: 2, endBar: 2, includeStems: true });
  assert.ok(wet.master.integratedLufs > dry.master.integratedLufs + 6,
    `Surge XT Delay tail should carry audible audio into bar 2: dry=${dry.master.integratedLufs}, wet=${wet.master.integratedLufs}`);
  assert.equal(wet.stems.length, 2);

  const runsBefore = backend.cacheStats().hostRuns;
  await call('audio_export', { outputPath: join(dir, 'mix.wav'), format: 'wav24_48k' });
  assert.equal(backend.cacheStats().hostRuns, runsBefore);

  await t.test('v7 group and master automation reuse both processed bounces', async () => {
    const { busId } = await call('bus_configure', { kind: 'group', name: 'Plucks', inserts: fx });
    await call('track_configure', { action: 'update', trackId: leadId, outputBusId: busId });
    await call('master_set_chain', { inserts: fx });
    for (const targetId of [busId, 'master']) {
      await call('automation_write', { targetId, param: 'fx:delay:Output Mix',
        points: [{ tick: 0, value: 0.1, interp: 'linear' }, { tick: 3840, value: 0.9 }] });
    }
    const analyze = () => call('audio_analyze_mix', { startBar: 2, endBar: 2, includeStems: true });
    const processed = await analyze();
    assert.equal(backend.cacheStats().hostRuns, runsBefore + 2);
    assert.notEqual(processed.master.integratedLufs, wet.master.integratedLufs);
    assert.deepEqual(processed.stems, wet.stems);
    assert.deepEqual((await analyze()).master, processed.master);
    assert.equal(backend.cacheStats().hostRuns, runsBefore + 2);
  });
  await t.test('v8 uses an external track key and caches its FX result', async () => {
    await call('mixer_set_channel', { trackId: leadId, inserts: [{ ...fx[0], sidechainSourceId: audioId }] });
    const analyze = () => call('audio_analyze_mix', { includeStems: false });
    const runs = backend.cacheStats().hostRuns;
    const first = await analyze();
    const processed = backend.cacheStats().hostRuns;
    assert.ok(processed > runs);
    assert.deepEqual((await analyze()).master, first.master);
    assert.equal(backend.cacheStats().hostRuns, processed);
  });
  await t.test('two sends share an automated v8 aux and its return stem', async () => {
    const { readStemArchive } = await import('./stem-archive.mjs');
    await call('bus_configure', { busId: 'hall', name: 'Hall', kind: 'aux', inserts: [
      { id: 'width', type: 'stereo-chorus', enabled: true }, { ...fx[0], sidechainSourceId: audioId }] });
    for (const trackId of [leadId, audioId]) await call('mixer_set_channel', { trackId,
      sends: [{ busId: 'hall', gainDb: -8, preFader: trackId === leadId }] });
    await call('automation_write', { targetId: 'hall', param: 'fx:delay:Output Mix',
      points: [{ tick: 0, value: 0.5, interp: 'linear' }, { tick: 3840, value: 0.9 }] });
    const outputPath = join(dir, 'returns.zip');
    await call('audio_analyze_mix', {});
    const runs = backend.cacheStats().hostRuns;
    await call('audio_export', { outputPath, format: 'wav24_48k', stems: true, stemMode: 'buses', includeReturns: true });
    const returns = readStemArchive(await readFile(outputPath));
    assert.ok([...returns].some(([name, wav]) => name.includes('Hall') && wav.subarray(44).some(v => v)));
    assert.equal(backend.cacheStats().hostRuns, runs);
  });
  await t.test('Hybrid renders native FX into a portable one-undo audio bounce', async () => {
    const doc = store.session.getProject();
    const result = await call('track_bounce', { sourceId: leadId, mode: 'pre_fader', muteSource: true, endBar: 1 });
    assert.equal(result.durationTicks, 3840);
    const bounced = store.session.getProject();
    assert.match(bounced.assets[result.assetId].uri, /^muse-asset:/);
    assert.ok(bounced.tracks.find(t => t.id === leadId).channel.mute);
    assert.ok(store.session.undo());
    assert.deepEqual(store.session.getProject(), doc);
  });
});

test('v9 Surge expression and named synth lanes participate in dry stem caching', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-v9-'));
  const backend = new HybridBackend({ mapPath: await registerSurge(dir) });
  t.after(async () => { await backend.dispose(); await rm(dir, { recursive: true, force: true }); });
  const project = createEmptyProjectV2({ totalBars: 1 });
  const key = 'synth:Global Volume';
  project.tracks = [{ id: 'pad', name: 'Pad', kind: 'instrument', instrument: { patchId: 'synth-pad', params: { [key]: 0.7 } },
    channel: { gainDb: -6, pan: 0, mute: false, solo: false },
    automation: { [key]: { points: [{ tick: 0, value: 0.7, interp: 'linear' }, { tick: 960, value: 0.8 }] } },
    clips: [{ id: 'chord', startTick: 0, durationTicks: 3840, notes: [
      { tick: 0, pitch: 60, velocity: 100, duration: 1920, pan: -1 },
      { tick: 0, pitch: 67, velocity: 100, duration: 1920, pan: 1, glideCents: 700, brightness: 0.7, pressure: 0.6 }] }] }];
  const run = () => backend.analyzeMix({ project, startBar: 1, endBar: 1 });
  assert.ok(Number.isFinite((await run()).master.integratedLufs));
  await run();
  assert.equal(backend.cacheStats().hostRuns, 1);
  project.tracks[0].automation[key].points[1].value = 0.5;
  await run();
  project.tracks[0].clips[0].notes[1].glideCents = 300;
  await run();
  assert.equal(backend.cacheStats().hostRuns, 3);
});
