import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

import {
  V2_PPQN,
  TICKS_PER_BEAT,
  V1_TO_V2_TICK_SCALE,
  midiFreq,
  midiName,
  normalizeEq,
  validEq,
} from '../src/core/constants.js';
import {
  v1TickToV2,
  v2TickToV1,
  tempoAtTick,
  secondsBetweenTicks,
} from '../src/core/timeline.js';
import { createEmptyProjectV2 } from '../src/core/schema-v2.js';
import { buildMixAnalysisReport } from '../src/audio/analysis/report.js';
import { LoudnessMeter } from '../src/audio/analysis/loudness.js';
import { measureObjectiveAudioMetrics } from '../src/audio/analysis/diagnostics.js';

test('960 PPQN constants and lossless V1 <-> V2 tick scaling', () => {
  assert.equal(V2_PPQN, 960);
  assert.equal(TICKS_PER_BEAT, 12);
  assert.equal(V1_TO_V2_TICK_SCALE, 80);

  // 960 PPQN divides cleanly for triplets (3), quintuplets (5), sextuplets (6), and 128th notes (32 per beat)
  for (const divisor of [2, 3, 4, 5, 6, 8, 10, 12, 15, 16, 24, 32, 48, 64, 80, 96, 120]) {
    assert.equal(V2_PPQN % divisor, 0, `960 PPQN must be divisible by ${divisor}`);
  }

  for (const v1Tick of [0, 1, 3, 4, 12, 48, 767]) {
    const v2 = v1TickToV2(v1Tick);
    assert.equal(Number.isInteger(v2), true);
    assert.equal(v2TickToV1(v2), v1Tick);
  }
});

test('timeline tempo integral matches exactly between V1 (12 TPB) and V2 (960 PPQN)', () => {
  const v1Project = {
    bpm: 120,
    tempoMap: [
      { bar: 1, bpm: 120, curve: 'linear' },
      { bar: 3, bpm: 150, curve: 'step' },
      { bar: 4, bpm: 90, curve: 'step' },
    ],
  };

  const v2Project = {
    transport: {
      ppqn: 960,
      initialBpm: 120,
      initialTimeSignature: [4, 4],
      tempoMap: [
        { tick: 0, bpm: 120, curve: 'linear' },
        { tick: 2 * 3840, bpm: 150, curve: 'step' },
        { tick: 3 * 3840, bpm: 90, curve: 'step' },
      ],
    },
  };

  for (const v1Tick of [0, 12, 24, 48, 72, 96, 144, 180]) {
    const v2Tick = v1TickToV2(v1Tick);
    assert.ok(
      Math.abs(tempoAtTick(v1Project, v1Tick) - tempoAtTick(v2Project, v2Tick)) < 1e-12,
      `tempoAtTick mismatch at v1=${v1Tick}`
    );
    const secV1 = secondsBetweenTicks(v1Project, 0, v1Tick);
    const secV2 = secondsBetweenTicks(v2Project, 0, v2Tick);
    assert.ok(
      Math.abs(secV1 - secV2) < 1e-12,
      `secondsBetweenTicks mismatch at v1=${v1Tick}: ${secV1} vs ${secV2}`
    );
  }
});

test('objective audio metrics: BS.1770 LUFS, 4x FIR True Peak, Crest Factor, and Phase Correlation', () => {
  const sampleRate = 48000;
  const frames = sampleRate * 2; // 2.0 seconds
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);

  // Full-scale 1 kHz stereo sine wave (in-phase)
  for (let i = 0; i < frames; i++) {
    const s = Math.sin((2 * Math.PI * 1000 * i) / sampleRate);
    left[i] = s;
    right[i] = s;
  }

  const metrics = measureObjectiveAudioMetrics([left, right], sampleRate);
  assert.ok(metrics.truePeakDbtp > -0.05 && metrics.truePeakDbtp < 0.05);
  assert.ok(Math.abs(metrics.crestFactorDb - 3.0103) < 0.05);
  assert.ok(Math.abs(metrics.phaseCorrelation - 1.0) < 1e-6);
  // ITU-R BS.1770-4 compliance: 0 dBFS stereo 1 kHz sine wave -> ~0.0 LUFS (within ±0.15 LU)
  assert.ok(
    Math.abs(metrics.integratedLufs - 0.0) < 0.15,
    `Expected ~0.0 LUFS for 0 dBFS stereo 1 kHz sine, got ${metrics.integratedLufs}`
  );

  // Anti-phase stereo correlation check (-1.0)
  const invertedRight = right.map(v => -v);
  const antiMetrics = measureObjectiveAudioMetrics([left, invertedRight], sampleRate);
  assert.ok(Math.abs(antiMetrics.phaseCorrelation - (-1.0)) < 1e-6);

  // Inter-sample peak detection (+0.75, +0.75, -0.75, -0.75 -> true peak exceeds 0.75 sample peak)
  const ispMeter = new LoudnessMeter(sampleRate, 1);
  const ispSignal = new Float32Array(4800);
  for (let i = 0; i < ispSignal.length; i++) {
    ispSignal[i] = (i % 4 < 2 ? 1 : -1) * 0.75;
  }
  ispMeter.push([ispSignal], 0, ispSignal.length, false);
  const samplePeakDb = 20 * Math.log10(0.75);
  assert.ok(
    ispMeter.read().truePeak > samplePeakDb + 1.5,
    '4x FIR true peak should detect inter-sample peaks above sample peak'
  );
});

