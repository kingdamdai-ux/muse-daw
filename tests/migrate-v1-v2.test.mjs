import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { emptyDrums } from '../src/core/constants.js';
import { createEmptyProjectV2, dbToLinear, linearToDb, validateProjectV2 } from '../src/core/schema-v2.js';
import { projectV2Rules } from '../src/core/schema-v2-rules.js';
import {
  getV1MigrationExtras, isProjectV2, migrateV1ToV2, migrateV2ToV1,
} from '../src/core/migrate-v1.js';

const mixer = { vol: 0.8, pan: 0, mute: false, solo: false };
const compactV1 = { bpm: 120, stepCount: 16, ticksPerStep: 3, master: 0.8, tracks: [] };

function fixture(){
  const parts = emptyDrums();
  const hat = parts.find(part => part.id === 'hihat');
  hat.steps[3] = true;
  hat.fractionalHits = [5.25];
  hat.velocities = { 3: 98, 5.25: 70 };
  hat.stepSettings = { 3: { chance: 75, roll: 3 } };
  return {
    ...compactV1, stepCount: 32, master: 0,
    harmony: { root: 2, scale: 'minor', progression: 'minor-pop' },
    modulationTrack: { 2: { root: 3, scale: 'major' } },
    chordTrack: { 1: { root: 2, type: 'minor7' } },
    tempoMap: [{ bar: 1, bpm: 120, curve: 'linear' }, { bar: 2, bpm: 145, curve: 'step' }],
    midiTempos: [{ tick: 0, us: 500000 }],
    midiMeters: [{ tick: 0, numerator: 4, denominator: 4 }, { tick: 48, numerator: 3, denominator: 4 }],
    sections: [{ name: 'Verse', startBar: 1, endBar: 2, color: '#445566' }],
    reverbMix: 0.25, reverbEnabled: true, reverbPreset: 'room',
    delayEnabled: true, delayMix: 0.2, delayDivision: 'eighth',
    quality: { oversample: '2x', saturation: true, warmth: 55, imager: true, width: 80 },
    mastering: {
      multiband: { enabled: false, lowHz: 200, highHz: 2500,
        bands: Array.from({ length: 3 }, () => ({ threshold: -18, ratio: 2, attack: 10, release: 150, makeup: 0 })) },
      maximizer: { enabled: true, ceiling: -2, threshold: -5, release: 200 }, targetLufs: -14,
    },
    folders: [{ id: 3, name: 'Music', collapsed: true, ...mixer }],
    tracks: [
      { type: 'drum', name: 'Drums', ...mixer, parts },
      { type: 'synth', name: 'Keys', ...mixer, waveform: 'triangle', octave: 0, folderId: 3,
        notes: ['60:3', '64:3', '67:3'], velocities: { '64:3': 90 }, noteLengths: { '60:3': 9 },
        eq: { enabled: true, bands: [{ type: 'peaking', frequency: 2000, q: 1.5, gain: -5 }] },
        inserts: { distortion: { enabled: true, drive: 13, tone: 5000 },
          bitcrusher: { enabled: false, bits: 8, reduction: 4 },
          phaser: { enabled: false, rate: 0.5, depth: 70, feedback: 25 } },
        sidechain: { enabled: true, trigger: 0, depth: 33, release: 240 }, reverbSend: 0.25, delaySend: 0.4,
        midiAutomation: { cc1: { interpolation: 'linear', points: [{ tick: 3.5, value: 33 }] },
          pitch: { interpolation: 'curve', points: [{ tick: 6, value: 8192 }] } },
        automation: { pan: [{ tick: 3, value: 0.5, interpolation: 'linear' }] },
        takes: [{ id: 'take-1', label: 'Alternate take' }],
      },
      { type: 'bass', name: 'Bass', ...mixer, notes: { '36:0': 110 } },
      { type: 'sampler', name: 'Sampler', ...mixer, notes: { '72:7.5': 108 }, keymap: [] },
      { type: 'sample', name: 'Sample', ...mixer, hits: { 4: 82 }, sample: { name: 'Hit', data: 'UklGRg==' } },
    ],
    scenes: [{ name: 'Verse', clips: [] }],
    lyrics: [{ text: 'First line' }], comments: [{ text: 'Raise bass' }],
    videoMarkers: [{ name: 'Intro', seconds: 0 }], mixSnapshots: [{ name: 'Rough mix' }],
  };
}

