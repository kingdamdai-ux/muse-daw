import { findRouteAPatch } from '../../core/patch-catalog.js';
import { findLegacyAuxBus } from '../../core/migrate-v1.js';
import { FDN_ROOM, normalizeEffectParams } from '../../core/effect-params.js';
import { createSfzPatch, parseSfz } from './sfz.js';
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

export async function prepareRouteAReverb(project, sampleRate) {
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

/** Prepare only opt-in patches. Runtime data stays out of the IR and V1 snapshots. */
export async function prepareRouteAPatches(project, tracks, sampleRate = 48000) {
  const prepared = new Map();
  let decoder;
  function loadSample(url) {
    return cachedPromise(sfzSampleCache, `${sampleRate}:${url.href}`, async () => {
      const response = await loadAsset(url);
      decoder ??= new OfflineAudioContext(1, 1, sampleRate);
      return decoder.decodeAudioData(await response.arrayBuffer());
    });
  }
  function loadSfz(url) {
    return cachedPromise(sfzPatchCache, `${sampleRate}:${url.href}`, async () => {
      const file = await loadAsset(url);
      const regions = parseSfz(await file.text());
      return createSfzPatch(await Promise.all(regions.map(async region => ({
        ...region, buffer: await loadSample(assetUrl(region.defaultPath + region.sample, url)),
      }))));
    });
  }
  for (const [index, track] of project.tracks.entries()) {
    const { patchId, assetId, params } = track.instrument;
    const catalogAsset = findRouteAPatch(patchId)?.asset;
    const asset = assetId === undefined ? catalogAsset : project.assets?.[assetId];
    const type = catalogAsset?.kind === 'wasm-module' ? 'wasm-module'
      : catalogAsset?.kind === 'sfz' || asset?.kind === 'sfz' ? 'sfz' : null;
    if (!type) continue;
    try {
      if (track.kind !== 'instrument') throw new Error('Expected an instrument track');
      if (asset?.kind !== type) throw new Error('Missing ' + (type === 'sfz' ? 'SFZ' : 'WASM') + ' asset: ' + assetId);
      const url = assetUrl(asset.uri);
      if (type === 'sfz') {
        prepared.set(tracks[index], await loadSfz(url));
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
