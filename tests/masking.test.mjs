import assert from 'node:assert/strict';
import test from 'node:test';
import { createMaskingAnalysis } from '../src/audio/analysis/masking.js';

const sampleRate = 48000;

function tone(hz, start, end, amplitude = 0.3) {
  return Float32Array.from({ length: sampleRate * 1.5 }, (_, frame) => {
    const seconds = frame / sampleRate;
    return seconds >= start && seconds < end ? amplitude * Math.sin(2 * Math.PI * hz * seconds) : 0;
  });
}

function analyze(signals, duration = 1) {
  const analysis = createMaskingAnalysis(sampleRate, duration);
  for (const [index, signal] of signals.entries()) {
    analysis.addStem({ trackId: `track-${index + 1}`, name: `Track ${index + 1}`, channels: [signal] });
  }
  return analysis.report();
}

test('masking reports only the time interval and ERB band containing overlapping tones', () => {
  const signals = [tone(440, 0, 0.7), tone(440, 0.25, 0.7), tone(2000, 0, 0.7)];
  const result = analyze(signals);
  assert.equal(result.windowMs, 100);
  assert.equal(result.hopMs, 50);
  assert.ok(result.findings.length > 0);
  assert.deepEqual(result, analyze(signals));
  const { tracks, startSec, endSec, lowHz, highHz, score } = result.findings[0];
  assert.deepEqual(tracks.map(track => track.trackId), ['track-1', 'track-2']);
  assert.ok(startSec >= 0.15 && startSec < 0.35);
  assert.ok(endSec >= 0.65 && endSec <= 0.8);
  assert.ok(lowHz <= 440 && highHz > 440);
  assert.ok(score > 0.8 && score <= 1);
  assert.ok(result.findings.every(item => item.tracks.every(track => track.trackId !== 'track-3')));
});

test('masking ignores disjoint, silent, quiet, transient and out-of-range energy', () => {
  const target = tone(440, 0, 0.6);
  assert.deepEqual(analyze([target, tone(2000, 0, 0.6)]).findings, []);
  assert.deepEqual(analyze([target, tone(440, 0.75, 1.25)]).findings, []);
  assert.deepEqual(analyze([target, new Float32Array(target.length)]).findings, []);
  assert.deepEqual(analyze([target, tone(440, 0, 0.6, 0.0001)]).findings, []);
  assert.deepEqual(analyze([target, tone(440, 0.2, 0.21)]).findings, []);
  assert.deepEqual(analyze([tone(440, 1, 1.5), tone(440, 1, 1.5)]).findings, []);
});
