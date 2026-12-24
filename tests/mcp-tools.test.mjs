import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AudioBackendAdapter } from '../mcp/backends/backend-interface.mjs';
import { ClapBackend } from '../mcp/backends/clap.mjs';
import { WebHeadlessBackend } from '../mcp/backends/web-headless.mjs';
import { serverConfig } from '../mcp/server-config.mjs';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { startClient } from './mcp-client.mjs';

test('MCP selects CLAP only for an explicit Windows x64 request', () => {
  assert.ok(serverConfig().backend instanceof WebHeadlessBackend);
  assert.ok(serverConfig('web').backend instanceof WebHeadlessBackend);
  assert.ok(serverConfig('clap', 'win32', 'x64').backend instanceof ClapBackend);
  assert.throws(() => serverConfig('clap', 'linux', 'x64'), /Windows x64/);
  assert.throws(() => serverConfig('clap', 'win32', 'arm64'), /Windows x64/);
  assert.throws(() => serverConfig(''), /MUSE_AUDIO_BACKEND/);
});

test('MCP fails startup for unknown backends without writing to stdout', () => {
  const server = fileURLToPath(new URL('../mcp/server.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [server], {
    env: { ...process.env, MUSE_AUDIO_BACKEND: 'unknown' },
    input: '', encoding: 'utf8', windowsHide: true, timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /MUSE_AUDIO_BACKEND/);
});

test('explicit web startup keeps the Route A catalog and export formats', async t => {
  const { request, call } = startClient(t, { MUSE_AUDIO_BACKEND: 'web' });
  const { tools } = await request('tools/list');
  const formats = tools.find(tool => tool.name === 'audio_export').inputSchema.properties.format.enum;
  assert.ok(formats.includes('mp3') && formats.includes('wav24_48k'));
  const { sounds } = await call('catalog_search_sounds', { query: 'sfz-grand-piano' });
  assert.equal(sounds[0].patchId, 'sfz-grand-piano');
});

test('MCP tool arguments are validated before editing the project', async () => {
  const call = createToolHandler(new SessionStore(), new AudioBackendAdapter());
  await assert.rejects(call('project_manage', { action: 'load' }), /missing path/);
  await assert.rejects(call('track_configure', null), /expected object/);
  await assert.rejects(call('track_configure', { action: 'add', instrument: {} }), /missing patchId/);
  const { trackId } = await call('track_configure', { action: 'add' });
  await assert.rejects(call('clip_write', {
    trackId, startBar: 1, endBar: 1, notes: [{ pitch: 60, velocity: 90, duration: 1 }],
  }), /expected one of the allowed forms/);
  assert.deepEqual((await call('clip_read', { trackId, startBar: 1, endBar: 1 })).notes, []);
});

test('loading V1 migrates to IR v2 and failed loads preserve the current session', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-project-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'project.json');
  await writeFile(path, JSON.stringify({ title: 'V1 project', bpm: 90, stepCount: 32, tracks: [] }));
  const store = new SessionStore();
  const migrated = await store.manage({ action: 'load', path });
  assert.equal(migrated.schema, 'muse-daw.project/v2');
  assert.equal(migrated.transport.ppqn, 960);
  assert.equal(migrated.transport.initialBpm, 90);
  assert.equal(migrated.transport.totalBars, 2);
  const { snapshotId } = await store.manage({ action: 'snapshot' });
  await writeFile(path, '{}');
  await assert.rejects(store.manage({ action: 'load', path }), /Expected a MuseProject/);
  assert.deepEqual(store.session.getOverview({ includeBarSummary: false }), migrated);
  assert.deepEqual(await store.manage({ action: 'restore', snapshotId }), migrated);
});

