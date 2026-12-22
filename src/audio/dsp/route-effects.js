import { isTrackEffect, normalizeEffectParams } from '../../core/effect-params.js';

export function prepareTrackEffects(project, tracks) {
  return prepareEffects(project.tracks.map(t => t.channel), tracks);
}

export function prepareBusEffects(project, folders) {
  return prepareEffects((project.buses ?? []).filter(b => b.kind === 'group'), folders);
}

export function prepareMasterEffects(project) {
  const master = project.master ?? {};
  return prepareEffects([master], [master]).get(master) ?? [];
}

function prepareEffects(sources, targets) {
  const effects = new Map();
  for (const [index, source] of sources.entries()) {
    const inserts = (source.inserts ?? [])
      .filter(effect => effect.enabled && isTrackEffect(effect.type))
      .map(effect => ({ ...effect, params: normalizeEffectParams(effect.type, effect.params) }));
    if (inserts.length && targets[index]) effects.set(targets[index], inserts);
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
  const externalSidechain = Boolean(effect.sidechainSourceId);
  const node = new AudioWorkletNode(context, 'muse-route-effect', {
    numberOfInputs: externalSidechain ? 2 : 1,
    channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2],
    parameterData: Object.fromEntries(Object.entries(effect.params).map(([k, v]) => [effect.type + '.' + k, v])),
    processorOptions: { type: effect.type, params: effect.params, externalSidechain },
  });
  node.onprocessorerror = () => onError(new Error(`Audio effect ${effect.id} (${effect.type}) stopped`));
  return node;
}
