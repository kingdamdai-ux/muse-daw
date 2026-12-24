import { createStft } from './stft.js';
import { detectVoicedRuns, resynthesizeVoicedRuns } from './pitch-correct.js';
import { degreePitch } from '../../core/motif.js';
import { measureMap, secondsBetweenTicks } from '../../core/timeline.js';

export function shiftAudioFormants(channels, sampleRate, { formantCents = 0 } = {}) {
  if (!(formantCents >= -1200 && formantCents <= 1200)) throw new RangeError('Invalid formant shift');
  if (Math.abs(formantCents) < 1e-6) return channels.map(x => x.slice());
  const stft = createStft(channels,sampleRate), { bins, count, size } = stft;
  const radius = Math.max(6,Math.round(450*size/sampleRate)), ratio = 2**(formantCents/1200);
  const output = channels.map(x => new Float32Array(x.length));
  const prefix = new Float64Array(bins+1), envelope = new Float64Array(bins), mask = new Float64Array(bins);
  for (let i = 0; i < count; i++) {
    const { power, spectra } = stft.read(i,true);
    let total = 0;
    for (let k = 0; k < bins; k++) {
      prefix[k+1] = prefix[k]+.5*Math.log(power[k]+1e-18);
      total += power[k];
    }
    if (!total) continue;
    for (let k = 0; k < bins; k++) {
      const first = Math.max(0,k-radius), last = Math.min(bins,k+radius+1);
      envelope[k] = (prefix[last]-prefix[first])/(last-first);
    }
    let adjusted = 0;
    for (let k = 0; k < bins; k++) {
      const at = Math.min(k/ratio,bins-1), low = Math.floor(at);
      const warped = envelope[low]+(at-low)*(envelope[Math.min(low+1,bins-1)]-envelope[low]);
      const rolloff = Math.exp(-6*Math.max(0,k/ratio-(bins-1))/bins);
      mask[k] = Math.max(.05,Math.min(20,Math.exp(warped-envelope[k])*rolloff));
      adjusted += power[k]*mask[k]**2;
    }
    const correction = Math.sqrt(total/adjusted);
    for (let k = 0; k < bins; k++) mask[k] *= correction;
    stft.add(output,i,spectra,mask);
  }
  return output;
}

const cache = new WeakMap();
export function shiftFormantBuffer(context, buffer, { formantCents }) {
  let entries = cache.get(buffer);
  if (!entries) cache.set(buffer,entries = new Map());
  if (!entries.has(formantCents)) {
    const channels = Array.from({ length:buffer.numberOfChannels },(_,i)=>buffer.getChannelData(i));
    const result = context.createBuffer(channels.length,buffer.length,buffer.sampleRate);
    shiftAudioFormants(channels,buffer.sampleRate,{ formantCents }).forEach((x,i)=>result.getChannelData(i).set(x));
    entries.set(formantCents,result);
  }
  return entries.get(formantCents);
}

const voice = (diatonicSteps, formantCents, pan, gainDb, detuneCents) => ({ diatonicSteps,formantCents,pan,gainDb,detuneCents });
const presets = {
  thirds:[voice(2,-60,-.35,-3.5,-4)],
  triad:[voice(2,-75,-.45,-4,-5),voice(4,-130,.45,-4.5,5)],
  choir_4part:[voice(2,-70,-.35,-4.5,-5),voice(4,-140,.35,-5,6),voice(-2,70,-.55,-5,-4),voice(-4,130,.55,-5.5,4)],
  octave_double:[{semitones:12,pan:-.3,gainDb:-5},{semitones:-12,pan:.3,gainDb:-5}],
};
const bounds = { diatonicSteps:[-14,14], semitones:[-24,24], formantCents:[-1200,1200],
  gainDb:[-36,12], pan:[-1,1], detuneCents:[-50,50], timingMs:[-40,40] };

export function harmonizeAudioChannels(project, channels, sampleRate, {
  startTick = 0, voicing = 'thirds', voices = presets[voicing], avoidClashes = true, dryRun = false,
} = {}) {
  if (!Array.isArray(voices) || voices.length<1 || voices.length>4) throw new RangeError('Expected one to four harmony voices');
  const runs = detectVoicedRuns(channels,sampleRate,{}), frames = runs.flat();
  if (!frames.length) throw new Error('No voiced frames detected');
  const lastTick = measureMap(project).at(-1).tick;
  const ticks = frames.map(frame => {
    let low = startTick, high = lastTick-1;
    while (low < high) {
      const mid = Math.ceil((low+high)/2);
      if (secondsBetweenTicks(project,startTick,mid) <= frame.start/sampleRate) low = mid;
      else high = mid-1;
    }
    return low;
  });
  const mean = x => x.reduce((a,b)=>a+b,0)/x.length;
  return { voicedFrameCount:frames.length, meanSourceMidi:mean(frames.map(f=>f.midi)), voices:voices.map((settings,index)=>{
    for (const [key,[min,max]] of Object.entries(bounds)) {
      const value = settings[key];
      if (value !== undefined && !(value >= min && value <= max)) throw new RangeError('Invalid voice '+key);
    }
    const { diatonicSteps, semitones = 0, formantCents = 0, pan = 0, gainDb = -4, detuneCents = 0, timingMs = 0 } = settings;
    if (diatonicSteps !== undefined && (!Number.isInteger(diatonicSteps) || settings.semitones !== undefined))
      throw new RangeError('Specify one integer diatonic shift or semitone shift');
    const targets = frames.map((f,i)=>(diatonicSteps === undefined ? f.midi+semitones
      : degreePitch(project,ticks[i],f.midi,diatonicSteps,avoidClashes))+detuneCents/100);
    const meta = { index, label:'Voice '+(index+1), meanTargetMidi:mean(targets), formantCents, pan, gainDb };
    if (dryRun) return meta;
    const byStart = new Map(frames.map(({ start },i)=>[start,targets[i]]));
    // PSOLA moves the pulse spacing while retaining the source grain spectrum.
    let output = resynthesizeVoicedRuns(channels,sampleRate,runs,f=>byStart.get(f.start),12);
    if (formantCents) output = shiftAudioFormants(output,sampleRate,{formantCents});
    const offset = Math.round(timingMs*sampleRate/1000);
    if (offset) output = output.map(x => x.map((_,i)=>x[i-offset] ?? 0));
    return { ...meta, channels:output };
  }) };
}
