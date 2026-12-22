import { shouldTriggerNoteProbability } from '../../src/core/probability.js';
import { AudioBackendAdapter, PatchResolver } from './backend-interface.mjs';
import { ClapStemCache, fxStemKey } from './stem-cache.mjs';
import { fxAutomation, fxClock } from './clap-render.mjs';
import { ClapBackend } from './clap.mjs';
import { WebHeadlessBackend } from './web-headless.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export class HybridPatchResolver extends PatchResolver {
  constructor(native) {
    super();
    this.native = native;
  }

  async registered(options) {
    try {
      return await this.native.search(options);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async search({ query = '', category, kind, ...options } = {}) {
    const sounds = new Map(super.search(options).map(s => [s.patchId, { ...s, engine: 'web' }]));
    for (const s of await this.registered(options)) sounds.set(s.patchId, { ...s, engine: 'clap' });
    const terms = query.trim().toLowerCase().split(/\s+/);
    return Array.from(sounds.values()).filter(s => (!kind || kind === s.kind) &&
      (!category || category.toLowerCase() === s.category.toLowerCase()) &&
      terms.every(term => [s.patchId, s.name, s.category].join(' ').toLowerCase().includes(term)));
  }

  async resolve(instrument) {
    const registered = await this.registered();
    return registered.some(p => p.kind !== 'effect' && p.patchId === instrument.patchId)
      ? this.native.resolve(instrument) : super.resolve(instrument);
  }
}

export class HybridBackend extends AudioBackendAdapter {
  #clap;
  #cache;
  #web = new WebHeadlessBackend();
  #webDryFrames = new Map();

  constructor(options = {}) {
    const clap = new ClapBackend({ timeoutMs: 180000, ...options });
    super(new HybridPatchResolver(clap.patchResolver));
    this.#clap = clap;
    this.#cache = new ClapStemCache(options);
  }

  get masterReuseCount() { return this.#web.masterReuseCount; }

  cacheStats() { return this.#cache.stats(); }

  async #renderWebDryStem(project, track, dir, assetPaths) {
    const { automation: _a, ...trackBase } = track;
    const dryTrack = {
      ...trackBase,
      clips: track.clips.map(clip => !clip.notes ? clip : { ...clip,
        notes: clip.notes.filter(n => shouldTriggerNoteProbability(n.probability, project.tracks.indexOf(track),
          clip.startTick + n.tick, n.pitch)).map(({ probability, ...note }) => note) }),
      outputBusId: 'master',
      channel: { gainDb: 0, pan: 0, mute: false, solo: false },
    };
    const key = createHash('sha256').update(JSON.stringify({
      kind: 'web-dry', track: dryTrack, transport: project.transport,
      assets: Object.fromEntries([...track.clips.map(c => c.audioAssetId),
        ...(track.instrument.zones ?? []).map(z => z.assetId)].filter(Boolean).map(id => [id, project.assets[id]])),
    })).digest('hex');
    const path = join(dir, 'web-dry-' + randomUUID() + '.wav');
    const cachedFrames = this.#webDryFrames.get(key);
    if (cachedFrames && await this.#cache.acquire(key, path, { frames: cachedFrames, sampleRate: 48000 })) {
      return { key, trackId: track.id, name: track.name, role: track.role ?? track.kind, path, frames: cachedFrames };
    }
    const dryProject = {
      ...project,
      tracks: [dryTrack],
      buses: [],
      master: { gainDb: 0 },
    };
    const { bytes } = await this.#web.renderExport({
      project: dryProject, assetPaths, outputPath: path, format: 'wav24_48k',
      startBar: 1, endBar: project.transport.totalBars,
    });
    const frames = (bytes - 44) / 6;
    await this.#cache.put(key, path, { frames, sampleRate: 48000 });
    this.#webDryFrames.set(key, frames);
    return { key, trackId: track.id, name: track.name, role: track.role ?? track.kind, path, frames };
  }

  async #bounce(project, stems, dir, assetPaths, trackId) {
    const key = createHash('sha256').update(JSON.stringify({
      kind: 'pre-fader-v7', project, trackId, inputs: stems.map(s => [s.trackId, s.key]),
    })).digest('hex');
    const path = join(dir, randomUUID() + '.wav');
    let frames = this.#webDryFrames.get(key);
    if (!frames || !await this.#cache.acquire(key, path, { frames, sampleRate: 48000 })) {
      const { bytes } = await this.#web.withStems(stems, externalStems => this.#web.renderExport({
        project: JSON.parse(JSON.stringify(project)), externalStems, assetPaths, bounce: trackId, outputPath: path, format: 'wav24_48k',
      }));
      frames = (bytes - 44) / 6;
      await this.#cache.put(key, path, { frames, sampleRate: 48000 });
      this.#webDryFrames.set(key, frames);
    }
    return { key, trackId, path, frames };
  }

  async withStems(project, consume, outputPath, assetPaths) {
    const registered = new Set((await this.patchResolver.registered())
      .filter(s => s.kind !== 'effect').map(s => s.patchId));
    const clapTracks = project.tracks.filter(t => !t.channel.mute && t.kind === 'instrument' &&
      registered.has(t.instrument.patchId));
    const fxTracks = project.tracks.filter(t => !t.channel.mute &&
      t.channel.inserts?.some(insert => insert.enabled && insert.type === 'clap-fx'));
    const activeFx = effect => effect.enabled && effect.type === 'clap-fx';
    const parents = new Map((project.buses ?? []).filter(b => b.kind === 'group').map(b => [b.id,b]));
    const path = t => {
      const chain = [];
      for (let p = parents.get(t.outputBusId); p; p = parents.get(p.outputBusId)){
        if (chain.includes(p)) throw new Error('Circular bus routing');
        chain.push(p);
      }
      return chain;
    };
    const audible = project.tracks.filter(t => !t.channel.mute && !path(t).some(b => b.mute));
    const routed = [...parents.values()].filter(b => audible.some(t => path(t).includes(b)));
    const groups = routed.filter(b => b.inserts?.some(activeFx)).sort((a,b) => path(b).length-path(a).length);
    const auxes = (project.buses ?? []).filter(b => b.kind === 'aux' && !b.mute && b.inserts?.some(activeFx) &&
      [...audible,...routed].some(t => (t.channel ?? t).sends?.some(s => s.busId === b.id && s.gainDb > -120) ||
        t.automation?.[b.id + 'Send']?.points.length || t.automation?.['send:' + b.id]?.points.length));
    const masterFx = project.master.inserts?.some(activeFx);
    if (!clapTracks.length && !fxTracks.length && !groups.length && !auxes.length && !masterFx) return consume([]);
    if (clapTracks.length > 32 || new Set(clapTracks.map(t => t.id)).size !== clapTracks.length) {
      throw new Error('Expected up to 32 unique CLAP tracks');
    }
    const dir = await mkdtemp(join(tmpdir(), 'muse-hybrid-'));
    try {
      const stemMap = new Map();
      if (clapTracks.length) {
        const groups = await this.patchResolver.native.groupTracks(clapTracks);
        for (const stem of await this.#clap.renderDryStems(project, groups, dir, outputPath, this.#cache)) {
          stemMap.set(stem.trackId, stem);
        }
      }
      if (fxTracks.length || groups.length || auxes.length || masterFx) {
        const host = await this.#clap.hostFingerprint();
        const clock = fxClock(project);
        // Track keys are always dry, independent of processing order. Group keys
        // include their child inserts and the group's own pre-fader processing.
        const dry = new Map(stemMap);
        const getDry = async track => {
          if (!dry.has(track.id)) dry.set(track.id, await this.#renderWebDryStem(project, track, dir, assetPaths));
          return dry.get(track.id);
        };
        const getKey = async id => {
          if (!id) return;
          const track = project.tracks.find(t => t.id === id);
          if (track) return getDry(track);
          const bus = project.buses?.find(b => b.kind === 'group' && b.id === id);
          if (!bus) throw new Error('Unknown sidechain source: ' + id);
          for (const child of fxTracks.filter(t => path(t).includes(bus))) await processTrack(child);
          for (const child of groups.filter(g => path(g).includes(bus))) await processGroup(child);
          if (groups.includes(bus)) await processGroup(bus);
          const stage = { ...bus, gainDb: 0, pan: 0, automation: undefined };
          const pre = { ...project, master: { gainDb: 0 }, buses: project.buses.map(b => b === bus ? stage : b) };
          return this.#bounce(pre, [...stemMap.values()], dir, assetPaths, '@group:' + id);
        };
        const processFx = async (stem, inserts, automation) => {
          const frames = stem.frames ?? ((await stat(stem.path)).size - 44) / 6;
          const plan = { frames, sampleRate: 48000 };
          for (const effect of inserts) {
            if (!effect.enabled || effect.type !== 'clap-fx') continue;
            const fxPlugin = await this.patchResolver.native.resolveFx(effect);
            if (!fxPlugin) throw new Error('Unregistered CLAP effect preset: ' + effect.preset);
            if (outputPath !== undefined) await this.#clap.checkFxOutput(outputPath, fxPlugin.path);
            const params = effect.params ?? {};
            for (const name of Object.keys(params)) {
              if (!Object.hasOwn(fxPlugin.parameters ?? {}, name)) {
                throw new Error('Unknown CLAP FX parameter: ' + name);
              }
            }
            const tempoSegments = clock.tempoSegments.filter(s => s.frame <= frames);
            const paramEvents = fxAutomation(automation, effect.id, fxPlugin.parameters, clock);
            const sidechain = await getKey(effect.sidechainSourceId);
            const key = fxStemKey(host, fxPlugin, stem.key, params, tempoSegments, paramEvents, sidechain?.key);
            const path = join(dir, 'fx-' + randomUUID() + '.wav');
            if (!await this.#cache.acquire(key, path, plan)) {
              this.#cache.hostStarted();
              await this.#clap.renderAudioFx({ plugin: fxPlugin, inputPath: stem.path, sidechainPath: sidechain?.path, outputPath: path, frames, params, tempoSegments, paramEvents });
              await this.#cache.put(key, path, plan);
            }
            stem = { ...stem, key, path, frames };
          }
          stemMap.set(stem.trackId, stem);
        };
        const stageAutomation = (target, chain) => Object.fromEntries(Object.entries(target.automation ?? {})
          .filter(([key]) => key.startsWith('eq:') || chain.some(f => key.startsWith('fx:' + f.id + ':'))));
        const done = new Set();
        const processTrack = async track => {
          if (done.has(track)) return;
          done.add(track);
          await processFx(await getDry(track), track.channel.inserts, track.automation);
        };
        const processGroup = async bus => {
          if (done.has(bus)) return;
          done.add(bus);
          const id = '@group:' + bus.id;
          let start = 0;
          for (const [i, insert] of bus.inserts.entries()) {
            if (!activeFx(insert)) continue;
            const stage = { ...bus, gainDb: 0, pan: 0, automation: stageAutomation(bus, bus.inserts.slice(start, i)), inserts: bus.inserts.slice(start, i) };
            const pre = { ...project, master: { gainDb: 0 }, buses: project.buses.map(b => b === bus ? stage : b) };
            const input = await this.#bounce(pre, [...stemMap.values()], dir, assetPaths, id);
            await processFx(input, [insert], bus.automation);
            start = i + 1;
          }
        };
        for (const track of fxTracks) await processTrack(track);
        for (const bus of groups) await processGroup(bus);
        for (const bus of auxes) {
          const id = '@aux:' + bus.id;
          let start = 0;
          for (const [i, insert] of bus.inserts.entries()) {
            if (!activeFx(insert)) continue;
            const chain = bus.inserts.slice(start, i + 1);
            const stage = { ...bus, inserts: chain, automation: stageAutomation(bus, chain) };
            const pre = { ...project, master: { gainDb: 0 }, buses: project.buses.map(b => b === bus ? stage : b) };
            const input = await this.#bounce(pre, [...stemMap.values()], dir, assetPaths, id);
            await processFx(input, [insert], bus.automation);
            start = i + 1;
          }
        }
        if (masterFx) {
          const { eq, quality, inserts, automation } = project.master;
          let start = 0;
          for (const [i, insert] of inserts.entries()) {
            if (!activeFx(insert)) continue;
            const pre = { ...project, master: { gainDb: 0, eq, quality, automation: stageAutomation(project.master, inserts.slice(start, i)), inserts: inserts.slice(start, i) } };
            const input = await this.#bounce(pre, [...stemMap.values()], dir, assetPaths, '@master');
            await processFx(input, [insert], automation);
            start = i + 1;
          }
        }
      }
      return await consume([...stemMap.values()]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  analyzeMix(options) {
    return this.withStems(options.project, stems =>
      this.#web.withStems(stems, externalStems => this.#web.analyzeMix({ ...options, externalStems })), undefined, options.assetPaths);
  }

  async previewStems(project, base, assetPaths) {
    const disconnected = null;
    if (base.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) return disconnected;
    try {
      const status = await fetch(new URL('/__muse_sync/status', base), {
        redirect: 'error', signal: AbortSignal.timeout(2000),
      });
      if (!status.ok || !(Number((await status.json()).clientCount) > 0)) return disconnected;
    } catch {
      return disconnected;
    }
    return this.withStems(project, async stems => {
      const session = randomUUID();
      const urls = [];
      for (const [i, { trackId, path }] of stems.entries()) {
        const url = '/__muse_sync/stems/' + session + '/' + i + '.wav';
        const response = await fetch(new URL(url, base), {
          method: 'PUT', headers: { 'Content-Type': 'audio/wav', 'Content-Length': String((await stat(path)).size) },
          body: createReadStream(path), duplex: 'half', redirect: 'error', signal: AbortSignal.timeout(30000),
        });
        if (!response.ok) throw new Error('Preview stem upload failed: HTTP ' + response.status);
        urls.push([trackId, url]);
      }
      return Object.fromEntries(urls);
    }, undefined, assetPaths);
  }

  renderExport(options) {
    return this.withStems(options.project, stems =>
      this.#web.withStems(stems, externalStems => this.#web.renderExport({ ...options, externalStems })), options.outputPath, options.assetPaths);
  }

  async dispose() {
    try {
      await Promise.all([this.#clap.dispose(), this.#web.dispose()]);
    } finally {
      await this.#cache.dispose();
    }
  }
}
