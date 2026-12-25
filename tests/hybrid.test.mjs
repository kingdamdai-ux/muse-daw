import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerSurge } from '../tools/native/register-surge.mjs';
import { HybridBackend } from '../mcp/backends/hybrid.mjs';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { createChronoHorizon } from '../tools/native/chrono-horizon.mjs';
import { createVelvetMeridian } from '../tools/native/velvet-meridian.mjs';
import { createGlassSkyline } from '../tools/native/glass-skyline.mjs';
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

test('Glass Skyline: ten portable parts, section lift and one native batch through export',
  { timeout: 1200000 }, async t => {
    const local = await mkdtemp(join(tmpdir(), 'Muse M7 '));
    const backend = new HybridBackend({ mapPath: await registerSurge(local) });
    t.after(async () => {
      await backend.dispose();
      await rm(local, { recursive: true, force: true });
    });
    const dir = process.env.MUSE_SKYLINE_TEST_OUTPUT || join(local, 'mix');
    const call = createToolHandler(new SessionStore(), backend);
    let renders = 0;
    await createGlassSkyline(async (name, args) => {
      const result = await call(name, args);
      if (['audio_analyze_mix', 'audio_ab_compare', 'audio_export'].includes(name)) {
        renders += name === 'audio_ab_compare' ? 2 : 1;
        const stats = backend.cacheStats();
        assert.equal(stats.hostRuns, 1, name);
        assert.equal(stats.misses, 5);
        assert.equal(stats.hits, 5 * (renders - 1));
      }
      return result;
    }, dir);
    const read = suffix => readFile(join(dir, 'Glass-Skyline' + suffix));
    const project = validateProjectV2(JSON.parse(await read('.muse.json')));
    assert.doesNotMatch(JSON.stringify(project), /bindings|param_id|pluginId|sha256|[a-f0-9]{64}|\.fxp|\.clap|[a-z]:[\\/]|__muse_|file:\/\//i);
    assert.equal(project.transport.initialBpm, 124);
    assert.equal(project.transport.totalBars, 32);
    assert.equal(project.tracks.length, 10);
    assert.equal(project.tracks.filter(p => p.instrument.patchId.startsWith('synth-')).length, 5);
    assert.deepEqual(project.sections.map(s => [s.name, s.startBar, s.endBar]), [
      ['Intro', 1, 4], ['Verse', 5, 12], ['Build', 13, 16], ['Chorus', 17, 28], ['Outro', 29, 32],
    ]);
    const groups = project.buses.filter(b => b.kind === 'group');
    assert.deepEqual(groups.map(b => b.inserts.map(e => e.type)), [
      ['transient-shaper', 'vca-compressor'], ['vca-compressor'], ['dynamic-eq'],
    ]);
    assert.equal(project.buses.filter(b => b.kind === 'aux').length, 2);
    for (const track of project.tracks) assert.ok(groups.some(b => b.id === track.outputBusId));
    const pad = project.tracks.find(p => p.instrument.patchId === 'synth-pad');
    for (const key of ['macro1', 'macro2']) {
      assert.ok(Number.isFinite(pad.instrument.params[key]));
      assert.deepEqual(pad.automation[key].points.slice(0, 2).map(p => p.tick), [12 * 3840, 16 * 3840]);
    }
    const report = JSON.parse(await read('-analysis.json'));
    const ab = JSON.parse(await read('-comparison.json'));
    assert.ok(Number.isFinite(ab.delta.integratedLufs) && Array.isArray(ab.roughMasking.findings));
    assert.equal(report.sections.length, 5);
    assert.ok(report.sections.every(s => Number.isFinite(s.integratedLufs) && Object.keys(s.bandRmsDbfs).length === 7));
    const lift = report.sections[3].integratedLufs - report.sections[1].integratedLufs;
    assert.ok(lift >= 2, 'Chorus lift ' + lift);
    assert.ok(Number.isFinite(report.master.lraLu) && report.master.lraLu > 0);
    assert.ok(Math.abs(report.master.integratedLufs + 13) <= 1 && report.master.truePeakDbtp <= -0.95);
    assert.ok(report.master.stereo.phaseCorrelation > 0.3);
    const frames = Math.round(report.range.durationSec * rate);
    const master = measure(await read('.wav'), frames, report.master);
    assert.ok(Math.abs(master.integratedLufs + 13) <= 1 && master.truePeakDbtp <= -0.95 && master.phaseCorrelation > 0.3);
    t.diagnostic(JSON.stringify({ lift, master, cache: backend.cacheStats() }));
    const flac = await read('.flac');
    assert.equal(flac.toString('ascii', 0, 4), 'fLaC');
    const info = flac.readBigUInt64BE(18);
    assert.equal(Number(info >> 44n), rate);
    assert.equal(Number(info >> 36n & 31n) + 1, 24);
    assert.equal(Number(info & 0xfffffffffn), frames);
    const stems = readStemArchive(await read('-stems.zip'));
    assert.equal(stems.size, 10);
    assert.deepEqual(report.stems.map(s => s.trackId), project.tracks.map(t => t.id));
    for (const [i, stem] of report.stems.entries()) {
      measure(stems.get((i + 1) + '_' + stem.name + '.wav'), frames, stem);
    }
  });

test('Velvet Meridian: 24 bars of acoustic, CLAP and recorded audio through one hybrid session',
  { timeout: 1200000 }, async t => {
    const local = await mkdtemp(join(tmpdir(), 'Muse M8 '));
    const backend = new HybridBackend({ mapPath: await registerSurge(local) });
    t.after(async () => {
      await backend.dispose();
      await rm(local, { recursive: true, force: true });
    });
    const dir = process.env.MUSE_MERIDIAN_TEST_OUTPUT || join(local, 'mix');
    const call = createToolHandler(new SessionStore(), backend);
    const report = await createVelvetMeridian(call, dir);
    const read = suffix => readFile(join(dir, 'Velvet-Meridian' + suffix));
    const doc = validateProjectV2(JSON.parse(await read('.muse.json')));
    const { master, sections, stems } = report;
    const lift = sections.find(s => s.id === 'chorus').integratedLufs - sections.find(s => s.id === 'verse').integratedLufs;
    const stats = backend.cacheStats();
    t.diagnostic(JSON.stringify({ lift, lufs: master.integratedLufs, peak: master.truePeakDbtp, stats }));
    assert.equal(doc.transport.initialBpm, 118);
    assert.equal(doc.transport.totalBars, 24);
    assert.deepEqual(sections.map(s => s.startBar), [1, 5, 13, 17]);
    assert.ok(doc.master.eq.enabled && doc.master.maximizer.enabled);
    assert.equal(doc.tracks.filter(t => t.instrument.patchId.startsWith('sfz-')).length, 6);
    assert.ok(doc.tracks.some(t => t.automation?.macro1));
    assert.ok(doc.tracks.some(t => t.clips.some(c => c.notes?.some(n => n.detuneCents))));
    const [fx] = doc.tracks.find(t => t.kind === 'audio').clips;
    assert.equal(fx.startTick, 14 * 3840);
    assert.match(doc.assets[fx.audioAssetId].uri, /^muse-asset:\/\/[a-f0-9]{64}\.wav$/);
    assert.doesNotMatch(JSON.stringify(doc), /bindings|sha256|pluginId|__muse_|file:|[a-z]:[\\\/](?!\/)|\/tmp\/|base64/i);
    assert.ok(lift > 2 && Math.abs(master.integratedLufs + 13) <= 1 && master.truePeakDbtp <= -0.95);
    assert.equal(stems.length, doc.tracks.length);
    assert.ok(stems.every(s => Number.isFinite(s.integratedLufs)));
    assert.equal(stats.hostRuns, 1);
    assert.equal(stats.misses, 2);
    assert.ok(stats.hits >= 12);
    assert.ok(backend.masterReuseCount >= 2);
    assert.equal((await read('.flac')).toString('ascii', 0, 4), 'fLaC');
    const wav = await read('.wav');
    assert.equal(wav.readUInt16LE(34), 24);
    const archive = readStemArchive(await read('-stems.zip'));
    assert.equal(archive.size, stems.length);
    for (const stem of archive.values()) {
      assert.equal(stem.length, wav.length);
      assert.ok(stem.subarray(44).some(v => v));
    }
    assert.ok(Number.isFinite(JSON.parse(await read('-comparison.json')).delta.integratedLufs));
  });

test('Chrono Horizon: 24 bars at 124 BPM with M/S EQ, Surge XT Effects CLAP FX, kit mix, reference compare and dithered export',
  { timeout: 1200000 }, async t => {
    const local = await mkdtemp(join(tmpdir(), 'Muse M9 '));
    const backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
    t.after(async () => {
      await backend.dispose();
      await rm(local, { recursive: true, force: true });
    });
    const dir = process.env.MUSE_CHRONO_TEST_OUTPUT || join(local, 'mix');
    const call = createToolHandler(new SessionStore(), backend);
    const report = await createChronoHorizon(call, dir);
    const read = suffix => readFile(join(dir, 'Chrono-Horizon' + suffix));
    const doc = validateProjectV2(JSON.parse(await read('.muse.json')));
    const { master, sections, stems } = report;
    const lift = sections.find(s => s.id === 'chorus').integratedLufs - sections.find(s => s.id === 'verse').integratedLufs;
    const stats = backend.cacheStats();
    t.diagnostic(JSON.stringify({ lift, lufs: master.integratedLufs, peak: master.truePeakDbtp, stats }));

    assert.equal(doc.transport.initialBpm, 124);
    assert.equal(doc.transport.totalBars, 24);
    assert.deepEqual(sections.map(s => s.startBar), [1, 5, 13, 17, 23]);
    assert.ok(doc.master.eq.enabled && doc.master.eq.bands.some(b => b.channel === 'side'));
    assert.ok(doc.master.multiband.enabled && doc.master.maximizer.enabled && doc.master.automation?.vol);
    const drumBus = doc.buses.find(b => b.id === 'drum');
    assert.equal(drumBus.inserts.find(i => i.type === 'vca-compressor').params.mixPct, 45);
    assert.ok(doc.buses.find(b => b.id === 'synth').automation?.vol);
    assert.ok(doc.buses.find(b => b.id === 'room').automation?.vol);
    const kitTrack = doc.tracks.find(tr => tr.instrument.patchId === 'sfz-acoustic-kit');
    assert.equal(Object.keys(kitTrack.instrument.params.kit).length, 8);
    const leadTrack = doc.tracks.find(tr => tr.name === 'Chrono Lead');
    assert.equal(leadTrack.channel.inserts[0].type, 'clap-fx');
    assert.equal(leadTrack.channel.inserts[0].preset, 'surge-xt-fx');
    assert.doesNotMatch(JSON.stringify(doc), /bindings|sha256|pluginId|__muse_|file:|[a-z]:[\\\/](?!\/)|\/tmp\/|base64/i);

    assert.ok(lift > 2 && Math.abs(master.integratedLufs + 13) <= 1 && master.truePeakDbtp <= -0.95);
    assert.equal(stems.length, doc.tracks.length);
    assert.ok(stems.every(s => Number.isFinite(s.integratedLufs)));
    // 1 dry batch for Surge instruments + 1 CLAP FX run for Surge XT Effects, then 100% cache reuse.
    assert.equal(stats.hostRuns, 2);
    assert.equal(stats.misses, 3);
    assert.ok(stats.hits >= 15);

    const wav24 = await read('.wav');
    assert.equal(wav24.readUInt16LE(34), 24);
    const wav16 = await read('-16bit-dithered.wav');
    assert.equal(wav16.readUInt16LE(34), 16);
    assert.equal((await read('.flac')).toString('ascii', 0, 4), 'fLaC');
    const archive = readStemArchive(await read('-stems.zip'));
    assert.equal(archive.size, stems.length);
    const refReport = JSON.parse(await read('-reference.json'));
    assert.ok(Number.isFinite(refReport.delta.integratedLufs));
    assert.equal(Object.keys(refReport.delta.normalizedBandDeltaDb).length, 7);
  });

test('Solaris Eclipse: automated mastering and 28-bar group and direct stems', { timeout: 1200000 }, async t => {
  const { createSolarisEclipse } = await import('../tools/native/solaris-eclipse.mjs');
  const local = await mkdtemp(join(tmpdir(), 'Muse M10 '));
  const backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
  t.after(async () => {
    await backend.dispose();
    await rm(local, { recursive: true, force: true });
  });
  const dir = process.env.MUSE_SOLARIS_TEST_OUTPUT || join(local, 'mix');
  const call = createToolHandler(new SessionStore(), backend);
  const { master, sections, stems } = await createSolarisEclipse(call, dir);
  const read = suffix => readFile(join(dir, 'Solaris-Eclipse' + suffix));
  const doc = validateProjectV2(JSON.parse(await read('.muse.json')));
  assert.doesNotMatch(JSON.stringify(doc), /bindings|sha256|pluginId|__muse_|file:|[a-z]:[\\/](?!\/)|\/tmp\/|base64/i);
  assert.equal(doc.transport.initialBpm, 126);
  assert.equal(doc.transport.totalBars, 28);
  assert.equal(doc.tracks.length, 10);
  assert.ok(doc.tracks.some(t => t.automation?.['fx:solar:Output Mix']));
  assert.ok(doc.tracks.some(t => t.clips.some(c => c.reverse && c.pitchCents)));
  assert.ok(doc.tracks.some(t => t.channel.sidechain?.maxFreqHz === 150));
  assert.equal(doc.master.eq.bands.length, 5);
  assert.deepEqual(sections.map(s => s.startBar), [1, 5, 13, 17, 25]);
  const lift = sections[3].integratedLufs - sections[1].integratedLufs;
  const stats = backend.cacheStats();
  t.diagnostic(JSON.stringify({ lift, lufs: master.integratedLufs, peak: master.truePeakDbtp, stats }));
  assert.ok(lift > 2 && Math.abs(master.integratedLufs + 13) <= 0.3 && master.truePeakDbtp <= -0.95);
  assert.equal(stats.hostRuns, 2);
  assert.ok(stats.hits >= 15);
  assert.ok(stems.every(s => Number.isFinite(s.integratedLufs)));
  const wav = await read('.wav');
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal((await read('-16bit-dithered.wav')).readUInt16LE(34), 16);
  assert.equal((await read('.flac')).toString('ascii', 0, 4), 'fLaC');
  for (const [suffix, count] of [['-stems.zip', 10], ['-bus-stems.zip', 4]]) {
    const archive = readStemArchive(await read(suffix));
    assert.equal(archive.size, count);
    for (const stem of archive.values()) {
      assert.equal(stem.length, wav.length);
      assert.ok(stem.subarray(44).some(v => v));
    }
  }
});

test('Luminous Cathedral: portable 36-bar hybrid production and fresh session playback', { timeout: 1800000 }, async t => {
  const { createLuminousCathedral } = await import('../tools/native/luminous-cathedral.mjs');
  const { unpackZipBytes } = await import('../src/core/zip.js');
  const local = await mkdtemp(join(tmpdir(), 'Muse M12 '));
  const backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
  const store = new SessionStore(), fresh = new SessionStore();
  t.after(async () => {
    await backend.dispose();
    await store.dispose();
    await fresh.dispose();
    await rm(local, { recursive: true, force: true });
  });
  const dir = process.env.MUSE_CATHEDRAL_TEST_OUTPUT || join(local, 'mix');
  const { master, sections, stems, harmony } = await createLuminousCathedral(createToolHandler(store, backend), dir);
  const file = suffix => join(dir, 'Luminous-Cathedral' + suffix);
  const read = suffix => readFile(file(suffix));
  const doc = validateProjectV2(JSON.parse(await read('.muse.json')));
  const pack = await unpackZipBytes(await read('.musepack.zip'));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(pack.get('project.muse.json'))), doc);
  assert.doesNotMatch(JSON.stringify(doc), /bindings|pluginId|__muse_|file:|[a-z]:[\\/](?!\/)|\/tmp\/|base64|\.clap\b/i);
  assert.equal(doc.transport.initialBpm, 124);
  assert.equal(doc.transport.totalBars, 36);
  assert.equal(doc.tracks.length, 12);
  assert.equal(stems.length, 12);
  assert.equal(doc.harmony.initialKey.scale, 'dorian');
  assert.equal(doc.harmony.modulations[0].bar, 17);
  assert.ok(doc.tracks.some(t => t.clips.some(c => c.warp && c.reverse && c.fadeInSec === 0.2)));
  assert.ok(doc.buses.some(b => b.kind === 'aux' && b.inserts?.some(f => f.type === 'clap-fx' && f.sidechainSourceId)));
  assert.deepEqual(harmony.findings.filter(f => f.kind === 'avoid_b9'), []);
  assert.deepEqual(sections.map(s => s.startBar), [1, 5, 13, 17, 25, 29]);
  const lift = Math.max(sections[3].integratedLufs, sections[5].integratedLufs) - sections[0].integratedLufs;
  t.diagnostic(JSON.stringify({ lift, lufs: master.integratedLufs, peak: master.truePeakDbtp }));
  assert.ok(lift > 2.5 && Math.abs(master.integratedLufs + 13) <= 0.4 && master.truePeakDbtp <= -0.95);
  assert.deepEqual(master.findings.filter(f => f.kind === 'peak' && f.value >= 1), []);
  const wav = await read('.wav');
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal((await read('-16bit-dithered.wav')).readUInt16LE(34), 16);
  assert.equal((await read('.flac')).toString('ascii', 0, 4), 'fLaC');
  assert.equal((await read('.mid')).readUInt16BE(12), 960);
  for (const [suffix, count] of [['-stems.zip', 12], ['-bus-stems.zip', 5]]) {
    const archive = readStemArchive(await read(suffix));
    assert.equal(archive.size, count);
    for (const stem of archive.values()) assert.equal(stem.length, wav.length);
  }
  const call = createToolHandler(fresh, backend);
  await call('project_manage', { action: 'load', path: file('.musepack.zip') });
  const replay = await call('audio_analyze_mix', { startBar: 1, endBar: 36, includeStems: false });
  const delta = Math.abs(replay.master.integratedLufs - master.integratedLufs);
  t.diagnostic('Musepack LU delta ' + delta);
  assert.ok(delta < 0.05);
});

