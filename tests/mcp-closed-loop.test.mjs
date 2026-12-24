import { readStemArchive } from './stem-archive.mjs';
import test from 'node:test';
import { startClient } from './mcp-client.mjs';
import assert from 'node:assert/strict';
import { validateProjectV2 } from '../src/core/schema-v2.js';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserUnavailableError, launchChromium } from '../tools/chromium.mjs';
import { createDevServer } from '../tools/dev-server.mjs';

function assertWav(bytes, { rate = 48000, bits, encoding = 1 }) {
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  assert.equal(bytes.readUInt16LE(20), encoding);
  assert.equal(bytes.readUInt16LE(22), 2);
  assert.equal(bytes.readUInt32LE(24), rate);
  assert.equal(bytes.readUInt16LE(34), bits);
  assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
  assert.ok(bytes.subarray(44).some(byte => byte !== 0));
}

test('M5A-5: MCP sends preview edits and transport changes to local browser tabs', { timeout: 40000 }, async t => {
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { server.close(); });
  const { call } = startClient(t, { MUSE_DEV_SERVER_URL: base });
  assert.deepEqual(await call('browser_preview_sync'), { connected: false, clientCount: 0 });
  let browser;
  try {
    browser = await launchChromium();
  } catch (error) {
    if (!(error instanceof BrowserUnavailableError) || process.env.CI_REQUIRE_BROWSER === '1') throw error;
    return t.skip(error.message);
  }
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const StandardEventSource = EventSource;
    window.EventSource = class extends StandardEventSource {
      constructor(url) {
        super(url);
        this.addEventListener('open', () => { window.previewConnected = true; });
      }
    };
  });
  await page.goto(base + '/index.html');
  await page.waitForFunction(() => window.previewConnected === true);
  await call('project_manage', { action: 'create', title: 'MCP preview' });
  await call('arrangement_set_structure', { totalBars: 3, initialBpm: 137 });
  const { trackId } = await call('track_configure', {
    action: 'add', name: 'MCP lead', instrument: { patchId: 'wasm-fm-keys', params: { ratio: 3 } },
  });
  await call('clip_write', { trackId, startBar: 2, endBar: 2, notes: [
    { tick: 3941, duration: 700, pitch: 62, velocity: 101 },
  ] });
  assert.deepEqual(await call('browser_preview_sync', { seekBar: 2 }), { connected: true, clientCount: 1 });
  await page.waitForFunction(() => {
    const state = window.__MUSE_DAW__.getState();
    return state.bpm === 137 && state.tracks.length === 1 && state.tracks[0].notes['62:' + 3941 / 80] === 101 &&
      state.tracks[0].routePatch.patchId === 'wasm-fm-keys' &&
      document.querySelector('#stepDots').children[16].classList.contains('on');
  });
  await page.click('#btnUndo');
  assert.notEqual(await page.evaluate(() => window.__MUSE_DAW__.getState().bpm), 137);
  await page.click('#btnRedo');

  // A gesture starts the real playback context before the remote start request.
  await page.click('#btnPlay');
  await page.waitForFunction(() => document.querySelector('#btnPlay').textContent.includes('再生中'));
  await page.click('#btnPlay');
  await call('browser_preview_sync', { play: true, seekBar: 2 });
  await page.waitForFunction(() => document.querySelector('#btnPlay').textContent.includes('再生中'));
  await call('browser_preview_sync', { play: false, seekBar: 2 });
  await page.waitForFunction(() => document.querySelector('#btnPlay').textContent.trim() === '▶ 再生' &&
    document.querySelector('#stepDots').children[16].classList.contains('on'));

  const second = await context.newPage();
  second.on('pageerror', error => errors.push(error.message));
  await Promise.all([
    second.waitForResponse(base + '/__muse_sync/events'),
    second.goto(base + '/index.html'),
  ]);
  assert.deepEqual(await call('browser_preview_sync', { seekBar: 3 }), { connected: true, clientCount: 2 });
  await Promise.all([page, second].map(tab => tab.waitForFunction(() =>
    window.__MUSE_DAW__.getState().bpm === 137 &&
    document.querySelector('#stepDots').children[32]?.classList.contains('on'))));
  await second.close();

  const staticPage = await browser.newPage();
  const staticRequests = [];
  staticPage.on('request', request => { if (request.url().includes('/__muse_sync/')) staticRequests.push(request.url()); });
  staticPage.on('pageerror', error => errors.push(error.message));
  staticPage.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await staticPage.route('**/index.html', async route => {
    const response = await route.fetch();
    const headers = response.headers();
    delete headers['server-timing'];
    await route.fulfill({ response, headers });
  });
  await staticPage.goto(base + '/index.html', { waitUntil: 'networkidle' });
  assert.deepEqual(staticRequests, []);
  assert.deepEqual(await call('browser_preview_sync', { seekBar: 2 }), { connected: true, clientCount: 1 });
  await page.waitForFunction(() => document.querySelector('#stepDots').children[16].classList.contains('on'));
  assert.deepEqual(errors, []);
  const blocked = await fetch(base + '/__muse_sync/push', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://example.test' }, body: '{}' });
  assert.equal(blocked.status, 403);
  await page.close();
  await staticPage.close();
  await new Promise(resolve => server.close(resolve));
  assert.deepEqual(await call('browser_preview_sync'), { connected: false, clientCount: 0 });
});

test('M4: MCP VCA survives save/load and affects the master and stem WAV', { timeout: 60000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-daw-vca-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { call } = startClient(t);
  await call('project_manage', { action: 'create' });
  const { trackId } = await call('track_configure', {
    action: 'add', name: 'Kit', instrument: { patchId: 'sfz-acoustic-kit' },
  });
  await call('clip_write', {
    trackId, startBar: 1, endBar: 1,
    notes: [36, 38, 36, 38].map((pitch, index) => ({
      bar: 1, beat: index + 1, pitch, velocity: 114, durationBeats: 0.4,
    })),
  });
  let dry;
  try {
    dry = await call('audio_analyze_mix', { includeStems: true });
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    t.skip(error.message);
    return;
  }
  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  const insert = { id: 'comp', type: 'vca-compressor', enabled: true,
    params: { thresholdDb: -30, ratio: 8, kneeDb: 0, attackMs: 0.1 } };
  await call('mixer_set_channel', { trackId, inserts: [insert] });
  const ab = await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
  assert.ok(ab.delta.samplePeakDbfs < -1, JSON.stringify(ab.delta));
  assert.ok(Number.isFinite(ab.delta.integratedLufs));
  assert.ok(Number.isFinite(ab.delta.crestFactorDb));
  const path = join(directory, 'comp.json');
  await call('project_manage', { action: 'save', path });
  const loaded = await call('project_manage', { action: 'load', path });
  assert.deepEqual(loaded.tracks[0].channel.inserts, [insert]);
  const wet = await call('audio_analyze_mix', { includeStems: true });
  assert.ok(wet.stems[0].truePeakDbtp < dry.stems[0].truePeakDbtp - 1);
  const outputPath = join(directory, 'master.wav');
  await call('audio_export', { outputPath, format: 'wav24_48k' });
  assertWav(await readFile(outputPath), { bits: 24 });
  const stemPath = join(directory, 'stems.zip');
  await call('audio_export', { outputPath: stemPath, format: 'wav24_48k', stems: true });
  const zip = await readFile(stemPath);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  const offset = 30 + zip.readUInt16LE(26);
  assertWav(zip.subarray(offset, offset + zip.readUInt32LE(18)), { bits: 24 });
  await t.test('MCP shapes transients on the same track insert path', async () => {
    const shaper = { id: 'shape', type: 'transient-shaper', enabled: true, params: { attackDb: 10 } };
    await call('mixer_set_channel', { trackId, inserts: [shaper] });
    const shaped = await call('audio_analyze_mix', { includeStems: true });
    assert.ok(shaped.master.samplePeakDbfs > dry.master.samplePeakDbfs + 0.5);
    assert.ok(shaped.stems[0].truePeakDbtp > dry.stems[0].truePeakDbtp + 0.5);
  });
  await t.test('MCP dynamic EQ reduces the selected band in a rendered stem', async () => {
    await call('mixer_set_channel', { trackId, mute: true });
    const { trackId: tone } = await call('track_configure', {
      action: 'add', name: 'Tone', instrument: { patchId: 'basic-sine' },
    });
    await call('clip_write', {
      trackId: tone, startBar: 1, endBar: 1,
      notes: [{ tick: 0, pitch: 84, duration: 1920, velocity: 110 }],
    });
    const dry = await call('audio_analyze_mix', { includeStems: true });
    await call('mixer_set_channel', { trackId: tone, inserts: [{
      id: 'eq', type: 'dynamic-eq', enabled: true,
      params: { frequencyHz: 1046.5, thresholdDb: -40, maxCutDb: 9 },
    }] });
    const wet = await call('audio_analyze_mix', { includeStems: true });
    assert.equal(wet.stems[0].trackId, tone);
    assert.ok(wet.stems[0].bandRmsDbfs.mid_400_2k < dry.stems[0].bandRmsDbfs.mid_400_2k - 3);
  });
});

