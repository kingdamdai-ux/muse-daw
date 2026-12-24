import { isDeepStrictEqual } from 'node:util';
import { clipRange, measureMap } from '../src/core/timeline.js';
import { findRouteAPatch } from '../src/core/patch-catalog.js';

const clamp = (x, min, max) => Math.max(min, Math.min(max, x));

// Higher priority keeps its spectrum when two parts compete.
function profile(track) {
  const { patchId } = track.instrument;
  const category = findRouteAPatch(patchId)?.category;
  const role = (track.role || [category, patchId].join(' ')).toLowerCase();
  if (/vocal|lead/.test(role)) return { priority: 5, offset: 0, hp: 110 };
  if (/kick|snare|drum|kit/.test(role)) return { priority: 4, offset: 0 };
  if (/bass|sub/.test(role)) return { priority: 3, offset: -1.5 };
  if (/hat|cymbal|percussion/.test(role)) return { priority: 2, offset: -5.5, hp: 160 };
  if (/strings|pad|arp/.test(role)) return { priority: role.includes('strings') ? 2 : 1, offset: -5.5, hp: 85 };
  if (/fx/.test(role)) return { priority: 1, offset: -7, hp: 85 };
  return { priority: role.includes('chord') ? 1 : 2, offset: -3.5, hp: 85 };
}

function highpass(channel, freqHz) {
  const bands = channel.eq?.bands.filter(b => b.type !== 'highpass' || (b.channel && b.channel !== 'stereo')) ?? [];
  if (bands.length >= 8) return;
  channel.eq = { enabled: true, bands: [{ type: 'highpass', freqHz, q: 0.707, gainDb: 0 }, ...bands] };
}

function unmaskPairs(parts, findings, limit) {
  const used = new Set();
  for (const f of [...findings].sort((a, b) => b.score - a.score)) {
    if (used.size >= limit) break;
    const [a, b] = f.tracks.map(t => parts.get(t.trackId));
    if (!a || !b) continue;
    const [dominant, subordinate] = a.priority > b.priority || (a.priority === b.priority && a.level >= b.level)
      ? [a, b] : [b, a];
    const { channel } = subordinate;
    if (used.has(channel)) continue;
    const inserts = channel.inserts ??= [];
    const old = inserts.findIndex(i => i.id === 'auto-unmask');
    if (old >= 0 && inserts[old].type !== 'dynamic-eq') continue;
    const frequencyHz = clamp(Math.round(Math.sqrt(f.lowHz * f.highHz)), 20, 18000);
    inserts[old < 0 ? inserts.length : old] = { id: 'auto-unmask', sidechainSourceId: dominant.id, type: 'dynamic-eq', enabled: true,
      params: { frequencyHz, q: 1.8, thresholdDb: -26, maxCutDb: 3.5, attackMs: 10, releaseMs: 120 } };
    used.add(channel);
  }
}

function sectionRides(project,parts,maxRideDb) {
  const sections = [...(project.sections ?? [])].sort((a,b)=>a.startBar-b.startBar);
  if (sections.length<2) return [];
  const measures = measureMap(project), endOfSong = measures.at(-1).tick;
  function plays(track,start,end) {
    return track.clips.some(clip=>clip.audioAssetId ? clip.startTick<end && clip.startTick+clip.durationTicks>start :
      clip.notes?.some(n=>clip.startTick+n.tick<end && clip.startTick+n.tick+n.duration>start));
  }
  const active = project.tracks.filter(t=>parts.has(t.id));
  const windows = sections.map(section=>{
    const {start,end} = clipRange(measures,section.startBar,section.endBar);
    return { start,end,width:measures[section.startBar-1].beatTicks,
      tracks:new Set(active.filter(t=>plays(t,start,end)).map(t=>t.id)) };
  });
  const low = Math.min(...windows.map(w=>w.tracks.size)), high = Math.max(...windows.map(w=>w.tracks.size));
  if (low===high) return [];
  const rides = [];
  for (const track of active) {
    const priority = parts.get(track.id).priority;
    if (track.automation?.vol?.points?.length || (priority!==5 && priority>2)) continue;
    const baseDb = track.channel.gainDb;
    const dynamic = windows.map(w=>{
      const density = (w.tracks.size-low)/(high-low);
      return !density || !w.tracks.has(track.id) ? 0 : priority===5
        ? Math.min(-baseDb,Math.min(.8,maxRideDb)+density*Math.max(0,maxRideDb-.8))
        : -Math.min(maxRideDb*.7,.6+density*(maxRideDb*.7-.6));
    });
    if (dynamic.every(d=>!d)) continue;
    // Track volume automation replaces the fader's linear gain.
    const automation = new Map();
    const point = (tick,db) => automation.set(tick,{tick,value:10**((baseDb+db)/20),interp:'linear'});
    point(0,0);
    for (const [i,w] of windows.entries()) {
      const previous = windows[i-1];
      const ramp = Math.min(w.width,Math.floor((w.end-w.start)/2));
      point(Math.max(0,w.start-ramp),previous?.end===w.start ? dynamic[i-1] : 0);
      point(w.start+ramp,dynamic[i]);
      if (windows[i+1]?.start!==w.end) {
        point(w.end-ramp,dynamic[i]);
        if (w.end<endOfSong) point(Math.min(w.end+ramp,endOfSong-1),0);
      }
    }
    const points = [...automation.values()].sort((a,b)=>a.tick-b.tick);
    rides.push({ trackId:track.id,minDb:Math.min(0,...dynamic),maxDb:Math.max(0,...dynamic),points });
  }
  return rides;
}

