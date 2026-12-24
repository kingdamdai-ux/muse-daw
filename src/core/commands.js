import { transformMotif } from './motif.js';
import { generateAutomationPoints } from './automation.js';
import { compTrack } from './comping.js';
import { editArrangement } from './arrangement.js';
import { createEmptyProjectV2, validateProjectV2 } from './schema-v2.js';
import { midiTimelinePoint, secondsBetweenTicks, tempoAtTick } from './timeline.js';

import { barIndex, measureMap, clipRange } from './timeline.js';
import { generateHarmonyClip } from './harmony.js';

function tickAtBeat(measures, bar, beat){
  const measure = measures[barIndex(measures, bar)];
  const offset = Math.round((beat - 1) * measure.beatTicks);
  if (!Number.isFinite(beat) || beat < 1 || offset >= measure.beats * measure.beatTicks){
    throw new RangeError('beat is outside the bar');
  }
  return measure.tick + offset;
}

/** Bars and beats are one-based. A beat uses the local time signature denominator. */
export function barBeatToTick(project, { bar, beat = 1 }){
  return tickAtBeat(measureMap(project), bar, beat);
}

function durationTicks(durationBeats, beatTicks){
  if (!Number.isFinite(durationBeats) || durationBeats <= 0){
    throw new RangeError('durationBeats must be positive');
  }
  const ticks = Math.round(durationBeats * beatTicks);
  if (!Number.isSafeInteger(ticks) || ticks < 1){
    throw new RangeError('durationBeats must resolve to a positive tick duration');
  }
  return ticks;
}

/** Durations use the denominator at the starting bar, which defaults to bar 1. */
export function beatsToTicks(project, durationBeats, { bar = 1 } = {}){
  const measures = measureMap(project);
  return durationTicks(durationBeats, measures[barIndex(measures, bar)].beatTicks);
}

function findTrack(project, trackId){
  const track = project.tracks.find(({ id }) => id === trackId);
  if (!track) throw new Error(`Unknown track: ${trackId}`);
  return track;
}

function nextId(prefix, used){
  let index = 1;
  while (used.has(`${prefix}-${index}`)) index++;
  return `${prefix}-${index}`;
}

const byTick = (a, b) => a.tick - b.tick;
const inRange = (tick, { start, end }) => tick >= start && tick < end;
const overlaps = (tick, duration, { start, end }) => tick < end && tick + duration > start;

function setArrangementStructure(project, {
  totalBars, initialBpm, tempoMap, initialTimeSignature, timeSignatures, swing, groove,
  initialKey, modulations, sections, chords,
}){
  for (const [target, changes] of [
    [project.transport, { totalBars, initialBpm, tempoMap, initialTimeSignature, timeSignatures, swing, groove }],
    [project.harmony, { initialKey, modulations, chords }],
    [project, { sections }],
  ]){
    for (const [key, value] of Object.entries(changes)){
      if (value !== undefined) target[key] = value;
    }
  }
}

function configureTrack(project, { action, trackId, name, kind, role, outputBusId, instrument, swing, groove }){
  const settings = definedFields({ name, kind, role, outputBusId, instrument, swing, groove });
  if (action === 'add'){
    const ids = new Set([...project.tracks, ...(project.buses ?? [])].map(({ id }) => id));
    const id = trackId === undefined ? nextId('track', ids) : trackId;
    if (id === 'master' || ids.has(id)) throw new Error(`Duplicate target ID: ${id}`);
    const patchId = { drum: 'drum-kit', audio: 'audio-sample' }[kind] ?? 'basic-sine';
    project.tracks.push({
      name: id, kind: 'instrument', instrument: { patchId }, ...settings, id,
      channel: { gainDb: 0, pan: 0, mute: false, solo: false }, clips: [],
    });
    return id;
  }
  const track = findTrack(project, trackId);
  if (action === 'update'){
    Object.assign(track, settings);
  } else if (action === 'remove'){
    project.tracks.splice(project.tracks.indexOf(track), 1);
    for (const strip of [...project.tracks, ...project.buses ?? [], project.master]){
      for (const fx of (strip.channel ?? strip).inserts ?? []){
        if (fx.sidechainSourceId === trackId) delete fx.sidechainSourceId;
      }
    }
    for (const { channel } of project.tracks){
      if (channel.sidechain?.sourceTrackId === trackId) delete channel.sidechain.sourceTrackId;
    }
  } else {
    throw new Error(`Unknown track action: ${action}`);
  }
  return trackId;
}