test('Aetherial Pulse: 32 bars through auto mix, mastering and both stem modes', { timeout: 1800000 }, async t => {
  const { createAetherialPulse } = await import('../tools/native/aetherial-pulse.mjs');
  const local = await mkdtemp(join(tmpdir(), 'Muse M11 '));
  const backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
  t.after(async () => {
    await backend.dispose();
    await rm(local, { recursive: true, force: true });
  });
  const dir = process.env.MUSE_AETHER_TEST_OUTPUT || join(local, 'mix');
  const call = createToolHandler(new SessionStore(), backend);
  const { master, sections, stems, mixing } = await createAetherialPulse(call, dir);
  const read = suffix => readFile(join(dir, 'Aetherial-Pulse' + suffix));
  const doc = validateProjectV2(JSON.parse(await read('.muse.json')));
  assert.doesNotMatch(JSON.stringify(doc), /bindings|sha256|pluginId|__muse_|file:|[a-z]:[\\/](?!\/)|\/tmp\/|base64/i);
  assert.equal(doc.transport.initialBpm, 128);
  assert.equal(doc.transport.totalBars, 32);
  assert.equal(doc.tracks.length, 11);
  assert.equal(doc.tracks.find(t => t.instrument.patchId === 'user-sampler').instrument.zones.length, 2);
  assert.ok(doc.tracks.some(t => t.clips.some(c => c.warp && c.loop && c.sourceBpm === 120 && c.pitchCents === 200)));
  assert.ok(doc.tracks.some(t => t.channel.sends?.some(s => s.preFader)));
  const effects = doc.tracks.flatMap(t => t.channel.inserts ?? []);
  assert.ok(effects.some(fx => fx.sidechainSourceId));
  assert.ok(effects.some(fx => fx.id === 'auto-unmask'));
  assert.ok(doc.master.inserts.some(fx => fx.type === 'dynamic-eq'));
  assert.deepEqual(sections.map(s => s.startBar), [1, 5, 13, 17, 25, 29]);
  const lift = sections[3].integratedLufs - sections[1].integratedLufs;
  const stats = backend.cacheStats();
  const peaks = [mixing.before.truePeakDbtp, mixing.after.truePeakDbtp];
  t.diagnostic(JSON.stringify({ lift, lufs: master.integratedLufs, peak: master.truePeakDbtp, peaks, stats }));
  assert.ok(lift > 2 && Math.abs(master.integratedLufs + 13) <= 0.35 && master.truePeakDbtp <= -0.95);
  assert.ok(Math.abs(peaks[1] + 6) < Math.abs(peaks[0] + 6) || mixing.maskingAfterCount < mixing.maskingBeforeCount);
  assert.ok(stats.hits >= 20 && stats.hostRuns === 2);
  assert.equal(stems.length, 11);
  assert.ok(stems.every(s => Number.isFinite(s.integratedLufs) && 'lraLu' in s && 'lowBandSideDbfs' in s.stereo));
  const wav = await read('.wav');
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal((await read('-16bit-dithered.wav')).readUInt16LE(34), 16);
  assert.equal((await read('.flac')).toString('ascii', 0, 4), 'fLaC');
  assert.equal((await read('.mid')).readUInt16BE(12), 960);
  for (const [suffix, count] of [['-stems.zip', 11], ['-bus-stems.zip', 5]]) {
    const archive = readStemArchive(await read(suffix));
    assert.equal(archive.size, count);
    if (count === 5) for (const aux of ['room', 'delay']) assert.ok([...archive.keys()].some(name => name.includes(aux)));
    for (const stem of archive.values()) {
      assert.equal(stem.length, wav.length);
      assert.ok(stem.subarray(44).some(v => v));
    }
  }
});

