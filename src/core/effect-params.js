const effects = {
  'vca-compressor': {
    thresholdDb: [-18, -60, 0],
    ratio: [4, 1, 20],
    kneeDb: [6, 0, 24],
    attackMs: [10, 0.1, 100],
    releaseMs: [120, 10, 1000],
    makeupDb: [0, -12, 24],
    driveDb: [0, 0, 12],
  },
  'transient-shaper': {
    attackDb: [0, -12, 12],
    sustainDb: [0, -12, 12],
  },
};

export function isTrackEffect(type) {
  return Object.hasOwn(effects, type);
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
    }
  }
  for (const bus of project.buses ?? []) {
    for (const effect of bus.inserts ?? []) {
      if (isTrackEffect(effect.type)) throw new Error(`bus ${bus.id} insert ${effect.id}: ${effect.type} requires a track`);
    }
  }
}
