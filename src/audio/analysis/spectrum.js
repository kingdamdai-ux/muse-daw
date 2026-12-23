// Frequency bands are lower-inclusive, with 20 kHz included in the last band.
const BANDS = [
  ['sub_20_60', 20, 60],
  ['bass_60_150', 60, 150],
  ['lowMid_150_400', 150, 400],
  ['mid_400_2k', 400, 2000],
  ['presence_2k_6k', 2000, 6000],
  ['brilliance_6k_12k', 6000, 12000],
  ['air_12k_20k', 12000, 20000],
];

function transform(real, imaginary, cosine, sine){
  const size = real.length;
  // Input is already in bit-reversed order for the radix-2 FFT.
  for (let width = 2; width <= size; width *= 2){
    const half = width / 2;
    const stride = size / width;
    for (let start = 0; start < size; start += width){
      for (let j = 0; j < half; j++){
        const even = start + j;
        const odd = even + half;
        const twiddle = j * stride;
        const r = real[odd] * cosine[twiddle] - imaginary[odd] * sine[twiddle];
        const i = real[odd] * sine[twiddle] + imaginary[odd] * cosine[twiddle];
        real[odd] = real[even] - r;
        imaginary[odd] = imaginary[even] - i;
        real[even] += r;
        imaginary[even] += i;
      }
    }
  }
}

export function createRealFft(size){
  const half = size / 2;
  const real = new Float64Array(size);
  const imaginary = new Float64Array(size);
  const reversed = new Uint32Array(size);
  const cosine = Float64Array.from({ length: half }, (_, i) => Math.cos(2 * Math.PI * i / size));
  const sine = Float64Array.from({ length: half }, (_, i) => -Math.sin(2 * Math.PI * i / size));
  for (let i = 1; i < size; i++){
    reversed[i] = (reversed[i >> 1] >> 1) + (i % 2) * half;
  }
  return { real, imaginary, inverseMasked(re, im, mask){
    // IFFT = conjugate(FFT(conjugate(X))) / size. Only the real output is needed.
    for (let i=0; i<size; i++){
      const bin = Math.min(i,size-i);
      real[reversed[i]] = re[bin]*mask[bin];
      imaginary[reversed[i]] = (i<=half ? -im[bin] : im[bin])*mask[bin];
    }
    transform(real, imaginary, cosine, sine);
    for (let i=0; i<size; i++) real[i] /= size;
    return real;
  }, read(samples, start, window, frames){
    real.fill(0);
    imaginary.fill(0);
    const end = Math.min(window.length, frames - start);
    for (let i = Math.max(0, -start); i < end; i++){
      real[reversed[i]] = samples[start + i] * window[i];
    }
    transform(real, imaginary, cosine, sine);
  } };
}

/** Integrate one-sided FFT power, averaging power across channels. Zero power is -Infinity dBFS. */
export function measure7BandRmsDbfs(channels, sampleRate){
  const frames = channels[0]?.length ?? 0;
  const powers = BANDS.map(() => 0);
  if (frames){
    // A roughly one-second window resolves the narrowest bands while bounding
    // working memory independently of the duration of the input.
    const size = 2 ** Math.max(1, Math.ceil(Math.log2(sampleRate)));
    const hop = size / 2;
    const binHz = sampleRate / size;
    const fft = createRealFft(size);
    const { real, imaginary } = fft;
    const window = Float64Array.from(real, (_, i) => Math.sin(Math.PI * (i + 0.5) / size));
    const binRanges = BANDS.map(([, low, high], index) => [
      Math.ceil(low / binHz),
      Math.min(hop + 1, index === BANDS.length - 1
        ? Math.floor(high / binHz) + 1
        : Math.ceil(high / binHz)),
    ]);

    // The two overlapping sine windows sum to one in squared amplitude.
    // Zero padding both ends gives every input sample the same total weight.
    for (const samples of channels){
      for (let start = -hop; start < frames; start += hop){
        fft.read(samples, start, window, frames);
        for (let band = 0; band < binRanges.length; band++){
          const [first, endBin] = binRanges[band];
          for (let bin = first; bin < endBin; bin++){
            const power = real[bin] ** 2 + imaginary[bin] ** 2;
            powers[band] += (bin === hop ? 1 : 2) * power;
          }
        }
      }
    }
    const normalization = size * frames * channels.length;
    for (let band = 0; band < powers.length; band++) powers[band] /= normalization;
  }
  return Object.fromEntries(BANDS.map(([name], index) => [name, 10 * Math.log10(powers[index])]));
}

/** Measure stereo Side RMS below the crossover using a Butterworth low-pass. */
export function measureLowBandSideDbfs(channels, sampleRate, crossoverHz = 180){
  const [left, right] = channels;
  if (!left?.length || !right) return -Infinity;

  // A crossover at or above Nyquist passes the full digital bandwidth.
  const k = Math.tan(Math.PI * (crossoverHz / sampleRate));
  const norm = 1 + Math.SQRT2 * k + k * k;
  const fullBand = crossoverHz >= sampleRate / 2;
  const b0 = fullBand ? 1 : k * k / norm;
  const b1 = fullBand ? 0 : 2 * b0;
  const b2 = fullBand ? 0 : b0;
  const a1 = fullBand ? 0 : 2 * (k * k - 1) / norm;
  const a2 = fullBand ? 0 : (1 - Math.SQRT2 * k + k * k) / norm;

  let state1 = 0;
  let state2 = 0;
  let power = 0;
  for (let i = 0; i < left.length; i++){
    const side = (left[i] - right[i]) / 2;
    const filtered = b0 * side + state1;
    state1 = b1 * side - a1 * filtered + state2;
    state2 = b2 * side - a2 * filtered;
    power += filtered * filtered;
  }
  return 10 * Math.log10(power / left.length);
}