test('Celestial Clockwork: sliced shared audio, 7/8 bridge and v9 synth replay', { timeout: 1800000 }, async t => {
  const { createCelestialClockwork } = await import('../tools/native/celestial-clockwork.mjs');
  const { unpackZipBytes } = await import('../src/core/zip.js');
  const local = await mkdtemp(join(tmpdir(), 'Muse M13 '));
  const backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
  const store = new SessionStore(), fresh = new SessionStore();
  t.after(async () => {
    await backend.dispose();
    await store.dispose();
    await fresh.dispose();
    await rm(local, { recursive: true, force: true });
  });
  const dir = process.env.MUSE_CLOCKWORK_TEST_OUTPUT || join(local, 'mix');
  const { master, sections, stems, harmony, bars } = await createCelestialClockwork(createToolHandler(store, backend), dir);
  const file = suffix => join(dir, 'Celestial-Clockwork' + suffix);
  const read = suffix => readFile(file(suffix));
  const doc = validateProjectV2(JSON.parse(await read('.muse.json')));
  const pack = await unpackZipBytes(await read('.musepack.zip'));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(pack.get('project.muse.json'))), doc);
  assert.doesNotMatch(JSON.stringify(doc), /bindings|pluginId|__muse_|file:|[a-z]:[\\/](?!\/)|\/tmp\/|base64|\.clap\b/i);
  assert.equal(doc.transport.initialBpm, 126);
  assert.equal(doc.transport.tempoMap.at(-1).bpm, 130);
  assert.equal(doc.transport.totalBars, 40);
  assert.equal(doc.tracks.length, 13);
  assert.equal(stems.length, 13);
  assert.equal(bars.length, 40);
  assert.deepEqual(doc.transport.timeSignatures, [{ bar: 25, numerator: 7, denominator: 8 }, { bar: 33, numerator: 4, denominator: 4 }]);
  assert.ok(bars[24].durationSec < bars[23].durationSec && bars[31].durationSec < bars[32].durationSec);
  const zones = doc.tracks.find(t => t.instrument.patchId === 'user-sampler').instrument.zones;
  assert.ok(zones.length >= 7 && zones.every(z => z.assetId === zones[0].assetId && z.endSec > z.offsetSec));
  assert.equal(Object.keys(doc.assets).length, 1);
  assert.ok(doc.tracks.some(t => t.kind === 'audio' && t.clips.length >= 8 && t.clips.every(c => c.audioAssetId === zones[0].assetId)));
  assert.ok(doc.tracks.some(t => t.groove?.enabled && t.groove.amountPct === 60));
  assert.ok(doc.tracks.some(t => Object.keys(t.automation ?? {}).some(k => k.startsWith('synth:')) &&
    t.clips.some(c => c.notes?.some(n => n.glideCents && n.pan && n.brightness))));
  for (const type of ['clap-fx', 'stereo-imager', 'bus-limiter']){
    assert.ok(doc.buses.some(b => b.inserts?.some(f => f.type === type && f.enabled)));
  }
  assert.ok(!master.findings.some(f => f.kind === 'phase-cancellation'));
  assert.deepEqual(harmony.findings.filter(f => f.kind === 'avoid_b9'), []);
  assert.deepEqual(sections.map(s => s.startBar), [1, 5, 13, 17, 25, 33]);
  const lift = Math.max(sections[3].integratedLufs, sections[5].integratedLufs) - sections[0].integratedLufs;
  t.diagnostic(JSON.stringify({ lift, lufs: master.integratedLufs, peak: master.truePeakDbtp }));
  assert.ok(lift > 2.5 && Math.abs(master.integratedLufs + 13) <= 0.4 && master.truePeakDbtp <= -0.95);
  assert.deepEqual(master.findings.filter(f => f.kind === 'peak' && f.value >= 1), []);
  const wav = await read('.wav');
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal((await read('-16bit-dithered.wav')).readUInt16LE(34), 16);
  assert.equal((await read('.flac')).toString('ascii', 0, 4), 'fLaC');
  assert.equal((await read('.mid')).readUInt16BE(12), 960);
  for (const [suffix, count] of [['-stems.zip', 13], ['-bus-stems.zip', 6]]) {
    const archive = readStemArchive(await read(suffix));
    assert.equal(archive.size, count);
    for (const stem of archive.values()) assert.equal(stem.length, wav.length);
  }
  const call = createToolHandler(fresh, backend);
  await call('project_manage', { action: 'load', path: file('.musepack.zip') });
  const replay = await call('audio_analyze_mix', { startBar: 1, endBar: 40, includeStems: false });
  const delta = Math.abs(replay.master.integratedLufs - master.integratedLufs);
  t.diagnostic('Musepack LU delta ' + delta);
  assert.ok(delta < 0.05);
});

