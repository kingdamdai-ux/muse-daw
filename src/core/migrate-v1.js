import { AUX_WEB_EFFECTS } from './effect-params.js';
function timingFields(track, legacy = false){
  const { groove, swing } = track;
  const result = swing === undefined ? {} : { swing };
  if (groove && ['swing-54', 'swing-62', 'shuffle', 'custom'].includes(groove.template)){
    result.groove = { enabled: groove.enabled, template: groove.template, ...(groove.steps && { steps: [...groove.steps] }),
      [legacy ? 'amount' : 'amountPct']: groove.amountPct ?? groove.amount ?? 100 };
  }
  return result;
}

import {
  CHORD_TYPES, DEFAULT_STEPS, DEFAULT_VELOCITY, DRUM_PITCH, INSTRUMENT_CONTROLS, INSTRUMENT_DEFAULTS, INSTRUMENT_PRESETS, LEGACY_V1_MAX_STEPS, MAX_TRACK_FOLDERS,
  QUALITY_DEFAULTS, TICKS_PER_BAR, TICKS_PER_STEP, TRACK_NAMES, UNISON_DEFAULTS,
  WIND_CONTROLS, WIND_DEFAULTS, WIND_PRESETS, emptyDrums, normalizeEq,
} from './constants.js';
import { v1TickToV2, v2TickToV1 } from './timeline.js';
import { synthFallbacks } from './patch-catalog.js';
import { PROJECT_V2_SCHEMA, createEmptyProjectV2, dbToLinear, linearToDb, validateProjectV2 } from './schema-v2.js';

const BAR = v1TickToV2(TICKS_PER_BAR);
const STEP = v1TickToV2(TICKS_PER_STEP);
const SENDS = { reverbSend: 'reverb', delaySend: 'delay' };
const savedExtras = new WeakMap();

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const pick = (source, keys) => Object.fromEntries(keys.filter(key => source[key] !== undefined)
  .map(key => [key, source[key]]));
const sortTicks = (a, b) => a.tick - b.tick;
const barTick = bar => (bar - 1) * BAR;
const toBar = tick => 1 + Math.floor(tick / BAR);
const trackId = (track, index) => String(track.id ?? `track-${index + 1}`);
const groupId = id => `group-${id}`;
const gain = db => Math.min(1, dbToLinear(db));
const scalarParams = source => Object.fromEntries(Object.entries(source ?? {}).filter(([, value]) =>
  ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)));

export function isProjectV2(data){
  return data?.schema === PROJECT_V2_SCHEMA;
}

function audioAsset(assets, id, sample){
  if (!sample?.data) return undefined;
  const uri = sample.data.startsWith('data:') ? sample.data : `data:audio/wav;base64,${sample.data}`;
  assets[id] = { kind: 'audio', uri };
  return id;
}

function legacyTracks(project){
  return project.tracks ?? [
    ...(project.drums ? [{ type: 'drum', parts: project.drums }] : []),
    ...['synth', 'bass'].filter(type => project[type]).map(type => ({ ...project[type], type })),
  ];
}

function toLane(points, scale, interpolation){
  return { points: points.map(point => {
    const mode = point.interp ?? point.interpolation ?? interpolation;
    return { tick: v1TickToV2(point.tick * scale), value: point.value,
      ...(mode && { interp: mode === 'curve' ? 'bezier' : mode }) };
  }).sort(sortTicks) };
}

function toNotes(track, scale){
  const note = (key, tick, duration, pitch, velocity, extra) =>
    ({ id: String(key), tick: v1TickToV2(tick), duration: Math.max(1, v1TickToV2(duration)),
      pitch, velocity: velocity ?? DEFAULT_VELOCITY, ...extra });
  if (track.type === 'drum'){
    return (track.parts ?? []).flatMap(part => {
      const ticks = new Set(part.steps.flatMap((on, tick) => on ? [tick] : []).concat(part.fractionalHits ?? []));
      return Array.from(ticks, tick => {
        const { chance, roll = 1 } = part.stepSettings?.[tick] ?? {};
        return note(`${part.id}:${tick}`, tick * scale, TICKS_PER_STEP, DRUM_PITCH[part.id],
          part.velocities?.[tick], {
            ...(chance !== undefined && { probability: chance }),
            ...(roll > 1 && { articulation: `roll:${roll}` }),
          });
      });
    });
  }
  if (track.type === 'sample'){
    return Object.entries(track.hits ?? {}).map(([tick, velocity]) =>
      note(tick, Number(tick) * scale, TICKS_PER_STEP, 60, velocity));
  }
  const notes = Array.isArray(track.notes) ? track.notes.map(key => [key, track.velocities?.[key]]) :
    Object.entries(track.notes ?? {});
  return notes.map(([key, velocity]) => {
    const [pitch, tick] = key.split(':').map(Number);
    return note(key, tick * scale, track.noteLengths?.[key] ?? TICKS_PER_STEP, pitch, velocity,
      { ...track.noteExpressions?.[key], ...(track.noteArticulations?.[key] !== undefined && { articulation: track.noteArticulations[key] }),
        ...(track.noteDetunes?.[key] !== undefined && { detuneCents: track.noteDetunes[key] }),
        ...(track.noteProbabilities?.[key] !== undefined && { probability: track.noteProbabilities[key] }) });
  });
}

