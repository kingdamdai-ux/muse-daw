import { V2_PPQN } from './constants.js';

export const PROJECT_V2_SCHEMA = 'muse-daw.project/v2';

const string = (minLength = 0, maxLength = Infinity) => ({ type: 'string', minLength, maxLength });
const number = (minimum = -Infinity, maximum = Infinity) => ({ type: 'number', minimum, maximum });
const integer = (minimum, maximum) => ({ ...number(minimum, maximum), type: 'integer' });
const oneOf = (...values) => ({ enum: values });
const array = (items, maxItems = Infinity) => ({ type: 'array', items, maxItems });
const object = (required, properties, extra = false) => ({ type: 'object', required, properties, extra });
const record = extra => object([], {}, extra);

const bool = { type: 'boolean' };
const id = string(1);
const tick = integer(0);
const positive = integer(1);
const pitchClass = integer(0, 11);
const bpm = number(4, 1000);
const pan = number(-1, 1);
const percentage = number(0, 100);
const gain = (max = 24) => number(-120, max);
const meterNumerator = integer(1, 32);
const meterDenominator = oneOf(1, 2, 4, 8, 16, 32);
const tempoCurve = oneOf('step', 'linear');
const timestamp = { ...string(), format: 'date-time' };
const params = record({ type: ['number', 'string', 'boolean'] });

// Keep the constraints in sync with docs/project-ir-v2.schema.json. These rules
// can be loaded directly in a browser, including from a static file server.
const insert = object(['id', 'type', 'enabled'], {
  id, type: id, enabled: bool, preset: string(), assetId: string(), params,
});
const inserts = array(insert);
const eqBand = object(['type', 'freqHz', 'q', 'gainDb'], {
  type: oneOf('highpass', 'lowpass', 'peaking', 'lowshelf', 'highshelf'),
  freqHz: number(20, 20000), q: number(0.1, 24), gainDb: number(-24, 24),
});
const lane = object(['points'], {
  points: array(object(['tick', 'value'], {
    tick, value: number(), interp: oneOf('step', 'linear', 'bezier'),
  })),
});
const note = object(['tick', 'duration', 'pitch', 'velocity'], {
  id: string(), tick, duration: positive, pitch: integer(0, 127), velocity: integer(1, 127),
  probability: percentage, articulation: string(), detuneCents: number(-1200, 1200),
});
const clip = object(['id', 'startTick', 'durationTicks'], {
  id, name: string(0, 80), startTick: tick, durationTicks: positive, notes: array(note),
  audioAssetId: string(), audioOffsetSec: number(0), controllers: record(lane),
});
const instrument = object(['patchId'], {
  patchId: id, assetId: string(), articulation: string(), params,
});
const channel = object(['gainDb', 'pan', 'mute', 'solo'], {
  gainDb: gain(), pan, mute: bool, solo: bool, inserts,
  sends: array(object(['busId', 'gainDb'], { busId: id, gainDb: gain(12), preFader: bool })),
  eq: object(['enabled', 'bands'], { enabled: bool, bands: array(eqBand, 8) }),
  sidechain: object([], {
    enabled: bool, sourceTrackId: string(), depthPct: percentage, releaseMs: number(20, 1000),
  }),
});
const track = object(['id', 'name', 'kind', 'channel', 'instrument', 'clips'], {
  id, name: string(0, 80), kind: oneOf('instrument', 'drum', 'audio'),
  role: string(), outputBusId: string(), channel, instrument, clips: array(clip), automation: record(lane),
});

const project = object(['schema', 'meta', 'transport', 'harmony', 'tracks', 'master'], {
  schema: oneOf(PROJECT_V2_SCHEMA),
  meta: object(['id', 'title'], {
    id: string(1, 128), title: string(0, 200), genre: string(0, 80),
    createdAt: timestamp, updatedAt: timestamp,
    mixTarget: object([], { targetLufs: number(-36, -5), maxTruePeakDbtp: number(-6, 0) }),
  }),
  transport: object(['ppqn', 'initialBpm', 'initialTimeSignature', 'totalBars'], {
    ppqn: oneOf(V2_PPQN), initialBpm: bpm, totalBars: integer(1, 4096), swing: number(0, 0.5),
    initialTimeSignature: { type: 'array', tuple: [meterNumerator, meterDenominator] },
    tempoMap: array(object(['tick', 'bpm', 'curve'], { tick, bpm, curve: tempoCurve })),
    timeSignatures: array(object(['bar', 'numerator', 'denominator'], {
      bar: positive, numerator: meterNumerator, denominator: meterDenominator,
    })),
  }),
  harmony: object(['initialKey'], {
    initialKey: object(['root', 'scale'], { root: pitchClass, scale: oneOf('major', 'minor', 'off') }),
    modulations: array(object(['bar', 'root', 'scale'], {
      bar: positive, root: pitchClass, scale: oneOf('major', 'minor'),
    })),
    chords: array(object(['tick', 'duration', 'root', 'quality'], {
      tick, duration: positive, root: pitchClass, quality: string(1, 32), bass: pitchClass,
    })),
  }),
  sections: array(object(['id', 'name', 'startBar', 'endBar'], {
    id, name: string(0, 80), startBar: positive, endBar: positive, color: string(0, 32),
  })),
  assets: record(object(['kind', 'uri'], {
    kind: oneOf('audio', 'audio-ir', 'sfz', 'wasm-module'), uri: id,
    sha256: { ...string(64, 64), pattern: /^[a-f0-9]{64}$/ },
    sampleRate: integer(8000, 192000), channels: integer(1, 8), durationSec: number(0),
  })),
  buses: array(object(['id', 'kind', 'name', 'gainDb', 'pan'], {
    id, kind: oneOf('group', 'aux'), name: string(0, 80), gainDb: gain(), pan, mute: bool, solo: bool, inserts,
  })),
  tracks: array(track, 128),
  master: object(['gainDb'], {
    gainDb: gain(12),
    quality: object([], {
      oversample: oneOf('none', '2x', '4x'),
      saturation: object(['enabled', 'warmth'], { enabled: bool, warmth: percentage }),
      imager: object(['enabled', 'widthPct'], { enabled: bool, widthPct: percentage }),
    }),
    multiband: record(true),
    maximizer: object(['enabled'], {
      enabled: bool, thresholdDb: number(-36, 0), ceilingDbtp: number(-6, 0), releaseMs: number(10, 1000),
    }),
  }),
});