test('Aurora Continuum: external keys, transcription, comping and portable replay', { timeout: 3600000 }, async t => {
  const { createAuroraContinuum } = await import('../tools/native/aurora-continuum.mjs');
  const { unpackZipBytes } = await import('../src/core/zip.js');
  const local = await mkdtemp(join(tmpdir(), 'Muse M14 '));
  const backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
  const store = new SessionStore(), fresh = new SessionStore();
  t.after(async () => {
    await backend.dispose();
    await store.dispose();
    await fresh.dispose();
    await rm(local, { recursive: true, force: true });
  });
  const dir = process.env.MUSE_AURORA_TEST_OUTPUT || join(local, 'mix');
  const { master, sections, stems, harmony, bars } = await createAuroraContinuum(createToolHandler(store, backend), dir);
  const file = suffix => join(dir, 'Aurora-Continuum' + suffix);
  const read = suffix => readFile(file(suffix));
  const doc = validateProjectV2(JSON.parse(await read('.muse.json')));
  const pack = await unpackZipBytes(await read('.musepack.zip'));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(pack.get('project.muse.json'))), doc);
  assert.doesNotMatch(JSON.stringify(doc), /bindings|pluginId|__muse_|file:|[a-z]:[\\/](?!\/)|\/tmp\/|base64|\.clap\b/i);
  assert.equal(doc.transport.initialBpm, 122);
  assert.equal(doc.transport.tempoMap.at(-1).bpm, 128);
  assert.equal(doc.transport.totalBars, 44);
  assert.ok(doc.tracks.length >= 14);
  const active = doc.tracks.filter(t => !t.channel.mute);
  assert.equal(stems.length, active.length);
  assert.equal(bars.length, 44);
  assert.deepEqual(doc.transport.timeSignatures, [{ bar: 29, numerator: 5, denominator: 4 }, { bar: 37, numerator: 4, denominator: 4 }]);
  assert.ok(bars[28].durationSec > bars[27].durationSec && bars[35].durationSec > bars[36].durationSec);
  assert.ok(active.some(t => t.groove?.template === 'custom' && t.groove.steps.some(n => n !== 0)));
  assert.ok(active.some(t => t.channel.inserts?.some(i => i.id === 'auto-unmask' && i.type === 'dynamic-eq' && i.sidechainSourceId)));
  assert.ok(active.some(t => t.channel.inserts?.some(i => i.id === 'auto-mono-bass')));
  assert.ok(active.some(t => t.kind === 'audio' && t.clips.length === 3 && t.clips.every(c => c.fadeShape === 'equal_power')));
  const tape = doc.buses.find(b => b.id === 'tape');
  assert.deepEqual(tape.inserts.map(i => i.type), ['stereo-delay', 'saturator', 'vca-compressor']);
  assert.ok(tape.inserts.at(-1).sidechainSourceId);
  assert.ok(doc.tracks.some(t => Object.keys(t.automation ?? {}).some(k => k.startsWith('synth:')) &&
    t.clips.some(c => c.notes?.some(n => n.glideCents && n.pan && n.brightness))));
  for (const type of ['clap-fx', 'stereo-imager', 'bus-limiter']){
    assert.ok(doc.buses.some(b => b.inserts?.some(f => f.type === type && f.enabled)));
  }
  assert.ok(!master.findings.some(f => f.kind === 'phase-cancellation'));
  assert.deepEqual(harmony.findings.filter(f => f.kind === 'avoid_b9'), []);
  assert.deepEqual(sections.map(s => s.startBar), [1, 5, 13, 17, 29, 37]);
  const lift = Math.max(sections[3].integratedLufs, sections[5].integratedLufs) - sections[0].integratedLufs;
  t.diagnostic(JSON.stringify({ lift, lufs: master.integratedLufs, peak: master.truePeakDbtp }));
  assert.ok(lift > 2.5 && Math.abs(master.integratedLufs + 13) <= 0.4 && master.truePeakDbtp <= -0.95);
  assert.deepEqual(master.findings.filter(f => f.kind === 'peak' && f.value >= 1), []);
  const wav = await read('.wav');
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal((await read('-16bit-dithered.wav')).readUInt16LE(34), 16);
  assert.equal((await read('.flac')).toString('ascii', 0, 4), 'fLaC');
  assert.equal((await read('.mid')).readUInt16BE(12), 960);
  for (const [suffix, count] of [['-stems.zip', active.length], ['-bus-stems.zip', 5]]) {
    const archive = readStemArchive(await read(suffix));
    assert.equal(archive.size, count);
    for (const stem of archive.values()) assert.equal(stem.length, wav.length);
  }
  const call = createToolHandler(fresh, backend);
  await call('project_manage', { action: 'load', path: file('.musepack.zip') });
  const replay = await call('audio_analyze_mix', { startBar: 1, endBar: 44, includeStems: false });
  const delta = Math.abs(replay.master.integratedLufs - master.integratedLufs);
  t.diagnostic('Musepack LU delta ' + delta);
  assert.ok(delta < 0.05);
});

