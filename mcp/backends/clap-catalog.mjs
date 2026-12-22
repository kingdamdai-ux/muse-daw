import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { PatchResolver } from './backend-interface.mjs';
import { prepareClapRenderV5, referencePatch, validPatchId } from './clap-render.mjs';

export const surgeId = 'org.surge-synth-team.surge-xt';

async function fileIdentity(path) {
  try {
    const { dev, ino } = await stat(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function validFile(file, extension) {
  return typeof file?.path === 'string' && isAbsolute(file.path) && !file.path.includes('\0') &&
    file.path.toLowerCase().endsWith(extension) && typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(file.sha256);
}

function validParameters(parameters, kind = 'instrument') {
  if (parameters === undefined) return true;
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) return false;
  if (kind === 'effect') {
    return Object.entries(parameters).every(([key, p]) => typeof key === 'string' && key && !/[\x00-\x1f]/.test(key) &&
      p?.min === 0 && p.max === 1 && Number.isFinite(p.default) && p.default >= 0 && p.default <= 1 &&
      typeof p.label === 'string' && p.label.trim() && !/[\x00-\x1f]/.test(p.label) &&
      (p.stepped === undefined || typeof p.stepped === 'boolean') &&
      Object.keys(p).every(field => ['label', 'min', 'max', 'default', 'stepped'].includes(field)));
  }
  return Object.entries(parameters).every(([key, p]) => /^macro[1-8]$/.test(key) &&
    p?.min === 0 && p.max === 1 && Number.isFinite(p.default) && p.default >= 0 && p.default <= 1 &&
    typeof p.label === 'string' && p.label.trim() && !/[\\/:\x00-\x1f]/.test(p.label) &&
    Object.keys(p).every(field => ['label', 'min', 'max', 'default'].includes(field)));
}

async function verify(file, label) {
  const hash = createHash('sha256');
  try {
    for await (const chunk of createReadStream(file.path)) hash.update(chunk);
  } catch (cause) {
    throw new Error('Cannot read the CLAP ' + label + '. Check native-patch-map.json.', { cause });
  }
  const sha256 = hash.digest('hex');
  if (sha256 !== file.sha256.toLowerCase()) throw new Error('CLAP ' + label + ' SHA-256 mismatch');
  return { path: file.path, sha256 };
}

export class ClapPatchResolver extends PatchResolver {
  #mapPath;

  constructor(mapPath = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'muse-daw', 'native-patch-map.json')) {
    super();
    this.#mapPath = mapPath;
  }

  async #entries() {
    if (!this.#mapPath) throw new Error('Missing CLAP patch map location');
    let map;
    try {
      map = JSON.parse((await readFile(this.#mapPath, 'utf8')).replace(/^\uFEFF/, ''));
    } catch (cause) {
      const error = new Error('Cannot read native-patch-map.json. Check the CLAP setup and UTF-8 JSON.', { cause });
      error.code = cause.code;
      throw error;
    }
    // Version 2 uses an array so duplicate IDs cannot silently overwrite each other.
    const entries = map?.version === 2 ? map.patches : [{ ...map?.[referencePatch], patchId: referencePatch }];
    if (!Array.isArray(entries) || !entries.length) throw new Error('Invalid CLAP patch map');
    const result = new Map();
    for (const entry of entries) {
      const { patchId, pluginId, name, category, preset, kind = 'instrument' } = entry ?? {};
      const validKind = kind === 'instrument' || kind === 'effect';
      const validPatch = patchId === referencePatch ? kind === 'instrument' && preset === undefined && pluginId !== surgeId :
        validPatchId(patchId) && ((pluginId !== surgeId && preset === undefined) || validFile(preset, '.fxp')) &&
        [name, category].every(value => typeof value === 'string' && value.trim() && !/[\\/:\x00-\x1f]/.test(value));
      if (entry.synthParameters !== undefined && (!Array.isArray(entry.synthParameters) ||
          !entry.synthParameters.every(name => typeof name === 'string' && name))) throw new Error('Invalid synth parameter map');
      if (entry.synthParameterInfo !== undefined) {
        const info = entry.synthParameterInfo, keys = new Set(entry.synthParameters);
        if (!info || typeof info !== 'object' || Array.isArray(info) ||
            Object.entries(info).some(([key, p]) => !keys.has(key) || !Number.isFinite(p?.default) ||
              p.default < 0 || p.default > 1 || (p.stepped !== undefined && typeof p.stepped !== 'boolean'))) {
          throw new Error('Invalid synth parameter info');
        }
      }
      if (!validKind || !validPatch || !validParameters(entry.parameters, kind) || !validFile(entry, '.clap') ||
          typeof pluginId !== 'string' || !pluginId.trim() || pluginId.includes('\0')) {
        throw new Error('Invalid CLAP patch map entry');
      }
      if (result.has(patchId)) throw new Error('Duplicate CLAP patch ID');
      result.set(patchId, entry);
    }
    return result;
  }

  async search({ query = '', category, kind, patchId: exact, paramQuery = '', includeSynthParams, maxSynthParams = 64 } = {}) {
    const entries = await this.#entries();
    const terms = query.toLowerCase().trim().split(/\s+/);
    const filter = paramQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const sounds = [];
    for (const { patchId, name, category: group, parameters, synthParameters, synthParameterInfo, kind: entryKind = 'instrument' } of entries.values()) {
      if (exact && patchId !== exact) continue;
      const item = patchId === referencePatch && entryKind !== 'effect'
        ? super.search({}).find(sound => sound.patchId === referencePatch)
        : { patchId, name, category: group, kind: entryKind };
      if (parameters === undefined) delete item.parameters;
      else item.parameters = parameters;
      if ((!kind || kind === item.kind) && (!category || category.toLowerCase() === item.category.toLowerCase()) &&
          terms.every(term => `${item.patchId} ${item.name} ${item.category}`.toLowerCase().includes(term))) {
        if (entryKind === 'instrument' && synthParameters && (includeSynthParams || filter.length)) {
          item.totalSynthParams = synthParameters.length;
          item.synthParameters = synthParameters.filter(key => filter.every(word => key.toLowerCase().includes(word)))
            .slice(0, maxSynthParams).map(key => {
              const info = synthParameterInfo?.[key];
              return { param: 'synth:' + key, ...(info && { default: info.default, ...(info.stepped && { stepped: true }) }) };
            });
        }
        sounds.push(item);
      }
    }
    return sounds;
  }

  async resolveFx({ preset }) {
    const entry = (await this.#entries()).get(preset);
    if (!entry || entry.kind !== 'effect') return null;
    const plugin = { ...await verify(entry, 'plugin'), pluginId: entry.pluginId };
    if (entry.preset) plugin.preset = await verify(entry.preset, 'preset');
    return { ...plugin, parameters: entry.parameters ?? {} };
  }

  async resolve({ patchId }) {
    const entry = (await this.#entries()).get(patchId);
    if (!entry) return null;
    const plugin = { ...await verify(entry, 'plugin'), pluginId: entry.pluginId };
    if (entry.preset) plugin.preset = await verify(entry.preset, 'preset');
    return plugin;
  }

  async groupTracks(tracks) {
    const entries = await this.#entries();
    const groups = new Map();
    for (const track of tracks) {
      const entry = entries.get(track.instrument.patchId);
      if (!entry) throw new Error('Unregistered CLAP patch');
      const key = JSON.stringify([entry.pluginId, entry.path, entry.sha256.toLowerCase()]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(track);
    }
    return [...groups.values()];
  }

  // Resolve the entire plan from one map snapshot. Never accept paths in the IR.
  async bindPlan(project, plan, outputPath, executable) {
    const entries = await this.#entries();
    const tracks = project.tracks.map(({ instrument }) => entries.get(instrument.patchId));
    if (tracks.some(entry => !entry)) throw new Error('Unregistered CLAP patch');
    const [first] = tracks;
    if (tracks.some(entry => entry.pluginId !== first.pluginId || entry.path !== first.path ||
        entry.sha256.toLowerCase() !== first.sha256.toLowerCase())) {
      throw new Error('Expected one CLAP binary per project');
    }
    if (outputPath !== undefined) await this.checkOutputPath(outputPath, first.path, executable, entries);
    const plugin = { ...await verify(first, 'plugin'), pluginId: first.pluginId };
    if (plan.version === 3 && first.pluginId !== surgeId) {
      if (tracks.some(entry => entry.preset)) Object.assign(plan, prepareClapRenderV5({ project, tailSeconds: 0 }));
      else plan.version = 2;
    }
    if (plan.version >= 3) {
      const presets = new Map();
      for (const [index, entry] of tracks.entries()) {
        const track = plan.tracks[index];
        if (plan.version === 9 && entry.synthParameters) {
          const allowed = new Set(entry.synthParameters);
          for (const key of [...Object.keys(track.params ?? {}), ...(track.paramEvents ?? []).map(e => e.name)]) {
            if (!allowed.has(key)) throw new Error('Unknown or ambiguous synth parameter: ' + key);
          }
        }
        if (!entry.preset) continue;
        if (!presets.has(entry)) presets.set(entry, await verify(entry.preset, 'preset'));
        plan.tracks[index].preset = presets.get(entry);
      }
    }
    return plugin;
  }

  async checkOutputPath(outputPath, pluginPath, executable, entries) {
    const output = await fileIdentity(outputPath);
    if (output === null) return;
    const paths = new Set([this.#mapPath, pluginPath, executable]);
    for (const entry of (entries ?? await this.#entries()).values()) {
      paths.add(entry.path);
      if (entry.preset) paths.add(entry.preset.path);
    }
    for (const input of paths) {
      if (output === await fileIdentity(input)) throw new Error('WAV output conflicts with a CLAP input file');
    }
  }
}