function definedFields(fields){
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function configureBus(project, { busId, kind, name, gainDb, pan, mute, solo, eq, inserts, outputBusId, sends }){
  const settings = definedFields({ kind, name, gainDb, pan, mute, solo, eq, inserts, outputBusId, sends });
  const buses = project.buses ??= [];
  const bus = buses.find(({ id }) => id === busId);
  if (bus){
    Object.assign(bus, settings);
    return busId;
  }
  const ids = new Set([...project.tracks, ...buses].map(({ id }) => id));
  const id = busId === undefined ? nextId('bus', ids) : busId;
  if (id === 'master' || ids.has(id)) throw new Error(`Duplicate target ID: ${id}`);
  buses.push({ kind: 'group', name: id, gainDb: 0, pan: 0, ...settings, id });
  return id;
}

function setChannelStrip(project, { trackId, ...settings }){
  const track = findTrack(project, trackId);
  track.channel = { ...track.channel, ...settings };
}

function setMasterChain(project, settings){
  project.master = { ...project.master, ...settings };
}

function rangePoint(point, measures){
  const { bar, beat = 1, ...event } = point;
  if (bar !== undefined) event.tick = tickAtBeat(measures, bar, beat);
  return event;
}

function prepareNote(note, measures){
  const { durationBeats, ...input } = note;
  const event = rangePoint(input, measures);
  if (durationBeats !== undefined){
    const bar = input.bar ?? midiTimelinePoint(measures, event.tick);
    event.duration = durationTicks(durationBeats, measures[barIndex(measures, bar)].beatTicks);
  }
  return event;
}

function makeHumanizer({ timingTicks = 0, velocityRange = 0, seed = 0 }, range){
  if (!Number.isSafeInteger(timingTicks) || timingTicks < 0 ||
      !Number.isInteger(velocityRange) || velocityRange < 0 || velocityRange > 127 ||
      !Number.isSafeInteger(seed)){
    throw new RangeError('Invalid humanize settings');
  }
  let state = seed >>> 0;
  function offset(radius){
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.round((state / 2 ** 32 * 2 - 1) * radius);
  }
  return note => {
    note.tick = Math.max(range.start, Math.min(range.end - 1, note.tick + offset(timingTicks)));
    note.velocity = Math.max(1, Math.min(127, note.velocity + offset(velocityRange)));
  };
}

function checkRangeTick(tick, range){
  if (!Number.isInteger(tick) || !inRange(tick, range)){
    throw new RangeError('Event tick is outside the write range');
  }
}

export function writeAudioClip(project, {
  trackId, assetId, asset, startBar, beat = 1, startTick: absoluteTick, durationBeats, durationTicks: ticks,
  warp, stretchRatio, sourceBpm, loop, pitchCents, formantCents, preserveFormants, reverse, pan, audioOffsetSec = 0, gainDb = 0, fadeShape, pitchCorrection, fadeInSec = 0, fadeOutSec = 0, mode = 'replace_range',
}){
  const track = findTrack(project, trackId);
  if (track.kind !== 'audio') throw new Error('Audio clips require an audio track');
  if (!['replace_range', 'merge'].includes(mode)) throw new Error('Invalid audio clip mode');
  if (typeof assetId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(assetId)) throw new Error('Invalid audio asset ID');
  const existing = Object.hasOwn(project.assets ?? {}, assetId) ? project.assets[assetId] : null;
  if (existing && asset && existing.uri !== asset.uri) throw new Error('Audio asset ID already in use');
  asset ??= existing;
  if (asset?.kind !== 'audio' || audioOffsetSec >= asset.durationSec) throw new Error('Missing audio or invalid offset');
  const measures = measureMap(project);
  const startTick = absoluteTick ?? tickAtBeat(measures, startBar, beat);
  if (!Number.isSafeInteger(startTick) || startTick < 0 || startTick >= measures.at(-1).tick)
    throw new RangeError('Invalid audio clip start');
  if (stretchRatio !== undefined && sourceBpm !== undefined) throw new Error('Specify stretchRatio or sourceBpm');
  const warped = warp || stretchRatio !== undefined || sourceBpm !== undefined;
  const rate = warped ? stretchRatio ?? (sourceBpm ? tempoAtTick(project, startTick) / sourceBpm : 1)
    : 2 ** ((pitchCents ?? 0) / 1200);
  if (!(rate >= 0.25 && rate <= 4)) throw new RangeError('Invalid stretch or pitch rate');
  const remaining = measures.at(-1).tick - startTick;
  if (durationBeats !== undefined){
    if (ticks !== undefined) throw new Error('Specify one clip duration');
    ticks = durationTicks(durationBeats, measures[startBar - 1].beatTicks);
  }
  if (ticks === undefined){
    const seconds = (asset.durationSec - audioOffsetSec) / rate;
    if (!(seconds > 0)) throw new Error('Expected a positive audio duration');
    let low = 1, high = remaining;
    while (low < high){
      const mid = Math.floor((low + high) / 2);
      if (secondsBetweenTicks(project, startTick, startTick + mid) < seconds) low = mid + 1;
      else high = mid;
    }
    ticks = low;
  }
  if (!Number.isSafeInteger(ticks) || ticks < 1 || ticks > remaining) throw new Error('Invalid clip duration');
  const range = { start: startTick, end: startTick + ticks };
  const id = nextId(trackId + '-clip', new Set(track.clips.map(c => c.id)));
  if (mode === 'replace_range') track.clips = track.clips.filter(c => !overlaps(c.startTick, c.durationTicks, range));
  (project.assets ??= {})[assetId] = asset;
  track.clips.push({ id, startTick, durationTicks: ticks, audioAssetId: assetId, audioOffsetSec, gainDb, fadeInSec, fadeOutSec, ...(fadeShape && { fadeShape }), ...(pitchCorrection && { pitchCorrection }),
    ...definedFields({ warp, stretchRatio, sourceBpm, loop, formantCents, preserveFormants }),
    ...(pitchCents !== undefined && { pitchCents }), ...(reverse && { reverse }), ...(pan !== undefined && { pan }) });
  track.clips.sort((a, b) => a.startTick - b.startTick);
  return { clipId: id, assetId, startTick, durationTicks: ticks };
}

function generateClipPattern(project, options){
  if (findTrack(project, options.trackId).kind === 'audio') throw new Error('Select a MIDI track');
  return writeClipNotes(project, { ...options, ...generateHarmonyClip(project, options) });
}

function writeClipNotes(project, {
  trackId, startBar, endBar, mode = 'replace_range', notes = [], controllers = {}, humanize,
}){
  const track = findTrack(project, trackId);
  const measures = measureMap(project);
  const range = clipRange(measures, startBar, endBar);
  if (mode !== 'replace_range' && mode !== 'merge') throw new Error(`Unknown clip mode: ${mode}`);
  const applyHumanize = humanize === undefined ? undefined : makeHumanizer(humanize, range);
  const newNotes = notes.map(note => {
    const event = prepareNote(note, measures);
    checkRangeTick(event.tick, range);
    // Validate velocity before the humanizer clamps it.
    if (!Number.isInteger(event.velocity) || event.velocity < 1 || event.velocity > 127){
      throw new RangeError('Note velocity must be an integer from 1 to 127');
    }
    applyHumanize?.(event);
    event.tick -= range.start;
    return event;
  }).sort(byTick);
  const lanes = Object.fromEntries(Object.entries(controllers).map(([key, lane]) => {
    const points = (Array.isArray(lane) ? lane : lane.points).map(point => {
      const event = rangePoint(point, measures);
      checkRangeTick(event.tick, range);
      event.tick -= range.start;
      return event;
    }).sort(byTick);
    return [key, { points }];
  }));

  if (mode === 'replace_range'){
    for (const clip of track.clips){
      if (clip.notes) clip.notes = clip.notes.filter(note =>
        !overlaps(clip.startTick + note.tick, note.duration, range));
      for (const [key, lane] of Object.entries(clip.controllers ?? {})){
        if (Object.hasOwn(lanes, key)){
          lane.points = lane.points.filter(point => !inRange(clip.startTick + point.tick, range));
        }
      }
    }
  }
  if (!newNotes.length && !Object.values(lanes).some(lane => lane.points.length)) return;

  const span = range.end - range.start;
  let clip = track.clips.find(candidate => candidate.audioAssetId === undefined &&
    candidate.startTick === range.start && candidate.durationTicks >= span);
  if (!clip){
    const ids = new Set(track.clips.map(({ id }) => id));
    clip = { id: nextId(`${trackId}-clip`, ids), startTick: range.start, durationTicks: span };
    track.clips.push(clip);
  }
  if (newNotes.length){
    clip.notes = [...(clip.notes ?? []), ...newNotes].sort(byTick);
    for (const note of newNotes) clip.durationTicks = Math.max(clip.durationTicks, note.tick + note.duration);
  }
  if (Object.keys(lanes).length){
    clip.controllers ??= {};
    const updatedLanes = Object.fromEntries(Object.entries(lanes).map(([key, { points }]) => {
      const previous = Object.hasOwn(clip.controllers, key) ? clip.controllers[key].points : [];
      return [key, { points: [...previous, ...points].sort(byTick) }];
    }));
    clip.controllers = { ...clip.controllers, ...updatedLanes };
  }
}

function writeAutomation(project, { targetId, param, points = [], generator, clearRange }){
  const target = targetId === 'master' ? project.master :
    project.tracks.find(({ id }) => id === targetId) ?? project.buses?.find(({ id }) => id === targetId);
  if (!target) throw new Error(`Unknown automation target: ${targetId}`);
  if (typeof param !== 'string' || !param.length) throw new Error('Automation param is required');
  const automation = target.automation ?? {};
  let previous = Object.hasOwn(automation, param) ? automation[param].points : [];
  if (clearRange !== undefined){
    const { startTick: start, endTick: end } = clearRange;
    if (!Number.isInteger(start) || start < 0 || !Number.isInteger(end) || end <= start){
      throw new RangeError('clearRange requires ascending nonnegative startTick and endTick');
    }
    previous = previous.filter(point => !inRange(point.tick, { start, end }));
  }
  const measures = measureMap(project);
  points = points.map(p => rangePoint(p, measures));
  if (generator){
    const { start,end } = clipRange(measures,generator.startBar,generator.endBar);
    previous = previous.filter(p => p.tick < start || p.tick > end);
    const merged = new Map(generateAutomationPoints(project,generator).map(p => [p.tick,p]));
    for (const p of points) merged.set(p.tick,p);
    points = [...merged.values()];
  }
  // A new point replaces the previous point at the same tick.
  const incomingTicks = new Set(points.map(({ tick }) => tick));
  const next = [...previous.filter(({ tick }) => !incomingTicks.has(tick)), ...points].sort(byTick);
  target.automation = { ...automation, [param]: { points: next } };
}

function withoutAutomation({ automation, ...settings }){
  return settings;
}

function summarizeBars(clips, measures){
  const summary = measures.slice(0, -1).map((_, index) => ({
    bar: index + 1, noteCount: 0, minPitch: null, maxPitch: null,
  }));
  for (const clip of clips){
    if (clip.audioAssetId && clip.notes === undefined){
      for (const [i, entry] of summary.entries()){
        if (overlaps(clip.startTick, clip.durationTicks, { start: measures[i].tick, end: measures[i + 1].tick })){
          entry.audioClipCount = (entry.audioClipCount ?? 0) + 1;
        }
      }
    }
    for (const { tick, pitch } of clip.notes ?? []){
      const entry = summary[midiTimelinePoint(measures, clip.startTick + tick) - 1];
      if (!entry) continue;
      entry.noteCount++;
      entry.minPitch = Math.min(entry.minPitch ?? pitch, pitch);
      entry.maxPitch = Math.max(entry.maxPitch ?? pitch, pitch);
    }
  }
  return summary;
}

/** The bar range is inclusive. Returned ticks are absolute project ticks. */
function readNotes(project, { trackId, startBar, endBar }){
  const track = findTrack(project, trackId);
  const range = clipRange(measureMap(project), startBar, endBar);
  const notes = [];
  const lanes = new Map();
  for (const clip of track.clips){
    for (const note of clip.notes ?? []){
      const tick = clip.startTick + note.tick;
      if (overlaps(tick, note.duration, range)) notes.push({ ...note, tick });
    }
    for (const [key, lane] of Object.entries(clip.controllers ?? {})){
      const points = lane.points.map(point => ({ ...point, tick: clip.startTick + point.tick }))
        .filter(point => inRange(point.tick, range));
      if (points.length) lanes.set(key, (lanes.get(key) ?? []).concat(points));
    }
  }
  return {
    notes: notes.sort(byTick),
    controllers: Object.fromEntries([...lanes].map(([key, points]) => [key, { points: points.sort(byTick) }])),
  };
}

function importMidiData(project, { parsed, targetTrackId, startBar = 1, mode = 'append_tracks',
  importTransport = false, importHarmony = false, transposeSemitones = 0 }){
  if (!parsed.tracks.length) throw new Error('MIDI contains no notes or controllers');
  if (!Number.isInteger(startBar) || startBar < 1 || startBar > 4096) throw new RangeError('Invalid startBar');
  if (!targetTrackId && mode !== 'append_tracks') throw new Error('Specify targetTrackId for merge or replace_range');
  const transport = project.transport;
  if (importTransport && !targetTrackId){
    const [tempo] = parsed.tempos;
    if (tempo?.tick === 0) transport.initialBpm = tempo.bpm;
    transport.tempoMap = parsed.tempos.filter(t => t.tick > 0).map(t => ({ ...t, curve: 'step' }));
    let [beats, unit] = transport.initialTimeSignature;
    let tick = 0, bar = 1;
    transport.timeSignatures = [];
    for (const meter of parsed.timeSignatures){
      const span = (meter.tick - tick) / (beats * transport.ppqn * 4 / unit);
      if (!Number.isInteger(span)) throw new RangeError('MIDI meter change must start a bar');
      bar += span;
      tick = meter.tick;
      beats = meter.numerator;
      unit = meter.denominator;
      if (bar === 1) transport.initialTimeSignature = [beats, unit];
      else transport.timeSignatures.push({ bar, numerator: beats, denominator: unit });
    }
  }
  const measures = measureMap({ transport: { ...transport, totalBars: 4096 } });
  const offset = measures[startBar - 1].tick;
  const endBar = measures.findIndex(m => m.tick >= offset + parsed.durationTicks);
  if (endBar < startBar) throw new RangeError('MIDI exceeds 4096 bars');
  transport.totalBars = Math.max(transport.totalBars, endBar);
  if (importHarmony && parsed.keys.length){
    project.harmony.modulations = [];
    for (const { tick, root, scale } of parsed.keys){
      const bar = midiTimelinePoint(measures, tick + offset);
      if (bar === 1) project.harmony.initialKey = { root, scale };
      else project.harmony.modulations.push({ bar, root, scale });
    }
  }
  const trackIds = [];
  let importedNotes = 0;
  const groups = targetTrackId ? [parsed.tracks] : parsed.tracks.map(t => [t]);
  for (const group of groups){
    const { name, kind, patchId, role } = group[0];
    const trackId = targetTrackId ?? configureTrack(project, {
      action: 'add', name, kind, role, instrument: { patchId },
    });
    if (findTrack(project, trackId).kind === 'audio') throw new Error('MIDI requires a note track');
    const notes = [], controllers = {};
    for (const source of group){
      for (const note of source.notes){
        const pitch = note.pitch + (source.channel === 9 ? 0 : transposeSemitones);
        notes.push({ ...note, tick: offset + note.tick, pitch: Math.min(127, Math.max(0, pitch)) });
      }
      for (const [key, lane] of Object.entries(source.controllers)){
        for (const p of lane.points) (controllers[key] ??= []).push({ ...p, tick: offset + p.tick });
      }
    }
    writeClipNotes(project, { trackId, startBar, endBar, notes, controllers,
      mode: mode === 'append_tracks' ? 'merge' : mode });
    trackIds.push(trackId);
    importedNotes += notes.length;
  }
  return { trackIds, importedNotes, totalBars: transport.totalBars };
}

function transformClips(project, { trackId, startBar, endBar, targetStartBar = startBar, repeatCount = 1,
  mode = 'replace_range', transposeSemitones = 0, velocityScale = 1, velocityOffset = 0,
  quantizeGridBeats, quantizeStrength = 1, targetTrackId = trackId, ...variation }){
  const track = findTrack(project, trackId);
  const measures = measureMap(project);
  const range = clipRange(measures, startBar, endBar);
  const span = endBar - startBar + 1;
  if (!Number.isInteger(repeatCount) || repeatCount < 1 || repeatCount > 64 ||
      targetStartBar + span * repeatCount - 1 > project.transport.totalBars) throw new RangeError('Invalid repeat count or destination range');
  if (!['merge', 'replace_range'].includes(mode)) throw new Error('Invalid transform mode');
  if (!(quantizeStrength >= 0 && quantizeStrength <= 1)) throw new RangeError('Invalid quantize strength');
  const destination = findTrack(project,targetTrackId);
  const source = readNotes(project, { trackId, startBar, endBar });
  const audio = track.clips.filter(c => c.audioAssetId && !c.notes && inRange(c.startTick, range));
  const notes = source.notes.filter(n => inRange(n.tick, range)).map(n => {
    const pitch = n.pitch + transposeSemitones;
    if (pitch < 0 || pitch > 127) throw new RangeError('Transposed pitch outside MIDI range');
    const velocity = Math.max(1, Math.min(127, Math.round(n.velocity * velocityScale + velocityOffset)));
    let tick = n.tick;
    if (quantizeGridBeats !== undefined){
      const bar = measures[midiTimelinePoint(measures, tick) - 1];
      const grid = durationTicks(quantizeGridBeats, bar.beatTicks);
      const nearest = bar.tick + Math.round((tick - bar.tick) / grid) * grid;
      tick = Math.min(range.end - 1, Math.round(tick + (nearest - tick) * quantizeStrength));
    }
    return { ...n, pitch, velocity, tick };
  });
  for (let i = 0; i < repeatCount; i++){
    const first = targetStartBar + i * span;
    const dest = clipRange(measures, first, first + span - 1);
    const shift = dest.start - range.start;
    if (mode === 'replace_range'){
      destination.clips = destination.clips.filter(c => !c.audioAssetId || c.notes || !overlaps(c.startTick, c.durationTicks, dest));
    }
    const shifted = p => ({ ...p, tick: p.tick + shift });
    const controllers = Object.fromEntries(Object.entries(source.controllers).map(([k, lane]) => [k, lane.points.map(shifted)]));
    const placed = Object.keys(variation).length ? transformMotif(project,notes,range,dest,variation) : notes.map(shifted);
    if (placed.some(n => n.tick + n.duration > measures.at(-1).tick)) throw new RangeError('Note exceeds arrangement');
    writeClipNotes(project, { trackId: targetTrackId, startBar: first, endBar: first + span - 1, mode, notes: placed, controllers });
    for (const clip of audio){
      const copy = { ...clip, id: nextId(targetTrackId + '-clip', new Set(destination.clips.map(c => c.id))), startTick: clip.startTick + shift };
      if (copy.startTick + copy.durationTicks > measures.at(-1).tick) throw new RangeError('Audio exceeds arrangement');
      if (transposeSemitones) copy.pitchCents = (clip.pitchCents ?? 0) + 100 * transposeSemitones;
      destination.clips.push(copy);
    }
  }
  destination.clips.sort((a, b) => a.startTick - b.startTick);
}

function configureSampler(project, { trackId, zones, assets }){
  const track = findTrack(project, trackId);
  if (track.clips.some(c => c.audioAssetId)) throw new Error('Sampler requires a track without audio clips');
  project.assets ??= {};
  for (const [id, asset] of Object.entries(assets)){
    if (Object.hasOwn(project.assets, id) && project.assets[id].uri !== asset.uri) throw new Error('Audio asset ID already in use');
    project.assets[id] = asset;
  }
  track.kind = 'instrument';
  track.instrument = { patchId: 'user-sampler', zones };
  return { trackId, zoneCount: zones.length };
}

const editors = {
  editArrangement,
  configureSampler,
  importMidiData, transformClips,
  registerImpulse(project, { assetId, asset }) {
    if (asset.kind !== 'audio-ir') throw new Error('Expected an impulse response');
    (project.assets ??= {})[assetId] = asset;
  },
  replaceAudioSource(project, { trackId, clipId, asset, assetId, trimmedLeadSec }) {
    const clip = findTrack(project, trackId).clips.find(c => c.id === clipId && c.audioAssetId);
    if (!clip) throw new Error('Missing audio clip');
    const offset = Math.max(0, (clip.audioOffsetSec ?? 0) - trimmedLeadSec);
    const rate = clip.stretchRatio ?? (clip.sourceBpm ? tempoAtTick(project,clip.startTick)/clip.sourceBpm
      : clip.warp ? 1 : 2 ** ((clip.pitchCents ?? 0)/1200));
    if (offset >= asset.durationSec) throw new Error('Cleanup removed the entire clip source range');
    let low = 1, high = clip.durationTicks;
    if (!clip.loop) while (low < high) {
      const mid = (low+high)>>1;
      if (secondsBetweenTicks(project,clip.startTick,clip.startTick+mid)*rate < asset.durationSec-offset) low = mid+1;
      else high = mid;
    }
    Object.assign(clip,{ audioAssetId:assetId, audioOffsetSec:offset, durationTicks:clip.loop ? clip.durationTicks : low });
    (project.assets ??= {})[assetId] = asset;
    return { clipId, assetId };
  },
  setAudioPitchCorrection(project, { trackId, clipIds, pitchCorrection }){
    const track = findTrack(project, trackId);
    if (track.kind !== 'audio' || !clipIds.length) throw new Error('Expected audio clips');
    for (const id of clipIds){
      const clip = track.clips.find(c => c.id === id && c.audioAssetId);
      if (!clip) throw new Error('Missing audio clip');
      clip.pitchCorrection = structuredClone(pitchCorrection);
    }
  },
  compTrack, setArrangementStructure, configureTrack, configureBus, setChannelStrip, setMasterChain,
  generateClipPattern, writeClipNotes, writeAudioClip, writeAutomation,
};

export class ProjectSession {
  #project;
  #undo = [];
  #redo = [];

  constructor(project = createEmptyProjectV2()){
    this.#project = structuredClone(validateProjectV2(project));
  }

  getProject(){
    return structuredClone(this.#project);
  }

  /** Bar summaries count note onsets, with MIDI pitch bounds for those onsets. */
  getOverview({ includeBarSummary = true } = {}){
    const { schema, meta, transport, harmony, sections = [], buses = [], tracks, master } = this.#project;
    const measures = includeBarSummary ? measureMap(this.#project) : null;
    return structuredClone({
      schema, meta, transport, harmony, sections,
      buses: buses.map(withoutAutomation),
      master: withoutAutomation(master),
      tracks: tracks.map(({ clips, automation, ...settings }) => ({
        ...settings,
        ...(measures && { barSummary: summarizeBars(clips, measures) }),
      })),
    });
  }

  readClipNotes(params){ return readNotes(this.#project, params); }
  importMidiData(params){ return this.#edit('importMidiData', params); }
  generateClipPattern(params){ return this.#edit('generateClipPattern', params); }
  transformClips(params){ return this.#edit('transformClips', params); }

  editArrangement(params){ return this.#edit('editArrangement', params); }
  setArrangementStructure(params){ return this.#edit('setArrangementStructure', params); }
  configureSampler(params){ return this.#edit('configureSampler', params); }
  setAudioPitchCorrection(params){ return this.#edit('setAudioPitchCorrection', params); }
  compTrack(params){ return this.#edit('compTrack', params); }
  configureTrack(params){ return this.#edit('configureTrack', params); }
  configureBus(params){ return this.#edit('configureBus', params); }
  setChannelStrip(params){ return this.#edit('setChannelStrip', params); }
  setMasterChain(params){ return this.#edit('setMasterChain', params); }
  writeAudioClip(params){ return this.#edit('writeAudioClip', params); }
  /**
   * Input ticks are absolute. replace_range removes overlapping notes and
   * replaces points inside the range for each supplied controller lane.
   */
  writeClipNotes(params){ return this.#edit('writeClipNotes', params); }

  /** clearRange uses absolute ticks in [startTick, endTick). */
  writeAutomation(params){ return this.#edit('writeAutomation', params); }

  #edit(command, params){
    return this.applyBatch([{ command, params }])[0];
  }

  /** Operations are { command, params } pairs. Failed batches preserve both history stacks. */
  applyBatch(operations){
    if (!Array.isArray(operations)) throw new TypeError('operations must be an array');
    if (!operations.length) return [];
    const draft = this.getProject();
    const results = [];
    for (const { command, params } of operations){
      if (!Object.hasOwn(editors, command)) throw new Error(`Unknown command: ${command}`);
      results.push(editors[command](draft, structuredClone(params)));
      validateProjectV2(draft);
    }
    this.#undo.push(this.#project);
    this.#project = draft;
    this.#redo.length = 0;
    return results;
  }

  undo(){
    if (!this.#undo.length) return false;
    this.#redo.push(this.#project);
    this.#project = this.#undo.pop();
    return true;
  }

  redo(){
    if (!this.#redo.length) return false;
    this.#undo.push(this.#project);
    this.#project = this.#redo.pop();
    return true;
  }
}
