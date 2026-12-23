import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';
import { registerSurge } from './register-surge.mjs';

const tick = bar => (bar-1)*3840 - Math.max(0,Math.min(8,bar-25))*960 - Math.max(0,Math.min(6,bar-33))*480;
const sections = [['Orbit',1,4],['Solar wind',5,12],['Dust',13,16],['Apogee',17,24],
  ['Waltz',25,32],['Seven stars',33,38],['Convergence',39,52]]
  .map(([name,startBar,endBar]) => ({ name,startBar,endBar,id:'section-'+startBar }));
const groove = { enabled: true, template: 'swing-54', amountPct: 60 };
const parts = [
  ['Ivory', 'sfz-grand-piano', 'keys', 'ensemble', -0.22, -14],
  ['Gears', 'synth-arp', 'arp', 'synths', 0.25, -18],
  ['Pendulum', 'sfz-electric-bass', 'bass', 'drums-master', 0, -12],
  ['Escapement', 'sfz-acoustic-kit', 'rhythm_drums', 'drums-core', 0, -12],
  ['Orbit', 'synth-lead', 'lead', 'synths', 0, -14],
  ['Chimes', 'wasm-fm-keys', 'keys', 'ensemble', -0.3, -18],
  ['Horizon', 'sfz-strings-ensemble', 'strings', 'strings', 0.18, -18],
  ['Corona', 'sfz-brass-ensemble', 'brass', 'brass', 0.33, -19],
  ['Nebula', 'synth-pad', 'pad', 'synths', 0, -16],
  ['Filigree', 'sfz-acoustic-guitar', 'guitar', 'ensemble', 0.4, -18],
  ['Parallax', 'synth-lead', 'lead', 'synths', -.32, -20],
];

