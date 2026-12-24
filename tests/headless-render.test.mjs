import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { HybridBackend } from '../mcp/backends/hybrid.mjs';
import { WebHeadlessBackend } from '../mcp/backends/web-headless.mjs';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { readStemArchive } from './stem-archive.mjs';
import { BrowserUnavailableError, launchChromium } from '../tools/chromium.mjs';

import { createDevServer } from '../tools/dev-server.mjs';
import { measureObjectiveAudioMetrics } from '../src/audio/analysis/diagnostics.js';
import { createEmptyProjectV2, validateProjectV2 } from '../src/core/schema-v2.js';

async function launchBrowser() {
  try {
    return await launchChromium();
  } catch (error) {
    if (!(error instanceof BrowserUnavailableError) || process.env.CI_REQUIRE_BROWSER === '1') throw error;
    return null;
  }
}

test('browser imports, stores in history and exports an IR v2 arrangement through 128 bars', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No headless Chromium/Chrome binary available in this environment');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await browser.close();
    server.close();
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  const project = createEmptyProjectV2({ title: 'Full arrangement', totalBars: 32 });
  project.meta.genre = 'jazz';
  project.master.eq = { enabled: true, bands: [{ type: 'peaking', freqHz: 320, gainDb: -2, q: 1.3 }] };
  project.meta.mixTarget = { targetLufs: -16 };
  project.assets = { recorded: { kind: 'audio', uri: './assets/instruments/sfz-demo/soft.wav' } };
  const room = { id: 'room', type: 'reverb', preset: 'fdn-room', enabled: true,
    params: { decaySec: 2.75, dampingHz: 5100, preDelayMs: 30 } };
  project.buses = [{ id: 'space', name: 'Room', kind: 'aux', gainDb: -12, pan: 0, inserts: [room] }];
  for (const [i, patchId] of ['sfz-acoustic-kit', 'sfz-grand-piano', 'wasm-fm-keys', 'audio-sample'].entries()){
    const id = 'clip-' + i;
    const audio = i === 3;
    const channel = { gainDb: -6, pan: 0, mute: false, solo: false, sends: [{ busId: 'space', gainDb: -9 }] };
    if (i === 1) channel.inserts = [{ id: 'piano-dynamics', type: 'vca-compressor', enabled: true,
      params: { thresholdDb: -26, ratio: 9 } }];
    const offset = (project.transport.totalBars - 1) * 3840 + 19;
    project.tracks.push({
      id: 'part-' + i, name: i === 1 ? 'Grand piano' : patchId, kind: audio ? 'audio' : 'instrument',
      ...(i === 1 && { role: 'harmony' }), channel,
      instrument: { patchId, ...(i === 2 && { params: { ratio: 3.5, releaseMs: 250 } }) },
      clips: [{ id, startTick: offset, durationTicks: 960, ...(audio
        ? { audioAssetId: 'recorded' }
        : { notes: [{ id: 'last-' + i, tick: 161, duration: 721, pitch: i === 0 ? 38 : 60 + i, velocity: 88 }] }) }],
    });
  }
  async function load(data = validateProjectV2(project)) {
    await page.setInputFiles('#projectFile', { name: 'arrangement.muse.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(data)) });
    await page.waitForFunction(() => /インポートしました|インポートに失敗/.test(
      document.getElementById('projectFileStatus').textContent));
    assert.match(await page.locator('#projectFileStatus').textContent(), /インポートしました/);
    assert.equal(await page.locator('#stepCount').inputValue(), String(project.transport.totalBars * 16));
  }
  async function exported(selector = '#btnProjectExportV2'){
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click(selector)]);
    return JSON.parse(await fs.readFile(await download.path(), 'utf8'));
  }
  async function verify(){
    const restored = validateProjectV2(await exported());
    assert.equal(restored.transport.totalBars, project.transport.totalBars);
    assert.deepEqual(restored.meta, project.meta);
    assert.deepEqual(restored.master.eq, project.master.eq);
    assert.deepEqual(restored.assets, project.assets);
    assert.deepEqual(restored.tracks, project.tracks);
    assert.deepEqual(restored.buses, project.buses);
  }
  await load();
  await verify();
  const v1 = await exported('#btnProjectExport');
  assert.equal(v1.stepCount, 512);
  assert.deepEqual(v1.masterEq, project.master.eq);
  assert.ok(v1.tracks[3].sample.data.startsWith('UklGR'));
  await page.click('#btnUndo');
  await page.click('#btnRedo');
  await verify();
  await load(v1);
  await verify();
  project.transport.totalBars = 128;
  for (const track of project.tracks) track.clips[0].startTick += (128 - 32) * 3840;
  await load();
  await verify();
  await page.fill('#projectName', 'IndexedDB arrangement');
  await page.click('#btnSave');
  const saved = page.locator('#projectList .load-project[data-project-name="IndexedDB arrangement"]');
  await saved.waitFor();
  await page.reload();
  assert.notEqual(await page.locator('#stepCount').inputValue(), '2048');
  await saved.click();
  await page.waitForFunction(() => document.getElementById('stepCount').value === '2048');
  await verify();
  assert.deepEqual(errors, []);
});

