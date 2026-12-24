import { keyAtBar, keyAtTick, scalePitchClasses, parseChordIntervals, activeChordsInRange } from './harmony-context.js';
export { keyAtBar, keyAtTick, scalePitchClasses, parseChordIntervals, activeChordsInRange };
import { fillDrums, modernDrumHits, writeEuclidean, writeTransition } from './rhythm.js';
import { developMotif } from './motif.js';
import { SCALES, midiName, DRUM_PITCH } from './constants.js';
import { clipRange, measureMap, midiTimelinePoint } from './timeline.js';
import { findRouteAPatch } from './patch-catalog.js';

const pc = n => ((n % 12) + 12) % 12;
const nearest = (root, center) => center + pc(root - center + 6) - 6;
const ascending = (a, b) => a - b;

export function voiceChordProgression(chords, { voicing = 'close', registerMidi = 60 } = {}){
  let previous;
  return chords.map(({ root, quality, bass }) => {
    let intervals = parseChordIntervals(quality);
    if (voicing === 'shell' && intervals.length > 3) intervals = [0, intervals[1], intervals[3]];
    if (voicing === 'spread'){
      const low = nearest(bass ?? root, registerMidi-12);
      const middle = [intervals[1],intervals[3] ?? 10].map(n=>nearest(root+n,low+14)).sort(ascending);
      const top = nearest(root+(intervals[4] ?? intervals[2] ?? 7),low+27);
      return [low,...middle,top];
    }
    if (voicing === 'quartal'){
      const fourth = intervals.includes(4) ? 6 : 5;
      const choices = [0,1,2,3].map(i=>{
        const base = nearest(root,registerMidi-8)+12*(i-1);
        return [base,base+fourth,base+fourth+5,base+fourth+10];
      }).filter(v=>v[0]>=0 && v[3]<=127);
      const motion = v=>v.reduce((s,p,i)=>s+Math.abs(p-(previous?.[i] ?? registerMidi)),0);
      previous = choices.sort((a,b)=>motion(a)-motion(b))[0];
      return previous;
    }
    const classes = intervals.map(pc).sort(ascending);
    let best, cost = Infinity;
    for (let low = registerMidi - 24; low <= registerMidi + 12; low++){
      if (!classes.includes(pc(low - root))) continue;
      const notes = classes.map(n => low + pc(n + root - low)).sort(ascending);
      if (voicing === 'drop2' && notes.length > 2) notes[notes.length - 2] -= 12;
      if (voicing === 'open') for (let i = 1; i < notes.length; i += 2) notes[i] += 12;
      notes.sort(ascending);
      if (bass !== undefined && pc(notes[0]) !== bass) notes.unshift(notes[0] - pc(notes[0] - bass));
      if (notes[0] < 0 || notes.at(-1) > 127) continue;
      const distance = notes.reduce((sum, pitch, i) =>
        sum + Math.abs(pitch - (previous?.[Math.min(i, previous.length - 1)] ?? registerMidi)), 0);
      if (distance < cost) { best = notes; cost = distance; }
    }
    previous = best;
    return best;
  });
}

function drumPart(track, measures, options, add){
  const { style = 'pop_rock', ghostNotes = true, fillEveryBars = 4, startBar, endBar, velocity = 104 } = options;
  const { patchId, zones } = track.instrument;
  const pitches = patchId === 'user-sampler' ? Array.from({ length: 128 }, (_, n) => n)
    .filter(n => zones?.some(z => (z.lowPitch ?? 0) <= n && (z.highPitch ?? 127) >= n && z.trigger !== 'release'))
    : patchId === 'sfz-acoustic-kit' ? [36,38,42,...(style === 'jazz_ride' ? [44] : []),45,46,47,49,50,51] : Object.values(DRUM_PITCH);
  if (!pitches.length) throw new Error('Configure sampler zones before generating drums');
  for (let bar = startBar; bar <= endBar; bar++){
    const { tick, beats, beatTicks } = measures[bar - 1];
    const hit = (b, pitch, level) => {
      if (b >= beats) return;
      const key = pitches.reduce((a, p) => Math.abs(p - pitch) < Math.abs(a - pitch) ? p : a);
      add(tick + Math.round(b * beatTicks), key, Math.round(beatTicks / 5), velocity * level);
    };
    const modern = ['dnb','trap_halftime','jazz_ride','cinematic_taiko'].includes(style);
    const fill = fillEveryBars && (bar-startBar+1)%fillEveryBars===0;
    if (modern) {
      for (const [position,pitch,level] of modernDrumHits(style,beats,ghostNotes)) hit(position,pitch,level);
      if (fill) fillDrums(options.fillStyle ?? 'tom_cascade',beats,hit);
      continue;
    }
    if (fill && options.fillStyle) fillDrums(options.fillStyle,beats,hit);
    for (let i = 0; i < beats; i++){
      if (style === 'four_on_floor' || i === 0 || (style === 'pop_rock' && i === 2)) hit(i, 36, 1);
      if (style === 'breakbeat' && i === 1) hit(i + 0.5, 36, 0.88);
      if (style === 'half_time' ? i === 2 : i % 2) hit(i, 38, 0.94);
      hit(i + 0.5, i === beats - 1 ? 46 : 42, 0.68);
      if (ghostNotes && i % 2 === 0) hit(i + 0.75, 38, 0.35);
      if (fill && !options.fillStyle && i >= beats / 2){
        hit(i + 0.25, 38, 0.75);
        hit(i + 0.75, i === beats - 1 ? 45 : 50, 0.9);
      }
    }
  }
}