test('M4: MCP masking uses dry stems over the requested arrangement', { timeout: 65000 }, async t => {
  const { call } = startClient(t);
  await call('project_manage', { action: 'create' });
  const instrument = { patchId: 'wasm-fm-keys', params: { modulationIndex: 0, releaseMs: 15 } };
  const { trackId: lead } = await call('track_configure', { action: 'add', instrument, name: 'Lead' });
  const { trackId: harmony } = await call('track_configure', { action: 'add', instrument, name: 'Harmony' });
  const { trackId: drums } = await call('track_configure', {
    action: 'add', instrument: { patchId: 'sfz-acoustic-kit' }, name: 'Late kit',
  });
  for (const [trackId, tick, duration, pitch] of [[lead, 0, 1440, 69], [harmony, 480, 960, 69], [drums, 2880, 240, 38]]) {
    await call('clip_write', {
      trackId, startBar: 1, endBar: 1, notes: [{ tick, duration, pitch, velocity: 100 }],
    });
  }
  const { busId } = await call('bus_configure', { kind: 'aux',
    inserts: [{ id: 'room', type: 'reverb', enabled: true, preset: 'fdn-room', params: { decaySec: 4 } }] });
  for (const trackId of [lead, harmony]) {
    await call('mixer_set_channel', { trackId, sends: [{ busId, gainDb: 0 }] });
  }
  let ordinary;
  try {
    ordinary = await call('audio_analyze_mix', { includeStems: false });
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    t.skip(error.message);
    return;
  }
  assert.equal(ordinary.masking, undefined);
  const wet = await call('audio_analyze_mix', { includeMasking: true, includeStems: false });
  assert.deepEqual(wet.stems, []);
  assert.equal(Object.keys(wet.master.bandRmsDbfs).length, 7);
  assert.ok(wet.masking.findings.some(item => item.lowHz <= 440 && item.highHz > 440 &&
    item.tracks.some(track => track.trackId === lead) && item.tracks.some(track => track.trackId === harmony)));
  assert.ok(wet.masking.findings.every(item => item.endSec <= 0.9 &&
    item.tracks.every(track => track.trackId !== drums)));
  await call('bus_configure', { busId, mute: true });
  const dry = await call('audio_analyze_mix', { includeMasking: true, includeStems: false });
  assert.ok(wet.range.durationSec > dry.range.durationSec);
  assert.deepEqual(wet.masking, dry.masking);
});

function tonePower(wav, frequency, start, count) {
  let real = 0, imaginary = 0;
  for (let frame = 0; frame < count; frame++) {
    const sample = wav.readIntLE(44 + 6 * (start + frame), 3);
    const phase = 2 * Math.PI * frequency * frame / 48000;
    real += sample * Math.cos(phase);
    imaginary += sample * Math.sin(phase);
  }
  return real * real + imaginary * imaginary;
}

test('MCP renders SFZ velocity layers to master and stems', { timeout: 60000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-daw-sfz-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { call } = startClient(t);
  await call('project_manage', { action: 'create' });
  const { sounds: [patch] } = await call('catalog_search_sounds', { query: 'sfz-demo' });
  const { trackId } = await call('track_configure', { action: 'add', instrument: { patchId: patch.patchId } });
  await call('clip_write', {
    trackId, startBar: 1, endBar: 1,
    notes: [
      { bar: 1, beat: 1, pitch: 60, durationBeats: 0.8, velocity: 63 },
      { bar: 1, beat: 2, pitch: 60, durationBeats: 0.8, velocity: 64 },
    ],
  });
  let report;
  try {
    report = await call('audio_analyze_mix', { includeStems: true });
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    t.skip(error.message);
    return;
  }
  assert.equal(report.stems[0].trackId, trackId);
  assert.ok(Number.isFinite(report.stems[0].integratedLufs));
  const outputPath = join(directory, 'velocity.wav');
  await call('audio_export', { outputPath, format: 'wav24_48k' });
  const wav = await readFile(outputPath);
  assertWav(wav, { bits: 24 });
  assert.ok(tonePower(wav, 261.625565, 2400, 12000) > 10 * tonePower(wav, 523.25113, 2400, 12000));
  assert.ok(tonePower(wav, 523.25113, 26400, 12000) > 4 * tonePower(wav, 261.625565, 26400, 12000));
  const stemPath = join(directory, 'velocity-stems.zip');
  await call('audio_export', { outputPath: stemPath, format: 'wav24_48k', stems: true });
  assert.equal((await readFile(stemPath)).readUInt32LE(0), 0x04034b50);

  await t.test('the bundled drum kit switches recordings and repeats the same render', async () => {
    await call('project_manage', { action: 'create' });
    const { sounds: [kit] } = await call('catalog_search_sounds', { query: 'sfz-acoustic-kit', kind: 'drum' });
    const { trackId } = await call('track_configure', {
      action: 'add', kind: kit.trackKind, instrument: { patchId: kit.patchId },
    });
    await call('clip_write', {
      trackId, startBar: 1, endBar: 1,
      notes: [1, 2, 3].map(beat => ({ bar: 1, beat, pitch: 36, velocity: 100, durationBeats: 0.25 })),
    });
    const first = join(directory, 'kit.wav');
    const repeated = join(directory, 'kit-again.wav');
    await call('audio_export', { outputPath: first, format: 'wav24_48k' });
    await call('audio_export', { outputPath: repeated, format: 'wav24_48k' });
    const kitWav = await readFile(first);
    const repeatedWav = await readFile(repeated);
    assertWav(kitWav, { bits: 24 });
    assert.equal(kitWav.length, repeatedWav.length);
    let largestDifference = 0;
    for (let offset = 44; offset < kitWav.length; offset += 3) {
      largestDifference = Math.max(largestDifference, Math.abs(kitWav.readIntLE(offset, 3) - repeatedWav.readIntLE(offset, 3)));
    }
    assert.ok(largestDifference <= 8, 'PCM difference in least significant bits: ' + largestDifference);
    assert.notDeepEqual(kitWav.subarray(44, 44 + 2400 * 6),
      kitWav.subarray(44 + 24000 * 6, 44 + 26400 * 6));
    await call('track_configure', {
      action: 'update', trackId, instrument: { patchId: kit.patchId, assetId: 'missing' },
    });
    await assert.rejects(call('audio_analyze_mix', { includeStems: false }), /sfz-acoustic-kit.*Missing SFZ asset/);
  });

  await t.test('measured reverb is audible after the arrangement and extends the WAV', async () => {
    await call('project_manage', { action: 'create' });
    const { sounds: [room] } = await call('catalog_search_sounds', { query: 'openair-patrington', kind: 'ir' });
    const { trackId } = await call('track_configure', {
      action: 'add', instrument: { patchId: 'sfz-demo' },
    });
    await call('clip_write', {
      trackId, startBar: 1, endBar: 1,
      notes: [{ bar: 1, beat: 4, pitch: 60, velocity: 100, durationBeats: 0.5 }],
    });
    const dryPath = join(directory, 'dry.wav');
    const wetPath = join(directory, 'patrington.wav');
    await call('audio_export', { outputPath: dryPath, format: 'wav16' });
    const { busId } = await call('bus_configure', {
      kind: 'aux', gainDb: 0, inserts: [{ id: 'room', type: 'reverb', enabled: true, preset: room.patchId }],
    });
    await call('mixer_set_channel', { trackId, sends: [{ busId, gainDb: 0 }] });
    await call('audio_export', { outputPath: wetPath, format: 'wav16' });
    const dry = await readFile(dryPath);
    const wet = await readFile(wetPath);
    assertWav(wet, { rate: 44100, bits: 16 });
    assert.ok(wet.length > dry.length + 2 * 44100 * 4);
    assert.ok(dry.subarray(44 + 2 * 44100 * 4).every(byte => byte === 0));
    assert.ok(wet.subarray(44 + 2 * 44100 * 4).some(byte => byte !== 0));
    const report = await call('audio_analyze_mix', { includeStems: false });
    assert.equal(report.range.sampleRate, 48000);
    assert.ok(report.range.durationSec >= 7.9);
    const { sounds: [rymer] } = await call('catalog_search_sounds', { query: 'openair-rymer', kind: 'ir' });
    await call('bus_configure', { busId, inserts: [{ id: 'room', type: 'reverb', enabled: true, preset: rymer.patchId }] });
    const shortPath = join(directory, 'rymer.wav');
    await call('audio_export', { outputPath: shortPath, format: 'wav16' });
    const short = await readFile(shortPath);
    assert.ok(short.length < wet.length && short.subarray(44 + 2 * 44100 * 4).some(byte => byte !== 0));
    assert.ok(Number.isFinite(report.master.integratedLufs));
  });
  await t.test('FDN aux reverb extends the WAV and obeys bus mute', async () => {
    await call('project_manage', { action: 'create' });
    const { trackId } = await call('track_configure', {
      action: 'add', instrument: { patchId: 'sfz-demo' },
    });
    await call('clip_write', {
      trackId, startBar: 1, endBar: 1,
      notes: [{ bar: 1, beat: 4, pitch: 60, velocity: 100, durationBeats: 0.6 }],
    });
    const { busId } = await call('bus_configure', { kind: 'aux', gainDb: -3,
      inserts: [{ id: 'room', type: 'reverb', enabled: true, preset: 'fdn-room',
        params: { preDelayMs: 30, decaySec: 3 } }] });
    await call('mixer_set_channel', { trackId, sends: [{ busId, gainDb: 0 }] });
    const outputPath = join(directory, 'fdn.wav');
    await call('audio_export', { outputPath, format: 'wav24_48k' });
    const wet = await readFile(outputPath);
    assertWav(wet, { bits: 24 });
    assert.ok(wet.subarray(44 + 48000 * 2 * 6).some(byte => byte !== 0));
    assert.ok(wet.length > 44 + 48000 * 6 * 6);
    await call('bus_configure', { busId, mute: true });
    const mutedPath = join(directory, 'fdn-muted.wav');
    await call('audio_export', { outputPath: mutedPath, format: 'wav24_48k' });
    const muted = await readFile(mutedPath);
    assert.ok(muted.length < wet.length);
    assert.ok(muted.subarray(44 + 48000 * 2 * 6).every(byte => byte === 0));
  });

  await t.test('sfz-acoustic-kit kick triggers sidechain ducking on bass while hi-hat does not', async () => {
    await call('project_manage', { action: 'create' });
    const { trackId: drumId } = await call('track_configure', {
      action: 'add', kind: 'instrument', instrument: { patchId: 'sfz-acoustic-kit' },
    });
    const { trackId: bassId } = await call('track_configure', {
      action: 'add', kind: 'instrument', instrument: { patchId: 'synth-bass' },
    });
    // Four-on-the-floor kick (36) against sustained bass across bar 1
    await call('clip_write', {
      trackId: drumId, startBar: 1, endBar: 1,
      notes: [1, 2, 3, 4].map(beat => ({ bar: 1, beat, pitch: 36, velocity: 110, durationBeats: 0.25 })),
    });
    await call('clip_write', {
      trackId: bassId, startBar: 1, endBar: 1,
      notes: [{ bar: 1, beat: 1, pitch: 36, velocity: 100, durationBeats: 4 }],
    });
    const withoutDuck = await call('audio_analyze_mix', { startBar: 1, endBar: 1, includeStems: true });
    const bassBefore = withoutDuck.stems.find(s => s.trackId === bassId);

    await call('mixer_set_channel', {
      trackId: bassId,
      sidechain: { enabled: true, sourceTrackId: drumId, depthPct: 95, releaseMs: 450 },
    });
    const withKickDuck = await call('audio_analyze_mix', { startBar: 1, endBar: 1, includeStems: true });
    const bassAfterKick = withKickDuck.stems.find(s => s.trackId === bassId);
    assert.ok(
      bassAfterKick.integratedLufs < bassBefore.integratedLufs - 3.0,
      `Expected sfz-acoustic-kit kick to duck bass stem LUFS (${bassBefore.integratedLufs} -> ${bassAfterKick.integratedLufs})`
    );

    // Replace four-on-the-floor kick with hi-hat (42) only: bass stem must NOT be ducked
    await call('clip_write', {
      trackId: drumId, startBar: 1, endBar: 1, mode: 'replace_range',
      notes: [1, 2, 3, 4].map(beat => ({ bar: 1, beat, pitch: 42, velocity: 110, durationBeats: 0.25 })),
    });
    const withHatOnly = await call('audio_analyze_mix', { startBar: 1, endBar: 1, includeStems: true });
    const bassAfterHat = withHatOnly.stems.find(s => s.trackId === bassId);
    assert.ok(
      Math.abs(bassAfterHat.integratedLufs - bassBefore.integratedLufs) < 0.05,
      `Expected hi-hat alone NOT to duck bass stem (${bassBefore.integratedLufs} vs ${bassAfterHat.integratedLufs})`
    );
  });
});

