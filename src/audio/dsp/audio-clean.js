import { createStft } from './stft.js';

const db = amplitude => 20 * Math.log10(amplitude);
const mean = x => x.reduce((sum, value) => sum + value, 0) / x.length;
const dc = channels => db(Math.max(...channels.map(x => Math.abs(mean(x)))));
const inRange = (value, low, high) => Number.isFinite(value) && value >= low && value <= high;

function highpass(x, hz, rate) {
  const k = Math.tan(Math.PI * hz / rate), norm = 1 / (1 + Math.SQRT2 * k + k * k);
  const a1 = 2 * (k * k - 1) * norm, a2 = (1 - Math.SQRT2 * k + k * k) * norm;
  // Reverse the traversal for the second pass. Initialize for a constant edge.
  for (const direction of [1, -1]) {
    let i = direction > 0 ? 0 : x.length - 1;
    let z1 = -norm * x[i], z2 = norm * x[i];
    for (; i >= 0 && i < x.length; i += direction) {
      const input = x[i], y = norm * input + z1;
      z1 = -2 * norm * input - a1 * y + z2;
      z2 = norm * input - a2 * y;
      x[i] = y;
    }
  }
}
function repairClips(x, source, threshold, limit) {
  let repaired = 0;
  for (let a = 2; a < x.length - 2;) {
    if (Math.abs(source[a]) < threshold) { a++; continue; }
    let b = a + 1;
    while (b < x.length && Math.abs(source[b]) >= threshold && Math.sign(source[b]) === Math.sign(source[a])) b++;
    if (b - a >= 2 && b - a <= limit && b + 1 < x.length) {
      const left = x[a - 1], right = x[b], width = b - a + 1;
      for (let i = a; i < b; i++) {
        const t = (i - a + 1) / width, u = 1 - t;
        const y = u*u*((1+2*t)*left+t*width*(left-x[a-2])) + t*t*((3-2*t)*right-u*width*(x[b+1]-right));
        x[i] = Math.max(-.995, Math.min(.995, y));
      }
      repaired += b - a;
    }
    a = b;
  }
  return repaired;
}
function repairClicks(x, rate, sensitivity) {
  const diff = x.map((v, i) => i >= 2 ? v - 2*x[i-1] + x[i-2] : 0);
  const stride = Math.max(4, Math.round(rate * .006));
  const threshold = new Float32Array(Math.ceil(x.length / stride));
  for (let i = 0; i < threshold.length; i++) {
    const sample = [];
    for (let j = Math.max(2, (i-1)*stride); j < Math.min(x.length, (i+2)*stride); j += 4) sample.push(diff[j]);
    sample.sort((a,b) => a-b);
    const median = sample[sample.length >> 1] ?? 0;
    const deviations = sample.map(v => Math.abs(v-median)).sort((a,b) => a-b);
    threshold[i] = Math.max(.015, (11-6*sensitivity)*1.4826*(deviations[deviations.length>>1] ?? 0));
  }
  const limit = Math.max(3, Math.round(rate*.0015));
  let repaired = 0;
  for (let a = 2; a < x.length - 1;) {
    const outside = i => Math.abs(diff[i]) > threshold[Math.floor(i/stride)];
    if (!outside(a)) { a++; continue; }
    let b = a+1;
    while (b < x.length && outside(b)) b++;
    // The second difference has two trailing samples after an isolated discontinuity.
    if (b-a >= 2 && b-a <= limit && b < x.length) {
      const last = b-2;
      for (let i = a; i <= last; i++) x[i] = x[a-1]+(x[last+1]-x[a-1])*(i-a+1)/(last-a+2);
      repaired++;
    }
    a = b;
  }
  return repaired;
}
function denoise(channels, rate, attenuation, profile) {
  const stft = createStft(channels, rate);
  const { bins, count, hop, size } = stft;
  const energies = Array.from({ length: count }, (_, i) => {
    const { power } = stft.read(i);
    return (2 * power.reduce((a,b) => a+b) - power[0] - power.at(-1)) / (size * hop);
  });
  const indices = energies.map((power,i) => ({ power,i })).filter(({ power,i }) => profile
    ? (i-.5)*hop/rate >= profile[0] && (i-.5)*hop/rate < profile[1]
    : power > 10**(-8.5)).sort((a,b) => a.power-b.power);
  if (profile && !indices.length) throw new RangeError('Noise interval contains no analysis frames');
  const selected = profile ? indices : indices.slice(0, Math.max(2, Math.ceil(indices.length*.15)));
  const noise = new Float64Array(bins);
  for (const { i } of selected) stft.read(i).power.forEach((v,k) => { noise[k] += v/selected.length; });
  const minimum = 10**(-attenuation/20), beta = 1+.8*attenuation/15;
  const maskFor = ({ power }) => power.map((p,k) => {
    const wiener = p/(p+beta*noise[k]+1e-20);
    // Apply the Wiener estimate as a power gain near the learned noise floor.
    // High-SNR bins approach unity and retain their original phase.
    return Math.max(minimum, wiener*wiener);
  });
  const out = channels.map(x => new Float32Array(x.length)), smooth = new Float64Array(bins);
  let current = stft.read(0,true), mask = maskFor(current), previous = mask;
  for (let i = 0; i < count; i++) {
    const next = i+1 < count ? stft.read(i+1,true) : current;
    const following = maskFor(next);
    for (let k = 0; k < bins; k++) {
      let sum = 0;
      for (let j = -1; j <= 1; j++) {
        const bin = Math.max(0,Math.min(bins-1,k+j));
        sum += previous[bin]+mask[bin]+following[bin];
      }
      smooth[k] = sum/9;
    }
    stft.add(out,i,current.spectra,smooth);
    previous = mask;
    mask = following;
    current = next;
  }
  const rms = input => {
    let power = 0, frames = 0;
    for (const { i } of selected) for (let j = Math.max(0,(i-1)*hop); j < Math.min(i*hop,input[0].length); j++) {
      for (const x of input) power += x[j]**2;
      frames += input.length;
    }
    return db(Math.sqrt(power/(frames || 1)));
  };
  return [out,rms(channels),rms(out)];
}

