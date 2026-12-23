import { CHORD_TYPES, SCALES } from './constants.js';
import { measureMap, midiTimelinePoint } from './timeline.js';

const pc = n => ((n % 12) + 12) % 12;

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
