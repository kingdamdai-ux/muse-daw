import { inspectAudio } from './audio-files.mjs';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { loadProject, saveProject, tempAssets } from './project-files.mjs';
import { clipRange, measureMap } from '../src/core/timeline.js';
import { ProjectSession } from '../src/core/commands.js';
import { createEmptyProjectV2 } from '../src/core/schema-v2.js';

export class SessionStore {
  #dir;
  #assetPaths = new Map();
  #session = new ProjectSession();

  async writeAudioClip({ path, ...params }) {
    if (!path) return this.#session.writeAudioClip(params);
    const { file, hash, asset } = await inspectAudio(path);
    const assetId = params.assetId ?? 'audio-' + hash.slice(0, 12);
    const result = this.#session.writeAudioClip({ ...params, assetId, asset });
    if (asset.uri.startsWith('muse-asset://')) this.#assetPaths.set(asset.uri, file);
    return result;
  }

  async configureSampler({ trackId, zones }) {
    const assets = new Map(), paths = new Map(), regions = [];
    for (const { path, ...params } of zones) {
      const { file, hash, asset } = await inspectAudio(path);
      const assetId = params.assetId ?? 'audio-' + hash.slice(0, 12);
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(assetId) ||
          (assets.has(assetId) && assets.get(assetId).uri !== asset.uri)) throw new Error('Invalid or duplicate asset ID');
      assets.set(assetId, asset);
      if (asset.uri.startsWith('muse-asset://')) paths.set(asset.uri, file);
      regions.push({ ...params, assetId });
    }
    const result = this.#session.configureSampler({ trackId, zones: regions, assets: Object.fromEntries(assets) });
    for (const [uri, file] of paths) this.#assetPaths.set(uri, file);
    return result;
  }

  audioPaths(project) {
    const paths = new Map();
    for (const track of project.tracks) {
      const ids = track.clips.map(c => c.audioAssetId);
      for (const zone of track.instrument.zones ?? []) ids.push(zone.assetId);
      for (const audioAssetId of ids) {
        const uri = project.assets?.[audioAssetId]?.uri;
        if (!uri?.startsWith('muse-asset://')) continue;
        if (!this.#assetPaths.has(uri)) throw new Error('Missing session audio asset ' + audioAssetId);
        paths.set(uri, this.#assetPaths.get(uri));
      }
    }
    return paths;
  }
  #snapshots = new Map();

  get session() {
    return this.#session;
  }

  getSnapshot(id) {
    const snapshot = this.#snapshots.get(id);
    if (!snapshot) throw new Error(`Unknown snapshot: ${id}`);
    return structuredClone(snapshot);
  }

  async bounce(backend, { sourceId, startBar = 1, endBar, targetTrackId, targetStartBar = startBar,
    mode = 'post_fader', insertMode = 'replace_range', muteSource = false, name }) {
    const session = this.#session;
    const original = session.getProject(), project = structuredClone(original);
    endBar ??= project.transport.totalBars;
    const measures = measureMap(project);
    const { start, end } = clipRange(measures, startBar, endBar);
    const durationTicks = end - start;
    const placement = clipRange(measures, targetStartBar, project.transport.totalBars);
    if (durationTicks > placement.end - placement.start) throw new Error('Bounce exceeds arrangement');
    const track = project.tracks.find(t => t.id === sourceId);
    const source = track ?? project.buses?.find(b => b.kind === 'group' && b.id === sourceId);
    if (!source || (!track && mode === 'dry')) throw new Error('Expected a track or a non-dry group');
    if (targetTrackId && project.tracks.find(t => t.id === targetTrackId)?.kind !== 'audio'){
      throw new Error('Expected an audio destination');
    }
    project.master = { gainDb: 0 };
    const strip = track?.channel ?? source;
    strip.mute = false;
    if (mode !== 'post_fader'){
      strip.gainDb = strip.pan = 0;
      if (source.automation){
        delete source.automation.vol;
        delete source.automation.pan;
      }
    }
    if (mode === 'dry'){
      for (const key of ['eq', 'inserts', 'sidechain']) delete strip[key];
      for (const key of Object.keys(source.automation ?? {})){
        if (/^(fx|eq):/.test(key)) delete source.automation[key];
      }
    }
    const trackId = targetTrackId ?? 'audio-' + randomUUID();
    this.#dir ??= await tempAssets();
    const outputPath = join(this.#dir, randomUUID() + '.wav');
    try {
      await backend.renderExport({ project, outputPath, format: 'wav24_48k', startBar, endBar,
        bounce: { sourceId, start, end }, assetPaths: this.audioPaths(project) });
      const { asset, hash, file } = await inspectAudio(outputPath);
      if (asset.sampleRate !== 48000) throw new Error('Expected 48 kHz bounce');
      const assetId = 'audio-' + hash.slice(0, 12);
      const edits = [];
      if (!targetTrackId) edits.push({ command: 'configureTrack',
        params: { trackId, kind: 'audio', action: 'add', name: name ?? source.name + ' Bounce' } });
      const index = edits.length;
      edits.push({ command: 'writeAudioClip', params: { trackId, asset, assetId, startBar: targetStartBar,
        durationTicks, mode: insertMode } });
      if (muteSource) edits.push(track ? { command: 'setChannelStrip', params: { trackId: sourceId, mute: true } }
        : { command: 'configureBus', params: { busId: sourceId, mute: true } });
      if (session !== this.#session || !isDeepStrictEqual(session.getProject(), original)) throw new Error('Project changed during bounce');
      const result = session.applyBatch(edits)[index];
      this.#assetPaths.set(asset.uri, file);
      return { trackId, ...result, sampleRate: asset.sampleRate };
    } catch (error){
      await rm(outputPath, { force: true });
      throw error;
    }
  }

  async manage({ action, path, title, snapshotId, bundleAssets }) {
    switch (action) {
      case 'create':
        await this.#replace({ project: createEmptyProjectV2({ title }) });
        break;
      case 'load':
        await this.#replace(await loadProject(path, this.#assetPaths));
        break;
      case 'save':
        return saveProject(this.#session.getProject(), this.#assetPaths, path, bundleAssets);
      case 'snapshot': {
        const id = randomUUID();
        this.#snapshots.set(id, this.#session.getProject());
        return { snapshotId: id };
      }
      case 'restore':
        this.#session = new ProjectSession(this.getSnapshot(snapshotId));
        break;
      default:
        throw new Error(`Unknown project action: ${action}`);
    }
    return this.#session.getOverview({ includeBarSummary: false });
  }

  async dispose() {
    if (this.#dir) await rm(this.#dir, { recursive: true, force: true });
    this.#dir = undefined;
  }

  async #replace({ project, paths = new Map(), dir }) {
    const next = new ProjectSession(project);
    await this.dispose();
    this.#dir = dir;
    this.#assetPaths = paths;
    this.#session = next;
    this.#snapshots.clear();
  }
}