test('MCP stdio composes, measures, revises, compares and exports an eight-bar mix', { timeout: 180000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-daw-mcp-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { send, request, call } = startClient(t);
  const initialized = await request('initialize', {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'closed-loop-test', version: '1' },
  });
  assert.equal(initialized.protocolVersion, '2024-11-05');
  assert.equal(initialized.serverInfo.name, 'muse-daw-mcp');
  send({ method: 'notifications/initialized' });
  assert.deepEqual(await request('ping'), {});
  const { tools } = await request('tools/list');
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'arrangement_edit', 'arrangement_set_structure', 'audio_ab_compare', 'audio_analyze_mix', 'audio_auto_master', 'audio_auto_mix', 'audio_clean', 'audio_clip_write',
    'audio_compare_reference', 'audio_detect_tempo', 'audio_export', 'audio_harmonize', 'audio_pitch_correct', 'audio_separate_stems', 'audio_slice', 'audio_to_midi', 'automation_write', 'browser_preview_sync',
    'bus_configure', 'catalog_search_sounds', 'clip_generate', 'clip_read', 'clip_transform', 'clip_write', 'harmony_analyze', 'harmony_plan', 'ir_configure', 'master_set_chain', 'midi_import',
    'mixer_set_channel', 'project_batch_edit', 'project_get_overview', 'project_manage', 'sampler_configure', 'track_bounce', 'track_comp', 'track_configure',
  ]);
  assert.ok(tools.every(tool => tool.inputSchema.type === 'object' && tool.description));

  await call('project_manage', { action: 'create', title: 'Closed loop in A minor' });
  await call('arrangement_set_structure', { totalBars: 8, initialBpm: 120, initialKey: { root: 9, scale: 'minor' } });
  const { busId } = await call('bus_configure', { kind: 'group', name: 'Rhythm' });
  const ids = [];
  for (const { query, patchId, kind, name, role, notes } of [
    { query: 'built-in drum kit', patchId: 'drum-kit', kind: 'drum', name: 'Drums', role: 'rhythm_drums', notes: [36, 38, 36, 38] },
    { query: 'bass', patchId: 'synth-bass', kind: 'instrument', name: 'Bass', role: 'sub_bass', notes: [33, 33, 36, 31] },
    { query: 'grand piano', patchId: 'grand-piano', kind: 'instrument', name: 'Piano', role: 'harmony', notes: [57, 60, 64, 69] },
  ]) {
    const { sounds } = await call('catalog_search_sounds', { query, kind });
    assert.ok(sounds.some(sound => sound.patchId === patchId));
    const { trackId } = await call('track_configure', {
      action: 'add', name, kind, role, instrument: { patchId },
      ...(name !== 'Piano' && { outputBusId: busId }),
    });
    ids.push(trackId);
    await call('clip_write', {
      trackId, startBar: 1, endBar: 8, mode: 'replace_range',
      notes: Array.from({ length: 8 }, (_, index) => notes.map((pitch, beat) => ({
        bar: index + 1, beat: beat + 1, pitch, durationBeats: 0.5, velocity: 92,
      }))).flat(),
      controllers: { cc64: [{ tick: 0, value: 127 }, { bar: 1, beat: 4, value: 0 }] },
    });
  }
  const piano = ids[2];
  const clip = await call('clip_read', { trackId: piano, startBar: 1, endBar: 1 });
  assert.deepEqual(clip.notes.map(note => note.tick), [0, 960, 1920, 2880]);
  assert.deepEqual(clip.controllers.cc64.points, [{ tick: 0, value: 127 }, { tick: 2880, value: 0 }]);

  await call('automation_write', { targetId: piano, param: 'pan', points: [
    { tick: 0, value: 0, interp: 'linear' }, { tick: 2880, value: 0.15 },
  ] });
  await assert.rejects(call('project_batch_edit', { operations: [
    { tool: 'mixer_set_channel', arguments: { trackId: piano, gainDb: -60 } },
    { command: 'setChannelStrip', params: { trackId: 'missing', gainDb: -4 } },
  ] }), /Unknown track/);
  const overview = await call('project_get_overview', { includeBarSummary: true });
  assert.equal(overview.tracks[2].channel.gainDb, 0);
  assert.equal(overview.tracks[2].barSummary[0].noteCount, 4);
  assert.equal(overview.transport.totalBars, 8);
  assert.equal(overview.transport.initialBpm, 120);
  assert.deepEqual(overview.harmony.initialKey, { root: 9, scale: 'minor' });

  await call('project_batch_edit', { operations: [
    { command: 'setChannelStrip', params: { trackId: piano, pan: 0.1 } },
  ] });
  const projectPath = join(directory, 'project.json');
  await call('project_manage', { action: 'save', path: projectPath });
  const loaded = await call('project_manage', { action: 'load', path: projectPath });
  assert.equal(loaded.tracks.length, 3);

  const midiPath = join(directory, 'mix.mid');
  await call('audio_export', { outputPath: midiPath, format: 'midi', startBar: 2, endBar: 3 });
  const midi = await readFile(midiPath);
  assert.equal(midi.toString('ascii', 0, 4), 'MThd');
  assert.equal(midi.readUInt16BE(10), 4);
  assert.equal(midi.readUInt16BE(12), 960);
  assert.ok(midi.includes(Buffer.from([0x99, 36, 92])));
  assert.ok(midi.includes(Buffer.from([0xb1, 64, 0])));

  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  await t.test('render and analyze, apply EQ and mastering, A/B compare, then export WAV', async audio => {
    let before;
    try {
      before = await call('audio_analyze_mix', { includeStems: true });
    } catch (error) {
      if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
      audio.skip(error.message);
      return;
    }
    assert.equal(before.range.endBar, 8);
    assert.equal(before.range.sampleRate, 48000);
    assert.ok(Number.isFinite(before.master.integratedLufs));
    assert.ok(Number.isFinite(before.master.truePeakDbtp));
    assert.equal(Object.keys(before.master.bandRmsDbfs).length, 7);
    assert.deepEqual(before.stems.map(stem => stem.trackId), ids);

    await call('mixer_set_channel', { trackId: ids[1], gainDb: -9, eq: {
      enabled: true, bands: [{ type: 'highpass', freqHz: 120, q: 0.707, gainDb: 0 }],
    } });
    await call('master_set_chain', {
      gainDb: -8, maximizer: { enabled: true, thresholdDb: -4, ceilingDbtp: -1, releaseMs: 100 },
    });
    const ab = await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
    assert.ok(Math.abs(ab.delta.integratedLufs) > 1);
    assert.equal(ab.delta.integratedLufs, ab.current.master.integratedLufs - ab.baseline.master.integratedLufs);
    assert.equal(Object.keys(ab.delta.bandRmsDbfs).length, 7);
    assert.ok(Object.values(ab.delta.bandRmsDbfs).every(Number.isFinite));

    const outputPath = join(directory, 'mix.wav');
    const exported = await call('audio_export', { outputPath, format: 'wav24_48k' });
    const wav = await readFile(outputPath);
    assert.equal(exported.bytes, wav.length);
    assertWav(wav, { bits: 24 });
    assert.ok(wav.length >= 16 * 48000 * 2 * 3 + 44);
  });

  await t.test('write the other audio formats and a stem archive', async audio => {
    for (const [format, filename] of [
      ['wav16', 'pcm.wav'], ['wav32f', 'float.wav'], ['flac24', 'mix.flac'], ['mp3', 'mix.mp3'],
    ]) {
      const outputPath = join(directory, filename);
      try {
        await call('audio_export', { outputPath, format, startBar: 1, endBar: 1 });
      } catch (error) {
        if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
        audio.skip(error.message);
        return;
      }
      const bytes = await readFile(outputPath);
      if (format === 'wav16') assertWav(bytes, { bits: 16, rate: 44100 });
      if (format === 'wav32f') assertWav(bytes, { bits: 32, encoding: 3, rate: 44100 });
      if (format === 'flac24') {
        assert.equal(bytes.toString('ascii', 0, 4), 'fLaC');
        assert.equal(bytes.readUInt32BE(18) >>> 12, 48000);
        assert.equal(((bytes.readUInt16BE(20) >>> 4) & 31) + 1, 24);
      }
      if (format === 'mp3') {
        assert.equal(bytes[0], 0xff);
        assert.equal(bytes[1] & 0xe0, 0xe0);
      }
    }
    const outputPath = join(directory, 'stems.zip');
    const metadata = await call('audio_export', {
      outputPath, format: 'wav16', stems: true, startBar: 1, endBar: 1,
    });
    assert.deepEqual(metadata.stems.map(stem => stem.trackId), ids);
    const zip = await readFile(outputPath);
    const end = zip.length - 22;
    assert.equal(zip.readUInt32LE(end), 0x06054b50);
    assert.equal(zip.readUInt16LE(end + 10), 3);
    let offset = 0;
    for (const name of ['1_Drums.wav', '2_Bass.wav', '3_Piano.wav']) {
      assert.equal(zip.readUInt32LE(offset), 0x04034b50);
      const size = zip.readUInt32LE(offset + 18);
      const nameLength = zip.readUInt16LE(offset + 26);
      const data = offset + 30 + nameLength;
      assert.equal(zip.toString('utf8', offset + 30, data), name);
      assertWav(zip.subarray(data, data + size), { bits: 16, rate: 44100 });
      offset = data + size;
    }
    assert.equal(offset, zip.readUInt32LE(end + 16));
  });

  const restored = await call('project_manage', { action: 'restore', snapshotId });
  assert.equal(restored.tracks[1].channel.gainDb, 0);
  assert.ok((await readdir(directory)).every(name => !name.endsWith('.tmp')));
});

