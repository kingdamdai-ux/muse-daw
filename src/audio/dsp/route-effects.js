import { isTrackEffect, normalizeEffectParams } from '../../core/effect-params.js';

export function prepareTrackEffects(project, tracks) {
  const effects = new Map();
  for (const [index, track] of project.tracks.entries()) {
    const inserts = (track.channel.inserts ?? [])
      .filter(effect => effect.enabled && isTrackEffect(effect.type))
      .map(effect => ({ ...effect, params: normalizeEffectParams(effect.type, effect.params) }));
    if (inserts.length) effects.set(tracks[index], inserts);
  }
  return effects;
}

const loaded = new WeakMap();
export function loadRouteEffects(context) {
  if (!loaded.has(context)) {
    loaded.set(context, context.audioWorklet.addModule(new URL('./route-effects.worklet.js', import.meta.url))
      .catch(error => {
        loaded.delete(context);
        throw error;
      }));
  }
  return loaded.get(context);
}

export function createRouteEffectNode(context, effect, onError) {
  const node = new AudioWorkletNode(context, 'muse-route-effect', {
    channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2],
    processorOptions: { type: effect.type, params: effect.params },
  });
  node.onprocessorerror = () => onError(new Error(`Audio effect ${effect.id} (${effect.type}) stopped`));
  return node;
}
