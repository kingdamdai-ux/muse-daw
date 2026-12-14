import { AudioBackendAdapter, PatchResolver } from './backend-interface.mjs';
import { ClapBackend } from './clap.mjs';
import { WebHeadlessBackend } from './web-headless.mjs';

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
  #web = new WebHeadlessBackend();

  constructor(options = {}) {
    const clap = new ClapBackend({ timeoutMs: 180000, ...options });
    super(new HybridPatchResolver(clap.patchResolver));
    this.#clap = clap;
  }

  async withStems(project, consume, outputPath) {
    const registered = new Set((await this.patchResolver.registered()).map(s => s.patchId));
    const tracks = project.tracks.filter(t => !t.channel.mute && t.kind === 'instrument' &&
      registered.has(t.instrument.patchId));
    if (!tracks.length) return consume([]);
    return this.#clap.withDryStems({ ...project, tracks }, consume, outputPath);
  }

  analyzeMix(options) {
    return this.withStems(options.project, stems =>
      this.#web.withStems(stems, externalStems => this.#web.analyzeMix({ ...options, externalStems })));
  }

  renderExport(options) {
    return this.withStems(options.project, stems =>
      this.#web.withStems(stems, externalStems => this.#web.renderExport({ ...options, externalStems })), options.outputPath);
  }

  async dispose() {
    await Promise.all([this.#clap.dispose(), this.#web.dispose()]);
  }
}
