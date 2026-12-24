import { cachedDecode } from './decoded-cache.js';
import { hasTimelineAudio } from './timeline-audio.js';
import { DEFAULT_STEPS, TICKS_PER_STEP, V1_TO_V2_TICK_SCALE } from '../core/constants.js';
import { customAux, findLegacyAuxBus, isProjectV2, migrateV2ToV1 } from '../core/migrate-v1.js';
import { validateProjectV2 } from '../core/schema-v2.js';
import { measureMap, secondsBetweenTicks } from '../core/timeline.js';
import { buildMixAnalysisReport } from './analysis/report.js';
import { createMaskingAnalysis } from './analysis/masking.js';
import { prepareProjectRouteAudio } from './route-project.js';
import {
  audibleTracks, encodeWav, MAX_SAMPLE_BYTES, prepareProjectAudio, renderWav,
  restoreProjectMix, restoreProjectTracks, stemTracks, wavDuration, wavSampleRate,
} from './render-engine.js';

function isLegacyOneShot(project, track){
  const [clip] = track.clips;
  return track.clips.length === 1 && clip.gainDb === undefined && clip.fadeInSec === undefined &&
    clip.fadeOutSec === undefined && !clip.pitchCorrection?.enabled && !clip.fadeShape && !clip.warp && !clip.loop && !clip.sourceBpm && !clip.stretchRatio &&
    !clip.formantCents && !clip.preserveFormants && !clip.reverse && !clip.pitchCents && !clip.pan && !clip.audioOffsetSec && !project.assets?.[clip.audioAssetId]?.uri.startsWith('muse-asset://');
}

export async function toLegacyProject(project, { embedOneShots = false, renderSteps } = {}){
  if (!isProjectV2(project)) return project;
  validateProjectV2(project);
  // The legacy mixer needs a channel strip, but timeline clips bypass V1 sample/hits.
  const tracks = project.tracks.map(track => (hasTimelineAudio(track) && !(embedOneShots && isLegacyOneShot(project, track))) ||
    (track.kind === 'audio' && !track.clips.length && !track.instrument.assetId)
    ? { ...track, kind: 'instrument', instrument: { patchId: 'basic-sine' }, clips: [] } : track);
  const externalAudio = new Map();
  for (const track of tracks){
    if (track.kind !== 'audio') continue;
    const id = track.clips.find(clip => clip.audioAssetId !== undefined)?.audioAssetId ?? track.instrument.assetId;
    const uri = project.assets?.[id]?.uri;
    if (!uri || /^data:[^,]*;base64,/i.test(uri) || externalAudio.has(id)) continue;
    const response = await fetch(uri);
    if (!response.ok) throw new Error(`Could not load audio asset ${id} (HTTP ${response.status})`);
    const blob = await response.blob();
    if (blob.size > MAX_SAMPLE_BYTES) throw new RangeError(`Audio asset ${id} exceeds 12 MiB`);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192){
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    externalAudio.set(id, btoa(binary));
  }
  return migrateV2ToV1({ ...project, tracks }, null, {
    clampToLegacyMaxSteps: false, renderSteps,
    resolveAudioAsset: (_, id) => externalAudio.get(id),
  });
}

const stemUrl = /^\/__muse_stems\/[a-f0-9]{64}\.wav$/;

export async function loadExternalStems(project, tracks, externalStems){
  if (!externalStems) return;
  let decoder;
  await Promise.all(project.tracks.map(async ({ id }, index) => {
    if (!Object.hasOwn(externalStems, id)) return;
    const source = externalStems[id];
    if (typeof source !== 'string') {
      tracks[index].externalStemBuffer = source;
      return;
    }
    const load = async () => {
      const response = await fetch(source, { redirect: 'error' });
      if (!response.ok) throw new Error('Cannot load external stem: ' + id);
      decoder ??= new OfflineAudioContext(2, 1, 48000);
      return decoder.decodeAudioData(await response.arrayBuffer());
    };
    tracks[index].externalStemBuffer = await (stemUrl.test(source) ? cachedDecode(source, load) : load());
  }));
}

