import { applyGrooveOffsetTicks } from '../../src/core/groove.js';
import { resolveNoteArticulation, STANDARD_ARTICULATIONS } from '../../src/core/articulation.js';
import { shouldTriggerNoteProbability } from '../../src/core/probability.js';
import { V2_PPQN } from '../../src/core/constants.js';
import { validateProjectV2 } from '../../src/core/schema-v2.js';
import { secondsBetweenTicks, tempoAtTick, tempoSegment } from '../../src/core/timeline.js';
import { macroParameters, synthFallbacks } from '../../src/core/patch-catalog.js';

const sampleRate = 48000;
const bpm = 120;
const framesPerTick = sampleRate * 60 / (bpm * V2_PPQN);
export const referencePatch = 'basic-sine';
export const validPatchId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id);

function requireSupport(condition, feature) {
  if (!condition) throw new Error('CLAP render requires ' + feature);
}

function hasAutomation(lanes) {
  return Object.values(lanes ?? {}).some(lane => lane.points.length);
}

function checkMix({ buses, master }, { channel, outputBusId, automation }, macros) {
  requireSupport(!buses?.length && !channel.sends?.length && (outputBusId ?? 'master') === 'master',
    'direct output to master without sends or buses');
  requireSupport(!Object.entries(automation ?? {}).some(([key, lane]) => lane.points.length &&
    !(macros && (Object.hasOwn(macroParameters, key) || key.startsWith('synth:')))) && !hasAutomation(master.automation), 'no automation');
  requireSupport(!channel.eq?.enabled && !channel.sidechain?.enabled &&
    !channel.inserts?.some(insert => insert.enabled), 'no track DSP');
  const quality = master.quality;
  requireSupport(!quality?.saturation?.enabled && !quality?.imager?.enabled &&
    (quality?.oversample ?? 'none') === 'none' && !master.maximizer?.enabled && !master.eq?.enabled &&
    (!Object.keys(master.multiband ?? {}).length || master.multiband.enabled === false), 'no master DSP');
}

function noteEvents(clips, totalTicks, clock, events, trackIndex, defaultArticulation) {
  let noteId = 0;
  for (const clip of clips) {
    requireSupport(clip.audioAssetId === undefined && !clip.audioOffsetSec && (clock || !hasAutomation(clip.controllers)),
      'note clips without audio or controllers');
    if (clock) controllerEvents(clip, events, clock.frame, totalTicks);
    for (const note of clip.notes ?? []) {
      requireSupport((!note.detuneCents || clock?.version >= 5) && (note.articulation === undefined || clock && STANDARD_ARTICULATIONS.includes(note.articulation)),
        'notes without unsupported detune or articulation');
      const start = clip.startTick + note.tick;
      const { durationTicks, velocity } = resolveNoteArticulation({ startTick: start, maxEndTick: totalTicks,
        durationTicks: note.duration, velocity: note.velocity, articulation: note.articulation, defaultArticulation });
      const end = start + durationTicks;
      requireSupport(start + note.duration <= totalTicks, 'notes ending within the song');
      const key = note.pitch;
      if (!shouldTriggerNoteProbability(note.probability, trackIndex, start, key)) continue;
      const shift = clock ? applyGrooveOffsetTicks(start, clock) : 0;
      const first = clock ? clock.frame(start + shift) : start * framesPerTick;
      const last = clock ? clock.frame(Math.min(totalTicks, end + shift)) : end * framesPerTick;
      events.push({ frame: first, type: 'on', noteId, key, velocity: velocity / 127,
        ...(clock?.version !== 9 && note.detuneCents && { semitones: note.detuneCents / 100 }) },
        { frame: last, type: 'off', noteId, key, velocity: 0 });
      if (clock?.version === 9) {
        const emit = (expression, value, frame = first) => events.push({ type: 'expr', frame, noteId, key, expression, value });
        if (note.pan !== undefined) emit('pan', (note.pan + 1) / 2);
        for (const name of ['brightness', 'pressure']) if (note[name] !== undefined) emit(name, note[name]);
        if (note.detuneCents || note.glideCents !== undefined) {
          const tune = f => {
            const progress = (f - first) / Math.max(1, last - first - 1);
            const value = ((note.detuneCents ?? 0) + progress * (note.glideCents ?? 0)) / 100;
            requireSupport(Math.abs(value) <= 24, 'combined tuning within ±24 semitones');
            emit('tuning', value, f);
          };
          tune(first);
          if (note.glideCents && last > first + 1) {
            for (let f = first + 960; f < last - 1; f += 960) tune(f);
            tune(last - 1);
          }
        }
      }
      noteId++;
    }
  }
  // Absolute frames keep boundary events (including the final off) unambiguous
  // even when the host processes a short last block. Stable sort preserves ties.
  const order = { off: 0, cc: 1, pitch: 1, param: 1, on: 2, expr: 3 };
  return events.sort((a, b) => a.frame - b.frame || order[a.type] - order[b.type]);
}

