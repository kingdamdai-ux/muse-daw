import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createEmptyProjectV2 } from '../src/core/schema-v2.js';
import { readStemArchive } from './stem-archive.mjs';
import { measureObjectiveAudioMetrics } from '../src/audio/analysis/diagnostics.js';
import { measure7BandRmsDbfs, measureLowBandSideDbfs } from '../src/audio/analysis/spectrum.js';
import { ClapBackend } from '../mcp/backends/clap.mjs';
import { HybridBackend } from '../mcp/backends/hybrid.mjs';
import { analyzeClapRender } from '../mcp/backends/clap-analysis.mjs';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { clapToolSchemas } from '../mcp/tools/schemas.mjs';
import { prepareClapRender, prepareClapRenderV4, prepareClapRenderV5, selectClapTracks } from '../mcp/backends/clap-render.mjs';
import { secondsBetweenTicks } from '../src/core/timeline.js';

const mockHost = fileURLToPath(new URL('./fixtures/mock-clap-host.mjs', import.meta.url));
const sha256 = data => createHash('sha256').update(data).digest('hex');
const format = 'wav24_48k';

function arrangement() {
  const project = createEmptyProjectV2();
  project.master.gainDb = 0;
  project.tracks.push({
    id: 'lead', name: 'Lead', kind: 'instrument', instrument: { patchId: 'basic-sine' },
    channel: { gainDb: 0, pan: 0, mute: false, solo: false },
    clips: [{ id: 'a', startTick: 100, durationTicks: 3740,
      notes: [{ tick: 1, duration: 960, pitch: 69, velocity: 127 }] }],
  });
  return project;
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'muse CLAP 音源 '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const outputPath = join(dir, 'existing.wav');
  const mapPath = join(dir, 'native-patch-map.json');
  const path = join(dir, 'test.clap');
  const plugin = { path, pluginId: 'org.muse-daw.test.sine', sha256: sha256('fixture') };
  const saveMap = entry => writeFile(mapPath, JSON.stringify({ 'basic-sine': entry }));
  await writeFile(path, 'fixture');
  await writeFile(outputPath, 'previous');
  await saveMap(plugin);
  const backend = (mode = 'success', options = {}) =>
    new ClapBackend({ mapPath, command: [process.execPath, mockHost, mode], ...options });
  return { dir, backend, plugin, saveMap, mapPath, request: { outputPath, format, project: arrangement() } };
}

test('CLAP schedules absolute frames, off before on, and the song-end release without mutating IR', () => {
  const project = arrangement();
  const [track] = project.tracks;
  track.clips[0].notes[0].duration = 411;
  track.clips.unshift({ id: 'b', startTick: 512, durationTicks: 3328,
    notes: [{ tick: 0, duration: 3328, pitch: 69, velocity: 64 }] });
  const original = structuredClone(project);
  const plan = prepareClapRender({ project, format, startBar: 1, endBar: 1 });
  assert.equal(plan.frames, 96000);
  assert.deepEqual(plan.events.map(({ frame, type, noteId }) => [frame, type, noteId]), [
    [2525, 'on', 1], [12800, 'off', 1], [12800, 'on', 0], [96000, 'off', 0],
  ]);
  assert.deepEqual(plan.events.slice(0, 3).map(event => event.frame % plan.blockSize), [477, 0, 0]);
  assert.equal(plan.events[2].velocity, 64 / 127);
  assert.deepEqual(project, original);
});

test('CLAP only accepts the supported full-song render subset', () => {
  const project = arrangement();
  Object.assign(project.transport, { swing: 0, totalBars: 8, tempoMap: [], timeSignatures: [] });
  const [track] = project.tracks;
  track.instrument.params = { waveform: 'sine', octave: 0 };
  Object.assign(track.channel, { inserts: [], sends: [], eq: { enabled: false, bands: [] } });
  project.buses = [];
  assert.equal(prepareClapRender({ project, format }).frames, 768000);
  for (const [options, message] of [
    [{ format: 'wav16' }, /wav24/],
    [{ startBar: 2 }, /full song/], [{ endBar: 7 }, /full song/],
  ]) assert.throws(() => prepareClapRender({ project, format, ...options }), message);

  for (const [change, message] of [
    [p => p.transport.ppqn = 12, /960/],
    [p => p.transport.totalBars = 9, /bars/],
    [p => p.transport.initialTimeSignature = [3, 4], /4\/4/],
    [p => p.transport.swing = 0.1, /swing/],
    [p => p.transport.tempoMap.push({ tick: 500, bpm: 110, curve: 'step' }), /120 BPM/],
    [p => p.tracks.push(track), /unique track IDs/],
    [p => p.tracks = [], /instrument tracks/],
    [p => p.master.maximizer = { enabled: true }, /master DSP/],
    [(_, t) => t.channel.pan = 1.1, /range/],
    [(_, t) => t.channel.sends.push({ busId: 'aux', gainDb: 0 }), /sends/],
    [(_, t) => t.channel.eq.enabled = true, /track DSP/],
    [(_, t) => t.automation = { pan: { points: [{ tick: 1, value: 0.1 }] } }, /automation/],
    [(_, t) => t.instrument.patchId = 'wasm-fm-keys', /basic-sine/],
    [(_, t) => t.instrument.params.octave = 1, /default settings/],
    [(_, t) => t.clips[0].audioAssetId = 'sample', /audio/],
    [(_, t) => t.clips[0].notes[0].probability = 101, /range/],
    [(_, t) => t.clips[0].notes[0].duration = 30720, /within the song/],
  ]) {
    const copy = structuredClone(project);
    change(copy, copy.tracks[0]);
    assert.throws(() => prepareClapRender({ project: copy, format }), message);
  }
});