function toChannel(track, tracks){
  const channel = {
    gainDb: linearToDb(track.vol ?? 1), pan: track.pan ?? 0, mute: !!track.mute, solo: !!track.solo,
    sends: Object.entries(SENDS).filter(([key]) => track[key] !== undefined)
      .map(([key, busId]) => ({ busId, gainDb: linearToDb(track[key]),
        ...(track[busId + 'PreFader'] && { preFader: true }) })),
  };
  if (track.eq){
    const { enabled, bands } = normalizeEq(track.eq);
    channel.eq = { enabled, bands: bands.map(({ type, frequency, q, gain, channel }) =>
      ({ type, freqHz: frequency, q, gainDb: gain, ...(channel && channel !== 'stereo' && { channel }) })) };
  }
  if (track.inserts){
    channel.inserts = Object.entries(track.inserts).map(([type, { enabled, ...params }]) =>
      ({ id: type, type, enabled, params: scalarParams(params) }));
  }
  if (track.routeSends){
    const ids = new Set(track.routeSends.map(s => s.busId));
    channel.sends = [...channel.sends.filter(s => !ids.has(s.busId)), ...structuredClone(track.routeSends)];
  }
  if (track.routeInserts) channel.inserts = structuredClone(track.routeInserts);
  if (track.sidechain){
    const { enabled, trigger, depth, release } = track.sidechain;
    channel.sidechain = { ...pick(track.sidechain, ['mode', 'attackMs', 'maxFreqHz']), enabled, depthPct: depth, releaseMs: release,
      ...(tracks[trigger] && { sourceTrackId: trackId(tracks[trigger], trigger) }) };
  }
  return channel;
}

function toTrack(track, index, tracks, assets, scale, durationTicks){
  const id = trackId(track, index);
  const kind = { drum: 'drum', sample: 'audio' }[track.type] ?? 'instrument';
  const patchId = track.instrumentTone?.preset ?? track.windPreset ?? track.windTone?.preset ??
    ({ bass: 'synth-bass', drum: 'drum-kit', sample: 'audio-sample', sampler: 'sampler' }[track.type] ??
      `basic-${track.waveform ?? 'sawtooth'}`);
  const params = scalarParams({
    ...pick(track, ['waveform', 'octave', 'velocityCutoff', 'velocityAttack']),
    ...track.quality, ...track.windTone, ...track.instrumentTone,
  });
  delete params.preset;
  const assetId = audioAsset(assets, `${id}-audio`, track.sample);
  const notes = toNotes(track, scale).sort(sortTicks);
  const clip = { id: `${id}-clip`, startTick: 0, durationTicks, notes, ...(assetId && { audioAssetId: assetId }) };
  if (track.midiAutomation){
    clip.controllers = Object.fromEntries(Object.entries(track.midiAutomation)
      .map(([key, lane]) => [key, toLane(lane.points ?? lane, scale, lane.interpolation)]));
  }
  return {
    id, ...timingFields(track), name: track.name ?? TRACK_NAMES[track.type], kind,
    ...(track.folderId !== undefined && { outputBusId: groupId(track.folderId) }),
    channel: toChannel(track, tracks),
    instrument: { patchId, params, ...(track.routeArticulation !== undefined && { articulation: track.routeArticulation }), ...(assetId && { assetId }) },
    clips: [clip],
    ...(track.automation && { automation: Object.fromEntries(Object.entries(track.automation)
      .map(([key, points]) => [key, toLane(points, scale)])) }),
  };
}

function toBuses(project, tracks, scale){
  const convert = automation => Object.fromEntries(Object.entries(automation)
    .map(([key, points]) => [key, toLane(points, scale)]));
  const buses = (project.folders ?? []).map(folder => ({
    id: groupId(folder.id), kind: 'group', name: folder.name,
    ...(folder.parentFolderId && project.folders.some(f => f.id === folder.parentFolderId) && { outputBusId: groupId(folder.parentFolderId) }),
    ...(folder.routeSends && { sends: structuredClone(folder.routeSends) }),
    ...(folder.eq && { eq: structuredClone(folder.eq) }),
    ...(folder.inserts && { inserts: structuredClone(folder.inserts) }),
    ...(folder.automation && { automation: convert(folder.automation) }),
    gainDb: linearToDb(folder.vol ?? 1), pan: folder.pan ?? 0, mute: !!folder.mute, solo: !!folder.solo,
  }));
  for (const [send, type] of Object.entries(SENDS)){
    const keys = [`${type}Mix`, `${type}Enabled`, `${type}Preset`, `${type}Division`,
      `${type}Time`, `${type}Feedback`, `${type}Cutoff`];
    if (type === 'delay') keys.push('delayPingPong');
    const eq = project.busEq?.[type];
    const automation = project.busAutomation?.[type];
    if (!keys.some(key => project[key] !== undefined) && !tracks.some(track => track[send] !== undefined) && !automation && !eq) continue;
    buses.push({ id: type, kind: 'aux', name: type, gainDb: linearToDb(project[`${type}Mix`] ?? 1),
      ...(eq && { eq: structuredClone(eq) }),
      ...(automation && { automation: convert(automation) }),
      pan: 0, inserts: [{ id: type, type, enabled: !!project[`${type}Enabled`], params: pick(project, keys.slice(2)) }] });
  }
  for (const aux of project.routeAux ?? []){
    const i = buses.findIndex(b => b.id === aux.id);
    if (i === -1) buses.push(structuredClone(aux));
    else buses[i] = structuredClone(aux);
  }
  return buses;
}

