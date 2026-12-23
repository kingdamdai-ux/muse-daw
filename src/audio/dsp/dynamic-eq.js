import { timeCoefficient } from './dynamics.js';

const CONTROL_FRAMES = 16;

export function createDynamicEq(sampleRate, params, { externalSidechain = false } = {}) {
  const detectorZ1 = new Float64Array(2), detectorZ2 = new Float64Array(2);
  const filterZ1 = new Float64Array(2), filterZ2 = new Float64Array(2);
  let envelope = 0, counter = 0, previousCut, previousAlpha, previousCosine;
  let b0 = 1, b2 = 0, a1 = 0, a2 = 0;

  return (input, output, sidechain) => {
    const detector = externalSidechain ? sidechain : input;
    const { frequencyHz, q, thresholdDb, maxCutDb, attackMs, releaseMs } = params;
    const angle = 2 * Math.PI * Math.min(frequencyHz, sampleRate * 0.45) / sampleRate;
    const cosine = Math.cos(angle);
    const alpha = Math.sin(angle) / (2 * q);
    const bandGain = alpha / (1 + alpha);
    const bandA1 = -2 * cosine / (1 + alpha);
    const bandA2 = (1 - alpha) / (1 + alpha);
    const attack = timeCoefficient(attackMs, sampleRate);
    const release = timeCoefficient(releaseMs, sampleRate);
    for (let frame = 0; frame < output[0].length; frame++) {
      let power = 0;
      for (let channel = 0; channel < output.length; channel++) {
        const sample = detector?.[channel]?.[frame] ?? 0;
        const band = bandGain * sample + detectorZ1[channel];
        detectorZ1[channel] = detectorZ2[channel] - bandA1 * band;
        detectorZ2[channel] = -bandGain * sample - bandA2 * band;
        power = Math.max(power, band * band);
      }
      const coefficient = power > envelope ? attack : release;
      envelope = power + coefficient * (envelope - power);
      if (counter === 0) {
        const cut = params.maxBoostDb > 0
          ? -Math.min(params.maxBoostDb, Math.max(0, 10 * Math.log10(envelope) - thresholdDb))
          : Math.min(maxCutDb, Math.max(0, 10 * Math.log10(envelope) - thresholdDb));
        if (cut !== previousCut || alpha !== previousAlpha || cosine !== previousCosine) {
          previousAlpha = alpha;
          previousCosine = cosine;
          const gain = 10 ** (-cut / 40);
          const norm = 1 / (1 + alpha / gain);
          b0 = (1 + alpha * gain) * norm;
          b2 = (1 - alpha * gain) * norm;
          a1 = -2 * cosine * norm;
          a2 = (1 - alpha / gain) * norm;
          previousCut = cut;
        }
      }
      counter = (counter + 1) % CONTROL_FRAMES;

      for (let channel = 0; channel < output.length; channel++) {
        const sample = input[channel]?.[frame] ?? 0;
        if (externalSidechain && !previousCut) {
          filterZ1[channel] = filterZ2[channel] = 0;
          output[channel][frame] = sample;
          continue;
        }
        const filtered = b0 * sample + filterZ1[channel];
        filterZ1[channel] = a1 * (sample - filtered) + filterZ2[channel];
        filterZ2[channel] = b2 * sample - a2 * filtered;
        output[channel][frame] = filtered;
      }
    }
  };
}
