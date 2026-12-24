import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { packZipEntries, unpackZipBytes } from '../src/core/zip.js';
import { WebHeadlessBackend } from '../mcp/backends/web-headless.mjs';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { encodeWav } from '../src/audio/render-engine.js';

test('UTF-8 ZIP validates directory, names, CRC and actual deflate output', async () => {
  const bytes = Buffer.alloc(5000, 123);
  const entry = { name: '鍵盤.wav', bytes };
  const zip = Buffer.from(packZipEntries([entry]));
  assert.ok(bytes.equals((await unpackZipBytes(zip)).get(entry.name)));
  for (const name of ['../evil.wav', '/path', 'D:/test', 'dir\\test']) {
    assert.throws(() => packZipEntries([{ name, bytes }]), /unsafe/);
  }
  assert.throws(() => packZipEntries([entry, entry]), /duplicate/);
  await assert.rejects(unpackZipBytes(zip, { maxEntries: 0 }), /count/);
  await assert.rejects(unpackZipBytes(zip, { maxTotalBytes: 50 }), /limit/);
  const start = 30 + Buffer.byteLength(entry.name);
  const compressed = deflateRawSync(bytes);
  const deflated = Buffer.concat([zip.subarray(0, start), compressed, zip.subarray(start + bytes.length)]);
  const dir = start + compressed.length;
  deflated.writeUInt32LE(dir, deflated.length - 6);
  for (const offset of [0, dir + 2]){
    deflated.writeUInt16LE(8, offset + 8);
    deflated.writeUInt32LE(compressed.length, offset + 18);
  }
  assert.ok(bytes.equals((await unpackZipBytes(deflated)).get(entry.name)));
  for (const offset of [0, dir + 2]) deflated.writeUInt32LE(30, offset + 22);
  await assert.rejects(unpackZipBytes(deflated), /limit/);
  zip[start] ^= 1;
  await assert.rejects(unpackZipBytes(zip), /CRC/);
  const bad = Buffer.from(packZipEntries([{ name: 'aa/evil.wav', bytes }]));
  for (const offset of [30, 30 + 11 + bytes.length + 46]) bad.write('..', offset);
  await assert.rejects(unpackZipBytes(bad), /unsafe/);
});

function client(t){
  const store = new SessionStore(), backend = new WebHeadlessBackend();
  t.after(async () => { await backend.dispose(); await store.dispose(); });
  return { store, call: createToolHandler(store, backend) };
}

test('fresh sessions restore both sample zones and audio clips after original deletion', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-pack-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { call } = client(t);
  const path = join(dir, 'input.wav');
  const x = Float32Array.from({ length: 14400 }, (_, i) => 0.15 * Math.sin(440 * Math.PI * i / 24000));
  const wav = encodeWav({ length: x.length, numberOfChannels: 2, sampleRate: 48000, getChannelData: () => x });
  await writeFile(path, new Uint8Array(await wav.arrayBuffer()));
  const { trackId } = await call('track_configure', { action: 'add' });
  await call('sampler_configure', { trackId, zones: [{ path, lowPitch: 60, oneShot: true }] });
  await call('clip_write', { trackId, startBar: 1, endBar: 1, notes: [{ tick: 960, pitch: 60, duration: 480, velocity: 96 }] });
  const audio = await call('track_configure', { action: 'add', kind: 'audio' });
  await call('audio_clip_write', { trackId: audio.trackId, path, startBar: 1 });
  const { master } = await call('audio_analyze_mix');
  const json = join(dir, 'Song.muse.json'), pack = join(dir, 'Song.musepack.zip');
  await call('project_manage', { action: 'save', path: json });
  assert.equal((await call('project_manage', { action: 'save', path: pack })).bundledAssets, 1);
  assert.doesNotMatch(await readFile(json, 'utf8'), /base64|input.wav|muse-pack-/i);
  await rm(path);
  for (const file of [json, pack]){
    const fresh = client(t);
    await fresh.call('project_manage', { action: 'load', path: file });
    assert.deepEqual((await fresh.call('audio_analyze_mix')).master, master);
  }
  const entries = await unpackZipBytes(await readFile(pack));
  const [name, sample] = [...entries].find(([key]) => key.startsWith('assets/'));
  sample[100] ^= 1;
  await writeFile(pack, packZipEntries([...entries].map(([name, bytes]) => ({ name, bytes }))));
  await assert.rejects(call('project_manage', { action: 'load', path: pack }), /SHA-256/);
  await writeFile(join(dir, 'Song.assets', name.slice(7)), sample);
  await assert.rejects(call('project_manage', { action: 'load', path: json }), /SHA-256/);
});

