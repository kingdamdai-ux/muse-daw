import {
  DRUM_PITCH, DRUMS, INSTRUMENT_CONTROLS, INSTRUMENT_PRESETS, WIND_CONTROLS, WIND_PRESETS,
} from './constants.js';

const waveforms = ['sine', 'triangle', 'square', 'sawtooth'];
// Browser voicings only. Native instruments are resolved by the local backend.
export const macroParameters = Object.fromEntries(Array.from({ length: 8 },
  (_, i) => ['macro' + (i + 1), { min: 0, max: 1 }]));
export const synthFallbacks = {
  'synth-bass': ['bass', 'Synth Bass'],
  'synth-sub-bass': ['bass', 'Sub Bass', 'basic-sine'],
  'synth-pluck-bass': ['bass', 'Pluck Bass', 'clean-electric-guitar', { cutoff: 1600, release: 55 }],
  'synth-chords': ['chords', 'Saw Chords', 'basic-sawtooth', { unison: true, detune: 10 }],
  'synth-poly': ['polysynth', 'FM Poly', 'electric-piano', { unison: true, cutoff: 6500 }],
  'synth-stab': ['polysynth', 'Fast Stab', 'acoustic-guitar', { release: 45 }],
  'synth-lead': ['lead', 'Soft Lead', 'basic-triangle', { unison: true }],
  'synth-bright-lead': ['lead', 'Bright Lead', 'basic-square', { unison: true, detune: 8 }],
  'synth-mono-lead': ['lead', 'Mono Lead', 'basic-square'],
  'synth-pad': ['pad', 'Bell Pad', 'strings-ensemble', { attack: 90, unison: true }],
  'synth-warm-pad': ['pad', 'Warm Pad', 'strings-ensemble', { attack: 180, cutoff: 2300, unison: true }],
  'synth-choir': ['pad', 'Choir', 'strings-ensemble', { attack: 140, vibratoDepth: 14, unison: true }],
  'synth-pluck': ['pluck', 'Bell Pluck', 'electric-piano', { attack: 2, release: 70 }],
  'synth-arp': ['seq', 'Short Pluck', 'clean-electric-guitar', { attack: 1, release: 35 }],
  'synth-epiano': ['keys', 'Electric Keys', 'electric-piano'],
  'synth-brass': ['brass', 'Synth Brass', 'orchestral-brass'],
};
export const routeAPatches = [
  { patchId: 'user-sampler', kind: 'instrument', category: 'sampler', name: 'Custom Multi-Zone Sampler' },
  { patchId: 'openair-rymer', kind: 'ir', category: 'reverb', name: 'Arthur Sykes Rymer Auditorium',
    asset: { kind: 'audio-ir', uri: 'assets/ir/openair-rymer/s1r7-stereo.wav' } },
  { patchId: 'openair-patrington', kind: 'ir', category: 'reverb', name: "St Patrick’s Church, Patrington",
    asset: { kind: 'audio-ir', uri: 'assets/ir/openair-patrington/ortf_s1r1.wav' } },
  { patchId: 'sfz-demo', kind: 'instrument', category: 'sampler', name: 'SFZ Velocity Demo',
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-demo/instrument.sfz' } },
  { patchId: 'sfz-grand-piano', kind: 'instrument', category: 'piano', name: 'SFZ Grand Piano',
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-grand-piano/instrument.sfz' } },
  { patchId: 'sfz-electric-bass', kind: 'instrument', category: 'bass', name: 'SFZ Electric Bass',
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-electric-bass/instrument.sfz' } },
  { patchId: 'sfz-acoustic-guitar', kind: 'instrument', category: 'guitar', name: 'SFZ Acoustic Guitar',
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-acoustic-guitar/instrument.sfz' } },
  { patchId: 'sfz-brass-ensemble', kind: 'instrument', category: 'brass', name: 'SFZ Brass Ensemble',
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-brass-ensemble/instrument.sfz' } },
  { patchId: 'sfz-strings-ensemble', kind: 'instrument', category: 'strings', name: 'SFZ Strings Ensemble',
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-strings-ensemble/instrument.sfz' } },
  { patchId: 'wasm-fm-keys', kind: 'instrument', category: 'synth', name: 'WASM FM Keys',
    asset: { kind: 'wasm-module', uri: 'assets/instruments/wasm-fm-keys/fm.wasm' },
    defaults: { ratio: 2, modulationIndex: 1.4, attackMs: 8, releaseMs: 180 },
    parameters: {
      ratio: { min: 0.25, max: 8 }, modulationIndex: { min: 0, max: 5 },
      attackMs: { min: 1, max: 150 }, releaseMs: { min: 5, max: 1500 },
    } },
  { patchId: 'drum-kit', kind: 'drum', category: 'drums', name: 'Built-in Drum Kit',
    notes: DRUMS.map(({ id, label }) => ({ id, label, pitch: DRUM_PITCH[id] })) },
  { patchId: 'sfz-acoustic-kit', kind: 'drum', category: 'drums', name: 'Acoustic Drum Kit',
    trackKind: 'instrument',
    notes: [
      { id: 'kick', label: 'Kick', pitch: 36 },
      { id: 'sidestick', label: 'Sidestick', pitch: 37 },
      { id: 'snare', label: 'Snare', pitch: 38 },
      { id: 'closed-hihat', label: 'Closed Hi-Hat', pitch: 42 },
      { id: 'pedal-hihat', label: 'Pedal Hi-Hat', pitch: 44 },
      { id: 'low-tom', label: 'Low Tom', pitch: 45 },
      { id: 'open-hihat', label: 'Open Hi-Hat', pitch: 46 },
      { id: 'mid-tom', label: 'Mid Tom', pitch: 47 },
      { id: 'crash', label: 'Crash', pitch: 49 },
      { id: 'high-tom', label: 'High Tom', pitch: 50 },
      { id: 'ride', label: 'Ride', pitch: 51 },
    ],
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-acoustic-kit/instrument.sfz' } },
  ...Object.entries(synthFallbacks).map(([patchId, [category, name]]) => ({
    patchId, kind: 'instrument', category, name, parameters: macroParameters,
  })),
  ...waveforms.map(waveform => ({
    patchId: `basic-${waveform}`, kind: 'instrument', category: 'synth', name: `${waveform} Synth`,
    parameters: { waveform: { enum: waveforms }, octave: { enum: [-1, 0, 1] } },
  })),
  ...Object.entries(INSTRUMENT_PRESETS).map(([patchId, { name, pack, tone }]) => ({
    patchId, kind: 'instrument', category: pack, name, defaults: tone, parameters: INSTRUMENT_CONTROLS,
  })),
  ...Object.entries(WIND_PRESETS).map(([patchId, { name, tone }]) => ({
    patchId, kind: 'instrument', category: 'wind', name, defaults: tone, parameters: WIND_CONTROLS,
  })),
];

export function findRouteAPatch(patchId) {
  return routeAPatches.find(entry => entry.patchId === patchId);
}