// Route A solos affect the mix only. A muted solo still engages solo mode.
export function selectClapTracks(tracks) {
  const solo = tracks.some(track => track.channel.solo);
  return tracks.map(({ channel }) => ({
    inMix: !channel.mute && (!solo || channel.solo),
    inStems: !channel.mute,
  }));
}

function prepareTrack(project, track, totalTicks, inMix, clock, dry = false, trackIndex = project.tracks.indexOf(track)) {
  const { patchId, params, assetId, articulation } = track.instrument;
  const macros = clock?.version >= 5;
  const reference = patchId === referencePatch;
  requireSupport(validPatchId(patchId) && assetId === undefined && (articulation === undefined || clock && STANDARD_ARTICULATIONS.includes(articulation)) &&
    Object.entries(params ?? {}).every(([name, value]) =>
      (clock?.version === 9 && name.startsWith('synth:')) || (macros && Object.hasOwn(macroParameters, name)) || reference &&
      ((name === 'waveform' && value === 'sine') || (name === 'octave' && value === 0))),
    'basic-sine or a registered Surge patch with default settings');
  if (!dry) checkMix(project, track, macros);
  const events = [];
  if (macros) {
    for (const key of Object.keys(macroParameters)) {
      if (params?.[key] !== undefined) events.push({ frame: 0, type: 'param', key, value: params[key] });
    }
    for (const key of Object.keys(macroParameters)) {
      const emit = (frame, value) => events.push({ frame, type: 'param', key, value });
      const lane = track.automation?.[key];
      if (lane) interpolate(lane, point => {
        requireSupport(point.tick <= totalTicks, 'macro points within the song');
        return clock.frame(point.tick);
      }, emit);
    }
  }
  const named = Object.create(null), paramEvents = [];
  if (clock?.version === 9) {
    for (const [key, value] of Object.entries(params ?? {})) if (key.startsWith('synth:')) named[key.slice(6)] = value;
    for (const [key, lane] of Object.entries(track.automation ?? {})) {
      if (!key.startsWith('synth:')) continue;
      interpolate(lane, p => {
        requireSupport(p.tick <= totalTicks, 'synth points within the song');
        return clock.frame(p.tick);
      }, (frame, value) => paramEvents.push({ frame, value, name: key.slice(6) }));
    }
  }
  return {
    ...(Object.keys(named).length && { params: named }),
    ...(paramEvents.length && { paramEvents: paramEvents.sort((a,b) => a.frame - b.frame) }),
    trackGainDb: dry ? 0 : track.channel.gainDb, pan: dry ? 0 : track.channel.pan, inMix: !dry && inMix,
    events: noteEvents(track.clips, totalTicks, clock, events, trackIndex, articulation),
  };
}

