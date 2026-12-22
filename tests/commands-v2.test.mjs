import test from 'node:test';
import assert from 'node:assert/strict';
import { barBeatToTick, beatsToTicks, ProjectSession } from '../src/core/commands.js';
import { createEmptyProjectV2, validateProjectV2 } from '../src/core/schema-v2.js';

const trackId = 'lead';
const bar2 = { trackId, startBar: 2, endBar: 2 };
const note = { pitch: 64, velocity: 90 };
const musicalNote = { ...note, bar: 2, beat: 2.5, durationBeats: 0.5 };

function makeSession(){
  const session = new ProjectSession(createEmptyProjectV2({ title: 'Test', totalBars: 4 }));
  session.configureTrack({ action: 'add', trackId, instrument: { patchId: 'basic-sine' } });
  return session;
}

test('writes and reads absolute ticks over inclusive bar ranges and replaces overlaps', () => {
  const session = makeSession();
  session.writeClipNotes({
    ...bar2, notes: [musicalNote],
    controllers: { cc1: [{ bar: 2, beat: 2, value: 50 }], cc64: [{ tick: 4000, value: 127 }] },
  });
  assert.deepEqual(session.readClipNotes(bar2), {
    notes: [{ ...note, tick: 5280, duration: 480 }],
    controllers: { cc1: { points: [{ tick: 4800, value: 50 }] }, cc64: { points: [{ tick: 4000, value: 127 }] } },
  });
  assert.equal(session.getProject().tracks[0].clips[0].notes[0].tick, 1440);

  session.writeClipNotes({
    trackId, startBar: 1, endBar: 3, mode: 'merge',
    notes: [
      { ...note, tick: 3700, duration: 400 },
      { ...note, tick: 7680, duration: 120 },
    ],
  });
  assert.deepEqual(session.readClipNotes(bar2).notes.map(({ tick }) => tick), [3700, 5280]);
  session.writeClipNotes({
    ...bar2, notes: [{ ...note, tick: 3840, duration: 120 }],
    controllers: { cc1: { points: [{ tick: 3900, value: 80, interp: 'step' }] }, cc11: [{ tick: 5000, value: 100 }] },
  });
  assert.deepEqual(session.readClipNotes({ trackId, startBar: 1, endBar: 3 }), {
    notes: [{ ...note, tick: 3840, duration: 120 }, { ...note, tick: 7680, duration: 120 }],
    controllers: {
      cc1: { points: [{ tick: 3900, value: 80, interp: 'step' }] },
      cc64: { points: [{ tick: 4000, value: 127 }] },
      cc11: { points: [{ tick: 5000, value: 100 }] },
    },
  });
  assert.throws(() => session.writeClipNotes({ ...bar2, notes: [{ ...note, tick: 7680, duration: 1 }] }), /write range/);
  assert.throws(() => session.readClipNotes({ trackId, startBar: 3, endBar: 2 }), /startBar/);
  validateProjectV2(session.getProject());
});

test('uses the time signature at each bar and produces repeatable humanization', () => {
  const session = makeSession();
  session.setArrangementStructure({
    timeSignatures: [
      { bar: 4, numerator: 3, denominator: 4 },
      { bar: 2, numerator: 6, denominator: 8 },
    ],
  });
  const project = session.getProject();
  assert.equal(barBeatToTick(project, { bar: 2, beat: 2.5 }), 4560);
  assert.equal(barBeatToTick(project, { bar: 4 }), 9600);
  assert.equal(beatsToTicks(project, 0.5, { bar: 2 }), 240);
  assert.throws(() => barBeatToTick(project, { bar: 2, beat: 7 }), /beat/);
  session.writeClipNotes({ ...bar2, notes: [musicalNote] });
  assert.deepEqual(session.readClipNotes(bar2).notes, [{ ...note, tick: 4560, duration: 240 }]);

  const options = { ...bar2, notes: [musicalNote], humanize: { timingTicks: 16, velocityRange: 8, seed: 123 } };
  session.writeClipNotes(options);
  const [humanized] = session.readClipNotes(bar2).notes;
  assert.ok(Math.abs(humanized.tick - 4560) <= 16);
  assert.ok(Math.abs(humanized.velocity - 90) <= 8);
  session.writeClipNotes(options);
  assert.deepEqual(session.readClipNotes(bar2).notes, [humanized]);
});