export function cleanAudioChannels(channels, sampleRate, {
  removeDc = true, highpassHz = 0, declip = false, clipThreshold = .985,
  declick = false, clickSensitivity = .5, denoiseDb = 0, noiseProfileSec, trimSilenceDb, padMs = 15,
} = {}) {
  const length = channels?.[0]?.length;
  if (!length || channels.length > 2 || channels.some(x => !(x instanceof Float32Array) || x.length !== length)
    || !Number.isFinite(sampleRate) || sampleRate <= 0
    || (highpassHz !== 0 && (!inRange(highpassHz,20,400) || highpassHz >= sampleRate/2))
    || !inRange(clipThreshold,.7,1) || !inRange(clickSensitivity,0,1)
    || !inRange(denoiseDb,0,30) || !inRange(padMs,0,250)
    || (trimSilenceDb !== undefined && !inRange(trimSilenceDb,-90,-20))
    || (noiseProfileSec !== undefined && (noiseProfileSec.length !== 2
      || !inRange(noiseProfileSec[0],0,noiseProfileSec[1]) || noiseProfileSec[1] <= noiseProfileSec[0]
      || noiseProfileSec[1] > length/sampleRate))) throw new RangeError('Invalid audio cleanup settings');
  const metrics = { dcOffsetDbBefore: dc(channels), clippedSamplesRepaired: 0, clicksRepaired: 0,
    noiseFloorDbfsBefore: null, noiseFloorDbfsAfter: null, trimmedLeadSec: 0, trimmedTailSec: 0 };
  let cleaned = channels.map(source => {
    const offset = removeDc ? mean(source) : 0;
    const x = source.map(v => v-offset);
    if (highpassHz) highpass(x, highpassHz, sampleRate);
    if (declip) metrics.clippedSamplesRepaired += repairClips(x,source,clipThreshold,Math.round(sampleRate*.008));
    if (declick) metrics.clicksRepaired += repairClicks(x,sampleRate,clickSensitivity);
    return x;
  });
  if (denoiseDb) [cleaned,metrics.noiseFloorDbfsBefore,metrics.noiseFloorDbfsAfter] = denoise(cleaned,sampleRate,denoiseDb,noiseProfileSec);
  if (trimSilenceDb !== undefined) {
    const width = Math.max(1,Math.round(sampleRate*.01)), threshold = 10**(trimSilenceDb/10);
    let first = length, last = 0;
    for (let a = 0; a < length; a += width) {
      const b = Math.min(a+width,length);
      if (cleaned.some(x => {
        let power = 0;
        for (let i = a; i < b; i++) power += x[i]**2;
        return power/(b-a) > threshold;
      })) { first = Math.min(first,a); last = b; }
    }
    if (!last) throw new Error('Audio is below the silence threshold');
    const pad = Math.round(sampleRate*padMs/1000), a = Math.max(0,first-pad), b = Math.min(length,last+pad);
    const fade = Math.min(pad, Math.round(sampleRate*.005), (b-a)>>1);
    cleaned = cleaned.map(x => {
      const y = x.slice(a,b);
      for (let i = 0; i < fade; i++) {
        const gain = .5-.5*Math.cos(Math.PI*i/fade);
        if (a) y[i] *= gain;
        if (b < length) y[y.length-1-i] *= gain;
      }
      return y;
    });
    metrics.trimmedLeadSec = a/sampleRate;
    metrics.trimmedTailSec = (length-b)/sampleRate;
  }
  // Editing, trimming and nonlinear repair can reintroduce a small mean.
  if (removeDc) cleaned = cleaned.map(x => { const offset = mean(x); return x.map(v => v-offset); });
  metrics.dcOffsetDbAfter = dc(cleaned);
  return { channels: cleaned, sampleRate, frames: cleaned[0].length, durationSec: cleaned[0].length/sampleRate, metrics };
}
