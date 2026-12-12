import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { surgePatches } from '../tools/native/surge.mjs';
import { registerSurge, checkCatalog } from '../tools/native/register-surge.mjs';
import { startClient } from './mcp-client.mjs';
import { measureObjectiveAudioMetrics } from '../src/audio/analysis/diagnostics.js';
import { measure7BandRmsDbfs } from '../src/audio/analysis/spectrum.js';

const host = fileURLToPath(new URL('../tools/native/build/Release/muse-clap-host.exe', import.meta.url));
const rate = 48000;

test('MCP searches four registered patches and round-trips only portable IDs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'Muse catalog '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const map = await registerSurge(dir);
  await assert.rejects(registerSurge(dir), { code: 'EEXIST' });
  const patches = await checkCatalog(map);
  const { call } = startClient(t, { LOCALAPPDATA: dir, MUSE_AUDIO_BACKEND: 'clap' });
  const { sounds } = await call('catalog_search_sounds', {});
  assert.deepEqual(sounds, patches);
  assert.equal(sounds.length, 4);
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

test('Surge XT loads four distinct factory presets with stable loudness', async t => {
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
      assert.equal(wav.length, 44 + 6 * request.frames);
      const channels = [0, 1].map(c => Float32Array.from({ length: request.frames }, (_, i) =>
        wav.readIntLE(44 + i * 6 + 3 * c, 3) / 8388608));
      const { integratedLufs } = measureObjectiveAudioMetrics(channels, rate);
      assert.ok(Number.isFinite(integratedLufs) && integratedLufs > -60, id);
      levels.push(integratedLufs);
      if (!take) signatures.push(Object.values(measure7BandRmsDbfs(channels, rate)));
    }
    t.diagnostic(id + ' LUFS ' + levels.map(v => v.toFixed(3)).join(', '));
    assert.ok(Math.max(...levels) - Math.min(...levels) <= 0.5, id);
  }
  assert.equal(signatures.length, 4);
  for (const [i, bands] of signatures.entries()) {
    for (const other of signatures.slice(0, i)) {
      assert.ok(bands.some((value, j) => Math.abs(value - other[j]) > 3), 'indistinguishable patches');
    }
  }
});
