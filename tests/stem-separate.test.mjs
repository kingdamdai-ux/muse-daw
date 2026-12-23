import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { encodeWav } from '../src/audio/render-engine.js';
import { separateAudioStems } from '../src/audio/dsp/stem-separate.js';

async function fixture(t, pcm){
  const dir = await mkdtemp(join(tmpdir(), 'muse-yin-'));
  const path = join(dir, 'input.wav'), store = new SessionStore();
  t.after(async () => { await store.dispose(); await rm(dir, { recursive: true, force: true }); });
  const wav = encodeWav({ length: pcm.length, numberOfChannels: 2, sampleRate: 48000, getChannelData: () => pcm });
  await writeFile(path, new Uint8Array(await wav.arrayBuffer()));
  const call = createToolHandler(store, {});
  return { store, call, session: store.session, path };
}

const tone = (i,hz)=>Math.sin(2*Math.PI*i*hz/48000);
const mix = [1,-1].map(side=>Float32Array.from({length:48073},(_,i)=>
  .16*tone(i,55)+.13*tone(i,880)+side*.06*(tone(i,440)+tone(i,554)+tone(i,659))+(i%12000===0?.55:0)));
const power = (samples,hz)=>Math.abs(samples.reduce((s,x,i)=>s+x*tone(i,hz),0));

for (const mode of ['2stem_hpss','3stem','4stem_spatial']){
  test('STFT reconstruction '+mode,t=>{
    const { stems } = separateAudioStems(mix,48000,{mode});
    assert.ok(Math.abs(stems.reduce((s,v)=>s+v.energySharePct,0)-100)<1e-6);
    let signal = 0, noise = 0;
    mix.forEach((channel,c)=>channel.forEach((x,i)=>{
      signal += x*x;
      noise += (x-stems.reduce((a,s)=>a+s.channels[c][i],0))**2;
    }));
    const snr = 10*Math.log10(signal/noise);
    t.diagnostic('SNR '+snr);
    assert.ok(snr>=45);
    for (const { key, channels:[x] } of stems){
      if (key==='bass') assert.ok(power(x,55)>.8*power(mix[0],55));
      if (key==='lead') assert.ok(power(x,880)>.8*power(mix[0],880) && power(x,440)<.1*power(mix[0],440));
      if (key==='drums') assert.ok(x[12000]>.35);
    }
  });
}

test('Separation preview and atomic placement',async t=>{
  const {session,call,path} = await fixture(t,mix[0]);
  const before = session.getProject();
  const preview = await call('audio_separate_stems',{path,dryRun:true});
  assert.equal(preview.stems.length,3);
  assert.ok(!('channels' in preview.stems[0]));
  assert.equal(session.undo(),false);
  assert.deepEqual(session.getProject(),before);
  session.configureTrack({action:'add',trackId:'original'});
  const source = session.getProject();
  const {stems} = await call('audio_separate_stems',{path,muteSourceTrackId:'original'});
  const doc = session.getProject();
  assert.equal(doc.tracks.filter(t=>t.kind==='audio').length,3);
  assert.ok(doc.tracks.find(t=>t.id==='original').channel.mute);
  for (const stem of stems) assert.match(doc.assets[stem.assetId].uri,/^muse-asset:\/\/[a-f0-9]{64}\.wav$/);
  session.undo();
  assert.deepEqual(session.getProject(),source);
});
