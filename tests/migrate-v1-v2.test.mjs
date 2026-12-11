import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_TICKS } from '../src/core/constants.js';
import { getV1Extras, isProjectV2, migrateV1ToV2, migrateV2ToV1 } from '../src/core/migrate-v1.js';
import { createEmptyProjectV2, dbToLinear, linearToDb, validateProjectV2 } from '../src/core/schema-v2.js';
import { secondsBetweenTicks } from '../src/core/timeline.js';

const WAV = 'UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==';
const DATA_URL = `data:audio/wav;base64,${WAV}`;
const MIXER = { vol: 1, pan: 0, mute: false, solo: false };

function legacyProject() {
  const parts = ['kick', 'snare', 'hihat', 'clap', 'tom'].map(id => ({
    id, ...MIXER, vol: 0.9, steps: new Array(MAX_TICKS).fill(false),
    fractionalHits: [], velocities: {}, stepSettings: {},
  }));
  parts[0].steps[0] = true;
  parts[2].fractionalHits.push(5.25);
  parts[2].velocities[5.25] = 86;
  parts[2].stepSettings[5.25] = { chance: 65, roll: 3 };
  return {
    stepCount: 37, ticksPerStep: 3, bpm: 120, master: 0.8, swing: 0.2,
    tempoMap: [{ bar: 2, bpm: 124, curve: 'linear' }, { bar: 3, bpm: 138, curve: 'step' }],
    midiTempos: [{ tick: 0, us: 500000 }, { tick: 31.375, us: 550000 }],
    midiMeters: [{ tick: 0, numerator: 4, denominator: 4 }, { tick: 48, numerator: 3, denominator: 4 },
      { tick: 84, numerator: 5, denominator: 8 }],
    harmony: { root: 9, scale: 'minor', progression: 'minor-pop' },
    modulationTrack: { 2: { root: 0, scale: 'major' }, 3: { scale: 'base' } },
    chordTrack: { 1: { root: 9, type: 'minor7' }, 2: { root: 0, type: 'major' } },
    sections: [{ name: 'Intro', startBar: 1, endBar: 2, color: '#8050a0' }],
    folders: [{ id: 7, name: 'Keys', ...MIXER, vol: 0.5, collapsed: true }],
    reverbEnabled: true, reverbPreset: 'room', reverbMix: 0.25,
    delayEnabled: true, delayDivision: 'eighth', delayMix: 0.4, delayTime: 0.25, delayFeedback: 0.3, delayCutoff: 3200,
    quality: { oversample: '2x', saturation: true, warmth: 60, imager: true, width: 23 },
    mastering: { maximizer: { enabled: true, threshold: -5, ceiling: -1, release: 100 } },
    tracks: [
      { type: 'drum', name: 'Beat', ...MIXER, parts, delaySend: 0.3 },
      {
        type: 'synth', name: 'Keys', ...MIXER, vol: 0.65, pan: -0.1, waveform: 'triangle', octave: 0, folderId: 7,
        notes: ['60:3', '64:3', '67:3', '72:48.125'], velocities: { '64:3': 88 },
        noteLengths: { '60:3': 12, '72:48.125': 1.125 },
        reverbSend: 0.2, sidechain: { enabled: true, trigger: 0, depth: 45, release: 125 },
        eq: { enabled: true, bands: [{ type: 'highpass', frequency: 90, q: 0.707, gain: 0 }] },
        inserts: {
          distortion: { enabled: true, drive: 9, tone: 3200 },
          bitcrusher: { enabled: false, bits: 8, reduction: 4 },
          phaser: { enabled: false, rate: 0.5, depth: 70, feedback: 25 },
        },
        midiAutomation: {
          cc1: { interpolation: 'curve', points: [{ tick: 0, value: 19 }, { tick: 31.375, value: 44 }] },
          cc11: { interpolation: 'linear', points: [{ tick: 0, value: 127 }] },
          cc64: { interpolation: 'step', points: [{ tick: 3, value: 127 }, { tick: 15, value: 0 }] },
          pitch: { interpolation: 'linear', points: [{ tick: 0, value: 8192 }, { tick: 9, value: 11200 }] },
        },
        automation: {
          pan: [{ tick: 0, value: -0.2 }, { tick: 12, value: 0.2, interpolation: 'bezier',
            handles: [{ time: 0.15, value: -0.1 }, { time: 0.75, value: 0.4 }] }],
          vol: [{ tick: 0, value: 0.5 }],
        },
        takes: [{ name: 'Take A' }],
      },
      { type: 'bass', name: 'Bass', ...MIXER, notes: { '36:12': 112 }, noteLengths: { '36:12': 2.24 } },
      { type: 'sample', name: 'Vocal', ...MIXER, sample: { name: 'Vocal.wav', data: DATA_URL }, hits: { 9: 102 } },
      {
        type: 'sampler', name: 'Kit', ...MIXER, notes: ['45:15'], keymap: [
          { name: 'Zone 1', low: 33, high: 50, sample: { data: WAV } },
          { name: 'Zone 2', low: 51, high: 75, sample: { data: WAV } },
        ],
      },
    ],
    scenes: [{ name: 'Intro', clips: [] }], lyrics: [{ text: 'Verse' }], comments: ['Mix A'],
    videoMarkers: [{ name: 'Intro', seconds: 1 }], mixSnapshots: [{ name: 'Quiet' }],
  };
}