async function renderRange({ project, bounce, stemMode, includeReturns, externalStems, startBar = 1, endBar, includeStems, includeMasking = false, wavFormat, onStem }){
  const key = bounce ? null : await masterKey(project, externalStems, startBar, endBar, wavFormat);
  const hit = key && lastMaster?.key === key ? lastMaster : null;
  if (hit && !includeStems && !includeMasking) return { ...hit, buffer: copyMaster(hit.buffer), reused: true };
  // The browser grid counts 16ths. Resolve IR bar boundaries before projecting to V1.
  const measures = isProjectV2(project) ? measureMap(project) : null;
  const stepAt = index => measures[index].tick / (V1_TO_V2_TICK_SCALE * TICKS_PER_STEP);
  const renderSteps = measures ? Math.ceil(stepAt(measures.length - 1)) : undefined;
  const source = await toLegacyProject(project, { renderSteps });
  const stepCount = source?.stepCount ?? DEFAULT_STEPS;
  if (!Number.isInteger(stepCount) || stepCount < 1 || !Number.isFinite(source?.bpm) || source.bpm <= 0){
    throw new TypeError('Invalid project length or tempo');
  }
  const totalBars = measures ? measures.length - 1 : Math.ceil(stepCount / DEFAULT_STEPS);
  endBar ??= totalBars;
  if (!Number.isInteger(startBar) || !Number.isInteger(endBar) ||
      startBar < 1 || startBar > endBar || endBar > totalBars){
    throw new RangeError(`Expected a bar range within 1–${totalBars}`);
  }

  const audioProject = {
    ...source,
    ...restoreProjectMix(source),
    stepCount,
    wavFormat,
    tracks: restoreProjectTracks(source, stepCount),
  };
  if (isProjectV2(project)) {
    await loadExternalStems(project, audioProject.tracks, externalStems);
    const groups = (project.buses ?? []).filter(b => b.kind === 'group');
    const aux = (project.buses ?? []).filter(customAux).map(b => ({ id: '@aux:' + b.id }));
    const targets = [...groups.map(b => ({ id: '@group:' + b.id })), ...aux, { id: '@master' }];
    await loadExternalStems({ tracks: targets }, targets, externalStems);
    audioProject.masterFx = targets.at(-1).externalStemBuffer;
    audioProject.bounce = bounce;
    for (const [i, folder] of (audioProject.folders ?? []).entries()){
      folder.fxBuffer = targets[i].externalStemBuffer;
      folder.bounce = bounce === targets[i].id;
      if (folder.fxBuffer){
        const bus = groups[i];
        const last = bus.inserts?.findLastIndex(f => f.enabled && f.type === 'clap-fx') ?? -1;
        if (last >= 0) groups[i] = { ...bus, inserts: bus.inserts.slice(last + 1) };
      }
    }
    const sampleRate = wavSampleRate(audioProject);
    const master = { ...project.master };
    if (audioProject.masterFx && master.inserts){
      const last = master.inserts.findLastIndex(f => f.enabled && f.type === 'clap-fx');
      master.inserts = master.inserts.slice(last + 1);
    }
    Object.assign(audioProject, await prepareProjectRouteAudio({ ...project, master,
      auxBuffers: new Map(aux.map(t => [t.id, t.externalStemBuffer])), buses: [...groups, ...(project.buses ?? []).filter(b => b.kind !== 'group')] }, audioProject.tracks, sampleRate, audioProject.folders, '/__muse_assets/'));
  }
  audioProject.keyFolders = audioProject.folders;
  await prepareProjectAudio(audioProject);
  const firstStep = measures ? stepAt(startBar - 1) : (startBar - 1) * DEFAULT_STEPS;
  const endStep = measures ? stepAt(endBar) : Math.min(endBar * DEFAULT_STEPS, stepCount);
  const range = firstStep === 0 && endStep === stepCount ? null : { start: firstStep, end: endStep - 1 };
  const arrangementSeconds = secondsBetweenTicks(audioProject, firstStep * TICKS_PER_STEP, endStep * TICKS_PER_STEP);
  const tracks = audibleTracks(audioProject);
  function subtree(root){
    const folders = [root];
    for (const folder of folders){
      for (const child of audioProject.folders){
        if (child.parentFolderId === folder.id && !child.mute && !folders.includes(child)) folders.push(child);
      }
    }
    return folders;
  }
  if (bounce?.sourceId){
    // Render just the requested pre-master strip. Bus mode suppresses wet
    // returns and retains sidechain inputs without feeding them to the mix.
    const index = project.tracks.findIndex(t => t.id === bounce.sourceId);
    const group = (project.buses ?? []).filter(b => b.kind === 'group').findIndex(b => b.id === bounce.sourceId);
    const folder = group < 0 ? null : audioProject.folders[group];
    const branch = folder ? subtree(folder) : [];
    const selected = index >= 0 ? [audioProject.tracks[index]] :
      audioProject.tracks.filter(t => !t.mute && branch.some(f => f.id === t.folderId));
    if (!selected.length) throw new Error('No bounce sources');
    const first = bounce.start / V1_TO_V2_TICK_SCALE, last = bounce.end / V1_TO_V2_TICK_SCALE;
    const duration = secondsBetweenTicks(audioProject, first, last);
    const buffer = await renderWav({ ...audioProject, folders: branch }, selected,
      duration, 'bus', { start: first / TICKS_PER_STEP, end: last / TICKS_PER_STEP - 1 }, audioProject.tracks);
    return { buffer, startBar, endBar, arrangementSeconds: duration, reused: false };
  }
  const buffer = hit ? copyMaster(hit.buffer)
    : await renderWav(audioProject, tracks, wavDuration(audioProject, tracks, range), 'mix', range);
  if (!hit) lastMaster = key ? { key, buffer: copyMaster(buffer), startBar, endBar, arrangementSeconds } : null;
  if (includeStems){
    const selected = includeReturns ? tracks : stemTracks(audioProject);
    const duration = wavDuration(audioProject, selected, range);
    const buses = stemMode === 'buses';
    const folders = audioProject.folders ?? [];
    if (buses){
      const groups = (project.buses ?? []).filter(b => b.kind === 'group');
      for (const [i, folder] of folders.entries()){
        if (folder.parentFolderId) continue;
        const branch = subtree(folder);
        const children = selected.filter(t => branch.some(f => f.id === t.folderId));
        if (!children.length || folder.mute) continue;
        const rendered = await renderWav({ ...audioProject, folders: branch }, children, duration, 'bus', range, selected);
        onStem({ trackId: groups[i]?.id ?? 'group-' + folder.id, name: folder.name, role: 'group', buffer: rendered });
      }
    }
    for (const track of selected){
      if (buses && folders.some(f => f.id === track.folderId)) continue;
      const index = audioProject.tracks.indexOf(track);
      const original = project.tracks?.[index];
      const rendered = await renderWav(buses ? { ...audioProject, folders: [] } : audioProject,
        [track], duration, buses ? 'bus' : 'stem', range, selected);
      onStem({
        trackId: original?.id ?? `track-${index + 1}`,
        name: track.name,
        role: original?.role ?? track.type,
        buffer: rendered,
      });
    }
    if (includeReturns){
      for (const { id, bus, sends, groupSends } of audioProject.auxRoutes ?? []){
        if (!tracks.some(t => sends.has(t)) && ![...groupSends.keys()].some(f => !f.mute && tracks.some(t => subtree(f).some(g => g.id === t.folderId)))) continue;
        const rendered = await renderWav({ ...audioProject, returnType: id, masterFx: null }, tracks, duration, 'mix', range);
        onStem({ trackId: bus.id, name: bus.name, role: 'aux', buffer: rendered });
      }
      for (const type of ['reverb', 'delay']){
        const bus = findLegacyAuxBus(project, type);
        const key = type + 'Send';
        if (!bus || customAux(bus) || bus.mute || !audioProject[type + 'Enabled'] ||
            !folders.some(f => !f.mute && (f.sends?.[key] || f.automation?.[key]?.length)) && !tracks.some(t => t[key] > 0 || t.automation?.[key]?.some(p => p.value > 0))) continue;
        const rendered = await renderWav({ ...audioProject, returnType: type, masterFx: null },
          tracks, duration, 'mix', range);
        onStem({ trackId: bus.id, name: bus.name, role: 'aux', buffer: rendered });
      }
    }
  }
  let masking;
  if (includeMasking) {
    const analysis = createMaskingAnalysis(buffer.sampleRate, arrangementSeconds);
    const selected = tracks.filter(track => !track.frozen);
    if (selected.length >= 2) {
      for (const track of selected) {
        const index = audioProject.tracks.indexOf(track);
        const original = project.tracks?.[index];
        const rendered = await renderWav(audioProject, [track], arrangementSeconds, 'masking', range, tracks);
        analysis.addStem({
          trackId: original?.id ?? `track-${index + 1}`, name: track.name,
          role: original?.role ?? track.type, channels: channels(rendered),
        });
      }
    }
    masking = analysis.report();
  }
  return { buffer, startBar, endBar, arrangementSeconds, masking, reused: Boolean(hit) };
}

