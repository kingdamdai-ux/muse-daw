import { measureMap, secondsBetweenTicks, tempoAtTick } from './timeline.js';
import { keyAtBar } from './harmony.js';

// All cuts refer to the original timeline, even when the destination overlaps the source.
export function editArrangement(project, { action, startBar, endBar, barCount, targetBar = endBar + 1, repeatCount = 1 }){
  const { transport, harmony } = project;
  const measures = measureMap(project), total = transport.totalBars;
  const insert = action === 'insert_bars', remove = action === 'delete_bars';
  const valid = (n, max) => Number.isInteger(n) && n >= 1 && n <= max;
  if ((!insert && !remove && action !== 'duplicate_range') || !valid(startBar, total + Number(insert)) ||
      (insert ? !valid(barCount, 128) : !valid(endBar, total) || endBar < startBar) ||
      (!insert && !remove && (!valid(targetBar, total + 1) || !valid(repeatCount, 32)))) throw new RangeError('Invalid arrangement range');
  const count = insert ? barCount : endBar - startBar + 1;
  const at = insert || remove ? startBar : targetBar;
  const next = total + count * (insert ? 1 : remove ? -1 : repeatCount);
  if (!valid(next, 4096)) throw new RangeError('Invalid resulting bar count');
  const spans = [], bars = [];
  let cursor = 0;
  function copy(first, after){
    if (first >= after) return;
    const lo = measures[first - 1].tick, hi = measures[after - 1].tick;
    spans.push({ lo, hi, shift: cursor - lo, first, after, barShift: bars.length + 1 - first });
    for (let i = first; i < after; i++) bars.push(i);
    cursor += hi - lo;
  }
  copy(1, at);
  if (insert){
    const source = Math.min(at, total);
    const { beats, beatTicks } = measures[source - 1];
    cursor += count * beats * beatTicks;
    bars.push(...Array(count).fill(source));
  } else if (!remove) {
    for (let i = 0; i < repeatCount; i++) copy(startBar, endBar + 1);
  }
  copy(remove ? endBar + 1 : at, total + 1);

  function points(list, { lo, hi, shift }, base = 0){
    return list.filter(p => p.tick + base >= lo && p.tick + base < hi)
      .map(p => ({ ...p, tick: p.tick + base + shift }));
  }
  function crop(items, span, base = 0){
    return items.flatMap(item => {
      const start = Math.max(span.lo, item.tick + base);
      const end = Math.min(span.hi, item.tick + base + item.duration);
      return end > start ? [{ ...item, tick: start + span.shift, duration: end - start }] : [];
    });
  }
  function uniqueId(items){
    const reserved = new Set(items.map(i => i.id)), used = new Set();
    let seq = 0;
    return id => {
      if (!used.has(id)) { used.add(id); return id; }
      let value;
      do { value = id + '-edit-' + ++seq; } while (reserved.has(value));
      return value;
    };
  }
  for (const track of project.tracks){
    const id = uniqueId(track.clips);
    track.clips = spans.flatMap(span => track.clips.flatMap(clip => {
      const lo = Math.max(clip.startTick, span.lo);
      const hi = Math.min(clip.startTick + clip.durationTicks, span.hi);
      if (lo >= hi) return [];
      const result = { ...clip, id: id(clip.id), startTick: lo + span.shift, durationTicks: hi - lo };
      const local = { lo, hi, shift: -lo };
      if (clip.notes) result.notes = crop(clip.notes, local, clip.startTick);
      if (clip.controllers) result.controllers = Object.fromEntries(Object.entries(clip.controllers)
        .map(([key, lane]) => [key, { ...lane, points: points(lane.points, local, clip.startTick) }]));
      if (clip.audioAssetId && result.durationTicks !== clip.durationTicks){
        const rate = clip.stretchRatio ?? (clip.sourceBpm ? tempoAtTick(project, clip.startTick) / clip.sourceBpm :
          clip.warp ? 1 : 2 ** ((clip.pitchCents ?? 0) / 1200));
        const skipped = clip.reverse ? secondsBetweenTicks(project, hi, clip.startTick + clip.durationTicks)
          : secondsBetweenTicks(project, clip.startTick, lo);
        result.audioOffsetSec = (clip.audioOffsetSec ?? 0) + skipped * rate;
        if (lo !== clip.startTick) result.fadeInSec = 0;
        if (hi !== clip.startTick + clip.durationTicks) result.fadeOutSec = 0;
      }
      return [result];
    }));
  }
  for (const strip of [...project.tracks, ...(project.buses ?? []), project.master]){
    for (const lane of Object.values(strip?.automation ?? {})) lane.points = spans.flatMap(span => points(lane.points, span));
  }
  if (harmony.chords) harmony.chords = spans.flatMap(span => crop(harmony.chords, span));
  if (project.sections){
    const id = uniqueId(project.sections);
    project.sections = project.sections.flatMap(section => {
      const { startBar: a, endBar: b } = section;
      if (insert && a < at && b >= at) return [{ ...section, endBar: b + count }];
      if (remove && a < at && b > endBar) return [{ ...section, endBar: b - count }];
      return spans.flatMap(({ first, after, barShift }) => {
        const startBar = Math.max(a, first) + barShift, endBar = Math.min(b, after - 1) + barShift;
        return startBar <= endBar ? [{ ...section, id: id(section.id), startBar, endBar }] : [];
      });
    }).sort((a, b) => a.startBar - b.startBar);
  }
  if (transport.tempoMap?.length){
    const map = transport.tempoMap;
    transport.tempoMap = spans.flatMap(span => {
      const events = points(map, span);
      if (span.lo && events[0]?.tick !== span.lo + span.shift){
        const curve = map.findLast(p => p.tick < span.lo)?.curve ?? 'step';
        events.unshift({ tick: span.lo + span.shift, bpm: tempoAtTick(project, span.lo), curve });
      }
      return events;
    });
  }
  // Restore inherited meter and key at both edges of a cut.
  const meters = [], keys = [];
  let [num, den] = transport.initialTimeSignature, key = harmony.initialKey;
  bars.forEach((source, i) => {
    const { beats, beatTicks } = measures[source - 1];
    const denominator = 3840 / beatTicks;
    if (beats !== num || denominator !== den){
      meters.push({ bar: i + 1, numerator: beats, denominator });
      num = beats; den = denominator;
    }
    const current = keyAtBar(project, source);
    if (current.root !== key.root || current.scale !== key.scale) keys.push({ bar: i + 1, ...current });
    key = current;
  });
  if (transport.timeSignatures || meters.length) transport.timeSignatures = meters;
  if (harmony.modulations || keys.length) harmony.modulations = keys;
  transport.totalBars = next;
  return { totalBars: next };
}