function toTransport(project, transport){
  const manual = (project.tempoMap ?? []).map(({ bar, bpm, curve }) => ({ tick: barTick(bar), bpm, curve }));
  const midi = (project.midiTempos ?? []).map(({ tick, us }) =>
    ({ tick: v1TickToV2(tick), bpm: clamp(60000000 / us, 4, 1000), curve: 'step' }));
  const first = manual.reduce((tick, point) => Math.min(tick, point.tick), Infinity);
  transport.tempoMap = [...midi.filter(point => point.tick < first), ...manual].sort(sortTicks);
  const meters = new Map();
  for (const { tick, numerator, denominator } of project.midiMeters ?? []){
    if (numerator > 32 || denominator > 32) continue;
    if (tick === 0) transport.initialTimeSignature = [numerator, denominator];
    else {
      const bar = toBar(v1TickToV2(tick));
      meters.set(bar, { bar, numerator, denominator });
    }
  }
  transport.timeSignatures = [...meters.values()].sort((a, b) => a.bar - b.bar);
  Object.assign(transport, timingFields(project));
}

function toMaster(project, master, scale){
  if (project.masterInserts) master.inserts = structuredClone(project.masterInserts);
  if (project.masterEq) master.eq = structuredClone(project.masterEq);
  if (project.masterAutomation && Object.keys(project.masterAutomation).length){
    master.automation = Object.fromEntries(Object.entries(project.masterAutomation)
      .map(([key, points]) => [key, toLane(points, scale)]));
  }
  const quality = project.quality;
  if (quality){
    master.quality = {
      ...pick(quality, ['oversample']),
      ...(quality.saturation !== undefined && { saturation: { enabled: quality.saturation, warmth: quality.warmth ?? 40 } }),
      ...(quality.imager !== undefined && { imager: { enabled: quality.imager, widthPct: quality.width ?? 50 } }),
    };
  }
  const { multiband, maximizer } = project.mastering ?? {};
  if (multiband) master.multiband = structuredClone(multiband);
  if (maximizer){
    master.maximizer = { enabled: maximizer.enabled, thresholdDb: maximizer.threshold,
      ceilingDbtp: Math.max(-6, maximizer.ceiling), releaseMs: maximizer.release };
  }
}

/**
 * With preserveV1Extras, retain the original V1 representation in an in-memory sidecar.
 * Pass getV1MigrationExtras(doc) separately if the V2 document will be serialized.
 */
export function migrateV1ToV2(project, { preserveV1Extras = false } = {}){
  const steps = project.stepCount ?? DEFAULT_STEPS;
  const doc = createEmptyProjectV2({
    title: project.title ?? '',
    initialBpm: project.bpm ?? 120,
    totalBars: Math.max(1, Math.ceil(steps / DEFAULT_STEPS)),
  });
  const scale = project.ticksPerStep === undefined && !project.tracks ? TICKS_PER_STEP : 1;
  const tracks = legacyTracks(project);
  toTransport(project, doc.transport);
  doc.harmony = {
    initialKey: { root: project.harmony?.root ?? 0, scale: project.harmony?.scale ?? 'off' },
    modulations: Object.entries(project.modulationTrack ?? {}).flatMap(([bar, point]) => {
      const key = point.scale === 'base' ? project.harmony : point;
      return key && key.scale !== 'off' ? [{ bar: Number(bar), root: key.root, scale: key.scale }] : [];
    }),
    chords: Object.entries(project.chordTrack ?? {}).filter(([, chord]) => chord).map(([bar, chord]) =>
      ({ tick: barTick(Number(bar)), duration: BAR, root: chord.root, quality: chord.type })),
  };
  doc.sections = (project.sections ?? []).map((section, i) =>
    ({ ...pick(section, ['name', 'startBar', 'endBar', 'color']), id: String(section.id ?? `section-${i + 1}`) }));
  doc.assets = {};
  doc.buses = toBuses(project, tracks, scale);
  doc.tracks = tracks.map((track, index) => toTrack(track, index, tracks, doc.assets, scale, Math.max(STEP, steps * STEP)));
  toMaster(project, doc.master, scale);
  // Remap external keys to the identifiers of the legacy tracks and groups.
  const ids = new Map(tracks.map((track, i) => [track.routeId ?? track.sourceId, doc.tracks[i].id]));
  for (const folder of project.folders ?? []) ids.set(folder.routeId ?? folder.sourceId, groupId(folder.id));
  for (const target of [...doc.tracks, ...doc.buses, doc.master]){
    for (const fx of (target.channel ?? target).inserts ?? []){
      if (fx.type === 'convolution-reverb' && fx.assetId !== undefined) {
        const impulse = project.routeProject?.source?.assets?.[fx.assetId];
        if (impulse?.kind === 'audio-ir') doc.assets[fx.assetId] = structuredClone(impulse);
      }
      if (fx.sidechainSourceId && ids.has(fx.sidechainSourceId)) fx.sidechainSourceId = ids.get(fx.sidechainSourceId);
      else if (fx.sidechainSourceId && ![...ids.values()].includes(fx.sidechainSourceId)) delete fx.sidechainSourceId;
    }
  }
  doc.master.gainDb = linearToDb(project.master ?? 0.8);
  if (project.mastering?.targetLufs !== undefined) doc.meta.mixTarget = { targetLufs: project.mastering.targetLufs };
  validateProjectV2(doc);
  if (preserveV1Extras) savedExtras.set(doc, { original: structuredClone(project), baseline: structuredClone(doc) });
  return doc;
}

