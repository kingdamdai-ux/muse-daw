import { detectAudioSlices } from './transients.js';
import { mono } from './pitch.js';

function rms(x){
  return Math.sqrt(x.reduce((s,v) => s+v*v, 0) / (x.length || 1));
}

function band(x, rate, low, high){
  const w = 2 * Math.PI * Math.sqrt(low*high) / rate;
  const alpha = Math.sin(w) * (high-low) / (2*Math.sqrt(low*high));
  let a = 0, b = 0, sum = 0;
  for (let i = 0; i < x.length; i++){
    const y = (alpha*(x[i] - (x[i-2] ?? 0)) + 2*Math.cos(w)*a - (1-alpha)*b) / (1+alpha);
    sum += y*y;
    b = a;
    a = y;
  }
  return Math.sqrt(sum/x.length);
}

export function transcribeDrumsToMidi(channels, sampleRate, { sensitivity = 0.55, minSliceMs = 45, maxHits = 256 } = {}){
  const x = mono(channels), pieceCounts = {};
  const hits = detectAudioSlices(channels, sampleRate, { sensitivity, minSliceMs, maxSlices: maxHits }).map(s => {
    const end = Math.min(s.endFrame, s.startFrame + Math.round(0.16*sampleRate));
    const attack = x.subarray(s.startFrame, Math.min(end, s.startFrame + Math.round(0.045*sampleRate)));
    const level = rms(attack), tail = rms(x.subarray(s.startFrame+attack.length,end)) / (level+1e-12);
    const low = band(attack,sampleRate,35,145), mid = band(attack,sampleRate,150,2800);
    const high = band(attack,sampleRate,4500,Math.min(15000,sampleRate*0.48));
    const zcr = attack.reduce((n,v,i) => n + Number(v*attack[i-1]<0), 0)/attack.length;
    let hit;
    if (low > mid*1.25 && low > high*2.5) hit = [36,'kick'];
    else if (high > low*2 && high >= mid*0.85 && zcr > 0.14){
      hit = tail <= 0.28 ? [42,'closed-hihat'] : mid > high*0.65 && level > 0.25 ? [49,'crash'] : [46,'open-hihat'];
    } else if (zcr < 0.085 && high < (low+mid)*0.12) hit = low > mid*0.55 ? [45,'low-tom'] : [50,'high-tom'];
    else hit = tail < 0.05 && zcr > 0.15 ? [37,'sidestick'] : [38,'snare'];
    const [pitch,piece] = hit;
    pieceCounts[piece] = (pieceCounts[piece] ?? 0)+1;
    return { startSec: s.startSec, durationSec: s.endSec-s.startSec, pitch, piece,
      velocity: Math.max(1,Math.min(127,Math.round(127 + 40*Math.log10(level)))),
      confidence: Math.max(low,mid,high)/(low+mid+high+1e-12) };
  });
  return { hits, pieceCounts };
}
