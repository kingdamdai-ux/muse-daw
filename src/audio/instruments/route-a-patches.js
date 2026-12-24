import { audioAssetLoader } from '../timeline-audio.js';
import { findRouteAPatch } from '../../core/patch-catalog.js';
import { findLegacyAuxBus } from '../../core/migrate-v1.js';
import { FDN_ROOM, normalizeEffectParams } from '../../core/effect-params.js';
import { createSfzPatch, parseSfz, withSfzPitchMix } from './sfz.js';
import { createWasmFmPatch } from './wasm-fm.js';

const rootUrl = new URL('../../../', import.meta.url);
const assetsUrl = new URL('assets/', rootUrl);
const irCache = new Map();
const sfzPatchCache = new Map();
const sfzSampleCache = new Map();
const wasmModuleCache = new Map();

function cachedPromise(cache, key, load) {
  if (!cache.has(key)) {
    cache.set(key, load().catch(error => {
      cache.delete(key);
      throw error;
    }));
  }
  return cache.get(key);
}

function assetUrl(path, base = rootUrl) {
  const url = new URL(path.replaceAll('\\', '/'), base);
  if (url.origin !== assetsUrl.origin || !url.pathname.startsWith(assetsUrl.pathname) || url.search || url.hash) {
    throw new Error('Expected a local asset path under assets/: ' + path);
  }
  return url;
}

async function loadAsset(url) {
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' loading ' + url.pathname);
  return response;
}

export async function prepareRouteAReverb(project, sampleRate, assetBase) {
  const bus = findLegacyAuxBus(project, 'reverb');
  const effect = bus?.inserts?.find(insert => insert.type === 'reverb');
  if (!effect) return null;
  if (effect.preset === FDN_ROOM) {
    if (bus.mute || !effect.enabled) return { reverbEnabled: false };
    return { reverbEnabled: true, fdnReverb: {
      id: effect.id, type: FDN_ROOM, params: normalizeEffectParams(FDN_ROOM, effect.params),
    } };
  }
  const catalogAsset = findRouteAPatch(effect.preset)?.asset;
  if (effect.assetId === undefined && catalogAsset?.kind !== 'audio-ir') return null;
  if (bus.mute || !effect.enabled) return { reverbEnabled: false };
  const asset = effect.assetId === undefined ? catalogAsset : project.assets?.[effect.assetId];
  const name = effect.assetId ?? effect.preset;
  try {
    if (asset?.kind !== 'audio-ir') throw new Error('Missing audio-ir asset');
    if (asset.uri.startsWith('muse-asset://')) {
      const reverbImpulse = await audioAssetLoader(project,assetBase,sampleRate)(effect.assetId);
      return { reverbEnabled:true, reverbImpulse };
    }
    const url = assetUrl(asset.uri);
    const reverbImpulse = await cachedPromise(irCache, `${sampleRate}:${url.href}`, async () => {
      const response = await loadAsset(url);
      const context = new OfflineAudioContext(1, 1, sampleRate);
      const decoded = await context.decodeAudioData(await response.arrayBuffer());
      if (decoded.numberOfChannels > 2) throw new Error('Expected a mono or stereo impulse response');
      return decoded;
    });
    return { reverbEnabled: true, reverbImpulse };
  } catch (error) {
    throw new Error('Could not load reverb IR "' + name + '": ' + error.message, { cause: error });
  }
}

export const convolutionImpulseKey = effect => effect.assetId ?? '@preset:' + effect.preset;

export async function prepareConvolutionImpulses(project,sampleRate,assetBase) {
  const assets = { ...project.assets };
  const load = audioAssetLoader({ assets },assetBase,sampleRate), promises = new Map();
  for (const strip of [...project.tracks.map(t=>t.channel),...(project.buses ?? []),project.master]) {
    for (const effect of strip?.inserts ?? []) {
      if (!effect.enabled || effect.type!=='convolution-reverb') continue;
      const key = convolutionImpulseKey(effect);
      if (promises.has(key)) continue;
      if (!effect.assetId) assets[key]=findRouteAPatch(effect.preset)?.asset;
      promises.set(key,load(key));
    }
  }
  return new Map(await Promise.all([...promises].map(async ([key,promise])=>[key,await promise])));
}

// decodeAudioData resamples to the decoder's rate. Keep authored frame offsets
// and loop points on the source grid for the SFZ WAV and FLAC sample formats.
function sfzSampleRate(bytes) {
  const header = new DataView(bytes);
  if (header.byteLength >= 42 && header.getUint32(0) === 0x664c6143) {
    return header.getUint32(18) >>> 12;
  }
  if (header.byteLength >= 12 && header.getUint32(0) === 0x52494646 && header.getUint32(8) === 0x57415645) {
    for (let pos = 12; pos + 8 <= header.byteLength;) {
      const size = header.getUint32(pos + 4, true);
      if (header.getUint32(pos) === 0x666d7420 && size >= 16 && pos + 24 <= header.byteLength) {
        return header.getUint32(pos + 12, true);
      }
      pos += 8 + size + size % 2;
    }
  }
  return 0;
}