test('creates an empty project at 960 PPQN and maps the silent gain sentinel', () => {
  const v2 = createEmptyProjectV2({ title: '空の曲', initialBpm: 123.75, totalBars: 2 });
  assert.equal(validateProjectV2(v2), v2);
  assert.ok(isProjectV2(v2));
  assert.ok(!isProjectV2(null));
  assert.deepEqual(v2.transport, { ppqn: 960, initialBpm: 123.75, initialTimeSignature: [4, 4], totalBars: 2 });
  assert.deepEqual(v2.tracks, []);
  assert.equal(linearToDb(0), -120);
  assert.equal(linearToDb(1e-9), -120);
  assert.equal(dbToLinear(-120), 0);
  assert.equal(dbToLinear(linearToDb(0.25)), 0.25);
  const legacy = { bpm: 120, master: 0.8, stepCount: 16, ticksPerStep: 3, tracks: [] };
  assert.deepEqual(migrateV2ToV1(migrateV1ToV2(legacy, { preserveV1Extras: true })), legacy);
  assert.deepEqual(migrateV2ToV1(v2).tracks, []);
});

test('enforces nested JSON schema fields and includes the invalid field path', () => {
  const good = migrateV1ToV2(legacyProject());
  good.meta.createdAt = '2024-02-29T09:00:00+09:00';
  good.assets['track-4-audio'].sha256 = 'a'.repeat(64);
  assert.equal(validateProjectV2(JSON.parse(JSON.stringify(good))).schema, 'muse-daw.project/v2');
  const invalid = [
    [v2 => { delete v2.master; }, /\$\.master.*required/],
    [v2 => { v2.transport.ppqn = 480; }, /transport\.ppqn.*960/],
    [v2 => { v2.transport.initialTimeSignature[1] = 3; }, /initialTimeSignature\[1\]/],
    [v2 => { v2.transport.totalBars = 4097; }, /transport\.totalBars/],
    [v2 => { v2.transport.tempoMap[0].bpm = NaN; }, /tempoMap\[0\]\.bpm/],
    [v2 => { v2.meta.createdAt = '2023-02-29T00:00:00Z'; }, /meta\.createdAt/],
    [v2 => { v2.assets['track-4-audio'].sha256 = 'a'.repeat(63); }, /sha256/],
    [v2 => { v2.tracks[0].instrument.bindings = { native: {} }; }, /instrument\.bindings/],
    [v2 => { v2.master.multiband.bindings = { native: {} }; }, /multiband\.bindings\.native/],
    [v2 => { delete v2.tracks[0].instrument.patchId; }, /instrument\.patchId/],
    [v2 => { v2.tracks[0].instrument.params = { amount: [] }; }, /instrument\.params\.amount/],
    [v2 => { v2.tracks[0].clips[0].notes[0].pitch = 128; }, /notes\[0\]\.pitch/],
    [v2 => { v2.tracks[0].clips[0].notes[0].velocity = 0; }, /notes\[0\]\.velocity/],
    [v2 => { v2.tracks[0].clips[0].notes[0].duration = 1.5; }, /notes\[0\]\.duration/],
    [v2 => { v2.tracks[1].clips[0].controllers.cc64.points[0].interp = 'curve'; }, /cc64\.points\[0\]\.interp/],
    [v2 => { v2.tracks[1].channel.eq.bands[0].freqHz = 19; }, /eq\.bands\[0\]\.freqHz/],
    [v2 => { v2.tracks[1].channel.inserts[0].params.fake = null; }, /inserts\[0\]\.params\.fake/],
    [v2 => { v2.master.maximizer.ceilingDbtp = 0.1; }, /master\.maximizer\.ceilingDbtp/],
  ];
  for (const [mutate, path] of invalid) {
    const v2 = structuredClone(good);
    mutate(v2);
    assert.throws(() => validateProjectV2(v2), path);
  }
});

