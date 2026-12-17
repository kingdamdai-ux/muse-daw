import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClapBackend } from '../mcp/backends/clap.mjs';
import { prepareClapRender } from '../mcp/backends/clap-render.mjs';
import { createEmptyProjectV2 } from '../src/core/schema-v2.js';
import { startClient } from './mcp-client.mjs';
import { readStemArchive } from './stem-archive.mjs';

const build = fileURLToPath(new URL('../tools/native/build/Release/', import.meta.url));
const host = join(build, 'muse-clap-host.exe');
const path = join(build, 'reference-sine.clap');
const digest = data => createHash('sha256').update(data).digest('hex');
const format = 'wav24_48k';

async function fixture(t) {
  // Explicit native tests must fail if either build artifact is missing.
  await access(host);
  const plugin = { path, pluginId: 'org.muse-daw.test.sine', sha256: digest(await readFile(path)) };
  const dir = await mkdtemp(join(tmpdir(), 'Muse 音声 '));
  const outputPath = join(dir, '結果.wav');
  await mkdir(join(dir, 'muse-daw'));
  const mapPath = join(dir, 'muse-daw', 'native-patch-map.json');
  const saveMap = entry => writeFile(mapPath, JSON.stringify({ 'basic-sine': entry }));
  await saveMap(plugin);
  const backend = new ClapBackend({ mapPath });
  t.after(async () => {
    await backend.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  const project = createEmptyProjectV2();
  project.master.gainDb = 0;
  const clip = { id: 'a', startTick: 0, durationTicks: 3840,
    notes: [{ tick: 101, duration: 960, pitch: 69, velocity: 127 }] };
  project.tracks.push({
    id: 'lead', name: 'Reference', kind: 'instrument', instrument: { patchId: 'basic-sine' },
    channel: { gainDb: 0, pan: 0, mute: false, solo: false }, clips: [clip],
  });
  const request = { project, outputPath, format };
  const render = async () => {
    assert.deepEqual(await backend.renderExport(request), { format, outputPath, sampleRate: 48000, bytes: 576044 });
    return (await readFile(outputPath)).subarray(44);
  };
  return { dir, plugin, request, clip, render, saveMap };
}

const sample = (pcm, frame) => pcm.readIntLE(frame * 6, 3);

async function startNativeClient(t) {
  const { dir, plugin, request: { outputPath }, saveMap } = await fixture(t);
  const { call, request, send } = startClient(t, {
    MUSE_AUDIO_BACKEND: 'clap', LOCALAPPDATA: dir, TEMP: dir, TMP: dir,
  });
  await request('initialize', {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'native-test', version: '1' },
  });
  send({ method: 'notifications/initialized' });
  return { call, request, dir, plugin, saveMap, outputPath };
}

async function startReferenceSession(t) {
  const { call, request, dir, plugin, saveMap, outputPath } = await startNativeClient(t);
  const { tools } = await request('tools/list');
  const exporter = tools.find(tool => tool.name === 'audio_export');
  assert.deepEqual(exporter.inputSchema.properties.format.enum, ['wav24_48k', 'midi']);
  const { sounds } = await call('catalog_search_sounds', {});
  assert.deepEqual(sounds.map(sound => sound.patchId), ['basic-sine']);
  assert.ok(!JSON.stringify(sounds).includes(plugin.pluginId));
  await call('project_manage', { action: 'create', title: 'CLAP check' });
  await call('arrangement_set_structure', { totalBars: 1, initialBpm: 120 });
  const { trackId } = await call('track_configure', {
    action: 'add', name: 'Reference', kind: 'instrument', instrument: { patchId: sounds[0].patchId },
  });
  await call('mixer_set_channel', { trackId, gainDb: 0, pan: 0 });
  await call('master_set_chain', { gainDb: 0 });
  await call('clip_write', { trackId, startBar: 1, endBar: 1,
    notes: [{ tick: 101, duration: 960, pitch: 69, velocity: 127 }] });
  return { call, request, dir, plugin, saveMap, outputPath, trackId };
}

test('MCP stdio exports a real CLAP WAV and retries a failed host in the same session', { timeout: 45000 }, async t => {
  const { call, request, dir, plugin, saveMap, outputPath } = await startReferenceSession(t);
  const args = { outputPath, format };
  const before = await call('project_get_overview', {});
  const analysis = await call('audio_analyze_mix', { includeStems: true });
  assert.deepEqual(analysis.master, (await call('audio_analyze_mix', {})).master);
  assert.equal(analysis.stems[0].integratedLufs, analysis.master.integratedLufs);
  await assert.rejects(call('audio_analyze_mix', { includeMasking: true }), /includeMasking/);
  await assert.rejects(call('audio_export', { ...args, format: 'mp3' }), /wav24_48k/);
  await assert.rejects(call('audio_export', { ...args, format: 'midi', stems: true }), /audio format/);
  const zipPath = join(dir, 'stems.zip');
  const archive = await call('audio_export', { outputPath: zipPath, format, stems: true });
  assert.equal(archive.stems.length, 1);
  const result = await call('audio_export', args);
  assert.deepEqual(result, { ...args, sampleRate: 48000, bytes: 576044 });
  const wav = await readFile(outputPath);
  const entries = readStemArchive(await readFile(zipPath));
  assert.equal(digest(entries.get('1_Reference.wav')), digest(wav));
  assert.equal(wav.readUInt16LE(34), 24);
  const pcm = wav.subarray(44);
  assert.equal(sample(pcm, 2524), 0);
  assert.equal(sample(pcm, 2525), 2097152);
  assert.equal(sample(pcm, 26525), 0);

  // A valid binary with an unknown ID makes the actual host exit with code 1.
  await saveMap({ ...plugin, pluginId: 'org.muse-daw.test.missing' });
  await assert.rejects(call('audio_export', args), /CLAP host failed \(1\)/);
  assert.equal(digest(await readFile(outputPath)), digest(wav));
  assert.deepEqual(await call('project_get_overview', {}), before);
  assert.deepEqual(await request('ping'), {});
  await saveMap(plugin);
  assert.deepEqual(await call('audio_export', args), result);
  assert.equal(digest(await readFile(outputPath)), digest(wav));
  assert.ok(!(await readdir(dir)).some(name => name.endsWith('.tmp')));
});

test('MCP measures CLAP edits, recovers from host failure and restores identical audio', { timeout: 45000 }, async t => {
  const { call, request, dir, plugin, saveMap, outputPath, trackId } = await startReferenceSession(t);
  await call('arrangement_set_structure', { totalBars: 2 });
  await call('clip_write', { trackId, startBar: 2, endBar: 2,
    notes: [{ tick: 3840, duration: 3840, pitch: 72, velocity: 96 }] });
  const exportHash = async () => {
    await call('audio_export', { outputPath, format });
    return digest(await readFile(outputPath));
  };
  const original = await call('audio_analyze_mix', {});
  assert.deepEqual(original.range, { startBar: 1, endBar: 2, sampleRate: 48000, durationSec: 4 });
  assert.ok(Number.isFinite(original.master.shortTermMaxLufs));
  assert.ok(Math.abs(original.master.samplePeakDbfs - 20 * Math.log10(0.25)) < 0.001);
  assert.equal(Object.keys(original.master.bandRmsDbfs).length, 7);
  assert.deepEqual(original.stems, []);
  assert.ok(!Object.hasOwn(original, 'masking'));
  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  const originalHash = await exportHash();
  const files = await readdir(dir);
  assert.ok(!files.some(name => name.startsWith('muse-clap-')));
  await call('master_set_chain', { gainDb: -6 });
  const edited = await call('audio_analyze_mix', {});

  // Fail the native process during comparison, then retry the same snapshot.
  const compare = () => call('audio_ab_compare', { baselineSnapshotId: snapshotId });
  await saveMap({ ...plugin, pluginId: 'org.muse-daw.test.missing' });
  await assert.rejects(compare(), /CLAP host failed \(1\)/);
  assert.deepEqual(await request('ping'), {});
  assert.equal(digest(await readFile(outputPath)), originalHash);
  assert.deepEqual(await readdir(dir), files);
  await saveMap(plugin);
  const { baseline, current, delta } = await compare();
  assert.deepEqual(baseline, original);
  assert.deepEqual(current, edited);
  for (const key of ['integratedLufs', 'rmsDbfs', 'samplePeakDbfs', 'truePeakDbtp']) {
    assert.ok(Math.abs(delta[key] + 6) < 0.05, key + ' delta: ' + delta[key]);
  }
  assert.notEqual(await exportHash(), originalHash);
  await call('project_manage', { action: 'restore', snapshotId });
  assert.deepEqual(await call('audio_analyze_mix', {}), original);
  assert.equal(await exportHash(), originalHash);
  assert.deepEqual(await readdir(dir), files);
});

test('M5D: MCP edits and restores an eight-bar CLAP ensemble with matching stems', { timeout: 90000 }, async t => {
  const { call, dir, outputPath, plugin, saveMap } = await startNativeClient(t);
  await call('project_manage', { action: 'create', title: 'Four voices' });
  await call('arrangement_set_structure', { totalBars: 8, initialBpm: 120 });
  await call('master_set_chain', { gainDb: -6 });
  const parts = [
    ['Bass', 'bass', 0, [36]],
    ['Chords', 'harmony_keys', -0.35, [48, 52, 55]],
    ['Melody', 'lead', 0.25, [72]],
    ['Harmony', 'harmony', 0.55, [64]],
  ];
  const ids = [];
  for (const [name, role, pan, pitches] of parts) {
    const { trackId } = await call('track_configure', {
      action: 'add', name, role, kind: 'instrument', instrument: { patchId: 'basic-sine' },
    });
    ids.push(trackId);
    await call('mixer_set_channel', { trackId, gainDb: -8, pan });
    const notes = [0, 5, 7, 0, 0, 5, 7, 0].flatMap((transpose, bar) =>
      pitches.map(pitch => ({ tick: bar * 3840, pitch: pitch + transpose, duration: 3360, velocity: 100 })));
    await call('clip_write', { trackId, startBar: 1, endBar: 8, notes });
  }
  const analyze = (range = {}) => call('audio_analyze_mix', { ...range, includeStems: true });
  const zipPath = join(dir, 'parts.zip');
  const exportMix = () => call('audio_export', { outputPath, format });
  const exportParts = () => call('audio_export', { outputPath: zipPath, format, stems: true });
  const before = await analyze();
  assert.deepEqual(before.range, { startBar: 1, endBar: 8, sampleRate: 48000, durationSec: 16 });
  assert.deepEqual(before.stems.map(s => s.trackId), ids);
  assert.deepEqual(before.stems.map(s => s.role), parts.map(p => p[1]));
  assert.ok(before.stems.every(s => Number.isFinite(s.integratedLufs)));
  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  assert.equal((await exportMix()).bytes, 4608044);
  const original = digest(await readFile(outputPath));
  await call('mixer_set_channel', { trackId: ids[2], gainDb: -14, pan: -0.25 });
  const edited = await analyze();
  const comparison = await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
  assert.deepEqual(comparison.baseline.master, before.master);
  assert.deepEqual(comparison.current.master, edited.master);
  assert.ok(comparison.delta.rmsDbfs < 0);
  assert.ok(Math.abs(edited.stems[2].integratedLufs - before.stems[2].integratedLufs + 6) < 0.05);
  for (const i of [0, 1, 3]) assert.deepEqual(edited.stems[i], before.stems[i]);

  await call('mixer_set_channel', { trackId: ids[0], solo: true });
  await call('mixer_set_channel', { trackId: ids[3], mute: true });
  const solo = await analyze({ startBar: 3, endBar: 3 });
  assert.deepEqual(solo.stems.map(s => s.trackId), ids.slice(0, 3));
  assert.ok(Math.abs(solo.master.integratedLufs - solo.stems[0].integratedLufs + 6) < 0.05);
  const exported = await exportParts();
  assert.deepEqual(exported.stems.map(s => s.trackId), ids.slice(0, 3));
  const zip = await readFile(zipPath);
  const files = readStemArchive(zip);
  assert.deepEqual([...files.keys()], ['1_Bass.wav', '2_Chords.wav', '3_Melody.wav']);
  for (const wav of files.values()) assert.equal(wav.length, 4608044);
  const melody = files.get('3_Melody.wav');
  assert.ok(melody.readIntLE(44, 3) > melody.readIntLE(47, 3));
  await exportMix();
  assert.notEqual(digest(await readFile(outputPath)), original);
  await call('project_manage', { action: 'restore', snapshotId });
  await exportMix();
  assert.equal(digest(await readFile(outputPath)), original);
  assert.deepEqual(await analyze(), before);

  await saveMap({ ...plugin, pluginId: 'org.muse-daw.test.missing' });
  await assert.rejects(exportParts(), /CLAP host failed/);
  assert.equal(digest(await readFile(zipPath)), digest(zip));
  await saveMap(plugin);
  assert.deepEqual((await exportParts()).stems.map(s => s.trackId), ids);
  assert.equal(readStemArchive(await readFile(zipPath)).size, 4);
  assert.ok(!(await readdir(dir)).some(name => name.startsWith('muse-clap-') || name.endsWith('.tmp')));
});

test('native CLAP renders sample-accurate deterministic 440 Hz stereo PCM', async t => {
  const { render } = await fixture(t);
  const pcm = await render();
  assert.equal(pcm.length, 576000);
  let energy = 0;
  for (let frame = 0; frame < 96000; frame++) {
    const value = sample(pcm, frame);
    assert.equal(value, pcm.readIntLE(frame * 6 + 3, 3));
    if (frame < 2525 || frame >= 26525) {
      assert.equal(value, 0);
    } else {
      const expected = 2097152 * Math.cos(2 * Math.PI * 440 * (frame - 2525) / 48000);
      assert.ok(Math.abs(value - expected) <= 1, 'unexpected sample at ' + frame);
      energy += (value / 8388608) ** 2;
    }
  }
  assert.ok(Math.abs(Math.sqrt(energy / 24000) - 0.25 / Math.SQRT2) < 1e-5);
  assert.equal(digest(await render()), digest(pcm));
});

test('native CLAP retriggers on block boundaries, isolates note IDs and stops at song end', async t => {
  const { clip, request, render } = await fixture(t);
  clip.notes = [
    { tick: 0, duration: 512, pitch: 69, velocity: 127 },
    { tick: 512, duration: 3328, pitch: 69, velocity: 64 },
    { tick: 512, duration: 1, pitch: 69, velocity: 32 },
  ];
  request.project.tracks[0].channel.gainDb = -4;
  request.project.master.gainDb = -6;
  const pcm = await render();
  for (const frame of [12800, 12824, 12825, 95999]) {
    const velocity = frame < 12825 ? 96 : 64;
    const expected = 2097152 * 10 ** -0.5 * velocity / 127 * Math.cos(2 * Math.PI * 440 * (frame - 12800) / 48000);
    assert.ok(Math.abs(sample(pcm, frame) - expected) <= 1, 'unexpected sample at ' + frame);
  }
  request.project.master.gainDb = 12;
  request.project.tracks[0].channel.gainDb = 24;
  const loud = await render();
  assert.equal(sample(loud, 0), 8388607);
  assert.equal(sample(loud, 54), -8388608);
});

test('native CLAP pans independent instances and keeps hard pans exactly silent', async t => {
  const { request, render } = await fixture(t);
  const { tracks } = request.project;
  const [first] = tracks;
  first.channel.pan = -1;
  const second = { ...structuredClone(first), id: 'second' };
  second.channel.pan = 1;
  second.clips[0].notes[0].tick += 960;
  tracks.push(second);
  const pcm = await render();
  const right = (data, frame) => data.readIntLE(6 * frame + 3, 3);
  const peak = Math.round(2097152 * Math.SQRT2);
  assert.equal(sample(pcm, 2525), peak);
  assert.equal(right(pcm, 26525), peak);
  for (let i = 0; i < 96000; i++) {
    if (i < 26525) assert.equal(right(pcm, i), 0);
    else assert.equal(sample(pcm, i), 0);
  }
  first.channel.solo = true;
  first.channel.pan = 0.5;
  const solo = await render();
  assert.equal(right(solo, 26525), 0);
  assert.ok(Math.abs(Math.hypot(sample(solo, 2525), right(solo, 2525)) - peak) <= 1);
  assert.ok(right(solo, 2525) > sample(solo, 2525));
  first.channel.mute = true;
  assert.ok(!(await render()).some(Boolean));
  second.channel.mute = true;
  assert.ok(!(await render()).some(Boolean));
});

test('a silent CLAP mix still validates the plugin ID before replacing an existing WAV', async t => {
  const { request, render, plugin, saveMap } = await fixture(t);
  const original = await render();
  request.project.tracks[0].channel.mute = true;
  await saveMap({ ...plugin, pluginId: 'org.muse-daw.test.missing' });
  await assert.rejects(render(), /host failed/);
  assert.equal(digest((await readFile(request.outputPath)).subarray(44)), digest(original));
  await saveMap(plugin);
  assert.ok(!(await render()).some(Boolean));
});

test('native CLAP sums eight tracks before clipping and rolls back on a late voice failure', async t => {
  const { request, render, dir } = await fixture(t);
  const { tracks, master } = request.project;
  tracks[0].channel.gainDb = 18;
  for (let i = 1; i < 8; ++i) tracks.push({ ...structuredClone(tracks[0]), id: 't' + i });
  master.gainDb = -30;
  const pcm = await render();
  assert.equal(sample(pcm, 2525), Math.round(8 * 2097152 * 10 ** (-12 / 20)));
  const last = tracks[7].clips[0];
  const original = last.notes;
  last.notes = Array(257).fill(original[0]);
  await assert.rejects(render(), /host failed/);
  assert.equal(digest((await readFile(request.outputPath)).subarray(44)), digest(pcm));
  assert.ok(!(await readdir(dir)).some(name => name.endsWith('.tmp')));
  last.notes = original;
  assert.equal(digest(await render()), digest(pcm));
  master.gainDb = 0;
  assert.equal(sample(await render(), 2525), 8388607);
});

test('native host rejects invalid requests and never overwrites an existing output', async t => {
  const { dir, plugin, request } = await fixture(t);
  const plan = prepareClapRender(request);
  const outputPath = request.outputPath;
  await writeFile(outputPath, 'previous');
  for (const [changes, reason] of [
    [{ version: 4 }, /protocol/],
    [{ version: 2, tracks: Array(9).fill({}) }, /tracks/],
    [{ version: 2, tracks: [{ trackGainDb: 0, pan: 2, inMix: true }] }, /range/],
    [{ events: [...plan.events].reverse() }, /note off/],
    [{ events: [{ ...plan.events[0], key: 128 }] }, /integer/],
    [{ plugin: { ...plugin, sha256: '0'.repeat(64) } }, /SHA-256/],
    [{ plugin: { ...plugin, pluginId: 'wrong' } }, /plugin ID/],
    [{}, /create temporary WAV/],
  ]) {
    const result = spawnSync(host, [], {
      input: JSON.stringify({ ...plan, plugin, outputPath, ...changes }),
      windowsHide: true, encoding: 'utf8', timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, reason);
    assert.equal(await readFile(outputPath, 'utf8'), 'previous');
  }
  assert.equal((await readdir(dir)).length, 2);
});

test('v4 renders long reference songs, variable meter ranges and non-block-aligned releases', async t => {
  const { request, dir } = await fixture(t);
  const { project, outputPath } = request;
  Object.assign(project.transport, { totalBars: 10, initialBpm: 140, timeSignatures: [{ bar: 2, numerator: 3, denominator: 4 }] });
  const backend = new ClapBackend({ mapPath: join(dir, 'muse-daw', 'native-patch-map.json') });
  t.after(() => backend.dispose());
  const result = await backend.renderExport(request);
  assert.equal(result.bytes, 44 + 6 * Math.ceil((31 * 60 / 140 + 2.5) * 48000));
  const analysis = await backend.analyzeMix({ project, endBar: 1 });
  assert.equal(analysis.range.durationSec, Math.round(4 * 60 / 140 * 48000) / 48000);
  assert.ok(Number.isFinite(analysis.master.integratedLufs));
});

test('v5 reference renders nine instances and changes the third harmonic during a note', async t => {
  const { request, clip, dir } = await fixture(t);
  const backend = new ClapBackend({ mapPath: join(dir, 'muse-daw', 'native-patch-map.json') });
  t.after(() => backend.dispose());
  clip.notes[0].tick = 0;
  clip.notes[0].duration = 1920;
  const [track] = request.project.tracks;
  track.instrument.params = { macro1: 0, macro2: 0 };
  track.automation = { macro1: { points: [{ tick: 960, value: 1 }] } };
  for (let i = 1; i < 9; i++) request.project.tracks.push({ ...track, id: 't' + i, clips: [] });
  await backend.renderExport(request);
  const pcm = (await readFile(request.outputPath)).subarray(44);
  function harmonic(offset) {
    let sum = 0;
    for (let i = 0; i < 24000; i++) sum += sample(pcm, offset + i) / 8388608 * Math.cos(2 * Math.PI * 1320 * i / 48000);
    return sum / 12000;
  }
  assert.ok(Math.abs(harmonic(0)) < 1e-6);
  assert.ok(Math.abs(harmonic(24000) - 0.125) < 1e-6);
  track.instrument.params.macro8 = 0.5;
  await assert.rejects(backend.renderExport(request), /macro|host/i);
});

test('inspection lists reference-sine and v5 tunes individual notes in cents', async t => {
  const { plugin, clip, request, dir } = await fixture(t);
  const inspect = pluginId => {
    const result = spawnSync(host, ['--inspect-plugin'], { windowsHide: true, encoding: 'utf8',
      input: JSON.stringify({ pluginPath: path, pluginId }) });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(inspect().plugins[0].id, plugin.pluginId);
  const info = inspect(plugin.pluginId);
  assert.ok(info.clapInput && info.stereoOutput);
  assert.equal(info.macros[0].key, 'macro1');
  clip.notes = [100, -50].map((detuneCents, i) =>
    ({ pitch: 69, velocity: 127, tick: i * 1920, duration: 1920, detuneCents }));
  const backend = new ClapBackend({ mapPath: join(dir, 'muse-daw', 'native-patch-map.json') });
  t.after(() => backend.dispose());
  await backend.renderExport(request);
  const pcm = (await readFile(request.outputPath)).subarray(44);
  for (const [i, note] of clip.notes.entries()) {
    const start = i * 48000;
    const crossings = [];
    for (let j = start + 1; j < start + 48000; j++) {
      if (sample(pcm, j - 1) < 0 && sample(pcm, j) >= 0) crossings.push(j);
    }
    const hz = (crossings.length - 1) * 48000 / (crossings.at(-1) - crossings[0]);
    assert.ok(Math.abs(hz - 440 * 2 ** (note.detuneCents / 1200)) < 0.02, String(hz));
  }
});

test('CLAP FX compensates 128-sample PDC and applies Gain via HybridBackend with cache reuse', { timeout: 90000 }, async t => {
  const { plugin, dir } = await fixture(t);
  const mapPath = join(dir, 'muse-daw', 'native-patch-map.json');
  const regSine = spawnSync(process.execPath, ['tools/native/register-clap.mjs', '--plugin', plugin.path,
    '--map', mapPath, '--patch-id', 'basic-sine', '--name', 'Sine', '--category', 'synth'],
  { encoding: 'utf8', windowsHide: true });
  assert.equal(regSine.status, 0, regSine.stderr);
  const regFx = spawnSync(process.execPath, ['tools/native/register-clap.mjs', '--plugin', plugin.path,
    '--kind', 'effect', '--map', mapPath, '--patch-id', 'delay-fx', '--name', 'Delay FX', '--category', 'fx'],
  { encoding: 'utf8', windowsHide: true });
  assert.equal(regFx.status, 0, regFx.stderr);

  const { HybridBackend } = await import('../mcp/backends/hybrid.mjs');
  const { SessionStore } = await import('../mcp/session-store.mjs');
  const { createToolHandler } = await import('../mcp/tools/index.mjs');
  const backend = new HybridBackend({ mapPath });
  t.after(() => backend.dispose());
  const call = createToolHandler(new SessionStore(), backend);

  const { sounds } = await call('catalog_search_sounds', { kind: 'effect' });
  assert.equal(sounds.length, 1);
  assert.equal(sounds[0].patchId, 'delay-fx');
  assert.equal(sounds[0].parameters.Gain.default, 0.5);

  await call('project_manage', { action: 'create', title: 'PDC FX Test' });
  await call('arrangement_set_structure', { totalBars: 1, initialBpm: 120 });
  const { trackId } = await call('track_configure', { action: 'add', name: 'Sine', instrument: { patchId: 'basic-sine' } });
  await call('mixer_set_channel', { trackId, gainDb: 0, pan: 0 });
  await call('master_set_chain', { gainDb: 0 });
  await call('clip_write', { trackId, startBar: 1, endBar: 1,
    notes: [{ tick: 101, duration: 960, pitch: 69, velocity: 127 }] });

  const exportRead = async (name) => {
    const out = join(dir, name);
    await call('audio_export', { outputPath: out, format: 'wav24_48k' });
    return (await readFile(out)).subarray(44);
  };
  let dryPcm;
  try {
    dryPcm = await exportRead('dry.wav');
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    return t.skip(error.message);
  }
  await call('mixer_set_channel', { trackId, inserts: [
    { id: 'fx', type: 'clap-fx', preset: 'delay-fx', enabled: true, params: { Gain: 0.5 } },
  ] });
  const unityPcm = await exportRead('unity.wav');
  const firstOnset = pcm => {
    for (let f = 0; f < pcm.length / 6; f++) if (Math.abs(sample(pcm, f)) > 1000) return f;
    return -1;
  };
  assert.equal(firstOnset(unityPcm), firstOnset(dryPcm), '128-sample latency must be sample-accurately compensated');
  assert.ok(Math.abs(sample(unityPcm, firstOnset(dryPcm)) - sample(dryPcm, firstOnset(dryPcm))) <= 2);

  await call('mixer_set_channel', { trackId, inserts: [
    { id: 'fx', type: 'clap-fx', preset: 'delay-fx', enabled: true, params: { Gain: 0.25 } },
  ] });
  const halfPcm = await exportRead('half.wav');
  assert.ok(Math.abs(sample(halfPcm, firstOnset(dryPcm)) * 2 - sample(dryPcm, firstOnset(dryPcm))) <= 4);

  const runsBefore = backend.cacheStats().hostRuns;
  await exportRead('half-cached.wav');
  assert.equal(backend.cacheStats().hostRuns, runsBefore);

  const { busId } = await call('bus_configure', { kind: 'aux', name: 'Aux' });
  await assert.rejects(call('bus_configure', { busId, inserts: [
    { id: 'fx', type: 'clap-fx', preset: 'delay-fx', enabled: true, sidechainSourceId: busId },
  ] }), /sidechain source/);

  await t.test('bus ZIP captures group CLAP gain and pan before the master fader', async () => {
    await call('bus_configure', { busId: 'group', kind: 'group', name: 'Keys', pan: -1,
      inserts: [{ id: 'trim', type: 'clap-fx', preset: 'delay-fx', enabled: true, params: { Gain: 0.25 } }] });
    await call('track_configure', { action: 'update', trackId, outputBusId: 'group' });
    await call('master_set_chain', { gainDb: -60 });
    const outputPath = join(dir, 'buses.zip');
    // Master processing must remain isolated from the archive.
    await call('audio_export', { outputPath, format, stems: true, stemMode: 'buses' });
    const archive = readStemArchive(await readFile(outputPath));
    assert.equal(archive.size, 1);
    const pcm = archive.get('1_Keys.wav').subarray(44);
    const frame = firstOnset(halfPcm);
    // Hard-left stereo panning sums both channels after the half-gain insert.
    const expected = (sample(halfPcm, frame) + halfPcm.readIntLE(6 * frame + 3, 3)) / 2;
    assert.ok(Math.abs(sample(pcm, frame) - expected) < 6, [sample(pcm, frame), expected].join(' vs '));
    assert.equal(pcm.readIntLE(6 * frame + 3, 3), 0);
    const native = { id: 'unity', type: 'clap-fx', preset: 'delay-fx', enabled: true };
    const web = { type: 'vca-compressor', enabled: true, params: { thresholdDb: -40, ratio: 10 } };
    await call('master_set_chain', { gainDb: 0, inserts: [native] });
    const dry = await exportRead('dry-master.wav');
    await call('master_set_chain', { inserts: [{ ...web, id: 'pre' }, native, { ...web, id: 'post' }] });
    assert.ok(!dry.equals(await exportRead('hybrid-master.wav')));
  });
  await t.test('reference FX receives a shared stereo aux with a second input', async () => {
    const { trackId: key } = await call('track_configure', { action: 'add', name: 'Key', instrument: { patchId: 'basic-sine' } });
    await call('clip_write', { trackId: key, startBar: 1, endBar: 1, notes: [{ tick: 0, duration: 960, pitch: 50, velocity: 96 }] });
    await call('bus_configure', { busId: 'hall', name: 'Room', kind: 'aux', pan: -1, inserts: [
      { id: 'shared', type: 'clap-fx', preset: 'delay-fx', enabled: true, sidechainSourceId: key,
        params: { SidechainDuck: 0.5 } }] });
    for (const id of [key, trackId]) await call('mixer_set_channel', { trackId: id, sends: [{ busId: 'hall', gainDb: -8 }] });
    const outputPath = join(dir, 'shared.zip');
    const write = () => call('audio_export', { outputPath, format: 'wav24_48k', stems: true, stemMode: 'buses', includeReturns: true });
    await write();
    const runs = backend.cacheStats().hostRuns;
    await write();
    assert.equal(backend.cacheStats().hostRuns, runs);
    const { readStemArchive } = await import('./stem-archive.mjs');
    const [, room] = [...readStemArchive(await readFile(outputPath))].find(([name]) => name.includes('Room'));
    assert.ok(room.subarray(44).some(v => v));
    for (let offset = 47; offset < room.length; offset += 6) assert.equal(room.readIntLE(offset, 3), 0);
  });
});

test('v7 TempoEcho tracks BPM and Gain changes at the compensated sample', async t => {
  const { plugin, request, dir, render } = await fixture(t);
  await render();
  const wav = await readFile(request.outputPath);
  wav.fill(0, 44);
  for (const f of [100, 10000, 20000, 20001]) wav.writeIntLE(2000000, 44 + 6 * f, 3);
  await writeFile(request.outputPath, wav);
  const backend = new ClapBackend();
  t.after(() => backend.dispose());
  const outputPath = join(dir, 'echo.wav');
  await backend.renderAudioFx({ inputPath: request.outputPath, outputPath, frames: 96000,
    plugin: { ...plugin, pluginId: 'org.muse-daw.reference-delay-fx' },
    params: { TempoEcho: 1 },
    tempoSegments: [120, 150].map((bpm, i) => ({ bpm, frame: i * 8000, beatPos: i / 3,
      slope: 0, numerator: 4, denominator: 4, barStartBeat: 0, barNumber: 0 })),
    paramEvents: [{ name: 'Gain', value: 0, frame: 20001 }],
  });
  const pcm = (await readFile(outputPath)).subarray(44);
  for (const f of [1600, 11200]) assert.ok(Math.abs(sample(pcm, f) - 1000000) < 3);
  assert.equal(sample(pcm, 11500), 0);
  assert.ok(sample(pcm, 20000) > 1900000);
  assert.equal(sample(pcm, 20001), 0);
});

test('v8 SidechainDuck follows port 1 exactly across block boundaries', async t => {
  const { plugin, request, dir, render } = await fixture(t);
  await render();
  const wav = await readFile(request.outputPath);
  wav.fill(0, 44);
  const sidechainPath = join(dir, 'key.wav'), outputPath = join(dir, 'duck.wav');
  const key = Buffer.from(wav);
  for (let f = 400; f < 1300; f++) {
    wav.writeIntLE(2000000, 44 + 6 * f, 3);
    if (f >= 511 && f < 1025) key.writeIntLE(2097152, 47 + 6 * f, 3);
  }
  await writeFile(request.outputPath, wav);
  await writeFile(sidechainPath, key);
  const backend = new ClapBackend();
  t.after(() => backend.dispose());
  await backend.renderAudioFx({ inputPath: request.outputPath, sidechainPath, outputPath, frames: 96000,
    plugin: { ...plugin, pluginId: 'org.muse-daw.reference-delay-fx' }, params: { SidechainDuck: 1 } });
  const pcm = (await readFile(outputPath)).subarray(44);
  for (let f = 400; f < 1300; f++) assert.ok(Math.abs(sample(pcm, f) - (f >= 511 && f < 1025 ? 1000000 : 2000000)) < 3);
});

test('v9 separates a gliding fifth and automates Tone/HarmonicTilt', async t => {
  const { clip, request, dir } = await fixture(t);
  const backend = new ClapBackend({ mapPath: join(dir, 'muse-daw', 'native-patch-map.json') });
  t.after(() => backend.dispose());
  const track = request.project.tracks[0];
  clip.notes = [{ pitch: 60, velocity: 100, tick: 0, duration: 1920, pan: -1 },
    { pitch: 67, velocity: 100, tick: 0, duration: 1920, pan: 1, glideCents: 1200, brightness: 0.1, pressure: 0.2 }];
  track.instrument.params = { 'synth:HarmonicTilt': 0 };
  track.automation = { 'synth:Tone/HarmonicTilt': { points: [{ tick: 960, value: 1 }] } };
  await backend.renderExport(request);
  const pcm = (await readFile(request.outputPath)).subarray(44);
  function hz(start, channel){
    const crossings = [];
    const read = i => pcm.readIntLE(i * 6 + channel * 3, 3);
    for (let i = start; i < start + 4799; i++) if (read(i) < 0 && read(i + 1) >= 0) crossings.push(i);
    return 48000 * (crossings.length - 1) / (crossings.at(-1) - crossings[0]);
  }
  for (const start of [0, 43200]) assert.ok(Math.abs(hz(start, 0) - 261.63) < 0.2, String(hz(start, 0)));
  assert.ok(hz(0, 1) < 420 && hz(43200, 1) > 740);
  function tilt(start){
    let sum = 0;
    for (let i = start; i < start + 20000; i++) sum += sample(pcm, i) / 8388608 * Math.cos(4 * Math.PI * 261.625565 * i / 48000);
    return sum / 10000;
  }
  assert.ok(Math.abs(tilt(0)) < 0.005 && tilt(24000) > 0.1);
});
