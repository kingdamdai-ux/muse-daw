import { applyGrooveOffsetTicks } from '../core/groove.js';
import { resolveNoteArticulation, sustainedNoteEndTick } from '../core/articulation.js';
import { interpolatedSample, renderSamplerClip, samplerClipFrames } from './dsp/warp.js';
import { shouldTriggerNoteProbability } from '../core/probability.js';
import { startTimelineAudio } from './timeline-audio.js';
import {
  V1_TO_V2_TICK_SCALE, DEFAULT_VELOCITY, MAX_VELOCITY, DEFAULT_DRUM_CHANCE, DEFAULT_STEPS, MAX_STEPS, TICKS_PER_STEP,
  TICKS_PER_BEAT, TICKS_PER_BAR, MAX_TICKS, inRange, DRUMS, SCALES, midiFreq, emptyDrums,
  TRACK_NAMES, SHELF_Q, normalizeEq, QUALITY_DEFAULTS, UNISON_DEFAULTS, WIND_DEFAULTS,
  INSTRUMENT_PRESETS,
} from '../core/constants.js';
import {
  midiTimelinePoint, tempoAtTick, secondsBetweenTicks, tempoBoundaries,
} from '../core/timeline.js';
import {
  createLimiter, createMultiband, createMaximizer, createQualityChain, configureBiquad,
  createEqFilter, connectMidSideEq,
} from './dsp/mastering-dsp.js';
import { createRouteEffectNode, loadRouteEffects } from './dsp/route-effects.js';
import { fdnTailSeconds } from './dsp/fdn-room.js';
import {
  synthWave, instrumentWave,
} from './instruments/periodic-waves.js';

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

var MIDI_SAMPLES_PER_TICK = 4;

function supportsMidiLanes(track){
  return ['synth', 'bass', 'sampler'].includes(track.type);
}

var MEMORIZED_CHORDS = {
  major: ['メジャー', [0, 4, 7]], minor: ['マイナー', [0, 3, 7]],
  sus2: ['sus2', [0, 2, 7]], sus4: ['sus4', [0, 5, 7]],
  diminished: ['ディミニッシュ', [0, 3, 6]], augmented: ['オーギュメント', [0, 4, 8]],
  seventh: ['7', [0, 4, 7, 10]], major7: ['maj7', [0, 4, 7, 11]], minor7: ['m7', [0, 3, 7, 10]],
};

