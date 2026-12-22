export function timeCoefficient(milliseconds, sampleRate) {
  return Math.exp(-1000 / (milliseconds * sampleRate));
}

export function amplitudeDb(amplitude) {
  return 20 * Math.log10(Math.max(1e-12, amplitude));
}

export function linkedPeak(input, frame) {
  return Math.max(Math.abs(input[0]?.[frame] ?? 0), Math.abs(input[1]?.[frame] ?? 0));
}

export function compressorGainDb(inputDb, thresholdDb, ratio, kneeDb) {
  const excess = inputDb - thresholdDb;
  const halfKnee = kneeDb / 2;
  const slope = 1 / ratio - 1;
  if (excess <= -halfKnee) return 0;
  if (excess >= halfKnee) return slope * excess;
  return slope * (excess + halfKnee) ** 2 / (2 * kneeDb);
}

export function createCompressor(sampleRate, params, { externalSidechain = false } = {}) {
  let gainDb = 0;
  return (input, output, sidechain) => {
    const { thresholdDb, ratio, kneeDb, attackMs, releaseMs, makeupDb, driveDb, mixPct = 100 } = params;
    const attack = timeCoefficient(attackMs, sampleRate);
    const release = timeCoefficient(releaseMs, sampleRate);
    const drive = 10 ** (driveDb / 20) - 1;
    const tanhDrive = drive > 0 ? Math.tanh(drive) : 0;
    const driveScale = tanhDrive > 0 ? 1 / (tanhDrive * (1 + 0.15 * tanhDrive)) : 0;
    const mix = mixPct / 100;
    const dryMix = 1 - mix;
    for (let frame = 0; frame < output[0].length; frame++) {
      const peak = externalSidechain ? (sidechain?.[0]?.length ? linkedPeak(sidechain, frame) : 0) : linkedPeak(input, frame);
      const target = compressorGainDb(amplitudeDb(peak), thresholdDb, ratio, kneeDb);
      const coefficient = target < gainDb ? attack : release;
      gainDb = target + coefficient * (gainDb - target);
      const gain = 10 ** ((gainDb + makeupDb) / 20);
      for (let channel = 0; channel < output.length; channel++) {
        const drySample = input[channel]?.[frame] ?? 0;
        const sample = drySample * gain;
        const wetSample = drive > 0 ? Math.tanh(sample * drive) * driveScale : sample;
        output[channel][frame] = mixPct === 100 ? wetSample : mix * wetSample + dryMix * drySample;
      }
    }
  };
}
