import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { euclideanPattern } from '../src/core/rhythm.js';

test('Euclidean cycles balance pulse spacing and rotate without changing pulse count',()=>{
  for (const [p,n] of [[3,8],[5,8],[5,16]]) {
    const cycle = euclideanPattern(p,n);
    const hits = cycle.flatMap((v,i)=>v?[i]:[]);
    const gaps = hits.map((v,i)=>(hits[i+1] ?? hits[0]+n)-v);
    assert.equal(hits.length,p);
    assert.ok(Math.max(...gaps)-Math.min(...gaps)<=1);
    assert.deepEqual(euclideanPattern(p,n,2),[...cycle.slice(-2),...cycle.slice(0,-2)]);
  }
  assert.throws(()=>euclideanPattern(9,8),RangeError);
});

test('Rhythm and transition tools produce bounded deterministic edits across meters',async()=>{
  const store = new SessionStore(), call = createToolHandler(store,{});
  await call('arrangement_set_structure',{totalBars:3,timeSignatures:[
    {bar:2,numerator:5,denominator:4},{bar:3,numerator:7,denominator:8}]});
  await call('track_configure',{action:'add',trackId:'kit',kind:'drum',instrument:{patchId:'sfz-acoustic-kit'}});
  await call('track_configure',{action:'add',trackId:'keys'});
  async function generate(trackId,pattern,settings) {
    const args = {trackId,startBar:1,endBar:3};
    await call('clip_generate',{...args,pattern,...settings});
    const {notes,controllers} = await call('clip_read',args);
    assert.ok(notes.length>0);
    assert.ok(notes.every(n=>Number.isInteger(n.tick) && n.tick+n.duration<=12000));
    await call('clip_generate',{...args,pattern,...settings});
    assert.deepEqual((await call('clip_read',args)).notes,notes);
    return {notes,controllers};
  }
  for (const trackId of ['kit','keys']) await generate(trackId,'euclidean',{pulses:5,steps:8,stepBeats:1/3});
  for (const style of ['dnb','trap_halftime','jazz_ride','cinematic_taiko'])
    for (const fillStyle of ['tom_cascade','snare_roll','syncopated_kick','none'])
      await generate('kit','drums',{style,fillStyle,fillEveryBars:1});
  for (const transitionKind of ['snare_buildup','crash_impact','harmonic_pickup','riser_swell']) {
    const {notes,controllers} = await generate(transitionKind==='snare_buildup'?'kit':'keys','transition',{transitionKind});
    if (transitionKind==='riser_swell') {
      assert.equal(notes[0].brightness,.85);
      assert.equal(controllers.cc11.points.at(-1).value,127);
      assert.equal(controllers.cc74.points[0].value,20);
    }
    if (transitionKind==='harmonic_pickup')
      assert.equal((await call('harmony_analyze',{trackIds:['keys']})).findings.length,0);
  }
});