test('audio_compare_reference analyzes WAV and 24-bit FLAC without mutating project assets and validates kit mix schema', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-ref-unit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sr = 48000;
  const frames = sr * 4;
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(sr, 24); wav.writeUInt32LE(sr * 4, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) {
    const low = 0.2 * Math.sin(2 * Math.PI * 110 * i / sr);
    const high = 0.1 * Math.sin(2 * Math.PI * 3000 * i / sr);
    wav.writeInt16LE(Math.round((low + high) * 32767), 44 + i * 4);
    wav.writeInt16LE(Math.round((low - high) * 32767), 46 + i * 4);
  }
  const wavPath = join(dir, 'ref.wav');
  await writeFile(wavPath, wav);

  const { analyzeReferenceAudio } = await import('../mcp/reference-compare.mjs');
  const refMetrics = await analyzeReferenceAudio(wavPath);
  const flacMetrics = await analyzeReferenceAudio('assets/instruments/sfz-acoustic-kit/samples/mid_kick_snon_vl4_rr1.flac', { maxSeconds: 1.0 });
  assert.equal(flacMetrics.sampleRate, 48000);
  assert.ok(flacMetrics.durationSec <= 1.001 && flacMetrics.durationSec > 0.5);

  class MockCompareBackend extends AudioBackendAdapter {
    async analyzeMix() {
      const gainDb = -6;
      return {
        range: { startBar: 1, endBar: 2, sampleRate: sr, durationSec: 4 },
        master: {
          ...refMetrics,
          integratedLufs: refMetrics.integratedLufs + gainDb,
          rmsDbfs: refMetrics.rmsDbfs + gainDb,
          truePeakDbtp: refMetrics.truePeakDbtp + gainDb,
          bandRmsDbfs: Object.fromEntries(Object.entries(refMetrics.bandRmsDbfs)
            .map(([band, db]) => [band, Number.isFinite(db) ? db + gainDb : db])),
        },
        stems: [],
      };
    }
  }

  const store = new SessionStore();
  const call = createToolHandler(store, new MockCompareBackend());
  const cmp = await call('audio_compare_reference', { referencePath: wavPath });
  assert.ok(Math.abs(cmp.delta.integratedLufs - (-6)) < 1e-6);
  for (const val of Object.values(cmp.delta.normalizedBandDeltaDb)) {
    if (val !== null) assert.ok(Math.abs(val) < 1e-6, `Expected 0 loudness-normalized band delta, got ${val}`);
  }
  assert.deepEqual(store.session.getProject().assets ?? {}, {});

  await assert.rejects(call('track_configure', {
    action: 'add', instrument: { patchId: 'sfz-acoustic-kit', params: { kit: { cowbell: { gainDb: 2 } } } },
  }), /unexpected property cowbell/);
  await assert.rejects(call('track_configure', {
    action: 'add', instrument: { patchId: 'sfz-acoustic-kit', params: { kit: { kick: { gainDb: 30 } } } },
  }), /number out of range/);
  const { trackId } = await call('track_configure', {
    action: 'add', instrument: { patchId: 'sfz-acoustic-kit', params: { kit: { kick: { gainDb: 2, pan: 0 }, 'closed-hihat': { gainDb: -3, pan: 0.4 } } } },
  });
  assert.ok(trackId);
});

test('auto mastering commits once and leaves undo and redo intact on failure or silence', async () => {
  const store = new SessionStore();
  const levels = [-21, -14, -13];
  const call = createToolHandler(store, { analyzeMix: async ({ includeStems }) => {
    assert.equal(includeStems, false);
    return { master: { integratedLufs: levels.shift(), truePeakDbtp: -1.1 } };
  } });
  await call('project_manage', { action: 'create' });
  const original = store.session.getProject();
  const result = await call('audio_auto_master', { sideHighpassHz: 125 });
  assert.equal(result.iterations, 2);
  assert.equal(result.master.eq.bands[0].channel, 'side');
  assert.ok(store.session.undo());
  assert.deepEqual(store.session.getProject(), original);
  await assert.rejects(call('audio_auto_master'), /silent/);
  levels.push(-20, -20, -20, -20, -20, -20);
  await assert.rejects(call('audio_auto_master'), /not reached/);
  assert.deepEqual(store.session.getProject(), original);
  assert.ok(store.session.redo());
  assert.deepEqual(store.session.getProject().master, result.master);
});

test('auto mix preserves existing processing, respects roles and commits only after the final measurement', async () => {
  const store = new SessionStore();
  let fail = false, silent = false;
  const call = createToolHandler(store, { analyzeMix: async ({ project, includeStems, includeMasking }) => {
    const tracks = project.tracks.map(t => ({ trackId: t.id }));
    const adjusted = project.tracks[0].channel.gainDb !== 0;
    if (fail && adjusted && includeStems) throw new Error('Render failed');
    return {
      master: { integratedLufs: silent ? null : -19, truePeakDbtp: project.tracks[0].channel.gainDb - 2 },
      stems: tracks.map((t, i) => ({ ...t, integratedLufs: [-18, -12, -24][i] })),
      ...(includeMasking && { masking: { findings: [
        { tracks: tracks.slice(0, 2), lowHz: 200, highHz: 800, score: 0.95 },
        { tracks: tracks.slice(1, 3), lowHz: 100, highHz: 900, score: 0.5 },
      ] } }),
    };
  } });
  for (const role of ['lead', 'pad', 'bass']) await call('track_configure', { action: 'add', role });
  const trackId = store.session.getProject().tracks[1].id;
  const band = { type: 'peaking', gainDb: -1, freqHz: 900, q: 1 };
  await call('mixer_set_channel', { trackId, eq: { enabled: true, bands: [band] },
    inserts: [{ id: 'glue', type: 'vca-compressor', enabled: true }] });
  const original = store.session.getProject();
  const result = await call('audio_auto_mix', {});
  assert.equal(result.after.truePeakDbtp, -6);
  const [lead, pad, bass] = store.session.getProject().tracks.map(t => t.channel);
  assert.equal(lead.eq.bands[0].freqHz, 110);
  assert.equal(pad.eq.bands[0].freqHz, 85);
  assert.deepEqual(pad.eq.bands[1], band);
  assert.equal(pad.gainDb, lead.gainDb - 9);
  assert.equal(bass.eq, undefined);
  assert.equal(bass.inserts[0].id, 'auto-mono-bass');
  assert.equal(bass.inserts[0].params.lowWidthPct, 0);
  assert.deepEqual(pad.inserts.map(f => f.id), ['glue', 'auto-unmask']);
  assert.equal(pad.inserts[1].params.frequencyHz, 400);
  assert.equal(pad.inserts[1].sidechainSourceId, original.tracks[0].id);
  assert.ok(store.session.undo());
  assert.deepEqual(store.session.getProject(), original);
  fail = true;
  await assert.rejects(call('audio_auto_mix', {}), /Render failed/);
  silent = true;
  await assert.rejects(call('audio_auto_mix', {}), /silence/);
  assert.deepEqual(store.session.getProject(), original);
  assert.ok(store.session.redo());
  assert.deepEqual(store.session.getProject().tracks[1].channel, pad);
});

