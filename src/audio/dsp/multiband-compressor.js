import { timeCoefficient } from './dynamics.js';

// LR4: two identical Butterworth low passes. Their high-pass complement
// is the difference between the matching all-pass and the low output.
function crossover(rate){
  let a1, a2, b, previous;
  function filter(allPass=false){
    let z1=0, z2=0;
    return x=>{
      const y = (allPass ? a2 : b)*x+z1;
      z1 = (allPass ? a1 : 2*b)*x-a1*y+z2;
      z2 = (allPass ? 1 : b)*x-a2*y;
      return y;
    };
  }
  return { filter, tune(hz){
    if (previous===hz) return;
    previous = hz;
    const k = Math.tan(Math.PI*Math.min(.45,hz/rate)), norm = 1/(1+Math.SQRT2*k+k*k);
    b = k*k*norm;
    a1 = 2*(k*k-1)*norm;
    a2 = (1-Math.SQRT2*k+k*k)*norm;
  } };
}

function splitter(low,high){
  const l1=low.filter(), l2=low.filter(), sum=low.filter(true);
  const h1=high.filter(), h2=high.filter(), upperSum=high.filter(true), align=high.filter(true);
  const bands = new Float64Array(3);
  return x=>{
    const bass = l2(l1(x)), upper = sum(x)-bass;
    bands[0] = align(bass);
    bands[1] = h2(h1(upper));
    bands[2] = upperSum(upper)-bands[1];
    return bands;
  };
}

export function createMultibandCompressor(sampleRate,params,{ externalSidechain=false }={}){
  const low = crossover(sampleRate), high = crossover(sampleRate);
  const split = Array.from({length:4},()=>splitter(low,high));
  const envelope = new Float64Array(3), gains = new Float64Array(3);
  return (input,output,sidechain)=>{
    low.tune(params.lowCrossoverHz);
    high.tune(params.highCrossoverHz);
    const mix = params.mixPct/100, slope = 1-1/params.ratio;
    const attack = timeCoefficient(params.attackMs,sampleRate), release = timeCoefficient(params.releaseMs,sampleRate);
    const thresholds = [params.lowThresholdDb,params.midThresholdDb,params.highThresholdDb];
    const makeup = [params.lowGainDb,params.midGainDb,params.highGainDb];
    for (let i=0; i<output[0].length; i++){
      const left = split[0](input[0]?.[i] ?? 0), right = split[1](input[1]?.[i] ?? 0);
      const a = externalSidechain ? split[2](sidechain?.[0]?.[i] ?? 0) : left;
      const b = externalSidechain ? split[3](sidechain?.[1]?.[i] ?? 0) : right;
      for (let j=0; j<3; j++){
        const peak = Math.max(Math.abs(a[j]),Math.abs(b[j]));
        const cut = slope*Math.max(0,20*Math.log10(peak)-thresholds[j]);
        envelope[j] = cut+(cut>envelope[j] ? attack : release)*(envelope[j]-cut);
        gains[j] = 10**((makeup[j]-envelope[j])/20);
      }
      for (let c=0; c<output.length; c++){
        const dry = input[c]?.[i] ?? 0, bands = c ? right : left;
        const wet = bands[0]*gains[0]+bands[1]*gains[1]+bands[2]*gains[2];
        output[c][i] = mix===0 ? dry : dry*(1-mix)+wet*mix;
      }
    }
  };
}
