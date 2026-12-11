import {
  CHORD_TYPES, DEFAULT_DRUM_CHANCE, DEFAULT_HARMONY, DEFAULT_STEPS, DEFAULT_VELOCITY, DRUMS,
  INSTRUMENT_CONTROLS, INSTRUMENT_DEFAULTS, INSTRUMENT_PRESETS, MAX_HAT_HITS, MAX_STEPS, MAX_TICKS,
  QUALITY_DEFAULTS, SCALES, TICKS_PER_BAR, TICKS_PER_STEP, TRACK_NAMES,
  WIND_CONTROLS, WIND_DEFAULTS, WIND_PRESETS, normalizeEq,
} from './constants.js';
import {
  PROJECT_V2_SCHEMA, createEmptyProjectV2, dbToLinear, linearToDb, validateProjectV2,
} from './schema-v2.js';
import { tempoTick, v1TickToV2, v2TickToV1 } from './timeline.js';

const DRUM_PITCHES = { kick: 36, snare: 38, hihat: 42, clap: 39, tom: 45 };
const DRUM_KIT_PATCHES = ['standard', 'electronic', 'live'];
const WAVES = ['sawtooth', 'square', 'triangle', 'sine'];
const BAR_TICKS = v1TickToV2(TICKS_PER_BAR);
const AUX_IDS = { reverb: 'aux-reverb', delay: 'aux-delay' };
const MIX_LANES = { vol: 'gainDb', pan: 'pan', reverbSend: 'reverbSend', delaySend: 'delaySend' };
const CHORD_QUALITIES = {
  maj: 'major', m: 'minor', '7': 'dominant7', maj7: 'major7', m7: 'minor7', dim: 'diminished',
};
// Defaults and limits of the corresponding controls in the V1 loader.
const INSERT_CONTROLS = {
  distortion: { drive: [12, 0, 36, 1], tone: [5000, 300, 12000, 100] },
  bitcrusher: { bits: [8, 2, 16, 1], reduction: [4, 1, 32, 1] },
  phaser: { rate: [0.5, 0.1, 5, 0.1], depth: [70, 0, 100, 1], feedback: [25, 0, 80, 1] },
};
const MULTIBAND_CONTROLS = {
  threshold: [-18, -60, 0], ratio: [2, 1, 20], attack: [10, 0, 500],
  release: [150, 10, 1000], makeup: [0, -12, 24],
};
const MAXIMIZER_DEFAULTS = { enabled: false, threshold: -4, ceiling: -1, release: 100 };
const WET_DEFAULTS = {
  reverb: { enabled: false, mix: 0.25, preset: 'hall' },
  delay: { enabled: false, mix: 0.2, division: 'quarter', timeSeconds: 0.28, feedback: 0.35, cutoffHz: 3200 },
};
// An empty V2 audio track has no source. V1 requires audio data on every sample track.
const SILENT_WAV = 'UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';
const extrasByProject = new WeakMap();

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const legacyNumber = (value, fallback, min, max) => Number.isFinite(value) ? clamp(value, min, max) : fallback;
const legacyGain = db => Math.min(1, dbToLinear(db));
const compareTicks = (a, b) => a.tick - b.tick;
const compareBars = (a, b) => a.bar - b.bar;
const tickToBar = tick => Math.floor(tick / BAR_TICKS) + 1;
function legacyName(name, fallback) {
  const limited = name.slice(0, 80);
  return limited.trim() ? limited : fallback;
}
const barEntries = (entries = {}) => Object.entries(entries).map(([bar, entry]) => ({ ...entry, bar: Number(bar) }))
  .sort(compareBars);

export function isProjectV2(data) {
  return data?.schema === PROJECT_V2_SCHEMA;
}

function mixerToV2(source, gain = 1) {
  return {
    gainDb: linearToDb(source.vol ?? gain), pan: source.pan ?? 0,
    mute: source.mute ?? false, solo: source.solo ?? false,
  };
}

function mixerToV1(source) {
  return { vol: legacyGain(source.gainDb), pan: source.pan, mute: source.mute ?? false, solo: source.solo ?? false };
}

function qualityToV2(quality) {
  const { oversample, saturation, warmth, imager, width } = { ...QUALITY_DEFAULTS, ...quality };
  return { oversample, saturation: { enabled: saturation, warmth }, imager: { enabled: imager, widthPct: width } };
}

function qualityToV1(quality) {
  return {
    oversample: quality?.oversample ?? QUALITY_DEFAULTS.oversample,
    saturation: quality?.saturation?.enabled ?? QUALITY_DEFAULTS.saturation,
    warmth: quality?.saturation?.warmth ?? QUALITY_DEFAULTS.warmth,
    imager: quality?.imager?.enabled ?? QUALITY_DEFAULTS.imager,
    width: quality?.imager?.widthPct ?? QUALITY_DEFAULTS.width,
  };
}

