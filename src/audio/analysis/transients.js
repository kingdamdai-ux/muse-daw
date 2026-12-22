// Boundaries use half-open source frame intervals. Prefer the nearest frame on ties.
export function detectAudioSlices(channels, sampleRate, {
  mode = 'transients', sensitivity = 0.5, minSliceMs = 90, maxSlices = 32, bpm = 120, sliceBeats = 0.5,
} = {}) {
  const length = channels[0]?.length ?? 0;
  if (!length) return [];
  if (!(sampleRate > 0 && bpm > 0 && sliceBeats > 0 && sensitivity >= 0 && sensitivity <= 1 &&
      minSliceMs >= 20 && minSliceMs <= 2000 && Number.isInteger(maxSlices) && maxSlices >= 1 && maxSlices <= 256) ||
      !['grid', 'transients'].includes(mode) || channels.some(c => c.length !== length)) throw new RangeError('Invalid slicing options');
  const floor = 10 ** (-55 / 20);
  const starts = [];
  const radius = Math.round(sampleRate * (mode === 'grid' ? 0.003 : 0.005));
  function snap(frame, distance) {
    const min = Math.max(0, frame - radius, (starts.at(-1) ?? -distance) + distance);
    let best, cost = Infinity;
    for (let i = min; i <= Math.min(length - 1, frame + radius); i++) {
      let sum = 0;
      for (const c of channels) sum += Math.abs(c[i]);
      if (sum < cost || (sum === cost && Math.abs(i - frame) < Math.abs(best - frame))) {
        cost = sum;
        best = i;
      }
    }
    if (best !== undefined) starts.push(best);
  }
  if (mode === 'grid') {
    const step = Math.max(1, Math.round(60 / bpm * sliceBeats * sampleRate));
    starts.push(0);
    for (let i = step; i < length && starts.length < maxSlices; i += step) snap(i, 1);
  } else {
    const fastRate = -Math.expm1(-1 / (sampleRate * 0.002));
    const slowRate = -Math.expm1(-1 / (sampleRate * 0.035));
    const hop = Math.max(1, Math.round(sampleRate * 0.002));
    const gap = Math.ceil(sampleRate * minSliceMs / 1000);
    let fast = 0, slow = 0, previous = 0, rising = false, onset = 0;
    for (let i = 0; i < length && starts.length < maxSlices; i += hop) {
      let peak = 0, flux = 0;
      for (let j = i; j < Math.min(length, i + hop); j++) {
        let x = 0;
        for (const c of channels) {
          peak = Math.max(peak, Math.abs(c[j]));
          x += Math.abs(c[j] - 0.85 * (c[j - 1] ?? 0));
        }
        x /= channels.length;
        fast += fastRate * (x - fast);
        slow += slowRate * (x - slow);
        flux = Math.max(flux, (fast - slow) / (slow + floor * 0.1));
      }
      if (peak <= floor) flux = 0;
      if (flux > previous && !rising) onset = i;
      if (rising && flux <= previous && previous > 0.5 + 3 * (1 - sensitivity)) snap(onset, gap);
      rising = flux > previous;
      previous = flux;
    }
    if (rising && previous > 0.5 + 3 * (1 - sensitivity) && starts.length < maxSlices) snap(onset, gap);
  }
  const db = x => 20 * Math.log10(Math.max(1e-12, x));
  const slices = starts.map((startFrame, index) => {
    const endFrame = starts[index + 1] ?? length;
    let peak = 0, sum = 0;
    for (const c of channels) for (let i = startFrame; i < endFrame; i++) {
      peak = Math.max(peak, Math.abs(c[i]));
      sum += c[i] ** 2;
    }
    return { index, startFrame, endFrame, startSec: startFrame / sampleRate, endSec: endFrame / sampleRate,
      peakDbfs: db(peak), rmsDbfs: db(Math.sqrt(sum / ((endFrame - startFrame) * channels.length))) };
  });
  return slices.some(s => s.peakDbfs > -55) ? slices : [];
}
