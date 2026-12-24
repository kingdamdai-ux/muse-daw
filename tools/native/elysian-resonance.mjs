import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HybridBackend } from '../../mcp/backends/hybrid.mjs';
import { SessionStore } from '../../mcp/session-store.mjs';
import { createToolHandler } from '../../mcp/tools/index.mjs';
import { registerSurge } from './register-surge.mjs';

export const defaultSource = '.tmp/Astral-M16-verified/Astral-Convergence.musepack.zip';

// Exercise restoration and spatial mixing on existing session material.
// The final four bars repeat the source finale.
export async function renderElysianValidation(call, sourcePath, dir) {
  await call('project_manage',{action:'load',path:sourcePath});
  const overview = await call('project_get_overview',{});
  const lead = overview.tracks.find(t=>t.role==='lead' && t.kind==='instrument');
  if (!lead) throw new Error('Expected a monophonic lead in the source session');
  await mkdir(dirname(dir),{recursive:true});
  await mkdir(dir);
  const file = suffix=>join(dir,'Elysian-Validation'+suffix);
  await call('arrangement_edit',{action:'duplicate_range',startBar:49,endBar:52,targetBar:53});
  const take = await call('track_bounce',{sourceId:lead.id,startBar:5,endBar:8,targetStartBar:5,mode:'dry',name:'Lead print'});
  const restoration = await call('audio_clean',{trackId:take.trackId,highpassHz:35,declick:true});
  await call('mixer_set_channel',{trackId:take.trackId,mute:true});
  const harmonies = await call('audio_harmonize',{sourceTrackId:take.trackId,startBar:5,endBar:8,voicing:'triad',
    outputBusId:'synths',namePrefix:'Lead harmony'});
  const impulse = await call('ir_configure',{busId:'cathedral-ir',space:'cathedral',decaySec:3.4,preDelayMs:28,gainDb:-21});
  const effect = (type,params)=>({id:type,type,enabled:true,params});
  await call('bus_configure',{busId:'shimmer',kind:'aux',gainDb:-24,inserts:[effect('shimmer-reverb',{decaySec:3.2})]});
  for (const {trackId} of harmonies.tracks) await call('mixer_set_channel',{trackId,gainDb:-19,
    inserts:[effect('stereo-flanger',{mixPct:19})],sends:[{busId:impulse.busId,gainDb:-12},{busId:'shimmer',gainDb:-14}]});
  const mixing = await call('audio_auto_mix',{autoMonoBass:true,autoDeEss:true,autoSectionRide:true,unmask:false});
  const mastering = await call('audio_auto_master',{profile:'streaming',warmthPct:22});
  const harmony = await call('harmony_analyze',{});
  const report = await call('audio_analyze_mix',{includeDelivery:true,includeSections:true,includeBarMetrics:true,includeStems:true});
  for (const ext of ['.muse.json','.musepack.zip']) await call('project_manage',{action:'save',path:file(ext)});
  for (const [suffix,format,options] of [
    ['.wav','wav24_48k'],['-16bit-dithered.wav','wav16',{dither:true}],['.flac','flac24'],['.mid','midi'],
    ['-stems.zip','wav24_48k',{stems:true}],['-bus-stems.zip','wav24_48k',{stems:true,stemMode:'buses',includeReturns:true}],
  ]) await call('audio_export',{outputPath:file(suffix),format,...options});
  const result = { ...report,mixing,mastering,harmony,restoration,harmonies,impulse };
  await writeFile(file('-analysis.json'),JSON.stringify(result,null,2));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const local = await mkdtemp(join(tmpdir(),'muse-elysian-')), store = new SessionStore();
  let backend;
  try {
    backend = new HybridBackend({mapPath:await registerSurge(local,{includeEffects:true})});
    const report = await renderElysianValidation(createToolHandler(store,backend),
      resolve(process.argv[3] ?? defaultSource),resolve(process.argv[2] ?? '.tmp/Elysian-Validation'));
    console.log(report.delivery);
  } finally {
    await backend?.dispose();
    await store.dispose();
    await rm(local,{recursive:true,force:true});
  }
}
