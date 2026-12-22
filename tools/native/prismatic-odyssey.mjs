import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';
import { registerSurge } from './register-surge.mjs';

const tick = bar => (bar-1)*3840 - Math.max(0,Math.min(6,bar-25))*960 - Math.max(0,Math.min(6,bar-31))*480;
const sections = [['First Light',1,4],['Spectrum',5,12],['Diffraction',13,16],['Prism',17,24],
  ['Reflections',25,30],['Seven Facets',31,36],['Odyssey',37,48]]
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
];

export async function createPrismaticOdyssey(call, dir){
  await mkdir(dirname(dir), { recursive: true });
  await mkdir(dir);
  const file = suffix => join(dir, 'Prismatic-Odyssey' + suffix);
  await call('project_manage', { action: 'create', title: 'Prismatic Odyssey' });
  await call('arrangement_set_structure', { totalBars: 48, initialBpm: 124, initialKey: { root: 4, scale: 'minor' },
    sections, modulations: [{ bar: 17, root: 7, scale: 'lydian' }, { bar: 37, root: 4, scale: 'major' }],
    timeSignatures: [{ bar: 25, numerator: 6, denominator: 8 }, { bar: 31, numerator: 7, denominator: 8 },
      { bar: 37, numerator: 4, denominator: 4 }],
    tempoMap: [{ tick: tick(25), bpm: 124, curve: 'linear' }, { tick: tick(37), bpm: 132, curve: 'step' }] });
  const styles = ['cinematic','pop','andalusian','royal_road','neo_soul','jazz_ii_v_i','royal_road'];
  const plans = [];
  for (const [i,{startBar,endBar}] of sections.entries()){
    plans.push(await call('harmony_plan',{ mode:'generate',startBar,endBar,style:styles[i],
      extensionLevel: i === 0 ? 'triads' : i === 4 ? 'extended' : 'sevenths', secondaryDominants: i === 3,
      cadence: i === 2 ? 'half' : 'authentic' }));
  }
  const sweep = (targetId, param, values) => call('automation_write', { targetId, param,
    points: sections.map(({ startBar }, i) => ({ tick: tick(startBar), value: values[i], interp: i === 2 ? 'linear' : 'step' })) });
  for (const busId of ['drums-master', 'ensemble', 'synths']){
    const inserts = busId === 'drums-master' ? [{ id: 'guard', type: 'bus-limiter', enabled: true,
      params: { thresholdDb: -5, ceilingDb: -2, softClipPct: 20 } }] :
      busId === 'synths' ? [{ id: 'width', type: 'stereo-imager', enabled: true,
        params: { crossoverHz: 150, lowWidthPct: 0, highWidthPct: 112 } }] : [];
    await call('bus_configure', { busId, kind: 'group', name: busId, inserts });
    await sweep(busId, 'vol', [0.13, 0.55, 0.64, 0.91, 0.46, 0.62, 1]);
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
  await generate(0, 1, 48, 'chords', { voicing: 'drop2', sustainPedal: true, rhythm: 'strum' });
  await generate(1, 5, 48, 'arpeggio', { direction: 'upDown', rateBeats: 0.5, registerMidi: 71, velocity: 80 });
  await generate(2, 5, 48, 'bassline', { style: 'octave', registerMidi: 36 });
  await generate(3, 5, 12, 'drums', { style: 'breakbeat' });
  for (const start of [17, 37]){
    await generate(3, start, start === 37 ? 48 : start + 7, 'drums', { style: 'four_on_floor', fillEveryBars: 4 });
    await generate(7, start, start === 37 ? 48 : start + 7, 'chords', { voicing: 'shell', rhythm: 'offbeat', articulation: 'marcato' });
    await generate(9, start, start === 37 ? 48 : start + 7, 'chords', { voicing: 'shell', rhythm: 'syncopated', velocity: 80 });
  }
  await generate(4, 5, 48, 'melody', { registerMidi: 73, seed: 73, contour: 'wave', density: 0.61 });
  await generate(5, 5, 48, 'countermelody', { registerMidi: 66, seed: 98, referenceTrackId: ids[4], density: 0.85 });
  await generate(6, 1, 48, 'chords', { voicing: 'open', velocity: 72, registerMidi: 60 });
  await generate(8, 1, 48, 'chords', { voicing: 'open', velocity: 78, registerMidi: 62 });
  const pad = { trackId: ids[8], startBar: 1, endBar: 48 };
  const { notes } = await call('clip_read', pad);
  await call('clip_write', { ...pad, notes: notes.map((n, i) => notes[i + 1]?.tick === n.tick ? n :
    { ...n, pan: i % 2 ? -0.35 : 0.35, brightness: 0.62, pressure: 0.25, glideCents: i % 2 ? -38 : 45 }) });
  const { sounds } = await call('catalog_search_sounds', { patchId: 'synth-pad', paramQuery: 'global volume' });
  const control = sounds[0]?.synthParameters.find(p => !p.stepped);
  if (!control) throw new Error('Register Surge XT with named volume controls');
  await call('automation_write',{ targetId:ids[8],param:control.param,
    generator:{ startBar:31,endBar:36,shape:'exp_rise',minValue:0.45,maxValue:0.72 } });
  await call('automation_write',{ targetId:ids[1],param:'pan',
    generator:{ startBar:25,endBar:36,shape:'sine',rateBeats:4,minValue:-0.6,maxValue:0.6 } });
  await call('mixer_set_channel',{ trackId:ids[8], inserts:[{ id:'pulse',type:'gate-expander',enabled:true,
    sidechainSourceId:ids[3], params:{ thresholdDb:-30,rangeDb:-22,holdMs:65,releaseMs:105 } }] });
  await call('mixer_set_channel',{ trackId:ids[4],inserts:[{ id:'silk',type:'de-esser',enabled:true }] });

  const print = async (index,startBar,endBar) => {
    const take = await call('track_bounce',{ sourceId:ids[index],startBar,endBar,mode:'dry' });
    await call('mixer_set_channel',{ trackId:take.trackId,mute:true });
    return take.assetId;
  };
  const keys = await print(0,1,4);
  const detected = await call('harmony_plan',{ mode:'detect_audio',assetId:keys,sourceBpm:124,endBar:4,dryRun:true });
  const matches = detected.chords.filter((c,i) => c.root === plans[0].chords[i]?.root).length;
  if (!matches) throw new Error('No agreement with piano roots: '+JSON.stringify(detected));
  const kit = await print(3,5,6);
  const layer = await call('audio_to_midi',{ mode:'drums',assetId:kit,startBar:13,name:'Split spectrum',
    sourceBpm:124,extractGroove:true,applyGrooveTrackIds:[ids[1]] });
  await call('track_configure',{ action:'update',trackId:layer.trackId,outputBusId:'drums-top' });

  const voice = await call('track_configure',{ action:'add',name:'Glass solo',role:'lead',instrument:{patchId:'basic-sine'} });
  const segments = [], tuning = [];
  for (let pass=0; pass<3; pass++){
    const notes = [];
    for (let bar=35; bar<=38; bar++){
      const motif = bar < 37 ? [67,69,71,74] : [67,71,73,76];
      for (let i=0; i<4; i++) notes.push({ tick:tick(bar)+i*780, pitch:motif[(i+pass)%4],
        detuneCents: i%2 ? 28 : 34, duration:560,velocity:90+pass*7 });
    }
    await call('clip_write',{ trackId:voice.trackId,startBar:35,endBar:38,notes });
    const take = await call('track_bounce',{ sourceId:voice.trackId,startBar:35,endBar:38,name:'Glass take '+(pass+1) });
    const metrics = await call('audio_pitch_correct',{ trackId:take.trackId,followProjectKey:true,strengthPct:90,retuneSpeedMs:18 });
    if (!(metrics.meanAbsCentsAfter < metrics.meanAbsCentsBefore && metrics.outOfScaleNotesAfter === 0))
      throw new Error('Invalid intonation: '+JSON.stringify(metrics));
    tuning.push(metrics);
    segments.push({ sourceTrackId:take.trackId,startBar:[35,36,38][pass],endBar:[35,37,38][pass] });
  }
  await call('track_configure',{ action:'remove',trackId:voice.trackId });
  const comp = await call('track_comp',{ segments,name:'Glass arc',crossfadeMs:25,fadeShape:'equal_power',muteSources:true });
  await call('track_configure',{ action:'update',trackId:comp.trackId,role:'lead',outputBusId:'synths' });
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
    generator:{ startBar:31,endBar:36,shape:'exp_rise',minValue:0.08,maxValue:0.42 } });
  const mixing = await call('audio_auto_mix', { autoMonoBass: true, autoDeEss: true });
  const mastering = await call('audio_auto_master', { targetLufs: -13, ceilingDbtp: -1, glueMultiband: true, warmthPct: 26 });
  const report = await call('audio_analyze_mix', { includeSections: true, includeBarMetrics: true, includeStems: true });
  for (const ext of ['.muse.json', '.musepack.zip']) await call('project_manage', { action: 'save', path: file(ext) });
  await writeFile(file('-analysis.json'), JSON.stringify({ ...report, mixing, mastering, harmony, detected, matches, tuning, pieceCounts: layer.pieceCounts }, null, 2));
  for (const [suffix, format, options] of [
    ['.wav', 'wav24_48k'], ['-16bit-dithered.wav', 'wav16', { dither: true }], ['.flac', 'flac24'], ['.mid', 'midi'],
    ['-stems.zip', 'wav24_48k', { stems: true }],
    ['-bus-stems.zip', 'wav24_48k', { stems: true, stemMode: 'buses', includeReturns: true }],
  ]) await call('audio_export', { outputPath: file(suffix), format, ...options });
  return { ...report, harmony, tuning, matches };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href){
  const local = await mkdtemp(join(tmpdir(), 'muse-odyssey-'));
  const store = new SessionStore();
  let backend;
  try {
    backend = new HybridBackend({ mapPath: await registerSurge(local, { includeEffects: true }) });
    const report = await createPrismaticOdyssey(createToolHandler(store, backend), resolve(process.argv[2] ?? '.tmp/Prismatic-Odyssey'));
    console.table(report.sections, ['name', 'integratedLufs', 'truePeakDbtp']);
    console.log(report.master.integratedLufs, report.master.truePeakDbtp, backend.cacheStats());
  } finally {
    await store.dispose();
    await backend?.dispose();
    await rm(local, { recursive: true, force: true });
  }
}
