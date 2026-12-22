import { packZipEntries, unpackZipBytes } from '../core/zip.js';
import { DEFAULT_STEPS, MAX_STEPS } from '../core/constants.js';
import { findLegacyAuxBus, migrateV1ToV2 } from '../core/migrate-v1.js';
import { validateProjectV2 } from '../core/schema-v2.js';
import { isTrackEffect } from '../core/effect-params.js';

export function keepBrowserRouteSettings(legacy, source) {
  if (legacy.stepCount > MAX_STEPS) {
    throw new RangeError('ブラウザで開けるプロジェクトは' + MAX_STEPS / DEFAULT_STEPS + '小節までです。');
  }
  legacy.routeProject = { source };
  if (source.meta?.title) legacy.projectTitle = source.meta.title;
  const groups = (source.buses ?? []).filter(bus => bus.kind === 'group');
  for (const folder of legacy.folders ?? []) {
    folder.routeId = groups[folder.id - 1]?.id;
  }
  legacy.routeReverb = findLegacyAuxBus(source, 'reverb');
  for (const [index, track] of source.tracks.entries()) {
    Object.assign(legacy.tracks[index], {
      routeId: track.id,
      routeKind: track.kind,
      routeRole: track.role,
      routePatch: track.instrument,
      routeEffects: (track.channel.inserts ?? []).filter(insert => isTrackEffect(insert.type)),
    });
  }
  return legacy;
}