function multibandSettings(settings) {
  const lowHz = legacyNumber(settings?.lowHz, 200, 20, 2000);
  const highHz = legacyNumber(settings?.highHz, 2500, 200, 16000);
  return {
    enabled: settings?.enabled === true, lowHz, highHz: highHz > lowHz ? highHz : 2500,
    bands: [0, 1, 2].map(index => Object.fromEntries(
      Object.entries(MULTIBAND_CONTROLS).map(([key, [fallback, min, max]]) =>
        [key, legacyNumber(settings?.bands?.[index]?.[key], fallback, min, max)]),
    )),
  };
}

function masterToV2(v1) {
  const master = { gainDb: linearToDb(v1.master ?? 0.8), quality: qualityToV2(v1.quality) };
  if (v1.mastering) {
    const { enabled, threshold, ceiling, release } = { ...MAXIMIZER_DEFAULTS, ...v1.mastering.maximizer };
    master.multiband = multibandSettings(v1.mastering.multiband);
    master.maximizer = { enabled, thresholdDb: threshold, ceilingDbtp: Math.max(-6, ceiling), releaseMs: release };
  }
  return master;
}

function tempoToV2(v1) {
  const map = (v1.tempoMap ?? []).map(point => ({
    tick: v1TickToV2(tempoTick(point)), bpm: point.bpm, curve: point.curve,
  })).sort(compareTicks);
  const firstOverride = map[0]?.tick ?? Infinity;
  const midi = (v1.midiTempos ?? []).map(({ tick, us }) => ({
    tick: v1TickToV2(tick), bpm: clamp(60000000 / us, 4, 1000), curve: 'step',
  })).filter(point => point.tick < firstOverride);
  return [...new Map([...midi, ...map].map(point => [point.tick, point])).values()].sort(compareTicks);
}

function metersToV2(meters = []) {
  let bar = 1, previousTick = 0, ticksPerBar = TICKS_PER_BAR;
  const signatures = new Map();
  for (const { tick, numerator, denominator } of meters) {
    if (tick > previousTick) bar += Math.max(1, Math.round((tick - previousTick) / ticksPerBar));
    signatures.set(bar, { bar, numerator: Math.min(32, numerator), denominator: Math.min(32, denominator) });
    previousTick = tick;
    ticksPerBar = TICKS_PER_BAR * numerator / denominator;
  }
  return [...signatures.values()];
}

function harmonyToV2(v1) {
  const { root, scale } = { ...DEFAULT_HARMONY, ...v1.harmony };
  const initialKey = { root, scale };
  const keyChanges = barEntries(v1.modulationTrack);
  return {
    initialKey,
    modulations: keyChanges.flatMap(({ bar, root, scale }) => {
      const key = scale === 'base' ? initialKey : { root, scale };
      return key.scale === 'off' ? [] : [{ bar, ...key }];
    }),
    chords: barEntries(v1.chordTrack).map(({ bar, root, type, degree }) => {
      const key = keyChanges.findLast(point => point.bar <= bar);
      if (degree !== undefined && key && key.scale !== 'base') {
        const intervals = SCALES[key.scale];
        const first = intervals[degree];
        const third = intervals[(degree + 2) % 7] + (degree + 2 >= 7 ? 12 : 0);
        const fifth = intervals[(degree + 4) % 7] + (degree + 4 >= 7 ? 12 : 0);
        root = (key.root + first) % 12;
        type = fifth - first === 6 ? 'diminished' : third - first === 3 ? 'minor' : 'major';
      }
      return { tick: (bar - 1) * BAR_TICKS, duration: BAR_TICKS, root, quality: type };
    }),
  };
}

function auxiliaryBuses(v1, tracks) {
  const reverb = { ...WET_DEFAULTS.reverb, enabled: v1.reverbEnabled ?? false,
    mix: v1.reverbMix ?? WET_DEFAULTS.reverb.mix, preset: v1.reverbPreset ?? 'hall' };
  const delay = {
    enabled: v1.delayEnabled ?? (v1.delayMix > 0), mix: v1.delayMix ?? WET_DEFAULTS.delay.mix,
    division: v1.delayDivision ?? (v1.delayTime === undefined ? 'quarter' : 'legacy'),
    timeSeconds: v1.delayTime ?? WET_DEFAULTS.delay.timeSeconds,
    feedback: v1.delayFeedback ?? WET_DEFAULTS.delay.feedback, cutoffHz: v1.delayCutoff ?? WET_DEFAULTS.delay.cutoffHz,
  };
  return Object.entries({ reverb, delay }).flatMap(([type, { enabled, mix, preset, ...params }]) => {
    if (!enabled && !Object.keys(v1).some(key => key.startsWith(type)) &&
        !tracks.some(track => track[`${type}Send`] !== undefined)) return [];
    return [{
      id: AUX_IDS[type], kind: 'aux', name: type === 'reverb' ? 'Reverb' : 'Delay',
      gainDb: linearToDb(mix), pan: 0,
      inserts: [{ id: type, type, enabled, ...(preset && { preset }), params }],
    }];
  });
}

function addAudioAsset(project, sample, id) {
  if (!sample?.data) return undefined;
  const uri = sample.data.startsWith('data:') ? sample.data : `data:application/octet-stream;base64,${sample.data}`;
  project.assets[id] = { kind: 'audio', uri };
  return id;
}

