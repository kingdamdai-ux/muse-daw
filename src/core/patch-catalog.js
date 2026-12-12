import {
  DRUM_PITCH, DRUMS, INSTRUMENT_CONTROLS, INSTRUMENT_PRESETS, WIND_CONTROLS, WIND_PRESETS,
} from './constants.js';

const waveforms = ['sine', 'triangle', 'square', 'sawtooth'];
export const routeAPatches = [
  { patchId: 'openair-patrington', kind: 'ir', category: 'reverb', name: "St Patrick’s Church, Patrington",
    asset: { kind: 'audio-ir', uri: 'assets/ir/openair-patrington/ortf_s1r1.wav' } },
  { patchId: 'sfz-demo', kind: 'instrument', category: 'sampler', name: 'SFZ Velocity Demo',
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-demo/instrument.sfz' } },
  { patchId: 'sfz-grand-piano', kind: 'instrument', category: 'piano', name: 'SFZ Grand Piano',
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-grand-piano/instrument.sfz' } },
  { patchId: 'sfz-electric-bass', kind: 'instrument', category: 'bass', name: 'SFZ Electric Bass',
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-electric-bass/instrument.sfz' } },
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
      { id: 'kick', label: 'Kick', pitch: 36 }, { id: 'snare', label: 'Snare', pitch: 38 },
      { id: 'closed-hihat', label: 'Closed Hi-Hat', pitch: 42 }, { id: 'tom', label: 'Low Tom', pitch: 45 },
      { id: 'open-hihat', label: 'Open Hi-Hat', pitch: 46 },
    ],
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-acoustic-kit/instrument.sfz' } },
  { patchId: 'synth-bass', kind: 'instrument', category: 'bass', name: 'Synth Bass' },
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
