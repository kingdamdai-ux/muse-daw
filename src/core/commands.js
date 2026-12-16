import { createEmptyProjectV2, validateProjectV2 } from './schema-v2.js';
import { midiTimelinePoint, secondsBetweenTicks, tempoAtTick } from './timeline.js';

function measureMap({ transport }){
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

function barIndex(measures, bar){
  if (!Number.isInteger(bar) || bar < 1 || bar >= measures.length){
    throw new RangeError('bar is outside the arrangement');
  }
  return bar - 1;
}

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

function clipRange(measures, startBar, endBar){
  const start = measures[barIndex(measures, startBar)].tick;
  const end = measures[barIndex(measures, endBar) + 1].tick;
  if (start >= end) throw new RangeError('startBar must be at or before endBar');
  return { start, end };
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
  totalBars, initialBpm, tempoMap, initialTimeSignature, timeSignatures,
  initialKey, modulations, sections, chords,
}){
  for (const [target, changes] of [
    [project.transport, { totalBars, initialBpm, tempoMap, initialTimeSignature, timeSignatures }],
    [project.harmony, { initialKey, modulations, chords }],
    [project, { sections }],
  ]){
    for (const [key, value] of Object.entries(changes)){
      if (value !== undefined) target[key] = value;
    }
  }
}

function configureTrack(project, { action, trackId, name, kind, role, outputBusId, instrument }){
  const settings = definedFields({ name, kind, role, outputBusId, instrument });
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

function configureBus(project, { busId, kind, name, gainDb, pan, mute, solo, eq, inserts }){
  const settings = definedFields({ kind, name, gainDb, pan, mute, solo, eq, inserts });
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
  trackId, assetId, asset, startBar, beat = 1, durationBeats, durationTicks: ticks,
  warp, stretchRatio, sourceBpm, loop, pitchCents, reverse, pan, audioOffsetSec = 0, gainDb = 0, fadeInSec = 0, fadeOutSec = 0, mode = 'replace_range',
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
  const startTick = tickAtBeat(measures, startBar, beat);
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
  track.clips.push({ id, startTick, durationTicks: ticks, audioAssetId: assetId, audioOffsetSec, gainDb, fadeInSec, fadeOutSec,
    ...definedFields({ warp, stretchRatio, sourceBpm, loop }),
    ...(pitchCents !== undefined && { pitchCents }), ...(reverse && { reverse }), ...(pan !== undefined && { pan }) });
  track.clips.sort((a, b) => a.startTick - b.startTick);
  return { clipId: id, assetId, startTick, durationTicks: ticks };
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

function writeAutomation(project, { targetId, param, points, clearRange }){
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

const editors = {
  setArrangementStructure, configureTrack, configureBus, setChannelStrip, setMasterChain,
  writeClipNotes, writeAudioClip, writeAutomation,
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

  /** The bar range is inclusive. Returned ticks are absolute project ticks. */
  readClipNotes({ trackId, startBar, endBar }){
    const track = findTrack(this.#project, trackId);
    const range = clipRange(measureMap(this.#project), startBar, endBar);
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

  setArrangementStructure(params){ return this.#edit('setArrangementStructure', params); }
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
