// Pitch-specific, band-limited PeriodicWave harmonic tables cached per AudioContext.

import { INSTRUMENT_PRESETS } from '../../core/constants.js';

const synthWaves = new WeakMap();

export function synthWave(c, waveform, frequency, oversample){
  var waves = synthWaves.get(c);
  if (!waves) synthWaves.set(c, waves = new Map());
  var key = waveform + ':' + frequency + ':' + oversample;
  if (waves.has(key)) return waves.get(key);
  // Omit harmonics above Nyquist and taper the top of the passband.
  var limit = Math.min(2048, c.sampleRate / (2 * frequency));
  var real = new Float32Array(Math.floor(limit) + 1);
  var imag = new Float32Array(real.length);
  var transition = oversample === '4x' ? 0.7 : 0.85;
  for (var n = 1; n < imag.length; n++){
    var taper = Math.min(1, (1 - n / limit) / (1 - transition));
    if (waveform === 'sawtooth') imag[n] = -2 * taper / (Math.PI * n);
    else if (n % 2){
      imag[n] = waveform === 'square' ? 4 * taper / (Math.PI * n)
        : 8 * taper * (n % 4 === 1 ? 1 : -1) / (Math.PI * Math.PI * n * n);
    }
  }
  var wave = c.createPeriodicWave(real, imag, { disableNormalization: true });
  if (waves.size >= 256) waves.delete(waves.keys().next().value);
  waves.set(key, wave);
  return wave;
}

export function instrumentWave(c, id, frequency){
  var waves = synthWaves.get(c);
  if (!waves) synthWaves.set(c, waves = new Map());
  var harmonics = INSTRUMENT_PRESETS[id].harmonics;
  // Reserve Nyquist margin for vibrato and upward pitch bend.
  var count = Math.max(1, Math.min(harmonics.length, Math.floor(c.sampleRate / (2.4 * frequency))));
  var key = id + ':' + count;
  if (waves.has(key)) return waves.get(key);
  var real = new Float32Array(count + 1);
  var imag = new Float32Array(count + 1);
  imag.set(harmonics.slice(0, count), 1);
  var wave = c.createPeriodicWave(real, imag);
  if (waves.size >= 256) waves.delete(waves.keys().next().value);
  waves.set(key, wave);
  return wave;
}