function melodyPart(project, measures, chords, options, add){
  const { startBar, endBar, seed = 1, density = 0.65, contour = 'arch', referenceTrackId,
    registerMidi = 67, velocity = 96 } = options;
  const counter = options.pattern === 'countermelody';
  const reference = counter && project.tracks.find(t => t.id === referenceTrackId);
  if (counter && !reference) throw new Error('countermelody requires an existing referenceTrackId');
  const lead = reference ? reference.clips.flatMap(c => (c.notes ?? []).map(n => ({ ...n, tick: n.tick + c.startTick }))) : [];
  let state = seed >>> 0;
  const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296;
  const motif = Array.from({ length: 16 }, random);
  let previous = registerMidi, jump = 0;
  for (let bar = startBar; bar <= endBar; bar++){
    const { tick: first, beats, beatTicks } = measures[bar - 1];
    const { root, scale } = keyAtBar(project, bar);
    const allowed = scalePitchClasses(root, scale);
    for (let i = 0; i < beats * 2; i++){
      const tick = first + i * beatTicks / 2;
      const chord = chords[midiTimelinePoint(chords, tick) - 1];
      if (!chord || tick >= chord.tick + chord.duration) continue;
      const strong = i % 2 === 0;
      const duration = Math.min(Math.round(beatTicks * 0.44), chord.tick + chord.duration - tick);
      const sounding = lead.filter(n => n.tick < tick + duration && n.tick + n.duration > tick);
      if (sounding.some(n => n.duration < 1.5 * beatTicks)) continue;
      if ((bar - startBar) % 2 && i >= beats * 2 - 2) continue;
      if (i && motif[i % 16] > density * (strong ? 1 : 0.8)) continue;
      const tones = parseChordIntervals(chord.quality).map(n => pc(n + chord.root));
      if (chord.bass !== undefined) tones.push(chord.bass);
      const x = ((bar - startBar) % 4 + i / (beats * 2)) / 4;
      const curve = { ascending: x, descending: 1 - x, arch: Math.sin(Math.PI * x), wave: 0.5 + 0.5 * Math.sin(4 * Math.PI * x) }[contour];
      const target = registerMidi + (curve - 0.5) * 12 + (random() - 0.5) * 4;
      let best, cost = Infinity;
      for (let pitch = registerMidi - 12; pitch <= registerMidi + 12; pitch++){
        const tone = tones.includes(pc(pitch));
        if (allowed.size && !allowed.has(pc(pitch)) || !tone && (strong || tones.includes(pc(pitch - 1)))) continue;
        if (sounding.some(n => ![3,4,7,8,9].includes(Math.abs(n.pitch - pitch) % 12))) continue;
        const delta = pitch - previous;
        const score = Math.abs(pitch - target) + Math.abs(delta) * (strong ? 0.45 : 1.4) +
          (delta === 0 ? 3 : 0) + (Math.abs(jump) > 5 && jump * delta >= 0 ? 8 : 0) + random();
        if (score < cost) { best = pitch; cost = score; }
      }
      if (best === undefined) continue;
      add(tick, best, duration, velocity * (strong ? 1 : 0.82));
      jump = best - previous;
      previous = best;
    }
  }
}