test('track and group bounce are atomic, exactly bar sized and reusable by asset ID', async t => {
  const { call, store } = client(t);
  await call('arrangement_set_structure', { totalBars: 3 });
  const { busId } = await call('bus_configure', { kind: 'group', name: 'Band', gainDb: -8 });
  const { trackId: sourceId } = await call('track_configure', { action: 'add', outputBusId: busId });
  await call('clip_write', { trackId: sourceId, startBar: 1, endBar: 1,
    notes: [{ tick: 0, pitch: 69, velocity: 110, duration: 960 }] });
  const original = store.session.getProject();
  await assert.rejects(call('track_bounce', { sourceId, endBar: 2, targetStartBar: 3 }), /exceeds/);
  await assert.rejects(call('track_bounce', { sourceId: busId, mode: 'dry' }), /group/);
  for (const id of [sourceId, busId]){
    const bounce = await call('track_bounce', { sourceId: id, endBar: 1, targetStartBar: 2, muteSource: true });
    const sliced = await call('audio_slice', { assetId: bounce.assetId, target: 'timeline', mode: 'grid', sliceBeats: 0.5 });
    const cuts = store.session.getProject().tracks.find(t => t.id === sliced.trackId).clips;
    assert.equal(cuts.length, 8);
    assert.ok(cuts.every(c => c.audioAssetId === bounce.assetId));
    store.session.undo();
    assert.equal(bounce.startTick, 3840);
    assert.equal(bounce.durationTicks, 3840);
    const doc = store.session.getProject();
    assert.ok(id === sourceId ? doc.tracks[0].channel.mute : doc.buses[0].mute);
    assert.ok(Number.isFinite((await call('audio_analyze_mix', { startBar: 2, endBar: 2 })).master.integratedLufs));
    assert.ok(store.session.undo());
    assert.deepEqual(store.session.getProject(), original);
    store.session.redo();
    await call('audio_clip_write', { trackId: bounce.trackId, assetId: bounce.assetId, startBar: 3, warp: true, reverse: true });
    assert.ok(Number.isFinite((await call('audio_analyze_mix', { startBar: 3, endBar: 3 })).master.integratedLufs));
    store.session.undo();
    store.session.undo();
  }
});

