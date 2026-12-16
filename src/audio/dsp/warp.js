export function samplerClipFrames(original, stretch){
  return Math.max(1, Math.round(original.length / stretch));
}

export function interpolatedSample(input, position){
  var index = Math.floor(position);
  var first = input[index] ?? 0;
  return first + ((input[index + 1] ?? 0) - first) * (position - index);
}

function filterSamplerChannel(input, pitchRatio){
  // Attenuate frequencies above the new Nyquist limit before pitching up.
  var output = new Float32Array(input.length);
  var angle = 2 * Math.PI * 0.45 / pitchRatio;
  var cosine = Math.cos(angle);
  var sine = Math.sin(angle);
  // Two biquad stages form a fourth-order Butterworth low-pass filter.
  for (var q of [0.5411961, 1.306563]){
    var alpha = sine / (2 * q);
    var b = (1 - cosine) / (2 * (1 + alpha));
    var a1 = -2 * cosine / (1 + alpha);
    var a2 = (1 - alpha) / (1 + alpha);
    var z1 = 0, z2 = 0;
    for (var i = 0; i < input.length; i++){
      var x = input[i];
      var y = b * x + z1;
      output[i] = y;
      z1 = 2 * b * x - a1 * y + z2;
      z2 = b * x - a2 * y;
    }
    input = output;
  }
  return output;
}

export function renderSamplerClip(original, stretch, pitchRatio, context){
  var length = samplerClipFrames(original, stretch);
  var rate = original.sampleRate;
  var channels = original.numberOfChannels;
  var buffer = context ? context.createBuffer(channels, length, rate) : new AudioBuffer({ length, sampleRate: rate, numberOfChannels: channels });
  var inputs = Array.from({ length: channels }, function(_, ch){
    var input = original.getChannelData(ch);
    return pitchRatio > 1 ? filterSamplerChannel(input, pitchRatio) : input;
  });
  var outputs = Array.from({ length: channels }, (_, ch) => buffer.getChannelData(ch));

  if (stretch === pitchRatio){
    for (var ch = 0; ch < channels; ch++){
      for (var i = 0; i < length; i++) outputs[ch][i] = interpolatedSample(inputs[ch], i * pitchRatio);
    }
    return buffer;
  }

  // WSOLA: advance the grain positions at the tempo ratio, and read each grain
  // at the pitch ratio. Choose a common alignment for all channels.
  var hop = Math.max(1, Math.min(Math.round(rate * 0.02), Math.floor(original.length / (2 * pitchRatio))));
  var search = Math.round(rate * 0.012);
  var grain = 2 * hop;
  var latest = Math.max(0, Math.floor(original.length - 1 - (grain - 1) * pitchRatio));
  var fade = Float32Array.from({ length: hop }, (_, i) => 0.5 - 0.5 * Math.cos(Math.PI * i / hop));
  var previous = 0;
  for (var start = 0; start < length; start += hop){
    var expected = Math.min(latest, Math.round(start * stretch));
    var source = expected;
    var overlap = Math.min(hop, length - start);
    if (start && latest > 0){
      var low = Math.max(0, expected - search);
      var high = Math.min(latest, expected + search);
      var best = -Infinity;
      function consider(candidate){
        var cross = 0, incoming = 0, outgoing = 0;
        for (var ch = 0; ch < channels; ch++){
          var input = inputs[ch];
          for (var i = 0; i < overlap; i += 8){
            var a = interpolatedSample(input, previous + (hop + i) * pitchRatio);
            var b = interpolatedSample(input, candidate + i * pitchRatio);
            cross += a * b;
            outgoing += a * a;
            incoming += b * b;
          }
        }
        var score = cross / Math.sqrt(outgoing * incoming + 1e-20) -
          0.02 * Math.abs(candidate - expected) / search;
        if (score > best){
          best = score;
          source = candidate;
        }
      }
      consider(expected);
      for (var candidate = low; candidate <= high; candidate += 8) consider(candidate);
      var coarse = source;
      for (var candidate = Math.max(low, coarse - 7); candidate <= Math.min(high, coarse + 7); candidate++){
        consider(candidate);
      }
    }
    for (var ch = 0; ch < channels; ch++){
      for (var i = 0, count = Math.min(grain, length - start); i < count; i++){
        var value = interpolatedSample(inputs[ch], source + i * pitchRatio);
        var frame = start + i;
        outputs[ch][frame] = start && i < hop
          ? outputs[ch][frame] + (value - outputs[ch][frame]) * fade[i]
          : value;
      }
    }
    previous = source;
  }
  return buffer;
}

const periods = new WeakMap();

export function warpAudioRegion(context, buffer, {
  offsetSec = 0, sourceDurationSec = buffer.duration - offsetSec, stretchRatio = 1,
  pitchCents = 0, reverse = false, loop = false,
} = {}){
  if (!(stretchRatio >= 0.25 && stretchRatio <= 4)) throw new RangeError('Invalid stretch ratio');
  const rate = buffer.sampleRate;
  const first = Math.max(0, Math.round(offsetSec * rate));
  const end = Math.min(buffer.length, Math.round((offsetSec + sourceDurationSec) * rate));
  if (end <= first) return null;
  if (!periods.has(buffer)) periods.set(buffer, new Map());
  const cache = periods.get(buffer);
  const key = [first, end, stretchRatio, pitchCents, reverse, loop].join(':');
  if (cache.has(key)) return cache.get(key);
  const region = context.createBuffer(buffer.numberOfChannels, end - first, rate);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++){
    const samples = region.getChannelData(ch);
    samples.set(buffer.getChannelData(ch).subarray(first, end));
    if (reverse) samples.reverse();
  }
  const result = renderSamplerClip(region, stretchRatio, 2 ** (pitchCents / 1200), context);
  // Blend towards the same boundary value without shortening the musical period.
  if (loop && result.length >= 256){
    for (let ch = 0; ch < result.numberOfChannels; ch++){
      const x = result.getChannelData(ch);
      for (let i = 0; i < 64; i++){
        const j = x.length - 1 - i;
        const delta = (x[j] - x[i]) * 0.25 * (1 + Math.cos(Math.PI * i / 64));
        x[i] += delta;
        x[j] -= delta;
      }
    }
  }
  cache.set(key, result);
  return result;
}
