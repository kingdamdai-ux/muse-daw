import { measureMap, clipRange } from './timeline.js';

export function generateAutomationPoints(project, { startBar, endBar, shape, minValue, maxValue,
  rateBeats = 1, phaseDeg = 0, dutyCycle = 0.5, stepsPerCycle = 16 }){
  const measures = measureMap(project);
  const { start, end } = clipRange(measures, startBar, endBar);
  const bars = measures.slice(startBar-1,endBar);
  const beats = bars.reduce((n,m) => n+m.beats,0);
  if (!(rateBeats > 0 && beats/rateBeats <= 65536 && phaseDeg >= 0 && phaseDeg <= 360 &&
      dutyCycle >= 0.05 && dutyCycle <= 0.95 && Number.isInteger(stepsPerCycle) && stepsPerCycle >= 4 && stepsPerCycle <= 64))
    throw new RangeError('Invalid automation generator');
  function tickAt(beat){
    if (beat > beats+1e-9) return end+2;
    for (const m of bars){
      if (beat <= m.beats) return m.tick+Math.round(beat*m.beatTicks);
      beat -= m.beats;
    }
    return end;
  }
  const points = new Map();
  function add(tick, u){
    if (tick >= start && tick <= end) points.set(tick,{ tick, value: minValue+(maxValue-minValue)*u,
      interp: shape === 'square' ? 'step' : 'linear' });
  }
  const sweep = { ramp: u => u, exp_rise: u => u**3, exp_fall: u => 1-(1-u)**3, s_curve: u => u*u*(3-2*u) }[shape];
  if (sweep){
    for (let i=0; i<=stepsPerCycle; i++) add(tickAt(beats*i/stepsPerCycle),sweep(i/stepsPerCycle));
  } else {
    const phase = phaseDeg/360%1;
    const wave = { sine: u => 0.5+0.5*Math.sin(2*Math.PI*u), triangle: u => 1-Math.abs(2*u-1),
      saw_up: u => u, saw_down: u => 1-u, square: u => Number(u<dutyCycle) }[shape];
    if (!wave) throw new Error('Invalid automation shape');
    add(start,wave(phase));
    for (let cycle=0; cycle <= beats/rateBeats+phase; cycle++){
      const base = (cycle-phase)*rateBeats;
      const at = tickAt(base);
      if (shape === 'square'){
        add(at,1);
        add(tickAt(base+dutyCycle*rateBeats),0);
      } else if (shape.startsWith('saw')){
        add(at-1,wave(1));
        add(at,wave(0));
      } else for (let i=0; i<stepsPerCycle; i++) add(tickAt(base+rateBeats*i/stepsPerCycle),wave(i/stepsPerCycle));
    }
    if (shape !== 'square') add(end,wave((beats/rateBeats+phase)%1));
  }
  return [...points.values()].sort((a,b) => a.tick-b.tick);
}
