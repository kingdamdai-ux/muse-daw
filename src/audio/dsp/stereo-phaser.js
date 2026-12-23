export function createStereoPhaser(sampleRate,params){
  const memory = [new Float64Array(12),new Float64Array(12)], feedback = [0,0];
  let phase = 0;
  return (input,output)=>{
    const count = Math.max(2,Math.min(12,Math.round(params.stages/2)*2));
    const shift = params.stereoPhaseDeg*Math.PI/180, mix = params.mixPct/100;
    const step = 2*Math.PI*params.rateHz/sampleRate;
    for (let i=0; i<output[0].length; i++){
      for (let c=0; c<output.length; c++){
        const dry = input[c]?.[i] ?? 0, state = memory[c];
        const lfo = Math.sin(phase+c*shift);
        const frequency = Math.max(40,Math.min(.42*sampleRate,params.centerHz*2**(.02*params.depthPct*lfo)));
        const k = Math.tan(Math.PI*frequency/sampleRate), a = (k-1)/(k+1);
        let wet = dry+Math.tanh(feedback[c])*params.feedbackPct/100;
        for (let j=0; j<count; j++){
          const y = a*wet+state[j];
          state[j] = wet-a*y;
          wet = y;
        }
        feedback[c] = wet;
        output[c][i] = dry*(1-mix)+wet*mix;
      }
      phase = (phase+step)%(2*Math.PI);
    }
  };
}
