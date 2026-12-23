import test from 'node:test';
import assert from 'node:assert/strict';

import { measureObjectiveAudioMetrics } from '../src/audio/analysis/diagnostics.js';
import { buildMixAnalysisReport } from '../src/audio/analysis/report.js';
import { measure7BandRmsDbfs, measureLowBandSideDbfs } from '../src/audio/analysis/spectrum.js';

function tone(frequency, sampleRate, seconds = 1, amplitude = 1){
  return Float32Array.from({ length: sampleRate * seconds },
    (_, frame) => amplitude * Math.sin(2 * Math.PI * frequency * frame / sampleRate));
}

for (const sampleRate of [44100, 48000]){
  test(`seven-band FFT separates tones and preserves their RMS at ${sampleRate} Hz`, () => {
    for (const [frequency, band] of [
      [40, 'sub_20_60'],
      [100, 'bass_60_150'],
      [250, 'lowMid_150_400'],
      [1000, 'mid_400_2k'],
      [4000, 'presence_2k_6k'],
      [9000, 'brilliance_6k_12k'],
      [15000, 'air_12k_20k'],
    ]){
      const signal = tone(frequency, sampleRate);
      const bands = measure7BandRmsDbfs([signal], sampleRate);
      for (const [other, dbfs] of Object.entries(bands)){
        if (other !== band) assert.ok(bands[band] - dbfs >= 15, `${band} versus ${other}`);
      }
      assert.ok(Math.abs(bands[band] - 10 * Math.log10(0.5)) < 0.1);
    }

    const left = tone(100, sampleRate, 1.375, 0.25);
    const right = tone(9000, sampleRate, 1.375, 0.5);
    const bands = measure7BandRmsDbfs([left, right], sampleRate);
    const totalPower = Object.values(bands).reduce((sum, dbfs) => sum + 10 ** (dbfs / 10), 0);
    const samplePower = (left.reduce((sum, sample) => sum + sample ** 2, 0)
      + right.reduce((sum, sample) => sum + sample ** 2, 0)) / (2 * left.length);
    assert.ok(Math.abs(totalPower - samplePower) < 0.0001);
  });
}

test('low-band side RMS follows stereo polarity and attenuates high frequencies', () => {
  const sampleRate = 48000;
  const low = tone(80, sampleRate);
  const high = tone(1000, sampleRate);
  const invert = channel => channel.map(sample => -sample);
  assert.equal(measureLowBandSideDbfs([low], sampleRate), -Infinity);
  assert.ok(measureLowBandSideDbfs([low, low], sampleRate) < -80);
  const lowSide = measureLowBandSideDbfs([low, invert(low)], sampleRate);
  assert.ok(Math.abs(lowSide - 10 * Math.log10(0.5)) < 0.3);
  assert.ok(measureLowBandSideDbfs([high, invert(high)], sampleRate) < lowSide - 20);
  assert.ok(measureLowBandSideDbfs([low, invert(low)], sampleRate, 20) < lowSide - 20);
});

test('mix report includes documented master and stem fields, findings, and maximum short-term LUFS', async () => {
  const sampleRate = 48000;
  const signal = tone(1000, sampleRate, 5);
  signal.fill(0, sampleRate * 3);
  const report = await buildMixAnalysisReport({
    masterChannels: [signal, signal],
    sampleRate,
    startBar: 3,
    endBar: 4,
    arrangementSeconds: 4,
    stems: [{ trackId: 'tone', name: 'Tone', role: 'lead', channels: [signal] }],
  });
  assert.deepEqual(Object.keys(report).sort(), ['master', 'range', 'stems']);
  assert.deepEqual(report.range, { startBar: 3, endBar: 4, sampleRate, durationSec: 5 });

  const metrics = measureObjectiveAudioMetrics([signal, signal], sampleRate);
  const loudSection = measureObjectiveAudioMetrics([signal.subarray(0, 3 * sampleRate),
    signal.subarray(0, 3 * sampleRate)], sampleRate);
  assert.ok(Math.abs(report.master.shortTermMaxLufs - loudSection.shortTermLufs) < 0.01);
  assert.ok(report.master.shortTermMaxLufs > metrics.shortTermLufs + 3);
  const { shortTermLufs, phaseCorrelation, ...masterMetrics } = metrics;
  assert.deepEqual(report.master, {
    ...masterMetrics,
    stereo: { phaseCorrelation, lowBandSideDbfs: -Infinity },
    bandRmsDbfs: measure7BandRmsDbfs([signal, signal], sampleRate),
    findings: [
      { kind: 'peak', first: 0, end: 3 * sampleRate, value: 1, peakFrame: 12, track: null, rate: sampleRate },
      { kind: 'silence', first: 3 * sampleRate, end: 4 * sampleRate, value: 0,
        peakFrame: 3 * sampleRate, track: null, rate: sampleRate },
    ],
  });

  const stemMetrics = measureObjectiveAudioMetrics([signal], sampleRate);
  assert.deepEqual(report.stems, [{
    trackId: 'tone',
    name: 'Tone',
    role: 'lead',
    integratedLufs: stemMetrics.integratedLufs,
    truePeakDbtp: stemMetrics.truePeakDbtp,
    crestFactorDb: stemMetrics.crestFactorDb,
    lraLu: stemMetrics.lraLu,
    stereo: { phaseCorrelation: stemMetrics.phaseCorrelation, lowBandSideDbfs: measureLowBandSideDbfs([signal], sampleRate) },
    bandRmsDbfs: measure7BandRmsDbfs([signal], sampleRate),
  }]);
});

