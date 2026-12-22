export function createStereoDelay(rate, p){
  const size = Math.ceil(rate * 2.05) + 8;
  const rings = [new Float64Array(size), new Float64Array(size)];
  const low = [0, 0], wet = [0, 0];
  let head = 0, phase = 0, delay = p.timeMs;
  return (input, output) => {
    const hp = 1 - Math.exp(-2 * Math.PI * p.lowCutHz / rate);
    const lp = 1 - Math.exp(-2 * Math.PI * Math.max(p.lowCutHz + 50, p.highCutHz) / rate);
    const ping = p.pingPongPct / 100, fb = p.feedbackPct / 100, mix = p.mixPct / 100;
    const increment = (p.timeMs - delay) / output[0].length;
    for (let i = 0; i < output[0].length; i++){
      delay += increment;
      const left = input[0]?.[i] ?? 0, right = input[1]?.[i] ?? left;
      for (let c = 0; c < 2; c++){
        const ms = delay + p.modDepthMs * (c ? Math.cos(phase) : Math.sin(phase));
        const pos = head + size - Math.max(1, Math.min(size - 3, ms * rate / 1000));
        const a = Math.floor(pos), ring = rings[c];
        const echo = ring[a % size] * (1 - (pos - a)) + ring[(a + 1) % size] * (pos - a);
        low[c] += hp * (echo - low[c]);
        wet[c] += lp * (echo - low[c] - wet[c]);
        if (output[c]) output[c][i] = (c ? right : left) * (1 - mix) + wet[c] * mix;
      }
      const l = (1 - ping) * (left + fb * wet[0]) + ping * ((left + right) / 2 + fb * wet[1]);
      const r = (1 - ping) * (right + fb * wet[1]) + ping * fb * wet[0];
      rings[0][head] = Number.isFinite(l) ? l : 0;
      rings[1][head] = Number.isFinite(r) ? r : 0;
      head = (head + 1) % size;
      phase += 2 * Math.PI * p.modRateHz / rate;
    }
    delay = p.timeMs;
  };
}
