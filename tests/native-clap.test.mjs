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

test('MCP stdio exports a real CLAP WAV and retries a failed host in the same session', { timeout: 45000 }, async t => {
  const { dir, plugin, request: { outputPath }, saveMap } = await fixture(t);
  const { call, request, send } = startClient(t, { MUSE_AUDIO_BACKEND: 'clap', LOCALAPPDATA: dir });
  await request('initialize', {
    protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'native-test', version: '1' },
  });
  send({ method: 'notifications/initialized' });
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
  const args = { outputPath, format };
  const before = await call('project_get_overview', {});
  await assert.rejects(call('audio_analyze_mix', { includeStems: true }), /includeStems/);
  await assert.rejects(call('audio_analyze_mix', { includeMasking: true }), /includeMasking/);
  await assert.rejects(call('audio_export', { ...args, format: 'mp3' }), /wav24_48k/);
  await assert.rejects(call('audio_export', { ...args, stems: true }), /stems/);
  const result = await call('audio_export', args);
  assert.deepEqual(result, { ...args, sampleRate: 48000, bytes: 576044 });
  const wav = await readFile(outputPath);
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

test('native host rejects invalid requests and never overwrites an existing output', async t => {
  const { dir, plugin, request } = await fixture(t);
  const plan = prepareClapRender(request);
  const outputPath = request.outputPath;
  await writeFile(outputPath, 'previous');
  for (const [changes, reason] of [
    [{ version: 2 }, /protocol/],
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
