import { createCompressor } from './dynamics.js';

const processors = { 'vca-compressor': createCompressor };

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