test('Prismatic Odyssey: nested sends, tuning and portable 48-bar replay', { timeout: 3600000 }, async t => {
  const { createPrismaticOdyssey } = await import('../tools/native/prismatic-odyssey.mjs');
  const { unpackZipBytes } = await import('../src/core/zip.js');
  const local = await mkdtemp(join(tmpdir(), 'Muse M15 '));
  const backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
  const store = new SessionStore(), fresh = new SessionStore();
  t.after(async () => {
    await backend.dispose();
    await store.dispose();
    await fresh.dispose();
    await rm(local, { recursive: true, force: true });
  });
  const dir = process.env.MUSE_ODYSSEY_TEST_OUTPUT || join(local, 'mix');
  const { master, sections, stems, harmony, bars, tuning, matches } = await createPrismaticOdyssey(createToolHandler(store, backend), dir);
  const file = suffix => join(dir, 'Prismatic-Odyssey' + suffix);
  const read = suffix => readFile(file(suffix));
  const doc = validateProjectV2(JSON.parse(await read('.muse.json')));
  const pack = await unpackZipBytes(await read('.musepack.zip'));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(pack.get('project.muse.json'))), doc);
  assert.doesNotMatch(JSON.stringify(doc), /bindings|pluginId|__muse_|file:|[a-z]:[\\/](?!\/)|\/tmp\/|base64|\.clap\b/i);
  assert.equal(doc.transport.initialBpm, 124);
  assert.equal(doc.transport.tempoMap.at(-1).bpm, 132);
  assert.equal(doc.transport.totalBars, 48);
  assert.ok(doc.tracks.length >= 14);
  const active = doc.tracks.filter(t => !t.channel.mute);
  assert.equal(stems.length, active.length);
  assert.equal(bars.length, 48);
  assert.deepEqual(doc.transport.timeSignatures, [{ bar: 25, numerator: 6, denominator: 8 },
    { bar: 31, numerator: 7, denominator: 8 }, { bar: 37, numerator: 4, denominator: 4 }]);
  assert.ok(matches > 0);
  assert.ok(tuning.length >= 2 && tuning.every(m => m.meanAbsCentsAfter < m.meanAbsCentsBefore && !m.outOfScaleNotesAfter));
  assert.ok(active.some(t => t.kind === 'audio' && t.clips.length === 3 && t.clips.every(c => c.pitchCorrection?.enabled && c.fadeShape === 'equal_power')));
  assert.ok(doc.buses.some(b => b.outputBusId === 'drums-master'));
  assert.ok(doc.buses.some(b => b.sends?.length && b.automation?.['send:tape']?.points.length > 10));
  assert.ok(active.some(t => t.channel.inserts?.some(f => f.enabled && f.type === 'gate-expander' && f.sidechainSourceId)));
  assert.ok(active.some(t => t.channel.inserts?.some(f => f.enabled && f.type === 'de-esser')));
  assert.ok(active.some(t => t.automation?.pan?.points.length > 64));
  assert.equal(doc.master.multiband.enabled,true);
  assert.equal(doc.master.quality.saturation.warmth,26);
  const tape = doc.buses.find(b => b.id === 'tape');
  assert.deepEqual(tape.inserts.map(i => i.type), ['stereo-delay', 'saturator', 'vca-compressor']);
  assert.ok(tape.inserts.at(-1).sidechainSourceId);
  assert.ok(doc.tracks.some(t => Object.keys(t.automation ?? {}).some(k => k.startsWith('synth:')) &&
    t.clips.some(c => c.notes?.some(n => n.glideCents && n.pan && n.brightness))));
  for (const type of ['clap-fx', 'stereo-imager', 'bus-limiter']){
    assert.ok(doc.buses.some(b => b.inserts?.some(f => f.type === type && f.enabled)));
  }
  assert.ok(!master.findings.some(f => f.kind === 'phase-cancellation'));
  assert.deepEqual(harmony.findings.filter(f => f.kind === 'avoid_b9'), []);
  assert.deepEqual(sections.map(s => s.startBar), [1, 5, 13, 17, 25, 31, 37]);
  const lift = Math.max(sections[3].integratedLufs, sections[6].integratedLufs) - sections[0].integratedLufs;
  t.diagnostic(JSON.stringify({ lift, lufs: master.integratedLufs, peak: master.truePeakDbtp }));
  assert.ok(lift >= 4 && Math.abs(master.integratedLufs + 13) <= 0.4 && master.truePeakDbtp <= -0.95);
  assert.deepEqual(master.findings.filter(f => f.kind === 'peak' && f.value >= 1), []);
  const wav = await read('.wav');
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal((await read('-16bit-dithered.wav')).readUInt16LE(34), 16);
  assert.equal((await read('.flac')).toString('ascii', 0, 4), 'fLaC');
  assert.equal((await read('.mid')).readUInt16BE(12), 960);
  for (const [suffix, count] of [['-stems.zip', active.length], ['-bus-stems.zip', 5]]) {
    const archive = readStemArchive(await read(suffix));
    assert.equal(archive.size, count);
    for (const stem of archive.values()) assert.equal(stem.length, wav.length);
  }
  const call = createToolHandler(fresh, backend);
  await call('project_manage', { action: 'load', path: file('.musepack.zip') });
  const replay = await call('audio_analyze_mix', { startBar: 1, endBar: 48, includeStems: false });
  const delta = Math.abs(replay.master.integratedLufs - master.integratedLufs);
  t.diagnostic('Musepack LU delta ' + delta);
  assert.ok(delta < 0.05);
});