function trackInstrument(track, project, id) {
  const tone = track.instrumentTone ?? track.windTone;
  const { preset, ...toneParams } = tone ?? {};
  if (track.type === 'drum') return { patchId: track.drumKit?.preset ?? 'standard-drums' };
  if (track.type === 'sample' || track.type === 'sampler') {
    const zone = track.keymap?.[0];
    const assetId = addAudioAsset(project, track.sample ?? zone?.sample, `${id}-audio`);
    return {
      patchId: track.type === 'sample' ? 'audio-sample' : 'sampler',
      ...(assetId && { assetId }),
      ...(zone && { params: { low: zone.low, high: zone.high, stretch: zone.stretch ?? 1, pitch: zone.pitch ?? 0 } }),
    };
  }
  const waveform = track.waveform ?? 'sawtooth';
  return {
    patchId: preset ?? track.windPreset ?? (track.type === 'bass' ? 'synth-bass' : `basic-${waveform}`),
    params: {
      ...Object.fromEntries(Object.entries(toneParams).filter(([key]) =>
        Object.hasOwn(INSTRUMENT_CONTROLS, key) || Object.hasOwn(WIND_CONTROLS, key) || key === 'layerWaveform')),
      ...(track.type === 'synth' && { waveform, octave: track.octave ?? 0 }),
      velocityCutoff: track.velocityCutoff ?? 0, velocityAttack: track.velocityAttack ?? 0,
    },
  };
}

function noteEvents(track, tickScale, id) {
  const note = (tick, pitch, velocity, duration) => ({
    tick: v1TickToV2(tick * tickScale), duration: Math.max(1, v1TickToV2(duration)), pitch, velocity,
  });
  let notes;
  if (track.type === 'drum') {
    notes = DRUMS.flatMap(({ id }) => {
      const part = track.parts?.find(part => part.id === id);
      if (!part) return [];
      const positions = new Set(part.fractionalHits ?? []);
      part.steps?.forEach((on, tick) => { if (on) positions.add(tick); });
      return [...positions].map(tick => {
        const settings = part.stepSettings?.[tick];
        return {
          ...note(tick, DRUM_PITCHES[id], part.velocities?.[tick] ?? DEFAULT_VELOCITY, TICKS_PER_STEP),
          ...(settings?.chance !== undefined && { probability: settings.chance }),
          // A roll subdivides the note duration into equally spaced strikes.
          ...(settings?.roll > 1 && { articulation: `roll:${settings.roll}` }),
        };
      });
    });
  } else if (track.type === 'sample') {
    notes = Object.entries(track.hits ?? {}).map(([tick, velocity]) => note(Number(tick), 60, velocity, TICKS_PER_STEP));
  } else {
    const entries = Array.isArray(track.notes)
      ? track.notes.map(key => [key, track.velocities?.[key] ?? DEFAULT_VELOCITY])
      : Object.entries(track.notes ?? {});
    notes = entries.map(([key, velocity]) => {
      const [pitch, tick] = key.split(':').map(Number);
      return note(tick, pitch, velocity, (track.noteLengths?.[key] ?? TICKS_PER_STEP / tickScale) * tickScale);
    });
  }
  return notes.sort(compareTicks).map((entry, index) => ({ id: `${id}-note-${index + 1}`, ...entry }));
}

function lanesToV2(lanes, midi = false) {
  return Object.fromEntries(Object.entries(lanes ?? {}).map(([key, lane]) => {
    const points = midi ? lane.points : lane;
    return [midi ? key : MIX_LANES[key] ?? key, { points: points.map(point => {
      const interp = midi ? lane.interpolation : point.interpolation;
      return {
        tick: v1TickToV2(point.tick), value: !midi && key === 'vol' ? linearToDb(point.value) : point.value,
        interp: interp === 'curve' ? 'bezier' : interp ?? 'linear',
      };
    }) }];
  }));
}

function trackToV2(track, project, ids, index, tickScale, clipTicks) {
  const { type } = track;
  if (!Object.hasOwn(TRACK_NAMES, type)) throw new Error(`Unsupported V1 track type: ${type}`);
  const id = ids[index];
  const instrument = trackInstrument(track, project, id);
  const channel = mixerToV2(track, type === 'synth' ? 0.7 : type === 'bass' ? 0.6 : 1);
  const eq = normalizeEq(track.eq);
  channel.eq = {
    enabled: eq.enabled, bands: eq.bands.map(({ type, frequency, q, gain }) => ({ type, freqHz: frequency, q, gainDb: gain })),
  };
  channel.sends = Object.entries(AUX_IDS).flatMap(([type, busId]) => {
    const gain = track[`${type}Send`];
    return gain === undefined ? [] : [{ busId, gainDb: linearToDb(gain) }];
  });
  if (track.inserts) {
    channel.inserts = Object.entries(track.inserts).map(([type, { enabled, ...params }]) => ({
      id: `${id}-${type}`, type, enabled, params,
    }));
  }
  if (track.sidechain) {
    const { enabled, trigger, depth, release } = track.sidechain;
    channel.sidechain = { enabled, sourceTrackId: ids[trigger], depthPct: depth, releaseMs: release };
  }
  const clip = {
    id: `${id}-clip`, startTick: 0, durationTicks: clipTicks, notes: noteEvents(track, tickScale, id),
    ...(track.midiAutomation && { controllers: lanesToV2(track.midiAutomation, true) }),
    ...(type === 'sample' && instrument.assetId && { audioAssetId: instrument.assetId }),
  };
  return {
    id, name: track.name ?? TRACK_NAMES[type], kind: type === 'drum' ? 'drum' : type === 'sample' ? 'audio' : 'instrument',
    ...(type === 'bass' && { role: 'bass' }),
    outputBusId: track.folderId === undefined ? 'master' : `group-${track.folderId}`,
    channel, instrument, clips: [clip], ...(track.automation && { automation: lanesToV2(track.automation) }),
  };
}

