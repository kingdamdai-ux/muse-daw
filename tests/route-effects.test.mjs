import { createMultibandCompressor } from '../src/audio/dsp/multiband-compressor.js';
import { createStereoPhaser } from '../src/audio/dsp/stereo-phaser.js';
import { createStereoDelay } from '../src/audio/dsp/stereo-delay.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { amplitudeDb, compressorGainDb, createCompressor } from '../src/audio/dsp/dynamics.js';
import { createTransientShaper } from '../src/audio/dsp/transient-shaper.js';
import { createFdnRoom, fdnTailSeconds } from '../src/audio/dsp/fdn-room.js';
import { createDynamicEq } from '../src/audio/dsp/dynamic-eq.js';
import { ProjectSession } from '../src/core/commands.js';
import { normalizeEffectParams } from '../src/core/effect-params.js';

test('VCA transfer has the expected ratio and a continuous soft knee', () => {
  assert.equal(compressorGainDb(-6, -18, 4, 0), -9);
  assert.equal(compressorGainDb(-22, -18, 4, 6), 0);
  assert.equal(compressorGainDb(-18, -18, 4, 6), -0.5625);
  for (const edge of [-21, -15]) {
    assert.ok(Math.abs(compressorGainDb(edge - 1e-6, -18, 4, 6) -
      compressorGainDb(edge + 1e-6, -18, 4, 6)) < 0.000002);
  }
});

for (const sampleRate of [44100, 48000]) {
  test(`VCA links stereo gain and respects attack/release at ${sampleRate} Hz`, () => {
    const process = createCompressor(sampleRate, normalizeEffectParams('vca-compressor', { kneeDb: 0 }));
    const frames = sampleRate / 2;
    const peak = 10 ** (-6 / 20);
    const loud = new Float32Array(frames).fill(peak);
    const quiet = new Float32Array(frames).fill(peak / 4);
    const output = [new Float32Array(frames), new Float32Array(frames)];
    process([loud, quiet], output);
    const expectedGain = -9 * (1 - Math.exp(-1));
    assert.ok(Math.abs(amplitudeDb(output[0][sampleRate / 100 - 1]) + 6 - expectedGain) < 0.01);
    assert.ok(Math.abs(amplitudeDb(output[0].at(-1)) + 15) < 0.1);
    assert.equal(output[1].at(-1) * 4, output[0].at(-1));

    quiet.fill(0.01);
    process([quiet, quiet], output);
    assert.ok(Math.abs(amplitudeDb(output[0][sampleRate * 0.12 - 1]) + 40 + 9 * Math.exp(-1)) < 0.01);
    process([new Float32Array(frames)], output);
    assert.ok(output.every(channel => channel.every(sample => sample === 0)));
  });
}

test('unity VCA settings preserve samples and drive softens large peaks', () => {
  const input = Float32Array.of(-1, -0.2, 0, 0.2, 1);
  const output = new Float32Array(input.length);
  createCompressor(48000, normalizeEffectParams('vca-compressor', { ratio: 1 }))([input], [output]);
  assert.deepEqual(output, input);
  createCompressor(48000, normalizeEffectParams('vca-compressor', { ratio: 1, driveDb: 6 }))([input], [output]);
  assert.ok(output[4] < input[4]);
  assert.equal(output[0], -output[4]);
  createCompressor(48000, normalizeEffectParams('vca-compressor', { ratio: 1, driveDb: 12 }))([input], [output]);
  assert.ok(output[4] > 0.8 && output[4] < 1, `Expected 12 dB drive ceiling near -1 dBFS, got ${output[4]}`);
  assert.ok(output[3] > input[3], 'Expected 12 dB drive to add body density on mid-level samples');
});

test('invalid VCA params identify the effect and roll back a whole batch', () => {
  const session = new ProjectSession();
  const trackId = session.configureTrack({ action: 'add' });
  const before = session.getProject();
  assert.throws(() => session.applyBatch([
    { command: 'setChannelStrip', params: { trackId, gainDb: -6 } },
    { command: 'setChannelStrip', params: {
      trackId, inserts: [{ id: 'comp', type: 'vca-compressor', enabled: true, params: { ratio: 0 } }],
    } },
  ]), /track .* insert comp\.params\.ratio/);
  assert.deepEqual(session.getProject(), before);
  assert.throws(() => normalizeEffectParams('vca-compressor', { attack: 20 }), /unknown parameter/);
});

