// ITU-R BS.1770-4 K-weighted Loudness & 4x Oversampled FIR True Peak Meter.
// Note: `truePeakPhases` is kept as a named function declaration so `.toString()`
// can be serialized into AudioWorklet Blob modules (Maximizer & LiveLoudnessProcessor).

export function truePeakPhases(taps){
  return [0.25, 0.5, 0.75].map(fraction => {
    var weights = Array.from({ length: taps }, (_, index) => {
      var x = index - (taps / 2 - 1) - fraction;
      return Math.sin(Math.PI * x) / (Math.PI * x) *
        (0.5 + 0.5 * Math.cos(2 * Math.PI * x / taps));
    });
    var sum = weights.reduce((total, weight) => total + weight, 0);
    return weights.map(weight => weight / sum);
  });
}

export class LoudnessMeter {
  constructor(rate, channels, collectRange = false){
    var k = Math.tan(Math.PI * 1681.974450955533 / rate);
    var q = 0.7071752369554196;
    var high = 10 ** (3.999843853973347 / 20);
    var mid = high ** 0.4996667741545416;
    var norm = 1 + k / q + k * k;
    var shelf = [
      (high + mid * k / q + k * k) / norm,
      2 * (k * k - high) / norm,
      (high - mid * k / q + k * k) / norm,
      2 * (k * k - 1) / norm,
      (1 - k / q + k * k) / norm,
    ];
    k = Math.tan(Math.PI * 38.13547087602444 / rate);
    norm = 1 + k / 0.5003270373238773 + k * k;
    var highPass = [1, -2, 1, 2 * (k * k - 1) / norm, (2 + 2 * k * k - norm) / norm];
    this.filters = Array.from({ length: channels }, () =>
      [shelf, highPass].map(([b0, b1, b2, a1, a2]) => {
        var z1 = 0, z2 = 0;
        return function(sample){
          var out = b0 * sample + z1;
          z1 = b1 * sample - a1 * out + z2;
          z2 = b2 * sample - a2 * out;
          return out;
        };
      }));

    this.phases = truePeakPhases(24);
    this.taps = this.phases[0].length;
    this.delay = Array.from({ length: channels }, () => new Float32Array(2 * this.taps));
    this.cursor = 0;
    this.hop = Math.round(rate / 10);
    this.frames = 0;
    this.energy = 0;
    this.peak = 0;
    this.windows = [];
    this.shortTermMax = -Infinity;
    this.momentaryMax = -Infinity;
    // Only offline meters retain the absolute-gated 3 s windows.
    this.rangeEnergies = collectRange ? [] : null;
    // 0.01 LU histogram keeps memory bounded across long renders while preserving gating accuracy.
    this.blocks = new Map();
    this.absoluteSum = 0;
    this.absoluteCount = 0;
  }

  push(channels, first, end, measureEnergy = true){
    for (var i = first; i < end; i++){
      var cursor = this.cursor;
      var peak = this.peak;
      for (var ch = 0; ch < channels.length; ch++){
        var sample = channels[ch][i] || 0;
        if (measureEnergy){
          var [shelf, highPass] = this.filters[ch];
          var weighted = highPass(shelf(sample));
          this.energy += weighted * weighted;
        }
        var delay = this.delay[ch];
        delay[cursor] = delay[cursor + this.taps] = sample;
        peak = Math.max(peak, Math.abs(sample));
        for (var weights of this.phases){
          var value = 0;
          for (var tap = 0; tap < weights.length; tap++) value += weights[tap] * delay[cursor + 1 + tap];
          peak = Math.max(peak, Math.abs(value));
        }
      }
      this.peak = peak;
      this.cursor = (cursor + 1) % this.taps;
      if (measureEnergy && ++this.frames === this.hop) this.finishHop();
    }
  }

  finishHop(){
    this.windows.push(this.energy / this.hop);
    this.energy = this.frames = 0;
    if (this.windows.length > 30) this.windows.shift();
    if (this.windows.length === 30){
      const energy = this.windows.reduce((sum, e) => sum + e, 0) / 30;
      const level = this.lufs(energy);
      this.shortTermMax = Math.max(this.shortTermMax, level);
      if (this.rangeEnergies && level >= -70) this.rangeEnergies.push(energy);
    }
    if (this.windows.length < 4) return;
    var block = this.windows.slice(-4).reduce((sum, energy) => sum + energy, 0) / 4;
    var loudness = this.lufs(block);
    if (Number.isFinite(loudness)) this.momentaryMax = Math.max(this.momentaryMax, loudness);
    if (loudness < -70) return;
    var bin = Math.round(loudness * 100);
    var entry = this.blocks.get(bin);
    if (!entry) this.blocks.set(bin, entry = { sum: 0, count: 0 });
    entry.sum += block;
    entry.count++;
    this.absoluteSum += block;
    this.absoluteCount++;
  }

  lufs(energy){
    return -0.691 + 10 * Math.log10(energy);
  }

  shortTermLufs(){
    return this.windows.length === 30
      ? this.lufs(this.windows.reduce((total, energy) => total + energy, 0) / 30)
      : -Infinity;
  }

  // EBU Tech 3342. The relative gate uses the arithmetic mean of energy
  // above the absolute gate, independently of integrated loudness.
  loudnessRange(){
    const energies = this.rangeEnergies;
    if (!energies || energies.length < 2) return null;
    const gate = energies.reduce((sum, e) => sum + e, 0) / energies.length * 0.01;
    const kept = energies.filter(e => e >= gate).sort((a, b) => a - b);
    if (kept.length < 2) return null;
    const percentile = p => this.lufs(kept[Math.round(p * (kept.length - 1))]);
    return percentile(0.95) - percentile(0.10);
  }

  read(){
    var gate = Math.max(-70, this.lufs(this.absoluteSum / this.absoluteCount) - 10);
    var sum = 0, count = 0;
    for (var [bin, entry] of this.blocks){
      if (bin / 100 < gate) continue;
      sum += entry.sum;
      count += entry.count;
    }
    return {
      integrated: this.lufs(count ? sum / count : 0),
      shortTerm: this.shortTermLufs(),
      truePeak: 20 * Math.log10(this.peak),
    };
  }
}