export function getV1MigrationExtras(doc){
  const extras = savedExtras.get(doc);
  return extras ? structuredClone(extras) : null;
}

function legacyQuality(quality){
  return { oversample: quality.oversample ?? 'none', saturation: quality.saturation?.enabled ?? false,
    warmth: quality.saturation?.warmth ?? 40, imager: quality.imager?.enabled ?? false,
    width: quality.imager?.widthPct ?? 50 };
}

function fromTransport({ initialBpm, initialTimeSignature, timeSignatures, tempoMap, swing, groove }, lastTick){
  const points = (tempoMap ?? []).filter(point => point.tick < lastTick).sort(sortTicks);
  const lastOffBar = points.findLast(point => point.tick % BAR !== 0)?.tick ?? -1;
  const manual = points.filter(point => point.tick > lastOffBar);
  const midi = points.filter(point => point.tick <= lastOffBar);
  if (midi.length && midi[0].tick !== 0) midi.unshift({ tick: 0, bpm: initialBpm });
  return {
    bpm: Math.round(initialBpm), ...timingFields({ swing, groove }, true),
    tempoMap: [...new Map(manual.map(({ tick, bpm, curve }) => [tick,
      { bar: toBar(tick), bpm, curve }])).values()].sort((a, b) => a.bar - b.bar),
    ...(midi.length && { midiTempos: [...new Map(midi.map(({ tick, bpm }) => [tick,
      { tick: v2TickToV1(tick), us: Math.round(60000000 / bpm) }])).values()].sort(sortTicks) }),
    midiMeters: [...new Map([
      { bar: 1, numerator: initialTimeSignature[0], denominator: initialTimeSignature[1] },
      ...(timeSignatures ?? []),
    ].filter(point => barTick(point.bar) < lastTick).map(({ bar, numerator, denominator }) =>
      [bar, { tick: v2TickToV1(barTick(bar)), numerator, denominator }])).values()].sort(sortTicks),
  };
}