export function generateHarmonyClip(project, options){
  const { startBar, endBar, pattern, trackId, voicing, registerMidi = pattern === 'bassline' ? 36 : 60,
    rhythm = 'whole', strumTicks = rhythm === 'strum' ? 24 : 0, sustainPedal, direction = 'up',
    rateBeats = 0.25, octaves = 1, gatePct = 80, style = 'root', articulation, velocity } = options;
  const measures = measureMap(project);
  const { start, end } = clipRange(measures, startBar, endBar);
  const notes = [], controllers = {};
  function add(tick, pitch, duration, level, expression){
    if (tick >= end || duration <= 0) return;
    notes.push({ tick, pitch: Math.min(127, Math.max(0, pitch)), duration: Math.min(end - tick, duration),
      velocity: Math.min(127, Math.max(1, Math.round(level))), ...(articulation && { articulation }), ...expression });
  }
  const track = project.tracks.find(t=>t.id===trackId);
  if (pattern === 'euclidean' || pattern === 'transition') {
    if (pattern === 'euclidean') writeEuclidean(project,track,measures,start,end,options,add);
    else writeTransition(project,track,measures,start,end,options,add,controllers);
    return { notes:notes.sort((a,b)=>a.tick-b.tick), controllers };
  }
  if (pattern === 'drums'){
    drumPart(project.tracks.find(t => t.id === trackId), measures, options, add);
    return { notes: notes.sort((a, b) => a.tick - b.tick), controllers };
  }
  const chords = activeChordsInRange(project, start, end);
  if (pattern === 'motif_develop'){
    developMotif(project,measures,options,add);
    return { notes, controllers };
  }
  if (pattern === 'melody' || pattern === 'countermelody'){
    melodyPart(project, measures, chords, options, add);
    return { notes, controllers };
  }
  const voices = voiceChordProgression(chords, { voicing, registerMidi });
  for (const [i, chord] of chords.entries()){
    const { tick, duration, root, quality } = chord, stop = tick + duration;
    const beat = measures[midiTimelinePoint(measures, tick) - 1].beatTicks;
    const pitches = voices[i];
    if (pattern === 'ostinato'){
      const step = Math.max(1,Math.round((options.rateBeats ?? .5)*beat));
      const intervals = parseChordIntervals(quality), pedal = nearest(chord.bass ?? root,registerMidi);
      const upper = [intervals[2] ?? 7,intervals[1],intervals[3] ?? 12];
      for (let t=tick,j=0; t<stop; t+=step,j++){
        const pitch = j%2 ? nearest(root,registerMidi)+upper[(j>>1)%3] : pedal;
        add(t,pitch,Math.min(stop-t,Math.max(1,Math.round(step*gatePct/100))),(velocity ?? 96)*(j%2 ? .78 : 1));
      }
    } else if (pattern === 'chords'){
      const stride = rhythm === 'half' ? Math.ceil(duration / 2) : rhythm === 'offbeat' ? beat :
        rhythm === 'syncopated' ? Math.round(beat * 1.5) : duration;
      for (let t = tick + (rhythm === 'offbeat' ? beat / 2 : 0); t < stop; t += stride){
        pitches.forEach((pitch, j) => {
          const at = t + j * strumTicks;
          add(at, pitch, Math.min(stop - at, Math.max(1, Math.round(stride * (sustainPedal ? 0.75 : 0.95)))), velocity ?? 92);
        });
      }
      if (sustainPedal) (controllers.cc64 ??= []).push({ tick, value: 127 }, { tick: stop - 1, value: 0 });
    } else if (pattern === 'arpeggio'){
      const stride = Math.max(1, Math.round(rateBeats * beat));
      const base = direction === 'chordOrder' ? parseChordIntervals(quality).map(n => nearest(root, registerMidi) + n) : pitches;
      const cycle = Array.from({ length: octaves }, (_, j) => base.map(p => p + 12 * j)).flat();
      if (direction === 'down') cycle.reverse();
      if (direction === 'upDown') cycle.push(...cycle.slice(1, -1).reverse());
      for (let t = tick, j = 0; t < stop; t += stride, j++){
        add(t, cycle[j % cycle.length], Math.min(stop - t, Math.max(1, Math.round(stride * gatePct / 100))), velocity ?? 90);
      }
    } else if (pattern === 'bassline'){
      const bass = nearest(chord.bass ?? root, registerMidi);
      const next = chords[i + 1];
      const approach = next && duration >= beat ? Math.round(beat / 4) : 0;
      const intervals = parseChordIntervals(quality);
      const stride = style === 'syncopated' ? Math.round(beat * 0.75) : beat;
      for (let t = tick + (style === 'offbeat' ? beat / 2 : 0), j = 0; t < stop - approach; t += stride, j++){
        const pitch = style === 'octave' ? bass + 12 * (j % 2) :
          style === 'walking' ? nearest(root, registerMidi) + intervals[j % intervals.length] : bass;
        add(t, pitch, Math.min(stop - approach - t, Math.round(stride * 0.8)), velocity ?? 100);
      }
      if (approach){
        const target = nearest(next.bass ?? next.root, registerMidi);
        const safe = pitch => intervals.some(n => pc(pitch - root) === pc(n)) ||
          !intervals.some(n => pc(pitch - root - 1) === pc(n));
        const step = [-1, 1, -2, 2].find(n => safe(target + n)) ?? -1;
        add(stop - approach, target + step, approach, (velocity ?? 100) * 0.8);
      }
    } else throw new Error('Unknown pattern: ' + pattern);
  }
  return { notes, controllers };
}

