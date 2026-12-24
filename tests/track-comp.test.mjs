import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { toolSchemas, clapToolSchemas } from '../mcp/tools/schemas.mjs';

test('three MIDI takes crop sustained notes and restore and release pedals atomically', async () => {
  assert.deepEqual([toolSchemas.length, clapToolSchemas.length], [35, 27]);
  const store = new SessionStore(), s = store.session;
  s.setArrangementStructure({ totalBars: 3 });
  const segments = [1,2,3].map(bar => {
    const trackId = 'take-' + bar;
    s.configureTrack({ action: 'add', trackId });
    s.writeClipNotes({ trackId, startBar: 1, endBar: 3, notes: [{ tick: 0, pitch: 60 + bar, velocity: 90, duration: 11520 }],
      controllers: { cc64: [{ tick: 0, value: 127 }] } });
    return { sourceTrackId: trackId, startBar: bar, endBar: bar };
  });
  const old = s.getProject();
  assert.throws(() => s.compTrack({ segments: segments.slice().reverse() }), /overlapping/);
  await createToolHandler(store, {})('track_comp', { segments, muteSources: true });
  const doc = s.getProject(), clips = doc.tracks.at(-1).clips;
  assert.ok(doc.tracks.slice(0, 3).every(t => t.channel.mute));
  assert.deepEqual(clips.map(c => c.notes[0].pitch), [61,62,63]);
  for (const c of clips){
    assert.equal(c.notes[0].duration, 3840);
    assert.deepEqual(c.controllers.cc64.points, [{ tick: 0, value: 127 }, { tick: 3839, value: 0 }]);
  }
  s.undo();
  assert.deepEqual(s.getProject(), old);
});