export function migrateV1ToV2(v1, { preserveV1Extras = false } = {}) {
  if (!v1 || typeof v1 !== 'object' || Array.isArray(v1) || isProjectV2(v1)) {
    throw new Error('Expected a V1 project object');
  }
  const stepCount = v1.stepCount ?? DEFAULT_STEPS;
  const totalBars = Math.max(1, Math.ceil(stepCount / DEFAULT_STEPS));
  const project = createEmptyProjectV2({ title: v1.title ?? v1.name, initialBpm: v1.bpm, totalBars });
  if (v1.id !== undefined) project.meta.id = String(v1.id);
  const storedTracks = v1.tracks ?? [
    ...(v1.drums ? [{ type: 'drum', parts: v1.drums }] : []),
    ...(v1.synth ? [{ ...v1.synth, type: 'synth' }] : []),
    ...(v1.bass ? [{ ...v1.bass, type: 'bass' }] : []),
  ];
  // Old single-pattern saves used step indices and had no ticksPerStep marker.
  const tickScale = !v1.tracks && v1.ticksPerStep === undefined ? TICKS_PER_STEP : 1;
  const tracks = storedTracks.map(track => track.delaySend === undefined && v1.delayDivision === undefined &&
    v1.delayTime !== undefined ? { ...track, delaySend: 1 } : track);
  const ids = tracks.map((_, index) => `track-${index + 1}`);
  const timeSignatures = metersToV2(v1.midiMeters);
  const initial = timeSignatures[0];
  Object.assign(project.transport, {
    tempoMap: tempoToV2(v1), timeSignatures,
    ...(initial?.bar === 1 && { initialTimeSignature: [initial.numerator, initial.denominator] }),
    ...(v1.swing !== undefined && { swing: v1.swing }),
  });
  project.harmony = harmonyToV2(v1);
  project.sections = (v1.sections ?? []).map(({ id, name, startBar, endBar, color }, index) => ({
    id: id === undefined ? `section-${index + 1}` : String(id), name, startBar, endBar,
    ...(color !== undefined && { color }),
  }));
  project.buses = [
    ...(v1.folders ?? []).map(folder => ({
      id: `group-${folder.id}`, kind: 'group', name: folder.name, ...mixerToV2(folder),
    })),
    ...auxiliaryBuses(v1, tracks),
  ];
  project.tracks = tracks.map((track, index) => trackToV2(track, project, ids, index, tickScale, totalBars * BAR_TICKS));
  project.master = masterToV2(v1);
  if (v1.mastering?.targetLufs !== undefined) project.meta.mixTarget = { targetLufs: v1.mastering.targetLufs };
  validateProjectV2(project);
  if (preserveV1Extras) extrasByProject.set(project, { original: structuredClone(v1), baseline: structuredClone(project) });
  return project;
}

function tempoToV1(transport, bars, endTick) {
  const points = [...new Map((transport.tempoMap ?? []).filter(point => point.tick < endTick)
    .map(point => [point.tick, point])).values()].sort(compareTicks);
  // V1 can ramp from bar markers. MIDI tempos cover the prefix that contains
  // off-grid markers, which V1 can play back as step changes.
  const split = points.findLastIndex(point => point.tick % BAR_TICKS !== 0 || tickToBar(point.tick) > bars) + 1;
  const tempoMap = points.slice(split).map(({ tick, bpm, curve }) => ({ bar: tickToBar(tick), bpm, curve }));
  const midi = points.slice(0, split);
  if (midi.length && midi[0].tick !== 0) midi.unshift({ tick: 0, bpm: transport.initialBpm });
  if (!midi.length && !Number.isInteger(transport.initialBpm) && tempoMap[0]?.bar !== 1) {
    tempoMap.unshift({ bar: 1, bpm: transport.initialBpm, curve: 'step' });
  }
  return {
    tempoMap,
    ...(midi.length && { midiTempos: midi.map(({ tick, bpm }) => ({ tick: v2TickToV1(tick), us: Math.round(60000000 / bpm) })) }),
  };
}