test('Astral Convergence: separation, delivery and 52-bar Musepack replay', { timeout: 3600000 }, async t => {
  const { createAstralConvergence } = await import('../tools/native/astral-convergence.mjs');
  const { unpackZipBytes } = await import('../src/core/zip.js');
  const local = await mkdtemp(join(tmpdir(), 'Muse M16 '));
  const backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
  const store = new SessionStore(), fresh = new SessionStore();
  t.after(async () => {
    await backend.dispose();
    await store.dispose();
    await fresh.dispose();
    await rm(local, { recursive: true, force: true });
  });
  const dir = process.env.MUSE_ASTRAL_TEST_OUTPUT || join(local, 'mix');
  const { master, sections, stems, harmony, bars, delivery, detected, separated } = await createAstralConvergence(createToolHandler(store, backend), dir);
  const file = suffix => join(dir, 'Astral-Convergence' + suffix);
  const read = suffix => readFile(file(suffix));
  const doc = validateProjectV2(JSON.parse(await read('.muse.json')));
  const pack = await unpackZipBytes(await read('.musepack.zip'));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(pack.get('project.muse.json'))), doc);
  assert.doesNotMatch(JSON.stringify(doc), /bindings|pluginId|__muse_|file:|[a-z]:[\\/](?!\/)|\/tmp\/|base64|\.clap\b/i);
  assert.equal(doc.transport.initialBpm, 120);
  assert.equal(doc.transport.tempoMap.at(-1).bpm, 128);
  assert.equal(doc.transport.totalBars, 52);
  assert.ok(doc.tracks.length >= 15);
  const active = doc.tracks.filter(t => !t.channel.mute);
  assert.equal(stems.length, active.length);
  assert.equal(bars.length, 52);
  assert.deepEqual(doc.transport.timeSignatures, [{ bar: 25, numerator: 3, denominator: 4 },
    { bar: 33, numerator: 7, denominator: 8 }, { bar: 39, numerator: 4, denominator: 4 }]);
  assert.ok(Math.abs(detected.bpm-120)<=.5 && detected.clip.clipId);
  assert.deepEqual(separated.stems.map(s=>s.key),['bass','drums','harmonic']);
  for (const {trackId,assetId} of separated.stems){
    assert.ok(active.some(t=>t.id===trackId && t.kind==='audio' && t.clips[0].audioAssetId===assetId));
    assert.match(doc.assets[assetId].uri,/^muse-asset:/);
  }
  assert.ok(doc.buses.some(b=>b.inserts?.some(f=>f.enabled && f.type==='multiband-compressor' && f.sidechainSourceId)));
  assert.ok(active.some(t=>t.channel.inserts?.some(f=>f.enabled && f.type==='stereo-phaser')));
  assert.ok(active.some(t=>t.channel.inserts?.some(f=>f.enabled && f.type==='dynamic-eq' && f.params.maxBoostDb>0)));
  assert.ok(delivery.targets.spotify.compliant && delivery.targets.youtube.compliant);
  assert.ok(Number.isFinite(delivery.momentaryMaxLufs));
  assert.ok(active.some(t => t.automation?.pan?.points.length > 64));
  assert.equal(doc.master.multiband.enabled,true);
  assert.equal(doc.master.quality.saturation.warmth,24);
  const tape = doc.buses.find(b => b.id === 'tape');
  assert.deepEqual(tape.inserts.map(i => i.type), ['stereo-delay', 'saturator', 'vca-compressor']);
  assert.ok(tape.inserts.at(-1).sidechainSourceId);
  assert.ok(doc.tracks.some(t => Object.keys(t.automation ?? {}).some(k => k.startsWith('synth:')) &&
    t.clips.some(c => c.notes?.some(n => n.glideCents && n.pan && n.brightness))));
  for (const type of ['clap-fx', 'stereo-imager', 'bus-limiter']){
    assert.ok(doc.buses.some(b => b.inserts?.some(f => f.type === type && f.enabled)));
  }
  assert.ok(!master.findings.some(f => f.kind === 'phase-cancellation'));
  assert.deepEqual(harmony.findings.filter(f => f.kind === 'avoid_b9'), []);
  assert.deepEqual(sections.map(s => s.startBar), [1, 5, 13, 17, 25, 33, 39]);
  const lift = Math.max(sections[3].integratedLufs, sections[6].integratedLufs) - sections[0].integratedLufs;
  t.diagnostic(JSON.stringify({ lift, lufs: master.integratedLufs, peak: master.truePeakDbtp }));
  assert.ok(lift >= 4.5 && Math.abs(master.integratedLufs + 14) <= 0.4 && master.truePeakDbtp <= -0.95);
  assert.deepEqual(master.findings.filter(f => f.kind === 'peak' && f.value >= 1), []);
  const wav = await read('.wav');
  assert.equal(wav.readUInt16LE(34), 24);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal((await read('-16bit-dithered.wav')).readUInt16LE(34), 16);
  assert.equal((await read('.flac')).toString('ascii', 0, 4), 'fLaC');
  assert.equal((await read('.mid')).readUInt16BE(12), 960);
  for (const [suffix, count] of [['-stems.zip', active.length], ['-bus-stems.zip', 5]]) {
    const archive = readStemArchive(await read(suffix));
    assert.equal(archive.size, count);
    for (const stem of archive.values()) assert.equal(stem.length, wav.length);
  }
  const call = createToolHandler(fresh, backend);
  await call('project_manage', { action: 'load', path: file('.musepack.zip') });
  const replay = await call('audio_analyze_mix', { startBar: 1, endBar: 52, includeStems: false });
  const delta = Math.abs(replay.master.integratedLufs - master.integratedLufs);
  t.diagnostic('Musepack LU delta ' + delta);
  assert.ok(delta < 0.05);
});

