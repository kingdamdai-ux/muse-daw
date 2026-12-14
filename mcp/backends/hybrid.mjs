import { AudioBackendAdapter, PatchResolver } from './backend-interface.mjs';
import { ClapStemCache } from './stem-cache.mjs';
import { ClapBackend } from './clap.mjs';
import { WebHeadlessBackend } from './web-headless.mjs';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';

export class HybridPatchResolver extends PatchResolver {
  constructor(native) {
    super();
    this.native = native;
  }

  async registered() {
    try {
      return await this.native.search();
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async search({ query = '', category, kind } = {}) {
    const sounds = new Map(super.search().map(s => [s.patchId, { ...s, engine: 'web' }]));
    for (const s of await this.registered()) sounds.set(s.patchId, { ...s, engine: 'clap' });
    const terms = query.trim().toLowerCase().split(/\s+/);
    return Array.from(sounds.values()).filter(s => (!kind || kind === s.kind) &&
      (!category || category.toLowerCase() === s.category.toLowerCase()) &&
      terms.every(term => [s.patchId, s.name, s.category].join(' ').toLowerCase().includes(term)));
  }

  async resolve(instrument) {
    const registered = await this.registered();
    return registered.some(p => p.patchId === instrument.patchId)
      ? this.native.resolve(instrument) : super.resolve(instrument);
  }
}

export class HybridBackend extends AudioBackendAdapter {
  #clap;
  #cache;
  #web = new WebHeadlessBackend();

  constructor(options = {}) {
    const clap = new ClapBackend({ timeoutMs: 180000, ...options });
    super(new HybridPatchResolver(clap.patchResolver));
    this.#clap = clap;
    this.#cache = new ClapStemCache(options);
  }

  get masterReuseCount() { return this.#web.masterReuseCount; }

  cacheStats() { return this.#cache.stats(); }

  async withStems(project, consume, outputPath) {
    const registered = new Set((await this.patchResolver.registered()).map(s => s.patchId));
    const tracks = project.tracks.filter(t => !t.channel.mute && t.kind === 'instrument' &&
      registered.has(t.instrument.patchId));
    if (!tracks.length) return consume([]);
    if (tracks.length > 32 || new Set(tracks.map(t => t.id)).size !== tracks.length) {
      throw new Error('Expected up to 32 unique CLAP tracks');
    }
    const groups = await this.patchResolver.native.groupTracks(tracks);
    return this.#clap.withDryStems(project, groups, consume, outputPath, this.#cache);
  }

  analyzeMix(options) {
    return this.withStems(options.project, stems =>
      this.#web.withStems(stems, externalStems => this.#web.analyzeMix({ ...options, externalStems })));
  }

  async previewStems(project, base) {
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
    });
  }

  renderExport(options) {
    return this.withStems(options.project, stems =>
      this.#web.withStems(stems, externalStems => this.#web.renderExport({ ...options, externalStems })), options.outputPath);
  }

  async dispose() {
    try {
      await Promise.all([this.#clap.dispose(), this.#web.dispose()]);
    } finally {
      await this.#cache.dispose();
    }
  }
}
