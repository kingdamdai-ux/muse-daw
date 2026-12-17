import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createSfzPatch, parseSfz, withSfzPitchMix } from '../src/audio/instruments/sfz.js';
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

test('bundled melodic SFZ packs cover their advertised ranges with recorded layers and loops', async () => {
  const packs = [
    ['sfz-grand-piano', 36, 84, 1, true],
    ['sfz-electric-bass', 28, 50, 2, true],
    ['sfz-strings-ensemble', 36, 84, 1, false],
  ];
  const resolver = new PatchResolver();
  let size = 0;
  for (const [id, low, high, rounds, velocityLayers] of packs) {
    const [patch] = resolver.search({ query: id, kind: 'instrument' });
    assert.equal(patch.patchId, id);
    const uri = new URL('../' + patch.asset.uri, import.meta.url);
    const regions = parseSfz(await readFile(uri, 'utf8'));
    assert.ok((await readFile(new URL('LICENSE-CC0.txt', uri), 'utf8')).includes('CC0 1.0 Universal'));
    assert.ok((await readFile(new URL('SOURCES.md', uri), 'utf8')).includes('github.com/'));
    for (const region of regions) {
      const data = await readFile(new URL(region.defaultPath + region.sample, uri));
      size += data.length;
      assert.equal(data.toString('ascii', 0, 4), 'fLaC');
      const frames = Number(data.readBigUInt64BE(18) & 0xfffffffffn);
      assert.equal(data.readUInt32BE(18) >>> 12, 48000);
      if (id === 'sfz-strings-ensemble') {
        assert.equal(region.loop_mode, 'loop_sustain');
        assert.ok(region.loop_start < region.loop_end && region.loop_end < frames);
        assert.ok(region.ampeg_attack > 0 && region.ampeg_release > 0);
      }
    }
    for (let pitch = low; pitch <= high; pitch++) {
      const selected = velocity => regions.filter(region => region.lokey <= pitch && pitch <= region.hikey &&
        region.lovel <= velocity && velocity <= region.hivel);
      const soft = selected(45), loud = selected(110);
      assert.deepEqual(soft.map(region => region.seq_position ?? 1), rounds === 2 ? [1, 2] : [1]);
      assert.equal(loud.length, rounds);
      if (id === 'sfz-electric-bass' && pitch === 28) {
        assert.ok([...soft, ...loud].every(region => region.pitch_keycenter === 28));
      }
      const distinct = new Set([...soft, ...loud].map(region => region.sample));
      assert.equal(distinct.size, velocityLayers ? 2 * rounds : rounds);
    }
  }
  assert.ok(size <= 12 * 1024 * 1024);
});

test('GM kit covers 11 pitches and every velocity with alternate takes under 8 MiB', async () => {
  const resolver = new PatchResolver();
  const [kit] = resolver.search({ kind: 'drum', query: 'sfz-acoustic-kit' });
  const file = new URL('../' + kit.asset.uri, import.meta.url);
  const regions = parseSfz(await readFile(file, 'utf8'));
  assert.equal(regions.length, 46);
  assert.deepEqual(kit.notes.map(n => n.pitch), [36, 37, 38, 42, 44, 45, 46, 47, 49, 50, 51]);
  let bytes = 0;
  for (const { pitch } of kit.notes) {
    const pieces = regions.filter(r => r.lokey === pitch && r.hikey === pitch);
    assert.equal(pieces.length, pitch === 38 ? 6 : 4);
    for (let velocity = 1; velocity <= 127; velocity++) {
      const pair = pieces.filter(r => r.lovel <= velocity && r.hivel >= velocity);
      assert.deepEqual(pair.map(r => r.seq_position), [1, 2]);
      assert.ok(pair.every(r => r.seq_length === 2));
      assert.notEqual(pair[0].sample, pair[1].sample);
    }
    for (const r of pieces) {
      const data = await readFile(new URL(r.defaultPath + r.sample, file));
      assert.equal(data.toString('ascii', 0, 4), 'fLaC');
      bytes += data.length;
      if (pitch === 42 || pitch === 44) assert.equal(r.group, 1);
      if (pitch === 46) assert.equal(r.off_by, 1);
    }
  }
  assert.ok(bytes < 8 * 1024 * 1024);
});

test('Rymer stereo IR measures a short broadband decay', async () => {
  const [room] = new PatchResolver().search({ kind: 'ir', query: 'openair-rymer' });
  const wav = await readFile(new URL('../' + room.asset.uri, import.meta.url));
  assert.ok(wav.length < 2 * 1024 * 1024);
  assert.equal(wav.readUInt16LE(22), 2);
  const rate = wav.readUInt32LE(24);
  const start = wav.indexOf('data') + 8;
  const energy = new Float64Array((wav.length - start) / 6);
  let sum = 0;
  for (let i = energy.length - 1; i >= 0; i--) {
    const offset = start + i * 6;
    sum += wav.readIntLE(offset, 3) ** 2 + wav.readIntLE(offset + 3, 3) ** 2;
    energy[i] = sum;
  }
  const at = db => energy.findIndex(e => e <= sum * 10 ** (db / 10)) / rate;
  const rt60 = 2 * (at(-35) - at(-5));
  assert.ok(rt60 > 0.38 && rt60 < 0.42, String(rt60));
});