function metersToV1(transport, endTick) {
  const [numerator, denominator] = transport.initialTimeSignature;
  const changes = new Map([[1, { bar: 1, numerator, denominator }]]);
  for (const change of transport.timeSignatures ?? []) changes.set(change.bar, change);
  let previousBar = 1, ticksPerBar = TICKS_PER_BAR, tick = 0;
  const meters = [...changes.values()].sort(compareBars).map(change => {
    tick += (change.bar - previousBar) * ticksPerBar;
    previousBar = change.bar;
    ticksPerBar = TICKS_PER_BAR * change.numerator / change.denominator;
    return { tick, numerator: change.numerator, denominator: change.denominator };
  }).filter(point => point.tick < endTick);
  if (transport.timeSignatures?.length || numerator !== 4 || denominator !== 4) return { midiMeters: meters };
  return {};
}

function harmonyToV1(harmony, bars) {
  const modulations = (harmony.modulations ?? []).filter(point => point.bar <= bars);
  const chords = [...(harmony.chords ?? [])].sort(compareTicks).filter(point => tickToBar(point.tick) <= bars);
  return {
    harmony: { ...DEFAULT_HARMONY, ...harmony.initialKey },
    modulationTrack: Object.fromEntries(modulations.map(({ bar, root, scale }) => [bar, { root, scale }])),
    chordTrack: Object.fromEntries(chords.map(({ tick, root, quality }) => {
      const type = Object.hasOwn(CHORD_TYPES, quality) ? quality :
        Object.hasOwn(CHORD_QUALITIES, quality) ? CHORD_QUALITIES[quality] : 'major';
      return [tickToBar(tick), { root, type }];
    })),
  };
}

function auxiliaryMix(buses) {
  const aux = {};
  for (const [type, id] of Object.entries(AUX_IDS)) {
    const bus = buses.find(bus => bus.kind === 'aux' && (bus.id === id || bus.inserts?.some(effect => effect.type === type)));
    if (!bus) continue;
    const effect = bus.inserts?.find(effect => effect.type === type);
    aux[type] = { ...WET_DEFAULTS[type], ...effect?.params, id: bus.id, mix: legacyGain(bus.gainDb),
      enabled: !bus.mute && (effect?.enabled ?? false), preset: effect?.preset ?? WET_DEFAULTS[type].preset };
  }
  return aux;
}

function insertsToV1(inserts) {
  return Object.fromEntries(Object.entries(INSERT_CONTROLS).map(([type, controls]) => {
    const insert = inserts.find(insert => insert.type === type);
    const params = Object.entries(controls).map(([key, [fallback, min, max, step]]) => {
      const value = insert?.params?.[key];
      const adjusted = legacyNumber(value, fallback, min, max);
      return [key, Math.round(adjusted / step) * step];
    });
    return [type, { enabled: insert?.enabled ?? false, ...Object.fromEntries(params) }];
  }));
}

function audioSample(assets, id, name) {
  if (id === undefined) return { name, data: SILENT_WAV };
  const uri = Object.hasOwn(assets, id) ? assets[id].uri : undefined;
  const data = /^data:[^,]*;base64,([A-Za-z0-9+/]+={0,2})$/i.exec(uri)?.[1];
  if (!data) throw new Error(`V1 audio asset "${id}" requires a base64 data URL`);
  return { name, data };
}

function instrumentToV1(track, assets, name) {
  const { patchId, assetId, params = {} } = track.instrument;
  if (track.kind === 'drum') {
    return { type: 'drum', ...(DRUM_KIT_PATCHES.includes(patchId) && { drumKit: { preset: patchId, samples: {} } }) };
  }
  if (track.kind === 'audio') {
    const clipAssets = new Set(track.clips.map(clip => clip.audioAssetId).filter(id => id !== undefined));
    if (clipAssets.size > 1) throw new Error(`V1 sample track "${track.id}" requires a single audio asset`);
    const [clipAsset] = clipAssets;
    return { type: 'sample', sample: audioSample(assets, clipAsset ?? assetId, name) };
  }
  if (patchId === 'sampler') {
    const low = Number.isInteger(params.low) ? clamp(params.low, 0, 127) : 0;
    const high = Number.isInteger(params.high) ? clamp(params.high, low, 127) : 127;
    const sample = assetId === undefined ? [] : [{ name, low, high, sample: audioSample(assets, assetId, name),
      stretch: Number.isFinite(params.stretch) ? clamp(params.stretch, 0.5, 2) : 1,
      pitch: Number.isInteger(params.pitch) ? clamp(params.pitch, -24, 24) : 0 }];
    return { type: 'sampler', keymap: sample };
  }
  const velocities = Object.fromEntries(['velocityCutoff', 'velocityAttack'].map(key =>
    [key, Number.isFinite(params[key]) ? clamp(params[key], 0, 1) : 0]));
  if (patchId === 'synth-bass' || track.role === 'bass') return { type: 'bass', ...velocities };
  const waveform = params.waveform ?? (patchId.startsWith('basic-') ? patchId.slice(6) : undefined);
  const synth = {
    type: 'synth', ...velocities,
    waveform: WAVES.includes(waveform) ? waveform : 'sawtooth',
    octave: [-1, 0, 1].includes(params.octave) ? params.octave : 0,
  };
  if (Object.hasOwn(INSTRUMENT_PRESETS, patchId)) {
    const defaults = { ...INSTRUMENT_DEFAULTS, ...INSTRUMENT_PRESETS[patchId].tone };
    synth.instrumentTone = { preset: patchId, ...legacyTone(params, INSTRUMENT_CONTROLS, defaults) };
  } else if (Object.hasOwn(WIND_PRESETS, patchId)) {
    const defaults = { ...WIND_DEFAULTS, ...WIND_PRESETS[patchId].tone };
    synth.windTone = { preset: patchId, ...legacyTone(params, WIND_CONTROLS, defaults),
      layerWaveform: WAVES.includes(params.layerWaveform) ? params.layerWaveform : defaults.layerWaveform };
  }
  return synth;
}