function defaultMidiEffects(){
  return {
    arpeggiator: { enabled: false, mode: 'up', rate: 16, octaves: 1, gate: 70 },
    noteRepeat: { enabled: false, rate: 16 },
    chordMemory: { enabled: false, chord: 'major' },
  };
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

function noteLength(track, midi, tick){
  return track.noteLengths?.[midi + ':' + tick];
}

function soundingNoteEnd(track, end, limit, midi, start = 0, notes = track.notes){
  const points = track.midiAutomation?.cc64?.points;
  if (!points?.length) return end;
  let next = Infinity;
  if (midi !== undefined) forEachNote(track, (pitch, tick) => {
    if (pitch === midi && tick > start && tick < next) next = tick;
  }, notes);
  return sustainedNoteEndTick(start, end, points, limit, next);
}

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

function hasPartSolo(track){
  return track.type === 'drum' && track.parts.some(function(part){ return part.solo; });
}

/** @param {{ folderId?: number }} track
 *  @param {{ folders?: TrackFolder[] }} project */
const stripId = strip => strip.routeId ?? strip.sourceId;
function webKeyIds(route){
  const effects = [...route.trackEffects?.values() ?? [], ...route.busEffects?.values() ?? [],
    route.masterEffects ?? [], ...(route.auxRoutes ?? []).map(a => a.effects)];
  return new Set(effects.flat().map(f => f.sidechainSourceId).filter(Boolean));
}

function trackFolder(track, project){
  return track.folderId === undefined ? undefined : project.folders?.find(folder => folder.id === track.folderId);
}

function ancestors(folder, folders){
  const path = [];
  while (folder && !path.includes(folder)){
    path.push(folder);
    folder = folder.parentFolderId && folders?.find(f => f.id === folder.parentFolderId);
  }
  return path;
}

function folderFlag(track,project,key){
  return ancestors(trackFolder(track, project),project.folders).some(f => f[key]);
}

function anySolo(project){
  return project.tracks.some(function(track){
    return track.solo || hasPartSolo(track) || folderFlag(track,project,'solo');
  });
}

function trackMuted(track, project){
  return track.mute || folderFlag(track,project,'mute') === true;
}

function trackAudible(track, soloActive, project){
  return !trackMuted(track, project) &&
    (!soloActive || track.solo || hasPartSolo(track) || folderFlag(track,project,'solo') === true);
}

function partAudible(part, partSolo){
  return !part.mute && (!partSolo || part.solo);
}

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
function playSynth(c, dest, midi, t, dur, waveform, cutoff, resonance, velocity, attack, quality, tone, midiControls, instrumentTone, synthReleaseMs, expression){
  if (expression?.pan) {
    const panner = c.createStereoPanner();
    panner.pan.value = expression.pan;
    panner.connect(dest);
    dest = panner;
  }
  if (expression?.brightness !== undefined) cutoff *= 2 ** ((expression.brightness - 0.5) * 2);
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
    if (expression?.glideCents && dur) {
      oscillator.detune.setValueAtTime(0, t);
      oscillator.detune.linearRampToValueAtTime(expression.glideCents, t + dur);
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
  var sustain = peak * (tone ? 0.78 : 0.45) * level * (1 + 0.5 * (expression?.pressure ?? 0));
  var release = (synthReleaseMs ?? (instrument ? instrumentTone.release : tone ? 75 : 50)) / 1000;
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
      var fade = instrument || tone || synthReleaseMs ? release : 0.04;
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

class PluginLoadError extends Error {}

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

function activePlugin(project, definitions, id){
  if (id && project.plugins?.some(ref => ref.id === id && ref.enabled)) return definitions?.get(id);
}

function playPitchedNote(c, g, track, midi, time, duration, velocity = DEFAULT_VELOCITY, dest = g.inputs.get(track).gain, gateSample = false, detuneCents = 0, articulation, position){
  const expression = track.noteExpressions?.[midi + ':' + position];
  const instrumentPlayer = g.instrumentPlayers.get(track);
  if (instrumentPlayer) return instrumentPlayer(dest, midi, time, duration, velocity, g.midiControls(track), detuneCents, articulation, expression);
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
  var cutoff = (track.synthCutoff ?? tone?.cutoff ?? (bass ? 320 : 3200)) * 2 ** (-2 * softness * track.velocityCutoff);
  let synthReleaseMs = track.synthReleaseMs;
  if (position !== undefined && g.automationEnabled){
    if (track.automation.macro1?.length) cutoff = 300 * 40 ** automationValue(track.automation.macro1, position);
    if (track.automation.macro2?.length) synthReleaseMs = 10 * 100 ** automationValue(track.automation.macro2, position);
  }
  var extraAttack = 0.04 * softness * track.velocityAttack;
  // 短いノートでは、伸ばしたアタックがリリースに重ならないようにする。
  if (duration !== null) extraAttack = Math.min(extraAttack, Math.max(0, duration - 0.048));
  var attack = (tone ? tone.attack / 1000 : 0.008) + extraAttack;
  if (duration !== null) attack = Math.min(attack, duration * 0.8);
  return playSynth(c, dest, midi + detuneCents / 100, time, duration,
                   bass ? 'triangle' : track.waveform, cutoff, tone?.resonance ?? (bass ? 0.7 : 4),
                   velocity, attack, track.quality, tone, g.midiControls(track), instrumentTone, synthReleaseMs, expression);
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
  return (routing === 'mix' && !project.returnType) || (routing === 'stem' && project.mastering?.applyToStems === true);
}

function needsSend({ tracks, folders }, key){
  if (folders?.some(f => f.sends?.[key] > 0 || f.automation?.[key]?.length)) return true;
  return tracks.some(track => track[key] > 0 || track.automation?.[key]?.some(point =>
    point.value > 0 || point.handles?.some(handle => handle.value > 0)));
}

function buildGraph(c, withMeters, project, routing = 'mix', insertsReady = false, renderPlugins = null, hooks = {}){
  const masking = routing === 'masking' || routing === 'bus';
  const instrumentPlayers = new Map();
  const activePatches = new Map();
  let routeAudio = project;
  function syncInstrumentPlayers(){
    for (const [track, patch] of activePatches){
      if (project.tracks.includes(track) && routeAudio.instrumentPatches?.get(track) === patch) continue;
      instrumentPlayers.get(track)?.dispose?.();
      instrumentPlayers.delete(track);
      activePatches.delete(track);
    }
    for (const [track, patch] of routeAudio.instrumentPatches ?? []){
      if (project.tracks.includes(track) && !instrumentPlayers.has(track)){
        activePatches.set(track, patch);
        instrumentPlayers.set(track, patch.createPlayer(c, reportRouteEffectError));
      }
    }
  }
  syncInstrumentPlayers();
  function getPlugin(id){
    return renderPlugins ? renderPlugins.definitions.get(id) : activePlugin(project, hooks.getPluginDefinitions?.(), id);
  }
  function onPluginError(plugin, error){
    if (!renderPlugins){
      hooks.onPluginError?.(plugin, error);
      return;
    }
    if (renderPlugins.bypassed.has(plugin.name)) return;
    renderPlugins.bypassed.add(plugin.name);
    renderPlugins.onPluginError?.(plugin, error);
  }
  var maximizer = null;
  const bounce = routing === 'mix' && project.bounce;
  const masterFx = routing === 'mix' && project.masterFx;
  function playBounce(buffer, destination){
    const node = c.createBufferSource();
    node.buffer = buffer;
    node.connect(destination);
    node.start(0, hooks.offset ?? 0);
  }
  var bypassMaster = !usesMasterBus(project, routing);
  var mix = c.createGain();
  var masterMeter = null;
  var mixMonitor, referenceMonitor, referenceLevel;
  var masterQuality = (routing === 'freeze' || routing === 'analysis' || masking) ? null : createQualityChain(c);
  if (masterQuality) mix.connect(masterQuality.input);
  var masterSource = masterQuality?.output ?? mix;
  if (bypassMaster){
    if (!project.returnType) masterSource.connect(c.destination);
  }
  else {
    var master = c.createGain();
    var compressor = c.createDynamicsCompressor();
    var masterInput, multiband, firstStage, finalStage;
    var masterFilters = [], previousEq;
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
      if (masterFx) output.connect(master).connect(c.destination);
      else if (!bounce) output.connect(c.destination);
    }

    var chorusDelay = c.createDelay(0.05);
    chorusDelay.delayTime.value = 0.02;
    var chorusLfo = c.createOscillator();
    var chorusDepth = c.createGain();
    var chorusWet = c.createGain();
    chorusLfo.connect(chorusDepth);
    chorusDepth.connect(chorusDelay.delayTime);
    chorusLfo.start();

    if (!masterFx) masterSource.connect(master);
    masterSource.connect(chorusDelay);
    chorusDelay.connect(chorusWet);
    if (!masterFx) chorusWet.connect(master);
  }

  const automated = new Map();
  function registerParam(lanes, key, param, convert = v => v){
    const points = lanes?.[key];
    if (points?.length && param) automated.set(points, { param, convert });
  }
  const keyNodes = new Map();
  const isolatedGroups = new Map();
  function connectKeys(){
    for (const [node, id] of keyNodes){
      const source = project.tracks.find(t => stripId(t) === id);
      if (source){
        const channel = channels.get(source);
        if (channel && !trackMuted(source, project)) (channel.trim ?? channel.eqInput).connect(node, 0, 1);
        continue;
      }
      const group = (project.keyFolders ?? project.folders)?.find(f => stripId(f) === id);
      if (!group || ancestors(group,project.keyFolders ?? project.folders).some(f => f.mute)) continue;
      let tap = folderBuses.get(group)?.dry.preFader ?? isolatedGroups.get(group);
      if (!tap){
        // Individual stems do not route through the mix bus. Sum the group into a silent detector tap.
        tap = c.createGain();
        isolatedGroups.set(group, tap);
        for (const [child, channel] of channels){
          const folders = project.keyFolders ?? project.folders;
          const path = ancestors(folders.find(f => f.id === child.folderId),folders);
          if (path.includes(group) && !path.some(f => f.mute) && !child.mute) channel.output.connect(tap);
        }
      }
      tap.connect(node, 0, 1);
    }
  }
  function effectNode(effect, lanes){
    if (effect.type === 'convolution-reverb') {
      const input = c.createGain(), output = c.createGain(), dry = c.createGain(), wet = c.createGain();
      const delay = c.createDelay(.2), low = c.createBiquadFilter(), high = c.createBiquadFilter();
      const convolver = c.createConvolver(), params = effect.params;
      const impulse = routeAudio.convolutionImpulses.get(effect.assetId ?? '@preset:' + effect.preset);
      if (!impulse) throw new Error('Missing prepared impulse response for ' + effect.id);
      convolver.buffer = impulse;
      const ratio = value => value/100;
      const bind = (name, param, transform = v=>v) => {
        param.value = transform(params[name]);
        registerParam(lanes,'fx:'+effect.id+':'+name,param,transform);
      };
      low.type = 'highpass';
      high.type = 'lowpass';
      low.Q.value = high.Q.value = -3;
      bind('preDelayMs',delay.delayTime,v=>v/1000);
      bind('lowCutHz',low.frequency);
      bind('highCutHz',high.frequency);
      bind('mixPct',wet.gain,ratio);
      dry.gain.value = 1-ratio(params.mixPct);
      const mixLane = lanes?.['fx:'+effect.id+':mixPct'];
      if (mixLane?.length) automated.set(mixLane.slice(),{param:dry.gain,convert:v=>1-ratio(v)});
      input.connect(dry).connect(output);
      input.connect(delay).connect(low).connect(high).connect(convolver).connect(wet).connect(output);
      input.connect = (...args) => output.connect(...args);
      input.disconnect = (...args) => output.disconnect(...args);
      return input;
    }
    const node = createRouteEffectNode(c, effect, reportRouteEffectError);
    if (effect.sidechainSourceId) keyNodes.set(node, effect.sidechainSourceId);
    for (const name of Object.keys(effect.params)){
      registerParam(lanes, 'fx:' + effect.id + ':' + name, node.parameters.get(effect.type + '.' + name));
    }
    return node;
  }
  function eqNode(band, index, lanes){
    const key = 'eq:' + index + ':';
    if (!lanes || !Object.keys(lanes).some(k => k.startsWith(key))) return createEqFilter(c, band);
    const node = c.createBiquadFilter();
    configureBiquad(node, band);
    registerParam(lanes, key + 'freqHz', node.frequency);
    registerParam(lanes, key + 'gainDb', node.gain);
    registerParam(lanes, key + 'q', node.Q, v => ['highpass', 'lowpass'].includes(band.type) ? 20 * Math.log10(v) : v);
    return node;
  }
  function connectEq(source, destination, bands, lanes){
    return connectMidSideEq(c, source, destination, bands, (_, band) => eqNode(band, bands.indexOf(band), lanes));
  }
  function busInput(destination, eq, lanes){
    if (!eq?.enabled || !eq.bands.length) return destination;
    const input = c.createGain();
    connectEq(input, destination, eq.bands.map(({ type, freqHz, q, gainDb, channel }) =>
      ({ type, frequency: freqHz, q, gain: gainDb, channel })), lanes);
    return input;
  }

  var delayInput = c.createGain();
  let delayR, dampR;
  var delay = c.createDelay(MAX_DELAY_SECONDS);
  var fb = c.createGain();
  var damp = c.createBiquadFilter();
  damp.type = 'lowpass';
  // フィードバックの各周回でローパスの共振による増幅を避ける。
  damp.Q.value = -3.0103;
  var delayWet = c.createGain();
  var legacyDelayWet = c.createGain();
  if (withMeters || (!masking && needsSend(project, 'delaySend'))){
    if (project.delayPingPong){
      // Web Audio's speakers downmix produces 0.5 * (L + R).
      const mono = c.createGain();
      mono.channelCount = 1;
      mono.channelCountMode = 'explicit';
      delayInput.connect(busInput(mono, project.busEq?.delay, project.busAutomation?.delay));
      delayR = c.createDelay(MAX_DELAY_SECONDS);
      dampR = c.createBiquadFilter();
      dampR.type = 'lowpass';
      dampR.Q.value = damp.Q.value;
      const stereo = c.createChannelMerger(2);
      mono.connect(delay).connect(damp);
      damp.connect(stereo, 0, 0);
      damp.connect(delayR).connect(dampR);
      dampR.connect(stereo, 0, 1);
      dampR.connect(fb).connect(delay);
      stereo.connect(delayWet).connect(mix);
    } else {
      delayInput.connect(busInput(delay, project.busEq?.delay, project.busAutomation?.delay));
      delay.connect(damp); damp.connect(fb); fb.connect(delay);
      // Pull a single delay tap offline so the feedback cycle always breaks at the same node.
      if (withMeters || project.delayDivision !== 'legacy') damp.connect(delayWet).connect(mix);
      if (withMeters || project.delayDivision === 'legacy') delay.connect(legacyDelayWet).connect(mix);
    }
  }

  const useVerb = withMeters || (!masking && needsSend(project, 'reverbSend'));
  var verb = useVerb && project.fdnReverb
    ? createRouteEffectNode(c, project.fdnReverb, reportRouteEffectError)
    : c.createConvolver();
  var reverbPreset;
  var loadedImpulse;
  var loadedFdn = project.fdnReverb;
  var verbWet = c.createGain();
  verb.connect(verbWet);
  verbWet.connect(mix);
  const verbFeed = withMeters ? c.createGain() : verb;
  if (withMeters) verbFeed.connect(verb);
  const verbInput = useVerb ? busInput(verbFeed, project.busEq?.reverb, project.busAutomation?.reverb) : verbFeed;

  if (project.returnType === 'reverb') verbWet.connect(c.destination);
  if (project.returnType === 'delay'){
    delayWet.connect(c.destination);
    legacyDelayWet.connect(c.destination);
  }

  var inputs = new Map();
  var channels = new Map();
  var folderBuses = new Map();
  var folderRouting = routing === 'mix' || routing === 'bus';
  var outputDestinations = masking ? { dry: mix } : { dry: mix, reverbSend: verbInput, delaySend: delayInput };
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
    if (destination) output.connect(destination);
    return { gain: gain, pan: pan, output: output, meter: meter ? stereoMeter(c, output) : null };
  }

  const auxOutputs = [], auxPreviews = [];
  let activeAux;
  function groupSend(folder, send, dest){
    const dry = folderBuses.get(folder)?.dry;
    if (!dry || ancestors(folder,project.folders).some(f => f.mute)) return;
    const tap = c.createGain();
    tap.gain.value = send.gain;
    if (send.points?.length) automated.set(send.points,{ param: tap.gain, convert: v => v });
    (send.pre ? dry.postInsertTap : dry.output).connect(tap).connect(dest);
    auxOutputs.push(tap);
  }
  function syncAux(){
    if (routing !== 'mix' || activeAux === routeAudio.auxRoutes) return;
    activeAux = routeAudio.auxRoutes;
    for (const node of auxOutputs) node.disconnect();
    auxOutputs.length = auxPreviews.length = 0;
    if (routing === 'mix' && (!bounce || bounce === '@master')) for (const folder of project.folders ?? []){
      for (const key of SEND_KEYS){
        const points = folder.automation?.[key];
        const gain = folder.sends?.[key] ?? 0;
        if (gain || points?.length) groupSend(folder,{ gain, points, pre: folder.sends?.[key.replace('Send','PreFader')] },outputDestinations[key]);
      }
    }
    for (const { id, bus, sends, groupSends, lanes, effects, buffer } of activeAux ?? []){
      if (bounce && bounce !== id && bounce !== '@master') continue;
      const strip = trackInput({ vol: 10 ** (bus.gainDb / 20), pan: bus.pan }, null, false);
      registerParam(lanes, 'vol', strip.gain.gain);
      registerParam(lanes, 'pan', strip.pan?.pan);
      if (bounce !== id){
        strip.output.connect(project.returnType === id ? c.destination : mix);
        auxOutputs.push(strip.output);
      }
      let dest = bounce === id ? c.destination : strip.gain;
      for (const effect of effects.slice().reverse()){
        const node = effectNode(effect, lanes);
        node.connect(dest);
        dest = node;
      }
      if (buffer){
        if (withMeters) auxPreviews.push({ externalStemBuffer: buffer, auxDestination: dest });
        else playBounce(buffer, dest);
      } else {
        if (bus.inserts.some(f => f.type === 'clap-fx' && f.enabled) && bounce !== id) continue;
        dest = busInput(dest, bus.eq, lanes);
        for (const [folder, send] of groupSends ?? []) groupSend(folder,send,dest);
        for (const [track, send] of sends){
          const channel = channels.get(track);
          if (!channel || project.keyOnly?.has(track)) continue;
          const tap = c.createGain();
          tap.gain.value = send.gain;
          if (send.points?.length) automated.set(send.points, { param: tap.gain, convert: v => v });
          (send.pre ? channel.duck.gain : channel.output).connect(tap).connect(dest);
          auxOutputs.push(tap);
        }
      }
    }
  }

  function syncFolderMix(){
    if (!folderRouting) return;
    // センドは既存の共有エフェクトへ送り、フォルダの音量・パンを各経路にも反映する。
    var active = new Set(project.folders ?? []);
    for (var folder of active){
      var buses = folderBuses.get(folder);
      if (!buses){
        buses = Object.fromEntries(Object.entries(outputDestinations).map(function([key, destination]){
          return [key, trackInput(folder, null, false)];
        }));
        folderBuses.set(folder, buses);
      }
      const dry = buses.dry;
      dry.postInsertTap ??= c.createGain();
      dry.postInsertTap.connect(dry.gain);
      dry.preFader ??= busInput(dry.postInsertTap, folder.bounce ? null : folder.eq, folder.automation);
      const effects = routeAudio.busEffects?.get(folder);
      if (JSON.stringify(effects) !== JSON.stringify(dry.effects)){
        dry.nodes?.forEach(node => node.disconnect());
        dry.nodes = (effects ?? []).map(effect => effectNode(effect, folder.automation));
        dry.nodes.forEach((node, i) => node.connect(dry.nodes[i + 1] ?? dry.preFader));
        dry.effects = effects;
      }
      if (folder.bounce && !dry.tapped){
        dry.output.connect(c.destination);
        dry.tapped = true;
      }
      if (folder.fxBuffer && !dry.injected){
        playBounce(folder.fxBuffer, dry.nodes?.[0] ?? dry.preFader);
        dry.injected = true;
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
    for (const folder of active){
      const parent = project.folders.find(f => f.id === folder.parentFolderId);
      const upstream = folderBuses.get(parent);
      for (const [key,bus] of Object.entries(folderBuses.get(folder))){
        const next = upstream?.[key];
        const dest = next?.injected ? null : next?.nodes?.[0] ?? next?.preFader ?? next?.gain ?? outputDestinations[key];
        if (bus.destination === dest) continue;
        if (bus.destination) bus.output.disconnect(bus.destination);
        if (dest) bus.output.connect(dest);
        bus.destination = dest;
      }
    }
    channels.forEach(function(channel, track){
      if (project.keyOnly?.has(track)) return;
      var buses = folderBuses.get(trackFolder(track, project));
      function route(key, source){
        if (key === 'dry' && buses?.dry.injected) return;
        var destination = buses?.[key].nodes?.[0] ?? buses?.[key].preFader ?? buses?.[key].gain ?? outputDestinations[key];
        var previous = channel.destinations[key];
        if (previous === destination) return;
        if (previous) source.disconnect(previous);
        source.connect(destination);
        channel.destinations[key] = destination;
      }
      route('dry', channel.output);
      if (!masking && channel.sends) SEND_KEYS.forEach(key => route(key, channel.sends[key]));
    });
    folderBuses.forEach(function(buses, folder){
      if (active.has(folder)) return;
      buses.dry.nodes?.forEach(node => node.disconnect());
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
    return { input, gain, clamp, depth };
  }

  function syncDuckers(){
    for (const [track, { duck }] of channels){
      const settings = routeAudio.routeSidechains?.get(track) ?? track.sidechain;
      const source = (project.keyTracks ?? project.tracks)[settings?.trigger];
      const key = settings?.mode === 'audio' && source && !trackMuted(source, project)
        ? channels.get(source)?.duck.input : undefined;
      const signature = settings?.enabled && (settings.mode === 'audio' || settings.maxFreqHz)
        ? JSON.stringify(settings) : undefined;
      if (signature === duck.signature && duck.key === key) continue;
      if (duck.node){
        duck.key?.disconnect(duck.node);
        duck.node.disconnect();
        duck.input.disconnect(duck.node);
        duck.input.connect(duck.gain);
        duck.node = duck.key = duck.signature = undefined;
      }
      if (!signature) continue;
      const node = new AudioWorkletNode(c, 'muse-sidechain-ducker', {
        numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2],
        processorOptions: { ...settings, depthPct: settings.depth, releaseMs: settings.release },
      });
      node.onprocessorerror = () => reportRouteEffectError(new Error('Sidechain processor stopped'));
      duck.input.disconnect(duck.gain);
      duck.input.connect(node).connect(duck.gain);
      key?.connect(node, 0, 1);
      Object.assign(duck, { node, key, signature });
    }
  }

  function triggerDuck(track, time){
    var control = channels.get(track).duck;
    var settings = routeAudio.routeSidechains?.get(track) ?? track.sidechain;
    var pulse = c.createConstantSource();
    pulse.offset.setValueAtTime(0, time);
    const attack = settings.attackMs ? settings.attackMs / 1000 : DUCK_ATTACK;
    pulse.offset.linearRampToValueAtTime(1, time + attack);
    var end = time + attack + (control.node ? 0.002 : settings.release / 1000);
    pulse.offset.linearRampToValueAtTime(0, end);
    if (control.node) pulse.connect(control.node, 0, 1);
    else {
      control.depth.gain.setValueAtTime(settings.depth / 100, time);
      pulse.connect(control.clamp);
    }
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
  function reportRouteEffectError(error){
    if (onInsertError) onInsertError(error);
    else hooks.onStatus?.(error.message);
  }

  function addChannel(track){
    if (track.frozen){
      var playback = c.createGain();
      var trim = c.createGain();
      trim.gain.value = routing === 'analysis' ? 1 : frozenFaderGain(track);
      playback.connect(trim);
      var frozenDuck = duckControl(trim);
      if (!folderRouting && !project.keyOnly?.has(track)) frozenDuck.gain.connect(mix);
      inputs.set(track, { meter: withMeters ? stereoMeter(c, frozenDuck.gain) : null });
      channels.set(track, { frozen: track.frozen, playback: playback, trim: trim,
                            duck: frozenDuck, output: frozenDuck.gain, destinations: {} });
      return;
    }
    var sources = track.type === 'drum' ? track.parts : [track];
    var eqInput = c.createGain();
    var equalized = c.createGain();
    var pluginOutput = c.createGain();
    const routeEffects = routeAudio.trackEffects?.get(track);
    const effectNodes = (routeEffects ?? []).map(effect =>
      effectNode(effect, track.automation));
    let trackOutput = pluginOutput;
    for (const effect of effectNodes) {
      trackOutput.connect(effect);
      trackOutput = effect;
    }
    var quality = createQualityChain(c);
    var dynamics = c.createGain();
    var duck = duckControl(dynamics);
    const postFader = webKeyIds(routeAudio).has(stripId(track)) || track.auxPreFader || track.reverbPreFader || track.delayPreFader ? trackInput(track, null, false) : null;
    if (postFader) duck.gain.connect(postFader.gain);
    var output = postFader?.output ?? duck.gain;
    if (!folderRouting && !project.keyOnly?.has(track)) output.connect(mix);
    let effectOutput = quality.input;
    if (track.type === 'drum'){
      // パートごとのミックスを維持したまま、ドラム全体を操作する。
      var drumBus = trackInput(track, quality.input);
      effectOutput = drumBus.gain;
      inputs.set(track, drumBus);
    }
    trackOutput.connect(effectOutput);
    var sends = {};
    SEND_KEYS.forEach(function(key){
      var send = sends[key] = c.createGain();
      send.gain.value = track[key];
      const pre = key === 'delaySend' ? track.delayPreFader : track.reverbPreFader;
      (pre ? duck.gain : output).connect(send);
      if (!folderRouting && !project.keyOnly?.has(track) && !masking && routing !== 'analysis') send.connect(outputDestinations[key]);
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
      // The native buffer already contains CC7/10/11, pitch and modulation.
      inputs.set(source, trackInput(source, track.externalStemBuffer ? eqInput : midi?.expression ?? eqInput));
    });
    if (postFader){
      const input = inputs.get(track);
      input.gain.gain.value = 1;
      if (input.pan) input.pan.pan.value = 0;
      input.postFader = postFader;
    }
    channels.set(track, { sources: sources, eqInput: eqInput, equalized: equalized, external: track.externalStemBuffer,
                          output: output, duck: duck, quality: quality, dynamics: dynamics,
                          sends: sends, destinations: {}, midi: midi, bands: [], filters: [], pluginOutput, pluginNodes: [],
                          effectNodes, effectOutput, routeEffects });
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
        else if (withMeters) hooks.onStatus?.(message);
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
    var hasMidSide = bands.some(function(band){ return band.channel === 'mid' || band.channel === 'side'; });
    if (hasMidSide || channel.eqNodes?.length){
      var eqSignature = JSON.stringify(bands);
      if (eqSignature !== channel.eqSignature || !channel.connected){
        channel.eqInput.disconnect();
        channel.filters.forEach(function(filter){ filter.disconnect(); });
        (channel.eqNodes ?? []).forEach(function(node){ node.disconnect(); });
        channel.filters = [];
        if (hasMidSide){
          channel.eqNodes = connectEq(channel.eqInput, channel.inserts ?? channel.equalized, bands, track.automation);
          channel.eqSignature = eqSignature;
        } else {
          channel.eqNodes = [];
          channel.eqSignature = undefined;
          channel.filters = bands.map((band, i) => eqNode(band, i, track.automation));
          var eqOut = channel.eqInput;
          channel.filters.forEach(function(filter){
            eqOut.connect(filter);
            eqOut = filter;
          });
          eqOut.connect(channel.inserts ?? channel.equalized);
        }
        channel.connected = true;
      }
      channel.bands = bands.map(function(band){ return { ...band }; });
      return;
    }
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
      return eqNode(band, index, track.automation);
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
    input = input.postFader ?? input;
    if (key === 'vol') return input.gain.gain;
    if (key === 'pan') return input.pan?.pan;
    return channels.get(track).sends[key].gain;
  }

  function busAutomationTargets(target, key){
    if (target === 'master'){
      return !bypassMaster && master && key === 'vol'
        ? [{ param: master.gain, scale: 1, fallback: project.master }] : [];
    }
    if (target === 'reverb'){
      if (key !== 'vol') return [];
      const active = routeAudio.reverbEnabled ?? project.reverbEnabled;
      return active ? [{ param: verbWet.gain, scale: 0.9, fallback: project.reverbMix * 0.9 }] : [];
    }
    if (target === 'delay'){
      if (key !== 'vol' || !project.delayEnabled) return [];
      const legacy = !project.delayPingPong && project.delayDivision === 'legacy';
      return [{ param: (legacy ? legacyDelayWet : delayWet).gain, scale: legacy ? 0.72 : 1,
        fallback: project.delayMix * (legacy ? 0.72 : 1) }];
    }
    const buses = folderBuses.get(target);
    if (!buses || (key === 'vol' && target.mute)) return [];
    const fallback = key === 'vol' ? target.vol : target.pan;
    return Object.values(buses).flatMap(bus => {
      const param = key === 'vol' ? bus.gain.gain : bus.pan?.pan;
      return param ? [{ param, scale: 1, fallback }] : [];
    });
  }

  function syncTracks(){
    var active = new Set(project.tracks);
    channels.forEach(function(channel, track){
      if (active.has(track) && channel.frozen === track.frozen &&
          (channel.frozen || channel.external === track.externalStemBuffer)) return;
      if (channel.output === spectrumSource) selectSpectrum(null);
      channel.duck.node?.disconnect();
      inputs.get(track)?.postFader?.output.disconnect();
      channel.duck.gain.disconnect();
      channel.duck.depth.disconnect();
      if (channel.frozen){
        hooks.stopFrozenPlayback?.(track);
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
      channel.effectNodes.forEach(node => node.disconnect());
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
    if (!withMeters || routeAudio !== project) syncDuckers();
    syncFolderMix();
    syncAux();
    connectKeys();
  }

  function applyFx(){
    if (masking) return;
    const fdn = routeAudio.fdnReverb;
    if (withMeters && fdn !== loadedFdn){
      verbFeed.disconnect(verb);
      verb.disconnect();
      verb = fdn ? createRouteEffectNode(c, fdn, reportRouteEffectError) : c.createConvolver();
      verbFeed.connect(verb);
      verb.connect(verbWet);
      reverbPreset = undefined;
      loadedFdn = fdn;
    }
    if (useVerb && !fdn && (reverbPreset !== project.reverbPreset || loadedImpulse !== routeAudio.reverbImpulse)){
      reverbPreset = project.reverbPreset;
      loadedImpulse = routeAudio.reverbImpulse;
      verb.buffer = loadedImpulse ?? impulseResponse(c, reverbPreset);
    }
    verbWet.gain.value = (routeAudio.reverbEnabled ?? project.reverbEnabled) ? project.reverbMix * 0.9 : 0;
    var legacy = !project.delayPingPong && project.delayDivision === 'legacy';
    delayInput.gain.value = project.delayEnabled ? 1 : 0;
    delayWet.gain.value = project.delayEnabled && !legacy ? project.delayMix : 0;
    legacyDelayWet.gain.value = project.delayEnabled && legacy ? project.delayMix * 0.72 : 0;
    delay.delayTime.value = delaySeconds(project);
    fb.gain.value = project.delayEnabled ? project.delayFeedback : 0;
    damp.frequency.value = project.delayCutoff;
    if (delayR){
      delayR.delayTime.value = delay.delayTime.value;
      dampR.frequency.value = project.delayCutoff;
    }
    masterQuality?.apply(project.quality);
    if (bypassMaster) return;

    master.gain.value = bounce ? 1 : project.master;

    var processing = withMeters ? (hooks.getMasterPreview?.() ?? project) : project;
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
    const bands = project.masterEq?.enabled ? project.masterEq.bands : [];
    const signature = JSON.stringify([bands, routeAudio.masterEffects]);
    if (first !== firstStage || last !== finalStage || signature !== previousEq){
      if (!masterFx) master.disconnect();
      compressor.disconnect();
      multiband?.output.disconnect();
      maximizer?.disconnect();
      masterFilters.forEach(node => node.disconnect());
      const nodes = (routeAudio.masterEffects ?? []).map(fx => effectNode(fx, project.masterAutomation));
      const target = bounce === '@master' ? c.destination : first ?? last;
      nodes.forEach((node, i) => node.connect(nodes[i + 1] ?? target));
      const entry = nodes[0] ?? target;
      if (masterFx){
        if (!masterInput){
          masterInput = c.createGain();
          playBounce(masterFx, masterInput);
        }
        masterInput.disconnect();
        masterInput.connect(entry);
        masterFilters = [];
      } else masterFilters = connectEq(master, entry,
        bands.map(({ type, freqHz, q, gainDb, channel: bandChannel }) =>
          ({ type, frequency: freqHz, q, gain: gainDb, channel: bandChannel })), project.masterAutomation);
      masterFilters.push(...nodes);
      previousEq = signature;
      if (first) (first === compressor ? compressor : multiband.output).connect(last);
      if (useMaximizer) maximizer.connect(output);
      firstStage = first;
      finalStage = last;
    }

    connectKeys();
    limiter.setStrength(processing.limiter.strength);
    limiter.setOversample(project.quality.oversample);

    chorusDepth.gain.value = project.chorus.depth / 1000;
    chorusLfo.frequency.value = project.chorus.rate;
    chorusWet.gain.value = project.chorus.enabled ? 0.35 : 0;
  }
  syncTracks();
  applyFx();
  return { inputs: inputs, hooks, getPlugin, onPluginError, instrumentPlayers, syncTracks: syncTracks, syncFolderMix: syncFolderMix, applyFx: applyFx,
           timelineClips(track){ return routeAudio.timelineAudio?.get(track); },
           routeSidechain(track){ return routeAudio.routeSidechains?.get(track) ?? track.sidechain; },
           releaseInstrumentDestination(destination){
             for (const player of instrumentPlayers.values()) player.disposeDestination?.(destination);
           },
           setRouteAudio(prepared){
             routeAudio = prepared;
             syncDuckers();
             syncFolderMix();
             syncAux();
             syncInstrumentPlayers();
             for (const [track, channel] of channels){
               if (!channel.pluginOutput) continue;
               const effects = routeAudio.trackEffects?.get(track);
               if (JSON.stringify(channel.routeEffects) === JSON.stringify(effects)) continue;
               channel.pluginOutput.disconnect();
               channel.effectNodes.forEach(node => node.disconnect());
               channel.effectNodes = (effects ?? []).map(effect => effectNode(effect, track.automation));
               let endpoint = channel.pluginOutput;
               for (const effect of channel.effectNodes){
                 endpoint.connect(effect);
                 endpoint = effect;
               }
               endpoint.connect(channel.effectOutput);
               channel.routeEffects = effects;
             }
             applyFx();
           },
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
           automated, auxPreviews, get automationEnabled(){ return project.automationEnabled; },
           applyTrackFx: applyTrackFx, automationParam: automationParam, busAutomationTargets: busAutomationTargets, masterMeter: masterMeter,
           output: output, mixMonitor: mixMonitor, referenceMonitor: referenceMonitor, referenceLevel: referenceLevel,
           selectSpectrum: selectSpectrum, triggerDuck: triggerDuck, resetDuck: resetDuck,
           updateFrozenFader: function(track){
             channels.get(track)?.trim?.gain.setTargetAtTime(frozenFaderGain(track), c.currentTime, 0.005);
           },
           midiControls: function(track){ return channels.get(track)?.midi; },
           frozenInput: function(track){ return channels.get(track).playback; } };
}

function restoreProjectMix(p){
  var project = {};
  project.bpm = p.bpm;
  project.swing = p.swing ?? DEFAULT_SWING;
  project.master = p.master;
  project.humanize = p.humanize ?? DEFAULT_HUMANIZE;
  project.groove = p.groove ?? DEFAULT_GROOVE;
  project.grooveTemplates = p.grooveTemplates ?? [];
  project.quality = { ...QUALITY_DEFAULTS, ...p.quality };
  // 旧プロジェクトの固定時間と全トラックへの送りを引き継ぐ。
  project.delayEnabled = p.delayEnabled ?? (p.delayMix > 0);
  project.delayDivision = p.delayDivision ?? (p.delayTime === undefined ? 'quarter' : 'legacy');
  project.delayMix = p.delayMix ?? 0.2;
  project.delayTime = p.delayTime ?? 0.28;
  project.delayFeedback = p.delayFeedback ?? 0.35;
  project.delayCutoff = p.delayCutoff ?? 3200;
  project.reverbPreset = p.reverbPreset ?? 'hall';
  project.reverbMix = p.reverbMix ?? 0.25;
  project.reverbEnabled = p.reverbEnabled ?? false;
  project.compressor = Object.assign({}, DEFAULT_COMPRESSOR, p.compressor);
  project.masterInserts = p.masterInserts && structuredClone(p.masterInserts);
  project.masterEq = p.masterEq && structuredClone(p.masterEq);
  project.masterAutomation = p.masterAutomation && structuredClone(p.masterAutomation);
  project.delayPingPong = p.delayPingPong;
  project.busEq = p.busEq && structuredClone(p.busEq);
  project.busAutomation = p.busAutomation && structuredClone(p.busAutomation);
  project.mastering = structuredClone(p.mastering ?? DEFAULT_MASTERING);
  project.limiter = Object.assign({}, DEFAULT_LIMITER, p.limiter);
  project.chorus = Object.assign({}, DEFAULT_CHORUS, p.chorus);
  return project;
}

function restoreProjectTracks(p, steps){
  var tickScale = p.ticksPerStep === TICKS_PER_STEP ? 1 : TICKS_PER_STEP;
  var maxTicks = Math.max(MAX_TICKS, steps * TICKS_PER_STEP);
  var savedTracks = p.tracks ?? [
    { type: 'drum', parts: p.drums },
    Object.assign({}, p.synth, { type: 'synth' }),
    Object.assign({}, p.bass, { type: 'bass' }),
  ];
  return savedTracks.map(function(saved){
    var track = createTrack(saved.type);
    track.name = saved.name ?? track.name;
    track.folderId = saved.folderId;
    if (saved.sourceId) track.sourceId = saved.sourceId;
    track.mute = !!saved.mute;
    track.solo = !!saved.solo;
    track.eq = normalizeEq(saved.eq);
    track.trackCompressor = { ...DEFAULT_TRACK_COMPRESSOR, ...saved.trackCompressor };
    if (saved.midiEffects !== undefined) track.midiEffects = structuredClone(saved.midiEffects);
    if (saved.pluginEffects?.length) track.pluginEffects = saved.pluginEffects.slice();
    if (saved.pluginInstrument) track.pluginInstrument = saved.pluginInstrument;
    if (saved.inserts !== undefined) track.inserts = structuredClone(saved.inserts);
    Object.assign(track.quality, saved.quality);
    if (saved.reverbPreFader) track.reverbPreFader = true;
    if (saved.delayPreFader) track.delayPreFader = true;
    track.reverbSend = saved.reverbSend ?? 0;
    track.delaySend = saved.delaySend ?? (p.delayDivision === undefined && p.delayTime !== undefined ? 1 : 0);
    track.vol = saved.vol ?? track.vol;
    track.pan = saved.pan ?? track.pan;
    track.automation = structuredClone(saved.automation ?? {});
    if (saved.takes) track.takes = structuredClone(saved.takes);
    if (saved.comp) track.comp = { ...saved.comp };
    if (saved.routeSends) track.routeSends = structuredClone(saved.routeSends);
    if (saved.auxPreFader) track.auxPreFader = true;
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
      if (maxTicks > MAX_TICKS) track.parts.forEach(part => part.steps.length = maxTicks);
      track.drumKit = saved.drumKit;
      if (saved.drumGeneration) track.drumGeneration = { ...saved.drumGeneration };
      track.parts.forEach(function(part){
        var source = saved.parts.find(function(item){ return item.id === part.id; });
        if (!source) return;
        source.steps.slice(0, maxTicks / tickScale).forEach(function(on, position){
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
      track.notes = Array.isArray(saved.notes) || saved.notes == null
        ? restoreNotes(saved, tickScale) : { ...saved.notes };
      if (saved.bassGeneration) track.bassGeneration = structuredClone(saved.bassGeneration);
      if (saved.chordTrack) track.chordTrack = structuredClone(saved.chordTrack);
      if (saved.accompaniment) track.accompaniment = structuredClone(saved.accompaniment);
      if (saved.noteProbabilities) track.noteProbabilities = { ...saved.noteProbabilities };
      if (saved.routeInserts) track.routeInserts = structuredClone(saved.routeInserts);
      if (saved.noteArticulations) track.noteArticulations = { ...saved.noteArticulations };
      if (saved.routeArticulation !== undefined) track.routeArticulation = saved.routeArticulation;
      if (saved.noteExpressions) track.noteExpressions = saved.noteExpressions;
      if (saved.noteDetunes) track.noteDetunes = { ...saved.noteDetunes };
      if (saved.noteLengths) track.noteLengths = { ...saved.noteLengths };
      if (track.type === 'sampler') track.keymap = saved.keymap;
      track.velocityCutoff = saved.velocityCutoff ?? 0;
      track.velocityAttack = saved.velocityAttack ?? 0;
      if (track.type === 'synth'){
        track.synthCutoff = saved.synthCutoff;
        track.synthReleaseMs = saved.synthReleaseMs;
        if (saved.instrumentTone) track.instrumentTone = { ...saved.instrumentTone };
        if (saved.windTone) Object.assign(track, { windTone: { ...saved.windTone } });
        track.waveform = saved.waveform ?? track.waveform;
        track.octave = saved.octave ?? track.octave;
      }
    }
    return track;
  });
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
  var offset = applyGrooveOffsetTicks(position, { swing: grooveSwing(project, track), ppqn: TICKS_PER_STEP * 4 });
  var groove = grooveSettings(project, track);
  var templateOffset = groove.template === 'custom' || Object.hasOwn(GROOVE_PRESETS, groove.template)
    ? applyGrooveOffsetTicks(position, { groove, ppqn: TICKS_PER_STEP * 4 })
    : grooveTemplateOffset(project, track, position);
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

function audibleTracks(project){
  var soloActive = anySolo(project);
  return project.tracks.filter(function(track){ return trackAudible(track, soloActive, project); });
}

// Trigger times share the same fractional positions and groove as sequenced audio.
function noteTriggers(project, track, midi, position, pass){
  const probability = track.noteProbabilities?.[midi + ':' + position];
  return probability === undefined || shouldTriggerNoteProbability(probability, project.tracks.indexOf(track),
    position * V1_TO_V2_TICK_SCALE, midi, pass);
}

function scheduleDucking(c, g, tick, time, project, targets, sources, firstTick, endTick, pass = 0){
  var hits = new Map();
  targets.forEach(function(target){
    var settings = g.routeSidechain(target);
    if (!settings?.enabled || !settings.depth || settings.mode === 'audio') return;
    var trigger = project.tracks[settings.trigger];
    if (!sources.has(trigger) || trackFolder(trigger, project)?.vol === 0 || (trigger.frozen && tick >= trigger.frozen.stepCount * TICKS_PER_STEP)) return;
    var isLegacyTrigger = trigger.type === 'drum' || trigger.type === 'sample';
    var hitKey = isLegacyTrigger ? trigger : settings.trigger + ':' + (settings.triggerPitch ?? 'any');
    if (!hits.has(hitKey)){
      var volumePoints = !trigger.frozen && project.automationEnabled && trigger.automation.vol;
      var volume = volumePoints ? automationValue(volumePoints, tick) : trigger.vol;
      if (volume === 0 && (!trigger.frozen || trigger.freezeFader > 0)){
        hits.set(hitKey, []);
        return;
      }
      const timeline = g.timelineClips(trigger);
      if (timeline){
        hits.set(hitKey, timeline.filter(clip => clip.start >= tick && clip.start < tick + 1)
          .map(clip => time + secondsBetweenTicks(project, tick, clip.start)));
      } else if (isLegacyTrigger){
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
        hits.set(hitKey, positions.map(function(position){
          var shifted = groovePosition(project, trigger, key, position, firstTick, endTick);
          return Math.max(c.currentTime, time + secondsBetweenTicks(project, tick, shifted));
        }));
      } else {
        var seen = new Set();
        var events = [];
        var pitchedTake = compTakeAt(trigger, tick);
        var notes = pitchedTake ? clipPattern(trigger, pitchedTake).notes : trigger.notes;
        forEachNote(trigger, function(midi, position){
          if (position < tick || position >= tick + 1) return;
          if (!noteTriggers(project, trigger, midi, position, pass)) return;
          if (settings.triggerPitch !== null && settings.triggerPitch !== undefined && midi !== settings.triggerPitch) return;
          if (seen.has(position)) return;
          seen.add(position);
          events.push({ midi, position });
        }, notes);
        hits.set(hitKey, events.map(function(event){
          var shifted = groovePosition(project, trigger, event.midi, event.position, firstTick, endTick);
          return Math.max(c.currentTime, time + secondsBetweenTicks(project, tick, shifted));
        }));
      }
    }
    hits.get(hitKey).forEach(function(hitTime){ g.triggerDuck(target, hitTime); });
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

function sequenceInput(g, source){
  var input = g.inputs.get(source).gain;
  return g.hooks.sequenceDestination?.(input) ?? input;
}

function scheduleTick(c, g, tick, time, project, tracks = audibleTracks(project),
                      firstTick = 0, endTick = project.stepCount * TICKS_PER_STEP, comparison = null, pass = 0, clipPlayback = null, recordingRange = null){
  var tempoOffset = clipPlayback?.tempoOffset ?? 0;
  function elapsed(first, end){ return secondsBetweenTicks(project, first + tempoOffset, end + tempoOffset); }
  var duration = elapsed(tick, tick + TICKS_PER_STEP);
  tracks.forEach(function(track){
    if (track.frozen || track.externalStemBuffer || g.timelineClips(track)) return;
    var take = !clipPlayback && compTakeAt(track, tick);
    var takePattern = take ? clipPattern(track, take) : null;
    function destination(source){
      return clipPlayback ? clipPlayback.destination(source) : sequenceInput(g, source);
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
            if (!noteTriggers(project, track, midi, position, pass)) return;
            playPitchedNote(c, g, track, midi, startTime(midi, position), elapsed(position, gate),
              grooveVelocity(project, track, midi, position, velocity), destination(track), false,
              track.noteDetunes?.[midi + ':' + position]);
          }, position => clipPlayback || compTakeAt(track, position) === (take || undefined), !!clipPlayback);
        return;
      }
      forEachNote(track, function(midi, position, velocity){
        if (position < tick || position >= tick + 1) return;
        if (!noteTriggers(project, track, midi, position, pass)) return;
        var length = notes === comparisonNotes ? undefined :
          noteLength(clipPlayback?.pattern ?? takePattern ?? track, midi, position);
        const key = midi + ':' + position;
        const act = track.noteArticulations?.[key] ?? track.routeArticulation;
        // Express gate changes at IR resolution before returning to fractional legacy ticks.
        const gate = length ?? TICKS_PER_STEP * 0.95;
        const played = act && resolveNoteArticulation({ durationTicks: gate * 80, velocity, articulation: act });
        var release = position + (played ? played.durationTicks / 80 : gate);
        var limit = clipPlayback ? endTick : compNoteEnd(track, position, endTick);
        var truncated = limit < endTick && release > limit;
        var noteDuration = !played && length === undefined && !truncated && !track.midiAutomation?.cc64 ? duration * 0.95 :
          elapsed(position, soundingNoteEnd(track, Math.min(release, limit), limit, midi, position, notes));
        playPitchedNote(c, g, track, midi, startTime(midi, position), noteDuration,
          grooveVelocity(project, track, midi, position, played ? played.velocity : velocity),
          destination(track), length !== undefined || truncated || !!played, track.noteDetunes?.[key], act, position);
      }, notes);
    }
  });
}

var MAX_SAMPLE_BYTES = 12 * 1024 * 1024;

var MAX_SAMPLE_SECONDS = 60;

var SAMPLER_STRETCH = { min: 0.5, max: 2, defaultValue: 1 };

var SAMPLER_PITCH = { min: -24, max: 24, defaultValue: 0 };

var sampleBuffers = new WeakMap();

var editedSampleBuffers = new WeakMap();

var DEFAULT_PITCH_CORRECTION = { enabled: false, strength: 100, key: 0, scale: 'chromatic' };

var MAX_AUDIO_NOTE_EDITS = 1200;

var MAX_AUDIO_NOTE_CENTS = 1200;

var samplePitchAnalyses = new WeakMap();

var correctedSampleBuffers = new WeakMap();

var samplerClipBuffers = new WeakMap();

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

function samplerZone(keymap, midi){
  return keymap.find(function(zone){ return midi >= zone.low && midi <= zone.high; });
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

function playSample(c, g, track, time, velocity, sample = track.sample, dest = g.inputs.get(track).gain, duration = null, buffer = sampleClipBuffer(sample, track.sampleEdit, track.pitchCorrection, track.pitchEdits), offset = null){
  var source = c.createBufferSource();
  source.buffer = buffer;
  var gain = c.createGain();
  gain.gain.value = velocity / DEFAULT_VELOCITY;
  source.connect(gain).connect(dest);
  g.hooks.trackSampleSource?.(track, source, gain);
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

function copyAudioLayers(layers){
  return layers.map(layer => ({ ...layer, takes: layer.takes.slice() }));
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

function scheduleSampleTimeline(c, g, track, tick, time, project, firstTick, endTick, range){
  var playbackStart = g.hooks.getSamplePlaybackStart?.() ?? firstTick;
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
    var dest = sequenceInput(g, track);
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

function bezierCoordinate(t, start, first, second, end){
  var reverse = 1 - t;
  return reverse ** 3 * start + 3 * reverse ** 2 * t * first +
    3 * reverse * t ** 2 * second + t ** 3 * end;
}

function automationSegmentValue(a, b, tick){
  var fraction = (tick - a.tick) / (b.tick - a.tick);
  if (a.interpolation === 'step') return a.value;
  if (a.interpolation === 'bezier' && !a.handles) return a.value + (b.value - a.value) * fraction ** 2 * (3 - 2 * fraction);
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

function scheduleAutomationLane(param, points, tick, time, project, now = time, scale = 1){
  var right = midiTimelinePoint(points, tick);
  var a = points[right - 1], b = points[right];
  if (a?.interpolation !== 'bezier' || !b){
    param.setValueAtTime((a && b ? automationSegmentValue(a, b, tick) : (a ?? b).value) * scale, now);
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
  param.setValueAtTime(automationSegmentValue(a, b, tick + elapsed) * scale, now);
  for (var offset of [0.25, 0.5, 0.75, 0.999]){
    var sample = sampleTime(offset);
    if (sample > now) param.linearRampToValueAtTime(automationSegmentValue(a, b, tick + offset) * scale, sample);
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

function scheduleAutomation(g, tick, time, project){
  if (!project.automationEnabled) return;
  for (const [points, { param, convert }] of g.automated ?? []){
    // Keep fractional IR breakpoints inside this legacy tick, including abrupt steps.
    const times = [tick, tick + 0.25, tick + 0.5, tick + 0.75, tick + 1];
    for (let j = midiTimelinePoint(points, tick); points[j]?.tick < tick + 1; j++) times.push(points[j].tick);
    for (const at of times.sort((a, b) => a - b)){
      const when = time + secondsBetweenTicks(project, tick, at);
      const value = convert(automationValue(points, at));
      const left = points[midiTimelinePoint(points, at - 1e-8) - 1];
      if (at === tick || left?.interpolation === 'step') param.setValueAtTime(value, when);
      else param.linearRampToValueAtTime(value, when);
    }
  }
  project.tracks.forEach(function(track){
    AUTOMATION_KEYS.forEach(function(key){
      var points = track.automation[key];
      if (!points) return;
      var param = g.automationParam(track, key);
      if (param) scheduleAutomationLane(param, points, tick, time, project);
    });
  });
  for (const folder of project.folders ?? []){
    for (const key of ['vol', 'pan']){
      const points = folder.automation?.[key];
      if (!points) continue;
      for (const { param, scale } of g.busAutomationTargets(folder, key)){
        scheduleAutomationLane(param, points, tick, time, project, time, scale);
      }
    }
  }
  for (const [id, lanes] of Object.entries(project.busAutomation ?? {})){
    const points = lanes?.vol;
    if (!points) continue;
    for (const { param, scale } of g.busAutomationTargets(id, 'vol')){
      scheduleAutomationLane(param, points, tick, time, project, time, scale);
    }
  }
  if (project.masterAutomation?.vol){
    for (const { param, scale } of g.busAutomationTargets('master', 'vol')){
      scheduleAutomationLane(param, project.masterAutomation.vol, tick, time, project, time, scale);
    }
  }
}

var clipPatterns = new WeakMap();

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

function validChordBar(bar, steps){
  return Number.isInteger(bar) && inRange(bar, 1, barCount(steps));
}

function validStepCount(steps){
  return Number.isInteger(steps) && steps >= DEFAULT_STEPS && steps <= MAX_STEPS;
}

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

function barCount(steps){
  return Math.ceil(steps / DEFAULT_STEPS);
}

function restoreNotes(track, tickScale){
  var restored = {};
  (track.notes || []).forEach(function(note){
    var parts = note.split(':');
    restored[parts[0] + ':' + (Number(parts[1]) * tickScale)] = track.velocities?.[note] ?? DEFAULT_VELOCITY;
  });
  return restored;
}

function validLoop(loop, steps){
  return loop && Number.isInteger(loop.start) && Number.isInteger(loop.end) &&
    loop.start >= 0 && loop.start <= loop.end && loop.end < steps;
}

function validMidiTimeline(points, validPoint){
  return points === undefined || (Array.isArray(points) && points[0]?.tick === 0 &&
    points.every((point, index) => point && Number.isFinite(point.tick) &&
      point.tick >= 0 && point.tick < MAX_TICKS && (!index || points[index - 1].tick < point.tick) && validPoint(point)));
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

var RENDER_SAMPLE_RATE = 44100;

var frozenBuffers = new WeakMap();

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

export function startExternalStem(c, g, track, project, tick, time, end){
  const clips = g.timelineClips(track);
  if (clips) return startTimelineAudio(c, sequenceInput(g, track), project, clips, tick, time, end ?? project.stepCount * TICKS_PER_STEP);
  const source = c.createBufferSource();
  source.buffer = track.externalStemBuffer;
  source.connect(track.auxDestination ?? sequenceInput(g, track));
  source.start(time, secondsBetweenTicks(project, 0, tick));
  if (end !== undefined) source.stop(time + secondsBetweenTicks(project, tick, end));
  return source;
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

function encodeWav(buffer, format = 'pcm16', { dither = false } = {}){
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
  var seeds = format === 'pcm16' && dither ? new Uint32Array(numCh) : null;
  for (var c = 0; c < numCh; c++){
    chans.push(buffer.getChannelData(c));
    if (seeds) seeds[c] = (0x6d2b79f5 + c * 0x9e3779b9) >>> 0;
  }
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
        } else if (seeds){
          var s = seeds[ch];
          s ^= s << 13; s >>>= 0; s ^= s >>> 17; s >>>= 0; s ^= s << 5; s >>>= 0;
          var u1 = s / 4294967296;
          s ^= s << 13; s >>>= 0; s ^= s >>> 17; s >>>= 0; s ^= s << 5; s >>>= 0;
          var u2 = s / 4294967296;
          seeds[ch] = s;
          var pcm16 = Math.max(-32768, Math.min(32767, Math.round(v * 32768 + (u1 - u2))));
          out.setInt16(off, pcm16, true);
        } else out.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7FFF, true);
      }
      off += sampleBytes;
    }
  }
  return new Blob([out.buffer], { type: 'audio/wav' });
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
  let instrumentTail = 0;
  for (const track of tracks) instrumentTail = Math.max(instrumentTail, project.instrumentPatches?.get(track)?.tailSeconds ?? 0);
  var tail = Math.max(2.5, instrumentTail);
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
    const reverbTail = project.fdnReverb
      ? fdnTailSeconds(project.fdnReverb.params) + instrumentTail
      : project.reverbImpulse
        ? project.reverbImpulse.duration + instrumentTail
        : REVERB_PRESETS[project.reverbPreset].duration;
    tail = Math.max(tail, reverbTail);
  }
  if (project.delayEnabled && project.delayMix > 0 && hasSend('delaySend')){
    tail = Math.max(tail, delayTail(delaySeconds(project), project.delayFeedback));
  }
  const effects = [
    ...tracks.flatMap(t=>project.trackEffects?.get(t) ?? t.routeEffects ?? []),
    ...[...project.busEffects?.values() ?? []].flat(), ...(project.masterEffects ?? project.masterInserts ?? []),
    ...(project.auxRoutes?.flatMap(route=>route.effects) ?? []),
  ];
  for (const effect of effects) {
    if (effect.enabled === false || effect.params?.mixPct === 0) continue;
    const predelay = (effect.params?.preDelayMs ?? 0)/1000;
    if (effect.type === 'shimmer-reverb') tail = Math.max(tail,instrumentTail+predelay+(effect.params?.decaySec ?? 3.2));
    if (effect.type === 'convolution-reverb') {
      const duration = project.convolutionImpulses?.get(effect.assetId ?? '@preset:' + effect.preset)?.duration ?? 0;
      tail = Math.max(tail,instrumentTail+predelay+duration);
    }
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

function wavSampleRate(project, routing = 'mix'){
  return routing !== 'freeze' && routing !== 'analysis' && project.wavFormat === 'pcm24' ? 48000 : RENDER_SAMPLE_RATE;
}

async function renderWav(project, tracks, totalSec, routing = 'mix', loop = null, triggers = tracks,
    renderPlugins = null, yieldDuringScheduling = false){
  var sr = wavSampleRate(project, routing);
  var settings = project.mastering ?? DEFAULT_MASTERING;
  var useMaximizer = usesMasterBus(project, routing) && settings.maximizer.enabled;
  var off = new OfflineAudioContext(2, Math.ceil(sr * totalSec), sr);
  const separateTrack = routing === 'bus' || routing === 'stem' || routing === 'masking';
  // A solo stem still needs the detector signal, without mixing the key or its sends.
  const keyOnly = new Set();
  if (separateTrack){
    for (const track of tracks){
      const sc = project.routeSidechains?.get(track) ?? track.sidechain;
      if (!sc?.enabled || sc.mode !== 'audio') continue;
      const source = project.tracks[sc.trigger];
      if (source && !trackMuted(source, project) && !tracks.includes(source)) keyOnly.add(source);
    }
    const visited = new Set();
    const folders = project.keyFolders ?? project.folders ?? [];
    function requireKeys(effects){
      for (const fx of effects ?? []){
        const id = fx.sidechainSourceId;
        if (!id || visited.has(id)) continue;
        visited.add(id);
        const group = folders.find(f => stripId(f) === id);
        if (ancestors(group,folders).some(f => f.mute)) continue;
        for (const t of project.tracks){
          const path = ancestors(folders.find(f => f.id === t.folderId),folders);
          if (group ? !path.includes(group) : stripId(t) !== id) continue;
          if (t.mute || path.some(f => f.mute)) continue;
          if (group) for (const f of path) requireKeys(project.busEffects?.get(f));
          if (!tracks.includes(t)) keyOnly.add(t);
          requireKeys(project.trackEffects?.get(t));
        }
        if (group) requireKeys(project.busEffects?.get(group));
      }
    }
    for (const track of tracks) requireKeys(project.trackEffects?.get(track));
    if (routing === 'bus') for (const folder of project.folders ?? []) requireKeys(project.busEffects?.get(folder));
    if (keyOnly.size) tracks = [...tracks, ...keyOnly];
  }
  var audioProject = separateTrack || useMaximizer ? {
    ...project,
    tracks: separateTrack ? tracks : project.tracks,
    keyTracks: project.tracks, keyOnly,
    ...(useMaximizer && { mastering: structuredClone(settings) }),
  } : project;
  var insertsReady = audioProject.tracks.some(usesTrackInserts);
  if (insertsReady) await loadTrackInserts(off);
  const routeEffectsReady = (routing === 'mix' && audioProject.auxRoutes?.some(a => a.effects.length)) ||
    (usesMasterBus(audioProject, routing) && audioProject.masterEffects?.length > 0) ||
    audioProject.tracks.some(track => {
    const sc = project.routeSidechains?.get(track) ?? track.sidechain;
    return sc?.enabled && (sc.mode === 'audio' || sc.maxFreqHz);
  }) || ((routing === 'mix' || routing === 'bus') && audioProject.busEffects?.size > 0) || (routing !== 'masking' && audioProject.fdnReverb && needsSend(audioProject, 'reverbSend')) ||
    audioProject.tracks.some(track => audioProject.trackEffects?.has(track) && !track.frozen);
  if (routeEffectsReady) await loadRouteEffects(off);
  for (const track of audioProject.tracks) {
    const patch = audioProject.instrumentPatches?.get(track);
    if (patch?.prepareContext) await patch.prepareContext(off);
  }
  var firstTick = (loop?.start ?? 0) * TICKS_PER_STEP;
  var g = buildGraph(off, false, audioProject, routing, insertsReady, renderPlugins,
    { offset: secondsBetweenTicks(project, 0, firstTick) });
  var end = (loop ? loop.end + 1 : project.stepCount) * TICKS_PER_STEP;
  tracks.forEach(function(track){
    if ((track.externalStemBuffer || g.timelineClips(track)) && !track.frozen) {
      startExternalStem(off, g, track, project, firstTick, 0, end < project.stepCount * TICKS_PER_STEP ? end : undefined);
      return;
    }
    if (!track.frozen) return;
    var frozenLoop = track.frozen.loop;
    var useLoop = loop && frozenLoop && loop.start === frozenLoop.start && loop.end === frozenLoop.end;
    startFrozenSource(off, g, track, project, firstTick, 0, end, !!useLoop);
  });
  var sources = new Set(triggers);
  var sliceStarted = performance.now();
  for (var tick = firstTick; tick < end; tick++){
    var time = secondsBetweenTicks(project, firstTick, tick);
    if (routing === 'mix' || separateTrack){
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
  const scheduledPlayers = [...g.instrumentPlayers.values()].filter(player => player.finishScheduling);
  if (!useMaximizer && !insertsReady && !routeEffectsReady && !scheduledPlayers.length) return off.startRendering();
  var maximizer = useMaximizer ? await createMaximizer(off) : null;
  if (maximizer) g.attachMaximizer(maximizer);
  var failed = new Promise(function(_, reject){
    g.setInsertErrorHandler(reject);
    for (const player of scheduledPlayers) player.finishScheduling(reject);
    if (maximizer){
      maximizer.onprocessorerror = () => reject(new Error('マキシマイザーの書き出し処理が停止しました。'));
    }
  });
  return Promise.race([off.startRendering(), failed]);
}

function stemTracks(project){
  var folderSolo = project.tracks.some(track => folderFlag(track,project,'solo'));
  // フォルダをソロにしたときは、ミックスと同じトラックを個別に書き出す。
  return folderSolo ? audibleTracks(project) : project.tracks.filter(track => !trackMuted(track, project));
}

var METER_FFT_SIZE = 512;

var EQ_FFT_SIZE = 8192;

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

export {
  AUTOMATION_KEYS,
  BAND_FIELDS,
  CROSSOVER_FIELDS,
  DEFAULT_CHORUS,
  DEFAULT_COMPRESSOR,
  DEFAULT_DRUM_KIT,
  DEFAULT_GROOVE,
  DEFAULT_HUMANIZE,
  DEFAULT_LIMITER,
  DEFAULT_MASTERING,
  DEFAULT_SWING,
  DEFAULT_TRACK_COMPRESSOR,
  DELAY_BEATS,
  DRUM_KIT_PRESETS,
  EQ_FFT_SIZE,
  GROOVE_PRESETS,
  HUMANIZE_PRESETS,
  MASTER_BANDS,
  MAXIMIZER_FIELDS,
  MAX_AUDIO_NOTE_CENTS,
  MAX_AUDIO_NOTE_EDITS,
  MAX_DELAY_FEEDBACK,
  MAX_SAMPLE_BYTES,
  MAX_SAMPLE_SECONDS,
  MEMORIZED_CHORDS,
  METER_FFT_SIZE,
  MIDI_LANES,
  MIDI_SAMPLES_PER_TICK,
  PluginLoadError,
  RENDER_SAMPLE_RATE,
  REVERB_PRESETS,
  SAMPLER_PITCH,
  SAMPLER_STRETCH,
  SEND_KEYS,
  TRACK_INSERTS,
  activeMidiEffects,
  analyzeSamplePitch,
  anySolo,
  arpeggiatedNote,
  audibleTracks,
  audioPitchFrame,
  automationValue,
  barCount,
  buildGraph,
  clipPattern,
  compNoteEnd,
  copyAudioLayers,
  correctedSampleBuffer,
  createPluginEffect,
  createTrack,
  decodeImportedAudio,
  decodeSample,
  delaySeconds,
  drumHitPositions,
  drumVelocity,
  encodeWav,
  findGrooveTemplate,
  forEachCompDrumHit,
  forEachCompNote,
  forEachDrumStrike,
  forEachNote,
  frozenBuffers,
  grooveHumanize,
  groovePosition,
  grooveSettings,
  grooveSwing,
  grooveVelocity,
  hasPartSolo,
  loadTrackInserts,
  memorizedPitches,
  midiAudioValue,
  midiEffectInterval,
  midiLaneValue,
  noteLength,
  partAudible,
  pitchAnalysisChannel,
  playDrum,
  playKitPart,
  playPitchedNote,
  playPluginVoice,
  playSample,
  prepareProjectAudio,
  renderWav,
  repeatMidiNote,
  restoreProjectMix,
  restoreProjectTracks,
  sampleBuffers,
  sampleClipBuffer,
  sampleFrameRange,
  samplerClipBuffer,
  samplerZone,
  scheduleAutomation,
  scheduleAutomationLane,
  scheduleDucking,
  scheduleMidiAutomation,
  scheduleMidiLane,
  scheduleSampleTimeline,
  scheduleTick,
  setDrumStepSettings,
  soundingNoteEnd,
  startFrozenSource,
  stemTracks,
  supportsMidiLanes,
  tempoPointError,
  trackAudible,
  trackFolder,
  usesTrackInserts,
  validChordBar,
  validLoop,
  validMidiTimeline,
  validStepCount,
  validateAudioNoteEdits,
  validateTempoMap,
  wavDuration,
  wavSampleRate,
  writeTrackEvent,
};