test('CLAP binds Surge presets from one local map without changing the portable project', async t => {
  const { dir, mapPath, plugin, backend, request } = await fixture(t);
  const { project } = request;
  const { tracks } = project;
  const preset = { path: join(dir, 'test.fxp'), sha256: sha256('file') };
  await writeFile(preset.path, 'file');
  const patch = { ...plugin, pluginId: 'org.surge-synth-team.surge-xt', preset,
    patchId: 'synth-bass', category: 'bass', name: 'Bass' };
  const register = patches => writeFile(mapPath, JSON.stringify({ version: 2, patches }));
  const { patchResolver } = backend();
  const bind = async () => {
    const plan = prepareClapRender(request);
    assert.equal(plan.version, 3);
    await patchResolver.bindPlan(project, plan);
    return plan.tracks.map(track => track.preset);
  };
  tracks[0].instrument = { patchId: patch.patchId };
  await assert.rejects(bind(), /Unregistered/);
  await register([patch]);
  assert.deepEqual(await bind(), [preset]);
  tracks.push({ ...structuredClone(tracks[0]), id: 'second' });
  assert.deepEqual(await bind(), [preset, preset]);
  assert.doesNotMatch(JSON.stringify(project), /fxp|sha256/);
  tracks[1].instrument.params = { octave: 0 };
  assert.throws(() => prepareClapRender(request), /default settings/);
  tracks[1].instrument = { patchId: 'basic-sine' };
  assert.throws(() => prepareClapRender(request), /one CLAP binary/);
  tracks[1].instrument = { patchId: 'synth-pad' };
  await register([patch, { ...patch, patchId: 'synth-pad', path: join(dir, 'other.clap') }]);
  await assert.rejects(bind(), /one CLAP binary/);
});

test('CLAP v2 isolates eight event lists and separates solo from stem selection', async t => {
  const { backend, request } = await fixture(t);
  const { tracks } = request.project;
  assert.equal(prepareClapRender(request).version, 1);
  for (let i = 1; i < 8; i++) tracks.push({ ...structuredClone(tracks[0]), id: 'track-' + i });
  Object.assign(tracks[0].channel, { solo: true, pan: -1 });
  Object.assign(tracks[1].channel, { mute: true, solo: true });
  const original = structuredClone(request);
  const plan = prepareClapRender(request);
  assert.equal(plan.version, 2);
  assert.equal(plan.tracks.length, 8);
  assert.ok(plan.tracks.every(t => t.events[0].noteId === 0 && t.events[0].frame === 2525));
  assert.deepEqual(plan.tracks.map(t => t.inMix), [true, false, false, false, false, false, false, false]);
  assert.deepEqual(selectClapTracks(tracks).map(t => t.inStems), [true, false, true, true, true, true, true, true]);
  const adapter = backend();
  await adapter.renderExport(request);
  const wav = await readFile(request.outputPath);
  assert.equal(wav.readIntLE(44 + 2525 * 6, 3), Math.round(2097152 * Math.SQRT2));
  assert.equal(wav.readIntLE(47 + 2525 * 6, 3), 0);
  assert.deepEqual(request, original);
  tracks[0].channel.mute = true;
  assert.ok(selectClapTracks(tracks).every(t => !t.inMix));
  tracks[1].instrument.patchId = 'unsupported';
  assert.throws(() => prepareClapRender(request), /basic-sine/);
  tracks.push({ ...tracks[0], id: 'ninth' });
  assert.throws(() => prepareClapRender(request), /instrument tracks/);
});