test('guitar and brass have two recorded layers, valid loops and a combined 10 MiB budget', async () => {
  let bytes = 0;
  for (const [id, low, high, rounds] of [['sfz-acoustic-guitar', 40, 76, 2], ['sfz-brass-ensemble', 36, 72, 1]]) {
    const [patch] = new PatchResolver().search({ query: id, kind: 'instrument' });
    const uri = new URL('../' + patch.asset.uri, import.meta.url);
    const regions = parseSfz(await readFile(uri, 'utf8'));
    for (const file of ['instrument.sfz', 'LICENSE-CC0.txt', 'SOURCES.md']) {
      const body = await readFile(new URL(file, uri));
      bytes += body.length;
      if (file === 'SOURCES.md') assert.match(body.toString(), /github.com.*[0-9a-f]{40}/);
      if (file === 'LICENSE-CC0.txt') assert.match(body.toString(), /CC0 1.0 Universal/);
    }
    const seen = new Set();
    for (const region of regions) {
      const data = await readFile(new URL(region.defaultPath + region.sample, uri));
      bytes += data.length;
      assert.equal(data.toString('ascii', 0, 4), 'fLaC');
      assert.equal(data.readUInt32BE(18) >>> 12, 48000);
      assert.equal((data.readUInt32BE(18) >>> 4 & 31) + 1, 16);
      assert.ok(!seen.has(region.sample));
      seen.add(region.sample);
      if (rounds === 1) {
        assert.equal(region.loop_mode, 'loop_sustain');
        assert.ok(region.loop_start < region.loop_end && region.loop_end < Number(data.readBigUInt64BE(18) & 0xfffffffffn));
      } else assert.equal(region.seq_length, 2);
    }
    for (let pitch = low; pitch <= high; pitch++) {
      for (const v of [45, 107]) {
        const matches = regions.filter(r => r.lokey <= pitch && pitch <= r.hikey && r.lovel <= v && v <= r.hivel);
        assert.equal(matches.length, rounds);
        if (rounds === 2) assert.deepEqual(matches.map(r => r.seq_position), [1, 2]);
      }
    }
  }
  assert.ok(bytes <= 10 * 1024 ** 2, String(bytes));
});

test('withSfzPitchMix applies per-piece gainDb and stereo pan only to configured drum pitches', () => {
  const events = [];
  const context = {
    createBufferSource() {
      return {
        playbackRate: {},
        connect(gainNode) {
          this.gainNode = gainNode;
          return gainNode;
        },
        start() {
          events.push({
            sample: this.buffer.name,
            gain: this.gainNode.gain.value,
            pan: this.gainNode.panner?.pan.value ?? null,
          });
        },
        stop() {},
      };
    },
    createGain() {
      return {
        gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} },
        connect(target) {
          if (target?.pan) this.panner = target;
          return target;
        },
      };
    },
    createStereoPanner() {
      return { pan: { value: 0 }, connect: target => target };
    },
  };
  const basePatch = createSfzPatch(parseSfz(`
    <global> loop_mode=one_shot
    <region> key=36 sample=kick.wav
    <region> key=38 sample=snare.wav
    <region> key=42 sample=hat.wav
  `).map(region => ({ ...region, buffer: { name: region.sample, duration: 0.5 } })));
  const mixed = withSfzPitchMix(basePatch, new Map([
    [36, { gainDb: 6, pan: 0 }],
    [42, { gainDb: -6, pan: 0.65 }],
  ]));
  const play = mixed.createPlayer(context);
  play({}, 36, 0, 0.1, 127);
  play({}, 38, 0.25, 0.1, 127);
  play({}, 42, 0.5, 0.1, 127, null, 25);
  assert.equal(events.length, 3);
  assert.ok(Math.abs(events[0].gain - 10 ** (6 / 20)) < 1e-6);
  assert.equal(events[0].pan, null);
  assert.ok(Math.abs(events[1].gain - 1) < 1e-6);
  assert.equal(events[1].pan, null);
  assert.ok(Math.abs(events[2].gain - 10 ** (-6 / 20)) < 1e-6);
  assert.equal(events[2].pan, 0.65);
});

test('pedal changes stop at retrigger and custom articulations keep their gate', async () => {
  const { sustainedNoteEndTick, resolveNoteArticulation } = await import('../src/core/articulation.js');
  const pedal = [{ tick: 0, value: 64 }, { tick: 440, value: 0 }, { tick: 441, value: 127 }];
  assert.equal(sustainedNoteEndTick(0, 120, pedal, 960, 300), 300);
  assert.equal(sustainedNoteEndTick(0, 120, pedal, 960), 440);
  assert.equal(sustainedNoteEndTick(0, 440, pedal, 960), 440);
  assert.deepEqual(resolveNoteArticulation({ durationTicks: 100, velocity: 78, articulation: 'pizz' }),
    { durationTicks: 100, velocity: 78, zoneArticulation: 'pizz' });
});

test('SFZ inclusive slice end constrains one-shot tail and rejects invalid source frames', () => {
  const [region] = parseSfz('<region> key=36 sample=x.wav loop_mode=one_shot offset=12000 end=23999');
  region.buffer = { length: 48000, sampleRate: 48000, duration: 1 };
  assert.equal(createSfzPatch([region]).tailSeconds, 0.25);
  for (const end of [11999, 48000]) assert.throws(() => createSfzPatch([{ ...region, end }]), /SFZ end/);
});