test('M3: MCP saves, restores, analyzes and exports an eight-bar mix with bundled assets', { timeout: 120000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-daw-m3-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { call } = startClient(t);
  await call('project_manage', { action: 'create', title: 'Route A sound check' });
  await call('arrangement_set_structure', { totalBars: 8, initialBpm: 120 });
  const { sounds: [kit] } = await call('catalog_search_sounds', { kind: 'drum', query: 'sfz-acoustic-kit' });
  const { sounds: [synth] } = await call('catalog_search_sounds', { kind: 'instrument', query: 'wasm-fm-keys' });
  const { sounds: [room] } = await call('catalog_search_sounds', { kind: 'ir', query: 'openair-patrington' });
  const { trackId: drumId } = await call('track_configure', {
    action: 'add', kind: kit.trackKind, name: 'Acoustic Kit', role: 'drums', instrument: { patchId: kit.patchId },
  });
  const { trackId: fmId } = await call('track_configure', {
    action: 'add', name: 'FM Keys', role: 'harmony', instrument: { patchId: synth.patchId, params: { ratio: 3 } },
  });
  const { busId } = await call('bus_configure', {
    kind: 'aux', name: 'Patrington', gainDb: -10,
    inserts: [{ id: 'room', type: 'reverb', enabled: true, preset: room.patchId }],
  });
  await call('mixer_set_channel', { trackId: drumId, gainDb: -5, sends: [{ busId, gainDb: -12 }] });
  await call('mixer_set_channel', { trackId: fmId, gainDb: -8, sends: [{ busId, gainDb: -6 }] });
  await call('clip_write', {
    trackId: drumId, startBar: 1, endBar: 8,
    notes: Array.from({ length: 8 }, (_, bar) => [36, 38, 46, 42].map((pitch, beat) => ({
      bar: bar + 1, beat: beat + 1, pitch, durationBeats: 0.25, velocity: [98, 85, 58, 75][beat],
    }))).flat(),
  });
  await call('clip_write', {
    trackId: fmId, startBar: 1, endBar: 8,
    notes: Array.from({ length: 8 }, (_, bar) => [60, 64, 67].map(pitch => ({
      bar: bar + 1, beat: 1, pitch: pitch + [0, -3, 2, -5][bar % 4], durationBeats: 2, velocity: 82,
    }))).flat(),
  });
  const path = join(directory, 'sound-check.json');
  await call('project_manage', { action: 'save', path });
  await call('project_manage', { action: 'create' });
  const restored = await call('project_manage', { action: 'load', path });
  assert.equal(restored.transport.totalBars, 8);
  assert.deepEqual(restored.tracks.map(track => track.instrument.patchId), [kit.patchId, synth.patchId]);
  assert.equal(restored.tracks[1].instrument.params.ratio, 3);
  assert.equal(restored.buses[0].inserts[0].preset, room.patchId);

  let report;
  try {
    report = await call('audio_analyze_mix', { includeStems: true });
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    t.skip(error.message);
    return;
  }
  assert.equal(report.range.endBar, 8);
  assert.ok(report.range.durationSec > 16);
  assert.equal(Object.keys(report.master.bandRmsDbfs).length, 7);
  assert.ok(Number.isFinite(report.master.integratedLufs));
  assert.deepEqual(report.stems.map(stem => stem.trackId), [drumId, fmId]);
  assert.ok(report.stems.every(stem => Number.isFinite(stem.integratedLufs)));

  const outputPath = join(directory, 'master.wav');
  await call('audio_export', { outputPath, format: 'wav24_48k' });
  assertWav(await readFile(outputPath), { bits: 24 });
  const stemPath = join(directory, 'stems.zip');
  const exported = await call('audio_export', { outputPath: stemPath, format: 'wav24_48k', stems: true });
  assert.deepEqual(exported.stems.map(stem => stem.trackId), [drumId, fmId]);
  const zip = await readFile(stemPath);
  let offset = 0;
  for (const name of ['1_Acoustic Kit.wav', '2_FM Keys.wav']) {
    assert.equal(zip.readUInt32LE(offset), 0x04034b50);
    const size = zip.readUInt32LE(offset + 18);
    const data = offset + 30 + zip.readUInt16LE(offset + 26);
    assert.equal(zip.toString('utf8', offset + 30, data), name);
    assertWav(zip.subarray(data, data + size), { bits: 24 });
    offset = data + size;
  }
  assert.equal(zip.readUInt16LE(zip.length - 12), 2);
});

test('M5A-2: MCP analyzes and exports the five-instrument ensemble as 24-bit WAV and stems', { timeout: 120000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-daw-ensemble-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { call } = startClient(t);
  await call('project_manage', { action: 'create', title: 'Multisample ensemble' });
  await call('arrangement_set_structure', { totalBars: 2, initialBpm: 120 });
  const { busId } = await call('bus_configure', {
    kind: 'aux', name: 'Room', gainDb: -10,
    inserts: [{ id: 'room', type: 'reverb', enabled: true, preset: 'openair-patrington' }],
  });
  const part = [
    ['sfz-acoustic-kit', 'Kit', 'drum', [36, 38, 42, 38], 0.3, 'transient-shaper'],
    ['sfz-electric-bass', 'Bass', 'instrument', [28, 28, 40, 50], 0.85, 'vca-compressor'],
    ['sfz-grand-piano', 'Piano', 'instrument', [60, 60], 0.85, 'dynamic-eq'],
    ['sfz-strings-ensemble', 'Strings', 'instrument', [55], 8],
    ['wasm-fm-keys', 'FM', 'instrument', [72, 67, 64, 60], 0.75],
  ];
  const trackIds = [];
  for (const [patchId, name, kind, pitches, durationBeats, effect] of part) {
    const { sounds: [sound] } = await call('catalog_search_sounds', { query: patchId, kind });
    assert.equal(sound.patchId, patchId);
    const { trackId } = await call('track_configure', {
      action: 'add', kind: 'instrument', name, instrument: { patchId },
    });
    trackIds.push(trackId);
    await call('mixer_set_channel', {
      trackId, gainDb: -9, sends: [{ busId, gainDb: -18 }],
      ...(effect && { inserts: [{ id: 'insert', enabled: true, type: effect }] }),
    });
    await call('clip_write', {
      trackId, startBar: 1, endBar: 2,
      notes: pitches.map((pitch, i) => ({
        bar: 1, beat: i + 1, pitch, durationBeats, velocity: name === 'Piano' ? [48, 110][i] : 90,
      })),
    });
  }
  let report;
  try {
    report = await call('audio_analyze_mix', { includeStems: true });
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    return t.skip(error.message);
  }
  assert.deepEqual(report.stems.map(stem => stem.trackId), trackIds);
  assert.ok(Number.isFinite(report.master.integratedLufs));
  assert.ok(report.stems.every(stem => Number.isFinite(stem.integratedLufs)));
  const outputPath = join(directory, 'master.wav');
  await call('audio_export', { outputPath, format: 'wav24_48k' });
  assertWav(await readFile(outputPath), { bits: 24 });
  const stemPath = join(directory, 'stems.zip');
  const result = await call('audio_export', { outputPath: stemPath, format: 'wav24_48k', stems: true });
  assert.deepEqual(result.stems.map(stem => stem.trackId), trackIds);
  const zip = await readFile(stemPath);
  let offset = 0;
  const stems = new Map();
  for (const [, name] of part) {
    assert.equal(zip.readUInt32LE(offset), 0x04034b50);
    const length = zip.readUInt32LE(offset + 18);
    const start = offset + 30 + zip.readUInt16LE(offset + 26);
    const wav = zip.subarray(start, start + length);
    assertWav(wav, { bits: 24 });
    stems.set(name, wav);
    offset = start + length;
  }
  const window = (name, from, to) => stems.get(name).subarray(44 + 6 * 48000 * from, 44 + 6 * 48000 * to);
  assert.notDeepEqual(window('Bass', 0.025, 0.12), window('Bass', 0.525, 0.62));
  assert.notDeepEqual(window('Piano', 0.025, 0.12), window('Piano', 0.525, 0.62));
  for (const start of [0.25, 1.35, 2.45, 3.55]) {
    const data = window('Strings', start, start + 0.10);
    let sum = 0;
    for (let offset = 0; offset + 6 <= data.length; offset += 6) sum += (data.readIntLE(offset, 3) / 8388608) ** 2;
    assert.ok(Math.sqrt(sum / (data.length / 6)) > 0.003, 'Strings must sustain at ' + start + ' s');
  }
});

