import test from 'node:test';
import assert from 'node:assert/strict';
import { synthesizeImpulseResponse, measureImpulseResponse } from '../src/audio/dsp/ir-synth.js';
import { createStereoFlanger } from '../src/audio/dsp/stereo-flanger.js';
import { createShimmerReverb } from '../src/audio/dsp/shimmer-reverb.js';
import { normalizeEffectParams } from '../src/core/effect-params.js';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';

test('Five impulse spaces are deterministic, DC corrected and track the decay control',()=>{
  for (const space of ['hall','plate','chamber','cathedral','spring']) {
    const options = {sampleRate:16000,space,decaySec:.8,seed:4};
    const a = synthesizeImpulseResponse(options);
    assert.deepEqual(a,synthesizeImpulseResponse(options));
    const short = measureImpulseResponse(a,16000);
    const long = measureImpulseResponse(synthesizeImpulseResponse({...options,decaySec:3.2}),16000);
    assert.ok(Math.abs(short.peakDbfs+1)<1e-5);
    assert.ok(Math.abs(short.rt60Sec-.8)<.32 && Math.abs(long.rt60Sec-3.2)<1,JSON.stringify({short,long}));
    for (const x of a) assert.ok(Math.abs(x.reduce((sum,v)=>sum+v,0)/x.length)<1e-8);
  }
});

test('Flanger spreads stereo and both worklets bypass exactly',()=>{
  const input = Float32Array.from({length:24000},(_,i)=>.4*Math.sin(i*i*.014));
  for (const [type,create] of [['stereo-flanger',createStereoFlanger],['shimmer-reverb',createShimmerReverb]]) {
    const output = [input.slice(),input.slice()];
    create(48000,normalizeEffectParams(type,{mixPct:0}))([input,input],output);
    assert.deepEqual(output,[input,input]);
  }
  for (const feedbackPct of [-90,90]) {
    const output = [input.slice(),input.slice()];
    createStereoFlanger(48000,normalizeEffectParams('stereo-flanger',{feedbackPct}))([input,input],output);
    assert.notDeepEqual(output[0],output[1]);
    assert.ok(output.every(x=>x.every(Number.isFinite)));
  }
});

test('Shimmer adds upper-octave content in the tail',()=>{
  const rate=48000, x=Float32Array.from({length:rate},(_,i)=>i<9600?.35*Math.sin(2*Math.PI*440*i/rate):0);
  const measure = (shimmerPct,hz)=>{
    const y=new Float32Array(x.length);
    createShimmerReverb(rate,normalizeEffectParams('shimmer-reverb',{shimmerPct}))([x],[y]);
    let re=0, im=0;
    for (let i=15000; i<30000; i++) {
      re+=y[i]*Math.cos(2*Math.PI*hz*i/rate); im+=y[i]*Math.sin(2*Math.PI*hz*i/rate);
    }
    return Math.hypot(re,im);
  };
  assert.ok(measure(65,880)>5*measure(0,880));
  assert.ok(measure(65,1760)>2*measure(0,1760));
});

test('IR preview leaves history untouched and apply registers an undoable portable asset',async t=>{
  const store = new SessionStore(), call = createToolHandler(store,{});
  t.after(()=>store.dispose());
  const before = store.session.getProject();
  const options = {space:'cathedral',decaySec:.8,busId:'cathedral-ir'};
  const preview = await call('ir_configure',{...options,dryRun:true});
  assert.equal(preview.channels,2);
  assert.equal(store.session.undo(),false);
  assert.deepEqual(store.session.getProject(),before);
  const {assetId,busId} = await call('ir_configure',options);
  const doc = store.session.getProject();
  assert.equal(doc.assets[assetId].kind,'audio-ir');
  assert.match(doc.assets[assetId].uri,/^muse-asset:\/\/[\da-f]{64}\.wav$/);
  assert.equal(doc.buses.find(b=>b.id===busId).inserts[0].assetId,assetId);
  assert.equal(store.audioPaths(doc).size,1);
  assert.ok(store.session.undo());
  assert.deepEqual(store.session.getProject(),before);
});