export async function createAstralConvergence(call, dir){
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const file = suffix => join(dir, 'Astral-Convergence' + suffix);
  await call('project_manage', { action: 'create', title: 'Astral Convergence' });
  await call('arrangement_set_structure', { totalBars: 52, initialBpm: 120, initialKey: { root: 0, scale: 'minor' },
    sections, modulations: [{ bar: 17, root: 3, scale: 'lydian' }, { bar: 39, root: 0, scale: 'major' }],
    timeSignatures: [{ bar: 25, numerator: 3, denominator: 4 }, { bar: 33, numerator: 7, denominator: 8 },
      { bar: 39, numerator: 4, denominator: 4 }],
    tempoMap: [{ tick: tick(25), bpm: 120, curve: 'linear' }, { tick: tick(39), bpm: 128, curve: 'step' }] });
  const chords = [];
  for (let bar=1; bar<=52; bar++){
    const cycle = bar<17 ? [[0,'m7'],[8,'maj7'],[3,'maj7'],[10,'7']] :
      bar<39 ? [[3,'maj7'],[5,'7'],[7,'m7'],[0,'m7']] : [[0,'maj7'],[7,'7'],[9,'m7'],[5,'maj7']];
    const [root,quality] = bar===52 ? [0,'major'] : cycle[(bar-1)%4];
    chords.push({tick:tick(bar),duration:tick(bar+1)-tick(bar),root,quality});
  }
  await call('arrangement_set_structure',{chords});
  const sweep = (targetId, param, values) => call('automation_write', { targetId, param,
    points: sections.map(({ startBar }, i) => ({ tick: tick(startBar), value: values[i], interp: i === 2 ? 'linear' : 'step' })) });
  for (const busId of ['drums-master', 'ensemble', 'synths']){
    const inserts = busId === 'drums-master' ? [{ id: 'guard', type: 'bus-limiter', enabled: true,
      params: { thresholdDb: -5, ceilingDb: -2, softClipPct: 20 } }] :
      busId === 'synths' ? [{ id: 'width', type: 'stereo-imager', enabled: true,
        params: { crossoverHz: 150, lowWidthPct: 0, highWidthPct: 112 } }] : [];
    await call('bus_configure', { busId, kind: 'group', name: busId, inserts });
    await sweep(busId, 'vol', [0.08, 0.55, 0.64, 0.91, 0.46, 0.62, 1]);
  }
  for (const [busId,outputBusId] of [['drums-core','drums-master'],['drums-top','drums-master'],
    ['orchestra','ensemble'],['strings','orchestra'],['brass','orchestra']]){
    await call('bus_configure',{ busId,outputBusId,kind:'group' });
  }
  const ids = [];
  for (const [name, patchId, role, outputBusId, pan, gainDb] of parts){
    const { trackId } = await call('track_configure', { action: 'add', name, role, outputBusId, instrument: { patchId },
      ...(['bass','rhythm_drums','arp'].includes(role) && { groove }) });
    ids.push(trackId);
    await call('mixer_set_channel', { trackId, pan, gainDb });
  }
  const generate = (index, startBar, endBar, pattern, params) => call('clip_generate',
    { trackId: ids[index], startBar, endBar, pattern, ...params });
  await generate(0, 1, 52, 'chords', { voicing: 'drop2', sustainPedal: true, rhythm: 'strum' });
  await generate(1, 5, 52, 'arpeggio', { direction: 'upDown', rateBeats: 0.5, registerMidi: 71, velocity: 80 });
  await generate(2, 5, 52, 'bassline', { style: 'octave', registerMidi: 36 });
  await generate(3, 5, 12, 'drums', { style: 'breakbeat' });
  for (const [start,end] of [[17,24],[39,52]]){
    await generate(3,start,end,'drums',{style:'four_on_floor',fillEveryBars:4});
    await generate(7,start,end,'chords',{voicing:'quartal',rhythm:'offbeat',articulation:'marcato'});
    await call('clip_transform',{trackId:ids[7],startBar:start,endBar:end,avoidClashes:true});
    await generate(9,start,end,'chords',{voicing:'shell',rhythm:'syncopated',velocity:80});
  }
  await call('clip_write',{trackId:ids[4],startBar:5,endBar:5,notes:
    [72,79,75,74,70].map((pitch,i)=>({pitch,tick:tick(5)+[0,720,1440,2160,2880][i],duration:560,velocity:106-i*6}))});
  for (const [startBar,endBar,variation] of [[6,24,'sequence'],[25,38,'call_response'],[39,52,'embellish']]){
    await generate(4,startBar,endBar,'motif_develop',{referenceTrackId:ids[4],motifStartBar:5,variation});
  }
  await call('clip_transform',{trackId:ids[4],targetTrackId:ids[10],startBar:17,endBar:52,
    diatonicSteps:2,avoidClashes:true,velocityScale:.8});
  await generate(5, 5, 52, 'countermelody', { registerMidi: 66, seed: 98, referenceTrackId: ids[4], density: 0.85 });
  await generate(6, 5, 52, 'ostinato', { articulation:'staccato',velocity:78,registerMidi:60 });
  await generate(8, 1, 52, 'chords', { voicing: 'spread', velocity: 78, registerMidi: 62 });
  const pad = { trackId: ids[8], startBar: 1, endBar: 52 };
  const { notes } = await call('clip_read', pad);
  await call('clip_write', { ...pad, notes: notes.map((n, i) => notes[i + 1]?.tick === n.tick ? n :
    { ...n, pan: i % 2 ? -0.35 : 0.35, brightness: 0.62, pressure: 0.25, glideCents: i % 2 ? -38 : 45 }) });
  const { sounds } = await call('catalog_search_sounds', { patchId: 'synth-pad', paramQuery: 'global volume' });
  const control = sounds[0]?.synthParameters.find(p => !p.stepped);
  if (!control) throw new Error('Register Surge XT with named volume controls');
  await call('automation_write',{ targetId:ids[8],param:control.param,
    generator:{ startBar:33,endBar:38,shape:'exp_rise',minValue:0.45,maxValue:0.72 } });
  await call('automation_write',{ targetId:ids[1],param:'pan',
    generator:{ startBar:25,endBar:38,shape:'sine',rateBeats:4,minValue:-0.6,maxValue:0.6 } });
  const fx = (type,params={})=>({id:type,type,enabled:true,params});
  await call('bus_configure',{busId:'synths',inserts:[
    fx('stereo-imager',{crossoverHz:150,lowWidthPct:0,highWidthPct:110}),
    {...fx('multiband-compressor',{lowThresholdDb:-35,midThresholdDb:0,highThresholdDb:0}),sidechainSourceId:ids[3]},
  ]});
  await call('mixer_set_channel',{trackId:ids[4],inserts:[fx('dynamic-eq',{frequencyHz:2200,maxBoostDb:3,thresholdDb:-36})]});
  await call('mixer_set_channel',{trackId:ids[5],inserts:[fx('stereo-phaser',{mixPct:32})]});

  // Print a pickup and a four-bar percussion loop, then align its downbeat.
  const pulse = await call('track_configure',{action:'add',name:'Beacon',role:'rhythm_drums',
    instrument:{patchId:'drum-kit'},outputBusId:'drums-top'});
  await call('clip_write',{trackId:pulse.trackId,startBar:1,endBar:5,notes:Array.from({length:16},(_,i)=>({
    pitch:i%4 ? 42 : 36,tick:720+i*960,duration:220,velocity:i%4 ? 86 : 120 }))});
  const kit = await call('track_bounce',{sourceId:pulse.trackId,startBar:1,endBar:5,mode:'dry',muteSource:true});
  await call('mixer_set_channel',{trackId:kit.trackId,mute:true});
  const detected = await call('audio_detect_tempo',{assetId:kit.assetId,alignClip:{trackId:'aligned',startBar:13,durationBeats:16}});
  if (Math.abs(detected.bpm-120)>.5 || Math.abs(Math.round(detected.firstDownbeatSec*48000)-18000)>1200)
    throw new Error('Tempo mismatch: '+JSON.stringify(detected));
  await call('track_configure',{action:'update',trackId:'aligned',outputBusId:'drums-top'});
  const print = await call('track_bounce',{sourceId:'ensemble',startBar:5,endBar:8});
  const separated = await call('audio_separate_stems',{assetId:print.assetId,mode:'3stem',startBar:13,
    outputBusId:'ensemble',muteSourceTrackId:print.trackId,namePrefix:'Stardust'});
  for (const {key,trackId} of separated.stems){
    const inserts = key==='harmonic' ? [fx('stereo-phaser')] : key==='drums' ? [fx('gate-expander')] : [];
    await call('mixer_set_channel',{trackId,inserts,gainDb:-12});
  }
  await call('bus_configure', { busId: 'tape', name: 'Polar echoes', kind: 'aux', gainDb: -9, inserts: [
    { id: 'echo', type: 'stereo-delay', enabled: true, params: { timeMs: 369, mixPct: 100, feedbackPct: 42 } },
    { id: 'warm', type: 'saturator', enabled: true },
    { id: 'key', type: 'vca-compressor', sidechainSourceId: ids[4], enabled: true, params: { thresholdDb: -32, ratio: 5 } },
  ] });
  const harmony = await call('harmony_analyze', {});
  const clashes = harmony.findings.filter(f => f.kind === 'avoid_b9');
  if (clashes.length) throw new Error(JSON.stringify(clashes.slice(0, 3)));
  // Surge XT Effects 1.3.4 reports Reverb 1 at normalized FX Type 0.04.
  await call('bus_configure', { busId: 'sky', kind: 'aux', name: 'Sky', gainDb: -16,
    inserts: [{ id: 'space', type: 'clap-fx', preset: 'surge-xt-fx', enabled: true,
      params: { 'Output Mix': 1, 'FX Type': 0.04 } }] });
  for (const busId of ['synths','ensemble']) await call('bus_configure',{ busId,
    sends:[{busId:'sky',gainDb:-14},{busId:'tape',gainDb:-15}] });
  await call('automation_write',{ targetId:'synths',param:'send:tape',
    generator:{ startBar:33,endBar:38,shape:'exp_rise',minValue:0.08,maxValue:0.42 } });
  const mixing = await call('audio_auto_mix', { autoMonoBass: true, autoDeEss: true });
  const mastering = await call('audio_auto_master', { profile:'streaming', warmthPct:24 });
  const report = await call('audio_analyze_mix', { includeDelivery: true, includeSections: true, includeBarMetrics: true, includeStems: true });
  for (const ext of ['.muse.json', '.musepack.zip']) await call('project_manage', { action: 'save', path: file(ext) });
  await writeFile(file('-analysis.json'), JSON.stringify({ ...report, mixing, mastering, harmony, detected, separated }, null, 2));
  for (const [suffix, format, options] of [
    ['.wav', 'wav24_48k'], ['-16bit-dithered.wav', 'wav16', { dither: true }], ['.flac', 'flac24'], ['.mid', 'midi'],
    ['-stems.zip', 'wav24_48k', { stems: true }],
    ['-bus-stems.zip', 'wav24_48k', { stems: true, stemMode: 'buses', includeReturns: true }],
  ]) await call('audio_export', { outputPath: file(suffix), format, ...options });
  return { ...report, harmony, detected, separated };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href){
  const local = await mkdtemp(join(tmpdir(), 'muse-astral-'));
  const store = new SessionStore();
  let backend;
  try {
    backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
    const report = await createAstralConvergence(createToolHandler(store, backend), resolve(process.argv[2] ?? '.tmp/Astral-Convergence'));
    console.table(report.sections, ['name', 'integratedLufs', 'truePeakDbtp']);
    console.log(report.master.integratedLufs, report.master.truePeakDbtp, backend.cacheStats());
  } finally {
    await store.dispose();
    await backend?.dispose();
    await rm(local, { recursive: true, force: true });
  }
}