test('projects V1 musical data and mixer controls into the V2 schema', () => {
  const v1 = legacyProject();
  const v2 = migrateV1ToV2(v1);
  const [beat, keys, bass, vocal, sampler] = v2.tracks;
  assert.equal(v2.transport.totalBars, 3);
  assert.deepEqual(v2.transport.tempoMap, [
    { tick: 0, bpm: 120, curve: 'step' }, { tick: 2510, bpm: 60000000 / 550000, curve: 'step' },
    { tick: 3840, bpm: 124, curve: 'linear' }, { tick: 7680, bpm: 138, curve: 'step' },
  ]);
  assert.deepEqual(v2.transport.timeSignatures, [
    { bar: 1, numerator: 4, denominator: 4 }, { bar: 2, numerator: 3, denominator: 4 },
    { bar: 3, numerator: 5, denominator: 8 },
  ]);
  assert.ok(Math.abs(secondsBetweenTicks(v1, 0, 108) - secondsBetweenTicks(v2, 0, 8640)) < 1e-12);
  assert.deepEqual(v2.harmony.modulations, [{ bar: 2, root: 0, scale: 'major' }, { bar: 3, root: 9, scale: 'minor' }]);
  assert.deepEqual(v2.harmony.chords[0], { tick: 0, duration: 3840, root: 9, quality: 'minor7' });
  assert.deepEqual(v2.sections[0], { id: 'section-1', name: 'Intro', startBar: 1, endBar: 2, color: '#8050a0' });
  assert.equal(beat.kind, 'drum');
  assert.deepEqual(beat.clips[0].notes[1], {
    id: 'track-1-note-2', tick: 420, duration: 240, pitch: 42, velocity: 86, probability: 65, articulation: 'roll:3',
  });
  assert.deepEqual(keys.clips[0].notes.map(({ tick, duration, pitch, velocity }) => [tick, duration, pitch, velocity]), [
    [240, 960, 60, 100], [240, 240, 64, 88], [240, 240, 67, 100], [3850, 90, 72, 100],
  ]);
  assert.deepEqual(keys.clips[0].controllers.cc1.points[1], { tick: 2510, value: 44, interp: 'bezier' });
  assert.equal(keys.clips[0].controllers.pitch.points[1].value, 11200);
  assert.deepEqual(keys.channel.eq.bands[0], { type: 'highpass', freqHz: 90, q: 0.707, gainDb: 0 });
  assert.deepEqual(keys.channel.sidechain, { enabled: true, sourceTrackId: beat.id, depthPct: 45, releaseMs: 125 });
  assert.equal(keys.channel.inserts[0].params.drive, 9);
  assert.deepEqual(keys.automation.gainDb.points[0], { tick: 0, value: linearToDb(0.5), interp: 'linear' });
  assert.equal(keys.instrument.patchId, 'basic-triangle');
  assert.equal(keys.outputBusId, 'group-7');
  assert.equal(v2.buses.find(bus => bus.id === keys.outputBusId).gainDb, linearToDb(0.5));
  assert.equal(v2.buses.find(bus => bus.id === 'aux-reverb').inserts[0].preset, 'room');
  assert.equal(v2.buses.find(bus => bus.id === 'aux-delay').inserts[0].params.division, 'eighth');
  assert.equal(bass.instrument.patchId, 'synth-bass');
  assert.equal(bass.clips[0].notes[0].duration, 179);
  assert.equal(vocal.clips[0].notes[0].tick, 720);
  assert.equal(v2.assets[vocal.instrument.assetId].uri, DATA_URL);
  assert.equal(vocal.clips[0].audioAssetId, vocal.instrument.assetId);
  assert.ok(v2.assets[sampler.instrument.assetId].uri.endsWith(WAV));
  assert.deepEqual(v2.master.quality.imager, { enabled: true, widthPct: 23 });
  assert.equal(v2.master.maximizer.thresholdDb, -5);
});

