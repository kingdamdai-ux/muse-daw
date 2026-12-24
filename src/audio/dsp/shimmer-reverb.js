export function createShimmerReverb(sampleRate,params) {
  const grain = Math.round(sampleRate*.045), pitchSize=grain*4, preSize=Math.ceil(sampleRate*.15)+1;
  const tank = [0,1].map(c=>({
    delay:[.0297,.0371,.0411,.0437].map((s,i)=>new Float32Array(1+Math.round(sampleRate*(s+c*.0013*(i+1))))),
    pre:new Float32Array(preSize), pitch:new Float32Array(pitchSize), filtered:0,
  }));
  let time=0, phase=0;
  return (input,output)=>{
    const mix=params.mixPct/100, blend=params.shimmerPct/100, ratio=2**(params.pitchSemitones/12);
    const pre=Math.round(params.preDelayMs*sampleRate/1000);
    const pole=-Math.expm1(-2*Math.PI*Math.min(params.dampingHz,sampleRate*.45)/sampleRate);
    for (let i=0; i<output[0].length; i++,time++) {
      const write=time%pitchSize, head=time%preSize;
      for (let c=0; c<output.length; c++) {
        const { delay, pre:predelay, pitch } = tank[c];
        const dry=input[c]?.[i]??0;
        predelay[head]=dry;
        const excitation=predelay[(head+preSize-pre)%preSize];
        let wet=0;
        for (const line of delay) wet+=line[time%line.length]/delay.length;
        tank[c].filtered += pole*(wet-tank[c].filtered);
        pitch[write]=tank[c].filtered;
        const tap = p=>{
          const at=write-grain*(.25+1.8*p), n=Math.floor(at), t=at-n;
          const gain=.5-.5*Math.cos(2*Math.PI*p);
          return gain*(pitch[(n+pitchSize)%pitchSize]*(1-t)+pitch[(n+1+pitchSize)%pitchSize]*t);
        };
        const shifted = ratio===1 ? tank[c].filtered : tap(phase)+tap((phase+.5)%1);
        const feed=tank[c].filtered*(1-blend)+shifted*blend;
        for (const line of delay) {
          const feedback = Math.min(.94,Math.exp(-6.907755*line.length/(sampleRate*params.decaySec)));
          line[time%line.length]=excitation+feedback*Math.tanh(feed);
        }
        output[c][i]=mix ? dry*(1-mix)+wet*mix : dry;
      }
      phase = (phase+(1-ratio)/(1.8*grain)+1)%1;
    }
  };
}
