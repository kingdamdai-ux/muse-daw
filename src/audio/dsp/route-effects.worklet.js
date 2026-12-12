import { createCompressor } from './dynamics.js';
import { createTransientShaper } from './transient-shaper.js';

const processors = { 'vca-compressor': createCompressor, 'transient-shaper': createTransientShaper };

class RouteEffectProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions: { type, params } }) {
    super();
    this.processBlock = processors[type](sampleRate, params);
  }

  process([input], [output]) {
    this.processBlock(input, output);
    return true;
  }
}

registerProcessor('muse-route-effect', RouteEffectProcessor);
