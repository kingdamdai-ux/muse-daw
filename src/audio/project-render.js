import { DEFAULT_STEPS, DRUM_PITCH, TICKS_PER_STEP } from '../core/constants.js';
import { isProjectV2, migrateV2ToV1 } from '../core/migrate-v1.js';
import { findRouteAPatch } from '../core/patch-catalog.js';
import { validateProjectV2 } from '../core/schema-v2.js';
import { secondsBetweenTicks } from '../core/timeline.js';
import { buildMixAnalysisReport } from './analysis/report.js';
import { createMaskingAnalysis } from './analysis/masking.js';
import { prepareTrackEffects } from './dsp/route-effects.js';
import { prepareRouteAPatches, prepareRouteAReverb } from './instruments/route-a-patches.js';
import {
  audibleTracks, encodeWav, MAX_SAMPLE_BYTES, prepareProjectAudio, renderWav,
  restoreProjectMix, restoreProjectTracks, stemTracks, wavDuration, wavSampleRate,
} from './render-engine.js';

export async function toLegacyProject(project){
  if (!isProjectV2(project)) return project;
  validateProjectV2(project);
  const externalAudio = new Map();
  for (const track of project.tracks){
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
  return migrateV2ToV1(project, null, {
    clampToLegacyMaxSteps: false,
    resolveAudioAsset: (_, id) => externalAudio.get(id),
  });
}

async function renderRange({ project, startBar = 1, endBar, includeStems, includeMasking = false, wavFormat, onStem }){
  const source = await toLegacyProject(project);
  const stepCount = source?.stepCount ?? DEFAULT_STEPS;
  if (!Number.isInteger(stepCount) || stepCount < 1 || !Number.isFinite(source?.bpm) || source.bpm <= 0){
    throw new TypeError('Invalid project length or tempo');
  }
  const totalBars = Math.ceil(stepCount / DEFAULT_STEPS);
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
    const sampleRate = wavSampleRate(audioProject);
    const [instrumentPatches, reverb] = await Promise.all([
      prepareRouteAPatches(project, audioProject.tracks, sampleRate),
      prepareRouteAReverb(project, sampleRate),
    ]);
    const trackEffects = prepareTrackEffects(project, audioProject.tracks);
    for (const [index, track] of project.tracks.entries()) {
      const sidechain = track.channel.sidechain;
      if (!sidechain) continue;
      const triggerIndex = project.tracks.findIndex(item => item.id === sidechain.sourceTrackId);
      if (triggerIndex < 0 || triggerIndex === index) continue;
      const sourceTrack = project.tracks[triggerIndex];
      if (sourceTrack.kind !== 'instrument') continue;
      const triggerPatch = findRouteAPatch(sourceTrack.instrument.patchId);
      audioProject.tracks[index].sidechain = {
        enabled: sidechain.enabled ?? false,
        trigger: triggerIndex,
        depth: Math.round(sidechain.depthPct ?? 0),
        release: Math.round(sidechain.releaseMs ?? 100),
        triggerPitch: triggerPatch?.kind === 'drum' ? DRUM_PITCH.kick : null,
      };
    }
    Object.assign(audioProject, { instrumentPatches, trackEffects }, reverb);
  }
  await prepareProjectAudio(audioProject);
  const firstStep = (startBar - 1) * DEFAULT_STEPS;
  const endStep = Math.min(endBar * DEFAULT_STEPS, stepCount);
  const range = firstStep === 0 && endStep === stepCount ? null : { start: firstStep, end: endStep - 1 };
  const arrangementSeconds = secondsBetweenTicks(audioProject, firstStep * TICKS_PER_STEP, endStep * TICKS_PER_STEP);
  const tracks = audibleTracks(audioProject);
  const buffer = await renderWav(audioProject, tracks, wavDuration(audioProject, tracks, range), 'mix', range);
  if (includeStems){
    const selected = stemTracks(audioProject);
    const duration = wavDuration(audioProject, selected, range);
    for (const track of selected){
      const index = audioProject.tracks.indexOf(track);
      const original = project.tracks?.[index];
      const rendered = await renderWav(audioProject, [track], duration, 'stem', range, selected);
      onStem({
        trackId: original?.id ?? `track-${index + 1}`,
        name: track.name,
        role: original?.role ?? track.type,
        buffer: rendered,
      });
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
  return { buffer, startBar, endBar, arrangementSeconds, masking };
}

/** Return the master and optional stems as AudioBuffers and WAV Blobs. Bars are one-based and inclusive. */
export async function renderProject({ project, startBar, endBar, stems = false, wavFormat = 'pcm24' }){
  if (!['pcm16', 'pcm24', 'float32'].includes(wavFormat)) throw new RangeError('Unknown WAV format');
  const renderedStems = [];
  const { buffer } = await renderRange({
    project, startBar, endBar, includeStems: stems, wavFormat,
    onStem(stem){ renderedStems.push({ ...stem, wav: encodeWav(stem.buffer, wavFormat) }); },
  });
  return { master: { buffer, wav: encodeWav(buffer, wavFormat) }, stems: renderedStems };
}

function channels(buffer){
  return Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
}

/** Render the requested bars and return the M2-2 analysis report. */
export async function analyzeProject({ project, startBar, endBar, includeStems = true, includeMasking = false }){
  const stems = [];
  const result = await renderRange({
    project, startBar, endBar, includeStems, includeMasking,
    wavFormat: 'pcm24',
    onStem({ buffer, ...stem }){ stems.push({ ...stem, channels: channels(buffer) }); },
  });
  const report = await buildMixAnalysisReport({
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