test('commits each batch as one undo step and preserves undo and redo on failure', () => {
  const session = makeSession();
  const original = session.getProject();
  session.applyBatch([
    { command: 'setArrangementStructure', params: { initialBpm: 125 } },
    { command: 'writeClipNotes', params: { ...bar2, notes: [musicalNote] } },
  ]);
  const edited = session.getProject();
  assert.equal(edited.transport.initialBpm, 125);
  assert.equal(session.undo(), true);
  assert.deepEqual(session.getProject(), original);

  assert.throws(() => session.applyBatch([
    { command: 'writeClipNotes', params: { ...bar2, notes: [musicalNote] } },
    { command: 'setChannelStrip', params: { trackId, pan: 2 } },
  ]), /project\.tracks\[0\]\.channel\.pan/);
  assert.deepEqual(session.getProject(), original);
  assert.equal(session.redo(), true);
  assert.deepEqual(session.getProject(), edited);
  assert.equal(session.undo(), true);
  assert.deepEqual(session.getProject(), original);
  session.setArrangementStructure({ initialBpm: 130 });
  assert.equal(session.redo(), false);
});

test('summarizes bar onsets and pitch bounds without exposing notes or mutable state', () => {
  const session = makeSession();
  session.writeClipNotes({ ...bar2, notes: [musicalNote, { ...musicalNote, pitch: 72, durationBeats: 4 }] });
  const overview = session.getOverview();
  assert.equal(overview.meta.title, 'Test');
  assert.equal(overview.tracks[0].instrument.patchId, 'basic-sine');
  assert.deepEqual(overview.tracks[0].barSummary, [
    { bar: 1, noteCount: 0, minPitch: null, maxPitch: null },
    { bar: 2, noteCount: 2, minPitch: 64, maxPitch: 72 },
    { bar: 3, noteCount: 0, minPitch: null, maxPitch: null },
    { bar: 4, noteCount: 0, minPitch: null, maxPitch: null },
  ]);
  assert.equal(Object.hasOwn(overview.tracks[0], 'clips'), false);
  assert.equal(Object.hasOwn(session.getOverview({ includeBarSummary: false }).tracks[0], 'barSummary'), false);
  overview.tracks[0].instrument.patchId = 'changed';
  assert.equal(session.getProject().tracks[0].instrument.patchId, 'basic-sine');
});

test('configures tracks, routing, mixing and automation for each target type', () => {
  const session = makeSession();
  const busId = session.configureBus({ kind: 'aux', name: 'Reverb' });
  session.configureBus({ busId, gainDb: -3 });
  session.configureTrack({ action: 'update', trackId, outputBusId: busId, role: 'lead' });
  session.setChannelStrip({ trackId, pan: 0.25, sends: [{ busId, gainDb: -12 }] });
  session.setMasterChain({ gainDb: -2, quality: { oversample: '2x' } });

  for (const targetId of [trackId, busId, 'master']){
    session.writeAutomation({
      targetId, param: 'gainDb', points: [{ tick: 960, value: 0 }, { tick: 0, value: -2 }, { tick: 480, value: -4 }],
    });
    session.writeAutomation({
      targetId, param: 'gainDb', clearRange: { startTick: 0, endTick: 480 },
      points: [{ tick: 960, value: -1, interp: 'bezier' }],
    });
  }
  const project = validateProjectV2(session.getProject());
  const [track] = project.tracks;
  const [bus] = project.buses;
  assert.equal(track.outputBusId, busId);
  assert.equal(track.channel.pan, 0.25);
  assert.equal(bus.name, 'Reverb');
  assert.equal(bus.gainDb, -3);
  assert.equal(project.master.quality.oversample, '2x');
  for (const target of [track, bus, project.master]){
    assert.deepEqual(target.automation.gainDb.points, [
      { tick: 480, value: -4 }, { tick: 960, value: -1, interp: 'bezier' },
    ]);
  }
  assert.throws(() => session.writeAutomation({ targetId: 'master', param: 'gainDb', points: [{ tick: -1, value: 0 }] }), /out of range/);
  assert.deepEqual(session.getProject(), project);
  session.configureTrack({ action: 'remove', trackId });
  assert.deepEqual(session.getProject().tracks, []);
});

