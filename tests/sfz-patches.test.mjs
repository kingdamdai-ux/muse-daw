import assert from 'node:assert/strict';
import test from 'node:test';
import { createSfzPatch, parseSfz } from '../src/audio/instruments/sfz.js';
import { PatchResolver } from '../mcp/backends/backend-interface.mjs';

test('SFZ inherits mappings and preserves paths with spaces', () => {
  const [soft, bright, upper] = parseSfz(`
    <control> default_path=audio clips/
    <global> lokey=C3 hikey=C5
    <group> pitch_keycenter=C4
    <region> hivel=63 sample=Soft Piano.wav // comment
    <region> lovel=64 sample=Bright Piano.wav
    <group> key=73
    <region> sample=Upper.wav
  `);
  assert.deepEqual(soft, {
    lokey: 48, hikey: 72, pitch_keycenter: 60, lovel: 0, hivel: 63,
    defaultPath: 'audio clips/', sample: 'Soft Piano.wav',
  });
  assert.equal(bright.lovel, 64);
  assert.deepEqual([upper.lokey, upper.hikey, upper.pitch_keycenter], [73, 73, 73]);
});

test('SFZ errors identify unsupported settings and invalid regions', () => {
  assert.throws(() => parseSfz('<region> sample=x.wav bad=3'), /Unsupported SFZ opcode: bad/);
  assert.throws(() => parseSfz('<region> sample=x.wav hivel=128'), /Invalid SFZ hivel/);
  assert.throws(() => parseSfz('<region> sample=x.wav lokey=70 hikey=40'), /Invalid SFZ region/);
  assert.throws(() => parseSfz('<group> key=60'), /no regions/);
  assert.throws(() => parseSfz('<region> key=60'), /missing sample/);
});

test('MCP resolves the same SFZ demo asset that it advertises', () => {
  const resolver = new PatchResolver();
  const [patch] = resolver.search({ query: 'sfz-demo', kind: 'instrument' });
  assert.equal(patch.asset.kind, 'sfz');
  assert.deepEqual(resolver.resolve({ patchId: patch.patchId }).asset, patch.asset);
});

test('SFZ players isolate round robin state and schedule release and choke voices', () => {
  const scheduled = [];
  const context = {
    createBufferSource() {
      const voice = {
        playbackRate: {},
        connect: node => node,
        start(at) { scheduled.push({ name: this.buffer.name, at, stops: this.stops }); },
        stops: [],
        stop(at) { this.stops.push(at); },
      };
      return voice;
    },
    createGain: () => ({
      connect() {},
      gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} },
    }),
  };
  const regions = parseSfz(`
    <group> key=46 off_by=1 seq_length=2 loop_mode=one_shot
    <region> sample=first.wav seq_position=1
    <region> sample=second.wav seq_position=2
    <group> key=42 group=1
    <region> sample=closed.wav ampeg_release=0.05
    <region> sample=release.wav trigger=release
  `).map(region => ({ ...region, buffer: { name: region.sample, duration: 2 } }));
  const patch = createSfzPatch(regions);
  const play = patch.createPlayer(context);
  play({}, 46, 0, 0.1, 90);
  play({}, 46, 0.2, 0.1, 90);
  play({}, 42, 0.5, 0.125, 90);
  patch.createPlayer(context)({}, 46, 1, 0.1, 90);
  assert.deepEqual(scheduled.map(({ name, at }) => [name, at]), [
    ['first.wav', 0], ['second.wav', 0.2], ['closed.wav', 0.5], ['release.wav', 0.625], ['first.wav', 1],
  ]);
  assert.deepEqual(scheduled.slice(0, 3).map(({ stops }) => stops), [[0.505], [0.505], [0.675]]);
  assert.throws(() => parseSfz('<region> sample=x.wav seq_length=2 seq_position=3'), /sequence position/);

  // Group 0 / off_by 0 must also choke active voices (0 is a valid SFZ group integer)
  scheduled.length = 0;
  const zeroGroupPatch = createSfzPatch(parseSfz(`
    <region> key=46 off_by=0 loop_mode=one_shot sample=open0.wav
    <region> key=42 group=0 loop_mode=one_shot sample=closed0.wav
  `).map(region => ({ ...region, buffer: { name: region.sample, duration: 2 } })));
  const playZero = zeroGroupPatch.createPlayer(context);
  playZero({}, 46, 0, 0.1, 90);
  playZero({}, 42, 0.25, 0.1, 90);
  assert.deepEqual(scheduled[0].stops, [0.255]);
});

