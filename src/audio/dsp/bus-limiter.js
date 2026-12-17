export function createBusLimiter(sampleRate, params) {
  const delay = [new Float64Array(64), new Float64Array(64)];
  let index = 0, gain = 1, hold = 0;
  return (input, output) => {
    const { thresholdDb, ceilingDb, releaseMs, softClipPct, mixPct } = params;
    const ceiling = 10 ** (ceilingDb / 20);
    const drive = 10 ** ((ceilingDb - thresholdDb) / 20);
    const recovery = -Math.expm1(-1000 / (sampleRate * releaseMs));
    const knee = ceiling * softClipPct / 200;
    const start = ceiling - knee;
    for (let i = 0; i < output[0].length; i++) {
      const l = input[0]?.[i] ?? 0, r = input[1]?.[i] ?? l;
      const peak = Math.max(Math.abs(l), Math.abs(r)) * drive;
      const target = peak > ceiling ? ceiling / peak : 1;
      if (target < gain) { gain = target; hold = 64; }
      else if (hold) hold--;
      else gain += (target - gain) * recovery;
      for (let ch = 0; ch < output.length; ch++) {
        const dry = delay[ch][index];
        delay[ch][index] = ch ? r : l;
        const sample = dry * drive * gain;
        const magnitude = Math.abs(sample);
        const wet = knee && magnitude > start
          ? Math.sign(sample) * (start + knee * Math.tanh((magnitude - start) / knee))
          : Math.max(-ceiling, Math.min(ceiling, sample));
        output[ch][i] = dry + (wet - dry) * mixPct / 100;
      }
      index = (index + 1) % 64;
    }
  };
}
