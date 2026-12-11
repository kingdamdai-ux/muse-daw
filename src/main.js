// muse-daw browser application entry (ES Module)
import {
  V2_PPQN, V1_TO_V2_TICK_SCALE,
  DEFAULT_VELOCITY, MAX_VELOCITY, DEFAULT_DRUM_CHANCE, MAX_HAT_HITS,
  DEFAULT_STEPS, LEGACY_MAX_STEPS, MAX_STEPS,
  TICKS_PER_STEP, TICKS_PER_BEAT, BEATS_PER_BAR, TICKS_PER_BAR,
  MAX_SCENES, MAX_SCENE_NAME, MAX_TICKS, GRID_SNAP_OPTIONS,
  inRange, DRUMS, NOTE_NAMES, SCALES, PROGRESSIONS, CHORD_TYPES,
  ACCOMPANIMENT_STYLES, DEFAULT_HARMONY, BASE_MIDI, BASS_BASE_MIDI, ROWS,
  midiName, midiFreq, isBlack, emptyDrums,
  TRACK_NAMES, MAX_TRACKS, MAX_TRACK_FOLDERS, MAX_TRACK_NAME,
  LEGACY_EQ_BANDS, EQ_TYPES, MAX_EQ_BANDS, MIN_EQ_FREQUENCY, MAX_EQ_FREQUENCY,
  MAX_EQ_GAIN, MIN_EQ_Q, MAX_EQ_Q, SHELF_Q, normalizeEq, validEq,
  QUALITY_DEFAULTS, UNISON_DEFAULTS, validQuality,
  WIND_CONTROLS, WIND_DEFAULTS, WIND_PRESETS,
  INSTRUMENT_CONTROLS, INSTRUMENT_DEFAULTS, INSTRUMENT_PACKS, INSTRUMENT_PRESETS,
} from './core/constants.js';
import {
  stepDuration, midiTimelinePoint, tempoTick, tempoSegment, tempoAtTick,
  secondsBetweenTicks, midiSecondsBetweenTicks, tempoBoundaries, meterAt, isMeterBeat,
} from './core/timeline.js';
import { truePeakPhases, LoudnessMeter } from './audio/analysis/loudness.js';
import { EXPORT_DIAGNOSIS, inspectExportAudio, measureObjectiveAudioMetrics } from './audio/analysis/diagnostics.js';
import {
  createLimiter, createMultiband, maximizerWorklet, createMaximizer,
  createImager, SATURATION_SPAN, saturationCurve, createSaturation,
  createQualityChain, isCutBand, configureBiquad, createEqFilter,
} from './audio/dsp/mastering-dsp.js';
import { synthWave, instrumentWave } from './audio/instruments/periodic-waves.js';

function stepDur(project = state){ return stepDuration(project); }

/* ============================================================
   muse-daw — 単一ファイルのブラウザDAW
   構成: 状態(state) / 音声エンジン / UI構築 / スケジューラ /
         WAV・MIDI書き出し / プロジェクト保存
   ============================================================ */
/* ---------- 定数・状態 ---------- */

/** @param {any} track @param {string} id */
function applySynthPreset(track, id){
  var wind = WIND_PRESETS[id];
  var instrument = INSTRUMENT_PRESETS[id];
  var preset = wind ?? instrument;
  delete track.windTone;
  delete track.instrumentTone;
  if (wind) track.windTone = { ...WIND_DEFAULTS, ...wind.tone, preset: id };
  if (instrument) track.instrumentTone = { ...INSTRUMENT_DEFAULTS, ...instrument.tone, preset: id };
  track.waveform = wind?.waveform ?? 'sawtooth';
  track.velocityCutoff = preset?.velocityCutoff ?? 0;
  track.velocityAttack = 0;
  track.reverbSend = preset?.reverbSend ?? 0;
  Object.assign(track.quality, QUALITY_DEFAULTS, UNISON_DEFAULTS, preset?.quality);
}

/** @param {any} project */
function enablePresetReverb(project){
  if (project.reverbEnabled) return;
  project.reverbEnabled = true;
  project.reverbPreset = 'hall';
  if (!project.reverbMix) project.reverbMix = 0.25;
}

/** @param {HTMLSelectElement} select */
function addInstrumentPresetOptions(select){
  Object.entries(INSTRUMENT_PACKS).forEach(function([pack, name]){
    var group = document.createElement('optgroup');
    group.label = name;
    Object.entries(INSTRUMENT_PRESETS).forEach(function([id, preset]){
      if (preset.pack === pack) group.append(new Option(preset.name, id));
    });
    select.append(group);
  });
}

function validInstrumentTone(tone){
  return tone === undefined || (tone && Object.hasOwn(INSTRUMENT_PRESETS, tone.preset) &&
    Object.entries(INSTRUMENT_CONTROLS).every(function([key, { min, max }]){
      return inRange(tone[key], min, max);
    }));
}

/** @param {any} tone */
function validWindTone(tone){
  return tone === undefined || (tone && Object.hasOwn(WIND_PRESETS, tone.preset) &&
    ['sawtooth', 'square', 'triangle', 'sine'].includes(tone.layerWaveform) &&
    Object.entries(WIND_CONTROLS).every(function([key, { min, max }]){
      return inRange(tone[key], min, max);
    }));
}

var SEND_KEYS = ['reverbSend', 'delaySend'];
var MIDI_LANES = {
  cc1: { label: 'モジュレーション (CC1)', max: 127, initial: 0, controller: 1 },
  pitch: { label: 'ピッチベンド (±2半音)', max: 16383, initial: 8192 },
  cc11: { label: 'エクスプレッション (CC11)', max: 127, initial: 127, controller: 11 },
};
Object.assign(MIDI_LANES, {
  cc7: { label: 'チャンネル音量 (CC7)', max: 127, initial: 127, controller: 7 },
  cc10: { label: 'パン (CC10)', max: 127, initial: 64, controller: 10 },
  cc64: { label: 'サステイン (CC64)', max: 127, initial: 0, controller: 64 },
});
for (var controller = 0; controller < 128; controller++){
  MIDI_LANES['cc' + controller] ??= { label: 'CC' + controller, max: 127, initial: 0, controller };
}
var MIDI_INTERPOLATIONS = { step: 'ステップ', linear: '直線', curve: '曲線' };
var MIDI_SAMPLES_PER_TICK = 4;
function supportsMidiLanes(track){
  return ['synth', 'bass', 'sampler'].includes(track.type);
}

var MIDI_EFFECT_RATES = [4, 8, 16, 32];
var ARP_MODES = { up: 'アップ', down: 'ダウン', upDown: 'アップダウン', random: 'ランダム' };
var MEMORIZED_CHORDS = {
  major: ['メジャー', [0, 4, 7]], minor: ['マイナー', [0, 3, 7]],
  sus2: ['sus2', [0, 2, 7]], sus4: ['sus4', [0, 5, 7]],
  diminished: ['ディミニッシュ', [0, 3, 6]], augmented: ['オーギュメント', [0, 4, 8]],
  seventh: ['7', [0, 4, 7, 10]], major7: ['maj7', [0, 4, 7, 11]], minor7: ['m7', [0, 3, 7, 10]],
};

function supportsMidiEffects(track){
  return track.type === 'synth' || track.type === 'bass';
}

function defaultMidiEffects(){
  return {
    arpeggiator: { enabled: false, mode: 'up', rate: 16, octaves: 1, gate: 70 },
    noteRepeat: { enabled: false, rate: 16 },
    chordMemory: { enabled: false, chord: 'major' },
  };
}

function validateMidiEffects(track){
  if (track.midiEffects === undefined) return;
  var { arpeggiator, noteRepeat, chordMemory } = track.midiEffects ?? {};
  if (!supportsMidiEffects(track) || ![arpeggiator, noteRepeat, chordMemory].every(
        effect => effect && typeof effect.enabled === 'boolean') ||
      !Object.hasOwn(ARP_MODES, arpeggiator.mode) || !MIDI_EFFECT_RATES.includes(arpeggiator.rate) ||
      ![1, 2, 3, 4].includes(arpeggiator.octaves) || !inRange(arpeggiator.gate, 1, 100) ||
      !MIDI_EFFECT_RATES.includes(noteRepeat.rate) || !Object.hasOwn(MEMORIZED_CHORDS, chordMemory.chord)){
    throw new Error('MIDIエフェクトの設定が不正です。');
  }
}

var AUTOMATION_KEYS = ['vol', 'pan', ...SEND_KEYS];

// Each parameter specifies its label, default, minimum, maximum, step and unit.
var TRACK_INSERTS = {
  distortion: { label: 'ディストーション', controls: {
    drive: ['ドライブ量', 12, 0, 36, 1, ' dB'],
    tone: ['トーン', 5000, 300, 12000, 100, ' Hz'],
  }},
  bitcrusher: { label: 'ビットクラッシャー', controls: {
    bits: ['ビット深度', 8, 2, 16, 1, ' bit'],
    reduction: ['サンプルレート低減量', 4, 1, 32, 1, ' 倍'],
  }},
  phaser: { label: 'フェイザー', controls: {
    rate: ['レート', 0.5, 0.1, 5, 0.1, ' Hz'],
    depth: ['デプス', 70, 0, 100, 1, '%'],
    feedback: ['フィードバック', 25, 0, 80, 1, '%'],
  }},
};

function defaultTrackInserts(){
  return Object.fromEntries(Object.entries(TRACK_INSERTS).map(function([key, effect]){
    var values = { enabled: false };
    Object.entries(effect.controls).forEach(function([param, [, initial]]){ values[param] = initial; });
    return [key, values];
  }));
}

function usesTrackInserts(track){
  return !track.frozen && Object.values(track.inserts).some(effect => effect.enabled);
}

var DEFAULT_TRACK_COMPRESSOR = { enabled: false, threshold: -18, ratio: 2, attack: 12, release: 120 };

function validTrackCompressor(settings){
  return settings === undefined || (settings && typeof settings.enabled === 'boolean' &&
    inRange(settings.threshold, -100, 0) && inRange(settings.ratio, 1, 20) &&
    inRange(settings.attack, 0, 1000) && inRange(settings.release, 0, 1000));
}

function createTrack(type){
  var track = { type: type, name: TRACK_NAMES[type], mute: false, solo: false,
                folderId: /** @type {number | undefined} */ (undefined),
                quality: { ...QUALITY_DEFAULTS }, eq: normalizeEq(), inserts: defaultTrackInserts(), reverbSend: 0, delaySend: 0,
                trackCompressor: { ...DEFAULT_TRACK_COMPRESSOR }, vol: 1, pan: 0, automation: {} };
  if (type === 'drum') track.parts = emptyDrums();
  else if (type === 'sample'){
    track.hits = {};
    track.pitchCorrection = { ...DEFAULT_PITCH_CORRECTION };
  }
  else if (type === 'sampler'){
    track.notes = {};
    track.keymap = [];
  }
  else {
    Object.assign(track.quality, UNISON_DEFAULTS);
    track.midiEffects = defaultMidiEffects();
    track.notes = {};
    track.velocityCutoff = 0;
    track.velocityAttack = 0;
    track.vol = type === 'synth' ? 0.7 : 0.6;
    track.pan = 0;
    if (type === 'synth'){
      track.waveform = 'sawtooth';
      track.octave = 0;
    }
  }
  return track;
}


function scheduleMeterClick(tick, time, end){
  var meters = state.midiMeters;
  var index = midiTimelinePoint(meters, tick);
  var meter = meterAt(state, tick);
  var interval = TICKS_PER_BEAT * 4 / meter.denominator;
  var beat = Math.ceil((tick - meter.tick) / interval - 1e-7);
  var position = Math.max(tick, meter.tick + beat * interval);
  var boundary = Math.min(tick + 1, end);
  while (true){
    var next = meters?.[index];
    if (next && next.tick < boundary && next.tick <= position){
      meter = next;
      index++;
      interval = TICKS_PER_BEAT * 4 / meter.denominator;
      position = meter.tick;
      beat = 0;
    }
    if (position >= boundary) break;
    scheduleClick(time + secondsBetweenTicks(state, tick, position), beat % meter.numerator === 0, metronomeGate);
    position = meter.tick + (++beat) * interval;
  }
}

function noteLength(track, midi, tick){
  return track.noteLengths?.[midi + ':' + tick];
}

function soundingNoteEnd(track, end, limit){
  var lane = track.midiAutomation?.cc64;
  if (midiLaneValue('cc64', lane, end) < 64) return end;
  for (var i = midiTimelinePoint(lane.points, end); lane.points[i]?.tick < limit; i++){
    if (lane.points[i].value < 64) return lane.points[i].tick;
  }
  return limit;
}

var DEFAULT_METRONOME = { enabled: false, countIn: false, volume: 0.5 };
var DEFAULT_COMPRESSOR = { enabled: false, strength: 50 };
var DEFAULT_LIMITER = { enabled: false, strength: 50 };
var CROSSOVER_FIELDS = [
  ['lowHz', '低域／中域 (Hz)', 20, 2000, 1, 200],
  ['highHz', '中域／高域 (Hz)', 200, 16000, 1, 2500],
];
var BAND_FIELDS = [
  ['threshold', 'スレッショルド (dB)', -60, 0, 0.1, -18],
  ['ratio', 'レシオ', 1, 20, 0.1, 2],
  ['attack', 'アタック (ms)', 0, 500, 0.1, 10],
  ['release', 'リリース (ms)', 10, 1000, 1, 150],
  ['makeup', 'メイクアップゲイン (dB)', -12, 24, 0.1, 0],
];
var MAXIMIZER_FIELDS = [
  ['ceiling', 'シーリング (dBTP)', -20, 0, 0.1, -1],
  ['threshold', 'スレッショルド (dB)', -30, 0, 0.1, -4],
  ['release', 'リリース (ms)', 10, 1000, 1, 100],
];
var MASTER_BANDS = ['低域', '中域', '高域'];

function masteringDefaults(fields){
  return Object.fromEntries(fields.map(([key, , , , , value]) => [key, value]));
}

var DEFAULT_MASTERING = {
  multiband: { enabled: false, ...masteringDefaults(CROSSOVER_FIELDS),
               bands: MASTER_BANDS.map(() => masteringDefaults(BAND_FIELDS)) },
  maximizer: { enabled: false, ...masteringDefaults(MAXIMIZER_FIELDS) },
};
var DEFAULT_CHORUS = { enabled: false, depth: 3, rate: 0.8 };

var REVERB_PRESETS = {
  hall: { duration: 3.2, predelay: 0.024, buildup: 0.042, damping: 0.18,
          reflections: [0.007, 0.016, 0.029, 0.043, 0.057] },
  room: { duration: 0.95, predelay: 0.005, buildup: 0.016, damping: 0.24,
          reflections: [0.003, 0.008, 0.012, 0.019] },
  plate: { duration: 2.35, predelay: 0.01, buildup: 0.023, damping: 0.42,
           reflections: [0.004, 0.01, 0.015, 0.021] },
};
var MAX_DELAY_SECONDS = 2;
var MAX_DELAY_FEEDBACK = 0.85;
var DELAY_BEATS = { quarter: 1, dottedEighth: 0.75, eighth: 0.5, tripletEighth: 1 / 3, half: 2 };

function delaySeconds(project){
  return project.delayDivision === 'legacy'
    ? project.delayTime : 60 / project.bpm * DELAY_BEATS[project.delayDivision];
}

var DEFAULT_SWING = 0.15;
var DEFAULT_HUMANIZE = { enabled: false, preset: 'lofi', amount: 100 };
var HUMANIZE_PRESETS = {
  lofi: { timing: 0.018, velocity: 16 },
  pop: { timing: 0.006, velocity: 6 },
  rock: { timing: 0.011, velocity: 11 },
};
var GROOVE_PRESETS = {
  'swing-54': { name: 'MPC風 スウィング 54%', offsets: [0, 0.08 * TICKS_PER_STEP] },
  'swing-62': { name: 'MPC風 スウィング 62%', offsets: [0, 0.24 * TICKS_PER_STEP] },
  'shuffle': { name: 'シャッフル', offsets: [0, 1, 0, 0.75] },
};
var DEFAULT_GROOVE = { enabled: false, template: 'swing-54', amount: 100 };
var grooveTrack = null;

function createEmptyProject(){
  return {
    stepCount: DEFAULT_STEPS,
    tempoMap: [],
    aiComposition: /** @type {AiComposition | undefined} */ (undefined),
    aiPhrase: /** @type {AiPhraseSettings | undefined} */ (undefined),
    gridSnap: TICKS_PER_STEP,
    sections: [],
    lyrics: [],
    comments: [],
    videoMarkers: [],
    mixSnapshots: [],
    mixAB: { A: null, B: null },
    scenes: [],
    sectionLoop: null,
    loop: null,
    harmony: Object.assign({}, DEFAULT_HARMONY),
    modulationTrack: {},
    chordTrack: {},
    savedChordProgressions: [],
    bpm: 120, swing: DEFAULT_SWING, humanize: DEFAULT_HUMANIZE, master: 0.8,
    groove: DEFAULT_GROOVE,
    grooveTemplates: [],
    drumKits: [],
    metronome: Object.assign({}, DEFAULT_METRONOME),
    delayEnabled: false, delayDivision: 'quarter', delayMix: 0.2, delayTime: 0.28,
    delayFeedback: 0.35, delayCutoff: 3200,
    reverbPreset: 'hall', reverbMix: 0.25, reverbEnabled: false,
    compressor: Object.assign({}, DEFAULT_COMPRESSOR),
    mastering: structuredClone(DEFAULT_MASTERING),
    limiter: Object.assign({}, DEFAULT_LIMITER),
    chorus: Object.assign({}, DEFAULT_CHORUS),
    quality: { ...QUALITY_DEFAULTS },
    audioFormat: 'wav',
    wavFormat: 'legacy',
    automationEnabled: false,
    midiEnabled: false,
    plugins: [],
    folders: /** @type {TrackFolder[]} */ ([]),
    tracks: ['drum', 'synth', 'bass'].map(createTrack),
  };
}
var state = createEmptyProject();
// ピアノロールの notes は { "midi:tick": velocity }。

function baseMidi(track){
  return track.type === 'bass' ? BASS_BASE_MIDI : BASE_MIDI + (track.octave ?? 0) * 12;
}
function forEachNote(track, visit, notes = track.notes){
  Object.entries(notes).forEach(function([key, velocity]){
    var parts = key.split(':');
    visit(+parts[0], +parts[1], velocity);
  });
}
function drumHitPositions(drum){
  var hits = drum.fractionalHits.slice();
  drum.steps.forEach(function(on, tick){ if (on) hits.push(tick); });
  return hits;
}
function drumVelocity(drum, tick){
  return drum.velocities[tick] ?? DEFAULT_VELOCITY;
}
function setDrumStepSettings(part, tick, chance, roll){
  if (chance === DEFAULT_DRUM_CHANCE && roll === 1) delete part.stepSettings[tick];
  else part.stepSettings[tick] = { chance: chance, roll: roll };
}
function velocityFill(velocity){
  return (22 + 78 * velocity / MAX_VELOCITY) + '%';
}
function hasPartSolo(track){
  return track.type === 'drum' && track.parts.some(function(part){ return part.solo; });
}
/** @param {{ folderId?: number }} track
 *  @param {{ folders?: TrackFolder[] }} project */
function trackFolder(track, project = state){
  return track.folderId === undefined ? undefined : project.folders?.find(folder => folder.id === track.folderId);
}
function anySolo(project = state){
  return project.tracks.some(function(track){
    return track.solo || hasPartSolo(track) || trackFolder(track, project)?.solo;
  });
}
function trackMuted(track, project){
  return track.mute || trackFolder(track, project)?.mute === true;
}
function trackAudible(track, soloActive, project = state){
  return !trackMuted(track, project) &&
    (!soloActive || track.solo || hasPartSolo(track) || trackFolder(track, project)?.solo === true);
}
function partAudible(part, partSolo){
  return !part.mute && (!partSolo || part.solo);
}

/* ---------- 音声エンジン ---------- */
var ctx = null;      // AudioContext (再生用)
var graph = null;    // ライブ用グラフ
var noiseCache = new WeakMap();
var irCache = new Map();

// 同じ音源をライブ再生、フリーズ、書き出しで共有する。
function seededNoise(seed){
  return function(){
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x80000000 - 1;
  };
}

function noiseBuffer(c){
  var b = noiseCache.get(c);
  if (b) return b;
  var len = Math.floor(c.sampleRate * 1.2);
  b = c.createBuffer(1, len, c.sampleRate);
  var data = b.getChannelData(0);
  var random = seededNoise(1);
  for (var i = 0; i < len; i++) data[i] = random();
  noiseCache.set(c, b);
  return b;
}
function noiseSource(c){
  var s = c.createBufferSource();
  s.buffer = noiseBuffer(c);
  s.loop = true;
  return s;
}
function impulseResponse(c, name){
  var cache = irCache.get(c.sampleRate);
  if (!cache) irCache.set(c.sampleRate, cache = new Map());
  if (cache.has(name)) return cache.get(name);
  var preset = REVERB_PRESETS[name];
  var random = seededNoise(2);
  var sr = c.sampleRate;
  var length = Math.ceil(sr * preset.duration);
  var start = Math.round(sr * preset.predelay);
  var buffer = c.createBuffer(2, length, sr);
  for (var ch = 0; ch < 2; ch++){
    var data = buffer.getChannelData(ch);
    var low = 0;
    var previous = 0;
    for (var i = start; i < length; i++){
      var t = (i - start) / sr;
      var white = random();
      low += preset.damping * (white - low);
      // 反射密度を徐々に上げ、高域は低域より早く減衰させる。
      var buildup = 1 - Math.exp(-t / preset.buildup);
      var decay = Math.exp(-6.9 * (i - start) / (length - start));
      var diffuse = low + (white - low) * Math.exp(-5 * t / preset.duration);
      data[i] = (diffuse - previous) * buildup * decay;
      previous += 0.016 * (diffuse - previous);
    }
    preset.reflections.forEach(function(time, tap){
      var offset = start + Math.round(sr * time * (ch ? 1.13 : 1));
      for (var n = 0; n < Math.round(sr * 0.0015); n++){
        data[offset + n] += random() * 0.45 * Math.exp(-n / (sr * 0.0004)) / (tap + 1);
      }
    });
  }
  cache.set(name, buffer);
  return buffer;
}

/* ドラムキット。未指定のトラックは従来のスタンダード音色を使う。 */
var DRUM_KIT_PRESETS = {
  standard: {
    label: 'スタンダード',
    kick: { start: 165, end: 42, decay: 0.26, wave: 'sine' },
    snare: { noise: 1900, body: 192, decay: 0.14 },
    hihat: { cutoff: 7800, decay: 0.05 },
    clap: { filter: 1300, spacing: 0.012, decay: 0.22 },
    tom: { start: 220, end: 110, decay: 0.22, wave: 'sine' },
  },
  electronic: {
    label: '808風',
    kick: { start: 128, end: 49, decay: 0.68, wave: 'sine' },
    snare: { noise: 2900, body: 175, decay: 0.20 },
    hihat: { cutoff: 9600, decay: 0.095 },
    clap: { filter: 2050, spacing: 0.010, decay: 0.16 },
    tom: { start: 155, end: 79, decay: 0.39, wave: 'sine' },
  },
  live: {
    label: 'ライブドラム風',
    kick: { start: 205, end: 62, decay: 0.17, wave: 'triangle' },
    snare: { noise: 3300, body: 229, decay: 0.105 },
    hihat: { cutoff: 6100, decay: 0.073 },
    clap: { filter: 1640, spacing: 0.017, decay: 0.105 },
    tom: { start: 245, end: 142, decay: 0.31, wave: 'triangle' },
  },
};
var DEFAULT_DRUM_KIT = { preset: 'standard', samples: {} };
var MAX_DRUM_KITS = 16;

function playKitPart(c, graph, track, dest, voice, time, velocity = DEFAULT_VELOCITY){
  var kit = track.drumKit ?? DEFAULT_DRUM_KIT;
  var sample = kit.samples[voice];
  if (sample) playSample(c, graph, track, time, velocity, sample, dest);
  else playDrum(c, dest, voice, DRUM_KIT_PRESETS[kit.preset][voice], time, velocity);
}

/* ドラム1発の合成。dest はそのパートの入力ノード */
function playDrum(c, dest, voice, tone, t, velocity){
  var level = velocity / DEFAULT_VELOCITY;
  if (voice === 'kick'){
    var o = c.createOscillator(), g = c.createGain();
    o.type = tone.wave;
    o.frequency.setValueAtTime(tone.start, t);
    o.frequency.exponentialRampToValueAtTime(tone.end, t + 0.1);
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.001 * level, t + tone.decay);
    o.connect(g); g.connect(dest);
    o.start(t); o.stop(t + tone.decay + 0.04);
  } else if (voice === 'snare'){
    var n = noiseSource(c), bp = c.createBiquadFilter(), ng = c.createGain();
    bp.type = 'bandpass'; bp.frequency.value = tone.noise; bp.Q.value = 0.7;
    ng.gain.setValueAtTime(0.55 * level, t);
    ng.gain.exponentialRampToValueAtTime(0.001 * level, t + tone.decay);
    n.connect(bp); bp.connect(ng); ng.connect(dest);
    n.start(t); n.stop(t + tone.decay + 0.02);
    var o2 = c.createOscillator(), og = c.createGain();
    o2.type = 'triangle'; o2.frequency.value = tone.body;
    og.gain.setValueAtTime(0.4 * level, t);
    og.gain.exponentialRampToValueAtTime(0.001 * level, t + 0.09);
    o2.connect(og); og.connect(dest);
    o2.start(t); o2.stop(t + 0.1);
  } else if (voice === 'hihat'){
    var h = noiseSource(c), hp = c.createBiquadFilter(), hg = c.createGain();
    hp.type = 'highpass'; hp.frequency.value = tone.cutoff;
    hg.gain.setValueAtTime(0.32 * level, t);
    hg.gain.exponentialRampToValueAtTime(0.001 * level, t + tone.decay);
    h.connect(hp); hp.connect(hg); hg.connect(dest);
    h.start(t); h.stop(t + tone.decay + 0.02);
  } else if (voice === 'clap'){
    var bp2 = c.createBiquadFilter();
    bp2.type = 'bandpass'; bp2.frequency.value = tone.filter; bp2.Q.value = 1.2;
    for (var i = 0; i < 3; i++){
      var cn = noiseSource(c), cg = c.createGain();
      var tt = t + i * tone.spacing;
      cg.gain.setValueAtTime(0.5 * level, tt);
      cg.gain.exponentialRampToValueAtTime(0.001 * level, tt + 0.03);
      cn.connect(bp2); bp2.connect(cg); cg.connect(dest);
      cn.start(tt); cn.stop(tt + 0.05);
    }
    var cn2 = noiseSource(c), cg2 = c.createGain();
    cg2.gain.setValueAtTime(0.4 * level, t + 0.04);
    cg2.gain.exponentialRampToValueAtTime(0.001 * level, t + tone.decay);
    cn2.connect(bp2); bp2.connect(cg2); cg2.connect(dest);
    cn2.start(t + 0.04); cn2.stop(t + tone.decay + 0.02);
  } else if (voice === 'tom'){
    var to = c.createOscillator(), tg = c.createGain();
    to.type = tone.wave;
    to.frequency.setValueAtTime(tone.start, t);
    to.frequency.exponentialRampToValueAtTime(tone.end, t + 0.12);
    tg.gain.setValueAtTime(0.8 * level, t);
    tg.gain.exponentialRampToValueAtTime(0.001 * level, t + tone.decay);
    to.connect(tg); tg.connect(dest);
    to.start(t); to.stop(t + tone.decay + 0.03);
  }
}

/* シンセ1音。オシレータ + ローパス + ADSR */

/**
 * @param {BaseAudioContext} c
 * @param {AudioNode} dest
 * @param {number} midi
 * @param {number} t
 * @param {number|null} dur
 * @param {SynthWaveform} waveform
 * @param {number} cutoff
 * @param {number} resonance
 * @param {number} velocity
 * @param {number} attack
 * @param {typeof QUALITY_DEFAULTS & typeof UNISON_DEFAULTS} quality
 * @param {WindTone} [tone]
 */
function playSynth(c, dest, midi, t, dur, waveform, cutoff, resonance, velocity, attack, quality, tone, midiControls, instrumentTone){
  var instrument = instrumentTone && INSTRUMENT_PRESETS[instrumentTone.preset];
  var level = velocity / DEFAULT_VELOCITY;
  var f = c.createBiquadFilter(), g = c.createGain();
  var count = quality.unison ? quality.voices : 1;
  /** @type {OscillatorNode[]} */
  var voices = [];
  /** @type {AudioNode[]} */
  var voiceNodes = [];
  /** @type {OscillatorNode|undefined} */
  var vibrato;
  /** @type {GainNode|undefined} */
  var vibratoGain;
  /** @type {AudioBufferSourceNode|undefined} */
  var breath;
  if (tone?.vibratoDepth){
    vibrato = c.createOscillator();
    vibrato.frequency.value = tone.vibratoRate;
    vibratoGain = c.createGain();
    vibratoGain.gain.value = 0;
    var onset = t + tone.vibratoDelay / 1000;
    vibratoGain.gain.setValueAtTime(0, onset);
    vibratoGain.gain.linearRampToValueAtTime(tone.vibratoDepth, onset + tone.vibratoFade / 1000);
    vibrato.connect(vibratoGain);
    vibrato.start(t);
    voiceNodes.push(vibratoGain);
  }
  /** @param {SynthWaveform} wave @param {number} frequency @param {AudioNode} output */
  function addOscillator(wave, frequency, output){
    var oscillator = c.createOscillator();
    oscillator.frequency.value = frequency;
    oscillator.type = wave;
    if (instrument){
      oscillator.setPeriodicWave(instrumentWave(c, instrumentTone.preset, frequency));
    } else if (quality.oversample !== 'none' && wave !== 'sine'){
      oscillator.setPeriodicWave(synthWave(c, wave, frequency, quality.oversample));
    }
    vibratoGain?.connect(oscillator.detune);
    midiControls?.pitch.connect(oscillator.detune);
    midiControls?.mod.connect(oscillator.detune);
    oscillator.connect(output);
    oscillator.start(t);
    voices.push(oscillator);
  }
  var voiceGain = count > 1 ? c.createGain() : null;
  if (voiceGain) voiceGain.gain.value = 1 / count;
  for (var i = 0; i < count; i++){
    var spread = count === 1 ? 0 : 2 * i / (count - 1) - 1;
    var frequency = midiFreq(midi) * 2 ** (spread * quality.detune / 1200);
    /** @type {AudioNode} */
    var output = f;
    if (voiceGain){
      var pan = c.createStereoPanner();
      pan.pan.value = spread * 0.8;
      pan.connect(voiceGain);
      voiceNodes.push(pan);
      output = pan;
    }
    if (tone && tone.layer > 0){
      var layer = tone.layer / 100;
      var primary = c.createGain(), secondary = c.createGain();
      primary.gain.value = 1 - layer;
      secondary.gain.value = layer;
      primary.connect(output);
      secondary.connect(output);
      voiceNodes.push(primary, secondary);
      addOscillator(waveform, frequency, primary);
      addOscillator(tone.layerWaveform, frequency, secondary);
    } else addOscillator(waveform, frequency, output);
  }
  f.type = 'lowpass'; f.frequency.value = cutoff; f.Q.value = resonance;
  if (instrument?.filterDecay){
    f.frequency.setValueAtTime(cutoff, t);
    f.frequency.setTargetAtTime(cutoff * 0.40, t + attack, instrument.filterDecay);
  } else if (tone?.filterAttack){
    var sweep = tone.filterAttack / 1000;
    if (dur !== null) sweep = Math.min(sweep, dur);
    f.frequency.setValueAtTime(cutoff * 0.45, t);
    f.frequency.exponentialRampToValueAtTime(cutoff, t + sweep);
  }
  if (tone?.breath){
    var source = noiseSource(c);
    breath = source;
    var breathFilter = c.createBiquadFilter(), breathGain = c.createGain();
    breathFilter.type = 'bandpass';
    breathFilter.frequency.value = 2400;
    breathFilter.Q.value = 0.9;
    breathGain.gain.value = tone.breath / 100;
    source.connect(breathFilter);
    breathFilter.connect(breathGain);
    breathGain.connect(f);
    source.start(t);
    voiceNodes.push(breathFilter, breathGain);
  }
  var d = dur === null ? 0.12 : Math.min(0.12, dur * 0.5), peak = 0.5;
  if (tone && dur !== null) d = Math.min(d, (dur - attack) * 0.9);
  else if (dur !== null && attack > 0.008) d = Math.min(d, Math.max(0, dur - 0.03 - attack));
  var sustain = peak * (tone ? 0.78 : 0.45) * level;
  var release = instrument ? instrumentTone.release / 1000 : tone ? 0.075 : 0.05;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak * level, t + attack);
  if (instrument){
    g.gain.setTargetAtTime(peak * level * instrument.sustain, t + attack, instrument.decay / 3);
  } else {
    g.gain.exponentialRampToValueAtTime(sustain, t + attack + d);
  }
  voiceGain?.connect(f); f.connect(g); g.connect(dest);
  voices[0].onended = function(){
    voices.forEach(function(voice){
      if (midiControls && !midiControls.disposed){
        midiControls.pitch.disconnect(voice.detune);
        midiControls.mod.disconnect(voice.detune);
      }
      voice.disconnect();
    });
    voiceNodes.forEach(function(node){ node.disconnect(); });
    vibrato?.disconnect(); breath?.disconnect();
    voiceGain?.disconnect(); f.disconnect(); g.disconnect();
  };
  /** @param {number} end */
  function stopVoices(end){
    voices.forEach(function(voice){ voice.stop(end); });
    vibrato?.stop(end);
    breath?.stop(end);
  }
  if (dur === null){
    return function(){
      var now = c.currentTime;
      g.gain.cancelAndHoldAtTime(now);
      var fade = instrument || tone ? release : 0.04;
      g.gain.linearRampToValueAtTime(0, now + fade);
      stopVoices(now + fade + 0.005);
    };
  }
  if (instrument){
    var endLevel = instrument.sustain + (1 - instrument.sustain) *
      Math.exp(-3 * (dur - attack) / instrument.decay);
    g.gain.setValueAtTime(peak * level * endLevel, t + dur);
  } else {
    g.gain.setValueAtTime(sustain, t + Math.max(attack + d, dur - (tone ? 0 : 0.03)));
  }
  g.gain.exponentialRampToValueAtTime(0.001 * level, t + dur + release);
  stopVoices(t + dur + release + 0.03);
}

/* ---------- JavaScriptプラグイン ---------- */
var PLUGIN_LIMIT = 32;
var PLUGIN_NAME_LIMIT = 80;
var PLUGIN_SOURCE_LIMIT = 2048;
var PLUGIN_BYTES_LIMIT = 1024 * 1024;
var PLUGIN_TYPES = { effect: 'エフェクト', instrument: '楽器' };
var loadedPlugins = new Map();
var reportedPluginErrors = new WeakSet();
var loadingPlugins = false;

class PluginLoadError extends Error {}

function pluginUrl(value, loading = true){
  var url;
  try { url = new URL(value); } catch {}
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.href.length > PLUGIN_SOURCE_LIMIT){
    throw new PluginLoadError('HTTPまたはHTTPSのURLを入力してください。');
  }
  if (loading && url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)){
    throw new PluginLoadError('ローカル以外のURLにはHTTPSを使用してください。');
  }
  return url.href;
}

function copyPluginReference({ id, name, type, enabled, source }){
  return { id, name, type, enabled, source: { kind: source.kind, value: source.value } };
}

function validateProjectPlugins(project){
  var refs = project.plugins === undefined ? [] : project.plugins;
  var error = 'プラグインの参照情報が不正です。';
  if (!Array.isArray(refs) || refs.length > PLUGIN_LIMIT) throw new PluginLoadError(error);
  var byId = new Map();
  for (var ref of refs){
    if (!ref || typeof ref.id !== 'string' || !/^[a-f0-9]{32}$/.test(ref.id) ||
        byId.has(ref.id) || typeof ref.name !== 'string' || !ref.name.trim() ||
        ref.name.length > PLUGIN_NAME_LIMIT || typeof ref.type !== 'string' || !Object.hasOwn(PLUGIN_TYPES, ref.type) ||
        typeof ref.enabled !== 'boolean' || !ref.source || typeof ref.source.value !== 'string' ||
        !ref.source.value.trim() || ref.source.value.length > PLUGIN_SOURCE_LIMIT ||
        !['file', 'url'].includes(ref.source.kind)){
      throw new PluginLoadError(error);
    }
    if (ref.source.kind === 'url') pluginUrl(ref.source.value, false);
    byId.set(ref.id, ref.type);
  }
  var tracks = project.tracks ?? [
    { ...project.synth, type: 'synth' },
    { ...project.bass, type: 'bass' },
  ];
  for (var track of Array.isArray(tracks) ? tracks : []){
    var chain = track?.pluginEffects;
    if (chain !== undefined && (!Array.isArray(chain) || chain.length > PLUGIN_LIMIT ||
        new Set(chain).size !== chain.length || !chain.every(id => byId.get(id) === 'effect'))){
      throw new PluginLoadError('トラックのエフェクトプラグインの設定が不正です。');
    }
    if (track?.pluginInstrument !== undefined &&
        (!supportsMidiLanes(track) || byId.get(track.pluginInstrument) !== 'instrument')){
      throw new PluginLoadError('トラックの楽器プラグインの設定が不正です。');
    }
  }
}

async function fetchPluginScript(value, controller){
  var url = pluginUrl(value);
  var response;
  try {
    // ブラウザーはリダイレクト先を事前に確認できないため、転送を追跡しない。
    response = await fetch(url, { credentials: 'omit', redirect: 'manual', signal: controller.signal });
    if (response.type === 'opaqueredirect' || response.redirected){
      throw new PluginLoadError('リダイレクトされない配信元のURLを入力してください。');
    }
    if (!response.ok || !response.body) throw new Error();
    pluginUrl(response.url);
    if (Number(response.headers.get('Content-Length')) > PLUGIN_BYTES_LIMIT){
      throw new PluginLoadError('プラグインJSは1 MiB以下にしてください。');
    }
    var chunks = [], bytes = 0;
    var reader = response.body.getReader();
    for (var { value: chunk, done } = await reader.read(); !done; ({ value: chunk, done } = await reader.read())){
      bytes += chunk.byteLength;
      if (bytes > PLUGIN_BYTES_LIMIT) throw new PluginLoadError('プラグインJSは1 MiB以下にしてください。');
      chunks.push(chunk);
    }
    controller.signal.throwIfAborted();
    return new Blob(chunks, { type: 'text/javascript' });
  } catch (error){
    controller.abort();
    if (error instanceof PluginLoadError) throw error;
    throw new PluginLoadError('URLから取得できませんでした。URLと配信元のCORS設定を確認してください。', { cause: error });
  }
}

async function readPlugin(source, file){
  var url;
  var controller = new AbortController();
  var timeout;
  try {
    var deadline = new Promise(function(_, reject){
      timeout = setTimeout(function(){
        reject(new PluginLoadError('読み込みがタイムアウトしました。'));
        controller.abort();
      }, 10000);
    });
    var module = await Promise.race([deadline, (async function(){
      if (file?.size > PLUGIN_BYTES_LIMIT) throw new PluginLoadError('プラグインJSは1 MiB以下にしてください。');
      var script = file ? new Blob([file], { type: 'text/javascript' }) : await fetchPluginScript(source.value, controller);
      url = URL.createObjectURL(script);
      return import(url);
    })()]);
    var plugin = module.default;
    if (!plugin || typeof plugin.name !== 'string' || !plugin.name.trim() ||
        plugin.name.trim().length > PLUGIN_NAME_LIMIT || typeof plugin.type !== 'string' ||
        !Object.hasOwn(PLUGIN_TYPES, plugin.type)){
      throw new PluginLoadError('名前と種類を指定したプラグインの既定エクスポートが必要です。');
    }
    var method = plugin.type === 'effect' ? 'createEffect' : 'createVoice';
    if (typeof plugin[method] !== 'function') throw new PluginLoadError(method + ' 関数が必要です。');
    var definition = { name: plugin.name.trim(), type: plugin.type, create: plugin[method] };
    var probe = new OfflineAudioContext(1, 128, 44100);
    if (definition.type === 'effect'){
      var node = createPluginEffect(probe, definition);
      node.connect(probe.destination);
      node.disconnect();
    } else {
      playPluginVoice(probe, definition, probe.destination, 60, 0, 0.1, DEFAULT_VELOCITY);
    }
    return definition;
  } catch (error){
    if (error instanceof SyntaxError) throw new PluginLoadError('JavaScriptの構文が不正です。', { cause: error });
    if (!(error instanceof PluginLoadError)){
      throw new PluginLoadError('JavaScriptを実行できませんでした。ファイルとプラグインの形式を確認してください。', { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    if (url) URL.revokeObjectURL(url);
  }
}

function createPluginEffect(context, plugin){
  var node = plugin.create(context);
  if (!(node instanceof AudioNode) || node.context !== context ||
      node.numberOfInputs < 1 || node.numberOfOutputs < 1){
    throw new PluginLoadError('createEffect は入出力のある AudioNode を返してください。');
  }
  return node;
}

function playPluginVoice(context, plugin, dest, midi, time, duration, velocity){
  var voice = plugin.create(context, { midi, time, duration, velocity });
  if (!(voice instanceof AudioScheduledSourceNode) || voice.context !== context || !voice.numberOfOutputs){
    throw new PluginLoadError('createVoice は未再生の AudioScheduledSourceNode を返してください。');
  }
  voice.addEventListener('ended', () => voice.disconnect(), { once: true });
  voice.start(time);
  if (duration !== null) voice.stop(time + duration);
  voice.connect(dest);
  return duration === null ? () => voice.stop(context.currentTime) : undefined;
}

function reportPluginError(plugin, error){
  if (reportedPluginErrors.has(plugin)) return;
  reportedPluginErrors.add(plugin);
  console.error(error);
  var message = '「' + plugin.name + '」の処理に失敗したため、プラグインを経由せずに再生します。';
  $('pluginStatus').textContent = message;
  setStatus(message);
}

function activePlugin(project, definitions, id){
  if (id && project.plugins?.some(ref => ref.id === id && ref.enabled)) return definitions.get(id);
}

function snapshotRenderPlugins(project){
  return {
    definitions: new Map((project.plugins ?? []).filter(ref => ref.enabled && loadedPlugins.has(ref.id))
      .map(ref => [ref.id, loadedPlugins.get(ref.id)])),
    bypassed: new Set(),
  };
}

function pluginBypassStatus(renderPlugins){
  var names = [...renderPlugins.bypassed];
  return names.length ? ' プラグインをバイパスしました（' + names.join('、') + '）。' : '';
}

function removeTrackPluginEffect(track, id){
  if (!track.pluginEffects?.includes(id)) return;
  var remaining = track.pluginEffects.filter(item => item !== id);
  if (remaining.length) track.pluginEffects = remaining;
  else delete track.pluginEffects;
}

function trackUsesPlugin(track, id){
  return track.pluginInstrument === id || track.pluginEffects?.includes(id);
}

function updatePluginTracks(id){
  var tracks = state.tracks.filter(track => trackUsesPlugin(track, id));
  if (tracks.length) releaseMidiNotes();
  var thawed = false;
  tracks.forEach(function(track){
    if (track.frozen){
      delete track.frozen;
      delete track.freezeFader;
      refreshAccompaniment(track, Object.keys(track.accompaniment ?? {}));
      thawed = true;
      syncFreezeControls(track);
    }
    graph?.applyTrackFx(track);
  });
  if (thawed){
    syncTrackList();
    syncMidiStatus();
  }
}

function playPitchedNote(c, g, track, midi, time, duration, velocity = DEFAULT_VELOCITY, dest = g.inputs.get(track).gain, gateSample = false){
  var plugin = g.getPlugin(track.pluginInstrument);
  if (plugin){
    try { return playPluginVoice(c, plugin, dest, midi, time, duration, velocity); }
    catch (error){ g.onPluginError(plugin, error); }
  }
  if (track.type === 'sampler'){
    var zone = samplerZone(track.keymap, midi);
    if (zone) playSample(c, g, track, time, velocity, zone.sample, dest, gateSample ? duration : null, samplerClipBuffer(zone));
    return;
  }
  var bass = track.type === 'bass';
  var softness = (MAX_VELOCITY - velocity) / (MAX_VELOCITY - 1);
  var instrumentTone = track.instrumentTone;
  var tone = instrumentTone
    ? { ...WIND_DEFAULTS, filterAttack: 0, vibratoDelay: 60, ...instrumentTone }
    : track.windTone;
  var cutoff = (tone?.cutoff ?? (bass ? 320 : 3200)) * 2 ** (-2 * softness * track.velocityCutoff);
  var extraAttack = 0.04 * softness * track.velocityAttack;
  // 短いノートでは、伸ばしたアタックがリリースに重ならないようにする。
  if (duration !== null) extraAttack = Math.min(extraAttack, Math.max(0, duration - 0.048));
  var attack = (tone ? tone.attack / 1000 : 0.008) + extraAttack;
  if (duration !== null) attack = Math.min(attack, duration * 0.8);
  return playSynth(c, dest, midi, time, duration,
                   bass ? 'triangle' : track.waveform, cutoff, tone?.resonance ?? (bass ? 0.7 : 4),
                   velocity, attack, track.quality, tone, g.midiControls(track), instrumentTone);
}

function stereoMeter(c, source){
  var splitter = c.createChannelSplitter(2);
  source.connect(splitter);
  var channels = [0, 1].map(function(channel){
    var analyser = c.createAnalyser();
    analyser.fftSize = METER_FFT_SIZE;
    splitter.connect(analyser, channel);
    return analyser;
  });
  return channels;
}


var DEFAULT_DUCK = { enabled: false, depth: 55, release: 180 };
var DUCK_ATTACK = 0.003;

function frozenFaderGain(track){
  // フリーズ音声に焼き込まれたフェーダー値を基準に補正する。
  return track.freezeFader > 0 ? track.vol / track.freezeFader : 1;
}

function trackInsertWorklet(){
  class TrackInsertProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors(){
      var descriptors = [];
      for (var [key, effect] of Object.entries(TRACK_INSERTS)){
        descriptors.push({ name: key, defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' });
        for (var [param, [, defaultValue, minValue, maxValue]] of Object.entries(effect.controls)){
          descriptors.push({ name: key + '.' + param, defaultValue, minValue, maxValue, automationRate: 'k-rate' });
        }
      }
      return descriptors;
    }
    constructor(){
      super();
      this.phase = 0;
      this.holdFrames = 0;
      this.channels = Array.from({ length: 2 }, () => ({
        tone: 0, held: 0, feedback: 0, allpass: new Float64Array(4),
      }));
    }
    process(inputs, outputs, params){
      var input = inputs[0], output = outputs[0];
      var distortion = params.distortion[0] === 1;
      var crusher = params.bitcrusher[0] === 1;
      var phaser = params.phaser[0] === 1;
      var drive = 10 ** (params['distortion.drive'][0] / 20);
      var saturation = 1 / Math.tanh(drive);
      var tone = 1 - Math.exp(-2 * Math.PI * params['distortion.tone'][0] / sampleRate);
      var levels = 2 ** (params['bitcrusher.bits'][0] - 1);
      var reduction = params['bitcrusher.reduction'][0];
      var rate = params['phaser.rate'][0] / sampleRate;
      var depth = params['phaser.depth'][0] / 100;
      var feedback = params['phaser.feedback'][0] / 100;
      if (!crusher) this.holdFrames = 0;
      if (!phaser) this.phase = 0;

      for (var frame = 0; frame < output[0].length; frame++){
        var hold = crusher && this.holdFrames > 0;
        if (crusher) this.holdFrames = hold ? this.holdFrames - 1 : reduction - 1;
        var coefficient;
        if (phaser){
          var frequency = 900 * 2 ** (2 * depth * Math.sin(this.phase * 2 * Math.PI));
          var tangent = Math.tan(Math.PI * frequency / sampleRate);
          coefficient = (tangent - 1) / (tangent + 1);
          this.phase = (this.phase + rate) % 1;
        }
        for (var channel = 0; channel < output.length; channel++){
          var current = this.channels[channel];
          var sample = input[channel]?.[frame] ?? 0;
          if (distortion){
            current.tone += tone * (Math.tanh(drive * sample) * saturation - current.tone);
            sample = current.tone;
          } else {
            current.tone = 0;
          }
          if (crusher){
            if (!hold){
              var quantized = Math.round(sample * levels);
              current.held = Math.max(-levels, Math.min(levels - 1, quantized)) / levels;
            }
            sample = current.held;
          }
          if (phaser){
            var wet = sample + feedback * current.feedback;
            for (var stage = 0; stage < current.allpass.length; stage++){
              var filtered = coefficient * wet + current.allpass[stage];
              current.allpass[stage] = wet - coefficient * filtered;
              wet = filtered;
            }
            current.feedback = wet;
            sample = (sample + wet) * 0.5;
          }
          output[channel][frame] = sample;
        }
      }
      if (!phaser){
        for (var current of this.channels){
          current.allpass.fill(0);
          current.feedback = 0;
        }
      }
      return true;
    }
  }
  registerProcessor('muse-track-inserts', TrackInsertProcessor);
}

async function loadTrackInserts(c){
  var url = URL.createObjectURL(new Blob([
    'var TRACK_INSERTS = ', JSON.stringify(TRACK_INSERTS), ';\n',
    '(', trackInsertWorklet.toString(), ')();',
  ], { type: 'text/javascript' }));
  try {
    await c.audioWorklet.addModule(url);
  } catch (error){
    throw new Error('トラックエフェクトを初期化できませんでした。', { cause: error });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function usesMasterBus(project, routing){
  return routing === 'mix' || (routing === 'stem' && project.mastering?.applyToStems === true);
}

function buildGraph(c, withMeters = false, project = state, routing = 'mix', insertsReady = false, renderPlugins = null){
  function getPlugin(id){
    return renderPlugins ? renderPlugins.definitions.get(id) : activePlugin(project, loadedPlugins, id);
  }
  function onPluginError(plugin, error){
    if (!renderPlugins){
      reportPluginError(plugin, error);
      return;
    }
    if (!renderPlugins.bypassed.has(plugin.name)) console.error(error);
    renderPlugins.bypassed.add(plugin.name);
  }
  var maximizer = null;
  var bypassMaster = !usesMasterBus(project, routing);
  var mix = c.createGain();
  var masterMeter = null;
  var mixMonitor, referenceMonitor, referenceLevel;
  var masterQuality = (routing === 'freeze' || routing === 'analysis') ? null : createQualityChain(c);
  if (masterQuality) mix.connect(masterQuality.input);
  var masterSource = masterQuality?.output ?? mix;
  if (bypassMaster) masterSource.connect(c.destination);
  else {
    var master = c.createGain();
    var compressor = c.createDynamicsCompressor();
    var multiband, firstStage, finalStage;
    var output = c.createGain();
    var limiter = createLimiter(c, output);
    if (withMeters) masterMeter = stereoMeter(c, output);

    if (withMeters){
      mixMonitor = c.createGain();
      referenceMonitor = c.createGain();
      referenceLevel = c.createGain();
      referenceMonitor.gain.value = 0;
      output.connect(mixMonitor).connect(c.destination);
      referenceLevel.connect(referenceMonitor).connect(c.destination);
    } else {
      output.connect(c.destination);
    }

    var chorusDelay = c.createDelay(0.05);
    chorusDelay.delayTime.value = 0.02;
    var chorusLfo = c.createOscillator();
    var chorusDepth = c.createGain();
    var chorusWet = c.createGain();
    chorusLfo.connect(chorusDepth);
    chorusDepth.connect(chorusDelay.delayTime);
    chorusLfo.start();

    masterSource.connect(master);
    masterSource.connect(chorusDelay);
    chorusDelay.connect(chorusWet);
    chorusWet.connect(master);
  }

  var delayInput = c.createGain();
  var delay = c.createDelay(MAX_DELAY_SECONDS);
  var fb = c.createGain();
  var damp = c.createBiquadFilter();
  damp.type = 'lowpass';
  // フィードバックの各周回でローパスの共振による増幅を避ける。
  damp.Q.value = -3.0103;
  var delayWet = c.createGain();
  var legacyDelayWet = c.createGain();
  delayInput.connect(delay);
  delay.connect(damp); damp.connect(fb); fb.connect(delay);
  damp.connect(delayWet); delayWet.connect(mix);
  delay.connect(legacyDelayWet); legacyDelayWet.connect(mix);

  var verb = c.createConvolver();
  var reverbPreset;
  var verbWet = c.createGain();
  verb.connect(verbWet);
  verbWet.connect(mix);

  var inputs = new Map();
  var channels = new Map();
  var folderBuses = new Map();
  var folderRouting = routing === 'mix' || routing === 'stem';
  var outputDestinations = { dry: mix, reverbSend: verb, delaySend: delayInput };
  var duckSources = new Set();
  var spectrum = withMeters ? c.createAnalyser() : null;
  var spectrumSource = null;
  if (spectrum) spectrum.fftSize = EQ_FFT_SIZE;

  function selectSpectrum(track){
    var source = channels.get(track)?.output || null;
    if (source === spectrumSource) return spectrum;
    if (spectrumSource) spectrumSource.disconnect(spectrum);
    if (source) source.connect(spectrum);
    spectrumSource = source;
    return spectrum;
  }

  function trackInput(source, destination, meter = withMeters){
    var gain = c.createGain();
    gain.gain.value = source.vol;
    var pan = c.createStereoPanner ? c.createStereoPanner() : null;
    if (pan){
      pan.pan.value = source.pan;
      gain.connect(pan);
    }
    var output = pan || gain;
    output.connect(destination);
    return { gain: gain, pan: pan, output: output, meter: meter ? stereoMeter(c, output) : null };
  }

  function syncFolderMix(){
    if (!folderRouting) return;
    // センドは既存の共有エフェクトへ送り、フォルダの音量・パンを各経路にも反映する。
    var active = new Set(project.folders ?? []);
    for (var folder of active){
      var buses = folderBuses.get(folder);
      if (!buses){
        buses = Object.fromEntries(Object.entries(outputDestinations).map(function([key, destination]){
          return [key, trackInput(folder, destination, false)];
        }));
        folderBuses.set(folder, buses);
      }
      Object.values(buses).forEach(function(bus){
        var volume = folder.mute ? 0 : folder.vol;
        if (withMeters){
          bus.gain.gain.setTargetAtTime(volume, c.currentTime, 0.005);
          bus.pan?.pan.setTargetAtTime(folder.pan, c.currentTime, 0.005);
        } else {
          bus.gain.gain.value = volume;
          if (bus.pan) bus.pan.pan.value = folder.pan;
        }
      });
    }
    channels.forEach(function(channel, track){
      var buses = folderBuses.get(trackFolder(track, project));
      function route(key, source){
        var destination = buses?.[key].gain ?? outputDestinations[key];
        var previous = channel.destinations[key];
        if (previous === destination) return;
        if (previous) source.disconnect(previous);
        source.connect(destination);
        channel.destinations[key] = destination;
      }
      route('dry', channel.output);
      if (channel.sends) SEND_KEYS.forEach(key => route(key, channel.sends[key]));
    });
    folderBuses.forEach(function(buses, folder){
      if (active.has(folder)) return;
      Object.values(buses).forEach(bus => bus.output.disconnect());
      folderBuses.delete(folder);
    });
  }

  function duckControl(input){
    var gain = c.createGain();
    var clamp = c.createWaveShaper();
    // ヒットが重なっても減衰量を深さの設定以内に収める。
    clamp.curve = new Float32Array([0, 0, -1]);
    var depth = c.createGain();
    depth.gain.value = 0;
    clamp.connect(depth).connect(gain.gain);
    input.connect(gain);
    return { gain: gain, clamp: clamp, depth: depth };
  }

  function triggerDuck(track, time){
    var control = channels.get(track).duck;
    var settings = track.sidechain;
    var pulse = c.createConstantSource();
    pulse.offset.setValueAtTime(0, time);
    pulse.offset.linearRampToValueAtTime(1, time + DUCK_ATTACK);
    var end = time + DUCK_ATTACK + settings.release / 1000;
    pulse.offset.linearRampToValueAtTime(0, end);
    control.depth.gain.setValueAtTime(settings.depth / 100, time);
    pulse.connect(control.clamp);
    pulse.start(time);
    pulse.stop(end);
    duckSources.add(pulse);
    pulse.onended = function(){
      duckSources.delete(pulse);
      pulse.disconnect();
    };
  }

  function resetDuck(){
    duckSources.forEach(function(pulse){ pulse.disconnect(); });
    duckSources.clear();
  }

  var onInsertError;

  function addChannel(track){
    if (track.frozen){
      var playback = c.createGain();
      var trim = c.createGain();
      trim.gain.value = routing === 'analysis' ? 1 : frozenFaderGain(track);
      playback.connect(trim);
      var frozenDuck = duckControl(trim);
      if (!folderRouting) frozenDuck.gain.connect(mix);
      inputs.set(track, { meter: withMeters ? stereoMeter(c, frozenDuck.gain) : null });
      channels.set(track, { frozen: track.frozen, playback: playback, trim: trim,
                            duck: frozenDuck, output: frozenDuck.gain, destinations: {} });
      return;
    }
    var sources = track.type === 'drum' ? track.parts : [track];
    var eqInput = c.createGain();
    var equalized = c.createGain();
    var pluginOutput = c.createGain();
    var quality = createQualityChain(c);
    var dynamics = c.createGain();
    var duck = duckControl(dynamics);
    if (!folderRouting) duck.gain.connect(mix);
    var output = duck.gain;
    if (track.type === 'drum'){
      // パートごとのミックスを維持したまま、ドラム全体を操作する。
      var drumBus = trackInput(track, quality.input);
      pluginOutput.connect(drumBus.gain);
      inputs.set(track, drumBus);
    } else {
      pluginOutput.connect(quality.input);
    }
    var sends = {};
    SEND_KEYS.forEach(function(key){
      var send = sends[key] = c.createGain();
      send.gain.value = track[key];
      output.connect(send);
      if (!folderRouting && routing !== 'analysis') send.connect(outputDestinations[key]);
    });
    var midi;
    if (supportsMidiLanes(track)){
      var pitch = c.createConstantSource();
      pitch.offset.value = 0;
      pitch.start();
      var lfo = c.createOscillator();
      lfo.frequency.value = 5;
      var mod = c.createGain();
      mod.gain.value = 0;
      lfo.connect(mod);
      lfo.start();
      var expression = c.createGain();
      var channelVolume = c.createGain();
      var channelPan = c.createStereoPanner();
      expression.connect(channelVolume);
      channelVolume.connect(channelPan);
      channelPan.connect(eqInput);
      midi = { pitch, lfo, mod, expression,
        channelVolume, channelPan, params: { pitch: pitch.offset, cc1: mod.gain, cc11: expression.gain, cc7: channelVolume.gain, cc10: channelPan.pan } };

    }
    sources.forEach(function(source){
      inputs.set(source, trackInput(source, midi?.expression ?? eqInput));
    });
    channels.set(track, { sources: sources, eqInput: eqInput, equalized: equalized,
                          output: output, duck: duck, quality: quality, dynamics: dynamics,
                          sends: sends, destinations: {}, midi: midi, bands: [], filters: [], pluginOutput, pluginNodes: [] });
    applyTrackFx(track);
  }

  function applyPluginEffects(track, channel){
    var chain = (track.pluginEffects ?? []).map(getPlugin).filter(Boolean);
    if (channel.pluginChain && chain.length === channel.pluginChain.length &&
        chain.every((plugin, index) => plugin === channel.pluginChain[index])) return;
    channel.equalized.disconnect();
    channel.pluginNodes.forEach(node => node.disconnect());
    channel.pluginChain = chain;
    channel.pluginNodes = [];
    var tail = channel.equalized;
    for (var plugin of chain){
      try {
        var node = createPluginEffect(c, plugin);
        tail.connect(node);
        tail = node;
        channel.pluginNodes.push(node);
      } catch (error){
        onPluginError(plugin, error);
      }
    }
    tail.connect(channel.pluginOutput);
  }

  function applyTrackFx(track){
    var channel = channels.get(track);
    if (!channel || channel.frozen) return;
    applyPluginEffects(track, channel);
    channel.quality.apply(track.quality);
    var settings = track.trackCompressor;
    var compressor = channel.compressor;
    if (settings.enabled){
      compressor ??= channel.compressor = c.createDynamicsCompressor();
      compressor.threshold.value = settings.threshold;
      compressor.ratio.value = settings.ratio;
      compressor.knee.value = 0;
      compressor.attack.value = settings.attack / 1000;
      compressor.release.value = settings.release / 1000;
    }
    if (channel.compressorEnabled !== settings.enabled){
      channel.quality.output.disconnect();
      compressor?.disconnect();
      if (settings.enabled) channel.quality.output.connect(compressor).connect(channel.dynamics);
      else channel.quality.output.connect(channel.dynamics);
      channel.compressorEnabled = settings.enabled;
    }
    if (insertsReady && usesTrackInserts(track) && !channel.inserts){
      channel.inserts = new AudioWorkletNode(c, 'muse-track-inserts', {
        channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2],
      });
      channel.inserts.onprocessorerror = function(){
        var message = '「' + track.name + '」のトラックエフェクト処理が停止しました。';
        if (onInsertError) onInsertError(new Error(message));
        else if (withMeters) setStatus(message);
      };
      channel.inserts.connect(channel.equalized);
      channel.connected = false;
    }
    if (channel.inserts){
      var parameters = channel.inserts.parameters;
      Object.entries(track.inserts).forEach(function([key, effect]){
        parameters.get(key).value = Number(effect.enabled);
        Object.keys(TRACK_INSERTS[key].controls).forEach(function(param){
          parameters.get(key + '.' + param).value = effect[param];
        });
      });
    }
    var bands = track.eq.enabled ? track.eq.bands : [];
    var reconnect = bands.length !== channel.filters.length || !channel.connected;
    var filters = bands.map(function(band, index){
      var filter = channel.filters[index];
      var previous = channel.bands[index];
      if (previous && previous.type === band.type && previous.frequency === band.frequency &&
          previous.gain === band.gain && previous.q === band.q){
        return filter;
      }
      var shelf = band.type === 'lowshelf' || band.type === 'highshelf';
      if (filter instanceof BiquadFilterNode && (!shelf || band.q === SHELF_Q)){
        configureBiquad(filter, band);
        return filter;
      }
      reconnect = true;
      return createEqFilter(c, band);
    });
    if (reconnect){
      channel.eqInput.disconnect();
      channel.filters.forEach(function(filter){ filter.disconnect(); });
      var output = channel.eqInput;
      filters.forEach(function(filter){
        output.connect(filter);
        output = filter;
      });
      output.connect(channel.inserts ?? channel.equalized);
      channel.connected = true;
    }
    channel.filters = filters;
    channel.bands = bands.map(function(band){ return { ...band }; });
  }

  function automationParam(track, key){
    if (track.frozen) return;
    var input = inputs.get(track);
    if (key === 'vol') return input.gain.gain;
    if (key === 'pan') return input.pan?.pan;
    return channels.get(track).sends[key].gain;
  }

  function syncTracks(){
    var active = new Set(project.tracks);
    channels.forEach(function(channel, track){
      if (active.has(track) && channel.frozen === track.frozen) return;
      if (channel.output === spectrumSource) selectSpectrum(null);
      channel.duck.gain.disconnect();
      channel.duck.depth.disconnect();
      if (channel.frozen){
        stopFrozenPlayback(track);
        channel.trim.disconnect();
        channel.playback.disconnect();
        inputs.delete(track);
        channels.delete(track);
        return;
      }
      channel.sources.forEach(function(source){
        var input = inputs.get(source);
        input.gain.disconnect();
        if (input.pan) input.pan.disconnect();
        inputs.delete(source);
      });
      if (track.type === 'drum'){
        var bus = inputs.get(track);
        bus.gain.disconnect();
        if (bus.pan) bus.pan.disconnect();
        inputs.delete(track);
      }
      if (channel.midi){
        var midi = channel.midi;
        midi.disposed = true;
        midi.pitch.stop();
        midi.lfo.stop();
        midi.pitch.disconnect();
        midi.lfo.disconnect();
        midi.mod.disconnect();
        midi.expression.disconnect();
        midi.channelVolume.disconnect();
        midi.channelPan.disconnect();
      }
      channel.eqInput.disconnect();
      channel.inserts?.disconnect();
      channel.equalized.disconnect();
      channel.pluginNodes.forEach(node => node.disconnect());
      channel.pluginOutput.disconnect();
      channel.quality.output.disconnect();
      channel.compressor?.disconnect();
      channel.dynamics.disconnect();
      channel.filters.forEach(function(filter){ filter.disconnect(); });
      Object.values(channel.sends).forEach(function(send){ send.disconnect(); });
      channels.delete(track);
    });
    project.tracks.forEach(function(track){
      if (!channels.has(track)) addChannel(track);
    });
    syncFolderMix();
  }

  function applyFx(){
    if (reverbPreset !== project.reverbPreset){
      reverbPreset = project.reverbPreset;
      verb.buffer = impulseResponse(c, reverbPreset);
    }
    verbWet.gain.value = project.reverbEnabled ? project.reverbMix * 0.9 : 0;
    var legacy = project.delayDivision === 'legacy';
    delayInput.gain.value = project.delayEnabled ? 1 : 0;
    delayWet.gain.value = project.delayEnabled && !legacy ? project.delayMix : 0;
    legacyDelayWet.gain.value = project.delayEnabled && legacy ? project.delayMix * 0.72 : 0;
    delay.delayTime.value = delaySeconds(project);
    fb.gain.value = project.delayEnabled ? project.delayFeedback : 0;
    damp.frequency.value = project.delayCutoff;
    masterQuality?.apply(project.quality);
    if (bypassMaster) return;

    master.gain.value = project.master;

    var processing = withMeters ? (masterPreview ?? project) : project;
    var strength = processing.compressor.strength / 100;
    compressor.threshold.value = -40 * strength;
    compressor.ratio.value = 1 + 11 * strength;
    var settings = processing.mastering ?? DEFAULT_MASTERING;
    if (settings.multiband.enabled){
      multiband ??= createMultiband(c);
      multiband.apply(settings.multiband);
    }
    var useMaximizer = maximizer && settings.maximizer.enabled;
    if (useMaximizer){
      MAXIMIZER_FIELDS.forEach(([key]) => { maximizer.parameters.get(key).value = settings.maximizer[key]; });
    }
    var first = settings.multiband.enabled ? multiband.input : processing.compressor.enabled ? compressor : null;
    var last = useMaximizer ? maximizer : processing.limiter.enabled ? limiter.input : output;
    if (first !== firstStage || last !== finalStage){
      master.disconnect();
      compressor.disconnect();
      multiband?.output.disconnect();
      maximizer?.disconnect();
      master.connect(first ?? last);
      if (first) (first === compressor ? compressor : multiband.output).connect(last);
      if (useMaximizer) maximizer.connect(output);
      firstStage = first;
      finalStage = last;
    }

    limiter.setStrength(processing.limiter.strength);
    limiter.setOversample(project.quality.oversample);

    chorusDepth.gain.value = project.chorus.depth / 1000;
    chorusLfo.frequency.value = project.chorus.rate;
    chorusWet.gain.value = project.chorus.enabled ? 0.35 : 0;
  }
  syncTracks();
  applyFx();
  return { inputs: inputs, getPlugin, onPluginError, syncTracks: syncTracks, syncFolderMix: syncFolderMix, applyFx: applyFx,
           setInsertErrorHandler(handler){ onInsertError = handler; },
           enableTrackInserts(){
             insertsReady = true;
             project.tracks.forEach(applyTrackFx);
           },
           attachMaximizer(node){
             maximizer?.disconnect();
             maximizer = node;
             applyFx();
           },
           applyTrackFx: applyTrackFx, automationParam: automationParam, masterMeter: masterMeter,
           output: output, mixMonitor: mixMonitor, referenceMonitor: referenceMonitor, referenceLevel: referenceLevel,
           selectSpectrum: selectSpectrum, triggerDuck: triggerDuck, resetDuck: resetDuck,
           updateFrozenFader: function(track){
             channels.get(track)?.trim?.gain.setTargetAtTime(frozenFaderGain(track), c.currentTime, 0.005);
           },
           midiControls: function(track){ return channels.get(track)?.midi; },
           frozenInput: function(track){ return channels.get(track).playback; } };
}

function syncTrackInput(source){
  var input = graph?.inputs.get(source);
  if (!input) return;
  input.gain.gain.value = source.vol;
  if (input.pan) input.pan.pan.value = source.pan;
}

var liveTrackInserts;
var transportStartRequest = 0;

function ensureCtx(){
  if (!ctx){
    var AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ sampleRate: RENDER_SAMPLE_RATE });
    graph = buildGraph(ctx, true);
    liveTrackInserts = loadTrackInserts(ctx).then(function(){
      graph.enableTrackInserts();
      return true;
    }).catch(function(error){
      if (state.tracks.some(usesTrackInserts)) setStatus(error.message);
      return false;
    });
    void setupLoudness(ctx, graph.output);
    void createMaximizer(ctx).then(function(node){
      node.onprocessorerror = function(){
        graph.attachMaximizer(null);
        $('maximizerStatus').value = 'マキシマイザーの再生処理が停止しました。';
      };
      graph.attachMaximizer(node);
    }).catch(function(error){
      $('maximizerStatus').value = 'マキシマイザーを初期化できませんでした。' + error.message;
    });
  }
  wakeMixerMeters();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function grooveSwing(project, track){
  return track?.swing ?? project.swing;
}

function grooveHumanize(project, track){
  return track?.humanize ?? project.humanize;
}

function grooveSettings(project, track){
  return track?.groove ?? project.groove ?? DEFAULT_GROOVE;
}

function findGrooveTemplate(templates, id){
  if (typeof id !== 'string') return undefined;
  if (Object.hasOwn(GROOVE_PRESETS, id)) return GROOVE_PRESETS[id];
  var match = /^user:(0|[1-9][0-9]*)$/.exec(id);
  return match ? templates?.[Number(match[1])] : undefined;
}

function grooveTemplateOffset(project, track, position){
  var settings = grooveSettings(project, track);
  if (!settings.enabled || !settings.amount) return 0;
  var template = findGrooveTemplate(project.grooveTemplates, settings.template);
  var step = Math.round(position / TICKS_PER_STEP);
  var difference = position - step * TICKS_PER_STEP;
  // プリセットは16分グリッド上の音に適用し、意図的な3連符や微調整を維持する。
  if (Object.hasOwn(GROOVE_PRESETS, settings.template) && difference !== 0) return 0;
  var target = template.offsets[step % template.offsets.length];
  return target === null ? 0 : (target - difference) * settings.amount / 100;
}

// 発音位置と音色から同じ揺らぎを再現し、ループ・保存・書き出しで揃える。
function grooveRandom(key, position, salt){
  var hash = 2166136261 ^ salt;
  var text = key + ':' + position;
  for (var index = 0; index < text.length; index++){
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0xffffffff;
}

function groovePosition(project, track, key, position, firstTick, endTick, tempoOffset = 0){
  // 16分音符の裏拍に適用し、3連符の位置は維持する。
  var offset = position % (2 * TICKS_PER_STEP) === TICKS_PER_STEP
    ? grooveSwing(project, track) * TICKS_PER_STEP : 0;
  var templateOffset = grooveTemplateOffset(project, track, position);
  var humanize = grooveHumanize(project, track);
  var shifted = position + offset + templateOffset;
  if (!humanize.enabled || !humanize.amount){
    return templateOffset === 0 ? shifted : Math.max(firstTick, Math.min(endTick - 0.001, shifted));
  }
  var preset = HUMANIZE_PRESETS[humanize.preset];
  var jitter = (2 * grooveRandom(key, position, 0) - 1) * preset.timing * humanize.amount / 100;
  return Math.max(firstTick, Math.min(endTick - 0.001, shifted + jitter * TICKS_PER_BEAT * tempoAtTick(project, shifted + tempoOffset) / 60));
}

function grooveVelocity(project, track, key, position, velocity){
  var humanize = grooveHumanize(project, track);
  if (!humanize.enabled || !humanize.amount) return velocity;
  var variation = HUMANIZE_PRESETS[humanize.preset].velocity;
  var change = (2 * grooveRandom(key, position, 1) - 1) * variation * humanize.amount / 100;
  return Math.max(1, Math.min(MAX_VELOCITY, Math.round(velocity + change)));
}

// 1回目の再生と書き出しで同じ判定を使い、ループごとに判定を変える。
function drumStepTriggers(part, position, pass){
  var chance = part.stepSettings[position]?.chance ?? DEFAULT_DRUM_CHANCE;
  return chance === DEFAULT_DRUM_CHANCE || (chance > 0 &&
    grooveRandom(part.id, position, pass + 2) * 100 < chance);
}

function forEachDrumStrike(project, track, part, position, firstTick, endTick, pass, visit, tempoOffset = 0){
  if (position >= endTick || !drumStepTriggers(part, position, pass)) return;
  var start = groovePosition(project, track, part.id, position, firstTick, endTick, tempoOffset);
  var count = part.stepSettings[position]?.roll ?? 1;
  var velocity = grooveVelocity(project, track, part.id, position, drumVelocity(part, position));
  var span = Math.min(endTick, position + TICKS_PER_STEP) - Math.max(position, start);
  for (var strike = 0; strike < count; strike++){
    visit(start + strike * span / count, velocity, count > 1 ? span / count : TICKS_PER_STEP);
  }
}

function forEachDrumHitAtTick(part, tick, hit){
  if (part.steps[tick]) hit(tick);
  part.fractionalHits.forEach(function(position){
    if (position >= tick && position < tick + 1) hit(position);
  });
}

/* ---------- テイクとコンピング ---------- */
var MAX_TRACK_TAKES = 64;
var DRUM_MIDI_NOTES = [36, 38, 42, 39, 45];

function supportsTakes(track){
  return !!track && ['synth', 'bass', 'sampler', 'drum'].includes(track.type);
}

function compTakeAt(track, tick){
  var id = track.comp?.[Math.floor(tick / TICKS_PER_BAR) + 1];
  return id === undefined ? undefined : track.takes.find(take => take.id === id);
}

// 元のパターンや前のテイクのノートが、切り替え先の小節に重ならないようにする。
function compNoteEnd(track, tick, end){
  if (!track.comp) return end;
  var firstBar = Math.floor(tick / TICKS_PER_BAR) + 1;
  var source = track.comp[firstBar];
  for (var bar = firstBar; bar * TICKS_PER_BAR < end; bar++){
    if (track.comp[bar + 1] !== source) return bar * TICKS_PER_BAR;
  }
  return end;
}

function forEachCompNote(track, visit){
  forEachNote(track, function(midi, tick, velocity){
    if (!compTakeAt(track, tick)) visit(midi, tick, velocity, noteLength(track, midi, tick));
  });
  if (!track.comp) return;
  track.takes?.forEach(function(take){
    take.events.forEach(function(event){
      if (compTakeAt(track, event.tick) === take) visit(event.midi, event.tick, event.velocity, event.length);
    });
  });
}

function forEachCompDrumHit(track, part, row, visit){
  drumHitPositions(part).forEach(function(tick){
    if (!compTakeAt(track, tick)) visit(part, tick);
  });
  if (!track.comp) return;
  track.takes?.forEach(function(take){
    var takePart = clipPattern(track, take).parts[row];
    drumHitPositions(takePart).forEach(function(tick){
      if (compTakeAt(track, tick) === take) visit(takePart, tick);
    });
  });
}

function validateTrackTakes(track){
  if (track.takes === undefined && track.comp === undefined) return;
  var maxBars = Math.ceil(MAX_TICKS / TICKS_PER_BAR);
  var ids = new Map();
  if (!supportsTakes(track) || !Array.isArray(track.takes) || track.takes.length > MAX_TRACK_TAKES ||
      !track.takes.every(function(take){
        if (!take || !Number.isSafeInteger(take.id) || take.id < 1 || ids.has(take.id) ||
            typeof take.name !== 'string' || !take.name.trim() || take.name.length > MAX_TRACK_NAME ||
            !Number.isInteger(take.firstBar) || !Number.isInteger(take.lastBar) ||
            !inRange(take.firstBar, 1, take.lastBar) || take.lastBar > maxBars ||
            !Array.isArray(take.events) || !take.events.length) return false;
        var keys = new Set();
        var valid = take.events.every(function(event){
          var row = track.type === 'drum' ? event?.row : event?.midi;
          if (!event || !Number.isInteger(row) || !inRange(row, 0, track.type === 'drum' ? DRUMS.length - 1 : 127) ||
              !Number.isInteger(event.tick) || event.tick < (take.firstBar - 1) * TICKS_PER_BAR ||
              event.tick >= Math.min(take.lastBar * TICKS_PER_BAR, MAX_TICKS) ||
              !Number.isInteger(event.velocity) || !inRange(event.velocity, 1, MAX_VELOCITY) ||
              event.settings !== undefined ||
              (event.length !== undefined && (track.type === 'drum' ||
                !inRange(event.length, 1, Math.min(MAX_TICKS, take.lastBar * TICKS_PER_BAR) - event.tick)))) return false;
          var key = row + ':' + event.tick;
          if (keys.has(key)) return false;
          keys.add(key);
          return true;
        });
        if (valid) ids.set(take.id, take);
        return valid;
      })) throw new Error('テイクの名前、範囲、または演奏データが不正です。');
  if (track.comp !== undefined && (!track.comp || typeof track.comp !== 'object' || Array.isArray(track.comp) ||
      !Object.entries(track.comp).every(function([key, id]){
        var bar = Number(key), take = ids.get(id);
        return String(bar) === key && Number.isInteger(bar) && take && inRange(bar, take.firstBar, take.lastBar);
      }))) throw new Error('コンピングの小節範囲またはテイクの指定が不正です。');
}

function audibleTracks(project){
  var soloActive = anySolo(project);
  return project.tracks.filter(function(track){ return trackAudible(track, soloActive, project); });
}
// Trigger times share the same fractional positions and groove as sequenced audio.
function scheduleDucking(c, g, tick, time, project, targets, sources, firstTick, endTick, pass = 0){
  var hits = new Map();
  targets.forEach(function(target){
    var settings = target.sidechain;
    if (!settings?.enabled || !settings.depth) return;
    var trigger = project.tracks[settings.trigger];
    if (!sources.has(trigger) || trackFolder(trigger, project)?.vol === 0 || (trigger.frozen && tick >= trigger.frozen.stepCount * TICKS_PER_STEP)) return;
    if (!hits.has(trigger)){
      var volumePoints = !trigger.frozen && project.automationEnabled && trigger.automation.vol;
      var volume = volumePoints ? automationValue(volumePoints, tick) : trigger.vol;
      if (volume === 0 && (!trigger.frozen || trigger.freezeFader > 0)){
        hits.set(trigger, []);
        return;
      }
      var positions = [];
      var key = trigger.type === 'drum' ? 'kick' : 'sample';
      if (key === 'kick'){
        var kick = trigger.parts.find(function(part){ return part.id === 'kick'; });
        if (partAudible(kick, hasPartSolo(trigger)) && kick.vol > 0){
          var take = compTakeAt(trigger, tick);
          var part = take ? clipPattern(trigger, take).parts[DRUMS.findIndex(drum => drum.id === 'kick')] : kick;
          forEachDrumHitAtTick(part, tick, function(position){
            if (drumStepTriggers(part, position, trigger.frozen ? 0 : pass)) positions.push(position);
          });
        }
      } else {
        Object.keys(trigger.hits).forEach(function(hit){
          var position = Number(hit);
          if (position >= tick && position < tick + 1) positions.push(position);
        });
      }
      hits.set(trigger, positions.map(function(position){
        var shifted = groovePosition(project, trigger, key, position, firstTick, endTick);
        return Math.max(c.currentTime, time + secondsBetweenTicks(project, tick, shifted));
      }));
    }
    hits.get(trigger).forEach(function(hitTime){ g.triggerDuck(target, hitTime); });
  });
}

function activeMidiEffects(track){
  var effects = track.midiEffects;
  return effects && (effects.arpeggiator.enabled || effects.noteRepeat.enabled || effects.chordMemory.enabled) ? effects : null;
}

function midiEffectInterval(rate){
  return TICKS_PER_BEAT * 4 / rate;
}

function memorizedPitches(effects, midi){
  var chord = effects.chordMemory;
  return chord.enabled ? MEMORIZED_CHORDS[chord.chord][1].map(interval => midi + interval).filter(pitch => pitch <= 127) : [midi];
}

function arpeggiatedNote(effects, notes, step, random){
  var arp = effects.arpeggiator;
  var pitches = new Map();
  notes.forEach(function({ midi, velocity }){
    for (var pitch of memorizedPitches(effects, midi)){
      for (var octave = 0; octave < arp.octaves && pitch + octave * 12 <= 127; octave++){
        var key = pitch + octave * 12;
        pitches.set(key, Math.max(velocity, pitches.get(key) ?? 0));
      }
    }
  });
  var ordered = Array.from(pitches.keys()).sort((a, b) => a - b);
  if (arp.mode === 'down') ordered.reverse();
  if (arp.mode === 'upDown') ordered.push(...ordered.slice(1, -1).reverse());
  var index = arp.mode === 'random' ? Math.min(ordered.length - 1, Math.floor(random * ordered.length))
    : step % ordered.length;
  var midi = ordered[index];
  return { midi, velocity: pitches.get(midi) };
}

function repeatMidiNote(effects, start, end, visit){
  var repeat = effects.noteRepeat;
  var interval = midiEffectInterval(repeat.rate);
  for (var position = start; position < end; position += interval){
    visit(position, repeat.enabled ? Math.min(end, position + interval * 0.8) : end);
    if (!repeat.enabled) break;
  }
}

// Choose the first grid position inside this scheduler tick, including fractional 32nd-note pulses.
function midiPulseAt(start, interval, tick){
  var step = Math.max(0, Math.ceil((tick - start) / interval));
  return { step, position: start + step * interval };
}

function scheduleMidiEffects(track, effects, notes, pattern, tick, first, end, pass, emit, accepts, clip){
  var arp = effects.arpeggiator, repeat = effects.noteRepeat;
  var held = [];
  forEachNote(track, function(midi, start, velocity){
    if (start < first || start >= Math.min(end, tick + 1) || !accepts(start)) return;
    var limit = clip ? end : compNoteEnd(track, start, end);
    var release = Math.min(limit, start + (noteLength(pattern, midi, start) ?? TICKS_PER_STEP * 0.95));
    if (!arp.enabled && !repeat.enabled) release = soundingNoteEnd(track, release, limit);
    if (release > tick) held.push({ midi, start, release, velocity });
  }, notes);

  if (!arp.enabled){
    held.forEach(function(note){
      var { midi, start, release, velocity } = note;
      var interval = midiEffectInterval(repeat.rate);
      var position = repeat.enabled ? midiPulseAt(start, interval, tick).position : start;
      if (position < tick || position >= Math.min(tick + 1, release)) return;
      var gate = repeat.enabled ? Math.min(release, position + interval * 0.8) : release;
      memorizedPitches(effects, midi).forEach(pitch => emit(pitch, position, gate, velocity));
    });
    return;
  }

  var interval = midiEffectInterval(arp.rate);
  // 同時に押されている音を集め、最も早いノートの開始位置からレートを刻む。
  var onsets = Array.from(new Set(held.map(note => note.start)));
  onsets.forEach(function(start){
    var { step, position } = midiPulseAt(start, interval, tick);
    if (position >= Math.min(tick + 1, end)) return;
    var active = held.filter(note => note.start <= position && note.release > position);
    if (!active.length || active.some(note => note.start < start) || !active.some(note => note.start === start)) return;
    var { midi, velocity } = arpeggiatedNote(effects, active, step, grooveRandom('arp', position, pass + 17));
    var heldUntil = active.reduce((latest, note) => Math.max(latest, note.release), position);
    var release = Math.min(position + interval * arp.gate / 100, heldUntil);
    repeatMidiNote(effects, position, release, (pulse, gate) => emit(midi, pulse, gate, velocity));
  });
}

function scheduleTick(c, g, tick, time, project = state, tracks = audibleTracks(project),
                      firstTick = 0, endTick = project.stepCount * TICKS_PER_STEP, comparison = null, pass = 0, clipPlayback = null, recordingRange = null){
  var tempoOffset = clipPlayback?.tempoOffset ?? 0;
  function elapsed(first, end){ return secondsBetweenTicks(project, first + tempoOffset, end + tempoOffset); }
  var duration = elapsed(tick, tick + TICKS_PER_STEP);
  tracks.forEach(function(track){
    if (track.frozen) return;
    var take = !clipPlayback && compTakeAt(track, tick);
    var takePattern = take ? clipPattern(track, take) : null;
    function destination(source){
      return clipPlayback ? clipPlayback.destination(source) : sequenceDestination(c, g.inputs.get(source).gain);
    }
    function startTime(key, position){
      var shifted = groovePosition(project, track, key, position, firstTick, endTick, tempoOffset);
      return Math.max(c.currentTime, time + elapsed(tick, shifted));
    }
    if (track.type === 'drum'){
      var partSolo = hasPartSolo(track);
      track.parts.forEach(function(source, index){
        if (!clipPlayback && !partAudible(source, partSolo)) return;
        var part = clipPlayback?.pattern.parts[index] ?? takePattern?.parts[index] ?? source;
        forEachDrumHitAtTick(part, tick, function(position){
          var dest = destination(source);
          forEachDrumStrike(project, track, part, position, firstTick, endTick, pass, function(strike, velocity){
            playKitPart(c, g, track, dest, part.id, Math.max(c.currentTime, time + elapsed(tick, strike)), velocity);
          }, tempoOffset);
        });
      });
    } else if (track.type === 'sample'){
      if (track.audioLayers?.length || recordingRange){
        scheduleSampleTimeline(c, g, track, tick, time, project, firstTick, endTick, recordingRange);
        return;
      }
      Object.entries(track.hits).forEach(function([key, velocity]){
        var position = Number(key);
        if (position < tick || position >= tick + 1) return;
        playSample(c, g, track, startTime('sample', position),
          grooveVelocity(project, track, 'sample', position, velocity));
      });
    } else {
      var comparisonNotes = comparison?.track === track && tick >= comparison.start && tick < comparison.end
        ? comparison.notes : null;
      var notes = clipPlayback?.pattern.notes ?? comparisonNotes ?? takePattern?.notes ?? track.notes;
      var effects = activeMidiEffects(track);
      if (effects){
        var effectStart = clipPlayback?.patternStart ?? firstTick;
        var effectEnd = endTick;
        if (comparison?.track === track){
          if (comparisonNotes){
            effectStart = Math.max(effectStart, comparison.start);
            effectEnd = Math.min(effectEnd, comparison.end);
          } else if (tick < comparison.start) effectEnd = Math.min(effectEnd, comparison.start);
          else effectStart = Math.max(effectStart, comparison.end);
        }
        scheduleMidiEffects(track, effects, notes, clipPlayback?.pattern ?? (comparisonNotes ? {} : takePattern ?? track),
          tick, effectStart, effectEnd, pass, function(midi, position, gate, velocity){
            playPitchedNote(c, g, track, midi, startTime(midi, position), elapsed(position, gate),
              grooveVelocity(project, track, midi, position, velocity), destination(track));
          }, position => clipPlayback || compTakeAt(track, position) === (take || undefined), !!clipPlayback);
        return;
      }
      forEachNote(track, function(midi, position, velocity){
        if (position < tick || position >= tick + 1) return;
        var length = notes === comparisonNotes ? undefined :
          noteLength(clipPlayback?.pattern ?? takePattern ?? track, midi, position);
        var release = position + (length ?? TICKS_PER_STEP * 0.95);
        var limit = clipPlayback ? endTick : compNoteEnd(track, position, endTick);
        var truncated = limit < endTick && release > limit;
        var noteDuration = length === undefined && !truncated && !track.midiAutomation?.cc64 ? duration * 0.95 :
          elapsed(position, soundingNoteEnd(track, Math.min(release, limit), limit));
        playPitchedNote(c, g, track, midi, startTime(midi, position), noteDuration,
          grooveVelocity(project, track, midi, position, velocity),
          destination(track), length !== undefined || truncated);
      }, notes);
    }
  });
}

/* ---------- サンプル ---------- */
var MAX_SAMPLE_BYTES = 12 * 1024 * 1024;
var MAX_SAMPLE_SECONDS = 60;
var MAX_SAMPLER_ZONES = 128;
var SAMPLER_STRETCH = { min: 0.5, max: 2, defaultValue: 1 };
var SAMPLER_PITCH = { min: -24, max: 24, defaultValue: 0 };
var MAX_RECORD_SECONDS = 30;
var sampleBuffers = new WeakMap();
var editedSampleBuffers = new WeakMap();
var DEFAULT_PITCH_CORRECTION = { enabled: false, strength: 100, key: 0, scale: 'chromatic' };
var MAX_AUDIO_NOTE_EDITS = 1200;
var MAX_AUDIO_NOTE_CENTS = 1200;
var samplePitchAnalyses = new WeakMap();
var correctedSampleBuffers = new WeakMap();
var samplerClipBuffers = new WeakMap();
var sampleWaveforms = new WeakMap();
var liveSampleSources = new Map();
var sampleCapture = null;

function sampleFrameRange(buffer, edit){
  var first = Math.min(buffer.length - 1, Math.round(edit.start * buffer.sampleRate));
  var end = Math.min(buffer.length, Math.round(edit.end * buffer.sampleRate));
  return { first: first, length: Math.max(1, end - first) };
}

function sampleClipBuffer(sample, edit, correction, pitchEdits){
  var original = correctedSampleBuffer(sampleBuffers.get(sample), correction, pitchEdits);
  if (!edit) return original;
  var key = JSON.stringify(edit);
  var cached = editedSampleBuffers.get(original);
  if (cached?.key === key) return cached.buffer;

  var { first, length } = sampleFrameRange(original, edit);
  var rate = original.sampleRate;
  var fadeIn = Math.min(length - 1, Math.round(edit.fadeIn * rate));
  var fadeOut = Math.min(length - 1, Math.round(edit.fadeOut * rate));
  if (first === 0 && length === original.length && !fadeIn && !fadeOut && edit.peakDb === null){
    return original;
  }

  var buffer = new AudioBuffer({ length: length, sampleRate: rate, numberOfChannels: original.numberOfChannels });
  var peak = 0;
  for (var ch = 0; ch < buffer.numberOfChannels; ch++){
    var input = original.getChannelData(ch);
    var output = buffer.getChannelData(ch);
    for (var i = 0; i < length; i++){
      var level = input[first + i];
      if (i < fadeIn) level *= i / fadeIn;
      if (length - 1 - i < fadeOut) level *= (length - 1 - i) / fadeOut;
      output[i] = level;
      if (edit.peakDb !== null) peak = Math.max(peak, Math.abs(output[i]));
    }
  }
  if (peak > 0){
    var scale = 10 ** (edit.peakDb / 20) / peak;
    for (var ch = 0; ch < buffer.numberOfChannels; ch++){
      var output = buffer.getChannelData(ch);
      for (var i = 0; i < length; i++) output[i] *= scale;
    }
  }
  editedSampleBuffers.set(original, { key: key, buffer: buffer });
  return buffer;
}

function sampleWaveform(buffer, width){
  var cached = sampleWaveforms.get(buffer);
  if (cached?.width === width) return cached;
  var low = new Float32Array(width), high = new Float32Array(width);
  for (var ch = 0; ch < buffer.numberOfChannels; ch++){
    var data = buffer.getChannelData(ch);
    for (var x = 0; x < width; x++){
      var first = Math.floor(x * data.length / width);
      var end = Math.max(first + 1, Math.floor((x + 1) * data.length / width));
      for (var i = first; i < end; i++){
        low[x] = Math.min(low[x], data[i]);
        high[x] = Math.max(high[x], data[i]);
      }
    }
  }
  var waveform = { width: width, low: low, high: high };
  sampleWaveforms.set(buffer, waveform);
  return waveform;
}

function mountSampleEditor(track, editor){
  var buffer = sampleBuffers.get(track.sample);
  var defaults = { start: 0, end: buffer.duration, fadeIn: 0, fadeOut: 0, peakDb: null };
  var canvas = editor.querySelector('canvas');
  var plot = canvas.getContext('2d');
  var { width, height } = canvas;
  var waveform = sampleWaveform(buffer, width);
  var inputs = editor.querySelectorAll('input:not([name^=pitch])');
  var target = editor.querySelector('[name=peakDb]');
  var reset = editor.querySelector('.sample-normalize-reset');
  var status = editor.querySelector('output');

  function sync(){
    var edit = track.sampleEdit ?? defaults;
    var { first, length } = sampleFrameRange(buffer, edit);
    var startX = first / buffer.length * width;
    var endX = (first + length) / buffer.length * width;
    inputs.forEach(function(input){
      if (input === target) return;
      var value = input.name === 'start' ? first / buffer.sampleRate :
        input.name === 'end' ? (first + length) / buffer.sampleRate : edit[input.name];
      input.value = Number(value.toFixed(8));
      input.max = buffer.duration;
    });
    if (edit.peakDb !== null) target.value = edit.peakDb;
    reset.disabled = edit.peakDb === null;
    status.value = (length / buffer.sampleRate).toFixed(3) + ' 秒' +
      (edit.peakDb === null ? '' : ' ／ ノーマライズ目標 ' + edit.peakDb + ' dBFS');
    plot.clearRect(0, 0, width, height);
    for (var x = 0; x < width; x++){
      plot.fillStyle = x >= startX && x < endX ? '#4cc2ff' : '#697386';
      var y = (1 - waveform.high[x]) * height / 2;
      plot.fillRect(x, y, 1, Math.max(1, (waveform.high[x] - waveform.low[x]) * height / 2));
    }
    plot.fillStyle = '#f0b429';
    plot.fillRect(Math.min(startX, width - 1), 0, 1, height);
    plot.fillRect(Math.min(endX, width - 1), 0, 1, height);
  }

  function update(key, value){
    if (editor.disabled) return;
    var before = track.sampleEdit ?? defaults;
    if (before[key] === value) return;
    editProject(function(){
      var { first, length } = sampleFrameRange(buffer, before);
      track.sampleEdit = { ...before, start: first / buffer.sampleRate,
        end: (first + length) / buffer.sampleRate, [key]: value };
      stopSamples(function(sourceTrack){ return sourceTrack === track; });
    });
    sync();
  }

  inputs.forEach(function(input){
    if (input === target) return;
    input.onchange = function(){
      var edit = track.sampleEdit ?? defaults;
      var value = input.valueAsNumber;
      var { first, length } = sampleFrameRange(buffer, edit);
      var rate = buffer.sampleRate;
      if (Number.isFinite(value)){
        if (input.name === 'start') value = Math.max(0, Math.min(first + length - 1, Math.round(value * rate))) / rate;
        else if (input.name === 'end') value = Math.min(buffer.length, Math.max(first + 1, Math.round(value * rate))) / rate;
        else value = Math.max(0, Math.min(buffer.duration, value));
        update(input.name, value);
      }
      sync();
    };
  });
  editor.querySelector('.sample-normalize').onclick = function(){
    if (!target.reportValidity()) return;
    update('peakDb', target.valueAsNumber);
  };
  reset.onclick = function(){ update('peakDb', null); };
  sync();
  mountPitchCorrection(track, editor, buffer);
  return mountAudioNoteEditor(track, editor.querySelector('.audio-note-editor'));
}

function mountPitchCorrection(track, editor, buffer){
  var enabled = editor.querySelector('[name=pitchEnabled]');
  var strength = editor.querySelector('[name=pitchStrength]');
  var key = editor.querySelector('[name=pitchKey]');
  var scale = editor.querySelector('[name=pitchScale]');
  NOTE_NAMES.forEach((name, index) => key.add(new Option(name, index)));

  function sync(){
    var settings = track.pitchCorrection;
    enabled.checked = settings.enabled;
    strength.value = settings.strength;
    key.value = settings.key;
    scale.value = settings.scale;
    key.disabled = settings.scale === 'chromatic';
  }
  [enabled, strength, key, scale].forEach(function(input){
    input.onchange = function(){
      if (editor.disabled || !strength.validity.valid){
        sync();
        return;
      }
      var settings = { enabled: enabled.checked, strength: strength.valueAsNumber, key: Number(key.value), scale: scale.value };
      correctedSampleBuffer(buffer, settings, track.pitchEdits);
      editProject(function(){
        track.pitchCorrection = settings;
        stopSamples(sourceTrack => sourceTrack === track);
      });
      sync();
    };
  });
  sync();
  if (!track.frozen) correctedSampleBuffer(buffer, track.pitchCorrection, track.pitchEdits);
}

function samplerZone(keymap, midi){
  return keymap.find(function(zone){ return midi >= zone.low && midi <= zone.high; });
}

function samplerClipFrames(original, stretch){
  return Math.max(1, Math.round(original.length / stretch));
}

function samplerClipBuffer(zone){
  var original = sampleBuffers.get(zone.sample);
  var stretch = zone.stretch ?? SAMPLER_STRETCH.defaultValue;
  var pitch = zone.pitch ?? SAMPLER_PITCH.defaultValue;
  if (stretch === 1 && pitch === 0) return original;
  var cached = samplerClipBuffers.get(zone.sample);
  if (cached?.stretch === stretch && cached.pitch === pitch) return cached.buffer;
  var buffer = renderSamplerClip(original, stretch, 2 ** (pitch / 12));
  samplerClipBuffers.set(zone.sample, { stretch, pitch, buffer });
  return buffer;
}

function interpolatedSample(input, position){
  var index = Math.floor(position);
  var first = input[index] ?? 0;
  return first + ((input[index + 1] ?? 0) - first) * (position - index);
}

function filterSamplerChannel(input, pitchRatio){
  // Attenuate frequencies above the new Nyquist limit before pitching up.
  var output = new Float32Array(input.length);
  var angle = 2 * Math.PI * 0.45 / pitchRatio;
  var cosine = Math.cos(angle);
  var sine = Math.sin(angle);
  // Two biquad stages form a fourth-order Butterworth low-pass filter.
  for (var q of [0.5411961, 1.306563]){
    var alpha = sine / (2 * q);
    var b = (1 - cosine) / (2 * (1 + alpha));
    var a1 = -2 * cosine / (1 + alpha);
    var a2 = (1 - alpha) / (1 + alpha);
    var z1 = 0, z2 = 0;
    for (var i = 0; i < input.length; i++){
      var x = input[i];
      var y = b * x + z1;
      output[i] = y;
      z1 = 2 * b * x - a1 * y + z2;
      z2 = b * x - a2 * y;
    }
    input = output;
  }
  return output;
}

function renderSamplerClip(original, stretch, pitchRatio){
  var length = samplerClipFrames(original, stretch);
  var rate = original.sampleRate;
  var channels = original.numberOfChannels;
  var buffer = new AudioBuffer({ length, sampleRate: rate, numberOfChannels: channels });
  var inputs = Array.from({ length: channels }, function(_, ch){
    var input = original.getChannelData(ch);
    return pitchRatio > 1 ? filterSamplerChannel(input, pitchRatio) : input;
  });
  var outputs = Array.from({ length: channels }, (_, ch) => buffer.getChannelData(ch));

  if (stretch === pitchRatio){
    for (var ch = 0; ch < channels; ch++){
      for (var i = 0; i < length; i++) outputs[ch][i] = interpolatedSample(inputs[ch], i * pitchRatio);
    }
    return buffer;
  }

  // WSOLA: advance the grain positions at the tempo ratio, and read each grain
  // at the pitch ratio. Choose a common alignment for all channels.
  var hop = Math.max(1, Math.min(Math.round(rate * 0.02), Math.floor(original.length / (2 * pitchRatio))));
  var search = Math.round(rate * 0.012);
  var grain = 2 * hop;
  var latest = Math.max(0, Math.floor(original.length - 1 - (grain - 1) * pitchRatio));
  var fade = Float32Array.from({ length: hop }, (_, i) => 0.5 - 0.5 * Math.cos(Math.PI * i / hop));
  var previous = 0;
  for (var start = 0; start < length; start += hop){
    var expected = Math.min(latest, Math.round(start * stretch));
    var source = expected;
    var overlap = Math.min(hop, length - start);
    if (start && latest > 0){
      var low = Math.max(0, expected - search);
      var high = Math.min(latest, expected + search);
      var best = -Infinity;
      function consider(candidate){
        var cross = 0, incoming = 0, outgoing = 0;
        for (var ch = 0; ch < channels; ch++){
          var input = inputs[ch];
          for (var i = 0; i < overlap; i += 8){
            var a = interpolatedSample(input, previous + (hop + i) * pitchRatio);
            var b = interpolatedSample(input, candidate + i * pitchRatio);
            cross += a * b;
            outgoing += a * a;
            incoming += b * b;
          }
        }
        var score = cross / Math.sqrt(outgoing * incoming + 1e-20) -
          0.02 * Math.abs(candidate - expected) / search;
        if (score > best){
          best = score;
          source = candidate;
        }
      }
      consider(expected);
      for (var candidate = low; candidate <= high; candidate += 8) consider(candidate);
      var coarse = source;
      for (var candidate = Math.max(low, coarse - 7); candidate <= Math.min(high, coarse + 7); candidate++){
        consider(candidate);
      }
    }
    for (var ch = 0; ch < channels; ch++){
      for (var i = 0, count = Math.min(grain, length - start); i < count; i++){
        var value = interpolatedSample(inputs[ch], source + i * pitchRatio);
        var frame = start + i;
        outputs[ch][frame] = start && i < hop
          ? outputs[ch][frame] + (value - outputs[ch][frame]) * fade[i]
          : value;
      }
    }
    previous = source;
  }
  return buffer;
}

function playSample(c, g, track, time, velocity, sample = track.sample, dest = g.inputs.get(track).gain, duration = null, buffer = sampleClipBuffer(sample, track.sampleEdit, track.pitchCorrection, track.pitchEdits), offset = null){
  var source = c.createBufferSource();
  source.buffer = buffer;
  var gain = c.createGain();
  gain.gain.value = velocity / DEFAULT_VELOCITY;
  source.connect(gain).connect(dest);
  if (c === ctx){
    var sources = liveSampleSources.get(track);
    if (!sources) liveSampleSources.set(track, sources = new Set());
    sources.add(source);
    source.onended = function(){
      sources.delete(source);
      if (!sources.size && liveSampleSources.get(track) === sources) liveSampleSources.delete(track);
      source.disconnect();
      gain.disconnect();
    };
  }
  var midi = g.midiControls(track);
  if (midi){
    midi.pitch.connect(source.detune);
    midi.mod.connect(source.detune);
    source.addEventListener('ended', function(){
      if (!midi.disposed){
        midi.pitch.disconnect(source.detune);
        midi.mod.disconnect(source.detune);
      }
    });
  }
  if (offset !== null){
    source.start(time, offset, duration);
    return;
  }
  source.start(time);
  if (duration !== null && duration < source.buffer.duration){
    var end = time + duration;
    gain.gain.setValueAtTime(gain.gain.value, Math.max(time, end - 0.005));
    gain.gain.linearRampToValueAtTime(0, end);
    source.stop(end);
  }
}

function stopSamples(shouldStop){
  liveSampleSources.forEach(function(sources, track){
    if (shouldStop && !shouldStop(track)) return;
    sources.forEach(function(source){ source.stop(); });
    liveSampleSources.delete(track);
  });
}

async function decodeSample(sample){
  if (sampleBuffers.has(sample)) return;
  var bytes = Uint8Array.from(atob(sample.data), function(byte){ return byte.charCodeAt(0); });
  if (bytes.length > MAX_SAMPLE_BYTES) throw new Error('音声ファイルは12 MiB以内にしてください。');
  sampleBuffers.set(sample, await decodeImportedAudio(bytes.buffer, 44100));
}

async function decodeImportedAudio(bytes, sampleRate){
  var decoder = new OfflineAudioContext(1, 1, sampleRate);
  var buffer;
  try {
    buffer = await decoder.decodeAudioData(bytes);
  } catch (err){
    throw new Error('音声形式に対応していないか、ファイルが壊れています。');
  }
  if (buffer.duration > MAX_SAMPLE_SECONDS || buffer.numberOfChannels > 2){
    throw new Error('サンプルは60秒以内のモノラルまたはステレオにしてください。');
  }
  return buffer;
}

function makeSample(blob){
  if (!blob.size || blob.size > MAX_SAMPLE_BYTES){
    throw new Error('空の音声、または12 MiBを超える音声は取り込めません。');
  }
  return new Promise(function(resolve, reject){
    var reader = new FileReader();
    reader.onload = function(){ resolve({ data: reader.result.split(',')[1] }); };
    reader.onerror = function(){ reject(new Error('音声ファイルを読み込めませんでした。')); };
    reader.readAsDataURL(blob);
  });
}

function syncSampleControls(){
  var full = state.tracks.length >= MAX_TRACKS;
  $('audioImportMode').disabled = !!sampleCapture;
  $('btnSampleImport').disabled = full || !!sampleCapture;
  var bounded = audioRecordingSettings().mode !== 'normal';
  syncAudioRecordingControls();
  $('btnRecordStart').disabled = !!sampleCapture || (full && (!bounded || !audioRecordingTarget)) ||
    (bounded && !!audioRecordingTarget?.frozen);
  $('btnRecordStop').disabled = sampleCapture?.range ? !!sampleCapture.stopping :
    sampleCapture?.recorder?.state !== 'recording';
  document.querySelectorAll('#audioRecordSettings input, #audioRecord-unit, #audioRecordTarget, #audioRecord-mode')
    .forEach(input => { input.disabled = !!sampleCapture; });
  $('sampleBrowserAdd').disabled = full || addingLibrarySample;
}

function finishSampleCapture(capture, message){
  clearTimeout(capture.timer);
  if (capture.range) releaseRangeMicrophone(capture);
  else capture.stream?.getTracks().forEach(function(track){ track.stop(); });
  if (sampleCapture !== capture) return;
  sampleCapture = null;
  $('sampleStatus').textContent = message;
  syncSampleControls();
}

function placeSampleTrack(sample, name, step){
  if (state.tracks.length >= MAX_TRACKS) throw new Error('トラック数が上限に達しました。');
  editProject(function(){
    var track = createTrack('sample');
    track.name = name.trim().slice(0, MAX_TRACK_NAME) || TRACK_NAMES.sample;
    track.sample = sample;
    track.hits[step * TICKS_PER_STEP] = DEFAULT_VELOCITY;
    appendTrack(track);
    refreshTrackGrid(track);
    markedColumn = -1;
  });
}

async function addSample(capture, blob, name){
  try {
    var sample = await makeSample(blob);
    await decodeSample(sample);
    if (sampleCapture !== capture) return;
    placeSampleTrack(sample, name, 0);
    finishSampleCapture(capture, '「' + name + '」をサンプルトラックに追加しました。');
  } catch (err){
    finishSampleCapture(capture, 'サンプルの取り込みに失敗しました。' + err.message);
  }
}

function importCapturedAudio(capture, blob, name){
  if (capture.mode === 'midi') void addAudioMidiTrack(capture, blob, name);
  else void addSample(capture, blob, name);
}

// Normalized autocorrelation. The first strong peak gives the fundamental period.
function audioPitchFrame(samples, center, rate, correlations){
  var halfWindow = Math.round(rate * 0.02);
  var first = Math.max(0, center - halfWindow);
  var end = Math.min(samples.length, center + halfWindow);
  var sum = 0, energy = 0;
  for (var i = first; i < end; i++){
    sum += samples[i];
    energy += samples[i] * samples[i];
  }
  var mean = sum / (end - first);
  var rms = Math.sqrt(Math.max(0, energy / (end - first) - mean * mean));
  if (rms < 0.003 || end - first < correlations.length * 1.5) return null;

  correlations[0] = 1;
  for (var lag = 1; lag < correlations.length; lag++){
    var product = 0, power = 0;
    for (var i = first; i + lag < end; i++){
      var a = samples[i] - mean, b = samples[i + lag] - mean;
      product += a * b;
      power += a * a + b * b;
    }
    correlations[lag] = power ? 2 * product / power : 0;
  }

  var peaks = [], best = 0;
  var firstNegative = correlations.findIndex(value => value <= 0);
  if (firstNegative < 0) return null;
  // Lag 4 limits the high end to about 2 kHz at the analysis sample rate.
  for (var lag = Math.max(4, firstNegative + 1); lag + 1 < correlations.length; lag++){
    var value = correlations[lag];
    if (value > correlations[lag - 1] && value >= correlations[lag + 1]){
      peaks.push(lag);
      best = Math.max(best, value);
    }
  }
  var peak = peaks.find(lag => correlations[lag] >= Math.max(0.85 * best, 0.8));
  if (peak === undefined) return null;
  var left = correlations[peak - 1], middle = correlations[peak], right = correlations[peak + 1];
  var period = peak + 0.5 * (left - right) / (left - 2 * middle + right);
  var frequency = rate / period;
  var note = 69 + 12 * Math.log2(frequency / 440);
  return { midi: Math.round(note), rms, note, frequency };
}

function closestCorrectionNote(note, settings){
  if (settings.scale === 'chromatic') return Math.round(note);
  var degrees = SCALES[settings.scale];
  var below = Math.floor(note), above = Math.ceil(note);
  function inScale(midi){
    return degrees.includes(((midi - settings.key) % 12 + 12) % 12);
  }
  while (!inScale(below)) below--;
  while (!inScale(above)) above++;
  return note - below < above - note ? below : above;
}

function pitchAnalysisChannel(buffer){
  var first = buffer.getChannelData(0);
  if (buffer.numberOfChannels < 2) return first;
  var second = buffer.getChannelData(1);
  function power(input){
    var sum = 0;
    for (var i = 0; i < input.length; i += 7) sum += input[i] ** 2;
    return sum;
  }
  // Pick one channel for the whole clip so stereo cancellation cannot erase a note.
  return power(second) > power(first) ? second : first;
}

function analyzeSamplePitch(buffer){
  if (samplePitchAnalyses.has(buffer)) return samplePitchAnalyses.get(buffer);
  var input = pitchAnalysisChannel(buffer);
  var stride = Math.max(1, Math.round(buffer.sampleRate / 8000));
  var rate = buffer.sampleRate / stride;
  var reduced = new Float32Array(Math.floor(input.length / stride));
  for (var i = 0; i < reduced.length; i++){
    for (var j = 0; j < stride; j++) reduced[i] += input[i * stride + j] / stride;
  }
  var hop = Math.round(rate * 0.01);
  var correlations = new Float32Array(Math.ceil(rate / 65) + 2);
  var frames = [];
  for (var center = 0; center < reduced.length; center += hop){
    frames.push(audioPitchFrame(reduced, center, rate, correlations));
  }
  var analysis = { hop: hop * stride, frames };
  samplePitchAnalyses.set(buffer, analysis);
  return analysis;
}

function correctedSampleBuffer(original, settings, pitchEdits){
  var automatic = settings?.enabled && settings.strength;
  if (!automatic && !pitchEdits?.length) return original;
  var cached = correctedSampleBuffers.get(original);
  if (cached && cached.settings === settings && cached.pitchEdits === pitchEdits) return cached.buffer;
  var { hop, frames } = automatic ? analyzeSamplePitch(original) : { hop: 1, frames: [] };
  var rate = original.sampleRate;
  var output = new AudioBuffer({ length: original.length, sampleRate: rate, numberOfChannels: original.numberOfChannels });
  var inputs = Array.from({ length: original.numberOfChannels }, (_, ch) => original.getChannelData(ch));
  var outputs = inputs.map(function(input, ch){
    var samples = output.getChannelData(ch);
    samples.set(input);
    return samples;
  });

  var excluded = new Uint8Array(frames.length);
  for (var edit of pitchEdits ?? []){
    var first = Math.round(edit.start * rate);
    var end = Math.min(original.length, Math.round(edit.end * rate));
    excluded.fill(1, Math.floor(first / hop + 0.5), Math.ceil(end / hop + 0.5));
    if (!edit.cents || end <= first) continue;
    var clip = new AudioBuffer({ length: end - first, sampleRate: rate, numberOfChannels: inputs.length });
    inputs.forEach((input, ch) => clip.copyToChannel(input.subarray(first, end), ch));
    var shifted = renderSamplerClip(clip, 1, 2 ** (edit.cents / 1200));
    var fade = Math.min(Math.round(rate * 0.005), (end - first) / 2);
    outputs.forEach(function(output, ch){
      var samples = shifted.getChannelData(ch);
      for (var i = 0; i < samples.length; i++){
        var wet = Math.min(1, i / fade, (samples.length - 1 - i) / fade);
        var dry = inputs[ch][first + i];
        output[first + i] = dry + wet * (samples[i] - dry);
      }
    });
  }
  if (automatic){
    for (var first = 0; first < frames.length;){
      if (!frames[first] || excluded[first]) { first++; continue; }
      var end = first + 1;
      while (frames[end] && !excluded[end] && Math.abs(frames[end].note - frames[end - 1].note) < 3) end++;
      if (end - first >= 3) renderVoicedRun(first, end);
      first = end;
    }
  }
  correctedSampleBuffers.set(original, { settings, pitchEdits, buffer: output });
  return output;

  function renderVoicedRun(first, end){
    var start = Math.max(0, Math.round((first - 0.5) * hop));
    var length = Math.min(original.length, Math.round((end - 0.5) * hop)) - start;
    if (length <= 0) return;
    var periods = [], ratios = [];
    for (var frame = first; frame < end; frame++){
      var { note, frequency } = frames[frame];
      periods.push(rate / frequency);
      ratios.push(2 ** ((closestCorrectionNote(note, settings) - note) * settings.strength / 1200));
    }
    function at(values, position){
      var index = Math.max(0, Math.min(values.length - 1, (start + position) / hop - first));
      return interpolatedSample(values, index);
    }
    var marks = [0];
    while (marks[marks.length - 1] < length){
      var previous = marks[marks.length - 1];
      marks.push(previous + at(periods, previous));
    }
    var weights = new Float32Array(length);
    var mixed = inputs.map(() => new Float32Array(length));
    var mark = 0;
    // Place overlapping source periods closer together or farther apart to tune
    // the note while keeping the clip length and the stereo timing.
    for (var target = 0; target < length; target += at(periods, target) / at(ratios, target)){
      while (mark + 1 < marks.length && target - marks[mark] > marks[mark + 1] - target) mark++;
      var source = marks[mark];
      var radius = at(periods, source) * 1.15;
      for (var i = Math.max(0, Math.ceil(target - radius)); i < Math.min(length, target + radius); i++){
        var sourceIndex = start + source + i - target;
        if (sourceIndex < 0 || sourceIndex >= original.length) continue;
        var weight = 0.5 + 0.5 * Math.cos(Math.PI * (i - target) / radius);
        weights[i] += weight;
        for (var ch = 0; ch < inputs.length; ch++){
          mixed[ch][i] += weight * interpolatedSample(inputs[ch], sourceIndex);
        }
      }
    }
    var fade = Math.min(hop, length / 2);
    for (var i = 0; i < length; i++){
      if (weights[i] < 0.001) continue;
      var wet = Math.min(1, i / fade, (length - 1 - i) / fade);
      for (var ch = 0; ch < outputs.length; ch++){
        var dry = inputs[ch][start + i];
        outputs[ch][start + i] = dry + wet * (mixed[ch][i] / weights[i] - dry);
      }
    }
  }
}

function detectedAudioNotes(buffer, duration = buffer.duration){
  var { frames, hop } = analyzeSamplePitch(buffer);
  var limit = Math.min(frames.length, Math.ceil(duration * buffer.sampleRate / hop));
  var notes = [];
  for (var first = 0; first < limit;){
    var frame = frames[first], end = first + 1;
    if (frame){
      var sum = frame.note;
      while (end < limit && frames[end]?.midi === frame.midi) sum += frames[end++].note;
      if (end - first >= 5){
        notes.push({
          start: Math.max(0, (first - 0.5) * hop / buffer.sampleRate),
          end: Math.min(duration, (end - 0.5) * hop / buffer.sampleRate),
          pitch: sum / (end - first),
        });
      }
    }
    first = end;
  }
  return notes;
}

function mountAudioNoteEditor(track, editor){
  var source = editor.querySelector('[name=pitchSource]');
  var note = editor.querySelector('[name=pitchNote]');
  var cents = editor.querySelector('[name=pitchCents]');
  var snap = editor.querySelector('.snap-audio-note');
  var reset = editor.querySelector('.reset-audio-note');
  var status = editor.querySelector('[role=status]');
  var sources = [], notes = [];

  function syncNote(){
    var selected = notes[note.selectedIndex];
    var item = sources[source.selectedIndex];
    var saved = item?.pitchEdits?.find(edit => edit.start === selected?.start && edit.end === selected?.end);
    cents.disabled = snap.disabled = reset.disabled = !selected;
    cents.value = selected ? saved?.cents ?? 0 : '';
  }

  function clear(){
    notes = [];
    note.replaceChildren();
    note.disabled = true;
    status.textContent = '';
    syncNote();
  }

  function syncSources(){
    editor.inert = !!sampleCapture;
    var items = [track];
    var labels = ['元のクリップ'];
    (track.audioLayers ?? []).forEach(function(layer, index){
      layer.takes.forEach(function(take, takeIndex){
        items.push(take);
        labels.push('録音区間 ' + (index + 1) + ' ／ テイク ' + (takeIndex + 1) +
          (takeIndex === layer.active ? '（使用中）' : ''));
      });
    });
    var selected = items.indexOf(sources[source.selectedIndex]);
    var changed = selected < 0;
    sources = items;
    source.replaceChildren(...labels.map(label => new Option(label)));
    source.selectedIndex = Math.max(0, selected);
    if (changed) clear();
  }

  function update(value){
    var selected = notes[note.selectedIndex];
    var item = sources[source.selectedIndex];
    if (sampleCapture || track.frozen || freezePending.has(track) || !selected ||
        !Number.isInteger(value) || !inRange(value, -MAX_AUDIO_NOTE_CENTS, MAX_AUDIO_NOTE_CENTS)) return syncNote();
    var prior = item.pitchEdits ?? [];
    var saved = prior.find(edit => edit.start === selected.start && edit.end === selected.end);
    if ((saved?.cents ?? 0) === value) return syncNote();
    var edits = prior.filter(edit => edit.end <= selected.start || edit.start >= selected.end);
    if (value) edits.push({ start: selected.start, end: selected.end, cents: value });
    if (edits.length > MAX_AUDIO_NOTE_EDITS){
      status.textContent = 'ピッチを編集できるノート数が上限に達しました。';
      return syncNote();
    }
    edits.sort((a, b) => a.start - b.start);
    editProject(function(){
      var settings = item === track ? track.pitchCorrection : undefined;
      correctedSampleBuffer(sampleBuffers.get(item.sample), settings, edits);
      if (playing) stopPlay();
      else stopSamples(sourceTrack => sourceTrack === track);
      if (item === track) track.pitchEdits = edits;
      else {
        // テイクを置き換え、履歴と書き出しが保持する音声や編集データを共有する。
        var layer = track.audioLayers.find(layer => layer.takes.includes(item));
        layer.takes[layer.takes.indexOf(item)] = sources[source.selectedIndex] = { ...item, pitchEdits: edits };
      }
    });
    syncNote();
  }

  function detectNotes(){
    var item = sources[source.selectedIndex];
    var buffer = sampleBuffers.get(item.sample);
    notes = detectedAudioNotes(buffer, Math.min(item.duration ?? buffer.duration, buffer.duration));
    // 読み込んだ編集区間も表示し、再解析時に境界が異なる場合でも編集を解除できる。
    for (var edit of item.pitchEdits ?? []){
      if (notes.some(note => note.start === edit.start && note.end === edit.end)) continue;
      notes = notes.filter(note => note.end <= edit.start || note.start >= edit.end);
      var { frames, hop } = analyzeSamplePitch(buffer);
      var pitch = frames[Math.round((edit.start + edit.end) * buffer.sampleRate / (2 * hop))]?.note;
      notes.push({ start: edit.start, end: edit.end, pitch });
    }
    notes.sort((a, b) => a.start - b.start);
    note.replaceChildren(...notes.map(function(entry){
      var name = entry.pitch === undefined ? '編集済み' : midiName(Math.round(entry.pitch));
      return new Option(name + ' ／ ' + entry.start.toFixed(3) + '–' + entry.end.toFixed(3) + ' 秒');
    }));
    note.disabled = !notes.length;
    status.textContent = notes.length ? notes.length + ' ノート' : 'ノートを検出できませんでした。単音の音声を選んでください。';
    syncNote();
  }

  source.onchange = clear;
  note.onchange = syncNote;
  editor.querySelector('.detect-audio-notes').onclick = detectNotes;
  cents.onchange = () => update(cents.valueAsNumber);
  snap.onclick = function(){
    var pitch = notes[note.selectedIndex]?.pitch;
    if (pitch !== undefined) update(Math.round((Math.round(pitch) - pitch) * 100));
  };
  reset.onclick = () => update(0);
  syncSources();
  return syncSources;
}

async function transcribeAudio(buffer, capture){
  var rate = buffer.sampleRate;
  var hop = Math.round(rate * 0.01);
  var correlations = new Float32Array(Math.ceil(rate / 45) + 2);
  var samples = pitchAnalysisChannel(buffer);
  var frames = [];
  for (var center = 0; center < samples.length; center += hop){
    frames.push(audioPitchFrame(samples, center, rate, correlations));
    if (frames.length % 24 === 0){
      await new Promise(resolve => setTimeout(resolve, 0));
      if (sampleCapture !== capture) return [];
    }
  }

  // Bridge a single unstable frame without smoothing across a sustained pitch change.
  var stable = frames.map(function(frame, i){
    var before = frames[i - 1], after = frames[i + 1];
    return before && before.midi === after?.midi && frame?.midi !== before.midi ? before : frame;
  });
  var notes = [];
  for (var start = 0; start < stable.length;){
    var frame = stable[start], end = start + 1;
    if (frame){
      var rms = frame.rms;
      while (stable[end]?.midi === frame.midi){
        rms += stable[end++].rms;
      }
      if (end - start >= 6){
        notes.push({
          midi: frame.midi,
          start: Math.max(0, (start - 0.5) * hop / rate),
          end: Math.min(buffer.duration, (end - 0.5) * hop / rate),
          velocity: Math.round(Math.min(1, Math.sqrt(rms / (end - start))) * 126) + 1
        });
      }
    }
    start = end;
  }
  return notes;
}

function addTranscribedNotes(notes, name){
  if (!notes.length) throw new Error('ノートを検出できませんでした。単音のメロディを入力してください。');
  if (state.tracks.length >= MAX_TRACKS) throw new Error('トラック数が上限に達しました。');

  var timeline = Array.from({ length: MAX_TICKS + 1 }, (_, tick) => secondsBetweenTicks(state, 0, tick));
  function nearestTick(seconds){
    var lo = 0, hi = MAX_TICKS;
    while (lo < hi){
      var mid = (lo + hi) >>> 1;
      if (timeline[mid] < seconds) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && seconds - timeline[lo - 1] <= timeline[lo] - seconds ? lo - 1 : lo;
  }

  var track = createTrack('synth');
  track.name = ('MIDI: ' + name).slice(0, MAX_TRACK_NAME);
  track.swing = 0;
  track.noteLengths = {};
  var lastTick = 0;
  notes.forEach(function(note){
    if (note.end > timeline[MAX_TICKS]) throw new Error('検出したノートが256ステップを超えます。音声を短くしてください。');
    var tick = Math.min(MAX_TICKS - 1, nearestTick(note.start));
    var end = Math.max(tick + 1, nearestTick(note.end));
    var key = note.midi + ':' + tick;
    track.notes[key] = Math.max(track.notes[key] ?? 0, note.velocity);
    track.noteLengths[key] = Math.max(track.noteLengths[key] ?? 0, end - tick);
    lastTick = Math.max(lastTick, end);
  });

  stopPlay();
  ++projectLoadRequest;
  editProject(function(){
    var previousSteps = state.stepCount;
    state.stepCount = Math.max(previousSteps, Math.ceil(lastTick / TICKS_PER_STEP));
    if (state.stepCount !== previousSteps) resizeArrangement();
    appendTrack(track);
    refreshSequence();
  });
  return Object.keys(track.notes).length;
}

async function addAudioMidiTrack(capture, blob, name){
  $('sampleStatus').textContent = 'オーディオからノートを検出しています…';
  try {
    if (!blob.size || blob.size > MAX_SAMPLE_BYTES){
      throw new Error('空の音声、または12 MiBを超える音声は変換できません。');
    }
    var buffer = await decodeImportedAudio(await blob.arrayBuffer(), 8000);
    if (sampleCapture !== capture) return;
    var notes = await transcribeAudio(buffer, capture);
    if (sampleCapture !== capture) return;
    var count = addTranscribedNotes(notes, name);
    finishSampleCapture(capture, count + '個のノートを新しいシンセトラックに追加しました。');
  } catch (err){
    finishSampleCapture(capture, 'オーディオ→MIDI変換に失敗しました。' + err.message);
  }
}

function stopRecording(capture){
  if (capture.range){
    if (playing) stopPlay();
    else stopRangeRecording(capture);
    return;
  }
  if (capture.recorder?.state !== 'recording') return;
  clearTimeout(capture.timer);
  capture.recorder.stop();
  $('sampleStatus').textContent = '録音を取り込んでいます…';
  syncSampleControls();
}

async function startRecording(){
  var settings = audioRecordingSettings();
  if (!navigator.mediaDevices?.getUserMedia || (settings.mode === 'normal' && !window.MediaRecorder)){
    $('sampleStatus').textContent = '録音にはマイク対応ブラウザと HTTPS または localhost が必要です。';
    return;
  }
  if (settings.mode !== 'normal') return startRangeRecording(settings);
  var capture = sampleCapture = { mode: $('audioImportMode').value };
  syncSampleControls();
  $('sampleStatus').textContent = 'マイクの許可を待っています…';
  try {
    capture.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (sampleCapture !== capture){
      finishSampleCapture(capture);
      return;
    }
    var chunks = [];
    var recorder = capture.recorder = new MediaRecorder(capture.stream);
    recorder.ondataavailable = function(event){
      if (event.data.size) chunks.push(event.data);
    };
    recorder.onstop = function(){
      clearTimeout(capture.timer);
      capture.stream.getTracks().forEach(function(track){ track.stop(); });
      if (sampleCapture === capture){
        syncSampleControls();
        importCapturedAudio(capture, new Blob(chunks, { type: recorder.mimeType }), 'マイク録音');
      }
    };
    recorder.onerror = function(){
      finishSampleCapture(capture, 'マイク録音中にエラーが発生しました。');
    };
    recorder.start();
    capture.timer = setTimeout(function(){ stopRecording(capture); }, MAX_RECORD_SECONDS * 1000);
    syncSampleControls();
    $('sampleStatus').textContent = '録音中です（最長30秒）。';
  } catch (err){
    finishSampleCapture(capture, 'マイクを使用できませんでした。ブラウザのマイク設定を確認してください。');
  }
}

function bindSampleCapture(){
  bindAudioRecording();
  $('audioImportMode').onchange = function(){
    $('audioToMidiHelp').hidden = this.value !== 'midi';
    $('sampleStatus').textContent = '';
  };
  $('btnSampleImport').onclick = function(){ $('sampleFile').click(); };
  $('sampleFile').onchange = function(){
    var file = this.files[0];
    this.value = '';
    if (!file || sampleCapture) return;
    var capture = sampleCapture = { mode: $('audioImportMode').value };
    syncSampleControls();
    $('sampleStatus').textContent = '音声ファイルを取り込んでいます…';
    importCapturedAudio(capture, file, file.name);
  };
  $('btnRecordStart').onclick = startRecording;
  $('btnRecordStop').onclick = function(){ if (sampleCapture) stopRecording(sampleCapture); };
}

/* ---------- パンチイン／アウト録音とループ録音 ---------- */
var DEFAULT_AUDIO_RECORDING = {
  mode: 'normal', unit: 'seconds', startSeconds: 0, endSeconds: 2,
  startBar: 1, startBeat: 1, endBar: 2, endBeat: 1
};
var MAX_AUDIO_LAYERS = 32;
var MAX_AUDIO_TAKES = 32;
var audioRecordingTarget = null;
var recordingWorklet;

function audioRecordingSettings(project = state){
  return project.audioRecording ?? DEFAULT_AUDIO_RECORDING;
}

function copyAudioLayers(layers){
  return layers.map(layer => ({ ...layer, takes: layer.takes.slice() }));
}

function validateAudioRecording(project){
  if (project.audioRecording !== undefined){
    var settings = project.audioRecording;
    if (!settings || !['normal', 'punch', 'loop'].includes(settings.mode) ||
        !['seconds', 'beats'].includes(settings.unit) ||
        !['startSeconds', 'endSeconds'].every(key => inRange(settings[key], 0, 3600)) ||
        !['startBar', 'endBar'].every(key => Number.isInteger(settings[key]) && inRange(settings[key], 1, MAX_TICKS + 1)) ||
        !['startBeat', 'endBeat'].every(key => inRange(settings[key], 1, 33))){
      throw new Error('録音設定の形式が不正です。');
    }
  }
  if (project.audioRecordingTrack !== undefined &&
      (!Number.isInteger(project.audioRecordingTrack) || project.tracks?.[project.audioRecordingTrack]?.type !== 'sample')){
    throw new Error('録音先のトラックが不正です。');
  }
  if (!Array.isArray(project.tracks)) return;
  project.tracks.forEach(function(track){
    if (track?.pitchEdits !== undefined){
      if (track.type !== 'sample') throw new Error('ピッチ編集データの形式が不正です。');
      validateAudioNoteEdits(track.pitchEdits);
    }
    var layers = track?.audioLayers;
    if (layers === undefined) return;
    if (track.type !== 'sample' || !Array.isArray(layers) || layers.length > MAX_AUDIO_LAYERS ||
        !layers.every(layer => layer && inRange(layer.start, 0, 3600) &&
          Array.isArray(layer.takes) && layer.takes.length > 0 && layer.takes.length <= MAX_AUDIO_TAKES &&
          Number.isInteger(layer.active) && inRange(layer.active, 0, layer.takes.length - 1) &&
          layer.takes.every(take => take && inRange(take.duration, Number.EPSILON, MAX_RECORD_SECONDS) &&
            validSampleData(take.sample)))){
      throw new Error('オーディオテイクの形式が不正です。');
    }
    layers.forEach(layer => layer.takes.forEach(take => validateAudioNoteEdits(take.pitchEdits, take.duration)));
  });
}

function validateAudioNoteEdits(edits, duration = MAX_SAMPLE_SECONDS){
  if (edits === undefined) return;
  var end = 0;
  if (!Array.isArray(edits) || edits.length > MAX_AUDIO_NOTE_EDITS || !edits.every(function(edit){
    if (!edit || Array.isArray(edit) || !inRange(edit.start, end, duration) ||
        !inRange(edit.end, edit.start, duration) || edit.end <= edit.start ||
        !Number.isInteger(edit.cents) || !inRange(edit.cents, -MAX_AUDIO_NOTE_CENTS, MAX_AUDIO_NOTE_CENTS)){
      return false;
    }
    end = edit.end;
    return true;
  })){
    throw new Error('ピッチ編集データの形式が不正です。');
  }
}

function recordingBeatTick(bar, beat){
  var tick = 0;
  var limit = state.stepCount * TICKS_PER_STEP;
  for (var number = 1; number < bar && tick < limit; number++){
    var meter = meterAt(state, tick);
    var next = state.midiMeters?.[midiTimelinePoint(state.midiMeters, tick)]?.tick ?? Infinity;
    tick = Math.min(next, tick + meter.numerator * TICKS_PER_BEAT * 4 / meter.denominator);
    if (tick >= limit && number + 1 < bar) return Infinity;
  }
  var meter = meterAt(state, tick);
  var next = state.midiMeters?.[midiTimelinePoint(state.midiMeters, tick)]?.tick ?? Infinity;
  var position = tick + (beat - 1) * TICKS_PER_BEAT * 4 / meter.denominator;
  return beat < meter.numerator + 1 && position < next ? position : Infinity;
}

function recordingTickAt(seconds){
  var first = 0, end = state.stepCount * TICKS_PER_STEP;
  for (var i = 0; i < 45; i++){
    var middle = (first + end) / 2;
    if (secondsBetweenTicks(state, 0, middle) < seconds) first = middle;
    else end = middle;
  }
  var result = (first + end) / 2;
  return Math.abs(result - Math.round(result)) < 1e-8 ? Math.round(result) : result;
}

function audioRecordingRange(settings){
  var limit = secondsBetweenTicks(state, 0, state.stepCount * TICKS_PER_STEP);
  function seconds(edge){
    if (settings.unit === 'seconds') return settings[edge + 'Seconds'];
    var tick = recordingBeatTick(settings[edge + 'Bar'], settings[edge + 'Beat']);
    return Number.isFinite(tick) ? secondsBetweenTicks(state, 0, tick) : Infinity;
  }
  var start = seconds('start'), end = seconds('end');
  if (start >= end || end > limit + 1e-9 || end - start < 0.01 || end - start > MAX_RECORD_SECONDS){
    throw new Error('曲の範囲内で、開始から終了までを0.01秒以上30秒以内にしてください。');
  }
  return { start, end, firstTick: recordingTickAt(start), endTick: recordingTickAt(end) };
}

function syncAudioRecordingControls(){
  var settings = audioRecordingSettings();
  var bounded = settings.mode !== 'normal';
  var fields = $('audioRecordSettings');
  fields.hidden = !bounded;
  $('audioRecordSeconds').hidden = settings.unit !== 'seconds';
  $('audioRecordBeats').hidden = settings.unit !== 'beats';
  Object.keys(DEFAULT_AUDIO_RECORDING).forEach(function(key){
    $('audioRecord-' + key).value = settings[key];
  });
  var targets = state.tracks.filter(track => track.type === 'sample');
  if (!targets.includes(audioRecordingTarget)) audioRecordingTarget = null;
  $('audioRecordTargetRow').hidden = !bounded && !targets.some(track => track.audioLayers?.length);
  targets.forEach(function(track){
    var view = trackViews.get(track);
    view?.syncAudioNoteSources?.();
    var button = view?.audioTakesButton;
    if (button){
      button.hidden = !track.audioLayers?.length;
      button.disabled = !!sampleCapture;
    }
  });
  var target = $('audioRecordTarget');
  target.replaceChildren(new Option('新しいサンプルトラック', ''));
  targets.forEach(function(track){
    var index = state.tracks.indexOf(track);
    var option = new Option((index + 1) + '：' + track.name, index);
    option.disabled = !!track.frozen;
    target.add(option);
  });
  target.value = audioRecordingTarget ? state.tracks.indexOf(audioRecordingTarget) : '';
  var container = $('audioRecordTakes');
  container.replaceChildren();
  (audioRecordingTarget?.audioLayers ?? []).forEach(function(layer, index){
    var row = document.createElement('div'); row.className = 'row';
    var label = document.createElement('label');
    var select = document.createElement('select');
    label.append((index + 1) + '：' + layer.start.toFixed(3) + ' 秒のテイク ', select);
    layer.takes.forEach((take, i) => select.add(new Option('テイク ' + (i + 1) + '（' + take.duration.toFixed(3) + ' 秒）', i)));
    select.value = layer.active;
    select.disabled = !!sampleCapture || !!audioRecordingTarget.frozen;
    select.onchange = function(){ editAudioTake(index, +select.value, false); };
    var remove = document.createElement('button');
    remove.textContent = '選択中のテイクを削除';
    remove.disabled = select.disabled;
    remove.onclick = function(){ editAudioTake(index, +select.value, true); };
    row.append(label, remove);
    container.append(row);
  });
}

function editAudioTake(index, take, remove){
  var track = audioRecordingTarget;
  if (sampleCapture || !track || track.frozen) return;
  stopPlay();
  editProject(function(){
    var layer = track.audioLayers[index];
    if (remove){
      layer.takes.splice(take, 1);
      if (!layer.takes.length) track.audioLayers.splice(index, 1);
      else layer.active = Math.min(take, layer.takes.length - 1);
    } else layer.active = take;
    syncSampleControls();
  });
}

function bindAudioRecording(){
  Object.keys(DEFAULT_AUDIO_RECORDING).forEach(function(key){
    var input = $('audioRecord-' + key);
    input.onchange = function(){
      var value = input.type === 'number' ? input.valueAsNumber : input.value;
      var project = { audioRecording: { ...audioRecordingSettings(), [key]: value } };
      try {
        validateAudioRecording(project);
        editProject(function(){ state.audioRecording = project.audioRecording; });
        $('sampleStatus').textContent = '';
      } catch (err){
        $('sampleStatus').textContent = err.message;
      }
      syncSampleControls();
    };
  });
  $('audioRecordTarget').onchange = function(){
    var track = this.value === '' ? null : state.tracks[+this.value];
    editProject(function(){ audioRecordingTarget = track; });
    syncSampleControls();
  };
}

function installRangeRecorder(){
  class RangeRecorder extends AudioWorkletProcessor {
    constructor(){
      super();
      this.first = this.last = Infinity;
      this.frames = new Float32Array(4096);
      this.used = 0;
      this.port.onmessage = ({ data }) => {
        if (data.last !== undefined){
          this.first = data.first;
          this.last = data.last;
        } else this.last = Math.min(this.last, data.stop);
      };
    }
    flush(){
      if (!this.used) return;
      var block = this.frames.slice(0, this.used);
      this.port.postMessage(block, [block.buffer]);
      this.used = 0;
    }
    process(inputs, outputs){
      if (this.finished) return false;
      var frames = outputs[0][0].length;
      for (var i = Math.max(0, this.first - currentFrame); i < Math.min(frames, this.last - currentFrame); i++){
        var channels = inputs[0];
        this.frames[this.used++] = channels.length ? channels.reduce((sum, channel) => sum + channel[i], 0) / channels.length : 0;
        if (this.used === this.frames.length) this.flush();
      }
      if (currentFrame + frames >= this.last){
        this.flush();
        this.finished = true;
        this.port.postMessage(null);
        return false;
      }
      return true;
    }
  }
  registerProcessor('muse-range-recorder', RangeRecorder);
}

async function loadRangeRecorder(){
  var url = URL.createObjectURL(new Blob(['(' + installRangeRecorder + ')();'], { type: 'text/javascript' }));
  try { await ctx.audioWorklet.addModule(url); }
  finally { URL.revokeObjectURL(url); }
}

async function startRangeRecording(settings){
  var capture;
  try {
    var range = audioRecordingRange(settings);
    var track = audioRecordingTarget;
    if (track && !takeEditable(track)) throw new Error('録音するにはトラックのフリーズを解除してください。');
    if (track?.audioLayers?.length >= MAX_AUDIO_LAYERS) throw new Error('このトラックの録音区間数が上限に達しました。');
    if (performanceMode) throw new Error('録音するにはクリップ演奏モードを終了してください。');
    stopPlay();
    ensureCtx();
    if (!ctx.audioWorklet) throw new Error('このブラウザでは区間録音を利用できません。');
    capture = sampleCapture = { range, track, loop: settings.mode === 'loop', blocks: [] };
    syncSampleControls();
    $('sampleStatus').textContent = 'マイクの許可を待っています…';
    capture.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (sampleCapture !== capture) { finishSampleCapture(capture); return; }
    recordingWorklet ??= loadRangeRecorder().catch(function(err){ recordingWorklet = null; throw err; });
    await recordingWorklet;
    if (sampleCapture !== capture) return;
    await ctx.resume();
    if (sampleCapture !== capture) return;
    if (!capture.track && state.tracks.length >= MAX_TRACKS) throw new Error('トラック数が上限に達しました。');
    // マイクの許可を待つ間にテンポや曲の長さが変わった場合は再計算する。
    capture.range = audioRecordingRange(settings);
    capture.timing = recordingTiming();
    capture.input = ctx.createMediaStreamSource(capture.stream);
    capture.node = new AudioWorkletNode(ctx, 'muse-range-recorder');
    capture.node.onprocessorerror = function(){
      finishSampleCapture(capture, 'マイク録音中にエラーが発生しました。');
      stopPlay();
    };
    capture.node.port.onmessage = function({ data }){
      if (sampleCapture !== capture) return;
      if (data) capture.blocks.push(data);
      else {
        releaseRangeMicrophone(capture);
        void saveRangeRecording(capture);
      }
    };
    capture.input.connect(capture.node).connect(ctx.destination);
    await startPlay(capture);
    if (sampleCapture !== capture) return;
    if (!playing || !capture.started) throw new Error('録音用の再生を開始できませんでした。');
    $('sampleStatus').textContent = capture.loop ? 'ループ録音中です（最長30秒、最大32テイク）。' : 'パンチ録音中です。';
    syncSampleControls();
  } catch (err){
    if (capture && sampleCapture === capture){
      var detail = err instanceof DOMException ? 'ブラウザのマイクと音声処理の設定を確認してください。' : err.message;
      finishSampleCapture(capture, '録音を開始できませんでした。' + detail);
      stopPlay();
    } else if (!capture) $('sampleStatus').textContent = err.message;
  }
}

function releaseRangeMicrophone(capture){
  capture.input?.disconnect();
  capture.node?.disconnect();
  capture.node?.port.close();
  capture.stream?.getTracks().forEach(track => track.stop());
  capture.input = capture.node = capture.stream = null;
}

function armRangeRecording(capture, time){
  var rate = ctx.sampleRate;
  var duration = capture.range.end - capture.range.start;
  capture.firstFrame = Math.round(time * rate);
  var seconds = capture.loop ? Math.min(MAX_RECORD_SECONDS, duration * MAX_AUDIO_TAKES) : duration;
  capture.node.port.postMessage({ first: capture.firstFrame, last: capture.firstFrame + Math.floor(seconds * rate) });
  capture.started = true;
}

function stopRangeRecording(capture){
  if (!capture.started){
    finishSampleCapture(capture, '録音をキャンセルしました。');
    return;
  }
  if (capture.stopping) return;
  capture.stopping = true;
  capture.node.port.postMessage({ stop: Math.round(ctx.currentTime * ctx.sampleRate) });
  $('sampleStatus').textContent = '録音を取り込んでいます…';
  syncSampleControls();
}

async function saveRangeRecording(capture){
  var rate = ctx.sampleRate;
  var total = capture.blocks.reduce((count, block) => count + block.length, 0);
  var frames = new Float32Array(total);
  var offset = 0;
  capture.blocks.forEach(function(block){ frames.set(block, offset); offset += block.length; });
  capture.blocks.length = 0;
  capture.stopping = true;
  if (playing) stopPlay();
  syncSampleControls();
  var takes = [];
  var duration = capture.range.end - capture.range.start;
  try {
    for (var pass = 0; pass < MAX_AUDIO_TAKES; pass++){
      var first = Math.round(pass * duration * rate);
      var end = Math.min(total, Math.round((pass + 1) * duration * rate));
      // 停止時の極短い断片と、丸めで残る端数はテイクにしない。
      if (end - first < Math.floor(Math.min(0.01, duration) * rate)) break;
      var buffer = new AudioBuffer({ length: end - first, sampleRate: rate, numberOfChannels: 1 });
      buffer.copyToChannel(frames.subarray(first, end), 0);
      var sample = await makeSample(encodeWav(buffer, 'float32'));
      sampleBuffers.set(sample, buffer);
      takes.push({ sample, duration: Math.min(duration, buffer.duration) });
      if (!capture.loop || sampleCapture !== capture) break;
    }
    if (sampleCapture !== capture) return;
    if (!takes.length) throw new Error('録音された音声がありません。');
    var track = capture.track;
    if (track && (!state.tracks.includes(track) || !takeEditable(track))){
      throw new Error('録音先のトラックが利用できません。');
    }
    if (!track && state.tracks.length >= MAX_TRACKS) throw new Error('トラック数が上限に達しました。');
    var backing;
    if (!track){
      var silence = new AudioBuffer({ length: 1, sampleRate: rate, numberOfChannels: 1 });
      backing = await makeSample(encodeWav(silence));
      sampleBuffers.set(backing, silence);
      if (sampleCapture !== capture) return;
      if (state.tracks.length >= MAX_TRACKS) throw new Error('トラック数が上限に達しました。');
    }
    editProject(function(){
      if (!track){
        track = createTrack('sample');
        track.name = capture.loop ? 'ループ録音' : 'パンチ録音';
        track.sample = backing;
        appendTrack(track);
        refreshTrackGrid(track);
      }
      (track.audioLayers ??= []).push({ start: capture.range.start, active: takes.length - 1, takes });
      audioRecordingTarget = track;
    });
    finishSampleCapture(capture, takes.length + ' 件のテイクを「' + track.name + '」に配置しました。');
  } catch (err){
    finishSampleCapture(capture, '録音を取り込めませんでした。' + err.message);
  }
}

function scheduleSampleTimeline(c, g, track, tick, time, project, firstTick, endTick, range){
  var playbackStart = c === ctx ? samplePlaybackStart ?? firstTick : firstTick;
  var start = range?.start ?? secondsBetweenTicks(project, 0, playbackStart);
  var end = range?.end ?? secondsBetweenTicks(project, 0, endTick);
  var tickTime = secondsBetweenTicks(project, 0, tick);
  var windowStart = Math.max(tickTime, start);
  var windowEnd = Math.min(secondsBetweenTicks(project, 0, tick + 1), end);
  var layers = track.audioLayers ?? [];
  // 新しい録音区間が重なる部分だけを置き換える。再生位置は元音声のオフセットから復元する。
  var segments = [];
  var original = sampleClipBuffer(track.sample, track.sampleEdit, track.pitchCorrection, track.pitchEdits);
  function overlay(first, last, sample, buffer, velocity){
    segments = segments.flatMap(function(segment){
      if (segment.end <= first || segment.start >= last) return [segment];
      var remaining = [];
      if (segment.start < first) remaining.push({ ...segment, end: first });
      if (segment.end > last) remaining.push({ ...segment, start: last });
      return remaining;
    });
    segments.push({ start: first, end: last, origin: first, sample, buffer, velocity });
  }
  layers.forEach(function(layer){
    var take = layer.takes[layer.active];
    var buffer = correctedSampleBuffer(sampleBuffers.get(take.sample), undefined, take.pitchEdits);
    overlay(layer.start, layer.start + take.duration, take.sample, buffer, DEFAULT_VELOCITY);
  });
  var overlays = segments.sort((a, b) => a.start - b.start);
  function emit(segment){
    var first = Math.max(segment.start, start);
    var last = Math.min(segment.end, end);
    if (first < windowStart - 1e-9 || first >= windowEnd - 1e-9 || last <= first) return;
    var dest = sequenceDestination(c, g.inputs.get(track).gain);
    playSample(c, g, track, Math.max(c.currentTime, time + first - tickTime), segment.velocity,
      segment.sample, dest, last - first, segment.buffer, first - segment.origin);
  }
  overlays.forEach(emit);
  Object.entries(track.hits).forEach(function([key, velocity]){
    var position = Number(key);
    var shifted = groovePosition(project, track, 'sample', position, 0, project.stepCount * TICKS_PER_STEP);
    var first = secondsBetweenTicks(project, 0, shifted);
    var last = first + original.duration;
    if (first >= windowEnd || last <= windowStart) return;
    var origin = first;
    velocity = grooveVelocity(project, track, 'sample', position, velocity);
    for (var covered of overlays){
      if (covered.end <= first || covered.start >= last) continue;
      emit({ start: first, end: covered.start, origin, sample: track.sample, buffer: original, velocity });
      first = covered.end;
    }
    emit({ start: first, end: last, origin, sample: track.sample, buffer: original, velocity });
  });
}

/* ---------- サンプル＆ループ ---------- */
var addingLibrarySample = false;
var libraryGenres = [
  { genre: 'house', kit: 'electronic', bass: [[2, 36, 2], [6, 36, 2], [10, 43, 2], [14, 39, 2]] },
  { genre: 'techno', kit: 'electronic', bass: [[0, 38, 2], [3, 38, 1], [6, 38, 2], [8, 41, 2], [11, 38, 1], [14, 36, 2]] },
  { genre: 'hiphop', kit: 'standard', bass: [[0, 36, 3], [4, 36, 2], [6, 43, 2], [8, 39, 3], [12, 41, 3]] },
  { genre: 'rock', kit: 'live', bass: [[0, 40, 3], [4, 40, 2], [6, 47, 2], [8, 43, 3], [12, 45, 2], [14, 47, 2]] },
];

function libraryItems(){
  var groups = {
    'ドラム単発': [
      { name: 'ディープキック', voice: 'kick', kit: 'electronic' },
      ...DRUMS.map(drum => ({ name: drum.label, voice: drum.id, kit: 'standard' })),
      { name: 'ライブスネア', voice: 'snare', kit: 'live' },
      { name: '808ハイハット', voice: 'hihat', kit: 'electronic' },
    ],
  };
  libraryGenres.forEach(function({ genre, kit, bass }){
    var label = DRUM_GENERATION_GENRES[genre].label;
    groups[label + '・ループ'] = [
      { name: label + '・ドラム', type: 'drum', kit, genre },
      { name: genre === 'hiphop' ? 'サブベース・グルーヴ' : label + '・ベースライン', type: 'bass', notes: bass },
    ];
  });
  groups['その他のループ'] = [
    { name: 'ブレイクビート', type: 'drum', kit: 'live', rhythm: {
      kick: [0, 6, 10], snare: [4, 12], hihat: [0, 2, 4, 6, 8, 10, 12, 14],
    } },
    { name: 'シンセ・アルペジオ', type: 'synth',
      notes: [60, 67, 72, 75, 58, 65, 70, 74].map((midi, index) => [index * 2, midi, 2]) },
  ];
  groups['効果音'] = [{ name: '上昇スイープ' }];
  return groups;
}

function libraryLoopTrack(item, step){
  var track = createTrack(item.type);
  var start = step * TICKS_PER_STEP;
  track.name = item.name;
  if (item.type === 'drum'){
    // キック、スネア、クラップの重なりに備えてヘッドルームを残す。
    track.vol = 0.4;
    track.drumKit = { preset: item.kit, samples: {} };
    var style = DRUM_GENERATION_GENRES[item.genre];
    var hits = style ? generateDrumPattern({ genre: item.genre, bpm: style.bpm, bars: 1, variant: 0 })
      : Object.entries(item.rhythm).flatMap(([part, steps]) => steps.map(step => ({
        part, tick: step * TICKS_PER_STEP, velocity: part === 'hihat' ? 75 : 105,
      })));
    hits.forEach(function(hit){
      var part = track.parts.find(part => part.id === hit.part);
      part.steps[start + hit.tick] = true;
      part.velocities[start + hit.tick] = hit.velocity;
    });
  } else {
    if (item.type === 'synth') track.waveform = 'sine';
    track.noteLengths = {};
    item.notes.forEach(function([offset, midi, length]){
      var key = midi + ':' + (start + offset * TICKS_PER_STEP);
      track.notes[key] = 96;
      track.noteLengths[key] = length * TICKS_PER_STEP;
    });
  }
  return track;
}

async function librarySampleWav(item){
  var tone = item.voice && DRUM_KIT_PRESETS[item.kit][item.voice];
  var seconds = tone ? tone.decay + 0.08 : 1;
  var c = new OfflineAudioContext(1, Math.ceil(seconds * RENDER_SAMPLE_RATE), RENDER_SAMPLE_RATE);
  if (tone){
    playDrum(c, c.destination, item.voice, tone, 0, DEFAULT_VELOCITY);
  } else {
    var oscillator = c.createOscillator(), envelope = c.createGain();
    oscillator.frequency.setValueAtTime(180, 0);
    oscillator.frequency.linearRampToValueAtTime(1800, seconds);
    envelope.gain.setValueAtTime(0, 0);
    envelope.gain.linearRampToValueAtTime(0.3, seconds / 2);
    envelope.gain.linearRampToValueAtTime(0, seconds);
    oscillator.connect(envelope).connect(c.destination);
    oscillator.start(0);
    oscillator.stop(seconds);
  }
  var buffer = await c.startRendering();
  var frames = buffer.getChannelData(0);
  var peak = 0;
  for (var frame of frames) peak = Math.max(peak, Math.abs(frame));
  // 重なったアタックが PCM 変換でクリップしないようにする。
  if (peak > 0.85){
    var gain = 0.85 / peak;
    for (var i = 0; i < frames.length; i++) frames[i] *= gain;
  }
  return encodeWav(buffer);
}

async function previewLibraryLoop(item, step){
  var track = libraryLoopTrack(item, step);
  var end = step + DEFAULT_STEPS;
  var project = {
    ...createEmptyProject(),
    bpm: state.bpm,
    tempoMap: state.tempoMap,
    midiTempos: state.midiTempos,
    stepCount: end,
    tracks: [track],
  };
  var duration = secondsBetweenTicks(project, step * TICKS_PER_STEP, end * TICKS_PER_STEP);
  var buffer = await renderWav(project, [track], duration, 'mix', { start: step, end: end - 1 });
  return encodeWav(buffer);
}

function externalSampleUrl(value){
  var url;
  try { url = new URL(value.trim()); } catch {}
  if (!url || url.protocol !== 'https:' || url.username || url.password){
    throw new Error('音声ファイルの HTTPS リンクを入力してください。');
  }
  return url;
}

async function downloadExternalSample(url, signal){
  var response;
  try {
    response = await fetch(url, { signal: signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch {
    throw new Error('配信元に接続できません。URLと配信元のアクセス許可（CORS）を確認してください。');
  }
  if (!response.ok) throw new Error('配信元からファイルを取得できませんでした（HTTP ' + response.status + '）。');
  var tooLarge = '音声ファイルは12 MiB以内にしてください。';
  if (Number(response.headers.get('Content-Length')) > MAX_SAMPLE_BYTES){
    await response.body?.cancel();
    throw new Error(tooLarge);
  }
  if (!response.body) throw new Error('音声ファイルが空です。');
  var reader = response.body.getReader();
  var chunks = [], size = 0;
  try {
    while (true){
      var part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_SAMPLE_BYTES) throw new Error(tooLarge);
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(function(){});
    reader.releaseLock();
  }
  return new Blob(chunks);
}

function externalSampleName(url){
  var name = url.pathname.split('/').pop();
  try { name = decodeURIComponent(name); } catch {}
  return name.replace(/\.[^.]+$/, '').trim().slice(0, MAX_TRACK_NAME) || '外部サンプル';
}

function bindSampleBrowser(){
  var dialog = $('sampleBrowser');
  var list = $('sampleBrowserList');
  var items = [];
  var info = $('sampleBrowserInfo');
  var step = $('sampleBrowserStep');
  var status = $('sampleBrowserStatus');
  var preview = $('sampleBrowserPreview');
  var urlInput = $('sampleBrowserUrl');
  var load = $('sampleBrowserLoad');
  var download = null;
  var externalIndex;
  var audio = new Audio();
  var previewUrl = null;
  var audition = null;

  Object.entries(libraryItems()).forEach(function([category, sounds]){
    var group = document.createElement('optgroup');
    group.label = category;
    sounds.forEach(function(sound){
      group.append(new Option(sound.name, items.length));
      items.push(sound);
    });
    list.append(group);
  });
  list.selectedIndex = 0;
  var externalGroup = document.createElement('optgroup');
  externalGroup.label = '外部音源';

  function stopPreview(){
    audition = null;
    if (previewUrl){
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(previewUrl);
      previewUrl = null;
    }
    preview.textContent = '試聴';
  }

  function describeSelection(){
    var item = items[list.selectedIndex];
    var position = step.valueAsNumber;
    if (item.type){
      step.max = Math.min(state.stepCount, MAX_STEPS - DEFAULT_STEPS + 1);
      var tick = (Math.min(position || 1, Number(step.max)) - 1) * TICKS_PER_STEP;
      var bpm = Math.round(tempoAtTick(state, tick) * 10) / 10;
      info.textContent = '1小節 ／ 配置位置のテンポに同期（' + bpm + ' BPM）';
    } else {
      step.max = state.stepCount;
      info.textContent = item.sample
        ? '外部サンプル ／ ' + sampleBuffers.get(item.sample).duration.toFixed(2) + '秒'
        : item.voice ? 'ワンショット・ドラム' : 'ワンショット・効果音';
    }
  }

  $('btnSampleBrowser').onclick = function(){
    describeSelection();
    step.value = Math.min(step.valueAsNumber || 1, Number(step.max));
    status.textContent = state.tracks.length >= MAX_TRACKS ? 'トラック数が上限に達しました。' : '';
    syncSampleControls();
    dialog.showModal();
  };
  function changeSelection(){
    stopPreview();
    describeSelection();
    status.textContent = '';
  }
  list.onchange = changeSelection;
  step.oninput = changeSelection;
  dialog.addEventListener('close', function(){
    if (dialog.open) return;
    stopPreview();
    download?.abort();
    download = null;
    load.disabled = false;
  });
  $('sampleBrowserExternal').onsubmit = async function(event){
    event.preventDefault();
    if (download) return;
    var url;
    try { url = externalSampleUrl(urlInput.value); }
    catch (err){
      status.textContent = err.message;
      urlInput.focus();
      return;
    }
    var request = download = new AbortController();
    var timeout = setTimeout(function(){ request.abort(); }, 30000);
    load.disabled = true;
    status.textContent = '外部音源を読み込んでいます…';
    try {
      var blob = await downloadExternalSample(url, request.signal);
      var sample = await makeSample(blob);
      await decodeSample(sample);
      if (request.signal.aborted) throw new Error();
      if (download !== request || !dialog.open) return;
      if (externalIndex === undefined){
        externalIndex = items.length;
        list.append(externalGroup);
      }
      var name = externalSampleName(url);
      items[externalIndex] = { name: name, sample: sample };
      externalGroup.replaceChildren(new Option(name, externalIndex));
      list.value = String(externalIndex);
      changeSelection();
      status.textContent = '「' + name + '」を読み込みました。試聴または配置できます。';
    } catch (err){
      if (download !== request || !dialog.open) return;
      var detail = request.signal.aborted ? '配信元からの応答が時間内に完了しませんでした。' :
        err instanceof TypeError ? '通信が中断されました。' : err.message;
      status.textContent = '外部音源を読み込めませんでした。' + detail;
    } finally {
      clearTimeout(timeout);
      if (download === request){
        download = null;
        load.disabled = false;
      }
    }
  };
  audio.onended = stopPreview;
  preview.onclick = async function(){
    if (audition){
      stopPreview();
      return;
    }
    var item = items[list.selectedIndex];
    if (item.type && !step.reportValidity()) return;
    var request = audition = {};
    preview.textContent = '試聴を停止';
    status.textContent = '';
    try {
      var wav = item.sample ? encodeWav(sampleBuffers.get(item.sample)) :
        await (item.type ? previewLibraryLoop(item, step.valueAsNumber - 1) : librarySampleWav(item));
      if (audition !== request || !dialog.open) return;
      audio.src = previewUrl = URL.createObjectURL(wav);
      await audio.play();
    } catch (err){
      if (audition !== request) return;
      stopPreview();
      status.textContent = '試聴を開始できませんでした。';
    }
  };
  $('sampleBrowserAdd').onclick = async function(){
    describeSelection();
    if (addingLibrarySample || !step.reportValidity()) return;
    var position = step.valueAsNumber;
    var item = items[list.selectedIndex];
    var tracks = state.tracks;
    addingLibrarySample = true;
    syncSampleControls();
    status.textContent = '音源を準備しています…';
    try {
      if (item.type){
        var track = libraryLoopTrack(item, position - 1);
        var end = position - 1 + DEFAULT_STEPS;
        if (end > state.stepCount) stopPlay();
        editProject(function(){
          if (end > state.stepCount) setSequenceLength(end);
          appendTrack(track);
          refreshTrackGrid(track);
          markedColumn = -1;
        });
      } else {
        var sample = item.sample;
        if (!sample){
          sample = await makeSample(await librarySampleWav(item));
          await decodeSample(sample);
        }
        if (tracks !== state.tracks) return;
        if (position > state.stepCount) throw new Error('配置先ステップを選び直してください。');
        placeSampleTrack(sample, item.name, position - 1);
      }
      status.textContent = '「' + item.name + '」をステップ ' + position + ' に配置しました。';
    } catch (err){
      status.textContent = '音源を配置できませんでした。' + err.message;
    } finally {
      addingLibrarySample = false;
      syncSampleControls();
    }
  };
}

/* ---------- オートメーション ---------- */
var automationWriting = false;
var automationWriteValues = new WeakMap();
var scheduledPositions = [];

function automationMinimum(key){
  return key === 'pan' ? -1 : 0;
}

function bezierCoordinate(t, start, first, second, end){
  var reverse = 1 - t;
  return reverse ** 3 * start + 3 * reverse ** 2 * t * first +
    3 * reverse * t ** 2 * second + t ** 3 * end;
}

function automationSegmentValue(a, b, tick){
  var fraction = (tick - a.tick) / (b.tick - a.tick);
  if (a.interpolation !== 'bezier') return a.value + (b.value - a.value) * fraction;
  if (fraction === 0) return a.value;
  var handles = a.handles;
  // ベジェ曲線の横軸が再生位置と一致する媒介変数を求める。
  var low = 0, high = 1;
  for (var i = 0; i < 24; i++){
    var t = (low + high) / 2;
    if (bezierCoordinate(t, 0, handles[0].time, handles[1].time, 1) < fraction) low = t;
    else high = t;
  }
  return bezierCoordinate((low + high) / 2, a.value, handles[0].value, handles[1].value, b.value);
}

function automationValue(points, tick){
  var right = midiTimelinePoint(points, tick);
  if (!right) return points[0].value;
  if (right === points.length) return points[right - 1].value;
  return automationSegmentValue(points[right - 1], points[right], tick);
}

function scheduleAutomationLane(param, points, tick, time, project, now = time){
  var right = midiTimelinePoint(points, tick);
  var a = points[right - 1], b = points[right];
  if (a?.interpolation !== 'bezier' || !b){
    param.setValueAtTime(a && b ? automationSegmentValue(a, b, tick) : (a ?? b).value, now);
    return;
  }
  function sampleTime(offset){
    return time + secondsBetweenTicks(project, tick, tick + offset);
  }
  // テンポ変更中も音楽上の位置を使い、次のティックやループ境界を越えない。
  var elapsed = 0;
  if (now > time){
    var low = 0, high = 1;
    for (var i = 0; i < 16; i++){
      var middle = (low + high) / 2;
      if (sampleTime(middle) < now) low = middle;
      else high = middle;
    }
    elapsed = (low + high) / 2;
  }
  param.setValueAtTime(automationSegmentValue(a, b, tick + elapsed), now);
  for (var offset of [0.25, 0.5, 0.75, 0.999]){
    var sample = sampleTime(offset);
    if (sample > now) param.linearRampToValueAtTime(automationSegmentValue(a, b, tick + offset), sample);
  }
}

function midiLaneValue(key, lane, tick){
  if (!lane?.points.length) return MIDI_LANES[key].initial;
  var points = lane.points;
  var low = 0, high = points.length;
  while (low < high){
    var mid = Math.floor((low + high) / 2);
    if (points[mid].tick <= tick) low = mid + 1;
    else high = mid;
  }
  if (!low) return MIDI_LANES[key].initial;
  var a = points[low - 1], b = points[low];
  if (!b || lane.interpolation === 'step') return a.value;
  var position = (tick - a.tick) / (b.tick - a.tick);
  if (lane.interpolation === 'curve') position *= position * (3 - 2 * position);
  return a.value + (b.value - a.value) * position;
}

function midiAudioValue(key, value){
  if (key === 'pitch') return 200 * (value - 8192) / (value < 8192 ? 8192 : 8191);
  if (key === 'cc10') return (value - 64) / (value < 64 ? 64 : 63);
  return value / 127 * (key === 'cc1' ? 50 : 1);
}

function scheduleMidiLane(param, key, lane, tick, time, project){
  var initial = midiLaneValue(key, lane, tick);
  param.setValueAtTime(midiAudioValue(key, initial), time);
  if (lane.interpolation === 'step'){
    for (var index = midiTimelinePoint(lane.points, tick); lane.points[index]?.tick < tick + 1; index++){
      var point = lane.points[index];
      param.setValueAtTime(midiAudioValue(key, point.value), time + secondsBetweenTicks(project, tick, point.tick));
    }
    return;
  }
  var previous = initial;
  for (var sample = 1; sample <= MIDI_SAMPLES_PER_TICK; sample++){
    // 次の tick にある段差やループの折り返しを先取りしない。
    var fraction = Math.min(sample / MIDI_SAMPLES_PER_TICK, 0.999);
    var value = midiLaneValue(key, lane, tick + fraction);
    if (value !== previous){
      param.linearRampToValueAtTime(midiAudioValue(key, value), time + secondsBetweenTicks(project, tick, tick + fraction));
      previous = value;
    }
  }
}

function scheduleMidiAutomation(g, tick, time, project){
  project.tracks.forEach(function(track){
    var params = g.midiControls(track)?.params;
    if (!params || !track.midiAutomation) return;
    Object.entries(track.midiAutomation).forEach(function([key, lane]){
      if (params[key]) scheduleMidiLane(params[key], key, lane, tick, time, project);
    });
  });
}

function refreshMidiAutomation(track){
  var params = graph?.midiControls(track)?.params;
  if (!params) return;
  var now = ctx.currentTime;
  var position = playing && !performanceMode && audiblePosition(now);
  Object.entries(params).forEach(function([key, param]){
    var lane = track.midiAutomation?.[key];
    param.cancelScheduledValues(now);
    param.setValueAtTime(midiAudioValue(key, midiLaneValue(key, lane, position ? position.tick : -1)), now);
    if (lane && playing && !performanceMode){
      scheduledPositions.forEach(function(next){
        if (next.time > now) scheduleMidiLane(param, key, lane, next.tick, next.time, state);
      });
    }
  });
}

function scheduleAutomation(g, tick, time, project = state){
  if (!project.automationEnabled) return;
  project.tracks.forEach(function(track){
    AUTOMATION_KEYS.forEach(function(key){
      var points = track.automation[key];
      if (!points) return;
      var param = g.automationParam(track, key);
      if (param) scheduleAutomationLane(param, points, tick, time, project);
    });
  });
}

function audiblePosition(now){
  // 先読み済みの位置のうち、実際に鳴り始めた最後の tick を使う。
  while (scheduledPositions.length > 1 && scheduledPositions[1].time <= now){
    scheduledPositions.shift();
  }
  var position = scheduledPositions[0];
  return position?.time <= now ? position : null;
}

function refreshAutomationParam(track, key){
  if (!graph) return;
  var param = graph.automationParam(track, key);
  if (!param) return;
  var now = ctx.currentTime;
  var position = playing && audiblePosition(now);
  var points = state.automationEnabled && playing && !performanceMode && track.automation[key];
  param.cancelScheduledValues(now);
  if (position && points) scheduleAutomationLane(param, points, position.tick, position.time, state, now);
  else param.setValueAtTime(track[key], now);
  if (points){
    scheduledPositions.forEach(function(next){
      if (next.time > now) scheduleAutomationLane(param, points, next.tick, next.time, state);
    });
  }
}

function refreshAutomation(){
  state.tracks.forEach(function(track){
    AUTOMATION_KEYS.forEach(function(key){ refreshAutomationParam(track, key); });
    refreshMidiAutomation(track);
  });
}

function setAutomatableValue(track, key, value){
  var position = automationWriting && playing && !countingIn && !performanceMode && audiblePosition(ctx.currentTime);
  if (position){
    var points = track.automation[key] ?? (track.automation[key] = [{ tick: 0, value: track[key] }]);
    var index = points.findIndex(function(point){ return point.tick >= position.tick; });
    var point = { tick: position.tick, value: value };
    if (index === -1) points.push(point);
    else if (points[index].tick === point.tick) points[index].value = value;
    else points.splice(index, 0, point);
    var values = automationWriteValues.get(track) || {};
    values[key] = value;
    automationWriteValues.set(track, values);
    syncAutomationControls();
  } else {
    track[key] = value;
  }
  refreshAutomationParam(track, key);
}

function automationControlValue(track, key){
  return automationWriteValues.get(track)?.[key] ?? track[key];
}

function stopAutomationWrite(){
  automationWriting = false;
  automationWriteValues = new WeakMap();
  state.tracks.forEach(function(track){
    syncSourceControls(track);
    SEND_KEYS.forEach(function(key){ syncSendControl(track, key); });
  });
}

function syncAutomationControls(){
  state.tracks.forEach(track => trackViews.get(track)?.automationLane?.sync());
  var hasCurves = state.tracks.some(function(track){ return !track.frozen && Object.keys(track.automation).length > 0; });
  $('automationEnabled').checked = state.automationEnabled;
  $('btnAutomationWrite').disabled = !state.automationEnabled || performanceMode;
  $('btnAutomationWrite').textContent = automationWriting ? '記録停止' : '記録開始';
  $('btnAutomationWrite').setAttribute('aria-pressed', String(automationWriting));
  $('btnAutomationClear').disabled = !hasCurves;
  $('automationStatus').textContent = automationWriting
    ? (playing && !countingIn ? '記録中' : '再生待ち')
    : (state.automationEnabled && !performanceMode ? 'リード' : 'オフ');
}

var takeRecording = null;
var takePreview = null;

function takeEditable(track){
  return !track.frozen && !freezePending.has(track);
}

function startTakeRecording(track){
  if (!takeEditable(track) || takeRecording || sampleCapture?.range) return;
  if (performanceMode){
    setStatus('テイク録音はパフォーマンスモードをオフにしてから開始してください。');
    return;
  }
  if ((track.takes?.length ?? 0) >= MAX_TRACK_TAKES){
    setStatus('テイクはトラックごとに' + MAX_TRACK_TAKES + '件まで保存できます。');
    return;
  }
  stopTakePreview();
  takeRecording = { track, passes: [], held: new Map(), range: null };
  if (playing && !countingIn) observeTakePosition(audiblePosition(ctx.currentTime));
  setShortcutTrack(track);
  syncTakeEditors();
  syncMidiStatus();
  void startPlay();
}

function observeTakePosition(position){
  if (!takeRecording || !position) return;
  var range = takeRecording.range;
  if (range?.index === position.pass){
    range.lastTick = position.tick;
    return;
  }
  if (range) range.lastTick = range.end - 1;
  takeRecording.range = {
    index: position.pass, firstTick: position.tick, lastTick: position.tick, end: loopEndTick(),
  };
}

function releaseTakeNote(key, now = ctx?.currentTime){
  var recording = takeRecording;
  var held = recording?.held.get(key);
  if (!held) return;
  recording.held.delete(key);
  var position = audiblePosition(now);
  var end = position?.pass === held.pass ? Math.min(position.tick, held.end) : held.end;
  held.event.length = Math.max(1, end - held.event.tick);
}

function captureTakeNote(track, midi, velocity, key){
  var recording = takeRecording;
  if (recording?.track !== track || !playing || countingIn) return;
  var position = audiblePosition(ctx.currentTime);
  if (!position || position.tick < loopStartTick() || position.tick >= loopEndTick()) return;
  var row = track.type === 'drum' ? DRUM_MIDI_NOTES.indexOf(midi) : midi;
  if (row < 0 || row > 127) return;
  observeTakePosition(position);
  var range = recording.range;
  if (!range.events){
    if (recording.passes.length + (track.takes?.length ?? 0) >= MAX_TRACK_TAKES){
      finishTakeRecording();
      setStatus('テイクの保存上限に達しました。');
      return;
    }
    range.events = new Map();
    recording.passes.push(range);
  }
  var first = Math.ceil(loopStartTick() / state.gridSnap) * state.gridSnap;
  var tick = first < loopEndTick() ? Math.max(first, Math.floor(position.tick / state.gridSnap) * state.gridSnap) : loopStartTick();
  var event = track.type === 'drum' ? { row, tick, velocity } : { midi, tick, velocity, length: 1 };
  range.events.set(row + ':' + tick, event);
  if (track.type !== 'drum') recording.held.set(key, { event, pass: position.pass, end: loopEndTick() });
}

function finishTakeRecording(){
  var recording = takeRecording;
  if (!recording) return;
  observeTakePosition(audiblePosition(ctx?.currentTime));
  recording.held.forEach(function(held, key){ releaseTakeNote(key); });
  takeRecording = null;
  var track = recording.track;
  if (recording.passes.length && state.tracks.includes(track)){
    editProject(function(){
      var takes = track.takes ??= [];
      var ids = new Set(takes.map(take => take.id));
      var id = 1;
      recording.passes.forEach(function(pass){
        while (ids.has(id)) id++;
        var events = [...pass.events.values()].sort((a, b) => a.tick - b.tick);
        var firstBar = Math.floor(Math.min(pass.firstTick, events[0].tick) / TICKS_PER_BAR) + 1;
        var lastTick = events.reduce(function(end, event){
          return Math.max(end, event.tick + (event.length ?? 1) - 1);
        }, pass.lastTick);
        var lastBar = Math.floor(lastTick / TICKS_PER_BAR) + 1;
        takes.push({ id, name: 'テイク ' + id, firstBar, lastBar, events });
        id++;
      });
    });
  }
  releaseMidiNotes();
  syncTakeEditors();
  syncMidiStatus();
}

var liveArpeggiators = new WeakMap();

function playMidiEffectInput(track, midi, time, duration, velocity){
  var effects = activeMidiEffects(track);
  if (!effects) return playPitchedNote(ctx, graph, track, midi, time, duration, velocity);

  var arp = effects.arpeggiator, repeat = effects.noteRepeat;
  var chord = memorizedPitches(effects, midi);
  if (!arp.enabled && !repeat.enabled){
    var releases = chord.map(pitch => playPitchedNote(ctx, graph, track, pitch, time, duration, velocity));
    if (duration === null) return () => releases.forEach(release => release());
    return;
  }
  function strikes(notes, step, start, length, tickSeconds, dest){
    if (arp.enabled){
      var { midi: pitch, velocity: level } = arpeggiatedNote(effects, notes, step, Math.random());
      repeatMidiNote(effects, 0, length, function(position, gate){
        playPitchedNote(ctx, graph, track, pitch, start + position * tickSeconds, (gate - position) * tickSeconds, level, dest);
      });
    } else {
      chord.forEach(pitch => playPitchedNote(ctx, graph, track, pitch, start, length * tickSeconds, velocity, dest));
    }
  }
  var note = { midi, velocity };
  var interval = midiEffectInterval(arp.enabled ? arp.rate : repeat.rate);
  var gate = arp.enabled ? arp.gate / 100 : 0.8;
  if (duration !== null){
    var tickSeconds = stepDur() / TICKS_PER_STEP;
    for (var step = 0; step * interval * tickSeconds < duration; step++){
      var offset = step * interval * tickSeconds;
      strikes([note], step, time + offset, Math.min(interval * gate, (duration - offset) / tickSeconds), tickSeconds);
    }
    return;
  }

  // アルペジエーターは同じトラックのMIDI入力を一つの発音順にまとめる。
  var run = arp.enabled ? liveArpeggiators.get(track) : null;
  var fresh = !run;
  if (fresh){
    var bus = ctx.createGain();
    bus.connect(graph.inputs.get(track).gain);
    run = { notes: new Set(), timer: null, bus, step: 0, time };
    if (arp.enabled) liveArpeggiators.set(track, run);
  }
  run.notes.add(note);
  function pulse(){
    var position = playing && !performanceMode ? audiblePosition(ctx.currentTime)?.tick ?? 0 : 0;
    var tickSeconds = 60 / tempoAtTick(state, position) / TICKS_PER_BEAT;
    var start = Math.max(run.time, ctx.currentTime);
    strikes(run.notes, run.step++, start, interval * gate, tickSeconds, run.bus);
    run.time = start + interval * tickSeconds;
    run.timer = setTimeout(pulse, Math.max(0, (run.time - ctx.currentTime) * 1000));
  }
  if (fresh) pulse();
  return function(){
    run.notes.delete(note);
    if (run.notes.size) return;
    clearTimeout(run.timer);
    run.bus.gain.setTargetAtTime(0, ctx.currentTime, 0.004);
    setTimeout(() => run.bus.disconnect(), 30);
    if (arp.enabled) liveArpeggiators.delete(track);
  };
}

function playTakeInput(track, midi, time, duration, velocity = DEFAULT_VELOCITY){
  if (track.type !== 'drum') return playMidiEffectInput(track, midi, time, duration, velocity);
  var part = track.parts[DRUM_MIDI_NOTES.indexOf(midi)];
  if (part && partAudible(part, hasPartSolo(track))){
    playKitPart(ctx, graph, track, graph.inputs.get(part).gain, part.id, time, velocity);
  }
}

function stopTakePreview(){
  if (!takePreview) return;
  clearTimeout(takePreview.timer);
  takePreview.buses.forEach(bus => bus.disconnect());
  var track = takePreview.track;
  takePreview = null;
  trackViews.get(track)?.takeEditor?.sync();
}

function previewTake(track, take){
  if (takePreview?.take === take){
    stopTakePreview();
    return;
  }
  stopPlay();
  ensureCtx();
  var start = (take.firstBar - 1) * TICKS_PER_BAR;
  var end = Math.min(take.lastBar * TICKS_PER_BAR, MAX_TICKS);
  var time = ctx.currentTime + 0.05;
  var buses = new Map();
  var playback = {
    pattern: clipPattern(track, take),
    destination(source){
      if (!buses.has(source)){
        var bus = ctx.createGain();
        bus.connect(graph.inputs.get(source).gain);
        buses.set(source, bus);
      }
      return buses.get(source);
    },
  };
  var ticks = activeMidiEffects(track) ? Array.from({ length: end - start }, (_, index) => start + index)
    : new Set(take.events.map(event => event.tick));
  for (var tick of ticks){
    scheduleTick(ctx, graph, tick, time + secondsBetweenTicks(state, start, tick),
      state, [track], start, end, null, 0, playback);
  }
  var duration = secondsBetweenTicks(state, start, end);
  var tail = wavDuration(state, [track]) - secondsBetweenTicks(state, 0, state.stepCount * TICKS_PER_STEP);
  takePreview = { track, take, buses, timer: setTimeout(stopTakePreview, (duration + tail + 0.05) * 1000) };
  trackViews.get(track).takeEditor.sync();
  setStatus('「' + take.name + '」を試聴しています。');
}

function syncTakeEditors(){
  state.tracks.forEach(track => trackViews.get(track)?.takeEditor?.sync());
}

function mountTakeEditor(track, view){
  var editor = document.createElement('details');
  editor.className = 'take-editor';
  var summary = document.createElement('summary');
  var controls = document.createElement('div');
  controls.className = 'take-controls';
  var record = launcherButton('テイク録音', 'テイク録音', function(){
    if (takeRecording?.track === track) finishTakeRecording();
    else startTakeRecording(track);
    record.focus();
  });
  var pads = document.createElement('div');
  pads.className = 'take-pads';
  pads.setAttribute('role', 'group');
  pads.setAttribute('aria-label', '演奏パッド');
  var lanes = document.createElement('div');
  lanes.className = 'take-lanes';
  var first = document.createElement('input'), last = document.createElement('input');
  function rangeInput(input, name){
    Object.assign(input, { type: 'number', min: 1, step: 1, value: '1' });
    var label = document.createElement('label');
    label.append(name + ' ', input);
    return label;
  }

  function chooseTake(take){
    var start = first.valueAsNumber, end = last.valueAsNumber;
    if (!Number.isInteger(start) || !Number.isInteger(end) ||
        !inRange(start, 1, end) || end > Math.ceil(state.stepCount / DEFAULT_STEPS)){
      status.textContent = '開始・終了小節は曲の範囲内の整数で、開始を終了以前にしてください。';
      return;
    }
    if (take && (start < take.firstBar || end > take.lastBar)){
      status.textContent = 'テイクに含まれる小節を指定してください。';
      return;
    }
    editProject(function(){
      var comp = { ...track.comp };
      for (var bar = start; bar <= end; bar++){
        if (take) comp[bar] = take.id;
        else delete comp[bar];
      }
      track.comp = comp;
    });
    sync();
    status.textContent = start + '〜' + end + '小節に「' + (take?.name ?? '元のパターン') + '」を設定しました。';
  }

  var status = document.createElement('div');
  status.setAttribute('role', 'status');
  var useBase = launcherButton('元のパターンを使う', '選択した小節を元のパターンに戻す', () => chooseTake(null));
  controls.append(record, rangeInput(first, '開始小節'), rangeInput(last, '終了小節'), useBase);
  editor.append(summary, controls, pads, lanes, status);
  view.section.querySelector('.track-actions').after(editor);

  function sync(){
    var takes = track.takes ?? [];
    var recording = takeRecording?.track === track;
    var editable = takeEditable(track) && !takeRecording;
    summary.textContent = 'テイクレーン（' + takes.length + '）';
    record.textContent = recording ? 'テイク録音を終了' : 'テイク録音';
    record.setAttribute('aria-label', record.textContent);
    record.setAttribute('aria-pressed', String(recording));
    record.disabled = !(editable || recording);
    first.max = last.max = Math.ceil(state.stepCount / DEFAULT_STEPS);
    first.disabled = last.disabled = useBase.disabled = !editable || !takes.length;
    pads.hidden = !recording;
    if (recording && !pads.childElementCount){
      var base = track.type === 'sampler' ? track.keymap[0]?.low ?? baseMidi(track) : baseMidi(track);
      var buttons = track.type === 'drum'
        ? DRUMS.map((drum, row) => [DRUM_MIDI_NOTES[row], drum.label])
        : Array.from({ length: 12 }, (_, i) => [base + i, midiName(base + i)]).filter(([midi]) => midi <= 127);
      buttons.forEach(function([midi, label]){
        var button = launcherButton(label, '演奏 ' + label, function(event){
          if (event.detail) return;
          press();
          releaseTakeNote(button);
        });
        function press(){
          if (!takeRecording || takeRecording.track !== track) return;
          releaseTakeNote(button);
          ensureCtx();
          playTakeInput(track, midi, ctx.currentTime, stepDur(), DEFAULT_VELOCITY);
          captureTakeNote(track, midi, DEFAULT_VELOCITY, button);
        }
        button.onpointerdown = function(event){
          if (event.button !== 0) return;
          button.setPointerCapture(event.pointerId);
          press();
        };
        button.onpointerup = button.onpointercancel = () => releaseTakeNote(button);
        pads.append(button);
      });
    }
    if (!recording) pads.replaceChildren();
    lanes.replaceChildren();
    takes.forEach(function(take){
      var row = document.createElement('div');
      row.className = 'take-row';
      var label = document.createElement('strong');
      label.textContent = take.name + '（' + take.firstBar + '〜' + take.lastBar + '小節）';
      var timeline = document.createElement('div');
      timeline.className = 'take-timeline';
      var recordedBars = new Set(take.events.map(event => Math.floor(event.tick / TICKS_PER_BAR) + 1));
      for (var bar = 1; bar <= Number(last.max); bar++){
        var cell = document.createElement('span');
        var available = inRange(bar, take.firstBar, take.lastBar);
        var selected = track.comp?.[bar] === take.id;
        cell.textContent = bar;
        cell.classList.toggle('available', available);
        cell.classList.toggle('recorded', recordedBars.has(bar));
        cell.classList.toggle('selected', selected);
        cell.title = bar + '小節' + (selected ? '（採用中）' : '');
        timeline.append(cell);
      }
      var preview = launcherButton(takePreview?.take === take ? '停止' : '再生', take.name + 'を試聴', () => previewTake(track, take));
      var rename = launcherButton('名前変更', take.name + 'の名前を変更', function(){
        var input = prompt('テイク名（' + MAX_TRACK_NAME + '文字まで）', take.name);
        if (input === null) return;
        var name = input.trim();
        if (!name || name.length > MAX_TRACK_NAME){
          status.textContent = 'テイク名は1〜' + MAX_TRACK_NAME + '文字で入力してください。';
          return;
        }
        editProject(() => { take.name = name; });
        sync();
      });
      var remove = launcherButton('削除', take.name + 'を削除', function(){
        if (takePreview?.take === take) stopTakePreview();
        editProject(function(){
          track.takes = takes.filter(item => item !== take);
          track.comp = Object.fromEntries(Object.entries(track.comp ?? {}).filter(([, id]) => id !== take.id));
        });
        sync();
        status.textContent = '「' + take.name + '」を削除しました。';
      });
      var select = launcherButton('範囲に採用', take.name + 'を選択した小節に採用', () => chooseTake(take));
      preview.disabled = rename.disabled = remove.disabled = select.disabled = !editable;
      row.append(label, preview, rename, remove, select, timeline);
      lanes.append(row);
    });
  }
  view.takeEditor = { editor, sync };
  sync();
}

/* ---------- MIDIキーボード ---------- */
var midiSupported = typeof navigator.requestMIDIAccess === 'function';
var midiAccess = null, midiRequest = null, midiError = '';
var midiInput = null, midiRecording = false;
var midiVoices = new Map();

function midiTrack(){
  if (takeRecording) return takeRecording.track;
  return !shortcutTrack?.frozen && ['synth', 'bass', 'sampler'].includes(shortcutTrack?.type) ? shortcutTrack : null;
}

function releaseMidiNotes(){
  midiVoices.forEach(function(release){ release(); });
  midiVoices.clear();
}

function syncMidiStatus(){
  var track = midiTrack();
  $('midiTarget').textContent = track ? '入力先: ' + track.name : 'シンセ・ベース・サンプラー楽器のトラックを選択';
  $('btnMidiRecord').disabled = !midiInput || !!takeRecording;
  $('btnMidiRecord').setAttribute('aria-pressed', String(midiRecording));
  $('midiStatus').textContent = !midiSupported ? 'このブラウザでは Web MIDI API を使用できません。'
    : !state.midiEnabled ? 'MIDI入力はオフです。'
    : midiError || (!midiAccess ? 'MIDIアクセスを確認しています…'
    : !midiInput ? ($('midiInput').disabled ? 'MIDI入力デバイスが接続されていません。' : '入力デバイスを選択してください。')
    : takeRecording ? 'テイク録音にMIDI入力を送っています。'
    : midiRecording ? (playing && !countingIn && !performanceMode && track ? 'MIDI録音中' : 'MIDI録音待機中')
    : 'MIDI入力を受け付けています。');
}

function setMidiInput(input){
  if (midiInput === input) return;
  takeRecording?.held.forEach(function(held, key){
    if (typeof key === 'number') releaseTakeNote(key);
  });
  releaseMidiNotes();
  var previous = midiInput;
  midiInput = input;
  if (previous){
    previous.onmidimessage = null;
    previous.close().catch(function(){});
  }
  if (input) input.onmidimessage = handleMidiMessage;
  else midiRecording = false;
}

function refreshMidiInputs(){
  var select = $('midiInput');
  var inputs = state.midiEnabled && midiAccess
    ? Array.from(midiAccess.inputs.values()).filter(function(input){ return input.state === 'connected'; })
    : [];
  var selected = inputs.includes(midiInput) ? midiInput : null;
  select.replaceChildren(new Option('入力デバイスを選択', ''));
  inputs.forEach(function(input){
    select.add(new Option(input.name || input.manufacturer || 'MIDI入力', input.id));
  });
  select.disabled = !inputs.length;
  select.value = selected?.id ?? '';
  setMidiInput(selected);
  syncMidiStatus();
}

function syncMidiEnabled(){
  $('midiEnabled').checked = state.midiEnabled;
  $('midiEnabled').disabled = !midiSupported;
  if (midiSupported && state.midiEnabled && !midiAccess && !midiRequest && !midiError){
    midiRequest = Promise.resolve().then(function(){ return navigator.requestMIDIAccess(); })
      .then(function(access){
        midiAccess = access;
        access.onstatechange = refreshMidiInputs;
      }).catch(function(){
        midiError = 'MIDI入力を開始できませんでした。ブラウザの権限を確認して、MIDI入力をオンにし直してください。';
      }).finally(function(){
        midiRequest = null;
        refreshMidiInputs();
      });
  }
  refreshMidiInputs();
}

function recordMidiNote(track, midi, velocity, now){
  if (!midiRecording || !playing || countingIn || performanceMode) return;
  var position = audiblePosition(now);
  var start = loopStartTick(), end = loopEndTick();
  if (!position || position.tick < start || position.tick >= end) return;
  var snap = state.gridSnap;
  var first = Math.ceil(start / snap) * snap;
  // グリッド線を含まない短いループでは、ループ開始位置に記録する。
  var tick = first < end ? Math.max(first, Math.floor(position.tick / snap) * snap) : start;
  var key = midi + ':' + tick;
  if (track.notes[key] === velocity) return;
  editProject(function(){
    track.notes[key] = velocity;
    var view = trackViews.get(track);
    if (view.updatePianoHit(midi, tick)){
      if (view.score && !view.score.editor.hidden) view.score.draw();
    }
    else {
      var shift = Math.max(0, midi - view.pianoRange.top);
      if (selectionCursor){
        selectionCursor = { ...selectionCursor, row: selectionCursor.row + shift };
        selectionAnchor = { ...selectionAnchor, row: selectionAnchor.row + shift };
      }
      refreshTrackGrid(track);
      markedColumn = -1;
    }
  });
}

function handleMidiMessage(event){
  if (!state.midiEnabled || event.currentTarget !== midiInput || event.data.length < 3) return;
  var [status, midi, velocity] = event.data;
  var command = status & 0xf0;
  if (command !== 0x90 && command !== 0x80) return;
  var key = (status & 0x0f) * 128 + midi;
  releaseTakeNote(key);
  midiVoices.get(key)?.();
  midiVoices.delete(key);
  var track = midiTrack();
  if (command === 0x80 || !velocity || !track) return;
  ensureCtx();
  var now = ctx.currentTime;
  if (trackAudible(track, anySolo())){
    var release = playTakeInput(track, midi, now, null, velocity);
    if (release) midiVoices.set(key, release);
  }
  if (takeRecording) captureTakeNote(track, midi, velocity, key);
  else recordMidiNote(track, midi, velocity, now);
}

function bindMidiInput(){
  $('midiEnabled').onchange = trackEdit(function(){
    state.midiEnabled = this.checked;
    midiError = '';
    if (this.checked) ensureCtx();
    syncMidiEnabled();
  });
  $('midiInput').onchange = function(){
    if (this.value) ensureCtx();
    setMidiInput(midiAccess?.inputs.get(this.value) ?? null);
    syncMidiStatus();
  };
  $('btnMidiRecord').onclick = function(){
    midiRecording = !midiRecording;
    syncMidiStatus();
  };
}

/* ---------- ラウドネス計測とリファレンス試聴 ---------- */


function loudnessWorklet(){
  class LiveLoudnessProcessor extends AudioWorkletProcessor {
    constructor(){
      super();
      this.port.onmessage = ({ data }) => {
        this.session = data;
        this.meter = data.start === null ? null : new LoudnessMeter(sampleRate, 2);
        this.lastReport = currentFrame;
      };
    }

    process([channels]){
      if (!this.meter || !channels.length) return true;
      var first = Math.max(0, this.session.start - currentFrame);
      var end = channels[0].length;
      if (first < end) this.meter.push(channels, first, end);
      if (currentFrame - this.lastReport >= sampleRate / 5){
        this.port.postMessage({ id: this.session.id, values: this.meter.read() });
        this.lastReport = currentFrame;
      }
      return true;
    }
  }
  registerProcessor('muse-loudness', LiveLoudnessProcessor);
}

var loudnessNode = null;
var loudnessSession = { id: 0, start: null };
var mixLoudness = -Infinity;
var reference = null;
var referenceSource = null;
var referenceStartTime = null;
var referenceRequest = 0;
var listeningToReference = false;

async function setupLoudness(c, output){
  var url = URL.createObjectURL(new Blob(
    [truePeakPhases.toString(), '\n', LoudnessMeter.toString(), '\n(', loudnessWorklet.toString(), ')();'],
    { type: 'text/javascript' },
  ));
  try {
    await c.audioWorklet.addModule(url);
    loudnessNode = new AudioWorkletNode(c, 'muse-loudness', {
      channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [1],
    });
    loudnessNode.port.onmessage = function({ data }){
      if (data.id !== loudnessSession.id) return;
      var values = data.values;
      mixLoudness = values.integrated;
      syncLoudnessTarget();
      $('loudnessIntegrated').value = formatLoudness(values.integrated, 'LUFS');
      $('loudnessShortTerm').value = formatLoudness(values.shortTerm, 'LUFS');
      $('loudnessTruePeak').value = formatLoudness(values.truePeak, 'dBTP');
      if ($('referenceMatch').checked) updateReferenceLevel();
    };
    // Worklet の出力は無音。マスターの音声経路とは並列に接続する。
    output.connect(loudnessNode).connect(c.destination);
    loudnessNode.port.postMessage(loudnessSession);
    $('loudnessStatus').textContent = '';
  } catch (err){
    $('loudnessStatus').textContent = 'このブラウザではラウドネスメーターを起動できません。';
  } finally {
    URL.revokeObjectURL(url);
  }
}

function formatLoudness(value, unit){
  return Number.isFinite(value) ? value.toFixed(1) + ' ' + unit : '—';
}

function setLoudnessSession(time = null, reset = time !== null){
  loudnessSession = { id: loudnessSession.id + 1, start: time === null ? null : Math.ceil(time * ctx.sampleRate) };
  loudnessNode?.port.postMessage(loudnessSession);
  if (!reset) return;
  mixLoudness = -Infinity;
  syncLoudnessTarget();
  ['loudnessIntegrated', 'loudnessShortTerm', 'loudnessTruePeak'].forEach(function(id){ $(id).value = '—'; });
  updateReferenceLevel();
}

function updateReferenceLevel(){
  var status = $('referenceMatchStatus');
  if (!reference) {
    status.value = '';
    return;
  }
  var match = $('referenceMatch').checked;
  var available = Number.isFinite(mixLoudness) && Number.isFinite(reference.level.integrated);
  var gainDb = match && available ? mixLoudness - reference.level.integrated : 0;
  // 補正によってトゥルーピークが 0 dBTP を超えないようにする。
  var appliedDb = match && available ? Math.min(gainDb, -reference.level.truePeak) : gainDb;
  var gain = graph.referenceLevel.gain;
  gain.setTargetAtTime(10 ** (appliedDb / 20), ctx.currentTime, 0.025);
  status.value = !match ? '' : available
    ? formatLoudness(appliedDb, 'dB') + (appliedDb < gainDb ? '（ピーク上限）' : '')
    : 'レベルマッチには自曲と参照曲の測定値が必要です。';
}

function syncReferenceMonitor(){
  var selected = listeningToReference && !!reference;
  var useReference = playing && selected;
  var now = ctx.currentTime;
  [[graph.mixMonitor, useReference ? 0 : 1], [graph.referenceMonitor, useReference ? 1 : 0]]
    .forEach(function([node, level]){
      node.gain.cancelAndHoldAtTime(now);
      node.gain.linearRampToValueAtTime(level, now + 0.008);
    });
  $('btnReferenceAB').textContent = selected ? 'B：リファレンス曲' : 'A：自分の曲';
  $('btnReferenceAB').setAttribute('aria-pressed', String(selected));
}

function startReference(time){
  if (!reference || referenceSource) return;
  var source = ctx.createBufferSource();
  source.buffer = reference.buffer;
  source.loop = true;
  source.connect(graph.referenceLevel);
  source.start(Math.max(time, ctx.currentTime));
  referenceSource = source;
}

function stopReference(){
  if (!referenceSource) return;
  referenceSource.stop();
  referenceSource.disconnect();
  referenceSource = null;
}

function clearReference(){
  referenceRequest++;
  stopReference();
  reference = null;
  listeningToReference = false;
  if (graph) syncReferenceMonitor();
  $('btnReferenceAB').disabled = $('btnReferenceClear').disabled = $('referenceMatch').disabled = true;
  $('referenceStatus').textContent = '';
  $('referenceMatchStatus').value = '';
  $('referenceMatch').checked = false;
}

async function loadReference(file){
  var request = ++referenceRequest;
  var status = $('referenceStatus');
  status.textContent = 'リファレンス曲を測定中…';
  try {
    if (!/\.(wav|mp3)$/i.test(file.name)) throw new Error('WAV または MP3 を選択してください。');
    var c = ensureCtx();
    var buffer;
    try {
      buffer = await c.decodeAudioData(await file.arrayBuffer());
    } catch (err){
      throw new Error('音声ファイルを読み込めませんでした。');
    }
    if (request !== referenceRequest) return;
    if (buffer.numberOfChannels > 2) throw new Error('モノラルまたはステレオの音声を選択してください。');
    var left = buffer.getChannelData(0);
    var channels = [left, buffer.numberOfChannels === 2 ? buffer.getChannelData(1) : left];
    var meter = new LoudnessMeter(buffer.sampleRate, 2);
    var chunk = buffer.sampleRate;
    for (var first = 0; first < buffer.length; first += chunk){
      meter.push(channels, first, Math.min(first + chunk, buffer.length));
      await new Promise(resolve => setTimeout(resolve, 0));
      if (request !== referenceRequest) return;
    }
    var padding = new Float32Array(meter.taps);
    meter.push([padding, padding], 0, padding.length, false);
    stopReference();
    reference = { buffer, level: meter.read() };
    listeningToReference = false;
    syncReferenceMonitor();
    if (playing && referenceStartTime !== null) startReference(referenceStartTime);
    status.textContent = file.name;
    $('btnReferenceAB').disabled = $('btnReferenceClear').disabled = $('referenceMatch').disabled = false;
    updateReferenceLevel();
  } catch (err){
    if (request === referenceRequest) status.textContent = err.message;
  }
}

function resetReferenceForProject(){
  clearReference();
  setLoudnessSession(playing ? Math.max(referenceStartTime, ctx.currentTime) : null, true);
}

function bindReferenceControls(){
  $('referenceFile').onchange = function(){
    var file = this.files[0];
    this.value = '';
    if (file) void loadReference(file);
  };
  $('btnReferenceAB').onclick = function(){
    listeningToReference = !listeningToReference;
    syncReferenceMonitor();
  };
  $('btnReferenceClear').onclick = clearReference;
  $('referenceMatch').onchange = updateReferenceLevel;
}

/* ---------- 動画同期 ---------- */
var MAX_VIDEO_MARKERS = 128;
var videoSource = null, pendingVideo = null;

function validVideoReference(ref){
  return !!ref && typeof ref.name === 'string' && ref.name.length > 0 && ref.name.length <= 1024 &&
    Number.isSafeInteger(ref.size) && ref.size > 0 && Number.isSafeInteger(ref.lastModified) &&
    Number.isFinite(ref.duration) && ref.duration > 0;
}

function validateVideoProject(project){
  if (project.videoReference !== undefined && !validVideoReference(project.videoReference)){
    throw new Error('動画ファイルの参照が不正です。');
  }
  if (project.videoMarkers !== undefined && (!Array.isArray(project.videoMarkers) ||
      project.videoMarkers.length > MAX_VIDEO_MARKERS || !project.videoMarkers.every(function(marker){
        return marker && Number.isFinite(marker.seconds) && marker.seconds >= 0 &&
          typeof marker.name === 'string' && !!marker.name.trim() && marker.name.length <= 80;
      }))){
    throw new Error('動画マーカーの設定が不正です。');
  }
}

function copyVideoReference({ name, size, lastModified, duration }){
  return { name, size, lastModified, duration };
}

function sameVideoReference(a, b){
  return a && b && a.name === b.name && a.size === b.size && a.lastModified === b.lastModified &&
    a.duration === b.duration;
}

function disposeVideo(source){
  if (!source) return;
  var video = source.element;
  video.onloadedmetadata = video.onerror = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
  URL.revokeObjectURL(source.url);
}

function restoreVideoProject(project){
  disposeVideo(pendingVideo);
  pendingVideo = null;
  state.videoReference = project.videoReference && copyVideoReference(project.videoReference);
  state.videoMarkers = (project.videoMarkers ?? []).map(({ name, seconds }) => ({ name, seconds }));
  if (!sameVideoReference(state.videoReference, videoSource?.reference)){
    disposeVideo(videoSource);
    videoSource = null;
  }
  if (state.videoReference || state.videoMarkers.length) $('videoSync').open = true;
  refreshVideoControls();
}

function loadVideo(file){
  disposeVideo(pendingVideo);
  var element = $('videoPreview').cloneNode(false);
  var source = { element, url: URL.createObjectURL(file), playFailed: false };
  pendingVideo = source;
  $('btnVideoClear').disabled = false;
  $('videoStatus').textContent = '動画を読み込んでいます…';
  element.onerror = function(){
    if (source !== pendingVideo && source !== videoSource) return;
    if (source === pendingVideo) pendingVideo = null;
    else videoSource = null;
    disposeVideo(source);
    refreshVideoControls();
    $('videoStatus').textContent = '動画を再生できません。このブラウザで再生できる動画ファイルを選んでください。';
  };
  element.onloadedmetadata = function(){
    if (source !== pendingVideo) return;
    var reference = copyVideoReference({ name: file.name, size: file.size,
      lastModified: file.lastModified, duration: element.duration });
    if (!validVideoReference(reference) || !element.videoWidth){
      element.onerror();
      return;
    }
    pendingVideo = null;
    element.onloadedmetadata = null;
    editProject(function(){
      disposeVideo(videoSource);
      source.reference = reference;
      videoSource = source;
      $('videoPreview').replaceWith(element);
      state.videoReference = reference;
      refreshVideoControls();
      syncVideo(true);
    });
  };
  element.muted = true;
  element.src = source.url;
}

function transportPosition(){
  var now = ctx?.currentTime ?? 0;
  var position;
  if (playing && !countingIn){
    if (performanceMode){
      var bar = performanceBars.findLast(entry => entry.time <= now);
      position = bar?.ticks.findLast(entry => entry.time <= now);
    } else {
      position = audiblePosition(now);
    }
  }
  var tick = position?.tick ?? pendingSeek ?? 0;
  var elapsed = position ? Math.min(now - position.time, secondsBetweenTicks(state, tick, tick + 1)) : 0;
  return { seconds: secondsBetweenTicks(state, 0, tick) + elapsed, running: !!position, pass: position?.pass };
}

function syncVideo(force = false, seekTick = null){
  var source = videoSource;
  if (!source) return;
  var video = source.element;
  var position = transportPosition();
  var seconds = seekTick === null ? position.seconds : secondsBetweenTicks(state, 0, seekTick);
  if (playing && !position.running && seekTick === null) return;
  var target = Math.min(seconds, video.duration);
  var running = seekTick === null && position.running && target < video.duration;
  if (!running && !video.paused) video.pause();
  var looped = position.pass !== source.pass;
  source.pass = position.pass;
  if (force || looped || Math.abs(video.currentTime - target) > 0.08) video.currentTime = target;
  if (running && video.paused && !source.playFailed){
    video.play().catch(function(error){
      if (source !== videoSource || error.name === 'AbortError') return;
      source.playFailed = true;
      $('videoStatus').textContent = '動画の再生を開始できませんでした。停止してから再生し直してください。';
    });
  }
}

function videoTimeLabel(seconds){
  return seconds.toFixed(3) + '秒';
}

function refreshVideoControls(){
  var ref = state.videoReference;
  $('videoPreview').hidden = !videoSource;
  $('btnVideoFile').textContent = ref ? '動画ファイルを再選択' : '動画ファイルを選択';
  $('btnVideoClear').disabled = !ref && !pendingVideo;
  $('btnVideoFitBars').disabled = $('btnVideoFitTempo').disabled = !ref;
  $('btnVideoUsePosition').disabled = !videoSource;
  $('videoReference').textContent = ref ? ref.name + '（' + videoTimeLabel(ref.duration) + '）' : '';
  $('videoStatus').textContent = ref && !videoSource ?
    'プレビューを表示するには元の動画ファイルを再選択してください。' : '';
}

function videoTickAt(seconds, end){
  var low = 0, high = end;
  // MIDIテンポと直線カーブにも対応するため、既存の時間換算を逆引きする。
  for (var i = 0; i < 24; i++){
    var mid = (low + high) / 2;
    if (secondsBetweenTicks(state, 0, mid) < seconds) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

function seekVideoTime(seconds){
  var end = state.stepCount * TICKS_PER_STEP;
  if (performanceMode){
    $('videoStatus').textContent = 'シークするにはパフォーマンスモードをオフにしてください。';
    return;
  }
  if (seconds >= secondsBetweenTicks(state, 0, end)){
    $('videoStatus').textContent = '指定した時刻はプロジェクトの範囲外です。小節数やテンポを調整してください。';
    return;
  }
  var tick = Math.min(end - 1, Math.round(videoTickAt(seconds, end)));
  if (state.loop && (tick < loopStartTick() || tick >= loopEndTick())){
    editProject(clearSectionLoop);
    refreshLoopControls();
  }
  seekToTick(tick);
  if (!pendingVideo && (videoSource || !state.videoReference)) $('videoStatus').textContent = '';
}

function refreshVideoMarkers(){
  var lane = $('videoMarkerLane'), select = $('videoMarkerList');
  var selected = select.value;
  var end = state.stepCount * TICKS_PER_STEP;
  var bars = barCount(state.stepCount), duration = secondsBetweenTicks(state, 0, end);
  lane.replaceChildren();
  lane.hidden = !state.videoMarkers.length;
  lane.style.gridTemplateColumns = 'repeat(' + bars + ', minmax(64px, 1fr))';
  select.replaceChildren();
  state.videoMarkers.map((marker, index) => ({ marker, index })).sort((a, b) =>
    a.marker.seconds - b.marker.seconds || a.index - b.index).forEach(function({ marker, index }){
    var outside = marker.seconds >= duration;
    var label = marker.name + '（' + videoTimeLabel(marker.seconds) + (outside ? '・範囲外' : '') + '）';
    select.add(new Option(label, index));
    if (outside) return;
    var position = videoTickAt(marker.seconds, end) / TICKS_PER_BAR;
    var bar = Math.floor(position);
    var slot = document.createElement('div');
    slot.className = 'video-marker-slot';
    slot.style.gridColumn = bar + 1;
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'video-marker';
    button.style.left = (position - bar) * 100 + '%';
    button.textContent = '◆';
    button.title = label;
    button.setAttribute('aria-label', label + 'へ移動');
    button.onclick = function(){
      select.value = index;
      seekVideoTime(marker.seconds);
    };
    slot.append(button);
    lane.append(slot);
  });
  if ([...select.options].some(option => option.value === selected)) select.value = selected;
  $('btnVideoMarkerJump').disabled = $('btnVideoMarkerDelete').disabled = !select.options.length;
}

function fitVideoBars(){
  var duration = state.videoReference?.duration;
  if (!duration) return;
  var bars = Math.max(1, state.tempoMap.at(-1)?.bar ?? 1);
  var limit = MAX_STEPS / DEFAULT_STEPS;
  while (bars < limit && secondsBetweenTicks(state, 0, bars * TICKS_PER_BAR) < duration) bars++;
  if (playing) stopPlay();
  editProject(function(){ setSequenceLength(bars * DEFAULT_STEPS); });
  var seconds = secondsBetweenTicks(state, 0, bars * TICKS_PER_BAR);
  $('videoStatus').textContent = bars + '小節（' + videoTimeLabel(seconds) + '）に設定しました。' +
    (seconds < duration ? '動画全体を収めるにはテンポも調整してください。' : '');
}

function fitVideoTempo(){
  var duration = state.videoReference?.duration;
  if (!duration) return;
  var end = state.stepCount * TICKS_PER_STEP;
  var candidate = { bpm: state.bpm, tempoMap: structuredClone(state.tempoMap),
    midiTempos: structuredClone(state.midiTempos) };
  function lengthAt(bpm){
    setOpeningTempo(candidate, bpm);
    return secondsBetweenTicks(candidate, 0, end);
  }
  // 途中の変更点を残したまま、動画に最も近い長さになる曲頭の整数BPMを探す。
  var low = 4, high = 1000;
  while (low < high){
    var mid = Math.floor((low + high) / 2);
    if (lengthAt(mid) > duration) low = mid + 1;
    else high = mid;
  }
  var bpm = low;
  var difference = Math.abs(lengthAt(bpm) - duration);
  if (bpm > 4 && Math.abs(lengthAt(bpm - 1) - duration) < difference) bpm--;
  if (playing) stopPlay();
  editProject(function(){
    setOpeningTempo(state, bpm);
    syncMidiTimingControls();
    refreshTempoLane();
    syncSpatialFxControls();
    syncVideo(true);
  });
  var actual = lengthAt(bpm);
  $('videoStatus').textContent = '曲頭を' + bpm + ' BPMに設定しました。プロジェクト ' +
    videoTimeLabel(actual) + '、動画との差 ' + videoTimeLabel(Math.abs(actual - duration)) + '。';
}

function bindVideoControls(){
  $('btnVideoFile').onclick = function(){ $('videoFile').click(); };
  $('videoFile').onchange = function(){
    var file = this.files[0];
    this.value = '';
    if (file) loadVideo(file);
  };
  $('btnVideoClear').onclick = trackEdit(function(){
    restoreVideoProject({ videoMarkers: state.videoMarkers });
  });
  $('btnVideoFitBars').onclick = fitVideoBars;
  $('btnVideoFitTempo').onclick = fitVideoTempo;
  $('btnVideoUsePosition').onclick = function(){
    $('videoSeekSeconds').value = $('videoPreview').currentTime.toFixed(3);
  };
  $('videoSeekForm').onsubmit = function(event){
    event.preventDefault();
    seekVideoTime($('videoSeekSeconds').valueAsNumber);
  };
  $('videoMarkerForm').onsubmit = function(event){
    event.preventDefault();
    var input = $('videoMarkerName'), name = input.value.trim();
    var time = $('videoSeekSeconds');
    if (!name || !time.reportValidity()) return;
    if (state.videoMarkers.length >= MAX_VIDEO_MARKERS){
      $('videoStatus').textContent = '動画マーカーは最大' + MAX_VIDEO_MARKERS + '件です。';
      return;
    }
    editProject(function(){
      state.videoMarkers.push({ name, seconds: time.valueAsNumber });
      refreshVideoMarkers();
      $('videoMarkerList').value = state.videoMarkers.length - 1;
      input.value = '';
    });
  };
  $('btnVideoMarkerJump').onclick = function(){
    var marker = state.videoMarkers[$('videoMarkerList').value];
    if (marker) seekVideoTime(marker.seconds);
  };
  $('btnVideoMarkerDelete').onclick = trackEdit(function(){
    state.videoMarkers.splice(Number($('videoMarkerList').value), 1);
    refreshVideoMarkers();
  });
}

/* ---------- 歌詞トラック ---------- */
var selectedLyric = -1, activeLyric = -1;
var lyricTiming = null;

function validLyric(line){
  return !!line && typeof line.text === 'string' && !!line.text.trim() && line.text.length <= 500 &&
    (line.unit === 'seconds' ? Number.isFinite(line.seconds) && line.seconds >= 0 :
      line.unit === 'musical' && Number.isSafeInteger(line.bar) && line.bar >= 1 &&
      Number.isFinite(line.beat) && line.beat >= 1);
}

function validateLyrics(lines){
  if (lines !== undefined && (!Array.isArray(lines) || !lines.every(validLyric))){
    throw new Error('歌詞または開始時刻の形式が不正です。');
  }
}

function lyricTick(line, measures){
  var measure = measures[line.bar - 1];
  if (!measure) return null;
  var tick = measure.tick + (line.beat - 1) * measure.beat;
  return tick < measure.end ? tick : null;
}

function lyricStartTimes(){
  var { lyrics, bpm, tempoMap, midiTempos, midiMeters } = state;
  if (lyricTiming?.lyrics === lyrics && lyricTiming.bpm === bpm &&
      lyricTiming.tempoMap === tempoMap && lyricTiming.midiTempos === midiTempos &&
      lyricTiming.midiMeters === midiMeters) return lyricTiming.starts;
  var measures = scoreMeasures(MAX_TICKS);
  var starts = lyrics.map(function(line){
    if (line.unit === 'seconds') return line.seconds;
    var tick = lyricTick(line, measures);
    return tick === null ? Infinity : secondsBetweenTicks(state, 0, tick);
  });
  lyricTiming = { lyrics, bpm, tempoMap, midiTempos, midiMeters, starts };
  return starts;
}

function updateLyricsPlayback(){
  var next = -1;
  if (playing && state.lyrics.length){
    var position = transportPosition();
    if (position.running){
      var latest = -Infinity;
      lyricStartTimes().forEach(function(seconds, index){
        if (seconds <= position.seconds && seconds >= latest){
          latest = seconds;
          next = index;
        }
      });
    }
  }
  if (next === activeLyric) return;
  var guide = $('lyricsGuide');
  guide.children[activeLyric]?.removeAttribute('aria-current');
  activeLyric = next;
  var row = guide.children[next];
  if (!row) return;
  row.setAttribute('aria-current', 'true');
  if (row.offsetTop < guide.scrollTop || row.offsetTop + row.offsetHeight > guide.scrollTop + guide.clientHeight){
    guide.scrollTop = row.offsetTop;
  }
}

function syncLyricUnit(){
  var seconds = $('lyricsUnit').value === 'seconds';
  [['lyricsBar', seconds], ['lyricsBeat', seconds], ['lyricsSeconds', !seconds]].forEach(function([id, hidden]){
    var input = $(id);
    input.disabled = input.parentElement.hidden = hidden;
  });
}

function selectLyric(index){
  selectedLyric = index;
  var line = state.lyrics[index];
  $('lyricsText').value = line?.text ?? '';
  $('lyricsUnit').value = line?.unit ?? 'musical';
  $('lyricsBar').value = line?.bar ?? 1;
  $('lyricsBeat').value = line?.beat ?? 1;
  $('lyricsSeconds').value = line?.seconds ?? 0;
  syncLyricUnit();
  $('lyricsSave').textContent = line ? '変更を保存' : '歌詞行を追加';
  $('lyricsEditActions').hidden = !line;
  $('lyricsUp').disabled = index <= 0;
  $('lyricsDown').disabled = index >= state.lyrics.length - 1;
  Array.from($('lyricsGuide').children).forEach(function(row, i){
    row.firstElementChild.setAttribute('aria-pressed', String(i === index));
  });
  $('lyricsStatus').textContent = '';
}

function renderLyrics(index = -1){
  var guide = $('lyricsGuide'), scroll = guide.scrollTop;
  guide.replaceChildren();
  state.lyrics.forEach(function(line, i){
    var row = document.createElement('li'), button = document.createElement('button');
    var time = document.createElement('span'), text = document.createElement('span');
    time.textContent = line.unit === 'seconds' ? line.seconds + '秒' : line.bar + '小節・' + line.beat + '拍';
    text.textContent = line.text;
    button.type = 'button';
    button.append(time, text);
    button.onclick = function(){ selectLyric(i); };
    row.appendChild(button);
    guide.appendChild(row);
  });
  guide.scrollTop = scroll;
  $('lyricsEmpty').hidden = state.lyrics.length > 0;
  activeLyric = -1;
  selectLyric(index);
  updateLyricsPlayback();
}

function changeLyrics(lines, index, message){
  editProject(function(){ state.lyrics = lines; });
  renderLyrics(index);
  $('lyricsStatus').textContent = message;
}

function bindLyrics(){
  $('lyricsUnit').onchange = syncLyricUnit;
  $('lyricsForm').onsubmit = function(event){
    event.preventDefault();
    var text = $('lyricsText').value.trim(), unit = $('lyricsUnit').value;
    var line = unit === 'seconds' ? { text, unit, seconds: $('lyricsSeconds').valueAsNumber } :
      { text, unit, bar: $('lyricsBar').valueAsNumber, beat: $('lyricsBeat').valueAsNumber };
    if (!validLyric(line) || (unit === 'musical' && lyricTick(line, scoreMeasures(MAX_TICKS)) === null)){
      $('lyricsStatus').textContent = '歌詞を入力し、開始時刻に有効な小節・拍または0以上の秒数を指定してください。';
      return;
    }
    var lines = state.lyrics.slice();
    var adding = selectedLyric < 0;
    lines[adding ? lines.length : selectedLyric] = line;
    changeLyrics(lines, selectedLyric, adding ? '歌詞行を追加しました。' : '歌詞行を更新しました。');
    if (adding) $('lyricsText').focus();
  };
  $('lyricsNew').onclick = function(){
    selectLyric(-1);
    $('lyricsText').focus();
  };
  $('lyricsDelete').onclick = function(){
    var lines = state.lyrics.slice();
    lines.splice(selectedLyric, 1);
    changeLyrics(lines, -1, '歌詞行を削除しました。');
    $('lyricsText').focus();
  };
  [['lyricsUp', -1], ['lyricsDown', 1]].forEach(function([id, delta]){
    $(id).onclick = function(){
      var lines = state.lyrics.slice(), next = selectedLyric + delta;
      [lines[selectedLyric], lines[next]] = [lines[next], lines[selectedLyric]];
      changeLyrics(lines, next, '歌詞行を移動しました。');
      $('lyricsGuide').children[next].firstElementChild.focus();
    };
  });
}

/* ---------- スケジューラ ---------- */
var playing = false, currentTick = 0, nextTime = 0, timer = null;
var countingIn = false;
var pendingSeek = null;
var sequenceBuses = new Map();

function sequenceDestination(c, dest){
  if (c !== ctx) return dest;
  var bus = sequenceBuses.get(dest);
  if (!bus){
    bus = c.createGain();
    bus.connect(dest);
    sequenceBuses.set(dest, bus);
  }
  return bus;
}

function disconnectSequenceBuses(){
  sequenceBuses.forEach(function(bus){ bus.disconnect(); });
  sequenceBuses.clear();
}

function seekToStep(step){
  seekToTick(step * TICKS_PER_STEP);
}

function seekToTick(tick){
  if (sampleCapture?.range && !sampleCapture.stopping) stopPlay();
  if (playing && performanceMode) return;
  if (takeRecording && playing) finishTakeRecording();
  clearStepMarks();
  markPosition(tick);
  if (!playing){
    pendingSeek = tick;
    syncVideo(true);
    updateScorePlayhead();
    return;
  }
  disconnectSequenceBuses();
  stopSamples();
  stopFrozenPlayback();
  graph.resetDuck();
  scheduledPositions.length = 0;
  refreshAutomation();
  currentTick = tick;
  samplePlaybackStart = tick;
  drumLoopPass = 0;
  nextTime = ctx.currentTime + 0.025;
  // 先読みしたクリックやカウントインを切断する。
  metronomeGate.disconnect();
  clickVolume.disconnect();
  connectMetronome();
  if (countingIn){
    countingIn = false;
    referenceStartTime = nextTime;
    stopReference();
    setLoudnessSession(nextTime);
    startReference(nextTime);
    syncAutomationControls();
    syncMidiStatus();
    $('btnPlay').textContent = '▶ 再生中…';
  }
  schedulerTick();
  syncVideo(true, tick);
}

function connectMetronome(){
  clickVolume = ctx.createGain();
  metronomeGate = ctx.createGain();
  metronomeGate.connect(clickVolume);
  clickVolume.connect(ctx.destination);
  updateClickLevels();
}
var clickVolume = null, metronomeGate = null;
var markedStep = -1, markedColumn = -1;

function updateClickLevels(){
  if (!clickVolume) return;
  clickVolume.gain.value = state.metronome.volume;
  metronomeGate.gain.value = state.metronome.enabled ? 1 : 0;
}

function scheduleClick(time, accented, destination){
  var oscillator = ctx.createOscillator(), envelope = ctx.createGain();
  oscillator.frequency.value = accented ? 1600 : 1100;
  envelope.gain.setValueAtTime(0, time);
  envelope.gain.linearRampToValueAtTime(accented ? 0.24 : 0.12, time + 0.002);
  envelope.gain.exponentialRampToValueAtTime(0.001, time + 0.045);
  oscillator.connect(envelope);
  envelope.connect(destination);
  oscillator.start(time);
  oscillator.stop(time + 0.045);
  oscillator.onended = function(){
    oscillator.disconnect();
    envelope.disconnect();
  };
}

function loopStartTick(){
  return (state.loop ? state.loop.start : 0) * TICKS_PER_STEP;
}

function loopEndTick(){
  return (state.loop ? state.loop.end + 1 : state.stepCount) * TICKS_PER_STEP;
}

var drumLoopPass = 0;
var rangePlayback = null;
var samplePlaybackStart = null;

function recordingTiming(){
  return JSON.stringify([state.stepCount, state.bpm, state.tempoMap, state.midiTempos, state.midiMeters]);
}

function schedulerTick(){
  if (!playing) return;
  if (rangePlayback && rangePlayback.timing !== recordingTiming()){
    stopPlay();
    return;
  }
  if (countingIn){
    // カウント中の停止で楽曲の発音が残らないよう、開始時刻まで待つ。
    if (ctx.currentTime < nextTime - (rangePlayback ? 0.06 : 0)) return;
    countingIn = false;
    if (!rangePlayback) nextTime = ctx.currentTime;
    $('btnPlay').textContent = '▶ 再生中…';
    setStatus('再生中です。');
    syncAutomationControls();
    syncMidiStatus();
  }
  if (performanceMode){
    schedulePerformance();
    return;
  }
  var range = rangePlayback?.range;
  var start = range?.firstTick ?? loopStartTick(), end = range?.endTick ?? loopEndTick();
  if (!range && (currentTick < start || currentTick >= end)) currentTick = start;
  while (nextTime < ctx.currentTime + 0.12){
    if (range && currentTick >= end){
      if (!rangePlayback.loop) return;
      drumLoopPass++;
      currentTick = start;
      nextTime = referenceStartTime + drumLoopPass * (range.end - range.start);
      if (nextTime >= ctx.currentTime + 0.12) return;
    }
    if (range && !Number.isInteger(currentTick)){
      var tick = Math.floor(currentTick);
      var time = nextTime - secondsBetweenTicks(state, tick, currentTick);
      audibleTracks(state).forEach(function(track){
        if (track.type === 'sample' && !track.frozen) scheduleSampleTimeline(ctx, graph, track, tick, time, state, start, end, range);
      });
      scheduledPositions.push({ tick: currentTick, time: nextTime, pass: drumLoopPass });
      markPosition(currentTick);
      nextTime += secondsBetweenTicks(state, currentTick, Math.min(end, Math.ceil(currentTick)));
      currentTick = Math.ceil(currentTick);
      continue;
    }
    if (state.metronome.enabled) scheduleMeterClick(currentTick, nextTime, end);
    scheduleAutomation(graph, currentTick, nextTime);
    scheduleMidiAutomation(graph, currentTick, nextTime, state);
    scheduleFrozenTick(currentTick, nextTime, start, end);
    var tracks = audibleTracks(state);
    scheduleDucking(ctx, graph, currentTick, nextTime, state, tracks, new Set(tracks), start, end, drumLoopPass);
    scheduleTick(ctx, graph, currentTick, nextTime, state, tracks, start, end,
      aiComparison?.playB ? aiComparison : null, drumLoopPass, null, range);
    samplePlaybackStart = null;
    scheduledPositions.push({ tick: currentTick, time: nextTime, pass: drumLoopPass });
    observeTakePosition(audiblePosition(ctx.currentTime));
    markPosition(currentTick);
    nextTime += secondsBetweenTicks(state, currentTick, Math.min(end, currentTick + 1));
    currentTick++;
    if (!range && currentTick === end){
      currentTick = start;
      drumLoopPass++;
    }
  }
}
async function startPlay(recording = null){
  stopAiCompositionPreview();
  stopTakePreview();
  ensureCtx();
  if (playing || (sampleCapture?.range && sampleCapture !== recording)) return;
  if (state.tracks.some(usesTrackInserts)){
    var request = ++transportStartRequest;
    var ready = await liveTrackInserts;
    if (request !== transportStartRequest || playing) return;
    if (!ready){
      finishTakeRecording();
      setStatus('トラックエフェクトを初期化できませんでした。');
      return;
    }
  }
  playing = true;
  wakeMixerMeters();
  drumLoopPass = 0;
  scheduledPositions.length = 0;
  currentTick = pendingSeek ?? loopStartTick();
  pendingSeek = null;
  if (currentTick < loopStartTick() || currentTick >= loopEndTick()) currentTick = loopStartTick();
  rangePlayback = recording;
  if (recording) currentTick = recording.range.firstTick;
  samplePlaybackStart = currentTick;
  nextTime = ctx.currentTime + 0.06;
  // クリックはライブ再生専用。書き出しに使うグラフには接続しない。
  connectMetronome();

  countingIn = state.metronome.countIn;
  if (countingIn){
    var first = performanceMode ? 0 : currentTick;
    var meter = meterAt(state, first);
    var beatTicks = TICKS_PER_BEAT * 4 / meter.denominator;
    for (var beat = 0; beat < meter.numerator; beat++){
      scheduleClick(nextTime + secondsBetweenTicks(state, first, first + beat * beatTicks), beat === 0, clickVolume);
    }
    nextTime += secondsBetweenTicks(state, first, first + meter.numerator * beatTicks);
  }
  referenceStartTime = nextTime;
  if (recording) armRangeRecording(recording, nextTime);
  setLoudnessSession(nextTime);
  startReference(nextTime);
  if (reference) syncReferenceMonitor();
  syncVideo(true, performanceMode ? 0 : currentTick);
  timer = setInterval(function(){
    schedulerTick();
    updateLyricsPlayback();
    syncVideo();
  }, 25);
  syncMidiStatus();
  syncAutomationControls();
  $('btnPlay').textContent = countingIn ? '▶ カウントイン中…' : '▶ 再生中…';
  setStatus(countingIn ? 'カウントイン中です。' : '再生中です。');
}
function stopPlay(){
  if (sampleCapture?.range && !sampleCapture.stopping) stopRangeRecording(sampleCapture);
  rangePlayback = null;
  samplePlaybackStart = null;
  finishTakeRecording();
  stopTakePreview();
  ++transportStartRequest;
  playing = false;
  clearPerformancePlayback();
  pendingSeek = null;
  if (videoSource) videoSource.playFailed = false;
  syncVideo(true);
  disconnectSequenceBuses();
  referenceStartTime = null;
  stopReference();
  if (reference) syncReferenceMonitor();
  setLoudnessSession();
  graph?.resetDuck();
  stopFrozenPlayback();
  releaseMidiNotes();
  stopSamples();
  if (timer){ clearInterval(timer); timer = null; }
  countingIn = false;
  if (clickVolume){
    metronomeGate.disconnect();
    clickVolume.disconnect();
    clickVolume = metronomeGate = null;
  }
  updateLyricsPlayback();
  $('btnPlay').textContent = '▶ 再生';
  clearStepMarks();
  finishRangeEdit();
  stopAutomationWrite();
  scheduledPositions.length = 0;
  refreshAutomation();
  syncAutomationControls();
  syncMidiStatus();
  setStatus('停止しました。');
}

/* ---------- パフォーマンス再生 ---------- */
var performanceMode = false;
var performanceTick = 0;
var performanceBars = [];
var pendingClips = new Map();
var clipPatterns = new WeakMap();

function setPerformanceMode(enabled){
  if (enabled !== performanceMode && playing) stopPlay();
  performanceMode = enabled;
  if (enabled && automationWriting) stopAutomationWrite();
  $('performanceMode').checked = enabled;
  syncMidiStatus();
  syncAutomationControls();
}

function liveClip(track, run){
  var index = state.tracks.indexOf(track);
  return index !== -1 && !track.frozen && state.scenes.includes(run.scene) &&
    run.scene.clips[index] === run.clip;
}

function clipPattern(track, clip){
  if (clipPatterns.has(clip)) return clipPatterns.get(clip);
  var pattern = track.type === 'drum' ? { parts: DRUMS.map(function(drum){
    return { id: drum.id, steps: [], fractionalHits: [], velocities: {}, stepSettings: {} };
  }) } : { notes: {} };
  clip.events.forEach(function(event){
    writeTrackEvent(pattern, { ...event, part: pattern.parts?.[event.row] }, event.tick, true);
  });
  clipPatterns.set(clip, pattern);
  return pattern;
}

function updatePerformanceGate(bus, soloActive){
  var audible = liveClip(bus.track, bus.run) && trackAudible(bus.track, soloActive) &&
    (bus.source === bus.track || partAudible(bus.source, hasPartSolo(bus.track)));
  bus.mute.gain.value = audible ? 1 : 0;
}

function syncPerformanceGates(){
  var soloActive = anySolo();
  performanceBars.forEach(function(bar){
    bar.buses.forEach(function(bus){ updatePerformanceGate(bus, soloActive); });
  });
}

function performanceDestination(bar, track, source, run){
  if (!bar.buses.has(source)){
    var mute = ctx.createGain(), boundary = ctx.createGain();
    mute.connect(boundary);
    boundary.connect(graph.inputs.get(source).gain);
    var bus = { mute: mute, boundary: boundary, track: track, source: source, run: run };
    updatePerformanceGate(bus, anySolo());
    bar.buses.set(source, bus);
  }
  return bar.buses.get(source).mute;
}

function disconnectPerformanceBar(bar){
  bar.buses.forEach(function(bus){
    bus.mute.disconnect();
    bus.boundary.disconnect();
  });
  bar.buses.clear();
}

function clearPerformancePlayback(){
  performanceBars.forEach(disconnectPerformanceBar);
  performanceBars.length = 0;
  pendingClips.clear();
  performanceTick = 0;
  syncLauncherPlayback();
}

function applyClipChanges(bar, changes){
  changes.forEach(function(run, track){
    if (run && liveClip(track, run)) bar.clips.set(track, { ...run, start: bar.tick });
    else bar.clips.delete(track);
  });
}

function setClipEndGates(previous, next){
  if (!previous) return;
  previous.buses.forEach(function(bus){
    var gain = bus.boundary.gain;
    gain.cancelScheduledValues(next.time);
    if (next.clips.get(bus.track) === bus.run) gain.setValueAtTime(1, next.time);
    else gain.setTargetAtTime(0, next.time, 0.004);
  });
}

function scheduleClipTick(bar, tick, time){
  bar.clips.forEach(function(run, track){
    if (!liveClip(track, run)) return;
    var length = run.clip.bars * TICKS_PER_BAR;
    var elapsed = tick - run.start;
    var position = elapsed % length;
    var first = position - position % TICKS_PER_BAR;
    scheduleTick(ctx, graph, position, time, state, [track], first, length, null,
      Math.floor(elapsed / length), {
        pattern: clipPattern(track, run.clip),
        patternStart: 0,
        tempoOffset: tick - position,
        destination: function(source){ return performanceDestination(bar, track, source, run); }
      });
  });
}

function schedulePerformance(){
  var now = ctx.currentTime;
  // リリースが終わった小節のバスと先読み情報を破棄する。
  while (performanceBars.length > 1 && performanceBars[1].time < now - 2){
    disconnectPerformanceBar(performanceBars.shift());
  }
  while (nextTime < now + 0.12){
    var bar = performanceBars.at(-1);
    if (performanceTick % TICKS_PER_BAR === 0){
      var next = { tick: performanceTick, time: nextTime, clips: new Map(bar?.clips), buses: new Map(), ticks: [] };
      next.clips.forEach(function(run, track){
        if (!liveClip(track, run)) next.clips.delete(track);
      });
      applyClipChanges(next, pendingClips);
      pendingClips.clear();
      setClipEndGates(bar, next);
      performanceBars.push(next);
      bar = next;
    }
    if (state.metronome.enabled) scheduleMeterClick(performanceTick, nextTime, Infinity);
    scheduleClipTick(bar, performanceTick, nextTime);
    bar.ticks.push({ tick: performanceTick, time: nextTime });
    nextTime += secondsBetweenTicks(state, performanceTick, performanceTick + 1);
    performanceTick++;
  }
  syncLauncherPlayback();
}

function queueClipChanges(changes){
  setPerformanceMode(true);
  if (!playing) startPlay();
  var index = performanceBars.findIndex(function(bar){ return bar.time > ctx.currentTime; });
  if (index === -1){
    changes.forEach(function(run, track){ pendingClips.set(track, run); });
  } else {
    // 先読み済みでも、小節の発音前ならその小節を差し替えられる。
    var bar = performanceBars[index];
    disconnectPerformanceBar(bar);
    applyClipChanges(bar, changes);
    setClipEndGates(performanceBars[index - 1], bar);
    bar.ticks.forEach(function(entry){ scheduleClipTick(bar, entry.tick, entry.time); });
  }
  syncLauncherPlayback();
}

function performanceSlots(){
  var now = ctx?.currentTime ?? 0;
  var audible = performanceBars.findLast(function(bar){ return bar.time <= now; });
  var upcoming = performanceBars.find(function(bar){ return bar.time > now; });
  var active = audible?.clips ?? new Map();
  var queued = new Map();
  if (upcoming){
    upcoming.clips.forEach(function(run, track){
      if (run !== active.get(track)) queued.set(track, run);
    });
    active.forEach(function(run, track){
      if (!upcoming.clips.has(track)) queued.set(track, null);
    });
  }
  pendingClips.forEach(function(run, track){ queued.set(track, run); });
  return { active: active, queued: queued };
}

/* ---------- UI構築 ---------- */
var $ = function(id){ return document.getElementById(id); };
function setStatus(msg){ $('status').textContent = msg || ''; }

function syncLoopControls(){
  ['loopStart', 'loopEnd'].forEach(function(id){
    var select = $(id);
    select.replaceChildren();
    for (var step = 0; step < state.stepCount; step++){
      select.add(new Option(step + 1, step));
    }
  });
  $('loopStart').value = state.loop ? state.loop.start : 0;
  $('loopEnd').value = state.loop ? state.loop.end : state.stepCount - 1;
  $('btnClearLoop').disabled = !state.loop;
  $('loopStatus').textContent = state.loop ?
    'ループ範囲 ' + (state.loop.start + 1) + '–' + (state.loop.end + 1) : '全範囲';
}

function buildStepDots(){
  var box = $('stepDots');
  box.innerHTML = '';
  for (var i = 0; i < state.stepCount; i++){
    var d = document.createElement('i');
    if (isMeterBeat(i * TICKS_PER_STEP, meterAt(state, i * TICKS_PER_STEP))) d.className = 'beat';
    if (state.loop && i >= state.loop.start && i <= state.loop.end) d.classList.add('in-loop');
    box.appendChild(d);
  }
}
function markPosition(tick){
  var step = Math.floor(tick / TICKS_PER_STEP);
  if (step !== markedStep){
    var dots = $('stepDots').children;
    if (dots[markedStep]) dots[markedStep].classList.remove('on');
    dots[step].classList.add('on');
    markedStep = step;
  }
  var column = tick - tick % state.gridSnap;
  if (column !== markedColumn){
    document.querySelectorAll('.cell.now').forEach(function(el){ el.classList.remove('now'); });
    document.querySelectorAll('.cell[data-tick="' + column + '"]').forEach(function(el){ el.classList.add('now'); });
    markedColumn = column;
  }
}
function clearStepMarks(){
  document.querySelectorAll('.cell.now, #stepDots .on').forEach(function(el){
    el.classList.remove(el.classList.contains('cell') ? 'now' : 'on');
  });
  markedStep = markedColumn = -1;
  updateScorePlayhead();
}

function gridColumnCount(){
  return Math.ceil(state.stepCount * TICKS_PER_STEP / state.gridSnap);
}

function resetVelocityEditor(editor, drumEditor = false, transpose){
  if (!editor.firstChild){
    editor.appendChild($('velocityEditor').content.cloneNode(true));
  }
  var mode = editor.querySelector('[type=checkbox]');
  var positions = editor.querySelector('select');
  var slider = editor.querySelector('[type=range]');
  var output = editor.querySelector('output');
  var selectedCell, read, write, paint, part;
  var pitchButtons = [];
  if (transpose){
    mode.parentElement.lastChild.textContent = ' ノート編集';
    pitchButtons = [-1, 1].map(function(semitone){
      var button = editor.querySelector('[data-transpose="' + semitone + '"]');
      if (!button){
        button = document.createElement('button');
        button.type = 'button';
        button.dataset.transpose = semitone;
        button.textContent = semitone < 0 ? '半音下げる' : '半音上げる';
        editor.append(button);
      }
      button.onclick = () => transpose(Number(selectedCell.dataset.midi), Number(positions.value), semitone);
      return button;
    });
  }
  var chance, roll;
  if (drumEditor){
    if (!editor.querySelector('.drum-chance')){
      mode.parentElement.lastChild.textContent = ' ステップ編集';
      editor.querySelector('span').before(
        drumStepSelect('発音確率', 'drum-chance', 0, DEFAULT_DRUM_CHANCE, '%'),
        drumStepSelect('ハイハットロール', 'drum-roll', 1, MAX_HAT_HITS, '打')
      );
    }
    chance = editor.querySelector('.drum-chance');
    roll = editor.querySelector('.drum-roll');
    chance.onchange = roll.onchange = trackEdit(function(){
      setDrumStepSettings(part, Number(positions.value), Number(chance.value), Number(roll.value));
      paint();
    });
  }

  function sync(){
    var tick = Number(positions.value);
    slider.value = read(tick);
    output.value = slider.value;
    pitchButtons.forEach(button => { button.disabled = false; });
    if (drumEditor){
      chance.value = part.stepSettings[tick]?.chance ?? DEFAULT_DRUM_CHANCE;
      roll.value = part.stepSettings[tick]?.roll ?? 1;
      chance.disabled = false;
      roll.disabled = part.id !== 'hihat';
    }
  }

  function clear(){
    if (selectedCell) selectedCell.classList.remove('velocity-selected');
    selectedCell = null;
    positions.replaceChildren();
    positions.disabled = slider.disabled = true;
    output.value = '—';
    pitchButtons.forEach(button => { button.disabled = true; });
    if (drumEditor) chance.disabled = roll.disabled = true;
  }

  mode.onchange = function(){
    finishRangeEdit();
    clear();
  };
  positions.onchange = sync;
  bindRange(slider, function(){
    write(Number(positions.value), Number(slider.value));
    paint();
    output.value = slider.value;
  });
  clear();

  return function(cell, positionsInCell, getVelocity, setVelocity, repaint, drumPart){
    if (!mode.checked) return false;
    finishRangeEdit();
    clear();
    if (!positionsInCell.length) return true;
    selectedCell = cell;
    selectedCell.classList.add('velocity-selected');
    read = getVelocity;
    write = setVelocity;
    paint = repaint;
    part = drumPart;
    positionsInCell.forEach(function(tick){
      positions.add(new Option(cell.dataset.voice + ' · ' + (tick + 1), tick));
    });
    positions.disabled = positionsInCell.length === 1;
    slider.disabled = false;
    sync();
    return true;
  };
}

function renderCellHits(cell, hits, tick, activeClass, velocity){
  cell.replaceChildren();
  var positions = Array.from(hits).filter(function(position){
    return position >= tick && position < Math.min(tick + state.gridSnap, state.stepCount * TICKS_PER_STEP);
  }).sort(function(a, b){ return a - b; });
  var aligned = positions.includes(tick);
  cell.classList.toggle(activeClass, aligned);
  if (aligned) cell.style.setProperty('--velocity-fill', velocityFill(velocity(tick)));
  positions.forEach(function(position){
    if (position === tick) return;
    var marker = document.createElement('span');
    marker.className = 'off-grid-hit';
    marker.style.left = (position - tick) / state.gridSnap * 100 + '%';
    marker.style.opacity = velocityFill(velocity(position));
    marker.setAttribute('aria-hidden', 'true');
    cell.appendChild(marker);
  });
  var label = cell.dataset.voice + ' グリッド位置 ' + (tick / state.gridSnap + 1);
  if (positions.length){
    label += '、ベロシティ ' + positions.map(velocity).join('、');
  }
  cell.setAttribute('aria-label', label);
  cell.title = label;
  return positions;
}

function drumStepSelect(text, className, first, last, suffix){
  var label = document.createElement('label');
  var select = document.createElement('select');
  select.className = className;
  for (var value = first; value <= last; value++) {
    select.add(new Option(className === 'drum-roll' && value === 1 ? 'なし' : value + suffix, value));
  }
  label.append(text + ' ', select);
  return label;
}

function mountDrumKit(track, editor){
  var select = editor.querySelector('.drum-kit-select');
  var current = editor.querySelector('.drum-kit-current');
  var name = editor.querySelector('.drum-kit-name');
  var parts = editor.querySelector('.drum-kit-parts');
  var kit = function(){ return track.drumKit ?? DEFAULT_DRUM_KIT; };
  var selectionVersion = 0;
  name.maxLength = MAX_TRACK_NAME;

  function editable(){ return editor.isConnected && !editor.disabled; }

  function applyKit(next){
    if (next === kit()) return;
    stopSamples(function(sourceTrack){ return sourceTrack === track; });
    editProject(function(){ track.drumKit = next === DEFAULT_DRUM_KIT ? undefined : next; });
    syncCurrent();
  }

  function syncOptions(){
    var placeholder = new Option('キットを選択', '', true, true);
    placeholder.disabled = true;
    var presets = document.createElement('optgroup');
    presets.label = 'プリセット';
    Object.entries(DRUM_KIT_PRESETS).forEach(function([id, preset]){
      presets.append(new Option(preset.label, id));
    });
    select.replaceChildren(placeholder, presets);
    if (state.drumKits.length){
      var named = document.createElement('optgroup');
      named.label = 'このプロジェクトのカスタムキット';
      state.drumKits.forEach(function(entry, index){
        named.append(new Option(entry.name, 'saved-' + index));
      });
      select.append(named);
    }
  }

  var partViews = DRUMS.map(function(drum){
    var row = document.createElement('div');
    row.className = 'row';
    var label = document.createElement('label');
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = 'audio/*,.wav,.mp3';
    label.append(drum.label + 'の音声 ', input);
    var filename = document.createElement('output');
    var reset = document.createElement('button');
    reset.type = 'button';
    reset.textContent = drum.label + 'をプリセット音色に戻す';
    row.append(label, filename, reset);
    parts.append(row);
    var request = 0;

    function replacePart(sample){
      var samples = { ...kit().samples };
      if (sample) samples[drum.id] = sample;
      else delete samples[drum.id];
      applyKit(kit().preset === 'standard' && !Object.keys(samples).length
        ? DEFAULT_DRUM_KIT : { preset: kit().preset, samples: samples });
    }
    input.onchange = async function(){
      var file = input.files[0];
      input.value = '';
      if (!file || !editable()) return;
      var version = selectionVersion;
      var load = ++request;
      function active(){ return editable() && version === selectionVersion && load === request; }
      try {
        var sample = await makeSample(file);
        sample.name = file.name.slice(0, MAX_TRACK_NAME) || drum.label;
        await decodeSample(sample);
        if (active()){
          replacePart(sample);
          setStatus(drum.label + 'の音声を置き換えました。');
        }
      } catch (err){
        if (active()) setStatus('ドラム音声を読み込めませんでした。' + err.message);
      }
    };
    reset.onclick = function(){
      if (!editable()) return;
      ++request;
      replacePart();
    };
    return { voice: drum.id, filename, reset };
  });

  function syncCurrent(){
    var activeKit = kit();
    var custom = Object.keys(activeKit.samples).length > 0;
    current.textContent = '使用中　' + DRUM_KIT_PRESETS[activeKit.preset].label +
      (custom ? '（音声ファイルで置き換え済み）' : '');
    partViews.forEach(function(part){
      var sample = activeKit.samples[part.voice];
      part.filename.textContent = sample?.name ?? 'プリセット音色';
      part.reset.disabled = !sample;
    });
  }

  select.onchange = function(){
    if (!editable() || !select.value) return;
    ++selectionVersion;
    var id = select.value;
    if (id.startsWith('saved-')){
      var entry = state.drumKits[Number(id.slice(6))];
      applyKit(entry.kit);
      name.value = entry.name;
      setStatus('「' + entry.name + '」を適用しました。');
    } else {
      applyKit(id === 'standard' ? DEFAULT_DRUM_KIT : { preset: id, samples: {} });
    }
    select.value = '';
  };
  editor.querySelector('.drum-kit-save').onclick = function(){
    if (!editable()) return;
    var label = name.value.trim();
    if (!label || label.length > MAX_TRACK_NAME){
      setStatus('カスタムキット名を入力してください（' + MAX_TRACK_NAME + '文字以内）。');
      name.focus();
      return;
    }
    var existing = state.drumKits.findIndex(function(entry){ return entry.name === label; });
    if (existing === -1 && state.drumKits.length >= MAX_DRUM_KITS){
      setStatus('保存できるカスタムキットはプロジェクトごとに' + MAX_DRUM_KITS + '個までです。');
      return;
    }
    editProject(function(){
      var next = state.drumKits.slice();
      var entry = { name: label, kit: kit() };
      if (existing === -1) next.push(entry);
      else next[existing] = entry;
      state.drumKits = next;
      state.tracks.forEach(function(item){ trackViews.get(item).syncDrumKitOptions?.(); });
    });
    setStatus('「' + label + '」をこのプロジェクトのカスタムキットに保存しました。');
  };

  trackViews.get(track).syncDrumKitOptions = syncOptions;
  syncOptions();
  syncCurrent();
}

// Keep logical cell indices stable across scroll, playback and keyboard navigation.
function mountGridWindow(track, grid, rows, labelWidth, header){
  var view = trackViews.get(track);
  var scroll = grid.parentElement;
  var columns = gridColumnCount();
  var cells = view.cells = new Array(rows.length * columns);
  var handlers = new WeakMap();
  var mounted = new Set();
  var headings = new Map();
  var first = -1, last = -1;
  var coarsePointer = window.matchMedia('(any-pointer:coarse)');
  var label = labelWidth;
  function minimumWidth(){
    label = header && coarsePointer.matches ? 288 : labelWidth;
    grid.style.setProperty('--grid-label-width', label + 'px');
    // Each grid column includes its trailing 3px gap.
    var cellWidth = coarsePointer.matches ? (view.pianoTouch ? 56 : 44) : 22;
    var width = label + columns * (cellWidth + 3);
    grid.style.minWidth = width + 'px';
    return width;
  }
  var minWidth = minimumWidth();
  grid.style.setProperty('--grid-columns', columns);
  grid.onclick = function(event){
    var cell = event.target.closest('.cell');
    if (event.pointerType === 'touch' && view.pianoTouch?.interceptsTap()) return;
    handlers.get(cell)?.();
  };

  function insert(row, node, column){
    node.style.gridColumn = column + 2;
    node.style.gridRow = 1;
    // Preserve DOM tab order when adding columns to the left of existing cells.
    var next = Number(row.lastElementChild.dataset.gridColumn) > column
      ? Array.from(row.children).find(child => Number(child.dataset.gridColumn) > column) : null;
    node.dataset.gridColumn = column;
    row.insertBefore(node, next ?? null);
  }

  view.getGridCell = function(index){
    if (cells[index]) return cells[index];
    var row = rows[Math.floor(index / columns)];
    var column = index % columns;
    var [cell, activate] = row.create(column * state.gridSnap);
    cell.dataset.gridIndex = index;
    cell.classList.toggle('now', Number(cell.dataset.tick) === markedColumn);
    updateSelectionCell(track, cell, index);
    handlers.set(cell, activate);
    insert(row.element, cell, column);
    mounted.add(index);
    return cells[index] = cell;
  };
  function render(width, offset){
    if (!width) return;
    offset = Math.min(offset, Math.max(0, minWidth - width));
    var pitch = (Math.max(width, minWidth) - label) / columns;
    var start = Math.max(0, Math.floor((offset - label) / pitch) - 4);
    var end = Math.min(columns, Math.ceil((offset + width - label) / pitch) + 4);
    if (start === first && end === last) return;
    first = start;
    last = end;
    mounted.forEach(function(index){
      var column = index % columns;
      var cell = cells[index];
      if ((column >= first && column < last) || cell === document.activeElement ||
          cell.classList.contains('velocity-selected')) return;
      cell.remove();
      delete cells[index];
      mounted.delete(index);
    });
    headings.forEach(function(node, column){
      if (column >= first && column < last) return;
      node.remove();
      headings.delete(column);
    });
    for (var column = first; column < last; column++){
      if (header && !headings.has(column)){
        var node = document.createElement('div');
        node.className = 'grid-step-number';
        node.textContent = String(column + 1);
        insert(header, node, column);
        headings.set(column, node);
      }
      rows.forEach((_, row) => view.getGridCell(row * columns + column));
    }
  }
  view.resizeGrid = function(){
    var width = minimumWidth();
    if (width !== minWidth) first = last = -1;
    minWidth = width;
    view.gridScrollLeft = scroll.scrollLeft;
    render(scroll.clientWidth, view.gridScrollLeft);
  };
  view.mountedGridCells = mounted;
  scroll.onscroll = view.resizeGrid;
  // Use the viewport as an upper bound at mount time to avoid measuring each track.
  render(window.innerWidth, view.gridScrollLeft ?? 0);
}

function buildDrumGrid(track, controls){
  var selectVelocity = resetVelocityEditor(controls.drumVelocity, true);
  var grid = controls.drumGrid;
  grid.innerHTML = '';
  var head = document.createElement('div');
  head.className = 'virtual-grid-row';
  head.innerHTML = '<div class="rowhead"><span class="name">パート</span></div>';
  grid.appendChild(head);
  var rows = track.parts.map(function(d, di){
    var label = DRUMS[di].label;

    function getVelocity(position){ return drumVelocity(d, position); }
    function setVelocity(position, velocity){
      if (velocity === DEFAULT_VELOCITY) delete d.velocities[position];
      else d.velocities[position] = velocity;
    }
    var hits = new Set(drumHitPositions(d));
    var rh = document.createElement('div');
    rh.className = 'rowhead';
    var nameBtn = document.createElement('button');
    nameBtn.className = 'name'; nameBtn.textContent = label; nameBtn.title = 'クリックで試聴';
    nameBtn.onclick = function(){ ensureCtx(); playKitPart(ctx, graph, track, graph.inputs.get(d).gain, d.id, ctx.currentTime + 0.02); };
    var muteBtn = document.createElement('button');
    muteBtn.className = 'ms small'; muteBtn.textContent = 'M';
    muteBtn.title = 'ミュート';
    muteBtn.setAttribute('aria-label', label + ' ミュート');
    bindTrackToggle(muteBtn, d, 'mute', 'on-m');
    var soloBtn = document.createElement('button');
    soloBtn.className = 'ms small'; soloBtn.textContent = 'S';
    soloBtn.title = 'ソロ';
    soloBtn.setAttribute('aria-label', label + ' ソロ');
    bindTrackToggle(soloBtn, d, 'solo', 'on-s');
    var vol = document.createElement('input');
    vol.type = 'range'; vol.min = 0; vol.max = 100; vol.value = Math.round(d.vol * 100);
    vol.className = 'mini'; vol.title = '音量';
    var pan = document.createElement('input');
    pan.type = 'range'; pan.min = -100; pan.max = 100; pan.value = Math.round(d.pan * 100);
    pan.className = 'mini'; pan.title = 'パン（左←→右）';
    bindSourceControls(d, { vol: vol, pan: pan }, editorMixerControls);
    rh.appendChild(nameBtn); rh.appendChild(muteBtn); rh.appendChild(soloBtn);
    rh.appendChild(vol); rh.appendChild(pan);
    var row = document.createElement('div');
    row.className = 'virtual-grid-row';
    row.appendChild(rh);
    grid.appendChild(row);
    return { element: row, create };
    function create(tick){
      var c = document.createElement('button');
      c.className = 'cell' + (isMeterBeat(tick, meterAt(state, tick)) ? ' beatcol' : '');
      c.dataset.tick = tick;
      c.dataset.voice = label;
      var positions;
      function repaint(){
        positions = renderCellHits(c, hits, tick, 'on', getVelocity);
        c.setAttribute('aria-pressed', d.steps[tick]);
        var settings = positions.map(function(position){ return d.stepSettings[position]; }).filter(Boolean);
        if (settings.length){
          var detail = settings.map(function(step){
            return step.chance + '%' + (step.roll > 1 ? ' ×' + step.roll : '');
          }).join(' / ');
          var marker = document.createElement('span');
          marker.className = 'step-expression';
          marker.setAttribute('aria-hidden', 'true');
          marker.textContent = settings.length === 1
            ? (settings[0].roll > 1 ? '×' + settings[0].roll : settings[0].chance + '%') : '•';
          c.appendChild(marker);
          c.title += '、発音確率・打数 ' + detail;
          c.setAttribute('aria-label', c.title);
        }
      }
      repaint();
      function activate(){
        if (selectVelocity(c, positions, getVelocity, setVelocity, repaint, d)) return;
        editProject(function(){
          d.steps[tick] = !d.steps[tick];
          if (d.steps[tick]){
            hits.add(tick);
            ensureCtx();
            playKitPart(ctx, graph, track, graph.inputs.get(d).gain, d.id, ctx.currentTime + 0.02);
          } else {
            hits.delete(tick);
            delete d.velocities[tick];
            delete d.stepSettings[tick];
          }
          repaint();
        });
      }
      return [c, activate];
    }
  });
  mountGridWindow(track, grid, rows, 250, head);
}

function buildSampleGrid(track, controls){
  var selectVelocity = resetVelocityEditor(controls.sampleVelocity);
  var grid = controls.sampleGrid;
  grid.replaceChildren();
  grid.style.gridTemplateColumns = 'repeat(' + gridColumnCount() + ', minmax(var(--grid-cell-size,22px), 1fr))';
  var hits = new Set(Object.keys(track.hits).map(Number));
  function getVelocity(position){ return track.hits[position]; }
  function setVelocity(position, velocity){ track.hits[position] = velocity; }
  for (let tick = 0; tick < state.stepCount * TICKS_PER_STEP; tick += state.gridSnap){
    let cell = document.createElement('button');
    cell.className = 'cell' + (isMeterBeat(tick, meterAt(state, tick)) ? ' beatcol' : '');
    cell.dataset.tick = tick;
    cell.dataset.voice = 'サンプル';
    let positions;
    function repaint(){ positions = renderCellHits(cell, hits, tick, 'on', getVelocity); }
    repaint();
    cell.onclick = function(){
      if (selectVelocity(cell, positions, getVelocity, setVelocity, repaint)) return;
      editProject(function(){
        if (hits.has(tick)){
          hits.delete(tick);
          delete track.hits[tick];
        } else {
          hits.add(tick);
          track.hits[tick] = DEFAULT_VELOCITY;
        }
        repaint();
      });
    };
    grid.appendChild(cell);
  }
}

// 小節の区切りはコードトラックと共通にする。
function modulationAtBar(bar){
  while (bar > 0){
    var point = state.modulationTrack[bar--];
    if (point) return point;
  }
}

function harmonyAtBar(bar, base = state.harmony){
  var point = modulationAtBar(bar);
  return point?.scale === 'base' ? state.harmony : point ?? base;
}

function harmonyAtTick(tick){
  return harmonyAtBar(Math.floor(tick / TICKS_PER_BAR) + 1);
}

function harmonyIntervals(harmony = state.harmony){
  return harmony.scale === 'minor' ? SCALES.minor : SCALES.major;
}

function scaleContains(harmony, midi){
  return harmonyIntervals(harmony).includes((midi - harmony.root + 12) % 12);
}

function allowsScaleNote(tick, midi, original){
  var harmony = harmonyAtTick(tick);
  if (midi === original?.midi){
    var previous = harmonyAtTick(original.tick);
    if (harmony.root === previous.root && harmony.scale === previous.scale) return true;
  }
  return harmony.scale === 'off' || scaleContains(harmony, midi);
}

function harmonyLabel(harmony){
  return NOTE_NAMES[harmony.root] + (harmony.scale === 'minor' ? '短調' :
    harmony.scale === 'major' ? '長調' : '（スケール支援なし）');
}

function validModulation(point){
  if (!point || typeof point !== 'object' || Array.isArray(point)) return false;
  return point.scale === 'base' ||
    (['major', 'minor'].includes(point.scale) && Number.isInteger(point.root) &&
      inRange(point.root, 0, NOTE_NAMES.length - 1));
}

function refreshModulationTrack(){
  var select = $('modulationBar');
  var selected = Number(select.value) || 1;
  var bars = barCount(state.stepCount);
  select.replaceChildren(...Array.from({ length: bars }, (_, index) => new Option((index + 1) + '小節', index + 1)));
  select.value = Math.min(selected, bars);
  var rows = $('modulationRows');
  rows.replaceChildren();
  for (let bar = 1; bar <= bars; bar++){
    var row = rows.insertRow();
    row.insertCell().textContent = bar + '小節';
    row.insertCell().textContent = harmonyLabel(harmonyAtBar(bar));
    var controls = row.insertCell();
    var point = state.modulationTrack[bar];
    if (point){
      controls.append((point.scale === 'base' ? '元のキーに戻す' : '転調') + ' ');
    }
    var edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = point ? '編集' : '追加';
    edit.setAttribute('aria-label', bar + '小節の転調を' + edit.textContent);
    edit.onclick = function(){
      select.value = bar;
      select.onchange();
      $('modulationScale').focus();
    };
    controls.append(edit);
    if (point){
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '削除';
      remove.setAttribute('aria-label', bar + '小節の転調を削除');
      remove.onclick = function(){
        changeModulation(bar);
        select.focus();
      };
      controls.append(remove);
    }
  }
  select.onchange();
}

function changeModulation(bar, point){
  editProject(function(){
    var previous = Array.from({ length: barCount(state.stepCount) }, (_, index) => harmonyAtBar(index + 1));
    if (point) state.modulationTrack[bar] = point;
    else delete state.modulationTrack[bar];
    var affected = previous.flatMap((key, index) => {
      var next = harmonyAtBar(index + 1);
      return key.root !== next.root || key.scale !== next.scale ? [index + 1] : [];
    });
    if (state.aiComposition?.result && affected.some(index => index <= state.aiComposition.settings.bars)){
      delete state.aiComposition.result;
    }
    state.tracks.forEach(function(track){
      if (!track.notes) return;
      refreshAccompaniment(track, affected, false);
      refreshTrackGrid(track);
    });
    refreshChordLane();
    refreshModulationTrack();
  });
  $('modulationStatus').textContent = bar + '小節の転調を' + (point ? '設定しました。' : '削除しました。');
}

function bindModulationTrack(){
  var bar = $('modulationBar'), root = $('modulationRoot'), scale = $('modulationScale');
  NOTE_NAMES.forEach((name, index) => root.add(new Option(name, index)));
  scale.onchange = function(){ root.disabled = scale.value === 'base'; };
  bar.onchange = function(){
    var point = state.modulationTrack[bar.value];
    var key = harmonyAtBar(Number(bar.value));
    root.value = key.root;
    scale.value = point?.scale ?? (key.scale === 'minor' ? 'minor' : 'major');
    scale.onchange();
  };
  $('modulationForm').onsubmit = function(event){
    event.preventDefault();
    var point = scale.value === 'base' ? { scale: 'base' } : { root: Number(root.value), scale: scale.value };
    if (validChordBar(Number(bar.value), state.stepCount) && validModulation(point)){
      changeModulation(Number(bar.value), point);
    }
  };
}

function chordIntervals(scale, degree){
  return [degree, degree + 2, degree + 4].map(function(index){
    return scale[index % scale.length] + 12 * Math.floor(index / scale.length);
  });
}

function syncHarmonyControls(){
  var scale = harmonyIntervals();
  var numerals = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
  var select = $('harmonyProgression');
  select.replaceChildren();
  PROGRESSIONS.forEach(function(preset){
    var label = preset.degrees.map(function(degree){
      var [root, third, fifth] = chordIntervals(scale, degree);
      var numeral = third - root === 3 ? numerals[degree].toLowerCase() : numerals[degree];
      return fifth - root === 6 ? numeral + '°' : numeral;
    }).join('–');
    var names = presetChords(preset).map(function(chord){
      return NOTE_NAMES[chord.root] + CHORD_TYPES[chord.type].suffix;
    }).join('–');
    select.add(new Option(label + '（' + names + '）', preset.id));
  });
  $('harmonyRoot').value = state.harmony.root;
  $('harmonyScale').value = state.harmony.scale;
  select.value = state.harmony.progression;
}

function diatonicChord(degree, harmony){
  var [root, third, fifth] = chordIntervals(harmonyIntervals(harmony), degree);
  return {
    root: (harmony.root + root) % NOTE_NAMES.length,
    type: fifth - root === 6 ? 'diminished' : third - root === 3 ? 'minor' : 'major',
  };
}

function presetChords(preset){
  return preset.degrees.map(degree => diatonicChord(degree, state.harmony));
}

function resolveTrackChord(chord, bar){
  if (chord?.degree === undefined) return chord;
  var key = modulationAtBar(bar);
  return key && key.scale !== 'base' ? diatonicChord(chord.degree, key) : { root: chord.root, type: chord.type };
}

function validTrackChord(chord){
  return validChord(chord) && (chord.degree === undefined ||
    Number.isInteger(chord.degree) && inRange(chord.degree, 0, SCALES.major.length - 1));
}

function validChord(chord){
  return !!chord && Number.isInteger(chord.root) && inRange(chord.root, 0, NOTE_NAMES.length - 1) &&
    typeof chord.type === 'string' && Object.hasOwn(CHORD_TYPES, chord.type);
}

function validChordBar(bar, steps){
  return Number.isInteger(bar) && inRange(bar, 1, barCount(steps));
}

function supportsChordTrack(track){
  return track?.type === 'synth' || track?.type === 'bass';
}

function chordEditable(track){
  return supportsChordTrack(track) && !track.frozen && !freezePending.has(track);
}

function effectiveChord(track, bar){
  return resolveTrackChord(track?.chordTrack?.[bar] ?? state.chordTrack[bar], bar);
}

function accompanimentNotes(track, bar, chord, style){
  if (!chord) return [];
  var first = (bar - 1) * TICKS_PER_BAR;
  var length = Math.min(TICKS_PER_BAR, state.stepCount * TICKS_PER_STEP - first);
  var root = baseMidi(track) + chord.root;
  var intervals = CHORD_TYPES[chord.type].intervals;
  var notes = [];
  function add(interval, offset, duration){
    notes.push({ key: (root + interval) + ':' + (first + offset), length: Math.min(duration, length - offset) });
  }
  if (style === 'pad'){
    intervals.forEach(interval => add(interval, 0, length));
  } else {
    var spacing = style === 'arpeggio' ? TICKS_PER_BEAT / 2 : TICKS_PER_BEAT;
    for (var offset = 0, index = 0; offset < length; offset += spacing, index++){
      var interval = style === 'arpeggio' ? intervals[index % intervals.length] : intervals[index % 2 ? 2 : 0];
      add(interval, offset, spacing * 0.85);
    }
  }
  return notes;
}

function isOwnedAccompanimentNote(track, note){
  return note && track.notes[note.key] === DEFAULT_VELOCITY && track.noteLengths?.[note.key] === note.length;
}

// A slot becomes detached when a note is edited or removed in the piano roll.
function updateAccompaniment(track, bar, style, regenerate = false){
  var previous = track.accompaniment?.[bar]?.notes ?? [];
  var detached = previous.map(function(note){
    if (!isOwnedAccompanimentNote(track, note)) return true;
    delete track.notes[note.key];
    delete track.noteLengths[note.key];
    return false;
  });
  var next = accompanimentNotes(track, bar, effectiveChord(track, bar), style).map(function(note, index){
    if ((!regenerate && detached[index]) || Object.hasOwn(track.notes, note.key)) return null;
    track.notes[note.key] = DEFAULT_VELOCITY;
    (track.noteLengths ??= {})[note.key] = note.length;
    return note;
  });
  (track.accompaniment ??= {})[bar] = { style, notes: next };
}

function refreshAccompaniment(track, bars, refreshGrid = true){
  if (!chordEditable(track) || !track.accompaniment) return;
  var affected = bars.filter(bar => track.accompaniment[bar]);
  affected.forEach(bar => updateAccompaniment(track, bar, track.accompaniment[bar].style));
  if (affected.length && refreshGrid) refreshTrackGrid(track);
}

function setBarChord(track, bar, chord){
  var entries = track ? (track.chordTrack ??= {}) : state.chordTrack;
  if (chord) entries[bar] = chord;
  else delete entries[bar];
}

function refreshChordAccompaniment(target, bars){
  state.tracks.forEach(function(track){
    if (target === track) refreshAccompaniment(track, bars);
    else if (!target) refreshAccompaniment(track, bars.filter(bar => !track.chordTrack?.[bar]));
  });
}

function chordTarget(){
  return $('chordTarget').selectedOptions[0]?.track;
}

function selectChordTarget(track){
  $('chordTarget').value = track ? String(state.tracks.indexOf(track)) : '';
  chordStatus('');
  refreshChordLane();
}

function syncChordTargets(previous = chordTarget()){
  var select = $('chordTarget');
  select.replaceChildren(new Option('共通コードトラック', ''));
  state.tracks.forEach(function(track, index){
    if (!supportsChordTrack(track)) return;
    var option = new Option(track.name + (chordEditable(track) ? '' : '（フリーズ中）'), index);
    option.track = track;
    select.add(option);
    if (track === previous) option.selected = true;
  });
  refreshChordLane();
}

function chordStatus(message){
  $('chordStatus').textContent = message;
}

function refreshChordLane(){
  var lane = $('chordLane');
  var target = chordTarget();
  var editable = !target || chordEditable(target);
  var place = $('btnPlaceTrackChords');
  place.hidden = !target;
  place.disabled = !editable;
  $('btnChordPreset').disabled = !editable;
  var bars = barCount(state.stepCount);
  lane.replaceChildren();
  for (let bar = 1; bar <= bars; bar++){
    var cell = document.createElement('div');
    cell.className = 'chord-bar';
    var label = document.createElement('label');
    label.htmlFor = 'chordRoot-' + bar;
    label.textContent = bar + '小節';
    const root = document.createElement('select');
    root.id = label.htmlFor;
    root.setAttribute('aria-label', bar + '小節のルート音');
    root.add(new Option('', ''));
    root.disabled = !editable;
    NOTE_NAMES.forEach((name, index) => root.add(new Option(name, index)));
    const type = document.createElement('select');
    type.setAttribute('aria-label', bar + '小節のコードタイプ');
    Object.entries(CHORD_TYPES).forEach(([key, value]) => type.add(new Option(value.label, key)));
    function sync(){
      var entry = (target ? target.chordTrack : state.chordTrack)?.[bar];
      var chord = resolveTrackChord(entry, bar);
      var shared = effectiveChord(null, bar);
      cell.title = harmonyLabel(harmonyAtBar(bar)) + (entry?.degree === undefined ? '' : '（プリセットの度数に従う）');
      root.options[0].textContent = !target ? 'コードなし' : shared ?
        '共通（' + NOTE_NAMES[shared.root] + CHORD_TYPES[shared.type].suffix + '）' : '共通（コードなし）';
      root.value = chord?.root ?? '';
      type.value = chord?.type ?? shared?.type ?? 'major';
      type.disabled = !editable || !chord;
    }
    function change(){
      var chord = root.value === '' ? null : { root: Number(root.value), type: type.value };
      if (!validChordBar(bar, state.stepCount) || (chord && !validChord(chord))){
        sync();
        chordStatus('コードまたは小節番号が不正です。');
        return;
      }
      editProject(function(){
        setBarChord(target, bar, chord);
        refreshChordAccompaniment(target, [bar]);
      });
      sync();
      chordStatus(bar + '小節のコードを更新しました。');
    }
    root.onchange = type.onchange = change;
    sync();
    cell.append(label, root, type);
    lane.appendChild(cell);
  }
  var start = $('chordStart'), end = $('chordEnd');
  if (Number(end.value) === Number(end.max) || !end.max || Number(end.value) > bars) end.value = bars;
  if (Number(start.value) > bars) start.value = bars;
  start.max = end.max = bars;
  syncSavedChordPreview();
}

function syncAccompanimentTargets(){
  syncChordTargets();
  var select = $('accompanimentTarget');
  var previous = select.selectedOptions[0]?.track;
  select.replaceChildren();
  state.tracks.forEach(function(track, index){
    if (!['synth', 'bass'].includes(track.type)) return;
    var editable = chordEditable(track);
    var option = new Option(track.name + (editable ? '' : '（フリーズ中）'), index);
    option.track = track;
    option.disabled = !editable;
    select.add(option);
    if (track === previous) option.selected = true;
  });
  if (select.selectedIndex === -1 || select.selectedOptions[0]?.disabled){
    select.selectedIndex = Array.from(select.options).findIndex(option => !option.disabled);
  }
  $('btnAccompaniment').disabled = select.selectedIndex === -1;
}

// 小節ごとのピッチクラス分布をコードタイプの構成音と照合する。
function detectChord(chroma, bass = []){
  var total = chroma.reduce((sum, weight) => sum + weight, 0);
  var peak = Math.max(...chroma);
  if (!total) return null;
  var best = null, bestScore = -Infinity, nextScore = -Infinity;
  for (var root = 0; root < NOTE_NAMES.length; root++){
    for (var [type, { intervals }] of Object.entries(CHORD_TYPES)){
      var weights = intervals.map(interval => chroma[(root + interval) % 12]);
      var covered = weights.reduce((sum, weight) => sum + weight, 0);
      if (Math.min(...weights) < peak * 0.17 || covered < total * 0.70) continue;
      var score = covered / total - 0.055 * (intervals.length - 3) + 0.045 * (bass[root] ?? 0);
      if (score > bestScore){
        nextScore = bestScore;
        bestScore = score;
        best = { root, type };
      } else nextScore = Math.max(nextScore, score);
    }
  }
  return bestScore - nextScore > 0.025 ? best : null;
}

function detectMidiChords(tracks, end){
  var profiles = Array.from({ length: Math.ceil(end / TICKS_PER_BAR) }, () => ({
    chroma: Array(12).fill(0), lowest: Infinity
  }));
  tracks.forEach(function(track){
    forEachCompNote(track, function(midi, tick, velocity, length){
      var limit = compNoteEnd(track, tick, end);
      var release = soundingNoteEnd(track, Math.min(limit, tick + (length ?? TICKS_PER_STEP * 0.95)), limit);
      for (var index = Math.floor(tick / TICKS_PER_BAR); index < profiles.length && index * TICKS_PER_BAR < release; index++){
        var overlap = Math.min(release, (index + 1) * TICKS_PER_BAR) - Math.max(tick, index * TICKS_PER_BAR);
        if (overlap <= 0) continue;
        var profile = profiles[index];
        profile.chroma[midi % 12] += overlap * (0.5 + velocity / 254);
        profile.lowest = Math.min(profile.lowest, midi);
      }
    });
  });
  return profiles.map(function({ chroma, lowest }, index){
    var bass = [];
    if (Number.isFinite(lowest)) bass[lowest % 12] = 1;
    return { bar: index + 1, chord: detectChord(chroma, bass) };
  });
}

// 実数音声のスペクトルを求める。窓と回転因子は解析中の全フレームで共有する。
function chordSpectrum(size){
  var real = new Float64Array(size), imaginary = new Float64Array(size);
  var power = new Float64Array(size / 2), reversed = new Uint16Array(size);
  var window = real.map((_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));
  var cos = power.map((_, i) => Math.cos(2 * Math.PI * i / size));
  var sin = power.map((_, i) => -Math.sin(2 * Math.PI * i / size));
  for (var i = 1; i < size; i++) reversed[i] = (reversed[i >> 1] >> 1) | ((i & 1) * size / 2);
  return function(channels, origin, first, last, stride){
    power.fill(0);
    var energy = 0;
    channels.forEach(function(samples){
      imaginary.fill(0);
      for (var i = 0; i < size; i++){
        var start = origin + i * stride, value = 0;
        for (var j = 0; j < stride; j++){
          var sample = start + j;
          if (sample >= first && sample < last) value += samples[sample];
        }
        value = value * window[i] / stride;
        real[reversed[i]] = value;
        energy += value * value;
      }
      for (var width = 2; width <= size; width *= 2){
        var half = width / 2, spacing = size / width;
        for (var base = 0; base < size; base += width){
          for (var k = 0; k < half; k++){
            var a = base + k, b = a + half, angle = k * spacing;
            var re = real[b] * cos[angle] - imaginary[b] * sin[angle];
            var im = real[b] * sin[angle] + imaginary[b] * cos[angle];
            real[b] = real[a] - re;
            imaginary[b] = imaginary[a] - im;
            real[a] += re;
            imaginary[a] += im;
          }
        }
      }
      for (var bin = 0; bin < power.length; bin++) power[bin] += real[bin] ** 2 + imaginary[bin] ** 2;
    });
    return energy / (size * channels.length) >= 1e-6 ? power : null;
  };
}

function addChordSpectrum(chroma, spectrum, binHz){
  var first = Math.max(1, Math.floor(50 / binHz));
  var last = Math.min(spectrum.length - 2, Math.ceil(2200 / binHz));
  var peaks = [], maximum = 0, sum = 0;
  for (var bin = first; bin <= last; bin++){
    var amplitude = spectrum[bin];
    sum += amplitude;
    if (amplitude <= spectrum[bin - 1] || amplitude < spectrum[bin + 1]) continue;
    var left = Math.log(spectrum[bin - 1] + 1e-20), center = Math.log(amplitude), right = Math.log(spectrum[bin + 1] + 1e-20);
    var frequency = (bin + 0.5 * (left - right) / (left - 2 * center + right)) * binHz;
    maximum = Math.max(maximum, amplitude);
    peaks.push({ frequency, amplitude });
  }
  if (!maximum || maximum < sum * 0.02) return;
  peaks = peaks.filter(peak => peak.amplitude >= maximum * 0.012);
  var weights = Array(12).fill(0);
  peaks.forEach(function(peak, index){
    var pitch = 69 + 12 * Math.log2(peak.frequency / 440), note = Math.round(pitch);
    if (Math.abs(pitch - note) > 0.43) return;
    // より低い強いピークの倍音は、独立した構成音としての重みを下げる。
    var harmonic = peaks.slice(0, index).some(function(lower){
      var ratio = peak.frequency / lower.frequency, multiple = Math.round(ratio);
      return multiple >= 2 && multiple <= 6 && Math.abs(ratio / multiple - 1) < 0.014 &&
        lower.amplitude > peak.amplitude * 2;
    });
    weights[note % 12] += Math.sqrt(peak.amplitude) * (harmonic ? 0.2 : 1);
  });
  var total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total) weights.forEach((weight, pitch) => { chroma[pitch] += weight / total; });
}

async function detectAudioChords(buffer, start, duration, boundaries, isCurrent){
  var size = 4096, rate = buffer.sampleRate;
  var stride = Math.max(1, Math.floor(rate / 10000));
  var spectrum = chordSpectrum(size);
  var channels = Array.from({ length: buffer.numberOfChannels }, (_, ch) => buffer.getChannelData(ch));
  var results = [];
  for (var i = 0; i + 1 < boundaries.length; i++){
    var from = Math.max(0, boundaries[i] - start), to = Math.min(duration, boundaries[i + 1] - start);
    if (to <= from) continue;
    var first = Math.round(from * rate), last = Math.min(buffer.length, Math.round(to * rate));
    if (last <= first) continue;
    var chroma = Array(12).fill(0);
    var span = size * stride;
    var frames = Math.min(16, Math.max(1, Math.ceil((last - first) / (span / 2))));
    for (var frame = 0; frame < frames; frame++){
      var center = first + (frame + 0.5) * (last - first) / frames;
      var origin = Math.round(center - span / 2);
      if (last - first >= span) origin = Math.max(first, Math.min(last - span, origin));
      var power = spectrum(channels, origin, first, last, stride);
      if (power) addChordSpectrum(chroma, power, rate / span);
    }
    results.push({ bar: i + 1, chord: detectChord(chroma) });
    // 次の小節までに進捗表示やキャンセルを処理できるようにする。
    await new Promise(resolve => setTimeout(resolve, 0));
    if (!isCurrent()) return [];
  }
  return results;
}

function bindChordDetection(){
  var dialog = $('chordDetectionDialog');
  var source = $('chordDetectionSource'), destination = $('chordDetectionTarget');
  var analyze = $('btnAnalyzeChords'), apply = $('btnApplyDetectedChords');
  var list = $('chordDetectionResults'), status = $('chordDetectionStatus');
  var results, steps, requiredSteps, request = 0;
  var projectTracks;

  function reset(){
    request++;
    results = null;
    apply.disabled = true;
    analyze.disabled = !source.selectedOptions[0]?.source;
    list.replaceChildren();
    status.textContent = '';
  }

  $('btnChordDetection').onclick = function(){
    projectTracks = state.tracks;
    source.replaceChildren();
    destination.replaceChildren();
    var midi = state.tracks.filter(supportsMidiLanes);
    function addSource(label, descriptor){
      var option = new Option(label);
      option.source = descriptor;
      source.add(option);
    }
    if (midi.length > 1) addSource('MIDI：すべてのピアノロール', { midi });
    state.tracks.forEach(function(track, index){
      var name = (index + 1) + '. ' + track.name;
      if (supportsMidiLanes(track)) addSource('MIDI：' + name, { midi: [track] });
      if (track.type !== 'sample') return;
      var hits = Object.keys(track.hits).map(Number).sort((a, b) => a - b);
      if (!hits.length && !track.audioLayers?.length) hits.push(0);
      hits.forEach(function(tick){
        var bar = Math.floor(tick / TICKS_PER_BAR) + 1;
        var beat = 1 + (tick % TICKS_PER_BAR) / TICKS_PER_BEAT;
        addSource('オーディオ：' + name + '（' + bar + '小節 ' + Number(beat.toFixed(3)) + '拍）', { track, tick });
      });
      track.audioLayers?.forEach(function(layer, layerIndex){
        addSource('録音：' + name + '（録音区間 ' + (layerIndex + 1) + '、選択中のテイク）', { layer });
      });
    });
    for (var targetOption of $('chordTarget').options){
      var option = new Option(targetOption.text, targetOption.value);
      option.track = targetOption.track;
      option.disabled = !!option.track && !chordEditable(option.track);
      destination.add(option);
    }
    var current = $('chordTarget').value;
    if ([...destination.options].some(option => option.value === current && !option.disabled)) destination.value = current;
    reset();
    if (analyze.disabled) status.textContent = '解析できるオーディオや MIDI トラックがありません。';
    dialog.showModal();
  };

  source.onchange = reset;
  dialog.onclose = function(){ if (!dialog.open) reset(); };
  $('btnCancelChordDetection').onclick = function(){ dialog.close(); };

  analyze.onclick = async function(){
    reset();
    var current = request;
    var selected = source.selectedOptions[0]?.source;
    if (!selected) return;
    analyze.disabled = true;
    status.textContent = '解析しています…';
    steps = requiredSteps = state.stepCount;
    var truncated = false;
    try {
      var detected;
      if (selected.midi){
        detected = detectMidiChords(selected.midi, steps * TICKS_PER_STEP);
      } else {
        var start, buffer, duration;
        if (selected.layer){
          var take = selected.layer.takes[selected.layer.active];
          buffer = correctedSampleBuffer(sampleBuffers.get(take.sample), undefined, take.pitchEdits);
          start = selected.layer.start;
          duration = Math.min(take.duration, buffer.duration);
        } else {
          var { track, tick } = selected;
          buffer = sampleClipBuffer(track.sample, track.sampleEdit, track.pitchCorrection, track.pitchEdits);
          start = secondsBetweenTicks(state, 0, tick);
          duration = buffer.duration;
        }
        var boundaries = Array.from({ length: barCount(MAX_STEPS) + 1 }, (_, index) =>
          secondsBetweenTicks(state, 0, index * TICKS_PER_BAR));
        truncated = start + duration > boundaries.at(-1) + 1e-6;
        detected = await detectAudioChords(buffer, start, duration, boundaries, () => dialog.open && current === request);
        if (!dialog.open || current !== request) return;
        if (start + duration > secondsBetweenTicks(state, 0, steps * TICKS_PER_STEP) + 1e-6){
          requiredSteps = Math.max(steps, (detected.at(-1)?.bar ?? 0) * DEFAULT_STEPS);
        }
      }
      results = detected;
      detected.forEach(function({ bar, chord }){
        var item = document.createElement('li');
        var name = chord ? NOTE_NAMES[chord.root] + CHORD_TYPES[chord.type].suffix : '不明';
        item.textContent = bar + '小節　' + name;
        list.appendChild(item);
      });
      var count = detected.filter(result => result.chord).length;
      status.textContent = detected.length ? detected.length + '小節のうち ' + count + '小節でコードを検出しました。不明の小節は適用先で空欄になります。' :
        'コードトラックの範囲内に解析できる音声がありません。';
      if (requiredSteps > steps) status.textContent += '適用時に ' + barCount(requiredSteps) + '小節まで延長します。';
      if (truncated) status.textContent += '最大小節数を超える音声は解析範囲外です。';
      apply.disabled = !detected.length;
    } catch (err){
      if (dialog.open && current === request) status.textContent = 'コードの検出に失敗しました。' + err.message;
    } finally {
      if (dialog.open && current === request) analyze.disabled = false;
    }
  };

  apply.onclick = function(){
    if (!results?.length) return;
    var target = destination.selectedOptions[0]?.track;
    if (projectTracks !== state.tracks || steps !== state.stepCount ||
        (target && (!state.tracks.includes(target) || !chordEditable(target)))){
      status.textContent = 'プロジェクトまたは適用先が変わりました。画面を開き直して解析してください。';
      apply.disabled = true;
      return;
    }
    var existing = target ? target.chordTrack : state.chordTrack;
    var changes = results.filter(function({ bar, chord }){
      var previous = existing?.[bar];
      return previous?.root !== chord?.root || previous?.type !== chord?.type;
    });
    if (changes.some(({ bar }) => existing?.[bar]) &&
        !window.confirm('適用先に設定済みのコードがあります。検出結果で上書きしますか？')){
      return;
    }
    var affected = changes.map(({ bar }) => bar);
    if (changes.length || requiredSteps > state.stepCount){
      editProject(function(){
        var partial = state.stepCount % DEFAULT_STEPS ? barCount(state.stepCount) : null;
        var extended = requiredSteps > state.stepCount;
        if (extended){
          state.stepCount = requiredSteps;
          resizeArrangement();
        }
        changes.forEach(({ bar, chord }) => setBarChord(target, bar, chord));
        if (extended && partial){
          state.tracks.forEach(track => refreshAccompaniment(track, [partial]));
          affected = affected.filter(bar => bar !== partial);
        }
        refreshChordAccompaniment(target, affected);
        if (extended) refreshSequence();
      });
    }
    dialog.close();
    selectChordTarget(target);
    chordStatus(changes.length ? changes.length + '小節を更新しました。' : 'コードに変更はありません。');
  };
}

var MAX_SAVED_CHORD_PROGRESSIONS = 100;

function validSavedChordName(name){
  return typeof name === 'string' && name.length <= 80 && name.trim().length > 0;
}

function applyChordSequence(target, start, chords){
  var bars = chords.map((chord, index) => start + index);
  editProject(function(){
    var previousSteps = state.stepCount;
    state.stepCount = Math.max(previousSteps, bars.at(-1) * DEFAULT_STEPS);
    if (state.stepCount !== previousSteps) resizeArrangement();
    chords.forEach((chord, index) => setBarChord(target, bars[index], chord && { ...chord }));
    if (state.stepCount !== previousSteps && previousSteps % DEFAULT_STEPS){
      var partialBar = barCount(previousSteps);
      state.tracks.forEach(track => refreshAccompaniment(track, [partialBar]));
      bars = bars.filter(bar => bar !== partialBar);
    }
    refreshChordAccompaniment(target, bars);
    refreshSequence();
  });
}

function selectedSavedChordProgression(){
  return state.savedChordProgressions[$('savedChordProgression').value];
}

function syncSavedChordPreview(){
  var progression = selectedSavedChordProgression();
  var target = chordTarget();
  var preview = $('savedChordPreview');
  preview.hidden = !progression;
  preview.textContent = progression ? progression.chords.map((chord, index) =>
    (index + 1) + '小節目 ' + (chord ? NOTE_NAMES[chord.root] + '（' + CHORD_TYPES[chord.type].label + '）' :
      target ? '共通コードに従う' : 'コードなし')).join(' ／ ') : '';
  $('btnApplySavedChords').disabled = !progression || !!target && !chordEditable(target);
  $('btnDeleteSavedChords').disabled = !progression;
  $('renameChordProgression').hidden = !progression;
  $('savedChordName').disabled = !progression;
}

function syncSavedChordProgressions(index){
  var select = $('savedChordProgression');
  select.replaceChildren(...state.savedChordProgressions.map((progression, i) => new Option(progression.name, i)));
  if (!select.options.length) select.add(new Option('保存した進行はありません', ''));
  select.disabled = !state.savedChordProgressions.length;
  if (index >= 0 && index < state.savedChordProgressions.length) select.value = index;
  $('savedChordName').value = selectedSavedChordProgression()?.name ?? '';
  syncSavedChordPreview();
}

function bindSavedChordProgressions(){
  var select = $('savedChordProgression');
  select.onchange = function(){
    $('savedChordName').value = selectedSavedChordProgression()?.name ?? '';
    syncSavedChordPreview();
    chordStatus('');
  };
  $('saveChordProgression').onsubmit = function(event){
    event.preventDefault();
    var start = $('chordStart').valueAsNumber, end = $('chordEnd').valueAsNumber;
    var name = $('chordProgressionName').value.trim();
    if (!validSavedChordName(name)) return chordStatus('進行名を入力してください。');
    if (!validChordBar(start, state.stepCount) || !validChordBar(end, state.stepCount) || end < start){
      return chordStatus('保存する小節範囲が不正です。');
    }
    if (state.savedChordProgressions.length >= MAX_SAVED_CHORD_PROGRESSIONS){
      return chordStatus('保存できる進行は' + MAX_SAVED_CHORD_PROGRESSIONS + '件までです。');
    }
    var target = chordTarget();
    var chords = Array.from({ length: end - start + 1 }, (_, index) => {
      var chord = effectiveChord(target, start + index);
      return chord ? { ...chord } : null;
    });
    if (!chords.some(Boolean)) return chordStatus('指定した範囲にコードを設定してください。');
    editProject(function(){ state.savedChordProgressions.push({ name, chords }); });
    $('chordProgressionName').value = '';
    syncSavedChordProgressions(state.savedChordProgressions.length - 1);
    chordStatus('「' + name + '」を保存しました。');
  };
  $('renameChordProgression').onsubmit = function(event){
    event.preventDefault();
    var progression = selectedSavedChordProgression();
    var name = $('savedChordName').value.trim();
    if (!progression) return;
    if (!validSavedChordName(name)) return chordStatus('進行名を入力してください。');
    editProject(function(){ progression.name = name; });
    syncSavedChordProgressions(Number(select.value));
    chordStatus('進行名を「' + name + '」に変更しました。');
  };
  $('btnDeleteSavedChords').onclick = function(){
    var progression = selectedSavedChordProgression();
    if (!progression) return;
    var index = Number(select.value);
    editProject(function(){ state.savedChordProgressions.splice(index, 1); });
    syncSavedChordProgressions(Math.min(index, state.savedChordProgressions.length - 1));
    chordStatus('「' + progression.name + '」を削除しました。');
  };
  $('btnApplySavedChords').onclick = function(){
    var progression = selectedSavedChordProgression();
    var target = chordTarget();
    if (!progression || (target && !chordEditable(target))) return;
    var start = $('chordStart').valueAsNumber;
    var end = start + progression.chords.length - 1;
    if (!validChordBar(start, state.stepCount) || !validChordBar(end, MAX_STEPS)){
      return chordStatus('進行を適用する小節範囲が不正です。');
    }
    applyChordSequence(target, start, progression.chords);
    chordStatus(start + '〜' + end + '小節に「' + progression.name + '」を適用しました。');
  };
  syncSavedChordProgressions(-1);
}

function bindChordTrack(){
  bindChordDetection();
  bindSavedChordProgressions();
  $('chordTarget').onchange = function(){ selectChordTarget(chordTarget()); };
  $('btnPlaceTrackChords').onclick = trackEdit(function(){
    var track = chordTarget();
    if (chordEditable(track)) placeTrackChords(track, $('chordStatus'));
  });
  $('btnChordPreset').onclick = function(){
    var target = chordTarget();
    if (target && !chordEditable(target)) return;
    var start = $('chordStart').valueAsNumber;
    var preset = PROGRESSIONS.find(preset => preset.id === state.harmony.progression);
    if (!validChordBar(start, state.stepCount) || !preset ||
        !validChordBar(start + preset.degrees.length - 1, MAX_STEPS)){
      chordStatus('プリセットを配置する小節範囲が不正です。');
      return;
    }
    var chords = presetChords(preset).map((chord, index) => ({ ...chord, degree: preset.degrees[index] }));
    applyChordSequence(target, start, chords);
    chordStatus(start + '〜' + (start + chords.length - 1) + '小節にプリセットを設定しました。');
  };
  $('btnAccompaniment').onclick = function(){
    var start = $('chordStart').valueAsNumber, end = $('chordEnd').valueAsNumber;
    var track = $('accompanimentTarget').selectedOptions[0]?.track;
    var style = $('accompanimentStyle').value;
    if (!validChordBar(start, state.stepCount) || !validChordBar(end, state.stepCount) || start > end){
      chordStatus('伴奏を生成する小節範囲が不正です。');
      return;
    }
    if (!state.tracks.includes(track) || !chordEditable(track)){
      chordStatus('フリーズを解除するか、編集可能なシンセ／ベーストラックを選択してください。');
      return;
    }
    if (!ACCOMPANIMENT_STYLES.includes(style)){
      chordStatus('伴奏スタイルが不正です。');
      return;
    }
    var bars = Array.from({ length: end - start + 1 }, (_, index) => start + index);
    if (!bars.some(bar => effectiveChord(track, bar))){
      chordStatus('指定した範囲にコードを設定してください。');
      return;
    }
    editProject(function(){
      bars.forEach(bar => updateAccompaniment(track, bar, style, true));
      refreshTrackGrid(track);
    });
    chordStatus('「' + track.name + '」に伴奏を生成しました。');
  };
}

function resizeChordTrack(){
  var bars = barCount(state.stepCount);
  function trim(entries){
    Object.keys(entries).forEach(function(bar){
      if (Number(bar) > bars) delete entries[bar];
    });
  }
  trim(state.chordTrack);
  trim(state.modulationTrack);
  state.tracks.forEach(function(track){
    if (track.chordTrack) trim(track.chordTrack);
    if (!track.accompaniment) return;
    var affected = Object.keys(track.accompaniment).map(Number);
    affected.forEach(function(bar){
      if (bar <= bars) return;
      if (chordEditable(track)) updateAccompaniment(track, bar, track.accompaniment[bar].style);
      delete track.accompaniment[bar];
    });
    refreshAccompaniment(track, affected.filter(bar => bar <= bars));
  });
}

function placeTrackChords(track, status){
  var added = 0, hasChords = false;
  for (var bar = 1; bar <= barCount(state.stepCount); bar++){
    var chord = effectiveChord(track, bar);
    if (!chord) continue;
    hasChords = true;
    accompanimentNotes(track, bar, chord, 'pad').slice(0, 3).forEach(function(note){
      if (Object.hasOwn(track.notes, note.key)) return;
      track.notes[note.key] = DEFAULT_VELOCITY;
      (track.noteLengths ??= {})[note.key] = note.length;
      added++;
    });
  }
  if (added) refreshTrackGrid(track);
  status.textContent = added ? added + '音を配置しました。' : hasChords ?
    'このコード進行はすでに配置されています。' : 'コードトラックにコードを設定してください。';
}

function placeChordProgression(track, status){
  var preset = PROGRESSIONS.find(function(preset){ return preset.id === state.harmony.progression; });
  var beats = state.stepCount * TICKS_PER_STEP / TICKS_PER_BEAT;
  var added = 0;
  preset.degrees.forEach(function(degree, index){
    var tick = Math.floor(index * beats / preset.degrees.length) * TICKS_PER_BEAT;
    var key = harmonyAtTick(tick);
    var chord = chordIntervals(harmonyIntervals(key), degree);
    var root = baseMidi(track) + (key.root + chord[0]) % 12;
    chord.forEach(function(interval){
      var key = (root + interval - chord[0]) + ':' + tick;
      if (Object.hasOwn(track.notes, key)) return;
      track.notes[key] = DEFAULT_VELOCITY;
      added++;
    });
  });
  if (added) refreshTrackGrid(track);
  status.textContent = added ? added + '音を配置しました。' : 'このコード進行はすでに配置されています。';
}

function bindHarmony(){
  NOTE_NAMES.forEach(function(name, pitchClass){ $('harmonyRoot').add(new Option(name, pitchClass)); });
  var controls = { root: 'harmonyRoot', scale: 'harmonyScale', progression: 'harmonyProgression' };
  Object.entries(controls).forEach(function([key, id]){
    $(id).onchange = trackEdit(function(){
      state.harmony[key] = key === 'root' ? Number(this.value) : this.value;
      if (key === 'progression') return;
      syncHarmonyControls();
      refreshModulationTrack();
      refreshChordLane();
      state.tracks.forEach(function(track){
        if (track.notes) refreshTrackGrid(track);
      });
    });
  });
}

function pianoRange(track){
  var bottom = baseMidi(track), top = bottom + ROWS - 1;
  track.keymap?.forEach(function(zone){
    bottom = Math.min(bottom, zone.low);
    top = Math.max(top, zone.high);
  });
  forEachNote(track, function(midi){
    bottom = Math.min(bottom, midi);
    top = Math.max(top, midi);
  });
  return { bottom: bottom, top: top };
}

function mountPianoTouch(track, view){
  var roll = view.controls[track.type === 'synth' ? 'pianoRoll' : track.type + 'Roll'];
  var scroll = roll.parentElement;
  var toolbar = document.createElement('div');
  toolbar.className = 'row piano-touch-tools';
  toolbar.innerHTML = `
    <button type="button" aria-pressed="true">タッチ編集</button>
    <button type="button" disabled>選択ノートを削除</button>
    <p>空欄をタップして配置。ノートをタップして選択し、ドラッグで移動、右側のつまみで長さ変更。スクロールするにはタッチ編集を解除。</p>
    <output aria-live="polite"></output>`;
  scroll.before(toolbar);
  var [mode, remove] = toolbar.querySelectorAll('button');
  var status = toolbar.querySelector('output');
  var selected, gesture, rows;
  var editing = true;
  roll.classList.add('piano-touch-roll', 'piano-touch-active');

  function interceptsTap(){
    return !editing || !view.controls[track.type + 'Velocity'].querySelector('[type=checkbox]')?.checked;
  }
  function editable(){ return !track.frozen && !freezePending.has(track); }
  function noteKey(note){ return note.midi + ':' + note.tick; }
  function cellFor(note){
    if (!note) return;
    var tick = Math.floor(note.tick / state.gridSnap) * state.gridSnap;
    return roll.querySelector(`.cell[data-midi="${note.midi}"][data-tick="${tick}"]`);
  }
  function decorate(cell){
    if (cell.classList.contains('piano-touch-selected')){
      cell.classList.remove('piano-touch-selected');
      cell.querySelectorAll('.piano-touch-length, .piano-touch-handle').forEach(node => node.remove());
    }
    if (!selected || !editing || selected.midi !== Number(cell.dataset.midi) ||
        Math.floor(selected.tick / state.gridSnap) * state.gridSnap !== Number(cell.dataset.tick)) return;
    cell.classList.add('piano-touch-selected');
    var length = document.createElement('span');
    length.className = 'piano-touch-length';
    length.setAttribute('aria-hidden', 'true');
    var offset = (selected.tick - Number(cell.dataset.tick)) / state.gridSnap;
    var duration = gesture?.resize ? gesture.next.length : visibleLength(selected);
    var columns = duration / state.gridSnap;
    length.style.left = offset * 100 + '%';
    length.style.width = `calc(${columns * 100}% + ${columns * 5}px)`;
    var handle = document.createElement('span');
    handle.className = 'piano-touch-handle';
    handle.setAttribute('aria-hidden', 'true');
    handle.textContent = '↔';
    cell.append(length, handle);
  }

  function visibleLength(note){
    var duration = noteLength(track, note.midi, note.tick) ?? TICKS_PER_STEP * 0.95;
    return Math.min(duration, state.stepCount * TICKS_PER_STEP - note.tick);
  }

  function select(note){
    var previous = cellFor(selected);
    selected = note;
    if (previous) decorate(previous);
    var current = cellFor(selected);
    if (current && current !== previous) decorate(current);
    remove.disabled = !selected;
    status.textContent = selected ? midiName(selected.midi) + ' を選択' : '';
  }

  function cancel(){
    if (!gesture) return;
    var pointer = gesture.pointer;
    var preview = gesture.preview;
    gesture = null;
    preview?.classList.remove('piano-touch-destination');
    var cell = cellFor(selected);
    if (cell) decorate(cell);
    if (roll.hasPointerCapture(pointer)) roll.releasePointerCapture(pointer);
  }

  function sync(gridRows){
    rows = gridRows;
    cancel();
    if (selected && (track.notes[noteKey(selected)] === undefined ||
        selected.tick >= state.stepCount * TICKS_PER_STEP)) select(null);
  }

  mode.onclick = function(){
    cancel();
    editing = !editing;
    mode.setAttribute('aria-pressed', String(editing));
    roll.classList.toggle('piano-touch-active', editing);
    if (!editing) select(null);
  };
  remove.onclick = function(){
    if (!editable() || !selected) return;
    cancel();
    var note = selected;
    select(null);
    if (track.notes[noteKey(note)] === undefined) return;
    editProject(function(){
      writeTrackEvent(track, note, note.tick, false);
      refreshTrackGrid(track);
    });
    status.textContent = 'ノートを削除しました。';
  };

  function canPlace(note, original){
    if (track.notes[noteKey(note)] !== undefined && (!original || noteKey(note) !== noteKey(original))){
      status.textContent = '移動先にはすでにノートがあります。';
      return false;
    }
    if (!allowsScaleNote(note.tick, note.midi, original)){
      status.textContent = midiName(note.midi) + ' はスケール外のため入力できません。';
      return false;
    }
    return true;
  }

  roll.onpointerdown = function(event){
    var cell = event.target.closest('.cell');
    if (event.pointerType !== 'touch' || !event.isPrimary || !cell || gesture ||
        !editing || !interceptsTap() || !editable()) return;
    var midi = Number(cell.dataset.midi), tick = Number(cell.dataset.tick);
    var rect = cell.getBoundingClientRect();
    var row = cell.parentElement;
    var resize = !!event.target.closest('.piano-touch-handle') && !!selected;
    var pressedTick = tick + (event.clientX - rect.left) / rect.width * state.gridSnap;
    var hits = rows[view.pianoRange.top - midi].hits;
    var onset;
    for (var hit of hits){
      if (hit < tick || hit >= Math.min(tick + state.gridSnap, state.stepCount * TICKS_PER_STEP)) continue;
      if (onset === undefined || Math.abs(hit - pressedTick) < Math.abs(onset - pressedTick)) onset = hit;
    }
    var note = resize ? selected : { midi, tick: onset ?? tick };
    roll.setPointerCapture(event.pointerId);
    gesture = {
      pointer: event.pointerId, note, existing: onset !== undefined || resize, resize,
      x: event.clientX, y: event.clientY, scrollLeft: scroll.scrollLeft,
      columnWidth: (roll.clientWidth - 52) / gridColumnCount(),
      rowHeight: row.getBoundingClientRect().height, moved: false,
      next: { ...note, length: visibleLength(note) }
    };
  };

  function updateDrag(event){
    var dx = event.clientX - gesture.x + scroll.scrollLeft - gesture.scrollLeft;
    var dy = event.clientY - gesture.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 8) return;
    gesture.moved = true;
    if (!gesture.existing) return;
    var note = gesture.note, snap = state.gridSnap;
    var end = state.stepCount * TICKS_PER_STEP;
    var offset = Math.round(dx / gesture.columnWidth) * snap;
    if (gesture.resize){
      var length = visibleLength(note);
      gesture.next.length = Math.max(Math.min(snap, length), Math.min(end - note.tick, length + offset));
      var cell = cellFor(note);
      if (cell) decorate(cell);
    } else {
      gesture.next.midi = Math.max(view.pianoRange.bottom, Math.min(view.pianoRange.top,
        note.midi - Math.round(dy / gesture.rowHeight)));
      var lastOffset = Math.floor((Math.ceil(end - note.tick) - 1) / snap);
      gesture.next.tick = note.tick + Math.max(-Math.floor(note.tick / snap) * snap, Math.min(lastOffset * snap, offset));
      gesture.preview?.classList.remove('piano-touch-destination');
      gesture.preview = cellFor(gesture.next);
      gesture.preview?.classList.add('piano-touch-destination');
    }
  }

  roll.onpointermove = function(event){
    if (gesture?.pointer === event.pointerId) updateDrag(event);
  };
  roll.onpointerup = function(event){
    if (gesture?.pointer !== event.pointerId) return;
    updateDrag(event);
    var { note, next, existing, moved, resize } = gesture;
    cancel();
    if (!editable()) return;
    var velocity = track.notes[noteKey(note)];
    if (existing && velocity === undefined) return;
    if (moved && !existing) return;
    if (existing && (!moved || (resize ? next.length === visibleLength(note) : noteKey(next) === noteKey(note)))){
      select(note);
      return;
    }
    if (!canPlace(next, existing ? note : null)) return;
    var length = existing ? (resize ? next.length : noteLength(track, note.midi, note.tick)) : undefined;
    var destination = { midi: next.midi, tick: next.tick };
    editProject(function(){
      if (existing) writeTrackEvent(track, note, note.tick, false);
      writeTrackEvent(track, { ...destination, velocity: velocity ?? DEFAULT_VELOCITY, length }, destination.tick, true);
      select(destination);
      refreshTrackGrid(track);
      if (!existing){
        ensureCtx();
        playMidiEffectInput(track, destination.midi, ctx.currentTime + 0.02, 0.3, DEFAULT_VELOCITY);
      }
    });
  };
  roll.onpointercancel = roll.onlostpointercapture = function(event){
    if (gesture?.pointer === event.pointerId) cancel();
  };
  return { toolbar, decorate, interceptsTap, sync };
}

function buildPianoRoll(track, controls){
  var roll = controls[track.type === 'synth' ? 'pianoRoll' : track.type + 'Roll'];
  var range = pianoRange(track);
  var view = trackViews.get(track);
  view.pianoRange = range;
  var rows = [];
  var repaintCell = new WeakMap();
  var firstHarmony = harmonyAtBar(1);
  var status = controls.harmonyStatus;
  status.textContent = '';
  roll.innerHTML = '';
  var selectVelocity = resetVelocityEditor(controls[track.type + 'Velocity'], false, transpose);
  function transpose(midi, tick, semitone){
    if (track.frozen || freezePending.has(track)) return;
    var target = midi + semitone;
    var velocity = track.notes[midi + ':' + tick];
    if (velocity === undefined) return;
    if (!inRange(target, 0, 127) || track.notes[target + ':' + tick] !== undefined){
      status.textContent = '移動先の音が入力済みか、音域外です。';
      return;
    }
    if (!allowsScaleNote(tick, target)){
      status.textContent = midiName(target) + ' はスケール外のため入力できません。';
      return;
    }
    var length = noteLength(track, midi, tick);
    editProject(function(){
      writeTrackEvent(track, { midi }, tick, false);
      writeTrackEvent(track, { midi: target, velocity, length }, tick, true);
      refreshTrackGrid(track);
    });
    var nextRange = view.pianoRange;
    var index = (nextRange.top - target) * gridColumnCount() + Math.floor(tick / state.gridSnap);
    var cell = view.getGridCell(index);
    cell?.click();
    if (cell){
      var positions = controls[track.type + 'Velocity'].querySelector('select');
      positions.value = String(tick);
      positions.onchange();
    }
    status.textContent = midiName(target) + ' に変更しました。';
  }

  var positionsByMidi = new Map();
  forEachNote(track, function(midi, tick){
    if (!positionsByMidi.has(midi)) positionsByMidi.set(midi, []);
    positionsByMidi.get(midi).push(tick);
  });
  for (var m = range.top; m >= range.bottom; m--){
    (function(midi){
      var hits = new Set(positionsByMidi.get(midi));
      function getVelocity(position){ return track.notes[midi + ':' + position]; }
      function setVelocity(position, velocity){ track.notes[midi + ':' + position] = velocity; }
      var row = document.createElement('div');
      var firstInScale = scaleContains(firstHarmony, midi);
      row.className = 'pianorow' + (firstHarmony.scale !== 'off' && firstInScale ? ' in-scale' : '');
      var key = document.createElement('button');
      key.className = 'key' + (isBlack(midi) ? ' black' : ' white');
      key.textContent = midiName(midi);
      key.title = 'クリックで試聴';
      key.onclick = function(){
        ensureCtx();
        playMidiEffectInput(track, midi, ctx.currentTime + 0.02, 0.3, DEFAULT_VELOCITY);
      };
      row.appendChild(key);
      rows.push({ element: row, create, hits });
      roll.appendChild(row);
      function create(tick){
        var c = document.createElement('button');
        c.className = 'cell' + (isMeterBeat(tick, meterAt(state, tick)) ? ' beatcol' : '');
        c.dataset.tick = tick;
        c.dataset.voice = midiName(midi);
        c.dataset.midi = midi;
        var harmony = harmonyAtTick(tick);
        var scaleEnabled = harmony.scale !== 'off';
        var inScale = scaleContains(harmony, midi);
        c.classList.toggle('in-scale', scaleEnabled && inScale);
        var k = midi + ':' + tick;
        var positions;
        function repaint(){
          positions = renderCellHits(c, hits, tick, 'synth-on', getVelocity);
          if (scaleEnabled) {
            c.title += '、' + harmonyLabel(harmony) + (inScale ? 'のスケール内' : 'のスケール外');
            c.setAttribute('aria-label', c.title);
          }
          view.pianoTouch.decorate(c);
        }
        repaint();
        repaintCell.set(c, repaint);
        function activate(){
          if (selectVelocity(c, positions, getVelocity, setVelocity, repaint)) return;
          if (!track.notes[k] && scaleEnabled && !inScale){
            status.textContent = midiName(midi) + ' はスケール外のため入力できません。';
            return;
          }
          status.textContent = '';
          editProject(function(){
            if (track.notes[k]){
              delete track.notes[k];
              if (track.noteLengths) delete track.noteLengths[k];
              hits.delete(tick);
            } else {
              track.notes[k] = DEFAULT_VELOCITY;
              hits.add(tick);
              ensureCtx();
              playMidiEffectInput(track, midi, ctx.currentTime + 0.02, 0.3, DEFAULT_VELOCITY);
            }
            view.pianoTouch.sync(rows);
            repaint();
          });
        }
        return [c, activate];
      }
    })(m);
  }
  view.pianoTouch.sync(rows);
  mountGridWindow(track, roll, rows, 52);
  view.updatePianoHit = function(midi, tick){
    var row = range.top - midi;
    if (row < 0 || row >= rows.length) return false;
    rows[row].hits.add(tick);
    var cell = view.cells[row * gridColumnCount() + Math.floor(tick / state.gridSnap)];
    repaintCell.get(cell)?.();
    return true;
  };
}

/* ---------- 楽譜 ---------- */
var SCORE_NATURALS = [0, 2, 4, 5, 7, 9, 11];
var SCORE_ACCIDENTALS = ['♭', '♮', '♯'];
var SCORE_TICK_WIDTH = 9;
var SCORE_DURATIONS = [48, 24, 12, 6, 3, 1.5, 0.75].flatMap((ticks, index) =>
  [1, 1.5, 2 / 3].map(ratio => ({ ticks: ticks * ratio, index, ratio })));

// 五度圏から異名同音のうち調号の少ない方を選ぶ。
function scoreKey(harmony){
  var { root, scale } = harmony;
  var fifths = scale === 'off' ? 0 : ((7 * (root + (scale === 'minor' ? 3 : 0)) + 5) % 12) - 5;
  var letters = (fifths < 0 ? [6, 2, 5, 1, 4, 0, 3] : [3, 0, 4, 1, 5, 2, 6]).slice(0, Math.abs(fifths));
  var alterations = SCORE_NATURALS.map((_, letter) => letters.includes(letter) ? Math.sign(fifths) : 0);
  var tonic = scale === 'off' ? 0 : root;
  var name = NOTE_NAMES[tonic].replace('#', '♯');
  if (fifths < 0 && name.endsWith('♯')) name = NOTE_NAMES[(tonic + 1) % 12] + '♭';
  return {
    alterations, letters, fifths,
    label: scale === 'off' ? '調号なし' : name + (scale === 'minor' ? '短調' : '長調')
      + (fifths ? '（' + SCORE_ACCIDENTALS[Math.sign(fifths) + 1] + Math.abs(fifths) + '）' : ''),
  };
}

function scoreNatural(position){
  return 12 * Math.floor(position / 7) + SCORE_NATURALS[((position % 7) + 7) % 7];
}

function scorePitch(midi, key){
  var position = Math.floor(midi / 12) * 7;
  var candidates = [];
  for (var line = position - 1; line <= position + 7; line++){
    var alteration = midi - scoreNatural(line);
    if (Math.abs(alteration) <= 1) candidates.push({ line, alteration });
  }
  return candidates.find(pitch => pitch.alteration === key.alterations[((pitch.line % 7) + 7) % 7])
    ?? candidates.find(pitch => pitch.alteration === 0)
    ?? candidates.find(pitch => pitch.alteration === (key.fifths < 0 ? -1 : 1));
}

function scoreMeasures(end){
  var measures = [];
  var changes = state.midiMeters ?? [];
  for (var tick = 0; tick < end;){
    var meter = meterAt(state, tick);
    var beat = TICKS_PER_BEAT * 4 / meter.denominator;
    var next = changes[midiTimelinePoint(changes, tick)]?.tick ?? end;
    var limit = Math.min(end, next, tick + meter.numerator * beat);
    var previous = measures.at(-1)?.meter;
    measures.push({ tick, end: limit, beat, meter, showMeter: !previous || previous !== meter &&
      (previous.numerator !== meter.numerator || previous.denominator !== meter.denominator) });
    tick = limit;
  }
  return measures;
}

function mountScoreEditor(track, view){
  var velocity = view.controls[track.type + 'Velocity'];
  var roll = view.controls[track.type === 'synth' ? 'pianoRoll' : 'bassRoll'].parentElement;
  var editor = document.createElement('div');
  editor.hidden = true;
  editor.innerHTML = `
    <div class="row score-controls">
      <output class="score-timing"></output>
      <label>入力の臨時記号 <select>
        <option value="key">調号に従う</option>
        <option value="0">♮ ナチュラル</option>
        <option value="1">♯ シャープ</option>
        <option value="-1">♭ フラット</option>
      </select></label>
      <button type="button" aria-pressed="false">削除モード</button>
    </div>
    <p class="score-help">クリックで追加、ドラッグで移動、右クリックで削除。キーボードでは矢印キーで位置を選び、Enterで追加、Deleteで削除。</p>
    <div class="scroll"><div class="score-sheet">
      <canvas tabindex="0" aria-label="五線譜の音符編集"></canvas>
      <div class="score-playhead" hidden></div>
      <div class="score-cursor" hidden></div>
    </div></div>
    <div class="status" role="status"></div>`;
  var switcher = document.createElement('div');
  switcher.className = 'row score-controls';
  switcher.innerHTML = `<button type="button" aria-pressed="true">ピアノロール</button>
    <button type="button" aria-pressed="false">楽譜</button>`;
  var [pianoButton, scoreButton] = switcher.children;
  velocity.before(switcher);
  roll.after(editor);
  var canvas = editor.querySelector('canvas');
  var ctx2d = canvas.getContext('2d');
  var playhead = editor.querySelector('.score-playhead');
  var cursor = editor.querySelector('.score-cursor');
  var accidental = editor.querySelector('select');
  var timing = editor.querySelector('.score-timing');
  var deleteMode = editor.querySelector('button');
  deleteMode.onclick = function(){
    this.setAttribute('aria-pressed', String(this.getAttribute('aria-pressed') === 'false'));
  };
  var status = editor.querySelector('[role=status]');
  var bass = track.type === 'bass';
  var bottom = bass ? 25 : 37; // 下の線は G2 / E4。
  var key, end, low, high, origin, notes;
  var tickLabel, gesture, keyboard, touchNote;

  function x(tick){ return origin + tick * SCORE_TICK_WIDTH; }
  function y(line){ return 36 + (high - line) * 6; }
  function line(x1, y1, x2, y2){
    ctx2d.beginPath();
    ctx2d.moveTo(x1, y1);
    ctx2d.lineTo(x2, y2);
    ctx2d.stroke();
  }
  function ellipse(cx, cy, rx, ry, rotation, fill){
    ctx2d.beginPath();
    ctx2d.ellipse(cx, cy, rx, ry, rotation, 0, 2 * Math.PI);
    if (fill) ctx2d.fill();
    else ctx2d.stroke();
  }

  function drawNote(note, altered){
    var { tick, length, pitch } = note;
    var cx = x(tick), cy = y(pitch.line);
    var ticks = length ?? TICKS_PER_STEP;
    var duration = SCORE_DURATIONS.reduce((a, b) => Math.abs(b.ticks - ticks) < Math.abs(a.ticks - ticks) ? b : a);
    var up = pitch.line < bottom + 4;
    var stemX = cx + (up ? 5 : -5), stemY = cy + (up ? -30 : 30);
    ctx2d.strokeStyle = ctx2d.fillStyle = '#182436';
    ctx2d.lineWidth = 1.4;
    for (var ledger = bottom - 2; ledger >= pitch.line; ledger -= 2) line(cx - 9, y(ledger), cx + 9, y(ledger));
    for (var ledger = bottom + 10; ledger <= pitch.line; ledger += 2) line(cx - 9, y(ledger), cx + 9, y(ledger));
    var letter = pitch.line % 7;
    var previous = altered.get(pitch.line) ?? key.alterations[letter];
    if (pitch.alteration !== previous){
      ctx2d.font = '17px serif';
      ctx2d.fillText(SCORE_ACCIDENTALS[pitch.alteration + 1], cx - 17, cy + 5);
    }
    altered.set(pitch.line, pitch.alteration);
    ellipse(cx, cy, 5.6, 4, -0.3, duration.index >= 2);
    if (duration.index){
      line(stemX, cy, stemX, stemY);
      for (var flag = 0; flag < duration.index - 2; flag++){
        var fy = stemY + flag * (up ? 5 : -5);
        ctx2d.beginPath();
        ctx2d.moveTo(stemX, fy);
        ctx2d.quadraticCurveTo(stemX + 10, fy + (up ? 6 : -6), stemX + 6, fy + (up ? 13 : -13));
        ctx2d.stroke();
      }
    }
    if (duration.ratio === 1.5) ellipse(cx + 9, cy - 2, 1.6, 1.6, 0, true);
    if (duration.ratio < 1 || Math.abs(duration.ticks - (length ?? TICKS_PER_STEP)) > 1e-6){
      ctx2d.font = '10px sans-serif';
      ctx2d.fillText(Math.abs(duration.ticks - ticks) > 1e-6 ? '≈' : '3', cx + 8, cy + 10);
    }
  }

  function draw(){
    key = scoreKey(harmonyAtBar(1));
    origin = 100 + 12 * key.letters.length;
    end = state.stepCount * TICKS_PER_STEP;
    var range = pianoRange(track);
    low = Math.min(bottom - 3, scorePitch(range.bottom, key).line - 1);
    high = Math.max(bottom + 11, scorePitch(range.top, key).line + 1);
    notes = trackEvents(track).filter(note => note.tick < end).map(note => ({
      ...note, pitch: scorePitch(note.midi, key),
    })).sort((a, b) => a.tick - b.tick || a.midi - b.midi);

    canvas.width = Math.ceil(x(end) + 14);
    canvas.height = y(low) + 40;
    ctx2d.strokeStyle = '#5c6574';
    for (var staff = bottom; staff <= bottom + 8; staff += 2) line(12, y(staff), x(end), y(staff));
    ctx2d.fillStyle = '#182436';
    ctx2d.font = 'bold 12px sans-serif';
    ctx2d.fillText(bass ? 'ヘ音記号' : 'ト音記号', 12, y(bottom + 8) - 14);
    // Music glyphs may be missing on some systems. The clef label remains visible.
    ctx2d.font = '48px "Noto Music", "Segoe UI Symbol", serif';
    ctx2d.fillText(bass ? '𝄢' : '𝄞', 14, y(bottom + (bass ? 3 : 1)) + 9);
    ctx2d.font = '18px serif';
    var signatureRows = key.fifths < 0 ? [4, 7, 3, 6, 2, 5, 1] : [8, 5, 9, 6, 3, 7, 4];
    key.letters.forEach(function(_, index){
      ctx2d.fillText(SCORE_ACCIDENTALS[Math.sign(key.fifths) + 1],
        46 + index * 12, y(bottom + signatureRows[index] - (bass ? 2 : 0)) + 5);
    });
    touchNote = null;
    var noteIndex = 0;
    scoreMeasures(end).forEach(function(measure, index){
      var boundaryX = x(measure.tick) - 6;
      ctx2d.strokeStyle = '#5c6574';
      ctx2d.lineWidth = 1;
      line(boundaryX, y(bottom + 8), boundaryX, y(bottom));
      ctx2d.fillStyle = '#182436';
      ctx2d.font = '12px sans-serif';
      if (index === 0 || (measure.end - measure.tick) * SCORE_TICK_WIDTH >= 22) ctx2d.fillText(String(index + 1), boundaryX, 16);
      var beatCount = Math.min(measure.meter.numerator, Math.ceil((measure.end - measure.tick) / measure.beat));
      for (var beat = 1; beat < beatCount; beat++){
        var beatX = x(measure.tick + beat * measure.beat);
        if (measure.beat * SCORE_TICK_WIDTH >= 5) line(beatX, 21, beatX, 25);
      }
      if (measure.showMeter){
        var meterX = index ? boundaryX + 3 : origin - 34;
        ctx2d.font = index ? 'bold 12px sans-serif' : 'bold 16px sans-serif';
        if (index) ctx2d.fillText(measure.meter.numerator + '/' + measure.meter.denominator, meterX, 30);
        else {
          ctx2d.fillText(measure.meter.numerator, meterX, y(bottom + 5) + 5);
          ctx2d.fillText(measure.meter.denominator, meterX, y(bottom + 1) + 5);
        }
      }
      var altered = new Map();
      while (notes[noteIndex]?.tick < measure.end) drawNote(notes[noteIndex++], altered);
    });
    ctx2d.strokeStyle = '#5c6574';
    line(x(end), y(bottom + 8), x(end), y(bottom));
    tickLabel = '';
    updateScorePlayhead();
    showCursor(keyboard ?? touchNote);
  }

  function paintPosition(tick){
    playhead.hidden = tick == null || tick >= end;
    if (!playhead.hidden) playhead.style.left = x(tick) + 'px';
    var position = tick ?? 0;
    var meter = meterAt(state, position);
    var label = '拍子 ' + meter.numerator + '/' + meter.denominator + ' ／ '
      + scoreKey(harmonyAtTick(position)).label + ' ／ ♩ ' + Number(tempoAtTick(state, position).toFixed(1)) + ' BPM';
    if (label !== tickLabel) timing.textContent = tickLabel = label;
  }

  function inputPitch(line, tick){
    var alteration = accidental.value === 'key'
      ? scoreKey(harmonyAtTick(tick)).alterations[((line % 7) + 7) % 7] : +accidental.value;
    return scoreNatural(line) + alteration;
  }

  function point(event){
    var bounds = canvas.getBoundingClientRect();
    var rawTick = (event.clientX - bounds.left - origin) / SCORE_TICK_WIDTH;
    var cy = event.clientY - bounds.top;
    var note = null, distance = Infinity;
    for (var item of notes){
      var dx = Math.abs(item.tick - rawTick) * SCORE_TICK_WIDTH;
      var dy = Math.abs(y(item.pitch.line) - cy);
      if (dx <= 8 && dy <= 5 && dx + dy < distance){
        note = item;
        distance = dx + dy;
      }
      if (item.tick > rawTick + 1) break;
    }
    var tick = Math.max(0, Math.min((gridColumnCount() - 1) * state.gridSnap,
      Math.round(rawTick / state.gridSnap) * state.gridSnap));
    var line = high - Math.round((cy - 36) / 6);
    return { tick, line, note, inside: rawTick >= -0.9 && rawTick < end && line >= low && line <= high };
  }

  function showCursor(point){
    cursor.hidden = !point || point.line < low || point.line > high || point.tick >= end;
    if (cursor.hidden) return;
    cursor.style.left = x(point.tick) + 'px';
    cursor.style.top = y(point.line) + 'px';
  }

  function change(from, to){
    if (track.frozen || !view.section.isConnected) return;
    if (to && !inRange(to.midi, 0, 127)){
      status.textContent = 'MIDIノートの音域内を選んでください。';
      return;
    }
    var sourceKey = from && from.midi + ':' + from.tick;
    var targetKey = to && to.midi + ':' + to.tick;
    if (sourceKey === targetKey || from && !Object.hasOwn(track.notes, sourceKey)) return;
    if (to && Object.hasOwn(track.notes, targetKey)){
      status.textContent = '移動先または入力位置に同じ音がすでにあります。';
      return;
    }
    if (to && !allowsScaleNote(to.tick, to.midi, from)){
      status.textContent = midiName(to.midi) + ' はスケール外のため入力できません。';
      return;
    }
    var velocity = from ? track.notes[sourceKey] : DEFAULT_VELOCITY;
    var length = from ? noteLength(track, from.midi, from.tick) : undefined;
    editProject(function(){
      if (from) writeTrackEvent(track, from, from.tick, false);
      if (to) writeTrackEvent(track, { ...to, velocity, length }, to.tick, true);
      refreshTrackGrid(track);
      markedColumn = -1;
    });
    status.textContent = midiName((to ?? from).midi) + (to ? from ? ' を移動しました。' : ' を追加しました。' : ' を削除しました。');
  }

  canvas.onpointerdown = function(event){
    if (event.button !== 0 || gesture || track.frozen) return;
    var start = point(event);
    if (!start.inside && !start.note) return;
    canvas.setPointerCapture(event.pointerId);
    gesture = { start, pointer: event.pointerId, clientX: event.clientX, clientY: event.clientY };
    keyboard = null;
    showCursor(start);
  };
  function destination(event){
    var target = point(event);
    var note = gesture.start.note;
    if (note){
      target.line = note.pitch.line + target.line - gesture.start.line;
      if (target.tick === gesture.start.tick) target.tick = note.tick;
    }
    return target;
  }
  canvas.onpointermove = function(event){
    if (gesture?.pointer === event.pointerId) showCursor(destination(event));
  };
  canvas.onpointerup = function(event){
    if (gesture?.pointer !== event.pointerId) return;
    var note = gesture.start.note;
    var target = destination(event);
    var moved = Math.hypot(event.clientX - gesture.clientX, event.clientY - gesture.clientY) >= 4;
    gesture = null;
    if (deleteMode.getAttribute('aria-pressed') === 'true'){
      touchNote = null;
      if (note && !moved) change(note, null);
    } else if (event.pointerType === 'touch' && !moved){
      if (note){
        touchNote = touchNote?.note === note ? null : { note, tick: note.tick, line: note.pitch.line };
        if (touchNote) status.textContent = '移動先をタップしてください。';
      } else if (target.inside){
        var source = touchNote?.note;
        touchNote = null;
        var midi = source && target.line === source.pitch.line ? source.midi : inputPitch(target.line, target.tick);
        change(source, { tick: target.tick, midi });
      }
    } else if (target.inside && (!note || moved)){
      touchNote = null;
      var midi = note && target.line === note.pitch.line ? note.midi : inputPitch(target.line, target.tick);
      change(note, { tick: target.tick, midi });
    }
  };
  canvas.onlostpointercapture = function(){
    gesture = null;
    showCursor(keyboard ?? touchNote);
  };
  canvas.oncontextmenu = function(event){
    event.preventDefault();
    var note = point(event).note;
    if (note) change(note, null);
  };

  canvas.onkeydown = function(event){
    if (event.ctrlKey || event.altKey || event.metaKey || track.frozen) return;
    var offsets = arrowOffsets[event.key];
    if (!offsets && !['Enter', 'Delete', 'Backspace'].includes(event.key)) return;
    event.preventDefault();
    keyboard ??= { tick: 0, line: bottom + 4 };
    if (offsets){
      keyboard.tick = Math.max(0, Math.min((gridColumnCount() - 1) * state.gridSnap,
        keyboard.tick + offsets[1] * state.gridSnap));
      keyboard.line = Math.max(low, Math.min(high, keyboard.line - offsets[0]));
    } else if (!event.repeat){
      var midi = inputPitch(keyboard.line, keyboard.tick);
      if (event.key === 'Enter') change(null, { tick: keyboard.tick, midi });
      else {
        var note = notes.find(note => note.tick === keyboard.tick && note.midi === midi)
          ?? notes.find(note => Math.floor(note.tick / state.gridSnap) * state.gridSnap === keyboard.tick &&
            note.pitch.line === keyboard.line);
        if (note) change(note, null);
      }
    }
    showCursor(keyboard);
    var scroll = editor.querySelector('.scroll');
    if (x(keyboard.tick) < scroll.scrollLeft || x(keyboard.tick) > scroll.scrollLeft + scroll.clientWidth - 20){
      scroll.scrollLeft = Math.max(0, x(keyboard.tick) - 40);
    }
    var pitch = inputPitch(keyboard.line, keyboard.tick);
    if (offsets) status.textContent = '位置 ' + (keyboard.tick / TICKS_PER_STEP + 1).toFixed(2)
      + ' ／ ' + (inRange(pitch, 0, 127) ? midiName(pitch) : '音域外');
  };
  canvas.onblur = function(){ showCursor(null); };

  function switchEditor(showScore){
    if (showScore === !editor.hidden) return;
    editor.hidden = !showScore;
    roll.hidden = velocity.hidden = showScore;
    view.pianoTouch.toolbar.hidden = showScore;
    pianoButton.setAttribute('aria-pressed', String(!showScore));
    scoreButton.setAttribute('aria-pressed', String(showScore));
    if (showScore) draw();
  }
  pianoButton.onclick = function(){ switchEditor(false); };
  scoreButton.onclick = function(){ switchEditor(true); };
  return { editor, draw, paintPosition, switchEditor };
}

function updateScorePlayhead(){
  var scores = state.tracks.map(track => trackViews.get(track)?.score).filter(score => score && !score.editor.hidden);
  if (!scores.length) return;
  var tick = playing && !countingIn && !performanceMode ? audiblePosition(ctx.currentTime)?.tick : pendingSeek;
  scores.forEach(score => score.paintPosition(tick));
}

/* ---------- デモパターンとプリセット ---------- */
// 1小節分の0始まりのステップ。音程の組は [ステップ, MIDIノート番号]。
var PRESETS = [
  {
    id: 'house', name: 'ハウス', bpm: 124,
    drums: { kick: [0, 4, 8, 12], clap: [4, 12], hihat: [2, 6, 10, 14] },
    synth: [[2, 60], [2, 64], [2, 67], [7, 64], [10, 62], [10, 65], [10, 69], [14, 67]],
    bass: [[0, 45], [3, 45], [6, 48], [8, 43], [11, 43], [14, 40]],
    tracks: [
      { type: 'drum', name: 'ハウスドラム', vol: 0.8 },
      { type: 'bass', name: 'ハウスベース', vol: 0.65 },
      { type: 'synth', name: 'コードスタブ', waveform: 'sawtooth', vol: 0.5, reverbSend: 0.18 },
    ],
    project: { swing: 0.06, reverbEnabled: true, reverbPreset: 'room' },
  },
  {
    id: 'techno', name: 'テクノ', bpm: 138,
    drums: { kick: [0, 4, 8, 12], snare: [4, 12], hihat: [2, 5, 6, 9, 10, 13, 14, 15], tom: [11, 15] },
    synth: [[0, 66], [3, 66], [6, 69], [7, 66], [10, 73], [13, 69], [15, 64]],
    bass: [[2, 42], [5, 42], [6, 42], [10, 42], [13, 40], [14, 42]],
    tracks: [
      { type: 'drum', name: 'テクノドラム', vol: 0.85 },
      { type: 'synth', name: 'パルスリード', waveform: 'square', vol: 0.45, delaySend: 0.26 },
      { type: 'bass', name: 'ローエンド', vol: 0.65 },
      { type: 'synth', name: 'テクスチャ', waveform: 'sine', vol: 0.35 },
    ],
    project: { swing: 0, delayEnabled: true, delayDivision: 'eighth' },
  },
  {
    id: 'hip-hop', name: 'ヒップホップ', bpm: 90,
    drums: { kick: [0, 3, 7, 10], snare: [4, 12], hihat: [0, 2, 6, 8, 10, 14, 15] },
    synth: [[0, 63], [0, 67], [0, 70], [6, 67], [8, 61], [8, 65], [8, 68], [13, 70]],
    bass: [[0, 48], [3, 48], [7, 43], [8, 49], [11, 44], [15, 46]],
    tracks: [
      { type: 'drum', name: 'ブームバップドラム', vol: 0.85 },
      { type: 'bass', name: 'サブベース', vol: 0.7 },
      { type: 'synth', name: 'キーズ', waveform: 'triangle', vol: 0.55, reverbSend: 0.22 },
    ],
    project: { swing: 0.2, reverbEnabled: true, reverbPreset: 'room' },
  },
  {
    id: 'chill', name: 'チル', bpm: 76,
    drums: { kick: [0, 9], clap: [4, 12], hihat: [2, 7, 10, 15] },
    synth: [[0, 64], [2, 67], [4, 71], [6, 74], [8, 65], [10, 69], [12, 72], [14, 76]],
    bass: [[0, 48], [6, 43], [8, 41], [14, 48]],
    tracks: [
      { type: 'drum', name: 'ソフトドラム', vol: 0.55 },
      { type: 'synth', name: 'ベル', waveform: 'sine', vol: 0.55, reverbSend: 0.55 },
      { type: 'bass', name: 'ウォームベース', vol: 0.5 },
      { type: 'synth', name: 'アンビエントパッド', waveform: 'triangle', vol: 0.35, reverbSend: 0.6 },
    ],
    project: { swing: 0.15, reverbEnabled: true, reverbPreset: 'hall', reverbMix: 0.38 },
  },
];

function loadPreset(preset){
  if (!confirm('「' + preset.name + '」を読み込むと、現在のパターンは上書きされます。続けますか？')) return;
  saveAutomaticBackup();

  state.bpm = preset.bpm;
  state.midiTempos = undefined;
  state.midiMeters = undefined;
  syncMidiTimingControls();
  syncSpatialFxControls();
  clearTrackPatterns();
  var drum = firstTrack('drum'), synth = firstTrack('synth'), bass = firstTrack('bass');
  fillGenrePattern(preset, drum, synth, bass, Math.max(LEGACY_MAX_STEPS, state.stepCount));
  refreshSequence();
  setStatus('「' + preset.name + '」を読み込みました。');
}

function fillGenrePattern(preset, drum, synth, bass, presetLength){
  if (drum){
    drum.parts.forEach(function(part){
      var hits = preset.drums[part.id] || [];
      for (var offset = 0; offset < presetLength; offset += DEFAULT_STEPS){
        hits.forEach(function(step){
          if (step + offset < presetLength) part.steps[(step + offset) * TICKS_PER_STEP] = true;
        });
      }
    });
  }
  for (var offset = 0; offset < presetLength; offset += DEFAULT_STEPS){
    fillPitchedPattern(synth, preset.synth, offset, presetLength);
    fillPitchedPattern(bass, preset.bass, offset, presetLength);
  }
}

function bindNewProject(){
  var dialog = $('newProjectDialog');
  var select = $('projectTemplate');
  PRESETS.forEach(function(preset){
    select.add(new Option(preset.name + '（' + preset.bpm + ' BPM）', preset.id));
  });
  select.onchange = function(){
    var preset = PRESETS.find(function(preset){ return preset.id === select.value; });
    var names = preset ? preset.tracks.map(function(track){ return track.name; })
      : [TRACK_NAMES.drum, TRACK_NAMES.synth, TRACK_NAMES.bass];
    $('projectTemplateTracks').textContent = names.join(' ／ ');
  };
  $('btnNewProject').onclick = function(){
    select.value = '';
    select.onchange();
    dialog.showModal();
  };
  $('btnCancelNewProject').onclick = function(){ dialog.close(); };
  $('newProjectForm').onsubmit = function(event){
    event.preventDefault();
    var preset = PRESETS.find(function(preset){ return preset.id === select.value; });
    if (select.value && !preset) return;
    var project = createEmptyProject();
    if (preset){
      Object.assign(project, preset.project, { bpm: preset.bpm, templateId: preset.id });
      project.tracks = preset.tracks.map(function(track){ return Object.assign(createTrack(track.type), track); });
      var [drum, synth, bass] = ['drum', 'synth', 'bass'].map(function(type){
        return project.tracks.find(function(track){ return track.type === type; });
      });
      fillGenrePattern(preset, drum, synth, bass, project.stepCount);
    }
    ++projectLoadRequest;
    if (playing) stopPlay();
    setPerformanceMode(false);
    saveAutomaticBackup();
    editProject(function(){ applyProject(projectSnapshot(project)); });
    resetReferenceForProject();
    $('projectName').value = '';
    dialog.close();
    $('projectFileStatus').textContent = preset
      ? '「' + preset.name + '」テンプレートで作成しました。' : '新規プロジェクトを作成しました。';
  };
}

function bindPresetLibrary(){
  var library = $('presetLibrary');
  PRESETS.forEach(function(preset){
    var button = document.createElement('button');
    button.type = 'button';
    button.textContent = preset.name + ' (' + preset.bpm + ' BPM)';
    button.onclick = trackEdit(function(){ loadPreset(preset); });
    library.appendChild(button);
  });
}

function firstTrack(type){
  return state.tracks.find(function(track){ return track.type === type && !track.frozen; });
}

function fillPitchedPattern(track, pattern, offset, end = state.stepCount){
  if (!track) return;
  var transpose = track.type === 'synth' ? baseMidi(track) - BASE_MIDI : 0;
  pattern.forEach(function(note){
    if (note[0] + offset >= end) return;
    track.notes[(note[1] + transpose) + ':' + ((note[0] + offset) * TICKS_PER_STEP)] = DEFAULT_VELOCITY;
  });
}

function demoProject(){
  var project = createEmptyProject();
  project.bpm = 112;
  project.stepCount = 192;
  project.sections = [
    { name: 'イントロ', color: '#3c8dbc', startBar: 1, endBar: 4 },
    { name: 'バース', color: '#60a767', startBar: 5, endBar: 8 },
    { name: 'コーラス', color: '#a670c7', startBar: 9, endBar: 12 },
  ];
  var [drum, lead, bass] = project.tracks;
  var sax = createTrack('synth');
  applySynthPreset(lead, 'grand-piano');
  lead.name = INSTRUMENT_PRESETS['grand-piano'].name;
  applySynthPreset(sax, 'lead-saxophone');
  sax.name = WIND_PRESETS['lead-saxophone'].name;
  sax.vol = 0.66;
  project.tracks.push(sax);
  enablePresetReverb(project);

  // 各セクションで Am–F–C–G を1周する。
  var chords = [
    { root: 45, notes: [69, 72, 76, 81] },
    { root: 41, notes: [65, 69, 72, 77] },
    { root: 36, notes: [67, 72, 76, 79] },
    { root: 43, notes: [67, 71, 74, 79] },
  ];
  var patterns = [
    { lead: [[0, 0], [6, 1], [12, 2]], bass: [[0, 0], [8, 0]],
      drums: { kick: [0, 8], hihat: [4, 12] } },
    { lead: [[0, 1], [3, 2], [7, 1], [10, 0], [14, 2]], bass: [[0, 0], [6, 7], [8, 0], [14, 12]],
      drums: { kick: [0, 6, 8], snare: [4, 12], hihat: [0, 2, 4, 6, 8, 10, 12, 14] } },
    { lead: [[0, 2], [2, 3], [5, 3], [8, 2], [11, 1], [14, 0]], bass: [[0, 0], [3, 12], [6, 7], [8, 0], [11, 12], [14, 7]],
      drums: { kick: [0, 3, 8, 10], snare: [4, 12], hihat: [0, 2, 4, 6, 8, 10, 12, 14, 15], clap: [4, 12] } },
  ];
  patterns.forEach(function(pattern, section){
    chords.forEach(function(chord, bar){
      var offset = (section * chords.length + bar) * DEFAULT_STEPS;
      fillPitchedPattern(section === 2 ? sax : lead,
        pattern.lead.map(([step, degree]) => [step, chord.notes[degree]]), offset, project.stepCount);
      fillPitchedPattern(bass, pattern.bass.map(([step, interval]) => [step, chord.root + interval]), offset, project.stepCount);
      drum.parts.forEach(function(part){
        (pattern.drums[part.id] ?? []).forEach(function(step){
          part.steps[(offset + step) * TICKS_PER_STEP] = true;
        });
      });
    });
  });
  return project;
}

function loadDemo(){
  ++projectLoadRequest;
  if (playing) stopPlay();
  setPerformanceMode(false);
  applyProject(projectSnapshot(demoProject()));
  resetReferenceForProject();
  $('projectName').value = '';
  setStatus('デモプロジェクトを読み込みました。「▶ 再生」を押してください。');
}

function clearTrackPatterns(){
  state.tracks.forEach(function(track){
    if (track.frozen) return;
    delete track.comp;
    if (track.type === 'drum'){
      track.parts.forEach(function(part){
        part.steps.fill(false);
        part.fractionalHits = [];
        part.velocities = {};
        part.stepSettings = {};
      });
    } else if (track.type === 'sample') track.hits = {};
    else {
      track.notes = {};
      delete track.noteLengths;
      delete track.accompaniment;
    }
  });
  syncTakeEditors();
}

function clearPattern(){
  clearTrackPatterns();
  refreshGrids();
  setStatus('パターンをクリアしました。');
}
function quantizePattern(){
  var strength = +$('quantizeStrength').value;
  var snap = state.gridSnap;
  var visibleEnd = state.stepCount * TICKS_PER_STEP;
  var changed = false;

  function quantizePosition(tick){
    if (tick % snap === 0) return tick;
    // 短いパターンで隠れている後半のノートも、その範囲内で補正する。
    var hidden = tick >= visibleEnd;
    var first = hidden ? Math.ceil(visibleEnd / snap) * snap : 0;
    var end = hidden ? MAX_TICKS : visibleEnd;
    if (first >= end) return tick;
    var nearest = Math.max(first, Math.min(Math.round(tick / snap) * snap, Math.floor((end - 1) / snap) * snap));
    var position = strength === 1 ? nearest : (tick + nearest) / 2;
    if (position !== tick) changed = true;
    return position;
  }

  var drumParts = state.tracks.flatMap(function(track){ return track.frozen ? [] : track.parts || []; });
  drumParts.forEach(function(drum){
    var hits = new Map();
    drumHitPositions(drum).forEach(function(tick){
      var position = quantizePosition(tick);
      var velocity = drumVelocity(drum, tick);
      var prior = hits.get(position);
      if (!prior || velocity > prior.velocity || (velocity === prior.velocity && tick === position)){
        hits.set(position, { velocity: velocity, settings: drum.stepSettings[tick] });
      }
    });
    drum.steps.fill(false);
    drum.fractionalHits = [];
    drum.velocities = {};
    drum.stepSettings = {};
    hits.forEach(function({ velocity, settings }, tick){
      if (velocity !== DEFAULT_VELOCITY) drum.velocities[tick] = velocity;
      if (settings) drum.stepSettings[tick] = settings;
      if (Number.isInteger(tick)) drum.steps[tick] = true;
      else drum.fractionalHits.push(tick);
    });
    drum.fractionalHits.sort(function(a, b){ return a - b; });
  });
  state.tracks.forEach(function(track){
    if (track.frozen || track.type === 'drum') return;
    if (track.type === 'sample'){
      var hits = {};
      Object.entries(track.hits).forEach(function([key, velocity]){
        var position = quantizePosition(Number(key));
        hits[position] = Math.max(hits[position] || 0, velocity);
      });
      track.hits = hits;
      return;
    }
    var notes = {}, lengths = {};
    forEachNote(track, function(midi, tick, velocity){
      var key = midi + ':' + quantizePosition(tick);
      if (velocity <= (notes[key] ?? 0)) return;
      notes[key] = velocity;
      var length = noteLength(track, midi, tick);
      if (length === undefined) delete lengths[key];
      else lengths[key] = length;
    });
    track.notes = notes;
    if (track.noteLengths) track.noteLengths = lengths;
  });
  if (changed) refreshGrids();
  setStatus(changed ? 'クオンタイズしました。' : '補正するノートはありません。');
}

function syncRepeatActions(){
  var length = Number($('repeatEnd').value) - Number($('repeatStart').value) + 1;
  var limit = length > 0 ? Math.floor((MAX_STEPS - state.stepCount) / length) : 0;
  var count = $('repeatCount');
  var previous = Number(count.value);
  count.replaceChildren();
  for (var copies = 2; copies <= limit; copies++) count.add(new Option(copies, copies));
  if (limit >= 2) count.value = Math.max(2, Math.min(previous, limit));
  var noTracks = !state.tracks.some(function(track){ return !track.frozen; });
  $('btnDuplicate').disabled = noTracks || limit < 1;
  $('btnRepeat').disabled = count.disabled = noTracks || limit < 2;
}

function repeatPattern(copies){
  var start = Number($('repeatStart').value) * TICKS_PER_STEP;
  var end = (Number($('repeatEnd').value) + 1) * TICKS_PER_STEP;
  var length = end - start;
  var destination = state.stepCount * TICKS_PER_STEP;
  var added = length * copies;
  if (length <= 0 || destination + added > MAX_TICKS) return;
  var selected = $('repeatTrack').value;
  var overflow = false;

  function place(tick, copy, write){
    // パターンを短くすると隠れる音は、追加区間の後ろに移動して保持する。
    var position = tick < destination ? tick : tick + added;
    if (position >= MAX_TICKS) overflow = true;
    else write(position);
    if (!copy || tick < start || tick >= end) return;
    for (var index = 0; index < copies; index++){
      write(destination + index * length + (tick - start));
    }
  }

  var updates = state.tracks.map(function(track, index){
    if (track.frozen) return null;
    var copy = selected === 'all' || Number(selected) === index;
    if (track.type === 'drum'){
      var parts = track.parts.map(function(part){
        var steps = new Array(MAX_TICKS).fill(false);
        var fractionalHits = [];
        var velocities = {}, stepSettings = {};
        drumHitPositions(part).forEach(function(tick){
          var velocity = drumVelocity(part, tick);
          place(tick, copy, function(position){
            if (Number.isInteger(position)) steps[position] = true;
            else fractionalHits.push(position);
            if (velocity !== DEFAULT_VELOCITY) velocities[position] = velocity;
            if (part.stepSettings[tick]) stepSettings[position] = part.stepSettings[tick];
          });
        });
        fractionalHits.sort(function(a, b){ return a - b; });
        return { steps: steps, fractionalHits: fractionalHits, velocities: velocities, stepSettings: stepSettings };
      });
      return function(){
        track.parts.forEach(function(part, index){ Object.assign(part, parts[index]); });
      };
    }
    if (track.type === 'sample'){
      var hits = {};
      Object.entries(track.hits).forEach(function([tick, velocity]){
        place(Number(tick), copy, function(position){ hits[position] = velocity; });
      });
      return function(){ track.hits = hits; };
    }
    var notes = {}, lengths = {};
    forEachNote(track, function(midi, tick, velocity){
      var length = noteLength(track, midi, tick);
      place(tick, copy, function(position){
        var key = midi + ':' + position;
        notes[key] = velocity;
        if (length === undefined) delete lengths[key];
        else lengths[key] = length;
      });
    });
    return function(){
      track.notes = notes;
      if (track.noteLengths) track.noteLengths = lengths;
    };
  });

  if (overflow){
    setStatus('非表示の音を含めると' + MAX_STEPS + 'ステップを超えるため追加できません。');
    return;
  }
  updates.forEach(function(update){ update?.(); });
  state.stepCount += added / TICKS_PER_STEP;
  refreshSequence();
  setStatus(copies + '回分を末尾に追加しました。');
}

function refreshTrackGrid(track){
  var view = trackViews.get(track);
  var controls = view.controls;
  var restoreFocus = document.activeElement.matches('.cell') && view.section.contains(document.activeElement);
  controls[track.type + 'StepCount'].textContent = gridColumnCount();
  if (track.type === 'drum') buildDrumGrid(track, controls);
  else if (track.type === 'sample'){
    buildSampleGrid(track, controls);
    view.cells = Array.from(controls.sampleGrid.querySelectorAll('.cell'));
    view.cells.forEach((cell, index) => { cell.dataset.gridIndex = index; });
  } else buildPianoRoll(track, controls);
  if (view.score && !view.score.editor.hidden) view.score.draw();
  syncFreezeControls(track);
  if (track === shortcutTrack){
    clampSelection();
    paintSelection();
    if (restoreFocus && selectionCursor) selectionCell().focus({ preventScroll: true });
  }
}

function refreshGrids(){
  markedColumn = -1;
  state.tracks.forEach(refreshTrackGrid);
}

function refreshGridControls(){
  $('gridSnap').value = state.gridSnap;
  refreshGrids();
}

function refreshLoopControls(){
  syncLoopControls();
  syncSectionActions();
  markedStep = -1;
  buildStepDots();
}

function validStepCount(steps){
  return Number.isInteger(steps) && steps >= DEFAULT_STEPS && steps <= MAX_STEPS;
}

function syncRepeatTracks(){
  var select = $('repeatTrack');
  var previous = select.value;
  select.replaceChildren(new Option('全トラック', 'all'));
  state.tracks.forEach(function(track, index){
    if (!track.frozen) select.add(new Option((index + 1) + '. ' + track.name, index));
  });
  select.value = [...select.options].some(function(option){ return option.value === previous; }) ? previous : 'all';
  syncRepeatActions();
}

function syncRepeatRange(){
  ['repeatStart', 'repeatEnd'].forEach(function(id){
    var select = $(id);
    var previous = select.options.length;
    var value = Number(select.value);
    select.replaceChildren();
    for (var step = 0; step < state.stepCount; step++){
      var label = (step + 1) + '（' + (Math.floor(step / DEFAULT_STEPS) + 1) + '小節目）';
      select.add(new Option(label, step));
    }
    select.value = id === 'repeatEnd' && !previous ?
      state.stepCount - 1 : Math.min(value, state.stepCount - 1);
  });
}

function setSequenceLength(steps){
  state.stepCount = steps;
  resizeChordTrack();
  resizeArrangement();
  if (!validLoop(state.loop, steps)) state.loop = null;
  if (pendingSeek >= steps * TICKS_PER_STEP) pendingSeek = null;
  refreshSequence();
  syncVideo(true);
}

function refreshSequence(){
  syncTakeEditors();
  var select = $('stepCount');
  var lengths = new Set([state.stepCount]);
  for (var steps = DEFAULT_STEPS; steps <= MAX_STEPS; steps += DEFAULT_STEPS) lengths.add(steps);
  select.replaceChildren();
  [...lengths].sort(function(a, b){ return a - b; }).forEach(function(length){
    select.add(new Option(length + 'ステップ', length));
  });
  select.value = String(state.stepCount);
  syncRepeatRange();
  syncRepeatActions();
  refreshArrangement();
  refreshChordLane();
  refreshModulationTrack();
  refreshTempoLane();
  refreshLoopControls();
  refreshGridControls();
}

/* ---------- テンポレーン ---------- */
var tempoSelectedBar = 1;

function tempoPointError(point, steps){
  if (!point || !validChordBar(point.bar, steps)){
    return '小節には1〜' + barCount(steps) + 'の整数を指定してください。';
  }
  if (!inRange(point.bpm, 4, 1000)) return 'BPMには4〜1000の数値を指定してください。';
  if (!['step', 'linear'].includes(point.curve)) return 'テンポカーブの指定が不正です。';
  return '';
}

function validateTempoMap(points, steps){
  if (points === undefined) return;
  if (!Array.isArray(points)) throw new Error('テンポマップの形式が不正です。');
  points.forEach(function(point, index){
    var error = tempoPointError(point, steps);
    if (error) throw new Error(error);
    if (index && points[index - 1].bar >= point.bar){
      throw new Error('テンポ変更点の小節は重複せず、昇順で指定してください。');
    }
  });
}

function refreshTempoLane(){
  refreshVideoMarkers();
  var lane = $('tempoLane');
  var restoreFocus = lane.contains(document.activeElement);
  var bars = barCount(state.stepCount);
  tempoSelectedBar = Math.min(tempoSelectedBar, bars);
  lane.replaceChildren();
  for (let bar = 1; bar <= bars; bar++){
    var point = state.tempoMap.find(point => point.bar === bar);
    var next = state.tempoMap.find(point => point.bar > bar);
    var bpm = point?.bpm ?? tempoAtTick(state, tempoTick({ bar }));
    var label = (Number.isInteger(bpm) ? bpm : Number(bpm.toFixed(2))) + ' BPM';
    var curve = point?.curve === 'linear' && next ? (point.bpm > next.bpm ? ' ↘' : point.bpm < next.bpm ? ' ↗' : '') : '';
    var button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', bar === tempoSelectedBar);
    button.setAttribute('aria-label', bar + '小節 ' + label + (point ? ' 変更点' + curve : ''));
    var value = document.createElement(point ? 'strong' : 'span');
    value.textContent = label + curve;
    button.append(bar + '小節', value);
    button.onclick = function(){
      tempoSelectedBar = bar;
      refreshTempoLane();
      $('tempoStatus').textContent = '';
    };
    lane.append(button);
  }
  if (restoreFocus) lane.children[tempoSelectedBar - 1].focus();
  var selected = state.tempoMap.find(point => point.bar === tempoSelectedBar);
  $('tempoBar').max = bars;
  $('tempoBar').value = tempoSelectedBar;
  $('tempoBpm').value = selected?.bpm ?? Number(tempoAtTick(state, tempoTick({ bar: tempoSelectedBar })).toFixed(2));
  $('tempoCurve').value = selected?.curve ?? 'step';
  $('tempoSave').textContent = selected ? '変更点を更新' : '変更点を追加';
  $('tempoDelete').disabled = !selected;
  $('tempoMidiNote').hidden = !state.midiTempos;
}

function updateTempoMap(points, bar, message){
  if (playing) stopPlay();
  editProject(function(){
    state.tempoMap = points;
    tempoSelectedBar = bar;
    syncMidiTimingControls();
    refreshTempoLane();
    syncVideo(true);
  });
  $('tempoStatus').textContent = message;
}

function bindTempoLane(){
  $('tempoForm').onsubmit = function(event){
    event.preventDefault();
    var point = { bar: $('tempoBar').valueAsNumber, bpm: $('tempoBpm').valueAsNumber, curve: $('tempoCurve').value };
    var error = tempoPointError(point, state.stepCount);
    var remaining = state.tempoMap.filter(point => point.bar !== tempoSelectedBar);
    if (!error && remaining.some(existing => existing.bar === point.bar)){
      error = 'その小節にはすでにテンポ変更点があります。';
    }
    if (error){
      $('tempoStatus').textContent = error;
      return;
    }
    var points = [...remaining, point].sort((a, b) => a.bar - b.bar);
    updateTempoMap(points, point.bar, point.bar + '小節のテンポ変更点を保存しました。');
  };
  $('tempoDelete').onclick = function(){
    var points = state.tempoMap.filter(point => point.bar !== tempoSelectedBar);
    updateTempoMap(points, tempoSelectedBar, tempoSelectedBar + '小節のテンポ変更点を削除しました。');
  };
}

/* ---------- アレンジメント ---------- */
var selectedSection = null;
var editedSection = null;
var sectionControls = {
  dialog: /** @type {HTMLDialogElement} */ ($('sectionDialog')),
  name: /** @type {HTMLInputElement} */ ($('sectionName')),
  color: /** @type {HTMLInputElement} */ ($('sectionColor')),
  start: /** @type {HTMLSelectElement} */ ($('sectionStart')),
  end: /** @type {HTMLSelectElement} */ ($('sectionEnd')),
  buttons: /** @type {HTMLButtonElement[]} */ (['btnSectionEdit', 'btnSectionWav', 'btnSectionLoop'].map($)),
};

function barCount(steps){
  return Math.ceil(steps / DEFAULT_STEPS);
}

function validSection(section, steps){
  return !!section && typeof section.name === 'string' && !!section.name.trim() &&
    section.name.length <= 80 && typeof section.color === 'string' && /^#[0-9a-f]{6}$/i.test(section.color) &&
    Number.isInteger(section.startBar) && Number.isInteger(section.endBar) &&
    section.startBar >= 1 && section.startBar <= section.endBar && section.endBar <= barCount(steps);
}

function sectionRange(section, steps){
  return { start: (section.startBar - 1) * DEFAULT_STEPS, end: Math.min(section.endBar * DEFAULT_STEPS, steps) - 1 };
}

function matchesSectionLoop(project, steps){
  if (!Number.isInteger(project.sectionLoop) || project.sectionLoop < 0 ||
      !Array.isArray(project.sections) || !validSection(project.sections[project.sectionLoop], steps) ||
      !validLoop(project.loop, steps)) return false;
  var range = sectionRange(project.sections[project.sectionLoop], steps);
  return project.loop.start === range.start && project.loop.end === range.end;
}

function orderedSections(){
  return state.sections.map(function(section, index){ return { section: section, index: index }; })
    .sort(function(a, b){ return a.section.startBar - b.section.startBar || a.section.endBar - b.section.endBar; });
}

function syncSectionActions(){
  var loop = selectedSection !== null && state.sectionLoop === selectedSection;
  $('markerRow').querySelectorAll('button').forEach(function(button){
    var index = Number(button.dataset.section);
    button.setAttribute('aria-pressed', String(index === selectedSection));
    button.classList.toggle('active', index === selectedSection);
  });
  sectionControls.buttons.forEach(function(button){ button.disabled = selectedSection === null; });
  $('btnSectionLoop').setAttribute('aria-pressed', String(loop));
  $('btnSectionLoop').classList.toggle('active', loop);
  $('btnSectionLoop').textContent = loop ? 'セクションループ解除' : 'セクションループ';
}

function refreshArrangement(){
  var row = $('markerRow');
  var bars = barCount(state.stepCount);
  row.replaceChildren();
  row.style.gridTemplateColumns = 'repeat(' + bars + ', minmax(64px, 1fr))';
  for (var bar = 1; bar <= bars; bar++){
    var label = document.createElement('span');
    label.className = 'arrangement-bar';
    label.textContent = String(bar);
    label.style.gridRow = '1';
    row.appendChild(label);
  }
  orderedSections().forEach(function({ section, index }){
    var marker = document.createElement('button');
    marker.className = 'arrangement-marker';
    marker.style.gridColumn = section.startBar + ' / ' + (section.endBar + 1);
    marker.style.setProperty('--marker-color', section.color);
    marker.dataset.section = String(index);
    marker.textContent = section.name;
    marker.title = section.name + '（' + section.startBar + '–' + section.endBar + '小節）';
    marker.setAttribute('aria-label', marker.title);
    marker.onclick = function(){ jumpToSection(index); };
    row.appendChild(marker);
  });
  syncSectionActions();
}

function clearSectionLoop(){
  state.sectionLoop = null;
  state.loop = null;
}

function jumpToSection(index){
  selectedSection = index;
  var section = state.sections[index];
  var step = sectionRange(section, state.stepCount).start;
  if (state.loop && (step < state.loop.start || step > state.loop.end)){
    editProject(clearSectionLoop);
    refreshLoopControls();
  } else {
    syncSectionActions();
  }
  seekToStep(step);
  setStatus('「' + section.name + '」の先頭に移動しました。');
}

function jumpAdjacentSection(direction){
  var order = orderedSections();
  if (!order.length) return;
  var position = order.findIndex(function(item){ return item.index === selectedSection; });
  var next = position < 0 ? (direction > 0 ? 0 : order.length - 1) :
    (position + direction + order.length) % order.length;
  var focusedMarker = document.activeElement.matches('.arrangement-marker');
  jumpToSection(order[next].index);
  var marker = $('markerRow').querySelector('[data-section="' + selectedSection + '"]');
  if (focusedMarker && marker instanceof HTMLButtonElement) marker.focus();
}

function toggleSectionLoop(){
  if (selectedSection === null) return;
  var enabling = state.sectionLoop !== selectedSection;
  editProject(function(){
    if (enabling){
      state.sectionLoop = selectedSection;
      state.loop = sectionRange(state.sections[selectedSection], state.stepCount);
    } else {
      clearSectionLoop();
    }
  });
  refreshLoopControls();
  if (enabling) seekToStep(state.loop.start);
}

function resizeArrangement(){
  var selected = state.sections[selectedSection];
  var looped = state.sections[state.sectionLoop];
  var bars = barCount(state.stepCount);
  state.sections = state.sections.filter(function(section){ return section.startBar <= bars; });
  state.sections.forEach(function(section){ section.endBar = Math.min(section.endBar, bars); });
  var index = state.sections.indexOf(selected);
  selectedSection = index < 0 ? null : index;
  if (looped){
    var loopIndex = state.sections.indexOf(looped);
    if (loopIndex < 0) clearSectionLoop();
    else {
      state.sectionLoop = loopIndex;
      state.loop = sectionRange(looped, state.stepCount);
    }
  }
}

function openSectionEditor(index){
  editedSection = index;
  var section = state.sections[index];
  var bar = markedStep < 0 ? 1 : Math.floor(markedStep / DEFAULT_STEPS) + 1;
  $('sectionTitle').textContent = section ? 'セクションを編集' : 'セクションを追加';
  sectionControls.name.value = section?.name ?? '';
  sectionControls.color.value = section?.color ?? '#4cc2ff';
  [sectionControls.start, sectionControls.end].forEach(function(select){
    select.replaceChildren();
    for (var number = 1; number <= barCount(state.stepCount); number++){
      select.add(new Option(String(number), String(number)));
    }
  });
  sectionControls.start.value = String(section?.startBar ?? bar);
  sectionControls.end.value = String(section?.endBar ?? bar);
  $('sectionError').hidden = true;
  $('btnSectionDelete').hidden = !section;
  sectionControls.dialog.showModal();
}

function bindArrangement(){
  $('btnSectionAdd').onclick = function(){ openSectionEditor(null); };
  $('btnSectionEdit').onclick = function(){ openSectionEditor(selectedSection); };
  $('btnSectionLoop').onclick = toggleSectionLoop;
  $('btnSectionWav').onclick = function(){ void exportMaster(state.sections[selectedSection], 'wav'); };
  $('btnSectionCancel').onclick = function(){ sectionControls.dialog.close(); };
  $('sectionForm').onsubmit = function(event){
    event.preventDefault();
    var section = {
      name: sectionControls.name.value.trim(),
      color: sectionControls.color.value,
      startBar: Number(sectionControls.start.value),
      endBar: Number(sectionControls.end.value),
    };
    if (!validSection(section, state.stepCount)){
      $('sectionError').textContent = '名前を入力し、開始小節を終了小節以前に設定してください。';
      $('sectionError').hidden = false;
      return;
    }
    var loopChanged = false;
    editProject(function(){
      selectedSection = editedSection ?? state.sections.length;
      state.sections[selectedSection] = section;
      if (state.sectionLoop === selectedSection){
        var range = sectionRange(section, state.stepCount);
        loopChanged = state.loop.start !== range.start || state.loop.end !== range.end;
        state.loop = range;
      }
    });
    sectionControls.dialog.close();
    refreshArrangement();
    if (loopChanged){
      refreshLoopControls();
      seekToStep(state.loop.start);
    }
  };
  $('btnSectionDelete').onclick = trackEdit(function(){
    state.sections.splice(editedSection, 1);
    if (state.sectionLoop === editedSection) clearSectionLoop();
    else if (state.sectionLoop !== null && state.sectionLoop > editedSection) state.sectionLoop--;
    selectedSection = null;
    sectionControls.dialog.close();
    refreshArrangement();
    refreshLoopControls();
    $('btnSectionAdd').focus();
  });
}

/* ---------- プロジェクト保存 ---------- */
var projectDatabase, openedProjectDatabase;
var projectLoadRequest = 0;

function openProjectDatabase(){
  if (!projectDatabase){
    projectDatabase = new Promise(function(resolve, reject){
      var request = indexedDB.open('muse-daw-projects', 2);
      var blocked = false;
      request.onupgradeneeded = function(event){
        var versions = request.result.createObjectStore('versions', { keyPath: 'id', autoIncrement: true });
        versions.createIndex('retention', 'group');
        // 一覧では音声を含むスナップショットを読み出さない。
        versions.createIndex('summary', ['savedAt', 'kind', 'name', 'trackCount', 'noteCount']);
        if (event.oldVersion !== 0) return;
        var store = request.result.createObjectStore('projects', { keyPath: 'name' });
        store.createIndex('list', ['name', 'savedAt']);
        // 既存のブラウザ保存を初回だけ移行する。
        var legacy;
        try { legacy = JSON.parse(localStorage.getItem('muse-daw-projects-v1') || '{}'); }
        catch (err){ legacy = {}; }
        Object.entries(legacy || {}).forEach(function([name, project]){
          if (project && typeof project === 'object'){
            store.put({ name: name, savedAt: project.savedAt || '', project: project });
          }
        });
      };
      request.onsuccess = function(){
        var db = request.result;
        if (blocked){ db.close(); return; }
        db.onversionchange = function(){
          db.close();
          openedProjectDatabase = projectDatabase = null;
        };
        openedProjectDatabase = db;
        resolve(db);
      };
      request.onblocked = function(){
        blocked = true;
        reject(new DOMException('保存領域を更新するには、muse-daw の他のタブを閉じてください。', 'InvalidStateError'));
      };
      request.onerror = function(){ reject(request.error); };
    }).catch(function(err){
      projectDatabase = null;
      throw err;
    });
  }
  return projectDatabase;
}

async function projectStorage(mode, operation, storeName = 'projects'){
  var db = await openProjectDatabase();
  return new Promise(function(resolve, reject){
    var transaction = db.transaction(storeName, mode);
    var request = operation(transaction.objectStore(storeName));
    transaction.oncomplete = function(){ resolve(request.result); };
    transaction.onabort = function(){ reject(transaction.error); };
  });
}

async function listSavedProjects(){
  var db = await openProjectDatabase();
  return new Promise(function(resolve, reject){
    var entries = [];
    var transaction = db.transaction('projects');
    var request = transaction.objectStore('projects').index('list').openKeyCursor();
    request.onsuccess = function(){
      var cursor = request.result;
      if (!cursor) return;
      entries.push(cursor.key);
      cursor.continue();
    };
    transaction.oncomplete = function(){ resolve(entries); };
    transaction.onabort = function(){ reject(transaction.error); };
  });
}

function pitchedSnapshot(track){
  var notes = Object.keys(track.notes);
  var velocities = {}, noteLengths = {};
  notes.forEach(function(key){
    if (track.noteLengths?.[key] !== undefined) noteLengths[key] = track.noteLengths[key];
    if (track.notes[key] !== DEFAULT_VELOCITY) velocities[key] = track.notes[key];
  });
  return { notes: notes, velocities: velocities,
           ...(Object.keys(noteLengths).length && { noteLengths }), vol: track.vol, pan: track.pan,
           mute: track.mute, solo: track.solo,
           velocityCutoff: track.velocityCutoff, velocityAttack: track.velocityAttack,
           ...(track.windTone && { windTone: { ...track.windTone } }),
           ...(track.instrumentTone && { instrumentTone: { ...track.instrumentTone } }) };
}
function projectSnapshot(project = state, clone = structuredClone){
  var recordingTrack = project === state ? project.tracks.indexOf(audioRecordingTarget) : project.audioRecordingTrack ?? -1;
  return {
    stepCount: project.stepCount,
    ...(project.audioRecording && { audioRecording: { ...project.audioRecording } }),
    ...(recordingTrack >= 0 && { audioRecordingTrack: recordingTrack }),
    ticksPerStep: TICKS_PER_STEP,
    harmony: Object.assign({}, project.harmony),
    ...(Object.keys(project.modulationTrack ?? {}).length && { modulationTrack: clone(project.modulationTrack) }),
    ...(project.savedChordProgressions?.length && { savedChordProgressions: clone(project.savedChordProgressions) }),
    ...(Object.keys(project.chordTrack).length && { chordTrack: clone(project.chordTrack) }),
    automationEnabled: project.automationEnabled,
    midiEnabled: project.midiEnabled,
    gridSnap: project.gridSnap,
    loop: project.loop ? Object.assign({}, project.loop) : null,
    sections: project.sections.map(function(section){ return { ...section }; }),
    ...(project.plugins?.length && { plugins: project.plugins.map(copyPluginReference) }),
    ...(project.lyrics?.length && { lyrics: clone(project.lyrics) }),
    ...(project.comments.length && { comments: project.comments.slice() }),
    ...(project.videoReference && { videoReference: copyVideoReference(project.videoReference) }),
    ...(project.videoMarkers?.length && { videoMarkers: project.videoMarkers.map(({ name, seconds }) => ({ name, seconds })) }),
    ...(project.folders?.length && { folders: project.folders.map(folder => ({ ...folder })) }),
    scenes: project.scenes.map(function(scene){ return { name: scene.name, clips: scene.clips.slice() }; }),
    sectionLoop: project.sectionLoop,
    mixSnapshots: clone(project.mixSnapshots),
    mixAB: { ...project.mixAB },
    ...(project.tempoMap?.length && { tempoMap: clone(project.tempoMap) }),
    ...(project.midiTempos && { midiTempos: clone(project.midiTempos) }),
    ...(project.midiMeters && { midiMeters: clone(project.midiMeters) }),
    bpm: project.bpm, swing: project.swing, humanize: project.humanize, master: project.master,
    groove: project.groove,
    grooveTemplates: project.grooveTemplates,
    ...(project.drumKits?.length && { drumKits: project.drumKits }),
    quality: { ...project.quality },
    ...(project.aiComposition && { aiComposition: clone(project.aiComposition) }),
    ...(project.aiPhrase && { aiPhrase: { ...project.aiPhrase } }),
    ...(project.templateId !== undefined && { templateId: project.templateId }),
    audioFormat: project.audioFormat,
    wavFormat: project.wavFormat,
    metronome: Object.assign({}, project.metronome),
    delayEnabled: project.delayEnabled, delayDivision: project.delayDivision,
    delayMix: project.delayMix, delayTime: project.delayTime,
    delayFeedback: project.delayFeedback, delayCutoff: project.delayCutoff,
    reverbPreset: project.reverbPreset, reverbMix: project.reverbMix, reverbEnabled: project.reverbEnabled,
    compressor: Object.assign({}, project.compressor),
    mastering: clone(project.mastering),
    limiter: Object.assign({}, project.limiter),
    chorus: Object.assign({}, project.chorus),
    tracks: project.tracks.map(function(track){
      var data = { type: track.type, name: track.name, mute: track.mute, solo: track.solo,
                   quality: { ...track.quality }, eq: clone(track.eq), inserts: clone(track.inserts), reverbSend: track.reverbSend, delaySend: track.delaySend,
                   trackCompressor: { ...track.trackCompressor }, vol: track.vol, pan: track.pan,
                   automation: clone(track.automation) };
      if (track.folderId !== undefined) data.folderId = track.folderId;
      if (track.pluginEffects?.length) data.pluginEffects = track.pluginEffects.slice();
      if (track.pluginInstrument) data.pluginInstrument = track.pluginInstrument;
      if (track.midiEffects) data.midiEffects = clone(track.midiEffects);
      if (track.takes?.length) data.takes = clone(track.takes);
      if (track.comp && Object.keys(track.comp).length) data.comp = { ...track.comp };
      if (track.midiAutomation && Object.keys(track.midiAutomation).length){
        data.midiAutomation = clone(track.midiAutomation);
      }
      if (track.swing !== undefined) data.swing = track.swing;
      if (track.humanize) data.humanize = track.humanize;
      if (track.groove) data.groove = track.groove;
      if (track.sidechain) data.sidechain = { ...track.sidechain };
      if (track.frozen){
        data.frozen = track.frozen;
        data.freezeFader = track.freezeFader;
      }
      if (track.type === 'drum'){
        if (track.drumKit) data.drumKit = track.drumKit;
        if (track.drumGeneration) data.drumGeneration = { ...track.drumGeneration };
        data.parts = track.parts.map(function(part){
          var saved = Object.assign({}, part, { steps: part.steps.slice(), velocities: Object.assign({}, part.velocities) });
          saved.fractionalHits = part.fractionalHits.slice();
          saved.stepSettings = { ...part.stepSettings };
          return saved;
        });
      } else if (track.type === 'sample'){
        data.sample = track.sample;
        if (track.audioLayers?.length) data.audioLayers = clone === structuredClone ? copyAudioLayers(track.audioLayers) : track.audioLayers;
        data.pitchCorrection = { ...track.pitchCorrection };
        if (track.pitchEdits?.length) data.pitchEdits = track.pitchEdits;
        if (track.sampleEdit) data.sampleEdit = { ...track.sampleEdit };
        data.hits = Object.assign({}, track.hits);
      } else {
        Object.assign(data, pitchedSnapshot(track));
        if (track.bassGeneration) data.bassGeneration = clone(track.bassGeneration);
        if (Object.keys(track.chordTrack ?? {}).length) data.chordTrack = clone(track.chordTrack);
        if (track.accompaniment) data.accompaniment = clone(track.accompaniment);
        if (track.type === 'sampler') data.keymap = track.keymap;
        if (track.type === 'synth') Object.assign(data, { waveform: track.waveform, octave: track.octave });
      }
      return data;
    }),
  };
}
function serializeProject(){
  return Object.assign(projectSnapshot(), {
    savedAt: new Date().toISOString(),
    shortcuts: { ...shortcutOverrides },
  });
}
function restoreNotes(track, tickScale){
  var restored = {};
  (track.notes || []).forEach(function(note){
    var parts = note.split(':');
    restored[parts[0] + ':' + (Number(parts[1]) * tickScale)] = track.velocities?.[note] ?? DEFAULT_VELOCITY;
  });
  return restored;
}

function applyProject(p, definitions = loadedPlugins){
  var chordTargetIndex = state.tracks.indexOf(chordTarget());
  masterBefore = null;
  masterPreview = null;
  if (sampleCapture?.range){
    finishSampleCapture(sampleCapture, '録音をキャンセルしました。');
    stopPlay();
  }
  state.audioRecording = p.audioRecording && { ...p.audioRecording };
  state.plugins = (p.plugins ?? []).map(copyPluginReference);
  loadedPlugins = new Map(state.plugins.filter(ref => definitions.has(ref.id))
    .map(ref => [ref.id, definitions.get(ref.id)]));
  $('pluginReload').value = '';
  $('pluginFile').value = '';
  $('pluginUrl').value = '';
  $('pluginStatus').textContent = '';
  if (state.plugins.some(ref => !loadedPlugins.has(ref.id))) $('pluginManager').open = true;
  stopTakePreview();
  if (takeRecording){
    takeRecording = null;
    stopPlay();
  }
  if (playing && (performanceMode || p.tempoMap || state.tempoMap?.length || p.midiTempos || p.midiMeters || state.midiTempos || state.midiMeters)) stopPlay();
  graph?.resetDuck();
  disconnectSequenceBuses();
  pendingSeek = null;
  if (aiControls.dialog.open) aiControls.dialog.close();
  if ($('aiMixDialog').open) $('aiMixDialog').close();
  if ($('sampleBrowser').open) $('sampleBrowser').close();
  aiComparison = null;
  syncAiComparison();
  stopFrozenPlayback();
  releaseMidiNotes();
  state.midiEnabled = p.midiEnabled === true;
  stopSamples();
  if (sampleCapture) finishSampleCapture(sampleCapture, 'オーディオ取り込みをキャンセルしました。');
  automationWriting = false;
  automationWriteValues = new WeakMap();
  state.harmony = { ...(p.harmony ?? DEFAULT_HARMONY) };
  state.modulationTrack = structuredClone(p.modulationTrack ?? {});
  $('modulationStatus').textContent = '';
  state.chordTrack = structuredClone(p.chordTrack ?? {});
  state.savedChordProgressions = (p.savedChordProgressions ?? []).map(({ name, chords }) => ({
    name, chords: chords.map(chord => chord && { root: chord.root, type: chord.type }),
  }));
  $('chordProgressionName').value = '';
  syncSavedChordProgressions(-1);
  chordStatus('');
  state.automationEnabled = p.automationEnabled ?? false;
  var tickScale = p.ticksPerStep === TICKS_PER_STEP ? 1 : TICKS_PER_STEP;
  state.stepCount = validStepCount(p.stepCount) ? p.stepCount : DEFAULT_STEPS;
  state.gridSnap = GRID_SNAP_OPTIONS.includes(p.gridSnap) ? p.gridSnap : TICKS_PER_STEP;
  state.loop = validLoop(p.loop, state.stepCount) ? Object.assign({}, p.loop) : null;
  state.sections = (p.sections ?? []).map(function(section){ return { ...section }; });
  state.lyrics = structuredClone(p.lyrics ?? []);
  state.comments = (p.comments ?? []).slice();
  renderProjectComments();
  restoreVideoProject(p);
  state.scenes = structuredClone(p.scenes ?? []);
  state.mixSnapshots = structuredClone(p.mixSnapshots ?? []);
  state.mixAB = { A: null, B: null, ...p.mixAB };
  syncMixSnapshots();
  state.sectionLoop = matchesSectionLoop(p, state.stepCount) ? p.sectionLoop : null;
  selectedSection = state.sectionLoop;
  state.tempoMap = structuredClone(p.tempoMap ?? []);
  tempoSelectedBar = 1;
  $('tempoStatus').textContent = '';
  state.midiTempos = p.midiTempos && structuredClone(p.midiTempos);
  state.midiMeters = p.midiMeters && structuredClone(p.midiMeters);
  state.bpm = p.bpm; state.swing = p.swing ?? DEFAULT_SWING; state.master = p.master;
  state.humanize = p.humanize ?? DEFAULT_HUMANIZE;
  state.groove = p.groove ?? DEFAULT_GROOVE;
  state.grooveTemplates = p.grooveTemplates ?? [];
  state.drumKits = p.drumKits ?? [];
  grooveTrack = null;
  state.quality = { ...QUALITY_DEFAULTS, ...p.quality };
  stopAiCompositionPreview();
  var compositionDialog = /** @type {HTMLDialogElement} */ ($('aiCompositionDialog'));
  if (compositionDialog.open) compositionDialog.close();
  state.aiComposition = p.aiComposition && structuredClone(p.aiComposition);
  var phraseDialog = /** @type {HTMLDialogElement} */ ($('aiPhraseDialog'));
  if (phraseDialog.open) phraseDialog.close();
  state.aiPhrase = p.aiPhrase && { ...p.aiPhrase };
  state.templateId = p.templateId;
  state.audioFormat = p.audioFormat ?? 'wav';
  state.wavFormat = p.wavFormat ?? 'legacy';
  state.metronome = Object.assign({}, DEFAULT_METRONOME, p.metronome);
  // 旧プロジェクトの固定時間と全トラックへの送りを引き継ぐ。
  state.delayEnabled = p.delayEnabled ?? (p.delayMix > 0);
  state.delayDivision = p.delayDivision ?? (p.delayTime === undefined ? 'quarter' : 'legacy');
  state.delayMix = p.delayMix ?? 0.2;
  state.delayTime = p.delayTime ?? 0.28;
  state.delayFeedback = p.delayFeedback ?? 0.35;
  state.delayCutoff = p.delayCutoff ?? 3200;
  state.reverbPreset = p.reverbPreset ?? 'hall';
  state.reverbMix = p.reverbMix ?? 0.25;
  state.reverbEnabled = p.reverbEnabled ?? false;
  state.compressor = Object.assign({}, DEFAULT_COMPRESSOR, p.compressor);
  state.mastering = structuredClone(p.mastering ?? DEFAULT_MASTERING);
  state.limiter = Object.assign({}, DEFAULT_LIMITER, p.limiter);
  state.chorus = Object.assign({}, DEFAULT_CHORUS, p.chorus);
  var savedTracks = p.tracks ?? [
    { type: 'drum', parts: p.drums },
    Object.assign({}, p.synth, { type: 'synth' }),
    Object.assign({}, p.bass, { type: 'bass' }),
  ];
  state.folders = (p.folders ?? []).map(folder => ({ ...folder }));
  state.tracks = savedTracks.map(function(saved){
    var track = createTrack(saved.type);
    track.name = saved.name ?? track.name;
    track.folderId = saved.folderId;
    track.mute = !!saved.mute;
    track.solo = !!saved.solo;
    track.eq = normalizeEq(saved.eq);
    track.trackCompressor = { ...DEFAULT_TRACK_COMPRESSOR, ...saved.trackCompressor };
    if (saved.midiEffects !== undefined) track.midiEffects = structuredClone(saved.midiEffects);
    if (saved.pluginEffects?.length) track.pluginEffects = saved.pluginEffects.slice();
    if (saved.pluginInstrument) track.pluginInstrument = saved.pluginInstrument;
    if (saved.inserts !== undefined) track.inserts = structuredClone(saved.inserts);
    Object.assign(track.quality, saved.quality);
    track.reverbSend = saved.reverbSend ?? 0;
    track.delaySend = saved.delaySend ?? (p.delayDivision === undefined && p.delayTime !== undefined ? 1 : 0);
    track.vol = saved.vol ?? track.vol;
    track.pan = saved.pan ?? track.pan;
    track.automation = structuredClone(saved.automation ?? {});
    if (saved.takes) track.takes = structuredClone(saved.takes);
    if (saved.comp) track.comp = { ...saved.comp };
    if (saved.midiAutomation) track.midiAutomation = structuredClone(saved.midiAutomation);
    if (saved.swing !== undefined) track.swing = saved.swing;
    if (saved.humanize) track.humanize = saved.humanize;
    if (saved.groove) track.groove = saved.groove;
    if (saved.sidechain) track.sidechain = { ...saved.sidechain };
    if (saved.frozen){
      track.frozen = saved.frozen;
      track.freezeFader = saved.freezeFader ?? track.vol;
    }
    if (track.type === 'drum'){
      track.drumKit = saved.drumKit;
      if (saved.drumGeneration) track.drumGeneration = { ...saved.drumGeneration };
      track.parts.forEach(function(part){
        var source = saved.parts.find(function(item){ return item.id === part.id; });
        if (!source) return;
        source.steps.slice(0, MAX_TICKS / tickScale).forEach(function(on, position){
          part.steps[position * tickScale] = on;
        });
        Object.keys(source.velocities || {}).forEach(function(position){
          part.velocities[Number(position) * tickScale] = source.velocities[position];
        });
        Object.entries(source.stepSettings || {}).forEach(function([position, settings]){
          setDrumStepSettings(part, Number(position) * tickScale, settings.chance, settings.roll);
        });
        part.fractionalHits = (source.fractionalHits || []).slice().sort(function(a, b){ return a - b; });
        Object.assign(part, { mute: !!source.mute, solo: !!source.solo, vol: source.vol, pan: source.pan });
      });
    } else if (track.type === 'sample'){
      track.sample = saved.sample;
      if (saved.audioLayers) track.audioLayers = copyAudioLayers(saved.audioLayers);
      if (saved.pitchCorrection) track.pitchCorrection = { ...saved.pitchCorrection };
      if (saved.pitchEdits) track.pitchEdits = saved.pitchEdits;
      if (saved.sampleEdit) track.sampleEdit = { ...saved.sampleEdit };
      track.hits = Object.assign({}, saved.hits);
    } else {
      track.notes = restoreNotes(saved, tickScale);
      if (saved.bassGeneration) track.bassGeneration = structuredClone(saved.bassGeneration);
      if (saved.chordTrack) track.chordTrack = structuredClone(saved.chordTrack);
      if (saved.accompaniment) track.accompaniment = structuredClone(saved.accompaniment);
      if (saved.noteLengths) track.noteLengths = { ...saved.noteLengths };
      if (track.type === 'sampler') track.keymap = saved.keymap;
      track.velocityCutoff = saved.velocityCutoff ?? 0;
      track.velocityAttack = saved.velocityAttack ?? 0;
      if (track.type === 'synth'){
        if (saved.instrumentTone) track.instrumentTone = { ...saved.instrumentTone };
        if (saved.windTone) Object.assign(track, { windTone: { ...saved.windTone } });
        track.waveform = saved.waveform ?? track.waveform;
        track.octave = saved.octave ?? track.octave;
      }
    }
    return track;
  });
  setShortcutTrack(null);
  $('tracks').replaceChildren();
  $('repeatTrack').value = 'all';
  audioRecordingTarget = state.tracks[p.audioRecordingTrack] ?? null;
  state.tracks.forEach(mountTrack);
  syncPlugins();
  syncTrackList();
  selectChordTarget(supportsChordTrack(state.tracks[chordTargetIndex]) ? state.tracks[chordTargetIndex] : null);
  refreshAutomation();
  syncControls();
  refreshMasterAudition(false);
  refreshSequence();
  renderLyrics();
  syncVideo(true);
}
/* ---------- ジャンル別プリセット ---------- */
var GENRE_TRACK_TYPES = ['drum', 'synth', 'bass', 'sample'];
var GENRE_TRACK_FIELDS = ['vol', 'pan', 'eq', 'trackCompressor', ...SEND_KEYS];
var GENRE_SPACE_FIELDS = ['reverbEnabled', 'reverbPreset', 'reverbMix', 'delayEnabled',
  'delayDivision', 'delayMix', 'delayTime', 'delayFeedback', 'delayCutoff'];
var GENRE_MASTER_FIELDS = ['mastering', 'compressor', 'limiter'];

// 各行はドラム、シンセ、ベース、サンプルの順。
// 音量、パン、リバーブ／ディレイセンド、ハイパス (Hz)、ベルEQ (Hz/dB)、コンプ (dB/比/ms/ms)。
var GENRE_SETTINGS = [
  { name: 'ポップ', tracks: [
    [.82, 0, .14, .03, 28, 320, -2, -16, 2.5, 18, 110],
    [.62, .12, .23, .16, 95, 450, -2, -19, 2, 12, 140],
    [.73, 0, .02, 0, 26, 240, -2, -20, 3, 15, 130],
    [.68, -.08, .17, .12, 55, 3200, 1.5, -17, 2, 10, 115],
  ], space: ['plate', .24, 'eighth', .19, .28, 5000], master: [-14, -1, -4, 100] },
  { name: 'ロック', tracks: [
    [.88, 0, .18, .01, 30, 280, -3, -18, 3.5, 22, 95],
    [.58, -.22, .14, .08, 120, 1800, 2, -16, 2.5, 16, 110],
    [.76, 0, .01, 0, 32, 800, 2.5, -21, 4, 19, 135],
    [.66, .18, .13, .06, 75, 390, -2.5, -16, 3, 15, 100],
  ], space: ['room', .26, 'eighth', .15, .2, 4300], master: [-11, -1, -6, 85] },
  { name: 'EDM', tracks: [
    [.9, 0, .1, .04, 24, 310, -3, -14, 4, 24, 75],
    [.64, .18, .3, .25, 135, 3200, 2.5, -18, 3, 10, 90],
    [.78, 0, .01, 0, 22, 270, -3, -22, 4.5, 9, 95],
    [.63, -.15, .28, .19, 90, 600, -2, -17, 3, 8, 90],
  ], space: ['hall', .28, 'dottedEighth', .23, .39, 5800], master: [-9, -1, -8, 70] },
  { name: 'ヒップホップ', tracks: [
    [.87, 0, .1, .03, 24, 215, -2, -15, 3, 15, 85],
    [.54, -.14, .18, .14, 125, 2500, -2, -18, 2, 18, 145],
    [.8, 0, 0, 0, 21, 180, -3, -22, 3.5, 14, 140],
    [.71, .12, .19, .09, 70, 420, -2, -20, 2.8, 13, 155],
  ], space: ['plate', .22, 'quarter', .17, .29, 3100], master: [-12, -1.2, -5, 105] },
  { name: 'チル', tracks: [
    [.68, 0, .22, .06, 34, 3500, -2, -15, 1.8, 24, 160],
    [.65, .22, .42, .26, 100, 490, -1.5, -17, 1.7, 26, 190],
    [.62, 0, .03, 0, 28, 330, -1.8, -19, 2, 25, 180],
    [.62, -.2, .38, .22, 80, 3200, -2.5, -16, 1.8, 20, 190],
  ], space: ['hall', .34, 'quarter', .27, .43, 2400], master: [-16, -1.5, -3, 160] },
];
var masterBefore = null, masterPreview = null;

function genreTrackType(track){
  return track.type === 'sampler' ? 'sample' : track.type;
}

function genreMixProfile(genre){
  var [reverbPreset, reverbMix, delayDivision, delayMix, delayFeedback, delayCutoff] = genre.space;
  return {
    space: { reverbEnabled: true, reverbPreset, reverbMix, delayEnabled: true, delayDivision,
      delayMix, delayTime: 0.28, delayFeedback, delayCutoff },
    tracks: Object.fromEntries(genre.tracks.map(function(row, index){
      var [vol, pan, reverbSend, delaySend, highpass, frequency, gain, threshold, ratio, attack, release] = row;
      return [GENRE_TRACK_TYPES[index], { vol, pan, reverbSend, delaySend,
        eq: { enabled: true, bands: [
          { type: 'highpass', frequency: highpass, gain: 0, q: SHELF_Q },
          { type: 'peaking', frequency, gain, q: 1 },
        ] },
        trackCompressor: { enabled: true, threshold, ratio, attack, release },
      }];
    })),
  };
}

function captureGenreMix(){
  var tracks = {};
  state.tracks.forEach(function(track){
    var type = genreTrackType(track);
    if (!Object.hasOwn(tracks, type)) tracks[type] = mixFields(track, GENRE_TRACK_FIELDS);
  });
  return structuredClone({ tracks, space: mixFields(state, GENRE_SPACE_FIELDS) });
}

function validGenreMix(profile){
  var types = Object.keys(profile?.tracks ?? {});
  if (!types.length || !profile.space || !GENRE_SPACE_FIELDS.every(key => Object.hasOwn(profile.space, key))) return false;
  try { validateMasterMix({ ...mixFields(profile.space, GENRE_SPACE_FIELDS), master: 1 }); }
  catch { return false; }
  return types.every(function(type){
    var track = profile.tracks[type];
    return GENRE_TRACK_TYPES.includes(type) && track &&
      ['vol', ...SEND_KEYS].every(key => inRange(track[key], 0, 1)) && inRange(track.pan, -1, 1) &&
      validEq(track.eq) && Array.isArray(track.eq.bands) && !!track.trackCompressor && validTrackCompressor(track.trackCompressor);
  });
}

function applyGenreMix(profile, name){
  var tracks = state.tracks.filter(track => Object.hasOwn(profile.tracks, genreTrackType(track)));
  if (!tracks.length || tracks.some(track => freezePending.has(track))){
    $('genrePresetStatus').value = tracks.length ? 'フリーズ処理が終わってから適用してください。' : '対象のトラックがありません。';
    return;
  }
  var thaw = tracks.some(track => track.frozen);
  if (thaw && playing) stopPlay();
  if (automationWriting) stopAutomationWrite();
  editProject(function(){
    Object.assign(state, mixFields(profile.space, GENRE_SPACE_FIELDS));
    tracks.forEach(function(track){
      if (track.frozen){
        delete track.frozen;
        delete track.freezeFader;
        refreshAccompaniment(track, Object.keys(track.accompaniment ?? {}));
        syncFreezeControls(track);
      }
      Object.assign(track, structuredClone(mixFields(profile.tracks[genreTrackType(track)], GENRE_TRACK_FIELDS)));
    });
    if (thaw){
      syncTrackList();
      syncMidiStatus();
    }
    refreshAutomation();
    tracks.forEach(function(track){
      var view = trackViews.get(track);
      view.syncEq();
      view.syncCompressor();
      syncSourceControls(track);
      SEND_KEYS.forEach(key => syncSendControl(track, key));
    });
    syncSpatialFxControls();
    syncAutomationControls();
  });
  $('genrePresetStatus').value = '「' + name + '」を' + tracks.length + 'トラックに適用しました。';
}

function genreMasterProfile(genre){
  var [targetLufs, ceiling, threshold, release] = genre.master;
  var mastering = structuredClone(DEFAULT_MASTERING);
  Object.assign(mastering, { targetLufs, applyToStems: true });
  Object.assign(mastering.maximizer, { enabled: true, ceiling, threshold, release });
  return { mastering, compressor: { ...DEFAULT_COMPRESSOR }, limiter: { ...DEFAULT_LIMITER, enabled: true } };
}

function captureGenreMaster(){
  return structuredClone(mixFields(state, GENRE_MASTER_FIELDS));
}

function validGenreMaster(profile){
  if (!profile || !GENRE_MASTER_FIELDS.every(key => profile[key])) return false;
  try { validateMasterMix({ ...mixFields(profile, GENRE_MASTER_FIELDS), master: 1 }); }
  catch { return false; }
  return true;
}

function syncMasterComparison(){
  var compare = $('genreMasterCompare');
  if (!masterPreview && compare.getAttribute('aria-pressed') === 'true'){
    $('genrePresetStatus').textContent = '適用後のマスタリングに戻しました。';
  }
  compare.disabled = !masterBefore;
  compare.setAttribute('aria-pressed', String(!!masterPreview));
  compare.textContent = masterPreview ? '適用後に戻す' : '適用前を試聴';
}

function syncLoudnessTarget(){
  var target = (masterPreview?.mastering ?? state.mastering).targetLufs;
  $('loudnessTarget').value = target === undefined ? '—' : formatLoudness(target, 'LUFS');
  $('loudnessTargetDifference').value = target !== undefined && Number.isFinite(mixLoudness)
    ? '目標との差 ' + formatLoudness(mixLoudness - target, 'LU') : '';
}

function refreshMasterAudition(applyFx = true){
  if (applyFx) graph?.applyFx();
  setLoudnessSession(playing ? Math.max(referenceStartTime, ctx.currentTime) : null);
  syncLoudnessTarget();
}

function refreshEditedMaster(){
  masterPreview = null;
  syncMasterFxControls();
  refreshMasterAudition();
}

function applyGenreMaster(profile, name){
  var before = captureGenreMaster();
  var next = mixFields(profile, GENRE_MASTER_FIELDS);
  if (!sameSnapshotData(before, next)){
    editProject(function(){
      masterBefore = before;
      Object.assign(state, structuredClone(next));
      refreshEditedMaster();
    });
  } else if (masterPreview){
    refreshEditedMaster();
  }
  $('genrePresetStatus').value = '「' + name + '」をマスターに適用しました。';
}

var MAX_CUSTOM_GENRE_PRESETS = 64;

function bindGenrePresets(){
  var status = /** @type {HTMLOutputElement} */ ($('genrePresetStatus'));

  function bindLibrary(id, build, capture, apply, validate){
    var storageKey = 'muse-daw.' + id + '.v1';
    var select = $(id + 'Select'), remove = $(id + 'Delete'), form = $(id + 'Save');
    var input = form.querySelector('input');
    var builtins = GENRE_SETTINGS.map(genre => ({ name: genre.name, profile: build(genre) }));
    var custom = [];
    var loadFailed = false;
    function validProfile(profile){
      try { return validate(profile); }
      catch { return false; }
    }
    try {
      var saved = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
      if (!Array.isArray(saved)) throw new Error();
      custom = saved.filter(entry => typeof entry?.name === 'string' && entry.name.trim() &&
        entry.name.length <= 80 && validProfile(entry.profile));
    } catch {
      loadFailed = true;
      status.value = '保存済みのプリセットを読み込めませんでした。';
    }
    function sync(index){
      select.replaceChildren(...builtins.concat(custom.slice(0, MAX_CUSTOM_GENRE_PRESETS)).map(function(entry, i){
        return new Option(entry.name + (i < builtins.length ? '' : '（自作）'), i);
      }));
      select.selectedIndex = index;
      remove.disabled = index < builtins.length;
    }
    function store(next){
      try {
        if (loadFailed) throw new Error();
        localStorage.setItem(storageKey, JSON.stringify(next));
        custom = next;
        return true;
      } catch {
        status.value = 'ブラウザに保存できませんでした。';
        return false;
      }
    }
    select.onchange = () => { remove.disabled = select.selectedIndex < builtins.length; };
    $(id + 'Apply').onclick = function(){
      var entry = builtins.concat(custom)[select.selectedIndex];
      if (entry) apply(entry.profile, entry.name);
    };
    form.onsubmit = function(event){
      event.preventDefault();
      var name = input.value.trim();
      if (!name || name.length > 80){
        status.value = '名前を1〜80文字で入力してください。';
        return;
      }
      if (custom.some(entry => entry.name === name)){
        status.value = '同じ名前の設定が既にあります。';
        return;
      }
      if (custom.length >= MAX_CUSTOM_GENRE_PRESETS){
        status.value = '自作設定は最大' + MAX_CUSTOM_GENRE_PRESETS + '件まで保存できます。';
        return;
      }
      var profile = capture();
      if (!validProfile(profile)){
        status.value = '保存できる設定がありません。';
        return;
      }
      if (!store([...custom, { name, profile }])) return;
      sync(builtins.length + custom.length - 1);
      input.value = '';
      status.value = '「' + name + '」を保存しました。';
    };
    remove.onclick = function(){
      var index = select.selectedIndex - builtins.length;
      if (index < 0 || !custom[index]) return;
      var name = custom[index].name;
      if (!store(custom.filter((_, i) => i !== index))) return;
      sync(0);
      select.focus();
      status.value = '「' + name + '」を削除しました。';
    };
    sync(0);
  }

  var panel = /** @type {HTMLDetailsElement} */ ($('genrePresets'));
  function loadLibraries(){
    if (!panel.open) return;
    panel.removeEventListener('toggle', loadLibraries);
    bindLibrary('genreMix', genreMixProfile, captureGenreMix, applyGenreMix, validGenreMix);
    bindLibrary('genreMaster', genreMasterProfile, captureGenreMaster, applyGenreMaster, validGenreMaster);
  }
  panel.addEventListener('toggle', loadLibraries);
  loadLibraries();
  $('genreMasterCompare').onclick = function(){
    if (!masterBefore) return;
    masterPreview = masterPreview ? null : masterBefore;
    syncMasterComparison();
    refreshMasterAudition();
    $('genrePresetStatus').value = masterPreview ? '適用前のマスタリングを試聴中です。' : '適用後のマスタリングに戻しました。';
  };
}

/* ---------- ミックススナップショット ---------- */
var MAX_MIX_SNAPSHOTS = 64;
var MIX_FADERS = ['vol', 'pan', 'mute', 'solo'];
var MIX_TRACK_FIELDS = [...MIX_FADERS, ...SEND_KEYS, 'eq', 'quality', 'automation', 'sidechain', 'trackCompressor'];
var MIX_MASTER_FIELDS = [
  'master', 'quality', 'automationEnabled', 'delayEnabled', 'delayDivision', 'delayMix',
  'delayTime', 'delayFeedback', 'delayCutoff', 'reverbPreset', 'reverbMix', 'reverbEnabled',
  'compressor', 'mastering', 'limiter', 'chorus',
];

function mixFields(source, fields){
  return Object.fromEntries(fields.filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]]));
}

function captureMix(name){
  return structuredClone({
    name: name,
    master: mixFields(state, MIX_MASTER_FIELDS),
    tracks: state.tracks.map(function(track){
      var mix = { type: track.type, ...mixFields(track, MIX_TRACK_FIELDS) };
      if (track.type === 'drum') mix.parts = track.parts.map(part => mixFields(part, MIX_FADERS));
      return mix;
    }),
  });
}

function validateMixSnapshots(project){
  var snapshots = project.mixSnapshots === undefined ? [] : project.mixSnapshots;
  var slots = project.mixAB === undefined ? { A: null, B: null } : project.mixAB;
  if (!Array.isArray(snapshots) || snapshots.length > MAX_MIX_SNAPSHOTS ||
      !slots || !['A', 'B'].every(function(slot){
        return slots[slot] === null || (Number.isInteger(slots[slot]) && slots[slot] >= 0 && slots[slot] < snapshots.length);
      })){
    throw new Error('ミックススナップショット一覧またはA/Bの割り当てが不正です。');
  }
  snapshots.forEach(function(snapshot){
    var master = snapshot?.master;
    if (typeof snapshot?.name !== 'string' || !snapshot.name.trim() || snapshot.name.length > 80 ||
        !master || !MIX_MASTER_FIELDS.every(key => Object.hasOwn(master, key)) ||
        !validQuality(master.quality) || typeof master.automationEnabled !== 'boolean' ||
        !Array.isArray(project.tracks) || !Array.isArray(snapshot.tracks) ||
        snapshot.tracks.length !== project.tracks.length){
      throw new Error('ミックススナップショットの形式が不正です。');
    }
    validateMasterMix(master);
    snapshot.tracks.forEach(function(mix, index){
      if (mix === null) return;
      var type = project.tracks[index]?.type;
      if (!validMixer(mix) || mix.type !== type || !mix.quality ||
          !validQuality(mix.quality, type === 'synth' || type === 'bass') ||
          !validTrackCompressor(mix.trackCompressor) || !validEq(mix.eq) ||
          !Array.isArray(mix.eq.bands) || !validAutomation(mix.automation) ||
          !SEND_KEYS.every(key => inRange(mix[key], 0, 1)) ||
          !validSidechain(mix.sidechain, project.tracks, index) ||
          (type === 'drum' && (!Array.isArray(mix.parts) || mix.parts.length !== DRUMS.length ||
            !mix.parts.every(validMixer)))){
        throw new Error('ミックススナップショットのトラック設定が不正です。');
      }
    });
  });
}

function applyMix(snapshot){
  var mix = structuredClone(snapshot);
  masterBefore = null;
  masterPreview = null;
  Object.assign(state, mixFields(mix.master, MIX_MASTER_FIELDS));
  mix.tracks.forEach(function(saved, index){
    if (!saved) return;
    var track = state.tracks[index];
    delete track.sidechain;
    Object.assign(track, mixFields(saved, MIX_TRACK_FIELDS));
    track.trackCompressor = { ...DEFAULT_TRACK_COMPRESSOR, ...saved.trackCompressor };
    if (track.type === 'drum'){
      track.parts.forEach(function(part, partIndex){
        Object.assign(part, mixFields(saved.parts[partIndex], MIX_FADERS));
        if (!track.frozen) syncTrackInput(part);
        Object.values(mixToggleControls.get(part) ?? {}).forEach(sync => sync());
      });
    }
    var view = trackViews.get(track);
    view.syncEq();
    view.syncQuality();
    view.syncCompressor();
    Object.values(mixToggleControls.get(track) ?? {}).forEach(sync => sync());
  });

  automationWriting = false;
  automationWriteValues = new WeakMap();
  refreshAutomation();
  state.tracks.forEach(function(track){
    syncSourceControls(track);
    if (track.type === 'drum') track.parts.forEach(syncSourceControls);
    SEND_KEYS.forEach(key => syncSendControl(track, key));
    graph?.updateFrozenFader(track);
  });
  syncAutomationControls();
  syncMasterFaders();
  syncMasterQualityControls();
  syncMasterFxControls();
  syncSpatialFxControls();
  refreshMasterAudition(false);
  syncDuckControls();
  syncPerformanceGates();
  if (graph){
    graph.resetDuck();
    var soloActive = anySolo();
    var isMuted = track => !trackAudible(track, soloActive);
    stopSamples(isMuted);
    var liveMidiTrack = midiTrack();
    if (liveMidiTrack && isMuted(liveMidiTrack)) releaseMidiNotes();
    state.tracks.forEach(function(track){
      var audible = !isMuted(track);
      if (track.frozen){
        var playback = liveFrozenPlayback.get(track);
        if (playback){
          var gain = graph.frozenInput(track).gain;
          gain.cancelScheduledValues(ctx.currentTime);
          gain.setValueAtTime(Number(audible), ctx.currentTime);
          playback.audible = audible;
        }
        return;
      }
      var sources = track.type === 'drum' ? track.parts : [track];
      var partSolo = hasPartSolo(track);
      sources.forEach(function(source){
        if (audible && (source === track || partAudible(source, partSolo))) return;
        var destination = graph.inputs.get(source).gain;
        sequenceBuses.get(destination)?.disconnect();
        sequenceBuses.delete(destination);
      });
    });
  }
  setStatus('ミックス「' + mix.name + '」を適用しました。');
}

function syncMixSnapshots(){
  var buttons = state.mixSnapshots.map(function(snapshot, index){
    var row = document.createElement('li');
    var recall = document.createElement('button');
    recall.type = 'button';
    recall.textContent = snapshot.name;
    recall.onclick = trackEdit(function(){ applyMix(snapshot); });
    var remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '削除';
    remove.setAttribute('aria-label', snapshot.name + 'を削除');
    remove.onclick = trackEdit(function(){
      state.mixSnapshots.splice(index, 1);
      ['A', 'B'].forEach(function(slot){
        var selected = state.mixAB[slot];
        if (selected === index) state.mixAB[slot] = null;
        else if (selected > index) state.mixAB[slot]--;
      });
      syncMixSnapshots();
      $('mixSnapshotName').focus();
    });
    row.append(recall, ' ', remove);
    return row;
  });
  $('mixSnapshotList').replaceChildren(...buttons);
  ['A', 'B'].forEach(function(slot){
    var select = $('mixSnapshot' + slot);
    select.replaceChildren(new Option('未割り当て', ''),
      ...state.mixSnapshots.map((snapshot, index) => new Option(snapshot.name, index)));
    select.value = state.mixAB[slot] ?? '';
    $('btnMix' + slot).disabled = state.mixAB[slot] === null;
  });
}

function bindMixSnapshots(){
  var name = $('mixSnapshotName');
  name.oninput = function(){ name.setCustomValidity(''); };
  $('mixSnapshotForm').onsubmit = function(event){
    event.preventDefault();
    var label = name.value.trim();
    if (!label){
      name.setCustomValidity('名前を入力してください。');
      name.reportValidity();
      return;
    }
    if (state.mixSnapshots.length >= MAX_MIX_SNAPSHOTS){
      setStatus('保存できるスナップショットは' + MAX_MIX_SNAPSHOTS + '件までです。');
      return;
    }
    editProject(function(){
      var index = state.mixSnapshots.push(captureMix(label)) - 1;
      if (state.mixAB.A === null) state.mixAB.A = index;
      else if (state.mixAB.B === null) state.mixAB.B = index;
      name.value = '';
      syncMixSnapshots();
      setStatus('ミックス「' + label + '」を保存しました。');
    });
  };
  ['A', 'B'].forEach(function(slot){
    var select = $('mixSnapshot' + slot);
    select.onchange = trackEdit(function(){
      state.mixAB[slot] = select.value === '' ? null : Number(select.value);
      $('btnMix' + slot).disabled = state.mixAB[slot] === null;
    });
    $('btnMix' + slot).onclick = trackEdit(function(){
      applyMix(state.mixSnapshots[state.mixAB[slot]]);
    });
  });
}

/* ---------- 編集履歴 ---------- */
var HISTORY_LIMIT = 50;
var undoStack = [], redoStack = [];
var pendingRange = null;

function historyJson(project){
  // 音声データは変更されないため、履歴では参照を共有する。
  return JSON.stringify(project, function(key, value){
    return ['sample', 'frozen', 'drumKit', 'drumKits'].includes(key) ? undefined : value;
  });
}

function syncHistoryControls(){
  $('btnUndo').disabled = !undoStack.length && !pendingRange;
  $('btnRedo').disabled = !redoStack.length || !!pendingRange;
}

function historySnapshot(includeProjectDetails = false){
  return {
    ...(includeProjectDetails && { details: { name: $('projectName').value, shortcuts: { ...shortcutOverrides } } }),
    project: projectSnapshot(),
    plugins: new Map(loadedPlugins),
    comparison: aiComparison && { ...aiComparison, track: state.tracks.indexOf(aiComparison.track) }
  };
}

var HISTORY_SHARED_FIELDS = new Set(['sample', 'frozen', 'drumKit', 'drumKits']);

function recordEdit(entry){
  var comparison = entry.comparison;
  var sameComparison = comparison ? aiComparison && comparison.notes === aiComparison.notes :
    !aiComparison;
  var samePlugins = entry.plugins.size === loadedPlugins.size &&
    [...entry.plugins].every(([id, plugin]) => loadedPlugins.get(id) === plugin);
  var sameDetails = !entry.details || (entry.details.name === $('projectName').value &&
    sameSnapshotData(entry.details.shortcuts, shortcutOverrides));
  // Compare synchronously against live nested values. Only the undo entry owns a copy.
  if (sameDetails && sameComparison && samePlugins &&
      sameSnapshotData(entry.project, projectSnapshot(state, value => value), HISTORY_SHARED_FIELDS)) return;
  undoStack.push(entry);
  if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
  redoStack.length = 0;
}

function finishRangeEdit(){
  if (!pendingRange) return;
  var before = pendingRange.before;
  pendingRange = null;
  recordEdit(before);
  syncHistoryControls();
}

function editProject(edit, includeProjectDetails = false){
  finishRangeEdit();
  var before = historySnapshot(includeProjectDetails);
  try { edit(); }
  finally {
    if (aiComparison && (!state.tracks.includes(aiComparison.track) || aiComparison.track.frozen ||
        aiComparison.end > state.stepCount * TICKS_PER_STEP)) aiComparison = null;
    if (before.comparison || aiComparison) syncAiComparison();
    recordEdit(before);
    syncHistoryControls();
  }
}

function trackEdit(edit){
  return function(){
    editProject(edit.bind(this));
  };
}

function bindRange(input, update){
  input.oninput = function(){
    if (!pendingRange || pendingRange.input !== input){
      finishRangeEdit();
      pendingRange = { input: input, before: historySnapshot() };
      syncHistoryControls();
    }
    update.call(input);
  };
  input.onchange = input.onblur = finishRangeEdit;
}

function restoreHistory(from, to, message){
  finishTakeRecording();
  finishRangeEdit();
  if (!from.length) return;
  ++projectLoadRequest;
  var trackIndex = state.tracks.indexOf(shortcutTrack);
  var eqIndex = state.tracks.indexOf(activeEqView?.track);
  var grooveIndex = state.tracks.indexOf(grooveTrack);
  var openTrackInserts = state.tracks.map(track => trackViews.get(track).section.querySelector('.track-inserts').open);
  var openTakeEditors = state.tracks.map(track => trackViews.get(track).takeEditor?.editor.open);
  var openMidiLanes = state.tracks.map(function(track){
    var lane = trackViews.get(track).midiLane;
    return lane?.editor.open ? { type: track.type, controller: lane.controller.value } : null;
  });
  var openScores = state.tracks.map(function(track){
    return trackViews.get(track).score?.editor.hidden === false ? track.type : null;
  });
  var focusScore = document.activeElement.matches('.score-sheet canvas');
  var focusGrid = document.activeElement.matches('.cell');
  var cursor = selectionCursor;
  var trackType = shortcutTrack?.type;
  var entry = from.pop();
  to.push(historySnapshot(Boolean(entry.details)));
  applyProject(entry.project, entry.plugins);
  if (entry.details){
    $('projectName').value = entry.details.name;
    restoreProjectShortcuts(entry.details);
  }
  state.tracks.forEach(function(track, index){
    if (openTakeEditors[index] && supportsTakes(track)) trackViews.get(track).takeEditor.editor.open = true;
    if (openTrackInserts[index]) trackViews.get(track).section.querySelector('.track-inserts').open = true;
    if (openScores[index] === track.type){
      var score = trackViews.get(track).score;
      score.switchEditor(true);
      if (focusScore && index === trackIndex) score.editor.querySelector('canvas').focus({ preventScroll: true });
    }
  });
  openMidiLanes.forEach(function(saved, index){
    var track = state.tracks[index];
    if (!saved || track?.type !== saved.type) return;
    var lane = trackViews.get(track).midiLane;
    lane.controller.value = saved.controller;
    lane.editor.open = true;
    lane.sync();
  });
  if (entry.comparison){
    aiComparison = { ...entry.comparison, track: state.tracks[entry.comparison.track] };
    syncAiComparison();
  }
  grooveTrack = state.tracks[grooveIndex] ?? null;
  syncGrooveTracks();
  var eqTrack = state.tracks[eqIndex];
  if (eqTrack) trackViews.get(eqTrack).section.querySelector('.track-eq').open = true;
  var track = state.tracks[trackIndex];
  if (track && track.type === trackType && !trackFolder(track)?.collapsed){
    setShortcutTrack(track);
    if (focusGrid && cursor){
      selectionAnchor = selectionCursor = cursor;
      clampSelection();
      selectionCell().focus();
      paintSelection();
    }
  }
  syncHistoryControls();
  setStatus(message);
}

/* ---------- プロジェクトのバージョン履歴 ---------- */
var PROJECT_BACKUP_INTERVAL = 5 * 60 * 1000;
var PROJECT_VERSION_LIMIT = 10;
var PROJECT_VERSION_LABELS = {
  auto: '自動バックアップ',
  manual: '手動保存',
  beforeRestore: '復元前のバックアップ',
};
var lastProjectCheckpoint, pendingProjectCheckpoint;

function captureProjectVersion(){
  return { name: $('projectName').value.trim(), project: serializeProject() };
}

function sameSnapshotData(a, b, sharedFields){
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b) || (Array.isArray(a) && a.length !== b.length)) return false;
  var keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(function(key){
    return Object.hasOwn(b, key) && (sharedFields?.has(key) ? a[key] === b[key] :
      sameSnapshotData(a[key], b[key], sharedFields));
  });
}

function sameProjectVersion(a, b){
  if (!b || a.name !== b.name) return false;
  var { savedAt: aTime, ...aProject } = a.project;
  var { savedAt: bTime, ...bProject } = b.project;
  return sameSnapshotData(aProject, bProject);
}

function trackVersionNoteCount(track){
  if (track.type === 'drum'){
    return track.parts.reduce((count, part) =>
      count + part.steps.filter(Boolean).length + part.fractionalHits.length, 0);
  }
  if (track.type === 'sample') return Object.keys(track.hits).length;
  return track.notes.length;
}

function pruneProjectVersions(versions, group){
  var request = versions.index('retention').openKeyCursor(IDBKeyRange.only(group), 'prev');
  var skipRetained = true;
  request.onsuccess = function(){
    var cursor = request.result;
    if (!cursor) return;
    if (skipRetained){
      skipRetained = false;
      cursor.advance(PROJECT_VERSION_LIMIT);
    } else {
      versions.delete(cursor.primaryKey);
      cursor.continue();
    }
  };
}

async function storeProjectVersion(version, kind, leavingPage){
  var { name, project } = version;
  var group = kind === 'manual' ? 'manual' : 'backup';
  var savedAt = project.savedAt;
  var db = openedProjectDatabase ?? await openProjectDatabase();
  return new Promise(function(resolve, reject){
    var stores = kind === 'manual' ? ['versions', 'projects'] : ['versions'];
    var transaction = db.transaction(stores, 'readwrite');
    var versions = transaction.objectStore('versions');
    transaction.oncomplete = resolve;
    transaction.onabort = function(){ reject(transaction.error); };
    versions.add({
      name, project, savedAt, kind, group,
      trackCount: project.tracks.length,
      noteCount: project.tracks.reduce((count, track) => count + trackVersionNoteCount(track), 0),
    });
    if (kind === 'manual') transaction.objectStore('projects').put({ name, project, savedAt });

    // ページ終了時はカーソルの応答を待たず、次の一覧表示や保存時に世代を整理する。
    if (leavingPage && typeof transaction.commit === 'function') transaction.commit();
    else pruneProjectVersions(versions, group);
  });
}

async function writeProjectCheckpoint(version, kind, leavingPage = false){
  // 保存領域が開くまでに編集が進んでも、押した時点の状態を保存する。
  var checkpoint = structuredClone(version);
  pendingProjectCheckpoint = checkpoint;
  try {
    await storeProjectVersion(checkpoint, kind, leavingPage);
    lastProjectCheckpoint = checkpoint;
    $('projectBackupStatus').hidden = true;
    return checkpoint;
  } finally {
    if (pendingProjectCheckpoint === checkpoint) pendingProjectCheckpoint = null;
  }
}

function saveAutomaticBackup(leavingPage = false){
  try {
    var version = captureProjectVersion();
    if (sameProjectVersion(version, pendingProjectCheckpoint ?? lastProjectCheckpoint)) return;
    return writeProjectCheckpoint(version, 'auto', leavingPage).catch(showBackupError);
  } catch (err){
    showBackupError(err);
  }
}

function showBackupError(err){
  var status = $('projectBackupStatus');
  status.hidden = false;
  status.textContent = err?.name === 'QuotaExceededError'
    ? '保存容量の上限に達したため、自動バックアップを作成できませんでした。'
    : '自動バックアップを作成できませんでした。' + (err?.name === 'InvalidStateError' ? err.message : '');
}

async function pruneBackupVersions(){
  var db = await openProjectDatabase();
  return new Promise(function(resolve, reject){
    var transaction = db.transaction('versions', 'readwrite');
    transaction.oncomplete = resolve;
    transaction.onabort = function(){ reject(transaction.error); };
    pruneProjectVersions(transaction.objectStore('versions'), 'backup');
  });
}

async function listProjectVersions(){
  await pruneBackupVersions();
  var db = await openProjectDatabase();
  return new Promise(function(resolve, reject){
    var entries = [];
    var transaction = db.transaction('versions');
    var request = transaction.objectStore('versions').index('summary').openKeyCursor(null, 'prev');
    request.onsuccess = function(){
      var cursor = request.result;
      if (!cursor) return;
      var [savedAt, kind, name, trackCount, noteCount] = cursor.key;
      entries.push({ id: cursor.primaryKey, savedAt, kind, name, trackCount, noteCount });
      cursor.continue();
    };
    transaction.oncomplete = function(){
      entries.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.id - a.id);
      resolve(entries);
    };
    transaction.onabort = function(){ reject(transaction.error); };
  });
}

function projectVersionDate(savedAt){
  return new Date(savedAt).toLocaleString('ja-JP');
}

function projectVersionName(name){
  return name || '名前のないプロジェクト';
}

function projectVersionCounts(tracks, notes){
  return 'トラック ' + tracks + '／ノート・ヒット ' + notes;
}

function bindProjectVersions(){
  var dialog = $('projectHistoryDialog');
  var status = $('projectHistoryStatus');
  var list = $('projectVersions');
  var preview = $('projectVersionPreview');
  var restore = $('btnRestoreProjectVersion');
  var close = $('btnCloseProjectHistory');
  var selected;

  function setBusy(busy){
    list.inert = busy;
    restore.disabled = close.disabled = busy;
    dialog.setAttribute('aria-busy', String(busy));
  }

  function clearPreview(){
    selected = null;
    preview.hidden = true;
  }

  async function readVersion(id){
    var version = await projectStorage('readonly', store => store.get(id), 'versions');
    if (!version) throw new Error('バージョンが見つかりません。');
    return version;
  }

  async function showPreview(id){
    clearPreview();
    setBusy(true);
    status.textContent = 'バージョンを読み込んでいます…';
    try {
      var version = await readVersion(id);
      var tracks = version.project.tracks.map(function(track){
        var li = document.createElement('li');
        li.textContent = track.name + '（' + TRACK_NAMES[track.type] + '）／ ノート・ヒット ' + trackVersionNoteCount(track);
        return li;
      });
      $('projectVersionName').textContent = projectVersionName(version.name);
      $('projectVersionInfo').textContent = PROJECT_VERSION_LABELS[version.kind] + ' ／ ' +
        projectVersionDate(version.savedAt) + ' ／ ' + version.project.bpm + ' BPM ／ ' +
        version.project.stepCount + ' ステップ';
      $('projectVersionTracks').replaceChildren(...tracks);
      selected = id;
      preview.hidden = false;
      status.textContent = '';
    } catch (err){
      status.textContent = 'バージョンを読み込めませんでした。' + err.message;
    } finally {
      setBusy(false);
      if (selected !== null) $('projectVersionName').focus();
    }
  }

  async function deleteVersion(entry){
    if (!confirm(projectVersionName(entry.name) + '（' + projectVersionDate(entry.savedAt) + '）を削除しますか？')) return;
    setBusy(true);
    try {
      await projectStorage('readwrite', store => store.delete(entry.id), 'versions');
      if (selected === entry.id) clearPreview();
      await renderVersions();
      status.textContent = 'バージョンを削除しました。' + status.textContent;
    } catch (err){
      status.textContent = 'バージョンを削除できませんでした。';
    } finally {
      setBusy(false);
      close.focus();
    }
  }

  async function renderVersions(){
    var entries = await listProjectVersions();
    var rows = entries.map(function(entry){
      var li = document.createElement('li');
      var label = document.createElement('strong');
      label.textContent = projectVersionName(entry.name) + ' ／ ' + PROJECT_VERSION_LABELS[entry.kind];
      var details = document.createElement('div');
      var time = document.createElement('time');
      time.dateTime = entry.savedAt;
      time.textContent = projectVersionDate(entry.savedAt);
      details.append(time, ' ／ ' + projectVersionCounts(entry.trackCount, entry.noteCount));
      var actions = document.createElement('div');
      actions.className = 'row';
      var view = document.createElement('button');
      view.textContent = '内容を確認';
      view.onclick = function(){ showPreview(entry.id); };
      var remove = document.createElement('button');
      remove.className = 'danger';
      remove.textContent = '削除';
      remove.onclick = function(){ deleteVersion(entry); };
      actions.append(view, remove);
      li.append(label, details, actions);
      return li;
    });
    list.replaceChildren(...rows);
    status.textContent = rows.length ? '' : '保存されたバージョンはまだありません。';
  }

  restore.onclick = async function(){
    setBusy(true);
    status.textContent = '復元の準備をしています…';
    var request = ++projectLoadRequest;
    try {
      var version = await readVersion(selected);
      await prepareStoredProject(version.project);
      if (request !== projectLoadRequest) throw new Error('編集中のプロジェクトが切り替わりました。');
      finishTakeRecording();
      var current;
      try {
        current = await writeProjectCheckpoint(captureProjectVersion(), 'beforeRestore');
      } catch (err){
        throw new Error('現在の状態をバックアップできませんでした。');
      }
      if (request !== projectLoadRequest || !sameProjectVersion(captureProjectVersion(), current)){
        throw new Error('復元の準備中に編集内容が変わりました。');
      }
      if (playing) stopPlay();
      editProject(function(){
        applyProject(version.project, new Map());
        $('projectName').value = version.name;
        restoreProjectShortcuts(version.project);
      }, true);
      resetReferenceForProject();
      saveAutomaticBackup();
      dialog.close();
      $('projectFileStatus').textContent = '「' + projectVersionName(version.name) + '」を復元しました。';
    } catch (err){
      status.textContent = 'バージョンを復元できませんでした。' + err.message;
    } finally {
      setBusy(false);
      if (dialog.open) restore.focus();
      else $('btnProjectHistory').focus();
    }
  };

  $('btnProjectHistory').onclick = async function(){
    list.replaceChildren();
    clearPreview();
    status.textContent = 'バージョン履歴を読み込んでいます…';
    dialog.showModal();
    setBusy(true);
    try {
      await renderVersions();
    } catch (err){
      status.textContent = 'バージョン履歴を読み込めませんでした。' + (err.name === 'InvalidStateError' ? err.message : '');
    } finally {
      setBusy(false);
      close.focus();
    }
  };
  // 読み込み先の操作中にダイアログを閉じてしまうのを防ぐ。
  dialog.oncancel = function(event){ if (close.disabled) event.preventDefault(); };

  lastProjectCheckpoint = captureProjectVersion();
  pruneBackupVersions().catch(showBackupError);
  setInterval(saveAutomaticBackup, PROJECT_BACKUP_INTERVAL);
  document.addEventListener('visibilitychange', function(){
    if (document.visibilityState === 'hidden') saveAutomaticBackup(true);
  });
  window.addEventListener('pagehide', function(){ saveAutomaticBackup(true); });
}

async function prepareStoredProject(project){
  validateAudioRecording(project);
  validateLyrics(project.lyrics);
  validateProjectComments(project.comments);
  validateVideoProject(project);
  validateProjectPlugins(project);
  validateProjectShortcuts(project.shortcuts);
  validateMixSnapshots(project);
  validateTrackFolders(project);
  validateChordTrack(project, project.stepCount ?? DEFAULT_STEPS);
  validateTempoMap(project.tempoMap, project.stepCount ?? DEFAULT_STEPS);
  project.tracks?.forEach(function(track){
    validateBassGeneration(track);
    validateMidiEffects(track);
    validateTrackInserts(track.inserts);
    if (track.type === 'sample') validatePitchCorrection(track.pitchCorrection);
    validateTrackCompressor(track.trackCompressor);
    validateTrackTakes(track);
  });
  await prepareProjectAudio(project);
}

async function renderProjectList(){
  var ul = $('projectList');
  var entries;
  try {
    entries = await listSavedProjects();
  } catch (err){
    $('projectFileStatus').textContent = 'ブラウザの保存領域を開けませんでした。';
    return;
  }
  ul.replaceChildren();
  if (!entries.length){
    var li = document.createElement('li');
    li.innerHTML = '<span style="color:var(--muted)">保存されたプロジェクトはまだありません。</span>';
    ul.appendChild(li);
    return;
  }
  entries.forEach(function([name, savedAt]){
    var li = document.createElement('li');
    var nm = document.createElement('span'); nm.className = 'pname'; nm.textContent = name;
    var dt = document.createElement('span'); dt.className = 'pdate';
    dt.textContent = savedAt ? new Date(savedAt).toLocaleString('ja-JP') : '';
    var loadBtn = document.createElement('button');
    loadBtn.className = 'small load-project'; loadBtn.textContent = '読み込む';
    loadBtn.dataset.projectName = name;
    loadBtn.onclick = async function(){
      var request = ++projectLoadRequest;
      try {
        var record = await projectStorage('readonly', function(store){ return store.get(name); });
        if (!record) throw new Error('保存データが見つかりません。');
        await prepareStoredProject(record.project);
        if (request !== projectLoadRequest) return;
        saveAutomaticBackup();
        editProject(function(){ applyProject(record.project, new Map()); });
        resetReferenceForProject();
        $('projectName').value = name;
        setStatus('「' + name + '」を読み込みました。');
        restoreProjectShortcuts(record.project);
      } catch (err){
        if (request === projectLoadRequest) setStatus('プロジェクトを読み込めませんでした。' + err.message);
      }
    };
    var delBtn = document.createElement('button');
    delBtn.className = 'small danger'; delBtn.textContent = '削除';
    delBtn.onclick = async function(){
      if (!confirm('「' + name + '」を削除しますか？')) return;
      try {
        await projectStorage('readwrite', function(store){ return store.delete(name); });
        await renderProjectList();
        setStatus('「' + name + '」を削除しました。');
      } catch (err){
        setStatus('プロジェクトを削除できませんでした。');
      }
    };
    li.appendChild(nm); li.appendChild(dt); li.appendChild(loadBtn); li.appendChild(delBtn);
    ul.appendChild(li);
  });
}

/* ---------- プロジェクトのJSON入出力 ---------- */
function validateTrackInserts(inserts){
  if (inserts === undefined) return;
  if (!inserts || typeof inserts !== 'object' || Array.isArray(inserts) ||
      Object.keys(inserts).length !== Object.keys(TRACK_INSERTS).length){
    throw new Error('トラックエフェクトの設定が不正です。');
  }
  Object.entries(TRACK_INSERTS).forEach(function([key, effect]){
    var values = inserts[key];
    if (!values || typeof values.enabled !== 'boolean' ||
        Object.keys(values).length !== Object.keys(effect.controls).length + 1){
      throw new Error(effect.label + 'の設定が不正です。');
    }
    Object.entries(effect.controls).forEach(function([param, [label, , min, max, step]]){
      var steps = Number.isFinite(values[param]) ? (values[param] - min) / step : NaN;
      if (!inRange(values[param], min, max) || Math.abs(steps - Math.round(steps)) > 1e-8){
        throw new Error(effect.label + 'の' + label + 'が不正です。');
      }
    });
  });
}
function validateTrackCompressor(settings){
  if (!validTrackCompressor(settings)) throw new Error('トラックのコンプ設定が不正です。');
}
function validMastering(settings){
  function validFields(values, fields){
    return values && fields.every(([key, , min, max]) => inRange(values[key], min, max));
  }
  var multiband = settings?.multiband;
  var maximizer = settings?.maximizer;
  return (settings?.targetLufs === undefined || inRange(settings.targetLufs, -36, -5)) &&
    (settings?.applyToStems === undefined || typeof settings.applyToStems === 'boolean') &&
    validFields(multiband, CROSSOVER_FIELDS) && typeof multiband.enabled === 'boolean' &&
    multiband.lowHz < multiband.highHz && Array.isArray(multiband.bands) &&
    multiband.bands.length === MASTER_BANDS.length &&
    multiband.bands.every(band => validFields(band, BAND_FIELDS)) &&
    validFields(maximizer, MAXIMIZER_FIELDS) && typeof maximizer.enabled === 'boolean';
}

function validSidechain(duck, tracks, index){
  return duck === undefined || (duck && typeof duck.enabled === 'boolean' &&
    Number.isInteger(duck.trigger) && duck.trigger !== index && isDuckTrigger(tracks[duck.trigger]) &&
    Number.isInteger(duck.depth) && inRange(duck.depth, 0, 100) &&
    Number.isInteger(duck.release) && inRange(duck.release, 20, 1000));
}

function validMixer(track){
  return track && inRange(track.vol, 0, 1) && inRange(track.pan, -1, 1) &&
    typeof track.mute === 'boolean' && typeof track.solo === 'boolean';
}
function validVelocities(velocities, keys){
  if (velocities === undefined) return true;
  if (!velocities || typeof velocities !== 'object' || Array.isArray(velocities)) return false;
  var allowed = new Set(keys.map(String));
  return Object.entries(velocities).every(function(entry){
    return allowed.has(entry[0]) && Number.isInteger(entry[1]) && inRange(entry[1], 1, MAX_VELOCITY);
  });
}
function validNotes(notes, minMidi, maxMidi, storedPositions, allowFractional){
  return Array.isArray(notes) && notes.every(function(note){
    if (typeof note !== 'string') return false;
    var parts = note.split(':').map(Number);
    var midi = parts[0], position = parts[1];
    return parts.length === 2 && note === parts.join(':') &&
      Number.isInteger(midi) && inRange(midi, minMidi, maxMidi) &&
      (allowFractional || Number.isInteger(position)) && position >= 0 && position < storedPositions;
  });
}
function validLoop(loop, steps){
  return loop && Number.isInteger(loop.start) && Number.isInteger(loop.end) &&
    loop.start >= 0 && loop.start <= loop.end && loop.end < steps;
}

function validMidiAutomation(track){
  var lanes = track.midiAutomation;
  return supportsMidiLanes(track) && lanes && typeof lanes === 'object' && !Array.isArray(lanes) &&
    Object.entries(lanes).every(function([key, lane]){
      return Object.hasOwn(MIDI_LANES, key) && lane &&
        typeof lane.interpolation === 'string' && Object.hasOwn(MIDI_INTERPOLATIONS, lane.interpolation) &&
        Array.isArray(lane.points) && lane.points.length > 0 && lane.points.length <= 262144 &&
        lane.points.every(function(point, index){
          return point && point.tick >= 0 && point.tick < MAX_TICKS && (!index || lane.points[index - 1].tick < point.tick) &&
            Number.isInteger(point.value) && inRange(point.value, 0, MIDI_LANES[key].max);
        });
    });
}

function validAutomation(curves){
  return curves && typeof curves === 'object' && !Array.isArray(curves) &&
    Object.entries(curves).every(function([key, points]){
      return AUTOMATION_KEYS.includes(key) && Array.isArray(points) &&
        points.length > 0 && points.length <= MAX_TICKS &&
        points.every(function(point, index){
          return point && Number.isInteger(point.tick) && inRange(point.tick, 0, MAX_TICKS - 1) &&
            (index === 0 || points[index - 1].tick < point.tick) &&
            inRange(point.value, automationMinimum(key), 1) &&
            (point.interpolation === undefined || ['linear', 'bezier'].includes(point.interpolation)) &&
            (point.handles === undefined ? point.interpolation !== 'bezier' :
              Array.isArray(point.handles) && point.handles.length === 2 &&
              point.handles.every(handle => handle && inRange(handle.time, 0, 1) &&
                inRange(handle.value, automationMinimum(key), 1)) &&
              point.handles[0].time <= point.handles[1].time);
        });
    });
}

function validHumanize(value){
  return value === undefined || (value && typeof value.enabled === 'boolean' &&
    Object.hasOwn(HUMANIZE_PRESETS, value.preset) && Number.isInteger(value.amount) &&
    inRange(value.amount, 0, 100));
}

function validGroove(owner){
  return (owner.swing === undefined || inRange(owner.swing, 0, 0.5)) && validHumanize(owner.humanize);
}

function validGrooveTemplates(templates){
  return templates === undefined || (Array.isArray(templates) && templates.every(function(template){
    return template && typeof template.name === 'string' && template.name.trim() &&
      template.name.length <= 80 && Array.isArray(template.offsets) &&
      inRange(template.offsets.length, 1, MAX_STEPS) &&
      template.offsets.some(function(offset){ return offset !== null; }) &&
      template.offsets.every(function(offset){
        return offset === null || inRange(offset, -TICKS_PER_STEP / 2, TICKS_PER_STEP / 2);
      });
  }));
}

function validGrooveSettings(settings, templates){
  return settings === undefined || (settings && typeof settings.enabled === 'boolean' &&
    Number.isInteger(settings.amount) && inRange(settings.amount, 0, 100) &&
    !!findGrooveTemplate(templates, settings.template));
}

function validMidiTimeline(points, validPoint){
  return points === undefined || (Array.isArray(points) && points[0]?.tick === 0 &&
    points.every((point, index) => point && Number.isFinite(point.tick) &&
      point.tick >= 0 && point.tick < MAX_TICKS && (!index || points[index - 1].tick < point.tick) && validPoint(point)));
}

function validNoteLengths(track){
  var lengths = track.noteLengths;
  if (lengths === undefined) return true;
  if (!Array.isArray(track.notes) || !lengths || typeof lengths !== 'object' || Array.isArray(lengths)) return false;
  var keys = new Set(track.notes);
  return Object.entries(lengths).every(([key, length]) => keys.has(key) && inRange(length, 0.025, MAX_TICKS));
}

function validateMasterMix(project){
  if (!inRange(project.master, 0, 1) ||
      (project.delayMix !== undefined && !inRange(project.delayMix, 0, 1)) ||
      (project.delayTime !== undefined && !inRange(project.delayTime, 0.05, 0.8)) ||
      (project.delayFeedback !== undefined && !inRange(project.delayFeedback, 0, MAX_DELAY_FEEDBACK)) ||
      (project.delayEnabled !== undefined && typeof project.delayEnabled !== 'boolean') ||
      (project.delayDivision !== undefined && project.delayDivision !== 'legacy' &&
        !Object.hasOwn(DELAY_BEATS, project.delayDivision)) ||
      (project.delayCutoff !== undefined && !inRange(project.delayCutoff, 200, 16000)) ||
      (project.reverbPreset !== undefined && !Object.hasOwn(REVERB_PRESETS, project.reverbPreset)) ||
      (project.reverbMix !== undefined && !inRange(project.reverbMix, 0, 1)) ||
      (project.reverbEnabled !== undefined && typeof project.reverbEnabled !== 'boolean')){
    throw new Error('テンポ、スウィング、またはエフェクト設定が不正です。');
  }
  if (project.mastering !== undefined && !validMastering(project.mastering)){
    throw new Error('マスタリングチェーンの設定が不正です。');
  }
  var limiter = project.limiter;
  if (limiter !== undefined &&
      (!limiter || typeof limiter.enabled !== 'boolean' || !inRange(limiter.strength, 0, 100))){
    throw new Error('リミッターの設定が不正です。');
  }
  var compressor = project.compressor;
  var chorus = project.chorus;
  if ((compressor !== undefined &&
       (!compressor || typeof compressor.enabled !== 'boolean' || !inRange(compressor.strength, 0, 100))) ||
      (chorus !== undefined &&
       (!chorus || typeof chorus.enabled !== 'boolean' ||
        !inRange(chorus.depth, 0, 8) || !inRange(chorus.rate, 0.1, 5)))){
    throw new Error('コンプレッサーまたはコーラスの設定が不正です。');
  }
}

function validateChordTrack(project, steps){
  function validBars(entries, validEntry){
    return entries && typeof entries === 'object' && !Array.isArray(entries) &&
      Object.entries(entries).every(([bar, entry]) =>
        String(Number(bar)) === bar && validChordBar(Number(bar), steps) && validEntry(entry, Number(bar)));
  }
  if (project.modulationTrack !== undefined && !validBars(project.modulationTrack, validModulation)){
    throw new Error('転調トラックのキーまたは小節範囲が不正です。');
  }
  if (project.chordTrack !== undefined && !validBars(project.chordTrack, validTrackChord)){
    throw new Error('コードトラックのコードまたは小節範囲が不正です。');
  }
  if (!Array.isArray(project.tracks)) return;
  project.tracks.forEach(function(track){
    if (track?.chordTrack !== undefined &&
        (!supportsChordTrack(track) || !validBars(track.chordTrack, validTrackChord))){
      throw new Error('楽器別コードトラックのコードまたは小節範囲が不正です。');
    }
    if (track?.accompaniment === undefined) return;
    if (!['synth', 'bass'].includes(track.type) || !validBars(track.accompaniment, function(entry, bar){
      if (!entry || !ACCOMPANIMENT_STYLES.includes(entry.style) || !Array.isArray(entry.notes) ||
          entry.notes.length > 8) return false;
      var first = (bar - 1) * TICKS_PER_BAR;
      var keys = new Set();
      return entry.notes.every(function(note){
        if (note === null) return true;
        if (!note || typeof note.key !== 'string' || keys.has(note.key) ||
            !/^\d{1,3}:\d{1,3}$/.test(note.key)) return false;
        keys.add(note.key);
        var [midi, tick] = note.key.split(':').map(Number);
        return note.key === midi + ':' + tick && inRange(midi, 0, 127) &&
          inRange(tick, first, first + TICKS_PER_BAR - 1) && inRange(note.length, 0.025, first + TICKS_PER_BAR - tick);
      });
    })){
      throw new Error('自動伴奏のスタイル、ノート、または小節範囲が不正です。');
    }
  });
}

/** @param {{ folders?: unknown, tracks?: unknown }} project */
function validateTrackFolders(project){
  var folders = project.folders === undefined ? [] : project.folders;
  var ids = new Set();
  if (!Array.isArray(folders) || folders.length > MAX_TRACK_FOLDERS || !folders.every(function(folder){
    if (!folder || !Number.isSafeInteger(folder.id) || folder.id < 1 || ids.has(folder.id) ||
        typeof folder.name !== 'string' || !folder.name.trim() || folder.name.length > MAX_TRACK_NAME ||
        typeof folder.collapsed !== 'boolean' || typeof folder.mute !== 'boolean' || typeof folder.solo !== 'boolean' ||
        !inRange(folder.vol, 0, 1) || !inRange(folder.pan, -1, 1)) return false;
    ids.add(folder.id);
    return true;
  })) throw new Error('トラックフォルダの設定が不正です。');
  if (Array.isArray(project.tracks) && project.tracks.some(track =>
    track?.folderId !== undefined && !ids.has(track.folderId))){
    throw new Error('トラックの所属フォルダが不正です。');
  }
}

function parseProject(json){
  return validateProject(JSON.parse(json));
}

function validateProject(project){
  if (!project || !Number.isInteger(project.bpm) || !inRange(project.bpm, 4, 1000)){
    throw new Error('テンポの設定が不正です。');
  }
  if (project.aiComposition !== undefined && !validAiComposition(project.aiComposition)){
    throw new Error('AI作曲アシスタントのデータが不正です。');
  }
  if (project.aiPhrase !== undefined && !validAiPhraseSettings(project.aiPhrase)){
    throw new Error('AIフレーズ生成の設定が不正です。');
  }
  validateTrackFolders(project);
  validateLyrics(project.lyrics);
  validateAudioRecording(project);
  validateProjectComments(project.comments);
  validateVideoProject(project);
  validateProjectPlugins(project);
  validateProjectShortcuts(project.shortcuts);
  validateMasterMix(project);
  if (!validMidiTimeline(project.midiTempos, point => Number.isInteger(point.us) && inRange(point.us, 60000, 0xffffff)) ||
      !validMidiTimeline(project.midiMeters, point => Number.isInteger(point.numerator) &&
        inRange(point.numerator, 1, 255) && [1, 2, 4, 8, 16, 32, 64, 128].includes(point.denominator))){
    throw new Error('MIDIのテンポまたは拍子の設定が不正です。');
  }
  if (!validGroove(project)) throw new Error('スウィングまたはヒューマナイズの設定が不正です。');
  if (!validGrooveTemplates(project.grooveTemplates) || !validGrooveSettings(project.groove, project.grooveTemplates)){
    throw new Error('グルーヴテンプレートの設定が不正です。');
  }
  if (project.midiEnabled !== undefined && typeof project.midiEnabled !== 'boolean'){
    throw new Error('MIDI入力の設定が不正です。');
  }
  if (project.templateId !== undefined && !PRESETS.some(function(preset){ return preset.id === project.templateId; })){
    throw new Error('プロジェクトテンプレートの設定が不正です。');
  }
  if (!validQuality(project.quality) ||
      (project.audioFormat !== undefined && !AUDIO_FORMATS.includes(project.audioFormat)) ||
      (project.wavFormat !== undefined && !['legacy', 'pcm24'].includes(project.wavFormat))){
    throw new Error('マスター音質または書き出し形式の設定が不正です。');
  }
  var harmony = project.harmony;
  if (harmony !== undefined && (!harmony || !Number.isInteger(harmony.root) ||
      !inRange(harmony.root, 0, NOTE_NAMES.length - 1) ||
      !['off', 'major', 'minor'].includes(harmony.scale) ||
      !PROGRESSIONS.some(function(preset){ return preset.id === harmony.progression; }))){
    throw new Error('コード進行またはスケールの設定が不正です。');
  }
  var legacy = project.stepCount === undefined;
  var tickFormat = project.ticksPerStep === TICKS_PER_STEP;
  if (!legacy && !(tickFormat ? validStepCount(project.stepCount) :
      [DEFAULT_STEPS, LEGACY_MAX_STEPS].includes(project.stepCount))){
    throw new Error('ステップ数の設定が不正です。');
  }
  if ((project.ticksPerStep !== undefined && (legacy || project.ticksPerStep !== TICKS_PER_STEP)) ||
      (project.gridSnap !== undefined && !GRID_SNAP_OPTIONS.includes(project.gridSnap)) ||
      (project.loop != null && !validLoop(project.loop, legacy ? DEFAULT_STEPS : project.stepCount))){
    throw new Error('グリッドまたはループ範囲の設定が不正です。');
  }
  var steps = legacy ? DEFAULT_STEPS : project.stepCount;
  validateChordTrack(project, steps);
  var progressions = project.savedChordProgressions;
  if (progressions !== undefined && (!Array.isArray(progressions) ||
      progressions.length > MAX_SAVED_CHORD_PROGRESSIONS || !progressions.every(progression =>
        progression && validSavedChordName(progression.name) && Array.isArray(progression.chords) &&
        validChordBar(progression.chords.length, MAX_STEPS) && progression.chords.some(validChord) &&
        progression.chords.every(chord => chord === null || validChord(chord))))){
    throw new Error('自作コード進行の名前、コード、または小節数が不正です。');
  }
  validateTempoMap(project.tempoMap, steps);
  if ((project.sections !== undefined && (!Array.isArray(project.sections) ||
      !project.sections.every(function(section){ return validSection(section, steps); }))) ||
      (project.sectionLoop != null && !matchesSectionLoop(project, steps))){
    throw new Error('アレンジメントの設定が不正です。');
  }
  var storedPositions = tickFormat ? MAX_TICKS : legacy ? DEFAULT_STEPS : LEGACY_MAX_STEPS;
  var allowLegacyDrumLength = tickFormat && project.stepCount <= LEGACY_MAX_STEPS;
  var metronome = project.metronome;
  if (metronome !== undefined && (!metronome || typeof metronome.enabled !== 'boolean' ||
      typeof metronome.countIn !== 'boolean' || !inRange(metronome.volume, 0, 1))){
    throw new Error('メトロノームまたはカウントインの設定が不正です。');
  }
  if (project.automationEnabled !== undefined &&
      (!tickFormat || typeof project.automationEnabled !== 'boolean')){
    throw new Error('オートメーションの設定が不正です。');
  }
  if (project.tracks !== undefined){
    if (!tickFormat || !Array.isArray(project.tracks) || project.tracks.length > MAX_TRACKS){
      throw new Error('トラック一覧の形式が不正です。');
    }
    project.tracks.forEach(function(track, index){
      if (!track || typeof track.type !== 'string' || !Object.hasOwn(TRACK_NAMES, track.type) ||
          typeof track.name !== 'string' || !track.name.trim() || track.name.length > MAX_TRACK_NAME ||
          typeof track.mute !== 'boolean' || typeof track.solo !== 'boolean'){
        throw new Error('トラックの形式が不正です。');
      }
      if (!validSidechain(track.sidechain, project.tracks, index)){
        throw new Error('サイドチェイン設定が不正です。');
      }
      if (track.freezeFader !== undefined && (!track.frozen || !inRange(track.freezeFader, 0, 1))){
        throw new Error('フリーズ時のフェーダー値が不正です。');
      }
      if (!validGroove(track)) throw new Error('トラックのスウィングまたはヒューマナイズの設定が不正です。');
      if (!validGrooveSettings(track.groove, project.grooveTemplates)){
        throw new Error('トラックのグルーヴテンプレート設定が不正です。');
      }
      if (!validQuality(track.quality, track.type === 'synth' || track.type === 'bass')){
        throw new Error('トラックの音質設定が不正です。');
      }
      validateBassGeneration(track);
      validateMidiEffects(track);
      validateTrackInserts(track.inserts);
      validateTrackCompressor(track.trackCompressor);
      validateTrackTakes(track);
      if (track.eq !== undefined && !validEq(track.eq)){
        throw new Error('トラックの EQ 設定が不正です。');
      }
      if (SEND_KEYS.some(function(key){ return track[key] !== undefined && !inRange(track[key], 0, 1); })){
        throw new Error('トラックのセンド量が不正です。');
      }
      if (track.midiAutomation !== undefined && (!tickFormat || !validMidiAutomation(track))){
        throw new Error('MIDI CCオートメーションのカーブが不正です。');
      }
      if (track.automation !== undefined && !validAutomation(track.automation)){
        throw new Error('オートメーションのカーブが不正です。');
      }
      if (track.type === 'drum'){
        if ((track.vol !== undefined && !inRange(track.vol, 0, 1)) ||
            (track.pan !== undefined && !inRange(track.pan, -1, 1))){
          throw new Error('ドラムトラックの音量またはパンが不正です。');
        }
        if (track.drumKit !== undefined && !validDrumKit(track.drumKit)){
          throw new Error('ドラムキットの形式が不正です。');
        }
        if (track.drumGeneration !== undefined && !validDrumGeneration(track.drumGeneration)){
          throw new Error('ドラムパターンの生成条件が不正です。');
        }
        validateDrumParts(track.parts, storedPositions, tickFormat, allowLegacyDrumLength);
      } else if (track.type === 'sample'){
        validatePitchCorrection(track.pitchCorrection);
        if (!validMixer(track) || !validSampleData(track.sample) ||
            (track.sampleEdit !== undefined && !validSampleEdit(track.sampleEdit)) ||
            !track.hits || typeof track.hits !== 'object' || Array.isArray(track.hits) ||
            !Object.entries(track.hits).every(function([key, velocity]){
              var tick = Number(key);
              return String(tick) === key && tick >= 0 && tick < MAX_TICKS &&
                     Number.isInteger(velocity) && inRange(velocity, 1, MAX_VELOCITY);
            })){
          throw new Error('サンプルトラックの形式が不正です。');
        }
      } else {
        if (!validNoteLengths(track)) throw new Error('MIDIノートの長さが不正です。');
        if (track.type === 'sampler' && !validSamplerKeymap(track.keymap)){
          throw new Error('サンプラー楽器のキーマップが不正です。');
        }
        validatePitchedTrack(track, track.type, storedPositions, tickFormat);
      }
    });
  } else {
    validateDrumParts(project.drums, storedPositions, tickFormat, allowLegacyDrumLength);
    validateTrackInserts(project.synth?.inserts);
    validateTrackInserts(project.bass?.inserts);
    validateMidiEffects({ ...project.synth, type: 'synth' });
    validatePitchedTrack(project.synth, 'synth', storedPositions, tickFormat);
    if (project.bass !== undefined){
      validateBassGeneration({ ...project.bass, type: 'bass' });
      validateMidiEffects({ ...project.bass, type: 'bass' });
      validatePitchedTrack(project.bass, 'bass', storedPositions, tickFormat);
    }
  }
  if (project.scenes !== undefined && !validLauncherScenes(project.scenes, project.tracks ?? [])){
    throw new Error('クリップランチャーの構成が不正です。');
  }
  if (project.drumKits !== undefined && !validSavedDrumKits(project.drumKits)){
    throw new Error('保存されたドラムキットの形式が不正です。');
  }
  validateMixSnapshots(project);
  return project;
}

function validateDrumParts(parts, storedPositions, tickFormat, allowLegacyDrumLength){
  if (!Array.isArray(parts) || parts.length !== DRUMS.length){
    throw new Error('ドラムトラックの形式が不正です。');
  }
  DRUMS.forEach(function(drum){
    var track = parts.find(function(track){ return track && track.id === drum.id; });
    if (!validMixer(track) || !Array.isArray(track.steps) || (track.steps.length !== storedPositions &&
          !(allowLegacyDrumLength && track.steps.length === LEGACY_MAX_STEPS * TICKS_PER_STEP)) ||
        !track.steps.every(function(step){ return typeof step === 'boolean'; }) ||
        (track.fractionalHits !== undefined && (!tickFormat || !Array.isArray(track.fractionalHits) ||
          !track.fractionalHits.every(function(tick){
            return typeof tick === 'number' && tick >= 0 && tick < storedPositions && !Number.isInteger(tick);
          }) || new Set(track.fractionalHits).size !== track.fractionalHits.length))){
      throw new Error('ドラムトラックの形式が不正です。');
    }
    var positions = drumHitPositions({ steps: track.steps, fractionalHits: track.fractionalHits || [] });
    if (!validVelocities(track.velocities, positions)){
      throw new Error('ドラムのベロシティが不正です。');
    }
    if (track.stepSettings !== undefined){
      var keys = new Set(positions.map(String));
      if (!track.stepSettings || typeof track.stepSettings !== 'object' || Array.isArray(track.stepSettings) ||
          !Object.entries(track.stepSettings).every(function([key, settings]){
            return keys.has(key) && settings && Number.isInteger(settings.chance) &&
              inRange(settings.chance, 0, DEFAULT_DRUM_CHANCE) && Number.isInteger(settings.roll) &&
              inRange(settings.roll, 1, drum.id === 'hihat' ? MAX_HAT_HITS : 1);
          })){
        throw new Error('ドラムのステップ設定が不正です。');
      }
    }
  });
}

function validatePitchCorrection(settings){
  if (settings === undefined) return;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      typeof settings.enabled !== 'boolean' || !inRange(settings.strength, 0, 100) ||
      !Number.isInteger(settings.key) || !inRange(settings.key, 0, 11) ||
      !['chromatic', 'major', 'minor'].includes(settings.scale)){
    throw new Error('ピッチ補正の設定が不正です。補正の強さは0〜100%、キーはC〜B、スケールはクロマチック・メジャー・マイナーから指定してください。');
  }
}

function validSampleEdit(edit){
  return edit && inRange(edit.start, 0, MAX_SAMPLE_SECONDS) &&
    inRange(edit.end, 0, MAX_SAMPLE_SECONDS) && edit.start < edit.end &&
    inRange(edit.fadeIn, 0, MAX_SAMPLE_SECONDS) && inRange(edit.fadeOut, 0, MAX_SAMPLE_SECONDS) &&
    (edit.peakDb === null || inRange(edit.peakDb, -60, 0));
}

function validSampleData(sample){
  return sample && typeof sample.data === 'string' && sample.data.length > 0 &&
    sample.data.length <= Math.ceil(MAX_SAMPLE_BYTES / 3) * 4;
}

function validDrumKit(kit){
  return kit && typeof kit.preset === 'string' && Object.hasOwn(DRUM_KIT_PRESETS, kit.preset) && kit.samples &&
    typeof kit.samples === 'object' && !Array.isArray(kit.samples) &&
    Object.entries(kit.samples).every(function([voice, sample]){
      return DRUMS.some(function(drum){ return drum.id === voice; }) && validSampleData(sample) &&
        typeof sample.name === 'string' && sample.name.length > 0 && sample.name.length <= MAX_TRACK_NAME;
    });
}

function validSavedDrumKits(kits){
  return Array.isArray(kits) && kits.length <= MAX_DRUM_KITS && kits.every(function(entry){
    return entry && typeof entry.name === 'string' && entry.name.trim() === entry.name &&
      entry.name.length > 0 && entry.name.length <= MAX_TRACK_NAME && validDrumKit(entry.kit);
  }) && new Set(kits.map(function(entry){ return entry.name; })).size === kits.length;
}

function validSamplerKeymap(keymap){
  return Array.isArray(keymap) && keymap.length <= MAX_SAMPLER_ZONES && keymap.every(function(zone){
    return zone && typeof zone.name === 'string' && zone.name.length > 0 && zone.name.length <= MAX_TRACK_NAME &&
      Number.isInteger(zone.low) && Number.isInteger(zone.high) &&
      zone.low >= 0 && zone.low <= zone.high && zone.high <= 127 && validSampleData(zone.sample) &&
      (zone.stretch === undefined || inRange(zone.stretch, SAMPLER_STRETCH.min, SAMPLER_STRETCH.max)) &&
      (zone.pitch === undefined || (Number.isInteger(zone.pitch) && inRange(zone.pitch, SAMPLER_PITCH.min, SAMPLER_PITCH.max)));
  });
}

function validatePitchedTrack(track, type, storedPositions, tickFormat){
  var synth = type === 'synth';
  var min = tickFormat ? 0 : synth ? 24 : BASS_BASE_MIDI;
  var max = tickFormat ? 127 : synth ? 108 : BASS_BASE_MIDI + ROWS - 1;
  if (!validMixer(track) || !validNotes(track.notes, min, max, storedPositions, tickFormat) ||
      !validVelocities(track.velocities, track.notes) ||
      (track.velocityCutoff !== undefined && !inRange(track.velocityCutoff, 0, 1)) ||
      (track.velocityAttack !== undefined && !inRange(track.velocityAttack, 0, 1)) ||
      (synth && (!validWindTone(track.windTone) || !validInstrumentTone(track.instrumentTone) ||
                 (track.windTone && track.instrumentTone))) ||
      (synth && (!['sawtooth', 'square', 'triangle', 'sine'].includes(track.waveform) ||
                 ![-1, 0, 1].includes(track.octave)))){
    throw new Error(TRACK_NAMES[type] + 'トラックの形式が不正です。');
  }
}
function exportProject(){
  finishTakeRecording();
  var json = JSON.stringify(serializeProject(), null, 2);
  var url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  var link = document.createElement('a');
  var name = ($('projectName').value.trim() || 'muse-daw-project').replace(/[\\/:*?"<>|]/g, '_');
  link.href = url;
  link.download = name + '.json';
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(function(){ URL.revokeObjectURL(url); }, 5000);
  $('projectFileStatus').textContent = 'JSONをエクスポートしました。';
}
async function prepareProjectAudio(project){
  var kits = (project.drumKits ?? []).map(function(entry){ return entry.kit; });
  var decoded = new Map();
  for (var track of project.tracks || []){
    if (track.type === 'drum' && track.drumKit) kits.push(track.drumKit);
  }
  for (var kit of kits){
    for (var sample of Object.values(kit.samples)){
      if (decoded.has(sample.data)) sampleBuffers.set(sample, decoded.get(sample.data));
      else {
        await decodeSample(sample);
        decoded.set(sample.data, sampleBuffers.get(sample));
      }
    }
  }
  for (var track of project.tracks || []){
    if (track.type === 'sample'){
      await decodeSample(track.sample);
      validateAudioNoteEdits(track.pitchEdits, sampleBuffers.get(track.sample).duration);
      for (var layer of track.audioLayers ?? []){
        for (var take of layer.takes){
          await decodeSample(take.sample);
          // A recorded take can be resampled when it is loaded from storage.
          var buffer = sampleBuffers.get(take.sample);
          validateAudioNoteEdits(take.pitchEdits, Math.min(take.duration, buffer.duration + 1 / buffer.sampleRate));
        }
      }
    }
    if (track.type === 'sampler'){
      for (var zone of track.keymap){
        await decodeSample(zone.sample);
        if (!track.frozen) samplerClipBuffer(zone);
      }
    }
    if (track.frozen !== undefined) decodeFrozenAudio(track.frozen);
  }
}

async function importProject(file){
  var request = ++projectLoadRequest;
  var status = $('projectFileStatus');
  var button = $('btnProjectImport');
  button.disabled = true;
  status.textContent = 'JSONを読み込んでいます…';
  try {
    var json = await file.text();
    var project = parseProject(json);
    await prepareProjectAudio(project);
  } catch (err){
    var detail = err instanceof SyntaxError ? 'JSONの構文が不正です。' : err.message;
    status.textContent = 'インポートに失敗しました。' + detail;
    return;
  } finally {
    button.disabled = false;
  }
  if (request !== projectLoadRequest){
    status.textContent = 'JSONのインポートをキャンセルしました。';
    return;
  }
  saveAutomaticBackup();
  editProject(function(){ applyProject(project, new Map()); });
  resetReferenceForProject();
  status.textContent = 'JSONをインポートしました。';
  restoreProjectShortcuts(project);
  saveAutomaticBackup();
}

/* ---------- プロジェクト共有・コメント ---------- */
var PROJECT_COMMENT_LIMIT = 100;
var PROJECT_COMMENT_LENGTH = 1000;
var PROJECT_SHARE_HASH = '#muse-project=';
var PROJECT_SHARE_VERSION = 'v1.';
var PROJECT_SHARE_URL_LIMIT = 32768;
var PROJECT_SHARE_DATA_LIMIT = 8 * 1024 * 1024;
var PROJECT_SHARE_TOO_LONG = '共有リンクが長すぎます。JSONエクスポートを使用してください。';
var PROJECT_SHARE_INVALID = '共有プロジェクトのデータが不正です。';

function validProjectComment(text){
  return typeof text === 'string' && text.length <= PROJECT_COMMENT_LENGTH && !!text.trim();
}

function validateProjectComments(comments){
  if (comments !== undefined && (!Array.isArray(comments) || comments.length > PROJECT_COMMENT_LIMIT ||
      !comments.every(validProjectComment))){
    throw new Error('プロジェクトのコメントが不正です。');
  }
}

function renderProjectComments(){
  var list = $('projectCommentList');
  list.replaceChildren();
  list.hidden = !state.comments.length;
  $('projectCommentStatus').textContent = state.comments.length ? '' : 'コメントはまだありません。';
  state.comments.forEach(function(comment, index){
    var item = document.createElement('li');
    var text = document.createElement('span');
    text.textContent = comment;
    var remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'small danger';
    remove.textContent = '削除';
    remove.setAttribute('aria-label', (index + 1) + '件目のコメントを削除');
    remove.onclick = function(){
      editProject(function(){ state.comments.splice(index, 1); });
      renderProjectComments();
      (list.querySelectorAll('button')[index] ?? $('projectComment')).focus();
      $('projectCommentStatus').textContent = 'コメントを削除しました。';
    };
    item.append(text, remove);
    list.appendChild(item);
  });
}

async function issueProjectShareLink(){
  var button = $('btnProjectShare');
  var status = $('projectShareStatus');
  var result = $('projectShareResult');
  button.disabled = true;
  result.hidden = true;
  status.textContent = '共有リンクを作成しています…';
  try {
    finishTakeRecording();
    var project = validateProject(projectSnapshot());
    var name = $('projectName').value.trim();
    var data = new Blob([JSON.stringify({ name: name, project: project })]);
    if (data.size > PROJECT_SHARE_DATA_LIMIT) throw new Error(PROJECT_SHARE_TOO_LONG);
    var compressed = data.stream().pipeThrough(new CompressionStream('gzip'));
    var bytes = new Uint8Array(await new Response(compressed).arrayBuffer());
    var url = new URL(location.href);
    url.search = '';
    url.hash = PROJECT_SHARE_HASH + PROJECT_SHARE_VERSION;
    if (url.href.length + Math.ceil(bytes.length * 4 / 3) > PROJECT_SHARE_URL_LIMIT){
      throw new Error(PROJECT_SHARE_TOO_LONG);
    }
    url.hash += btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    $('projectShareUrl').value = url.href;
    result.hidden = false;
    status.textContent = location.protocol === 'file:'
      ? '共有リンクを発行しました。この端末の同じファイルから開けます。'
      : '発行時点のプロジェクトとコメントを含む共有リンクを作成しました。';
  } catch (err){
    status.textContent = err.message === PROJECT_SHARE_TOO_LONG ? PROJECT_SHARE_TOO_LONG :
      '共有リンクを発行できませんでした。';
  } finally {
    button.disabled = false;
  }
}

async function copyProjectShareLink(){
  var field = $('projectShareUrl');
  var status = $('projectShareStatus');
  try {
    await navigator.clipboard.writeText(field.value);
    status.textContent = '共有リンクをコピーしました。';
  } catch {
    field.focus();
    field.select();
    status.textContent = '自動コピーできませんでした。選択したリンクをコピーしてください。';
  }
}

async function decodeProjectShareData(encoded){
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error(PROJECT_SHARE_INVALID);
  var binary = atob(encoded.replaceAll('-', '+').replaceAll('_', '/'));
  var compressed = Uint8Array.from(binary, byte => byte.charCodeAt(0));
  var reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  var decoder = new TextDecoder('utf-8', { fatal: true });
  var chunks = [], size = 0;
  try {
    for (;;) {
      var { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > PROJECT_SHARE_DATA_LIMIT) throw new Error(PROJECT_SHARE_TOO_LONG);
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
  } finally {
    await reader.cancel();
  }
  return JSON.parse(chunks.join(''));
}

async function loadSharedProject(){
  var hash = location.hash;
  if (!hash.startsWith(PROJECT_SHARE_HASH)) return;
  var status = $('projectShareStatus');
  var request = ++projectLoadRequest;
  status.textContent = '共有プロジェクトを読み込んでいます…';
  try {
    if (location.href.length > PROJECT_SHARE_URL_LIMIT) throw new Error(PROJECT_SHARE_TOO_LONG);
    var prefix = PROJECT_SHARE_HASH + PROJECT_SHARE_VERSION;
    if (!hash.startsWith(prefix)) throw new Error(PROJECT_SHARE_INVALID);
    var shared = await decodeProjectShareData(hash.slice(prefix.length));
    if (typeof shared?.name !== 'string') throw new Error(PROJECT_SHARE_INVALID);
    var project = validateProject(shared.project);
    await prepareProjectAudio(project);
    if (request !== projectLoadRequest || hash !== location.hash) return;
    if (playing) stopPlay();
    saveAutomaticBackup();
    editProject(function(){ applyProject(project, new Map()); });
    resetReferenceForProject();
    $('projectName').value = shared.name;
    status.textContent = '共有プロジェクトを読み込みました。';
    setStatus(status.textContent);
  } catch (err){
    if (request !== projectLoadRequest || hash !== location.hash) return;
    status.textContent = err.message === PROJECT_SHARE_TOO_LONG ? PROJECT_SHARE_TOO_LONG : PROJECT_SHARE_INVALID;
    setStatus(status.textContent);
  }
}

function bindSectionNavigation(){
  $('sectionNav').addEventListener('click', function(event){
    // 共有プロジェクトの読み込みと再読み込みに使うURLフラグメントを保持する。
    if (!location.hash.startsWith(PROJECT_SHARE_HASH) || event.defaultPrevented ||
        event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var link = event.target.closest('a[href^="#"]');
    if (!link) return;
    var target = $(link.hash.slice(1));
    event.preventDefault();
    target.focus({ preventScroll: true });
    target.scrollIntoView();
  });
}

function bindProjectSharing(){
  $('btnProjectShare').onclick = issueProjectShareLink;
  $('btnProjectShareCopy').onclick = copyProjectShareLink;
  var input = $('projectComment');
  input.maxLength = PROJECT_COMMENT_LENGTH;
  $('projectCommentForm').onsubmit = function(event){
    event.preventDefault();
    var text = input.value.trim();
    var status = $('projectCommentStatus');
    if (!validProjectComment(text)){
      status.textContent = 'コメントは1〜' + PROJECT_COMMENT_LENGTH + '文字で入力してください。';
      return;
    }
    if (state.comments.length >= PROJECT_COMMENT_LIMIT){
      status.textContent = 'コメントは' + PROJECT_COMMENT_LIMIT + '件まで追加できます。';
      return;
    }
    editProject(function(){ state.comments.push(text); });
    input.value = '';
    renderProjectComments();
    status.textContent = 'コメントを追加しました。';
  };
  window.addEventListener('hashchange', loadSharedProject);
}

/* ---------- MIDIファイル読み込み ---------- */
function parseMidiFile(buffer){
  var data = new DataView(buffer);
  var cursor = 0, limit = data.byteLength;
  var invalid = 'MIDIファイルの形式が不正です。';
  function read(size){
    if (cursor + size > limit) throw new Error(invalid);
    var value = size === 4 ? data.getUint32(cursor) : size === 2 ? data.getUint16(cursor) : data.getUint8(cursor);
    cursor += size;
    return value;
  }
  function variable(){
    var value = 0;
    for (var i = 0; i < 4; i++){
      var byte = read(1);
      value = value * 128 + (byte & 127);
      if (byte < 128) return value;
    }
    throw new Error(invalid);
  }
  if (read(4) !== 0x4d546864) throw new Error(invalid);
  var headerSize = read(4);
  if (headerSize < 6 || 8 + headerSize > limit) throw new Error(invalid);
  var format = read(2), count = read(2), division = read(2);
  if (format > 1 || !division || division & 0x8000){
    throw new Error('拍ベースの標準MIDIファイル（形式0または1）を選んでください。');
  }
  if (!count || (format === 0 && count !== 1)) throw new Error(invalid);
  cursor = 8 + headerSize;
  var result = { groups: [], tempos: [], meters: [], end: 0 };
  var tempos = new Map(), meters = new Map();
  var decoder = new TextDecoder();
  for (var index = 0; index < count; index++){
    if (read(4) !== 0x4d54726b) throw new Error(invalid);
    var size = read(4);
    limit = cursor + size;
    if (limit > data.byteLength) throw new Error(invalid);
    var channels = new Map(), active = new Map(), name = '', absolute = 0, running = 0;
    var ended = false;
    while (cursor < limit){
      absolute += variable();
      var tick = absolute * TICKS_PER_BEAT / division;
      if (tick > MAX_TICKS){
        throw new Error('MIDIファイルがパターンの上限（' + MAX_STEPS + 'ステップ）を超えています。');
      }
      var status = read(1);
      if (status < 0x80){
        if (!running) throw new Error(invalid);
        cursor--;
        status = running;
      }
      if (status === 0xff || status === 0xf0 || status === 0xf7){
        var type = status === 0xff ? read(1) : -1;
        var length = variable(), end = cursor + length;
        if (end > limit) throw new Error(invalid);
        if (type === 0x03){
          name = decoder.decode(new Uint8Array(buffer, cursor, length)).replace(/[\u0000-\u001f\u007f]/g, '').trim();
        } else if (type === 0x51 && length === 3){
          var us = read(2) * 256 + read(1);
          if (!inRange(us, 60000, 0xffffff)) throw new Error('MIDIファイルのテンポが対応範囲外です。');
          if (tick < MAX_TICKS) tempos.set(tick, { tick, us });
        } else if (type === 0x58 && length === 4){
          var numerator = read(1), exponent = read(1);
          if (!numerator || exponent > 7) throw new Error(invalid);
          if (tick < MAX_TICKS) meters.set(tick, { tick, numerator, denominator: 2 ** exponent });
        } else if (type === 0x2f){
          if (length || end !== limit) throw new Error(invalid);
          ended = true;
        }
        cursor = end;
        if (status !== 0xff) running = 0;
        continue;
      }
      if (status >= 0xf0) throw new Error(invalid);
      running = status;
      var kind = status & 0xf0, channel = status & 15;
      var key = read(1), value = kind === 0xc0 || kind === 0xd0 ? 0 : read(1);
      if (key > 127 || value > 127) throw new Error(invalid);
      if (![0x80, 0x90, 0xb0, 0xe0].includes(kind)) continue;
      if (!channels.has(channel)) channels.set(channel, { channel, notes: [], controls: [] });
      var group = channels.get(channel);
      if (kind === 0xb0 || kind === 0xe0){
        if (tick < MAX_TICKS) group.controls.push(kind === 0xb0
          ? { key: 'cc' + key, tick, value } : { key: 'pitch', tick, value: value * 128 + key });
        continue;
      }
      var noteKey = channel * 128 + key;
      if (kind === 0x90 && value){
        if (tick >= MAX_TICKS) throw new Error(invalid);
        var note = { midi: key, tick, velocity: value, length: 0 };
        group.notes.push(note);
        if (!active.has(noteKey)) active.set(noteKey, []);
        active.get(noteKey).push(note);
      } else {
        var queue = active.get(noteKey);
        if (queue?.length) {
          var released = queue.shift();
          released.length = Math.max(1 / 40, tick - released.tick);
        }
      }
    }
    if (!ended) throw new Error(invalid);
    var trackEnd = absolute * TICKS_PER_BEAT / division;
    result.end = Math.max(result.end, trackEnd);
    channels.forEach(function(group){
      if (!group.notes.length && !group.controls.length) return;
      if (result.groups.length >= MAX_TRACKS * 4) throw new Error('MIDIトラック／チャンネル数が多すぎます。');
      group.name = name || 'MIDIトラック ' + (index + 1);
      group.track = index + 1;
      group.notes.forEach(function(note){
        note.length ||= Math.max(1 / 40, trackEnd - note.tick);
      });
      result.groups.push(group);
    });
    limit = data.byteLength;
  }
  result.tempos = [...tempos.values()].sort((a, b) => a.tick - b.tick);
  result.meters = [...meters.values()].sort((a, b) => a.tick - b.tick);
  if (!result.groups.length && !result.tempos.length && !result.meters.length){
    throw new Error('取り込めるノート、CC、テンポ、拍子がありません。');
  }
  return result;
}

function importMidiGroups(midi, destinations){
  var project = projectSnapshot();
  var groupsByTrack = new Map();
  midi.groups.forEach(function(group, index){
    var destination = destinations[index];
    if (destination === 'skip') return;
    var track;
    if (destination === 'new'){
      if (project.tracks.length >= MAX_TRACKS) throw new Error('トラック数が上限に達しました。');
      var instrument = createTrack('synth');
      instrument.swing = 0;
      instrument.name = (group.name + ' / Ch ' + (group.channel + 1)).slice(0, MAX_TRACK_NAME);
      track = { ...instrument, ...pitchedSnapshot(instrument) };
      project.tracks.push(track);
      project.mixSnapshots.forEach(snapshot => snapshot.tracks.push(null));
      project.scenes.forEach(scene => scene.clips.push(null));
    } else {
      track = project.tracks[Number(destination)];
      if (!track || !supportsMidiLanes(track) || track.frozen || freezePending.has(state.tracks[Number(destination)])){
        throw new Error('取り込み先を選び直してください。');
      }
    }
    if (!groupsByTrack.has(track)) groupsByTrack.set(track, []);
    groupsByTrack.get(track).push(group);
  });
  if (!groupsByTrack.size && midi.groups.length) throw new Error('取り込むトラックを選んでください。');
  groupsByTrack.forEach(function(groups, track){
    var noteKeys = new Set(track.notes);
    var lanes = new Map();
    groups.forEach(function(group){
      group.notes.forEach(function(note){
        var key = note.midi + ':' + note.tick;
        noteKeys.add(key);
        track.velocities[key] = note.velocity;
        (track.noteLengths ??= {})[key] = note.length;
      });
      group.controls.forEach(function(control){
        if (!lanes.has(control.key)){
          var old = track.midiAutomation?.[control.key]?.points ?? [];
          lanes.set(control.key, new Map(old.map(point => [point.tick, point.value])));
        }
        lanes.get(control.key).set(control.tick, control.value);
      });
    });
    track.notes = [...noteKeys];
    lanes.forEach(function(points, key){
      (track.midiAutomation ??= {})[key] = {
        interpolation: 'step',
        points: [...points].sort(([a], [b]) => a - b).map(([tick, value]) => ({ tick, value })),
      };
    });
  });
  project.stepCount = Math.max(project.stepCount, Math.ceil(midi.end / TICKS_PER_STEP));
  // テンポ・拍子イベントのないファイルにはSMFの既定値を使う。
  delete project.tempoMap;
  project.midiTempos = midi.tempos[0]?.tick === 0 ? midi.tempos : [{ tick: 0, us: 500000 }, ...midi.tempos];
  project.midiMeters = midi.meters[0]?.tick === 0 ? midi.meters :
    [{ tick: 0, numerator: 4, denominator: 4 }, ...midi.meters];
  project.bpm = Math.round(60000000 / project.midiTempos[0].us);
  stopPlay();
  ++projectLoadRequest;
  editProject(function(){ applyProject(project); });
}

function bindMidiFileImport(){
  var dialog = /** @type {HTMLDialogElement} */ ($('midiImportDialog'));
  var input = /** @type {HTMLInputElement} */ ($('midiFile'));
  var form = /** @type {HTMLFormElement} */ ($('midiImportForm'));
  var status = $('midiImportStatus'), mapping = $('midiImportMapping'), error = $('midiImportError');
  var midi, request = 0;
  async function open(file){
    var current = ++request;
    status.textContent = 'MIDIファイルを読み込んでいます…';
    try {
      if (file.size > 1024 * 1024) throw new Error('1 MB 以下のMIDIファイルを選んでください。');
      var parsed = parseMidiFile(await file.arrayBuffer());
      if (current !== request) return;
      midi = parsed;
      mapping.replaceChildren();
      var available = MAX_TRACKS - state.tracks.length;
      midi.groups.forEach(function(group){
        var label = document.createElement('label');
        label.textContent = group.name.slice(0, MAX_TRACK_NAME) + '（トラック ' + group.track +
          ' / Ch ' + (group.channel + 1) + ' / ' + group.notes.length + '音） ';
        var select = document.createElement('select');
        select.add(new Option('新規シンセトラック', 'new'));
        state.tracks.forEach(function(track, index){
          if (supportsMidiLanes(track) && !track.frozen && !freezePending.has(track)){
            select.add(new Option((index + 1) + '. ' + track.name, String(index)));
          }
        });
        select.add(new Option('スキップ', 'skip'));
        if (available-- <= 0) select.value = 'skip';
        label.appendChild(select);
        mapping.appendChild(label);
      });
      $('midiImportName').textContent = file.name;
      error.textContent = '';
      status.textContent = '';
      if (!dialog.open) dialog.showModal();
    } catch (err){
      if (current === request) status.textContent = 'MIDIの読み込みに失敗しました。' + err.message;
    }
  }
  $('btnImportMidi').onclick = function(){ input.click(); };
  input.onchange = function(){
    var file = input.files[0];
    input.value = '';
    if (file) void open(file);
  };
  $('btnMidiImportCancel').onclick = function(){ dialog.close(); };
  form.onsubmit = function(event){
    event.preventDefault();
    try {
      importMidiGroups(midi, [...mapping.querySelectorAll('select')].map(select => select.value));
      dialog.close();
      status.textContent = 'MIDIを取り込みました。';
    } catch (err){
      error.textContent = err.message;
    }
  };
  document.addEventListener('dragover', function(event){
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
  });
  document.addEventListener('drop', function(event){
    var files = [...event.dataTransfer.files];
    if (!files.length) return;
    event.preventDefault();
    if (dialog.open || document.querySelector('dialog[open]')) return;
    var file = files.find(file => /\.(mid|midi)$/i.test(file.name));
    if (file) void open(file);
  });
}

/* ---------- AI打ち込み ---------- */
var aiControls = {
  dialog: /** @type {HTMLDialogElement} */ ($('aiImportDialog')),
  mode: /** @type {HTMLSelectElement} */ ($('aiImportMode')),
  target: /** @type {HTMLSelectElement} */ ($('aiImportTarget')),
  notes: /** @type {HTMLTextAreaElement} */ ($('aiNotes')),
  apply: /** @type {HTMLButtonElement} */ ($('btnAiApply')),
  fallback: /** @type {HTMLTextAreaElement} */ ($('aiCopyFallback'))
};

var aiComparison = null;
var AI_TICKS_PER_BAR = BEATS_PER_BAR * TICKS_PER_BEAT;

function syncAiComparison(){
  $('aiComparison').hidden = !aiComparison;
  if (!aiComparison) return;
  var { track, start, end, playB } = aiComparison;
  $('btnAiToggle').setAttribute('aria-pressed', String(playB));
  var adopt = /** @type {HTMLButtonElement} */ ($('btnAiAdopt'));
  adopt.disabled = freezePending.has(track);
  $('aiComparisonStatus').textContent = '「' + track.name + '」の' +
    (start / AI_TICKS_PER_BAR + 1) + '〜' + Math.ceil(end / AI_TICKS_PER_BAR) +
    '小節 · ' + (playB ? 'B：AI案' : 'A：元のフレーズ');
}

function adoptAiComparison(){
  if (!aiComparison || freezePending.has(aiComparison.track)) return;
  var { track, start, end, notes } = aiComparison;
  ++projectLoadRequest;
  editProject(function(){
    var updated = { ...notes };
    forEachNote(track, function(midi, tick, velocity){
      var key = midi + ':' + tick;
      if (tick < start || tick >= end) updated[key] = velocity;
      else if (track.noteLengths) delete track.noteLengths[key];
    });
    track.notes = updated;
    aiComparison = null;
    refreshTrackGrid(track);
    markedColumn = -1;
  });
  $('aiStatus').textContent = '「' + track.name + '」にAI案を採用しました。';
  $('btnAiImport').focus();
}

function parseAiNotes(text, maxTick, sectionStart){
  var data = JSON.parse(text);
  var input = Array.isArray(data) ? data : data?.notes;
  if (!Array.isArray(input) || (!input.length && sectionStart === undefined)){
    throw new Error('ノート配列を入力してください。');
  }

  var notes = {};
  var counts = { midi: 0, position: 0, velocity: 0, skipped: 0, duplicate: 0 };
  function normalize(value, min, max, field){
    var result = Math.min(max, Math.max(min, Math.round(value)));
    if (result !== value) counts[field]++;
    return result;
  }
  input.forEach(function(note){
    if (!note || !Number.isFinite(note.midi)){
      counts.skipped++;
      return;
    }
    var position = note.tick ?? note.step;
    if (!Number.isFinite(position)){
      counts.skipped++;
      return;
    }
    if (note.tick == null) position *= TICKS_PER_STEP;
    var midi = normalize(note.midi, 0, 127, 'midi');
    var tick = normalize(position, 0, maxTick, 'position');
    var velocity = note.velocity === undefined ? DEFAULT_VELOCITY :
      normalize(Number.isFinite(note.velocity) ? note.velocity : DEFAULT_VELOCITY, 1, MAX_VELOCITY, 'velocity');
    if (note.velocity !== undefined && !Number.isFinite(note.velocity)) counts.velocity++;
    if (sectionStart !== undefined && (position < 0 || position > maxTick)){
      throw new Error('AI案のノート位置が指定した小節範囲を超えています。');
    }
    var key = midi + ':' + (tick + (sectionStart ?? 0));
    if (Object.hasOwn(notes, key)) counts.duplicate++;
    notes[key] = velocity;
  });
  if (input.length && !Object.keys(notes).length) throw new Error('midi と step または tick を数値で指定してください。有効なノートがありません。');
  return { notes: notes, counts: counts };
}

function syncAiTargets(){
  var select = aiControls.target;
  select.replaceChildren();
  var section = aiControls.mode.value === 'section';
  var overwrite = aiControls.mode.value !== 'new';
  var range = /** @type {HTMLFieldSetElement} */ ($('aiSectionRange'));
  range.hidden = range.disabled = !section;
  var bars = Math.ceil(state.stepCount / DEFAULT_STEPS);
  ['aiStartBar', 'aiEndBar'].forEach(function(id){
    var input = /** @type {HTMLInputElement} */ ($(id));
    input.max = String(bars);
    if (input.valueAsNumber > bars) input.value = String(bars);
  });
  aiControls.apply.textContent = section ? '比較を開始' : 'インポート';
  if (overwrite){
    state.tracks.forEach(function(track, index){
      if ((track.type === 'synth' || track.type === 'bass') && !track.frozen && !freezePending.has(track)){
        select.add(new Option((index + 1) + '. ' + track.name, String(index)));
      }
    });
  } else {
    ['synth', 'bass'].forEach(function(type){ select.add(new Option(TRACK_NAMES[type], type)); });
  }
  var unavailable = overwrite ? !select.options.length : state.tracks.length >= MAX_TRACKS;
  select.disabled = aiControls.apply.disabled = unavailable;
  $('aiImportStatus').textContent = unavailable ?
    (overwrite ? '編集できるシンセ／ベースがありません。' : 'トラック数が上限に達しました。') : '';
}

function applyAiImport(event){
  event.preventDefault();
  var section = aiControls.mode.value === 'section';
  var overwrite = aiControls.mode.value !== 'new';
  var target = aiControls.target.value;
  var track = overwrite && target !== '' ? state.tracks[Number(target)] : null;
  var unavailable = overwrite ?
    !track || !['synth', 'bass'].includes(track.type) || track.frozen || freezePending.has(track) :
    state.tracks.length >= MAX_TRACKS || !['synth', 'bass'].includes(target);
  if (unavailable){
    syncAiTargets();
    return;
  }

  var parsed;
  try {
    var patternEnd = state.stepCount * TICKS_PER_STEP;
    var start, end;
    if (section){
      var first = /** @type {HTMLInputElement} */ ($('aiStartBar')).valueAsNumber;
      var last = /** @type {HTMLInputElement} */ ($('aiEndBar')).valueAsNumber;
      if (!Number.isInteger(first) || !Number.isInteger(last) ||
          first < 1 || last < first || last > Math.ceil(patternEnd / AI_TICKS_PER_BAR)){
        throw new Error('開始小節から終了小節までの有効な範囲を指定してください。');
      }
      start = (first - 1) * AI_TICKS_PER_BAR;
      end = Math.min(patternEnd, last * AI_TICKS_PER_BAR);
    }
    parsed = parseAiNotes(aiControls.notes.value, section ? end - start - 1 : patternEnd - 1, start);
  } catch (err){
    $('aiImportStatus').textContent = err instanceof SyntaxError ? 'JSONの構文が不正です。' : err.message;
    return;
  }

  if (section){
    editProject(function(){
      aiComparison = { track: track, start: start, end: end, notes: parsed.notes, playB: false };
    });
    aiControls.dialog.close();
    $('aiStatus').textContent = '';
    $('btnAiToggle').focus();
    return;
  }

  if (!overwrite){
    track = createTrack(target);
    track.name += '（AI）';
  }
  ++projectLoadRequest;
  editProject(function(){
    track.notes = parsed.notes;
    delete track.noteLengths;
    if (!overwrite){
      appendTrack(track);
    }
    refreshTrackGrid(track);
    markedColumn = -1;
  });
  aiControls.dialog.close();
  var labels = { midi: '音程を丸めるかMIDI範囲に補正', position: '位置を丸めるかパターン内に補正',
                 velocity: 'ベロシティを補正', skipped: '音程・位置が不正なノートを除外',
                 duplicate: '同じ音程・位置は最後の値を採用' };
  var corrections = Object.entries(parsed.counts).filter(function([, count]){ return count; })
    .map(function([field, count]){ return labels[field] + '（' + count + '件）'; });
  $('aiStatus').textContent = '「' + track.name + '」に' + Object.keys(parsed.notes).length +
    '音をインポートしました。' + (corrections.length ? corrections.join('、') + '。' : '');
}

function aiProjectContext(){
  var ticksPerBar = BEATS_PER_BAR * TICKS_PER_BEAT;
  var end = state.stepCount * TICKS_PER_STEP;
  var bars = Array.from({ length: Math.ceil(end / ticksPerBar) }, function(_, index){
    return { bar: index + 1, key: harmonyLabel(harmonyAtBar(index + 1)), tracks: [], chords: [] };
  });
  var tracks = state.tracks.map(function(track, index){
    var id = index + 1;
    var events = [];
    if (track.type === 'drum'){
      track.parts.forEach(function(part){
        drumHitPositions(part).forEach(function(tick){ events.push({ tick: tick, drum: part.id }); });
      });
    } else if (track.type === 'sample'){
      Object.keys(track.hits).forEach(function(tick){ events.push({ tick: Number(tick) }); });
    } else {
      forEachNote(track, function(midi, tick){ events.push({ tick: tick, midi: midi }); });
    }
    events = events.filter(function(event){ return event.tick < end; });
    var byBar = Map.groupBy(events, function(event){ return Math.floor(event.tick / ticksPerBar); });
    byBar.forEach(function(items, barIndex){
      var bar = bars[barIndex];
      var pitches = [...new Set(items.map(function(event){ return event.midi; }))];
      var summary = { track: id, count: items.length };
      if (track.type === 'synth' || track.type === 'bass'){
        summary.notes = pitches.sort(function(a, b){ return a - b; }).map(midiName);
        var simultaneous = Map.groupBy(items, function(event){ return event.tick; });
        simultaneous.forEach(function(group, tick){
          var pitchClasses = [...new Set(group.map(function(event){ return event.midi % 12; }))];
          if (pitchClasses.length >= 3){
            bar.chords.push({ track: id, tick: tick, notes: pitchClasses.sort(function(a, b){ return a - b; })
              .map(function(pitch){ return NOTE_NAMES[pitch]; }) });
          }
        });
      } else if (track.type === 'drum'){
        summary.drums = Object.fromEntries([...Map.groupBy(items, function(event){ return event.drum; })]
          .map(function([drum, hits]){ return [drum, hits.length]; }));
      }
      bar.tracks.push(summary);
    });
    return { id: id, name: track.name, type: track.type, mute: track.mute, solo: track.solo };
  });
  bars.forEach(function(bar){ bar.chords.sort(function(a, b){ return a.tick - b.tick || a.track - b.track; }); });
  return {
    bpm: state.bpm, timeSignature: $('midiMeter').textContent, ticksPerBeat: TICKS_PER_BEAT,
    stepCount: state.stepCount, key: NOTE_NAMES[state.harmony.root], scale: state.harmony.scale,
    progressionPreset: state.harmony.progression,
    tracks: tracks, bars: bars,
    importExample: { notes: [{ midi: 60, step: 0, velocity: DEFAULT_VELOCITY }] }
  };
}

function formatAiContext(context){
  var lines = [
    'BPM ' + context.bpm + ' / 拍子 ' + context.timeSignature + ' / 全' + context.stepCount + 'ステップ',
    'キー ' + context.key + ' / スケール ' + context.scale + ' / コード進行プリセット ' + context.progressionPreset,
    'トラック一覧',
    ...context.tracks.map(function(track){
      return track.id + '. ' + track.name + '（' + track.type + (track.mute ? '、ミュート' : '') +
        (track.solo ? '、ソロ' : '') + '）';
    }),
    '小節ごとのノートと同時発音（tickは曲頭から、1拍＝' + context.ticksPerBeat + '）'
  ];
  context.bars.forEach(function(bar){
    var summaries = bar.tracks.map(function(track){
      var detail = track.notes?.join(' ') || Object.entries(track.drums || {})
        .map(function([drum, count]){ return drum + '×' + count; }).join(' ');
      return '#' + track.track + ' ' + track.count + '音 ' + detail;
    });
    bar.chords.forEach(function(chord){
      summaries.push('#' + chord.track + ' tick ' + chord.tick + ' [' + chord.notes.join(' ') + ']');
    });
    lines.push(bar.bar + '小節目　' + bar.key + ' ／ ' + (summaries.join(' / ') || '発音なし'));
  });
  lines.push('インポート例（stepは0始まりの16分音符位置）', JSON.stringify(context.importExample));
  return lines.join('\n');
}

async function copyAiContext(format){
  var context = aiProjectContext();
  var value = format === 'json' ? JSON.stringify(context, null, 2) : formatAiContext(context);
  var fallback = aiControls.fallback;
  try {
    await navigator.clipboard.writeText(value);
    fallback.hidden = true;
    $('aiStatus').textContent = 'コンテキストをコピーしました。';
  } catch {
    fallback.value = value;
    fallback.hidden = false;
    fallback.focus();
    fallback.select();
    $('aiStatus').textContent = '自動コピーできませんでした。選択したテキストをコピーしてください。';
  }
}

/**
 * @param {{ bpm: number, tempoMap?: { bar: number, bpm: number }[], midiTempos?: { tick: number, us: number }[] }} project
 * @param {number} bpm
 */
function setOpeningTempo(project, bpm){
  project.bpm = bpm;
  // 曲頭だけを合わせ、途中のテンポ変更は維持する。
  if (project.tempoMap?.[0]?.bar === 1) project.tempoMap[0].bpm = bpm;
  if (project.midiTempos){
    var initial = { tick: 0, us: Math.round(60000000 / bpm) };
    if (project.midiTempos[0]?.tick === 0) project.midiTempos[0] = initial;
    else project.midiTempos.unshift(initial);
  }
}

/* ---------- ドラムパターンAI生成 ---------- */
var DRUM_GENERATION_GENRES = {
  house: { label: 'ハウス', bpm: 124, kick: [0, 4, 8, 12], hihat: [2, 6, 10, 14], extraKick: 15, extraHat: 11, clap: true },
  techno: { label: 'テクノ', bpm: 138, kick: [0, 4, 8, 12], hihat: [2, 5, 6, 10, 13, 14], extraKick: 10, extraHat: 15, clap: true },
  hiphop: { label: 'ヒップホップ', bpm: 90, kick: [0, 3, 7, 10], hihat: [0, 2, 4, 6, 8, 10, 12, 14], extraKick: 14, extraHat: 13, clap: false },
  rock: { label: 'ロック', bpm: 120, kick: [0, 8, 10], hihat: [0, 2, 4, 6, 8, 10, 12, 14], extraKick: 6, extraHat: 15, clap: false },
};
var DRUM_GENERATION_VARIANTS = ['基本', 'シンコペーション', 'フィル入り'];

/** @typedef {{ genre: keyof typeof DRUM_GENERATION_GENRES, bpm: number, bars: number, variant: number }} DrumGeneration */
/** @typedef {{ part: string, tick: number, velocity: number }} GeneratedDrumHit */
/** @typedef {ReturnType<typeof createTrack> & { parts: ReturnType<typeof emptyDrums>, drumGeneration?: DrumGeneration, frozen?: object }} DrumGenerationTrack */

/**
 * @param {Partial<Record<keyof DrumGeneration, unknown>> | null} settings
 * @returns {settings is DrumGeneration}
 */
function validDrumGeneration(settings){
  return !!settings && typeof settings.genre === 'string' && Object.hasOwn(DRUM_GENERATION_GENRES, settings.genre) &&
    typeof settings.bpm === 'number' && Number.isInteger(settings.bpm) && inRange(settings.bpm, 4, 1000) &&
    typeof settings.bars === 'number' && Number.isInteger(settings.bars) && inRange(settings.bars, 1, MAX_STEPS / DEFAULT_STEPS) &&
    typeof settings.variant === 'number' && Number.isInteger(settings.variant) &&
    inRange(settings.variant, 0, DRUM_GENERATION_VARIANTS.length - 1);
}

/**
 * @param {DrumGeneration} settings
 * @returns {GeneratedDrumHit[]}
 */
function generateDrumPattern(settings){
  var style = DRUM_GENERATION_GENRES[settings.genre];
  var variant = settings.variant;
  var fast = settings.bpm >= style.bpm + 15;
  var slow = settings.bpm <= style.bpm - 15;
  /** @type {GeneratedDrumHit[]} */
  var hits = [];
  for (let bar = 0; bar < settings.bars; bar++){
    /** @param {string} part @param {number} step @param {number} velocity */
    function add(part, step, velocity){
      hits.push({ part, tick: bar * TICKS_PER_BAR + step * TICKS_PER_STEP, velocity });
    }
    style.kick.forEach(step => add('kick', step, step === 0 ? 116 : 104));
    if (variant === 1) add('kick', style.extraKick, 91);
    [4, 12].forEach(function(step){
      add('snare', step, 108);
      if (style.clap) add('clap', step, 78);
    });
    style.hihat.forEach(function(step){
      if (!fast || step % 2 === 0) add('hihat', step, step % 4 === 0 ? 83 : 69);
    });
    if (slow || (variant === 1 && !fast)) add('hihat', style.extraHat, 60);
    if (variant === 2 && ((bar + 1) % 4 === 0 || bar === settings.bars - 1)){
      add('tom', 13, 86);
      add('tom', 15, 101);
    }
  }
  return hits;
}

/**
 * @param {DrumGenerationTrack} track
 * @param {DrumGeneration} settings
 * @param {GeneratedDrumHit[]} hits
 */
function placeDrumPattern(track, settings, hits){
  var steps = settings.bars * DEFAULT_STEPS;
  var end = steps * TICKS_PER_STEP;
  stopPlay();
  ++projectLoadRequest;
  editProject(function(){
    track.parts.forEach(function(part){
      part.steps.fill(false, 0, end);
      part.fractionalHits = part.fractionalHits.filter(tick => tick >= end);
      for (var tick of Object.keys(part.velocities)) if (Number(tick) < end) delete part.velocities[tick];
      for (var tick of Object.keys(part.stepSettings)) if (Number(tick) < end) delete part.stepSettings[tick];
      hits.forEach(function(hit){
        if (hit.part !== part.id) return;
        part.steps[hit.tick] = true;
        part.velocities[hit.tick] = hit.velocity;
      });
    });
    track.drumGeneration = { ...settings };
    state.stepCount = Math.max(state.stepCount, steps);
    setOpeningTempo(state, settings.bpm);
    syncMidiTimingControls();
    refreshSequence();
  });
}

/**
 * @param {DrumGenerationTrack} track
 * @param {HTMLDetailsElement} editor
 */
function mountDrumGenerator(track, editor){
  var form = editor.querySelector('form');
  var genre = /** @type {HTMLSelectElement} */ (form.elements.namedItem('genre'));
  var bpm = /** @type {HTMLInputElement} */ (form.elements.namedItem('bpm'));
  var bars = /** @type {HTMLInputElement} */ (form.elements.namedItem('bars'));
  var candidates = editor.querySelector('ol');
  var status = editor.querySelector('[role=status]');
  Object.entries(DRUM_GENERATION_GENRES).forEach(([key, style]) => genre.add(new Option(style.label, key)));
  bars.max = String(MAX_STEPS / DEFAULT_STEPS);
  function clear(){
    candidates.replaceChildren();
    status.textContent = '';
  }
  function restoreSettings(){
    var settings = track.drumGeneration;
    genre.value = settings?.genre ?? 'house';
    bpm.value = String(settings?.bpm ?? Math.max(4, Math.round(tempoAtTick(state, 0))));
    bars.value = String(settings?.bars ?? barCount(state.stepCount));
    clear();
  }
  restoreSettings();
  editor.ontoggle = function(){ if (editor.open) restoreSettings(); };
  form.oninput = clear;
  form.onsubmit = function(event){
    event.preventDefault();
    clear();
    const settings = { genre: genre.value, bpm: bpm.valueAsNumber, bars: bars.valueAsNumber, variant: 0 };
    if (!validDrumGeneration(settings)) return;
    DRUM_GENERATION_VARIANTS.forEach(function(label, variant){
      var choice = { ...settings, variant };
      var hits = generateDrumPattern(choice);
      var item = document.createElement('li');
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = label + 'を配置';
      button.onclick = function(){
        if (!state.tracks.includes(track) || track.frozen || freezePending.has(track)) return;
        placeDrumPattern(track, choice, hits);
        status.textContent = label + 'を' + choice.bars + '小節に配置しました。';
      };
      var counts = DRUMS.map(function(part){
        var count = hits.filter(hit => hit.part === part.id).length;
        return count ? part.label + ' ' + count : '';
      }).filter(Boolean);
      item.append(button, ' ' + counts.join(' ／ '));
      candidates.append(item);
    });
    status.textContent = '3案を生成しました。配置する案を選んでください。';
  };
}

/* ---------- ベースライン自動生成 ---------- */
var BASS_GENERATION_STYLES = [
  { label: 'ルート中心', steps: [0, 8], tones: [0, 0], gate: 0.95 },
  { label: 'シンコペーション', steps: [0, 3, 7, 10, 14], tones: [0, 0, 2, 0, 2], gate: 0.65 },
  { label: 'コードトーン', steps: [0, 4, 8, 12], tones: [0, 1, 2, 3], gate: 0.85 },
];

function validBassGeneration(settings){
  return !!settings && validChordBar(settings.start, MAX_STEPS) &&
    Number.isInteger(settings.bpm) && inRange(settings.bpm, 4, 1000) &&
    Array.isArray(settings.chords) && settings.chords.length > 0 &&
    validChordBar(settings.start + settings.chords.length - 1, MAX_STEPS) &&
    settings.chords.some(validChord) && settings.chords.every(chord => chord === null || validChord(chord));
}

function validateBassGeneration(track){
  if (track.bassGeneration !== undefined && (track.type !== 'bass' || !validBassGeneration(track.bassGeneration))){
    throw new Error('ベースラインの生成条件が不正です。');
  }
}

function generateBassline(settings, style){
  var gate = style.gate * (0.6 + 0.4 * settings.bpm / (settings.bpm + 80));
  return settings.chords.flatMap(function(chord, bar){
    if (!chord) return [];
    var first = (settings.start - 1 + bar) * TICKS_PER_BAR;
    var intervals = CHORD_TYPES[chord.type].intervals;
    return style.steps.map(function(step, index){
      var interval = intervals[style.tones[index]] ?? 12;
      var midi = BASS_BASE_MIDI + chord.root + interval;
      var tick = first + step * TICKS_PER_STEP;
      var next = style.steps[index + 1] ?? DEFAULT_STEPS;
      return { key: midi + ':' + tick, length: (next - step) * TICKS_PER_STEP * gate,
        velocity: index === 0 ? 104 : 88 };
    });
  });
}

function placeBassline(track, settings, notes){
  var added = 0;
  var end = (settings.start + settings.chords.length - 1) * DEFAULT_STEPS;
  if (end > state.stepCount && playing) stopPlay();
  editProject(function(){
    notes.forEach(function(note){
      if (Object.hasOwn(track.notes, note.key)) return;
      track.notes[note.key] = note.velocity;
      (track.noteLengths ??= {})[note.key] = note.length;
      added++;
    });
    if (end > state.stepCount){
      var previous = state.stepCount;
      state.stepCount = end;
      resizeArrangement();
      if (previous % DEFAULT_STEPS) state.tracks.forEach(other => refreshAccompaniment(other, [barCount(previous)]));
      refreshSequence();
    } else {
      refreshTrackGrid(track);
    }
  });
  return added;
}

function mountBassGenerator(track, editor){
  var form = editor.querySelector('form');
  var progression = form.elements.namedItem('progression');
  var bpm = form.elements.namedItem('bpm');
  var bars = form.elements.namedItem('bars');
  var candidates = editor.querySelector('ol');
  var status = editor.querySelector('[role=status]');
  var saved;

  function clear(){
    candidates.replaceChildren();
    status.textContent = '';
  }

  function loadProgressions(){
    saved = track.bassGeneration;
    var count = barCount(state.stepCount);
    progression.replaceChildren();
    if (saved) progression.add(new Option('保存したコード進行', 'saved'));
    for (let bar = 1; bar <= count; bar++){
      progression.add(new Option('コードトラックの' + bar + '小節目から', bar));
    }
    syncRange();
    clear();
  }

  function syncRange(){
    var useSaved = progression.value === 'saved';
    var max = useSaved ? saved.chords.length : Math.max(1, barCount(state.stepCount) - Number(progression.value) + 1);
    bars.readOnly = useSaved;
    bars.max = String(max);
    bars.value = String(max);
    bpm.value = String(useSaved ? saved.bpm : Math.round(tempoAtTick(state, (Number(progression.value) - 1) * TICKS_PER_BAR)));
  }

  editor.ontoggle = function(){ if (editor.open) loadProgressions(); };
  progression.onchange = function(){ syncRange(); clear(); };
  form.oninput = clear;
  form.onsubmit = function(event){
    event.preventDefault();
    clear();
    if (!chordEditable(track)) return;
    var useSaved = progression.value === 'saved';
    var start = useSaved ? saved.start : Number(progression.value);
    var end = start + bars.valueAsNumber - 1;
    if (!useSaved && (!validChordBar(start, state.stepCount) || !validChordBar(end, state.stepCount) || end < start)){
      status.textContent = 'コードトラックの範囲内で開始小節と小節数を選んでください。';
      return;
    }
    var chords = useSaved ? saved.chords : Array.from({ length: bars.valueAsNumber }, (_, i) => effectiveChord(track, start + i) ?? null);
    const settings = { start, bpm: bpm.valueAsNumber, chords: structuredClone(chords) };
    if (!validBassGeneration(settings)){
      status.textContent = '選んだ範囲にコードを設定し、有効なBPMを入力してください。';
      return;
    }
    editProject(function(){ track.bassGeneration = settings; });
    BASS_GENERATION_STYLES.forEach(function(style){
      var notes = generateBassline(settings, style);
      var item = document.createElement('li');
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = style.label + 'を配置';
      button.onclick = function(){
        if (!state.tracks.includes(track) || !chordEditable(track)) return;
        var added = placeBassline(track, settings, notes);
        status.textContent = added
          ? style.label + 'の' + added + '音を追加しました。'
          : '同じ位置・音高にノートがあるため、追加できる音がありません。';
      };
      item.append(button, ' ' + notes.length + '音');
      candidates.append(item);
    });
    var names = settings.chords.map(chord => chord ? NOTE_NAMES[chord.root] + CHORD_TYPES[chord.type].suffix : '休符');
    status.textContent = names.join(' → ') + '。配置する案を選んでください。';
  };
}

/* ---------- AIフレーズ生成 ---------- */
var AI_PHRASE_MOODS = {
  bright: { label: '明るい', progressions: [[0, 4, 5, 3], [0, 3, 1, 4], [0, 5, 3, 4]], velocity: 94, motion: 2 },
  wistful: { label: '切ない', progressions: [[0, 5, 3, 1], [0, 2, 5, 3], [0, 3, 5, 4]], velocity: 78, motion: 1 },
  driving: { label: '疾走感', progressions: [[0, 3, 5, 4], [0, 4, 3, 4], [0, 1, 3, 4]], velocity: 103, motion: 3 },
};
var AI_PHRASE_GENRES = {
  pop: { label: 'ポップス', rhythm: [[0, 4, 6, 8, 12], [0, 3, 6, 10, 12], [0, 2, 4, 8, 11, 14]], gate: 0.85 },
  house: { label: 'ハウス', rhythm: [[2, 6, 10, 14], [0, 2, 6, 10, 14], [2, 4, 6, 10, 12, 14]], gate: 0.65 },
  lofi: { label: 'ローファイ', rhythm: [[0, 6, 10], [0, 3, 8, 14], [2, 6, 9, 12]], gate: 0.95 },
  rock: { label: 'ロック', rhythm: [[0, 4, 8, 10, 12], [0, 2, 6, 8, 12, 14], [0, 4, 7, 8, 12]], gate: 0.75 },
  hiphop: { label: 'ヒップホップ', rhythm: [[0, 3, 7, 10], [0, 6, 9, 14], [2, 4, 7, 12, 15]], gate: 0.68 },
};

/** @typedef {{mood: keyof typeof AI_PHRASE_MOODS, genre: keyof typeof AI_PHRASE_GENRES,
 * root: number, scale: keyof typeof SCALES, bpm: number, bars: number}} AiPhraseSettings
 */

/**
 * @param {Partial<Record<keyof AiPhraseSettings, unknown>> | null} settings
 * @returns {settings is AiPhraseSettings}
 */
function validAiPhraseSettings(settings){
  return !!settings && typeof settings.mood === 'string' && Object.hasOwn(AI_PHRASE_MOODS, settings.mood) &&
    typeof settings.genre === 'string' && Object.hasOwn(AI_PHRASE_GENRES, settings.genre) &&
    Number.isInteger(settings.root) && inRange(settings.root, 0, NOTE_NAMES.length - 1) &&
    (settings.scale === 'major' || settings.scale === 'minor') &&
    Number.isInteger(settings.bpm) && inRange(settings.bpm, 4, 1000) &&
    Number.isInteger(settings.bars) && inRange(settings.bars, 1, MAX_STEPS / DEFAULT_STEPS);
}

/** @param {AiPhraseSettings} settings */
function generateAiPhrases(settings){
  var mood = AI_PHRASE_MOODS[settings.mood], genre = AI_PHRASE_GENRES[settings.genre];
  return mood.progressions.map(function(progression, variant){
    var melody = makeTrack('AIメロディ', 'triangle', 0, 0.55);
    var chords = makeTrack('AIコード', 'sine', -1, 0.32);
    var labels = [], previous = variant * 2;
    /** @type {AiCompositionResult['progression']} */
    var progressionChords = [];
    /**
     * @param {string} name
     * @param {string} waveform
     * @param {number} octave
     * @param {number} vol
     */
    function makeTrack(name, waveform, octave, vol){
      return { ...createTrack('synth'), name, waveform, octave, vol,
        notes: /** @type {Record<string, number>} */ ({}),
        noteLengths: /** @type {Record<string, number>} */ ({}) };
    }
    /**
     * @param {ReturnType<typeof makeTrack>} track
     * @param {number} midi
     * @param {number} tick
     * @param {number} length
     * @param {number} velocity
     */
    function add(track, midi, tick, length, velocity){
      var key = midi + ':' + tick;
      track.notes[key] = velocity;
      track.noteLengths[key] = length;
    }
    for (var bar = 0; bar < settings.bars; bar++){
      var key = harmonyAtBar(bar + 1, settings);
      var scale = harmonyIntervals(key);
      var degree = progression[bar % progression.length];
      var chord = chordIntervals(scale, degree);
      var tones = [degree, (degree + 2) % 7, (degree + 4) % 7];
      var start = bar * TICKS_PER_BAR;
      const type = chord[1] - chord[0] === 4 ? 'major' : chord[2] - chord[0] === 6 ? 'diminished' : 'minor';
      var root = (key.root + chord[0]) % 12;
      progressionChords.push({ root, type });
      labels.push(NOTE_NAMES[root] + (type === 'diminished' ? 'dim' : CHORD_TYPES[type].suffix));
      chord.forEach(interval => add(chords, BASE_MIDI - 12 + key.root + interval, start, TICKS_PER_BAR, 72));
      var rhythm = genre.rhythm[variant];
      rhythm.forEach(function(step, index){
        // 主要な音をコードトーンに置き、間の音は前の音から近いスケール音を選ぶ。
        var strong = index === 0 || step * TICKS_PER_STEP % TICKS_PER_BEAT === 0;
        var last = index === rhythm.length - 1 && bar === settings.bars - 1;
        var degrees = last ? [degree] : strong ? tones : scale.map((_, i) => i);
        var scores = degrees.map(function(next){
          var distance = Math.abs(next - previous);
          return Math.random() * mood.motion * 2 - Math.abs(distance - mood.motion) - (distance === 0 ? 2 : 0);
        });
        var next = degrees[scores.indexOf(Math.max(...scores))];
        var gap = ((rhythm[index + 1] ?? DEFAULT_STEPS) - step) * TICKS_PER_STEP;
        var velocity = mood.velocity + (strong ? 6 : 0) + Math.floor(Math.random() * 9) - 4;
        add(melody, BASE_MIDI + key.root + scale[next], start + step * TICKS_PER_STEP,
            Math.max(1, Math.round(gap * genre.gate)), velocity);
        previous = next;
      });
    }
    return { melody, chords, labels, progressionChords };
  });
}

/**
 * @param {AiPhraseSettings} settings
 * @param {ReturnType<typeof generateAiPhrases>[number]} phrase
 */
function placeAiPhrase(settings, phrase){
  var project = { ...projectSnapshot(), aiPhrase: settings };
  project.stepCount = Math.max(project.stepCount, settings.bars * DEFAULT_STEPS);
  setOpeningTempo(project, settings.bpm);
  [phrase.melody, phrase.chords].forEach(function(track){
    project.tracks.push({ ...track, ...pitchedSnapshot(track) });
    for (var snapshot of project.mixSnapshots) snapshot.tracks.push(null);
    for (var scene of project.scenes) scene.clips.push(null);
  });
  stopPlay();
  ++projectLoadRequest;
  editProject(function(){ applyProject(project); });
  /** @type {HTMLElement} */ ($('aiStatus')).textContent = 'メロディとコードを新しいトラックに配置しました。';
}

function bindAiPhrase(){
  var dialog = /** @type {HTMLDialogElement} */ ($('aiPhraseDialog'));
  var form = /** @type {HTMLFormElement} */ ($('aiPhraseForm'));
  var candidates = /** @type {HTMLOListElement} */ ($('aiPhraseCandidates'));
  var status = /** @type {HTMLElement} */ ($('aiPhraseStatus'));
  var open = /** @type {HTMLButtonElement} */ ($('btnAiPhrase'));
  var cancel = /** @type {HTMLButtonElement} */ ($('btnAiPhraseCancel'));
  var controls = {
    mood: /** @type {HTMLSelectElement} */ ($('aiPhraseMood')),
    genre: /** @type {HTMLSelectElement} */ ($('aiPhraseGenre')),
    root: /** @type {HTMLSelectElement} */ ($('aiPhraseRoot')),
    scale: /** @type {HTMLSelectElement} */ ($('aiPhraseScale')),
    bpm: /** @type {HTMLInputElement} */ ($('aiPhraseBpm')),
    bars: /** @type {HTMLInputElement} */ ($('aiPhraseBars')),
  };
  Object.entries(AI_PHRASE_MOODS).forEach(([key, mood]) => controls.mood.add(new Option(mood.label, key)));
  Object.entries(AI_PHRASE_GENRES).forEach(([key, genre]) => controls.genre.add(new Option(genre.label, key)));
  NOTE_NAMES.forEach((name, root) => controls.root.add(new Option(name, String(root))));
  controls.bars.max = String(MAX_STEPS / DEFAULT_STEPS);
  function clear(){
    candidates.replaceChildren();
    status.textContent = '';
  }
  open.onclick = function(){
    var settings = state.aiPhrase ?? { mood: 'bright', genre: 'pop', root: state.harmony.root,
      scale: state.harmony.scale === 'minor' ? 'minor' : 'major',
      bpm: Math.max(4, Math.round(tempoAtTick(state, 0))), bars: Math.min(4, barCount(state.stepCount)) };
    for (var key of /** @type {(keyof AiPhraseSettings)[]} */ (Object.keys(controls))){
      controls[key].value = String(settings[key]);
    }
    clear();
    dialog.showModal();
  };
  cancel.onclick = () => dialog.close();
  form.oninput = clear;
  form.onsubmit = function(event){
    event.preventDefault();
    const settings = { mood: controls.mood.value, genre: controls.genre.value, root: Number(controls.root.value),
      scale: controls.scale.value, bpm: Number(controls.bpm.value), bars: Number(controls.bars.value) };
    clear();
    if (!validAiPhraseSettings(settings)){
      status.textContent = '生成条件を確認してください。';
      return;
    }
    generateAiPhrases(settings).forEach(function(phrase, index){
      var item = document.createElement('li');
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = '案 ' + (index + 1) + ' を配置';
      button.onclick = function(){
        if (state.tracks.length + 2 > MAX_TRACKS){
          status.textContent = '配置には2トラック分の空きが必要です。';
          return;
        }
        placeAiPhrase(settings, phrase);
        open.focus();
      };
      item.append(button, ' ' + phrase.labels.join(' → ') + '（メロディ ' + Object.keys(phrase.melody.notes).length + '音）');
      candidates.append(item);
    });
    status.textContent = '3案を生成しました。配置する案を選んでください。';
  };
}

/* ---------- AI作曲アシスタント ---------- */
/** @type {Record<keyof typeof AI_PHRASE_GENRES, {
 * label: string, drums: keyof typeof DRUM_GENERATION_GENRES, bass: number
 * }>} */
var AI_COMPOSITION_STYLES = {
  pop: { label: 'ポップ', drums: 'rock', bass: 2 },
  rock: { label: 'ロック', drums: 'rock', bass: 0 },
  house: { label: 'EDM', drums: 'house', bass: 2 },
  hiphop: { label: 'ヒップホップ', drums: 'hiphop', bass: 1 },
  lofi: { label: 'チル', drums: 'hiphop', bass: 0 },
};

/** @typedef {{ key: string, length: number, velocity: number }} CompositionNote */
/** @typedef {{ variant: number, progression: {root: number, type: keyof typeof CHORD_TYPES}[],
 * chords: CompositionNote[], melody: CompositionNote[], bass: CompositionNote[],
 * drums: GeneratedDrumHit[] }} AiCompositionResult */
/** @typedef {{ settings: AiPhraseSettings, result?: AiCompositionResult }} AiComposition */

/** @param {AiComposition} composition */
function validAiComposition(composition){
  if (!composition || !validAiPhraseSettings(composition.settings)) return false;
  var result = composition.result;
  if (result === undefined) return true;
  if (!result || !Number.isInteger(result.variant) || !inRange(result.variant, 0, 2)) return false;
  var bars = composition.settings.bars, end = bars * TICKS_PER_BAR;
  /** @param {CompositionNote[]} notes */
  function validPart(notes){
    if (!Array.isArray(notes) || !inRange(notes.length, 1, bars * DEFAULT_STEPS)) return false;
    var keys = new Set();
    return notes.every(function(note){
      if (!note || typeof note.key !== 'string' || keys.has(note.key) ||
          !/^\d{1,3}:\d{1,5}$/.test(note.key)) return false;
      keys.add(note.key);
      var [midi, tick] = note.key.split(':').map(Number);
      return note.key === midi + ':' + tick && midi <= 127 && tick < end &&
        inRange(note.length, 1, end - tick) &&
        Number.isInteger(note.velocity) && inRange(note.velocity, 1, 127);
    });
  }
  return Array.isArray(result.progression) && result.progression.length === bars &&
    result.progression.every(validChord) &&
    validPart(result.chords) && validPart(result.melody) && validPart(result.bass) &&
    Array.isArray(result.drums) && inRange(result.drums.length, 1, bars * DEFAULT_STEPS * DRUMS.length) &&
    result.drums.every(hit => hit && DRUMS.some(part => part.id === hit.part) &&
      Number.isInteger(hit.tick) && inRange(hit.tick, 0, end - 1) &&
      Number.isInteger(hit.velocity) && inRange(hit.velocity, 1, 127));
}

/** @param {AiPhraseSettings} settings @param {number} variant @returns {AiCompositionResult} */
function generateAiComposition(settings, variant){
  var style = AI_COMPOSITION_STYLES[settings.genre];
  var phrase = generateAiPhrases(settings)[variant];
  /** @param {typeof phrase.melody} track */
  function notes(track){
    return Object.entries(track.notes).map(([key, velocity]) => ({ key, velocity, length: track.noteLengths[key] }));
  }
  return {
    variant, progression: phrase.progressionChords,
    chords: notes(phrase.chords), melody: notes(phrase.melody),
    bass: generateBassline({ start: 1, bpm: settings.bpm, chords: phrase.progressionChords },
      BASS_GENERATION_STYLES[style.bass]),
    drums: generateDrumPattern({ genre: style.drums, bpm: settings.bpm, bars: settings.bars, variant }),
  };
}

/**
 * @param {AiCompositionResult} result
 * @param {string} chordTone
 * @param {string} melodyTone
 */
function aiCompositionTracks(result, chordTone, melodyTone){
  /**
   * @param {string} type @param {string} name @param {CompositionNote[]} notes
   * @param {number} vol
   */
  function pitched(type, name, notes, vol){
    /** @type {Record<string, number>} */
    var pitches = {}, lengths = {};
    var track = { ...createTrack(type), name, vol, notes: pitches, noteLengths: lengths };
    for (var note of notes){
      track.notes[note.key] = note.velocity;
      track.noteLengths[note.key] = note.length;
    }
    return track;
  }
  var drums = { .../** @type {DrumGenerationTrack} */ (createTrack('drum')), name: 'AIドラム', vol: 0.55 };
  for (var hit of result.drums){
    var part = drums.parts[DRUMS.findIndex(part => part.id === hit.part)];
    part.steps[hit.tick] = true;
    part.velocities[hit.tick] = hit.velocity;
  }
  var chords = { ...pitched('synth', 'AIコード', result.chords, 0.32), waveform: 'sine', octave: -1 };
  var melody = { ...pitched('synth', 'AIメロディ', result.melody, 0.55), waveform: 'triangle', octave: 0 };
  if (chordTone) applySynthPreset(chords, chordTone);
  if (melodyTone) applySynthPreset(melody, melodyTone);
  return [chords, melody, pitched('bass', 'AIベース', result.bass, 0.5), drums];
}

/** @type {AudioContext | null} */
var aiCompositionPreviewAudio = null;
var aiCompositionPreviewTimer = 0;
function stopAiCompositionPreview(){
  clearTimeout(aiCompositionPreviewTimer);
  if (aiCompositionPreviewAudio){
    void aiCompositionPreviewAudio.close();
    aiCompositionPreviewAudio = null;
  }
  /** @type {HTMLElement} */ ($('aiCompositionPreview')).textContent = '試聴';
}

function bindAiComposition(){
  var dialog = /** @type {HTMLDialogElement} */ ($('aiCompositionDialog'));
  var form = /** @type {HTMLFormElement} */ ($('aiCompositionForm'));
  var genre = /** @type {HTMLSelectElement} */ ($('aiCompositionGenre'));
  var mood = /** @type {HTMLSelectElement} */ ($('aiCompositionMood'));
  var bpm = /** @type {HTMLInputElement} */ ($('aiCompositionBpm'));
  var bars = /** @type {HTMLInputElement} */ ($('aiCompositionBars'));
  var preview = /** @type {HTMLButtonElement} */ ($('aiCompositionPreview'));
  var place = /** @type {HTMLButtonElement} */ ($('aiCompositionPlace'));
  var open = /** @type {HTMLButtonElement} */ ($('btnAiComposition'));
  var status = /** @type {HTMLElement} */ ($('aiCompositionStatus'));
  var chordTone = /** @type {HTMLSelectElement} */ ($('aiCompositionChordTone'));
  var melodyTone = /** @type {HTMLSelectElement} */ ($('aiCompositionMelodyTone'));
  [chordTone, melodyTone].forEach(function(select){
    select.add(new Option('標準シンセ', ''));
    addInstrumentPresetOptions(select);
    select.addEventListener('change', function(){
      stopAiCompositionPreview();
      status.textContent = '';
    });
  });
  var fallback = 'スケール未設定時はメジャーで生成します。';
  Object.entries(AI_COMPOSITION_STYLES).forEach(([key, style]) => genre.add(new Option(style.label, key)));
  Object.entries(AI_PHRASE_MOODS).forEach(([key, style]) => mood.add(new Option(style.label, key)));
  bars.max = String(MAX_STEPS / DEFAULT_STEPS);

  function harmony(){
    return { root: state.harmony.root, scale: state.harmony.scale === 'minor' ? 'minor' : 'major' };
  }
  function matchesHarmony(){
    var settings = state.aiComposition?.settings, current = harmony();
    return settings?.root === current.root && settings.scale === current.scale;
  }
  function settingsFromForm(){
    const settings = { genre: genre.value, mood: mood.value, bpm: bpm.valueAsNumber, bars: bars.valueAsNumber, ...harmony() };
    return validAiPhraseSettings(settings) ? settings : null;
  }
  function refresh(){
    var result = state.aiComposition?.result;
    var usable = !!result && matchesHarmony();
    preview.disabled = !usable;
    place.disabled = !usable || state.tracks.length + 4 > MAX_TRACKS;
    /** @type {HTMLElement} */ ($('aiCompositionGenerate')).textContent = result ? '再生成' : '生成';
    /** @type {HTMLElement} */ ($('aiCompositionProgression')).textContent = result ? result.progression.map(chord =>
      NOTE_NAMES[chord.root] + CHORD_TYPES[chord.type].suffix).join(' → ') : '';
    status.textContent = result && !usable ? 'プロジェクトのキー・スケールで再生成してください。'
      : usable && place.disabled ? '配置には4トラック分の空きが必要です。' : '';
  }

  open.onclick = function(){
    var saved = state.aiComposition?.settings;
    genre.value = saved?.genre ?? 'pop';
    mood.value = saved?.mood ?? 'bright';
    bpm.value = String(saved?.bpm ?? Math.round(tempoAtTick(state, 0)));
    bars.value = String(saved?.bars ?? Math.min(4, barCount(state.stepCount)));
    /** @type {HTMLElement} */ ($('aiCompositionKey')).textContent = 'キー ' + NOTE_NAMES[state.harmony.root] +
      (harmony().scale === 'minor' ? ' マイナー' : ' メジャー') + (state.harmony.scale === 'off' ? '。' + fallback : '');
    refresh();
    dialog.showModal();
  };
  /** @type {HTMLElement} */ ($('aiCompositionClose')).onclick = () => dialog.close();
  dialog.onclose = function(){
    if (!dialog.open) stopAiCompositionPreview();
  };

  form.onchange = function(event){
    if (event.target === chordTone || event.target === melodyTone) return;
    var settings = settingsFromForm();
    if (!settings) return;
    var previous = state.aiComposition?.settings;
    if (previous && settings.genre === previous.genre && settings.mood === previous.mood &&
        settings.bpm === previous.bpm && settings.bars === previous.bars &&
        settings.root === previous.root && settings.scale === previous.scale) return;
    stopAiCompositionPreview();
    editProject(() => { state.aiComposition = { settings }; });
    refresh();
  };
  form.onsubmit = function(event){
    event.preventDefault();
    var settings = settingsFromForm();
    if (!settings) return;
    stopAiCompositionPreview();
    var variant = ((state.aiComposition?.result?.variant ?? -1) + 1) % 3;
    var result = generateAiComposition(settings, variant);
    editProject(() => { state.aiComposition = { settings, result }; });
    refresh();
    status.textContent = settings.bars + '小節のコード、メロディ、ベース、ドラムを生成しました。';
  };
  preview.onclick = async function(){
    if (preview.textContent === '試聴を停止'){
      stopAiCompositionPreview();
      status.textContent = '';
      return;
    }
    if (!form.reportValidity()) return;
    var composition = state.aiComposition;
    if (!composition?.result || !matchesHarmony()) return;
    stopPlay();
    preview.textContent = '試聴を停止';
    status.textContent = '試聴を準備しています…';
    var audio;
    try {
      audio = new AudioContext({ sampleRate: RENDER_SAMPLE_RATE });
      aiCompositionPreviewAudio = audio;
      await audio.resume();
      if (!dialog.open || aiCompositionPreviewAudio !== audio) return;
      var project = createEmptyProject();
      project.bpm = composition.settings.bpm;
      project.stepCount = composition.settings.bars * DEFAULT_STEPS;
      project.tracks = aiCompositionTracks(composition.result, chordTone.value, melodyTone.value);
      if (chordTone.value || melodyTone.value){
        project.reverbEnabled = state.reverbEnabled;
        project.reverbPreset = state.reverbPreset;
        project.reverbMix = state.reverbMix;
        enablePresetReverb(project);
      }
      var previewGraph = buildGraph(audio, false, project);
      var end = project.stepCount * TICKS_PER_STEP;
      var ticks = new Set(composition.result.drums.map(hit => hit.tick));
      for (var part of [composition.result.chords, composition.result.melody, composition.result.bass]){
        for (var note of part) ticks.add(Number(note.key.split(':')[1]));
      }
      var start = audio.currentTime + 0.05;
      for (var tick of [...ticks].sort((a, b) => a - b)){
        scheduleTick(audio, previewGraph, tick, start + secondsBetweenTicks(project, 0, tick), project, project.tracks);
      }
      aiCompositionPreviewTimer = window.setTimeout(function(){
        stopAiCompositionPreview();
        status.textContent = '';
      }, (start - audio.currentTime + secondsBetweenTicks(project, 0, end) +
        (project.reverbEnabled ? REVERB_PRESETS[project.reverbPreset].duration : 0.3)) * 1000);
      status.textContent = '試聴中です。';
    } catch (error){
      if (!dialog.open || (audio && aiCompositionPreviewAudio !== audio)) return;
      stopAiCompositionPreview();
      status.textContent = '試聴できませんでした。' + (error instanceof Error ? error.message : String(error));
    }
  };
  place.onclick = function(){
    if (!form.reportValidity()) return;
    var composition = state.aiComposition;
    if (!composition?.result || !matchesHarmony() || state.tracks.length + 4 > MAX_TRACKS) return;
    var project = projectSnapshot();
    project.stepCount = Math.max(project.stepCount, composition.settings.bars * DEFAULT_STEPS);
    setOpeningTempo(project, composition.settings.bpm);
    if (chordTone.value || melodyTone.value) enablePresetReverb(project);
    for (var track of aiCompositionTracks(composition.result, chordTone.value, melodyTone.value)){
      project.tracks.push(track.type === 'drum' ? track : { ...track, ...pitchedSnapshot(track) });
      for (var snapshot of project.mixSnapshots) snapshot.tracks.push(null);
      for (var scene of project.scenes) scene.clips.push(null);
    }
    stopPlay();
    ++projectLoadRequest;
    editProject(() => applyProject(project));
    open.focus();
    setStatus('曲の骨格を曲頭から4つの新しいトラックに配置しました。');
  };
}


/* ---------- トラックのフリーズ ---------- */
var RENDER_SAMPLE_RATE = 44100;
var frozenBuffers = new WeakMap();
var freezePending = new WeakSet();
var liveFrozenPlayback = new Map();

function snapshotRenderProject(){
  return { ...state, folders: state.folders.map(folder => ({ ...folder })), tracks: state.tracks.map(copyRenderTrack) };
}

/** @template T
 *  @param {T & { sample?: any, keymap?: any, frozen?: any, drumKit?: any, audioLayers?: any }} source
 *  @returns {T} */
function copyRenderTrack(source){
  var { sample, keymap, frozen, drumKit, audioLayers, ...track } = source;
  return /** @type {T} */ (Object.assign(structuredClone(track), { sample, keymap, frozen, drumKit },
    audioLayers && { audioLayers: copyAudioLayers(audioLayers) }));
}

async function freezeWav(buffer){
  var bytes = new Uint8Array(await encodeWav(buffer, 'float32').arrayBuffer());
  // 3 の倍数で分割して、途中に Base64 のパディングが入らないようにする。
  var chunks = [];
  var chunkSize = 3 * 8192;
  for (var offset = 0; offset < bytes.length; offset += chunkSize){
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return chunks.join('');
}

function delayTail(seconds, feedback){
  // フィードバックが約 -60 dB に下がるまでの繰り返しを確保する。
  var repeats = feedback ? Math.ceil(Math.log(0.001) / Math.log(feedback)) : 1;
  return repeats * seconds + 0.1;
}

function readFrozenWav(wav){
  var maxDuration = MAX_STEPS * 0.25 + MAX_SAMPLE_SECONDS / SAMPLER_STRETCH.min + delayTail(MAX_DELAY_SECONDS, MAX_DELAY_FEEDBACK);
  var maxBytes = 56 + Math.ceil(RENDER_SAMPLE_RATE * maxDuration) * 8;
  if (typeof wav !== 'string' || wav.length > Math.ceil(maxBytes / 3) * 4){
    throw new Error('フリーズ音声のサイズが不正です。');
  }
  var bytes = atob(wav);
  var view = new DataView(new ArrayBuffer(bytes.length));
  for (var i = 0; i < bytes.length; i++) view.setUint8(i, bytes.charCodeAt(i));
  var frames = (bytes.length - 56) / 8;
  // 出力したステレオ32bit浮動小数点WAVを、正規化やリサンプリングせず復元する。
  if (bytes.length > maxBytes || !Number.isInteger(frames) || frames < 1 ||
      bytes.slice(0, 4) !== 'RIFF' || view.getUint32(4, true) !== bytes.length - 8 ||
      bytes.slice(8, 16) !== 'WAVEfmt ' || view.getUint32(16, true) !== 16 ||
      view.getUint16(20, true) !== 3 || view.getUint16(22, true) !== 2 ||
      view.getUint32(24, true) !== RENDER_SAMPLE_RATE || view.getUint16(34, true) !== 32 ||
      bytes.slice(48, 52) !== 'data' || view.getUint32(52, true) !== frames * 8){
    throw new Error('フリーズ音声の形式が不正です。');
  }
  var buffer = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: RENDER_SAMPLE_RATE });
  for (var ch = 0; ch < 2; ch++){
    var data = buffer.getChannelData(ch);
    for (var frame = 0; frame < frames; frame++){
      var sample = view.getFloat32(56 + frame * 8 + ch * 4, true);
      if (!Number.isFinite(sample)) throw new Error('フリーズ音声に不正なサンプルがあります。');
      data[frame] = sample;
    }
  }
  return buffer;
}

function decodeFrozenAudio(frozen){
  if (!frozen || !Number.isInteger(frozen.bpm) || !inRange(frozen.bpm, 4, 1000) ||
      !validMidiTimeline(frozen.midiTempos, point => Number.isInteger(point.us) && inRange(point.us, 60000, 0xffffff)) ||
      !validStepCount(frozen.stepCount) ||
      (frozen.loop !== undefined && (!frozen.loop || !validLoop(frozen.loop, frozen.stepCount)))){
    throw new Error('フリーズの設定が不正です。');
  }
  validateTempoMap(frozen.tempoMap, frozen.stepCount);
  if (frozenBuffers.has(frozen)) return;
  frozenBuffers.set(frozen, {
    full: readFrozenWav(frozen.wav),
    loop: frozen.loop ? readFrozenWav(frozen.loop.wav) : null,
  });
}

function startFrozenSource(c, g, track, project, tick, time, end, useLoop = false){
  var frozen = track.frozen;
  var buffers = frozenBuffers.get(frozen);
  var buffer = useLoop ? buffers.loop : buffers.full;
  var first = useLoop ? frozen.loop.start * TICKS_PER_STEP : 0;
  if (tick >= frozen.stepCount * TICKS_PER_STEP) return null;
  var offset = secondsBetweenTicks(frozen, first, tick);
  var source = c.createBufferSource();
  source.buffer = buffer;
  var changes = [...new Set([tick, ...tempoBoundaries(frozen, end), ...tempoBoundaries(project, end), end])]
    .filter(position => position >= tick).sort((a, b) => a - b);
  changes.forEach(function(position, index){
    var next = changes[index + 1];
    var rate = next === undefined ? tempoAtTick(project, position) / tempoAtTick(frozen, position) :
      secondsBetweenTicks(frozen, position, next) / secondsBetweenTicks(project, position, next);
    source.playbackRate.setValueAtTime(rate, time + secondsBetweenTicks(project, tick, position));
  });
  source.connect(g.frozenInput(track));
  if (!useLoop && end < frozen.stepCount * TICKS_PER_STEP){
    source.start(time, offset);
    source.stop(time + secondsBetweenTicks(project, tick, end));
  } else {
    source.start(time, offset);
  }
  return source;
}

function stopFrozenPlayback(track, time = 0){
  liveFrozenPlayback.forEach(function(playback, sourceTrack){
    if (track && sourceTrack !== track) return;
    graph.frozenInput(sourceTrack).gain.cancelScheduledValues(time);
    playback.sources.forEach(function(source){ source.stop(time); });
    liveFrozenPlayback.delete(sourceTrack);
  });
}

function scheduleFrozenTick(tick, time, start, end){
  var solo = anySolo();
  state.tracks.forEach(function(track){
    if (!track.frozen) return;
    var playback = liveFrozenPlayback.get(track);
    if (playback && (playback.tick !== tick || playback.bpm !== state.bpm || playback.midiTempos !== state.midiTempos ||
                     playback.tempoMap !== state.tempoMap || playback.start !== start || playback.end !== end)){
      stopFrozenPlayback(track, time);
      playback = null;
    }
    var audible = trackAudible(track, solo);
    if (!playback || playback.audible !== audible){
      graph.frozenInput(track).gain.setValueAtTime(audible ? 1 : 0, time);
    }
    var restart = !playback || tick === start;
    if (!playback){
      playback = { start: start, end: end, bpm: state.bpm, midiTempos: state.midiTempos, tempoMap: state.tempoMap, sources: new Set() };
      liveFrozenPlayback.set(track, playback);
    }
    playback.tick = tick + 1 === end ? start : tick + 1;
    playback.audible = audible;
    if (!restart) return;
    var loop = track.frozen.loop;
    var useLoop = loop && start === loop.start * TICKS_PER_STEP && end === (loop.end + 1) * TICKS_PER_STEP;
    var source = startFrozenSource(ctx, graph, track, state, tick, time, end, useLoop);
    if (!source) return;
    playback.sources.add(source);
    source.onended = function(){
      playback.sources.delete(source);
      source.disconnect();
    };
  });
}

function syncFreezeControls(track){
  var section = trackViews.get(track).section;
  var button = section.querySelector('.freeze-track');
  var frozen = !!track.frozen;
  var pending = freezePending.has(track);
  button.disabled = pending;
  button.textContent = pending ? 'フリーズ中…' : frozen ? 'フリーズ解除' : 'フリーズ';
  section.querySelectorAll('.scroll, .velocity-editor, .chord-controls, .sampler-map, .piano-touch-tools').forEach(function(editor){
    editor.inert = frozen;
  });
  var patternGenerator = /** @type {HTMLFieldSetElement | null} */ (section.querySelector('.pattern-generator fieldset'));
  if (patternGenerator) patternGenerator.disabled = frozen || pending;
  var drumKit = section.querySelector('.drum-kit');
  if (drumKit) drumKit.disabled = frozen || pending;
  var sampleEditor = section.querySelector('.sample-editor');
  if (sampleEditor) sampleEditor.disabled = frozen || pending;
  section.querySelectorAll('.track-insert-settings, .midi-effect-settings').forEach(function(settings){
    settings.disabled = frozen || pending;
  });
  section.querySelector('.eq-settings').disabled = frozen;
  section.querySelector('[name=trackCompressor]').disabled = frozen;
  section.querySelector('.quality-controls').disabled = frozen;
  trackViews.get(track).midiLane?.sync();
  trackViews.get(track).automationLane?.sync();
  trackViews.get(track).takeEditor?.sync();
  section.querySelectorAll('input[type=range], select:not(.eq-type, .sampler-map select, .drum-kit select, .track-folder-select, .audio-note-editor select), [id$=samplePreview]').forEach(function(control){
    if (!control.closest('.scroll, .velocity-editor, .midi-lane, .midi-effects')) control.disabled = frozen;
  });
  trackViews.get(track).syncPlugins();
}

function freezeSettings(project, track){
  var humanize = grooveHumanize(project, track);
  var groove = grooveSettings(project, track);
  return JSON.stringify([
    track.inserts, track.midiEffects,
    (project.plugins ?? []).filter(ref => trackUsesPlugin(track, ref.id))
      .map(ref => [ref.id, ref.enabled, loadedPlugins.has(ref.id)]),
    groove.enabled && groove.amount ? groove : null,
    project.bpm, project.midiTempos, project.tempoMap, grooveSwing(project, track), humanize.enabled && humanize.amount ? humanize : null,
    project.stepCount, project.loop, project.automationEnabled,
    project.delayEnabled, project.delayDivision, project.delayMix, project.delayTime,
    project.delayFeedback, project.delayCutoff, project.reverbPreset, project.reverbMix, project.reverbEnabled,
  ]);
}

async function toggleTrackFreeze(track){
  if (takeRecording?.track === track) finishTakeRecording();
  if (takePreview?.track === track) stopTakePreview();
  if (freezePending.has(track)) return;
  if (track.frozen){
    editProject(function(){
      delete track.frozen;
      delete track.freezeFader;
      refreshAccompaniment(track, Object.keys(track.accompaniment ?? {}));
    });
    syncFreezeControls(track);
    syncTrackList();
    syncMidiStatus();
    setStatus('「' + track.name + '」のフリーズを解除しました。');
    return;
  }
  freezePending.add(track);
  syncAccompanimentTargets();
  if (aiComparison?.track === track) syncAiComparison();
  syncFreezeControls(track);
  setStatus('「' + track.name + '」をレンダリングしています…');
  try {
    var renderedTrack = copyRenderTrack(track);
    var project = Object.assign({}, state, { tracks: [renderedTrack] });
    var signature = JSON.stringify({ ...track, sample: undefined, keymap: undefined, drumKit: undefined, folderId: undefined });
    var settings = freezeSettings(project, renderedTrack);
    var renderPlugins = snapshotRenderPlugins(project);
    var fullRender = renderWav(project, project.tracks, wavDuration(project, project.tracks), 'freeze', null,
      project.tracks, renderPlugins);
    var loop = project.loop;
    var loopRender = loop ? renderWav(project, project.tracks,
      wavDuration(project, project.tracks, loop), 'freeze', loop, project.tracks, renderPlugins) : null;
    var [full, region] = await Promise.all([fullRender, loopRender]);
    var frozen = { bpm: project.bpm, midiTempos: project.midiTempos, stepCount: project.stepCount,
      ...(project.tempoMap.length && { tempoMap: project.tempoMap }), wav: await freezeWav(full) };
    if (loop) frozen.loop = { ...loop, wav: await freezeWav(region) };
    if (!state.tracks.includes(track)) return;
    if (settings !== freezeSettings(state, track) || signature !== JSON.stringify({ ...track, sample: undefined, keymap: undefined, drumKit: undefined, folderId: undefined }) ||
        renderedTrack.sample !== track.sample || renderedTrack.keymap !== track.keymap || renderedTrack.drumKit !== track.drumKit){
      setStatus('レンダリング中に設定が変わりました。もう一度フリーズしてください。');
      return;
    }
    frozenBuffers.set(frozen, { full: full, loop: region });
    releaseMidiNotes();
    stopSamples(function(sampleTrack){ return sampleTrack === track; });
    editProject(function(){
      track.freezeFader = track.vol;
      track.frozen = frozen;
    });
    syncTrackList();
    syncMidiStatus();
    setStatus('「' + track.name + '」をフリーズしました。' + pluginBypassStatus(renderPlugins));
  } catch (err){
    setStatus('フリーズに失敗しました。' + err.message);
  } finally {
    freezePending.delete(track);
    syncAccompanimentTargets();
    if (state.tracks.includes(track) && !track.frozen && track.accompaniment){
      editProject(function(){ refreshAccompaniment(track, Object.keys(track.accompaniment)); });
    }
    if (aiComparison?.track === track) syncAiComparison();
    if (state.tracks.includes(track)) syncFreezeControls(track);
  }
}

/* ---------- 音声書き出し ---------- */
var AUDIO_FORMATS = ['wav', 'mp3', 'flac'];

function syncAudioExportControls(){
  $('wavFormat').disabled = state.audioFormat !== 'wav';
  var button = $('btnExport');
  button.textContent = state.audioFormat.toUpperCase() + '書き出し';
  if (state.audioFormat === 'wav') button.setAttribute('aria-haspopup', 'dialog');
  else button.removeAttribute('aria-haspopup');
}

function encodeWav(buffer, format = 'pcm16'){
  var numCh = buffer.numberOfChannels, sr = buffer.sampleRate;
  var float = format === 'float32';
  var sampleBytes = float ? 4 : format === 'pcm24' ? 3 : 2;
  var headerSize = float ? 56 : 44;
  var len = buffer.length * numCh * sampleBytes + headerSize;
  var out = new DataView(new ArrayBuffer(len));
  function wstr(off, s){ for (var i = 0; i < s.length; i++) out.setUint8(off + i, s.charCodeAt(i)); }
  wstr(0, 'RIFF'); out.setUint32(4, len - 8, true); wstr(8, 'WAVE');
  wstr(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, float ? 3 : 1, true);
  out.setUint16(22, numCh, true); out.setUint32(24, sr, true);
  out.setUint32(28, sr * numCh * sampleBytes, true); out.setUint16(32, numCh * sampleBytes, true);
  out.setUint16(34, sampleBytes * 8, true);
  if (float){
    wstr(36, 'fact');
    out.setUint32(40, 4, true);
    out.setUint32(44, buffer.length, true);
  }
  wstr(headerSize - 8, 'data');
  out.setUint32(headerSize - 4, len - headerSize, true);
  var chans = [];
  for (var c = 0; c < numCh; c++) chans.push(buffer.getChannelData(c));
  var off = headerSize;
  for (var i = 0; i < buffer.length; i++){
    for (var ch = 0; ch < numCh; ch++){
      var sample = chans[ch][i];
      if (float) out.setFloat32(off, sample, true);
      else {
        var v = Math.max(-1, Math.min(1, sample));
        if (format === 'pcm24'){
          var pcm = Math.round(v * (v < 0 ? 0x800000 : 0x7FFFFF));
          out.setUint8(off, pcm & 0xff);
          out.setUint8(off + 1, (pcm >> 8) & 0xff);
          out.setUint8(off + 2, (pcm >> 16) & 0xff);
        } else out.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7FFF, true);
      }
      off += sampleBytes;
    }
  }
  return new Blob([out.buffer], { type: 'audio/wav' });
}

var audioEncoders = new Map();

function loadAudioEncoder(format){
  if (!audioEncoders.has(format)){
    var promise = new Promise(function(resolve, reject){
      var script = document.createElement('script');
      script.src = format === 'mp3' ? 'vendor/lamejs.iife.js' : 'vendor/libflac.js';
      function fail(){
        script.remove();
        reject(new Error(format.toUpperCase() + 'エンコーダーを読み込めませんでした。'));
      }
      script.onerror = fail;
      script.onload = function(){
        var encoder = format === 'mp3' ? window.lamejs : window.Flac;
        if (format === 'mp3' ? encoder?.Mp3Encoder : encoder?.isReady()) resolve(encoder);
        else fail();
      };
      document.head.appendChild(script);
    }).catch(function(err){
      audioEncoders.delete(format);
      throw err;
    });
    audioEncoders.set(format, promise);
  }
  return audioEncoders.get(format);
}

function integerPcm(sample, scale){
  return Math.round(Math.max(-1, Math.min(1, sample)) * (sample < 0 ? scale : scale - 1));
}

async function encodeMp3(lame, buffer){
  var encoder = new lame.Mp3Encoder(2, buffer.sampleRate, 192);
  var left = buffer.getChannelData(0), right = buffer.getChannelData(1);
  var pcmLeft = new Int16Array(1152), pcmRight = new Int16Array(1152);
  var chunks = [];
  for (var offset = 0; offset < buffer.length; offset += pcmLeft.length){
    var count = Math.min(pcmLeft.length, buffer.length - offset);
    for (var i = 0; i < count; i++){
      pcmLeft[i] = integerPcm(left[offset + i], 0x8000);
      pcmRight[i] = integerPcm(right[offset + i], 0x8000);
    }
    chunks.push(encoder.encodeBuffer(pcmLeft.subarray(0, count), pcmRight.subarray(0, count)));
    if (offset % (pcmLeft.length * 32) === 0) await new Promise(resolve => setTimeout(resolve, 0));
  }
  chunks.push(encoder.flush());
  return new Blob(chunks, { type: 'audio/mpeg' });
}

async function encodeFlac(flac, buffer){
  var encoder = flac.create_libflac_encoder(buffer.sampleRate, 2, 24, 5, buffer.length, false);
  if (!encoder) throw new Error('FLACエンコーダーを作成できませんでした。');
  var chunks = [], metadata;
  try {
    var status = flac.init_encoder_stream(encoder, function(chunk){ chunks.push(chunk); },
      function(info){ metadata = info; });
    if (status !== 0) throw new Error('FLACエンコーダーを初期化できませんでした。');

    var left = buffer.getChannelData(0), right = buffer.getChannelData(1);
    var blockSize = 8192;
    var pcm = new Int32Array(blockSize * 2);
    for (var offset = 0; offset < buffer.length; offset += blockSize){
      var count = Math.min(blockSize, buffer.length - offset);
      for (var i = 0; i < count; i++){
        pcm[i * 2] = integerPcm(left[offset + i], 0x800000);
        pcm[i * 2 + 1] = integerPcm(right[offset + i], 0x800000);
      }
      if (!flac.FLAC__stream_encoder_process_interleaved(encoder, pcm.subarray(0, count * 2), count)){
        throw new Error('FLACフレームを生成できませんでした。');
      }
      if (offset % (blockSize * 4) === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (!flac.FLAC__stream_encoder_finish(encoder) || !metadata){
      throw new Error('FLACストリームを確定できませんでした。');
    }
    // シークできない出力なので、終了時のサンプル数とMD5をSTREAMINFOに反映する。
    var info = chunks[0].length === 4 ? chunks[1] : chunks[0].subarray(4);
    var view = new DataView(info.buffer, info.byteOffset, info.byteLength);
    view.setUint8(17, (view.getUint8(17) & 0xf0) | Math.floor(metadata.total_samples / 0x100000000));
    view.setUint32(18, metadata.total_samples);
    for (var byte = 0; byte < 16; byte++){
      view.setUint8(22 + byte, parseInt(metadata.md5sum.slice(byte * 2, byte * 2 + 2), 16));
    }
    return new Blob(chunks, { type: 'audio/flac' });
  } finally {
    flac.FLAC__stream_encoder_delete(encoder);
  }
}

async function encodeAudioExport(buffer, format, wavFormat){
  if (format === 'wav') return encodeWav(buffer, wavFormat);
  var encoder = await loadAudioEncoder(format);
  return format === 'mp3' ? encodeMp3(encoder, buffer) : encodeFlac(encoder, buffer);
}

function wavDuration(project, tracks, loop = null){
  var firstTick = (loop?.start ?? 0) * TICKS_PER_STEP;
  var tickCount = (loop ? loop.end + 1 : project.stepCount) * TICKS_PER_STEP;
  var lastSound = secondsBetweenTicks(project, firstTick, tickCount);
  tracks.forEach(function(track){
    if (track.frozen) return;
    function includeSample(key, tick, sample, stretch = 1){
      if (!sample || tick < firstTick || tick >= tickCount) return;
      var position = groovePosition(project, track, key, tick, firstTick, tickCount);
      var buffer = sampleBuffers.get(sample);
      var frames = track.sampleEdit ? sampleFrameRange(buffer, track.sampleEdit).length : samplerClipFrames(buffer, stretch);
      var duration = frames / buffer.sampleRate;
      lastSound = Math.max(lastSound, secondsBetweenTicks(project, firstTick, position) + duration);
    }
    if (track.type === 'drum' && track.drumKit){
      track.parts.forEach(function(part, row){
        var sample = track.drumKit.samples[part.id];
        if (!sample) return;
        var duration = sampleBuffers.get(sample).duration;
        forEachCompDrumHit(track, part, row, function(patternPart, position){
          if (position < firstTick) return;
          forEachDrumStrike(project, track, patternPart, position, firstTick, tickCount, 0, function(strike){
            lastSound = Math.max(lastSound, secondsBetweenTicks(project, firstTick, strike) + duration);
          });
        });
      });
    } else if (track.type === 'sample'){
      Object.keys(track.hits).forEach(function(tick){ includeSample('sample', Number(tick), track.sample); });
    } else if (track.type === 'sampler'){
      forEachCompNote(track, function(midi, tick, velocity, length){
        if (length !== undefined) return;
        var zone = samplerZone(track.keymap, midi);
        if (zone) includeSample(midi, tick, zone.sample, zone.stretch);
      });
    }
  });
  var tail = 2.5;
  function hasSend(key){
    return tracks.some(function(track){
      if (track.frozen) return false;
      if (track[key] > 0) return true;
      return project.automationEnabled && track.automation[key]?.some(function(point, index, points){
        if (point.value > 0) return true;
        var next = points[index + 1];
        // センドの値は非負なので、いずれかの制御点が正なら区間内でも正になる。
        return point.interpolation === 'bezier' && next && point.tick < tickCount &&
          next.tick > firstTick && point.handles.some(handle => handle.value > 0);
      });
    });
  }
  if (project.reverbEnabled && project.reverbMix > 0 && hasSend('reverbSend')){
    tail = Math.max(tail, REVERB_PRESETS[project.reverbPreset].duration);
  }
  if (project.delayEnabled && project.delayMix > 0 && hasSend('delaySend')){
    tail = Math.max(tail, delayTail(delaySeconds(project), project.delayFeedback));
  }
  var duration = lastSound + tail;
  tracks.forEach(function(track){
    if (track.frozen && !loop){
      var buffer = frozenBuffers.get(track.frozen).full;
      var end = Math.min(project.stepCount, track.frozen.stepCount) * TICKS_PER_STEP;
      var length = secondsBetweenTicks(project, 0, end);
      if (project.stepCount >= track.frozen.stepCount){
        var tail = buffer.duration - secondsBetweenTicks(track.frozen, 0, end);
        length += Math.max(0, tail) * secondsBetweenTicks(project, end, end + 1) /
          secondsBetweenTicks(track.frozen, end, end + 1);
      }
      duration = Math.max(duration, length);
    }
  });
  return duration;
}

async function renderWav(project, tracks, totalSec, routing = 'mix', loop = null, triggers = tracks,
    renderPlugins = snapshotRenderPlugins(project), yieldDuringScheduling = false){
  var sr = routing !== 'freeze' && routing !== 'analysis' && project.wavFormat === 'pcm24' ? 48000 : RENDER_SAMPLE_RATE;
  var settings = project.mastering ?? DEFAULT_MASTERING;
  var useMaximizer = usesMasterBus(project, routing) && settings.maximizer.enabled;
  var off = new OfflineAudioContext(2, Math.ceil(sr * totalSec), sr);
  var audioProject = routing === 'stem' || useMaximizer ? {
    ...project,
    tracks: routing === 'stem' ? tracks : project.tracks,
    ...(useMaximizer && { mastering: structuredClone(settings) }),
  } : project;
  var insertsReady = audioProject.tracks.some(usesTrackInserts);
  if (insertsReady) await loadTrackInserts(off);
  var g = buildGraph(off, false, audioProject, routing, insertsReady, renderPlugins);
  var firstTick = (loop?.start ?? 0) * TICKS_PER_STEP;
  var end = (loop ? loop.end + 1 : project.stepCount) * TICKS_PER_STEP;
  tracks.forEach(function(track){
    if (!track.frozen) return;
    var frozenLoop = track.frozen.loop;
    var useLoop = loop && frozenLoop && loop.start === frozenLoop.start && loop.end === frozenLoop.end;
    startFrozenSource(off, g, track, project, firstTick, 0, end, !!useLoop);
  });
  var sources = new Set(triggers);
  var sliceStarted = performance.now();
  for (var tick = firstTick; tick < end; tick++){
    var time = secondsBetweenTicks(project, firstTick, tick);
    if (routing === 'mix' || routing === 'stem'){
      scheduleDucking(off, g, tick, time, project, tracks, sources, firstTick, end);
    }
    scheduleAutomation(g, tick, time, audioProject);
    scheduleMidiAutomation(g, tick, time, audioProject);
    scheduleTick(off, g, tick, time, project, tracks, firstTick, end);
    if (yieldDuringScheduling && performance.now() - sliceStarted >= 8){
      await new Promise(resolve => setTimeout(resolve, 0));
      sliceStarted = performance.now();
    }
  }
  if (!useMaximizer && !insertsReady) return off.startRendering();
  var maximizer = useMaximizer ? await createMaximizer(off) : null;
  if (maximizer) g.attachMaximizer(maximizer);
  var failed = new Promise(function(_, reject){
    g.setInsertErrorHandler(reject);
    if (maximizer){
      maximizer.onprocessorerror = () => reject(new Error('マキシマイザーの書き出し処理が停止しました。'));
    }
  });
  return Promise.race([off.startRendering(), failed]);
}

function downloadAudioExport(blob, name){
  var url = URL.createObjectURL(blob);
  var link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(function(){ URL.revokeObjectURL(url); }, 5000);
}

function audioExportName(){
  return $('projectName').value.trim() || 'muse-daw-loop';
}

function safeExportName(name){
  return name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
}


function showExportDiagnosis(findings, project, range, renderPlugins){
  var firstTick = (range?.start ?? 0) * TICKS_PER_STEP;
  var endTick = (range ? range.end + 1 : project.stepCount) * TICKS_PER_STEP;
  var firstBar = Math.floor(firstTick / TICKS_PER_BAR) + 1;
  var lastBar = Math.ceil(endTick / TICKS_PER_BAR);
  var barStarts = Array.from({ length: lastBar - firstBar + 1 }, (_, index) =>
    secondsBetweenTicks(project, firstTick, (firstBar + index - 1) * TICKS_PER_BAR));
  var offset = secondsBetweenTicks(project, 0, firstTick);
  function barAt(time){
    return firstBar + Math.max(0, barStarts.findLastIndex(start => start <= time));
  }
  function seconds(time){ return (time + offset).toFixed(3) + '秒'; }
  var items = findings.map(function(item){
    var start = item.first / item.rate, end = item.end / item.rate;
    var fromBar = barAt(start), toBar = barAt((item.end - 1) / item.rate);
    var measure = '第' + fromBar + (fromBar === toBar ? '' : '〜' + toBar) + '小節';
    var location = (item.track ?? 'マスター出力') + ' ／ ' + measure + ' ／ ' + seconds(start) + '〜' + seconds(end);
    var title, hint;
    if (item.kind === 'peak'){
      var db = 20 * Math.log10(item.value);
      title = (item.value >= 1 ? 'クリッピングの恐れ' : '0 dBFS に近いピーク') +
        '（' + db.toFixed(2) + ' dBFS、' + seconds(item.peakFrame / item.rate) + '）';
      hint = (item.track === null ? 'マスター音量やエフェクトの出力' : 'トラック音量やエフェクトの出力') + 'を下げてください。';
    } else if (item.kind === 'silence'){
      title = '無音区間';
      hint = '意図した無音か確認してください。';
    } else if (item.kind === 'quiet' || item.kind === 'quiet-track'){
      title = item.kind === 'quiet-track' ? '音量が小さいトラック' : '音量が小さい区間';
      hint = 'トラックやマスターの音量、オートメーションを確認してください。';
    } else {
      title = 'DCオフセット';
      hint = '音源やエフェクトを確認し、必要に応じて低域カットを適用してください。';
    }
    var row = document.createElement('li');
    var heading = document.createElement('strong');
    heading.textContent = title;
    row.append(heading, document.createElement('br'), location, document.createElement('br'), hint);
    return row;
  });
  var results = $('exportDiagnosisResults');
  results.replaceChildren(...items);
  results.hidden = items.length === 0;
  $('exportDiagnosisStatus').textContent = (items.length ? items.length + '件の問題が見つかりました。' :
    '問題は見つかりませんでした') + pluginBypassStatus(renderPlugins);
}

function openAudioExport(stems, section = null){
  var dialog = $('audioExportDialog');
  if (dialog.open) return;
  var report = $('exportDiagnosisStatus'), warning = $('exportDiagnosisWarning'), results = $('exportDiagnosisResults');
  var diagnose = $('btnRunExportDiagnosis'), submit = $('btnConfirmAudioExport'), close = $('btnCloseAudioExport');
  var format = stems ? state.audioFormat : 'wav';
  var title = stems ? 'ステム書き出し' : 'WAV書き出し';
  $('audioExportTitle').textContent = title + (section ? '（' + section.name + '）' : '');
  var pendingExport = null;
  var busy = false;
  function setBusy(value){
    busy = value;
    diagnose.disabled = submit.disabled = close.disabled = value;
  }
  async function run(write){
    if (busy) return;
    setBusy(true);
    try {
      if (write && pendingExport){
        await pendingExport();
        return;
      }
      warning.hidden = results.hidden = true;
      results.replaceChildren();
      submit.textContent = '書き出す';
      pendingExport = null;
      var project = { ...snapshotRenderProject(), ...captureGenreMaster(),
        quality: { ...state.quality }, chorus: { ...state.chorus } };
      if (format !== 'wav') project.wavFormat = 'legacy';
      var range = section ? sectionRange(section, project.stepCount) : null;
      var mixTracks = audibleTracks(project);
      var tracks = stems ? stemTracks(project) : mixTracks;
      if (stems && !tracks.length) throw new Error('書き出せるトラックがありません。');
      var renderPlugins = snapshotRenderPlugins(project);
      var name = safeExportName(audioExportName() + (section ? '_' + section.name : ''));
      var end = (range ? range.end + 1 : project.stepCount) * TICKS_PER_STEP;
      var arrangement = secondsBetweenTicks(project, (range?.start ?? 0) * TICKS_PER_STEP, end);
      var mixDuration = wavDuration(project, mixTracks, range);
      report.textContent = 'マスター出力を診断しています…';
      var mix = await renderWav(project, mixTracks, mixDuration, 'mix', range, mixTracks, renderPlugins, true);
      var findings = await inspectExportAudio(mix, arrangement);
      if (stems) mix = null;
      var stemDuration = stems ? wavDuration(project, tracks) : mixDuration;
      for (var track of tracks){
        report.textContent = '診断中（' + track.name + '）…';
        var trackAudio = await renderWav(project, [track], stemDuration, 'stem', range, tracks, renderPlugins, true);
        var trackFindings = await inspectExportAudio(trackAudio, arrangement, track.name);
        findings.push(...trackFindings);
        trackAudio = null;
      }
      showExportDiagnosis(findings, project, range, renderPlugins);
      pendingExport = async function(){
        finishTakeRecording();
        report.textContent = title + 'を処理しています…';
        if (stems){
          await exportStems(project, tracks, stemDuration, name, renderPlugins);
        } else {
          var filename = name + '.wav';
          downloadAudioExport(encodeWav(mix, project.wavFormat === 'pcm24' ? 'pcm24' : 'pcm16'), filename);
          setStatus('WAVを書き出しました（' + filename + '、約' + mixDuration.toFixed(1) + '秒）。' +
            pluginBypassStatus(renderPlugins));
        }
        dialog.close();
      };
      if (findings.length){
        warning.textContent = '診断で問題が見つかりました。このまま書き出す場合は「警告を確認して書き出す」を選択してください。';
        warning.hidden = false;
        submit.textContent = '警告を確認して書き出す';
      } else if (write) {
        await pendingExport();
      }
    } catch (err){
      pendingExport = null;
      results.hidden = true;
      submit.textContent = '書き出す';
      report.textContent = '';
      warning.textContent = title + 'の処理に失敗しました。' + err.message;
      warning.hidden = false;
    } finally {
      setBusy(false);
      if (dialog.open) (warning.hidden ? diagnose : close).focus();
    }
  }
  diagnose.onclick = () => void run(false);
  submit.onclick = () => void run(true);
  close.onclick = () => dialog.close();
  dialog.oncancel = function(event){ if (busy) event.preventDefault(); };
  dialog.onclose = function(){
    if (dialog.open) return;
    pendingExport = null;
    diagnose.onclick = submit.onclick = close.onclick = null;
  };
  report.textContent = warning.textContent = '';
  warning.hidden = results.hidden = true;
  results.replaceChildren();
  submit.textContent = '書き出す';
  dialog.showModal();
}

async function exportMaster(section = null, format = state.audioFormat){
  if (format === 'wav'){
    openAudioExport(false, section);
    return;
  }
  finishTakeRecording();
  var label = format.toUpperCase();
  if (!section) $('btnExport').disabled = true;
  setStatus(label + 'を書き出しています…');
  try {
    var project = snapshotRenderProject();
    project.wavFormat = 'legacy';
    var renderPlugins = snapshotRenderPlugins(project);
    var tracks = audibleTracks(project);
    var range = section ? sectionRange(section, project.stepCount) : null;
    var totalSec = wavDuration(project, tracks, range);
    var name = safeExportName(audioExportName() + (section ? '_' + section.name : '')) + '.' + format;
    var buffer = await renderWav(project, tracks, totalSec, 'mix', range, tracks, renderPlugins);
    downloadAudioExport(await encodeAudioExport(buffer, format, 'pcm16'), name);
    setStatus(label + 'を書き出しました（' + name + '、約' + totalSec.toFixed(1) + '秒）。' + pluginBypassStatus(renderPlugins));
  } catch (err){
    setStatus(label + '書き出しに失敗しました: ' + err.message);
  } finally {
    if (!section) $('btnExport').disabled = false;
  }
}

/* ---------- 動画付き書き出し ---------- */
var videoExportSizes = { landscape: [1280, 720], portrait: [720, 1280], square: [720, 720] };
var videoExportSampleRate = 48000;
var videoExportEncoder;

function loadVideoExportEncoder(){
  videoExportEncoder ??= new Promise(function(resolve, reject){
    var script = document.createElement('script');
    script.src = 'vendor/mediabunny.min.js';
    script.onload = () => resolve(window.Mediabunny);
    script.onerror = function(){
      script.remove();
      reject(new Error('動画エンコーダーを読み込めませんでした。'));
    };
    document.head.appendChild(script);
  }).catch(function(err){
    videoExportEncoder = undefined;
    throw err;
  });
  return videoExportEncoder;
}

async function videoExportFormat(encoder, canvas){
  var player = document.createElement('video');
  var formats = [
    { mime: 'video/mp4;codecs=avc1.42001f,mp4a.40.2', extension: 'mp4',
      video: 'avc', audio: 'aac', container: encoder.Mp4OutputFormat },
    { mime: 'video/webm;codecs=vp8,opus', extension: 'webm',
      video: 'vp8', audio: 'opus', container: encoder.WebMOutputFormat },
  ];
  for (var format of formats){
    if (player.canPlayType(format.mime) &&
        await encoder.canEncodeVideo(format.video, { width: canvas.width, height: canvas.height }) &&
        await encoder.canEncodeAudio(format.audio, { numberOfChannels: 2, sampleRate: videoExportSampleRate })){
      return format;
    }
  }
  throw new Error('このブラウザは音声付きの MP4 または WebM のエンコード・再生に対応していません。');
}

function createVideoWaveform(canvas, buffer, { waveColor, background }){
  var ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('この環境では波形を描画できません。');
  var { width, height } = canvas;
  var left = buffer.getChannelData(0);
  var right = buffer.getChannelData(1);
  var bars = 120;
  var spacing = width * 0.8 / bars;
  var windowFrames = Math.ceil(buffer.sampleRate * 0.04);
  return function(seconds){
    var first = Math.floor(seconds * buffer.sampleRate) - Math.floor(windowFrames / 2);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = waveColor;
    for (var bar = 0; bar < bars; bar++){
      var start = Math.max(0, first + Math.floor(bar * windowFrames / bars));
      var end = Math.min(buffer.length, first + Math.floor((bar + 1) * windowFrames / bars));
      var peak = 0;
      for (var frame = start; frame < end; frame++){
        peak = Math.max(peak, Math.abs(left[frame]), Math.abs(right[frame]));
      }
      var amplitude = Math.max(2, Math.min(peak, 1) * height * 0.65);
      ctx.fillRect(width * 0.1 + bar * spacing, (height - amplitude) / 2, spacing * 0.65, amplitude);
    }
  };
}

function clipVideoAudio(buffer, offset){
  var firstFrame = Math.round(offset * buffer.sampleRate);
  if (!firstFrame) return buffer;
  var clip = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels,
    length: buffer.length - firstFrame, sampleRate: buffer.sampleRate });
  for (var channel = 0; channel < buffer.numberOfChannels; channel++){
    clip.copyToChannel(buffer.getChannelData(channel).subarray(firstFrame), channel);
  }
  return clip;
}

async function encodeWaveformVideo(encoder, canvas, buffer, settings, format, onProgress){
  var draw = createVideoWaveform(canvas, buffer, settings);
  var output = new encoder.Output({ format: new format.container(), target: new encoder.BufferTarget() });
  var video = new encoder.CanvasSource(canvas, { codec: format.video, bitrate: 1800000, alpha: 'discard' });
  var audio = new encoder.AudioBufferSource({ codec: format.audio, bitrate: 160000 });
  output.addVideoTrack(video);
  output.addAudioTrack(audio);
  var fps = 30;
  var frames = Math.ceil(buffer.duration * fps);

  async function writeFrames(){
    for (var frame = 0; frame < frames; frame++){
      var time = frame / fps;
      var duration = Math.min(1 / fps, buffer.duration - time);
      draw(time + duration / 2);
      await video.add(time, duration);
      onProgress((frame + 1) / frames);
    }
    video.close();
  }

  try {
    await output.start();
    // 音声と同じ時刻を各映像フレームに付け、処理速度に関係なく同期させる。
    await Promise.all([writeFrames(), audio.add(buffer).then(() => audio.close())]);
    await output.finalize();
    return new Blob([output.target.buffer], { type: 'video/' + format.extension });
  } catch (err){
    await output.cancel();
    console.error(err);
    throw new Error('動画のエンコードに失敗しました。ブラウザのエンコーダーが処理を完了できませんでした。');
  }
}

function bindVideoExport(){
  var dialog = $('videoExportDialog');
  var range = $('videoExportRange');
  var start = $('videoExportStart');
  var end = $('videoExportEnd');
  var fields = $('videoExportFields');
  var submit = $('videoExportSubmit');
  var close = $('videoExportClose');
  var status = $('videoExportStatus');
  var progress = $('videoExportProgress');
  var error = $('videoExportError');
  function syncRange(){
    var custom = range.value === 'steps';
    $('videoExportSteps').hidden = !custom;
    start.disabled = end.disabled = !custom;
  }
  range.onchange = syncRange;
  $('btnVideoExport').onclick = function(){
    start.max = end.max = state.stepCount;
    if (start.valueAsNumber > state.stepCount) start.value = 1;
    if (!end.value || end.valueAsNumber > state.stepCount) end.value = state.stepCount;
    syncRange();
    error.hidden = progress.hidden = true;
    status.textContent = '';
    dialog.showModal();
  };
  close.onclick = () => dialog.close();
  dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
  $('videoExportForm').onsubmit = async function(event){
    event.preventDefault();
    if (submit.disabled) return;
    error.hidden = true;
    progress.hidden = true;
    status.textContent = '';
    var custom = range.value === 'steps';
    var firstStep = start.valueAsNumber;
    var lastStep = end.valueAsNumber;
    if (custom && (!Number.isInteger(firstStep) || !Number.isInteger(lastStep) ||
        firstStep < 1 || lastStep < firstStep || lastStep > state.stepCount)){
      error.textContent = '開始・終了ステップを 1〜' + state.stepCount + ' の範囲で順に指定してください。';
      error.hidden = false;
      return;
    }
    var canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = videoExportSizes[$('videoExportSize').value];
    var settings = { waveColor: $('videoExportWave').value, background: $('videoExportBackground').value };
    fields.disabled = submit.disabled = close.disabled = true;
    try {
      if (!window.isSecureContext){
        throw new Error('動画の書き出しには HTTPS または localhost で開いたページが必要です。');
      }
      if (!window.VideoEncoder || !window.AudioEncoder || !window.OfflineAudioContext){
        throw new Error('このブラウザは動画と音声をエンコードする WebCodecs に対応していません。');
      }
      progress.hidden = false;
      progress.removeAttribute('value');
      status.textContent = '動画の書き出しを準備しています…';
      finishTakeRecording();
      var project = { ...snapshotRenderProject(), wavFormat: 'pcm24' };
      var plugins = snapshotRenderPlugins(project);
      var tracks = audibleTracks(project);
      var offset = custom ? secondsBetweenTicks(project, 0, (firstStep - 1) * TICKS_PER_STEP) : 0;
      var total = custom ? secondsBetweenTicks(project, 0, lastStep * TICKS_PER_STEP) : wavDuration(project, tracks);
      var basename = safeExportName(audioExportName());
      var encoder = await loadVideoExportEncoder();
      var format = await videoExportFormat(encoder, canvas);
      var name = basename + '.' + format.extension;
      status.textContent = '音声をレンダリングしています…';
      var buffer = await renderWav(project, tracks, total, 'mix', null, tracks, plugins);
      status.textContent = '動画をエンコードしています…';
      progress.value = 0;
      var blob = await encodeWaveformVideo(encoder, canvas, clipVideoAudio(buffer, offset), settings, format, function(ratio){
        var percent = Math.floor(ratio * 99);
        if (progress.value !== percent) progress.value = percent;
        if (ratio === 1) status.textContent = '動画ファイルを作成しています…';
      });
      progress.value = 100;
      downloadAudioExport(blob, name);
      var message = '動画を書き出しました（' + name + '）。' + pluginBypassStatus(plugins);
      status.textContent = message;
      setStatus(message);
    } catch (err){
      progress.hidden = true;
      status.textContent = '';
      var reason = err instanceof DOMException ? 'ブラウザの音声処理または動画のエンコードを開始・継続できませんでした。'
        : err.message;
      error.textContent = '動画の書き出しに失敗しました。' + reason;
      error.hidden = false;
    } finally {
      fields.disabled = submit.disabled = close.disabled = false;
    }
  };
}

/* ステムを無圧縮のZIPにまとめ、ブラウザから一度にダウンロードする。 */
var zipCrcTable = Uint32Array.from({ length: 256 }, function(_, byte){
  for (var bit = 0; bit < 8; bit++) byte = (byte >>> 1) ^ ((byte & 1) ? 0xedb88320 : 0);
  return byte;
});

async function zipEntry(name, blob, offset){
  var filename = new TextEncoder().encode(name);
  if (filename.length > 0xffff || offset + 30 + filename.length + blob.size > 0xffffffff){
    throw new Error('ZIPに格納できるサイズを超えています。');
  }
  var crc = 0xffffffff;
  var reader = blob.stream().getReader();
  for (var chunk = await reader.read(); !chunk.done; chunk = await reader.read()){
    for (var byte of chunk.value) crc = (crc >>> 8) ^ zipCrcTable[(crc ^ byte) & 0xff];
  }
  crc ^= 0xffffffff;

  var local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(4, 20, true);
  local.setUint16(6, 0x800, true); // UTF-8ファイル名
  local.setUint16(12, 0x21, true); // DOS日付の最小値（1980-01-01）
  local.setUint32(14, crc, true);
  local.setUint32(18, blob.size, true);
  local.setUint32(22, blob.size, true);
  local.setUint16(26, filename.length, true);

  var central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint16(4, 20, true);
  new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(local.buffer, 4, 26));
  central.setUint32(42, offset, true);

  return {
    file: new Blob([local.buffer, filename, blob]),
    directory: new Blob([central.buffer, filename]),
  };
}

function finishZip(files, directory, offset){
  var directoryBlob = new Blob(directory);
  if (offset + directoryBlob.size + 22 > 0xffffffff){
    throw new Error('ZIPに格納できるサイズを超えています。');
  }
  var end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directoryBlob.size, true);
  end.setUint32(16, offset, true);
  return new Blob([...files, directoryBlob, end.buffer], { type: 'application/zip' });
}

/** @param {typeof state} project */
function stemTracks(project){
  var folderSolo = project.tracks.some(track => trackFolder(track, project)?.solo);
  // フォルダをソロにしたときは、ミックスと同じトラックを個別に書き出す。
  return folderSolo ? audibleTracks(project) : project.tracks.filter(track => !trackMuted(track, project));
}

async function exportStems(project, tracks, totalSec, projectName, renderPlugins){
  var format = project.audioFormat;
  var wavFormat = project.wavFormat === 'pcm24' ? 'pcm24' : 'float32';
  var files = [], directory = [], usedNames = new Set(), offset = 0;

  for (var track of tracks){
    var message = 'ステムを書き出しています（' + (files.length + 1) + '/' + tracks.length + '、' + track.name + '）…';
    $('exportDiagnosisStatus').textContent = message;
    setStatus(message);
    var base = projectName + '_' + safeExportName(track.name);
    var name = base + '.' + format;
    for (var suffix = 2; usedNames.has(name.toLowerCase()); suffix++){
      name = base + '_' + suffix + '.' + format;
    }
    usedNames.add(name.toLowerCase());
    var buffer = await renderWav(project, [track], totalSec, 'stem', null, tracks, renderPlugins, true);
    // 標準ステムは引き続き浮動小数点でピークを保持する。
    var entry = await zipEntry(name, await encodeAudioExport(buffer, format, wavFormat), offset);
    files.push(entry.file);
    directory.push(entry.directory);
    offset += entry.file.size;
  }

  downloadAudioExport(finishZip(files, directory, offset), projectName + '_ステム.zip');
  setStatus('ステムの書き出しが完了しました（' + files.length + 'トラック）。' + pluginBypassStatus(renderPlugins));
}

/* ---------- MIDI書き出し ---------- */
function midiDelta(ticks){
  var bytes = [ticks & 0x7f];
  while ((ticks >>>= 7) > 0) bytes.unshift((ticks & 0x7f) | 0x80);
  return bytes;
}

function midiChunk(type, data){
  var chunk = new Uint8Array(8 + data.length);
  for (var i = 0; i < 4; i++) chunk[i] = type.charCodeAt(i);
  new DataView(chunk.buffer).setUint32(4, data.length);
  chunk.set(data, 8);
  return chunk;
}

function encodeMidi(){
  var ticksPerQuarter = state.midiTempos ? 9600 : 480;
  var ticksPerStep = ticksPerQuarter / 4;
  var ticksPerPosition = ticksPerStep / TICKS_PER_STEP;
  var positionCount = state.stepCount * TICKS_PER_STEP;
  var endTick = positionCount * ticksPerPosition;

  function noteTrack(track, port, channel, controls, positions){
    var encodedName = new TextEncoder().encode(track.name);
    var bytes = [0, 0xff, 0x03, ...midiDelta(encodedName.length), ...encodedName];
    if (port) bytes.push(0, 0xff, 0x21, 1, port);
    controls.forEach(function(control){
      bytes.push(0, 0xb0 | channel, control[0], control[1]);
    });
    var lastTick = 0;

    var events = [];
    var nextNoteOn = new Map();
    positions.filter(function(event){ return event.position < positionCount; }).map(function(event){
      var position = event.strike ?? groovePosition(state, track, event.key, event.position, 0, positionCount);
      return {
        tick: Math.min(Math.round(position * ticksPerPosition), endTick - 1),
        note: event.note,
        velocity: event.strike === undefined
          ? grooveVelocity(state, track, event.key, event.position, event.velocity) : event.velocity,
        length: event.length === undefined ? ticksPerStep : Math.max(1, Math.round(event.length * ticksPerPosition)),
      };
    }).sort(function(a, b){ return b.tick - a.tick; }).forEach(function(event){
      var tick = event.tick;
      var note = event.note;
      // 同じピッチが重なる場合は、次の発音時に先にノートオフを送る。
      var next = nextNoteOn.get(note) ?? endTick;
      if (next === tick) return;
      events.push({ tick: tick, status: 0x90, note: note, velocity: event.velocity });
      events.push({ tick: Math.min(tick + event.length, next), status: 0x80, note: note, velocity: 0 });
      nextNoteOn.set(note, tick);
    });
    Object.entries(track.midiAutomation ?? {}).forEach(function([key, lane]){
      var previous;
      var positions = lane.interpolation === 'step' ?
        (state.midiTempos ? lane.points.map(point => point.tick) : [0, ...lane.points.map(point => point.tick)]) :
        Array.from({ length: positionCount * MIDI_SAMPLES_PER_TICK }, (_, index) => index / MIDI_SAMPLES_PER_TICK);
      for (var position of positions){
        var tick = Math.round(position * ticksPerPosition);
        if (tick >= endTick) break;
        var value = Math.round(midiLaneValue(key, lane, position));
        if (value === previous) continue;
        previous = value;
        events.push(key === 'pitch'
          ? { tick, status: 0xe0, note: value & 0x7f, velocity: value >> 7, order: 1 }
          : { tick, status: 0xb0, note: MIDI_LANES[key].controller, velocity: value, order: 1 });
      }
    });
    // 同時刻のノートオフ、コントローラー、ノートオンの順序を保つ。
    function eventOrder(event){ return event.order ?? (event.status === 0x80 ? 0 : 2); }
    events.sort(function(a, b){ return a.tick - b.tick || eventOrder(a) - eventOrder(b); });
    events.forEach(function(event){
      bytes.push(...midiDelta(event.tick - lastTick), event.status | channel, event.note, event.velocity);
      lastTick = event.tick;
    });
    // 末尾が休符でも選択中のステップ数までトラックを保持する。
    bytes.push(...midiDelta(endTick - lastTick), 0xff, 0x2f, 0);
    return midiChunk('MTrk', bytes);
  }

  var tempoTrack = [];
  var boundaries = tempoBoundaries(state, positionCount);
  if (boundaries[0] !== 0) boundaries.unshift(0);
  var previousTempo;
  var timing = [];
  boundaries.forEach(function(tick, index){
    var next = boundaries[index + 1] ?? positionCount;
    // 区間の再生時間を保つ平均テンポを標準MIDIのテンポイベントに変換する。
    var us = Math.round(secondsBetweenTicks(state, tick, next) * 1000000 * TICKS_PER_BEAT / (next - tick));
    if (us === previousTempo) return;
    previousTempo = us;
    timing.push({ tick, bytes: [0xff, 0x51, 3, us >> 16, (us >> 8) & 0xff, us & 0xff] });
  });
  (state.midiMeters ?? [meterAt(state, 0)]).forEach(function({ tick, numerator, denominator }){
    timing.push({ tick, bytes: [0xff, 0x58, 4, numerator, Math.log2(denominator), 24, 8] });
  });
  var masterVolume = Math.round(state.master * 0x3fff);
  // Universal Real-Time SysEx の Master Volume。
  tempoTrack.push(0, 0xf0, 7, 0x7f, 0x7f, 0x04, 0x01, masterVolume & 0x7f, masterVolume >> 7, 0xf7);
  // MIDI に音声リミッターはないため、再現用に設定をテキストで保存する。
  var limiterInfo = new TextEncoder().encode(
    'muse-daw limiter: ' + (state.limiter.enabled ? 'on' : 'off') + ', strength=' + state.limiter.strength
  );
  tempoTrack.push(0, 0xff, 0x01, ...midiDelta(limiterInfo.length), ...limiterInfo);
  var lastTimingTick = 0;
  timing.sort((a, b) => a.tick - b.tick).forEach(function(event){
    var tick = Math.round(event.tick * ticksPerPosition);
    if (tick >= endTick) return;
    tempoTrack.push(...midiDelta(tick - lastTimingTick), ...event.bytes);
    lastTimingTick = tick;
  });
  tempoTrack.push(...midiDelta(endTick - lastTimingTick), 0xff, 0x2f, 0);
  function midiPan(pan){ return 64 + Math.round(pan * (pan < 0 ? 64 : 63)); }
  var drumPort = 0, pitchedCount = 0;
  var soloActive = anySolo();
  var tracks = state.tracks.filter(function(track){ return track.type !== 'sample'; }).map(function(track){
    var positions = [];
    var audible = trackAudible(track, soloActive);
    if (track.type === 'drum'){
      var partSolo = hasPartSolo(track);
      if (audible){
        track.parts.forEach(function(part, row){
          if (!partAudible(part, partSolo)) return;
          forEachCompDrumHit(track, part, row, function(patternPart, position){
            forEachDrumStrike(state, track, patternPart, position, 0, positionCount, 0, function(strike, velocity, length){
              positions.push({ note: DRUM_MIDI_NOTES[row], position: position, strike: strike, velocity: velocity, length: length });
            });
          });
        });
      }
      // キットごとにポートを分け、同じドラム音のノートオフが干渉しないようにする。
      var controls = [];
      track.parts.forEach(function(part, row){
        var note = DRUM_MIDI_NOTES[row];
        // GS のドラム音単位のレベル (1Ah) とパン (1Ch)。
        controls.push([99, 0x1a], [98, note], [6, Math.round(part.vol * 127)],
                      [99, 0x1c], [98, note], [6, Math.max(1, midiPan(part.pan))]);
      });
      controls.push([99, 127], [98, 127]);
      return noteTrack(track, drumPort++, 9, controls, positions);
    }
    if (audible){
      forEachCompNote(track, function(note, position, velocity, length){
        var release = position + (length ?? TICKS_PER_STEP);
        var end = compNoteEnd(track, position, release);
        positions.push({ key: note, note: note, position: position, velocity: velocity,
          length: end < release ? end - position : length });
      });
    }
    var port = Math.floor(pitchedCount / 15);
    var channel = pitchedCount++ % 15;
    if (channel >= 9) channel++;
    var controls = [];
    if (!track.midiAutomation?.cc7) controls.push([7, Math.round(track.vol * 127)]);
    if (!track.midiAutomation?.cc10) controls.push([10, midiPan(track.pan)]);
    if (track.midiAutomation?.pitch){
      // RPN 0: ピッチベンド感度をシンセと同じ ±2 半音に設定する。
      controls.push([101, 0], [100, 0], [6, 2], [38, 0], [101, 127], [100, 127]);
    }
    return noteTrack(track, port, channel, controls, positions);
  });
  var count = tracks.length + 1;
  return new Blob([
    midiChunk('MThd', [0, 1, count >> 8, count & 0xff, ticksPerQuarter >> 8, ticksPerQuarter & 0xff]),
    midiChunk('MTrk', tempoTrack),
    ...tracks,
  ], { type: 'audio/midi' });
}

function exportMidi(){
  finishTakeRecording();
  var name = ($('projectName').value.trim() || 'muse-daw-loop').replace(/[\\/:*?"<>|]/g, '_') + '.mid';
  var url = URL.createObjectURL(encodeMidi());
  var link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(function(){ URL.revokeObjectURL(url); }, 5000);
  setStatus('MIDIを書き出しました（' + name + '）。');
}

/* ---------- コントロール同期 ---------- */
function panLabel(v){ return v === 0 ? '中央' : (v < 0 ? '左' + (-v) : '右' + v); }
var masterFxSliders = [
  { effect: 'limiter', key: 'strength', id: 'limiterStrength', decimals: 0, unit: '%' },
  { effect: 'compressor', key: 'strength', id: 'compressorStrength', decimals: 0, unit: '%' },
  { effect: 'chorus', key: 'depth', id: 'chorusDepth', decimals: 1, unit: ' ms' },
  { effect: 'chorus', key: 'rate', id: 'chorusRate', decimals: 1, unit: ' Hz' },
];
function mountMasteringControls(){
  function bindFields(container, fields, prefix, selectValues){
    fields.forEach(function([key, label, min, max, step]){
      var field = document.createElement('label');
      var input = document.createElement('input');
      Object.assign(input, { type: 'number', id: prefix + '-' + key, min, max, step });
      field.append(label + ' ', input);
      container.append(field);
      input.onchange = trackEdit(function(){
        var values = selectValues();
        var candidate = this.valueAsNumber;
        var valid = inRange(candidate, min, max) &&
          (key !== 'lowHz' || candidate < values.highHz) &&
          (key !== 'highHz' || candidate > values.lowHz);
        if (valid){
          values[key] = candidate;
          refreshEditedMaster();
        } else {
          this.value = values[key];
        }
        $('masteringStatus').value = valid ? '' : '範囲内の値を入力し、低いクロスオーバー周波数を高い方より小さくしてください。';
      });
    });
  }
  bindFields($('masteringCrossovers'), CROSSOVER_FIELDS, 'crossover', () => state.mastering.multiband);
  MASTER_BANDS.forEach(function(name, index){
    var fieldset = document.createElement('fieldset');
    var legend = document.createElement('legend');
    legend.textContent = name;
    var row = document.createElement('div');
    row.className = 'loudness-row';
    fieldset.append(legend, row);
    $('masteringBands').append(fieldset);
    bindFields(row, BAND_FIELDS, 'band' + index, () => state.mastering.multiband.bands[index]);
  });
  bindFields($('maximizerParameters'), MAXIMIZER_FIELDS, 'maximizer', () => state.mastering.maximizer);
  var target = /** @type {HTMLInputElement} */ ($('targetLufs'));
  target.onchange = trackEdit(function(){
    if (!target.validity.valid){
      target.value = String(state.mastering.targetLufs ?? '');
      $('masteringStatus').textContent = '目標ラウドネスを -36〜-5 LUFS の範囲で入力してください。';
      return;
    }
    if (target.value) state.mastering.targetLufs = target.valueAsNumber;
    else delete state.mastering.targetLufs;
    refreshEditedMaster();
  });
  $('masterStems').onchange = trackEdit(function(){
    state.mastering.applyToStems = this.checked;
    refreshEditedMaster();
  });
  ['multiband', 'maximizer'].forEach(function(effect){
    $(effect + 'Enabled').onchange = trackEdit(function(){
      state.mastering[effect].enabled = this.checked;
      refreshEditedMaster();
    });
  });
}

function syncMasteringControls(){
  function syncFields(fields, prefix, values){
    fields.forEach(([key]) => { $(prefix + '-' + key).value = values[key]; });
  }
  var { multiband, maximizer } = state.mastering;
  $('targetLufs').value = state.mastering.targetLufs ?? '';
  $('masterStems').checked = state.mastering.applyToStems === true;
  syncMasterComparison();
  syncLoudnessTarget();
  $('multibandEnabled').checked = multiband.enabled;
  $('maximizerEnabled').checked = maximizer.enabled;
  $('compressorEnabled').disabled = $('compressorStrength').disabled = multiband.enabled;
  $('limiterEnabled').disabled = $('limiterStrength').disabled = maximizer.enabled;
  $('masteringStatus').value = '';
  syncFields(CROSSOVER_FIELDS, 'crossover', multiband);
  multiband.bands.forEach((band, index) => syncFields(BAND_FIELDS, 'band' + index, band));
  syncFields(MAXIMIZER_FIELDS, 'maximizer', maximizer);
}
function syncMasterFxControls(){
  syncMasteringControls();
  $('limiterEnabled').checked = state.limiter.enabled;
  $('compressorEnabled').checked = state.compressor.enabled;
  $('chorusEnabled').checked = state.chorus.enabled;
  masterFxSliders.forEach(function(slider){
    var value = state[slider.effect][slider.key];
    $(slider.id).value = value;
    $(slider.id + 'Val').textContent = value.toFixed(slider.decimals) + slider.unit;
  });
}
function syncMetronomeControls(){
  $('metronomeEnabled').checked = state.metronome.enabled;
  $('countInEnabled').checked = state.metronome.countIn;
  var volume = Math.round(state.metronome.volume * 100);
  $('metronomeVolume').value = volume;
  $('metronomeVolumeVal').textContent = volume + '%';
  updateClickLevels();
}
var syncMasterQualityControls;

function syncMidiTimingControls(){
  var meter = meterAt(state, 0);
  $('midiMeter').textContent = meter.numerator + '/' + meter.denominator +
    (state.midiMeters?.length > 1 ? '（拍子変更あり）' : '');
  var bpm = /** @type {HTMLInputElement} */ ($('bpm'));
  bpm.min = String(Math.min(60, state.bpm));
  bpm.max = String(Math.max(180, state.bpm));
  bpm.value = String(state.bpm);
  $('bpmVal').textContent = state.bpm + (state.tempoMap.length || state.midiTempos?.length > 1 ? '（テンポ変更あり）' : '');
  updateScorePlayhead();
}

function syncControls(){
  syncMasterQualityControls();
  $('audioFormat').value = state.audioFormat;
  $('wavFormat').value = state.wavFormat;
  syncAudioExportControls();
  syncMidiEnabled();
  syncHarmonyControls();
  syncMetronomeControls();
  syncMidiTimingControls();
  syncGrooveControls();
  syncMasterFaders();
  syncMasterFxControls();
  syncSpatialFxControls();
}

function syncGrooveControls(){
  // 保存値は従来どおり、16分音符の長さに対する遅延の割合。
  $('swing').value = 50 + grooveSwing(state, grooveTrack) * 50;
  $('swingVal').textContent = $('swing').value + '%';
  var humanize = grooveHumanize(state, grooveTrack);
  $('humanizePreset').value = humanize.preset;
  $('humanizeAmount').value = humanize.amount;
  $('humanizeAmountVal').textContent = humanize.amount + '%';
  var mixed = !grooveTrack && state.tracks.some(function(track){
    var settings = grooveHumanize(state, track);
    return settings.enabled !== humanize.enabled || (settings.enabled &&
      (settings.preset !== humanize.preset || settings.amount !== humanize.amount));
  });
  var button = $('btnHumanize');
  button.setAttribute('aria-pressed', mixed ? 'mixed' : String(humanize.enabled));
  button.textContent = humanize.enabled && !mixed ? 'ヒューマナイズ解除' : 'ヒューマナイズ適用';
  syncGrooveTemplateControls();
}

function syncGrooveTemplateControls(){
  var settings = grooveSettings(state, grooveTrack);
  var select = $('grooveTemplate');
  select.replaceChildren(...Object.entries(GROOVE_PRESETS).map(function([id, template]){
    return new Option(template.name, id);
  }), ...state.grooveTemplates.map(function(template, index){
    return new Option(template.name + '（抽出）', 'user:' + index);
  }));
  select.value = settings.template;
  $('grooveAmount').value = settings.amount;
  $('grooveAmountVal').textContent = settings.amount + '%';
  var mixed = !grooveTrack && state.tracks.some(function(track){
    var other = grooveSettings(state, track);
    return other.enabled !== settings.enabled || (other.enabled &&
      (other.template !== settings.template || other.amount !== settings.amount));
  });
  var button = $('btnGroove');
  button.setAttribute('aria-pressed', mixed ? 'mixed' : String(settings.enabled));
  button.textContent = settings.enabled && !mixed ? 'グルーヴ解除' : 'グルーヴ適用';
}

function updateGrooveTemplate(changes){
  updateGroove('groove', { ...grooveSettings(state, grooveTrack), ...changes });
}

function extractGrooveTemplate(){
  if (!grooveTrack){
    setStatus('適用対象で、グルーヴを抽出するトラックを選んでください。');
    $('grooveTrack').focus();
    return;
  }
  var field = $('grooveName');
  var name = field.value.trim();
  if (!name){
    setStatus('テンプレート名を入力してください。');
    field.focus();
    return;
  }
  var length = state.stepCount;
  var totals = Array(length).fill(0);
  var counts = Array(length).fill(0);
  trackEvents(grooveTrack).forEach(function(event){
    if (event.tick >= length * TICKS_PER_STEP) return;
    var step = Math.round(event.tick / TICKS_PER_STEP);
    var slot = step % length;
    totals[slot] += event.tick - step * TICKS_PER_STEP;
    counts[slot]++;
  });
  if (!counts.some(Boolean)){
    setStatus('現在のパターンに抽出できる音がありません。');
    return;
  }
  var offsets = totals.map(function(total, slot){ return counts[slot] ? total / counts[slot] : null; });
  state.grooveTemplates = [...state.grooveTemplates, { name: name, offsets: offsets }];
  syncGrooveTemplateControls();
  field.value = '';
  setStatus('グルーヴテンプレート「' + name + '」を保存しました。');
}

function syncGrooveTracks(){
  if (!state.tracks.includes(grooveTrack)) grooveTrack = null;
  var select = $('grooveTrack');
  select.replaceChildren(new Option('全トラック', ''), ...state.tracks.map(function(track, index){
    return new Option(track.name, index);
  }));
  select.value = grooveTrack ? state.tracks.indexOf(grooveTrack) : '';
  syncGrooveControls();
}

function updateGroove(key, value){
  var targets = grooveTrack ? [grooveTrack] : state.tracks;
  var frozen = targets.filter(function(track){ return track.frozen; });
  var before = frozen.map(function(track){ return freezeSettings(state, track); });
  if (grooveTrack){
    grooveTrack[key] = value;
  } else {
    state[key] = value;
    targets.forEach(function(track){ delete track[key]; });
  }
  var thawed = frozen.filter(function(track, index){
    return before[index] !== freezeSettings(state, track);
  });
  if (thawed.length){
    thawed.forEach(function(track){
      stopFrozenPlayback(track);
      delete track.frozen;
      refreshAccompaniment(track, Object.keys(track.accompaniment ?? {}));
      syncFreezeControls(track);
    });
    syncTrackList();
    syncMidiStatus();
    setStatus('グルーヴ設定を反映するため、' + thawed.length + 'トラックのフリーズを解除しました。');
  }
  syncGrooveControls();
}

function updateHumanize(changes){
  updateGroove('humanize', { ...grooveHumanize(state, grooveTrack), ...changes });
}

function syncSpatialFxControls(){
  $('delayEnabled').checked = state.delayEnabled;
  $('delayDivision').value = state.delayDivision;
  $('delayMix').value = Math.round(state.delayMix * 100);
  $('delayMixVal').textContent = $('delayMix').value + '%';
  $('delayTime').hidden = state.delayDivision !== 'legacy';
  $('delayTime').value = Math.round(state.delayTime * 100);
  $('delayTimeVal').textContent = Math.round(delaySeconds(state) * 1000) + ' ms';
  $('delayFb').value = Math.round(state.delayFeedback * 100);
  $('delayFbVal').textContent = $('delayFb').value + '%';
  $('delayCutoff').value = state.delayCutoff;
  $('delayCutoffVal').textContent = state.delayCutoff + ' Hz';
  $('reverbEnabled').checked = state.reverbEnabled;
  $('reverbPreset').value = state.reverbPreset;
  $('reverbMix').value = Math.round(state.reverbMix * 100);
  $('reverbVal').textContent = $('reverbMix').value + '%';
  if (graph) graph.applyFx();
}

/* ---------- AIミックスアシスタント ---------- */
// EQの周波数はHz、ゲインはdB。コンプのアタックとリリースはms。
var AI_MIX_PROFILES = {
  drum:    { trim: 0.86, eq: [['highpass', 28, 0], ['peaking', 320, -2]], comp: [-16, 2.5, 18, 110] },
  synth:   { trim: 0.74, eq: [['highpass', 95, 0], ['peaking', 450, -1.5]], comp: [-19, 2, 12, 140] },
  bass:    { trim: 0.88, eq: [['highpass', 26, 0], ['peaking', 240, -2]], comp: [-20, 3, 15, 130] },
  sample:  { trim: 0.76, eq: [['highpass', 55, 0], ['peaking', 300, -1.5]], comp: [-17, 2, 10, 115] },
  sampler: { trim: 0.78, eq: [['highpass', 65, 0], ['peaking', 350, -1.5]], comp: [-18, 2, 14, 125] },
};

function proposeAiMix(tracks){
  var energy = [0, 0];
  var proposal = tracks.map(function(track){
    var profile = AI_MIX_PROFILES[track.type];
    var volume = track.vol * profile.trim;
    // 等電力パンで左右それぞれの負荷を見積もり、片側への集中も考慮する。
    var angle = (track.pan + 1) * Math.PI / 4;
    energy[0] += (volume * Math.cos(angle)) ** 2;
    energy[1] += (volume * Math.sin(angle)) ** 2;
    var [threshold, ratio, attack, release] = profile.comp;
    return {
      track, volume, originalVolume: track.vol, originalPan: track.pan, frozen: track.frozen,
      eq: { enabled: true, bands: profile.eq.map(([type, frequency, gain]) => ({
        type, frequency, gain, q: type === 'highpass' ? SHELF_Q : 1,
      })) },
      compressor: { enabled: true, threshold, ratio, attack, release },
    };
  });
  var scale = Math.min(1, 0.8 / Math.sqrt(Math.max(...energy)));
  proposal.forEach(function(row){ row.volume = Math.round(row.volume * scale * 100) / 100; });
  return proposal;
}

function mixCompressorLabel({ threshold, ratio, attack, release }){
  return 'しきい値 ' + threshold + ' dB ／ 比率 ' + ratio + ':1 ／ アタック ' +
    attack + ' ms ／ リリース ' + release + ' ms';
}

function bindAiMix(){
  var dialog = $('aiMixDialog');
  var tableBody = $('aiMixTable').tBodies[0];
  var proposal = [];
  $('btnAiMix').onclick = function(){
    if (!state.tracks.length || state.tracks.some(track => freezePending.has(track))){
      setStatus('トラックを追加するか、フリーズ処理が終わってから実行してください。');
      return;
    }
    proposal = proposeAiMix(state.tracks);
    $('aiMixFrozen').hidden = !proposal.some(row => row.frozen);
    $('aiMixAutomation').hidden = !state.automationEnabled || !proposal.some(row => row.track.automation.vol);
    tableBody.replaceChildren(...proposal.map(function(row){
      var tr = document.createElement('tr');
      var name = document.createElement('th');
      name.scope = 'row';
      name.textContent = row.track.name + '（' + TRACK_NAMES[row.track.type] + '）';
      tr.appendChild(name);
      tr.insertCell().textContent = Math.round(row.originalVolume * 100) + '% → ' + Math.round(row.volume * 100) + '%';
      var eq = tr.insertCell();
      row.eq.bands.forEach(function(band){
        var line = document.createElement('div');
        line.textContent = EQ_TYPES[band.type] + ' ' + band.frequency + ' Hz' +
          (isCutBand(band.type) ? '' : ' ／ ' + band.gain + ' dB') + ' ／ Q ' + Number(band.q.toFixed(3));
        eq.appendChild(line);
      });
      tr.insertCell().textContent = mixCompressorLabel(row.compressor);
      return tr;
    }));
    dialog.showModal();
  };
  $('btnAiMixApply').onclick = function(){
    if (!dialog.open) return;
    if (state.tracks.length !== proposal.length || proposal.some(function(row, index){
      var track = row.track;
      return state.tracks[index] !== track || track.vol !== row.originalVolume ||
        track.pan !== row.originalPan || track.frozen !== row.frozen || freezePending.has(track);
    })){
      dialog.close();
      setStatus('ミックス設定が変わりました。もう一度提案を作成してください。');
      return;
    }
    var hasFrozen = proposal.some(row => row.frozen);
    if (hasFrozen && playing) stopPlay();
    editProject(function(){
      proposal.forEach(function({ track, volume, eq, compressor, frozen }){
        if (frozen){
          delete track.frozen;
          delete track.freezeFader;
          refreshAccompaniment(track, Object.keys(track.accompaniment ?? {}));
          syncFreezeControls(track);
        }
        track.vol = volume;
        track.eq = eq;
        track.trackCompressor = compressor;
      });
      if (hasFrozen){
        syncTrackList();
        syncMidiStatus();
      }
      proposal.forEach(function({ track }){
        var view = trackViews.get(track);
        view.syncEq();
        view.syncCompressor();
        refreshAutomationParam(track, 'vol');
        syncSourceControls(track);
      });
    });
    dialog.close();
    setStatus(proposal.length + 'トラックに初期ミックスを適用しました。「元に戻す」で適用前に戻せます。');
  };
  dialog.addEventListener('close', function(){
    // Preserve the latest proposal if the dialog has already been reopened.
    if (!dialog.open) proposal = [];
  });
}

/* ---------- ミキサー ---------- */
var editorMixerControls = new WeakMap();
var stripMixerControls = new Map();
var METER_FFT_SIZE = 512;
var meterSamples = new Float32Array(METER_FFT_SIZE);
var lastMeterFrame = 0;
var meterFrame = 0;
var meterAwakeUntil = 0;

function wakeMixerMeters(){
  if (!graph) return;
  meterAwakeUntil = performance.now() + 500;
  if (!meterFrame) meterFrame = requestAnimationFrame(updateMixerMeters);
}

function syncSourceControls(source){
  [editorMixerControls.get(source), stripMixerControls.get(source)].forEach(function(controls){
    if (!controls) return;
    controls.vol.value = Math.round(automationControlValue(source, 'vol') * 100);
    controls.pan.value = Math.round(automationControlValue(source, 'pan') * 100);
    if (controls.volValue) controls.volValue.textContent = controls.vol.value + '%';
    if (controls.panValue) controls.panValue.textContent = panLabel(Number(controls.pan.value));
  });
}

function bindSourceControls(source, controls, views, track = source){
  views.set(source, controls);
  ['vol', 'pan'].forEach(function(key){
    controls[key].disabled = !!track.frozen;
    bindRange(controls[key], function(){
      var value = Number(this.value) / 100;
      if (source.automation) setAutomatableValue(source, key, value);
      else {
        source[key] = value;
        syncTrackInput(source);
      }
      syncSourceControls(source);
    });
  });
  syncSourceControls(source);
}

function syncMasterFaders(){
  var volume = Math.round(state.master * 100);
  ['master', 'mixerMaster'].forEach(function(id){
    $(id).value = volume;
    $(id + 'Val').textContent = volume + '%';
  });
}

function removeDuckTrigger(mix, removed){
  if (mix.sidechain?.trigger === removed) delete mix.sidechain;
  else if (mix.sidechain?.trigger > removed) mix.sidechain.trigger--;
}

function isDuckTrigger(track){
  return track?.type === 'drum' || track?.type === 'sample';
}

function selectedDuckTrack(){
  return state.tracks[Number($('duckTarget').value)];
}

function syncDuckControls(){
  var target = $('duckTarget');
  var oldIndex = target.value;
  target.replaceChildren(...state.tracks.map(function(track, index){
    return new Option((index + 1) + '. ' + track.name, index);
  }));
  var defaultIndex = state.tracks.findIndex(function(track){ return track.type === 'bass'; });
  target.value = oldIndex !== '' && state.tracks[Number(oldIndex)] ? oldIndex : Math.max(0, defaultIndex);
  var track = selectedDuckTrack();
  var trigger = $('duckTrigger');
  trigger.replaceChildren();
  state.tracks.forEach(function(source, index){
    if (source === track || !isDuckTrigger(source)) return;
    var label = (index + 1) + '. ' + source.name + (source.type === 'drum' ? ' / キック' : '');
    trigger.add(new Option(label, index));
  });
  var settings = track?.sidechain ?? DEFAULT_DUCK;
  if (track?.sidechain) trigger.value = settings.trigger;
  target.disabled = !state.tracks.length;
  ['btnDuck', 'duckTrigger', 'duckDepth', 'duckRelease'].forEach(function(id){
    $(id).disabled = !track || !trigger.options.length;
  });
  $('btnDuck').setAttribute('aria-pressed', String(settings.enabled));
  $('btnDuck').textContent = 'サイドチェイン ' + (settings.enabled ? 'オン' : 'オフ');
  $('duckDepth').value = settings.depth;
  $('duckRelease').value = settings.release;
}

function measureTrack(buffer){
  var peak = 0, sum = 0, count = 0;
  var windowFrames = Math.round(buffer.sampleRate * 0.05);
  var windows = [];
  for (var ch = 0; ch < buffer.numberOfChannels; ch++){
    var samples = buffer.getChannelData(ch);
    for (var first = 0; first < samples.length; first += windowFrames){
      var energy = 0;
      var end = Math.min(first + windowFrames, samples.length);
      for (var i = first; i < end; i++){
        peak = Math.max(peak, Math.abs(samples[i]));
        energy += samples[i] * samples[i];
      }
      windows.push({ energy: energy, frames: end - first });
    }
  }
  // 空白や長い末尾で RMS が薄まらないよう、ピークから 40 dB 以内の区間を測る。
  windows.forEach(function(window){
    if (window.energy / window.frames <= peak * peak * 0.0001) return;
    sum += window.energy;
    count += window.frames;
  });
  return { peak: peak, rms: count ? Math.sqrt(sum / count) : 0 };
}

async function applyAutoGain(){
  var button = $('btnAutoGain');
  var status = $('autoGainStatus');
  finishRangeEdit();
  var baseline = projectSnapshot();
  var originals = state.tracks.slice();
  var signature = historyJson(baseline);
  var analysisTracks = originals.map(copyRenderTrack);
  var project = { ...state, automationEnabled: false };
  var renderPlugins = snapshotRenderPlugins(project);
  var results = [];
  button.disabled = true;
  status.textContent = 'ピークとRMSを測定中…';
  try {
    for (var [index, track] of analysisTracks.entries()){
      if (track.frozen && !track.freezeFader) continue;
      track.vol = 1;
      project.tracks = [track];
      var audio = await renderWav(project, [track], wavDuration(project, [track]), 'analysis', null, [track], renderPlugins);
      var level = measureTrack(audio);
      if (level.peak < 0.0001 || !level.rms) continue;
      var reference = track.frozen ? track.freezeFader : 1;
      var volume = Math.min(1, reference * 0.1 / level.rms, reference * 0.5 / level.peak);
      results.push({ track: originals[index], volume: volume, peak: level.peak * volume / reference });
    }
    var current = projectSnapshot();
    if (historyJson(current) !== signature || originals.some(function(track, index){
      return state.tracks[index] !== track || current.tracks[index].sample !== baseline.tracks[index].sample ||
        current.tracks[index].frozen !== baseline.tracks[index].frozen;
    })){
      status.textContent = '測定中にプロジェクトが変わりました。もう一度実行してください。';
      return;
    }
    if (!results.length){
      status.textContent = '調整できる音声がありません。' + pluginBypassStatus(renderPlugins);
      return;
    }
    // 測定したピークの合計を使い、ドライミックスに約 3 dB の余裕を見込む。
    var peakSum = results.reduce(function(sum, result){ return sum + result.peak; }, 0);
    var scale = Math.min(1, 0.707 / peakSum);
    editProject(function(){
      results.forEach(function(result){
        var track = result.track;
        track.vol = result.volume * scale;
        graph?.updateFrozenFader(track);
        refreshAutomationParam(track, 'vol');
        syncSourceControls(track);
      });
    });
    status.textContent = results.length + 'トラックの初期音量を調整しました。' +
      (state.automationEnabled && originals.some(function(track){ return !track.frozen && track.automation.vol; })
        ? ' 音量オートメーションがある区間ではカーブが優先されます。' : '') + pluginBypassStatus(renderPlugins);
  } catch (err){
    status.textContent = 'オートゲインに失敗しました。' + err.message;
  } finally {
    button.disabled = false;
  }
}

function syncMixerChannels(){
  var strips = document.createDocumentFragment();
  stripMixerControls.clear();
  state.tracks.forEach(function(track){
    var sources = track.type === 'drum' ? [track].concat(track.parts) : [track];
    sources.forEach(function(source, index){
      var name = track.name + (index ? ' / ' + DRUMS[index - 1].label : '');
      var strip = $('mixerStrip').content.firstElementChild.cloneNode(true);
      strip.setAttribute('aria-label', name);
      var heading = strip.querySelector('h3');
      heading.textContent = heading.title = name;
      bindSourceControls(source, {
        vol: strip.querySelector('.mixer-volume'), pan: strip.querySelector('.mixer-pan'),
        volValue: strip.querySelector('.mixer-volume-value'), panValue: strip.querySelector('.mixer-pan-value'),
        meter: strip.querySelector('meter'),
      }, stripMixerControls, track);
      strips.appendChild(strip);
    });
  });
  $('mixerChannels').replaceChildren(strips);
  syncDuckControls();
}

function readMeter(view, channels){
  var peak = 0;
  channels?.forEach(function(analyser){
    analyser.getFloatTimeDomainData(meterSamples);
    for (var i = 0; i < meterSamples.length; i++) peak = Math.max(peak, Math.abs(meterSamples[i]));
  });
  var db = Math.round(Math.max(-60, Math.min(0, 20 * Math.log10(peak))));
  var next = Math.max(db, view.value - 3);
  if (view.value !== next) view.value = next;
  return next > -60;
}

function updateMixerMeters(time){
  meterFrame = 0;
  if (time - lastMeterFrame < 33){
    meterFrame = requestAnimationFrame(updateMixerMeters);
    return;
  }
  lastMeterFrame = time;
  if (playing) updateScorePlayhead();
  var audible = readMeter($('masterMeter'), graph.masterMeter);
  if (activeEqView?.details.open && activeEqView.details.isConnected){
    var analyser = graph.selectSpectrum(activeEqView.track);
    analyser.getFloatFrequencyData(eqSpectrum);
    drawEqChart(activeEqView, eqSpectrum, analyser.context.sampleRate / analyser.fftSize);
  } else {
    graph.selectSpectrum(null);
  }
  stripMixerControls.forEach(function(controls, source){
    if (readMeter(controls.meter, graph.inputs.get(source)?.meter)) audible = true;
  });
  if (audible) meterAwakeUntil = time + 500;
  if (playing || takePreview || time < meterAwakeUntil) meterFrame = requestAnimationFrame(updateMixerMeters);
}

/* ---------- トラックの表示と操作 ---------- */
var trackViews = new WeakMap();
var nextControlPrefix = 0;

function syncTrackName(track, view){
  view.section.setAttribute('aria-label', track.name);
  view.section.querySelector('.track-name').textContent = track.name;
  if (track === shortcutTrack) syncMidiStatus();
}

var mixToggleControls = new WeakMap();

function syncTrackAudibility(){
  var soloActive = anySolo();
  stopSamples(sampleTrack => !trackAudible(sampleTrack, soloActive));
  if (midiTrack() && !trackAudible(midiTrack(), soloActive)) releaseMidiNotes();
  syncPerformanceGates();
}

function bindTrackToggle(button, track, key, className){
  if (!mixToggleControls.has(track)) mixToggleControls.set(track, {});
  mixToggleControls.get(track)[key] = sync;
  function sync(){
    button.classList.toggle(className, track[key]);
    button.setAttribute('aria-pressed', track[key]);
  }
  button.onclick = trackEdit(function(){
    track[key] = !track[key];
    syncTrackAudibility();
    sync();
  });
  sync();
}

function bindPitchedControls(track, controls){
  var type = track.type;
  bindSourceControls(track, {
    vol: controls[type + 'Vol'], pan: controls[type + 'Pan'],
    volValue: controls[type + 'VolVal'], panValue: controls[type + 'PanVal'],
  }, editorMixerControls);

  if (type === 'synth'){
    controls.waveform.value = track.waveform;
    controls.waveform.onchange = trackEdit(function(){ track.waveform = this.value; });
    controls.octave.value = track.octave;
    controls.octave.onchange = trackEdit(function(){
      var next = Number(this.value), delta = next - track.octave;
      track.octave = next;
      var moved = {}, lengths = {};
      function transposedKey(midi, tick){
        return Math.max(0, Math.min(127, midi + delta * 12)) + ':' + tick;
      }
      Object.values(track.accompaniment ?? {}).forEach(function(entry){
        entry.notes = entry.notes.map(function(note){
          if (!isOwnedAccompanimentNote(track, note)) return null;
          return { ...note, key: transposedKey(...note.key.split(':').map(Number)) };
        });
      });
      forEachNote(track, function(midi, tick, velocity){
        var key = transposedKey(midi, tick);
        if (velocity <= (moved[key] ?? 0)) return;
        moved[key] = velocity;
        var length = noteLength(track, midi, tick);
        if (length === undefined) delete lengths[key];
        else lengths[key] = length;
      });
      track.notes = moved;
      if (track.noteLengths) track.noteLengths = lengths;
      refreshTrackGrid(track);
    });
  }
}

function syncSendControl(track, key){
  var send = trackViews.get(track)[key];
  send.value = Math.round(automationControlValue(track, key) * 100);
  send.parentElement.querySelector('strong').textContent = send.value + '%';
}

var activeEqView = null;
var EQ_FFT_SIZE = 8192;
var eqSpectrum = new Float32Array(EQ_FFT_SIZE / 2);
var eqResponseContext = null;

function eqFrequencyAt(position){
  return MIN_EQ_FREQUENCY * Math.pow(MAX_EQ_FREQUENCY / MIN_EQ_FREQUENCY, position);
}

function updateEqCurve(view){
  var filters = [];
  if (view.track.eq.enabled && view.track.eq.bands.length){
    eqResponseContext ??= new OfflineAudioContext(1, 1, RENDER_SAMPLE_RATE);
    filters = view.track.eq.bands.map(function(band){ return createEqFilter(eqResponseContext, band); });
  }
  var frequencies = Float32Array.from({ length: 240 }, function(_, i){ return eqFrequencyAt(i / 239); });
  var magnitude = new Float32Array(frequencies.length), phase = new Float32Array(frequencies.length);
  view.curve = new Float32Array(frequencies.length);
  filters.forEach(function(filter){
    filter.getFrequencyResponse(frequencies, magnitude, phase);
    magnitude.forEach(function(value, i){ view.curve[i] += 20 * Math.log10(value); });
  });
}

function drawEqChart(view, spectrum, binWidth){
  var canvas = view.canvas;
  var width = canvas.clientWidth;
  if (width < 120) return;
  if (canvas.width !== width) canvas.width = width;
  var paint = canvas.getContext('2d');
  var left = 38, right = width - 38, top = 10, bottom = 132;
  paint.fillStyle = '#12151a';
  paint.fillRect(0, 0, width, canvas.height);
  paint.font = '11px system-ui';
  paint.textBaseline = 'middle';
  function grid(x1, y1, x2, y2){
    paint.lineWidth = 1;
    paint.strokeStyle = '#343c48';
    paint.beginPath();
    paint.moveTo(x1, y1);
    paint.lineTo(x2, y2);
    paint.stroke();
  }
  function yAt(ratio){ return bottom - Math.max(0, Math.min(1, ratio)) * (bottom - top); }
  [0, 0.25, 0.5, 0.75, 1].forEach(function(ratio){
    var y = yAt(ratio);
    grid(left, y, right, y);
    paint.textAlign = 'left';
    paint.fillStyle = '#f0b429';
    paint.fillText(String(-24 + 48 * ratio), 5, y);
    paint.textAlign = 'right';
    paint.fillStyle = '#4cc2ff';
    paint.fillText(String(-96 + 96 * ratio), width - 5, y);
  });
  (width < 420 ? [20, 200, 2000, 20000] : [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000])
    .forEach(function(frequency){
      var x = left + (right - left) * Math.log(frequency / MIN_EQ_FREQUENCY) /
        Math.log(MAX_EQ_FREQUENCY / MIN_EQ_FREQUENCY);
      grid(x, top, x, bottom);
      paint.textAlign = 'center';
      paint.fillStyle = '#b6bfcd';
      paint.fillText(frequency < 1000 ? frequency : frequency / 1000 + 'k', x, bottom + 12);
    });
  function plot(color, ratioAt){
    paint.strokeStyle = color;
    paint.lineWidth = 1.6;
    paint.beginPath();
    view.curve.forEach(function(_, i){
      var position = i / (view.curve.length - 1);
      var x = left + (right - left) * position, y = yAt(ratioAt(i, position));
      if (i === 0) paint.moveTo(x, y);
      else paint.lineTo(x, y);
    });
    paint.stroke();
  }
  if (spectrum){
    plot('#4cc2ff', function(_, position){
      var bin = eqFrequencyAt(position) / binWidth;
      var index = Math.floor(bin);
      var low = Math.max(-96, spectrum[index]), high = Math.max(-96, spectrum[index + 1]);
      return (96 + low + (high - low) * (bin - index)) / 96;
    });
  }
  plot('#f0b429', function(i){ return (view.curve[i] + 24) / 48; });
}

function mountTrackEq(track, effects){
  var details = effects.querySelector('.track-eq');
  var view = { track: track, details: details, canvas: details.querySelector('canvas') };
  var enabled = details.querySelector('[name=eqEnabled]');
  var add = details.querySelector('.eq-add');
  var rows = details.querySelector('.eq-bands');
  enabled.checked = track.eq.enabled;

  function apply(){
    graph?.applyTrackFx(track);
    updateEqCurve(view);
    drawEqChart(view);
  }
  enabled.onchange = trackEdit(function(){
    track.eq.enabled = this.checked;
    apply();
  });
  add.onclick = trackEdit(function(){
    track.eq.bands.push({ type: 'highpass', frequency: 80, gain: 0, q: SHELF_Q });
    renderBands();
    rows.lastElementChild.querySelector('select').focus();
    apply();
  });

  function renderBands(){
    add.disabled = track.eq.bands.length >= MAX_EQ_BANDS;
    rows.replaceChildren();
    track.eq.bands.forEach(function(band, index){
      var row = document.createElement('fieldset');
      row.className = 'row eq-band';
      row.innerHTML = '<legend>バンド ' + (index + 1) + '</legend>' +
        '<label>種別 <select class="eq-type"></select></label>' +
        '<label>周波数 (Hz) <input type="number" name="frequency"></label>' +
        '<label>ゲイン (dB) <input type="number" name="gain"></label>' +
        '<label>Q <input type="number" name="q"></label>' +
        '<button type="button" class="small">削除</button>';
      var type = row.querySelector('select');
      Object.entries(EQ_TYPES).forEach(function([value, label]){ type.add(new Option(label, value)); });
      type.value = band.type;
      var gain = row.querySelector('[name=gain]');
      gain.disabled = isCutBand(band.type);
      type.onchange = trackEdit(function(){
        band.type = this.value;
        gain.disabled = isCutBand(band.type);
        apply();
      });
      [
        ['frequency', MIN_EQ_FREQUENCY, MAX_EQ_FREQUENCY, 1],
        ['gain', -MAX_EQ_GAIN, MAX_EQ_GAIN, 0.1],
        ['q', MIN_EQ_Q, MAX_EQ_Q, 0.01],
      ].forEach(function([key, min, max, step]){
        var input = row.querySelector('[name=' + key + ']');
        input.min = min;
        input.max = max;
        input.step = step;
        input.value = key === 'q' ? Number(band.q.toFixed(3)) : band[key];
        input.onchange = trackEdit(function(){
          var value = this.valueAsNumber;
          if (Number.isFinite(value)) band[key] = Math.min(max, Math.max(min, value));
          this.value = band[key];
          apply();
        });
      });
      row.querySelector('button').onclick = trackEdit(function(){
        track.eq.bands.splice(index, 1);
        renderBands();
        (rows.children[Math.min(index, rows.children.length - 1)]?.querySelector('select') || add).focus();
        apply();
      });
      rows.appendChild(row);
    });
  }

  function syncEditor(){
    enabled.checked = track.eq.enabled;
    renderBands();
    updateEqCurve(view);
    drawEqChart(view);
  }
  details.ontoggle = function(){
    if (!details.open){
      if (activeEqView === view) activeEqView = null;
      wakeMixerMeters();
      return;
    }
    activeEqView = view;
    syncEditor();
    wakeMixerMeters();
  };
  trackViews.get(track).syncEq = function(){
    graph?.applyTrackFx(track);
    if (details.open) syncEditor();
  };
}

function mountQualityControls(container, owner, update, pitched = false){
  var controls = $('qualityControls').content.firstElementChild.cloneNode(true);
  if (!pitched) controls.querySelector('.unison-controls').remove();
  function sync(){
    controls.querySelectorAll('[name]').forEach(function(control){
      var value = owner.quality[control.name];
      if (control.type === 'checkbox') control.checked = value;
      else control.value = value;
      var output = control.parentElement.querySelector('output');
      if (output){
        output.value = value + ({ voices: '', detune: ' cent' }[control.name] ?? '%');
      }
    });
  }
  controls.querySelectorAll('[name]').forEach(function(control){
    function edit(){
      owner.quality[this.name] = this.type === 'checkbox' ? this.checked
        : this.type === 'range' ? this.valueAsNumber : this.value;
      sync();
      update();
    }
    if (control.type === 'range') bindRange(control, edit);
    else control.onchange = trackEdit(edit);
  });
  container.appendChild(controls);
  sync();
  return function(apply = false){
    sync();
    if (apply) update();
  };
}

function mountToneSettings(title, specs, getTone){
  var details = document.createElement('details');
  var summary = document.createElement('summary');
  summary.textContent = title;
  var settings = document.createElement('div');
  settings.className = 'row';
  details.append(summary, settings);

  var syncControls = Object.entries(specs).map(function([key, spec]){
    var label = document.createElement('label');
    var output = document.createElement('output');
    var input = document.createElement('input');
    input.type = 'range';
    input.min = String(spec.min);
    input.max = String(spec.max);
    input.step = String(spec.step ?? 1);
    function sync(tone){
      input.value = String(tone[key]);
      output.value = input.value + (spec.unit ?? '');
    }
    bindRange(input, function(){
      var tone = getTone();
      if (!tone) return;
      tone[key] = input.valueAsNumber;
      sync(tone);
    });
    var control = document.createElement('div');
    label.append(spec.label + ' ', input);
    control.append(label, output);
    settings.append(control);
    return sync;
  });
  return {
    details, settings,
    sync: function(){
      var tone = getTone();
      details.hidden = !tone;
      if (tone) syncControls.forEach(function(syncControl){ syncControl(tone); });
    },
  };
}

/**
 * @param {any} track
 * @param {Record<string, any>} controls
 * @param {() => void} syncExpression
 */
function mountInstrumentPresets(track, controls, syncExpression){
  var row = document.createElement('div');
  row.className = 'row';
  var label = document.createElement('label');
  label.append('楽器プリセット ');
  var select = document.createElement('select');
  select.setAttribute('aria-label', '楽器プリセット');
  select.add(new Option('標準シンセ', ''));
  var windGroup = document.createElement('optgroup');
  windGroup.label = '管楽器プリセット';
  Object.entries(WIND_PRESETS).forEach(function([id, preset]){
    windGroup.append(new Option(preset.name, id));
  });
  select.append(windGroup);
  addInstrumentPresetOptions(select);
  label.append(select);
  row.append(label);

  var wind = mountToneSettings('管楽器の音色設定', WIND_CONTROLS, function(){ return track.windTone; });
  var instrument = mountToneSettings('楽器の音色設定', INSTRUMENT_CONTROLS, function(){ return track.instrumentTone; });
  var waveLabel = document.createElement('label');
  waveLabel.append('補助波形 ');
  var layerWave = /** @type {HTMLSelectElement} */ (controls.waveform.cloneNode(true));
  layerWave.removeAttribute('id');
  layerWave.onchange = trackEdit(function(){ track.windTone.layerWaveform = layerWave.value; });
  waveLabel.append(layerWave);
  wind.settings.prepend(waveLabel);

  function sync(){
    select.value = track.windTone?.preset ?? track.instrumentTone?.preset ?? '';
    controls.waveform.parentElement.hidden = !!track.instrumentTone;
    if (track.windTone) layerWave.value = track.windTone.layerWaveform;
    wind.sync();
    instrument.sync();
  }
  select.onchange = trackEdit(function(){
    var id = select.value;
    applySynthPreset(track, id);
    if (id){
      enablePresetReverb(state);
      syncSpatialFxControls();
    }
    controls.waveform.value = track.waveform;
    syncExpression();
    trackViews.get(track).syncQuality(true);
    syncSendControl(track, 'reverbSend');
    refreshAutomationParam(track, 'reverbSend');
    sync();
  });
  controls.synthVelocity.before(row, wind.details, instrument.details);
  sync();
}

function mountTrackInserts(track, editor){
  Object.entries(TRACK_INSERTS).forEach(function([key, effect]){
    var values = track.inserts[key];
    var settings = document.createElement('fieldset');
    settings.className = 'track-insert-settings row';
    var legend = document.createElement('legend');
    legend.textContent = effect.label;
    var toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = values.enabled;
    var enabled = document.createElement('label');
    enabled.append(toggle, ' ' + effect.label + 'を有効にする');
    toggle.onchange = trackEdit(function(){
      if (settings.disabled) return;
      values.enabled = toggle.checked;
      graph?.applyTrackFx(track);
    });
    settings.append(legend, enabled);

    Object.entries(effect.controls).forEach(function([param, [name, , min, max, step, unit]]){
      var label = document.createElement('label');
      label.className = 'ctl';
      var caption = document.createElement('span');
      var display = document.createElement('strong');
      var input = document.createElement('input');
      input.type = 'range';
      input.min = min;
      input.max = max;
      input.step = step;
      input.value = values[param];
      input.setAttribute('aria-label', effect.label + 'の' + name);
      function updateDisplay(){ display.textContent = values[param] + unit; }
      updateDisplay();
      caption.append(name + ' ', display);
      label.append(caption, input);
      settings.appendChild(label);
      bindRange(input, function(){
        if (settings.disabled) return;
        values[param] = Number(input.value);
        updateDisplay();
        graph?.applyTrackFx(track);
      });
    });
    editor.appendChild(settings);
  });
}

function mountMidiEffects(track, section){
  var details = document.createElement('details');
  details.className = 'midi-effects';
  var summary = document.createElement('summary');
  details.appendChild(summary);
  var rates = MIDI_EFFECT_RATES.map(rate => [rate, '1/' + rate]);
  var controls = [
    ['arpeggiator', 'アルペジエーター', [
      ['mode', 'モード', Object.entries(ARP_MODES)],
      ['rate', 'レート', rates],
      ['octaves', 'オクターブ範囲', [1, 2, 3, 4].map(value => [value, value])],
      ['gate', 'ゲート長 (%)'],
    ]],
    ['noteRepeat', 'ノートリピート', [['rate', 'レート', rates]]],
    ['chordMemory', 'コードメモライザー', [
      ['chord', 'コード', Object.entries(MEMORIZED_CHORDS).map(([key, [label]]) => [key, label])],
    ]],
  ];
  function syncSummary(){
    var enabled = controls.filter(([key]) => track.midiEffects[key].enabled).map(([, name]) => name);
    summary.textContent = 'MIDIエフェクト' + (enabled.length ? ' · ' + enabled.join(' / ') : '');
  }
  controls.forEach(function([key, name, fields]){
    var values = track.midiEffects[key];
    var group = document.createElement('fieldset');
    group.className = 'midi-effect-settings row';
    var legend = document.createElement('legend');
    legend.textContent = name;
    var toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.name = key + '-enabled';
    toggle.checked = values.enabled;
    var label = document.createElement('label');
    label.append(toggle, ' ' + name + 'を有効にする');
    group.append(legend, label);
    toggle.onchange = trackEdit(function(){
      releaseMidiNotes();
      values.enabled = toggle.checked;
      syncSummary();
    });
    fields.forEach(function([param, caption, options]){
      var input = document.createElement(options ? 'select' : 'input');
      input.name = key + '-' + param;
      if (options) options.forEach(([value, text]) => input.add(new Option(text, value)));
      else {
        input.type = 'number';
        input.min = 1;
        input.max = 100;
        input.step = 1;
      }
      input.value = values[param];
      input.setAttribute('aria-label', name + 'の' + caption);
      input.onchange = trackEdit(function(){
        if (!input.value || !input.validity.valid){
          input.value = values[param];
          return;
        }
        releaseMidiNotes();
        values[param] = typeof values[param] === 'number' ? Number(input.value) : input.value;
      });
      var control = document.createElement('label');
      control.className = 'ctl';
      control.append(caption, input);
      group.appendChild(control);
    });
    details.appendChild(group);
  });
  syncSummary();
  section.querySelector('.track-fx').appendChild(details);
}

function syncPlugins(){
  var reload = $('pluginReload');
  var selected = reload.value;
  var missing = state.plugins.filter(ref => !loadedPlugins.has(ref.id));
  reload.replaceChildren(new Option('新規プラグイン', ''), ...missing.map(ref => new Option(ref.name, ref.id)));
  if (missing.some(ref => ref.id === selected)) reload.value = selected;
  $('pluginRestoreNotice').hidden = !missing.length;
  $('pluginList').replaceChildren(...state.plugins.map(function(ref){
    var row = document.createElement('li');
    var label = document.createElement('span');
    var loaded = loadedPlugins.has(ref.id);
    var status = loaded ? (ref.enabled ? '有効' : '無効') : '再選択が必要';
    label.textContent = ref.name + '（' + PLUGIN_TYPES[ref.type] + '・' + status + '） ' + ref.source.value + ' ';
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.textContent = ref.enabled ? '無効化' : '有効化';
    toggle.disabled = !loaded;
    toggle.setAttribute('aria-label', ref.name + 'を' + toggle.textContent);
    toggle.onclick = trackEdit(function(){
      ref.enabled = !ref.enabled;
      updatePluginTracks(ref.id);
      syncPlugins();
    });
    var remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '削除';
    remove.setAttribute('aria-label', ref.name + 'を削除');
    remove.onclick = trackEdit(function(){
      var tracks = state.tracks.filter(track => trackUsesPlugin(track, ref.id));
      if (tracks.length) releaseMidiNotes();
      tracks.forEach(function(track){
        if (track.pluginInstrument === ref.id) delete track.pluginInstrument;
        removeTrackPluginEffect(track, ref.id);
      });
      state.plugins = state.plugins.filter(item => item !== ref);
      loadedPlugins.delete(ref.id);
      tracks.forEach(track => graph?.applyTrackFx(track));
      syncPlugins();
    });
    row.append(label, toggle, ' ', remove);
    return row;
  }));
  state.tracks.forEach(track => trackViews.get(track)?.syncPlugins());
}

function bindPlugins(){
  var form = $('pluginForm');
  var reload = $('pluginReload');
  var file = $('pluginFile');
  var input = $('pluginUrl');
  var status = $('pluginStatus');
  reload.onchange = function(){
    var source = state.plugins.find(ref => ref.id === reload.value)?.source;
    input.value = source?.kind === 'url' ? source.value : '';
    file.value = '';
  };
  file.onchange = function(){ if (file.files.length) input.value = ''; };
  input.oninput = function(){ if (input.value) file.value = ''; };
  form.onsubmit = async function(event){
    event.preventDefault();
    if (loadingPlugins) return;
    var target = state.plugins.find(ref => ref.id === reload.value);
    var request = projectLoadRequest;
    var selected = file.files[0];
    try {
      if (!target && state.plugins.length >= PLUGIN_LIMIT){
        throw new Error('プラグインを登録できるのは' + PLUGIN_LIMIT + '件までです。');
      }
      if (!selected && !input.value.trim()) throw new Error('JSファイルを選ぶか、URLを入力してください。');
      var source = selected ? { kind: 'file', value: selected.name } : { kind: 'url', value: pluginUrl(input.value.trim()) };
      if (source.value.length > PLUGIN_SOURCE_LIMIT) throw new Error('ファイル名が長すぎます。');
      loadingPlugins = true;
      $('pluginLoader').disabled = true;
      status.textContent = 'プラグインを読み込んでいます…';
      var plugin = await readPlugin(source, selected);
      if (request !== projectLoadRequest || (target && !state.plugins.includes(target))) return;
      if (target && (target.name !== plugin.name || target.type !== plugin.type)){
        throw new Error('保存された名前・種類に一致するプラグインを選んでください。');
      }
      editProject(function(){
        var id = target?.id ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
        if (target) target.source = source;
        else state.plugins.push({ id, name: plugin.name, type: plugin.type, source, enabled: true });
        loadedPlugins.set(id, plugin);
        file.value = input.value = reload.value = '';
        status.textContent = '「' + plugin.name + '」を読み込みました。';
        updatePluginTracks(id);
        syncPlugins();
      });
    } catch (error){
      if (request !== projectLoadRequest) return;
      console.error(error);
      status.textContent = 'プラグインの読み込みに失敗しました。' +
        (error.message || 'JavaScriptファイルとプラグインの形式を確認してください。');
    } finally {
      if (request !== projectLoadRequest || (target && !state.plugins.includes(target))){
        if (status.textContent === 'プラグインを読み込んでいます…') status.textContent = '';
      }
      loadingPlugins = false;
      $('pluginLoader').disabled = false;
    }
  };
}

function mountTrackPlugins(track, editor){
  var chain = editor.querySelector('.plugin-chain');
  var select = editor.querySelector('.plugin-effect-select');
  var add = editor.querySelector('.plugin-effect-add');
  var instrument = editor.querySelector('.plugin-instrument-select');
  instrument.closest('label').hidden = !supportsMidiLanes(track);
  function editable(){ return !track.frozen && !freezePending.has(track); }
  function label(ref){
    return ref.name + (!loadedPlugins.has(ref.id) ? '（再選択が必要）' : !ref.enabled ? '（無効）' : '');
  }
  function sync(){
    var selected = select.value;
    var ids = track.pluginEffects ?? [];
    var available = state.plugins.filter(ref => ref.type === 'effect' && !ids.includes(ref.id));
    select.replaceChildren(...available.map(ref => new Option(label(ref), ref.id)));
    if (available.some(ref => ref.id === selected)) select.value = selected;
    add.disabled = !editable() || !available.length;
    select.disabled = add.disabled;
    chain.replaceChildren(...ids.flatMap(function(id){
      var ref = state.plugins.find(item => item.id === id);
      if (!ref) return [];
      var row = document.createElement('li');
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'チェーンから外す';
      remove.setAttribute('aria-label', ref.name + 'をチェーンから外す');
      remove.disabled = !editable();
      remove.onclick = trackEdit(function(){
        if (!editable()) return;
        removeTrackPluginEffect(track, id);
        graph?.applyTrackFx(track);
        sync();
      });
      row.append(label(ref), ' ', remove);
      return row;
    }));
    if (supportsMidiLanes(track)){
      instrument.replaceChildren(new Option('内蔵音源', ''), ...state.plugins.filter(ref => ref.type === 'instrument')
        .map(ref => new Option(label(ref), ref.id)));
      instrument.value = track.pluginInstrument ?? '';
      instrument.disabled = !editable();
    }
  }
  add.onclick = trackEdit(function(){
    if (!select.value || !editable()) return;
    track.pluginEffects = [...(track.pluginEffects ?? []), select.value];
    graph?.applyTrackFx(track);
    sync();
  });
  instrument.onchange = trackEdit(function(){
    if (!editable()) return;
    releaseMidiNotes();
    if (instrument.value) track.pluginInstrument = instrument.value;
    else delete track.pluginInstrument;
  });
  trackViews.get(track).syncPlugins = sync;
  sync();
}

function mountTrackEffects(track, section){
  var effects = $('trackEffects').content.firstElementChild.cloneNode(true);
  mountTrackInserts(track, effects.querySelector('.track-inserts'));
  mountTrackPlugins(track, effects.querySelector('.track-plugins'));
  mountTrackEq(track, effects);
  var compressor = effects.querySelector('[name=trackCompressor]');
  var values = effects.querySelector('[name=trackCompressorValues]');
  function syncCompressor(){
    compressor.checked = track.trackCompressor.enabled;
    values.textContent = compressor.checked ? mixCompressorLabel(track.trackCompressor) : '';
  }
  compressor.onchange = trackEdit(function(){
    track.trackCompressor.enabled = compressor.checked;
    graph?.applyTrackFx(track);
    syncCompressor();
  });
  trackViews.get(track).syncCompressor = syncCompressor;
  syncCompressor();
  SEND_KEYS.forEach(function(key){
    var send = effects.querySelector('[name="' + key + '"]');
    trackViews.get(track)[key] = send;
    syncSendControl(track, key);
    bindRange(send, function(){
      setAutomatableValue(track, key, Number(this.value) / 100);
      syncSendControl(track, key);
    });
  });
  trackViews.get(track).syncQuality = mountQualityControls(effects, track, function(){ graph?.applyTrackFx(track); },
    track.type === 'synth' || track.type === 'bass');
  section.querySelector('.track-actions').after(effects);
}

function mountSamplerKeymap(track, controls){
  var files = controls.samplerFiles;
  var button = controls.samplerImport;
  var list = controls.samplerZones;
  var status = controls.samplerStatus;
  var importing = false;

  function updateGrid(){
    refreshTrackGrid(track);
    markedColumn = -1;
  }

  function renderKeymap(){
    button.disabled = importing || track.keymap.length >= MAX_SAMPLER_ZONES;
    list.replaceChildren();
    track.keymap.forEach(function(zone, index){
      var item = document.createElement('li');
      var row = document.createElement('div');
      row.className = 'row';
      var name = document.createElement('span');
      name.textContent = zone.name;
      row.appendChild(name);
      [['low', '開始キー'], ['high', '終了キー']].forEach(function([key, text]){
        var label = document.createElement('label');
        var select = document.createElement('select');
        select.setAttribute('aria-label', zone.name + 'の' + text);
        for (var midi = 0; midi <= 127; midi++){
          select.add(new Option(midiName(midi) + ' (' + midi + ')', midi));
        }
        select.value = zone[key];
        select.onchange = function(){
          var current = track.keymap[index];
          var next = { ...current, [key]: Number(select.value) };
          if (next.low > next.high){
            select.value = current[key];
            status.textContent = '開始キーは終了キー以下にしてください。';
            return;
          }
          editProject(function(){
            track.keymap = track.keymap.map(function(entry, i){ return i === index ? next : entry; });
            updateGrid();
            status.textContent = '';
          });
        };
        label.append(text + ' ', select);
        row.appendChild(label);
      });
      var clipControls = document.createElement('div');
      clipControls.className = 'row';
      function updateClip(key, value){
        if (track.frozen || freezePending.has(track)) return;
        var next = { ...track.keymap[index], [key]: value };
        samplerClipBuffer(next);
        editProject(function(){
          track.keymap = track.keymap.map((entry, i) => i === index ? next : entry);
          status.textContent = '';
        });
      }
      function numberField(text, min, max, step, value){
        var label = document.createElement('label');
        var input = document.createElement('input');
        input.type = 'number';
        input.min = min;
        input.max = max;
        input.step = step;
        input.value = value;
        input.setAttribute('aria-label', zone.name + 'の' + text);
        label.append(text + ' ', input);
        clipControls.appendChild(label);
        return input;
      }
      var stretch = numberField('テンポ倍率', SAMPLER_STRETCH.min, SAMPLER_STRETCH.max, 'any',
        zone.stretch ?? SAMPLER_STRETCH.defaultValue);
      var pitch = numberField('ピッチ（半音）', SAMPLER_PITCH.min, SAMPLER_PITCH.max, 1,
        zone.pitch ?? SAMPLER_PITCH.defaultValue);
      [[stretch, 'stretch', SAMPLER_STRETCH], [pitch, 'pitch', SAMPLER_PITCH]].forEach(function([input, key, setting]){
        input.required = true;
        input.onchange = function(){
          if (input.reportValidity() && !track.frozen && !freezePending.has(track)){
            updateClip(key, input.valueAsNumber);
          } else {
            input.value = track.keymap[index][key] ?? setting.defaultValue;
          }
        };
      });
      var sourceBpm = numberField('元のBPM', 1, 1000, 'any', '');
      var match = document.createElement('button');
      match.type = 'button';
      match.textContent = '曲頭のBPMに合わせる';
      match.onclick = function(){
        if (track.frozen || freezePending.has(track)) return;
        if (!sourceBpm.value || !sourceBpm.reportValidity()){
          status.textContent = '元のBPM（1〜1000）を入力してください。';
          sourceBpm.focus();
          return;
        }
        var ratio = tempoAtTick(state, 0) / sourceBpm.valueAsNumber;
        if (!inRange(ratio, SAMPLER_STRETCH.min, SAMPLER_STRETCH.max)){
          status.textContent = '曲頭に合わせるには倍率が0.5〜2の範囲に収まる必要があります。';
          return;
        }
        updateClip('stretch', ratio);
        stretch.value = ratio;
      };
      clipControls.appendChild(match);
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '割り当てを削除';
      remove.setAttribute('aria-label', zone.name + 'の割り当てを削除');
      remove.onclick = trackEdit(function(){
        track.keymap = track.keymap.filter(function(_, i){ return i !== index; });
        renderKeymap();
        updateGrid();
        status.textContent = '';
        (list.children[index] || list.lastElementChild)?.querySelector('button').focus();
        if (!list.children.length) button.focus();
      });
      row.appendChild(remove);
      item.append(row, clipControls);
      list.appendChild(item);
    });
  }

  button.onclick = function(){ files.click(); };
  files.onchange = async function(){
    var selected = Array.from(files.files);
    files.value = '';
    if (!selected.length || button.disabled) return;
    importing = button.disabled = true;
    status.textContent = '音声ファイルを取り込んでいます…';
    try {
      if (track.keymap.length + selected.length > MAX_SAMPLER_ZONES){
        throw new Error('1トラックに割り当てられるサンプルは128個までです。');
      }
      var imported = [];
      for (var file of selected){
        var sample = await makeSample(file);
        await decodeSample(sample);
        imported.push({ name: file.name.slice(0, MAX_TRACK_NAME), sample: sample });
      }
      if (!state.tracks.includes(track)) return;
      if (track.frozen || freezePending.has(track)){
        throw new Error('フリーズを解除してから取り込んでください。');
      }
      var keymap = track.keymap.slice();
      imported.forEach(function(entry){
        var midi = BASE_MIDI;
        for (var offset = 0; offset < 128; offset++){
          var candidate = (BASE_MIDI + offset) % 128;
          if (!samplerZone(keymap, candidate)){
            midi = candidate;
            break;
          }
        }
        keymap.push({ ...entry, low: midi, high: midi, stretch: SAMPLER_STRETCH.defaultValue, pitch: SAMPLER_PITCH.defaultValue });
      });
      editProject(function(){
        track.keymap = keymap;
        renderKeymap();
        updateGrid();
        status.textContent = imported.length + '件の音声を取り込みました。';
      });
    } catch (err){
      status.textContent = '取り込みに失敗しました。' + err.message;
    } finally {
      importing = false;
      button.disabled = track.keymap.length >= MAX_SAMPLER_ZONES;
    }
  };
  renderKeymap();
}

function mountAutomationLane(track, view){
  var editor = $('automationLaneTemplate').content.firstElementChild.cloneNode(true);
  var target = editor.querySelector('.automation-target');
  var mode = editor.querySelector('.automation-interpolation');
  var form = editor.querySelector('form');
  var tick = form.querySelector('.automation-tick');
  var value = form.querySelector('.automation-value');
  var remove = form.querySelector('.automation-remove');
  var canvas = editor.querySelector('canvas');
  var drawing = canvas.getContext('2d');
  var cellWidth = 28, padding = 10;
  var gesture;

  var labels = { vol: '音量', pan: 'パン', reverbSend: 'リバーブセンド', delaySend: 'ディレイセンド' };
  AUTOMATION_KEYS.forEach(key => target.add(new Option(labels[key], key)));

  function points(){ return track.automation[target.value] ?? []; }
  function minimum(){ return automationMinimum(target.value); }
  function editable(){ return !track.frozen && !freezePending.has(track); }
  function x(position){ return padding + position / TICKS_PER_STEP * cellWidth; }
  function y(amount){ return padding + (1 - amount) / (1 - minimum()) * (canvas.height - 2 * padding); }
  function selection(lane){
    var index = midiTimelinePoint(lane, tick.valueAsNumber) - 1;
    return lane[index]?.tick === tick.valueAsNumber ? [lane[index], lane[index + 1]] : [];
  }
  function handles(a){
    return gesture?.point === a ? gesture.handles : a.handles;
  }
  function handleX(a, b, handle){ return x(a.tick + (b.tick - a.tick) * handle.time); }

  function draw(){
    if (!editor.open) return;
    var width = state.stepCount * cellWidth + 2 * padding;
    if (canvas.width !== width) canvas.width = width;
    drawing.fillStyle = '#141e2a';
    drawing.fillRect(0, 0, width, canvas.height);
    for (var step = 0; step < state.stepCount; step++){
      var gridX = x(step * TICKS_PER_STEP);
      drawing.fillStyle = step % 4 === 0 ? '#435369' : '#293747';
      drawing.fillRect(gridX, 0, 1, canvas.height);
      drawing.fillStyle = '#b6c9de';
      drawing.font = '10px sans-serif';
      drawing.fillText(step + 1, gridX + 2, canvas.height - 1);
    }

    var lane = points();
    var [selected, next] = selection(lane);
    drawing.strokeStyle = '#68daf4';
    drawing.lineWidth = 2;
    drawing.beginPath();
    drawing.moveTo(0, y(lane[0]?.value ?? track[target.value]));
    lane.forEach(function(point, index){
      var a = lane[index - 1];
      if (a?.interpolation === 'bezier'){
        var [first, second] = handles(a);
        drawing.bezierCurveTo(handleX(a, point, first), y(first.value),
          handleX(a, point, second), y(second.value), x(point.tick), y(point.value));
      } else {
        drawing.lineTo(x(point.tick), y(point.value));
      }
    });
    drawing.lineTo(width, y(lane.at(-1)?.value ?? track[target.value]));
    drawing.stroke();

    if (selected?.interpolation === 'bezier' && next){
      handles(selected).forEach(function(handle, index){
        var endpoint = index ? next : selected;
        var hx = handleX(selected, next, handle), hy = y(handle.value);
        drawing.strokeStyle = '#f9cf83';
        drawing.lineWidth = 1;
        drawing.beginPath();
        drawing.moveTo(x(endpoint.tick), y(endpoint.value));
        drawing.lineTo(hx, hy);
        drawing.stroke();
        drawing.fillStyle = '#f9cf83';
        drawing.fillRect(hx - 4, hy - 4, 8, 8);
      });
    }
    lane.forEach(function(point){
      drawing.fillStyle = point === selected ? '#ffffff' : '#68daf4';
      drawing.beginPath();
      drawing.arc(x(point.tick), y(point.value), point === selected ? 5 : 4, 0, 2 * Math.PI);
      drawing.fill();
    });
  }

  function sync(){
    editor.inert = !editable();
    tick.max = state.stepCount * TICKS_PER_STEP - 1;
    if (tick.valueAsNumber > Number(tick.max)) tick.value = tick.max;
    value.min = minimum();
    var lane = points();
    var [selected, next] = selection(lane);
    mode.value = selected?.interpolation ?? 'linear';
    mode.disabled = !next;
    remove.disabled = !selected;
    if (document.activeElement !== value){
      value.value = lane.length && tick.validity.valid ? automationValue(lane, tick.valueAsNumber) : track[target.value];
    }
    draw();
  }

  function commit(edit){
    if (!editable()) return;
    editProject(function(){
      edit();
      refreshAutomationParam(track, target.value);
      syncAutomationControls();
    });
  }

  function setPoint(position, amount){
    commit(function(){
      var lane = track.automation[target.value] ??= [];
      var index = midiTimelinePoint(lane, position);
      if (lane[index - 1]?.tick === position) lane[index - 1].value = amount;
      else lane.splice(index, 0, { tick: position, value: amount });
    });
  }

  function canvasPosition(event){
    var bounds = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left) * canvas.width / bounds.width,
      y: (event.clientY - bounds.top) * canvas.height / bounds.height,
    };
  }
  function amountAt(py){
    var ratio = (py - padding) / (canvas.height - 2 * padding);
    return 1 - Math.max(0, Math.min(1, ratio)) * (1 - minimum());
  }

  canvas.onpointerdown = function(event){
    if (!editable() || gesture || event.button !== 0) return;
    var position = canvasPosition(event), lane = points();
    var [point, next] = selection(lane);
    if (point?.interpolation === 'bezier' && next){
      var index = point.handles.findIndex(handle =>
        Math.hypot(handleX(point, next, handle) - position.x, y(handle.value) - position.y) <= 7);
      if (index !== -1){
        canvas.setPointerCapture(event.pointerId);
        gesture = { pointer: event.pointerId, key: target.value, point, next, index, handles: structuredClone(point.handles) };
        return;
      }
    }
    var hit = lane.find(point => Math.hypot(x(point.tick) - position.x, y(point.value) - position.y) <= 7);
    if (hit && hit.tick <= Number(tick.max)){
      tick.value = hit.tick;
      sync();
      return;
    }
    var clickedTick = Math.round((position.x - padding) / cellWidth * TICKS_PER_STEP);
    tick.value = Math.max(0, Math.min(Number(tick.max), clickedTick));
    setPoint(tick.valueAsNumber, amountAt(position.y));
  };
  canvas.onpointermove = function(event){
    if (gesture?.pointer !== event.pointerId) return;
    var position = canvasPosition(event);
    var { point, next, index, handles } = gesture;
    var time = (position.x - x(point.tick)) / (x(next.tick) - x(point.tick));
    handles[index] = {
      time: Math.max(index ? handles[0].time : 0, Math.min(index ? 1 : handles[1].time, time)),
      value: amountAt(position.y),
    };
    gesture.moved = true;
    draw();
  };
  canvas.onpointerup = function(event){
    if (gesture?.pointer !== event.pointerId) return;
    if (gesture.moved) canvas.onpointermove(event);
    var completed = gesture;
    gesture = null;
    var [point, next] = selection(points());
    if (completed.moved && completed.key === target.value && completed.point === point &&
        completed.next === next && point.interpolation === 'bezier'){
      commit(() => { point.handles = completed.handles; });
    }
    draw();
  };
  canvas.onlostpointercapture = function(){
    gesture = null;
    draw();
  };
  editor.ontoggle = sync;
  target.onchange = function(){
    gesture = null;
    tick.value = 0;
    sync();
  };
  tick.oninput = sync;
  mode.onchange = function(){
    var [point, next] = selection(points());
    if (!next) return;
    commit(function(){
      point.interpolation = mode.value;
      if (mode.value === 'bezier'){
        point.handles ??= [{ time: 1 / 3, value: point.value }, { time: 2 / 3, value: next.value }];
      }
    });
  };
  form.onsubmit = function(event){
    event.preventDefault();
    setPoint(tick.valueAsNumber, value.valueAsNumber);
  };
  remove.onclick = function(){
    var [point] = selection(points());
    if (!point) return;
    commit(function(){
      var remaining = points().filter(item => item !== point);
      if (remaining.length) track.automation[target.value] = remaining;
      else delete track.automation[target.value];
    });
  };
  view.section.appendChild(editor);
  view.automationLane = { sync };
}

function mountMidiLane(track, view){
  var editor = $('midiLaneTemplate').content.firstElementChild.cloneNode(true);
  var controller = editor.querySelector('.midi-lane-controller');
  var mode = editor.querySelector('.midi-lane-mode');
  var canvas = editor.querySelector('canvas');
  var drawing = canvas.getContext('2d');
  var form = editor.querySelector('form');
  var [step, value] = form.querySelectorAll('input');
  var remove = form.querySelector('.midi-lane-remove');
  var clear = form.querySelector('.midi-lane-clear');
  var cellWidth = 28, padding = 10;
  var gesture;
  function key(){ return controller.value; }
  function lane(){ return track.midiAutomation?.[key()]; }
  function editable(){ return !track.frozen && !freezePending.has(track); }
  Object.entries(MIDI_LANES).forEach(function([id, info]){ controller.add(new Option(info.label, id)); });
  Object.entries(MIDI_INTERPOLATIONS).forEach(function([id, label]){ mode.add(new Option(label, id)); });

  function draw(){
    if (!editor.open) return;
    var width = state.stepCount * cellWidth, height = canvas.height;
    if (canvas.width !== width) canvas.width = width;
    drawing.fillStyle = '#141e2a';
    drawing.fillRect(0, 0, width, height);
    var selected = gesture?.draft ?? lane();
    var maximum = MIDI_LANES[key()].max;
    function y(amount){ return height - padding - amount / maximum * (height - 2 * padding); }
    for (var i = 0; i < state.stepCount; i++){
      var x = i * cellWidth;
      drawing.fillStyle = i % 4 === 0 ? '#435369' : '#293747';
      drawing.fillRect(x, 0, 1, height);
      drawing.fillStyle = '#b6c9de';
      drawing.font = '10px sans-serif';
      drawing.fillText(i + 1, x + 3, height - 1);
    }
    drawing.fillStyle = '#435369';
    drawing.fillRect(0, y(MIDI_LANES[key()].initial), width, 1);
    drawing.strokeStyle = drawing.fillStyle = '#68daf4';
    drawing.lineWidth = 2;
    drawing.beginPath();
    for (var x = 0; x < width; x++){
      var tick = Math.max(0, x / cellWidth - 0.5) * TICKS_PER_STEP;
      var pointY = y(midiLaneValue(key(), selected, tick));
      if (x === 0) drawing.moveTo(x, pointY);
      else drawing.lineTo(x, pointY);
    }
    drawing.stroke();
    selected?.points.forEach(function(point){
      if (point.tick >= state.stepCount * TICKS_PER_STEP) return;
      drawing.beginPath();
      drawing.arc((point.tick / TICKS_PER_STEP + 0.5) * cellWidth, y(point.value), 4, 0, 2 * Math.PI);
      drawing.fill();
    });
  }
  function syncPoint(){
    var tick = (step.valueAsNumber - 1) * TICKS_PER_STEP;
    value.value = Math.round(midiLaneValue(key(), lane(), tick));
    remove.disabled = !editable() || !lane()?.points.some(function(point){ return point.tick === tick; });
  }
  function sync(){
    step.max = state.stepCount;
    if (step.valueAsNumber > state.stepCount) step.value = state.stepCount;
    value.max = MIDI_LANES[key()].max;
    mode.value = lane()?.interpolation ?? 'linear';
    mode.disabled = !editable() || !lane();
    clear.disabled = !editable() || !lane();
    editor.inert = !editable();
    syncPoint();
    draw();
  }
  function commit(next){
    if (!editable()) return;
    editProject(function(){
      if (next.points.length){
        (track.midiAutomation ??= {})[key()] = next;
      } else if (track.midiAutomation){
        delete track.midiAutomation[key()];
        if (!Object.keys(track.midiAutomation).length) delete track.midiAutomation;
      }
      refreshMidiAutomation(track);
      sync();
    });
  }
  function draft(){
    return lane() ? structuredClone(lane()) : { interpolation: mode.value, points: [] };
  }
  function writePoint(points, index, amount){
    var tick = index * TICKS_PER_STEP;
    var existing = points.findIndex(function(point){ return point.tick >= tick; });
    var point = { tick, value: amount };
    if (existing === -1) points.push(point);
    else points.splice(existing, Number(points[existing].tick === tick), point);
  }
  function coordinates(event){
    var bounds = canvas.getBoundingClientRect();
    var index = Math.floor((event.clientX - bounds.left) / cellWidth);
    var ratio = (bounds.bottom - padding - event.clientY) / (bounds.height - 2 * padding);
    return {
      index: Math.max(0, Math.min(state.stepCount - 1, index)),
      amount: Math.round(Math.max(0, Math.min(1, ratio)) * MIDI_LANES[key()].max),
    };
  }
  function paint(event){
    var point = coordinates(event);
    var previous = gesture.last ?? point;
    var distance = point.index - previous.index;
    for (var offset = 0; offset < Math.abs(distance); offset++){
      var amount = previous.amount + (point.amount - previous.amount) * offset / Math.abs(distance);
      writePoint(gesture.draft.points, previous.index + Math.sign(distance) * offset, Math.round(amount));
    }
    writePoint(gesture.draft.points, point.index, point.amount);
    gesture.last = point;
    draw();
  }
  canvas.onpointerdown = function(event){
    if (!editable() || gesture || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    gesture = { pointer: event.pointerId, draft: draft() };
    paint(event);
  };
  canvas.onpointermove = function(event){
    if (gesture?.pointer === event.pointerId) paint(event);
  };
  canvas.onpointerup = function(event){
    if (gesture?.pointer !== event.pointerId) return;
    paint(event);
    var completed = gesture;
    gesture = null;
    step.value = completed.last.index + 1;
    commit(completed.draft);
  };
  canvas.onlostpointercapture = function(){
    if (!gesture) return;
    gesture = null;
    draw();
  };
  function removePoint(index){
    var next = draft();
    next.points = next.points.filter(function(point){ return point.tick !== index * TICKS_PER_STEP; });
    commit(next);
  }
  canvas.oncontextmenu = function(event){
    event.preventDefault();
    var index = coordinates(event).index;
    step.value = index + 1;
    removePoint(index);
  };
  editor.ontoggle = draw;
  controller.onchange = sync;
  mode.onchange = function(){ commit({ ...draft(), interpolation: mode.value }); };
  step.oninput = syncPoint;
  form.onsubmit = function(event){
    event.preventDefault();
    var next = draft();
    writePoint(next.points, step.valueAsNumber - 1, value.valueAsNumber);
    commit(next);
  };
  remove.onclick = function(){ removePoint(step.valueAsNumber - 1); };
  clear.onclick = function(){ commit({ points: [] }); };
  view.section.append(editor);
  view.midiLane = { editor, controller, sync };
  sync();
}

function mountTrack(track){
  var section = $(track.type + 'TrackTemplate').content.firstElementChild.cloneNode(true);
  var controls = {};
  var prefix = $('tracks').querySelector('[data-track-type="' + track.type + '"]')
    ? 'track-' + (++nextControlPrefix) + '-' : '';
  section.dataset.trackType = track.type;
  section.querySelectorAll('[id]').forEach(function(control){
    controls[control.id] = control;
    control.id = prefix + control.id;
  });
  var view = { section: section, controls: controls };
  trackViews.set(track, view);
  section.querySelector('h2').after($('trackActions').content.cloneNode(true));
  if (supportsTakes(track)) mountTakeEditor(track, view);
  mountTrackEffects(track, section);
  if (supportsMidiEffects(track)) mountMidiEffects(track, section);
  section.querySelector('.freeze-track').onclick = function(){ toggleTrackFreeze(track); };
  view.folderSelect = /** @type {HTMLSelectElement} */ (section.querySelector('.track-folder-select'));
  view.folderSelect.onchange = trackEdit(function(){
    var id = Number(this.value);
    track.folderId = id || undefined;
    syncTrackFolders();
    syncFolderAudio();
    var folder = trackFolder(track);
    if (folder?.collapsed) folderViews.get(folder).collapse.focus();
    else this.focus();
  });
  var rename = section.querySelector('.rename-track');
  var remove = section.querySelector('.delete-track');
  rename.onclick = function(){
    var name = prompt('トラック名（' + MAX_TRACK_NAME + '文字まで）', track.name)?.trim();
    if (!name) return;
    if (name.length > MAX_TRACK_NAME){
      setStatus('トラック名は' + MAX_TRACK_NAME + '文字以内で入力してください。');
      return;
    }
    editProject(function(){
      track.name = name;
      syncTrackName(track, view);
      if (track.type === 'sample') syncSampleControls();
      refreshLauncher();
      syncMixerChannels();
      syncRepeatTracks();
      syncGrooveTracks();
      syncAccompanimentTargets();
    });
  };
  remove.onclick = trackEdit(function(){
    if (takePreview?.track === track) stopTakePreview();
    stopSamples(function(sampleTrack){ return sampleTrack === track; });
    var removed = state.tracks.indexOf(track);
    var selected = $('repeatTrack').value;
    state.tracks.splice(removed, 1);
    state.mixSnapshots.forEach(function(snapshot){
      snapshot.tracks.splice(removed, 1);
      snapshot.tracks.forEach(function(mix){
        if (mix) removeDuckTrigger(mix, removed);
      });
    });
    state.scenes.forEach(function(scene){ scene.clips.splice(removed, 1); });
    graph?.resetDuck();
    state.tracks.forEach(function(target){ removeDuckTrigger(target, removed); });
    if (Number(selected) === removed) $('repeatTrack').value = 'all';
    else if (Number(selected) > removed) $('repeatTrack').value = Number(selected) - 1;
    if (track === shortcutTrack) setShortcutTrack(state.tracks[removed] || state.tracks[removed - 1] || null);
    section.remove();
    if (takeRecording?.track === track) finishTakeRecording();
    syncTrackList();
    $('btnAddTrack').focus();
  });
  bindTrackToggle(controls[track.type + 'Mute'], track, 'mute', 'on-m');
  bindTrackToggle(controls[track.type + 'Solo'], track, 'solo', 'on-s');
  if (track.type === 'sample'){
    view.syncAudioNoteSources = mountSampleEditor(track, section.querySelector('.sample-editor'));
    var audioTakesButton = view.audioTakesButton = document.createElement('button');
    audioTakesButton.type = 'button';
    audioTakesButton.textContent = '録音テイクを表示';
    audioTakesButton.hidden = !track.audioLayers?.length;
    audioTakesButton.onclick = function(){
      if (sampleCapture) return;
      editProject(function(){ audioRecordingTarget = track; });
      syncSampleControls();
      $('audioRecordTarget').focus();
    };
    section.querySelector('.track-actions').append(audioTakesButton);
    controls.samplePreview.onclick = function(){
      ensureCtx();
      playSample(ctx, graph, track, ctx.currentTime + 0.02, DEFAULT_VELOCITY);
    };
  } else if (track.type === 'drum'){
    mountDrumKit(track, section.querySelector('.drum-kit'));
    mountDrumGenerator(track, section.querySelector('.drum-generator'));
  } else {
    bindPitchedControls(track, controls);
    if (track.type === 'bass') mountBassGenerator(track, section.querySelector('.bass-generator'));
    var chordControls = $('chordControls').content.firstElementChild.cloneNode(true);
    var place = chordControls.querySelector('button');
    controls.harmonyStatus = chordControls.querySelector('[role=status]');
    if (supportsChordTrack(track)){
      place.onclick = trackEdit(function(){
        if (chordEditable(track)) placeTrackChords(track, controls.harmonyStatus);
      });
      var editChords = document.createElement('button');
      editChords.type = 'button';
      editChords.textContent = 'コードトラックを編集';
      editChords.onclick = function(){
        $('chordTrackPanel').open = true;
        selectChordTarget(track);
        $('chordTarget').focus();
      };
      chordControls.prepend(editChords);
    } else {
      place.onclick = trackEdit(function(){ placeChordProgression(track, controls.harmonyStatus); });
    }
    controls[track.type + 'Velocity'].before(chordControls);
    view.pianoTouch = mountPianoTouch(track, view);
    if (track.type === 'sampler') mountSamplerKeymap(track, controls);
    else {
      mountVelocityExpression(track, controls);
      view.score = mountScoreEditor(track, view);
    }
    mountMidiLane(track, view);
  }
  mountAutomationLane(track, view);
  syncTrackName(track, view);
  $('tracks').appendChild(section);
  syncFreezeControls(track);
  if (!shortcutTrack) setShortcutTrack(track);
  section.addEventListener('focusin', function(e){
    setShortcutTrack(track);
    if (!e.target.matches('.cell') || e.target === selectionCell(false)) return;
    selectCell(Number(e.target.dataset.gridIndex));
  });
  section.addEventListener('click', function(e){
    if (!section.isConnected) return;
    setShortcutTrack(track);
    var cell = e.target.closest('.cell');
    if (cell) selectCell(Number(cell.dataset.gridIndex));
  });
}

function mountVelocityExpression(track, controls){
  var expression = $('velocityExpression').content.firstElementChild.cloneNode(true);
  var syncExpression = Array.from(expression.querySelectorAll('[data-expression]'), function(input){
    var key = input.dataset.expression;
    var output = input.parentElement.querySelector('output');
    function sync(){
      input.value = Math.round(track[key] * 100);
      output.value = input.value + '%';
    }
    sync();
    bindRange(input, function(){
      track[key] = Number(this.value) / 100;
      sync();
    });
    return sync;
  });
  function syncVelocityExpression(){ syncExpression.forEach(function(sync){ sync(); }); }
  controls[track.type + 'Velocity'].before(expression);
  if (track.type === 'synth') mountInstrumentPresets(track, controls, syncVelocityExpression);
}

var folderViews = new WeakMap();

/** @param {TrackFolder} folder */
function mountTrackFolder(folder){
  var template = /** @type {HTMLTemplateElement} */ ($('trackFolder'));
  var section = /** @type {HTMLElement} */ (template.content.firstElementChild.cloneNode(true));
  var heading = section.querySelector('h2');
  var members = /** @type {HTMLElement} */ (section.querySelector('.track-folder-members'));
  var collapse = /** @type {HTMLButtonElement} */ (section.querySelector('.folder-collapse'));
  members.id = 'folder-members-' + folder.id;
  collapse.setAttribute('aria-controls', members.id);
  collapse.onclick = trackEdit(function(){
    folder.collapsed = !folder.collapsed;
    syncTrackFolders();
  });
  section.querySelector('.folder-rename').addEventListener('click', function(){
    var name = askFolderName(folder.name);
    if (!name) return;
    editProject(function(){
      folder.name = name;
      syncTrackFolders();
    });
  });
  section.querySelector('.folder-delete').addEventListener('click', trackEdit(function(){
    state.tracks.forEach(function(track){
      if (track.folderId === folder.id) delete track.folderId;
    });
    state.folders = state.folders.filter(item => item !== folder);
    syncTrackFolders();
    syncFolderAudio();
    $('btnAddFolder').focus();
  }));
  var toggles = { mute: section.querySelector('.folder-mute'), solo: section.querySelector('.folder-solo') };
  for (const key of /** @type {const} */ (['mute', 'solo'])){
    toggles[key].addEventListener('click', trackEdit(function(){
      folder[key] = !folder[key];
      sync();
      syncFolderAudio();
    }));
  }
  for (const key of /** @type {const} */ (['vol', 'pan'])){
    var slider = /** @type {HTMLInputElement} */ (section.querySelector('.folder-' + key));
    slider.value = String(Math.round(folder[key] * 100));
    bindRange(slider, function(){
      folder[key] = Number(this.value) / 100;
      syncFolderValue(this, key);
      graph?.syncFolderMix();
    });
    syncFolderValue(slider, key);
  }
  function sync(){
    heading.textContent = folder.name;
    section.setAttribute('aria-label', folder.name);
    collapse.textContent = folder.collapsed ? '展開' : '折りたたむ';
    collapse.setAttribute('aria-expanded', String(!folder.collapsed));
    members.hidden = folder.collapsed;
    for (var key of /** @type {const} */ (['mute', 'solo'])){
      toggles[key].setAttribute('aria-pressed', String(folder[key]));
      toggles[key].classList.toggle(key === 'mute' ? 'on-m' : 'on-s', folder[key]);
    }
  }
  var view = { section, members, collapse, sync };
  folderViews.set(folder, view);
  return view;
}

/** @param {HTMLInputElement} slider
 *  @param {'vol' | 'pan'} key */
function syncFolderValue(slider, key){
  slider.parentElement.querySelector('output').textContent =
    key === 'vol' ? slider.value + '%' : panLabel(Number(slider.value));
}

function askFolderName(current){
  var name = prompt('フォルダ名（' + MAX_TRACK_NAME + '文字まで）', current)?.trim();
  if (name && name.length > MAX_TRACK_NAME){
    setStatus('フォルダ名は' + MAX_TRACK_NAME + '文字以内で入力してください。');
    return;
  }
  return name;
}

function syncFolderAudio(){
  graph?.syncFolderMix();
  syncTrackAudibility();
}

function syncTrackFolders(){
  var root = $('tracks');
  var folders = new Map();
  var order = new Map([[root, []]]);
  var options = [new Option('所属なし', '')];
  state.folders.forEach(function(folder){
    var view = folderViews.get(folder) ?? mountTrackFolder(folder);
    view.sync();
    folders.set(folder.id, view);
    order.get(root).push(view.section);
    order.set(view.members, []);
    options.push(new Option(folder.name, String(folder.id)));
  });
  state.tracks.forEach(function(track){
    var view = trackViews.get(track);
    var select = view.folderSelect;
    if (select.options.length !== options.length || options.some((option, index) =>
      option.value !== select.options[index].value || option.text !== select.options[index].text)){
      select.replaceChildren(...options.map(option => option.cloneNode(true)));
    }
    select.value = track.folderId === undefined ? '' : String(track.folderId);
    select.disabled = !state.folders.length;
    order.get(folders.get(track.folderId)?.members ?? root).push(view.section);
  });
  // 移動が必要な要素だけを差し替え、編集コントロールのフォーカスを維持する。
  order.forEach(function(sections, parent){
    sections.forEach(function(section){
      if (section.parentElement !== parent) parent.appendChild(section);
    });
  });
  order.forEach(function(sections, parent){
    var next = parent.firstElementChild;
    sections.forEach(function(section){
      if (section === next) next = next.nextElementSibling;
      else parent.insertBefore(section, next);
    });
  });
  var activeSections = new Set(order.get(root));
  Array.from(root.children).forEach(function(section){
    if (!activeSections.has(section)) section.remove();
  });
  if (!shortcutTrack || trackFolder(shortcutTrack)?.collapsed){
    setShortcutTrack(state.tracks.find(track => !trackFolder(track)?.collapsed) ?? null);
  }
  var add = /** @type {HTMLButtonElement} */ ($('btnAddFolder'));
  add.disabled = state.folders.length >= MAX_TRACK_FOLDERS;
}

function appendTrack(track){
  state.mixSnapshots.forEach(function(snapshot){ snapshot.tracks.push(null); });
  state.tracks.push(track);
  state.scenes.forEach(function(scene){ scene.clips.push(null); });
  mountTrack(track);
  syncTrackList();
}

function syncTrackList(){
  syncTrackFolders();
  if (graph) graph.syncTracks();
  refreshLauncher();
  syncMixerChannels();
  syncRepeatTracks();
  syncGrooveTracks();
  syncAccompanimentTargets();
  syncAutomationControls();
  $('btnAddTrack').disabled = state.tracks.length >= MAX_TRACKS;
  syncSampleControls();
}

/* ---------- キーボード選択と編集 ---------- */
var shortcutTrack = null;
var selectionAnchor = null, selectionCursor = null, selectAllEvents = false;
var arrowOffsets = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };

function setShortcutTrack(track){
  if (track === shortcutTrack) return;
  releaseMidiNotes();
  selectionAnchor = selectionCursor = null;
  selectAllEvents = false;
  if (shortcutTrack){
    paintSelection();
    trackViews.get(shortcutTrack).section.classList.remove('current-track');
  }
  shortcutTrack = track;
  if (track) trackViews.get(track).section.classList.add('current-track');
  syncMidiStatus();
}

function clampCell(row, column){
  var columns = gridColumnCount();
  var rows = trackViews.get(shortcutTrack).cells.length / columns;
  return { row: Math.max(0, Math.min(rows - 1, row)),
           column: Math.max(0, Math.min(columns - 1, column)) };
}

function clampSelection(){
  if (!selectionCursor) return;
  selectionAnchor = clampCell(selectionAnchor.row, selectionAnchor.column);
  selectionCursor = clampCell(selectionCursor.row, selectionCursor.column);
}

function selectionCell(ensureVisibleCell = true){
  if (!selectionCursor) return null;
  var view = trackViews.get(shortcutTrack);
  var index = selectionCursor.row * gridColumnCount() + selectionCursor.column;
  return view.cells[index] ?? (ensureVisibleCell ? view.getGridCell?.(index) : null);
}

function selectCell(index){
  var columns = gridColumnCount();
  selectionAnchor = selectionCursor = { row: Math.floor(index / columns), column: index % columns };
  selectAllEvents = false;
  paintSelection();
}

function selectionContains(row, column){
  return selectionAnchor &&
    row >= Math.min(selectionAnchor.row, selectionCursor.row) &&
    row <= Math.max(selectionAnchor.row, selectionCursor.row) &&
    column >= Math.min(selectionAnchor.column, selectionCursor.column) &&
    column <= Math.max(selectionAnchor.column, selectionCursor.column);
}

function updateSelectionCell(track, cell, index){
  var columns = gridColumnCount();
  var selected = track === shortcutTrack && (selectAllEvents
    ? cell.matches('.on, .synth-on') || cell.hasChildNodes()
    : !!selectionContains(Math.floor(index / columns), index % columns));
  cell.classList.toggle('shortcut-selected', selected);
}

function paintSelection(){
  var view = trackViews.get(shortcutTrack);
  if (view.mountedGridCells){
    view.mountedGridCells.forEach(index => updateSelectionCell(shortcutTrack, view.cells[index], index));
  } else view.cells?.forEach((cell, index) => updateSelectionCell(shortcutTrack, cell, index));
}

function moveSelection(key, extend){
  var [rowOffset, columnOffset] = arrowOffsets[key];
  var firstCell = { row: 0, column: 0 };
  var current = selectionCursor || firstCell;
  var next = selectionCursor || extend
    ? clampCell(current.row + rowOffset, current.column + columnOffset)
    : firstCell;
  selectionAnchor = extend ? selectionAnchor || current : next;
  selectionCursor = next;
  selectAllEvents = false;
  paintSelection();
  selectionCell().focus();
}

function trackEvents(track, withComp = false){
  var events = [];
  if (track.type === 'drum'){
    track.parts.forEach(function(part, row){
      function addHit(patternPart, tick){
        events.push({ row: row, tick: tick, velocity: drumVelocity(patternPart, tick),
          part: part, settings: patternPart.stepSettings[tick] });
      }
      if (withComp) forEachCompDrumHit(track, part, row, addHit);
      else drumHitPositions(part).forEach(tick => addHit(part, tick));
    });
  } else if (track.type === 'sample'){
    Object.entries(track.hits).forEach(function([tick, velocity]){
      events.push({ row: 0, tick: Number(tick), velocity: velocity });
    });
  } else {
    var top = pianoRange(track).top;
    function addNote(midi, tick, velocity, length){
      events.push({ row: top - midi, tick: tick, velocity: velocity, midi: midi, length: length });
    }
    if (withComp) forEachCompNote(track, addNote);
    else forEachNote(track, (midi, tick, velocity) => addNote(midi, tick, velocity, noteLength(track, midi, tick)));
  }
  return events;
}

function writeTrackEvent(track, event, tick, add){
  if (event.part){
    var part = event.part;
    if (Number.isInteger(tick)) part.steps[tick] = add;
    else if (add){
      part.fractionalHits.push(tick);
      part.fractionalHits.sort(function(a, b){ return a - b; });
    } else {
      part.fractionalHits = part.fractionalHits.filter(function(hit){ return hit !== tick; });
    }
    if (add && event.velocity !== DEFAULT_VELOCITY) part.velocities[tick] = event.velocity;
    else delete part.velocities[tick];
    if (add && event.settings) part.stepSettings[tick] = event.settings;
    else delete part.stepSettings[tick];
    return;
  }
  var events = track.type === 'sample' ? track.hits : track.notes;
  var key = track.type === 'sample' ? tick : event.midi + ':' + tick;
  if (add){
    events[key] = event.velocity;
    if (event.length !== undefined) (track.noteLengths ??= {})[key] = event.length;
  } else {
    delete events[key];
    if (track.noteLengths) delete track.noteLengths[key];
  }
}

function editSelectedEvents(duplicate){
  var track = shortcutTrack;
  if (track.frozen) return;
  var snap = state.gridSnap;
  var events = trackEvents(track);
  var selected = events.filter(function(event){
    return selectAllEvents || selectionContains(event.row, Math.floor(event.tick / snap));
  });
  if (!selected.length) return;
  var offset = 0;
  if (duplicate){
    var occupied = new Set(events.map(function(event){ return event.row + ':' + event.tick; }));
    var columns = selectAllEvents
      ? selected.map(function(event){ return Math.floor(event.tick / snap); })
      : [selectionAnchor.column, selectionCursor.column];
    offset = (Math.max(...columns) - Math.min(...columns) + 1) * snap;
    selected = selected.filter(function(event){
      var destination = event.tick + offset;
      return destination < state.stepCount * TICKS_PER_STEP &&
        !occupied.has(event.row + ':' + destination);
    });
    if (!selected.length){
      setStatus('パターン内に複製できる位置がありません。');
      return;
    }
  }
  editProject(function(){
    selected.forEach(function(event){
      writeTrackEvent(track, event, event.tick + offset, duplicate);
    });
    refreshTrackGrid(track);
    markedColumn = -1;
  });
  setStatus(selected.length + (duplicate ? '音を複製しました。' : '音を削除しました。'));
}

/* ---------- コマンドパレットとショートカット設定 ---------- */
var shortcutStorageKey = 'muse-daw-shortcuts-v1';

function buttonCommand(id, label, keywords, buttonId, shortcut){
  return {
    id, label, keywords, buttonId, shortcut,
    run: function(){ $(buttonId).click(); },
    available: function(){ return !$(buttonId).disabled; },
  };
}

function toggleCommandPanel(id){
  var panel = $(id);
  panel.open = !panel.open;
  panel.querySelector('summary').focus();
}

var commands = [
  buttonCommand('play', '再生／停止', 'play stop transport saisei teishi', 'btnPlay', 'Space'),
  buttonCommand('stop', '停止', 'stop teishi', 'btnStop'),
  buttonCommand('record', 'マイク録音を開始', 'record audio rokuon', 'btnRecordStart'),
  buttonCommand('stopRecording', 'マイク録音を停止', 'stop record rokuon', 'btnRecordStop'),
  buttonCommand('midiRecord', 'MIDI録音を切り替え', 'midi record rokuon', 'btnMidiRecord'),
  buttonCommand('save', 'プロジェクトをブラウザに保存', 'save hozon', 'btnSave', 'Mod+s'),
  buttonCommand('importJson', 'プロジェクトをJSONから読み込む', 'load open import project yomikomi', 'btnProjectImport'),
  buttonCommand('exportJson', 'プロジェクトをJSONに書き出す', 'export project download', 'btnProjectExport'),
  buttonCommand('newProject', '新規プロジェクト', 'new project shinki', 'btnNewProject'),
  buttonCommand('addTrack', 'トラックを追加', 'add track tsuika', 'btnAddTrack'),
  buttonCommand('undo', '元に戻す', 'undo', 'btnUndo', 'Mod+z'),
  buttonCommand('redo', 'やり直す', 'redo', 'btnRedo', 'Mod+Shift+z'),
  buttonCommand('demo', 'デモプロジェクトを読み込む', 'demo load', 'btnDemo'),
  ...['wav', 'mp3', 'flac'].map(function(format){
    return {
      id: 'export-' + format,
      label: format.toUpperCase() + '書き出し',
      keywords: 'export audio render kakidashi',
      run: function(){ void exportMaster(null, format); },
      available: function(){ return !$('btnExport').disabled; },
    };
  }),
  buttonCommand('video-export', '動画付き書き出し', 'export video waveform kakidashi', 'btnVideoExport'),
  { id: 'tempo', label: 'テンポマップを開閉', keywords: 'tempo map bpm',
    run: function(){ toggleCommandPanel('tempoPanel'); } },
  { id: 'chords', label: 'コードトラックを開閉', keywords: 'chord track harmony',
    run: function(){ toggleCommandPanel('chordTrackPanel'); } },
];

var fixedShortcuts = new Set([
  'Mod+k', '/', '?', 'Shift+?', 'Mod+a', 'Mod+d', 'j', 'k', 'l', 'Delete', 'Backspace',
  ...Object.keys(arrowOffsets), ...Object.keys(arrowOffsets).map(key => 'Shift+' + key),
]);
var shortcutPattern = /^(?:Mod\+)?(?:Alt\+)?(?:Shift\+)?(?:[a-z0-9`~!@#$%^&*()_+={}\[\]|\\:;"'<>,.?/-]|Space|Enter|Backspace|Delete|Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown|Insert|F(?:[1-9]|1[0-2]))$/;
var shortcutOverrides = readShortcutPreferences();
var shortcutCapture = null;

function shortcutFor(command, overrides = shortcutOverrides){
  return overrides[command.id] ?? command.shortcut;
}

function validShortcutOverrides(overrides){
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return false;
  if (!Object.entries(overrides).every(function([id, binding]){
    return commands.some(command => command.id === id) && typeof binding === 'string' &&
      binding === binding.trim() && shortcutPattern.test(binding) && !fixedShortcuts.has(binding);
  })) return false;
  var bindings = commands.map(command => shortcutFor(command, overrides)).filter(Boolean);
  return new Set(bindings).size === bindings.length;
}

function validateProjectShortcuts(bindings){
  if (bindings !== undefined && !validShortcutOverrides(bindings)){
    throw new Error('ショートカット設定に無効なキーまたは重複があります。');
  }
}

function readShortcutPreferences(){
  try {
    var bindings = JSON.parse(localStorage.getItem(shortcutStorageKey));
    if (validShortcutOverrides(bindings)) return bindings;
  } catch {}
  return {};
}

function setShortcutPreferences(bindings){
  shortcutOverrides = { ...bindings };
  syncCommandShortcuts();
  try {
    localStorage.setItem(shortcutStorageKey, JSON.stringify(shortcutOverrides));
  } catch {
    return false;
  }
  return true;
}

function restoreProjectShortcuts(project){
  if (project.shortcuts !== undefined && !setShortcutPreferences(project.shortcuts)){
    setStatus('ショートカットはこのセッションに適用しました。ブラウザには保存できませんでした。');
  }
}

function eventShortcut(event){
  if ((event.ctrlKey && event.metaKey) || event.getModifierState('AltGraph')) return '';
  var key = event.key;
  if (key === ' ' || event.code === 'Space') key = 'Space';
  if (key.length === 1) key = key.toLowerCase();
  return (event.ctrlKey || event.metaKey ? 'Mod+' : '') +
    (event.altKey ? 'Alt+' : '') + (event.shiftKey ? 'Shift+' : '') + key;
}

function displayShortcut(binding){
  return binding ? binding.replace(/^Mod\+/, 'Ctrl／Cmd+') : '未割り当て';
}

function syncCommandShortcuts(){
  commands.forEach(function(command){
    var button = command.buttonId && $(command.buttonId);
    if (!button) return;
    var binding = shortcutFor(command);
    if (!binding) button.removeAttribute('aria-keyshortcuts');
    else {
      var alternatives = binding.startsWith('Mod+')
        ? ['Control+' + binding.slice(4), 'Meta+' + binding.slice(4)] : [binding];
      button.setAttribute('aria-keyshortcuts', alternatives.map(key => key.replace(/\+$/, 'Plus')).join(' '));
    }
  });
}

function fuzzyCommandScore(command, query){
  var label = command.label.normalize('NFKC').toLowerCase();
  var text = label + ' ' + command.keywords;
  var index = text.indexOf(query);
  if (index !== -1) return index < label.length ? index : 30 + index;
  var position = -1, gaps = 0;
  for (var character of query){
    var next = text.indexOf(character, position + 1);
    if (next === -1) return Infinity;
    gaps += next - position - 1;
    position = next;
  }
  return 100 + gaps;
}

function paletteCommands(){
  var saved = Array.from($('projectList').querySelectorAll('button.load-project')).map(function(button){
    return {
      label: 'ブラウザ保存を読み込む — ' + button.dataset.projectName,
      keywords: 'open load saved project yomikomi',
      run: function(){ button.click(); },
    };
  });
  return [
    ...commands, ...saved,
    { label: 'キーボードショートカット設定', keywords: 'keyboard shortcuts settings',
      run: function(){ $('btnShortcutHelp').click(); } },
  ];
}

function renderCommandPalette(){
  var results = $('commandResults');
  var query = $('commandSearch').value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
  var matches = paletteCommands().map(command => ({ command, score: fuzzyCommandScore(command, query) }))
    .filter(match => Number.isFinite(match.score)).sort((left, right) => left.score - right.score);
  results.replaceChildren();
  matches.forEach(function({ command }){
    var row = document.createElement('li');
    var button = document.createElement('button');
    button.type = 'button';
    button.textContent = command.label;
    button.disabled = command.available?.() === false;
    var binding = shortcutFor(command);
    if (binding){
      var key = document.createElement('kbd');
      key.textContent = displayShortcut(binding);
      button.appendChild(key);
    }
    button.onclick = function(){
      if (command.available?.() === false) return;
      $('commandPalette').close();
      command.run();
    };
    row.appendChild(button);
    results.appendChild(row);
  });
  $('commandResultStatus').textContent = matches.length ? matches.length + '件のコマンド' : '一致するコマンドがありません。';
}

function toggleCommandPalette(){
  var dialog = $('commandPalette');
  if (dialog.open){
    dialog.close();
    return;
  }
  $('commandSearch').value = '';
  renderCommandPalette();
  dialog.showModal();
}

function renderShortcutSettings(focusId){
  var rows = $('shortcutRows');
  rows.replaceChildren();
  commands.forEach(function(command){
    var row = document.createElement('li');
    var label = document.createElement('span');
    label.textContent = command.label;
    var button = document.createElement('button');
    button.type = 'button';
    button.textContent = displayShortcut(shortcutFor(command));
    button.setAttribute('aria-label', command.label + 'のキーを変更（' + button.textContent + '）');
    button.onclick = function(){
      shortcutCapture = command;
      $('shortcutFeedback').textContent = command.label + 'に割り当てるキーを押してください。Escでキャンセルできます。';
    };
    button.onblur = function(){
      if (shortcutCapture !== command) return;
      shortcutCapture = null;
      $('shortcutFeedback').textContent = '';
    };
    button.onkeydown = function(event){
      if (shortcutCapture === command) captureShortcut(event, command);
    };
    row.append(label, button);
    rows.appendChild(row);
    if (command.id === focusId) button.focus();
  });
}

function captureShortcut(event, command){
  if (event.key === 'Tab' || event.isComposing) return;
  event.preventDefault();
  if (event.repeat || ['Control', 'Meta', 'Alt', 'Shift', 'AltGraph'].includes(event.key)) return;
  var feedback = $('shortcutFeedback');
  if (event.key === 'Escape'){
    shortcutCapture = null;
    feedback.textContent = 'キーの変更をキャンセルしました。';
    return;
  }
  var binding = eventShortcut(event);
  var conflicting = commands.find(other => other !== command && shortcutFor(other) === binding);
  if (conflicting || fixedShortcuts.has(binding)){
    feedback.textContent = displayShortcut(binding) + ' は既に' + (conflicting ? '「' + conflicting.label + '」に' : '') + '割り当てられています。';
    return;
  }
  if (!shortcutPattern.test(binding)){
    feedback.textContent = 'このキーは割り当てられません。';
    return;
  }
  var next = { ...shortcutOverrides };
  if (binding === command.shortcut) delete next[command.id];
  else next[command.id] = binding;
  shortcutCapture = null;
  var saved = setShortcutPreferences(next);
  renderShortcutSettings(command.id);
  feedback.textContent = saved ? 'ショートカットを変更しました。' : 'ショートカットを変更しましたが、ブラウザには保存できませんでした。';
}

function bindCommandPalette(){
  $('btnCommandPalette').onclick = toggleCommandPalette;
  $('commandSearch').oninput = renderCommandPalette;
  $('commandPalette').onkeydown = function(event){
    if (event.isComposing || event.defaultPrevented) return;
    if (eventShortcut(event) === 'Mod+k'){
      event.preventDefault();
      if (!event.repeat) toggleCommandPalette();
      return;
    }
    var results = Array.from($('commandResults').querySelectorAll('button:not(:disabled)'));
    var index = results.indexOf(event.target);
    var searching = event.target === $('commandSearch');
    if (!searching && index === -1) return;
    if (event.key === 'Enter' && searching){
      event.preventDefault();
      if (!event.repeat) results[0]?.click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp'){
      event.preventDefault();
      var next = index + (event.key === 'ArrowDown' ? 1 : -1);
      if (next === -1) $('commandSearch').focus();
      else results[next]?.focus();
    }
  };
  $('btnShortcutHelp').onclick = function(){
    $('shortcutFeedback').textContent = '';
    renderShortcutSettings();
    $('shortcutHelp').showModal();
  };
  $('shortcutHelp').onclose = function(){ shortcutCapture = null; };
  $('resetShortcuts').onclick = function(){
    var saved = setShortcutPreferences({});
    renderShortcutSettings();
    $('shortcutFeedback').textContent = saved ? '既定のショートカットに戻しました。' :
      '既定のショートカットに戻しましたが、ブラウザには保存できませんでした。';
  };
  syncCommandShortcuts();
}

function bindSpaceShortcutControls(){
  var selectors = [
    '#btnAddFolder', '#launcher', '#lyricsTrack', '#tempoPanel', '#projectSharing', '#btnUndo', '#btnRedo',
    '#btnShortcutHelp', '#btnCommandPalette', '#chordTrackPanel summary', '#btnNewProject', '#newProjectDialog button',
    '#btnVideoExport', '#btnProjectExport', '#btnProjectImport', '#btnImportMidi', '#aiPattern button', '#btnQuantize',
    '#btnHumanize', '#btnGroove', '#btnExtractGroove', '#btnAiMix', '#patternRepeat button', '#chordTrack button', '#modulationTrack button',
    '#btnSetLoop', '#btnClearLoop', '#arrangement', '#btnAddTrack', '#btnSampleBrowser', '#btnSampleImport',
    '#loudnessControls button', '#mixSnapshots', '#genrePresets', '#btnRecordStart', '#btnRecordStop',
    '#audioRecordTakes', '#btnMidiRecord', '#presetLibrary',
  ];
  document.querySelectorAll(selectors.join(',')).forEach(control => {
    control.setAttribute('data-space-control', '');
  });
}

function canRunSpaceShortcut(active){
  if (active.closest('[data-space-control], .track-folder > .row, .sampler-map, .drum-kit, .pattern-generator, .score-controls, .piano-touch-tools')) return false;
  if (active.matches('.cell')) return !active.closest('section').querySelector('.velocity-editor input').checked;
  if (active.matches('input, select')) return false;
  return !active.matches('button, summary') ||
    !active.closest('.track-actions, .midi-lane, .take-editor, .sample-editor, .track-eq, .chord-controls, .track-inserts > summary') &&
    !active.matches('.ms, [id$="samplePreview"]');
}

function handleShortcut(e){
  if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
  var active = document.activeElement;
  var editingText = active.isContentEditable || active.matches('textarea, input:not([type=checkbox]):not([type=file])');
  var binding = eventShortcut(e);
  if (!binding) return;
  if (binding === 'Mod+k' || (binding === '/' && !editingText && !active.matches('select'))){
    e.preventDefault();
    if (!e.repeat) toggleCommandPalette();
    return;
  }
  if (editingText) return;

  var action = commands.find(command => shortcutFor(command) === binding);
  if (action){
    if (binding === 'Space' && !canRunSpaceShortcut(active)) return;
    if (binding === 'Enter' && active.matches('button, summary, select, input, a[href]')) return;
    e.preventDefault();
    if (!e.repeat && action.available?.() !== false) action.run();
    return;
  }

  if (e.altKey) return;
  var command = e.ctrlKey !== e.metaKey;
  var plain = !e.ctrlKey && !e.metaKey;
  var key = e.key.toLowerCase();
  var pianoShortcuts = shortcutTrack && !shortcutTrack.frozen && trackViews.get(shortcutTrack).score?.editor.hidden !== false;
  if (binding === '?' || binding === 'Shift+?'){
    e.preventDefault();
    if (!e.repeat) $('btnShortcutHelp').click();
    return;
  }
  if (active.closest('#launcher, #lyricsTrack, #tempoPanel, #projectSharing, .sampler-map, .drum-kit, .pattern-generator')) return;
  if (plain && !e.shiftKey && ['j', 'k', 'l'].includes(key) && !active.matches('select, input')){
    e.preventDefault();
    if (!e.repeat){
      if (key === 'l') toggleSectionLoop();
      else jumpAdjacentSection(key === 'j' ? -1 : 1);
    }
  } else if (pianoShortcuts && plain && Object.hasOwn(arrowOffsets, e.key) && !active.matches('select, input')){
    e.preventDefault();
    moveSelection(e.key, e.shiftKey);
  } else if (pianoShortcuts && !e.shiftKey &&
             (command && (key === 'a' || key === 'd') ||
              plain && (key === 'delete' || key === 'backspace'))){
    e.preventDefault();
    if (e.repeat) return;
    if (key === 'a'){
      selectAllEvents = true;
      paintSelection();
    } else editSelectedEvents(key === 'd');
  }
}

/* ---------- クリップランチャー ---------- */
var launcherSlots = [];
var launcherSceneHeaders = [];
var launcherEditor = null;

function captureClip(track, startBar, bars){
  var start = (startBar - 1) * TICKS_PER_BAR;
  var end = start + bars * TICKS_PER_BAR;
  var events = trackEvents(track, true).filter(function(event){
    return event.tick >= start && event.tick < end;
  }).map(function(event){
    var hit = { tick: event.tick - start, velocity: event.velocity };
    if (!event.part){
      var release = event.tick + (event.length ?? TICKS_PER_STEP);
      var boundary = compNoteEnd(track, event.tick, release);
      var length = boundary < release ? boundary - event.tick : event.length;
      return { ...hit, midi: event.midi, ...(length !== undefined && { length }) };
    }
    return { ...hit, row: event.row, ...(event.settings && { settings: { ...event.settings } }) };
  });
  return { startBar: startBar, bars: bars, events: events };
}

function validLauncherScenes(scenes, tracks){
  var maxBars = MAX_TICKS / TICKS_PER_BAR;
  return Array.isArray(scenes) && scenes.length <= MAX_SCENES && scenes.every(function(scene){
    return scene && typeof scene.name === 'string' && scene.name.trim() && scene.name.length <= MAX_SCENE_NAME &&
      Array.isArray(scene.clips) && scene.clips.length === tracks.length &&
      scene.clips.every(function(clip, index){
        if (clip === null) return true;
        var type = tracks[index].type;
        if (!clip || type === 'sample' || !Number.isInteger(clip.startBar) || !Number.isInteger(clip.bars) ||
            clip.startBar < 1 || clip.bars < 1 || clip.startBar + clip.bars - 1 > maxBars ||
            !Array.isArray(clip.events)) return false;
        var keys = new Set();
        return clip.events.every(function(event){
          if (!event || !Number.isFinite(event.tick) || event.tick < 0 || event.tick >= clip.bars * TICKS_PER_BAR || !Number.isInteger(event.velocity) ||
              !inRange(event.velocity, 1, MAX_VELOCITY)) return false;
          var row = type === 'drum' ? event.row : event.midi;
          var settings = event.settings;
          if (!Number.isInteger(row) || !inRange(row, 0, type === 'drum' ? DRUMS.length - 1 : 127) ||
              (event.length !== undefined && (type === 'drum' || !inRange(event.length, 0.025, MAX_TICKS))) ||
              (settings !== undefined && (type !== 'drum' || !settings ||
               !Number.isInteger(settings.chance) || !inRange(settings.chance, 0, DEFAULT_DRUM_CHANCE) ||
               !Number.isInteger(settings.roll) || !inRange(settings.roll, 1, DRUMS[row].id === 'hihat' ? MAX_HAT_HITS : 1)))) return false;
          var key = row + ':' + event.tick;
          if (keys.has(key)) return false;
          keys.add(key);
          return true;
        });
      });
  });
}

function launcherButton(label, title, action){
  var button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.setAttribute('aria-label', title);
  button.onclick = action;
  return button;
}

function launchScene(scene){
  var changes = new Map(state.tracks.map(function(track, index){
    var clip = scene.clips[index];
    return [track, clip && { scene: scene, clip: clip }];
  }));
  queueClipChanges(changes);
}

function toggleClip(track, scene, clip){
  var slots = performanceSlots();
  var selected = slots.queued.has(track) ? slots.queued.get(track) : slots.active.get(track);
  queueClipChanges(new Map([[track, selected?.clip === clip ? null : { scene: scene, clip: clip }]]));
}

function syncLauncherPlayback(){
  var { active, queued } = performanceSlots();
  var queuedScenes = new Set();
  launcherSlots.forEach(function(slot){
    var run = active.get(slot.track);
    var pending = queued.get(slot.track);
    var isPlaying = run?.clip === slot.clip && liveClip(slot.track, run);
    var willStart = pending?.clip === slot.clip && liveClip(slot.track, pending);
    var willStop = isPlaying && queued.has(slot.track) && !willStart;
    if (willStart) queuedScenes.add(slot.scene);
    var status = willStart ? '起動待ち' : willStop ? '停止待ち' : isPlaying ? '再生中' : '';
    if (slot.state.textContent === status) return;
    slot.cell.toggleAttribute('data-playing', isPlaying);
    slot.cell.toggleAttribute('data-queued', willStart || willStop);
    slot.launch.classList.toggle('active', isPlaying);
    var stop = willStart || (isPlaying && !willStop);
    slot.launch.textContent = stop ? '■ ' + slot.clip.bars + '小節' : '▶ ' + slot.clip.bars + '小節';
    slot.launch.setAttribute('aria-label', slot.label + (stop ? ' 停止' : ' 再生'));
    slot.launch.setAttribute('aria-pressed', String(isPlaying));
    slot.state.textContent = status;
  });
  launcherSceneHeaders.forEach(function(item){
    item.cell.toggleAttribute('data-queued', queuedScenes.has(item.scene));
  });
}

function refreshLauncher(){
  var grid = $('launcherGrid');
  var scroll = $('launcherScroll');
  var left = scroll.scrollLeft;
  var focus = grid.contains(document.activeElement) ? document.activeElement.dataset.launcherFocus : null;
  grid.replaceChildren();
  launcherSlots = [];
  launcherSceneHeaders = [];
  $('btnAddScene').disabled = state.scenes.length >= MAX_SCENES;
  scroll.hidden = !state.scenes.length;
  $('launcherStatus').textContent = state.scenes.length ? '' : 'シーンを追加するとクリップを登録できます。';
  syncPerformanceGates();
  if (!state.scenes.length) return;

  var heading = grid.createTHead().insertRow();
  var trackHeader = document.createElement('th');
  trackHeader.scope = 'col';
  trackHeader.textContent = 'トラック';
  heading.appendChild(trackHeader);
  state.scenes.forEach(function(scene, index){
    var cell = document.createElement('th');
    cell.scope = 'col';
    var controls = document.createElement('div');
    controls.className = 'launcher-slot';
    var launch = launcherButton('▶ ' + scene.name, scene.name + ' を再生', function(){ launchScene(scene); });
    launch.dataset.launcherFocus = 'scene-' + index;
    var edit = launcherButton('編集', scene.name + ' を編集', function(){ openLauncherEditor(scene); });
    edit.dataset.launcherFocus = 'scene-edit-' + index;
    controls.append(launch, edit);
    cell.appendChild(controls);
    heading.appendChild(cell);
    launcherSceneHeaders.push({ scene: scene, cell: cell });
  });
  var body = grid.createTBody();
  state.tracks.forEach(function(track, trackIndex){
    var row = body.insertRow();
    var name = document.createElement('th');
    name.scope = 'row';
    name.textContent = track.name;
    row.appendChild(name);
    state.scenes.forEach(function(scene, sceneIndex){
      var cell = row.insertCell();
      if (track.type === 'sample' || track.frozen){
        cell.textContent = track.frozen ? 'フリーズ中' : '—';
        return;
      }
      var clip = scene.clips[trackIndex];
      var label = scene.name + ' / ' + track.name;
      var controls = document.createElement('div');
      controls.className = 'launcher-slot';
      if (clip){
        var launch = launcherButton('▶ ' + clip.bars + '小節', label + ' 再生', function(){
          toggleClip(track, scene, clip);
        });
        launch.setAttribute('aria-pressed', 'false');
        launch.dataset.launcherFocus = 'clip-' + trackIndex + '-' + sceneIndex;
        controls.appendChild(launch);
        var status = document.createElement('small');
        status.className = 'launcher-state';
        cell.append(controls, status);
        launcherSlots.push({ track: track, scene: scene, clip: clip, label: label, cell: cell, state: status, launch: launch });
      } else cell.appendChild(controls);
      var edit = launcherButton(clip ? '編集' : '＋ 登録', label + (clip ? ' を編集' : ' にクリップを登録'),
        function(){ openLauncherEditor(scene, track); });
      edit.dataset.launcherFocus = 'clip-edit-' + trackIndex + '-' + sceneIndex;
      controls.appendChild(edit);
    });
  });
  scroll.scrollLeft = left;
  if (focus) grid.querySelector('[data-launcher-focus="' + focus + '"]')?.focus({ preventScroll: true });
  syncLauncherPlayback();
}

function syncClipBarChoices(preferred = 1){
  var bars = $('launcherBars');
  var available = barCount(state.stepCount) - Number($('launcherStartBar').value) + 1;
  bars.replaceChildren();
  for (var length = 1; length <= available; length++) bars.add(new Option(length, length));
  bars.value = String(Math.min(preferred, available));
}

function openLauncherEditor(scene = null, track = null){
  var trackIndex = state.tracks.indexOf(track);
  var clip = track ? scene.clips[trackIndex] : null;
  launcherEditor = { scene: scene, track: track, focus: document.activeElement.dataset.launcherFocus };
  $('launcherDialogTitle').textContent = track ? scene.name + ' / ' + track.name : scene ? 'シーンを編集' : 'シーンを追加';
  $('launcherSceneFields').hidden = !!track;
  $('launcherClipFields').hidden = !track;
  $('launcherRemove').hidden = track ? !clip : !scene;
  var name = $('launcherSceneName');
  name.maxLength = MAX_SCENE_NAME;
  name.required = !track;
  name.value = scene?.name ?? 'シーン ' + (state.scenes.length + 1);
  name.setCustomValidity('');
  if (track){
    var start = $('launcherStartBar');
    var max = barCount(state.stepCount);
    start.replaceChildren();
    for (var bar = 1; bar <= max; bar++) start.add(new Option(bar, bar));
    start.value = String(Math.min(clip?.startBar ?? 1, max));
    syncClipBarChoices(clip?.bars);
  }
  $('launcherSave').textContent = track ? '範囲をコピーして登録' : '保存';
  $('launcherDialog').showModal();
  (track ? $('launcherStartBar') : name).focus();
}

function closeLauncherEditor(){
  var focus = launcherEditor.focus;
  $('launcherDialog').close();
  launcherEditor = null;
  var opener = focus && $('launcherGrid').querySelector('[data-launcher-focus="' + focus + '"]');
  (opener || $('btnAddScene')).focus({ preventScroll: true });
}

function bindLauncher(){
  $('performanceMode').onchange = function(){ setPerformanceMode(this.checked); };
  $('btnAddScene').onclick = function(){ openLauncherEditor(); };
  $('launcherStartBar').onchange = function(){ syncClipBarChoices(Number($('launcherBars').value)); };
  $('launcherSceneName').oninput = function(){ this.setCustomValidity(''); };
  $('launcherCancel').onclick = closeLauncherEditor;
  $('launcherDialog').oncancel = function(event){ event.preventDefault(); closeLauncherEditor(); };
  $('launcherForm').onsubmit = function(event){
    event.preventDefault();
    var { scene, track } = launcherEditor;
    var nameField = $('launcherSceneName');
    var name = nameField.value.trim();
    if (!track && !name){
      nameField.setCustomValidity('シーン名を入力してください。');
      nameField.reportValidity();
      return;
    }
    editProject(function(){
      if (track){
        scene.clips[state.tracks.indexOf(track)] = captureClip(track, Number($('launcherStartBar').value),
          Number($('launcherBars').value));
      } else if (scene) scene.name = name;
      else state.scenes.push({ name: name, clips: state.tracks.map(function(){ return null; }) });
      refreshLauncher();
    });
    closeLauncherEditor();
  };
  $('launcherRemove').onclick = function(){
    var { scene, track } = launcherEditor;
    editProject(function(){
      if (track) scene.clips[state.tracks.indexOf(track)] = null;
      else state.scenes.splice(state.scenes.indexOf(scene), 1);
      refreshLauncher();
    });
    closeLauncherEditor();
  };
}

/* ---------- イベント結線・初期化 ---------- */
function bind(){
  bindLauncher();
  bindMixSnapshots();
  bindGenrePresets();
  bindAiMix();
  bindHarmony();
  bindModulationTrack();
  bindAiComposition();
  bindAiPhrase();
  bindChordTrack();
  $('btnAiImport').onclick = function(){
    syncAiTargets();
    aiControls.dialog.showModal();
  };
  aiControls.mode.onchange = syncAiTargets;
  $('aiImportForm').onsubmit = applyAiImport;
  $('btnAiToggle').onclick = function(){
    if (!aiComparison) return;
    aiComparison.playB = !aiComparison.playB;
    syncAiComparison();
  };
  $('btnAiAdopt').onclick = adoptAiComparison;
  $('btnAiDiscard').onclick = function(){
    if (!aiComparison) return;
    editProject(function(){ aiComparison = null; });
    $('aiStatus').textContent = 'AI案を破棄しました。';
    $('btnAiImport').focus();
  };
  $('btnAiCancel').onclick = function(){ aiControls.dialog.close(); };
  $('btnAiCopyText').onclick = function(){ copyAiContext('text'); };
  $('btnAiCopyJson').onclick = function(){ copyAiContext('json'); };
  bindSampleCapture();
  bindSampleBrowser();
  bindReferenceControls();
  bindLyrics();
  bindVideoControls();
  bindMidiInput();
  bindMidiFileImport();
  $('btnPlay').onclick = function(){ playing ? stopPlay() : startPlay(); };
  $('btnStop').onclick = stopPlay;
  $('automationEnabled').onchange = trackEdit(function(){
    state.automationEnabled = this.checked;
    if (!this.checked) stopAutomationWrite();
    refreshAutomation();
    syncAutomationControls();
  });
  $('btnAutomationWrite').onclick = function(){
    finishRangeEdit();
    if (automationWriting) stopAutomationWrite();
    else automationWriting = true;
    syncAutomationControls();
  };
  $('btnAutomationClear').onclick = trackEdit(function(){
    if (automationWriting) stopAutomationWrite();
    state.tracks.forEach(function(track){ if (!track.frozen) track.automation = {}; });
    refreshAutomation();
    syncAutomationControls();
  });
  $('btnUndo').onclick = function(){ restoreHistory(undoStack, redoStack, '元に戻しました。'); };
  $('btnRedo').onclick = function(){ restoreHistory(redoStack, undoStack, 'やり直しました。'); };
  $('btnDemo').onclick = function(){
    saveAutomaticBackup();
    editProject(loadDemo);
  };
  bindPresetLibrary();
  bindNewProject();
  $('btnClear').onclick = function(){
    if (!confirm('現在のパターンをすべて消しますか？')) return;
    saveAutomaticBackup();
    editProject(clearPattern);
  };
  syncMasterQualityControls = mountQualityControls($('masterQuality'), state, function(){ graph?.applyFx(); });
  $('audioFormat').onchange = trackEdit(function(){
    state.audioFormat = this.value;
    syncAudioExportControls();
  });
  $('wavFormat').onchange = trackEdit(function(){ state.wavFormat = this.value; });
  $('btnAutoGain').onclick = applyAutoGain;
  $('duckTarget').onchange = syncDuckControls;
  $('btnDuck').onclick = trackEdit(function(){
    var target = selectedDuckTrack();
    var settings = target.sidechain ?? { ...DEFAULT_DUCK, trigger: Number($('duckTrigger').value) };
    target.sidechain = { ...settings, enabled: !settings.enabled };
    graph?.resetDuck();
    syncDuckControls();
  });
  $('duckTrigger').onchange = trackEdit(function(){
    var track = selectedDuckTrack();
    track.sidechain = { ...DEFAULT_DUCK, ...track.sidechain, trigger: Number(this.value) };
    graph?.resetDuck();
    syncDuckControls();
  });
  [['duckDepth', 'depth'], ['duckRelease', 'release']].forEach(function([id, key]){
    $(id).onchange = trackEdit(function(){
      if (this.value && this.validity.valid){
        var track = selectedDuckTrack();
        track.sidechain = { ...DEFAULT_DUCK, trigger: Number($('duckTrigger').value),
          ...track.sidechain, [key]: Number(this.value) };
        graph?.resetDuck();
      }
      syncDuckControls();
    });
  });
  bindArrangement();
  $('btnExport').onclick = function(){ void exportMaster(); };
  $('btnExportStems').onclick = function(){ openAudioExport(true); };
  bindVideoExport();
  $('btnExportMidi').onclick = exportMidi;
  $('stepCount').onchange = trackEdit(function(){
    var next = +this.value;
    if (state.tempoMap.some(point => !validChordBar(point.bar, next))){
      this.value = state.stepCount;
      setStatus('範囲外になるテンポ変更点を削除または移動してから、ステップ数を変更してください。');
      return;
    }
    setSequenceLength(next);
  });
  $('gridSnap').onchange = trackEdit(function(){
    state.gridSnap = +this.value;
    refreshGridControls();
  });
  $('btnQuantize').onclick = trackEdit(quantizePattern);
  $('repeatStart').onchange = $('repeatEnd').onchange = syncRepeatActions;
  $('btnDuplicate').onclick = trackEdit(function(){ repeatPattern(1); });
  $('btnRepeat').onclick = trackEdit(function(){ repeatPattern(Number($('repeatCount').value)); });
  $('btnSetLoop').onclick = trackEdit(function(){
    var range = { start: +$('loopStart').value, end: +$('loopEnd').value };
    if (!validLoop(range, state.stepCount)){
      setStatus('ループ開始は終了以前のステップを選んでください。');
      return;
    }
    state.sectionLoop = null;
    pendingSeek = null;
    state.loop = range;
    currentTick = loopStartTick();
    setStatus('');
    refreshLoopControls();
  });
  $('btnClearLoop').onclick = trackEdit(function(){
    state.loop = null;
    state.sectionLoop = null;
    setStatus('');
    refreshLoopControls();
  });
  $('btnProjectExport').onclick = exportProject;
  $('btnProjectImport').onclick = function(){ $('projectFile').click(); };
  $('projectFile').onchange = function(){
    var file = this.files[0];
    this.value = '';
    if (file) importProject(file);
  };

  $('metronomeEnabled').onchange = trackEdit(function(){
    state.metronome.enabled = this.checked;
    updateClickLevels();
  });
  $('countInEnabled').onchange = trackEdit(function(){
    state.metronome.countIn = this.checked;
  });
  bindRange($('metronomeVolume'), function(){
    state.metronome.volume = +this.value / 100;
    syncMetronomeControls();
  });
  bindTempoLane();
  bindRange($('bpm'), function(){
    state.bpm = +this.value;
    state.midiTempos = undefined;
    syncMidiTimingControls();
    refreshTempoLane();
    syncSpatialFxControls();
    syncVideo(true);
  });
  $('grooveTrack').onchange = function(){
    finishRangeEdit();
    grooveTrack = this.value === '' ? null : state.tracks[Number(this.value)];
    syncGrooveControls();
  };
  bindRange($('swing'), function(){ updateGroove('swing', (+this.value - 50) / 50); });
  $('humanizePreset').onchange = trackEdit(function(){ updateHumanize({ preset: this.value }); });
  bindRange($('humanizeAmount'), function(){ updateHumanize({ amount: +this.value }); });
  $('btnHumanize').onclick = trackEdit(function(){
    updateHumanize({ enabled: this.getAttribute('aria-pressed') !== 'true' });
  });
  $('grooveTemplate').onchange = trackEdit(function(){ updateGrooveTemplate({ template: this.value }); });
  bindRange($('grooveAmount'), function(){ updateGrooveTemplate({ amount: +this.value }); });
  $('btnGroove').onclick = trackEdit(function(){
    updateGrooveTemplate({ enabled: this.getAttribute('aria-pressed') !== 'true' });
  });
  $('btnExtractGroove').onclick = trackEdit(extractGrooveTemplate);
  ['master', 'mixerMaster'].forEach(function(id){
    bindRange($(id), function(){
      state.master = +this.value / 100;
      syncMasterFaders();
      if (graph) graph.applyFx();
    });
  });
  ['reverbEnabled', 'delayEnabled', 'reverbPreset', 'delayDivision'].forEach(function(key){
    $(key).onchange = trackEdit(function(){
      state[key] = this.type === 'checkbox' ? this.checked : this.value;
      syncSpatialFxControls();
    });
  });
  [
    ['delayMix', 'delayMix', 100], ['delayTime', 'delayTime', 100],
    ['delayFb', 'delayFeedback', 100], ['delayCutoff', 'delayCutoff', 1],
    ['reverbMix', 'reverbMix', 100],
  ].forEach(function([id, key, scale]){
    bindRange($(id), function(){
      state[key] = Number(this.value) / scale;
      syncSpatialFxControls();
    });
  });

  ['compressor', 'chorus', 'limiter'].forEach(function(effect){
    $(effect + 'Enabled').onchange = trackEdit(function(){
      state[effect].enabled = this.checked;
      if (effect === 'chorus') graph?.applyFx();
      else refreshEditedMaster();
    });
  });
  masterFxSliders.forEach(function(slider){
    bindRange($(slider.id), function(){
      state[slider.effect][slider.key] = +this.value;
      if (slider.effect === 'chorus'){
        syncMasterFxControls();
        graph?.applyFx();
      } else refreshEditedMaster();
    });
  });

  $('btnAddFolder').onclick = function(){
    if (state.folders.length >= MAX_TRACK_FOLDERS) return;
    var name = askFolderName('フォルダ ' + (state.folders.length + 1));
    if (!name) return;
    editProject(function(){
      var ids = new Set(state.folders.map(folder => folder.id));
      var id = 1;
      while (ids.has(id)) id++;
      var folder = { id, name, collapsed: false, mute: false, solo: false, vol: 1, pan: 0 };
      state.folders.push(folder);
      syncTrackFolders();
      folderViews.get(folder).collapse.focus();
    });
  };
  $('btnAddTrack').onclick = trackEdit(function(){
    if (state.tracks.length >= MAX_TRACKS) return;
    var track = createTrack($('trackType').value);
    appendTrack(track);
    refreshTrackGrid(track);
    markedColumn = -1;
    trackViews.get(track).section.querySelector('.rename-track').focus();
  });

  $('btnSave').onclick = async function(){
    finishTakeRecording();
    var name = $('projectName').value.trim();
    if (!name){ setStatus('プロジェクト名を入力してください。'); $('projectName').focus(); return; }
    var version = captureProjectVersion();
    var message = '「' + name + '」を保存しました。';
    try {
      try {
        await writeProjectCheckpoint(version, 'manual');
      } catch (historyError){
        // 履歴分の容量が足りなくても、通常の上書き保存を試す。
        await projectStorage('readwrite', function(store){
          return store.put({ name: name, savedAt: version.project.savedAt, project: version.project });
        });
        message += 'バージョン履歴には追加できませんでした。';
      }
      await renderProjectList();
      setStatus(message);
    } catch (err){
      setStatus(err.name === 'QuotaExceededError' ? '保存容量の上限に達しました。' : 'プロジェクトを保存できませんでした。');
    }
  };

  bindPlugins();
  bindSectionNavigation();
  bindProjectSharing();
  bindCommandPalette();
  bindSpaceShortcutControls();
  document.addEventListener('keydown', handleShortcut);
  window.addEventListener('resize', function(){
    state.tracks.forEach(track => trackViews.get(track)?.resizeGrid?.());
  });
}

renderProjectList();
bind();
mountMasteringControls();
loadDemo();
bindProjectVersions();
loadSharedProject();

if (typeof window !== 'undefined') {
  window.__MUSE_DAW__ = {
    getState: () => state,
    serializeProject: () => serializeProject(),
    measureObjectiveAudioMetrics,
    renderProjectBuffer: async (project = snapshotRenderProject()) => {
      const renderPlugins = snapshotRenderPlugins(project);
      const tracks = audibleTracks(project);
      const totalSec = wavDuration(project, tracks, null);
      return renderWav(project, tracks, totalSec, 'mix', null, tracks, renderPlugins);
    },
  };
}
