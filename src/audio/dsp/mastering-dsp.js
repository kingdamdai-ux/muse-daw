// Pure Web Audio DSP building blocks: Limiter, 4th-order Linkwitz-Riley Multiband Compressor,
// True-Peak Lookahead Maximizer Worklet, M/S Imager, Asymmetric Saturation, and 8-Band Parametric EQ.

import { SHELF_Q } from '../../core/constants.js';
import { truePeakPhases } from '../analysis/loudness.js';

export function createLimiter(c, destination){
  var drive = c.createGain();
  var shaper = c.createWaveShaper();
  var output = c.createGain();
  var span = 16, knee = 0.8;
  shaper.curve = Float32Array.from({ length: 8193 }, function(_, i){
    var sample = (i / 4096 - 1) * span;
    var magnitude = Math.abs(sample);
    if (magnitude <= knee) return sample;
    return Math.sign(sample) * (knee + (1 - knee) * Math.tanh((magnitude - knee) / (1 - knee)));
  });
  drive.connect(shaper);
  shaper.connect(output);
  output.connect(destination);
  return {
    input: drive,
    setOversample: function(mode){ shaper.oversample = mode; },
    setStrength: function(strength){
      var ceiling = Math.pow(10, (-1 - 17 * strength / 100) / 20);
      drive.gain.value = 1 / (span * ceiling);
      output.gain.value = ceiling;
    },
  };
}

export function createMultiband(c){
  var input = c.createGain(), output = c.createGain();
  var lowCrossover = [], highCrossover = [];
  function filter(source, type, crossover){
    var node = c.createBiquadFilter();
    node.type = type;
    // Low/high-pass Q is in dB. The all-pass uses linear Q.
    node.Q.value = type === 'allpass' ? Math.SQRT1_2 : 20 * Math.log10(Math.SQRT1_2);
    source.connect(node);
    crossover.push(node);
    return node;
  }
  function split(source, type, crossover){
    return filter(filter(source, type, crossover), type, crossover);
  }
  // Fourth-order Linkwitz-Riley crossovers. Align the low band's phase with
  // the reconstructed mid/high signal at the upper crossover.
  var low = filter(split(input, 'lowpass', lowCrossover), 'allpass', highCrossover);
  var upper = split(input, 'highpass', lowCrossover);
  var mid = split(upper, 'lowpass', highCrossover);
  var high = split(upper, 'highpass', highCrossover);
  var bands = [low, mid, high].map(function(source){
    var compressor = c.createDynamicsCompressor(), makeup = c.createGain();
    compressor.knee.value = 0;
    source.connect(compressor).connect(makeup).connect(output);
    return { compressor, makeup };
  });
  return {
    input, output,
    apply(settings){
      lowCrossover.forEach(node => { node.frequency.value = settings.lowHz; });
      highCrossover.forEach(node => { node.frequency.value = settings.highHz; });
      settings.bands.forEach(function(band, index){
        var { compressor, makeup } = bands[index];
        compressor.threshold.value = band.threshold;
        compressor.ratio.value = band.ratio;
        compressor.attack.value = band.attack / 1000;
        compressor.release.value = band.release / 1000;
        makeup.gain.value = 10 ** (band.makeup / 20);
      });
    },
  };
}