export function prepareClapRender({ project, format, startBar = 1, endBar, stems = false, bindCatalog = false }) {
  const { transport, tracks, master } = validateProjectV2(project);
  const { initialBpm, initialTimeSignature, totalBars, swing, tempoMap, timeSignatures } = transport;
  requireSupport(format === 'wav24_48k', 'wav24_48k');
  requireSupport(startBar === 1 && (endBar === undefined || endBar === totalBars), 'the full song');
  requireSupport(totalBars <= 8 && initialTimeSignature.join('/') === '4/4' &&
    !timeSignatures?.some(change => change.numerator !== 4 || change.denominator !== 4), '1–8 bars of 4/4');
  requireSupport(initialBpm === bpm && !swing && !tempoMap?.some(change => change.bpm !== bpm),
    'fixed 120 BPM without swing');
  requireSupport(tracks.length >= 1 && tracks.length <= 8 && tracks.every(t => t.kind === 'instrument'),
    '1–8 instrument tracks');
  requireSupport(new Set(tracks.map(t => t.id)).size === tracks.length, 'unique track IDs');
  const totalTicks = totalBars * 4 * V2_PPQN;
  requireSupport(bindCatalog || tracks.every(t => t.instrument.patchId === referencePatch ||
    Object.hasOwn(synthFallbacks, t.instrument.patchId)), 'basic-sine or a registered patch');
  const selection = selectClapTracks(tracks);
  const channels = tracks.map((track, i) => prepareTrack(project, track, totalTicks, selection[i].inMix));
  const common = { sampleRate, blockSize: 512, frames: totalTicks * framesPerTick, masterGainDb: master.gainDb };
  const [first] = channels;
  const surge = tracks.filter(t => t.instrument.patchId !== referencePatch).length;
  requireSupport(!surge || surge === tracks.length, 'one CLAP binary per project');
  if (surge) return { version: 3, ...common, tracks: channels };
  if (!stems && channels.length === 1 && first.inMix && first.pan === 0) {
    return { version: 1, ...common, trackGainDb: first.trackGainDb, events: first.events };
  }
  return { version: 2, ...common, tracks: channels };
}

function controllerEvents(clip, events, frame, end) {
  for (const [key, lane] of Object.entries(clip.controllers ?? {})) {
    const pitch = key === 'pitch';
    requireSupport(pitch || /^cc(?:\d|[1-9]\d|1[01]\d|12[0-7])$/.test(key), 'MIDI CC or pitch');
    const emit = (frame, value) => events.push({ frame, value: Math.round(value),
      ...pitch ? { type: 'pitch' } : { type: 'cc', controller: Number(key.slice(2)) } });
    interpolate(lane, point => {
      const tick = clip.startTick + point.tick;
      requireSupport(tick <= end && point.value >= 0 && point.value <= (pitch ? 16383 : 127), 'valid MIDI data');
      return frame(tick);
    }, emit);
  }
}

function interpolate(lane, frame, emit) {
  let previous;
  for (const point of [...lane.points].sort((a, b) => a.tick - b.tick)) {
    const at = frame(point);
    if (previous && ['linear', 'bezier'].includes(previous.interp)) {
      for (let f = previous.at + 960; f < at; f += 960) {
        let t = (f - previous.at) / (at - previous.at);
        if (previous.interp === 'bezier') t *= t * (3 - 2 * t);
        emit(f, previous.value + (point.value - previous.value) * t);
      }
    }
    emit(at, point.value);
    previous = { ...point, at };
  }
}

export const prepareClapRenderV4 = options => prepareExtended(options, 4);
export function needsClapV9(track) {
  return [track.instrument.params, track.automation].some(fields => Object.keys(fields ?? {}).some(k => k.startsWith('synth:'))) ||
    track.clips.some(c => c.notes?.some(n => ['pan','glideCents','brightness','pressure'].some(key => n[key] !== undefined)));
}

export const prepareClapRenderV9 = options => prepareExtended(options, 9);
export const prepareClapRenderV5 = options => prepareExtended(options, options.project.tracks.some(needsClapV9) ? 9 : 5);

