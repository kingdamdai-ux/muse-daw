import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { encodeWav } from '../src/audio/render-engine.js';
import { detectAudioTempo } from '../src/audio/analysis/tempo.js';

async function fixture(t, pcm){
  const dir = await mkdtemp(join(tmpdir(), 'muse-yin-'));
  const path = join(dir, 'input.wav'), store = new SessionStore();
  t.after(async () => { await store.dispose(); await rm(dir, { recursive: true, force: true }); });
  const wav = encodeWav({ length: pcm.length, numberOfChannels: 2, sampleRate: 48000, getChannelData: () => pcm });
  await writeFile(path, new Uint8Array(await wav.arrayBuffer()));
  const call = createToolHandler(store, {});
  return { call, session: store.session, path };
}

for (const [target, meter, offset] of [[96,4,0],[128,4,.38],[108,3,.38]]) {
  test('Detect and align ' + target + ' BPM', async t => {
    const pcm = new Float32Array(Math.ceil(48000*(offset+16*60/target)));
    for (let b=0; b<16; b++) for (let i=0; i<6000; i++){
      pcm[Math.round(48000*(offset+b*60/target))+i] = .25*Math.sin(i*.93)*Math.exp(-i/450)
        + (b%meter ? 0 : .7*Math.sin(i*.009)*Math.exp(-i/2100));
    }
    const { call, session, path } = await fixture(t,pcm);
    const before = session.getProject(), args = { path, applyToTransport:true, applyMeter:true, alignClip:{trackId:'loop'} };
    const result = await call('audio_detect_tempo',{...args,dryRun:true});
    assert.deepEqual(await call('audio_detect_tempo',{path}),result);
    assert.ok(Math.abs(result.bpm-target)<=.5,JSON.stringify(result));
    assert.deepEqual(result.meter,[meter,4]);
    assert.ok(Math.abs(result.firstDownbeatSec-offset)<=.025 && result.tempoStability>.9);
    assert.deepEqual(session.getProject(),before);
    assert.equal(session.undo(),false);
    await call('audio_detect_tempo',args);
    const doc = session.getProject(), clip = doc.tracks.find(t=>t.id==='loop').clips[0];
    assert.equal(doc.transport.initialBpm,result.bpm);
    assert.deepEqual(doc.transport.initialTimeSignature,result.meter);
    assert.equal(clip.audioOffsetSec,result.firstDownbeatSec);
    assert.equal(clip.warp,true);
    await call('audio_clip_write',{trackId:'loop',startBar:1,assetId:clip.audioAssetId,autoDetectBpm:true});
    assert.equal(session.getProject().tracks.find(t=>t.id==='loop').clips[0].sourceBpm,result.bpm);
    session.undo();
    session.undo();
    assert.deepEqual(session.getProject(),before);
  });
}

test('Reject invalid tempo inputs',()=>{
  const silent = [new Float32Array(48000)];
  assert.throws(()=>detectAudioTempo(silent,48000,{minBpm:210}),RangeError);
  assert.throws(()=>detectAudioTempo(silent,48000),/Silent/);
  assert.throws(()=>detectAudioTempo(silent,120000),/0.5/);
});
