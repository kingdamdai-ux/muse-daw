import { findRouteAPatch } from './patch-catalog.js';

export const AUX_WEB_EFFECTS = ['convolution-reverb', 'stereo-flanger', 'shimmer-reverb', 'multiband-compressor', 'stereo-phaser', 'gate-expander', 'de-esser', 'stereo-chorus', 'stereo-imager', 'stereo-delay', 'saturator', 'vca-compressor', 'dynamic-eq', 'bus-limiter'];
export const FDN_ROOM = 'fdn-room';

const effects = {
  'convolution-reverb': {
    preDelayMs:[0,0,200], lowCutHz:[60,20,1000], highCutHz:[16000,1000,20000], mixPct:[100,0,100],
  },
  'stereo-flanger': {
    delayMs:[2.2,.2,12], depthMs:[1.8,0,8], rateHz:[.35,.02,8], feedbackPct:[55,-92,92],
    stereoPhaseDeg:[90,0,180], lowCutHz:[100,20,1000], mixPct:[45,0,100],
  },
  'shimmer-reverb': {
    decaySec:[3.2,.4,12], shimmerPct:[45,0,100], pitchSemitones:[12,-12,12],
    dampingHz:[5500,1000,14000], preDelayMs:[24,0,150], mixPct:[100,0,100],
  },
  'multiband-compressor': {
    lowCrossoverHz:[160,40,800], highCrossoverHz:[2800,800,12000],
    lowThresholdDb:[-20,-60,0], midThresholdDb:[-20,-60,0], highThresholdDb:[-22,-60,0],
    ratio:[3,1,20], attackMs:[10,.2,100], releaseMs:[120,10,1000],
    lowGainDb:[0,-18,18], midGainDb:[0,-18,18], highGainDb:[0,-18,18], mixPct:[100,0,100],
  },
  'stereo-phaser': {
    stages:[6,2,12], rateHz:[.4,.02,8], depthPct:[75,0,100], centerHz:[900,100,6000],
    feedbackPct:[40,-90,90], stereoPhaseDeg:[90,0,180], mixPct:[50,0,100],
  },
  'gate-expander': {
    thresholdDb: [-36,-80,0], rangeDb: [-40,-80,0], ratio: [4,1,20], hysteresisDb: [3,0,12],
    attackMs: [1.5,0.1,50], holdMs: [40,0,500], releaseMs: [120,5,1000],
    lowCutHz: [80,20,4000], highCutHz: [12000,500,20000], mixPct: [100,0,100],
  },
  'de-esser': {
    frequencyHz: [6500,2000,16000], q: [1.6,0.3,8], thresholdDb: [-24,-60,0], maxReductionDb: [8,0,24],
    attackMs: [1.2,0.1,30], releaseMs: [45,5,300], mixPct: [100,0,100],
  },
  'stereo-delay': {
    timeMs: [375, 10, 2000], feedbackPct: [35, 0, 92], pingPongPct: [100, 0, 100],
    lowCutHz: [140, 20, 2000], highCutHz: [6500, 1000, 20000], modRateHz: [0.6, 0.05, 5],
    modDepthMs: [0.8, 0, 4], mixPct: [35, 0, 100],
  },
  'stereo-imager': {
    crossoverHz: [160, 40, 800], lowWidthPct: [0, 0, 200], highWidthPct: [125, 0, 200], mixPct: [100, 0, 100],
  },
  'bus-limiter': {
    thresholdDb: [-6, -36, 0], ceilingDb: [-1, -24, 0], releaseMs: [60, 5, 500],
    softClipPct: [30, 0, 100], mixPct: [100, 0, 100],
  },
  'stereo-chorus': {
    rateHz: [0.8, 0.05, 8], depthMs: [3.5, 0, 15], delayMs: [12, 2, 35],
    feedbackPct: [15, 0, 75], widthPct: [100, 0, 100], mixPct: [40, 0, 100],
  },
  saturator: {
    driveDb: [6, 0, 24], bias: [0.08, 0, 0.5], toneHz: [8000, 800, 20000],
    outputDb: [0, -24, 12], mixPct: [100, 0, 100],
  },
  'vca-compressor': {
    thresholdDb: [-18, -60, 0],
    ratio: [4, 1, 20],
    kneeDb: [6, 0, 24],
    attackMs: [10, 0.1, 100],
    releaseMs: [120, 10, 1000],
    makeupDb: [0, -12, 24],
    driveDb: [0, 0, 12],
    mixPct: [100, 0, 100],
  },
  'transient-shaper': {
    attackDb: [0, -12, 12],
    sustainDb: [0, -12, 12],
  },
  'dynamic-eq': {
    maxBoostDb: [0, 0, 18],
    frequencyHz: [250, 20, 18000],
    q: [1.4, 0.2, 12],
    thresholdDb: [-24, -60, 0],
    maxCutDb: [6, 0, 18],
    attackMs: [10, 0.1, 100],
    releaseMs: [120, 10, 1000],
  },
  [FDN_ROOM]: {
    decaySec: [1.6, 0.2, 8],
    dampingHz: [6000, 1000, 12000],
    preDelayMs: [20, 0, 120],
  },
};