test('browser validation rules match every constraint in the documented schema', () => {
  const schema = JSON.parse(readFileSync(new URL('../docs/project-ir-v2.schema.json', import.meta.url)));
  const annotations = new Set(['$schema', '$id', 'title', 'description', 'default']);
  const strip = (rule, isRoot = false) => Object.fromEntries(Object.entries(rule).flatMap(([key, value]) => {
    if (annotations.has(key) && (key !== 'title' || isRoot)) return [];
    if (key === 'properties' || key === '$defs'){
      return [[key, Object.fromEntries(Object.entries(value).map(([name, child]) => [name, strip(child)]))]];
    }
    if (key === 'prefixItems') return [[key, value.map(child => strip(child))]];
    if (value && typeof value === 'object' && !Array.isArray(value)) return [[key, strip(value)]];
    return [[key, value]];
  }));
  assert.deepEqual(projectV2Rules, strip(schema, true));
});

test('creates a valid empty project and round-trips an empty V1 snapshot', () => {
  const doc = createEmptyProjectV2({ title: 'Empty', initialBpm: 90, totalBars: 4 });
  assert.equal(validateProjectV2(doc), doc);
  assert.equal(doc.meta.title, 'Empty');
  assert.equal(doc.transport.ppqn, 960);
  assert.equal(isProjectV2(doc), true);
  assert.equal(isProjectV2(compactV1), false);
  assert.equal(isProjectV2(null), false);
  assert.deepEqual(migrateV2ToV1(migrateV1ToV2(compactV1, { preserveV1Extras: true })), compactV1);
  assert.equal(linearToDb(0), -120);
  assert.equal(dbToLinear(-120), 0);
  assert.equal(linearToDb(1), 0);
  assert.ok(Math.abs(dbToLinear(linearToDb(0.25)) - 0.25) < 1e-12);
});

test('maps notes, drum rolls, assets, timeline, harmony and mixer in both directions', () => {
  const source = fixture();
  const doc = migrateV1ToV2(source, { preserveV1Extras: true });
  const [drums, keys, bass, sampler, sample] = doc.tracks;
  assert.deepEqual(doc.transport.tempoMap, [
    { tick: 0, bpm: 120, curve: 'linear' }, { tick: 3840, bpm: 145, curve: 'step' },
  ]);
  assert.deepEqual(doc.transport.timeSignatures, [{ bar: 2, numerator: 3, denominator: 4 }]);
  assert.deepEqual(doc.harmony.modulations, [{ bar: 2, root: 3, scale: 'major' }]);
  assert.deepEqual(doc.harmony.chords, [{ tick: 0, duration: 3840, root: 2, quality: 'minor7' }]);
  assert.deepEqual(drums.clips[0].notes[0], {
    id: 'hihat:3', tick: 240, duration: 240, pitch: 42, velocity: 98, probability: 75, articulation: 'roll:3',
  });
  assert.equal(drums.clips[0].notes[1].tick, 420);
  assert.deepEqual(keys.clips[0].notes.map(note => [note.pitch, note.duration, note.velocity]),
    [[60, 720, 100], [64, 240, 90], [67, 240, 100]]);
  assert.deepEqual(keys.clips[0].controllers.cc1.points, [{ tick: 280, value: 33, interp: 'linear' }]);
  assert.deepEqual(keys.clips[0].controllers.pitch.points, [{ tick: 480, value: 8192, interp: 'bezier' }]);
  assert.equal(keys.channel.eq.bands[0].freqHz, 2000);
  assert.equal(keys.channel.inserts[0].params.drive, 13);
  assert.deepEqual(keys.channel.sidechain, { enabled: true, depthPct: 33, releaseMs: 240, sourceTrackId: drums.id });
  assert.equal(keys.outputBusId, doc.buses[0].id);
  assert.deepEqual(doc.buses.map(bus => bus.kind), ['group', 'aux', 'aux']);
  assert.equal(bass.instrument.patchId, 'synth-bass');
  assert.equal(sampler.clips[0].notes[0].tick, 600);
  assert.equal(sample.clips[0].notes[0].tick, 320);
  assert.equal(doc.assets[sample.instrument.assetId].uri, 'data:audio/wav;base64,UklGRg==');
  assert.equal(doc.master.gainDb, -120);
  assert.equal(doc.master.quality.saturation.warmth, 55);
  assert.equal(doc.master.maximizer.releaseMs, 200);

  const copy = JSON.parse(JSON.stringify(doc));
  assert.deepEqual(migrateV2ToV1(doc), source);
  assert.deepEqual(migrateV2ToV1(copy, getV1MigrationExtras(doc)), source);
  const browser = migrateV2ToV1(copy);
  assert.deepEqual(browser.tracks[0].parts[2].stepSettings, source.tracks[0].parts[2].stepSettings);
  assert.deepEqual(browser.tracks[1].notes, source.tracks[1].notes);
  assert.equal(browser.tracks[1].noteLengths['60:3'], 9);
  assert.deepEqual(browser.tracks[1].midiAutomation, source.tracks[1].midiAutomation);
  assert.deepEqual(browser.tracks[1].eq, source.tracks[1].eq);
  assert.deepEqual(browser.tracks[1].inserts, source.tracks[1].inserts);
  assert.deepEqual(browser.tracks[1].sidechain, source.tracks[1].sidechain);
  assert.deepEqual(browser.tracks[4].hits, source.tracks[4].hits);
  assert.equal(browser.tracks[4].sample.data, 'UklGRg==');
  assert.deepEqual(browser.tempoMap, source.tempoMap);
  assert.deepEqual(browser.midiMeters, source.midiMeters);
  assert.deepEqual(browser.mastering, source.mastering);

  doc.tracks[1].channel.pan = -0.5;
  doc.transport.initialBpm = 140;
  assert.deepEqual(migrateV2ToV1(doc), { ...source, bpm: 140,
    tracks: source.tracks.map((track, index) => index === 1 ? { ...track, pan: -0.5 } : track) });
});