test('CLAP catalog stays public and verifies the configured file on each resolution', async t => {
  const { backend, plugin, saveMap, mapPath, request } = await fixture(t);
  const adapter = backend();
  const resolver = adapter.patchResolver;
  const [entry] = await resolver.search({ kind: 'instrument', query: 'sine' });
  assert.equal(entry.patchId, 'basic-sine');
  assert.equal(entry.parameters, undefined);
  const macro1 = { min: 0, max: 1, default: 0.25, label: 'Tone' };
  await saveMap({ ...plugin, parameters: { macro1 } });
  assert.deepEqual((await resolver.search())[0].parameters, { macro1 });
  for (const invalid of [{ ...macro1, default: 2 }, { ...macro1, path: 'private' }]) {
    await saveMap({ ...plugin, parameters: { macro1: invalid } });
    await assert.rejects(resolver.search(), /patch map/);
  }
  await saveMap(plugin);
  assert.equal((await resolver.search()).length, 1);
  assert.deepEqual(await resolver.search({ kind: 'drum' }), []);
  assert.ok(!Object.hasOwn(entry, 'path') && !Object.hasOwn(entry, 'pluginId'));
  assert.equal(await resolver.resolve({ patchId: 'basic-square' }), null);
  assert.deepEqual(await resolver.resolve(entry), plugin);
  await writeFile(plugin.path, 'changed');
  await assert.rejects(adapter.renderExport(request), /SHA-256/);
  await saveMap({ ...plugin, path: 'relative.clap' });
  await assert.rejects(adapter.renderExport(request), /patch map/);
  await rm(mapPath);
  await assert.rejects(adapter.renderExport(request), { code: 'ENOENT' });
  await writeFile(mapPath, '{"private":"invalid');
  await assert.rejects(adapter.renderExport(request), /Cannot read native-patch-map.json/);
  assert.equal(await readFile(request.outputPath, 'utf8'), 'previous');
  await writeFile(mapPath, '\uFEFF' + JSON.stringify({ 'basic-sine': plugin }));
  await rm(plugin.path);
  await assert.rejects(adapter.renderExport(request), /Cannot read the CLAP plugin/);
  await writeFile(plugin.path, 'fixture');
  assert.equal((await adapter.renderExport(request)).bytes, 576044);
});

test('local CLAP patches expose only public fields and validate presets before use', async t => {
  const { backend, plugin, dir, mapPath } = await fixture(t);
  const path = join(dir, 'local.fxp');
  await writeFile(path, 'preset');
  const entry = { ...plugin, patchId: 'synth-pad', name: 'Bell Pad', category: 'pad',
    pluginId: 'org.surge-synth-team.surge-xt', preset: { path, sha256: sha256('preset') } };
  const save = patches => writeFile(mapPath, JSON.stringify({ version: 2, patches }));
  await save([entry]);
  const resolver = backend().patchResolver;
  assert.deepEqual(await resolver.search({ query: 'bell synth', category: 'PAD' }),
    [{ patchId: 'synth-pad', name: 'Bell Pad', kind: 'instrument', category: 'pad' }]);
  assert.deepEqual((await resolver.resolve(entry)).preset, entry.preset);
  await assert.rejects(resolver.checkOutputPath(path, plugin.path, process.execPath), /CLAP input/);
  await writeFile(path, 'changed');
  await assert.rejects(resolver.resolve(entry), /preset SHA-256/);
  await rm(path);
  await assert.rejects(resolver.resolve(entry), /Cannot read the CLAP preset/);
  await save([entry, entry]);
  await assert.rejects(resolver.search(), /Duplicate/);
  await save([{ ...entry, preset: { ...entry.preset, path: 'relative.fxp' } }]);
  await assert.rejects(resolver.resolve(entry), /patch map/);
});

test('mock CLAP host renders deterministic stereo PCM at the specified frames and gain', async t => {
  const { backend, request } = await fixture(t);
  const adapter = backend();
  const original = structuredClone(request.project);
  const { outputPath } = request;
  assert.deepEqual(await adapter.renderExport(request), { outputPath, format, bytes: 576044, sampleRate: 48000 });
  assert.deepEqual(request.project, original);
  const wav = await readFile(outputPath);
  let sum = 0;
  for (let i = 0; i < 96000; i++) {
    const left = wav.readIntLE(44 + 6 * i, 3);
    assert.equal(left, wav.readIntLE(47 + 6 * i, 3));
    if (i < 2525 || i >= 26525) assert.equal(left, 0);
    else sum += (left / 8388608) ** 2;
  }
  assert.equal(wav.readIntLE(44 + 6 * 2525, 3), 2097152);
  assert.ok(Math.abs(Math.sqrt(sum / 24000) - 0.25 / Math.SQRT2) < 1e-5);
  await adapter.renderExport(request);
  assert.equal(sha256(await readFile(outputPath)), sha256(wav));
  request.project.master.gainDb = -4;
  request.project.tracks[0].channel.gainDb = -6;
  await adapter.renderExport(request);
  assert.equal((await readFile(outputPath)).readIntLE(44 + 6 * 2525, 3), Math.round(2097152 * 10 ** -0.5));
});

test('CLAP analysis decodes signed stereo PCM and cleans up its private WAV', async t => {
  const { backend, request, dir } = await fixture(t);
  const initial = await readdir(dir);
  const adapter = backend('opposite');
  const original = structuredClone(request.project);
  const report = await analyzeClapRender({ project: request.project }, options => adapter.renderExport(options), dir);
  assert.deepEqual(report.range, { startBar: 1, endBar: 1, sampleRate: 48000, durationSec: 2 });
  assert.ok(Math.abs(report.master.stereo.phaseCorrelation + 1) < 1e-6);
  assert.ok(Math.abs(report.master.samplePeakDbfs - 20 * Math.log10(0.25)) < 1e-5);
  assert.ok(Math.abs(report.master.rmsDbfs - 20 * Math.log10(0.25 / Math.sqrt(8))) < 1e-5);
  assert.deepEqual(report.stems, []);
  assert.deepEqual(request.project, original);
  assert.deepEqual(await readdir(dir), initial);
});

