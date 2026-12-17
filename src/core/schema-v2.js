import { V2_PPQN } from './constants.js';
import { validateEffectSettings, effectParameterRanges } from './effect-params.js';
import { projectV2Rules } from './schema-v2-rules.js';

export const PROJECT_V2_SCHEMA = 'muse-daw.project/v2';

export function createEmptyProjectV2({ title = '', initialBpm = 120, totalBars = 1 } = {}){
  const doc = {
    schema: PROJECT_V2_SCHEMA,
    meta: { id: globalThis.crypto?.randomUUID?.() ?? `project-${Date.now()}-${Math.random().toString(36).slice(2)}`, title },
    transport: { ppqn: V2_PPQN, initialBpm, initialTimeSignature: [4, 4], totalBars },
    harmony: { initialKey: { root: 0, scale: 'off' } },
    tracks: [],
    master: { gainDb: linearToDb(0.8) },
  };
  validateProjectV2(doc);
  return doc;
}

export function linearToDb(gain){
  return Math.max(-120, 20 * Math.log10(gain));
}

export function dbToLinear(db){
  return db <= -120 ? 0 : 10 ** (db / 20);
}

const types = {
  object: value => value !== null && typeof value === 'object' &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value)),
  array: Array.isArray,
  string: value => typeof value === 'string',
  number: Number.isFinite,
  integer: Number.isInteger,
  boolean: value => typeof value === 'boolean',
};

function validDateTime(value){
  const match = /^(\d{4})-(\d{2})-(\d{2})t(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(z|[+-](\d{2}):(\d{2}))$/i.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute, second, zone, offsetHour, offsetMinute] = match;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (!(+day >= 1 && +day <= days[+month - 1] && +hour < 24 && +minute < 60)) return false;
  if (zone.toLowerCase() !== 'z' && !(+offsetHour < 24 && +offsetMinute < 60)) return false;
  if (+second < 60) return true;
  const sign = zone[0] === '-' ? -1 : 1;
  const offset = zone.toLowerCase() === 'z' ? 0 : sign * (+offsetHour * 60 + +offsetMinute);
  return +second === 60 && (+hour * 60 + +minute - offset + 1440) % 1440 === 1439;
}

// Validate the JSON Schema keywords used by the project IR and MCP tools.
export function validateSchema(value, rule, path){
  if (rule.$ref) rule = rule.$ref.split('/').slice(1).reduce((node, key) => node[key], projectV2Rules);
  const fail = message => { throw new Error(`${path}: ${message}`); };
  const matches = schema => {
    try {
      validateSchema(value, schema, path);
      return true;
    } catch {
      return false;
    }
  };
  if (rule.anyOf && !rule.anyOf.some(matches)) fail('expected one of the allowed forms');
  if (rule.oneOf && rule.oneOf.filter(matches).length !== 1) fail('expected exactly one allowed form');
  for (const schema of rule.allOf ?? []) validateSchema(value, schema, path);
  if (rule.if && matches(rule.if) && rule.then) validateSchema(value, rule.then, path);
  if (rule.type && ![rule.type].flat().some(type => types[type](value))){
    fail(`expected ${[rule.type].flat().join(' or ')}`);
  }
  if (Object.hasOwn(rule, 'const') && value !== rule.const) fail(`expected ${rule.const}`);
  if (rule.enum && !rule.enum.includes(value)) fail(`expected one of ${rule.enum.join(', ')}`);
  if (typeof value === 'number' && (value < rule.minimum || value > rule.maximum || value <= rule.exclusiveMinimum)) fail('number out of range');
  if (typeof value === 'string'){
    const length = [...value].length;
    if (length < rule.minLength || length > rule.maxLength) fail('string length out of range');
    if (rule.pattern && !new RegExp(rule.pattern, 'u').test(value)) fail('invalid string pattern');
    if (rule.format === 'date-time' && !validDateTime(value)) fail('invalid date-time');
  }
  if (Array.isArray(value)){
    if (value.length < rule.minItems || value.length > rule.maxItems) fail('array length out of range');
    for (let i = 0; i < value.length; i++){
      const item = rule.prefixItems?.[i] ?? rule.items;
      if (item) validateSchema(value[i], item, `${path}[${i}]`);
    }
  } else if (types.object(value)){
    for (const key of rule.required ?? []){
      if (!Object.hasOwn(value, key)) fail(`missing ${key}`);
    }
    for (const [key, field] of Object.entries(value)){
      const child = Object.hasOwn(rule.properties ?? {}, key) ? rule.properties[key] : rule.additionalProperties;
      if (child === false) fail(`unexpected property ${key}`);
      if (child && child !== true) validateSchema(field, child, `${path}.${key}`);
    }
  }
}