test('normalizes legacy step indexes and fractional MIDI timeline positions', () => {
  const legacy = {
    bpm: 120, master: 0.7,
    synth: { ...mixer, notes: ['60:4'], waveform: 'square', octave: 0 },
    midiTempos: [{ tick: 0, us: 500000 }, { tick: 7.25, us: 400000 }],
  };
  const doc = migrateV1ToV2(legacy);
  assert.equal(doc.tracks[0].clips[0].notes[0].tick, 960);
  assert.deepEqual(doc.transport.tempoMap, [
    { tick: 0, bpm: 120, curve: 'step' }, { tick: 580, bpm: 150, curve: 'step' },
  ]);
  assert.deepEqual(migrateV2ToV1(doc).midiTempos, legacy.midiTempos);
  assert.deepEqual(migrateV2ToV1(doc).tracks[0].notes, ['60:12']);
});

test('caps V1 at 256 steps by default and retains full arrangements on request', () => {
  const doc = migrateV1ToV2({ ...compactV1, stepCount: 320,
    tracks: [{ type: 'synth', name: 'Long', ...mixer, waveform: 'sine', notes: { '60:768': 100 } }],
  }, { preserveV1Extras: true });
  assert.equal(doc.transport.totalBars, 20);
  assert.equal(migrateV2ToV1(doc).stepCount, 256);
  assert.deepEqual(migrateV2ToV1(doc).tracks[0].notes, []);
  const copy = structuredClone(doc);
  const long = migrateV2ToV1(copy, { clampToLegacyMaxSteps: false });
  assert.equal(long.stepCount, 320);
  assert.deepEqual(long.tracks[0].notes, ['60:768']);
  assert.equal(migrateV2ToV1(copy, getV1MigrationExtras(doc), { clampToLegacyMaxSteps: false }).stepCount, 320);
});

test('rejects invalid nested objects, ranges, formats and native bindings', () => {
  const make = () => migrateV1ToV2(fixture());
  const mutations = [
    [doc => { doc.transport.ppqn = 12; }, /transport\.ppqn: expected 960/],
    [doc => { doc.tracks[1].instrument.bindings = { native: {} }; }, /instrument: unexpected property bindings/],
    [doc => { delete doc.tracks[1].instrument.patchId; }, /instrument: missing patchId/],
    [doc => { doc.tracks[1].clips[0].notes[0].pitch = 128; }, /notes\[0\]\.pitch/],
    [doc => { doc.tracks[0].clips[0].notes[0].probability = -1; }, /probability/],
    [doc => { doc.tracks[1].channel.eq.bands[0].freqHz = Infinity; }, /freqHz/],
    [doc => { doc.transport.initialTimeSignature = [4, 3]; }, /initialTimeSignature\[1\]/],
    [doc => { doc.master.quality.saturation.enabled = 'true'; }, /saturation\.enabled/],
    [doc => { doc.meta.createdAt = '2026-02-29T00:00:00Z'; }, /date-time/],
    [doc => { Object.values(doc.assets)[0].sha256 = 'bad'; }, /sha256/],
    [doc => { doc.comments = []; }, /unexpected property comments/],
  ];
  for (const [mutate, message] of mutations){
    const doc = make();
    mutate(doc);
    assert.throws(() => validateProjectV2(doc), message);
  }
});