test('transient shaper adjusts the onset and decay independently with linked stereo gain', () => {
  const sampleRate = 48000;
  const signal = new Float32Array(sampleRate).fill(0.25);
  signal.fill(0.025, sampleRate / 2);
  const right = signal.map(sample => -sample / 2);
  const output = [new Float32Array(signal.length), new Float32Array(signal.length)];
  const render = params => createTransientShaper(sampleRate,
    normalizeEffectParams('transient-shaper', params))([signal, right], output);
  const onset = 96;
  const tail = sampleRate / 2 + 2400;
  render();
  assert.deepEqual(output, [signal, right]);
  render({ attackDb: 6 });
  assert.ok(output[0][onset] > signal[onset] * 1.8);
  assert.equal(output[0][tail], signal[tail]);
  assert.equal(output[1][onset] * -2, output[0][onset]);
  render({ sustainDb: -6 });
  assert.equal(output[0][onset], signal[onset]);
  assert.ok(output[0][tail] < signal[tail] * 0.85);
});

test('FDN impulse has the configured predelay, a stereo tail and stable decay', () => {
  const sampleRate = 48000;
  const frames = sampleRate * 4;
  const impulse = new Float32Array(frames);
  impulse[0] = 1;
  const silence = new Float32Array(frames);
  function render(overrides) {
    const params = normalizeEffectParams('fdn-room', overrides);
    const result = [new Float32Array(frames), new Float32Array(frames)];
    createFdnRoom(sampleRate, params)([impulse, silence], result);
    return result;
  }
  const short = render({ decaySec: 0.4, preDelayMs: 0 });
  const long = render({ decaySec: 2.4, preDelayMs: 30 });
  const onset = buffer => buffer.findIndex(sample => Math.abs(sample) > 1e-7);
  const energyAfter = (buffer, seconds) => buffer.subarray(seconds * sampleRate)
    .reduce((energy, sample) => energy + sample * sample, 0);
  assert.equal(onset(short[0]), Math.round(0.0173 * sampleRate));
  assert.equal(onset(long[0]) - onset(short[0]), 1440);
  assert.ok(long[1].some((sample, index) => Math.abs(sample - long[0][index]) > 0.01));
  assert.ok(energyAfter(long[0], 0.8) > 100 * energyAfter(short[0], 0.8));
  assert.ok(energyAfter(long[0], 2) < 1e-4);
  assert.ok(energyAfter(long[0], 0) < 10);
  assert.ok(fdnTailSeconds({ decaySec: 2.4, preDelayMs: 30 }) > 3.6);
});

test('dynamic EQ respects threshold and cut limit while preserving an off-band tone', () => {
  const sampleRate = 48000;
  const frames = sampleRate;
  const output = new Float32Array(frames);
  const sine = (frequency, frame) => Math.sin(2 * Math.PI * frequency * frame / sampleRate);
  const params = normalizeEffectParams('dynamic-eq', { frequencyHz: 1000, q: 4, thresholdDb: -30 });
  const weak = Float32Array.from(output, (_, frame) => 0.002 * sine(1000, frame));
  createDynamicEq(sampleRate, params)([weak], [output]);
  assert.deepEqual(output, weak);

  const signal = Float32Array.from(output, (_, frame) => 0.25 * sine(1000, frame) + 0.125 * sine(5000, frame));
  createDynamicEq(sampleRate, params)([signal], [output]);
  function amplitudeAt(frequency) {
    let sum = 0;
    for (let frame = frames / 2; frame < frames; frame++) sum += output[frame] * sine(frequency, frame);
    return 4 * sum / frames;
  }
  assert.ok(Math.abs(amplitudeDb(amplitudeAt(1000) / 0.25) + 6) < 0.15);
  assert.ok(Math.abs(amplitudeDb(amplitudeAt(5000) / 0.125)) < 0.15);
});

