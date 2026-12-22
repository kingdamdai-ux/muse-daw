import { createDynamicEq } from './dynamic-eq.js';

// Share the linked band detector and RBJ peaking cut, including automated controls.
export function createDeEsser(rate, params, options){
  const controls = { ...params, get maxCutDb(){ return params.maxReductionDb; } };
  const filter = createDynamicEq(rate, controls, options);
  return (input, output, key) => {
    Object.assign(controls,params);
    filter(input,output,key);
    const mix = params.mixPct/100;
    if (mix === 1) return;
    for (let c=0; c<output.length; c++){
      for (let i=0; i<output[c].length; i++){
        const dry = input[c]?.[i] ?? 0;
        output[c][i] = dry + mix*(output[c][i]-dry);
      }
    }
  };
}