test('CLAP analysis removes private files on invalid PCM, host exit and timeout', async t => {
  const { backend, request, dir } = await fixture(t);
  const initial = await readdir(dir);
  for (const [mode, reason] of [
    ['bad-header', /host WAV/], ['truncated', /host WAV/], ['crash', /host failed/], ['hang', /timed out/],
  ]) {
    const adapter = backend(mode, mode === 'hang' ? { timeoutMs: 300 } : {});
    await assert.rejects(analyzeClapRender({ project: request.project }, options => adapter.renderExport(options), dir), reason);
    assert.deepEqual(await readdir(dir), initial);
    assert.equal(await readFile(request.outputPath, 'utf8'), 'previous');
  }
});

test('CLAP measures inclusive bars after rendering sustained notes from the previous bar', async t => {
  const { backend, request } = await fixture(t);
  const { project } = request;
  project.transport.totalBars = 3;
  project.tracks[0].clips = [{ id: 'a', startTick: 0, durationTicks: 7680,
    notes: [{ tick: 2880, duration: 1920, pitch: 69, velocity: 127 }] }];
  const adapter = backend();
  const pending = adapter.analyzeMix({ project, startBar: 2, endBar: 2 });
  await assert.rejects(adapter.renderExport(request), /in progress/);
  const { range, master, stems, masking } = await pending;
  assert.deepEqual(range, { startBar: 2, endBar: 2, sampleRate: 48000, durationSec: 2 });
  assert.deepEqual(stems, []);
  assert.equal(masking, undefined);
  assert.equal(Object.keys(master.bandRmsDbfs).length, 7);
  assert.equal(master.stereo.phaseCorrelation, 1);
  assert.ok(Math.abs(master.rmsDbfs - 20 * Math.log10(0.25 / Math.sqrt(8))) < 1e-5);
  const silence = master.findings.find(f => f.kind === 'silence');
  assert.equal(silence.first, 24000);
  assert.deepEqual([silence.startBar, silence.startBeat, silence.endBar], [2, 2, 2]);
  assert.equal(silence.end, 96000);
  const last = await adapter.analyzeMix({ project, startBar: 3 });
  assert.equal(last.master.rmsDbfs, -Infinity);
  assert.equal(last.master.findings[0].kind, 'silence');
  assert.equal(last.master.findings[0].first, 0);
  for (const [startBar, endBar] of [[0, 2], [2, 1], [1, 4], [1.5, 2]]) {
    await assert.rejects(adapter.analyzeMix({ project, startBar, endBar }), /bar range/);
  }
  await assert.rejects(adapter.analyzeMix({ project, includeMasking: true }), /masking/);
});

test('CLAP MCP tools compare the common range and leave the editing session intact', async t => {
  const { backend, request, dir } = await fixture(t);
  const path = join(dir, 'project.json');
  await writeFile(path, JSON.stringify(request.project));
  const store = new SessionStore();
  const call = createToolHandler(store, backend(), clapToolSchemas);
  await call('project_manage', { action: 'load', path });
  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  const before = await call('audio_analyze_mix', { includeStems: false, includeMasking: false });
  await call('arrangement_set_structure', { totalBars: 2 });
  await call('master_set_chain', { gainDb: -6 });
  const edited = store.session.getProject();
  const { baseline, current, delta } = await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
  assert.deepEqual(baseline, before);
  assert.deepEqual(current.range, before.range);
  for (const key of ['integratedLufs', 'truePeakDbtp', 'samplePeakDbfs', 'rmsDbfs']) {
    assert.ok(Math.abs(delta[key] + 6) < 0.05, key);
  }
  assert.ok(Math.abs(delta.bandRmsDbfs.mid_400_2k + 6) < 0.05);
  await assert.rejects(call('audio_ab_compare', { baselineSnapshotId: snapshotId, endBar: 2 }), /bar range/);
  await assert.rejects(call('audio_analyze_mix', { includeMasking: true }), /includeMasking/);
  const report = await call('audio_analyze_mix', { includeStems: true, endBar: 1 });
  assert.deepEqual(report.master, current.master);
  assert.equal(report.stems[0].trackId, 'lead');
  assert.equal(report.stems[0].integratedLufs, before.master.integratedLufs);
  assert.deepEqual(store.session.getProject(), edited);
});