test('group inserts preserve order through migration, reject invalid parameters and roll back', async () => {
  const { migrateV1ToV2, migrateV2ToV1 } = await import('../src/core/migrate-v1.js');
  const { prepareBusEffects } = await import('../src/audio/dsp/route-effects.js');
  const session = new ProjectSession();
  const inserts = ['transient-shaper', 'vca-compressor', 'dynamic-eq'].map(type =>
    ({ id: type, type, enabled: true, params: {} }));
  const busId = session.configureBus({ kind: 'group', name: 'Kit', inserts });
  session.configureTrack({ action: 'add', outputBusId: busId });
  const before = session.getProject();
  const legacy = migrateV2ToV1(before);
  assert.deepEqual(legacy.folders[0].inserts, inserts);
  assert.deepEqual(migrateV1ToV2(legacy).buses[0].inserts, inserts);
  const effects = prepareBusEffects(before, legacy.folders);
  assert.deepEqual(effects.get(legacy.folders[0]).map(e => e.type), inserts.map(e => e.type));
  assert.throws(() => session.configureBus({ busId, inserts: [{ ...inserts[1], params: { ratio: 0 } }] }), /ratio/);
  assert.throws(() => session.configureBus({ busId, kind: 'aux' }), /requires/);
  assert.throws(() => session.configureBus({ busId, inserts: [
    { id: 'room', type: 'reverb', preset: 'fdn-room', enabled: true },
  ] }), /aux/);
  assert.deepEqual(session.getProject(), before);
});

test('VCA mixPct blends compressed wet and dry signals linearly', () => {
  const sampleRate = 48000;
  const frames = sampleRate / 2;
  const peak = 10 ** (-6 / 20);
  const input = new Float32Array(frames).fill(peak);
  const dry = new Float32Array(frames);
  const half = new Float32Array(frames);
  const full = new Float32Array(frames);
  createCompressor(sampleRate, normalizeEffectParams('vca-compressor', { kneeDb: 0, mixPct: 0 }))([input], [dry]);
  createCompressor(sampleRate, normalizeEffectParams('vca-compressor', { kneeDb: 0, mixPct: 50 }))([input], [half]);
  createCompressor(sampleRate, normalizeEffectParams('vca-compressor', { kneeDb: 0, mixPct: 100 }))([input], [full]);
  assert.ok(Math.abs(dry.at(-1) - peak) < 1e-6);
  assert.ok(Math.abs(half.at(-1) - 0.5 * (peak + full.at(-1))) < 1e-6);
});

test('sidechain reconstructs exactly without a key and preserves treble under low-band reduction', async () => {
  const { createDucker } = await import('../src/audio/dsp/sidechain.js');
  const sine = hz => Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * hz * Math.PI / 24000));
  const input = [sine(60), sine(2000)];
  const output = input.map(x => new Float32Array(x.length));
  const duck = createDucker(48000, { maxFreqHz: 150, depthPct: 75 });
  duck(input, [], output);
  assert.deepEqual(output, input);
  duck(input, [sine(55)], output);
  const power = x => x.subarray(24000).reduce((sum, v) => sum + v * v, 0);
  const db = i => 10 * Math.log10(power(output[i]) / power(input[i]));
  assert.ok(db(0) < -6 && Math.abs(db(1)) < 0.3, JSON.stringify([db(0), db(1)]));
});

test('stereo chorus widens mono with exact bypass, saturator produces harmonics without DC', async () => {
  const { createChorus } = await import('../src/audio/dsp/chorus.js');
  const { createSaturator } = await import('../src/audio/dsp/saturator.js');
  const x = Float32Array.from({ length: 48000 }, (_, i) => 0.6 * Math.sin(i * Math.PI / 60));
  const out = [new Float32Array(x.length), new Float32Array(x.length)];
  const params = { mixPct: 0, rateHz: 1, widthPct: 100, depthMs: 4, delayMs: 12, feedbackPct: 20 };
  const chorus = createChorus(48000, params);
  chorus([x], out);
  assert.deepEqual(out[0], x);
  params.mixPct = 60;
  chorus([x], out);
  assert.ok(out[0].some((v, i) => Math.abs(v - out[1][i]) > 0.2));
  createSaturator(48000, { driveDb: 12, bias: 0.2, mixPct: 100, outputDb: 0, toneHz: 8000 })([x], out);
  assert.ok(Math.abs(out[0].reduce((s, v) => s + v) / x.length) < 0.001);
  assert.ok(Math.abs(out[0].reduce((s, v, i) => s + v * Math.sin(i * Math.PI / 20), 0)) > 100);
});

test('two-band imaging reconstructs unity, removes bass side and widens treble', async () => {
  const { createStereoImager } = await import('../src/audio/dsp/stereo-imager.js');
  const { measureLowBandSideDbfs } = await import('../src/audio/analysis/spectrum.js');
  const left = Float32Array.from({ length: 96000 }, (_, i) =>
    0.45 * Math.sin(i * Math.PI / 300) + 0.15 * Math.sin(i * Math.PI / 6));
  const input = [left, left.map(x => -x)], output = input.map(x => x.slice());
  const params = { crossoverHz: 160, lowWidthPct: 100, highWidthPct: 100, mixPct: 100 };
  const process = createStereoImager(48000, params);
  process(input, output);
  assert.deepEqual(output, input);
  params.lowWidthPct = 0;
  params.highWidthPct = 150;
  process(input, output);
  assert.ok(measureLowBandSideDbfs(output, 48000) < -45);
  const treble = x => Math.abs(x.reduce((s, v, i) => s + v * Math.sin(i * Math.PI / 6), 0));
  assert.ok(treble(output[0]) > 1.4 * treble(left));
});

