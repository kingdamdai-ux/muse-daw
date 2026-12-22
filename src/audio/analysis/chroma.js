import { mono } from './pitch.js';
import { inferChroma } from '../../core/harmony.js';

function magnitude(x, angle){
  const k = 2 * Math.cos(angle);
  let a = 0, b = 0;
  for (let i = 0; i < x.length; i++){
    const next = x[i] + k * a - b;
    b = a;
    a = next;
  }
  return Math.sqrt(Math.max(0, a*a + b*b - k*a*b)) / x.length;
}

export function detectAudioHarmony(channels, sampleRate, { bpm = 120, harmonicRhythmBeats = 4 } = {}){
  const signal = mono(channels), width = sampleRate * 60 / bpm * harmonicRhythmBeats;
  if (!(width >= 1 && Number.isFinite(width))) throw new RangeError('Invalid chroma window');
  const windows = [];
  for (let i = 0; Math.round(i * width) < signal.length; i++){
    const first = Math.round(i * width), last = Math.min(signal.length, Math.round((i+1) * width));
    const chroma = Array(12).fill(0), bassChroma = chroma.slice();
    for (let j = first; j < last; j += Math.round(sampleRate * 0.4)){
      const x = signal.subarray(j, Math.min(last, j + Math.round(sampleRate * 0.4)));
      if (x.length < sampleRate * 0.04) continue;
      const frame = x.map((v,n) => v * (1 - Math.cos(2*Math.PI*n/x.length)));
      const spectrum = [];
      for (let m = 28; m <= 95; m++){
        const angle = 2*Math.PI*440 * 2 ** ((m-69)/12) / sampleRate;
        spectrum[m] = Math.max(...[-15,0,15].map(c => magnitude(frame, angle * 2 ** (c/1200))));
      }
      const peak = Math.max(...spectrum.slice(28));
      for (let m = 28; m <= 95; m++){
        const power = Math.max(0, spectrum[m] - 0.12 * (spectrum[m-12] ?? 0) - 0.08 * (spectrum[m-19] ?? 0));
        if (power < Math.max(0.0001, peak * 0.12)) continue;
        if (m >= 36) chroma[m%12] += power;
        if (m <= 55) bassChroma[m%12] += power;
      }
    }
    windows.push({ bar: i+1, startSec: first/sampleRate, endSec: last/sampleRate, chroma, bassChroma });
  }
  const { chords, detectedKey, meanConfidence } = inferChroma(windows);
  return { chords, detectedKey, meanConfidence };
}