// Keep the IR properties that have no browser editor, using the browser's normalized
// view at import as the baseline for recognizing later edits.
function changed(original, baseline, current) {
  const result = { ...original };
  for (const key of new Set([...Object.keys(baseline), ...Object.keys(current)])) {
    if (same(baseline[key], current[key])) continue;
    if (current[key] === undefined) delete result[key];
    else result[key] = current[key];
  }
  return result;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function projectV2Projection(snapshot) {
  const ids = new Set(snapshot.tracks.map(track => track.routeId).filter(Boolean));
  const tracks = snapshot.tracks.map((track, index) => {
    let id = track.routeId;
    if (!id) {
      id = 'track-' + (index + 1);
      while (ids.has(id)) id += '-new';
      ids.add(id);
    }
    return { ...track, id };
  });
  return migrateV1ToV2({ ...snapshot, tracks });
}

export function exportBrowserProjectV2(snapshot, title) {
  const current = projectV2Projection(snapshot);
  const { source, baseline } = snapshot.routeProject ?? {};
  const original = source ?? current;
  const doc = {
    ...original,
    transport: baseline ? changed(original.transport, baseline.transport, current.transport) : current.transport,
    harmony: baseline ? changed(original.harmony, baseline.harmony, current.harmony) : current.harmony,
    master: baseline ? changed(original.master, baseline.master, current.master) : current.master,
    sections: same(baseline?.sections, current.sections) ? original.sections : current.sections,
    meta: source ? { ...source.meta } : { ...current.meta, title },
    tracks: [],
  };
  if (!same(baseline?.meta.mixTarget, current.meta.mixTarget) && current.meta.mixTarget) {
    doc.meta.mixTarget = { ...doc.meta.mixTarget, ...current.meta.mixTarget };
  }
  const assets = { ...source?.assets };
  const busIds = new Map();
  const reverb = snapshot.routeReverb;
  const sourceDelay = source && findLegacyAuxBus(source, 'delay');
  const groups = (source?.buses ?? []).filter(bus => bus.kind === 'group');
  doc.buses = current.buses.map(bus => {
    const previous = baseline?.buses.find(item => item.id === bus.id);
    const existing = bus.id === 'reverb' ? reverb : bus.id === 'delay' ? sourceDelay
      : groups.find(group => group.id === snapshot.folders?.find(folder =>
        'group-' + folder.id === bus.id)?.routeId);
    if (!existing) return source && previous && same(previous, bus) ? null : bus;
    busIds.set(bus.id, existing.id);
    // Route A insert settings are part of the bus retained by the browser.
    if (bus.id === 'reverb' || bus.id === 'delay') {
      const result = { ...existing };
      if (!same(previous?.eq, bus.eq)){
        if (bus.eq) result.eq = bus.eq;
        else delete result.eq;
      }
      if (!previous || !same(previous.gainDb, bus.gainDb)) result.gainDb = bus.gainDb;
      return result;
    }
    if (previous) return { ...changed(existing, previous, bus), id: existing.id };
    return bus;
  }).filter(Boolean);
  for (const bus of source?.buses ?? []) {
    if (bus.kind !== 'group' && !doc.buses.some(item => item.id === bus.id)) doc.buses.push(bus);
  }
  const liveGroups = new Set(doc.buses.filter(b => b.kind === 'group').map(b => b.id));
  for (const bus of doc.buses){
    if (bus.kind !== 'group') continue;
    if (bus.outputBusId && bus.outputBusId !== 'master'){
      if (!liveGroups.has(bus.outputBusId)) bus.outputBusId = busIds.get(bus.outputBusId);
      if (!liveGroups.has(bus.outputBusId)) delete bus.outputBusId;
    }
    if (bus.sends) bus.sends = bus.sends.map(s => ({ ...s, busId: busIds.get(s.busId) ?? s.busId }));
  }
  const originalTracks = new Map((source?.tracks ?? []).map(track => [track.id, track]));
  const baselineTracks = new Map((baseline?.tracks ?? []).map(track => [track.id, track]));
  const currentIds = new Set(current.tracks.map(track => track.id));
  doc.tracks = current.tracks.map((track, index) => {
    const settings = snapshot.tracks[index];
    const before = baselineTracks.get(track.id);
    const from = originalTracks.get(track.id);
    const result = from && before ? changed(from, before, track) : { ...track };
    result.channel = from && before ? changed(from.channel, before.channel, track.channel) : { ...track.channel };
    // V1 exposes only a subset of automation. Merge per lane so fader edits retain named synth controls.
    if (from?.automation && before && !same(before.automation, track.automation)){
      result.automation = changed(from.automation, before.automation ?? {}, track.automation ?? {});
    }
    if (settings.routeRole !== undefined) result.role = settings.routeRole;
    if (settings.routeKind !== undefined) result.kind = settings.routeKind;
    const originalClips = from && before && same(before.clips, track.clips);
    if (originalClips && from.kind === 'audio') result.clips = structuredClone(from.clips);
    if (!originalClips) {
      for (const clip of track.clips) {
        if (clip.audioAssetId) assets[clip.audioAssetId] = current.assets[clip.audioAssetId];
      }
    }
    if (settings.routePatch === null) result.instrument = track.instrument;
    else if (settings.routePatch && (result.kind !== 'audio' || originalClips)) result.instrument = settings.routePatch;
    if (settings.routeEffects !== undefined && (!from || !same(settings.routeEffects, (from.channel.inserts ?? []).filter(insert => isTrackEffect(insert.type))))) {
      const legacy = (result.channel.inserts ?? []).filter(insert => !isTrackEffect(insert.type));
      const inserts = [...legacy, ...settings.routeEffects];
      if (inserts.length || result.channel.inserts) result.channel.inserts = inserts;
    }
    if (!from || !before || !same(before.channel.sends, track.channel.sends)) {
      result.channel.sends = track.channel.sends.map(send => ({ ...send, busId: busIds.get(send.busId) ?? send.busId }));
    }
    if (!from || !before || before.outputBusId !== track.outputBusId) {
      if (track.outputBusId) result.outputBusId = busIds.get(track.outputBusId) ?? track.outputBusId;
    }
    if (result.channel.sidechain?.sourceTrackId && !currentIds.has(result.channel.sidechain.sourceTrackId)) {
      delete result.channel.sidechain;
    }
    return result;
  });
  if (Object.keys(assets).length || original.assets) doc.assets = assets;
  if (doc.buses.length === 0 && !original.buses) delete doc.buses;
  if (doc.sections === undefined) delete doc.sections;
  const sources = new Set([...currentIds, ...doc.buses?.filter(b => b.kind === 'group').map(b => b.id) ?? []]);
  for (const strip of [...doc.tracks, ...doc.buses ?? [], doc.master]) {
    const channel = strip.channel ?? strip;
    if (channel.inserts) channel.inserts = channel.inserts.map(fx => {
      if (!fx.sidechainSourceId || sources.has(fx.sidechainSourceId)) return fx;
      const { sidechainSourceId, ...rest } = fx;
      return rest;
    });
  }
  return validateProjectV2(doc);
}

/** Resolve content-addressed audio in memory, outside project/history JSON. */
export async function readMusepack(file){
  if (file.size > 512 * 1024 ** 2) throw new Error('Musepack exceeds 512 MiB');
  const entries = await unpackZipBytes(new Uint8Array(await file.arrayBuffer()));
  const json = entries.get('project.muse.json');
  if (!json) throw new Error('Missing project.muse.json');
  const project = validateProjectV2(JSON.parse(new TextDecoder().decode(json)));
  const assets = new Map();
  for (const { uri } of Object.values(project.assets ?? {})){
    if (uri.startsWith('data:')) throw new Error('Embedded audio is not supported in Musepack');
    if (!uri.startsWith('muse-asset://') || assets.has(uri)) continue;
    const name = uri.slice('muse-asset://'.length);
    const bytes = entries.get('assets/' + name);
    if (!bytes) throw new Error('Missing audio: ' + name);
    if (name.split('.')[0] !== await audioHash(bytes)){
      throw new Error('Audio SHA-256 mismatch');
    }
    assets.set(uri, bytes.slice().buffer);
  }
  if (entries.size !== assets.size + 1) throw new Error('Unexpected Musepack entries');
  return { project, assets };
}

async function audioHash(bytes){
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
}

async function fetchSyncedAsset(uri){
  const response = await fetch('/__muse_sync/assets/' + uri.slice('muse-asset://'.length), { redirect: 'error' });
  if (!response.ok) throw new Error('Missing Musepack audio: ' + uri);
  return response.arrayBuffer();
}

export async function writeMusepack(project, { packAssets = new Map(), fetchAsset = fetchSyncedAsset } = {}){
  const doc = validateProjectV2(structuredClone(project));
  const limit = 512 * 1024 ** 2, files = new Map();
  let size = 22;
  function add(name, bytes){
    size += bytes.length + 76 + 2 * name.length;
    if (size > limit || files.size >= 256) throw new Error('Musepack exceeds 512 MiB or 256 entries');
    files.set(name, bytes);
  }
  for (const asset of Object.values(doc.assets ?? {})){
    if (!asset.uri.startsWith('data:')) continue;
    const match = /^data:audio\/(wav|x-wav|flac);base64,/i.exec(asset.uri);
    if (!match) throw new Error('Expected WAV or FLAC audio');
    if (asset.uri.length > limit * 4 / 3 + 64) throw new Error('Musepack exceeds 512 MiB');
    const bytes = Uint8Array.from(atob(asset.uri.slice(match[0].length)), ch => ch.charCodeAt(0));
    asset.sha256 = await audioHash(bytes);
    const name = asset.sha256 + (match[1].toLowerCase() === 'flac' ? '.flac' : '.wav');
    asset.uri = 'muse-asset://' + name;
    if (!files.has('assets/' + name)) add('assets/' + name, bytes);
  }
  for (const { uri, sha256 } of Object.values(doc.assets ?? {})){
    if (!uri.startsWith('muse-asset://')) continue;
    const name = uri.slice('muse-asset://'.length), key = 'assets/' + name;
    if (sha256 && sha256 !== name.split('.')[0]) throw new Error('Audio SHA-256 mismatch');
    if (files.has(key)) continue;
    const raw = packAssets.get(uri) ?? await fetchAsset?.(uri);
    if (!raw) throw new Error('Missing Musepack audio: ' + name);
    const bytes = new Uint8Array(raw);
    if (await audioHash(bytes) !== name.split('.')[0]) throw new Error('Audio SHA-256 mismatch');
    add(key, bytes);
  }
  add('project.muse.json', new TextEncoder().encode(JSON.stringify(validateProjectV2(doc))));
  return packZipEntries(Array.from(files, ([name, bytes]) => ({ name, bytes })));
}