test('linked bus limiter bounds +6 dB bursts across quantum boundaries', async () => {
  const { createBusLimiter } = await import('../src/audio/dsp/bus-limiter.js');
  const limit = createBusLimiter(48000, normalizeEffectParams('bus-limiter', { ceilingDb: -3 }));
  const burst = Float32Array.from({ length: 128 }, (_, i) => i > 90 ? 2 : 0);
  const out = [new Float32Array(128), new Float32Array(128)];
  limit([burst, burst.map(x => x * 0.25)], out);
  assert.equal(Math.max(...out[0]), 0);
  limit([], out);
  assert.ok(Math.max(...out[0]) <= 10 ** (-2.95 / 20) && Math.max(...out[0]) > 0.6);
  assert.ok(Math.max(...out[1]) < 0.2);
});

test('externally keyed EQ and VCA never self-detect and respond to a separate tone', () => {
  const signal = Float32Array.from({ length: 48000 }, (_, i) => 0.5 * Math.sin(i * Math.PI / 24));
  for (const [type, create] of [['dynamic-eq', createDynamicEq], ['vca-compressor', createCompressor]]){
    const params = normalizeEffectParams(type, { thresholdDb: -35, ...(type === 'dynamic-eq' && { frequencyHz: 1000, maxCutDb: 12 }) });
    const apply = create(48000, params, { externalSidechain: true });
    const output = [new Float32Array(signal.length)];
    for (const key of [undefined, [], [new Float32Array(signal.length)]]){
      apply([signal], output, key);
      assert.deepEqual(output[0], signal);
    }
    apply([signal], output, [signal]);
    assert.ok(Math.max(...output[0].subarray(24000)) < 0.25);
  }
});

test('Web keys reject cycles, invalid effects and dangling sources, removal cleans all strips', () => {
  const s = new ProjectSession();
  for (const trackId of ['a', 'b']) s.configureTrack({ action: 'add', trackId });
  const inserts = [{ id: 'duck', type: 'dynamic-eq', enabled: true, sidechainSourceId: 'a' }];
  assert.throws(() => s.setChannelStrip({ trackId: 'a', inserts }), /Circular/);
  s.setChannelStrip({ trackId: 'b', inserts });
  assert.throws(() => s.setChannelStrip({ trackId: 'a', inserts: [{ ...inserts[0], sidechainSourceId: 'b' }] }), /Circular/);
  assert.throws(() => s.setChannelStrip({ trackId: 'b', inserts: [{ ...inserts[0], type: 'saturator' }] }), /sidechain/);
  s.configureBus({ busId: 'bus', name: 'Group', kind: 'group', inserts });
  s.configureTrack({ action: 'update', trackId: 'a', outputBusId: 'bus' });
  assert.throws(() => s.setChannelStrip({ trackId: 'a', inserts: [{ ...inserts[0], sidechainSourceId: 'bus' }] }), /Circular/);
  s.setMasterChain({ inserts });
  s.configureTrack({ action: 'remove', trackId: 'a' });
  const doc = s.getProject();
  for (const strip of [doc.tracks[0].channel, doc.buses[0], doc.master]) assert.ok(!strip.inserts[0].sidechainSourceId);
});

test('stereo delay bypass and band-limited alternating echoes', () => {
  const input = [new Float32Array(1600), new Float32Array(1600)];
  input[0][0] = 1;
  const output = input.map(x => new Float32Array(x.length));
  for (const mixPct of [0, 100]){
    const p = normalizeEffectParams('stereo-delay', { timeMs: 10, mixPct, modDepthMs: 0, highCutHz: 2000 });
    createStereoDelay(48000, p)(input, output);
    if (!mixPct) assert.deepEqual(output, input);
  }
  const [l, r] = output;
  assert.ok(l[480] > 0 && !r[480] && r[960] > 0 && Math.abs(l[960]) < 1e-5);
  assert.ok(r[960] < l[480] * 0.35 && l[1440] < r[960] * 0.35);
});