export async function autoMix(session, analyzeMix, {
  targetHeadroomDbtp = -6, balanceRoles = true, autoHighpass = true, autoMonoBass = true, autoDeEss = false, autoSectionRide = false, maxRideDb = 2.5, unmask = true, maxDynamicEqTracks = 4, ...range
}) {
  const project = session.getProject();
  const measure = project => analyzeMix({ project, ...range, includeStems: true, includeMasking: unmask });
  const before = await measure(project);
  const draft = structuredClone(project);
  const groups = new Map((draft.buses ?? []).filter(b => b.kind === 'group').map(b => [b.id, b]));
  const solo = draft.tracks.some(t => t.channel.solo || groups.get(t.outputBusId)?.solo);
  const parts = new Map();
  for (const track of draft.tracks) {
    const { channel, id } = track;
    const group = groups.get(track.outputBusId);
    if (channel.mute || group?.mute || (solo && !channel.solo && !group?.solo)) continue;
    const stem = before.stems.find(s => s.trackId === id);
    const level = stem?.integratedLufs;
    if (!Number.isFinite(level)) continue;
    const p = profile(track);
    const side = stem.stereo?.lowBandSideDbfs;
    if (autoMonoBass && (p.priority === 3 || (Number.isFinite(side) && side > -34 && stem.bandRmsDbfs?.bass_60_150 - side < 12))) {
      const inserts = channel.inserts ??= [];
      const existing = inserts.find(f => f.id === 'auto-mono-bass');
      if (!existing || existing.type === 'stereo-imager') {
        const imager = { id: 'auto-mono-bass', type: 'stereo-imager', enabled: true,
          params: { crossoverHz: 140, lowWidthPct: 0, highWidthPct: 100, mixPct: 100 } };
        if (existing) Object.assign(existing, imager);
        else inserts.push(imager);
      }
    }
    const bands = stem.bandRmsDbfs;
    const highs = bands?.brilliance_6k_12k, mids = bands?.mid_400_2k ?? -60;
    if (autoDeEss && Number.isFinite(highs) && highs > -28 &&
        (highs-mids > -4 || (bands.presence_2k_6k ?? -60)-mids > 2)) {
      const inserts = channel.inserts ??= [];
      const index = inserts.findIndex(f => f.id === 'auto-deess');
      inserts[index < 0 ? inserts.length : index] = { id: 'auto-deess', type: 'de-esser', enabled: true,
        params: { frequencyHz: 6800, q: 1.6, thresholdDb: -26, maxReductionDb: 6, attackMs: 1.2, releaseMs: 45, mixPct: 100 } };
    }
    parts.set(id, { id, channel, priority: p.priority, level: level - p.offset, gain: channel.gainDb });
    if (autoHighpass && p.hp) highpass(channel, p.hp);
  }
  if (!parts.size || !Number.isFinite(before.master.integratedLufs)) throw new Error('Cannot mix silence');
  const findings = before.masking?.findings ?? [];
  if (unmask) unmaskPairs(parts, findings, maxDynamicEqTracks);
  const levels = [...parts.values()].map(p => p.level).sort((a, b) => a - b);
  const center = levels[Math.floor(levels.length / 2)];
  for (const p of parts.values()) {
    const correction = balanceRoles ? clamp(center - p.level, -9, 9) : 0;
    p.channel.gainDb = clamp(p.gain + correction, -120, 0);
  }

  // Measure through the actual routing. Pre-fader returns and compression
  // need not follow a common fader shift, so retain the closest measured pass.
  let bestError = Infinity, best;
  for (let i = 0; i < 4; i++) {
    const { master } = await analyzeMix({ project: { ...structuredClone(draft), master: { gainDb: 0 } },
      ...range, includeStems: false, includeMasking: false });
    const shift = targetHeadroomDbtp - master.truePeakDbtp;
    if (!Number.isFinite(shift)) throw new Error('Invalid pre-master peak');
    if (Math.abs(shift) >= bestError) break;
    bestError = Math.abs(shift);
    best = structuredClone(draft);
    if (bestError < 0.1) break;
    for (const { channel } of parts.values()) channel.gainDb = clamp(channel.gainDb + shift, -120, 0);
  }

  // Render before publishing so cancellation or failure leaves undo and redo untouched.
  const rides = autoSectionRide ? sectionRides(best,parts,maxRideDb) : [];
  for (const { trackId,points } of rides) {
    const track = best.tracks.find(t=>t.id===trackId);
    track.automation = { ...track.automation,vol:{ points } };
  }
  const after = await measure(best);
  if (!Number.isFinite(after.master.integratedLufs)) throw new Error('Invalid mix result');
  if (!isDeepStrictEqual(session.getProject(), project)) throw new Error('Project changed during mixing');
  const adjustments = [];
  for (const { id, channel } of best.tracks) {
    if (!parts.has(id)) continue;
    const previous = project.tracks.find(t => t.id === id).channel;
    const changed = Object.entries(channel).filter(([key, value]) => !isDeepStrictEqual(previous[key], value));
    if (changed.length) adjustments.push({ trackId: id, ...Object.fromEntries(changed) });
  }
  session.applyBatch([
    ...adjustments.map(params => ({ command:'setChannelStrip',params })),
    ...rides.map(({trackId,points})=>({command:'writeAutomation',params:{targetId:trackId,param:'vol',points}})),
  ]);
  return { before: before.master, after: after.master, adjustments,
    maskingBeforeCount: findings.length, maskingAfterCount: after.masking?.findings.length ?? 0,
    ...(autoSectionRide && { sectionRides:rides.map(({points,...ride})=>({...ride,pointCount:points.length})) }) };
}
