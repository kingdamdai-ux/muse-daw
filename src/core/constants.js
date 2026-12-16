// Pure engine-agnostic constants & validators shared by Browser UI, Headless Audio Engine, and Node MCP.

export const V2_PPQN = 960;
export const DEFAULT_VELOCITY = 100;
export const MAX_VELOCITY = 127;
export const DEFAULT_DRUM_CHANCE = 100;
export const MAX_HAT_HITS = 4;
export const DEFAULT_STEPS = 16;
export const LEGACY_MAX_STEPS = 32;
export const LEGACY_V1_MAX_STEPS = 256;
export const MAX_STEPS = 128 * DEFAULT_STEPS;

// V1 compatibility: 1 beat = 12 ticks (16th notes = 3 ticks, 8th triplets = 4 ticks).
// V2_PPQN (960) is an exact 80x integer multiple of TICKS_PER_BEAT (12).
export const TICKS_PER_STEP = 3;
export const TICKS_PER_BEAT = 4 * TICKS_PER_STEP;
export const V1_TO_V2_TICK_SCALE = V2_PPQN / TICKS_PER_BEAT; // 80
export const BEATS_PER_BAR = DEFAULT_STEPS * TICKS_PER_STEP / TICKS_PER_BEAT;
export const TICKS_PER_BAR = DEFAULT_STEPS * TICKS_PER_STEP;
export const MAX_SCENES = 32;
export const MAX_SCENE_NAME = 80;
export const MAX_TICKS = MAX_STEPS * TICKS_PER_STEP;
export const GRID_SNAP_OPTIONS = [3, 6, 4];

export function inRange(value, min, max){
  return Number.isFinite(value) && value >= min && value <= max;
}

export const DRUMS = [
  { id: 'kick',  label: 'キック' },
  { id: 'snare', label: 'スネア' },
  { id: 'hihat', label: 'ハイハット' },
  { id: 'clap',  label: 'クラップ' },
  { id: 'tom',   label: 'タム' },
];

export const DRUM_PITCH = { kick: 36, snare: 38, hihat: 42, clap: 39, tom: 45 };

export const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];

