import { mono, yin } from '../analysis/pitch.js';
import { keyAtTick, scalePitchClasses } from '../../core/harmony.js';
import { measureMap, secondsBetweenTicks } from '../../core/timeline.js';

export function correctionSchedule(project, clip, settings = clip.pitchCorrection){
  if (settings.followProjectKey === false || !project.harmony) return [
    { offsetSec: 0, root: settings.root ?? 0, scale: settings.scale ?? 'chromatic' }];
  const measures = measureMap(project), start = clip.startTick;
  const keys = [{ offsetSec: 0, ...keyAtTick(project,start) }];
  for (const { bar, root, scale } of project.harmony.modulations ?? []){
    const tick = measures[bar-1].tick;
    if (tick > start && tick < start+clip.durationTicks) keys.push({ offsetSec: secondsBetweenTicks(project,start,tick), root, scale });
  }
  return keys.sort((a,b) => a.offsetSec-b.offsetSec);
}

function target(midi, key){
  if (!key || ['off','chromatic'].includes(key.scale)) return Math.round(midi);
  const allowed = scalePitchClasses(key.root, key.scale);
  let best = Infinity;
  for (let n = Math.floor(midi)-6; n <= midi+6; n++){
    if (allowed.has(n%12) && Math.abs(n-midi) < Math.abs(best-midi)) best = n;
  }
  return best;
}

export function detectVoicedRuns(channels, rate, { offsetSec = 0, durationSec, keySchedule = [] }){
  const first = Math.round(offsetSec*rate);
  const end = Math.min(channels[0].length, durationSec == null ? Infinity : first+Math.round(durationSec*rate));
  const x = mono(channels.map(c => c.subarray(first,end)));
  const hop = Math.max(1,Math.round(rate*0.01)), hi = Math.ceil(rate/65), size = hi*2;
  const d = new Float64Array(hi+2), result = [];
  let run;
  for (let i = 0; i < x.length; i += hop){
    const a = Math.max(0, Math.min(i-hi, x.length-size)), frame = x.subarray(a,a+size);
    const midi = frame.length < size || frame.reduce((s,v) => s+v*v,0) < size*10**-5.5 ? null :
      yin(frame,rate,Math.max(2,Math.floor(rate/1400)),hi,0.2,d);
    if (midi === null){ run = null; continue; }
    const key = keySchedule.findLast(k => k.offsetSec <= i/rate);
    const note = target(midi,key);
    if (!run || run.at(-1).note !== note || Math.abs(run.at(-1).midi-midi)>0.85){
      run = [];
      result.push(run);
    }
    run.push({ start: first+i, end: Math.min(first+i+hop,end), midi, note });
  }
  return result.filter(r => r.length >= 3);
}

export function measurePitchDeviation(channels, rate, options = {}){
  const groups = detectVoicedRuns(channels,rate,options);
  let total = 0, maxAbsCents = 0, voicedFrameCount = 0, outOfScaleNotes = 0;
  for (const run of groups){
    let outside = 0;
    for (const { midi, note } of run){
      const cents = Math.abs(midi-note)*100;
      total += cents;
      maxAbsCents = Math.max(cents,maxAbsCents);
      voicedFrameCount++;
      if (Math.round(midi) !== note) outside++;
    }
    if (outside > run.length/2) outOfScaleNotes++;
  }
  return { voicedFrameCount, noteCount: groups.length, meanAbsCents: total/(voicedFrameCount || 1), maxAbsCents, outOfScaleNotes };
}

export function correctAudioChannels(channels, rate, options = {}){
  const { strengthPct = 100, retuneSpeedMs = 25, preserveVibratoPct = 35 } = options;
  if (!strengthPct || options.enabled === false) return channels.map(c => c.slice());
  return resynthesizeVoicedRuns(channels,rate,detectVoicedRuns(channels,rate,options),(frame,vibrato) =>
    frame.midi + strengthPct/100*(frame.note-frame.midi + preserveVibratoPct/100*vibrato),retuneSpeedMs);
}

export function resynthesizeVoicedRuns(channels, rate, groups, targetPitch, retuneSpeedMs = 25) {
  const output = channels.map(c => c.slice());
  const alpha = retuneSpeedMs ? -Math.expm1(-10/retuneSpeedMs) : 1;
  for (const frames of groups){
    const run = frames.map(f => ({ ...f }));
    const center = run.map(f => f.midi).sort((a,b) => a-b)[run.length>>1];
    let smooth;
    for (const f of run){
      const vibrato = Math.abs(f.midi-center) <= 0.85 ? f.midi-center : 0;
      const desired = targetPitch(f,vibrato);
      smooth = smooth === undefined ? desired : smooth + (desired-smooth)*alpha;
      f.period = rate / (440*2**((f.midi-69)/12));
      f.step = rate / (440*2**((smooth-69)/12));
    }
    const first = run[0].start, end = run.at(-1).end, count = end-first;
    const weights = new Float32Array(count), sums = channels.map(() => new Float32Array(count));
    const frame = t => run[Math.min(run.length-1,Math.floor(t / (run[1].start-first)))];
    // One shared analysis clock preserves the phase relationship between channels.
    let mark = 0;
    for (let dest = 0; dest < count; dest += frame(dest).step){
      while (mark + frame(mark).period/2 < dest) mark += frame(mark).period;
      const radius = 1.1 * frame(mark).period, delta = mark-dest;
      for (let i = Math.max(0,Math.ceil(dest-radius)); i <= Math.min(count-1,dest+radius); i++){
        const pos = i+delta;
        if (pos < 0 || pos >= count-1) continue;
        const w = 0.5+0.5*Math.cos(Math.PI*(i-dest)/radius);
        weights[i] += w;
        const n = Math.floor(pos), t = pos-n;
        for (let c=0; c<channels.length; c++){
          const x = channels[c];
          sums[c][i] += w*(x[first+n]*(1-t)+x[first+n+1]*t);
        }
      }
    }
    for (let i=0; i<count; i++){
      if (!weights[i]) continue;
      const mix = Math.min(1, Math.min(i,count-1-i)/(rate*0.005));
      for (let c=0; c<channels.length; c++){
        output[c][first+i] = (1-mix)*channels[c][first+i]+mix*sums[c][i]/weights[i];
      }
    }
  }
  return output;
}

const cache = new WeakMap();
export function correctPitchBuffer(context, buffer, options = {}){
  if (!cache.has(buffer)) cache.set(buffer,new Map());
  const key = JSON.stringify(options), entries = cache.get(buffer);
  if (!entries.has(key)){
    const channels = Array.from({length:buffer.numberOfChannels}, (_,i) => buffer.getChannelData(i));
    const result = context.createBuffer(channels.length,buffer.length,buffer.sampleRate);
    correctAudioChannels(channels,buffer.sampleRate,options).forEach((x,i) => result.getChannelData(i).set(x));
    entries.set(key,result);
  }
  return entries.get(key);
}
