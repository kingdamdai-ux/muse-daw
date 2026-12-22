import { findRouteAPatch, routeAPatches } from '../../src/core/patch-catalog.js';

export class PatchResolver {
  search({ query = '', category, kind, patchId } = {}) {
    const terms = query.toLowerCase().trim().split(/\s+/);
    return structuredClone(routeAPatches.filter(entry =>
      (!patchId || entry.patchId === patchId) && (!kind || entry.kind === kind) &&
      (!category || entry.category.toLowerCase() === category.toLowerCase()) &&
      terms.every(term => `${entry.patchId} ${entry.name} ${entry.category}`.toLowerCase().includes(term))));
  }

  resolve({ patchId, params }) {
    const entry = findRouteAPatch(patchId);
    if (!entry) return null;
    return structuredClone({ ...entry, settings: { ...entry.defaults, ...params } });
  }
}

/**
 * Backends receive validated IR v2 and one-based inclusive bar ranges.
 * renderExport writes the selected format to outputPath and returns export metadata.
 */
export class AudioBackendAdapter {
  constructor(patchResolver = new PatchResolver()) {
    this.patchResolver = patchResolver;
  }

  async analyzeMix(_options) {
    throw new Error('analyzeMix must be implemented by the audio backend');
  }

  async renderExport(_options) {
    throw new Error('renderExport must be implemented by the audio backend');
  }

  async dispose() {}
}
