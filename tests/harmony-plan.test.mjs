import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';

test('infer arpeggios, preview, apply key, undo and reharmonize', async () => {
  const store = new SessionStore(), s = store.session, call = createToolHandler(store, {});
  s.setArrangementStructure({ totalBars: 4 });
  const trackId = s.configureTrack({ action: 'add' });
  const notes = [[50,65,69,72],[43,59,62,65],[48,64,67,71],[45,60,64,67]].flatMap((chord,i) =>
    chord.map((pitch,j) => ({ pitch, tick: i*3840+j*960, velocity: 110, duration: j ? 960 : 3840 })));
  s.writeClipNotes({ trackId, startBar: 1, endBar: 4, notes });
  const old = s.getProject();
  const args = { mode: 'infer_midi', applyKey: true };
  const preview = await call('harmony_plan', { ...args, dryRun: true });
  assert.deepEqual(s.getProject(), old);
  assert.deepEqual(await call('harmony_plan', args), preview);
  assert.deepEqual(preview.chords.map(c => [c.root,c.quality]), [[2,'m7'],[7,'7'],[0,'maj7'],[9,'m7']]);
  assert.ok([0,9].includes(preview.detectedKey.root), JSON.stringify(preview.detectedKey));
  s.undo();
  assert.deepEqual(s.getProject(), old);
  await call('harmony_plan', { mode: 'generate', style: 'royal_road', extensionLevel: 'extended', secondaryDominants: true, tritoneSub: true });
  for (const pattern of ['chords','bassline','melody']) await call('clip_generate', { trackId, pattern, startBar: 1, endBar: 4 });
  await call('harmony_analyze', {});
});
