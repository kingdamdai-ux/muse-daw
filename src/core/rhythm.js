import { DRUM_PITCH } from './constants.js';
import { activeChordsInRange, keyAtTick, parseChordIntervals } from './harmony-context.js';
import { degreePitch } from './motif.js';
import { midiTimelinePoint } from './timeline.js';

const pc = value => (value%12+12)%12;
const nearby = (root, center) => center+pc(root-center+6)-6;
export function euclideanPattern(pulses,steps,rotation=0) {
  if (!Number.isInteger(steps) || steps<1 || steps>64 || !Number.isInteger(pulses) ||
    pulses<1 || pulses>steps || !Number.isInteger(rotation)) throw new RangeError('Invalid Euclidean rhythm');
  return Array.from({length:steps},(_,i)=>{
    const step = ((i-rotation)%steps+steps)%steps;
    return (step*pulses)%steps < pulses;
  });
}

function kitPitch(track,pitch) {
  const kit = track.instrument.patchId;
  if (kit === 'sfz-acoustic-kit') return pitch;
  const available = kit === 'user-sampler'
    ? Array.from({length:128},(_,i)=>i).filter(i=>track.instrument.zones?.some(z=>i>=(z.lowPitch??0) && i<=(z.highPitch??127) && z.trigger!=='release'))
    : Object.values(DRUM_PITCH);
  if (!available.length) throw new Error('Configure sampler zones before generating drums');
  return available.reduce((a,b)=>Math.abs(b-pitch)<Math.abs(a-pitch)?b:a);
}
const isDrum = track => track.kind==='drum' || ['drum-kit','sfz-acoustic-kit'].includes(track.instrument.patchId);
const chordAt = (project,tick) => activeChordsInRange(project,tick,tick+1)[0];

export function writeEuclidean(project,track,measures,start,end,options,add) {
  const { pulses=3, steps=8, rotation=0, stepBeats=.25, accentPct=20, pitches,
    registerMidi, gatePct=80, velocity=90 } = options;
  if (!(stepBeats>0 && Number.isFinite(stepBeats)) || (pitches && !pitches.length)) throw new RangeError('Invalid rhythm step or pitches');
  const pattern = euclideanPattern(pulses,steps,rotation), drum = isDrum(track);
  let pulse = 0, index = 0;
  for (let tick=start; tick<end; index++) {
    const measure = measures[midiTimelinePoint(measures,tick)-1];
    const step = Math.max(1,Math.round(measure.beatTicks*stepBeats));
    if (pattern[index%steps]) {
      let pitch;
      if (pitches) pitch = pitches[pulse%pitches.length];
      else if (drum) pitch = kitPitch(track,registerMidi ?? 42);
      else {
        const {root,quality} = chordAt(project,tick);
        const intervals = parseChordIntervals(quality);
        pitch = nearby(root,registerMidi ?? 60)+intervals[pulse%intervals.length];
      }
      const accent = index%steps === pattern.indexOf(true) || (tick-measure.tick)%measure.beatTicks===0;
      add(tick,pitch,Math.max(1,Math.round(step*gatePct/100)),velocity*(accent?1+accentPct/100:1));
      pulse++;
    }
    tick += step;
  }
}

export function modernDrumHits(style,beats,ghostNotes) {
  const middle = Math.ceil(beats/2);
  const hits = [];
  const hit = (at,pitch,level) => hits.push([at,pitch,level]);
  if (style==='cinematic_taiko') {
    const accents = beats===7?[0,2,4]:beats===5?[0,3]:[0,middle];
    accents.forEach((at,i)=>{ hit(at,36,1); hit(at,[45,47,50][i%3],.86); });
    for (let i=0; i<beats; i++) hit(i+.75,47,.37+.4*i/beats);
  } else if (style==='jazz_ride') {
    for (let i=0; i<beats; i++) {
      hit(i,51,.82);
      if (i%2) { hit(i+2/3,51,.62); hit(i,44,.64); }
      if (ghostNotes && i%3===1) hit(i+.5,38,.35);
    }
  } else {
    hit(0,36,1);
    hit(middle+.5,36,.88);
    if (style==='dnb') hit(1,38,.94);
    hit(style==='dnb' && beats===4?3:middle,38,.98);
    for (let i=0; i<beats; i++) {
      hit(i+.5,42,.66);
      if (style==='trap_halftime' && i===beats-1) {
        for (let j=0; j<3; j++) hit(i+j/3,42,.55+.1*j);
      } else if (ghostNotes) hit(i+.75,42,.33);
    }
  }
  return hits;
}
export function fillDrums(style,beats,hit) {
  if (style==='none') return;
  const start = beats/2, span = beats-start;
  if (style==='snare_roll') {
    for (let t=start; t<beats; t+=t<start+span/2?.25:.125) hit(t,38,.43+.56*(t-start)/span);
  } else {
    const pitches = style==='syncopated_kick'?[36,38,36]:[50,47,45];
    pitches.forEach((pitch,i)=>hit(start+span*[0,.42,.78][i],pitch,.71+.12*i));
  }
}

export function writeTransition(project,track,map,start,end,options,add,controllers) {
  const drum = isDrum(track), { registerMidi } = options;
  const kind = options.transitionKind ?? (drum?'snare_buildup':'riser_swell');
  const span = end-start;
  const tone = keyAtTick(project,start).root;
  if (kind==='snare_buildup') {
    const pitch = drum ? kitPitch(track,registerMidi ?? 38) : registerMidi ?? 38;
    for (let tick=start; tick<end;) {
      const measure = map[midiTimelinePoint(map,tick)-1], fraction = (tick-start)/span;
      const step = Math.max(1,Math.round(measure.beatTicks/2**Math.floor(fraction*4)));
      add(tick,pitch,Math.max(1,Math.floor(step*.55)),45+79*fraction);
      tick += step;
    }
  } else if (kind==='riser_swell') {
    const root = nearby(tone,registerMidi ?? 60);
    for (const interval of [0,7,12]) add(start,root+interval,span,81,{ brightness:.85, pressure:.75 });
    for (const [cc,min,max] of [['cc11',24,127],['cc74',20,124]]) {
      controllers[cc] = Array.from({length:Math.min(span,17)},(_,i)=>{
        const ratio = i/(Math.min(span,17)-1 || 1);
        return {tick:start+Math.round((span-1)*ratio),value:Math.round(min+(max-min)*ratio)};
      });
    }
  } else if (kind==='crash_impact') {
    const root = nearby(chordAt(project,start).root,registerMidi ?? 48);
    const pitches = drum ? [36,49].map(n=>kitPitch(track,n)) : [root,root-12];
    for (const pitch of new Set(pitches)) add(start,pitch,span,125);
  } else if (kind==='harmonic_pickup') {
    const following = Math.min(end,map.at(-1).tick-1), root = chordAt(project,following).root;
    const center = nearby(root,registerMidi ?? 69);
    const beat = map[midiTimelinePoint(map,end-1)-1].beatTicks;
    const width = Math.min(span,beat*2), count = Math.min(8,width);
    for (let i=0; i<count; i++) {
      const tick = end-width+Math.floor(width*i/count);
      add(tick,degreePitch(project,tick,center,i-count+1,true),Math.max(1,Math.floor(width/count*.9)),75+25*i/count);
    }
  } else throw new Error('Unknown transition: '+kind);
}