test('audio clips replace only overlaps, merge, trim at song end and reject nonportable assets atomically', () => {
  const session = makeSession();
  const asset = { kind: 'audio', uri: 'assets/vox.wav', durationSec: 3 };
  const args = { trackId, assetId: 'voice', asset, startBar: 3, beat: 2 };
  assert.throws(() => session.writeAudioClip(args), /audio track/);
  args.trackId = session.configureTrack({ action: 'add', kind: 'audio', name: 'Vox' });
  session.writeAudioClip({ ...args, startBar: 1, durationTicks: 180 });
  session.writeAudioClip({ ...args, gainDb: -8 });
  session.writeAudioClip({ ...args, mode: 'merge' });
  assert.equal(session.getProject().tracks[1].clips.length, 3);
  const result = session.writeAudioClip({ ...args, startBar: 4, beat: 4 });
  assert.equal(result.durationTicks, 960);
  session.writeAudioClip({ ...args, durationBeats: 1, fadeInSec: 0.01 });
  const saved = session.getProject();
  assert.deepEqual(saved.tracks[1].clips.map(c => c.durationTicks), [180, 960, 960]);
  for (const uri of ['C:/music.wav', 'c:\\song.wav', '/tmp/file.wav', '\\\\host\\share', 'file:///C:/file',
    'muse-asset://abc.wav', 'https://example.org/a.wav', '../track.wav']) {
    assert.throws(() => session.writeAudioClip({ ...args, assetId: 'bad', asset: { ...asset, uri } }), /portable/);
  }
  for (const invalid of [{ gainDb: 25 }, { fadeInSec: -1 }, { fadeOutSec: 31 }, { audioOffsetSec: 4 }]) {
    assert.throws(() => session.writeAudioClip({ ...args, ...invalid }));
  }
  assert.deepEqual(session.getProject(), saved);
});

test('audio clips consume twice the source at +1200 cents and validate pan and pitch', () => {
  const session = makeSession();
  const trackId = session.configureTrack({ action: 'add', kind: 'audio', name: 'Tape' });
  const args = { trackId, assetId: 'sample', startBar: 1, audioOffsetSec: 1,
    asset: { kind: 'audio', uri: 'sample.wav', durationSec: 3 } };
  assert.equal(session.writeAudioClip({ ...args, pitchCents: 1200, reverse: true, pan: -0.8 }).durationTicks, 1920);
  assert.equal(session.getProject().tracks[1].clips[0].reverse, true);
  for (const bad of [{ pitchCents: 3000 }, { pan: 2 }]) assert.throws(() => session.writeAudioClip({ ...args, ...bad }));
});

test('warp keeps pitch independent of duration and follows source BPM', () => {
  const session = makeSession();
  const trackId = session.configureTrack({ action: 'add', kind: 'audio' });
  const args = { trackId, assetId: 'warp', asset: { uri: 'sample.wav', kind: 'audio', durationSec: 1 }, startBar: 1 };
  assert.equal(session.writeAudioClip({ ...args, warp: true, pitchCents: 1200 }).durationTicks, 1920);
  session.setArrangementStructure({ initialBpm: 150 });
  assert.equal(session.writeAudioClip({ ...args, sourceBpm: 120 }).durationTicks, 1920);
  for (const invalid of [{ sourceBpm: 120, stretchRatio: 1 }, { stretchRatio: 5 }, { sourceBpm: 20 }]) {
    assert.throws(() => session.writeAudioClip({ ...args, ...invalid }));
  }
});

test('MIDI import round-trips meter, notes and CC then repeats four bars as one undoable transform', async t => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { encodeMidi } = await import('../mcp/tools/midi.mjs');
  const { SessionStore } = await import('../mcp/session-store.mjs');
  const { createToolHandler } = await import('../mcp/tools/index.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'muse-smf-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'test.mid');
  const source = makeSession();
  source.setArrangementStructure({ initialBpm: 120, timeSignatures: [{ bar: 2, numerator: 3, denominator: 4 }] });
  const range = { trackId, startBar: 1, endBar: 4 };
  source.writeClipNotes({ ...range, notes: [{ ...note, tick: 245, duration: 500 }],
    controllers: { cc64: [{ tick: 2, value: 127 }], pitch: [{ tick: 300, value: 8000 }] } });
  await writeFile(path, encodeMidi(source.getProject()));
  const store = new SessionStore();
  const call = createToolHandler(store, {});
  const { trackIds: [id], importedNotes, totalBars } = await call('midi_import', { path, importTransport: true });
  assert.equal(importedNotes, 1);
  assert.equal(totalBars, 4);
  const session = store.session;
  assert.deepEqual(session.readClipNotes({ ...range, trackId: id }), source.readClipNotes(range));
  assert.deepEqual(session.getProject().transport.timeSignatures, source.getProject().transport.timeSignatures);
  session.setArrangementStructure({ totalBars: 12 });
  const before = session.getProject();
  await call('project_batch_edit', { operations: [{ tool: 'clip_transform', arguments: {
    ...range, trackId: id, targetStartBar: 5, repeatCount: 2, transposeSemitones: 5, quantizeGridBeats: 0.25 } }] });
  const copies = session.readClipNotes({ trackId: id, startBar: 5, endBar: 12 });
  assert.deepEqual(copies.notes.map(n => [n.pitch, n.tick]), [[69,12720],[69,24240]]);
  assert.equal(copies.controllers.pitch.points.length, 2);
  session.undo();
  assert.deepEqual(session.getProject(), before);
  await writeFile(path, 'invalid');
  await assert.rejects(call('midi_import', { path }));
  assert.deepEqual(session.getProject(), before);
});