let lastMaster;

async function masterKey(project, externalStems, startBar, endBar, wavFormat){
  const sources = Object.entries(externalStems ?? {});
  if (sources.some(([, url]) => typeof url !== 'string' || !stemUrl.test(url))) return null;
  const json = JSON.stringify([project, sources, startBar, endBar, wavSampleRate({ wavFormat })]);
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
  return String.fromCharCode(...new Uint8Array(digest));
}

// Callers can edit the returned PCM. Keep the cached copy private.
function copyMaster(source){
  const { numberOfChannels, length, sampleRate } = source;
  const result = new AudioBuffer({ numberOfChannels, length, sampleRate });
  for (let i = 0; i < numberOfChannels; i++) result.copyToChannel(source.getChannelData(i), i);
  return result;
}

/** Return the master and optional stems as AudioBuffers and WAV Blobs. Bars are one-based and inclusive. */
export async function renderProject({ project, bounce, externalStems, startBar, endBar, stems = false, stemMode = 'tracks', includeReturns = false, wavFormat = 'pcm24', dither = false }){
  if (!['pcm16', 'pcm24', 'float32'].includes(wavFormat)) throw new RangeError('Unknown WAV format');
  const renderedStems = [];
  const { buffer, reused } = await renderRange({
    project, bounce, stemMode, includeReturns, externalStems, startBar, endBar, includeStems: stems, wavFormat,
    onStem(stem){ renderedStems.push({ ...stem, wav: encodeWav(stem.buffer, wavFormat, { dither }) }); },
  });
  return { master: { buffer, reused, wav: encodeWav(buffer, wavFormat, { dither }) }, stems: renderedStems };
}

function channels(buffer){
  return Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
}

/** Render the requested bars and return the M2-2 analysis report. */
export async function analyzeProject({ project, externalStems, startBar, endBar, includeStems = true, includeMasking = false, includeSections = false, includeBarMetrics = false, includeDelivery = false }){
  const stems = [];
  const result = await renderRange({
    project, externalStems, startBar, endBar, includeStems, includeMasking,
    wavFormat: 'pcm24',
    onStem({ buffer, ...stem }){ stems.push({ ...stem, channels: channels(buffer) }); },
  });
  const report = await buildMixAnalysisReport({
    project, includeSections, includeBarMetrics, includeDelivery,
    masterChannels: channels(result.buffer),
    sampleRate: result.buffer.sampleRate,
    startBar: result.startBar,
    endBar: result.endBar,
    arrangementSeconds: result.arrangementSeconds,
    stems,
  });
  if (includeMasking) report.masking = result.masking;
  return report;
}