function prepareExtended({ project, tailSeconds = 2.5, dryUnityStems = false, validationProject = project, trackIndices }, version) {
  const limit = version >= 5 ? 32 : 8;
  validateProjectV2(validationProject);
  const { transport, master, tracks } = project;
  const { totalBars, swing = 0 } = transport;
  requireSupport(totalBars <= 128 && Number.isFinite(tailSeconds) && tailSeconds >= 0, '1–128 bars and a finite tail');
  requireSupport(tracks.length && tracks.length <= limit && tracks.every(t => t.kind === 'instrument') &&
    new Set(tracks.map(t => t.id)).size === tracks.length, '1–' + limit + ' unique instrument tracks');
  const { frame, tick, frames, tempoSegments, barFrames } = fxClock(project, tailSeconds);
  const selection = selectClapTracks(tracks);
  return { version, sampleRate, blockSize: 512, frames, tempoSegments, barFrames,
    masterGainDb: dryUnityStems ? 0 : master.gainDb,
    tracks: tracks.map((t, i) => prepareTrack(project, t, tick, selection[i].inMix, { frame, swing: t.swing ?? swing, groove: t.groove ?? transport.groove, version }, dryUnityStems, trackIndices?.[i])) };
}

export function fxClock(project, tailSeconds = 0) {
  const { transport } = project;
  const { totalBars, tempoMap = [], timeSignatures = [] } = transport;
  requireSupport(tempoMap.every((p, i) => !i || p.tick > tempoMap[i - 1].tick), 'ordered tempo map');
  const meters = new Map(timeSignatures.map(m => [m.bar, m]));
  let [numerator, denominator] = transport.initialTimeSignature;
  const frame = tick => Math.round(secondsBetweenTicks(project, 0, tick) * sampleRate);
  const tempoSegments = [], barFrames = [];
  let tick = 0;
  for (let bar = 1; bar <= totalBars; bar++) {
    if (meters.has(bar)) ({ numerator, denominator } = meters.get(bar));
    const end = tick + V2_PPQN * numerator * 4 / denominator;
    barFrames.push(frame(tick));
    const changes = tempoMap.filter(p => p.tick > tick && p.tick < end);
    for (const pos of [tick, ...changes.map(p => p.tick)]) {
      const index = tempoMap.findLastIndex(p => p.tick <= pos);
      const slope = index < 0 ? 0 : tempoSegment(tempoMap, index).slope * V2_PPQN;
      tempoSegments.push({ frame: frame(pos), bpm: tempoAtTick(project, pos), slope,
        beatPos: pos / V2_PPQN, barStartBeat: tick / V2_PPQN, barNumber: bar - 1, numerator, denominator });
    }
    tick = end;
  }
  const frames = Math.ceil((secondsBetweenTicks(project, 0, tick) + tailSeconds) * sampleRate);
  requireSupport(frames <= sampleRate * 600, 'at most 600 seconds including release');
  tempoSegments.push({ frame: frame(tick), bpm: tempoAtTick(project, tick), slope: 0, beatPos: tick / V2_PPQN,
    barStartBeat: tick / V2_PPQN, barNumber: totalBars, numerator, denominator });
  return { frame, tick, frames, tempoSegments, barFrames };
}

export function fxAutomation(automation, id, parameters, clock) {
  const events = [];
  const prefix = 'fx:' + id + ':';
  for (const [key, lane] of Object.entries(automation ?? {})) {
    if (!key.startsWith(prefix)) continue;
    const name = key.slice(prefix.length);
    if (!Object.hasOwn(parameters ?? {}, name)) throw new Error('Unknown CLAP FX parameter: ' + name);
    interpolate(lane, p => clock.frame(p.tick), (frame, value) => events.push({ frame, name, value }));
  }
  return events.sort((a, b) => a.frame - b.frame);
}
