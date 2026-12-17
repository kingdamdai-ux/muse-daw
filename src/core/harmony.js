import { CHORD_TYPES, SCALES, midiName, DRUM_PITCH } from './constants.js';
import { clipRange, measureMap, midiTimelinePoint } from './timeline.js';
import { findRouteAPatch } from './patch-catalog.js';

const pc = n => ((n % 12) + 12) % 12;
const nearest = (root, center) => center + pc(root - center + 6) - 6;
const ascending = (a, b) => a - b;

export function keyAtBar({ harmony }, bar){
  let key = harmony.initialKey, last = 0;
  for (const point of harmony.modulations ?? []){
    if (point.bar <= bar && point.bar >= last) { last = point.bar; key = point; }
  }
  return { root: key.root, scale: key.scale };
}

export function keyAtTick(project, tick){
  return keyAtBar(project, midiTimelinePoint(measureMap(project), tick));
}

export function scalePitchClasses(root, scale){
  return new Set((scale === 'off' ? [] : SCALES[scale]).map(n => pc(root + n)));
}

const aliases = { maj: 'major', m: 'minor', min: 'minor', 7: 'dominant7', dom7: 'dominant7',
  maj7: 'major7', M7: 'major7', m7: 'minor7', min7: 'minor7', dim: 'diminished' };
const tensions = {
  m9: [0,3,7,10,14], maj9: [0,4,7,11,14], 9: [0,4,7,10,14], 11: [0,4,7,10,14,17],
  m11: [0,3,7,10,14,17], 13: [0,4,7,10,14,17,21], add9: [0,4,7,14], madd9: [0,3,7,14],
  6: [0,4,7,9], m6: [0,3,7,9], sus2: [0,2,7], sus4: [0,5,7], '7sus4': [0,5,7,10],
  dim7: [0,3,6,9], m7b5: [0,3,6,10], aug: [0,4,8], '7b9': [0,4,7,10,13], '7#9': [0,4,7,10,15], 5: [0,7],
};

export function parseChordIntervals(quality){
  const intervals = CHORD_TYPES[aliases[quality] ?? quality]?.intervals ?? tensions[quality];
  if (!Array.isArray(intervals)) throw new Error('Unknown chord quality: ' + quality);
  return [...intervals];
}

export function activeChordsInRange(project, start, end){
  const selected = (project.harmony.chords ?? []).filter(c => c.tick < end && c.tick + c.duration > start)
    .sort((a, b) => a.tick - b.tick);
  if (selected.length) return selected.map(c => {
    const tick = Math.max(c.tick, start);
    return { ...c, tick, duration: Math.min(end, c.tick + c.duration) - tick };
  });
  const map = measureMap(project), chords = [];
  for (let i = 0; i < map.length - 1; i++){
    const tick = Math.max(map[i].tick, start), duration = Math.min(map[i + 1].tick, end) - tick;
    if (duration <= 0) continue;
    const { root, scale } = keyAtBar(project, i + 1);
    chords.push({ tick, duration, root, quality: SCALES[scale]?.includes(3) ? 'minor' : 'major' });
  }
  return chords;
}

export function voiceChordProgression(chords, { voicing = 'close', registerMidi = 60 } = {}){
  let previous;
  return chords.map(({ root, quality, bass }) => {
    let intervals = parseChordIntervals(quality);
    if (voicing === 'shell' && intervals.length > 3) intervals = [0, intervals[1], intervals[3]];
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
    : patchId === 'sfz-acoustic-kit' ? [36,38,42,45,46,47,49,50,51] : Object.values(DRUM_PITCH);
  if (!pitches.length) throw new Error('Configure sampler zones before generating drums');
  for (let bar = startBar; bar <= endBar; bar++){
    const { tick, beats, beatTicks } = measures[bar - 1];
    const hit = (b, pitch, level) => {
      if (b >= beats) return;
      const key = pitches.reduce((a, p) => Math.abs(p - pitch) < Math.abs(a - pitch) ? p : a);
      add(tick + Math.round(b * beatTicks), key, Math.round(beatTicks / 5), velocity * level);
    };
    for (let i = 0; i < beats; i++){
      if (style === 'four_on_floor' || i === 0 || (style === 'pop_rock' && i === 2)) hit(i, 36, 1);
      if (style === 'breakbeat' && i === 1) hit(i + 0.5, 36, 0.88);
      if (style === 'half_time' ? i === 2 : i % 2) hit(i, 38, 0.94);
      hit(i + 0.5, i === beats - 1 ? 46 : 42, 0.68);
      if (ghostNotes && i % 2 === 0) hit(i + 0.75, 38, 0.35);
      if (fillEveryBars && (bar - startBar + 1) % fillEveryBars === 0 && i >= beats / 2){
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
  function add(tick, pitch, duration, level){
    if (tick >= end || duration <= 0) return;
    notes.push({ tick, pitch: Math.min(127, Math.max(0, pitch)), duration: Math.min(end - tick, duration),
      velocity: Math.min(127, Math.max(1, Math.round(level))), ...(articulation && { articulation }) });
  }
  if (pattern === 'drums'){
    drumPart(project.tracks.find(t => t.id === trackId), measures, options, add);
    return { notes: notes.sort((a, b) => a.tick - b.tick), controllers };
  }
  const chords = activeChordsInRange(project, start, end);
  if (pattern === 'melody' || pattern === 'countermelody'){
    melodyPart(project, measures, chords, options, add);
    return { notes, controllers };
  }
  const voices = voiceChordProgression(chords, { voicing, registerMidi });
  for (const [i, chord] of chords.entries()){
    const { tick, duration, root, quality } = chord, stop = tick + duration;
    const beat = measures[midiTimelinePoint(measures, tick) - 1].beatTicks;
    const pitches = voices[i];
    if (pattern === 'chords'){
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