function legacyTone(params, controls, defaults) {
  return Object.fromEntries(Object.entries(controls).map(([key, { min, max }]) =>
    [key, Number.isFinite(params[key]) ? clamp(params[key], min, max) : defaults[key]]));
}

function drumPartsToV1(notes, positions) {
  return DRUMS.map(({ id }) => {
    const part = { id, steps: new Array(positions).fill(false), fractionalHits: [],
      velocities: {}, stepSettings: {}, vol: 0.9, pan: 0, mute: false, solo: false };
    const hits = new Map(notes.filter(note => note.pitch === DRUM_PITCHES[id]).map(note => [note.tick, note]));
    for (const [tick, note] of hits) {
      if (Number.isInteger(tick)) part.steps[tick] = true;
      else part.fractionalHits.push(tick);
      if (note.velocity !== DEFAULT_VELOCITY) part.velocities[tick] = note.velocity;
      const chance = Math.round(note.probability ?? DEFAULT_DRUM_CHANCE);
      const roll = id === 'hihat' ? clamp(Number(/^roll:(\d+)$/.exec(note.articulation)?.[1] ?? 1), 1, MAX_HAT_HITS) : 1;
      if (chance !== DEFAULT_DRUM_CHANCE || roll !== 1) part.stepSettings[tick] = { chance, roll };
    }
    return part;
  });
}

function trackEventsToV1(track, type, positions) {
  const notes = track.clips.flatMap(clip => (clip.notes ?? []).map(note => ({
    ...note, tick: v2TickToV1(clip.startTick + note.tick),
  }))).filter(note => note.tick < positions).sort(compareTicks);
  if (type === 'drum') return { parts: drumPartsToV1(notes, positions) };
  if (type === 'sample') {
    const hits = Object.fromEntries(notes.map(({ tick, velocity }) => [tick, velocity]));
    for (const clip of track.clips) {
      const start = v2TickToV1(clip.startTick);
      if (clip.audioAssetId && !clip.notes && start < positions) hits[start] = DEFAULT_VELOCITY;
    }
    return { hits };
  }
  const velocities = {}, noteLengths = {}, keys = new Set();
  for (const { tick, pitch, velocity, duration } of notes) {
    const key = `${pitch}:${tick}`;
    keys.add(key);
    if (velocity === DEFAULT_VELOCITY) delete velocities[key];
    else velocities[key] = velocity;
    noteLengths[key] = clamp(v2TickToV1(duration), 0.025, positions);
  }
  return { notes: [...keys], velocities, ...(Object.keys(noteLengths).length && { noteLengths }) };
}

function midiLanesToV1(clips, positions) {
  const lanes = new Map();
  for (const { startTick, controllers } of clips) {
    for (const [key, lane] of Object.entries(controllers ?? {})) {
      if (key !== 'pitch' && !/^cc(?:[0-9]|[1-9][0-9]|1[01][0-9]|12[0-7])$/.test(key)) continue;
      if (!lanes.has(key)) lanes.set(key, new Map());
      for (const point of lane.points) {
        const tick = v2TickToV1(startTick + point.tick);
        if (tick >= positions) continue;
        const value = clamp(Math.round(point.value), 0, key === 'pitch' ? 16383 : 127);
        lanes.get(key).set(tick, { tick, value, interp: point.interp });
      }
    }
  }
  return Object.fromEntries([...lanes].filter(([, points]) => points.size).map(([key, values]) => {
    const points = [...values.values()].sort(compareTicks);
    const interp = points[0].interp ?? 'linear';
    return [key, { interpolation: interp === 'bezier' ? 'curve' : interp, points: points.map(({ tick, value }) => ({ tick, value })) }];
  }));
}

