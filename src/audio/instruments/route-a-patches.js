import { findRouteAPatch } from '../../core/patch-catalog.js';
import { findLegacyAuxBus } from '../../core/migrate-v1.js';
import { createSfzPatch, parseSfz } from './sfz.js';

const rootUrl = new URL('../../../', import.meta.url);
const assetsUrl = new URL('assets/', rootUrl);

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
  const catalogAsset = findRouteAPatch(effect.preset)?.asset;
  if (effect.assetId === undefined && catalogAsset?.kind !== 'audio-ir') return null;
  if (bus.mute || !effect.enabled) return { reverbEnabled: false };
  const asset = effect.assetId === undefined ? catalogAsset : project.assets?.[effect.assetId];
  const name = effect.assetId ?? effect.preset;
  try {
    if (asset?.kind !== 'audio-ir') throw new Error('Missing audio-ir asset');
    const response = await loadAsset(assetUrl(asset.uri));
    const context = new OfflineAudioContext(1, 1, sampleRate);
    const reverbImpulse = await context.decodeAudioData(await response.arrayBuffer());
    if (reverbImpulse.numberOfChannels > 2) throw new Error('Expected a mono or stereo impulse response');
    return { reverbEnabled: true, reverbImpulse };
  } catch (error) {
    throw new Error('Could not load reverb IR "' + name + '": ' + error.message, { cause: error });
  }
}

/** Prepare only opt-in patches. Runtime data stays out of the IR and V1 snapshots. */
export async function prepareRouteAPatches(project, tracks) {
  const prepared = new Map();
  const patchCache = new Map();
  const sampleCache = new Map();
  let decoder;
  function loadSample(url) {
    if (!sampleCache.has(url.href)) {
      sampleCache.set(url.href, (async () => {
        const response = await loadAsset(url);
        decoder ??= new OfflineAudioContext(1, 1, 48000);
        return decoder.decodeAudioData(await response.arrayBuffer());
      })());
    }
    return sampleCache.get(url.href);
  }
  async function loadSfz(url) {
    const file = await loadAsset(url);
    const regions = parseSfz(await file.text());
    return createSfzPatch(await Promise.all(regions.map(async region => ({
      ...region, buffer: await loadSample(assetUrl(region.defaultPath + region.sample, url)),
    }))));
  }
  for (const [index, track] of project.tracks.entries()) {
    if (track.kind !== 'instrument') continue;
    const { patchId, assetId } = track.instrument;
    const catalogAsset = findRouteAPatch(patchId)?.asset;
    const asset = assetId === undefined ? catalogAsset : project.assets?.[assetId];
    if (asset?.kind !== 'sfz' && catalogAsset?.kind !== 'sfz') continue;
    try {
      if (asset?.kind !== 'sfz') throw new Error('Missing SFZ asset: ' + assetId);
      const url = assetUrl(asset.uri);
      if (!patchCache.has(url.href)) patchCache.set(url.href, loadSfz(url));
      prepared.set(tracks[index], await patchCache.get(url.href));
    } catch (error) {
      throw new Error('Could not load patch "' + patchId + '": ' + error.message, { cause: error });
    }
  }
  return prepared;
}
