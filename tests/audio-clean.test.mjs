import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cleanAudioChannels } from '../src/audio/dsp/audio-clean.js';
import { encodeWav } from '../src/audio/render-engine.js';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';

test('Restoration removes DC, repairs clipping and clicks, reduces hiss and trims', async t => {
  const rate = 48000;
  let seed = 18;
  const x = Float32Array.from({ length: rate*2 }, (_, i) => {
    seed = (Math.imul(seed,1664525)+1013904223)>>>0;
    const noise = .022*(seed/2**31-1);
    const active = i >= 12000 && i < 81600;
    const signal = active ? .54*Math.sin(i*.106) + .12*Math.sin(i*.047) : 0;
    if (i >= 43000 && i < 44000) return Math.min(.99,.08+1.04*Math.sin(i*.12));
    return .08 + signal + noise + ([24000,38000,62000].includes(i) ? .37 : 0);
  });
  const dir = await mkdtemp(join(tmpdir(),'muse-clean-')), path = join(dir,'take.wav');
  const store = new SessionStore(), call = createToolHandler(store,{});
  t.after(async () => { await store.dispose(); await rm(dir,{ recursive:true,force:true }); });
  const wav = encodeWav({ sampleRate:rate, length:x.length, numberOfChannels:2,getChannelData:()=>x },'pcm24');
  await writeFile(path,new Uint8Array(await wav.arrayBuffer()));
  const options = { path, declip:true, declick:true, denoiseDb:18, noiseProfileSec:[0,.2], trimSilenceDb:-45 };
  const before = store.session.getProject();
  const preview = await call('audio_clean',{ ...options, dryRun:true });
  assert.deepEqual(store.session.getProject(),before);
  assert.equal(store.session.undo(),false);
  assert.ok(preview.dcOffsetDbAfter < -80);
  assert.ok(preview.clippedSamplesRepaired > 0 && preview.clicksRepaired >= 3);
  assert.ok(preview.noiseFloorDbfsBefore - preview.noiseFloorDbfsAfter >= 12,JSON.stringify(preview));
  assert.ok(preview.trimmedLeadSec > .15 && preview.trimmedTailSec > .15,JSON.stringify(preview));
  const result = await call('audio_clean',{ ...options, trackId:'restored' });
  const placed = store.session.getProject();
  assert.match(placed.assets[result.assetId].uri,/^muse-asset:\/\/[a-f0-9]{64}\.wav$/);
  await call('audio_clean',{ trackId:'restored',clipId:result.clipId,highpassHz:60 });
  assert.equal(store.session.getProject().tracks.find(t=>t.id==='restored').clips[0].id,result.clipId);
  store.session.undo();
  assert.deepEqual(store.session.getProject(),placed);
  store.session.undo();
  assert.deepEqual(store.session.getProject(),before);
});

test('Zero phase high pass suppresses rumble and rejects invalid bounds', () => {
  const rate = 48000, tone = (i,hz)=>Math.sin(2*Math.PI*i*hz/rate);
  const x = Float32Array.from({length:rate},(_,i)=>.3*tone(i,20)+.2*tone(i,1000));
  const { channels:[y] } = cleanAudioChannels([x],rate,{highpassHz:90});
  const amplitude = hz => Math.abs(y.slice(12000,36000).reduce((s,v,i)=>s+v*tone(i+12000,hz),0))/12000;
  assert.ok(amplitude(20)<.002);
  assert.ok(Math.abs(amplitude(1000)-.2)<.001);
  assert.throws(()=>cleanAudioChannels([x],rate,{highpassHz:10}),RangeError);
});