test('empty and silent PCM have no measurable band levels', async () => {
  const sampleRate = 8000;
  const silent = new Float32Array(sampleRate);
  const report = await buildMixAnalysisReport({ masterChannels: [silent], sampleRate });
  assert.deepEqual(report.range, { startBar: 1, endBar: 1, sampleRate, durationSec: 1 });
  assert.equal(report.master.shortTermMaxLufs, -Infinity);
  assert.equal(report.master.findings[0].kind, 'silence');
  assert.deepEqual(report.stems, []);

  const empty = await buildMixAnalysisReport({ masterChannels: [], sampleRate });
  assert.equal(empty.range.durationSec, 0);
  assert.deepEqual(empty.master.findings, []);
  for (const value of Object.values(empty.master.bandRmsDbfs)) assert.equal(value, -Infinity);
  assert.deepEqual(report.master.bandRmsDbfs, empty.master.bandRmsDbfs);
});

test('phase warnings use score beats and bar contours exclude post-roll', async () => {
  const { createEmptyProjectV2 } = await import('../src/core/schema-v2.js');
  const project = createEmptyProjectV2({ totalBars: 2, initialBpm: 120 });
  project.transport.timeSignatures = [{ bar: 2, numerator: 7, denominator: 8 }];
  const left = tone(440, 48000, 5, 0.2);
  const right = left.map((x, i) => i >= 120000 && i < 148800 ? -0.9 * x : x);
  const report = await buildMixAnalysisReport({ project, startBar: 1, endBar: 2, sampleRate: 48000,
    masterChannels: [left, right], includeBarMetrics: true });
  assert.deepEqual(report.bars.map(b => b.durationSec), [2, 1.75]);
  assert.equal(report.bars[0].phaseCorrelation, 1);
  assert.ok(report.bars.every(b => Number.isFinite(b.rmsDbfs)));
  const phase = report.master.findings.filter(f => f.kind === 'phase-cancellation');
  assert.deepEqual(phase.map(f => [f.startBar, f.startBeat, f.endBar, f.correlation]), [[2, 3, 2, -1]]);
  const mono = await buildMixAnalysisReport({ project, endBar: 2, sampleRate: 48000, masterChannels: [left, left] });
  assert.ok(!mono.bars && !mono.master.findings.some(f => f.kind === 'phase-cancellation'));
});

test('Delivery is opt-in, leaves master untouched and rejects silence',async()=>{
  const sampleRate = 48000;
  for (const amplitude of [0,.3]){
    const signal = Float32Array.from({length:sampleRate},(_,i)=>amplitude*Math.sin(i*Math.PI/24));
    const options = { masterChannels:[signal,signal], sampleRate, startBar:1,endBar:1 };
    const original = await buildMixAnalysisReport(options);
    assert.deepEqual(await buildMixAnalysisReport({...options,includeDelivery:false}),original);
    const {delivery,...rest} = await buildMixAnalysisReport({...options,includeDelivery:true});
    assert.deepEqual(rest,original);
    assert.equal(Object.keys(delivery.targets).length,5);
    if (amplitude){
      assert.ok(Number.isFinite(delivery.momentaryMaxLufs));
      assert.equal(delivery.targets.spotify.penaltyDb,Math.min(0,-14-original.master.integratedLufs));
      assert.equal(delivery.targets.ebu_r128.targetLufs,-23);
    } else {
      assert.equal(delivery.momentaryMaxLufs,-Infinity);
      assert.equal(JSON.parse(JSON.stringify(delivery)).momentaryMaxLufs,null);
      assert.ok(Object.values(delivery.targets).every(t=>!t.compliant));
    }
  }
});
