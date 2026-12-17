// Cascaded Butterworth pairs give a steep, phase-matched Linkwitz-Riley split.
// Use the same phase response on both channels so center images stay centered.
function branch(high) {
  const z = new Float64Array(8);
  const coeff = new Float64Array(12);
  let last;
  return (x, k) => {
    if (k !== last) {
      last = k;
      for (let i = 0; i < 4; i++) {
        const d = 2 * Math.cos((1 + 2 * (i % 2)) * Math.PI / 8) * k;
        const norm = 1 / (1 + d + k * k);
        coeff[3*i] = (high ? 1 : k*k) * norm;
        coeff[3*i+1] = 2 * (k*k - 1) * norm;
        coeff[3*i+2] = (1 - d + k*k) * norm;
      }
    }
    for (let i = 0; i < 4; i++) {
      const b = coeff[3*i] * x;
      const y = b + z[2*i];
      z[2*i] = (high ? -2 : 2) * b - coeff[3*i+1] * y + z[2*i+1];
      z[2*i+1] = b - coeff[3*i+2] * y;
      x = y;
    }
    return x;
  };
}

export function createStereoImager(sampleRate, params) {
  const low = branch(false), high = branch(true);
  return (input, [left, right]) => {
    const { crossoverHz, lowWidthPct, highWidthPct, mixPct } = params;
    const k = Math.tan(Math.PI * crossoverHz / sampleRate);
    for (let i = 0; i < left.length; i++) {
      const l = input[0]?.[i] ?? 0, r = input[1]?.[i] ?? l;
      const side = (l - r) * 0.5;
      const bass = low(side, k), treble = high(side, k);
      const wet = lowWidthPct === highWidthPct ? side * lowWidthPct / 100 :
        (bass * lowWidthPct + treble * highWidthPct) / 100;
      const change = (wet - side) * mixPct / 100;
      left[i] = l + change;
      if (right) right[i] = r - change;
    }
  };
}
