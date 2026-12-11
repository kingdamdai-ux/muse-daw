import {
  DRUM_PITCH, DRUMS, INSTRUMENT_CONTROLS, INSTRUMENT_PRESETS, WIND_CONTROLS, WIND_PRESETS,
} from './constants.js';

const waveforms = ['sine', 'triangle', 'square', 'sawtooth'];
export const routeAPatches = [
  { patchId: 'openair-patrington', kind: 'ir', category: 'reverb', name: "St Patrick’s Church, Patrington",
    asset: { kind: 'audio-ir', uri: 'assets/ir/openair-patrington/ortf_s1r1.wav' } },
  { patchId: 'sfz-demo', kind: 'instrument', category: 'sampler', name: 'SFZ Velocity Demo',
    asset: { kind: 'sfz', uri: 'assets/instruments/sfz-demo/instrument.sfz' } },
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