test('group DSP acts on the sum before the fader and leaves individual stems intact', { timeout: 60000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-group-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { call } = startClient(t);
  await call('project_manage', { action: 'create' });
  const { busId } = await call('bus_configure', { kind: 'group', name: 'Drum Bus' });
  for (const pitch of [36, 38]) {
    const { trackId } = await call('track_configure', {
      action: 'add', outputBusId: busId, instrument: { patchId: 'sfz-acoustic-kit' },
    });
    await call('clip_write', { trackId, startBar: 1, endBar: 1,
      notes: [1, 2, 3, 4].map(beat => ({ bar: 1, beat, pitch, velocity: 116, durationBeats: 0.3 })) });
  }
  const analyze = () => call('audio_analyze_mix', { includeStems: true, includeMasking: true });
  let dry;
  try {
    dry = await analyze();
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    return t.skip(error.message);
  }
  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  const inserts = [{ id: 'glue', type: 'vca-compressor', enabled: true,
    params: { thresholdDb: -32, ratio: 6, attackMs: 0.1, makeupDb: 0 } }];
  await call('bus_configure', { busId, inserts });
  const { delta } = await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
  assert.ok(delta.samplePeakDbfs < -1 && delta.integratedLufs < -1 && delta.crestFactorDb < 0, JSON.stringify(delta));
  const path = join(directory, 'bus.muse.json');
  await call('project_manage', { action: 'save', path });
  await call('project_manage', { action: 'load', path });
  assert.deepEqual(JSON.parse(await readFile(path)).buses[0].inserts, inserts);
  await call('bus_configure', { busId, gainDb: -5, pan: 0.3 });
  const wet = await analyze();
  // Independent Chromium renders can differ by a few floating-point ULPs.
  function compare(actual, expected) {
    if (typeof expected === 'number') assert.ok(Math.abs(actual - expected) < 0.001);
    else if (expected && typeof expected === 'object') {
      assert.deepEqual(Object.keys(actual), Object.keys(expected));
      for (const key of Object.keys(expected)) compare(actual[key], expected[key]);
    } else assert.equal(actual, expected);
  }
  compare(wet.stems, dry.stems);
  compare(wet.masking, dry.masking);
});

test('section analysis clips bars at tempo changes and excludes post-roll', async t => {
  const { call } = startClient(t);
  await call('project_manage', { action: 'create' });
  await call('arrangement_set_structure', { totalBars: 4, initialBpm: 120,
    tempoMap: [{ tick: 7680, bpm: 96, curve: 'step' }],
    sections: [{ id: 'a', name: 'A', startBar: 1, endBar: 2 }, { id: 'b', name: 'B', startBar: 3, endBar: 4 }] });
  const { trackId } = await call('track_configure', { action: 'add', instrument: { patchId: 'basic-sine' } });
  await call('clip_write', { trackId, startBar: 1, endBar: 4, notes: [
    { bar: 2, pitch: 60, velocity: 40, durationBeats: 3 }, { bar: 3, pitch: 69, velocity: 120, durationBeats: 3 },
  ] });
  const options = { startBar: 2, endBar: 3, includeStems: false };
  let report;
  try {
    report = await call('audio_analyze_mix', { ...options, includeSections: true });
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    return t.skip(error.message);
  }
  assert.deepEqual(report.sections.map(s => [s.id, s.startBar, s.endBar, s.durationSec]), [['a', 2, 2, 2], ['b', 3, 3, 2.5]]);
  assert.ok(report.sections[1].integratedLufs > report.sections[0].integratedLufs + 4);
  assert.ok(report.sections.every(s => Object.keys(s.bandRmsDbfs).length === 7 && s.shortTermMaxLufs === null));
  assert.ok(Number.isFinite(report.master.lraLu));
  assert.equal((await call('audio_analyze_mix', options)).sections, undefined);
  await call('arrangement_set_structure', { sections: [] });
  assert.deepEqual((await call('audio_analyze_mix', { ...options, includeSections: true })).sections, []);
});

test('M8-3: MCP renders six acoustic patches, repeatable guitar takes and sustained brass layers', { timeout: 120000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-acoustic-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { call } = startClient(t);
  await call('project_manage', { action: 'create' });
  await call('arrangement_set_structure', { totalBars: 4, initialBpm: 120 });
  const patches = ['acoustic-guitar', 'brass-ensemble', 'acoustic-kit', 'electric-bass', 'grand-piano', 'strings-ensemble'];
  for (const [i, name] of patches.entries()) {
    const { trackId } = await call('track_configure', { action: 'add', name, kind: 'instrument',
      instrument: { patchId: 'sfz-' + name } });
    const notes = i === 0 ? [48, 110, 110, 110].map((velocity, beat) =>
      ({ tick: 960 * beat, duration: 365, pitch: 61, velocity })) :
      i === 1 ? [{ tick: 0, duration: 1920, pitch: 60, velocity: 48 },
        { tick: 3840, duration: 10800, pitch: 60, velocity: 110 }] :
      [{ tick: 0, duration: 960, pitch: [36, 40, 60, 55][i - 2], velocity: 95 }];
    await call('clip_write', { trackId, startBar: 1, endBar: 4, notes });
  }
  let report;
  try {
    report = await call('audio_analyze_mix', { includeStems: true });
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    return t.skip(error.message);
  }
  assert.equal(report.stems.length, 6);
  assert.ok(report.stems.every(s => Number.isFinite(s.integratedLufs)));
  const outputPath = join(dir, 'all.wav');
  await call('audio_export', { outputPath, format: 'wav24_48k' });
  assertWav(await readFile(outputPath), { bits: 24 });
  const render = async () => {
    const outputPath = join(dir, 'stems.zip');
    await call('audio_export', { outputPath, format: 'wav24_48k', stems: true });
    return [...readStemArchive(await readFile(outputPath)).values()];
  };
  const [guitar, brass] = await render();
  function samples(wav, time) {
    return Float32Array.from({ length: 7200 }, (_, i) =>
      wav.readIntLE(44 + 6 * (Math.round(time * 48000) + i), 3) / 8388608);
  }
  const energy = x => x.reduce((sum, v) => sum + v * v, 0) / x.length;
  const take = (wav, i) => samples(wav, i * 0.5 + 0.01);
  assert.ok(energy(take(guitar, 1)) > energy(take(guitar, 0)));
  const distance = (x, y) => energy(x.map((v, i) => v - y[i])) / energy(x);
  assert.ok(distance(take(guitar, 1), take(guitar, 2)) > 0.1);
  assert.ok(distance(take(guitar, 1), take(guitar, 3)) < 1e-6);
  assert.ok(distance(take(guitar, 1), take((await render())[0], 1)) < 1e-6);
  const brightness = x => energy(x.map((v, i) => v - (x[i - 1] ?? v))) / energy(x);
  assert.ok(brightness(samples(brass, 2.4)) > brightness(samples(brass, 0.4)));
  for (const time of [2.2, 3.9, 5.1, 6.4, 7.2]) assert.ok(energy(samples(brass, time)) > 1e-6);
});