test('Project IR v2 JSON Schema enforces 960 PPQN and engine-agnostic instrumentSpec', async () => {
  const schemaText = await fs.readFile(new URL('../docs/project-ir-v2.schema.json', import.meta.url), 'utf8');
  const schema = JSON.parse(schemaText);
  assert.equal(schema.properties.schema.const, 'muse-daw.project/v2');
  assert.equal(schema.properties.transport.properties.ppqn.const, 960);
  assert.equal(schema.$defs.instrumentSpec.properties.bindings, undefined);
  assert.deepEqual(schema.$defs.instrumentSpec.required, ['patchId']);

  // Core helpers sanity check
  assert.equal(midiName(60), 'C4');
  assert.equal(midiFreq(69), 440);
  assert.equal(validEq(normalizeEq()), true);
});

test('LRA uses gated 3 s windows with 100 ms hops and a separate relative threshold', () => {
  const rate = 8000;
  function range(seconds, db) {
    const samples = Float32Array.from({ length: rate * seconds }, (_, i) =>
      Math.sin(2 * Math.PI * 1000 * i / rate) * 10 ** ((i < rate * seconds / 2 ? -12 : db) / 20));
    return measureObjectiveAudioMetrics([samples], rate).lraLu;
  }
  assert.equal(range(3, -12), null);
  const steady = range(3.1, -12);
  assert.ok(Number.isFinite(steady) && steady < 0.01);
  assert.ok(Math.abs(range(16, -24) - 12) < 0.01);
  assert.ok(Math.abs(range(16, -30) - 18) < 0.01);
  assert.equal(measureObjectiveAudioMetrics([new Float32Array(4 * rate)], rate).lraLu, null);
  // Fewer than 10% of retained windows straddle the level change.
  const gated = range(70, -55);
  assert.ok(Number.isFinite(gated) && gated < 0.01);
});

test('locates master and stem peaks on beat four after a meter change and a linear tempo ramp', async () => {
  const project = createEmptyProjectV2({ totalBars: 4 });
  const sampleRate = 48000;
  project.transport.timeSignatures = [{ bar: 2, numerator: 3, denominator: 4 }, { bar: 3, numerator: 4, denominator: 4 }];
  project.transport.tempoMap = [{ tick: 3840, bpm: 96, curve: 'linear' }, { tick: 10560, bpm: 140 }];
  const frame = tick => Math.round(secondsBetweenTicks(project, 3840, tick) * sampleRate);
  const signal = new Float32Array(frame(10560));
  signal[frame(9600)] = 1.25;
  const { master, stems } = await buildMixAnalysisReport({ project, sampleRate, startBar: 2, endBar: 3,
    masterChannels: [signal], stems: [{ trackId: 'hit', name: 'Hit', channels: [signal] }] });
  for (const { findings } of [master, stems[0]]) {
    const peak = findings.find(f => f.kind === 'peak');
    assert.equal(peak.peakFrame, frame(9600));
    assert.equal(peak.peakBar, 3);
    assert.equal(peak.peakBeat, 4);
    assert.equal(peak.startBar, 3);
    assert.equal(peak.endBar, 3);
    assert.ok(peak.startBeat >= 3 && peak.startBeat <= 4);
    assert.equal(peak.valueDb, 20 * Math.log10(1.25));
  }
  const silence = master.findings.find(f => f.kind === 'silence');
  assert.deepEqual([silence.startBar, silence.startBeat], [2, 1]);
});

