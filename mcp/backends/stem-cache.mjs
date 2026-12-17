import { createHash, randomUUID } from 'node:crypto';
import { copyFile, link, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyWav } from './clap-wav.mjs';

export function stemKey(host, plugin, plan, track) {
  return createHash('sha256').update(JSON.stringify({
    protocolVersion: plan.version, host, pluginSha256: plugin.sha256, pluginId: plugin.pluginId,
    presetSha256: track.preset?.sha256, sampleRate: plan.sampleRate, blockSize: plan.blockSize,
    frames: plan.frames, tempoSegments: plan.tempoSegments, events: track.events, params: track.params, paramEvents: track.paramEvents,
  })).digest('hex');
}

export function fxStemKey(host, plugin, inputKey, params, tempoSegments, paramEvents, sidechainKey) {
  return createHash('sha256').update(JSON.stringify({
    protocolVersion: sidechainKey ? 8 : 7, sidechainKey, tempoSegments, paramEvents, host, pluginSha256: plugin.sha256, pluginId: plugin.pluginId,
    presetSha256: plugin.preset?.sha256, inputKey, params,
  })).digest('hex');
}

export const retainStem = (source, target) => link(source, target).catch(() => copyFile(source, target));

// One writer per backend (ClapBackend runs requests exclusively). Readers
// retain a separate directory entry even when a later insert evicts their WAV.
export class ClapStemCache {
  #root;
  #maxBytes;
  #entries = new Map();
  #stats = { hits: 0, misses: 0, hostRuns: 0, bytes: 0 };

  constructor({ maxBytes = 512 * 1024 * 1024 } = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Invalid cache size');
    this.#maxBytes = maxBytes;
  }

  get directory() { return this.#root; }
  stats() { return { ...this.#stats, entries: this.#entries.size }; }
  hostStarted() { this.#stats.hostRuns++; }

  async #drop(key) {
    const { path, bytes } = this.#entries.get(key);
    await rm(path, { force: true });
    this.#entries.delete(key);
    this.#stats.bytes -= bytes;
  }

  async acquire(key, target, plan) {
    const entry = this.#entries.get(key);
    if (entry) {
      try {
        await verifyWav(entry.path, plan);
      } catch {
        await this.#drop(key);
      }
      if (this.#entries.has(key)) {
        await retainStem(entry.path, target);
        this.#entries.delete(key);
        this.#entries.set(key, entry);
        this.#stats.hits++;
        return true;
      }
    }
    this.#stats.misses++;
    return false;
  }

  async put(key, source, plan) {
    if (this.#entries.has(key) || 44 + plan.frames * 6 > this.#maxBytes) return;
    this.#root ??= await mkdtemp(join(tmpdir(), 'muse-stem-cache-'));
    const path = join(this.#root, randomUUID() + '.wav');
    const temp = path + '.tmp';
    try {
      await copyFile(source, temp);
      const bytes = await verifyWav(temp, plan);
      await rename(temp, path);
      this.#entries.set(key, { path, bytes });
      this.#stats.bytes += bytes;
      while (this.#stats.bytes > this.#maxBytes) await this.#drop(this.#entries.keys().next().value);
    } finally {
      await rm(temp, { force: true });
    }
  }

  async dispose() {
    if (this.#root) await rm(this.#root, { recursive: true, force: true });
    this.#root = undefined;
    this.#entries.clear();
    this.#stats.bytes = 0;
  }
}