test('resolves external audio synchronously for V1 sample tracks', () => {
  const doc = migrateV1ToV2(fixture());
  const track = doc.tracks[4];
  const id = track.instrument.assetId;
  doc.assets[id].uri = './samples/hit.wav';
  delete track.clips[0].notes;
  track.clips[0].startTick = 480;
  assert.throws(() => migrateV2ToV1(doc), /requires base64 audio/);
  const result = migrateV2ToV1(doc, { resolveAudioAsset(asset, assetId){
    assert.equal(asset.uri, './samples/hit.wav');
    assert.equal(assetId, id);
    return 'UklGRg==';
  } });
  assert.deepEqual(result.tracks[4].hits, { 6: 100 });
  assert.equal(result.tracks[4].sample.data, 'UklGRg==');
});

test('round-trips group bus, aux bus, and master automation without polluting empty projects', () => {
  const doc = createEmptyProjectV2({ title: 'Auto Bus', totalBars: 4 });
  doc.buses = [
    { id: 'grp', kind: 'group', name: 'Drums', gainDb: 0, pan: 0,
      automation: { vol: { points: [{ tick: 0, value: 0.8 }, { tick: 3840, value: 0.4, interp: 'linear' }] } } },
    { id: 'reverb', kind: 'aux', name: 'Reverb', gainDb: -6, pan: 0,
      inserts: [{ id: 'reverb', type: 'reverb', enabled: true, params: { reverbPreset: 'room' } }],
      automation: { vol: { points: [{ tick: 0, value: 0.25 }, { tick: 3840, value: 0.9 }] } } },
  ];
  doc.master.automation = { vol: { points: [{ tick: 0, value: 0.8 }, { tick: 7680, value: 0.1 }] } };
  const legacy = migrateV2ToV1(doc);
  assert.equal(legacy.automationEnabled, true);
  assert.equal(legacy.folders[0].automation.vol[1].value, 0.4);
  assert.equal(legacy.busAutomation.reverb.vol[1].value, 0.9);
  assert.equal(legacy.masterAutomation.vol[1].value, 0.1);
  const back = migrateV1ToV2(legacy);
  assert.equal(back.buses[0].automation.vol.points[1].value, 0.4);
  assert.equal(back.buses[1].automation.vol.points[1].value, 0.9);
  assert.equal(back.master.automation.vol.points[1].value, 0.1);
});

test('round-trips M/S EQ band channels and validates strict master.multiband schema', () => {
  const doc = createEmptyProjectV2({ title: 'MS Multiband', totalBars: 2 });
  doc.tracks.push({
    id: 't1', name: 'Synth', kind: 'instrument', outputBusId: 'master',
    instrument: { patchId: 'basic-saw' },
    channel: {
      gainDb: 0, pan: 0, mute: false, solo: false,
      eq: { enabled: true, bands: [{ type: 'highpass', freqHz: 250, q: 0.707, gainDb: 0, channel: 'side' }] },
    },
    clips: [],
  });
  doc.master.eq = { enabled: true, bands: [{ type: 'peaking', freqHz: 1000, q: 1, gainDb: 3, channel: 'mid' }] };
  doc.master.multiband = { enabled: true };
  validateProjectV2(doc);
  const back = migrateV1ToV2(migrateV2ToV1(doc));
  assert.equal(back.tracks[0].channel.eq.bands[0].channel, 'side');
  assert.equal(back.master.eq.bands[0].channel, 'mid');
  assert.equal(back.master.multiband.enabled, true);

  const badUnknown = structuredClone(doc);
  badUnknown.master.multiband = { enabled: true, bogus: 1 };
  assert.throws(() => validateProjectV2(badUnknown), /unexpected property bogus/);
  const badRatio = structuredClone(doc);
  badRatio.master.multiband = { enabled: true, lowHz: 200, highHz: 2500, bands: [
    { threshold: -18, ratio: 0.5, attack: 10, release: 150, makeup: 0 },
    { threshold: -18, ratio: 2, attack: 10, release: 150, makeup: 0 },
    { threshold: -18, ratio: 2, attack: 10, release: 150, makeup: 0 },
  ] };
  assert.throws(() => validateProjectV2(badRatio), /ratio/);
});

test('voice expression preserves zeroes and independent simultaneous notes through V1', () => {
  const doc = createEmptyProjectV2();
  const notes = [-1, 1].map((pan, i) => ({ tick: 0, duration: 960, velocity: 100, pitch: 60 + i * 7,
    pan, glideCents: i * 1200, pressure: 0, brightness: 0.4 }));
  doc.tracks = [{ id: 'a', name: 'A', kind: 'instrument', instrument: { patchId: 'basic-sine' },
    channel: { gainDb: 0, pan: 0, mute: false, solo: false }, clips: [{ id: 'c', startTick: 0, durationTicks: 3840, notes }] }];
  const round = migrateV1ToV2(migrateV2ToV1(doc));
  assert.deepEqual(round.tracks[0].clips[0].notes.map(({ id, ...event }) => event), notes);
});
