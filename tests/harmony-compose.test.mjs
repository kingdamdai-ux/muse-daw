import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { keyAtTick, parseChordIntervals, scalePitchClasses, voiceChordProgression } from '../src/core/harmony.js';

test('modal scales, tensions, inversion and slash bass', () => {
  for (const name of 'major minor dominant7 major7 minor7 diminished maj m min 7 dom7 maj7 M7 m7 min7 m9 maj9 9 11 m11 13 add9 madd9 6 m6 sus2 sus4 7sus4 dim dim7 m7b5 aug 7b9 7#9 5'.split(' ')){
    assert.equal(parseChordIntervals(name)[0], 0);
  }
  assert.throws(() => parseChordIntervals('unknown'), /Unknown/);
  assert.ok(scalePitchClasses(6, 'dorian').has(3));
  assert.ok(scalePitchClasses(0, 'lydian').has(6));
  assert.ok(scalePitchClasses(0, 'harmonic_minor').has(11));
  const progression = [0, 7, 0].map(root => ({ root, quality: 'maj7' }));
  const voices = voiceChordProgression(progression, { voicing: 'drop2' });
  assert.ok(voices[1].reduce((s, n, i) => s + Math.abs(n - voices[0][i]), 0) < 7 * 4);
  assert.equal(voiceChordProgression([{ root: 2, quality: 'maj9', bass: 6 }])[0][0] % 12, 6);
});

test('four generated parts follow 4/4, 5/4, 6/8 and modulation in one batch with read-only diagnostics', async () => {
  const store = new SessionStore(), call = createToolHandler(store, {});
  await call('arrangement_set_structure', { totalBars: 3, initialKey: { root: 6, scale: 'dorian' },
    modulations: [{ bar: 3, root: 4, scale: 'major' }],
    timeSignatures: [{ bar: 2, numerator: 5, denominator: 4 }, { bar: 3, numerator: 6, denominator: 8 }],
    chords: [{ tick: 0, duration: 3840, root: 6, quality: 'm9' },
      { tick: 3840, duration: 4800, root: 1, quality: '7b9' }, { tick: 8640, duration: 2880, root: 4, quality: 'maj7' }] });
  const operations = [];
  for (const pattern of ['chords', 'bassline', 'arpeggio', 'drums']){
    const { trackId } = await call('track_configure', { action: 'add', name: pattern,
      instrument: { patchId: pattern === 'drums' ? 'sfz-acoustic-kit' : 'basic-sine' } });
    operations.push({ tool: 'clip_generate', arguments: { trackId, startBar: 1, endBar: 3, pattern, sustainPedal: true } });
  }
  const original = store.session.getProject();
  assert.equal(keyAtTick(original, 8640).scale, 'major');
  await call('project_batch_edit', { operations });
  const doc = store.session.getProject();
  for (const { clips: [clip] } of doc.tracks){
    assert.equal(clip.durationTicks, 11520);
    assert.ok(clip.notes.some(n => n.tick >= 8640));
    assert.ok(clip.notes.every(n => Number.isInteger(n.tick) && n.tick + n.duration <= 11520));
  }
  assert.deepEqual(doc.tracks[0].clips[0].controllers.cc64.points.map(p => p.tick), [0,3839,3840,8639,8640,11519]);
  const report = await call('harmony_analyze');
  assert.equal(report.tracks.length, 3);
  assert.deepEqual(report.findings.filter(f => f.kind === 'avoid_b9'), []);
  assert.deepEqual(store.session.getProject(), doc);
  await call('clip_write', { trackId: doc.tracks[0].id, startBar: 3, endBar: 3,
    notes: [{ tick: 9120, pitch: 65, duration: 480, velocity: 85 }] });
  const { findings } = await call('harmony_analyze', { startBar: 3 });
  assert.deepEqual(findings.filter(f => f.pitch === 65).map(f => [f.bar, f.beat, f.kind]),
    [[3, 2, 'avoid_b9'], [3, 2, 'out_of_scale']]);
  store.session.undo();
  store.session.undo();
  assert.deepEqual(store.session.getProject(), original);
});

test('seeded lead and response share a diatonic scale and avoid short ninths', async () => {
  const store = new SessionStore(), call = createToolHandler(store, {});
  await call('arrangement_set_structure', { totalBars: 4, initialKey: { root: 0, scale: 'major' } });
  for (const trackId of ['lead', 'answer']) await call('track_configure', { action: 'add', trackId });
  const generate = async seed => {
    await call('clip_generate', { trackId: 'lead', startBar: 1, endBar: 4, pattern: 'melody', seed });
    return store.session.getProject().tracks[0].clips.flatMap(c => c.notes);
  };
  const first = await generate(3);
  assert.notDeepEqual(await generate(5), first);
  assert.deepEqual(await generate(3), first);
  const params = { trackId: 'answer', startBar: 1, endBar: 4, pattern: 'countermelody' };
  await assert.rejects(call('clip_generate', params), /referenceTrackId/);
  await call('clip_generate', { ...params, referenceTrackId: 'lead' });
  const response = store.session.getProject().tracks[1].clips.flatMap(c => c.notes);
  assert.ok(response.length && response.every(n => !first.some(a => a.tick === n.tick)));
  const report = await call('harmony_analyze', {});
  assert.ok(report.tracks.every(t => t.inScaleRatio === 1));
  assert.ok(!report.findings.some(f => f.kind === 'avoid_b9'));
});
