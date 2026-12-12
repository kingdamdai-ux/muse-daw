import { createRealFft } from './spectrum.js';

const WINDOW_MS = 100;
const HOP_MS = 50;
const LOW_HZ = 20;
const HIGH_HZ = 12000;
const MIN_POWER = 10 ** (-48 / 10);
const RELATIVE_POWER = 10 ** (-20 / 10);
const MIN_OVERLAP = 0.5;
const MIN_WINDOWS = 3;
const MAX_FINDINGS = 10;

const erbRate = hz => 21.4 * Math.log10(1 + 0.00437 * hz);
const frequency = erb => (10 ** (erb / 21.4) - 1) / 0.00437;
const compareText = (a, b) => a === b ? 0 : a < b ? -1 : 1;

/** Create the same Hann window and ERB-spaced bands for every rendered track. */
export function createMaskingAnalysis(sampleRate, arrangementSeconds) {
  const windowFrames = Math.max(2, Math.round(sampleRate * WINDOW_MS / 1000));
  const hop = Math.max(1, Math.round(sampleRate * HOP_MS / 1000));
  const size = 2 ** Math.ceil(Math.log2(windowFrames));
  const fft = createRealFft(size);
  const { real, imaginary } = fft;
  const window = Float64Array.from({ length: windowFrames }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / windowFrames));
  const windowPower = window.reduce((sum, sample) => sum + sample * sample, 0);
  const bins = [];
  const high = Math.min(HIGH_HZ, sampleRate / 2);
  for (let erb = erbRate(LOW_HZ); erb < erbRate(high); erb++) {
    const lowHz = frequency(erb), highHz = Math.min(high, frequency(erb + 1));
    bins.push({ lowHz, highHz, first: Math.ceil(lowHz * size / sampleRate), end: Math.ceil(highHz * size / sampleRate) });
  }
  const frames = Math.max(0, Math.round(arrangementSeconds * sampleRate));
  const windows = Math.ceil(frames / hop);
  const profiles = [];
  const bandCount = bins.length;

  function addStem({ trackId, name, role, channels }) {
    if (!channels.length || !frames || !bandCount) return;
    const power = new Float32Array(windows * bandCount);
    const active = new Uint8Array(bandCount);
    const normalization = 2 / (windowPower * size * channels.length);
    const last = Math.min(frames, channels[0].length);
    for (let frame = 0; frame < windows; frame++) {
      const offset = frame * bandCount;
      for (const channel of channels) {
        fft.read(channel, frame * hop, window, last);
        for (const [band, { first, end }] of bins.entries()) {
          let energy = 0;
          for (let bin = first; bin < end; bin++) energy += real[bin] ** 2 + imaginary[bin] ** 2;
          power[offset + band] += normalization * energy;
        }
      }
      let peak = 0;
      for (let band = 0; band < bandCount; band++) peak = Math.max(peak, power[offset + band]);
      const floor = Math.max(MIN_POWER, RELATIVE_POWER * peak);
      for (let band = 0; band < bandCount; band++) {
        if (power[offset + band] >= floor) active[band] = 1;
        else power[offset + band] = 0;
      }
    }
    if (active.some(Boolean)) profiles.push({ track: { trackId, name, role }, power, active });
  }

  function report() {
    const findings = [];
    const ordered = profiles.toSorted((a, b) => compareText(a.track.trackId, b.track.trackId));
    for (let left = 0; left < ordered.length; left++) {
      for (let right = left + 1; right < ordered.length; right++) {
        const a = ordered[left], b = ordered[right];
        for (let band = 0; band < bandCount; band++) {
          if (!a.active[band] || !b.active[band]) continue;
          let first = 0, count = 0, sum = 0;
          for (let frame = 0; frame <= windows; frame++) {
            const powerA = a.power[frame * bandCount + band];
            const powerB = b.power[frame * bandCount + band];
            const overlap = powerA && powerB ? 2 * Math.min(powerA, powerB) / (powerA + powerB) : 0;
            if (overlap >= MIN_OVERLAP) {
              if (!count) first = frame;
              count++;
              sum += overlap;
              continue;
            }
            if (count >= MIN_WINDOWS) {
              const { lowHz, highHz } = bins[band];
              const intervalEnd = Math.min(frames, (frame - 1) * hop + windowFrames);
              findings.push({
                tracks: [a.track, b.track],
                lowHz: Math.round(lowHz), highHz: Math.round(highHz),
                startSec: first * hop / sampleRate, endSec: intervalEnd / sampleRate,
                score: sum / count,
              });
              findings.sort((a, b) => b.score - a.score ||
                (b.endSec - b.startSec) - (a.endSec - a.startSec) || a.startSec - b.startSec || a.lowHz - b.lowHz);
              if (findings.length > MAX_FINDINGS) findings.pop();
            }
            count = 0;
            sum = 0;
          }
        }
      }
    }
    return { windowMs: WINDOW_MS, hopMs: HOP_MS, findings };
  }
  return { addStem, report };
}