export const SCALES = {
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
  pentatonic_major: [0, 2, 4, 7, 9],
  pentatonic_minor: [0, 3, 5, 7, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
};

export const PROGRESSIONS = [
  { id: 'pop', degrees: [0, 4, 5, 3] },
  { id: 'minor-pop', degrees: [5, 3, 0, 4] },
  { id: 'cadence', degrees: [1, 4, 0] },
  { id: 'turnaround', degrees: [0, 5, 1, 4] },
  { id: 'tonic-subdominant', degrees: [0, 3, 0, 4] },
];

export const CHORD_TYPES = {
  major: { label: 'メジャー', suffix: '', intervals: [0, 4, 7] },
  minor: { label: 'マイナー', suffix: 'm', intervals: [0, 3, 7] },
  dominant7: { label: '7th', suffix: '7', intervals: [0, 4, 7, 10] },
  major7: { label: 'メジャー7th', suffix: 'maj7', intervals: [0, 4, 7, 11] },
  minor7: { label: 'マイナー7th', suffix: 'm7', intervals: [0, 3, 7, 10] },
  diminished: { label: 'ディミニッシュ', suffix: 'dim', intervals: [0, 3, 6] },
};

export const ACCOMPANIMENT_STYLES = ['simple', 'arpeggio', 'pad'];
export const DEFAULT_HARMONY = { root: 0, scale: 'off', progression: 'pop' };
export const BASE_MIDI = 60; // C4
export const BASS_BASE_MIDI = 36; // C2
export const ROWS = 24;

export function midiName(m){ return NOTE_NAMES[m % 12] + (Math.floor(m / 12) - 1); }
export function midiFreq(m){ return 440 * Math.pow(2, (m - 69) / 12); }
export function isBlack(m){ return [1,3,6,8,10].indexOf(m % 12) !== -1; }

export function emptyDrums(){
  return DRUMS.map(function(d){
    return { id: d.id, steps: new Array(MAX_TICKS).fill(false), fractionalHits: [], velocities: {}, stepSettings: {},
             mute: false, solo: false, vol: 0.9, pan: 0 };
  });
}

export const TRACK_NAMES = { drum: 'ドラム', synth: 'シンセ', bass: 'ベース', sample: 'サンプル', sampler: 'サンプラー楽器' };
export const MAX_TRACKS = 128;
export const MAX_TRACK_FOLDERS = MAX_TRACKS;
export const MAX_TRACK_NAME = 80;

export const LEGACY_EQ_BANDS = [
  { key: 'low', type: 'lowshelf', frequency: 200 },
  { key: 'mid', type: 'peaking', frequency: 1000 },
  { key: 'high', type: 'highshelf', frequency: 4000 },
];

export const EQ_TYPES = {
  highpass: 'ハイパス（ローカット）', lowpass: 'ローパス', peaking: 'ピーキング',
  lowshelf: 'ローシェルフ', highshelf: 'ハイシェルフ',
};

export const MAX_EQ_BANDS = 8;
export const MIN_EQ_FREQUENCY = 20, MAX_EQ_FREQUENCY = 20000, MAX_EQ_GAIN = 24;
export const MIN_EQ_Q = 0.1, MAX_EQ_Q = 18, SHELF_Q = Math.SQRT1_2;

export function normalizeEq(saved){
  if (saved?.bands){
    return { enabled: saved.enabled, bands: saved.bands.map(function({ type, frequency, gain, q, channel }){
      return { type: type, frequency: frequency, gain: gain, q: q, ...(channel && channel !== 'stereo' && { channel }) };
    }) };
  }
  return { enabled: true, bands: LEGACY_EQ_BANDS.map(function(band){
    return { type: band.type, frequency: band.frequency, gain: saved?.[band.key] ?? 0,
             q: band.type === 'peaking' ? 1 : SHELF_Q };
  }) };
}

export function validEq(eq){
  if (!eq || typeof eq !== 'object' || Array.isArray(eq)) return false;
  if (!Object.hasOwn(eq, 'bands') && !Object.hasOwn(eq, 'enabled')){
    return LEGACY_EQ_BANDS.every(function(band){ return inRange(eq[band.key], -12, 12); });
  }
  return typeof eq.enabled === 'boolean' && Array.isArray(eq.bands) && eq.bands.length <= MAX_EQ_BANDS &&
    eq.bands.every(function(band){
      return band && typeof band.type === 'string' && Object.hasOwn(EQ_TYPES, band.type) &&
        (band.channel === undefined || ['stereo', 'mid', 'side'].includes(band.channel)) &&
        inRange(band.frequency, MIN_EQ_FREQUENCY, MAX_EQ_FREQUENCY) &&
        inRange(band.gain, -MAX_EQ_GAIN, MAX_EQ_GAIN) && inRange(band.q, MIN_EQ_Q, MAX_EQ_Q);
    });
}

export const QUALITY_DEFAULTS = { oversample: 'none', saturation: false, warmth: 40,
                                  imager: false, width: 50 };
export const UNISON_DEFAULTS = { unison: false, voices: 3, detune: 14 };

export function validQuality(value, pitched = false){
  if (value === undefined) return true;
  return value && ['none', '2x', '4x'].includes(value.oversample) &&
    typeof value.saturation === 'boolean' && inRange(value.warmth, 0, 100) &&
    typeof value.imager === 'boolean' && inRange(value.width, 0, 100) &&
    (!pitched || (typeof value.unison === 'boolean' && Number.isInteger(value.voices) &&
      inRange(value.voices, 2, 8) && inRange(value.detune, 0, 50)));
}

export const WIND_CONTROLS = {
  cutoff: { label: 'カットオフ', min: 200, max: 12000, unit: ' Hz' },
  resonance: { label: 'レゾナンス', min: 0, max: 12, step: 0.1 },
  attack: { label: 'アタック', min: 5, max: 250, unit: ' ms' },
  filterAttack: { label: 'フィルターアタック', min: 0, max: 250, unit: ' ms' },
  layer: { label: '補助波形のミックス', min: 0, max: 100, unit: '%' },
  breath: { label: 'ブレス', min: 0, max: 30, unit: '%' },
  vibratoRate: { label: 'ビブラート速度', min: 1, max: 10, step: 0.1, unit: ' Hz' },
  vibratoDepth: { label: 'ビブラート深さ', min: 0, max: 75, unit: ' cent' },
  vibratoDelay: { label: 'ビブラート遅延', min: 0, max: 500, unit: ' ms' },
  vibratoFade: { label: 'ビブラート立ち上がり', min: 10, max: 500, unit: ' ms' },
};

export const WIND_DEFAULTS = {
  resonance: 0.7, filterAttack: 25, layerWaveform: 'triangle', layer: 0, breath: 0,
  vibratoRate: 5, vibratoDepth: 0, vibratoDelay: 100, vibratoFade: 160,
};

export const WIND_PRESETS = {
  'orchestral-horn': {
    name: 'オーケストラホルン', waveform: 'sawtooth', reverbSend: 0.42, velocityCutoff: 0.3,
    tone: { cutoff: 1550, attack: 75, layer: 48, filterAttack: 65 },
  },
  'orchestral-brass': {
    name: 'オーケストラ金管セクション', waveform: 'sawtooth', reverbSend: 0.32, velocityCutoff: 1,
    tone: { cutoff: 5300, attack: 40, filterAttack: 36 },
    quality: { unison: true, voices: 5, detune: 23 },
  },
  'orchestral-flute': {
    name: 'オーケストラフルート', waveform: 'sine', reverbSend: 0.24, velocityCutoff: 0.12,
    tone: { cutoff: 5600, attack: 44, layer: 19, breath: 7, vibratoRate: 5.1,
            vibratoDepth: 18, vibratoDelay: 55, vibratoFade: 120 },
  },
  'orchestral-clarinet': {
    name: 'オーケストラクラリネット', waveform: 'square', reverbSend: 0.22, velocityCutoff: 0.22,
    tone: { cutoff: 2050, attack: 43, layer: 20, filterAttack: 35 },
  },
  'rock-funk-horns': {
    name: 'ロック／ファンクホーンセクション', waveform: 'sawtooth', reverbSend: 0.08, velocityCutoff: 0.65,
    tone: { cutoff: 3900, attack: 14, filterAttack: 15, resonance: 1.4 },
    quality: { unison: true, voices: 3, detune: 16, saturation: true, warmth: 78 },
  },
  'lead-saxophone': {
    name: 'リードサックス', waveform: 'sawtooth', reverbSend: 0.19, velocityCutoff: 0.85,
    tone: { cutoff: 3450, attack: 26, layerWaveform: 'square', layer: 32, breath: 4,
            resonance: 1.8, vibratoRate: 5.6, vibratoDepth: 38, vibratoDelay: 60, vibratoFade: 155 },
    quality: { saturation: true, warmth: 47 },
  },
};

export const INSTRUMENT_CONTROLS = {
  cutoff: WIND_CONTROLS.cutoff,
  resonance: WIND_CONTROLS.resonance,
  attack: { ...WIND_CONTROLS.attack, min: 1 },
  release: { label: 'リリース', min: 10, max: 1000, unit: ' ms' },
  vibratoRate: WIND_CONTROLS.vibratoRate,
  vibratoDepth: { ...WIND_CONTROLS.vibratoDepth, unit: ' セント' },
};

export const INSTRUMENT_DEFAULTS = { resonance: 0.7, vibratoRate: 5, vibratoDepth: 0 };
export const INSTRUMENT_PACKS = { piano: 'ピアノ', strings: 'ストリングス', guitar: 'ギター' };

export const INSTRUMENT_PRESETS = {
  'grand-piano': {
    pack: 'piano', name: 'グランドピアノ',
    harmonics: [1, 0.72, 0.42, 0.29, 0.23, 0.12, 0.09, 0.06, 0.04],
    decay: 1.55, sustain: 0.035, filterDecay: 0.24, reverbSend: 0.16, velocityCutoff: 0.42,
    tone: { cutoff: 7200, attack: 3, release: 170 },
  },
  'electric-piano': {
    pack: 'piano', name: 'エレクトリックピアノ',
    harmonics: [1, 0.08, 0.48, 0.025, 0.18, 0.02, 0.12, 0.015, 0.055],
    decay: 1.75, sustain: 0.07, filterDecay: 0.15, reverbSend: 0.12, velocityCutoff: 0.32,
    tone: { cutoff: 4700, attack: 7, release: 250 },
  },
  'strings-ensemble': {
    pack: 'strings', name: 'ストリングスアンサンブル',
    harmonics: [1, 0.53, 0.43, 0.33, 0.24, 0.17, 0.15, 0.11, 0.09, 0.07, 0.06, 0.05],
    decay: 0.21, sustain: 0.86, reverbSend: 0.26, velocityCutoff: 0.21,
    quality: { unison: true, voices: 5, detune: 17 },
    tone: { cutoff: 5200, attack: 105, release: 370, vibratoRate: 4.7, vibratoDepth: 7 },
  },
  'solo-violin': {
    pack: 'strings', name: 'ソロバイオリン',
    harmonics: [1, 0.42, 0.58, 0.26, 0.33, 0.23, 0.31, 0.23, 0.15, 0.13, 0.11, 0.08],
    decay: 0.16, sustain: 0.83, reverbSend: 0.19, velocityCutoff: 0.25,
    tone: { cutoff: 7600, resonance: 1.8, attack: 62, release: 160, vibratoRate: 5.7, vibratoDepth: 23 },
  },
  'acoustic-guitar': {
    pack: 'guitar', name: 'アコースティックギター',
    harmonics: [1, 0.82, 0.56, 0.22, 0.045, 0.16, 0.21, 0.12, 0.05, 0.025, 0.05],
    decay: 0.8, sustain: 0.025, filterDecay: 0.095, reverbSend: 0.13, velocityCutoff: 0.24,
    tone: { cutoff: 6600, attack: 2, release: 115 },
  },
  'clean-electric-guitar': {
    pack: 'guitar', name: 'エレキギター（クリーン）',
    harmonics: [1, 0.54, 0.25, 0.13, 0.08, 0.045, 0.025, 0.035],
    decay: 1.05, sustain: 0.075, filterDecay: 0.18, reverbSend: 0.11, velocityCutoff: 0.2,
    tone: { cutoff: 3900, attack: 4, release: 145 },
  },
  'distorted-electric-guitar': {
    pack: 'guitar', name: 'エレキギター（ディストーション）',
    harmonics: [1, 0.29, 0.69, 0.18, 0.41, 0.13, 0.28, 0.1, 0.19, 0.06, 0.13],
    decay: 1.3, sustain: 0.18, filterDecay: 0.29, reverbSend: 0.07, velocityCutoff: 0.14,
    quality: { saturation: true, warmth: 100, oversample: '2x' },
    tone: { cutoff: 4300, resonance: 1.1, attack: 5, release: 155 },
  },
};
