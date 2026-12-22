import { timeCoefficient } from './dynamics.js';

export function createGateExpander(rate, p, { externalSidechain = false } = {}){
  const low = [0,0], band = [0,0];
  let open = false, hold = 0, gain = 10**(p.rangeDb/20);
  return (input, output, sidechain) => {
    const key = externalSidechain ? sidechain : input;
    const hp = -Math.expm1(-2*Math.PI*p.lowCutHz/rate);
    const lp = -Math.expm1(-2*Math.PI*p.highCutHz/rate);
    const attack = timeCoefficient(p.attackMs,rate), release = timeCoefficient(p.releaseMs,rate);
    const close = p.thresholdDb-p.hysteresisDb, mix = p.mixPct/100;
    for (let i=0; i<output[0].length; i++){
      let peak = 0;
      for (let c=0; c<output.length; c++){
        const v = key?.[c]?.[i] ?? 0;
        low[c] += hp*(v-low[c]);
        band[c] += lp*(v-low[c]-band[c]);
        peak = Math.max(peak, Math.abs(band[c]));
      }
      const level = 20*Math.log10(peak);
      if (level >= (open ? close : p.thresholdDb)){
        open = true;
        hold = Math.round(p.holdMs*rate/1000);
      } else if (hold > 0) hold--;
      else open = false;
      const db = open ? 0 : peak ? Math.max(p.rangeDb,Math.min(0,(level-close)*(p.ratio-1))) : p.rangeDb;
      const target = 10**(db/20);
      gain = target + (gain-target)*(target > gain ? attack : release);
      for (let c=0; c<output.length; c++) output[c][i] = (input[c]?.[i] ?? 0)*(1+mix*(gain-1));
    }
  };
}
