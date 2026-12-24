const spaces = {
  hall: [7, .82, .18], plate:[19,.22,.12], chamber:[12,.46,.17],
  cathedral:[9,1,.22], spring:[14,.68,.16],
};
const range = (x,min,max)=>Number.isFinite(x) && x>=min && x<=max;

export function synthesizeImpulseResponse({
  sampleRate = 48000, space = 'hall', decaySec = 2.4, preDelayMs = 18, sizePct = 65,
  dampingHz = 6500, lowDecayRatio = 1.15, widthPct = 100, seed = 1,
} = {}) {
  if (!Object.hasOwn(spaces,space) || !Number.isInteger(sampleRate) || !range(sampleRate,8000,192000)
    || !range(decaySec,.15,12) || !range(preDelayMs,0,200) || !range(sizePct,10,100)
    || !range(dampingHz,800,18000) || !range(lowDecayRatio,.4,1.8) || !range(widthPct,0,100)
    || !Number.isSafeInteger(seed)) throw new RangeError('Invalid impulse response settings');
  const [reflections, spread, tapLevel] = spaces[space];
  const pre = Math.round(preDelayMs*sampleRate/1000), tail = Math.ceil(sampleRate*decaySec*Math.max(1,lowDecayRatio)*1.15);
  const channels = [new Float32Array(pre+tail),new Float32Array(pre+tail)];
  const width = widthPct/100, earlyWidth = (.015+.095*sizePct/100)*spread;
  let state = seed>>>0;
  const random = () => (state = (Math.imul(state,1664525)+1013904223)>>>0)/2**32;
  const diffuse = () => {
    const data = new Float32Array(tail);
    let low = 0, air = 0;
    const pole = -Math.expm1(-2*Math.PI*250/sampleRate);
    for (let i=0; i<tail; i++) {
      const time = i/sampleRate;
      const white = (random()+random()+random()-1.5)*2;
      const damping = Math.min(sampleRate*.45,dampingHz/(1+2*time/decaySec));
      air += -Math.expm1(-2*Math.PI*damping/sampleRate)*(white-air);
      low += pole*(air-low);
      const a = Math.exp(-6.907755*time/decaySec), b = Math.exp(-6.907755*time/(decaySec*lowDecayRatio));
      const fade = Math.min(1,(tail-1-i)/Math.max(1,.012*sampleRate));
      data[i] = (air*a+low*(b-a))*(.5-.5*Math.cos(Math.PI*fade));
    }
    for (let r=0; r<reflections; r++) {
      const at = Math.floor(earlyWidth*sampleRate*(r+.35*random())/reflections);
      if (at>=tail) continue;
      const amplitude = tapLevel*(1-r/reflections*.75)*(random()<.5?-1:1);
      if (space==='spring') {
        for (let j=0; j<256 && at+j<tail; j++) data[at+j] += amplitude*Math.sin(.013*j*j)*Math.exp(-j/50);
      } else data[at] += amplitude;
    }
    return data;
  };
  const shared = diffuse();
  let peak = 0;
  for (const signal of channels) {
    const side = width ? diffuse() : shared;
    for (let i=0; i<tail; i++) signal[pre+i] = Math.sqrt(1-width)*shared[i]+Math.sqrt(width)*side[i];
    const mean = signal.reduce((sum,v)=>sum+v,0)/tail;
    // Use an edge taper to remove DC without modifying pre-delay or the last sample.
    const offset = mean*tail/(tail-1)*2;
    for (let i=0; i<tail; i++) {
      signal[pre+i] -= offset*Math.sin(Math.PI*i/(tail-1))**2;
      peak = Math.max(peak,Math.abs(signal[pre+i]));
    }
  }
  return channels.map(x=>x.map(v=>v*10**(-1/20)/peak));
}

export function measureImpulseResponse(channels,sampleRate) {
  const length = channels[0]?.length;
  if (!length || !(sampleRate>0) || channels.some(x=>x.length!==length)) throw new RangeError('Invalid impulse response');
  const cumulative = new Float64Array(length);
  let peak = 0, energy = 0;
  for (let i=length-1; i>=0; i--) {
    for (const x of channels) { peak = Math.max(peak,Math.abs(x[i])); energy += x[i]**2/channels.length; }
    cumulative[i] = energy;
  }
  if (!energy) throw new Error('Silent impulse response');
  const onset = channels.reduce((first,x)=>Math.min(first,x.findIndex(v=>Math.abs(v)>peak*.001)),length);
  function decay(top,bottom) {
    let n=0, sx=0,sy=0,sxx=0,sxy=0;
    for (let i=Math.max(0,onset); i<length; i++) {
      const db = 10*Math.log10(cumulative[i]/energy);
      if (db<bottom) break;
      if (db>top) continue;
      const sec = i/sampleRate;
      n++;
      sx+=sec; sy+=db; sxx+=sec*sec; sxy+=sec*db;
    }
    const slope = (n*sxy-sx*sy)/(n*sxx-sx*sx);
    return Number.isFinite(slope) && slope<0 ? -60/slope : null;
  }
  const late = cumulative[Math.max(0,onset)+Math.round(.08*sampleRate)] ?? 0;
  return { rt60Sec:decay(-5,-25), edtSec:decay(0,-10), earlyToLateDb:10*Math.log10((energy-late)/late),
    durationSec:length/sampleRate, peakDbfs:20*Math.log10(peak) };
}