export function isTrackEffect(type) {
  return type !== FDN_ROOM && Object.hasOwn(effects, type);
}

export function effectParameterRanges(type) {
  return Object.entries(effects[type] ?? {}).map(([name, [initial, min, max]]) =>
    ({ name, initial, min, max }));
}

export function normalizeEffectParams(type, params = {}, path = type) {
  const controls = effects[type];
  if (type === 'multiband-compressor' && (params.lowCrossoverHz ?? 160) >= (params.highCrossoverHz ?? 2800)){
    throw new Error(path + ': lowCrossoverHz must be below highCrossoverHz');
  }
  if (type === 'convolution-reverb' && (params.lowCutHz ?? 60) >= (params.highCutHz ?? 16000))
    throw new Error(path + ': lowCutHz must be below highCutHz');
  if (type === 'gate-expander' && (params.lowCutHz ?? 80) >= (params.highCutHz ?? 12000)){
    throw new Error(path + ': lowCutHz must be below highCutHz');
  }
  for (const name of Object.keys(params)) {
    if (!Object.hasOwn(controls, name)) throw new Error(`${path}.params.${name}: unknown parameter`);
  }
  return Object.fromEntries(Object.entries(controls).map(([name, [initial, min, max]]) => {
    const value = Object.hasOwn(params, name) ? params[name] : initial;
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new Error(`${path}.params.${name}: expected a number from ${min} to ${max}`);
    }
    return [name, value];
  }));
}

export const SIDECHAINABLE_EFFECTS = new Set(['multiband-compressor', 'gate-expander', 'de-esser', 'clap-fx', 'dynamic-eq', 'vca-compressor']);

