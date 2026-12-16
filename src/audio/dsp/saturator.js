export function createSaturator(sampleRate, params){
  const state = [0, 1].map(() => ({ last: 0, dc: 0, residual: 0, tone: 0 }));
  const dcRate = 1 - Math.exp(-Math.PI * 15 / sampleRate);
  return (input, output) => {
    const { driveDb, bias, toneHz, outputDb, mixPct } = params;
    const drive = 10 ** (driveDb / 20), level = 10 ** (outputDb / 20);
    const rate = 1 - Math.exp(-Math.PI * toneHz / sampleRate);
    const zero = Math.tanh(bias);
    for (let c = 0; c < output.length; c++){
      const s = state[c];
      for (let i = 0; i < output[c].length; i++){
        const dry = (input[c] ?? input[0])?.[i] ?? 0;
        let sum = 0;
        for (let j = 0; j < 2; j++){
          const x = j ? dry : (dry + s.last) / 2;
          const wet = Math.tanh(x * drive + bias) - zero;
          s.dc += dcRate * (wet - s.dc);
          s.residual += dcRate * (wet - s.dc - s.residual);
          s.tone += rate * (wet - s.dc - s.residual - s.tone);
          sum += s.tone;
        }
        s.last = dry;
        output[c][i] = dry + (level * sum / 2 - dry) * mixPct / 100;
      }
    }
  };
}
