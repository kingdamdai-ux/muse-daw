import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClapBackend } from '../mcp/backends/clap.mjs';
import { prepareClapRender } from '../mcp/backends/clap-render.mjs';
import { createEmptyProjectV2 } from '../src/core/schema-v2.js';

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
  const mapPath = join(dir, 'map.json');
  await writeFile(mapPath, JSON.stringify({ 'basic-sine': plugin }));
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
  return { dir, plugin, request, clip, render };
}

const sample = (pcm, frame) => pcm.readIntLE(frame * 6, 3);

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
