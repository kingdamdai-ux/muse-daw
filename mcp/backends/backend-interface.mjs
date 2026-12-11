import {
  DRUM_PITCH, DRUMS, INSTRUMENT_CONTROLS, INSTRUMENT_PRESETS, WIND_CONTROLS, WIND_PRESETS,
} from '../../src/core/constants.js';

const waveforms = ['sine', 'triangle', 'square', 'sawtooth'];
const catalog = [
  { patchId: 'drum-kit', kind: 'drum', category: 'drums', name: 'Built-in Drum Kit',
    notes: DRUMS.map(({ id, label }) => ({ id, label, pitch: DRUM_PITCH[id] })) },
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

export class PatchResolver {
  search({ query = '', category, kind } = {}) {
    const terms = query.toLowerCase().trim().split(/\s+/);
    return structuredClone(catalog.filter(entry =>
      (!kind || entry.kind === kind) &&
      (!category || entry.category.toLowerCase() === category.toLowerCase()) &&
      terms.every(term => `${entry.patchId} ${entry.name} ${entry.category}`.toLowerCase().includes(term))));
  }

  resolve({ patchId, params }) {
    const entry = catalog.find(patch => patch.patchId === patchId);
    if (!entry) return null;
    return structuredClone({ ...entry, settings: { ...entry.defaults, ...params } });
  }
}

/**
 * Backends receive validated IR v2 and one-based inclusive bar ranges.
 * renderExport writes the selected format to outputPath and returns export metadata.
 */
export class AudioBackendAdapter {
  constructor(patchResolver = new PatchResolver()) {
    this.patchResolver = patchResolver;
  }

  async analyzeMix(_options) {
    throw new Error('analyzeMix must be implemented by the audio backend');
  }

  async renderExport(_options) {
    throw new Error('renderExport must be implemented by the audio backend');
  }

  async dispose() {}
}
