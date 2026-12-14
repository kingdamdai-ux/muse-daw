import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerSurge } from '../tools/native/register-surge.mjs';
import { createMidnightCircuit } from '../tools/native/midnight-circuit.mjs';
import { validateProjectV2 } from '../src/core/schema-v2.js';
import { measureObjectiveAudioMetrics } from '../src/audio/analysis/diagnostics.js';
import { startClient } from './mcp-client.mjs';
import { readStemArchive } from './stem-archive.mjs';

const rate = 48000;
function measure(wav, frames, report) {
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), rate);
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.length, 44 + 6 * frames);
  const channels = [0, 1].map(c => Float32Array.from({ length: frames }, (_, i) =>
    wav.readIntLE(44 + 6 * i + c * 3, 3) / 8388608));
  const metrics = measureObjectiveAudioMetrics(channels, rate);
  const { integratedLufs, truePeakDbtp, samplePeakDbfs } = metrics;
  assert.ok([integratedLufs, truePeakDbtp, samplePeakDbfs, report.integratedLufs, report.truePeakDbtp].every(Number.isFinite));
  assert.ok(samplePeakDbfs < -0.001 && integratedLufs > -60, report.name);
  assert.ok(Math.abs(integratedLufs - report.integratedLufs) < 0.5, report.name + ' LUFS mismatch');
  return metrics;
}

test('Midnight Circuit via MCP stdio: six portable tracks, metered mix, FLAC and stems', { timeout: 600000 }, async t => {
  const local = await mkdtemp(join(tmpdir(), 'Muse M6 '));
  t.after(() => rm(local, { recursive: true, force: true }));
  await registerSurge(local);
  const { call } = startClient(t, { LOCALAPPDATA: local, MUSE_AUDIO_BACKEND: 'hybrid' });
  const dir = join(local, 'take');
  await createMidnightCircuit(call, dir);
  await assert.rejects(createMidnightCircuit(call, dir), { code: 'EEXIST' });
  const read = suffix => readFile(join(dir, 'Midnight-Circuit' + suffix));
  const project = validateProjectV2(JSON.parse(await read('.muse.json')));
  assert.doesNotMatch(JSON.stringify(project), /bindings|sha256|[a-f0-9]{64}|\.fxp|\.clap|[a-z]:[\\/]|__muse_/i);
  assert.equal(project.transport.initialBpm, 126);
  assert.equal(project.transport.totalBars, 16);
  assert.equal(project.harmony.chords.length, 16);
  assert.deepEqual(project.sections.map(s => s.startBar), [1, 5, 9]);
  assert.deepEqual(project.tracks.map(t => t.instrument), ['sfz-acoustic-kit', 'synth-bass', 'sfz-grand-piano',
    'sfz-strings-ensemble', 'synth-pluck', 'synth-lead'].map(patchId => ({ patchId })));
  assert.equal(project.tracks[1].channel.sidechain.sourceTrackId, project.tracks[0].id);
  assert.equal(project.master.maximizer.ceilingDbtp, -1);

  const analysis = JSON.parse(await read('-analysis.json'));
  const comparison = JSON.parse(await read('-comparison.json'));
  assert.ok(comparison.delta.integratedLufs > 0);
  assert.equal(Object.keys(analysis.master.bandRmsDbfs).length, 7);
  assert.ok(analysis.masking.findings.every(f => f.tracks.length === 2 && Number.isFinite(f.score)));
  assert.deepEqual(analysis.stems.map(s => s.trackId), project.tracks.map(t => t.id));
  const frames = Math.round(analysis.range.durationSec * rate);
  assert.ok(frames > (16 * 4 * 60 / 126 + 2.5) * rate);
  const master = measure(await read('.wav'), frames, analysis.master);
  t.diagnostic(JSON.stringify(master));
  assert.ok(Math.abs(master.integratedLufs + 13) <= 1);
  assert.ok(master.truePeakDbtp <= -1);
  assert.ok(master.phaseCorrelation > 0.3);
  const flac = await read('.flac');
  assert.equal(flac.toString('ascii', 0, 4), 'fLaC');
  const info = flac.readBigUInt64BE(18);
  assert.equal(Number(info >> 44n), rate);
  assert.equal(Number(info >> 36n & 31n) + 1, 24);
  assert.equal(Number(info & 0xfffffffffn), frames);
  const stems = readStemArchive(await read('-stems.zip'));
  assert.equal(stems.size, 6);
  for (const [i, stem] of analysis.stems.entries()) {
    const actual = measure(stems.get((i + 1) + '_' + stem.name + '.wav'), frames, stem);
    t.diagnostic(stem.name + ' ' + actual.integratedLufs.toFixed(2) + ' LUFS');
  }
});