test('SFZ inherits and validates sustained sample settings', () => {
  const [region] = parseSfz(`
    <global> loop_mode=loop_sustain loop_start=10 loop_end=24 volume=-3.5
    <group> key=60 offset=2 tune=25 amp_veltrack=35
    <region> sample=sustain.flac ampeg_attack=0.5 ampeg_release=0.25
  `);
  for (const [key, value] of Object.entries({
    loop_mode: 'loop_sustain', loop_start: 10, loop_end: 24, offset: 2,
    volume: -3.5, tune: 25, amp_veltrack: 35, ampeg_attack: 0.5,
  })) assert.equal(region[key], value);
  for (const setting of [
    'loop_start=-1', 'loop_end=1.25', 'offset=-1', 'volume=25', 'tune=-101',
    'ampeg_attack=11', 'amp_veltrack=-1', 'volume=NaN',
  ]) assert.throws(() => parseSfz('<region> sample=x.flac ' + setting), /Invalid SFZ/);
  assert.throws(() => createSfzPatch([{ ...region, buffer: { length: 24 } }]), /Invalid SFZ loop points/);
  assert.throws(() => createSfzPatch([{ ...region, offset: 30, buffer: { length: 30 } }]), /Invalid SFZ offset/);
});

test('SFZ releases a live looping note from its current level and fires a release sample once', () => {
  const sources = [], gains = [];
  const context = {
    currentTime: 1,
    createBufferSource() {
      const source = { playbackRate: {}, connect: node => node,
        start(...args) { this.started = args; }, stop(at) { this.stopped = at; } };
      sources.push(source);
      return source;
    },
    createGain() {
      const events = [];
      gains.push(events);
      return { connect() {}, gain: {
        setValueAtTime: (value, time) => events.push(['set', value, time]),
        linearRampToValueAtTime: (value, time) => events.push(['ramp', value, time]),
        cancelScheduledValues: time => events.push(['cancel', time]),
      } };
    },
  };
  const regions = parseSfz(`
    <region> key=60 loop_mode=loop_sustain loop_start=10 loop_end=24 offset=5
    sample=sustain.flac ampeg_attack=0.5 ampeg_release=0.25 tune=25 volume=-6 amp_veltrack=50
    <region> key=60 trigger=release sample=release.flac
    <region> key=61 loop_mode=one_shot sample=hit.flac
  `).map(region => ({ ...region, buffer: { length: 100, sampleRate: 100, duration: 1 } }));
  const play = createSfzPatch(regions).createPlayer(context);
  const release = play({}, 60, 1, null, 64);
  const [sustain] = sources;
  assert.deepEqual(sustain.started, [1, 0.05]);
  assert.equal(sustain.playbackRate.value, 2 ** (0.25 / 12));
  assert.deepEqual([sustain.loop, sustain.loopStart, sustain.loopEnd], [true, 0.1, 0.25]);
  const level = (0.5 + 0.5 * (64 / 127)) * 10 ** (-6 / 20);
  assert.deepEqual(gains[0], [['set', 0, 1], ['ramp', level, 1.5]]);
  context.currentTime = 1.25;
  release();
  release();
  assert.deepEqual(gains[0].slice(-4), [
    ['cancel', 1.25], ['ramp', level / 2, 1.25], ['set', level / 2, 1.25], ['ramp', 0, 1.5],
  ]);
  assert.equal(sustain.loop, true);
  assert.equal(sustain.stopped, 1.5);
  assert.deepEqual(sources[1].started, [1.25, 0]);
  assert.equal(sources.length, 2);
  assert.equal(play({}, 61, 2, null, 64), undefined);
  assert.equal(sources[2].stopped, undefined);
});