test('CLAP stem ZIP keeps unmuted tracks in order, even with solo and duplicate names', async t => {
  const { backend, request, dir, plugin } = await fixture(t);
  const { tracks, master } = request.project;
  const [lead] = tracks;
  lead.name = '伴奏/音:*?';
  tracks.push({ ...structuredClone(lead), id: 'muted' }, { ...structuredClone(lead), id: 'other' });
  tracks[1].channel.mute = true;
  lead.channel.solo = true;
  Object.assign(tracks[2].channel, { gainDb: -6, pan: 1 });
  master.gainDb = -12;
  const outputPath = join(dir, 'stems.zip');
  const options = { ...request, outputPath, stems: true };
  const adapter = backend();
  const result = await adapter.renderExport(options);
  const zip = await readFile(outputPath);
  assert.equal(zip.length, result.bytes);
  assert.deepEqual(result.stems, [{ trackId: 'lead', name: lead.name }, { trackId: 'other', name: lead.name }]);
  const entries = readStemArchive(zip);
  assert.deepEqual([...entries.keys()], ['1_伴奏_音___.wav', '2_伴奏_音___.wav']);
  const [a, b] = entries.values();
  assert.equal(a.length, 576044);
  assert.equal(b.length, a.length);
  const offset = 44 + 6 * 2525;
  assert.equal(a.readIntLE(offset, 3), 2097152);
  assert.equal(b.readIntLE(offset, 3), 0);
  assert.equal(b.readIntLE(offset + 3, 3), Math.round(2097152 * Math.SQRT2 * 10 ** (-6 / 20)));
  await assert.rejects(adapter.renderExport({ ...options, outputPath: plugin.path }), /CLAP input/);
  await assert.rejects(backend('bad-stem').renderExport(options), /host WAV/);
  for (const track of tracks) track.channel.mute = true;
  await assert.rejects(adapter.renderExport(options), /No unmuted/);
  assert.equal(sha256(await readFile(outputPath)), sha256(zip));
  assert.ok(!(await readdir(dir)).some(name => name.endsWith('.tmp')));
});

test('CLAP bar reports match the same PCM in each exported stem, including sustained notes', async t => {
  const { backend, request } = await fixture(t);
  const adapter = backend();
  const { project } = request;
  project.transport.totalBars = 2;
  project.master.gainDb = -8;
  const [first] = project.tracks;
  first.role = 'lead';
  first.clips = [{ id: 'a', startTick: 0, durationTicks: 7680,
    notes: [{ tick: 3600, duration: 1200, pitch: 69, velocity: 127 }] }];
  const second = { ...structuredClone(first), id: 'second', name: 'Bass', role: 'bass' };
  second.clips[0].notes[0].pitch = 40;
  second.channel.pan = 0.75;
  first.channel.solo = true;
  const muted = { ...structuredClone(first), id: 'muted' };
  muted.channel.mute = true;
  project.tracks.push(second, muted);
  await adapter.renderExport({ ...request, stems: true });
  const files = [...readStemArchive(await readFile(request.outputPath)).values()];
  const options = { project, startBar: 2, endBar: 2 };
  const original = structuredClone(project);
  const report = await adapter.analyzeMix({ ...options, includeStems: true });
  assert.deepEqual(report.master, (await adapter.analyzeMix(options)).master);
  assert.equal(report.stems.length, 2);
  for (const [i, stem] of report.stems.entries()) {
    const channels = [0, 1].map(c => Float32Array.from({ length: 96000 }, (_, frame) =>
      files[i].readIntLE(44 + (96000 + frame) * 6 + c * 3, 3) / 8388608));
    const { integratedLufs, truePeakDbtp, crestFactorDb, lraLu, phaseCorrelation } = measureObjectiveAudioMetrics(channels, 48000);
    assert.ok(Number.isFinite(integratedLufs));
    const { id, name, role } = project.tracks[i];
    assert.deepEqual(stem, { trackId: id, name, role, integratedLufs, truePeakDbtp, crestFactorDb, findings: [],
      lraLu, stereo: { phaseCorrelation, lowBandSideDbfs: measureLowBandSideDbfs(channels, 48000) },
      bandRmsDbfs: measure7BandRmsDbfs(channels, 48000) });
  }
  assert.deepEqual(project, original);
  for (const track of project.tracks) track.channel.mute = true;
  const silence = await adapter.analyzeMix({ ...options, includeStems: true });
  assert.deepEqual(silence.stems, []);
  assert.equal(silence.master.rmsDbfs, -Infinity);
});

test('CLAP WAV export cannot replace its own inputs', async t => {
  const { backend, request, plugin, mapPath } = await fixture(t);
  const adapter = backend();
  for (const outputPath of [plugin.path, mapPath]) {
    const original = await readFile(outputPath);
    await assert.rejects(adapter.renderExport({ ...request, outputPath }), /CLAP input/);
    assert.deepEqual(await readFile(outputPath), original);
  }
});

test('host failures preserve the original file and remove temporary output', async t => {
  const { backend, request, dir } = await fixture(t);
  const initial = await readdir(dir);
  for (const [mode, message, options] of [
    ['crash', /host failed/], ['bad-json', /host JSON/], ['wrong-id', /host response/],
    ['bad-header', /host WAV/], ['truncated', /host WAV/],
    ['missing', /host failed/, { command: [join(dir, 'missing.exe')] }],
    ['hang', /timed out/, { timeoutMs: 300 }],
  ]) {
    await assert.rejects(backend(mode, options).renderExport(request), message);
    assert.deepEqual(await readdir(dir), initial);
    assert.equal(await readFile(request.outputPath, 'utf8'), 'previous');
  }
});

