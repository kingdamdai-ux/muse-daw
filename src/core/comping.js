import { measureMap, secondsBetweenTicks, tempoAtTick } from './timeline.js';

function fresh(items, base){
  const ids = new Set(items.map(i => i.id));
  let n = 1;
  while (ids.has(base + n)) n++;
  return base + n;
}

function midiTake({ source, start, end }){
  const notes = [], controllers = {}, prior = new Map();
  for (const clip of source.clips){
    for (const n of clip.notes ?? []){
      const tick = clip.startTick + n.tick, lo = Math.max(tick, start), hi = Math.min(tick + n.duration, end);
      if (lo < hi) notes.push({ ...n, tick: lo - start, duration: hi - lo });
    }
    for (const [key, lane] of Object.entries(clip.controllers ?? {})){
      for (const p of lane.points){
        const tick = p.tick + clip.startTick;
        if (tick >= end) continue;
        if (tick < start){
          if (!prior.has(key) || prior.get(key).tick < tick) prior.set(key, { ...p, tick });
        } else (controllers[key] ??= { points: [] }).points.push({ ...p, tick: tick - start });
      }
    }
  }
  for (const [key, p] of prior){
    const { points } = controllers[key] ??= { points: [] };
    if (!points.some(x => x.tick === 0)) points.push({ ...p, tick: 0 });
  }
  const order = (a, b) => a.tick - b.tick;
  for (const lane of Object.values(controllers)) lane.points.sort(order);
  const pedal = controllers.cc64?.points;
  if (pedal?.at(-1)?.value >= 64){
    if (pedal.at(-1).tick === end - start - 1) pedal.pop();
    pedal.push({ tick: end - start - 1, value: 0 });
  }
  return { notes: notes.sort(order), controllers, startTick: start, durationTicks: end - start };
}

function audioTake(project, { source, start, end, segment: s }, align, fadeShape){
  const clip = source?.clips.find(c => c.audioAssetId && c.startTick <= start && c.startTick + c.durationTicks >= end);
  if (source && !clip) throw new Error('No audio clip covers segment');
  const id = clip?.audioAssetId ?? s.assetId;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id) || id === '__proto__') throw new Error('Invalid asset ID');
  const assets = project.assets ??= {};
  if (s.asset){
    if (assets[id] && assets[id].uri !== s.asset.uri) throw new Error('Conflicting audio asset');
    assets[id] = s.asset;
  }
  const asset = assets[id];
  if (asset?.kind !== 'audio') throw new Error('Missing audio asset');
  const take = { ...clip, startTick: start, durationTicks: end - start, audioAssetId: id,
    fadeInSec: 0.003, fadeOutSec: 0.003, fadeShape };
  if (s.pitchCorrection) take.pitchCorrection = s.pitchCorrection;
  if (s.formantCents !== undefined) take.formantCents = s.formantCents;
  if (s.preserveFormants !== undefined) take.preserveFormants = s.preserveFormants;
  if (s.pitchCents !== undefined) take.pitchCents = s.pitchCents;
  if (s.gainDb !== undefined) take.gainDb = s.gainDb;
  const rate = take.stretchRatio ?? (take.sourceBpm ? tempoAtTick(project, clip.startTick) / take.sourceBpm :
    take.warp ? 1 : 2 ** ((take.pitchCents ?? 0) / 1200));
  const skipped = !clip ? 0 : clip.reverse ? secondsBetweenTicks(project, end, clip.startTick + clip.durationTicks)
    : secondsBetweenTicks(project, clip.startTick, start);
  take.audioOffsetSec = s.audioOffsetSec ?? (clip ? (clip.audioOffsetSec ?? 0) + skipped * rate :
    align ? secondsBetweenTicks(project, 0, start) : 0);
  if (take.audioOffsetSec >= asset.durationSec) throw new Error('Offset beyond take');
  const length = secondsBetweenTicks(project, start, end);
  const before = take.audioOffsetSec / rate;
  const after = Math.max(0, (asset.durationSec ?? Infinity) / rate - before - length);
  return { take, rate, length, head: take.reverse ? after : before, tail: take.reverse ? before : after };
}