export function analyzeProjectHarmony(project, { startBar = 1, endBar = project.transport.totalBars, trackIds } = {}){
  const map = measureMap(project), { start, end } = clipRange(map, startBar, endBar);
  const chords = activeChordsInRange(project, start, end);
  const tracks = [], findings = [];
  for (const track of project.tracks){
    if (track.kind !== 'instrument' || findRouteAPatch(track.instrument.patchId)?.kind === 'drum' ||
        (trackIds && !trackIds.includes(track.id))) continue;
    let count = 0, keyed = 0, inside = 0, tones = 0, min = 128, max = -1;
    for (const clip of track.clips) for (const note of clip.notes ?? []){
      const tick = clip.startTick + note.tick;
      if (tick < start || tick >= end) continue;
      const bar = midiTimelinePoint(map, tick);
      const beat = 1 + (tick - map[bar - 1].tick) / map[bar - 1].beatTicks;
      const key = keyAtBar(project, bar);
      const chord = chords[midiTimelinePoint(chords, tick) - 1];
      const active = chord && tick < chord.tick + chord.duration ? chord : null;
      const classes = active ? parseChordIntervals(active.quality).map(n => pc(n + active.root)) : [];
      if (active?.bass !== undefined) classes.push(active.bass);
      const { pitch, duration } = note;
      count++;
      min = Math.min(pitch, min);
      max = Math.max(pitch, max);
      const inScale = scalePitchClasses(key.root, key.scale).has(pc(pitch));
      if (key.scale !== 'off') { keyed++; if (inScale) inside++; }
      if (classes.includes(pc(pitch))) { tones++; continue; }
      function report(kind){
        findings.push({ kind, trackId: track.id, trackName: track.name, bar, beat, pitch, noteName: midiName(pitch),
          durationTicks: duration, activeKey: key, activeChord: active && { ...active } });
      }
      if (classes.includes(pc(pitch - 1)) && Math.min(duration, active.tick + active.duration - tick) >= 120) report('avoid_b9');
      if (key.scale !== 'off' && !inScale && duration >= 240) report('out_of_scale');
    }
    tracks.push({ trackId: track.id, trackName: track.name, noteCount: count, inScaleRatio: keyed ? inside / keyed : null,
      chordToneRatio: count ? tones / count : 0, pitchRange: count ? [min, max] : null });
  }
  findings.sort((a, b) => a.kind.localeCompare(b.kind) || a.bar - b.bar || a.beat - b.beat);
  return { tracks, findings: findings.slice(0, 50) };
}

const qualities = ['major','minor','7','maj7','m7','dim','m7b5','sus4','sus2','aug','add9','m9','maj9'];
const templates = qualities.flatMap(quality => Array.from({ length: 12 }, (_, root) => ({
  root, quality, tones: parseChordIntervals(quality).map(i => pc(root + i)),
})));
const sum = a => a.reduce((n, v) => n + v, 0);
const bins = () => Array(12).fill(0);
const profiles = {
  major: [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],
  minor: [6.33,2.68,3.52,5.38,2.6,3.53,2.54,4.75,3.98,2.69,3.34,3.17],
};

