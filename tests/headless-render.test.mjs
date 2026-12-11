import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

import { createDevServer } from '../tools/dev-server.mjs';
import { measureObjectiveAudioMetrics } from '../src/audio/analysis/diagnostics.js';

const LINUX_BROWSER_CANDIDATES = [
  process.env.CHROMIUM_PATH,
  process.env.CHROME_PATH,
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
].filter(Boolean);

async function launchBrowser() {
  for (const executablePath of LINUX_BROWSER_CANDIDATES) {
    if (existsSync(executablePath)) {
      try {
        return await chromium.launch({ executablePath, headless: true });
      } catch {}
    }
  }
  for (const channel of ['chrome', 'msedge']) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch {}
  }
  try {
    return await chromium.launch({ headless: true });
  } catch (err) {
    if (process.env.CI_REQUIRE_BROWSER === '1') throw err;
    return null;
  }
}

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

  await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'networkidle' });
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