test('dispose waits for an active host to exit and cleans up the incomplete export', async t => {
  const { backend, request, dir } = await fixture(t);
  const adapter = backend('hang');
  t.after(() => adapter.dispose());
  const rejected = assert.rejects(adapter.renderExport(request), /disposed/);
  const hasTemp = async () => (await readdir(dir)).some(name => name.endsWith('.tmp'));
  for (let i = 0; i < 200 && !await hasTemp(); i++) await delay(10);
  assert.ok(await hasTemp());
  await adapter.dispose();
  await rejected;
  assert.ok(!await hasTemp());
  assert.equal(await readFile(request.outputPath, 'utf8'), 'previous');
});

test('v4 maps tempo ramps, meter changes and ordered, interpolated controllers to frames', () => {
  const project = arrangement();
  Object.assign(project.transport, { totalBars: 16, initialBpm: 128,
    tempoMap: [{ tick: 960, bpm: 128, curve: 'linear' }, { tick: 3840, bpm: 92, curve: 'step' }],
    timeSignatures: [{ bar: 9, numerator: 3, denominator: 4 }] });
  const clip = project.tracks[0].clips[0];
  clip.startTick = 0;
  clip.notes = [0, 960].map(tick => ({ tick, duration: 960, pitch: 60, velocity: 88 }));
  clip.controllers = { cc64: { points: [{ tick: 960, value: 127 }] },
    cc1: { points: [{ tick: 0, value: 0, interp: 'linear' }, { tick: 960, value: 127 }] },
    pitch: { points: [{ tick: 0, value: 8192, interp: 'bezier' }, { tick: 960, value: 16383 }] } };
  const plan = prepareClapRenderV4({ project });
  assert.equal(plan.frames, Math.ceil((secondsBetweenTicks(project, 0, 56 * 960) + 2.5) * 48000));
  assert.equal(plan.tempoSegments[1].slope, -12);
  const { events } = plan.tracks[0];
  assert.deepEqual(events.filter(e => e.frame === 22500).map(e => e.type), ['off', 'cc', 'cc', 'pitch', 'on']);
  assert.deepEqual(events.filter(e => e.frame === 960).map(e => e.value), [5, 8235]);
  Object.assign(project.transport, { totalBars: 128, initialBpm: 128, tempoMap: [], timeSignatures: [] });
  assert.equal(prepareClapRenderV4({ project }).frames, 242.5 * 48000);
  project.transport.initialBpm = 4;
  assert.throws(() => prepareClapRenderV4({ project }), /600 seconds/);
});

test('hybrid prefers registered IDs, batches dry unity stems and cleans up on failure', async t => {
  const { mapPath, request } = await fixture(t);
  const backend = new HybridBackend({ mapPath, command: [process.execPath, mockHost, 'success'] });
  t.after(() => backend.dispose());
  const catalog = await backend.patchResolver.search();
  assert.deepEqual(catalog.filter(s => s.patchId === 'basic-sine').map(s => s.engine), ['clap']);
  assert.equal(catalog.find(s => s.patchId === 'sfz-grand-piano').engine, 'web');
  const { project } = request;
  project.tracks[0].channel.gainDb = -12;
  project.tracks[0].channel.pan = 1;
  project.tracks.push({ ...structuredClone(project.tracks[0]), id: 'other' });
  let path;
  await assert.rejects(backend.withStems(project, async stems => {
    assert.equal(stems.length, 2);
    path = stems[0].path;
    const wav = await readFile(path);
    for (const offset of [0, 3]) assert.equal(wav.readIntLE(44 + 2525 * 6 + offset, 3), 2097152);
    throw new Error('consumer failed');
  }), /consumer failed/);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  await rm(mapPath);
  assert.equal(await backend.withStems(project, stems => stems.length), 0);
});

test('v5 schedules eight normalized macros and 20 ms ramps on up to 32 tracks', async () => {
  const project = arrangement();
  const [track] = project.tracks;
  track.instrument = { patchId: 'synth-pad', params: Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => ['macro' + (i + 1), i / 8])) };
  track.automation = Object.fromEntries(['linear', 'bezier', 'step'].map((interp, i) =>
    ['macro' + (i + 1), { points: [{ tick: 0, value: 0, interp }, { tick: 768, value: 1 }] }]));
  project.tracks = Array.from({ length: 32 }, (_, i) => ({ ...structuredClone(track), id: 't' + i }));
  const copy = structuredClone(project);
  const plan = prepareClapRenderV5({ project });
  assert.equal(plan.version, 5);
  assert.equal(plan.tracks.length, 32);
  const { events } = plan.tracks[0];
  assert.deepEqual(events.slice(0, 8), Object.entries(track.instrument.params).map(([key, value]) =>
    ({ frame: 0, type: 'param', key, value })));
  assert.deepEqual(events.filter(e => e.frame === 4800).map(e => e.value), [0.25, 0.15625]);
  assert.deepEqual(project, copy);
  const { migrateV2ToV1 } = await import('../src/core/migrate-v1.js');
  const legacy = migrateV2ToV1(project);
  assert.equal(legacy.tracks[0].instrumentTone.cutoff, 300);
  assert.ok(legacy.tracks[0].instrumentTone.release < 20);
  project.tracks.push(track);
  assert.throws(() => prepareClapRenderV5({ project }), /32/);
  project.tracks.pop();
  project.tracks[0].automation.macro1.points[0].value = 2;
  assert.throws(() => prepareClapRenderV5({ project }), /macro/);
});

