import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shiftAudioFormants } from '../src/audio/dsp/formant.js';
import { yin } from '../src/audio/analysis/pitch.js';
import { encodeWav } from '../src/audio/render-engine.js';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';

const rate = 48000;
test('Formant envelope moves while the pitch and duration remain fixed',()=>{
  const x = new Float32Array(rate);
  for (let h=1; h<=20; h++) {
    const magnitude = .12*Math.exp(-(((h*220-1250)/650)**2) / 2) + .08/h;
    for (let i=0; i<x.length; i++) x[i] += magnitude*Math.sin(2*Math.PI*h*220*i/rate);
  }
  const energy = (signal,start,end) => {
    let total = 0;
    for (let h=start; h<=end; h++) {
      let re=0, im=0;
      for (let i=12000; i<36000; i++) {
        re += signal[i]*Math.cos(2*Math.PI*h*220*i/rate);
        im += signal[i]*Math.sin(2*Math.PI*h*220*i/rate);
      }
      total += re*re+im*im;
    }
    return total;
  };
  const ratio = y=>energy(y,6,14)/energy(y,1,5);
  const [up] = shiftAudioFormants([x],rate,{formantCents:500});
  const [down] = shiftAudioFormants([x],rate,{formantCents:-500});
  assert.ok(ratio(up)>ratio(x)*1.2 && ratio(down)<ratio(x)*.8);
  for (const y of [up,down]) {
    assert.equal(y.length,x.length);
    assert.ok(Math.abs(yin(y.subarray(24000,26000),rate,40,600,.2,new Float64Array(602))-57)<.05);
  }
});

test('Diatonic harmonizer changes pitch targets at modulation and writes one undoable batch',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'muse-harmonize-')), path = join(dir,'test.wav');
  const store = new SessionStore(), call = createToolHandler(store,{});
  t.after(async()=>{ await store.dispose(); await rm(dir,{recursive:true,force:true}); });
  const x = Float32Array.from({length:rate*4},(_,i)=>.35*Math.sin(2*Math.PI*261.625565*i/rate));
  const wav = encodeWav({ sampleRate:rate, length:x.length, numberOfChannels:1,getChannelData:()=>x },'pcm24');
  await writeFile(path,new Uint8Array(await wav.arrayBuffer()));
  await call('arrangement_set_structure',{totalBars:2,initialKey:{root:0,scale:'minor'},
    modulations:[{bar:2,root:3,scale:'lydian'}]});
  const before = store.session.getProject(), opts = {path,voicing:'triad'};
  const preview = await call('audio_harmonize',{...opts,dryRun:true});
  assert.equal(preview.voiceCount,2);
  assert.ok(preview.voicedFrameCount>300);
  assert.deepEqual(store.session.getProject(),before);
  const result = await call('audio_harmonize',opts);
  const doc = store.session.getProject();
  for (const {trackId,assetId,meanTargetMidi} of result.tracks) {
    assert.ok(doc.tracks.some(t=>t.id===trackId && t.role==='vocal'));
    assert.match(doc.assets[assetId].uri,/^muse-asset:\/\//);
    const { notes } = await call('audio_to_midi',{assetId,dryRun:true,sourceBpm:120});
    assert.ok(notes.some(n=>Math.abs(n.pitch-meanTargetMidi)<=2));
  }
  store.session.undo();
  assert.deepEqual(store.session.getProject(),before);
});