test('browser Route A controls affect live keys, WAV export and project history', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No headless Chromium/Chrome binary available in this environment');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await browser.close();
    server.close();
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function(node, ...args) {
      if (this.context instanceof AudioContext && node === this.context.destination && !window.museLiveEnergy) {
        const meter = this.context.createAnalyser();
        connect.call(this, meter);
        const data = new Float32Array(meter.fftSize);
        window.museLiveEnergy = () => {
          meter.getFloatTimeDomainData(data);
          return Math.sqrt(data.reduce((total, sample) => total + sample * sample, 0) / data.length);
        };
      }
      return connect.call(this, node, ...args);
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  const doc = createEmptyProjectV2({ title: 'Route A controls' });
  // A valid IR v2 aux bus can be present before its first insert is selected.
  doc.buses = [{ id: 'reverb', kind: 'aux', name: 'Space', pan: 0, gainDb: -9, mute: true }];
  doc.tracks = [{
    id: 'lead', name: 'Lead', kind: 'instrument', instrument: { patchId: 'basic-sine' },
    channel: { gainDb: -5, pan: 0, mute: false, solo: false },
    clips: [{ id: 'clip', startTick: 0, durationTicks: 3840,
      notes: [{ id: 'note', tick: 0, duration: 1920, pitch: 60, velocity: 110 }] }],
  }];
  await page.setInputFiles('#projectFile', { name: 'lead.muse.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(validateProjectV2(doc))) });
  await page.waitForFunction(() => document.querySelector('#projectFileStatus').textContent.includes('インポートしました'));
  const lead = page.locator('[data-track-type="synth"]');
  await lead.getByLabel('楽器プリセット').selectOption('sfz-grand-piano');
  await lead.locator('.pianorow .key').filter({ hasText: /^C4$/ }).click();
  await page.waitForFunction(() => window.museLiveEnergy?.() > 0.002);
  await lead.getByLabel('楽器プリセット').selectOption('wasm-fm-keys');
  await lead.locator('.fm-parameters [name=ratio]').fill('3.5');
  await lead.locator('.fm-parameters [name=ratio]').press('Tab');

  const measure = () => page.evaluate(async () => {
    const { renderProjectBuffer, measureObjectiveAudioMetrics } = window.__MUSE_DAW__;
    const buffer = await renderProjectBuffer();
    return { frames: buffer.length,
      ...measureObjectiveAudioMetrics([buffer.getChannelData(0), buffer.getChannelData(1)], buffer.sampleRate) };
  });
  const dry = await measure();
  await lead.locator('.track-inserts > summary').click();
  const vca = lead.locator('[data-route-effect="vca-compressor"]');
  await vca.getByRole('checkbox').check();
  await vca.locator('[name=thresholdDb]').fill('-50');
  await vca.locator('[name=thresholdDb]').press('Tab');
  await vca.locator('[name=ratio]').fill('12');
  await vca.locator('[name=ratio]').press('Tab');
  await lead.locator('[name=reverbSend]').fill('60');
  await page.locator('#reverbPreset').selectOption('fdn-room');
  assert.deepEqual(errors, []);
  await page.locator('#fdnRoomSettings [name=decaySec]').fill('3.5');
  await page.locator('#fdnRoomSettings [name=decaySec]').press('Tab');
  await page.locator('#reverbEnabled').check();
  const wet = await measure();
  assert.ok(Number.isFinite(dry.integratedLufs) && Number.isFinite(wet.integratedLufs));
  assert.ok(Math.abs(dry.integratedLufs - wet.integratedLufs) > 1, JSON.stringify({ dry, wet }));
  assert.ok(wet.frames > dry.frames);

  await page.click('#btnUndo');
  assert.equal(await page.locator('#reverbEnabled').isChecked(), false);
  await page.click('#btnRedo');
  assert.equal(await page.locator('#reverbEnabled').isChecked(), true);
  const [jsonDownload] = await Promise.all([page.waitForEvent('download'), page.click('#btnProjectExportV2')]);
  const saved = validateProjectV2(JSON.parse(await fs.readFile(await jsonDownload.path(), 'utf8')));
  assert.equal(saved.tracks[0].instrument.patchId, 'wasm-fm-keys');
  assert.equal(saved.tracks[0].instrument.params.ratio, 3.5);
  assert.equal(saved.tracks[0].channel.inserts.find(effect => effect.type === 'vca-compressor').params.ratio, 12);
  assert.equal(saved.buses.find(bus => bus.id === 'reverb').name, 'Space');
  assert.equal(saved.buses.find(bus => bus.kind === 'aux').inserts[0].params.decaySec, 3.5);

  await page.click('#btnExport');
  const download = page.waitForEvent('download', { timeout: 30000 });
  await page.click('#btnConfirmAudioExport');
  await page.waitForFunction(() => !document.getElementById('btnConfirmAudioExport').disabled);
  if (await page.locator('#audioExportDialog').evaluate(dialog => dialog.open)) {
    await page.click('#btnConfirmAudioExport');
  }
  const wav = await fs.readFile(await (await download).path());
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.ok(wav.subarray(44).some(value => value !== 0));
  assert.deepEqual(errors, []);
});

test('live WASM FM releases held notes and plays scheduled notes after silence', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No headless Chromium/Chrome binary available in this environment');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await browser.close();
    server.close();
  });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/tests/headless-runner.html`);
  await page.mouse.click(5, 5);
  const result = await page.evaluate(async () => {
    const { createWasmFmPatch } = await import('/src/audio/instruments/wasm-fm.js');
    const module = await WebAssembly.compileStreaming(fetch('/assets/instruments/wasm-fm-keys/fm.wasm'));
    const context = new AudioContext();
    await context.resume();
    try {
      const patch = createWasmFmPatch(module, { releaseMs: 180 });
      await patch.prepareContext(context);
      const play = patch.createPlayer(context);
      const analyser = context.createAnalyser();
      analyser.connect(context.destination);
      const data = new Float32Array(analyser.fftSize);
      const measure = () => {
        analyser.getFloatTimeDomainData(data);
        return Math.sqrt(data.reduce((sum, sample) => sum + sample * sample, 0) / data.length);
      };
      const waitUntil = async time => {
        while (context.currentTime < time) await new Promise(resolve => setTimeout(resolve, 10));
      };
      const start = context.currentTime + 0.08;
      const release = play(analyser, 60, start, null, 110);
      await waitUntil(start + 0.63);
      const held = measure();
      const releasedAt = context.currentTime;
      release();
      release();
      await waitUntil(releasedAt + 0.13);
      const fading = measure();
      await waitUntil(releasedAt + 0.38);
      const quiet = measure();
      const next = context.currentTime + 0.16;
      play(analyser, 67, next, 0.22, 110);
      await waitUntil(next - 0.06);
      const before = measure();
      await waitUntil(next + 0.13);
      const timed = measure();
      await waitUntil(next + 0.53);
      return { held, fading, quiet, before, timed, after: measure() };
    } finally {
      await context.close();
    }
  });
  assert.ok(result.held > 0.02 && result.timed > 0.02, JSON.stringify(result));
  assert.ok(result.fading > 0.003 && result.fading < result.held * 0.8, JSON.stringify(result));
  assert.equal(result.quiet, 0);
  assert.equal(result.before, 0);
  assert.equal(result.after, 0);
});

test('ES Modules app boots with 0 errors, round-trips JSON, and matches pre-split WAV golden baseline', async (t) => {
  const browser = await launchBrowser();
  if (!browser) {
    t.skip('No headless Chromium/Chrome binary available in this environment');
    return;
  }

  const baseline = JSON.parse(
    await fs.readFile(new URL('./fixtures/demo-baseline.json', import.meta.url), 'utf8')
  );

  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  t.after(async () => {
    await browser.close();
    server.close();
  });

  const page = await browser.newPage();
  const runtimeErrors = [];
  page.on('pageerror', err => runtimeErrors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error') runtimeErrors.push(msg.text());
  });

  await page.goto(`http://127.0.0.1:${port}/index.html`);
  assert.deepEqual(runtimeErrors, [], 'Page boot must produce zero console/page errors');

  // 1. Export Project JSON and verify structure matches golden baseline
  const [jsonDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#btnProjectExport'),
  ]);
  const exportedJsonPath = await jsonDownload.path();
  const exportedProject = JSON.parse(await fs.readFile(exportedJsonPath, 'utf8'));
  assert.equal(exportedProject.tracks.length, baseline.tracks);
  assert.equal(exportedProject.stepCount, baseline.stepCount);
  assert.equal(exportedProject.bpm, baseline.bpm);

  // 2. Re-import exported Project JSON and confirm clean import status
  await page.setInputFiles('#projectFile', exportedJsonPath);
  await page.waitForFunction(
    () => document.getElementById('projectFileStatus')?.textContent?.includes('インポートしました'),
    null,
    { timeout: 10000 }
  );

  // 3. Run preflight diagnosis + WAV export and compare against pre-split golden baseline
  await page.click('#btnExport');
  await page.waitForSelector('#audioExportDialog[open]');
  await page.click('#btnConfirmAudioExport');
  await page.waitForFunction(
    () => !document.getElementById('btnConfirmAudioExport').disabled,
    null,
    { timeout: 30000 }
  );
  const diagStatus = await page.textContent('#exportDiagnosisStatus');
  assert.equal(diagStatus, baseline.diagStatus);

  const stillOpen = await page.locator('#audioExportDialog').evaluate(el => el.open);
  let wavDownload;
  if (stillOpen) {
    [wavDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.click('#btnConfirmAudioExport'),
    ]);
  }
  const wavBuf = await fs.readFile(await wavDownload.path());
  assert.equal(wavBuf.length, baseline.wavBytes, 'WAV byte length must match golden baseline');

  const sampleRate = wavBuf.readUInt32LE(24);
  const bitsPerSample = wavBuf.readUInt16LE(34);
  const dataOffset = 44;
  const frames = (wavBuf.length - dataOffset) / 4;
  assert.equal(sampleRate, baseline.sampleRate);
  assert.equal(bitsPerSample, baseline.bitsPerSample);
  assert.equal(frames, baseline.frames);

  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = wavBuf.readInt16LE(dataOffset + i * 4) / 32768;
    right[i] = wavBuf.readInt16LE(dataOffset + i * 4 + 2) / 32768;
  }
  const metrics = measureObjectiveAudioMetrics([left, right], sampleRate);

  // White-noise percussion sources vary by <0.02 dB across renders; check tight parity
  assert.ok(
    Math.abs(metrics.integratedLufs - baseline.metrics.integratedLufs) < 0.1,
    `Integrated LUFS drifted: ${metrics.integratedLufs} vs ${baseline.metrics.integratedLufs}`
  );
  assert.ok(
    Math.abs(metrics.rmsDbfs - baseline.metrics.rmsDbfs) < 0.1,
    `RMS dBFS drifted: ${metrics.rmsDbfs} vs ${baseline.metrics.rmsDbfs}`
  );
  assert.ok(
    Math.abs(metrics.phaseCorrelation - baseline.metrics.phaseCorrelation) < 0.01,
    `Phase correlation drifted: ${metrics.phaseCorrelation} vs ${baseline.metrics.phaseCorrelation}`
  );
  assert.deepEqual(runtimeErrors, [], 'Export & diagnosis must produce zero runtime errors');
  await t.test('the UI-free runner renders and analyzes the exported V1 demo', async () => {
    await page.goto(`http://127.0.0.1:${port}/tests/headless-runner.html`);
    await page.waitForFunction(() => window.__MUSE_HEADLESS__);
    const demo = await page.evaluate(async project => {
      const { renderProject, analyzeProject, measureObjectiveAudioMetrics } = window.__MUSE_HEADLESS__;
      const { master, stems } = await renderProject({ project, stems: true, wavFormat: 'pcm16' });
      const wav = new DataView(await master.wav.arrayBuffer());
      const samples = measureObjectiveAudioMetrics(
        [master.buffer.getChannelData(0), master.buffer.getChannelData(1)], master.buffer.sampleRate,
      );
      const report = await analyzeProject({ project, startBar: 1, endBar: 1 });
      return {
        bytes: wav.byteLength, bits: wav.getUint16(34, true), samples, report,
        stems: stems.map(({ name, buffer, wav }) => ({
          name, channels: buffer.numberOfChannels, type: wav.type, size: wav.size,
        })),
      };
    }, exportedProject);
    assert.equal(demo.bytes, baseline.wavBytes);
    assert.equal(demo.bits, baseline.bitsPerSample);
    assert.ok(Math.abs(demo.samples.integratedLufs - baseline.metrics.integratedLufs) < 0.1);
    assert.ok(Math.abs(demo.samples.rmsDbfs - baseline.metrics.rmsDbfs) < 0.1);
    assert.equal(demo.stems.length, exportedProject.tracks.length);
    assert.ok(demo.stems.every(stem => stem.channels === 2 && stem.type === 'audio/wav' && stem.size > 44));
    assert.equal(demo.report.range.startBar, 1);
    assert.equal(demo.report.range.endBar, 1);
    assert.ok(Number.isFinite(demo.report.master.integratedLufs));
    assert.equal(demo.report.stems.length, demo.stems.length);
    assert.equal(Object.keys(demo.report.master.bandRmsDbfs).length, 7);
    assert.deepEqual(runtimeErrors, []);
  });

  await t.test('offline plugin bypass reports each failure once through an optional callback', async () => {
    const result = await page.evaluate(async () => {
      const { createTrack, renderWav, restoreProjectMix } = await import('../src/audio/render-engine.js');
      const track = createTrack('synth');
      track.notes = { '60:0': 100, '64:3': 100 };
      track.pluginInstrument = 'broken';
      const tracks = [track];
      const project = { ...restoreProjectMix({ bpm: 120, master: 0.8 }), stepCount: 4, tracks };
      const failure = new Error('Plugin voice failed');
      const plugin = { name: 'Broken voice', create(){ throw failure; } };
      const definitions = new Map([['broken', plugin]]);
      const reported = [];
      const withCallback = {
        definitions, bypassed: new Set(),
        onPluginError(plugin, error){ reported.push({ name: plugin.name, originalError: error === failure }); },
      };
      const withoutCallback = { definitions, bypassed: new Set() };
      const render = plugins => renderWav(project, tracks, 1, 'mix', null, tracks, plugins);
      const rendered = await render(withCallback);
      const renderedWithoutCallback = await render(withoutCallback);
      return {
        reported,
        bypassed: [...withCallback.bypassed],
        bypassedWithoutCallback: [...withoutCallback.bypassed],
        fallbackAudible: rendered.getChannelData(0).some(sample => Math.abs(sample) > 0.01),
        fallbackAudibleWithoutCallback: renderedWithoutCallback.getChannelData(0).some(sample => Math.abs(sample) > 0.01),
      };
    });
    assert.deepEqual(result, {
      reported: [{ name: 'Broken voice', originalError: true }],
      bypassed: ['Broken voice'],
      bypassedWithoutCallback: ['Broken voice'],
      fallbackAudible: true,
      fallbackAudibleWithoutCallback: true,
    });
    assert.deepEqual(runtimeErrors, []);
  });
});

test('UI-free headless-runner.html renders 48kHz audio via extracted DSP, PeriodicWave, and Maximizer Worklet', async (t) => {
  const browser = await launchBrowser();
  if (!browser) {
    t.skip('No headless Chromium/Chrome binary available in this environment');
    return;
  }

  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  t.after(async () => {
    await browser.close();
    server.close();
  });

  const page = await browser.newPage();
  const runtimeErrors = [];
  page.on('pageerror', err => runtimeErrors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error') runtimeErrors.push(msg.text());
  });

  await page.goto(`http://127.0.0.1:${port}/tests/headless-runner.html`, { waitUntil: 'networkidle' });
  const result = await page.evaluate(() => window.__MUSE_HEADLESS__.renderTestChord());

  assert.deepEqual(runtimeErrors, []);
  assert.equal(result.sampleRate, 48000);
  assert.equal(result.frames, 72000);
  assert.ok(Number.isFinite(result.metrics.integratedLufs) && result.metrics.integratedLufs > -30);
  assert.ok(
    result.metrics.truePeakDbtp <= -0.95,
    `True-Peak Maximizer Worklet must cap true peak at -1.0 dBTP ceiling (got ${result.metrics.truePeakDbtp})`
  );
});