test('autoDeEss targets bright stems only when requested', async () => {
  const store = new SessionStore();
  const call = createToolHandler(store, { analyzeMix: async () => ({
    master: { integratedLufs: -16, truePeakDbtp: -6 }, stems: [{ trackId: 'hat', integratedLufs: -20,
      bandRmsDbfs: { brilliance_6k_12k: -25, mid_400_2k: -35 } }],
  }) });
  await call('track_configure',{ action: 'add', trackId: 'hat' });
  const active = () => store.session.getProject().tracks[0].channel.inserts?.filter(f => f.id === 'auto-deess').length ?? 0;
  await call('audio_auto_mix',{});
  assert.equal(active(),0);
  await call('audio_auto_mix',{ autoDeEss: true });
  assert.equal(active(),1);
  store.session.undo();
  assert.equal(active(),0);
});

test('Section riding measures applied absolute gain lanes in one undo and preserves manual lanes',async()=>{
  const store = new SessionStore();
  const master = {integratedLufs:-15,truePeakDbtp:-6};
  let measured;
  const call = createToolHandler(store,{analyzeMix:async({project,includeStems})=>{
    measured = project;
    return {master,stems:includeStems ? project.tracks.map(t=>({trackId:t.id,integratedLufs:-21})) : []};
  }});
  await call('arrangement_set_structure',{totalBars:4,sections:[
    {id:'intro',name:'Intro',startBar:1,endBar:2},{id:'full',name:'Full',startBar:3,endBar:4}]});
  for (const [id,role,bar] of [['main','lead',1],['pad','pad',3],['manual','vocal',3]]) {
    await call('track_configure',{action:'add',trackId:id,role});
    await call('mixer_set_channel',{trackId:id,gainDb:-10});
    await call('clip_write',{trackId:id,startBar:bar,endBar:bar,notes:[{bar,pitch:60,velocity:100,duration:480}]});
    if (id==='main') await call('clip_write',{trackId:id,startBar:3,endBar:3,notes:[{bar:3,pitch:60,velocity:100,duration:480}]});
  }
  await call('automation_write',{targetId:'manual',param:'vol',points:[{tick:0,value:.35}]});
  const before = store.session.getProject();
  const legacy = await call('audio_auto_mix',{balanceRoles:false,unmask:false});
  assert.ok(!('sectionRides' in legacy));
  store.session.undo();
  const result = await call('audio_auto_mix',{balanceRoles:false,unmask:false,autoSectionRide:true,maxRideDb:2});
  assert.deepEqual(result.sectionRides.map(r=>r.trackId),['main','pad']);
  const project = store.session.getProject();
  assert.deepEqual(project,measured);
  assert.equal(project.tracks[2].automation.vol.points[0].value,.35);
  assert.ok(Math.abs(Math.max(...project.tracks[0].automation.vol.points.map(p=>p.value))-10**(-8/20))<1e-10);
  store.session.undo();
  assert.deepEqual(store.session.getProject(),before);
});

test('Mastering profiles resolve targets and respect explicit overrides',async()=>{
  for (const [profile,target] of Object.entries({apple_music:-16,ebu_r128:-23,dynamic_film:-18,streaming:-14,club_loud:-9.5})){
    const levels = [-20,target];
    const call = createToolHandler(new SessionStore(),{analyzeMix:async()=>({
      master:{integratedLufs:levels.shift(),truePeakDbtp:-2}
    })});
    const result = await call('audio_auto_master',{profile,glueMultiband:false,warmthPct:7});
    assert.equal(result.profile,profile);
    assert.equal(result.master.quality.saturation.warmth,7);
    assert.ok(!result.master.multiband?.enabled);
    assert.equal(result.iterations,1);
  }
});