function invalid(path, message) {
  throw new Error(`${path}: ${message}`);
}

function isRecord(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isDateTime(value) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})t(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:z|[+-](\d{2}):(\d{2}))$/i.exec(value);
  if (parts?.[0] !== value) return false;
  const [, year, month, day, hour, minute, second, offsetHour, offsetMinute] = parts.map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= days[month - 1] && hour <= 23 && minute <= 59 && second <= 60 &&
    !(offsetHour > 23 || offsetMinute > 59);
}

function checkJson(value, path, ancestors) {
  if (value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) return;
  if (!(Array.isArray(value) || isRecord(value))) invalid(path, 'expected a JSON value');
  if (ancestors.has(value)) invalid(path, 'circular reference');
  ancestors.add(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) checkJson(value[index], `${path}[${index}]`, ancestors);
  } else {
    if (isRecord(value.bindings) && Object.hasOwn(value.bindings, 'native')) {
      invalid(`${path}.bindings.native`, 'native bindings are not supported');
    }
    for (const [key, entry] of Object.entries(value)) checkJson(entry, `${path}.${key}`, ancestors);
  }
  ancestors.delete(value);
}

function check(rule, value, path) {
  if (rule === true) {
    checkJson(value, path, new Set());
    return;
  }
  if (rule.enum) {
    if (!rule.enum.includes(value)) invalid(path, `expected one of ${rule.enum.join(', ')}`);
    return;
  }
  switch (rule.type) {
    case 'object':
      if (!isRecord(value)) invalid(path, 'expected an object');
      if (rule.extra === true) {
        checkJson(value, path, new Set());
        break;
      }
      for (const key of rule.required) {
        if (!Object.hasOwn(value, key)) invalid(`${path}.${key}`, 'required property');
      }
      for (const [key, entry] of Object.entries(value)) {
        const propertyPath = `${path}.${key}`;
        const propertyRule = Object.hasOwn(rule.properties, key) ? rule.properties[key] : rule.extra;
        if (!propertyRule) invalid(propertyPath, 'unexpected property');
        check(propertyRule, entry, propertyPath);
      }
      break;
    case 'array':
      if (!Array.isArray(value)) invalid(path, 'expected an array');
      if (rule.tuple && value.length !== rule.tuple.length) invalid(path, `expected ${rule.tuple.length} items`);
      if (value.length > rule.maxItems) invalid(path, `expected at most ${rule.maxItems} items`);
      for (let index = 0; index < value.length; index++) {
        check(rule.tuple?.[index] ?? rule.items, value[index], `${path}[${index}]`);
      }
      break;
    case 'string': {
      if (typeof value !== 'string') invalid(path, 'expected a string');
      const length = [...value].length;
      if (length < rule.minLength || length > rule.maxLength) {
        invalid(path, `expected a string of length ${rule.minLength}–${rule.maxLength}`);
      }
      if (rule.pattern && !rule.pattern.test(value)) invalid(path, 'invalid string pattern');
      if (rule.format === 'date-time' && !isDateTime(value)) invalid(path, 'expected an RFC 3339 date-time');
      break;
    }
    case 'number':
    case 'integer':
      if (!Number.isFinite(value) || (rule.type === 'integer' && !Number.isInteger(value))) {
        invalid(path, `expected a finite ${rule.type}`);
      }
      if (value < rule.minimum || value > rule.maximum) {
        invalid(path, `expected a value between ${rule.minimum} and ${rule.maximum}`);
      }
      break;
    case 'boolean':
      if (typeof value !== 'boolean') invalid(path, 'expected a boolean');
      break;
    default:
      if (!(Number.isFinite(value) || ['string', 'boolean'].includes(typeof value))) {
        invalid(path, 'expected a finite number, string, or boolean');
      }
  }
}

export function validateProjectV2(doc) {
  check(project, doc, '$');
  return doc;
}

export function createEmptyProjectV2({ title = 'Untitled', initialBpm = 120, totalBars = 1 } = {}) {
  return validateProjectV2({
    schema: PROJECT_V2_SCHEMA,
    meta: { id: 'project', title },
    transport: { ppqn: V2_PPQN, initialBpm, initialTimeSignature: [4, 4], totalBars },
    harmony: { initialKey: { root: 0, scale: 'off' } },
    sections: [],
    assets: {},
    buses: [],
    tracks: [],
    master: { gainDb: 0 },
  });
}

export function linearToDb(gain) {
  return Math.max(-120, 20 * Math.log10(gain));
}

export function dbToLinear(db) {
  return db <= -120 ? 0 : 10 ** (db / 20);
}