function fromHarmony(doc, bars){
  const { initialKey, modulations, chords } = doc.harmony;
  return {
    harmony: { ...initialKey, progression: 'pop' },
    modulationTrack: Object.fromEntries((modulations ?? []).filter(point => point.bar <= bars)
      .map(({ bar, root, scale }) => [bar, { root, scale }])),
    chordTrack: Object.fromEntries((chords ?? []).filter(point => toBar(point.tick) <= bars)
      .map(({ tick, root, quality }) => [toBar(tick), { root, type: Object.hasOwn(CHORD_TYPES, quality) ? quality : 'major' }])),
    sections: (doc.sections ?? []).filter(section => section.startBar <= bars && section.endBar >= section.startBar)
      .map(({ name, startBar, endBar, color }) =>
        ({ name: name.slice(0, 80).trim() || 'Section', startBar, endBar: Math.min(endBar, bars),
          color: /^#[a-f0-9]{6}$/i.test(color) ? color : '#808080' })),
  };
}

function legacyType({ kind, instrument }){
  if (kind === 'drum') return 'drum';
  if (kind === 'audio') return 'sample';
  if (instrument.patchId === 'synth-bass') return 'bass';
  if (instrument.patchId === 'sampler') return 'sampler';
  return 'synth';
}

function legacyChannel(channel, busIds){
  const result = {
    vol: gain(channel.gainDb), pan: channel.pan, mute: channel.mute, solo: channel.solo,
  };
  for (const [key, id] of Object.entries(SENDS)){
    const send = channel.sends?.find(send => send.busId === busIds[id]);
    result[key] = gain(send?.gainDb ?? -120);
    if (send?.preFader) result[id + 'PreFader'] = true;
  }
  if (channel.eq){
    result.eq = { enabled: channel.eq.enabled, bands: channel.eq.bands.map(({ type, freqHz, q, gainDb, channel: bandChannel }) =>
      ({ type, frequency: freqHz, q: Math.min(q, 18), gain: gainDb,
        ...(bandChannel === 'mid' || bandChannel === 'side' ? { channel: bandChannel } : {}) })) };
  }
  if (channel.inserts) result.inserts = legacyInserts(channel.inserts);
  return result;
}

// The V1 importer expects this fixed rack, including disabled effects and control defaults.
const INSERT_CONTROLS = {
  distortion: { drive: [12, 0, 36, 1], tone: [5000, 300, 12000, 100] },
  bitcrusher: { bits: [8, 2, 16, 1], reduction: [4, 1, 32, 1] },
  phaser: { rate: [0.5, 0.1, 5, 0.1], depth: [70, 0, 100, 1], feedback: [25, 0, 80, 1] },
};
function legacyInserts(inserts){
  return Object.fromEntries(Object.entries(INSERT_CONTROLS).map(([type, controls]) => {
    const insert = inserts.find(item => item.type === type);
    const params = Object.entries(controls).map(([key, [initial, min, max, step]]) => {
      const value = insert?.params?.[key];
      return [key, Number.isFinite(value) ? min + Math.round((clamp(value, min, max) - min) / step) * step : initial];
    });
    return [type, { enabled: insert?.enabled ?? false, ...Object.fromEntries(params) }];
  }));
}

function collectPoints(lanes, offset, pointsByKey, lastTick, convert){
  for (const [key, lane] of Object.entries(lanes ?? {})){
    const points = pointsByKey.get(key) ?? new Map();
    for (const point of lane.points){
      const tick = point.tick + offset;
      if (tick < lastTick){
        const converted = convert(tick, point, key);
        if (converted) points.set(converted.tick, converted);
      }
    }
    if (points.size) pointsByKey.set(key, points);
  }
}

function fromControllers(clips, lastTick){
  const lanes = new Map();
  for (const clip of clips) collectPoints(clip.controllers, clip.startTick, lanes, lastTick, (tick, point, key) => {
    if (key !== 'pitch' && !/^cc(?:\d|[1-9]\d|1[01]\d|12[0-7])$/.test(key)) return;
    return { tick: v2TickToV1(tick), value: clamp(Math.round(point.value), 0, key === 'pitch' ? 16383 : 127),
      interpolation: point.interp === 'bezier' ? 'curve' : point.interp ?? 'step' };
  });
  return Object.fromEntries([...lanes].map(([key, entries]) => {
    const points = [...entries.values()].sort(sortTicks);
    return [key, { interpolation: points[0].interpolation, points: points.map(({ tick, value }) => ({ tick, value })) }];
  }));
}

export function fromAutomation(automation, lastTick, allowed = ['vol', 'pan', ...Object.keys(SENDS)]){
  const lanes = new Map();
  collectPoints(automation, 0, lanes, lastTick, (tick, point, key) => {
    if (/^(?:send:|fx:|eq:|macro[1-8]$)/.test(key)){
      return { tick: v2TickToV1(tick), value: point.value, interpolation: point.interp ?? 'step' };
    }
    if (!allowed.includes(key)) return;
    const position = Math.floor(v2TickToV1(tick));
    return { tick: position, value: clamp(point.value, key === 'pan' ? -1 : 0, 1), interpolation: 'linear' };
  });
  return Object.fromEntries([...lanes].map(([key, points]) => [key, [...points.values()].sort(sortTicks)]));
}

function fromNotes(clips, lastTick){
  return clips.flatMap(clip => (clip.notes ?? []).flatMap(note => {
    const tick = clip.startTick + note.tick;
    return tick < lastTick ? [{ ...note, tick: v2TickToV1(tick), duration: v2TickToV1(note.duration) }] : [];
  })).sort(sortTicks);
}

function legacyDrums(notes, steps){
  return emptyDrums().map(part => {
    const ticks = Math.max(steps, LEGACY_V1_MAX_STEPS) * TICKS_PER_STEP;
    if (part.steps.length !== ticks) part.steps = new Array(ticks).fill(false);
    for (const note of notes){
      if (note.pitch !== DRUM_PITCH[part.id]) continue;
      if (Number.isInteger(note.tick)) part.steps[note.tick] = true;
      else if (!part.fractionalHits.includes(note.tick)) part.fractionalHits.push(note.tick);
      part.velocities[note.tick] = note.velocity;
      const roll = part.id === 'hihat' && /^roll:[2-4]$/.test(note.articulation) ? +note.articulation.at(-1) : 1;
      if (note.probability !== undefined || roll > 1){
        part.stepSettings[note.tick] = { chance: Math.round(note.probability ?? 100), roll };
      }
    }
    return part;
  });
}

function legacySample(track, notes, assets, resolveAudioAsset){
  const clip = track.clips.find(item => item.audioAssetId !== undefined);
  const id = clip?.audioAssetId ?? track.instrument.assetId;
  const asset = Object.hasOwn(assets, id) ? assets[id] : undefined;
  const embedded = /^data:[^,]*;base64,(.+)$/is.exec(asset?.uri ?? '')?.[1];
  const data = embedded ?? (asset && resolveAudioAsset?.(asset, id));
  if (typeof data !== 'string' || !data) throw new Error(`Track ${track.id}: V1 requires base64 audio for sample tracks`);
  return { sample: { name: track.name || 'Sample', data },
    hits: Object.fromEntries(notes.map(({ tick, velocity }) => [tick, velocity])) };
}

function toneControls(params, controls){
  return Object.fromEntries(Object.entries(controls).filter(([key]) => Number.isFinite(params[key]))
    .map(([key, { min, max }]) => [key, clamp(params[key], min, max)]));
}

function trackQuality(params, type){
  const quality = { ...QUALITY_DEFAULTS };
  if (type === 'synth' || type === 'bass') Object.assign(quality, UNISON_DEFAULTS);
  for (const [key, initial] of Object.entries(quality)){
    if (typeof initial === 'boolean' && typeof params[key] === 'boolean') quality[key] = params[key];
  }
  if (['none', '2x', '4x'].includes(params.oversample)) quality.oversample = params.oversample;
  for (const [key, min, max] of [['warmth', 0, 100], ['width', 0, 100], ['voices', 2, 8], ['detune', 0, 50]]){
    if (Object.hasOwn(quality, key) && Number.isFinite(params[key])){
      quality[key] = clamp(key === 'voices' ? Math.round(params[key]) : params[key], min, max);
    }
  }
  return quality;
}

function legacyInstrument(instrument, type){
  const { patchId, params = {} } = instrument;
  const properties = {};
  for (const key of ['velocityCutoff', 'velocityAttack']){
    if (Number.isFinite(params[key])) properties[key] = clamp(params[key], 0, 1);
  }
  if (type === 'sampler') properties.keymap = [];
  if (type !== 'synth') return properties;
  const waveform = params.waveform ?? patchId.replace(/^basic-/, '');
  properties.waveform = ['sawtooth', 'square', 'triangle', 'sine'].includes(waveform) ? waveform : 'sawtooth';
  properties.octave = [-1, 0, 1].includes(params.octave) ? params.octave : 0;
  if (Object.hasOwn(INSTRUMENT_PRESETS, patchId)){
    const tone = { ...INSTRUMENT_DEFAULTS, ...INSTRUMENT_PRESETS[patchId].tone };
    properties.instrumentTone = { ...tone, ...toneControls(params, INSTRUMENT_CONTROLS), preset: patchId };
  }
  if (Object.hasOwn(WIND_PRESETS, patchId)){
    const tone = { ...WIND_DEFAULTS, ...WIND_PRESETS[patchId].tone };
    const layer = params.layerWaveform;
    if (['sawtooth', 'square', 'triangle', 'sine'].includes(layer)) tone.layerWaveform = layer;
    properties.windTone = { ...tone, ...toneControls(params, WIND_CONTROLS), preset: patchId };
  }
  return properties;
}

function expressionFields(events){
  const noteExpressions = {};
  for (const [key, note] of Object.entries(events)){
    for (const field of ['pan', 'glideCents', 'brightness', 'pressure']){
      if (note[field] !== undefined) (noteExpressions[key] ??= {})[field] = note[field];
    }
  }
  return Object.keys(noteExpressions).length ? { noteExpressions } : {};
}

function fromTrack(track, index, doc, steps, folders, busIds, resolveAudioAsset){
  const type = legacyType(track);
  const instrument = { ...track.instrument };
  if (type === 'synth' && Object.hasOwn(synthFallbacks, instrument.patchId)){
    const [, , patchId, params] = synthFallbacks[instrument.patchId];
    instrument.patchId = patchId;
    instrument.params = { ...params, ...instrument.params };
  }
  const macros = {};
  if (Object.hasOwn(synthFallbacks, track.instrument.patchId)){
    const { macro1, macro2 } = track.instrument.params ?? {};
    if (macro1 !== undefined) macros.synthCutoff = 300 * 40 ** macro1;
    if (macro2 !== undefined) macros.synthReleaseMs = 10 * 100 ** macro2;
    if (type === 'synth'){
      if (macro1 !== undefined) instrument.params.cutoff = macros.synthCutoff;
      if (macro2 !== undefined) instrument.params.release = macros.synthReleaseMs;
    }
  }
  const lastTick = steps * STEP;
  const notes = fromNotes(track.clips, lastTick);
  if (type === 'sample'){
    for (const clip of track.clips){
      if (clip.audioAssetId !== undefined && clip.notes === undefined && clip.startTick < lastTick){
        notes.push({ tick: v2TickToV1(clip.startTick), velocity: DEFAULT_VELOCITY });
      }
    }
  }
  const result = { type, ...timingFields(track, true), name: track.name.slice(0, 80).trim() || TRACK_NAMES[type],
    quality: trackQuality(instrument.params ?? {}, type), ...legacyChannel(track.channel, busIds) };
  if (folders.has(track.outputBusId)) result.folderId = folders.get(track.outputBusId);
  if (Object.keys(track.automation ?? {}).some(k => k.startsWith('fx:'))) result.routeInserts = structuredClone(track.channel.inserts);
  if (track.automation){
    result.automation = fromAutomation(track.automation, lastTick);
    for (const [key, type] of Object.entries(SENDS)) if (busIds[type] === null) delete result.automation[key];
  }
  const routed = track.channel.sends?.filter(s => doc.buses?.some(b => b.id === s.busId && customAux(b)));
  if (routed?.length) result.routeSends = structuredClone(routed);
  if (routed?.some(s => s.preFader)) result.auxPreFader = true;
  const sidechain = track.channel.sidechain;
  if (sidechain){
    const trigger = doc.tracks.findIndex(item => item.id === sidechain.sourceTrackId && (sidechain.mode === 'audio' || sidechain.maxFreqHz !== undefined || item.kind !== 'instrument'));
    if (trigger >= 0 && index !== trigger){
      result.sidechain = { ...pick(sidechain, ['mode', 'attackMs', 'maxFreqHz']), enabled: sidechain.enabled ?? false, trigger, depth: Math.round(sidechain.depthPct ?? 0),
        release: Math.round(sidechain.releaseMs ?? 100) };
    }
  }
  if (type === 'drum') return { ...result, parts: legacyDrums(notes, steps) };
  if (type === 'sample') return { ...result, ...legacySample(track, notes, doc.assets ?? {}, resolveAudioAsset) };
  const events = Object.fromEntries(notes.map(note => [`${note.pitch}:${note.tick}`, note]));
  return {
    ...result, ...macros, ...legacyInstrument(instrument, type), notes: Object.keys(events),
    ...expressionFields(events),
    velocities: Object.fromEntries(Object.entries(events).map(([key, note]) => [key, note.velocity])),
    ...(notes.some(note => note.probability !== undefined) && { noteProbabilities: Object.fromEntries(
      Object.entries(events).filter(([, n]) => n.probability !== undefined).map(([k, n]) => [k, n.probability])) }),
    ...(instrument.articulation !== undefined && { routeArticulation: instrument.articulation }),
    ...(notes.some(note => note.articulation !== undefined) && { noteArticulations: Object.fromEntries(
      Object.entries(events).filter(([, n]) => n.articulation !== undefined).map(([key, n]) => [key, n.articulation])) }),
    ...(notes.some(note => note.detuneCents !== undefined) && { noteDetunes: Object.fromEntries(
      Object.entries(events).filter(([, note]) => note.detuneCents !== undefined).map(([key, note]) => [key, note.detuneCents])) }),
    noteLengths: Object.fromEntries(Object.entries(events).map(([key, note]) => [key, Math.min(note.duration, steps * TICKS_PER_STEP)])),
    midiAutomation: fromControllers(track.clips, lastTick),
  };
}

export function customAux(bus){
  return bus?.kind === 'aux' && bus.inserts?.some(f => f.enabled && (AUX_WEB_EFFECTS.includes(f.type) || f.type === 'clap-fx'));
}

export function findLegacyAuxBus(doc, type){
  return doc.buses?.find(bus => bus.kind === 'aux' && bus.id === type) ??
    doc.buses?.find(bus => bus.kind === 'aux' && bus.inserts?.some(insert => insert.type === type));
}

function fromMix(doc, lastTick){
  const result = { master: gain(doc.master.gainDb) };
  const routes = doc.buses?.filter(customAux);
  if (routes?.length) result.routeAux = structuredClone(routes);
  if (doc.master.inserts) result.masterInserts = structuredClone(doc.master.inserts);
  if (doc.master.eq) result.masterEq = structuredClone(doc.master.eq);
  if (doc.master.automation){
    const lanes = fromAutomation(doc.master.automation, lastTick, ['vol']);
    if (Object.keys(lanes).length) result.masterAutomation = lanes;
  }
  if (doc.master.quality) result.quality = legacyQuality(doc.master.quality);
  if (doc.master.multiband || doc.master.maximizer || doc.meta.mixTarget?.targetLufs !== undefined){
    const { enabled, thresholdDb, ceilingDbtp, releaseMs } = doc.master.maximizer ?? {};
    result.mastering = {
      multiband: { enabled: false, lowHz: 200, highHz: 2500, bands: Array.from({ length: 3 }, () =>
        ({ threshold: -18, ratio: 2, attack: 10, release: 150, makeup: 0 })), ...structuredClone(doc.master.multiband) },
      maximizer: { enabled: enabled ?? false, threshold: Math.max(-30, thresholdDb ?? -4),
        ceiling: ceilingDbtp ?? -1, release: releaseMs ?? 100 },
      ...(doc.meta.mixTarget?.targetLufs !== undefined && { targetLufs: doc.meta.mixTarget.targetLufs }),
    };
  }
  const busIds = {};
  const busAutomation = {};
  for (const type of Object.values(SENDS)){
    const bus = findLegacyAuxBus(doc, type);
    if (customAux(bus)){
      busIds[type] = null;
      result[type + 'Enabled'] = false;
      continue;
    }
    busIds[type] = bus?.id ?? type;
    if (!bus) continue;
    const insert = bus.inserts?.find(item => item.type === type);
    const keys = type === 'reverb' ? ['reverbPreset'] : ['delayDivision', 'delayTime', 'delayFeedback', 'delayCutoff', 'delayPingPong'];

    if (bus.eq) (result.busEq ??= {})[type] = structuredClone(bus.eq);
    Object.assign(result, pick(insert?.params ?? {}, keys),
      { [`${type}Mix`]: gain(bus.gainDb), [`${type}Enabled`]: !bus.mute && (insert?.enabled ?? true) });
    if (bus.automation){
      const lanes = fromAutomation(bus.automation, lastTick, ['vol']);
      if (Object.keys(lanes).length) busAutomation[type] = lanes;
    }
  }
  if (Object.keys(busAutomation).length) result.busAutomation = busAutomation;
  return { result, busIds };
}

function decode(doc, steps, resolveAudioAsset){
  const lastTick = steps * STEP;
  const folders = (doc.buses ?? []).filter(bus => bus.kind === 'group').slice(0, MAX_TRACK_FOLDERS);
  const ids = new Map(folders.map((bus, index) => [bus.id, index + 1]));
  const { result, busIds } = fromMix(doc, lastTick);
  const hasKeys = [...doc.tracks, ...doc.buses ?? [], doc.master].some(t =>
    (t.channel ?? t).inserts?.some(f => f.sidechainSourceId));
  const tracks = doc.tracks.map((track, index) => fromTrack(track, index, doc, steps, ids, busIds, resolveAudioAsset));
  if (hasKeys) tracks.forEach((t, i) => { t.sourceId = doc.tracks[i].id; });
  const decodedFolders = folders.map((bus, index) => {
    const lanes = bus.automation ? fromAutomation(bus.automation, lastTick, ['vol', 'pan', ...Object.keys(SENDS)]) : null;
    const sends = legacyChannel(bus,busIds);
    for (const [key,type] of Object.entries(SENDS)){
      const id = busIds[type];
      if (!id || !lanes?.['send:'+id]) continue;
      lanes[key] = lanes['send:'+id];
      delete lanes['send:'+id];
    }
    return {
      ...(ids.has(bus.outputBusId) && { parentFolderId: ids.get(bus.outputBusId) }),
      ...(bus.sends && { routeSends: bus.sends.map(s => ({
        ...s, busId: Object.keys(busIds).find(type => busIds[type] === s.busId) ?? s.busId })), sends: {
        reverbSend: sends.reverbSend, delaySend: sends.delaySend,
        reverbPreFader: !!sends.reverbPreFader, delayPreFader: !!sends.delayPreFader } }),
      ...(hasKeys && { sourceId: bus.id }),
      id: index + 1, name: bus.name.slice(0, 80).trim() || 'Group', collapsed: false, vol: gain(bus.gainDb),
      pan: bus.pan, mute: bus.mute ?? false, solo: bus.solo ?? false,
      ...(bus.eq && { eq: structuredClone(bus.eq) }),
      ...(bus.inserts && { inserts: structuredClone(bus.inserts) }),
      ...(lanes && Object.keys(lanes).length && { automation: lanes }),
    };
  });
  return {
    ticksPerStep: TICKS_PER_STEP, stepCount: steps, ...fromTransport(doc.transport, lastTick),
    ...fromHarmony(doc, Math.ceil(steps / DEFAULT_STEPS)), ...result,
    automationEnabled: (doc.buses ?? []).some(bus => customAux(bus) && (bus.automation || doc.tracks.some(t => t.automation))) ||
      tracks.some(track => Object.keys(track.automation ?? {}).length > 0) ||
      decodedFolders.some(folder => Object.keys(folder.automation ?? {}).length > 0) ||
      Boolean(result.busAutomation || result.masterAutomation),
    folders: decodedFolders,
    tracks,
  };
}

function equal(a, b){
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key]));
}

