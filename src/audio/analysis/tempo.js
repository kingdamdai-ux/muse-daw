import { mono } from './pitch.js';

function noveltyCurves(samples, rate, hop){
  const n = Math.ceil(samples.length / hop);
  const flux = new Float64Array(n), low = new Float64Array(n);
  // Adjacent differences of low-pass outputs form three band signals.
  const poles = [35,160,2500,Math.min(12000,rate*.45)].map(f => 1-Math.exp(-2*Math.PI*f/rate));
  const state = [0,0,0,0], last = [0,0,0], weight = [1.35,1,.75];
  for (let t=0; t<n; t++){
    const energy = [0,0,0];
    for (let i=t*hop; i<Math.min(samples.length,(t+1)*hop); i++){
      for (let j=0; j<4; j++) state[j] += poles[j]*(samples[i]-state[j]);
      for (let j=0; j<3; j++) energy[j] += (state[j+1]-state[j])**2;
    }
    for (let j=0; j<3; j++){
      const value = Math.log1p(1000*energy[j]/hop);
      flux[t] += weight[j]*Math.max(0,value-last[j]);
      last[j] = value;
      if (!j) low[t] = flux[t];
    }
  }
  for (const curve of [flux,low]){
    const prefix = new Float64Array(n+1);
    let peak = 0;
    for (let i=0; i<n; i++) prefix[i+1] = prefix[i]+curve[i];
    for (let i=0; i<n; i++){
      const a = Math.max(0,i-10), b = Math.min(n,i+11);
      curve[i] = Math.max(0,curve[i]-(prefix[b]-prefix[a])/(b-a));
      peak = Math.max(peak,curve[i]);
    }
    if (peak) for (let i=0; i<n; i++) curve[i] /= peak;
  }
  return { flux, low };
}

function periodEstimate(x,fps,minBpm,maxBpm,preferredBpm){
  const min = Math.max(2,Math.floor(60*fps/maxBpm)), max = Math.ceil(60*fps/minBpm);
  const r = new Float64Array(max+2);
  let energy = 0;
  for (const v of x) energy += v*v;
  if (!energy) throw new Error('Silent input');
  for (let l=min-1; l<=max+1; l++){
    let sum = 0;
    for (let i=l; i<x.length; i++) sum += x[i]*x[i-l];
    r[l] = sum/energy;
  }
  const at = l => l>=min && l<=max ? r[l] : 0;
  let best = 0, lag;
  for (let l=min; l<=max; l++){
    const comb = r[l]+.5*at(2*l)+.35*Math.max(at(l>>1),at(Math.ceil(l/2)))+.2*at(3*l);
    const score = comb*Math.exp(-.5*Math.log2(60*fps/l/preferredBpm)**2/.65**2);
    if (score>best){ best = score; lag = l; }
  }
  if (!lag) throw new Error('No repeating beats detected');
  const bend = 2*r[lag]-r[lag-1]-r[lag+1];
  const offset = bend>0 ? Math.max(-.5,Math.min(.5,(r[lag+1]-r[lag-1])/(2*bend))) : 0;
  const bpm = Math.round(100*Math.min(maxBpm,Math.max(minBpm,60*fps/(lag+offset))))/100;
  return { bpm, confidence: Math.min(1,best) };
}

function beatPath(x,period){
  const score = new Float64Array(x.length), prev = new Int32Array(x.length).fill(-1);
  const min = Math.max(1,Math.floor(.65*period)), max = Math.ceil(1.45*period);
  const penalty = Float64Array.from({length:max+1},(_,i)=>18*Math.log(i/period)**2);
  let end = 0;
  for (let t=0; t<x.length; t++){
    for (let d=min; d<=max && d<=t; d++){
      const candidate = score[t-d]-penalty[d];
      if (candidate>score[t]){ score[t] = candidate; prev[t] = t-d; }
    }
    score[t] += x[t];
    if (score[t]>score[end]) end = t;
  }
  const beats = [];
  for (let t=end; t>=0; t=prev[t]) beats.push(t);
  return beats.reverse();
}

function accents(values,count){
  const means = Array.from({length:count},(_,i)=>{
    const group = values.filter((_,j)=>j%count===i);
    return group.reduce((s,v)=>s+v,0)/Math.max(1,group.length);
  });
  const peak = Math.max(...means);
  return { count, phase: means.indexOf(peak), score: peak-means.reduce((a,b)=>a+b)/count };
}

export function detectAudioTempo(channels,sampleRate,{minBpm=60,maxBpm=200,preferredBpm=120}={}){
  if (!(minBpm>=30 && maxBpm<=320 && maxBpm>minBpm && preferredBpm>=30 && preferredBpm<=300 && sampleRate>0))
    throw new RangeError('Invalid BPM range or sample rate');
  const data = mono(channels);
  if (data.length<.5*sampleRate) throw new Error('Tempo detection requires at least 0.5 seconds');
  const hop = Math.max(1,Math.round(sampleRate*.005)), fps = sampleRate/hop;
  const { flux, low } = noveltyCurves(data,sampleRate,hop);
  const { bpm, confidence } = periodEstimate(flux,fps,minBpm,maxBpm,preferredBpm);
  const beats = beatPath(flux,60*fps/bpm);
  const beatsSec = beats.map(t=>t/fps);
  const intervals = beats.slice(1).map((t,i)=>t-beats[i]);
  const mean = intervals.reduce((a,b)=>a+b,0)/intervals.length;
  const cv = Math.sqrt(intervals.reduce((s,d)=>s+(d-mean)**2,0)/intervals.length)/mean;
  const strengths = beats.map(t=>flux[t]+1.4*Math.max(low[t],low[t+1]??0,low[t-1]??0));
  const three = accents(strengths,3), four = accents(strengths,4);
  const {count,phase} = beats.length<4 ? {count:4,phase:0} : three.score>four.score*1.15 ? three : four;
  const downbeatsSec = beatsSec.filter((_,i)=>i%count===phase);
  return { bpm, confidence, halfTimeBpm:Math.round(bpm*50)/100, doubleTimeBpm:Math.round(bpm*200)/100,
    beatsSec, downbeatsSec, meter:[count,4], firstBeatSec:beatsSec[0], firstDownbeatSec:downbeatsSec[0],
    tempoStability:mean ? Math.max(0,1-cv) : 0 };
}
