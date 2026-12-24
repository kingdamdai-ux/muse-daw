import { createRealFft } from '../analysis/spectrum.js';

export function createStft(channels, sampleRate) {
  const frames = channels[0].length, size = sampleRate >= 32000 ? 2048 : 1024, hop = size / 2;
  const fft = createRealFft(size), bins = hop + 1, count = Math.ceil(frames / hop) + 1;
  const window = Float64Array.from({ length: size }, (_, i) => Math.sin(Math.PI * (i + .5) / size));
  const start = index => (index - 1) * hop;
  function read(index, spectrum = false) {
    const power = new Float64Array(bins);
    const spectra = channels.map(samples => {
      fft.read(samples, start(index), window, frames);
      for (let k = 0; k < bins; k++) power[k] += (fft.real[k] ** 2 + fft.imaginary[k] ** 2) / channels.length;
      if (spectrum) return [fft.real.slice(0, bins), fft.imaginary.slice(0, bins)];
    });
    return { power, spectra };
  }
  function add(output, index, spectra, mask) {
    const offset = start(index);
    spectra.forEach(([re, im], c) => {
      const samples = fft.inverseMasked(re, im, mask);
      for (let i = Math.max(0, -offset); i < Math.min(size, frames - offset); i++)
        output[c][offset + i] += samples[i] * window[i];
    });
  }
  return { bins, size, hop, count, read, add };
}
