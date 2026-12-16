export function createChorus(sampleRate, params){
  const size = Math.ceil(sampleRate * 0.051) + 2;
  const lines = [new Float32Array(size), new Float32Array(size)];
  let phase = 0, cursor = 0;
  return (input, output) => {
    const { rateHz, depthMs, delayMs, feedbackPct, widthPct, mixPct } = params;
    for (let i = 0; i < output[0].length; i++){
      for (let c = 0; c < output.length; c++){
        const dry = (input[c] ?? input[0])?.[i] ?? 0;
        const ms = delayMs + depthMs * Math.sin(phase + c * widthPct * Math.PI / 100);
        const pos = (cursor + size - Math.max(1, ms * sampleRate / 1000)) % size;
        const k = Math.floor(pos), line = lines[c];
        const wet = line[k] + (line[(k + 1) % size] - line[k]) * (pos - k);
        line[cursor] = dry + wet * feedbackPct / 100;
        output[c][i] = dry + (wet - dry) * mixPct / 100;
      }
      cursor = (cursor + 1) % size;
      phase = (phase + 2 * Math.PI * rateHz / sampleRate) % (2 * Math.PI);
    }
  };
}