test('the UI-free runner renders a 20-bar IR v2 and analyzes its final bar', async (t) => {
  const browser = await launchBrowser();
  if (!browser) {
    t.skip('No headless Chromium/Chrome binary available in this environment');
    return;
  }
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await browser.close();
    server.close();
  });

  const project = createEmptyProjectV2({ initialBpm: 240, totalBars: 20 });
  project.tracks.push({
    id: 'late-lead', name: 'Late lead', kind: 'instrument', role: 'lead',
    instrument: { patchId: 'basic-sine' },
    channel: { gainDb: -6, pan: 0, mute: false, solo: false },
    clips: [{
      id: 'final-bar', startTick: 19 * 3840, durationTicks: 3840,
      notes: [{ id: 'late-note', tick: 0, duration: 960, pitch: 69, velocity: 100 }],
    }],
  });

  const page = await browser.newPage();
  const runtimeErrors = [];
  page.on('pageerror', error => runtimeErrors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/tests/headless-runner.html`);
  await page.waitForFunction(() => window.__MUSE_HEADLESS__);
  const result = await page.evaluate(async project => {
    const { renderProject, analyzeProject } = window.__MUSE_HEADLESS__;
    const { master } = await renderProject({ project });
    const wav = new DataView(await master.wav.arrayBuffer());
    const report = await analyzeProject({ project, startBar: 20, endBar: 20 });
    const noStems = await analyzeProject({ project, startBar: 20, endBar: 20, includeStems: false });
    return {
      frames: master.buffer.length,
      bits: wav.getUint16(34, true),
      rate: wav.getUint32(24, true),
      earlySignal: master.buffer.getChannelData(0).subarray(0, 19 * 48000).some(sample => sample !== 0),
      lateSignal: master.buffer.getChannelData(0).subarray(19 * 48000).some(sample => Math.abs(sample) > 0.01),
      report,
      noStems: noStems.stems,
    };
  }, project);
  assert.equal(result.frames, 22.5 * 48000);
  assert.equal(result.bits, 24);
  assert.equal(result.rate, 48000);
  assert.equal(result.earlySignal, false);
  assert.equal(result.lateSignal, true);
  assert.deepEqual(result.report.range, { startBar: 20, endBar: 20, sampleRate: 48000, durationSec: 3.5 });
  assert.ok(Number.isFinite(result.report.master.integratedLufs));
  assert.equal(result.report.stems[0].trackId, 'late-lead');
  assert.equal(result.report.stems[0].role, 'lead');
  assert.deepEqual(result.noStems, []);
  assert.deepEqual(runtimeErrors, []);
});

test('all sixteen synth IDs have audible browser fallbacks without a native map', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const levels = await page.evaluate(async () => {
    const { synthFallbacks } = await import('../src/core/patch-catalog.js');
    const { createEmptyProjectV2 } = await import('../src/core/schema-v2.js');
    const project = createEmptyProjectV2({ initialBpm: 240, totalBars: 1 });
    for (const patchId of Object.keys(synthFallbacks)) project.tracks.push({
      id: patchId, name: patchId, kind: 'instrument', instrument: { patchId },
      channel: { gainDb: -24, pan: 0, mute: false, solo: false },
      clips: [{ id: 'c-' + patchId, startTick: 0, durationTicks: 3840,
        notes: [{ tick: 0, duration: 1920, pitch: 60, velocity: 96 }] }],
    });
    const report = await window.__MUSE_HEADLESS__.analyzeProject({ project, includeStems: true });
    return report.stems.map(s => s.integratedLufs);
  });
  assert.equal(levels.length, 16);
  assert.ok(levels.every(Number.isFinite));
  assert.ok(new Set(levels).size >= 10);
});

async function mockHybrid(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'hybrid '));
  const path = join(dir, 'test.clap'), mapPath = join(dir, 'map.json');
  await fs.writeFile(path, 'fixture');
  await fs.writeFile(mapPath, JSON.stringify({ 'basic-sine': { path, pluginId: 'org.muse-daw.test.sine',
    sha256: createHash('sha256').update('fixture').digest('hex') } }));
  const host = fileURLToPath(new URL('./fixtures/mock-clap-host.mjs', import.meta.url));
  const backend = new HybridBackend({ mapPath, command: [process.execPath, host, 'success'] });
  t.after(async () => { await backend.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  const project = createEmptyProjectV2({ totalBars: 1 });
  project.master.gainDb = 0;
  for (const [patchId, pitch] of [['basic-sine', 69], ['sfz-acoustic-kit', 36]]) project.tracks.push({
    id: patchId, name: patchId, kind: 'instrument', instrument: { patchId },
    channel: { gainDb: -6, pan: 0, mute: false, solo: false },
    clips: [{ id: 'c-' + patchId, startTick: 0, durationTicks: 3840,
      notes: [{ tick: 0, duration: 3840, pitch, velocity: 127 }] }],
  });
  return { backend, dir, project };
}

test('hybrid Web Audio strip applies gain and pan once, with ducking, VCA and ERB analysis', async t => {
  const { backend, project, dir } = await mockHybrid(t);
  const { channel } = project.tracks[0];
  channel.pan = -0.5;
  const outputPath = join(dir, 'stems.zip');
  try {
    await backend.renderExport({ project, outputPath, format: 'wav24_48k', stems: true });
  } catch (error) {
    if (error instanceof BrowserUnavailableError && !process.env.CI_REQUIRE_BROWSER) return t.skip(error.message);
    throw error;
  }
  const wav = readStemArchive(await fs.readFile(outputPath)).get('1_basic-sine.wav');
  const gain = 0.25 * 10 ** (-6 / 20);
  // StereoPanner with stereo input folds the right channel towards the left.
  for (const [offset, factor] of [[0, 1 + Math.SQRT1_2], [3, Math.SQRT1_2]]) {
    assert.ok(Math.abs(wav.readIntLE(44 + offset, 3) / 8388608 - gain * factor) < 1e-5);
  }
  const analyze = () => backend.analyzeMix({ project, includeStems: true, includeMasking: true });
  const before = await analyze();
  assert.ok(Array.isArray(before.masking.findings));
  channel.sidechain = { enabled: true, sourceTrackId: 'sfz-acoustic-kit', depthPct: 95, releaseMs: 490 };
  const ducked = await analyze();
  assert.ok(ducked.stems[0].integratedLufs < before.stems[0].integratedLufs - 0.3);
  channel.inserts = [{ id: 'vca', type: 'vca-compressor', enabled: true, params: { thresholdDb: -35, ratio: 8 } }];
  assert.ok((await analyze()).stems[0].integratedLufs < ducked.stems[0].integratedLufs - 2);
  assert.equal(backend.cacheStats().hostRuns, 1);
  assert.equal(backend.cacheStats().hits, 3);
  const call = createToolHandler(new SessionStore(), backend);
  const path = join(dir, 'ab.json');
  await fs.writeFile(path, JSON.stringify(project));
  await call('project_manage', { action: 'load', path });
  const { snapshotId } = await call('project_manage', { action: 'snapshot' });
  await call('master_set_chain', { gainDb: -4 });
  await call('audio_ab_compare', { baselineSnapshotId: snapshotId });
  assert.equal(backend.cacheStats().hostRuns, 1);
  assert.equal(backend.cacheStats().hits, 5);
});

test('hybrid preview skips idle clients, streams dry PCM, keeps mixer edits and drops edited notes', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const { backend, project, dir } = await mockHybrid(t);
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const previous = process.env.MUSE_DEV_SERVER_URL;
  process.env.MUSE_DEV_SERVER_URL = base;
  t.after(async () => {
    if (previous === undefined) delete process.env.MUSE_DEV_SERVER_URL;
    else process.env.MUSE_DEV_SERVER_URL = previous;
    await browser.close();
    server.close();
  });
  const call = createToolHandler(new SessionStore(), backend);
  project.tracks.pop();
  const path = join(dir, 'preview.json');
  await fs.writeFile(path, JSON.stringify(project));
  await call('project_manage', { action: 'load', path });
  let renders = 0;
  const render = backend.withStems.bind(backend);
  backend.withStems = (...args) => { renders++; return render(...args); };
  assert.deepEqual(await call('browser_preview_sync', {}), { connected: false, clientCount: 0 });
  assert.equal(renders, 0);
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...args) {
      if (this.context instanceof AudioContext && this.buffer === window.__MUSE_DAW__?.getState().tracks[0]?.externalStemBuffer) {
        window.playedStem = true;
      }
      return start.apply(this, args);
    };
  });
  await Promise.all([page.waitForResponse(base + '/__muse_sync/events'), page.goto(base + '/index.html')]);
  assert.equal((await call('browser_preview_sync', {})).clientCount, 1);
  await page.waitForFunction(() => window.__MUSE_DAW__.getState().tracks[0].externalStemBuffer?.length === 216000);
  await page.click('#btnPlay');
  await page.waitForFunction(() => window.playedStem);
  await page.click('#btnPlay');
  const level = () => page.evaluate(async () => {
    const api = window.__MUSE_DAW__;
    const buffer = await api.renderProjectBuffer();
    return api.measureObjectiveAudioMetrics([buffer.getChannelData(0), buffer.getChannelData(1)], buffer.sampleRate).integratedLufs;
  });
  const before = await level();
  await page.locator('#synthVol').fill('25');
  await page.locator('#synthVol').press('Tab');
  assert.ok(Math.abs(await level() - before + 6) < 0.2);
  assert.equal(await page.evaluate(() => !!window.__MUSE_DAW__.getState().tracks[0].externalStemBuffer), true);
  assert.equal(renders, 1);
  await page.locator('.cell[data-midi="60"][data-tick="3"]').first().click();
  await page.waitForFunction(() => !window.__MUSE_DAW__.getState().tracks[0].externalStemBuffer);
  assert.ok(Number.isFinite(await level()));
  await call('master_set_chain', { gainDb: -1 });
  await call('browser_preview_sync', {});
  await page.waitForFunction(() => window.__MUSE_DAW__.getState().tracks[0].externalStemBuffer?.length === 216000);
  assert.equal(backend.cacheStats().hostRuns, 1);
  assert.equal(backend.cacheStats().hits, 1);
  await call('arrangement_set_structure', { totalBars: 32, initialBpm: 120 });
  const incoming = page.waitForResponse(r => r.url().includes('/__muse_sync/stems/'));
  await call('browser_preview_sync', { seekBar: 2 });
  const wav = await incoming;
  assert.ok(Number(wav.headers()['content-length']) > 16 * 1024 * 1024);
  assert.equal((await fetch(wav.url(), { headers: { Origin: 'https://example.com' } })).status, 403);
  await page.waitForFunction(() => window.__MUSE_DAW__.getState().tracks[0].externalStemBuffer?.duration === 66.5);
  assert.deepEqual(errors, []);
});

test('browser group DSP reconnects live and survives undo, redo and IR export', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect;
    window.liveBusConnections = 0;
    AudioNode.prototype.connect = function(node, ...args) {
      if (this.context instanceof AudioContext && node instanceof AudioWorkletNode) window.liveBusConnections++;
      return connect.call(this, node, ...args);
    };
  });
  await page.goto('http://127.0.0.1:' + server.address().port + '/index.html');
  const project = createEmptyProjectV2();
  const inserts = [{ id: 'glue', type: 'vca-compressor', enabled: true, params: { ratio: 6, thresholdDb: -35 } }];
  project.buses = [{ id: 'drums', kind: 'group', name: 'Drum Bus', gainDb: 0, pan: 0, inserts }];
  project.tracks.push({ id: 'lead', name: 'Test', kind: 'instrument', instrument: { patchId: 'basic-sine' },
    outputBusId: 'drums', channel: { gainDb: 0, pan: 0, mute: false, solo: false },
    clips: [{ id: 'c', startTick: 0, durationTicks: 3840,
      notes: [{ tick: 0, duration: 3840, pitch: 60, velocity: 110 }] }] });
  await page.setInputFiles('#projectFile', { name: 'group.muse.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(project)) });
  await page.waitForFunction(() => document.querySelector('#projectFileStatus').textContent.includes('インポートしました'));
  await page.click('#btnPlay');
  await page.waitForFunction(() => window.liveBusConnections > 0);
  const count = await page.evaluate(() => window.liveBusConnections);
  await page.click('.folder-inserts > summary');
  const ratio = page.locator('.folder-inserts [name=ratio]').first();
  assert.equal(await ratio.inputValue(), '6');
  await ratio.fill('10');
  await ratio.press('Tab');
  await page.waitForFunction(before => window.liveBusConnections > before, count);
  await page.click('#btnUndo');
  assert.equal(await ratio.inputValue(), '6');
  await page.click('#btnRedo');
  assert.equal(await ratio.inputValue(), '10');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btnProjectExportV2')]);
  const doc = validateProjectV2(JSON.parse(await fs.readFile(await download.path(), 'utf8')));
  inserts[0].params.ratio = 10;
  assert.deepEqual(doc.buses.find(b => b.id === 'drums').inserts, inserts);
  assert.equal(doc.tracks[0].outputBusId, 'drums');
  assert.deepEqual(errors, []);
});

test('acoustic GM kit plays all keys, alternates snare takes, tunes toms and chokes open hats', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const result = await page.evaluate(async () => {
    const { prepareRouteAPatches } = await import('/src/audio/instruments/route-a-patches.js');
    const track = { kind: 'instrument', instrument: { patchId: 'sfz-acoustic-kit' } };
    const rate = 48000;
    const patch = (await prepareRouteAPatches({ tracks: [track] }, [track], rate)).get(track);
    async function play(notes) {
      const ctx = new OfflineAudioContext(2, rate, rate);
      const hit = patch.createPlayer(ctx);
      for (const [pitch, time = 0, velocity = 110] of notes) hit(ctx.destination, pitch, time, 0.1, velocity);
      return (await ctx.startRendering()).getChannelData(0);
    }
    const energy = a => a.reduce((sum, x) => sum + x * x, 0);
    const rendered = {};
    for (const pitch of [36, 37, 38, 42, 44, 45, 46, 47, 49, 50, 51]) rendered[pitch] = await play([[pitch]]);
    const energyByKey = Object.values(rendered).map(energy);
    const toms = [45, 47, 50].map(pitch => {
      let peak = 0, hz;
      for (let f = 90; f <= 210; f++) {
        let sin = 0, cos = 0;
        for (let i = 1200; i < 9000; i += 4) {
          const p = 2 * Math.PI * f * i / rate;
          sin += Math.sin(p) * rendered[pitch][i];
          cos += Math.cos(p) * rendered[pitch][i];
        }
        if (sin * sin + cos * cos > peak) { peak = sin * sin + cos * cos; hz = f; }
      }
      return hz;
    });
    const difference = (a, b) => energy(a.map((v, i) => v - b[i]));
    const residual = [];
    for (const pitch of [42, 44]) {
      const both = await play([[46], [pitch, 0.125]]);
      const alone = await play([[pitch, 0.125]]);
      residual.push(difference(both.subarray(7000), alone.subarray(7000)) / energy(rendered[46].subarray(7000)));
    }
    const snare = [], takes = [];
    for (const velocity of [40, 80, 115]) {
      const a = (await play([[38, 0, velocity]])).slice(0, 6000);
      const pair = await play([[38, 0, velocity], [38, 0.125, velocity]]);
      const single = await play([[38, 0, velocity]]);
      const b = pair.slice(6000, 12000).map((v, i) => v - single[6000 + i]);
      snare.push(energy(a));
      takes.push(difference(a, b) / energy(a));
    }
    return { energyByKey, toms, residual, snare, takes };
  });
  assert.ok(result.energyByKey.every(e => e > 0.00001));
  assert.ok(result.toms[0] < result.toms[1] && result.toms[1] < result.toms[2], JSON.stringify(result));
  assert.ok(result.residual.every(r => r < 1e-6));
  assert.ok(result.takes.every(r => r > 0.1));
  assert.ok(result.snare[0] < result.snare[1] && result.snare[1] < result.snare[2]);
});

test('content-addressed stems decode once, share length and reuse master only at matching rates', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const url = '/__muse_stems/' + 'a'.repeat(64) + '.wav';
  const server = createDevServer(undefined, { stemFiles: new Map([[url, 'assets/instruments/sfz-demo/soft.wav']]) });
  let gets = 0;
  server.on('request', req => { if (req.url === url) gets++; });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const project = createEmptyProjectV2({ totalBars: 1 });
  project.buses = [{ id: 'reverb', name: 'Room', kind: 'aux', gainDb: -3, pan: 0,
    inserts: [{ id: 'ir', type: 'reverb', preset: 'openair-patrington', enabled: true }] }];
  for (const id of ['wet', 'dry']) project.tracks.push({
    id, name: id, kind: 'instrument', instrument: { patchId: 'synth-pad' }, clips: [],
    channel: { gainDb: -6, pan: 0, mute: false, solo: false,
      sends: id === 'wet' ? [{ busId: 'reverb', gainDb: -3 }] : [] },
  });
  const options = { project, externalStems: { wet: url, dry: url }, includeStems: false };
  const analyze = () => page.evaluate(args => window.__MUSE_HEADLESS__.analyzeProject(args), options);
  const first = await analyze();
  assert.equal(gets, 1);
  assert.deepEqual(await analyze(), first);
  assert.equal(gets, 1);
  const result = await page.evaluate(async args => {
    const { renderProject } = window.__MUSE_HEADLESS__;
    const { stems } = await renderProject({ ...args, stems: true });
    let renders = 0;
    const proto = OfflineAudioContext.prototype;
    const start = proto.startRendering;
    proto.startRendering = function(){ renders++; return start.call(this); };
    const master = async wavFormat => (await renderProject({ ...args, wavFormat })).master.buffer;
    const a = await master('pcm24'), b = await master('pcm24');
    const c = await master('pcm16'), d = await master('float32');
    const same = (x, y) => [0, 1].every(i => x.getChannelData(i).every((v, j) => Object.is(v, y.getChannelData(i)[j])));
    args.project.tracks[0].channel.gainDb = -18;
    const changed = await master('pcm16');
    return { renders, rates: [a.sampleRate, c.sampleRate], identical: same(a, b) && same(c, d) && !same(c, changed),
      frames: stems.map(s => s.buffer.length),
      tails: stems.map(s => s.buffer.getChannelData(0).subarray(48000).some(v => Math.abs(v) > 1e-7)) };
  }, options);
  assert.equal(result.frames[0], result.frames[1]);
  assert.deepEqual(result.tails, [true, false]);
  assert.equal(result.renders, 2);
  assert.equal(result.identical, true);
  assert.deepEqual(result.rates, [48000, 44100]);
  assert.equal(gets, 1);
});

test('Route A preserves per-note tuning on synth, FM and SFZ without changing the sampled region', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const project = createEmptyProjectV2();
  for (const patchId of ['basic-sine', 'wasm-fm-keys', 'sfz-grand-piano']) {
    project.tracks = [{ id: 'a', name: 'Note', kind: 'instrument', instrument: { patchId },
      channel: { gainDb: -6, pan: 0, mute: false, solo: false },
      clips: [{ id: 'clip', startTick: 0, durationTicks: 3840,
        notes: [{ tick: 0, duration: 1920, pitch: 60, velocity: 112 }] }] }];
    const hz = detuneCents => page.evaluate(async ({ project, detuneCents }) => {
      project.tracks[0].clips[0].notes[0].detuneCents = detuneCents;
      const { master } = await window.__MUSE_HEADLESS__.renderProject({ project });
      const pcm = master.buffer.getChannelData(0);
      let n = 0;
      for (let i = 4800; i < 24000; i++) if (pcm[i] < 0 && pcm[i + 1] >= 0) n++;
      return n;
    }, { project, detuneCents });
    const ratio = await hz(1200) / await hz(0);
    assert.ok(ratio > 1.5 && ratio < 2.5, patchId + ' ' + ratio);
  }
});

test('timeline clips retain source offset, gain and fade phase when rendering from a later bar', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const project = createEmptyProjectV2({ totalBars: 2 });
  project.assets = { hit: { kind: 'audio', uri: 'assets/instruments/sfz-demo/soft.wav' } };
  project.tracks.push({ id: 'audio', name: 'Audio', kind: 'audio', instrument: { patchId: 'audio-sample' },
    channel: { mute: false, solo: false, pan: 0, gainDb: 0 },
    clips: [{ id: 'hit', audioAssetId: 'hit', startTick: 3600, durationTicks: 720, audioOffsetSec: 0.04,
      fadeInSec: 0.2, fadeOutSec: 0.1, gainDb: -6 }] });
  const result = await page.evaluate(async project => {
    async function pcm(startBar) {
      const { stems } = await window.__MUSE_HEADLESS__.renderProject({ project, startBar, stems: true });
      return stems[0].buffer.getChannelData(0);
    }
    const full = await pcm(1);
    const part = await pcm(2);
    project.tracks[0].clips[0].gainDb = 0;
    const loud = await pcm(2);
    const delta = (x, gain) => Math.max(...part.slice(0, 12000).map((v, i) => Math.abs(v - x[i] * gain)));
    return [Math.max(...part.slice(0, 12000)), delta(full.subarray(96000), 1), delta(loud, 10 ** (-6 / 20))];
  }, project);
  assert.ok(result[0] > 0.001 && result[1] < 0.0001 && result[2] < 0.0001, JSON.stringify(result));
});

test('late browser connections and reloads replay the latest preview state safely and restore project title', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => { await browser.close(); server.close(); });
  const call = createToolHandler(new SessionStore(), new WebHeadlessBackend());
  await call('project_manage', { action: 'create', title: 'Late Join Song' });
  await call('arrangement_set_structure', { totalBars: 4, initialBpm: 128 });
  const { trackId } = await call('track_configure', { action: 'add', name: 'Synth', instrument: { patchId: 'basic-sine' } });
  await call('clip_write', { trackId, startBar: 1, endBar: 2, notes: [{ bar: 1, beat: 1, durationBeats: 2, pitch: 60, velocity: 100 }] });

  const page1 = await browser.newPage();
  const previous = process.env.MUSE_DEV_SERVER_URL;
  process.env.MUSE_DEV_SERVER_URL = base;
  t.after(() => {
    if (previous === undefined) delete process.env.MUSE_DEV_SERVER_URL;
    else process.env.MUSE_DEV_SERVER_URL = previous;
  });
  await Promise.all([page1.waitForResponse(base + '/__muse_sync/events'), page1.goto(base + '/index.html')]);
  const pushed = await call('browser_preview_sync', { play: true, seekBar: 2 });
  assert.equal(pushed.connected, true);
  await page1.waitForFunction(() => document.querySelector('#projectName').value === 'Late Join Song');

  const page2 = await browser.newPage();
  await Promise.all([page2.waitForResponse(base + '/__muse_sync/events'), page2.goto(base + '/index.html')]);
  await page2.waitForFunction(() => document.querySelector('#projectName').value === 'Late Join Song' &&
    document.querySelector('#bpm').value === '128');
  const state2 = await page2.evaluate(() => ({ playing: document.querySelector('#btnPlay').textContent,
    stepCount: window.__MUSE_DAW__.getState().stepCount }));
  assert.equal(state2.stepCount, 64);
  assert.ok(!state2.playing.includes('再生中'));
});

test('browser UI renders Master M/S EQ, track M/S EQ, group bus parallel VCA badges, and timeline audio/CLAP FX/kit badges', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => { await browser.close(); server.close(); });

  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await Promise.all([page.waitForResponse(base + '/__muse_sync/events'), page.goto(base + '/index.html')]);

  const doc = createEmptyProjectV2({ title: 'M9 Studio UI', initialBpm: 124, totalBars: 4 });
  doc.assets = { sweep: { kind: 'audio', uri: 'assets/instruments/sfz-demo/soft.wav' } };
  doc.buses = [{
    id: 'drum-bus', kind: 'group', name: 'Drum Bus', gainDb: 0, pan: 0, mute: false, solo: false,
    eq: { enabled: true, bands: [{ type: 'highpass', freqHz: 40, q: 0.707, gainDb: 0 }] },
    inserts: [{ id: 'ny', type: 'vca-compressor', enabled: true, params: { thresholdDb: -20, ratio: 4, mixPct: 45 } },
      { id: 'shine', type: 'clap-fx', preset: 'surge-xt-fx', enabled: true }],
  }];
  doc.master = {
    gainDb: -2,
    eq: {
      enabled: true,
      bands: [
        { type: 'highpass', channel: 'side', freqHz: 160, q: 0.707, gainDb: 0 },
        { type: 'highshelf', channel: 'side', freqHz: 9000, q: 0.707, gainDb: 2.5 },
      ],
    },
  };
  doc.tracks.push(
    {
      id: 'kit', name: 'Acoustic Kit', kind: 'instrument', outputBusId: 'drum-bus',
      instrument: { patchId: 'sfz-acoustic-kit', params: { kit: { kick: { gainDb: 2, pan: 0 }, 'closed-hihat': { gainDb: -3, pan: 0.35 } } } },
      channel: {
        gainDb: 0, pan: 0, mute: false, solo: false,
        eq: { enabled: true, bands: [{ type: 'highpass', channel: 'mid', freqHz: 40, q: 0.707, gainDb: 0 }] },
        inserts: [{ id: 'fx1', type: 'clap-fx', preset: 'surge-xt-fx', enabled: true, params: { 'Output Mix': 0.3 } }],
      },
      clips: [{ id: 'c1', startTick: 0, durationTicks: 3840, notes: [{ tick: 0, duration: 480, pitch: 36, velocity: 110 }] }],
    },
    {
      id: 'riser', name: 'Sweep FX', kind: 'audio', instrument: { patchId: 'audio-sample' },
      channel: { gainDb: 0, pan: 0, mute: false, solo: false },
      clips: [{ id: 'a1', audioAssetId: 'sweep', reverse: true, pitchCents: 1200, pan: -0.5, startTick: 3840, durationTicks: 1920, gainDb: -3, fadeInSec: 0.2, fadeOutSec: 0.1 }],
    },
  );

  doc.tracks[1].channel.sidechain = { enabled: true, mode: 'audio', maxFreqHz: 160, sourceTrackId: 'kit' };
  doc.master.inserts = [{ id: 'tone', type: 'dynamic-eq', enabled: true }];
  doc.buses.push({ id: 'room', kind: 'aux', name: 'Room', gainDb: 0, pan: 0,
    inserts: [{ id: 'wet', type: 'reverb', enabled: true }] });
  doc.tracks[0].channel.sends = [{ busId: 'room', gainDb: -12, preFader: true }];
  doc.tracks[0].channel.inserts[0].sidechainSourceId = 'riser';
  Object.assign(doc.tracks[1].clips[0], { warp: true, sourceBpm: 120, stretchRatio: 1.2, loop: true });
  doc.tracks.push({ id: 'keys', name: 'Keys', kind: 'instrument', clips: [],
    channel: { gainDb: 0, pan: 0, mute: false, solo: false },
    instrument: { patchId: 'user-sampler', zones: [{ assetId: 'sweep' }] } });
  const pushRes = await fetch(base + '/__muse_sync/push', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: doc }),
  });
  assert.equal(pushRes.ok, true);
  await page.waitForFunction(() => document.querySelector('#projectName').value === 'M9 Studio UI');

  const ui = await page.evaluate(() => {
    const masterBands = Array.from(document.querySelectorAll('#masterEqBands .master-eq-band'));
    const badges = Array.from(document.querySelectorAll('.route-badge')).map(el => el.textContent);
    return {
      masterEqChecked: document.querySelector('#masterEqEnabled').checked,
      masterSummary: document.querySelector('#masterEqSummary').value,
      masterChannels: masterBands.map(row => row.querySelector('.eq-channel').value),
      badges,
    };
  });
  assert.equal(ui.masterEqChecked, true);
  assert.deepEqual(ui.masterChannels, ['side', 'side']);
  assert.match(ui.masterSummary, /Side/);
  assert.ok(ui.badges.some(b => b.includes('VCA コンプレッサー (Mix 45%)')), JSON.stringify(ui.badges));
  for (const label of ['Bus EQ', 'Audio SC ≤160Hz', 'Reverse', 'Pitch +1200c', 'Pan -0.5']) {
    assert.ok(ui.badges.some(b => b.includes(label)), JSON.stringify(ui.badges));
  }
  assert.ok(ui.badges.some(b => b.includes('Kit Mix: 2')), JSON.stringify(ui.badges));
  for (const label of ['Warp', '120 BPM', 'Loop', '1.2×', 'CLAP SC', 'Pre-Fader', 'Sampler (1 zone)']) {
    assert.ok(ui.badges.some(b => b.includes(label)), JSON.stringify(ui.badges));
  }
  assert.match(await page.locator('#masterInsertBadges').innerText(), /ダイナミックEQ/);
  assert.ok(ui.badges.some(b => b.includes('CLAP FX: surge-xt-fx')), JSON.stringify(ui.badges));
  assert.ok(ui.badges.some(b => b.includes('Audio Clip: 小節 2 拍 1')), JSON.stringify(ui.badges));

  // Edit Master EQ band 2 channel to Mid in browser UI and verify IR v2 round-trip.
  await page.selectOption('#masterEqBands .master-eq-band:nth-child(2) .eq-channel', 'mid');
  const exported = await page.evaluate(() => {
    const downloads = [];
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function() { downloads.push(this.href); };
    document.querySelector('#btnProjectExportV2')?.click();
    HTMLAnchorElement.prototype.click = orig;
    return window.__MUSE_DAW__.getState().masterEq;
  });
  assert.equal(exported.bands[1].channel, 'mid');
  assert.deepEqual(errors, []);
});

test('reversed ramp seeks sample accurately and pitched clips double frequency with left pan', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const project = createEmptyProjectV2({ totalBars: 2 });
  const clip = { id: 'region', audioAssetId: 'sample', startTick: 3360, durationTicks: 960,
    audioOffsetSec: 0.1, reverse: true, fadeOutSec: 0.1 };
  project.tracks.push({ id: 'audio', name: 'Audio', kind: 'audio', instrument: { patchId: 'audio-sample' },
    channel: { mute: false, solo: false, pan: 0, gainDb: 0 }, clips: [clip] });
  const { encodeWav } = await import('../src/audio/render-engine.js');
  async function signal(fn) {
    const samples = Float32Array.from({ length: 60000 }, (_, i) => fn(i));
    const wav = encodeWav({ sampleRate: 48000, length: samples.length, numberOfChannels: 1, getChannelData: () => samples });
    project.assets = { sample: { kind: 'audio', uri: 'data:audio/wav;base64,' + Buffer.from(await wav.arrayBuffer()).toString('base64') } };
  }
  await signal(i => i / 60000);
  const ramp = await page.evaluate(async project => {
    const render = async startBar => (await window.__MUSE_HEADLESS__.renderProject({ project, startBar, stems: true }))
      .stems[0].buffer.getChannelData(0);
    const full = await render(1), part = await render(2);
    return [full[86000], part[2000], Math.max(...part.slice(0, 12000).map((x, i) => Math.abs(x - full[96000 + i])))];
  }, project);
  assert.ok(ramp[0] > ramp[1] && ramp[1] > 0 && ramp[2] < 1e-4, JSON.stringify(ramp));
  await signal(i => 0.3 * Math.sin(2 * Math.PI * 220 * i / 48000));
  Object.assign(clip, { reverse: false, pitchCents: 1200, pan: -0.8, startTick: 0 });
  const [count, ratio] = await page.evaluate(async project => {
    const { stems } = await window.__MUSE_HEADLESS__.renderProject({ project, stems: true });
    const [l, r] = [0, 1].map(i => stems[0].buffer.getChannelData(i));
    const energy = x => x.reduce((sum, v) => sum + v * v, 0);
    return [l.slice(0, 12000).filter((x, i) => x <= 0 && l[i + 1] > 0).length, energy(l) / energy(r)];
  }, project);
  assert.ok(Math.abs(count - 110) <= 1 && ratio > 10, JSON.stringify([count, ratio]));
});

test('pre-fader sends round-trip through the browser projection and preview carries asset paths', async () => {
  const { migrateV2ToV1 } = await import('../src/core/migrate-v1.js');
  const { projectV2Projection } = await import('../src/ui/project-v2.js');
  const project = createEmptyProjectV2();
  project.buses = [{ id: 'room', kind: 'aux', name: 'Room', gainDb: 0, pan: 0,
    inserts: [{ id: 'room', type: 'reverb', enabled: true }] }];
  project.tracks.push({ id: 'p', name: 'P', kind: 'instrument', instrument: { patchId: 'basic-sine' }, clips: [],
    channel: { gainDb: -120, pan: 0, mute: false, solo: false, sends: [{ busId: 'room', gainDb: 0, preFader: true }] } });
  const legacy = migrateV2ToV1(project);
  assert.equal(legacy.tracks[0].reverbPreFader, true);
  assert.equal(projectV2Projection(legacy).tracks[0].channel.sends.find(s => s.busId === 'reverb').preFader, true);
  const call = createToolHandler(new SessionStore(), { previewStems: async (_project, _url, paths) => {
    assert.ok(paths instanceof Map);
    return null;
  } });
  await call('browser_preview_sync');
});

test('WSOLA preserves stereo pitch and loop phase across a bar seek', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const project = createEmptyProjectV2({ totalBars: 4 });
  const { encodeWav } = await import('../src/audio/render-engine.js');
  const samples = Float32Array.from({ length: 48000 }, (_, i) => 0.2 * Math.sin(i * 440 * Math.PI / 24000));
  const wav = encodeWav({ sampleRate: 48000, length: samples.length, numberOfChannels: 2, getChannelData: () => samples });
  project.assets = { tone: { kind: 'audio', uri: 'data:audio/wav;base64,' + Buffer.from(await wav.arrayBuffer()).toString('base64') } };
  project.tracks.push({ id: 'a', kind: 'audio', name: 'Tape', instrument: { patchId: 'audio-sample' },
    channel: { mute: false, solo: false, gainDb: 0, pan: 0 }, clips: [
      { id: 'c', startTick: 0, durationTicks: 15360, audioAssetId: 'tone', warp: true, stretchRatio: 0.5 }] });
  const result = await page.evaluate(async project => {
    const play = async startBar => (await window.__MUSE_HEADLESS__.renderProject({ project, startBar })).master.buffer.getChannelData(0);
    const clip = project.tracks[0].clips[0];
    const count = (x, i) => x.slice(i, i + 48000).filter((v, j) => v <= 0 && x[i + j + 1] > 0).length;
    const slow = await play(1);
    clip.loop = true;
    const full = await play(1), part = await play(3);
    Object.assign(clip, { loop: false, pitchCents: 1200, stretchRatio: 1 });
    const high = await play(1);
    return { slow: count(slow, 48000), high: count(high, 0), tail: count(high, 48000),
      bars: [0, 1, 2, 3].map(b => count(full, b * 96000)),
      delta: part.slice(0, 96000).reduce((d, v, i) => Math.max(d, Math.abs(v - full[i + 192000])), 0) };
  }, project);
  assert.ok(Math.abs(result.slow - 440) < 13 && Math.abs(result.high - 880) < 26 && !result.tail, JSON.stringify(result));
  assert.ok(result.bars.every(n => n > 420) && result.delta < 1e-4, JSON.stringify(result));
});

test('user-sampler decodes a hashed one-shot and transposes by an octave', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const project = createEmptyProjectV2();
  const { encodeWav } = await import('../src/audio/render-engine.js');
  const { createHash } = await import('node:crypto');
  const samples = Float32Array.from({ length: 24000 }, (_, i) => 0.2 * Math.sin(i * 440 * Math.PI / 24000));
  const wav = encodeWav({ sampleRate: 48000, length: samples.length, numberOfChannels: 2, getChannelData: () => samples });
  const body = Buffer.from(await wav.arrayBuffer());
  const name = createHash('sha256').update(body).digest('hex') + '.wav';
  await page.route('**/' + name, route => route.fulfill({ body, contentType: 'audio/wav' }));
  project.assets = { tone: { kind: 'audio', uri: 'muse-asset://' + name } };
  project.tracks.push({ id: 's', kind: 'instrument', name: 'Sample',
    instrument: { patchId: 'user-sampler', zones: [{ assetId: 'tone', rootPitch: 69, lowPitch: 69, oneShot: true }] },
    channel: { mute: false, solo: false, gainDb: 0, pan: 0 }, clips: [
      { id: 'c', startTick: 0, durationTicks: 3840, notes: [69, 81].map((pitch, i) =>
        ({ id: 'n' + i, pitch, velocity: 110, tick: 1920 * i, duration: 120 })) }] });
  const counts = await page.evaluate(async project => {
    const x = (await window.__MUSE_HEADLESS__.renderProject({ project })).master.buffer.getChannelData(0);
    return [0, 48000].map(i => x.slice(i, i + 9600).filter((v, j) => v <= 0 && x[i + j + 1] > 0).length);
  }, project);
  assert.ok(Math.abs(counts[0] - 88) <= 2 && Math.abs(counts[1] - 176) <= 2, JSON.stringify(counts));
});

test('Route A piano sustains until CC64 up, and articulation shapes gate and attack', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const project = createEmptyProjectV2();
  project.tracks.push({ id: 'p', name: 'Piano', kind: 'instrument', instrument: { patchId: 'sfz-grand-piano' },
    channel: { gainDb: 0, pan: 0, mute: false, solo: false },
    clips: [{ id: 'c', startTick: 0, durationTicks: 3840, notes: [{ tick: 0, pitch: 60, velocity: 75, duration: 480 }] }] });
  const result = await page.evaluate(async project => {
    const clip = project.tracks[0].clips[0];
    async function play(act){
      if (act) clip.notes[0].articulation = act;
      const buffer = (await window.__MUSE_HEADLESS__.renderProject({ project })).master.buffer;
      const x = buffer.getChannelData(0);
      const power = (a, b) => x.slice(a * buffer.sampleRate, b * buffer.sampleRate).reduce((s, v) => s + v * v, 0) / (b - a);
      return [power(0, 0.1), power(0.5, 1.5), power(1.85, 2), power(0.3, 0.45)];
    }
    const dry = await play('tenuto'), short = await play('staccato'), accent = await play('marcato');
    clip.controllers = { cc64: { points: [{ tick: 0, value: 127 }, { tick: 2880, value: 0 }] } };
    return { dry, short, accent, held: await play('tenuto') };
  }, project);
  const { dry, short, accent, held } = result;
  assert.ok(held[1] > dry[1] * 4 && held[2] < held[1], JSON.stringify(result));
  assert.ok(short[3] < dry[3] && accent[0] > dry[0], JSON.stringify(result));
});

test('EQ frequency and Worklet mix automation change the rendered spectrum', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const project = createEmptyProjectV2({ totalBars: 2 });
  const lane = (a, b) => ({ points: [{ tick: 0, value: a, interp: 'step' }, { tick: 3840, value: b }] });
  project.tracks.push({ id: 't', kind: 'instrument', name: 'Sweep', instrument: { patchId: 'basic-sawtooth' },
    clips: [{ id: 'c', startTick: 0, durationTicks: 7680, notes: [0, 3840].map(tick =>
      ({ tick, pitch: 81, velocity: 112, duration: 3360 })) }],
    channel: { gainDb: -6, mute: false, solo: false, pan: 0, eq: { enabled: true,
      bands: [{ type: 'lowpass', freqHz: 400, gainDb: 0, q: 0.707 }] } },
    automation: { 'eq:0:freqHz': lane(400, 8000) } });
  const analyze = () => page.evaluate(async project => {
    const results = [];
    for (const bar of [1, 2]){
      const report = await window.__MUSE_HEADLESS__.analyzeProject({ project, startBar: bar, endBar: bar });
      results.push(report.master);
    }
    return results;
  }, project);
  const [low, high] = await analyze();
  assert.ok(high.bandRmsDbfs.presence_2k_6k > low.bandRmsDbfs.presence_2k_6k + 10);
  project.master.inserts = [{ id: 'sat', type: 'saturator', enabled: true, params: { outputDb: -24, driveDb: 0 } }];
  project.master.automation = { 'fx:sat:mixPct': lane(0, 100) };
  const [dry, wet] = await analyze();
  assert.ok(Math.abs(dry.rmsDbfs - low.rmsDbfs) < 0.5 && wet.rmsDbfs < high.rmsDbfs - 20);
});

test('browser opens a standalone Musepack, plays both audio sources and preserves M12 edits', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/index.html');
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const { packZipEntries } = await import('../src/core/zip.js');
  const { encodeWav } = await import('../src/audio/render-engine.js');
  const samples = Float32Array.from({ length: 12000 }, (_, i) => 0.2 * Math.sin(i / 15));
  const wav = encodeWav({ length: samples.length, numberOfChannels: 2, sampleRate: 48000, getChannelData: () => samples });
  const bytes = new Uint8Array(await wav.arrayBuffer());
  const name = createHash('sha256').update(bytes).digest('hex') + '.wav';
  const doc = createEmptyProjectV2({ title: 'Portable', totalBars: 2 });
  doc.harmony.initialKey = { root: 6, scale: 'dorian' };
  doc.harmony.modulations = [{ bar: 2, root: 9, scale: 'major' }];
  doc.assets = { hit: { kind: 'audio', uri: 'muse-asset://' + name } };
  const channel = { gainDb: -6, pan: 0, mute: false, solo: false };
  const points = [{ tick: 0, value: 0.2, interp: 'linear' }, { tick: 3840, value: 0.6 }];
  doc.buses = [{ id: 'room', kind: 'aux', name: 'Space', gainDb: -6, pan: 0,
    inserts: [{ id: 'aux', type: 'clap-fx', preset: 'surge-xt-fx', enabled: true, sidechainSourceId: 'audio' }] }];
  doc.tracks = [
    { id: 'keys', name: 'RR', kind: 'instrument', instrument: { patchId: 'user-sampler',
      zones: [1, 2].map(seqPosition => ({ assetId: 'hit', lowPitch: 60, group: 2, offBy: 1, seqLength: 2, seqPosition })) },
      channel: { ...channel, inserts: [{ id: 'wet', type: 'stereo-chorus', enabled: true }],
        sends: [{ busId: 'room', gainDb: -9 }] },
      automation: { macro1: { points }, 'fx:wet:mixPct': { points } },
      clips: [{ id: 'a', startTick: 0, durationTicks: 3840,
        notes: [{ tick: 0, pitch: 60, duration: 240, velocity: 110, articulation: 'tenuto' }],
        controllers: { cc64: { points: [{ tick: 0, value: 127 }, { tick: 960, value: 0 }] } } }] },
    { id: 'audio', name: 'Hit', kind: 'audio', instrument: { patchId: 'audio-sample' }, channel,
      clips: [{ id: 'b', startTick: 0, durationTicks: 480, audioAssetId: 'hit' }] },
  ];
  const zip = packZipEntries([{ name: 'project.muse.json', bytes: Buffer.from(JSON.stringify(doc)) },
    { name: 'assets/' + name, bytes }]);
  await page.evaluate(() => {
    const start = AudioBufferSourceNode.prototype.start;
    window.hits = 0;
    AudioBufferSourceNode.prototype.start = function(...args){
      if (this.context instanceof AudioContext && Math.abs(this.buffer.duration - 0.25) < 0.001) window.hits++;
      return start.apply(this, args);
    };
  });
  await page.setInputFiles('#projectFile', { name: 'song.musepack.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
  await page.waitForFunction(() => !document.getElementById('btnProjectImport').disabled);
  assert.deepEqual(errors, []);
  assert.match(await page.locator('#projectFileStatus').textContent(), /インポートしました/);
  const labels = (await page.locator('.route-badge').allTextContents()).join(' ');
  for (const text of ['Articulation', 'CC64 Pedal', 'Choke', 'RR', 'EQ / FX Auto', 'Aux CLAP FX']) assert.ok(labels.includes(text), labels);
  assert.equal(await page.inputValue('#harmonyScale'), 'dorian');
  await page.click('#btnPlay');
  await page.waitForFunction(() => window.hits >= 2, null, { timeout: 5000 });
  await page.locator('#masterRouteEditor [data-route-effect="saturator"] input[type="checkbox"]').evaluate(el => el.click());
  await page.click('#btnPlay');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), page.click('#btnProjectExportV2')]);
  const saved = validateProjectV2(JSON.parse(await fs.readFile(await download.path(), 'utf8')));
  assert.deepEqual(saved.harmony, doc.harmony);
  assert.deepEqual(saved.tracks[0].instrument.zones, doc.tracks[0].instrument.zones);
  assert.deepEqual(saved.tracks[0].automation, doc.tracks[0].automation);
  assert.deepEqual(saved.buses.find(b => b.id === 'room'), doc.buses[0]);
  assert.ok(saved.master.inserts.some(i => i.type === 'saturator' && i.enabled));
  assert.doesNotMatch(JSON.stringify(saved), /blob:|base64|file:/i);
  const [bundle] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), page.click('#btnProjectExportMusepack')]);
  assert.match(bundle.suggestedFilename(), /\.musepack\.zip$/);
  const dir = await fs.mkdtemp(join(tmpdir(), 'muse-browser-'));
  const fresh = new SessionStore();
  t.after(async () => { await fresh.dispose(); await fs.rm(dir, { recursive: true, force: true }); });
  const path = join(dir, 'browser.musepack.zip');
  await bundle.saveAs(path);
  await fresh.manage({ action: 'load', path });
  const restored = fresh.session.getProject();
  assert.deepEqual(restored, saved);
  const [assetFile] = fresh.audioPaths(restored).values();
  assert.deepEqual(await fs.readFile(assetFile), Buffer.from(bytes));
  await page.setInputFiles('#projectFile', path);
  await page.waitForFunction(() => !document.getElementById('btnProjectImport').disabled);
  await page.evaluate(() => { window.hits = 0; });
  await page.click('#btnPlay');
  await page.waitForFunction(() => window.hits >= 2, null, { timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('Route A measures independent note pan and glide on synth, FM and SFZ', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const project = createEmptyProjectV2();
  for (const patchId of ['basic-sine', 'wasm-fm-keys', 'sfz-grand-piano']) {
    project.tracks = [{ id: 'a', name: 'Note', kind: 'instrument', instrument: { patchId },
      channel: { gainDb: -6, pan: 0, mute: false, solo: false },
      clips: [{ id: 'clip', startTick: 0, durationTicks: 3840,
        notes: [{ tick: 0, duration: 1920, pitch: 60, velocity: 112, glideCents: 1200, pan: 1, brightness: 0.5, pressure: 0.2 }] }] }];
    const stats = await page.evaluate(async project => {
      const { master: { buffer } } = await window.__MUSE_HEADLESS__.renderProject({ project });
      const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
      const count = start => {
        let n = 0;
        for (let i = start; i < start + 6400; i++) if (right[i] < 0 && right[i + 1] >= 0) n++;
        return n;
      };
      return [left.some(x => Math.abs(x) > 0.00001), count(4000), count(39000)];
    }, project);
    assert.ok(!stats[0] && stats[1] > 0 && stats[2] > stats[1] * 1.3, patchId + ' ' + stats);
  }
});

test('mixed meter render ranges use score ticks including the 7/8 bridge', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const project = createEmptyProjectV2({ totalBars: 3, initialBpm: 120 });
  project.transport.timeSignatures = [{ bar: 2, numerator: 7, denominator: 8 }, { bar: 3, numerator: 4, denominator: 4 }];
  project.tracks = [{ id: 'a', name: 'Note', kind: 'instrument', instrument: { patchId: 'basic-sine' },
    channel: { gainDb: -6, pan: 0, mute: false, solo: false },
    clips: [{ id: 'clip', startTick: 7200, durationTicks: 3840,
      notes: [{ tick: 0, duration: 120, pitch: 60, velocity: 112 }] }] }];
  const result = await page.evaluate(async project => {
    const api = window.__MUSE_HEADLESS__;
    const render = async (startBar, endBar) => {
      const { master } = await api.renderProject({ project, startBar, endBar });
      return [master.buffer.length, master.buffer.getChannelData(0).findIndex(v => Math.abs(v) > 0.0001)];
    };
    return [await render(2, 2), await render(3, 3)];
  }, project);
  assert.equal(result[1][0] - result[0][0], 12000);
  assert.equal(result[0][1], -1);
  assert.ok(result[1][1] >= 0 && result[1][1] < 500);
});

test('browser preserves M13 timing, sliced zones, synth automation and expressions after live DSP edits', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.stack));
  await page.goto('http://127.0.0.1:' + server.address().port + '/index.html');
  const doc = createEmptyProjectV2();
  doc.transport.groove = { enabled: true, template: 'shuffle', amountPct: 80 };
  doc.assets = { hit: { kind: 'audio', uri: 'assets/hit.wav' } };
  const channel = { gainDb: -6, pan: 0, mute: false, solo: false };
  doc.tracks = [
    { id: 'a', name: 'Glide', kind: 'instrument', channel, instrument: { patchId: 'synth-pad', params: { 'synth:Global Volume': 0.6 } },
      groove: { enabled: true, template: 'swing-54', amountPct: 60 }, swing: 0.08,
      automation: { 'synth:Global Volume': { points: [{ tick: 0, value: 0.8 }] } },
      clips: [{ id: 'x', startTick: 0, durationTicks: 3840, notes: [
        { pitch: 60, velocity: 98, tick: 0, duration: 960, glideCents: 700, pan: 0.3, brightness: 0.2, pressure: 0.5 }] }] },
    { id: 'b', name: 'Cuts', kind: 'instrument', channel, clips: [], instrument: { patchId: 'user-sampler',
      zones: [{ assetId: 'hit', offsetSec: 0.25, endSec: 0.5, oneShot: true }] } },
  ];
  await page.setInputFiles('#projectFile', { name: 'm13.muse.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) });
  await page.waitForFunction(() => !document.getElementById('btnProjectImport').disabled);
  assert.deepEqual(errors, []);
  const labels = (await page.locator('.route-badge').allTextContents()).join(' ');
  for (const text of ['Groove', 'Note Expr / Glide', 'Synth Param Auto', 'Sliced Sampler']) assert.ok(labels.includes(text), labels);
  for (const type of ['stereo-imager', 'bus-limiter']){
    const editor = page.locator('#masterRouteEditor [data-route-effect="' + type + '"]');
    await editor.locator('input[type="checkbox"]').evaluate(el => el.click());
    assert.ok(await editor.locator('input[type="range"]').count() >= 4);
  }
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), page.click('#btnProjectExportV2')]);
  const saved = validateProjectV2(JSON.parse(await fs.readFile(await download.path(), 'utf8')));
  assert.deepEqual(saved.transport, doc.transport);
  assert.deepEqual(saved.tracks, doc.tracks);
  assert.deepEqual(saved.master.inserts.map(f => f.type), ['stereo-imager', 'bus-limiter']);
  assert.deepEqual(errors, []);
});

test('auto-unmask only attenuates accompaniment stems during lead notes', async t => {
  const store = new SessionStore(), backend = new WebHeadlessBackend();
  const call = createToolHandler(store, backend);
  t.after(() => backend.dispose());
  store.session.setArrangementStructure({ totalBars: 4 });
  for (const role of ['pad', 'lead']){
    store.session.configureTrack({ action: 'add', role, trackId: role });
    store.session.writeClipNotes({ trackId: role, startBar: 1, endBar: 4, notes:
      (role === 'pad' ? [1,2,3,4] : [3,4]).map(bar => ({ bar, beat: 1, durationBeats: 3, pitch: 84, velocity: 120 })) });
  }
  await call('audio_auto_mix', { startBar: 1, endBar: 4 });
  const project = store.session.getProject();
  const fx = project.tracks[0].channel.inserts.find(f => f.id === 'auto-unmask');
  assert.equal(fx.sidechainSourceId, 'lead');
  async function level(startBar){
    const result = await backend.analyzeMix({ project, startBar, endBar: startBar + 1, includeStems: true });
    return result.stems[0].integratedLufs;
  }
  const solo = await level(1), overlap = await level(3);
  fx.enabled = false;
  assert.ok(Math.abs(solo - await level(1)) < 1e-6);
  assert.ok(overlap < await level(3) - 0.1);
});

test('a keyed Aux VCA releases the stereo delay tail after the lead stops', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const { session } = new SessionStore();
  session.setArrangementStructure({ initialBpm: 120 });
  session.configureBus({ busId: 'echo', kind: 'aux' });
  for (const trackId of ['send', 'lead']){
    session.configureTrack({ action: 'add', trackId });
    session.writeClipNotes({ trackId, startBar: 1, endBar: 1,
      notes: [{ tick: 0, pitch: 69, duration: 1440, velocity: 127 }] });
  }
  session.setChannelStrip({ trackId: 'send', sends: [{ busId: 'echo', gainDb: 0 }] });
  session.configureBus({ busId: 'echo', inserts: [
    { id: 'delay', type: 'stereo-delay', enabled: true, params: { timeMs: 400, mixPct: 100, pingPongPct: 0 } },
    { id: 'duck', type: 'vca-compressor', enabled: true, sidechainSourceId: 'lead',
      params: { thresholdDb: -40, ratio: 10, releaseMs: 40 } },
  ] });
  const [during, after] = await page.evaluate(async project => {
    const { stems } = await window.__MUSE_HEADLESS__.renderProject({ project, stems: true, includeReturns: true });
    const x = stems.find(s => s.trackId === 'echo').buffer.getChannelData(0);
    return [0.6, 1.05].map(t => Math.max(...x.slice(t * 48000, t * 48000 + 2400)));
  }, session.getProject());
  assert.ok(after > during * 2 && during > 0, JSON.stringify({ during, after }));
});

test('equal-power comp has continuous quadrature audio and constant RMS at the seam', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const { session } = new SessionStore();
  session.setArrangementStructure({ totalBars: 2, initialBpm: 120 });
  session.compTrack({ alignToTimeline: true, crossfadeMs: 40, segments: [1,2].map(bar => ({
    startBar: bar, endBar: bar, assetId: 'a' + bar, asset: { kind: 'audio', uri: 'assets/take' + bar + '.wav', durationSec: 4 },
  })) });
  const project = session.getProject();
  assert.equal(project.tracks[0].clips[1].audioOffsetSec, 2 - 38 / 1920);
  const { db, jump } = await page.evaluate(async project => {
    const { startTimelineAudio } = await import('../src/audio/timeline-audio.js');
    const ctx = new OfflineAudioContext(1, 192000, 48000);
    const clips = project.tracks[0].clips.map((c, i) => {
      const buffer = ctx.createBuffer(1, 192000, 48000);
      const data = buffer.getChannelData(0);
      for (let n = 0; n < data.length; n++) data[n] = Math.sin(n * Math.PI / 24 + i * Math.PI / 2);
      return { ...c, buffer, start: c.startTick, end: c.startTick + c.durationTicks };
    });
    startTimelineAudio(ctx, ctx.destination, project, clips, 0, 0, 7680);
    const data = (await ctx.startRendering()).getChannelData(0);
    const db = [];
    let jump = 0;
    for (let start = 94800; start < 97200; start += 240){
      let sum = 0;
      for (let i = start; i < start + 240; i++){
        sum += data[i] ** 2;
        jump = Math.max(jump, Math.abs(data[i] - data[i - 1]));
      }
      db.push(10 * Math.log10(sum / 120));
    }
    return { db, jump };
  }, project);
  assert.ok(db.every(n => Math.abs(n) <= 0.35) && jump < 0.15, JSON.stringify({ db, jump }));
});

test('browser promotes embedded audio, verifies hashes and preserves decoded samples', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  await page.evaluate(async doc => {
    const { writeMusepack, readMusepack } = await import('../src/ui/project-v2.js');
    const { encodeWav } = await import('../src/audio/render-engine.js');
    const data = Float32Array.from({ length: 4800 }, (_, i) => 0.2 * Math.sin(i / 10));
    const wav = await encodeWav({ length: data.length, numberOfChannels: 2, sampleRate: 48000, getChannelData: () => data }).arrayBuffer();
    doc.assets = { sample: { kind: 'audio', uri: 'data:audio/wav;base64,' + btoa(String.fromCharCode(...new Uint8Array(wav))) } };
    const { project, assets } = await readMusepack(new Blob([await writeMusepack(doc)]));
    const { uri, sha256 } = project.assets.sample;
    if (uri !== 'muse-asset://' + sha256 + '.wav' || !doc.assets.sample.uri.startsWith('data:')) throw Error('Promotion failed');
    const context = new OfflineAudioContext(2, data.length, 48000);
    const [a, b] = await Promise.all([wav, assets.get(uri).slice(0)].map(bytes => context.decodeAudioData(bytes)));
    if (a.getChannelData(0).some((v, i) => v !== b.getChannelData(0)[i])) throw Error('PCM mismatch');
    for (const raw of [null, new Uint8Array(4)]){
      try { await writeMusepack(project, { fetchAsset: () => raw }); }
      catch (e) { if (/Missing|mismatch/.test(e.message)) continue; throw e; }
      throw Error('Missing or corrupt audio accepted');
    }
  }, createEmptyProjectV2());
});

test('M14 custom groove, delay controls, key and fade badges survive UI edits', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + server.address().port + '/index.html');
  const { session } = new SessionStore();
  const groove = { enabled: true, template: 'custom', steps: [0, 0.15], amountPct: 100 };
  session.configureTrack({ action: 'add', trackId: 'lead', groove });
  session.configureTrack({ action: 'add', trackId: 'take', kind: 'audio' });
  session.writeAudioClip({ trackId: 'take', startBar: 1, assetId: 'tone', durationTicks: 960, fadeShape: 'equal_power',
    asset: { kind: 'audio', uri: 'assets/tone.wav', durationSec: 2 } });
  session.setChannelStrip({ trackId: 'take', inserts: [{ id: 'duck', type: 'dynamic-eq', enabled: true, sidechainSourceId: 'lead' }] });
  await page.setInputFiles('#projectFile', { name: 'm14.muse.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(session.getProject())) });
  await page.waitForFunction(() => !document.getElementById('btnProjectImport').disabled);
  const badges = (await page.locator('.route-badge').allTextContents()).join(' ');
  for (const label of ['Custom Groove', 'Ext Sidechain', 'Equal-Power Fade']) assert.ok(badges.includes(label), badges);
  const delay = page.locator('#masterRouteEditor [data-route-effect="stereo-delay"]');
  assert.equal(await delay.locator('input[type="range"]').count(), 8);
  await delay.locator('input[type="checkbox"]').evaluate(el => el.click());
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), page.click('#btnProjectExportV2')]);
  const saved = validateProjectV2(JSON.parse(await fs.readFile(await download.path(), 'utf8')));
  assert.equal(saved.master.inserts[0].type, 'stereo-delay');
  assert.equal(saved.tracks[1].channel.inserts[0].sidechainSourceId, 'lead');
  assert.deepEqual(saved.tracks[0].groove, groove);
  assert.equal(saved.tracks[1].clips[0].fadeShape, 'equal_power');
  assert.deepEqual(errors, []);
});

test('timeline PSOLA follows the project modulation from F to F sharp', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const project = createEmptyProjectV2({ totalBars: 4 });
  project.transport.initialBpm = 120;
  project.harmony.initialKey = { root: 0, scale: 'major' };
  project.harmony.modulations = [{ bar: 3, root: 7, scale: 'major' }];
  const result = await page.evaluate(async project => {
    const { encodeWav } = await import('../src/audio/render-engine.js');
    const { transcribeAudioToMidi } = await import('../src/audio/analysis/pitch.js');
    const { measurePitchDeviation, correctionSchedule } = await import('../src/audio/dsp/pitch-correct.js');
    const x = Float32Array.from({ length: 384000 }, (_,i) => 0.3*Math.sin(i*2*Math.PI*440*2**(-3.9/12)/48000));
    const wav = encodeWav({ length: x.length, numberOfChannels: 2, sampleRate: 48000, getChannelData: () => x });
    const uri = await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(wav);
    });
    project.assets = { f: { kind: 'audio', uri } };
    const clip = { id: 'a', audioAssetId: 'f', startTick: 0, durationTicks: 15360,
      pitchCorrection: { enabled: true, strengthPct: 100, followProjectKey: true } };
    project.tracks.push({ id: 'f', name: 'F', kind: 'audio', instrument: { patchId: 'audio-sample' },
      channel: { gainDb: 0, pan: 0, mute: false, solo: false }, clips: [clip] });
    const { master } = await window.__MUSE_HEADLESS__.renderProject({ project });
    const y = master.buffer.getChannelData(0);
    return { pitches: [1,5].map(s => transcribeAudioToMidi([y.slice(s*48000,(s+1)*48000)],48000)[0].pitch),
      outside: measurePitchDeviation([y],48000,{ keySchedule: correctionSchedule(project,clip) }).outOfScaleNotes };
  }, project);
  assert.deepEqual(result,{ pitches: [65,66], outside: 0 });
});

test('Trance Gate closes with muted key and multiband mastering converges in one edit', async t => {
  const store = new SessionStore(), backend = new WebHeadlessBackend();
  t.after(() => backend.dispose());
  const call = createToolHandler(store,backend);
  for (const trackId of ['pad','key']){
    await call('track_configure',{ action: 'add',trackId });
    await call('clip_write',{ trackId,startBar: 1,endBar: 1,notes: trackId === 'pad'
      ? [{ pitch: 62, tick: 0, duration: 3800, velocity: 115 }]
      : Array.from({ length: 8 }, (_,i) => ({ pitch: 70, velocity: 110, tick: i*480, duration: 100 })) });
  }
  await call('mixer_set_channel',{ trackId: 'pad', inserts: [
    { id: 'gate', type: 'gate-expander', enabled: true, sidechainSourceId: 'key', params: { releaseMs: 20 } }] });
  const level = async () => (await call('audio_analyze_mix',{ includeStems: true })).stems[0].integratedLufs;
  const open = await level();
  await call('mixer_set_channel',{ trackId: 'key', mute: true });
  assert.ok(await level() < open-30);
  store.session.undo();
  await call('audio_auto_mix',{ autoDeEss: true });
  const before = store.session.getProject();
  const { after, master } = await call('audio_auto_master',{ targetLufs: -13, ceilingDbtp: -1, glueMultiband: true, warmthPct: 25 });
  assert.equal(master.multiband.bands.length,3);
  assert.equal(master.quality.saturation.warmth,25);
  assert.ok(Math.abs(after.integratedLufs+13)<=0.3 && after.truePeakDbtp<=-0.95);
  store.session.undo();
  assert.deepEqual(store.session.getProject(),before);
});

test('nested bus bounce sums two branches and exports one parent and its Aux return', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/tests/headless-runner.html');
  const { session: s } = new SessionStore();
  s.configureBus({ busId: 'room', kind: 'aux', inserts: [{ id: 'echo', type: 'stereo-delay', enabled: true }] });
  s.configureBus({ busId: 'drums', sends: [{ busId: 'room', gainDb: -6 }],
    inserts: [{ id: 'limit', type: 'bus-limiter', enabled: true }] });
  for (const [i,busId] of ['core','top'].entries()){
    s.configureBus({ busId, outputBusId: 'drums' });
    const trackId = s.configureTrack({ action: 'add', outputBusId: busId });
    s.writeClipNotes({ trackId, startBar: 1, endBar: 1, notes: [{ tick: i*1920, pitch: 60+i, duration: 960, velocity: 110 }] });
  }
  const result = await page.evaluate(async project => {
    const { renderProject } = window.__MUSE_HEADLESS__;
    const { stems } = await renderProject({ project, stems:true, stemMode:'buses', includeReturns:true });
    const { master } = await renderProject({ project, bounce: { sourceId:'drums',start:0,end:3840 } });
    project.buses[1].mute = true;
    const silent = await renderProject({ project });
    return { ids: stems.map(s => s.trackId), active: stems.every(s => s.buffer.getChannelData(0).some(Boolean)),
      pulses: [0,48000].map(i => master.buffer.getChannelData(0).slice(i,i+20000).some(Boolean)),
      muted: !silent.master.buffer.getChannelData(0).some(Boolean) };
  },s.getProject());
  assert.deepEqual(result,{ ids:['drums','room'],active:true,pulses:[true,true],muted:true });
});

test('M15 console badges and live dynamics survive a browser Musepack download', async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror',e => errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port+'/index.html');
  const { session:s } = new SessionStore();
  s.configureBus({ busId:'room', kind:'aux', inserts:[{ id:'echo',type:'stereo-delay',enabled:true }] });
  s.configureBus({ busId:'band', sends:[{busId:'room',gainDb:-10}] });
  s.configureBus({ busId:'voices', outputBusId:'band' });
  s.writeAutomation({ targetId:'band',param:'send:room',generator:{ startBar:1,endBar:1,shape:'sine',minValue:0,maxValue:1 } });
  s.configureTrack({ action:'add',trackId:'pulse' });
  s.configureTrack({ action:'add',trackId:'vocal',kind:'audio', outputBusId:'voices' });
  s.setChannelStrip({ trackId:'vocal',inserts:[
    {id:'gate',type:'gate-expander',enabled:true,sidechainSourceId:'pulse'},
    {id:'deess',type:'de-esser',enabled:true}] });
  s.writeAudioClip({ trackId:'vocal',startBar:1,assetId:'a',asset:{kind:'audio',uri:'assets/vocal.wav',durationSec:1},
    pitchCorrection:{enabled:true,strengthPct:90,followProjectKey:true} });
  const doc = s.getProject();
  await page.setInputFiles('#projectFile',{ name:'console.muse.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc)) });
  await page.waitForFunction(() => !document.getElementById('btnProjectImport').disabled);
  assert.match(await page.locator('#projectFileStatus').textContent(),/インポートしました/);
  const labels = (await page.locator('.route-badge').allTextContents()).join(' ');
  for (const badge of ['Pitch Corrected','Trance Gate','De-Esser','Subgroup','Group Send']) assert.ok(labels.includes(badge),labels);
  for (const [fx,count] of [['gate-expander',10],['de-esser',7]]){
    const editor = page.locator('#masterRouteEditor [data-route-effect="'+fx+'"]');
    assert.equal(await editor.locator('input[type="range"]').count(),count);
    await editor.locator('input[type="checkbox"]').evaluate(el => el.click());
  }
  const [download] = await Promise.all([page.waitForEvent('download',{timeout:5000}),page.click('#btnProjectExportMusepack')]);
  const { readMusepack } = await import('../src/ui/project-v2.js');
  const { project } = await readMusepack(new Blob([await fs.readFile(await download.path())]));
  assert.deepEqual(project.buses.find(b => b.id === 'band'),doc.buses[1]);
  assert.equal(project.buses.find(b => b.id === 'voices').outputBusId,'band');
  assert.deepEqual(project.tracks[1].clips,doc.tracks[1].clips);
  assert.deepEqual(project.master.inserts.map(i => i.type),['gate-expander','de-esser']);
  assert.deepEqual(errors,[]);
});

test('Separated stems render after Musepack reload',async t=>{
  const store = new SessionStore(), fresh = new SessionStore(), backend = new WebHeadlessBackend();
  const dir = await fs.mkdtemp(join(tmpdir(),'muse-separated-'));
  t.after(async ()=>{
    await Promise.all([store.dispose(),fresh.dispose(),backend.dispose(),fs.rm(dir,{recursive:true,force:true})]);
  });
  const call = createToolHandler(store,backend);
  await call('track_configure',{action:'add',trackId:'tone'});
  await call('clip_write',{trackId:'tone',startBar:1,endBar:1,notes:[{pitch:60,tick:0,duration:2000,velocity:100}]});
  const { assetId } = await call('track_bounce',{sourceId:'tone',startBar:1,endBar:1});
  const { stems } = await call('audio_separate_stems',{assetId});
  for (const track of store.session.getProject().tracks)
    if (!stems.some(s=>s.trackId===track.id)) store.session.setChannelStrip({trackId:track.id,mute:true});
  const path = join(dir,'split.musepack.zip');
  await store.manage({action:'save',path});
  await fresh.manage({action:'load',path});
  const report = await createToolHandler(fresh,backend)('audio_analyze_mix',{startBar:1,endBar:1,includeStems:true});
  assert.equal(report.stems.length,3);
  assert.ok(Number.isFinite(report.master.integratedLufs));
});

test('External multiband key, dynamic boost and stereo phaser render in Chromium',async t=>{
  const store = new SessionStore(), backend = new WebHeadlessBackend();
  t.after(()=>backend.dispose());
  const call = createToolHandler(store,backend);
  for (const trackId of ['bass','kick']){
    await call('track_configure',{action:'add',trackId});
    await call('clip_write',{trackId,startBar:1,endBar:1,notes:[{pitch:40,tick:0,duration:3700,velocity:120}]});
  }
  const render = async inserts=>{
    await call('mixer_set_channel',{trackId:'bass',inserts});
    return (await call('audio_analyze_mix',{startBar:1,endBar:1,includeStems:true})).stems[0].integratedLufs;
  };
  const fx = (type,params)=>({type,params,id:'test',enabled:true});
  const base = await render([]);
  const keyed = [{...fx('multiband-compressor',{lowThresholdDb:-50}),sidechainSourceId:'kick'}];
  assert.ok(await render(keyed)<base-2);
  await call('mixer_set_channel',{trackId:'kick',mute:true});
  assert.ok(Math.abs(await render(keyed)-base)<.25);
  assert.ok(await render([fx('dynamic-eq',{frequencyHz:82,maxBoostDb:6,thresholdDb:-50})])>base+2);
  assert.ok(Math.abs(await render([fx('stereo-phaser',{})])-base)>.1);
});

test('Custom impulse renders through native convolver and survives Musepack reload',async t=>{
  const backend = new WebHeadlessBackend(), store = new SessionStore(), fresh = new SessionStore();
  const dir = await fs.mkdtemp(join(tmpdir(),'muse-ir-render-'));
  t.after(async()=>{
    await Promise.all([backend.dispose(),store.dispose(),fresh.dispose()]);
    await fs.rm(dir,{recursive:true,force:true});
  });
  const call = createToolHandler(store,backend);
  await call('track_configure',{action:'add',trackId:'probe'});
  await call('clip_write',{trackId:'probe',startBar:1,endBar:1,
    notes:[{pitch:60,tick:0,duration:480,velocity:100}]});
  const config = {space:'cathedral',decaySec:1.3,gainDb:12};
  const {busId,assetId} = await call('ir_configure',config);
  await call('mixer_set_channel',{trackId:'probe',sends:[{busId,gainDb:0}]});
  const analyze = {startBar:1,endBar:1,includeStems:false};
  const before = await call('audio_analyze_mix',analyze);
  const path = join(dir,'ir.musepack.zip');
  await store.manage({action:'save',path});
  await fresh.manage({action:'load',path});
  const replay = await createToolHandler(fresh,backend)('audio_analyze_mix',analyze);
  assert.deepEqual(replay,before);
  assert.equal(fresh.session.getProject().assets[assetId].kind,'audio-ir');
  await call('bus_configure',{busId,mute:true});
  const dry = await call('audio_analyze_mix',analyze);
  assert.notEqual(before.master.integratedLufs,dry.master.integratedLufs);
});

test('M16 live controls and timeline badges persist through Musepack',async t => {
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer();
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror',e => errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port+'/index.html');
  const { session:s } = new SessionStore();
  s.configureBus({ busId:'room', kind:'aux', inserts:[{ id:'echo',type:'stereo-delay',enabled:true }] });
  s.configureBus({ busId:'band', sends:[{busId:'room',gainDb:-10}] });
  s.configureBus({ busId:'voices', outputBusId:'band' });
  s.writeAutomation({ targetId:'band',param:'send:room',generator:{ startBar:1,endBar:1,shape:'sine',minValue:0,maxValue:1 } });
  s.configureTrack({ action:'add',trackId:'pulse' });
  s.configureTrack({ action:'add',trackId:'vocal',kind:'audio', outputBusId:'voices' });
  s.setChannelStrip({ trackId:'vocal',inserts:[
    {id:'mb',type:'multiband-compressor',enabled:true,sidechainSourceId:'pulse'},
    {id:'rotate',type:'stereo-phaser',enabled:true},
    {id:'air',type:'dynamic-eq',enabled:true,params:{maxBoostDb:5}}] });
  s.writeAudioClip({ trackId:'vocal',startBar:1,assetId:'a',asset:{kind:'audio',uri:'assets/vocal.wav',durationSec:1},
    pitchCorrection:{enabled:true,strengthPct:90,followProjectKey:true} });
  const doc = s.getProject();
  await page.setInputFiles('#projectFile',{ name:'console.muse.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc)) });
  await page.waitForFunction(() => !document.getElementById('btnProjectImport').disabled);
  assert.match(await page.locator('#projectFileStatus').textContent(),/インポートしました/);
  const labels = (await page.locator('.route-badge').allTextContents()).join(' ');
  for (const badge of ['Pitch Corrected','Multiband SC','Stereo Phaser','Dynamic Boost','Subgroup','Group Send']) assert.ok(labels.includes(badge),labels);
  for (const [fx,count] of [['multiband-compressor',12],['stereo-phaser',7],['dynamic-eq',7]]){
    const editor = page.locator('#masterRouteEditor [data-route-effect="'+fx+'"]');
    assert.equal(await editor.locator('input[type="range"]').count(),count);
    await editor.locator('input[type="checkbox"]').evaluate(el => el.click());
  }
  const [download] = await Promise.all([page.waitForEvent('download',{timeout:5000}),page.click('#btnProjectExportMusepack')]);
  const { readMusepack } = await import('../src/ui/project-v2.js');
  const { project } = await readMusepack(new Blob([await fs.readFile(await download.path())]));
  assert.deepEqual(project.buses.find(b => b.id === 'band'),doc.buses[1]);
  assert.equal(project.buses.find(b => b.id === 'voices').outputBusId,'band');
  assert.deepEqual(project.tracks[1].clips,doc.tracks[1].clips);
  assert.deepEqual(project.master.inserts.map(i => i.type),['multiband-compressor','stereo-phaser','dynamic-eq']);
  assert.deepEqual(errors,[]);
});

test('M17 browser sliders and formant badge preserve portable IR on export',async t=>{
  const browser = await launchBrowser();
  if (!browser) return t.skip('No Chromium');
  const server = createDevServer(), store = new SessionStore();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const dir = await fs.mkdtemp(join(tmpdir(),'muse-live-ir-'));
  t.after(async()=>{ await browser.close(); server.close(); await store.dispose(); await fs.rm(dir,{recursive:true,force:true}); });
  const page = await browser.newPage(), errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port+'/index.html');
  const {assetId,busId} = await store.configureImpulse({decaySec:.6});
  const s = store.session;
  s.configureTrack({action:'add',trackId:'take',kind:'audio'});
  s.writeAudioClip({trackId:'take',startBar:1,assetId:'source',
    asset:{kind:'audio',uri:'assets/instruments/sfz-demo/soft.wav',durationSec:.25},
    formantCents:120,preserveFormants:true});
  s.setChannelStrip({trackId:'take',inserts:[{id:'flange',type:'stereo-flanger',enabled:true}],
    sends:[{busId,gainDb:-12}]});
  const input = join(dir,'input.musepack.zip');
  await store.manage({action:'save',path:input});
  await page.setInputFiles('#projectFile',{name:'session.musepack.zip',mimeType:'application/zip',buffer:await fs.readFile(input)});
  await page.waitForFunction(()=>document.getElementById('projectFileStatus').textContent.includes('インポート'),null,{timeout:10000})
    .catch(async error=>{ throw new Error((await page.locator('#projectFileStatus').textContent())+' '+errors.join(' '),{cause:error}); });
  assert.match(await page.locator('#projectFileStatus').textContent(),/インポートしました/);
  const badges = (await page.locator('.route-badge').allTextContents()).join(' ');
  assert.match(badges,/Formant/);
  assert.match(badges,/Stereo Flanger/);
  for (const [type,count] of [['stereo-flanger',7],['shimmer-reverb',6],['convolution-reverb',4]]) {
    const editor = page.locator('#masterRouteEditor [data-route-effect="'+type+'"]');
    assert.equal(await editor.locator('input[type="range"]').count(),count);
    await editor.locator('input[type="checkbox"]').evaluate(el=>el.click());
  }
  const [download] = await Promise.all([page.waitForEvent('download',{timeout:5000}),page.click('#btnProjectExportMusepack')]);
  const {readMusepack} = await import('../src/ui/project-v2.js');
  const {project,assets} = await readMusepack(new Blob([await fs.readFile(await download.path())]));
  assert.equal(project.tracks[0].clips[0].formantCents,120);
  assert.equal(project.tracks[0].clips[0].preserveFormants,true);
  assert.equal(project.buses.find(b=>b.id===busId).inserts[0].assetId,assetId);
  assert.ok(assets.has(project.assets[assetId].uri));
  assert.equal(project.master.inserts.length,3);
  assert.deepEqual(errors,[]);
});
