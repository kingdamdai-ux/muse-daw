import { detectAudioSlices } from './transients.js';

function energy(x){
  let sum = 0;
  for (const v of x) sum += v * v;
  return sum;
}

export function mono([left, right]){
  if (!right) return left;
  const mix = left.map((v, i) => (v + right[i]) / 2);
  const a = energy(left), b = energy(right);
  return energy(mix) < 0.04 * Math.max(a, b) ? (a >= b ? left : right) : mix;
}

function median(values){
  const sorted = values.slice().sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
}

// Compare equal-length spans for all lags. Stop once the first clear trough is bracketed.
export function yin(x, rate, lo, hi, threshold, d){
  let sum = 0, best = lo;
  d[0] = 1;
  for (let lag = 1; lag <= hi + 1; lag++){
    let diff = 0;
    for (let i = 0; i < x.length - hi - 1; i++){
      const delta = x[i] - x[i + lag];
      diff += delta * delta;
    }
    sum += diff;
    d[lag] = sum ? diff * lag / sum : 1;
    if (lag < lo) continue;
    if (lag > lo && d[lag - 1] < threshold && d[lag] >= d[lag - 1] && d[lag - 2] >= d[lag - 1]){
      best = lag - 1;
      break;
    }
    if (lag <= hi && d[lag] < d[best]) best = lag;
  }
  if (!(d[best] < threshold * 1.25)) return null;
  const l = d[best - 1], m = d[best], r = d[best + 1];
  const shift = (l - r) / (2 * (l + r - 2 * m)) || 0;
  return 69 + 12 * Math.log2(rate / (best + Math.max(-0.5, Math.min(0.5, shift))) / 440);
}

export function transcribeAudioToMidi(channels, sampleRate, {
  minFreqHz = 55, maxFreqHz = 1760, clarityThreshold = 0.82, minNoteMs = 60,
  includeDetune = false, allowedPitchClasses = null,
} = {}){
  if (!(minFreqHz >= 20 && minFreqHz <= 2000 && maxFreqHz >= 80 && maxFreqHz <= 4200 &&
      maxFreqHz > minFreqHz && clarityThreshold >= 0.5 && clarityThreshold <= 0.99 &&
      minNoteMs >= 20 && minNoteMs <= 1000 && sampleRate > 0)) throw new RangeError('Invalid transcription options');
  if (!channels[0]?.length) return [];
  const x = mono(channels);
  const size = Math.min(4096, Math.max(256, Math.ceil(2 * sampleRate / minFreqHz)));
  const hop = Math.max(1, Math.round(sampleRate * 0.01));
  const lo = Math.max(2, Math.floor(sampleRate / maxFreqHz));
  const hi = Math.min(size - 32, Math.ceil(sampleRate / minFreqHz));
  const d = new Float64Array(hi + 2);
  const boundaries = new Set(detectAudioSlices(channels, sampleRate, { minSliceMs: minNoteMs, maxSlices: 64 })
    .map(s => Math.round(s.startFrame / hop)));
  const notes = [], pitches = [];
  let first;
  function flush(end){
    if (pitches.length && (end - first) * 1000 >= minNoteMs * sampleRate){
      const midi = median(pitches);
      let pitch = Math.min(127, Math.max(0, Math.round(midi)));
      if (allowedPitchClasses?.size){
        let distance = Infinity;
        for (let p = 0; p <= 127; p++) if (allowedPitchClasses.has(p % 12) && Math.abs(p - midi) < distance){
          pitch = p;
          distance = Math.abs(p - midi);
        }
      }
      const detuneCents = Math.round((midi - Math.round(midi)) * 100);
      const db = 10 * Math.log10(energy(x.subarray(first, end)) / (end - first));
      const velocity = Math.max(1, Math.min(127, Math.round(1 + (db + 48) * 126 / 48)));
      notes.push({ startSec: first / sampleRate, endSec: end / sampleRate, durationSec: (end - first) / sampleRate,
        pitch, velocity, ...(includeDetune && detuneCents && { detuneCents }) });
    }
    pitches.length = 0;
  }
  for (let i = 0; i < x.length; i += hop){
    const start = Math.max(0, Math.min(x.length - size, i - Math.floor(size / 2)));
    const frame = x.subarray(start, start + size);
    const midi = energy(frame) / frame.length <= 10 ** -5.5 ? null :
      yin(frame, sampleRate, lo, hi, 1 - clarityThreshold, d);
    if (midi === null || boundaries.has(i / hop) ||
        (pitches.length && Math.abs(midi - median(pitches.slice(-5))) >= 0.65)) flush(i);
    if (midi !== null){
      if (!pitches.length) first = i;
      pitches.push(midi);
    }
  }
  flush(x.length);
  return notes;
}

export function extractGrooveFromOnsets(onsetsSec, { bpm = 120, stepCount = 8, maxOffsetSteps = 0.35 } = {}){
  if (!Number.isInteger(stepCount) || stepCount < 2 || stepCount > 16 || !(bpm > 0)) throw new RangeError('Invalid groove grid');
  const step = 15 / bpm, sums = Array(stepCount).fill(0), counts = sums.slice();
  for (const t of onsetsSec){
    const index = Math.round(t / step), offset = t / step - index;
    if (!(t >= 0 && Math.abs(offset) <= maxOffsetSteps)) continue;
    sums[index % stepCount] += offset;
    counts[index % stepCount]++;
  }
  return { enabled: true, template: 'custom', amountPct: 100,
    steps: sums.map((n, i) => Math.max(-0.5, Math.min(0.5, Math.round(n / (counts[i] || 1) * 10000) / 10000))) };
}