/** Prepare only opt-in patches. Runtime data stays out of the IR and V1 snapshots. */
export async function prepareRouteAPatches(project, tracks, sampleRate = 48000, assetBase = '/__muse_assets/') {
  const loadAudio = audioAssetLoader(project, assetBase);
  const prepared = new Map();
  const decoders = new Map();
  function loadSample(url, preserveFrames) {
    return cachedPromise(sfzSampleCache, `${preserveFrames ? 'source' : sampleRate}:${url.href}`, async () => {
      const response = await loadAsset(url);
      const bytes = await response.arrayBuffer();
      const rate = (preserveFrames && sfzSampleRate(bytes)) || sampleRate;
      if (!decoders.has(rate)) decoders.set(rate, new OfflineAudioContext(1, 1, rate));
      return decoders.get(rate).decodeAudioData(bytes);
    });
  }
  function loadSfz(url) {
    return cachedPromise(sfzPatchCache, `${sampleRate}:${url.href}`, async () => {
      const file = await loadAsset(url);
      const regions = parseSfz(await file.text());
      return createSfzPatch(await Promise.all(regions.map(async region => ({
        ...region, buffer: await loadSample(assetUrl(region.defaultPath + region.sample, url),
          region.end !== undefined || region.offset !== undefined || region.loop_start !== undefined),
      }))));
    });
  }
  for (const [index, track] of project.tracks.entries()) {
    const { patchId, assetId, params } = track.instrument;
    if (patchId === 'user-sampler') {
      if (!track.instrument.zones?.length) throw new Error('Configure sampler zones first');
      const regions = await Promise.all(track.instrument.zones.map(async zone => {
        const buffer = await loadAudio(zone.assetId);
        const frame = seconds => Math.round((seconds ?? 0) * buffer.sampleRate);
        return { buffer, sample: zone.assetId, pitch_keycenter: zone.rootPitch ?? 60,
          lokey: zone.lowPitch ?? 0, hikey: zone.highPitch ?? 127,
          lovel: zone.lowVelocity ?? 1, hivel: zone.highVelocity ?? 127,
          group: zone.group, off_by: zone.offBy, seq_length: zone.seqLength, seq_position: zone.seqPosition,
          sequenceGroup: JSON.stringify([zone.lowPitch ?? 0, zone.highPitch ?? 127, zone.lowVelocity ?? 1,
            zone.highVelocity ?? 127, zone.trigger ?? 'attack', zone.articulation, zone.seqLength]),
          amp_veltrack: zone.velTrackPct, trigger: zone.trigger, articulation: zone.articulation,
          volume: zone.gainDb, pan: zone.pan, tune: zone.tuneCents,
          ampeg_attack: (zone.attackMs ?? 0) / 1000, ampeg_release: (zone.releaseMs ?? 10) / 1000,
          ...(zone.endSec !== undefined && { end: Math.min(buffer.length - 1, Math.max(0, frame(zone.endSec) - 1)) }),
          offset: frame(zone.offsetSec), loop_start: frame(zone.loopStartSec), loop_end: frame(zone.loopEndSec) - 1,
          loop_mode: zone.oneShot ? 'one_shot' : zone.loopEndSec ? 'loop_continuous' : 'no_loop' };
      }));
      prepared.set(tracks[index], createSfzPatch(regions));
      continue;
    }
    const catalogEntry = findRouteAPatch(patchId);
    const catalogAsset = catalogEntry?.asset;
    const asset = assetId === undefined ? catalogAsset : project.assets?.[assetId];
    const type = catalogAsset?.kind === 'wasm-module' ? 'wasm-module'
      : catalogAsset?.kind === 'sfz' || asset?.kind === 'sfz' ? 'sfz' : null;
    if (!type) continue;
    try {
      if (track.kind !== 'instrument') throw new Error('Expected an instrument track');
      if (asset?.kind !== type) throw new Error('Missing ' + (type === 'sfz' ? 'SFZ' : 'WASM') + ' asset: ' + assetId);
      const url = assetUrl(asset.uri);
      if (type === 'sfz') {
        const basePatch = await loadSfz(url);
        const kit = params?.kit;
        if (kit && typeof kit === 'object' && catalogEntry?.notes?.length) {
          const pitchMix = new Map();
          for (const { id, pitch } of catalogEntry.notes) {
            const mix = kit[id];
            if (mix && ((mix.gainDb ?? 0) !== 0 || (mix.pan ?? 0) !== 0)) pitchMix.set(pitch, mix);
          }
          prepared.set(tracks[index], pitchMix.size ? withSfzPitchMix(basePatch, pitchMix) : basePatch);
        } else {
          prepared.set(tracks[index], basePatch);
        }
      } else {
        const module = await cachedPromise(wasmModuleCache, url.href,
          () => loadAsset(url).then(file => file.arrayBuffer()).then(bytes => WebAssembly.compile(bytes)));
        prepared.set(tracks[index], createWasmFmPatch(module, params));
      }
    } catch (error) {
      throw new Error('Could not load patch "' + patchId + '": ' + error.message, { cause: error });
    }
  }
  return prepared;
}