test('external gate holds through gaps, closes without key and rejects crossed filters', async () => {
  const { createGateExpander } = await import('../src/audio/dsp/gate-expander.js');
  assert.throws(() => normalizeEffectParams('gate-expander',{ lowCutHz: 2000, highCutHz: 1000 }),/lowCut/);
  const gate = createGateExpander(48000, normalizeEffectParams('gate-expander',{ releaseMs: 5 }), { externalSidechain: true });
  const dry = new Float32Array(9600).fill(1), out = dry.slice();
  gate([dry],[out]);
  assert.ok(Math.abs(out[0]-0.01)<1e-6);
  gate([dry],[out],[dry.map((_,i) => i < 2000 ? Math.sin(i/8) : 0)]);
  assert.ok(out[3000] > 0.99 && out.at(-1) < 0.011);
});

test('de-esser suppresses sibilance and preserves the 200 Hz fundamental', async () => {
  const { createDeEsser } = await import('../src/audio/dsp/de-esser.js');
  const tone = (i,f) => Math.sin(i*2*Math.PI*f/48000);
  const dry = Float32Array.from({ length: 24000 }, (_,i) => 0.3*tone(i,200)+0.6*tone(i,7500));
  const out = dry.slice();
  createDeEsser(48000,normalizeEffectParams('de-esser',{ frequencyHz: 7500 }))([dry],[out]);
  const level = (x,f) => x.subarray(12000).reduce((n,v,i) => n+v*tone(i,f),0);
  const delta = f => 20*Math.log10(level(out,f)/level(dry,f));
  assert.ok(Math.abs(delta(200)) < 0.2 && delta(7500) < -4);
});

const wave = hz=>Float32Array.from({length:48000},(_,i)=>Math.sin(2*Math.PI*i*hz/48000));
const level = signal=>10*Math.log10(signal.slice(24000).reduce((a,x)=>a+x*x,0)/24000);

test('Multiband unity reconstruction, independent external key and crossover validation',()=>{
  assert.throws(()=>normalizeEffectParams('multiband-compressor',{lowCrossoverHz:800,highCrossoverHz:800}),/lowCrossover/);
  const key = wave(80);
  for (const hz of [80,160,2000,2800,8000]){
    const x = wave(hz);
    function run(params,sidechain){
      const y = new Float32Array(x.length);
      createMultibandCompressor(48000,normalizeEffectParams('multiband-compressor',params),
        {externalSidechain:true})([x],[y],sidechain);
      return y;
    }
    assert.deepEqual(run({mixPct:0},[key]),x);
    for (const y of [run({ratio:1},[key]),run({},[]),run({},[new Float32Array(x.length)])])
      assert.ok(Math.abs(level(y)-level(x))<.05);
    const delta = level(run({lowThresholdDb:-28},[key]))-level(x);
    if (hz===80) assert.ok(delta<-4,delta);
    if (hz>=2000) assert.ok(Math.abs(delta)<.25,delta);
  }
});

test('Stereo phaser decorrelates broadband material without DC and bypasses exactly',()=>{
  const x = Float32Array.from({length:48000},(_,i)=>.4*Math.sin(i*i*.014));
  const y = [x.slice(),x.slice()];
  const params = normalizeEffectParams('stereo-phaser',{mixPct:0});
  const run = createStereoPhaser(48000,params);
  run([x,x],y);
  assert.deepEqual(y,[x,x]);
  params.mixPct = 50;
  run([x,x],y);
  const dot = (a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
  assert.ok(dot(...y)/Math.sqrt(dot(y[0],y[0])*dot(y[1],y[1]))<.98);
  for (const signal of y) assert.ok(Math.abs(signal.reduce((s,v)=>s+v,0)/signal.length)<.005);
});

test('Dynamic boost is opt-in for self and external detection',()=>{
  const x = wave(1000);
  const params = normalizeEffectParams('dynamic-eq',{frequencyHz:1000,q:5});
  const run = (maxBoostDb,key,input=x)=>{
    const y = new Float32Array(x.length);
    createDynamicEq(48000,{...params,maxBoostDb},{externalSidechain:!!key})([input],[y],key);
    return y;
  };
  assert.deepEqual(run(0),run(undefined));
  assert.deepEqual(run(6,[]),x);
  for (const key of [undefined,[x]]) assert.ok(level(run(6,key))-level(x)>5.9);
  assert.ok(Math.abs(level(run(6,[x],wave(100)))-level(x))<.1);
});
