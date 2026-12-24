import { customAux, fromAutomation } from '../core/migrate-v1.js';
import { AUX_WEB_EFFECTS, FDN_ROOM, normalizeEffectParams } from '../core/effect-params.js';
import { hasTimelineAudio, prepareTimelineAudio } from './timeline-audio.js';
import { DRUM_PITCH } from '../core/constants.js';
import { findRouteAPatch } from '../core/patch-catalog.js';
import { prepareBusEffects, prepareMasterEffects, prepareTrackEffects } from './dsp/route-effects.js';
import { prepareRouteAPatches, prepareRouteAReverb, prepareConvolutionImpulses } from './instruments/route-a-patches.js';

export async function prepareProjectRouteAudio(project, tracks, sampleRate, folders = [], assetBase = '/__muse_sync/assets/') {
  const [instrumentPatches, reverb, convolutionImpulses, timelineAudio] = await Promise.all([
    prepareRouteAPatches(project, tracks, sampleRate, assetBase),
    prepareRouteAReverb(project, sampleRate, assetBase),
    prepareConvolutionImpulses(project,sampleRate,assetBase),
    prepareTimelineAudio(project, tracks, assetBase),
  ]);
  const busEffects = prepareBusEffects(project, folders);
  const trackEffects = prepareTrackEffects(project, tracks);
  const routeSidechains = new Map();
  for (const [index, track] of project.tracks.entries()) {
    const sidechain = track.channel.sidechain;
    if (!sidechain) continue;
    const triggerIndex = project.tracks.findIndex(item => item.id === sidechain.sourceTrackId);
    if (triggerIndex < 0 || triggerIndex === index) continue;
    const source = project.tracks[triggerIndex];
    if (sidechain.mode !== 'audio' && source.kind !== 'instrument' && !hasTimelineAudio(source)) continue;
    routeSidechains.set(tracks[index], {
      enabled: sidechain.enabled ?? false,
      mode: sidechain.mode, maxFreqHz: sidechain.maxFreqHz, attackMs: sidechain.attackMs,
      trigger: triggerIndex,
      depth: Math.round(sidechain.depthPct ?? 0),
      release: Math.round(sidechain.releaseMs ?? 100),
      triggerPitch: findRouteAPatch(source.instrument.patchId)?.kind === 'drum' ? DRUM_PITCH.kick : null,
    });
  }
  const auxRoutes = (project.buses ?? []).filter(b => customAux(b) && !b.mute).map(bus => {
    const id = '@aux:' + bus.id;
    const key = ['delay', 'reverb'].includes(bus.id) ? bus.id + 'Send' : 'send:' + bus.id;
    const sends = new Map();
    for (const [i, t] of project.tracks.entries()){
      const send = t.channel.sends?.find(s => s.busId === bus.id);
      const lane = t.automation?.[key];
      if (send?.gainDb > -120 || lane?.points.length) sends.set(tracks[i], {
        gain: send ? 10 ** (send.gainDb / 20) : 0, pre: send?.preFader,
        points: lane?.points.map(p => ({ tick: p.tick / 80, value: p.value, interpolation: p.interp ?? 'step' })),
      });
    }
    const groupSends = new Map();
    for (const [i, group] of project.buses.filter(b => b.kind === 'group').entries()){
      const send = group.sends?.find(s => s.busId === bus.id);
      const legacy = bus.inserts?.find(i => ['reverb','delay'].includes(i.type));
      const lane = group.automation?.['send:' + bus.id] ?? group.automation?.[key] ??
        (legacy && group.automation?.[legacy.type + 'Send']);
      if (send?.gainDb > -120 || lane?.points.length) groupSends.set(folders[i], {
        gain: send ? 10 ** (send.gainDb / 20) : 0, pre: send?.preFader,
        points: lane?.points.map(p => ({ tick: p.tick / 80, value: p.value, interpolation: p.interp ?? 'step' })),
      });
    }
    const buffer = project.auxBuffers?.get(id);
    const last = buffer ? bus.inserts.findLastIndex(f => f.type === 'clap-fx' && f.enabled) : -1;
    const effects = bus.inserts.slice(last + 1).filter(f => f.enabled)
      .map(f => f.type === 'reverb' && f.preset === FDN_ROOM ? { ...f, type: FDN_ROOM } : f)
      .filter(f => AUX_WEB_EFFECTS.includes(f.type) || f.type === FDN_ROOM)
      .map(f => ({ ...f, params: normalizeEffectParams(f.type, f.params) }));
    return { id, bus, sends, groupSends, effects, buffer, lanes: fromAutomation(bus.automation, Infinity, ['vol', 'pan']) };
  });
  return { auxRoutes, convolutionImpulses, masterEffects: prepareMasterEffects(project), timelineAudio, instrumentPatches, busEffects, trackEffects, routeSidechains, ...reverb };
}

export function browserRouteProject(project) {
  const source = project.routeProject?.source;
  const original = new Map((source?.tracks ?? []).map(track => [track.id, track]));
  const tracks = project.tracks.map((track, index) => ({
    id: track.routeId ?? 'browser-track:' + index,
    kind: track.routeKind ?? ({ drum: 'drum', sample: 'audio' }[track.type] ?? 'instrument'),
    ...(track.routeKind === 'audio' && { clips: original.get(track.routeId)?.clips }),
    instrument: track.routePatch ?? { patchId: '' },
    automation: original.get(track.routeId)?.automation,
    channel: { sends: original.get(track.routeId)?.channel.sends, inserts: track.routeEffects, sidechain: track.sidechain ? {
      ...track.sidechain, sourceTrackId: project.tracks[track.sidechain.trigger]?.routeId ?? 'browser-track:' + track.sidechain.trigger,
      depthPct: track.sidechain.depth, releaseMs: track.sidechain.release,
    } : original.get(track.routeId)?.channel.sidechain },
  }));
  const buses = (project.folders ?? []).map(folder => ({ ...source?.buses?.find(b => b.id === folder.routeId), kind: 'group', id: folder.routeId ?? folder.id,
    sends: folder.routeSends, inserts: folder.inserts }));
  buses.push(...(source?.buses ?? []).filter(customAux));
  if (project.routeReverb && !customAux(project.routeReverb)) buses.push(project.routeReverb);
  return { tracks, transport: source?.transport, harmony: source?.harmony, auxBuffers: project.auxBuffers, master: { inserts: project.masterInserts }, assets: source?.assets, buses };
}

export function hasRouteAudio(project) {
  return !!project.master?.inserts?.length || project.buses.length > 0 || project.tracks.some(track =>
    hasTimelineAudio(track) || track.instrument.patchId === 'user-sampler' || track.instrument.assetId !== undefined || findRouteAPatch(track.instrument.patchId)?.asset ||
    track.channel.inserts?.length || track.channel.sidechain);
}
