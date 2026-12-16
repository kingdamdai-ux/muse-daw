// Pure timeline & tempo-map integral math supporting both V1 (12 TPB) and IR v2 (960 PPQN).

import {
  BEATS_PER_BAR,
  TICKS_PER_BAR,
  TICKS_PER_BEAT,
  TICKS_PER_STEP,
  V1_TO_V2_TICK_SCALE,
} from './constants.js';

export function v1TickToV2(v1Tick){
  return Math.round(v1Tick * V1_TO_V2_TICK_SCALE);
}

export function v2TickToV1(v2Tick){
  return v2Tick / V1_TO_V2_TICK_SCALE;
}

export function projectPpqn(project){
  return project?.transport?.ppqn ?? project?.ppqn ?? TICKS_PER_BEAT;
}

export function projectInitialBpm(project){
  return project?.transport?.initialBpm ?? project?.bpm ?? 120;
}

export function projectTempoMap(project){
  return project?.transport?.tempoMap ?? project?.tempoMap;
}

export function projectTicksPerBar(project){
  var ppqn = projectPpqn(project);
  if (ppqn === TICKS_PER_BEAT) return TICKS_PER_BAR;
  var sig = project?.transport?.initialTimeSignature;
  var beats = sig ? sig[0] * (4 / sig[1]) : BEATS_PER_BAR;
  return ppqn * beats;
}

export function stepDuration(project){
  return 60 / projectInitialBpm(project) / 4;
}

export function midiTimelinePoint(points, tick){
  var lo = 0, hi = points?.length ?? 0;
  while (lo < hi){
    var mid = (lo + hi) >>> 1;
    if (points[mid].tick <= tick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function tempoTick(point, ticksPerBar = TICKS_PER_BAR){
  if (typeof point.tick === 'number') return point.tick;
  return (point.bar - 1) * ticksPerBar;
}

export function tempoSegment(points, index, ticksPerBar = TICKS_PER_BAR){
  var point = points[index], next = points[index + 1];
  var start = tempoTick(point, ticksPerBar);
  var end = next ? tempoTick(next, ticksPerBar) : Infinity;
  return {
    start,
    end,
    bpm: point.bpm,
    slope: next && point.curve === 'linear' ? (next.bpm - point.bpm) / (end - start) : 0,
  };
}

export function tempoAtTick(project, tick){
  var ticksPerBar = projectTicksPerBar(project);
  var points = projectTempoMap(project);
  var index = points?.findLastIndex(point => tempoTick(point, ticksPerBar) <= tick) ?? -1;
  if (index < 0){
    var timeline = project.midiTempos;
    var us = timeline?.[midiTimelinePoint(timeline, tick) - 1]?.us;
    return us ? 60000000 / us : projectInitialBpm(project);
  }
  var segment = tempoSegment(points, index, ticksPerBar);
  return segment.bpm + (tick - segment.start) * segment.slope;
}

export function midiSecondsBetweenTicks(project, first, end){
  var ppqn = projectPpqn(project);
  var points = project.midiTempos;
  if (!points){
    if (ppqn === TICKS_PER_BEAT){
      return (end - first) * stepDuration(project) / TICKS_PER_STEP;
    }
    return (end - first) * 60 / (projectInitialBpm(project) * ppqn);
  }
  var index = midiTimelinePoint(points, first);
  var us = points[index - 1]?.us ?? 500000;
  var elapsed = 0;
  while (index < points.length && points[index].tick < end){
    var point = points[index++];
    elapsed += (point.tick - first) * us;
    first = point.tick;
    us = point.us;
  }
  return (elapsed + (end - first) * us) / (1000000 * ppqn);
}

export function secondsBetweenTicks(project, first, end){
  if (end < first) return -secondsBetweenTicks(project, end, first);
  var ppqn = projectPpqn(project);
  var ticksPerBar = projectTicksPerBar(project);
  var points = projectTempoMap(project);
  if (!points?.length || end <= tempoTick(points[0], ticksPerBar)){
    return midiSecondsBetweenTicks(project, first, end);
  }
  var elapsed = 0;
  var firstMapTick = tempoTick(points[0], ticksPerBar);
  if (first < firstMapTick){
    elapsed = midiSecondsBetweenTicks(project, first, firstMapTick);
    first = firstMapTick;
  }
  var index = points.findLastIndex(point => tempoTick(point, ticksPerBar) <= first);
  while (first < end){
    var segment = tempoSegment(points, index++, ticksPerBar);
    var boundary = Math.min(end, segment.end);
    var length = boundary - first;
    var bpm = segment.bpm + (first - segment.start) * segment.slope;
    // BPM is linear with musical position; integrate its reciprocal for elapsed seconds.
    var change = segment.slope * length / bpm;
    var factor = change ? Math.log1p(change) / change : 1;
    elapsed += 60 / ppqn * length / bpm * factor;
    first = boundary;
  }
  return elapsed;
}

export function tempoBoundaries(project, end){
  var ticksPerBar = projectTicksPerBar(project);
  var points = projectTempoMap(project) ?? [];
  var first = points.length ? tempoTick(points[0], ticksPerBar) : Infinity;
  var boundaries = (project.midiTempos ?? []).filter(point => point.tick < first && point.tick < end)
    .map(point => point.tick);
  points.forEach(function(point, index){
    var { start, end: next, slope } = tempoSegment(points, index, ticksPerBar);
    if (start >= end) return;
    boundaries.push(start);
    if (slope){
      for (var tick = start + 1; tick < Math.min(next, end); tick++) boundaries.push(tick);
    }
  });
  return boundaries;
}

export function meterAt(project, tick){
  return project.midiMeters?.[midiTimelinePoint(project.midiMeters, tick) - 1] ??
    { tick: 0, numerator: BEATS_PER_BAR, denominator: 4 };
}

export function isMeterBeat(tick, meter, ppqn = TICKS_PER_BEAT){
  var beat = (tick - meter.tick) / (ppqn * 4 / meter.denominator);
  return Math.abs(beat - Math.round(beat)) < 1e-7;
}

export function measureMap({ transport }){
  const { ppqn, initialTimeSignature, timeSignatures = [], totalBars } = transport;
  const changes = new Map(timeSignatures.map(({ bar, numerator, denominator }) =>
    [bar, [numerator, denominator]]));
  let signature = initialTimeSignature;
  const measures = [];
  let tick = 0;
  for (let bar = 1; bar <= totalBars; bar++){
    signature = changes.get(bar) ?? signature;
    const [beats, denominator] = signature;
    const beatTicks = ppqn * 4 / denominator;
    measures.push({ tick, beats, beatTicks });
    tick += beats * beatTicks;
  }
  measures.push({ tick });
  return measures;
}

export function barIndex(measures, bar){
  if (!Number.isInteger(bar) || bar < 1 || bar >= measures.length){
    throw new RangeError('bar is outside the arrangement');
  }
  return bar - 1;
}

export function clipRange(measures, startBar, endBar){
  const start = measures[barIndex(measures, startBar)].tick;
  const end = measures[barIndex(measures, endBar) + 1].tick;
  if (start >= end) throw new RangeError('startBar must be at or before endBar');
  return { start, end };
}