export function maximizerWorklet(){
  class Maximizer extends AudioWorkletProcessor {
    static get parameterDescriptors(){
      return [
        { name: 'ceiling', defaultValue: -1, automationRate: 'k-rate' },
        { name: 'threshold', defaultValue: -4, automationRate: 'k-rate' },
        { name: 'release', defaultValue: 100, automationRate: 'k-rate' },
      ];
    }

    constructor(){
      super();
      this.phases = truePeakPhases(24);
      this.taps = this.phases[0].length;
      this.delay = [new Float64Array(2 * this.taps), new Float64Array(2 * this.taps)];
      this.limits = new Float64Array(this.taps).fill(1);
      this.cursor = 0;
      this.gain = 1;
    }

    process([input], [output], { ceiling, threshold, release }){
      var ceilingGain = 10 ** (ceiling[0] / 20);
      // Reserve headroom for rounding when exporting 16-bit PCM.
      var cap = ceilingGain - 0.0001;
      var drive = ceilingGain * 10 ** (-threshold[0] / 20);
      var recovery = -Math.expm1(-1000 / (release[0] * sampleRate));
      var { taps, delay, limits, phases } = this;
      for (var frame = 0; frame < output[0].length; frame++){
        var cursor = this.cursor;
        var oldest = (cursor + 1) % taps;
        var peak = 0;
        for (var ch = 0; ch < delay.length; ch++){
          var history = delay[ch];
          var sample = (input[ch]?.[frame] ?? 0) * drive;
          history[cursor] = history[cursor + taps] = sample;
          peak = Math.max(peak, Math.abs(sample));
          for (var weights of phases){
            // Bound both signs even when the gain changes across FIR taps.
            var positive = 0, negative = 0;
            for (var tap = 0; tap < taps; tap++){
              var contribution = weights[tap] * history[cursor + 1 + tap];
              positive += Math.max(0, contribution);
              negative += Math.min(0, contribution);
            }
            peak = Math.max(peak, positive, -negative);
          }
        }
        limits[cursor] = Math.min(1, cap / peak);
        var gain = this.gain + (1 - this.gain) * recovery;
        for (var limit of limits) gain = Math.min(gain, limit);
        this.gain = gain;
        output[0][frame] = delay[0][oldest] * gain;
        output[1][frame] = delay[1][oldest] * gain;
        this.cursor = oldest;
      }
      return true;
    }
  }
  registerProcessor('muse-maximizer', Maximizer);
}