test('bar edits slice MIDI, audio and automation in the original meter with single undo', () => {
  const session = makeSession();
  session.setArrangementStructure({ timeSignatures: [{ bar: 2, numerator: 7, denominator: 8 }],
    modulations: [{ bar: 3, root: 5, scale: 'major' }], sections: [{ id: 's', name: 'S', startBar: 1, endBar: 4 }],
    chords: [{ tick: 3840, root: 0, quality: 'major', duration: 3360 }] });
  session.configureTrack({ action: 'add', kind: 'audio', trackId: 'audio' });
  session.writeAudioClip({ trackId: 'audio', startBar: 1, assetId: 'a', asset: { kind: 'audio', uri: 'assets/a.wav', durationSec: 10 }, durationTicks: 10000 });
  session.writeClipNotes({ trackId, startBar: 1, endBar: 4, notes: [{ ...note, tick: 3800, duration: 300 }] });
  session.writeAutomation({ targetId: 'master', param: 'vol', points: [{ tick: 3900, value: 0.5 }] });
  const original = session.getProject();
  session.editArrangement({ action: 'insert_bars', startBar: 2, barCount: 1 });
  const inserted = session.getProject();
  assert.equal(inserted.harmony.chords[0].tick, 7200);
  assert.equal(inserted.sections[0].endBar, 5);
  assert.equal(inserted.tracks[1].clips[1].startTick, 7200);
  session.editArrangement({ action: 'duplicate_range', startBar: 3, endBar: 3 });
  const copied = session.getProject();
  assert.deepEqual(copied.master.automation.vol.points.map(p => p.tick), [7260, 10620]);
  assert.equal(copied.harmony.modulations[0].bar, 5);
  assert.equal(copied.tracks[0].clips[2].notes[0].duration, 260);
  session.editArrangement({ action: 'delete_bars', startBar: 2, endBar: 3 });
  assert.equal(session.getProject().harmony.chords[0].tick, 3840);
  for (const expected of [copied, inserted, original]) { session.undo(); assert.deepEqual(session.getProject(), expected); }
});

test('Route A and CLAP agree on groove inheritance, overrides and off-grid notes', async () => {
  const { groovePosition } = await import('../src/audio/render-engine.js');
  const { prepareClapRenderV4 } = await import('../mcp/backends/clap-render.mjs');
  const { migrateV2ToV1 } = await import('../src/core/migrate-v1.js');
  const session = makeSession();
  session.setArrangementStructure({ initialBpm: 120, swing: 0.1, groove: { enabled: true, template: 'swing-54', amountPct: 60 } });
  session.writeClipNotes({ trackId, startBar: 1, endBar: 1, notes: [240, 640, 720].map(tick => ({ ...note, tick, duration: 48 })) });
  for (const template of ['swing-54', 'shuffle', 'custom']){
    if (template === 'custom') session.configureTrack({ action: 'update', trackId,
      groove: { enabled: true, template, amountPct: 75, steps: [0, 0.12, -0.05, 0.18] } });
    if (template === 'shuffle') session.configureTrack({ action: 'update', trackId, swing: 0, groove: { enabled: true, template, amountPct: 80 } });
    const project = session.getProject();
    const v1 = migrateV2ToV1(project);
    const events = prepareClapRenderV4({ project }).tracks[0].events.filter(e => e.type === 'on');
    assert.deepEqual(events.map(e => e.frame), [240, 640, 720].map(tick =>
      Math.round(groovePosition({ ...v1, humanize: { enabled: false } }, v1.tracks[0], 64, tick / 80, 0, 48) * 2000)));
    assert.equal(events[1].frame, 16000);
    assert.ok(events[0].frame > 6000);
  }
});