function mixLanesToV1(automation, positions) {
  const result = {};
  for (const [key, lane] of Object.entries(MIX_LANES)) {
    const points = new Map();
    for (const point of (automation?.[lane] ?? automation?.[key])?.points ?? []) {
      const tick = Math.round(v2TickToV1(point.tick));
      if (tick >= positions) continue;
      const value = key === 'vol' && automation.gainDb ? legacyGain(point.value) :
        clamp(point.value, key === 'pan' ? -1 : 0, 1);
      const curve = point.interp === 'bezier';
      points.set(tick, {
        tick, value, interpolation: curve ? 'bezier' : 'linear',
        ...(curve && { handles: [{ time: 0, value }, { time: 1, value }] }),
      });
    }
    if (points.size) result[key] = [...points.values()].sort(compareTicks);
  }
  return result;
}

function projectToLegacy(v2, clampToLegacyMaxSteps) {
  const { transport, harmony, master, tracks, buses = [], assets = {} } = v2;
  const maxSteps = transport.totalBars * DEFAULT_STEPS;
  const stepCount = clampToLegacyMaxSteps ? Math.min(MAX_STEPS, maxSteps) : maxSteps;
  const bars = stepCount / DEFAULT_STEPS;
  // Legacy saves can contain notes outside the current loop, up to MAX_TICKS.
  const positions = Math.max(MAX_TICKS, stepCount * TICKS_PER_STEP);
  const folders = new Map();
  const usedIds = new Set(buses.filter(bus => bus.kind === 'group' && /^group-\d+$/.test(bus.id))
    .map(bus => Number(bus.id.slice(6))).filter(id => id > 0 && Number.isSafeInteger(id)));
  let nextId = 1;
  for (const bus of buses) {
    if (bus.kind !== 'group') continue;
    let id = /^group-\d+$/.test(bus.id) ? Number(bus.id.slice(6)) : undefined;
    if (!usedIds.has(id) || [...folders.values()].some(folder => folder.id === id)) {
      while (usedIds.has(nextId)) nextId++;
      id = nextId++;
    }
    folders.set(bus.id, { id, name: legacyName(bus.name, 'Group'), collapsed: false, ...mixerToV1(bus) });
  }
  const aux = auxiliaryMix(buses);
  const project = {
    stepCount, ticksPerStep: TICKS_PER_STEP, title: v2.meta.title, bpm: Math.round(transport.initialBpm),
    swing: transport.swing ?? 0.15, master: legacyGain(master.gainDb), quality: qualityToV1(master.quality),
    ...tempoToV1(transport, bars, v1TickToV2(positions)), ...metersToV1(transport, positions), ...harmonyToV1(harmony, bars),
    folders: [...folders.values()],
    sections: (v2.sections ?? []).filter(section => section.startBar <= bars && section.startBar <= section.endBar)
      .map(({ name, startBar, endBar, color }) => ({
        name: legacyName(name, 'Section'), startBar, endBar: Math.min(endBar, bars),
        color: /^#[0-9a-f]{6}$/i.test(color) ? color : '#808080',
      })),
  };
  const targetLufs = v2.meta.mixTarget?.targetLufs;
  if (master.multiband || master.maximizer || targetLufs !== undefined) {
    const maximizer = master.maximizer ?? {};
    project.mastering = {
      multiband: multibandSettings(master.multiband),
      maximizer: {
        enabled: maximizer.enabled ?? MAXIMIZER_DEFAULTS.enabled,
        threshold: Math.max(-30, maximizer.thresholdDb ?? MAXIMIZER_DEFAULTS.threshold),
        ceiling: maximizer.ceilingDbtp ?? MAXIMIZER_DEFAULTS.ceiling,
        release: maximizer.releaseMs ?? MAXIMIZER_DEFAULTS.release,
      },
      ...(targetLufs !== undefined && { targetLufs }),
    };
  }
  for (const [type, bus] of Object.entries(aux)) {
    project[`${type}Enabled`] = bus.enabled;
    project[`${type}Mix`] = bus.mix;
    if (type === 'reverb') {
      project.reverbPreset = ['hall', 'room', 'plate'].includes(bus.preset) ? bus.preset : 'hall';
    } else {
      const defaults = WET_DEFAULTS.delay;
      project.delayDivision = ['quarter', 'dottedEighth', 'eighth', 'tripletEighth', 'half', 'legacy'].includes(bus.division)
        ? bus.division : defaults.division;
      project.delayTime = legacyNumber(bus.timeSeconds, defaults.timeSeconds, 0.05, 0.8);
      project.delayFeedback = legacyNumber(bus.feedback, defaults.feedback, 0, 0.85);
      project.delayCutoff = legacyNumber(bus.cutoffHz, defaults.cutoffHz, 200, 16000);
    }
  }
  project.tracks = tracks.map((track, index) => {
    const { channel } = track;
    const name = legacyName(track.name, 'Track');
    const instrument = instrumentToV1(track, assets, name);
    const folderId = folders.get(track.outputBusId)?.id;
    const automation = mixLanesToV1(track.automation, positions);
    const midi = midiLanesToV1(track.clips, positions);
    const legacy = {
      name, ...instrument, ...mixerToV1(channel), ...trackEventsToV1(track, instrument.type, positions),
      ...(folderId !== undefined && { folderId }), ...(Object.keys(automation).length && { automation }),
      ...(['synth', 'bass', 'sampler'].includes(instrument.type) && Object.keys(midi).length && { midiAutomation: midi }),
    };
    if (channel.eq) {
      legacy.eq = { enabled: channel.eq.enabled, bands: channel.eq.bands.map(({ type, freqHz, q, gainDb }) => ({
        type, frequency: freqHz, q: Math.min(18, q), gain: gainDb,
      })) };
    }
    if (channel.inserts?.length) legacy.inserts = insertsToV1(channel.inserts);
    for (const [type, bus] of Object.entries(aux)) {
      const send = channel.sends?.find(send => send.busId === bus.id);
      if (send) legacy[`${type}Send`] = legacyGain(send.gainDb);
    }
    const duck = channel.sidechain;
    const trigger = tracks.findIndex(source => source.id === duck?.sourceTrackId);
    if (trigger >= 0 && trigger !== index && ['audio', 'drum'].includes(tracks[trigger].kind)) {
      legacy.sidechain = {
        enabled: duck.enabled ?? false, trigger,
        depth: Math.round(duck.depthPct ?? 55), release: Math.round(duck.releaseMs ?? 180),
      };
    }
    return legacy;
  });
  return project;
}