function keyScores(windows){
  const weights = bins().map((_, i) => sum(windows.map(w => w.chroma[i])));
  const centered = weights.map(v => v - sum(weights) / 12);
  const scores = [];
  for (const scale of ['major','minor','lydian','dorian','mixolydian']){
    const profile = [...(profiles[scale] ?? profiles[scale === 'dorian' ? 'minor' : 'major'])];
    const swap = { lydian: [5,6], dorian: [8,9], mixolydian: [11,10] }[scale];
    if (swap) profile[swap[1]] = profile.splice(swap[0], 1, 1.8)[0] + 0.7;
    const curve = profile.map(v => v - sum(profile) / 12);
    const norm = Math.sqrt(sum(centered.map(v => v*v)) * sum(curve.map(v => v*v))) || 1;
    for (let root = 0; root < 12; root++){
      const r = sum(centered.map((v, i) => v * curve[pc(i-root)])) / norm;
      scores.push({ root, scale, confidence: Math.max(0, r - (swap ? 0.08 : 0)) });
    }
  }
  return scores.sort((a,b) => b.confidence - a.confidence);
}

// A uniform change penalty lets Viterbi compare staying with the best previous state in O(states).
export function inferChroma(windows, fallback = { root: 0, scale: 'major' }){
  if (!windows.some(w => sum(w.chroma))) throw new Error('No pitched notes in range');
  let scores = templates.map(t => t.root === fallback.root && t.quality ===
    (SCALES[fallback.scale]?.includes(3) ? 'minor' : 'major') ? 0.001 : 0);
  const history = [];
  for (const { chroma, bassChroma } of windows){
    const total = sum(chroma), peak = Math.max(...chroma), bassPeak = Math.max(...bassChroma);
    const best = scores.indexOf(Math.max(...scores));
    const row = templates.map(({ tones, root }, i) => {
      const prev = total && scores[best] - 0.09 > scores[i] ? best : i;
      const inside = sum(tones.map(k => chroma[k]));
      const completeness = sum(tones.map(k => Math.min(1, chroma[k] / (peak * 0.28 || 1)))) / tones.length;
      const confidence = total ? inside / total * completeness : 0;
      const score = total ? (2 * inside - total - chroma[pc(root+1)] * 0.3) / total +
        1.3 * completeness + 0.18 * bassChroma[root] / (bassPeak || 1) - 0.025 * tones.length : 0;
      return { prev, confidence, value: scores[prev] + score - (prev === i ? 0 : 0.09) };
    });
    history.push(row);
    scores = row.map(r => r.value);
  }
  let state = scores.indexOf(Math.max(...scores));
  const chords = [];
  for (let i = windows.length-1; i >= 0; i--){
    const { chroma, bassChroma, bar, ...time } = windows[i];
    const { root, quality, tones } = templates[state];
    const bass = bassChroma.indexOf(Math.max(...bassChroma));
    const { confidence, prev } = history[i][state];
    chords.push({ ...time, root, quality, ...(bass !== root && tones.includes(bass) &&
      bassChroma[bass] > 1.5 * bassChroma[root] && { bass }), confidence });
    state = prev;
  }
  chords.reverse();
  const detectedKey = keyScores(windows)[0], modulations = [];
  let current;
  for (let bar = windows[0].bar; bar + 3 <= windows.at(-1).bar; bar += 4){
    const block = keyScores(windows.filter(w => w.bar >= bar && w.bar < bar + 4));
    const { root, scale, confidence } = block[0];
    if (!current) current = block[0];
    else if (confidence > 0.5 && confidence > block.find(k => k.root === current.root && k.scale === current.scale).confidence + 0.18){
      modulations.push({ bar, root, scale });
      current = block[0];
    }
  }
  return { chords, detectedKey, modulations, meanConfidence: sum(chords.map(c => c.confidence)) / chords.length };
}

export function inferHarmonyFromTracks(project, { startBar = 1, endBar = project.transport.totalBars, trackIds, harmonicRhythmBeats } = {}){
  const map = measureMap(project), windows = [];
  clipRange(map, startBar, endBar);
  const notes = project.tracks.filter(t => t.kind === 'instrument' && findRouteAPatch(t.instrument.patchId)?.kind !== 'drum' &&
    (trackIds ? trackIds.includes(t.id) : !t.channel.mute)).flatMap(t => t.clips.flatMap(c =>
      (c.notes ?? []).map(n => ({ ...n, tick: n.tick + c.startTick }))));
  for (let bar = startBar; bar <= endBar; bar++){
    const m = map[bar-1], step = Math.round((harmonicRhythmBeats ?? m.beats) * m.beatTicks);
    if (!(step > 0)) throw new Error('Invalid harmonic rhythm');
    for (let tick = m.tick; tick < map[bar].tick; tick += step){
      const duration = Math.min(step, map[bar].tick - tick), chroma = bins(), bassChroma = bins();
      const active = notes.filter(n => n.tick < tick + duration && n.tick + n.duration > tick);
      const lowest = active.reduce((p,n) => Math.min(p,n.pitch), Infinity);
      for (const n of active){
        const overlap = Math.min(n.tick+n.duration, tick+duration) - Math.max(n.tick,tick);
        const weight = overlap / duration * (0.4 + 0.6 * n.velocity / 127);
        chroma[pc(n.pitch)] += weight;
        if (n.pitch < 55 || n.pitch === lowest) bassChroma[pc(n.pitch)] += weight;
      }
      windows.push({ tick, duration, bar, chroma, bassChroma });
    }
  }
  return inferChroma(windows, keyAtBar(project, startBar));
}