test('audio_clip_write streams WAV and FLAC, measures overlap and syncs portable timeline clips', { timeout: 90000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-clips-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createDevServer();
  let uploads = 0;
  server.on('request', req => { if (req.method === 'PUT' && req.url.startsWith('/__muse_sync/assets/')) uploads++; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(() => server.close());
  const { call } = startClient(t, { MUSE_DEV_SERVER_URL: base });
  await call('project_manage', { action: 'create' });
  await call('arrangement_set_structure', { totalBars: 4, initialBpm: 120 });
  const { trackId } = await call('track_configure', { action: 'add', kind: 'audio', name: 'Vocal' });
  const path = join(dir, 'voice.wav');
  const projectPath = join(dir, 'song.muse.json');
  const write = { trackId, startBar: 3, beat: 2, path, audioOffsetSec: 0.25, gainDb: -6, fadeInSec: 0.2, fadeOutSec: 0.2 };
  await writeFile(path, Buffer.alloc(80));
  await assert.rejects(call('audio_clip_write', write), /Invalid/);
  const bytes = Buffer.alloc(44 + 48000 * 4 * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(2, 22);
  bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(192000, 28); bytes.writeUInt16LE(4, 32);
  bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 12000; i < 96000; i++) {
    const v = Math.round(12000 * Math.sin(2 * Math.PI * i / 48));
    bytes.writeInt16LE(v, 44 + i * 4); bytes.writeInt16LE(v, 46 + i * 4);
  }
  await writeFile(path, bytes);
  const clip = await call('audio_clip_write', write);
  assert.equal(clip.startTick, 8640);
  assert.equal(clip.durationTicks, 3360);
  const { tracks } = await call('project_get_overview', { includeBarSummary: true });
  assert.deepEqual(tracks[0].barSummary.map(s => s.audioClipCount ?? 0), [0, 0, 1, 1]);
  const { trackId: synth } = await call('track_configure', { action: 'add', name: 'Tone',
    instrument: { patchId: 'wasm-fm-keys', params: { modulationIndex: 0, releaseMs: 15 } } });
  await call('clip_write', { trackId: synth, startBar: 3, endBar: 3,
    notes: [{ tick: 8640, duration: 2300, pitch: 83, velocity: 115 }] });
  await call('project_manage', { action: 'save', path: projectPath });
  const json = await readFile(projectPath, 'utf8');
  const project = validateProjectV2(JSON.parse(json));
  assert.match(project.assets[clip.assetId].uri, /^muse-asset:\/\/[a-f0-9]{64}\.wav$/);
  assert.ok(!json.includes('voice.wav') && !json.includes('base64') && !json.includes('muse-clips-'));
  await call('project_manage', { action: 'load', path: projectPath });
  let browser;
  try { browser = await launchChromium(); } catch (error) {
    if (!(error instanceof BrowserUnavailableError) || process.env.CI_REQUIRE_BROWSER === '1') throw error;
    return t.skip(error.message);
  }
  t.after(() => browser.close());
  const report = await call('audio_analyze_mix', { includeMasking: true, includeStems: true });
  assert.ok(report.masking.findings.some(f => f.lowHz <= 1000 && f.highHz > 1000 &&
    f.tracks.some(t => t.trackId === trackId) && f.tracks.some(t => t.trackId === synth)));
  const outputPath = join(dir, 'clips.zip');
  await call('audio_export', { outputPath, format: 'wav24_48k', stems: true });
  const [wav] = readStemArchive(await readFile(outputPath)).values();
  const peak = time => Math.max(...Array.from({ length: 480 }, (_, i) =>
    Math.abs(wav.readIntLE(44 + 6 * (Math.round(time * 48000) + i), 3) / 8388608)));
  assert.equal(peak(4.4), 0);
  assert.ok(peak(4.55) > 0 && peak(4.55) < peak(5) / 2);
  assert.ok(peak(6.2) < peak(5) / 2 && peak(6.2) > 0);
  assert.equal(peak(6.4), 0);
  await call('mixer_set_channel', { trackId: synth, sidechain: {
    enabled: true, sourceTrackId: trackId, depthPct: 95, releaseMs: 800,
  } });
  const ducked = await call('audio_analyze_mix', { includeStems: true });
  assert.ok(ducked.stems[1].integratedLufs < report.stems[1].integratedLufs - 0.5);
  const flac = join(dir, 'mix.flac');
  await call('audio_export', { outputPath: flac, format: 'flac24' });
  await call('audio_clip_write', { ...write, path: flac, mode: 'merge', audioOffsetSec: 4.5, durationBeats: 2 });
  assert.ok(Number.isFinite((await call('audio_analyze_mix', { startBar: 3, endBar: 3 })).master.integratedLufs));
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    window.starts = [];
    AudioBufferSourceNode.prototype.start = function(...args){
      if (this.context instanceof AudioContext) window.starts.push(args[1]);
      return start.apply(this, args);
    };
  });
  await Promise.all([page.waitForResponse(base + '/__muse_sync/events'), page.goto(base + '/index.html')]);
  await call('browser_preview_sync', { seekBar: 3 });
  await page.waitForFunction(() => window.__MUSE_DAW__.getState().tracks.some(t => t.name === 'Vocal'));
  await page.click('#btnPlay');
  await page.waitForFunction(() => window.starts.includes(0.25) && window.starts.includes(4.5));
  await page.click('#btnPlay');
  await call('browser_preview_sync', { play: false });
  assert.equal(uploads, 2);
  await page.click('#btnExport');
  await page.click('#btnConfirmAudioExport');
  await page.waitForFunction(() => !document.getElementById('btnConfirmAudioExport').disabled);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btnConfirmAudioExport')]);
  assertWav(await readFile(await download.path()), { bits: 16, rate: 44100 });
});

test('master_set_chain bypass is bit-transparent and eight bands filter the master only', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-master-eq-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { call } = startClient(t);
  await call('project_manage', { action: 'create' });
  const { trackId } = await call('track_configure', { action: 'add', name: 'Bass',
    instrument: { patchId: 'wasm-fm-keys', params: { modulationIndex: 0 } } });
  await call('clip_write', { trackId, startBar: 1, endBar: 1,
    notes: [{ tick: 0, pitch: 40, duration: 3600, velocity: 100 }] });
  const measure = () => call('audio_analyze_mix', { includeStems: true });
  let dry;
  try { dry = await measure(); } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    return t.skip(error.message);
  }
  const outputPath = join(dir, 'master.wav');
  const render = async () => {
    await call('audio_export', { outputPath, format: 'wav24_48k' });
    return readFile(outputPath);
  };
  const original = await render();
  const bands = Array.from({ length: 8 }, (_, i) => ({
    type: i ? 'peaking' : 'highpass', freqHz: i ? i * 1000 : 150, gainDb: i ? 1 : 0, q: 0.707,
  }));
  await call('master_set_chain', { eq: { enabled: false, bands } });
  assert.ok(original.equals(await render()));
  await assert.rejects(call('master_set_chain', { eq: { enabled: true, bands: [...bands, bands[0]] } }));
  await call('master_set_chain', { eq: { enabled: true, bands } });
  const wet = await measure();
  assert.ok(wet.master.bandRmsDbfs.bass_60_150 < dry.master.bandRmsDbfs.bass_60_150 - 8);
  assert.deepEqual(wet.stems, dry.stems);
});

test('automation_write drives group bus, aux reverb, and master volume across bars', async t => {
  const { call } = startClient(t);
  await call('project_manage', { action: 'create', title: 'Automation Test' });
  await call('arrangement_set_structure', { totalBars: 2, initialBpm: 120 });
  const { busId: groupId } = await call('bus_configure', { kind: 'group', name: 'Synth Bus', gainDb: 0 });
  await call('bus_configure', { busId: 'reverb', kind: 'aux', name: 'Room', gainDb: 0,
    inserts: [{ id: 'room', type: 'reverb', enabled: true, params: { reverbPreset: 'hall' } }] });
  const { trackId } = await call('track_configure', { action: 'add', name: 'Lead',
    outputBusId: groupId, instrument: { patchId: 'basic-sine' } });
  await call('mixer_set_channel', { trackId, gainDb: 0, sends: [{ busId: 'reverb', gainDb: 0 }] });
  await call('clip_write', { trackId, startBar: 1, endBar: 2, notes: [
    { bar: 1, beat: 1, durationBeats: 3.5, pitch: 69, velocity: 100 },
    { bar: 2, beat: 1, durationBeats: 3.5, pitch: 69, velocity: 100 },
  ] });
  await call('automation_write', { targetId: groupId, param: 'vol', points: [
    { tick: 0, value: 1, interp: 'step' }, { tick: 3840, value: 0.25, interp: 'step' },
  ] });
  await call('automation_write', { targetId: 'reverb', param: 'vol', points: [
    { tick: 0, value: 0, interp: 'step' }, { tick: 3840, value: 1, interp: 'step' },
  ] });
  await call('automation_write', { targetId: 'master', param: 'vol', points: [
    { tick: 0, value: 1, interp: 'step' }, { tick: 3840, value: 0.5, interp: 'step' },
  ] });
  let bar1, bar2;
  try {
    bar1 = await call('audio_analyze_mix', { startBar: 1, endBar: 1, includeStems: false });
    bar2 = await call('audio_analyze_mix', { startBar: 2, endBar: 2, includeStems: false });
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    return t.skip(error.message);
  }
  // Group drops by -12 dB and master drops by -6 dB in bar 2 even with reverb active.
  assert.ok(bar1.master.integratedLufs - bar2.master.integratedLufs > 8,
    `Expected bar2 quieter than bar1: bar1=${bar1.master.integratedLufs}, bar2=${bar2.master.integratedLufs}`);
});

