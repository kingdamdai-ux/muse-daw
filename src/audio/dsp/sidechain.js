// The residual high band is input - low. Summing in delta form is exact at unity.
export function createDucker(rate, { attackMs = 8, releaseMs = 100, depthPct, maxFreqHz }){
  const attack = -Math.expm1(-1000 / (rate * attackMs));
  const release = -Math.expm1(-1000 / (rate * releaseMs));
  const alpha = maxFreqHz ? -Math.expm1(-2 * Math.PI * maxFreqHz / rate) : 1;
  const low = [0, 0], detector = [0, 0], filtered = [0, 0];
  let envelope = 0;
  return (input, key, output) => {
    for (let i = 0; i < output[0].length; i++){
      let peak = 0;
      for (let ch = 0; ch < 2; ch++){
        const sample = key?.[ch]?.[i] ?? 0;
        detector[ch] += alpha * (sample - detector[ch]);
        filtered[ch] += alpha * (detector[ch] - filtered[ch]);
        peak = Math.max(peak, Math.abs(filtered[ch]));
      }
      const level = Math.min(1, peak * 16);
      envelope += (level > envelope ? attack : release) * (level - envelope);
      for (let ch = 0; ch < 2; ch++){
        const x = (input[ch] ?? input[0])?.[i] ?? 0;
        low[ch] += alpha * (x - low[ch]);
        output[ch][i] = x - low[ch] * envelope * depthPct / 100;
      }
    }
  };
}
