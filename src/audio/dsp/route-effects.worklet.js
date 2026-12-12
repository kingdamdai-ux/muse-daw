import { createCompressor } from './dynamics.js';
import { createTransientShaper } from './transient-shaper.js';
import { createFdnRoom } from './fdn-room.js';
import { createDynamicEq } from './dynamic-eq.js';

const processors = {
  'vca-compressor': createCompressor, 'transient-shaper': createTransientShaper, 'fdn-room': createFdnRoom,
  'dynamic-eq': createDynamicEq,
};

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