test('M/S Side highpass filters side energy while preserving center on track and master EQ, and exports dithered wav16', async t => {
  const { call } = startClient(t);
  const dir = await mkdtemp(join(tmpdir(), 'muse-daw-ms-eq-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stereoPath = join(dir, 'ms-test.wav');
  const sr = 48000;
  const frames = sr * 2;
  const wav = new DataView(new ArrayBuffer(44 + frames * 4));
  'RIFF'.split('').forEach((c, i) => wav.setUint8(i, c.charCodeAt(0)));
  wav.setUint32(4, 36 + frames * 4, true);
  'WAVEfmt '.split('').forEach((c, i) => wav.setUint8(8 + i, c.charCodeAt(0)));
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 2, true);
  wav.setUint32(24, sr, true);
  wav.setUint32(28, sr * 4, true);
  wav.setUint16(32, 4, true);
  wav.setUint16(34, 16, true);
  'data'.split('').forEach((c, i) => wav.setUint8(36 + i, c.charCodeAt(0)));
  wav.setUint32(40, frames * 4, true);
  for (let i = 0; i < frames; i++) {
    const mid = 0.25 * Math.sin(2 * Math.PI * 100 * i / sr);
    const side = 0.25 * Math.sin(2 * Math.PI * 150 * i / sr);
    wav.setInt16(44 + i * 4, Math.round((mid + side) * 32767), true);
    wav.setInt16(46 + i * 4, Math.round((mid - side) * 32767), true);
  }
  await writeFile(stereoPath, new Uint8Array(wav.buffer));

  await call('project_manage', { action: 'create', title: 'MS EQ Test' });
  await call('arrangement_set_structure', { totalBars: 1, initialBpm: 120 });
  const { trackId: audioId } = await call('track_configure', { action: 'add', kind: 'audio', name: 'Stereo Audio' });
  await call('audio_clip_write', { trackId: audioId, path: stereoPath, startBar: 1 });

  let dry;
  try {
    dry = await call('audio_analyze_mix', { startBar: 1, endBar: 1, includeStems: false });
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    return t.skip(error.message);
  }
  assert.ok(dry.master.stereo.lowBandSideDbfs > -25, `Expected strong low side energy: ${dry.master.stereo.lowBandSideDbfs}`);
  assert.ok(Math.abs(dry.master.stereo.phaseCorrelation) < 0.2, `Expected orthogonal mid/side correlation: ${dry.master.stereo.phaseCorrelation}`);

  const sideHpf = [{ type: 'highpass', freqHz: 600, q: 0.707, gainDb: 0, channel: 'side' }];
  await call('mixer_set_channel', { trackId: audioId, eq: { enabled: true, bands: sideHpf } });
  const trackWet = await call('audio_analyze_mix', { startBar: 1, endBar: 1, includeStems: false });
  assert.ok(trackWet.master.stereo.lowBandSideDbfs < dry.master.stereo.lowBandSideDbfs - 20,
    `Track Side HPF should strip side energy: ${trackWet.master.stereo.lowBandSideDbfs}`);
  assert.ok(trackWet.master.stereo.phaseCorrelation > 0.98, `Center mono should dominate: ${trackWet.master.stereo.phaseCorrelation}`);
  assert.ok(trackWet.master.integratedLufs > dry.master.integratedLufs - 6, 'Center Mid fundamental must survive Side HPF');

  await call('mixer_set_channel', { trackId: audioId, eq: { enabled: false, bands: [] } });
  await call('master_set_chain', { eq: { enabled: true, bands: sideHpf } });
  const masterWet = await call('audio_analyze_mix', { startBar: 1, endBar: 1, includeStems: false });
  assert.ok(masterWet.master.stereo.lowBandSideDbfs < dry.master.stereo.lowBandSideDbfs - 20,
    `Master Side HPF should strip side energy: ${masterWet.master.stereo.lowBandSideDbfs}`);
  assert.ok(masterWet.master.stereo.phaseCorrelation > 0.98);
  assert.ok(masterWet.master.integratedLufs > dry.master.integratedLufs - 6);

  const exportPath = join(dir, 'dither.wav');
  const exp = await call('audio_export', { outputPath: exportPath, format: 'wav16', dither: true, startBar: 1, endBar: 1 });
  assert.ok(exp.bytes > 44);
});

test('audio_compare_reference matches loudness-normalized FLAC/WAV spectra and sfz-acoustic-kit balances individual drum pieces', { timeout: 120000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-ref-kit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { call } = startClient(t);

  await call('project_manage', { action: 'create', title: 'Kit Mix & Reference Test' });
  await call('arrangement_set_structure', { totalBars: 2, initialBpm: 120 });
  const { trackId: drumId } = await call('track_configure', {
    action: 'add', kind: 'instrument', name: 'Kit', role: 'drums',
    instrument: { patchId: 'sfz-acoustic-kit' },
  });
  // Bar 1: Kick only (pitch 36). Bar 2: Closed Hi-Hat only (pitch 42).
  await call('clip_write', {
    trackId: drumId, startBar: 1, endBar: 2,
    notes: [
      { bar: 1, beat: 1, pitch: 36, durationBeats: 0.5, velocity: 110 },
      { bar: 1, beat: 3, pitch: 36, durationBeats: 0.5, velocity: 110 },
      { bar: 2, beat: 1, pitch: 42, durationBeats: 0.25, velocity: 105 },
      { bar: 2, beat: 2, pitch: 42, durationBeats: 0.25, velocity: 105 },
      { bar: 2, beat: 3, pitch: 42, durationBeats: 0.25, velocity: 105 },
      { bar: 2, beat: 4, pitch: 42, durationBeats: 0.25, velocity: 105 },
    ],
  });

  let kickDry, hatDry;
  try {
    kickDry = await call('audio_analyze_mix', { startBar: 1, endBar: 1, includeStems: false });
    hatDry = await call('audio_analyze_mix', { startBar: 2, endBar: 2, includeStems: false });
  } catch (error) {
    if (process.env.CI_REQUIRE_BROWSER === '1' || !error.message.startsWith('Chromium is unavailable.')) throw error;
    return t.skip(error.message);
  }

  // Boost kick by +4 dB at center, attenuate closed-hihat by -4 dB and pan hard right (+0.85).
  await call('track_configure', {
    action: 'update', trackId: drumId,
    instrument: {
      patchId: 'sfz-acoustic-kit',
      params: {
        kit: {
          kick: { gainDb: 4, pan: 0 },
          'closed-hihat': { gainDb: -4, pan: 0.85 },
        },
      },
    },
  });
  const kickMixed = await call('audio_analyze_mix', { startBar: 1, endBar: 1, includeStems: false });
  assert.ok(Math.abs((kickMixed.master.integratedLufs - kickDry.master.integratedLufs) - 4) < 0.35,
    `Kick LUFS should rise ~4 dB: before=${kickDry.master.integratedLufs}, after=${kickMixed.master.integratedLufs}`);

  const hatWavPath = join(dir, 'hat-panned.wav');
  await call('audio_export', { outputPath: hatWavPath, format: 'wav24_48k', startBar: 2, endBar: 2 });
  const hatWav = await readFile(hatWavPath);
  let leftSq = 0, rightSq = 0;
  for (let offset = 44; offset + 6 <= hatWav.length; offset += 6) {
    const l = hatWav.readIntLE(offset, 3) / 8388608;
    const r = hatWav.readIntLE(offset + 3, 3) / 8388608;
    leftSq += l * l;
    rightSq += r * r;
  }
  const panRatioDb = 10 * Math.log10(rightSq / Math.max(leftSq, 1e-20));
  assert.ok(panRatioDb > 8, `Closed hi-hat pan=0.85 should strongly favor right channel, got ${panRatioDb} dB`);
  const hatMixed = await call('audio_analyze_mix', { startBar: 2, endBar: 2, includeStems: false });
  assert.ok(hatMixed.master.integratedLufs < hatDry.master.integratedLufs - 2.5);

  // Export full mix as FLAC24 reference, attenuate master by -6 dB, and check loudness-normalized delta is ~0 dB.
  const refFlacPath = join(dir, 'reference.flac');
  await call('audio_export', { outputPath: refFlacPath, format: 'flac24' });
  await call('master_set_chain', { gainDb: -8 });
  const sameShape = await call('audio_compare_reference', { referencePath: refFlacPath });
  assert.ok(sameShape.delta.integratedLufs < -5, `Expected ~6 LU quieter mix, got ${sameShape.delta.integratedLufs}`);
  for (const [band, deltaDb] of Object.entries(sameShape.delta.normalizedBandDeltaDb)) {
    if (deltaDb !== null) {
      assert.ok(Math.abs(deltaDb) < 0.15, `Band ${band} normalized delta should stay ~0 dB under uniform gain change, got ${deltaDb}`);
    }
  }

  // Apply highshelf +8 dB on master and confirm presence/brilliance normalized delta becomes positive.
  await call('master_set_chain', {
    eq: { enabled: true, bands: [{ type: 'highshelf', freqHz: 4000, q: 0.707, gainDb: 8 }] },
  });
  const brighter = await call('audio_compare_reference', { referencePath: refFlacPath });
  assert.ok(brighter.delta.normalizedBandDeltaDb.brilliance_6k_12k > 3,
    `High-shelf boost must raise normalized brilliance delta: ${brighter.delta.normalizedBandDeltaDb.brilliance_6k_12k}`);
  const overview = await call('project_get_overview', { includeBarSummary: false });
  assert.deepEqual(overview.assets ?? {}, {});
});

test('audio sidechain ducks only the bass band at each kick inside a single audio clip', async t => {
  const { encodeWav } = await import('../src/audio/render-engine.js');
  const dir = await mkdtemp(join(tmpdir(), 'muse-duck-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { call } = startClient(t);
  await call('project_manage', { action: 'create' });
  await call('arrangement_set_structure', { totalBars: 1, initialBpm: 120 });
  async function audio(name, signal) {
    const { trackId } = await call('track_configure', { action: 'add', kind: 'audio', name });
    const samples = Float32Array.from({ length: 96000 }, (_, i) => signal(hz => Math.sin(i * Math.PI * hz / 24000), i));
    const wav = encodeWav({ sampleRate: 48000, numberOfChannels: 1, length: samples.length, getChannelData: () => samples });
    const path = join(dir, name + '.wav');
    await writeFile(path, new Uint8Array(await wav.arrayBuffer()));
    await call('audio_clip_write', { trackId, startBar: 1, path });
    return trackId;
  }
  const sourceTrackId = await audio('Kick', (s, i) => i % 24000 < 11000 ? 0.6 * s(80) : 0);
  const trackId = await audio('Bass', s => 0.2 * (s(55) + s(1500)));
  async function stem(name) {
    const outputPath = join(dir, name + '.zip');
    await call('audio_export', { outputPath, format: 'wav24_48k', stems: true });
    return [...readStemArchive(await readFile(outputPath)).values()][1];
  }
  const dry = await stem('dry');
  await call('mixer_set_channel', { trackId, sidechain: { sourceTrackId, enabled: true,
    mode: 'audio', maxFreqHz: 160, attackMs: 4, depthPct: 75, releaseMs: 45 } });
  const wet = await stem('wet');
  for (const beat of [0, 24000, 48000, 72000]) {
    const ratio = (f, offset) => tonePower(wet, f, beat + offset, 6400) / tonePower(dry, f, beat + offset, 6400);
    assert.ok(ratio(55, 3600) < 0.3 && ratio(55, 17200) > 0.85);
    assert.ok(Math.abs(10 * Math.log10(ratio(1500, 3600))) < 0.3);
  }
});

test('aux mid highpass removes bass from the tail and ping-pong echoes alternate left and right', async t => {
  const { call } = startClient(t);
  const dir = await mkdtemp(join(tmpdir(), 'muse-space-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await call('project_manage', { action: 'create' });
  await call('arrangement_set_structure', { totalBars: 1, initialBpm: 120 });
  const { trackId } = await call('track_configure', { action: 'add', instrument: { patchId: 'basic-sine' } });
  await call('clip_write', { trackId, startBar: 1, endBar: 1,
    notes: [{ tick: 0, duration: 160, pitch: 33, velocity: 100 }] });
  const exportWav = async name => {
    const outputPath = join(dir, name + '.wav');
    await call('audio_export', { outputPath, format: 'wav24_48k' });
    return readFile(outputPath);
  };
  const energy = (wav, start, channel = 0) => {
    let sum = 0;
    for (let i = start; i < start + 8000; i++) sum += wav.readIntLE(44 + 6 * i + 3 * channel, 3) ** 2;
    return sum;
  };
  await call('bus_configure', { busId: 'reverb', kind: 'aux', inserts: [
    { id: 'hall', type: 'reverb', enabled: true, params: { reverbPreset: 'hall' } }] });
  await call('mixer_set_channel', { trackId, sends: [{ busId: 'reverb', gainDb: 0 }] });
  const room = await exportWav('room');
  await call('bus_configure', { busId: 'reverb', eq: { enabled: true, bands: [
    { type: 'highpass', freqHz: 400, q: 0.707, gainDb: 0, channel: 'mid' }] } });
  const cut = await exportWav('cut');
  assert.ok(tonePower(cut, 55, 24000, 16000) < tonePower(room, 55, 24000, 16000) * 0.2);
  await call('bus_configure', { busId: 'delay', kind: 'aux', inserts: [
    { id: 'echo', type: 'delay', enabled: true, params: { delayPingPong: true, delayDivision: 'quarter', delayFeedback: 0.4 } }] });
  await call('mixer_set_channel', { trackId, sends: [{ busId: 'delay', gainDb: 0 }] });
  const echo = await exportWav('echo');
  for (const [start, side] of [[24000, 0], [48000, 1], [72000, 0]]) {
    assert.ok(energy(echo, start, side) > 100 * energy(echo, start, 1 - side));
  }
});

test('pre-fader returns survive silence and sum with bus stems before master effects', async t => {
  const { call } = startClient(t);
  const dir = await mkdtemp(join(tmpdir(), 'muse-returns-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await call('project_manage', { action: 'create' });
  await call('master_set_chain', { gainDb: 0 });
  await call('bus_configure', { busId: 'keys', kind: 'group' });
  for (const type of ['reverb', 'delay']) await call('bus_configure', {
    busId: type, kind: 'aux', gainDb: -6, inserts: [{ id: type, type, enabled: true }],
  });
  const { trackId } = await call('track_configure', { action: 'add', outputBusId: 'keys', instrument: { patchId: 'basic-sine' } });
  await call('clip_write', { trackId, startBar: 1, endBar: 1, notes: [{ tick: 0, duration: 480, pitch: 60, velocity: 100 }] });
  const send = (preFader, gainDb) => call('mixer_set_channel', { trackId, gainDb,
    sends: ['reverb', 'delay'].map(busId => ({ busId, preFader, gainDb: 0 })) });
  async function render(name, options = {}) {
    const outputPath = join(dir, name + (options.stems ? '.zip' : '.wav'));
    await call('audio_export', { format: 'wav24_48k', outputPath, ...options });
    return readFile(outputPath);
  }
  await send(false, -120);
  assert.ok(!(await render('silent')).subarray(44).some(Boolean));
  await send(true, -120);
  assert.ok((await render('wet')).subarray(44).some(Boolean));
  await send(true, -12);
  const mix = await render('mix');
  const stems = [...readStemArchive(await render('returns', { stems: true, stemMode: 'buses', includeReturns: true })).values()];
  assert.equal(stems.length, 3);
  assert.ok(stems.every(s => s.length === mix.length && s.subarray(44).some(Boolean)));
  let error = 0;
  for (let i = 44; i < mix.length; i += 3) {
    error += ((mix.readIntLE(i, 3) - stems.reduce((sum, stem) => sum + stem.readIntLE(i, 3), 0)) / 8388608) ** 2;
  }
  assert.ok(10 * Math.log10(error / ((mix.length - 44) / 3)) < -60);
  await call('master_set_chain', { inserts: [{ id: 'glue', enabled: true, type: 'vca-compressor',
    params: { thresholdDb: -36, ratio: 8 } }] });
  assert.ok(!mix.equals(await render('compressed')));
});

test('sampler_configure plays chromatically and saves only portable audio references', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-sampler-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(() => server.close());
  const { call } = startClient(t, { MUSE_DEV_SERVER_URL: base });
  const { encodeWav } = await import('../src/audio/render-engine.js');
  const samples = Float32Array.from({ length: 14400 }, (_, i) => 0.4 * Math.sin(i * 440 * Math.PI / 24000));
  const wav = encodeWav({ sampleRate: 48000, numberOfChannels: 2, length: samples.length, getChannelData: () => samples });
  const path = join(dir, 'original.wav'), outputPath = join(dir, 'out.wav');
  await writeFile(path, new Uint8Array(await wav.arrayBuffer()));
  await call('project_manage', { action: 'create', title: 'Sampler' });
  await call('arrangement_set_structure', { totalBars: 1, initialBpm: 120 });
  const { trackId } = await call('track_configure', { action: 'add', name: 'Tone' });
  await call('sampler_configure', { trackId, zones: [{ path, rootPitch: 69, lowPitch: 60, oneShot: true }] });
  await call('clip_write', { trackId, startBar: 1, endBar: 1, notes: [69, 81].map((pitch, i) =>
    ({ tick: i * 1920, duration: 480, velocity: 100, pitch })) });
  const file = join(dir, 'portable.muse.json');
  await call('project_manage', { action: 'save', path: file });
  const data = await readFile(file, 'utf8');
  assert.match(data, /muse-asset:\/\//);
  assert.doesNotMatch(data, /original\.wav|base64|[A-Z]:\\\\/i);
  await call('audio_export', { outputPath, format: 'wav24_48k' });
  const pcm = await readFile(outputPath);
  for (const [start, hz] of [[960, 440], [48960, 880]]) {
    assert.ok(tonePower(pcm, hz, start, 4800) > 100 * tonePower(pcm, 1320 - hz, start, 4800));
  }
  assert.ok(Number.isFinite((await call('audio_analyze_mix', {})).master.integratedLufs));
  const events = await fetch(base + '/__muse_sync/events');
  t.after(() => events.body.cancel());
  assert.ok((await call('browser_preview_sync', { play: false })).connected);
  const project = JSON.parse(data);
  const uri = project.assets[project.tracks.find(t => t.id === trackId).instrument.zones[0].assetId].uri;
  const response = await fetch(base + '/__muse_sync/assets/' + uri.split('//')[1]);
  assert.equal(response.status, 200, uri);
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(await readFile(path)));

  const zone = pitch => ({ path, lowPitch: pitch, highPitch: pitch, rootPitch: pitch, oneShot: true });
  const zones = [{ ...zone(46), group: 2, offBy: 1 },
    ...[1, 2].map(seqPosition => ({ ...zone(42), group: 1, seqPosition, seqLength: 2,
      tuneCents: seqPosition === 1 ? 1200 : 0, velTrackPct: 0 }))];
  await assert.rejects(call('sampler_configure', { trackId, zones: [{ ...zone(42), seqPosition: 2 }] }), /seqPosition/);
  await call('sampler_configure', { trackId, zones });
  await call('clip_write', { trackId, startBar: 1, endBar: 1, notes: [46, 42, 42].map((pitch, i) =>
    ({ tick: [0, 192, 960][i], duration: 96, pitch, velocity: 100 })) });
  await call('audio_export', { outputPath, format: 'wav24_48k' });
  const kit = await readFile(outputPath);
  for (const [start, hz] of [[0, 440], [5280, 880], [24480, 440]]) {
    assert.ok(tonePower(kit, hz, start, 2400) > 100 * tonePower(kit, 1320 - hz, start, 2400));
  }
});
