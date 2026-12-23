import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { voiceChordProgression } from '../src/core/harmony.js';

async function setup(){
  const store = new SessionStore(), call = createToolHandler(store,{});
  await call('arrangement_set_structure',{totalBars:5,initialKey:{root:0,scale:'major'},
    modulations:[{bar:3,root:4,scale:'minor'},{bar:4,root:7,scale:'lydian'}],
    timeSignatures:[{bar:3,numerator:3,denominator:4},{bar:4,numerator:7,denominator:8}]});
  for (const trackId of ['lead','twin']) await call('track_configure',{trackId,action:'add'});
  const notes = [60,62,65,67].map((pitch,i)=>({pitch,tick:i*960,duration:720,velocity:100}));
  await call('clip_write',{trackId:'lead',startBar:1,endBar:1,notes});
  return { call, session:store.session, read:(trackId='lead')=>store.session.readClipNotes({trackId,startBar:1,endBar:5}).notes };
}

test('Diatonic twin follows destination modulation and one undo',async()=>{
  const {call,session,read} = await setup();
  const before = session.getProject();
  await call('clip_transform',{trackId:'lead',targetTrackId:'twin',startBar:1,endBar:1,targetStartBar:1,repeatCount:5,diatonicSteps:2});
  assert.equal(read('twin')[0].pitch,64);
  assert.equal((await call('harmony_analyze',{trackIds:['twin']})).findings.filter(f=>['avoid_b9','out_of_scale'].includes(f.kind)).length,0);
  session.undo();
  assert.deepEqual(session.getProject(),before);
});

test('Retrograde is involutive, inversion, diminution and doubling',async()=>{
  const {call,read} = await setup(), before = read();
  const transform = args=>call('clip_transform',{trackId:'lead',startBar:1,endBar:1,...args});
  await transform({retrograde:true});
  assert.equal(read()[0].tick,240);
  await transform({retrograde:true});
  assert.deepEqual(read(),before);
  await transform({invert:true,invertPivotMidi:64,timeScale:.5,octaveDoubling:1});
  assert.deepEqual(read().slice(0,2).map(n=>n.pitch),[68,80]);
  assert.equal(read()[2].tick,480);
  assert.equal(read()[1].duration,360);
  assert.equal(read()[1].velocity,82);
});

test('Motif variations cross meters, pedal accents and orchestral ranges',async()=>{
  const {call,read} = await setup();
  const generate = args=>call('clip_generate',{trackId:'twin',startBar:2,endBar:5,...args});
  for (const variation of ['sequence','call_response','embellish']){
    await generate({pattern:'motif_develop',referenceTrackId:'lead',variation});
    assert.equal(read('twin').length,variation==='embellish'?24:16);
    assert.equal((await call('harmony_analyze',{trackIds:['twin']})).findings.filter(f=>['avoid_b9','out_of_scale'].includes(f.kind)).length,0);
  }
  await generate({pattern:'ostinato',articulation:'staccato'});
  assert.equal(read('twin').length,42);
  assert.ok(read('twin')[0].velocity>read('twin')[1].velocity);
  const chord = [{root:0,quality:'maj7'}];
  const [wide] = voiceChordProgression(chord,{voicing:'spread'});
  assert.ok(wide.at(-1)-wide[0]>=24);
  const [stack] = voiceChordProgression(chord,{voicing:'quartal'});
  assert.ok(stack.slice(1).every((p,i)=>[5,6].includes(p-stack[i])));
});