test('rebuilds a browser V1 save from V2 clips, controllers, routing and audio', () => {
  const v2 = migrateV1ToV2(legacyProject());
  v2.tracks[1].clips.push({
    id: 'second-clip', startTick: 960, durationTicks: 960,
    notes: [{ tick: 80, duration: 200, pitch: 53, velocity: 101 }],
    controllers: { cc64: { points: [{ tick: 20, value: 40, interp: 'step' }] } },
  });
  const v1 = migrateV2ToV1(v2);
  assert.equal(v1.stepCount, 48);
  assert.deepEqual(v1.midiTempos, [{ tick: 0, us: 500000 }, { tick: 31.375, us: 550000 }]);
  assert.deepEqual(v1.tempoMap, [{ bar: 2, bpm: 124, curve: 'linear' }, { bar: 3, bpm: 138, curve: 'step' }]);
  assert.equal(v1.midiMeters[2].tick, 84);
  assert.deepEqual(v1.tracks[0].parts[2].stepSettings[5.25], { chance: 65, roll: 3 });
  assert.equal(v1.tracks[0].parts[0].steps.length, MAX_TICKS);
  assert.ok(v1.tracks[1].notes.includes('53:13'));
  assert.equal(v1.tracks[1].noteLengths['53:13'], 2.5);
  assert.deepEqual(v1.tracks[1].midiAutomation.cc64.points[1], { tick: 12.25, value: 40 });
  assert.equal(v1.tracks[1].folderId, 7);
  assert.equal(v1.tracks[1].sidechain.trigger, 0);
  assert.ok(Math.abs(v1.tracks[1].reverbSend - 0.2) < 1e-15);
  assert.equal(v1.tracks[1].automation.vol[0].value, 0.5);
  assert.deepEqual(v1.tracks[3].hits, { 9: 102 });
  assert.equal(v1.tracks[3].sample.data, WAV);
  assert.equal(v1.tracks[4].keymap[0].sample.data, WAV);
});

test('round-trips V1 UI state and sub-tick timing through a separate sidecar', () => {
  const original = legacyProject();
  const v1 = structuredClone(original);
  const v2 = migrateV1ToV2(v1, { preserveV1Extras: true });
  const extras = getV1Extras(v2);
  const stored = JSON.stringify(v2);
  assert.ok(!Object.hasOwn(v2, 'scenes'));
  assert.ok(!stored.includes('Take A'));
  assert.ok(!stored.includes('Verse'));
  assert.deepEqual(migrateV2ToV1(v2), original);
  assert.deepEqual(migrateV2ToV1(JSON.parse(stored), JSON.parse(JSON.stringify(extras))), original);
  assert.deepEqual(v1, original);

  v2.tracks[1].clips[0].notes[0].duration = 800;
  v2.tracks[1].channel.pan = 0.5;
  const edited = migrateV2ToV1(v2);
  assert.equal(edited.tracks[1].channel, undefined);
  assert.equal(edited.tracks[1].pan, 0.5);
  assert.equal(edited.tracks[1].noteLengths['60:3'], 10);
  assert.deepEqual(edited.tracks[1].takes, original.tracks[1].takes);
  assert.deepEqual(edited.lyrics, original.lyrics);
});

test('supports V1 saves that stored note positions as step indices', () => {
  const v1 = { bpm: 120, master: 1, synth: { notes: ['60:5'], velocities: { '60:5': 92 }, waveform: 'sine', ...MIXER } };
  const v2 = migrateV1ToV2(v1, { preserveV1Extras: true });
  assert.deepEqual(v2.tracks[0].clips[0].notes[0], {
    id: 'track-1-note-1', tick: 1200, duration: 240, pitch: 60, velocity: 92,
  });
  assert.deepEqual(migrateV2ToV1(v2), v1);
  const current = migrateV2ToV1(JSON.parse(JSON.stringify(v2)));
  assert.deepEqual(current.tracks[0].notes, ['60:15']);
  assert.equal(current.ticksPerStep, 3);
});

test('clamps to 16 bars by default and retains full length on request', () => {
  const v1 = { bpm: 120, master: 1, stepCount: 320, ticksPerStep: 3, tracks: [
    { type: 'synth', name: 'Long', waveform: 'sine', octave: 0, ...MIXER, notes: ['60:800'] },
  ] };
  const v2 = migrateV1ToV2(v1, { preserveV1Extras: true });
  assert.equal(v2.transport.totalBars, 20);
  const clamped = migrateV2ToV1(v2);
  assert.equal(clamped.stepCount, 256);
  assert.deepEqual(clamped.tracks[0].notes, []);
  assert.deepEqual(migrateV2ToV1(v2, { clampToLegacyMaxSteps: false }), v1);
  const detached = JSON.parse(JSON.stringify(v2));
  assert.equal(migrateV2ToV1(detached).stepCount, 256);
  assert.deepEqual(migrateV2ToV1(detached, { clampToLegacyMaxSteps: false }).tracks[0].notes, ['60:800']);
  assert.deepEqual(migrateV2ToV1(detached, getV1Extras(v2), { clampToLegacyMaxSteps: false }), v1);
});