test('hybrid splits by binary and recombines stems in project order', async t => {
  const { dir, mapPath, plugin, request: { project } } = await fixture(t);
  const path = join(dir, 'other.clap');
  await writeFile(path, 'other');
  await writeFile(mapPath, JSON.stringify({ version: 2, patches: [
    { ...plugin, patchId: 'basic-sine' },
    { ...plugin, path, sha256: sha256('other'), patchId: 'other', category: 'test', name: 'Other' },
  ] }));
  const backend = new HybridBackend({ mapPath, command: [process.execPath, mockHost, 'success'] });
  t.after(() => backend.dispose());
  project.tracks = Array.from({ length: 10 }, (_, i) => ({
    ...structuredClone(project.tracks[0]), id: 't' + i, instrument: { patchId: i === 1 ? 'other' : 'basic-sine' },
  }));
  await backend.withStems(project, stems => {
    assert.deepEqual(stems.map(s => s.trackId), project.tracks.map(t => t.id));
    assert.equal(new Set(stems.map(s => s.path)).size, 10);
    for (const stem of stems) assert.match(stem.key, /^[a-f0-9]{64}$/);
  });
});

test('hybrid reuses dry content for mixer edits and renders just the edited part', async t => {
  const { mapPath, request: { project } } = await fixture(t);
  const backend = new HybridBackend({ mapPath, command: [process.execPath, mockHost, 'success'] });
  t.after(() => backend.dispose());
  project.tracks = [60, 64, 67].map(pitch => {
    const track = structuredClone(project.tracks[0]);
    track.id = 's' + pitch;
    track.clips[0].notes[0].pitch = pitch;
    return track;
  });
  const render = () => backend.withStems(project, stems => Promise.all(stems.map(async s => sha256(await readFile(s.path)))));
  const first = await render();
  const track = project.tracks[1];
  Object.assign(track.channel, { gainDb: -6, pan: 1, solo: true, eq: { enabled: true, bands: [] },
    inserts: [{ id: 'comp', type: 'vca-compressor', enabled: true, params: { ratio: 4 } }] });
  track.name = 'Renamed';
  track.outputBusId = 'bus';
  project.buses = [{ id: 'bus', name: 'Bus', kind: 'group', gainDb: -3, pan: 0 }];
  project.master.gainDb = -4;
  assert.deepEqual(await render(), first);
  const bytes = 3 * (44 + 216000 * 6);
  assert.deepEqual(backend.cacheStats(), { hostRuns: 1, hits: 3, misses: 3, bytes, entries: 3 });
  track.clips[0].notes[0].pitch++;
  const edited = await render();
  assert.notEqual(edited[1], first[1]);
  assert.equal(edited[0], first[0]);
  assert.equal(edited[2], first[2]);
  assert.equal(backend.cacheStats().hits, 5);
  assert.equal(backend.cacheStats().misses, 4);
  track.instrument.params = { macro1: 0.4 };
  await render();
  assert.equal(backend.cacheStats().hits, 7);
  assert.equal(backend.cacheStats().misses, 5);
  assert.equal(backend.cacheStats().hostRuns, 3);
  project.transport.initialBpm = 113;
  await render();
  assert.equal(backend.cacheStats().misses, 8);
});

test('LRU eviction leaves acquired files readable and dispose removes the private cache', async t => {
  const { ClapStemCache } = await import('../mcp/backends/stem-cache.mjs');
  const { dir, request, backend } = await fixture(t);
  const plan = prepareClapRender(request);
  const { bytes } = await backend().renderExport(request);
  const cache = new ClapStemCache({ maxBytes: bytes * 2 });
  t.after(() => cache.dispose());
  await assert.rejects(cache.put('bad', join(dir, 'test.clap'), plan), /Invalid CLAP/);
  await cache.put('a', request.outputPath, plan);
  await cache.put('b', request.outputPath, plan);
  const active = join(dir, 'active.wav');
  assert.ok(await cache.acquire('a', active, plan));
  await cache.put('c', request.outputPath, plan);
  assert.equal(await cache.acquire('b', join(dir, 'b.wav'), plan), false);
  assert.equal(cache.stats().bytes, bytes * 2);
  await cache.put('d', request.outputPath, plan);
  assert.equal(await cache.acquire('a', join(dir, 'a.wav'), plan), false);
  const root = cache.directory;
  await cache.dispose();
  await assert.rejects(readdir(root), { code: 'ENOENT' });
  assert.deepEqual(await readFile(active), await readFile(request.outputPath));
});