export function validateEffectSettings(project) {
  const groups = (project.buses ?? []).filter(bus => bus.kind === 'group');
  const sources = new Set([...project.tracks, ...groups].map(t => t.id));
  const buses = new Map((project.buses ?? []).map(b => [b.id,b]));
  for (const bus of buses.values()){
    if (bus.kind === 'aux' && (bus.sends?.length || (bus.outputBusId && bus.outputBusId !== 'master')))
      throw new Error('Aux must route directly to master');
    const path = new Set();
    for (let b = bus; b; b = buses.get(b.outputBusId)){
      if (path.has(b.id)) throw new Error('Circular bus routing');
      path.add(b.id);
      if (path.size > 8) throw new Error('Bus routing exceeds 8 levels');
      if (!b.outputBusId || b.outputBusId === 'master') break;
      if (buses.get(b.outputBusId)?.kind !== 'group') throw new Error('Invalid parent group');
    }
    const sent = new Set();
    for (const { busId } of bus.sends ?? []){
      if (buses.get(busId)?.kind !== 'aux' || sent.has(busId)) throw new Error('Invalid or duplicate group send');
      sent.add(busId);
    }
    for (const key of Object.keys(bus.automation ?? {})){
      if (key.startsWith('send:') && (bus.kind !== 'group' || buses.get(key.slice(5))?.kind !== 'aux'))
        throw new Error('Invalid automated group send');
    }
  }
  const dependencies = new Map();
  for (const target of [...project.tracks, ...project.buses ?? [], project.master ?? {}]) {
    const keys = [];
    for (const fx of (target.channel ?? target).inserts ?? []) {
      if (fx.sidechainSourceId === undefined) continue;
      if (!SIDECHAINABLE_EFFECTS.has(fx.type) || !sources.has(fx.sidechainSourceId)) throw new Error('Invalid FX sidechain source or effect type');
      keys.push(fx.sidechainSourceId);
    }
    if (target.kind === 'group') keys.push(...[...project.tracks, ...groups].filter(t => t.outputBusId === target.id).map(t => t.id));
    if (target.kind === 'aux') {
      for (const t of [...project.tracks, ...groups]) {
        if ((t.channel ?? t).sends?.some(s => s.busId === target.id) ||
            t.automation?.['send:' + target.id] || t.automation?.[target.id + 'Send']) keys.push(t.id);
      }
    }
    dependencies.set(target.id ?? 'master', keys);
  }
  const visiting = new Set();
  function visit(id) {
    if (visiting.has(id)) throw new Error('Circular FX sidechain: ' + id);
    if (!dependencies.has(id)) return;
    visiting.add(id);
    for (const key of dependencies.get(id)) visit(key);
    visiting.delete(id);
    dependencies.delete(id);
  }
  for (const id of dependencies.keys()) visit(id);

  function validateImpulse(effect, path) {
    if (effect.type !== 'convolution-reverb') return;
    const asset = effect.assetId === undefined ? findRouteAPatch(effect.preset)?.asset : project.assets?.[effect.assetId];
    if (asset?.kind !== 'audio-ir' || !/^(assets\/|muse-asset:\/\/)/.test(asset.uri)) throw new Error(path + ': missing portable audio-ir');
  }
  const validClapFxId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id);
  function validateClapFx(effect, path) {
    if (!validClapFxId(effect.preset)) throw new Error(`${path}.preset: expected portable CLAP effect preset ID`);
    if (effect.assetId !== undefined) throw new Error(`${path}.assetId: unsupported for clap-fx`);
    for (const [name, value] of Object.entries(effect.params ?? {})) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        throw new Error(`${path}.params.${name}: expected a number from 0 to 1`);
      }
    }
  }
  for (const track of project.tracks) {
    for (const effect of track.channel.inserts ?? []) {
      const path = `track ${track.id} insert ${effect.id}`;
      validateImpulse(effect,path);
      if (isTrackEffect(effect.type)) normalizeEffectParams(effect.type, effect.params, path);
      if (effect.type === 'clap-fx') validateClapFx(effect, path);
      if (effect.type === 'reverb' && effect.preset === FDN_ROOM) {
        throw new Error(`${path}: ${FDN_ROOM} requires an aux bus`);
      }
    }
  }
  for (const effect of project.master?.inserts ?? []) {
    const path = 'master insert ' + effect.id;
    validateImpulse(effect,path);
    if (effect.type === 'clap-fx') validateClapFx(effect, path);
    else if (isTrackEffect(effect.type)) normalizeEffectParams(effect.type, effect.params, path);
    else throw new Error(path + ': unsupported master effect');
  }
  for (const bus of project.buses ?? []) {
    for (const effect of bus.inserts ?? []) {
      const path = `bus ${bus.id} insert ${effect.id}`;
      validateImpulse(effect,path);
      if (isTrackEffect(effect.type)) {
        if (bus.kind !== 'group' && !AUX_WEB_EFFECTS.includes(effect.type)) throw new Error(`${path}: ${effect.type} requires a track or group`);
        normalizeEffectParams(effect.type, effect.params, path);
      }
      if (effect.type === 'clap-fx') {
        validateClapFx(effect, path);
      }
      if (effect.type === 'reverb' && effect.preset === FDN_ROOM) {
        if (bus.kind !== 'aux') throw new Error(`${path}: ${FDN_ROOM} requires an aux bus`);
        if (effect.assetId !== undefined) throw new Error(`${path}.assetId: unsupported for ${FDN_ROOM}`);
        normalizeEffectParams(FDN_ROOM, effect.params, path);
      }
    }
  }
}
