import { keyAtTick, scalePitchClasses, activeChordsInRange, parseChordIntervals } from './harmony-context.js';
import { clipRange, midiTimelinePoint } from './timeline.js';

const pc = n => (n%12+12)%12;
const midi = Array.from({length:128},(_,i)=>i);
const closest = (values,pitch) => values.reduce((a,b)=>Math.abs(b-pitch)<Math.abs(a-pitch) ? b : a);
function scaleAt(project,tick){
  const { root, scale } = keyAtTick(project,tick);
  const classes = scalePitchClasses(root,scale);
  return scale==='off' ? midi : midi.filter(p=>classes.has(pc(p)));
}

export function degreePitch(project,tick,pitch,steps,avoid){
  const scale = scaleAt(project,tick);
  const index = scale.indexOf(closest(scale,pitch))+steps;
  const target = scale[Math.max(0,Math.min(scale.length-1,index))];
  if (!avoid) return target;
  const chord = activeChordsInRange(project,tick,tick+1)[0];
  const tones = parseChordIntervals(chord.quality).map(n=>pc(n+chord.root));
  if (chord.bass!==undefined) tones.push(chord.bass);
  const safe = p=>tones.includes(pc(p)) || !tones.includes(pc(p-1));
  if (safe(target)) return target;
  const candidates = scale.filter(safe);
  return closest(steps<0 ? candidates : candidates.reverse(),target);
}

export function transformMotif(project,notes,range,dest,{
  invert, invertPivotMidi, diatonicSteps, avoidClashes=diatonicSteps!==undefined, snapToScale,
  retrograde, timeScale, octaveDoubling,
}){
  if (!notes.length) return [];
  const sorted = notes.map(n=>n.pitch).sort((a,b)=>a-b);
  const pivot = invertPivotMidi ?? (sorted[(sorted.length-1)>>1]+sorted[sorted.length>>1])/2;
  const output = [];
  for (const note of notes){
    const rel = retrograde ? Math.max(0,range.end-note.tick-note.duration) : note.tick-range.start;
    const tick = dest.start+Math.round(rel*(timeScale ?? 1));
    if (tick>=dest.end) continue;
    const duration = Math.min(dest.end-tick,Math.max(1,Math.round(note.duration*(timeScale ?? 1))));
    let pitch = invert ? 2*pivot-note.pitch : note.pitch;
    if (snapToScale || diatonicSteps!==undefined || avoidClashes)
      pitch = degreePitch(project,tick,pitch,diatonicSteps ?? 0,avoidClashes && duration>=120);
    output.push({ ...note, tick, duration, pitch });
  }
  if (octaveDoubling){
    const seen = new Set(output.map(n=>n.tick+':'+n.pitch));
    for (const note of output.slice()){
      const pitch = note.pitch+12*octaveDoubling, id = note.tick+':'+pitch;
      if (pitch<0 || pitch>127 || seen.has(id)) continue;
      seen.add(id);
      output.push({ ...note,pitch,velocity:Math.max(1,Math.round(note.velocity*.82)) });
    }
  }
  return output.sort((a,b)=>a.tick-b.tick);
}

export function developMotif(project,map,options,add){
  const { referenceTrackId, startBar, endBar, variation='sequence', velocity, registerMidi } = options;
  const source = project.tracks.find(t=>t.id===referenceTrackId);
  if (!source) throw new Error('motif_develop requires a valid referenceTrackId');
  const notes = source.clips.flatMap(c=>(c.notes ?? []).map(n=>({...n,tick:c.startTick+n.tick}))).sort((a,b)=>a.tick-b.tick);
  if (!notes.length) throw new Error('No motif notes');
  const first = options.motifStartBar ?? midiTimelinePoint(map,notes[0].tick);
  const last = options.motifEndBar ?? first;
  const {start,end} = clipRange(map,first,last);
  const motif = notes.filter(n=>n.tick>=start && n.tick<end).map(n=>{
    const bar = midiTimelinePoint(map,n.tick), width = map[bar].tick-map[bar-1].tick;
    const scale = scaleAt(project,n.tick), root = keyAtTick(project,n.tick).root;
    const tonic = closest(scale.filter(p=>pc(p)===root),notes[0].pitch);
    return { bar, u:(n.tick-map[bar-1].tick)/width, length:n.duration/width,
      steps:scale.indexOf(closest(scale,n.pitch))-scale.indexOf(tonic), level:n.velocity };
  });
  if (!motif.length) throw new Error('No notes in motif range');
  for (let bar=startBar; bar<=endBar; bar++){
    const origin = map[bar-1].tick, width = map[bar].tick-origin;
    const part = motif.filter(n=>n.bar===first+(bar-startBar)%(last-first+1));
    for (const [i,n] of part.entries()){
      const tick = origin+Math.min(width-1,Math.round(n.u*width));
      const duration = Math.min(map[bar].tick-tick,Math.max(1,Math.round(n.length*width)));
      const chord = activeChordsInRange(project,tick,tick+1)[0];
      const answer = variation==='call_response' && bar%2===0;
      const root = variation==='call_response' && !answer ? keyAtTick(project,tick).root : chord.root;
      const base = closest(midi.filter(p=>pc(p)===root),registerMidi ?? notes[0].pitch);
      const steps = answer ? (i===part.length-1 ? 0 : -n.steps) : n.steps;
      const split = variation==='embellish' && bar>(startBar+endBar)/2 && duration>=2;
      const len = split ? Math.ceil(duration/2) : duration;
      add(tick,degreePitch(project,tick,base,steps,true),len,velocity ?? n.level);
      if (split) add(tick+len,degreePitch(project,tick+len,base,steps+1,true),duration-len,(velocity ?? n.level)*.82);
    }
  }
}
