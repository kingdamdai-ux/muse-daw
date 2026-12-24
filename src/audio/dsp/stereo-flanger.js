export function createStereoFlanger(sampleRate,params) {
  const size = Math.ceil(sampleRate*.021)+4;
  const delay = [new Float32Array(size),new Float32Array(size)], feedback = [0,0], low = [0,0];
  let write = 0, phase = 0;
  return (input,output)=>{
    const mix = params.mixPct/100, shift = params.stereoPhaseDeg*Math.PI/180;
    const delta = 2*Math.PI*params.rateHz/sampleRate, pole = -Math.expm1(-2*Math.PI*params.lowCutHz/sampleRate);
    for (let i=0; i<output[0].length; i++) {
      for (let c=0; c<output.length; c++) {
        const dry = input[c]?.[i] ?? 0, ring = delay[c];
        ring[write] = dry+Math.tanh(feedback[c])*params.feedbackPct/100;
        const ms = Math.max(.1,Math.min(20,params.delayMs+params.depthMs*Math.sin(phase+c*shift)));
        const read = write-Math.max(2,ms*sampleRate/1000), base = Math.floor(read), t = read-base;
        const a=ring[(base-1+size)%size], b=ring[(base+size)%size];
        const d=ring[(base+2+size)%size], third=ring[(base+1+size)%size];
        const wet = -a*t*(t-1)*(t-2)/6+b*(t+1)*(t-1)*(t-2)/2
          -third*(t+1)*t*(t-2)/2+d*(t+1)*t*(t-1)/6;
        low[c] += pole*(wet-low[c]);
        feedback[c] = wet-low[c];
        output[c][i] = mix ? dry*(1-mix)+feedback[c]*mix : dry;
      }
      write = (write+1)%size;
      phase = (phase+delta)%(2*Math.PI);
    }
  };
}