function crossfade(project, parts, clips, ms){
  for (let i = 1; i < parts.length; i++){
    const at = parts[i].start;
    if (parts[i - 1].end !== at) continue;
    const a = clips[i - 1], b = clips[i];
    const h = Math.min(ms / 2000, a.tail, b.head, 0.45 * Math.min(a.length, b.length));
    function width(sign, limit){
      let low = 0, high = limit;
      while (low < high){
        const n = Math.ceil((low + high) / 2);
        const sec = sign < 0 ? secondsBetweenTicks(project, at - n, at) : secondsBetweenTicks(project, at, at + n);
        if (sec <= h + 1e-10) low = n;
        else high = n - 1;
      }
      return low;
    }
    const left = width(-1, at - parts[i - 1].start), right = width(1, parts[i].end - at);
    if (!left || !right) continue;
    a.take.durationTicks += right;
    b.take.startTick -= left;
    b.take.durationTicks += left;
    if (a.take.reverse) a.take.audioOffsetSec = Math.max(0, a.take.audioOffsetSec - secondsBetweenTicks(project, at, at + right) * a.rate);
    if (!b.take.reverse) b.take.audioOffsetSec = Math.max(0, b.take.audioOffsetSec - secondsBetweenTicks(project, at - left, at) * b.rate);
    a.take.fadeOutSec = b.take.fadeInSec = secondsBetweenTicks(project, at - left, at + right);
  }
}

export function compTrack(project, { targetTrackId, name, patchId, segments, crossfadeMs = 20,
  fadeShape = 'equal_power', mode = 'replace_range', muteSources = false, alignToTimeline = false }){
  if (!segments?.length || segments.length > 128 || !(crossfadeMs >= 0 && crossfadeMs <= 500) ||
      !['replace_range', 'merge'].includes(mode)) throw new RangeError('Invalid comp options');
  const measures = measureMap(project);
  function tick(bar, beat = 1){
    const m = measures[bar - 1];
    if (!m || !(beat >= 1 && beat <= m.beats + 1)) throw new Error('Invalid comp position');
    return m.tick + Math.round((beat - 1) * m.beatTicks);
  }
  function find(id){
    const t = project.tracks.find(t => t.id === id);
    if (!t) throw new Error('Unknown take track');
    return t;
  }
  let previous = 0, audio;
  const parts = segments.map(segment => {
    const { startBar, beat, endBar, endBeat, sourceTrackId, assetId } = segment;
    const start = tick(startBar, beat), end = endBeat === undefined ? measures[endBar]?.tick : tick(endBar, endBeat);
    if (!(start >= previous && end > start) || !!sourceTrackId === !!assetId) throw new Error('Invalid or overlapping comp segment');
    previous = end;
    const source = sourceTrackId && find(sourceTrackId);
    const isAudio = !source || source.kind === 'audio';
    audio ??= isAudio;
    if (audio !== isAudio) throw new Error('Mixed audio and MIDI takes');
    return { source, start, end, segment };
  });
  const clips = audio ? parts.map(p => audioTake(project, p, alignToTimeline, fadeShape)) : null;
  if (clips) crossfade(project, parts, clips, crossfadeMs);
  const takes = clips ? clips.map(c => c.take) : parts.map(midiTake);
  const target = targetTrackId ? find(targetTrackId) : {
    id: fresh([...project.tracks, ...project.buses ?? []], 'comp-'), name: name ?? 'Comp',
    kind: audio ? 'audio' : 'instrument', clips: [], channel: { gainDb: 0, pan: 0, mute: false, solo: false },
    instrument: audio ? { patchId: 'audio-sample' } : patchId ? { patchId } : structuredClone(parts[0].source.instrument),
  };
  if ((target.kind === 'audio') !== audio) throw new Error('Wrong comp target type');
  if (!targetTrackId) project.tracks.push(target);
  if (mode === 'replace_range'){
    const start = parts[0].start, end = parts.at(-1).end;
    target.clips = target.clips.filter(c => {
      if (audio) return c.startTick >= end || c.startTick + c.durationTicks <= start;
      if (c.notes) c.notes = c.notes.filter(n => c.startTick + n.tick >= end || c.startTick + n.tick + n.duration <= start);
      for (const lane of Object.values(c.controllers ?? {})) lane.points = lane.points.filter(p =>
        c.startTick + p.tick < start || c.startTick + p.tick >= end);
      return true;
    });
  }
  const clipIds = takes.map(take => {
    const id = fresh(target.clips, target.id + '-take-');
    target.clips.push({ ...take, id });
    return id;
  });
  target.clips.sort((a, b) => a.startTick - b.startTick);
  if (muteSources) for (const { source } of parts) if (source && source !== target) source.channel.mute = true;
  return { trackId: target.id, clipIds };
}