test('one-shot note 36 cannot leak the later slices of a shared buffer', async t => {
  const { call } = client(t);
  const dir = await mkdtemp(join(tmpdir(), 'slice-render-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'source.wav'), outputPath = join(dir, 'out.wav');
  const pcm = Float32Array.from({ length: 48000 }, (_, i) =>
    0.5 * Math.sin(2 * Math.PI * [110, 440, 1760, 3520][Math.floor(i / 12000)] * i / 48000));
  const wav = encodeWav({ length: pcm.length, numberOfChannels: 2, sampleRate: 48000, getChannelData: () => pcm });
  await writeFile(path, new Uint8Array(await wav.arrayBuffer()));
  await call('arrangement_set_structure', { totalBars: 1, initialBpm: 120 });
  const { trackId } = await call('audio_slice', { path, mode: 'grid', writeMidiPattern: false });
  await call('clip_write', { trackId, startBar: 1, endBar: 1, notes: [{ pitch: 36, tick: 0, velocity: 100, duration: 1920 }] });
  await call('audio_export', { outputPath, format: 'wav24_48k' });
  const { decodeAudioFilePcm } = await import('../mcp/reference-compare.mjs');
  const { channels: [ch] } = await decodeAudioFilePcm(outputPath);
  assert.ok(ch.subarray(0, 10000).some(v => Math.abs(v) > 0.01));
  assert.ok(ch.subarray(13000, 48000).every(v => Math.abs(v) < 0.0001));
});

test('Web autoMonoBass reduces wide low notes and leaves manual inserts intact', async t => {
  const { call, store } = client(t);
  await call('arrangement_set_structure', { totalBars: 1 });
  const { trackId } = await call('track_configure', { action: 'add', role: 'bass' });
  await call('mixer_set_channel', { trackId, inserts: [{ id: 'manual', type: 'saturator', enabled: false }] });
  await call('clip_write', { trackId, startBar: 1, endBar: 1, notes: [
    { pitch: 33, tick: 0, velocity: 100, duration: 3200, pan: -1 },
    { pitch: 36, tick: 0, velocity: 100, duration: 3200, pan: 1 }] });
  const measure = () => call('audio_analyze_mix', { includeBarMetrics: true, includeStems: true });
  const before = await measure();
  assert.equal(before.bars.length, 1);
  const original = store.session.getProject();
  await call('audio_auto_mix', { unmask: false });
  const after = await measure();
  assert.ok(after.stems[0].stereo.lowBandSideDbfs < before.stems[0].stereo.lowBandSideDbfs - 20);
  assert.deepEqual(store.session.getProject().tracks[0].channel.inserts.map(f => f.id), ['manual', 'auto-mono-bass']);
  store.session.undo();
  assert.deepEqual(store.session.getProject(), original);
});

test('M15 browser archive reopens with tuned clips and nested group sends in a fresh MCP session', async t => {
  const { writeMusepack, readMusepack } = await import('../src/ui/project-v2.js');
  const dir = await mkdtemp(join(tmpdir(), 'muse-odyssey-'));
  const source = new SessionStore(), fresh = new SessionStore();
  t.after(async () => { await source.dispose(); await fresh.dispose(); await rm(dir,{ recursive:true,force:true }); });
  const s = source.session;
  s.configureBus({ busId:'tape', kind:'aux', inserts:[{id:'delay',type:'stereo-delay',enabled:true}] });
  s.configureBus({ busId:'ensemble', sends:[{busId:'tape',gainDb:-9}] });
  s.configureBus({ busId:'strings', outputBusId:'ensemble' });
  const trackId = s.configureTrack({ action:'add',kind:'audio',outputBusId:'strings' });
  s.writeAudioClip({ trackId, startBar:1, assetId:'a', asset:{kind:'audio',uri:'assets/sample.wav',durationSec:1},
    pitchCorrection:{enabled:true,strengthPct:90,followProjectKey:true} });
  const bytes = await writeMusepack(s.getProject());
  const path = join(dir,'check.musepack.zip');
  await writeFile(path,bytes);
  const { project } = await readMusepack(new Blob([bytes]));
  await fresh.manage({ action:'load',path });
  assert.deepEqual(fresh.session.getProject(),project);
  assert.deepEqual(project,s.getProject());
});

test('M16 browser Musepack round trip preserves separated WAVs and keyed inserts',async t=>{
  const { writeMusepack, readMusepack } = await import('../src/ui/project-v2.js');
  const dir = await mkdtemp(join(tmpdir(),'muse-astral-')), store = new SessionStore();
  t.after(async()=>{await store.dispose(); await rm(dir,{recursive:true,force:true});});
  const pcm = Float32Array.from({length:48000},(_,i)=>.2*Math.sin(i*.01)+.1*Math.sin(i*.11)+(i%3000?0:.3));
  const wav = encodeWav({length:pcm.length,sampleRate:48000,numberOfChannels:2,getChannelData:()=>pcm},'pcm24');
  const path = join(dir,'mix.wav');
  await writeFile(path,new Uint8Array(await wav.arrayBuffer()));
  const {stems} = await store.separate({path});
  store.session.setChannelStrip({trackId:stems[2].trackId,inserts:[
    {id:'duck',type:'multiband-compressor',enabled:true,sidechainSourceId:stems[1].trackId},
    {id:'color',type:'stereo-phaser',enabled:true},{id:'air',type:'dynamic-eq',enabled:true,params:{maxBoostDb:4}},
  ]});
  const bundle = join(dir,'mix.musepack.zip');
  await store.manage({action:'save',path:bundle});
  const {project,assets} = await readMusepack(new Blob([await readFile(bundle)]));
  const result = await readMusepack(new Blob([await writeMusepack(project,{packAssets:assets})]));
  assert.deepEqual(result.project,store.session.getProject());
  assert.equal(assets.size,3);
  assert.deepEqual(result.assets,assets);
  assert.doesNotMatch(JSON.stringify(project),/data:|pluginId|bindings|\.clap|file:/);
});

test('Browser Musepack preserves convolution IR and formant settings for restored audio',async t=>{
  const {writeMusepack,readMusepack} = await import('../src/ui/project-v2.js');
  const dir = await mkdtemp(join(tmpdir(),'muse-ir-browser-')), store = new SessionStore(), fresh = new SessionStore();
  t.after(async()=>{ await store.dispose(); await fresh.dispose(); await rm(dir,{recursive:true,force:true}); });
  const call = createToolHandler(store,{});
  const path = join(dir,'probe.wav'), frames = 48000;
  const signal = Float32Array.from({length:frames},(_,i)=>.13+.4*Math.sin(2*Math.PI*440*i/48000));
  const wav = encodeWav({sampleRate:48000,length:frames,numberOfChannels:1,getChannelData:()=>signal},'pcm24');
  await writeFile(path,new Uint8Array(await wav.arrayBuffer()));
  const take = await call('audio_clean',{path,trackId:'take'});
  const {assetId,busId} = await call('ir_configure',{decaySec:.8});
  await call('audio_clip_write',{trackId:'take',startBar:1,assetId:take.assetId,formantCents:140,preserveFormants:true});
  await call('mixer_set_channel',{trackId:'take',sends:[{busId,gainDb:-8}],
    inserts:[{id:'flange',type:'stereo-flanger',enabled:true}]});
  const original = join(dir,'original.musepack.zip'), output = join(dir,'browser.musepack.zip');
  await store.manage({action:'save',path:original});
  const {project,assets} = await readMusepack(new Blob([await readFile(original)]));
  await writeFile(output,await writeMusepack(project,{packAssets:assets}));
  await fresh.manage({action:'load',path:output});
  assert.deepEqual(fresh.session.getProject(),store.session.getProject());
  assert.equal(project.assets[assetId].kind,'audio-ir');
  assert.equal(project.tracks[0].clips[0].formantCents,140);
  assert.equal(project.tracks[0].clips[0].preserveFormants,true);
  assert.equal(assets.size,2);
});