function applyChanges(original, before, after){
  const result = { ...original };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])){
    if (equal(before[key], after[key])) continue;
    if (Object.hasOwn(after, key)) result[key] = after[key];
    else delete result[key];
  }
  return result;
}

/**
 * Default conversion caps the arrangement at 256 steps for the V1 browser.
 * Use { clampToLegacyMaxSteps: false } as the second argument (or as the third
 * with explicit extras) to retain longer arrangements for other consumers.
 * resolveAudioAsset(asset, id) may supply raw base64 for external audio assets.
 * V1 sample tracks use a single asset, and V1 MIDI meters and chord events use
 * the legacy four-beat grid. Keep the V2 document for finer arrangement edits.
 */
export function migrateV2ToV1(doc, v1Extras = null, options = {}){
  validateProjectV2(doc);
  const extras = v1Extras?.baseline ? v1Extras : savedExtras.get(doc);
  const clampToLegacyMaxSteps = v1Extras?.clampToLegacyMaxSteps ?? options.clampToLegacyMaxSteps ?? true;
  const fullSteps = options.renderSteps ?? doc.transport.totalBars * DEFAULT_STEPS;
  const steps = clampToLegacyMaxSteps ? Math.min(fullSteps, LEGACY_V1_MAX_STEPS) : fullSteps;
  const resolveAudioAsset = v1Extras?.resolveAudioAsset ?? options.resolveAudioAsset;
  if (!extras) return decode(doc, steps, resolveAudioAsset);
  const original = structuredClone(extras.original);
  if (steps === fullSteps && equal(doc, extras.baseline)) return original;
  const output = decode(doc, steps, resolveAudioAsset);
  const baselineSteps = extras.baseline.transport.totalBars * DEFAULT_STEPS;
  const before = decode(extras.baseline, baselineSteps, resolveAudioAsset);
  const result = applyChanges(original, before, output);
  if (original.tracks){
    const indexes = new Map(extras.baseline.tracks.map(({ id }, index) => [id, index]));
    result.tracks = output.tracks.map((track, index) => {
      const prior = indexes.get(doc.tracks[index].id);
      return prior === undefined ? track : applyChanges(original.tracks[prior], before.tracks[prior], track);
    });
  }
  if (steps !== fullSteps){
    // V1-only arrangement state may reference bars or ticks beyond the capped timeline.
    for (const key of ['loop', 'sectionLoop', 'scenes', 'lyrics', 'comments', 'audioRecording', 'audioRecordingTrack']){
      delete result[key];
    }
  }
  return result;
}
