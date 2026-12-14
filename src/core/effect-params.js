export const FDN_ROOM = 'fdn-room';

const effects = {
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

export function validateEffectSettings(project) {
  for (const track of project.tracks) {
    for (const effect of track.channel.inserts ?? []) {
      if (isTrackEffect(effect.type)) normalizeEffectParams(effect.type, effect.params, `track ${track.id} insert ${effect.id}`);
      if (effect.type === 'reverb' && effect.preset === FDN_ROOM) {
        throw new Error(`track ${track.id} insert ${effect.id}: ${FDN_ROOM} requires an aux bus`);
      }
    }
  }
  for (const bus of project.buses ?? []) {
    for (const effect of bus.inserts ?? []) {
      if (isTrackEffect(effect.type)) {
        const path = `bus ${bus.id} insert ${effect.id}`;
        if (bus.kind !== 'group') throw new Error(`${path}: ${effect.type} requires a track or group`);
        normalizeEffectParams(effect.type, effect.params, path);
      }
      if (effect.type === 'reverb' && effect.preset === FDN_ROOM) {
        const path = `bus ${bus.id} insert ${effect.id}`;
        if (bus.kind !== 'aux') throw new Error(`${path}: ${FDN_ROOM} requires an aux bus`);
        if (effect.assetId !== undefined) throw new Error(`${path}.assetId: unsupported for ${FDN_ROOM}`);
        normalizeEffectParams(FDN_ROOM, effect.params, path);
      }
    }
  }
}
