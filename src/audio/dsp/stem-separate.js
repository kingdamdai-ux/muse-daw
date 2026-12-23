import { createRealFft } from '../analysis/spectrum.js';

const roles = { bass:'bass', drums:'rhythm_drums', lead:'lead', harmonic:'chords' };
const modes = new Map([
  ['2stem_hpss',['harmonic','drums']],
  ['3stem',['bass','drums','harmonic']],
  ['4stem_spatial',['bass','drums','lead','harmonic']],
]);

function taper(x){
  return x<=0 ? 1 : x>=1 ? 0 : Math.cos(x*Math.PI/2)**2;
}

function centerWeight([left,right],i){
  if (!right) return .5;
  const mid = ((left.re[i]+right.re[i])**2+(left.im[i]+right.im[i])**2)/4;
  const side = ((left.re[i]-right.re[i])**2+(left.im[i]-right.im[i])**2)/4;
  return mid/(mid+1.5*side+1e-20);
}

export function separateAudioStems(channels,sampleRate,{
  mode='3stem', bassCutoffHz=170, harmonicKernel=17, percussiveKernel=17,
}={}){
  const length = channels?.[0]?.length;
  if (!length || channels.length>2 || channels.some(x=>x.length!==length) || !(sampleRate>0)
    || !modes.has(mode) || !(bassCutoffHz>=60 && bassCutoffHz<=350)
    || ![harmonicKernel,percussiveKernel].every(k=>Number.isInteger(k) && k>=3 && k<=33 && k%2))
    throw new RangeError('Invalid stem input, mode, cutoff or median kernel');
  const size = sampleRate>=32000 ? 2048 : 1024, hop = size/2, fft = createRealFft(size);
  const window = Float64Array.from({length:size},(_,i)=>Math.sin(Math.PI*(i+.5)/size));
  const stems = modes.get(mode).map(key=>({ key, role:roles[key], label:key[0].toUpperCase()+key.slice(1),
    channels:channels.map(()=>new Float32Array(length)) }));
  const masks = Object.fromEntries(stems.map(s=>[s.key,new Float64Array(hop+1)]));
  const bass = Float64Array.from({length:hop+1},(_,i)=>taper((i*sampleRate/size/bassCutoffHz-.75)/.55));
  const vocal = bass.map((_,i)=>taper((180-i*sampleRate/size)/120)*taper((i*sampleRate/size-4500)/2000));
  const time = new Float64Array(harmonicKernel), freq = new Float64Array(percussiveKernel);
  const radius = harmonicKernel>>1, width = percussiveKernel>>1;
  // Keep only the median neighborhood in memory, including half-window padding.
  const ring = [], last = Math.ceil(length/hop);
  function read(t){
    const amplitude = new Float64Array(hop+1);
    const spectra = channels.map(samples=>{
      fft.read(samples,(t-1)*hop,window,length);
      const re = fft.real.slice(0,hop+1), im = fft.imaginary.slice(0,hop+1);
      for (let i=0; i<=hop; i++) amplitude[i] += (re[i]**2+im[i]**2)/channels.length;
      return { re, im };
    });
    return { amplitude:amplitude.map(Math.sqrt), spectra };
  }
  for (let t=0; t<=last; t++){
    if (!t) ring.push(...Array(radius+1).fill(read(0)));
    while (ring.length<harmonicKernel){
      const next = t+ring.length-radius;
      ring.push(next>last ? ring.at(-1) : read(next));
    }
    const { amplitude, spectra } = ring[radius];
    for (let i=0; i<=hop; i++){
      for (let j=0; j<time.length; j++) time[j] = ring[j].amplitude[i];
      for (let j=0; j<freq.length; j++) freq[j] = amplitude[Math.min(hop,Math.max(0,i+j-width))];
      const h = time.sort()[radius]**2, p = freq.sort()[width]**2;
      const tonal = 1-(masks.drums[i] = p/(p+h+1e-20));
      const upper = masks.bass ? tonal-(masks.bass[i] = tonal*bass[i]) : tonal;
      masks.harmonic[i] = masks.lead ? upper-(masks.lead[i] = upper*vocal[i]*centerWeight(spectra,i)) : upper;
    }
    const start = (t-1)*hop;
    for (const stem of stems) spectra.forEach(({re,im},c)=>{
      const samples = fft.inverseMasked(re,im,masks[stem.key]), out = stem.channels[c];
      for (let i=Math.max(0,-start); i<Math.min(size,length-start); i++) out[start+i] += samples[i]*window[i];
    });
    ring.shift();
  }
  const energies = stems.map(stem=>{
    let energy = 0, peak = 0;
    for (const samples of stem.channels) for (const x of samples){
      energy += x*x;
      peak = Math.max(peak,Math.abs(x));
    }
    stem.rmsDbfs = 10*Math.log10(energy/length/channels.length);
    stem.samplePeakDbfs = 20*Math.log10(peak);
    return energy;
  });
  const total = energies.reduce((a,b)=>a+b);
  stems.forEach((s,i)=>{ s.energySharePct = total ? 100*energies[i]/total : 100/stems.length; });
  return { stems };
}
