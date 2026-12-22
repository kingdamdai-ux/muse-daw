import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectSession } from '../src/core/commands.js';
import { generateAutomationPoints } from '../src/core/automation.js';
import { migrateV1ToV2, migrateV2ToV1 } from '../src/core/migrate-v1.js';

test('console routing rejects cycles through parent keys, duplicate sends and Aux outputs', () => {
  const s = new ProjectSession();
  s.configureBus({ busId: 'room',kind: 'aux',inserts: [{ id:'echo',type:'stereo-delay',enabled:true }] });
  const send = { busId: 'room', gainDb: -10 };
  s.configureBus({ busId: 'master-drums', sends: [send] });
  s.configureBus({ busId: 'core', outputBusId: 'master-drums' });
  s.configureTrack({ action: 'add', trackId: 'kick', outputBusId: 'core' });
  assert.throws(() => s.configureBus({ busId: 'master-drums', outputBusId: 'core' }),/Circular bus/);
  assert.throws(() => s.configureBus({ busId: 'room', outputBusId: 'core' }),/Aux/);
  assert.throws(() => s.configureBus({ busId: 'core', sends: [send,send] }),/duplicate/);
  assert.throws(() => s.setChannelStrip({ trackId: 'kick', inserts: [
    { type:'vca-compressor',id:'duck',enabled:true,sidechainSourceId:'master-drums' }] }),/Circular FX/);
  const legacy = migrateV2ToV1(s.getProject());
  assert.equal(legacy.folders[1].parentFolderId,1);
  const doc = migrateV1ToV2(legacy);
  assert.equal(doc.buses[1].outputBusId,doc.buses[0].id);
  assert.deepEqual(doc.buses[0].sends,[send]);
});

test('beat phase crosses meter boundaries and explicit automation overrides generated points', () => {
  const s = new ProjectSession();
  s.setArrangementStructure({ totalBars: 4, timeSignatures: [{ bar: 3, numerator: 7, denominator: 8 }] });
  const generator = { startBar:1, endBar:4, shape:'sine', minValue:-0.8,maxValue:0.8 };
  const trackId = s.configureTrack({ action:'add' });
  s.writeAutomation({ targetId:trackId,param:'pan',generator,points:[{bar:3,beat:1,value:0.7}] });
  const points = s.getProject().tracks[0].automation.pan.points;
  assert.equal(points.find(p => p.tick === 7680).value,0.7);
  assert.equal(points.find(p => p.tick === 7800).value,0.8);
  for (const shape of ['triangle','saw_up','saw_down','square','ramp','exp_rise','exp_fall','s_curve']){
    const list = generateAutomationPoints(s.getProject(),{ ...generator,shape });
    assert.ok(list.every((p,i) => !i || p.tick > list[i-1].tick));
    assert.equal(list.at(-1).tick,14400);
  }
});