export function generateChordProgression(project, { startBar = 1, endBar = project.transport.totalBars, style = 'pop',
  extensionLevel = 'sevenths', harmonicRhythmBars = 1, secondaryDominants, tritoneSub, modalInterchange,
  cadence = 'authentic', seed = 1 } = {}){
  const map = measureMap(project), chords = [], romanNumerals = [];
  clipRange(map, startBar, endBar);
  if (![0.5,1,2].includes(harmonicRhythmBars)) throw new Error('Invalid harmonic rhythm');
  const degree = {
    I:[0,'maj7'], i:[0,'m7'], ii:[2,'m7'], 'iiø':[2,'m7b5'], iii:[4,'m7'], III:[3,'maj7'],
    IV:[5,'maj7'], iv:[5,'m7'], V:[7,'7'], vi:[9,'m7'], bVI:[8,'maj7'], bVII:[10,'maj7'], III7:[4,'7'],
  };
  const frames = [];
  for (let bar = startBar; bar <= endBar; bar += Math.max(1,harmonicRhythmBars)){
    const tick = map[bar-1].tick, end = map[Math.min(endBar,bar+Math.max(1,harmonicRhythmBars)-1)].tick;
    frames.push({ bar, tick });
    if (harmonicRhythmBars === 0.5) frames.push({ bar, tick: (tick+end)/2 });
  }
  function append(tick, end, root, quality, label){
    chords.push({ tick, duration: end-tick, root: pc(root), quality });
    romanNumerals.push(label);
  }
  for (const [i, { bar, tick }] of frames.entries()){
    const end = frames[i+1]?.tick ?? map[endBar].tick;
    const { root, scale } = keyAtBar(project, bar), minor = SCALES[scale]?.includes(3);
    const styles = {
      pop: minor ? (seed % 2 ? 'i bVII bVI V' : 'i bVI III bVII') : 'I V vi IV',
      royal_road: 'IV V iii vi', jazz_ii_v_i: minor ? 'iiø V i iv' : 'ii V I vi',
      neo_soul: 'iv bVII I vi', cinematic: minor ? 'i bVI III bVII' : 'I bVI bVII I',
      andalusian: 'i bVII bVI V', city_pop: 'IV III7 vi ii',
    };
    const pattern = styles[style].split(' ');
    let label = pattern[i%4];
    if (modalInterchange && i%4 >= 2 && !minor) label = i%2 ? 'iv' : 'bVI';
    const left = frames.length-i;
    if (left === 1) label = cadence === 'half' ? 'V' : cadence === 'deceptive' ? 'vi' : minor ? 'i' : 'I';
    if (left === 2 && cadence !== 'half') label = cadence === 'plagal' ? (minor ? 'iv' : 'IV') : 'V';
    const [offset, seventh] = degree[label];
    let quality = seventh;
    if (extensionLevel === 'triads') quality = ({ maj7:'major', m7:'minor', m7b5:'dim', 7:'major' })[seventh];
    if (extensionLevel === 'extended') quality = ({ maj7:'maj9', m7:'m9', m7b5:'m7b5', 7:minor ? '7b9' : '9' })[seventh];
    if (label === 'bVII' && style === 'neo_soul') quality = '13';
    if (label === 'V' && left <= 2) quality = '7';
    const next = pattern[(i+1)%4];
    const split = secondaryDominants && left > 2 && ['ii','iii','iv','V','vi'].includes(next);
    const middle = split ? Math.floor((tick+end)/2) : end;
    if (tritoneSub && label === 'V' && left > 1 && cadence !== 'deceptive'){
      append(tick, middle, root + (left === 2 ? 0 : degree[next][0]) + 1, '7', 'subV');
    } else append(tick, middle, root+offset, quality, label);
    if (split) append(middle, end, root+degree[next][0]+(tritoneSub ? 1 : 7), '7', (tritoneSub ? 'subV/' : 'V/')+next);
  }
  return { chords, romanNumerals };
}