export async function createMaximizer(c){
  var url = URL.createObjectURL(new Blob(
    [truePeakPhases.toString(), '\n(', maximizerWorklet.toString(), ')();'],
    { type: 'text/javascript' },
  ));
  try {
    await c.audioWorklet.addModule(url);
    return new AudioWorkletNode(c, 'muse-maximizer', {
      channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2],
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createImager(c){
  var input = c.createGain();
  input.channelCount = 2;
  input.channelCountMode = 'explicit';
  var split = c.createChannelSplitter(2);
  var side = c.createGain(), invert = c.createGain();
  invert.gain.value = -1;
  input.connect(split);
  split.connect(side, 0);
  split.connect(invert, 1);
  invert.connect(side);

  // First-order low-pass at 180 Hz (bilinear transform).
  var k = Math.tan(Math.PI * 180 / c.sampleRate);
  var low = c.createIIRFilter([k / (1 + k), k / (1 + k)], [1, (k - 1) / (1 + k)]);
  var lowCorrection = c.createGain(), correction = c.createGain();
  lowCorrection.gain.value = -2;
  side.connect(low);
  low.connect(lowCorrection);
  side.connect(correction);
  lowCorrection.connect(correction);

  var left = c.createGain(), right = c.createGain();
  var output = c.createChannelMerger(2);
  split.connect(output, 0, 0);
  split.connect(output, 1, 1);
  correction.connect(left);
  correction.connect(right);
  left.connect(output, 0, 0);
  right.connect(output, 0, 1);
  return { input: input, output: output, setWidth: function(width){
    left.gain.value = width / 200;
    right.gain.value = -width / 200;
  } };
}

export const SATURATION_SPAN = 12;
export const saturationCurve = Float32Array.from({ length: 4097 }, function(_, i){
  var x = (i / 2048 - 1) * SATURATION_SPAN;
  return x / Math.sqrt(1 + x * x) + 0.10 * x * x / (1 + x * x);
});

export function createSaturation(c){
  var drive = c.createGain(), shaper = c.createWaveShaper();
  var dcFilter = c.createBiquadFilter(), output = c.createGain();
  dcFilter.type = 'highpass';
  dcFilter.frequency.value = 10;
  dcFilter.Q.value = -3.0103;
  shaper.curve = saturationCurve;
  drive.connect(shaper);
  shaper.connect(dcFilter);
  dcFilter.connect(output);
  return { input: drive, output: output, apply: function(settings){
    var amount = 0.25 + 2.75 * settings.warmth / 100;
    shaper.oversample = settings.oversample;
    drive.gain.value = amount / SATURATION_SPAN;
    output.gain.value = 1 / amount;
  } };
}

export function createQualityChain(c){
  var input = c.createGain(), output = c.createGain();
  var saturation, imager;
  var saturationActive, imagerActive;
  return { input: input, output: output, apply: function(settings){
    var useSaturation = settings.saturation && settings.warmth > 0;
    var useImager = settings.imager && settings.width > 0;
    if (useSaturation){
      saturation ??= createSaturation(c);
      saturation.apply(settings);
    }
    if (useImager){
      imager ??= createImager(c);
      imager.setWidth(settings.width);
    }
    if (useSaturation === saturationActive && useImager === imagerActive) return;
    input.disconnect();
    saturation?.output.disconnect();
    imager?.output.disconnect();
    var source = input;
    if (useSaturation){
      source.connect(saturation.input);
      source = saturation.output;
    }
    if (useImager){
      source.connect(imager.input);
      source = imager.output;
    }
    source.connect(output);
    saturationActive = useSaturation;
    imagerActive = useImager;
  } };
}

export function isCutBand(type){
  return type === 'highpass' || type === 'lowpass';
}

export function configureBiquad(filter, band){
  filter.type = band.type;
  filter.frequency.value = band.frequency;
  filter.Q.value = isCutBand(band.type) ? 20 * Math.log10(band.q) : band.q;
  filter.gain.value = band.gain;
}

export function createEqFilter(c, band){
  var shelf = band.type === 'lowshelf' || band.type === 'highshelf';
  if (!shelf || band.q === SHELF_Q){
    var filter = c.createBiquadFilter();
    configureBiquad(filter, band);
    return filter;
  }
  var a = Math.pow(10, band.gain / 40);
  var w = 2 * Math.PI * band.frequency / c.sampleRate;
  var plus = a + 1, minus = a - 1;
  var cos = Math.cos(w);
  var damping = Math.sqrt(a) * Math.sin(w) / band.q;
  if (band.type === 'lowshelf'){
    return c.createIIRFilter(
      [a * (plus - minus * cos + damping), 2 * a * (minus - plus * cos), a * (plus - minus * cos - damping)],
      [plus + minus * cos + damping, -2 * (minus + plus * cos), plus + minus * cos - damping]);
  }
  return c.createIIRFilter(
    [a * (plus + minus * cos + damping), -2 * a * (minus + plus * cos), a * (plus + minus * cos - damping)],
    [plus - minus * cos + damping, 2 * (minus - plus * cos), plus - minus * cos - damping]);
}

export function connectMidSideEq(c, source, destination, bands, createFilter = createEqFilter){
  const created = [];
  const gain = (value) => {
    const node = c.createGain();
    node.gain.value = value;
    created.push(node);
    return node;
  };
  const chainFilters = (head, list) => {
    let tail = head;
    for (const band of list){
      const filter = createFilter(c, band);
      created.push(filter);
      tail.connect(filter);
      tail = filter;
    }
    return tail;
  };
  const midBands = bands.filter(band => band.channel === 'mid');
  const sideBands = bands.filter(band => band.channel === 'side');
  const stereoBands = bands.filter(band => !band.channel || band.channel === 'stereo');
  if (!midBands.length && !sideBands.length){
    const tail = chainFilters(source, stereoBands);
    tail.connect(destination);
    return created;
  }
  // Ensure mono upstream nodes expand to [M, M] before L/R splitting for M/S sum-difference math.
  const stereoIn = gain(1);
  stereoIn.channelCount = 2;
  stereoIn.channelCountMode = 'explicit';
  stereoIn.channelInterpretation = 'speakers';
  const splitter = c.createChannelSplitter(2);
  created.push(splitter);
  source.connect(stereoIn);
  stereoIn.connect(splitter);

  const midIn = gain(1);
  const sideIn = gain(1);
  const midL = gain(0.5);
  const midR = gain(0.5);
  const sideL = gain(0.5);
  const sideR = gain(-0.5);
  splitter.connect(midL, 0);
  splitter.connect(midR, 1);
  splitter.connect(sideL, 0);
  splitter.connect(sideR, 1);
  midL.connect(midIn);
  midR.connect(midIn);
  sideL.connect(sideIn);
  sideR.connect(sideIn);

  const midTail = chainFilters(midIn, midBands);
  const sideTail = chainFilters(sideIn, sideBands);

  const merger = c.createChannelMerger(2);
  created.push(merger);
  const sideInv = gain(-1);
  midTail.connect(merger, 0, 0);
  midTail.connect(merger, 0, 1);
  sideTail.connect(merger, 0, 0);
  sideTail.connect(sideInv);
  sideInv.connect(merger, 0, 1);

  const stereoTail = chainFilters(merger, stereoBands);
  stereoTail.connect(destination);
  return created;
}