export function validateProjectV2(doc){
  validateSchema(doc, projectV2Rules, 'project');
  for (const { uri } of Object.values(doc.assets ?? {})){
    if (/^data:audio\//i.test(uri) || /^muse-asset:\/\/[a-f0-9]{64}\.(wav|flac)$/.test(uri)) continue;
    if (uri.trim() !== uri || /[\\:\x00-\x1f?#]/.test(uri) || /%(?:2f|5c|3a|2e)/i.test(uri) ||
        uri.split('/').some(part => !part || part === '..')){
      throw new Error('Expected a portable asset URI');
    }
  }
  for (const track of doc.tracks){
    const { patchId, zones } = track.instrument;
    if (zones && patchId !== 'user-sampler') throw new Error('Zones require user-sampler');
    for (const zone of zones ?? []){
      if ((zone.offsetSec ?? 0) >= (zone.endSec ?? Infinity)) throw new RangeError('Invalid sampler endSec');
      if (zone.seqPosition > (zone.seqLength ?? 1)) throw new Error('Sampler seqPosition exceeds seqLength');
      if ((zone.lowPitch ?? 0) > (zone.highPitch ?? 127) || (zone.lowVelocity ?? 1) > (zone.highVelocity ?? 127) ||
          (zone.loopStartSec ?? 0) >= (zone.loopEndSec ?? Infinity)) throw new RangeError('Invalid sampler zone bounds');
      const asset = doc.assets?.[zone.assetId];
      if (asset?.kind !== 'audio' || !/^(assets\/|muse-asset:\/\/)/.test(asset.uri)) throw new Error('Missing portable sampler audio asset');
      if (asset.durationSec !== undefined && ((zone.offsetSec ?? 0) >= asset.durationSec ||
          zone.loopEndSec > asset.durationSec)) throw new RangeError('Sampler zone exceeds audio duration');
    }
    const check = (key, value) => {
      if (key.startsWith('synth:')){
        if (!key.slice(6).trim() || /[\\\x00-\x1f]|^\/|^[a-z]:\/|\.clap\b|^data:/i.test(key.slice(6)) ||
            !Number.isFinite(value) || value < 0 || value > 1) throw new RangeError('Invalid synth parameter or value');
        return;
      }
      if (!/^macro[1-8]$/.test(key) || !Number.isFinite(value) || value < 0 || value > 1){
        throw new RangeError('Expected macro1..macro8 in range 0..1');
      }
    };
    for (const [key, value] of Object.entries(track.instrument.params ?? {})){
      if (key.startsWith('synth:') || /^macro\d+$/.test(key)) check(key, value);
    }
    for (const [key, lane] of Object.entries(track.automation ?? {})){
      if (key.startsWith('synth:') || /^macro\d+$/.test(key)) for (const point of lane.points) check(key, point.value);
    }
  }
  for (const target of [...doc.tracks, ...doc.buses ?? [], doc.master]){
    for (const [key, lane] of Object.entries(target.automation ?? {})){
      if (key.startsWith('eq:')){
        const [, index, field] = /^eq:([0-7]):(freqHz|gainDb|q)$/.exec(key) ?? [];
        const [min, max] = { freqHz: [20, 20000], gainDb: [-24, 24], q: [0.1, 24] }[field] ?? [];
        if (!(target.channel ?? target).eq?.bands[index] || lane.points.some(p => p.value < min || p.value > max)){
          throw new RangeError('Invalid EQ lane: ' + key);
        }
        continue;
      }
      if (!key.startsWith('fx:')) continue;
      const inserts = (target.channel ?? target).inserts ?? [];
      const effect = inserts.find(fx => key.startsWith('fx:' + fx.id + ':'));
      const control = effect && effectParameterRanges(effect.type).find(p => key === 'fx:' + effect.id + ':' + p.name);
      if (control){
        if (lane.points.some(p => p.value < control.min || p.value > control.max)) throw new RangeError('Invalid FX value: ' + key);
        continue;
      }
      if (!inserts.some(fx => fx.type === 'clap-fx' && key.startsWith('fx:' + fx.id + ':') &&
          key.length > fx.id.length + 4)) throw new Error('Invalid FX lane: ' + key);
      if (lane.points.some(({ value }) => !Number.isFinite(value) || value < 0 || value > 1)){
        throw new RangeError('Expected FX automation in range 0..1');
      }
    }
  }
  const keys = new Map(doc.tracks.filter(t => t.channel.sidechain?.mode === 'audio' && t.channel.sidechain.enabled)
    .map(t => [t.id, t.channel.sidechain.sourceTrackId]));
  for (const id of keys.keys()){
    const path = new Set();
    for (let key = id; keys.has(key); key = keys.get(key)){
      if (path.has(key)) throw new Error('Circular audio sidechain: ' + key);
      path.add(key);
    }
  }
  validateEffectSettings(doc);
  return doc;
}