test('Elysian Resonance: restoration, formant choir, custom IR and 56-bar Musepack replay', { timeout: 3600000 }, async t => {
  const { createElysianResonance } = await import('../tools/native/elysian-resonance.mjs');
  const { unpackZipBytes } = await import('../src/core/zip.js');
  const local = await mkdtemp(join(tmpdir(), 'Muse M17 ')), store = new SessionStore(), fresh = new SessionStore();
  const backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
  t.after(async () => {
    await backend.dispose();
    await store.dispose();
    await fresh.dispose();
    await rm(local, { recursive: true, force: true });
  });
  const dir = process.env.MUSE_ELYSIAN_TEST_OUTPUT ?? join(local, 'mix');
  const file = suffix => join(dir, 'Elysian-Resonance' + suffix);
  const result = await createElysianResonance(createToolHandler(store, backend), dir);
  const doc = validateProjectV2(JSON.parse(await readFile(file('.muse.json'), 'utf8')));
  const pack = await unpackZipBytes(await readFile(file('.musepack.zip')));
  assert.deepEqual(JSON.parse(new TextDecoder().decode(pack.get('project.muse.json'))), doc);
  assert.doesNotMatch(JSON.stringify(doc), /bindings|pluginId|__muse_|file:|[a-z]:[\\/](?!\/)|\/tmp\/|base64|\.clap\b/i);
  assert.equal(doc.transport.initialBpm, 118);
  assert.equal(doc.transport.tempoMap.at(-1).bpm, 126);
  assert.equal(doc.transport.totalBars, 56);
  assert.deepEqual(doc.transport.timeSignatures, [
    { bar: 25, numerator: 5, denominator: 4 },
    { bar: 33, numerator: 7, denominator: 8 },
    { bar: 41, numerator: 4, denominator: 4 },
  ]);
  assert.deepEqual(doc.harmony.modulations, [
    { bar: 17, root: 8, scale: 'lydian' },
    { bar: 33, root: 1, scale: 'major' },
    { bar: 43, root: 5, scale: 'major' },
  ]);
  assert.ok(doc.tracks.length >= 15);
  const active = doc.tracks.filter(tr => !tr.channel.mute);
  assert.equal(result.stems.length, active.length);
  assert.equal(result.bars.length, 56);
  assert.ok(result.bars[24].durationSec > result.bars[23].durationSec && result.bars[32].durationSec < result.bars[24].durationSec);
  assert.ok(result.mixing.sectionRides.length > 0);
  assert.ok(active.some(tr => tr.automation?.vol?.points.length >= 4));
  assert.ok(active.some(tr => tr.kind === 'audio' && tr.clips.some(c => c.formantCents === 120 && c.preserveFormants === true)));
  assert.ok(result.harmonies.tracks.every(({ trackId }) => active.some(tr => tr.id === trackId && tr.kind === 'audio')));
  assert.equal(doc.assets[result.impulse.assetId].kind, 'audio-ir');
  assert.match(doc.assets[result.impulse.assetId].uri, /^muse-asset:/);
  assert.ok(doc.buses.some(b => b.inserts?.some(f => f.enabled && f.type === 'convolution-reverb' && f.assetId === result.impulse.assetId)));
  assert.ok(doc.buses.some(b => b.inserts?.some(f => f.enabled && f.type === 'shimmer-reverb')));
  assert.ok(active.some(tr => tr.channel.inserts?.some(f => f.enabled && f.type === 'stereo-flanger')));
  const lift = Math.max(...result.sections.map(s => s.integratedLufs)) - result.sections[0].integratedLufs;
  t.diagnostic(JSON.stringify({ lift, lufs: result.master.integratedLufs, peak: result.master.truePeakDbtp }));
  assert.ok(lift >= 4.5 && Math.abs(result.master.integratedLufs + 14) <= 0.4 && result.master.truePeakDbtp <= -0.95);
  assert.ok(result.delivery.targets.spotify.compliant && result.delivery.targets.youtube.compliant);
  assert.ok(!result.master.findings.some(f => f.kind === 'phase-cancellation' || (f.kind === 'peak' && f.value >= 1)));
  assert.deepEqual(result.harmony.findings.filter(f => f.kind === 'avoid_b9'), []);
  const wav = await readFile(file('.wav'));
  assert.equal(wav.readUInt32LE(24), 48000);
  for (const [suffix, format] of [['.wav', 24], ['-16bit-dithered.wav', 16]]) {
    assert.equal((await readFile(file(suffix))).readUInt16LE(34), format);
  }
  assert.equal((await readFile(file('.flac'))).toString('ascii', 0, 4), 'fLaC');
  assert.equal((await readFile(file('.mid'))).readUInt16BE(12), 960);
  for (const [suffix, count] of [['-stems.zip', active.length], ['-bus-stems.zip', 7]]) {
    const archive = readStemArchive(await readFile(suffix === '-stems.zip' ? file('-stems.zip') : file('-bus-stems.zip')));
    assert.equal(archive.size, count);
    for (const stem of archive.values()) assert.equal(stem.length, wav.length);
  }
  const replay = createToolHandler(fresh, backend);
  await replay('project_manage', { action: 'load', path: file('.musepack.zip') });
  assert.deepEqual(fresh.session.getProject(), doc);
  const { master } = await replay('audio_analyze_mix', { startBar: 1, endBar: 56, includeStems: false });
  const delta = Math.abs(master.integratedLufs - result.master.integratedLufs);
  t.diagnostic('Musepack LU delta ' + delta);
  assert.ok(delta < 0.05);
});
