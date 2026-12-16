export const STANDARD_ARTICULATIONS = Object.freeze(['staccato', 'tenuto', 'legato', 'accent', 'marcato']);

export function resolveNoteArticulation({ durationTicks, velocity, articulation, defaultArticulation,
  startTick = 0, maxEndTick = Infinity, ppqn = 960 }){
  const act = articulation ?? defaultArticulation;
  if (act === 'staccato' || act === 'marcato'){
    durationTicks = Math.max(1, Math.round(durationTicks * (act === 'staccato' ? 0.45 : 0.78)));
  }
  if (act === 'legato') durationTicks = Math.min(maxEndTick - startTick, durationTicks + Math.round(ppqn / 24));
  if (act === 'accent' || act === 'marcato'){
    velocity = Math.min(127, Math.max(1, Math.round(velocity * (act === 'accent' ? 1.18 : 1.22))));
  }
  const custom = act && !STANDARD_ARTICULATIONS.includes(act) && !/^roll:[2-4]$/.test(act);
  return { durationTicks, velocity, ...(custom && { zoneArticulation: act }) };
}

export function sustainedNoteEndTick(startTick, releaseTick, points = [], limitTick = Infinity, nextSamePitchTick = Infinity){
  let down = false;
  for (const { tick, value } of points){
    if (tick <= releaseTick) down = value >= 64;
    else if (!down) return releaseTick;
    else if (value < 64) return Math.min(tick, limitTick, nextSamePitchTick);
  }
  return down ? Math.min(limitTick, nextSamePitchTick) : releaseTick;
}