function sameValue(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' ||
      Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && sameValue(left[key], right[key]));
}

// Apply edits to the original V1 shape only where the reverse projection changed.
// This also preserves timing below the V2 quantization grid and legacy defaults.
function restoreFields(original, before, after) {
  const restored = { ...original };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (sameValue(before[key], after[key])) continue;
    if (Object.hasOwn(after, key)) restored[key] = after[key];
    else delete restored[key];
  }
  return restored;
}

function restoreTrack(original, before, after) {
  if (!original || before.type !== after.type) return after;
  const restored = restoreFields(original, before, after);
  if (after.parts && original.parts) {
    restored.parts = sameValue(before.parts, after.parts) ? original.parts : after.parts.map((part, index) => {
      const saved = original.parts.find(saved => saved.id === part.id);
      return restoreFields(saved ?? part, before.parts[index], part);
    });
  }
  if (original.notes && !Array.isArray(original.notes) &&
      ['notes', 'velocities', 'noteLengths'].some(key => !sameValue(before[key], after[key]))) {
    restored.notes = Object.fromEntries(after.notes.map(key => [key, after.velocities[key] ?? DEFAULT_VELOCITY]));
    if (after.noteLengths) restored.noteLengths = after.noteLengths;
    else delete restored.noteLengths;
    delete restored.velocities;
  }
  return restored;
}

/**
 * Get the sidecar for a project created with preserveV1Extras. It may be stored
 * separately and then supplied to migrateV2ToV1 after a JSON round trip.
 */
export function getV1Extras(v2Project) {
  return structuredClone(extrasByProject.get(v2Project) ?? null);
}

/**
 * Return a V1 save. The default limits the arrangement to the browser's 256
 * steps. Pass { clampToLegacyMaxSteps: false } as the second argument, or as
 * the third argument when supplying an explicit sidecar, to keep full length.
 */
export function migrateV2ToV1(v2, v1Extras = null, options = {}) {
  validateProjectV2(v2);
  const extras = v1Extras?.baseline ? v1Extras : extrasByProject.get(v2);
  const { clampToLegacyMaxSteps = true } = v1Extras?.baseline ? options : v1Extras ?? options;
  if (!extras) return projectToLegacy(v2, clampToLegacyMaxSteps);

  const { original, baseline } = extras;
  const fitsLegacy = !clampToLegacyMaxSteps || v2.transport.totalBars * DEFAULT_STEPS <= MAX_STEPS;
  if (fitsLegacy && sameValue(v2, baseline)) return structuredClone(original);

  const { tracks: before, ...previous } = projectToLegacy(baseline, false);
  const { tracks: after, ...current } = projectToLegacy(v2, clampToLegacyMaxSteps);
  const saved = structuredClone(original);
  const restored = restoreFields(saved, previous, current);
  if (saved.mastering && previous.mastering && current.mastering) {
    restored.mastering = restoreFields(saved.mastering, previous.mastering, current.mastering);
  }
  if (saved.folders && !sameValue(previous.folders, current.folders)) {
    restored.folders = current.folders.map(folder => {
      const originalFolder = saved.folders.find(entry => entry.id === folder.id);
      const oldFolder = previous.folders.find(entry => entry.id === folder.id);
      return originalFolder && oldFolder ? restoreFields(originalFolder, oldFolder, folder) : folder;
    });
  }
  if (!original.tracks) {
    // An edited pre-track-list save needs the current tick-based V1 layout.
    for (const key of ['drums', 'synth', 'bass']) delete restored[key];
    return { ...current, ...restored, stepCount: current.stepCount, ticksPerStep: TICKS_PER_STEP, tracks: after };
  }
  const originalIndices = new Map(baseline.tracks.map((track, index) => [track.id, index]));
  restored.tracks = v2.tracks.map((track, index) => {
    const oldIndex = originalIndices.get(track.id);
    return restoreTrack(saved.tracks[oldIndex], before[oldIndex], after[index]);
  });
  return restored;
}