test('CLAP section analysis reuses a single quantized master and clips to inclusive bars', async t => {
  const { request: { project }, backend } = await fixture(t);
  project.transport.totalBars = 3;
  project.sections = [{ id: 's', name: 'Opening', startBar: 1, endBar: 2 }];
  const call = backend();
  t.after(() => call.dispose());
  const { sections, master } = await call.analyzeMix({ project, includeSections: true, endBar: 1 });
  assert.equal(sections.length, 1);
  assert.equal(sections[0].durationSec, 2);
  assert.equal(sections[0].endBar, 1);
  assert.equal(master.lraLu, null);
  for (const key of ['integratedLufs', 'rmsDbfs', 'truePeakDbtp', 'bandRmsDbfs']) {
    assert.deepEqual(sections[0][key], master[key]);
  }
});

test('CLAP probability uses the absolute unswung tick and original track index', async () => {
  const { shouldTriggerNoteProbability: fire } = await import('../src/core/probability.js');
  const project = arrangement();
  const notes = Array.from({ length: 32 }, (_, i) => ({
    tick: i * 100, pitch: 60, duration: 60, velocity: 100, probability: 50,
  }));
  project.tracks[0].clips[0].notes = notes;
  const plan = () => prepareClapRenderV5({ project, trackIndices: [4] }).tracks[0].events;
  assert.deepEqual(plan(), plan());
  assert.deepEqual(plan().filter(e => e.type === 'on').map(e => e.frame),
    notes.filter(n => fire(50, 4, 100 + n.tick, 60)).map(n => 25 * (100 + n.tick)));
});

test('v4/v5 resolve note and instrument articulations before event conversion', () => {
  const project = arrangement();
  const track = project.tracks[0];
  track.instrument.articulation = 'staccato';
  track.clips[0].notes = [undefined, 'legato', 'marcato'].map((act, i) => ({
    tick: i * 1100, duration: 960, pitch: 60, velocity: 80, ...(act && { articulation: act }),
  }));
  for (const plan of [prepareClapRenderV4, prepareClapRenderV5]) {
    const { events } = plan({ project }).tracks[0];
    const notes = events.filter(e => e.type === 'on' || e.type === 'off');
    assert.deepEqual([0, 2, 4].map(i => notes[i + 1].frame - notes[i].frame), [432, 1000, 749].map(d => d * 25));
    assert.equal(notes[4].velocity, 98 / 127);
  }
});

test('shared aux supports external keys and Web FX, EQ and macro automation round trips', async () => {
  const { migrateV1ToV2, migrateV2ToV1 } = await import('../src/core/migrate-v1.js');
  const project = arrangement();
  const [track] = project.tracks;
  const lane = { points: [{ tick: 101, value: 0.5, interp: 'bezier' }] };
  track.channel.sends = [{ busId: 'room', gainDb: -10, preFader: true }];
  track.automation = { macro1: lane, macro2: lane };
  project.tracks.push({ ...structuredClone(track), id: 'key' });
  project.buses = [{ id: 'room', name: 'Room', kind: 'aux', gainDb: -3, pan: 0,
    inserts: [{ type: 'stereo-chorus', id: 'wide', enabled: true },
      { type: 'clap-fx', id: 'fx', preset: 'delay-fx', enabled: true, sidechainSourceId: 'key' }],
    automation: { 'fx:wide:mixPct': lane } }];
  project.master.eq = { enabled: true, bands: [{ type: 'lowpass', freqHz: 400, q: 1, gainDb: 0 }] };
  project.master.automation = { 'eq:0:freqHz': { points: [{ tick: 270, value: 8000, interp: 'linear' }] } };
  const restored = migrateV1ToV2(migrateV2ToV1(project));
  assert.deepEqual(restored.master.automation, project.master.automation);
  assert.deepEqual(restored.tracks[0].automation, track.automation);
  const room = restored.buses.find(b => b.id === 'room');
  assert.deepEqual(room.automation, project.buses[0].automation);
  assert.equal(room.inserts[1].sidechainSourceId, restored.tracks[1].id);
});

test('CLAP discovery accepts legacy names and validates optional normalized information', async t => {
  const { plugin, saveMap, backend } = await fixture(t);
  const key = 'Filter/Cutoff';
  plugin.synthParameters = [key];
  const query = { patchId: 'basic-sine', paramQuery: 'filter CUT' };
  await saveMap(plugin);
  assert.deepEqual((await backend().patchResolver.search(query))[0].synthParameters, [{ param: 'synth:' + key }]);
  plugin.synthParameterInfo = { [key]: { default: 2 } };
  await saveMap(plugin);
  await assert.rejects(backend().patchResolver.search(query), /Invalid|invalid/);
});

test('MCP batch writes an exponential synth control and beat overrides', async () => {
  const store = new SessionStore(), call = createToolHandler(store, {}, clapToolSchemas);
  const { trackId } = await call('track_configure', { action:'add' });
  await call('project_batch_edit',{ operations: [{ tool:'automation_write',arguments: {
    targetId:trackId,param:'synth:Volume', generator: { startBar:1,endBar:1,shape:'exp_rise',minValue:0,maxValue:1 },
    points:[{bar:1,beat:2,value:0.1}] } }] });
  const points = store.session.getProject().tracks[0].automation['synth:Volume'].points;
  assert.equal(points.at(-1).value,1);
  assert.equal(points.find(p => p.tick === 960).value,0.1);
  assert.equal(points.find(p => p.tick === 1920).value,0.125);
});