test('16-bit TPDF dither suppresses quantization harmonics on low-level tones while default stays undithered', async () => {
  const { encodeWav } = await import('../src/audio/render-engine.js');
  const sampleRate = 48000;
  const length = 4800;
  const amp = 10 ** (-75 / 20);
  const signal = Float32Array.from({ length }, (_, i) => amp * Math.sin(2 * Math.PI * 1000 * i / sampleRate));
  const buffer = { numberOfChannels: 1, sampleRate, length, getChannelData: () => signal };

  function binDb(bytes, freq) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const k = freq * length / sampleRate;
    let re = 0, im = 0;
    for (let n = 0; n < length; n++) {
      const s = view.getInt16(44 + n * 2, true) / 32768;
      const angle = 2 * Math.PI * k * n / length;
      re += s * Math.cos(angle);
      im -= s * Math.sin(angle);
    }
    return 20 * Math.log10((2 * Math.hypot(re, im)) / length + 1e-12);
  }

  const defaultBytes = new Uint8Array(await encodeWav(buffer, 'pcm16').arrayBuffer());
  const offBytes = new Uint8Array(await encodeWav(buffer, 'pcm16', { dither: false }).arrayBuffer());
  const ditherBytes = new Uint8Array(await encodeWav(buffer, 'pcm16', { dither: true }).arrayBuffer());
  assert.deepEqual(defaultBytes, offBytes);
  assert.ok(Math.abs(binDb(ditherBytes, 1000) + 75) < 0.35);
  const oddSpurOff = Math.max(binDb(offBytes, 3000), binDb(offBytes, 5000), binDb(offBytes, 7000));
  const oddSpurDither = Math.max(binDb(ditherBytes, 3000), binDb(ditherBytes, 5000), binDb(ditherBytes, 7000));
  assert.ok(oddSpurOff - oddSpurDither > 15, `Expected TPDF to suppress odd harmonics: off=${oddSpurOff}, dither=${oddSpurDither}`);
});

test('note probability is deterministic, uniform and bounded', async () => {
  const { shouldTriggerNoteProbability: fire } = await import('../src/core/probability.js');
  const run = pass => Array.from({ length: 1000 }, (_, i) => fire(50, 2, i * 240, 42, pass));
  assert.equal(fire(0), false);
  assert.equal(fire(100), true);
  assert.deepEqual(run(0), run(0));
  assert.notDeepEqual(run(0), run(1));
  const count = run(0).filter(Boolean).length;
  assert.ok(count >= 450 && count <= 550, String(count));
});

test('SMF format 1 scales 480 PPQN, running status, FIFO notes and GM metadata', async () => {
  const { parseSmfBytes } = await import('../src/core/midi-smf.js');
  const track = data => [77,84,114,107,0,0,0,data.length + 4,...data,0,255,47,0];
  const bytes = Uint8Array.from([77,84,104,100,0,0,0,6,0,1,0,2,1,224,
    ...track([0,255,81,3,7,161,32,0,255,89,2,255,1,143,0,255,88,4,3,2,24,8]),
    ...track([0,153,36,110,120,36,85,120,36,0,120,36,0,0,185,64,127,0,233,0,64])]);
  const { tracks: [kit], timeSignatures, tempos, keys } = parseSmfBytes(bytes);
  assert.equal(kit.patchId, 'sfz-acoustic-kit');
  assert.deepEqual(kit.notes.map(n => [n.tick, n.duration]), [[0,480],[240,480]]);
  assert.deepEqual(kit.controllers.cc64.points, [{ tick: 720, value: 127 }]);
  assert.equal(kit.controllers.pitch.points[0].value, 8192);
  assert.deepEqual(timeSignatures, [{ tick: 3840, numerator: 3, denominator: 4 }]);
  assert.equal(tempos[0].bpm, 120);
  assert.deepEqual(keys[0], { tick: 0, root: 2, scale: 'minor' });
  assert.throws(() => parseSmfBytes(bytes.slice(0, -1)));
  bytes[12] = 255;
  assert.throws(() => parseSmfBytes(bytes), /SMPTE/);
});
