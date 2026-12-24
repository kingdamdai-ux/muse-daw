import { createStereoFlanger } from './stereo-flanger.js';
import { createShimmerReverb } from './shimmer-reverb.js';
import { createMultibandCompressor } from './multiband-compressor.js';
import { createStereoPhaser } from './stereo-phaser.js';
import { createGateExpander } from './gate-expander.js';
import { createDeEsser } from './de-esser.js';
import { createStereoDelay } from './stereo-delay.js';
import { createStereoImager } from './stereo-imager.js';
import { createBusLimiter } from './bus-limiter.js';
import { createDucker } from './sidechain.js';
import { createCompressor } from './dynamics.js';
import { createTransientShaper } from './transient-shaper.js';
import { createFdnRoom } from './fdn-room.js';
import { createDynamicEq } from './dynamic-eq.js';

import { createChorus } from './chorus.js';
import { createSaturator } from './saturator.js';
import { effectParameterRanges } from '../../core/effect-params.js';

const processors = {
  'stereo-flanger':createStereoFlanger, 'shimmer-reverb':createShimmerReverb,
  'multiband-compressor': createMultibandCompressor, 'stereo-phaser': createStereoPhaser,
  'gate-expander': createGateExpander, 'de-esser': createDeEsser,
  'stereo-delay': createStereoDelay,
  'stereo-imager': createStereoImager, 'bus-limiter': createBusLimiter,
  'stereo-chorus': createChorus, saturator: createSaturator,
  'vca-compressor': createCompressor, 'transient-shaper': createTransientShaper, 'fdn-room': createFdnRoom,
  'dynamic-eq': createDynamicEq,
};

class RouteEffectProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors(){
    return Object.keys(processors).flatMap(type => effectParameterRanges(type).map(({ name, initial, min, max }) =>
      ({ name: type + '.' + name, automationRate: 'k-rate', defaultValue: initial, minValue: min, maxValue: max })));
  }

  constructor({ processorOptions: { type, params, externalSidechain } }) {
    super();
    this.controls = Object.keys(params).map(name => [name, type + '.' + name]);
    this.params = params;
    this.processBlock = processors[type](sampleRate, params, { externalSidechain });
  }

  process(inputs, [output], parameters) {
    for (const [key, id] of this.controls){
      const value = parameters[id]?.[0];
      if (value !== undefined && value !== Math.fround(this.params[key])){
        this.params[key] += (value - this.params[key]) * 0.4;
      }
    }
    this.processBlock(inputs[0] ?? [], output, inputs[1]);
    return true;
  }
}

registerProcessor('muse-route-effect', RouteEffectProcessor);

class SidechainDucker extends AudioWorkletProcessor {
  constructor({ processorOptions }){
    super();
    this.duck = createDucker(sampleRate, processorOptions);
  }
  process([input, key], [output]){
    this.duck(input, key, output);
    return true;
  }
}

registerProcessor('muse-sidechain-ducker', SidechainDucker);
