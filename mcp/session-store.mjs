import { inspectAudio } from './audio-files.mjs';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { ProjectSession } from '../src/core/commands.js';
import { isProjectV2, migrateV1ToV2 } from '../src/core/migrate-v1.js';
import { createEmptyProjectV2 } from '../src/core/schema-v2.js';

export class SessionStore {
  #assetPaths = new Map();
  #session = new ProjectSession();

  async writeAudioClip({ path, ...params }) {
    const { file, hash, asset } = await inspectAudio(path);
    const assetId = params.assetId ?? 'audio-' + hash.slice(0, 12);
    const result = this.#session.writeAudioClip({ ...params, assetId, asset });
    if (asset.uri.startsWith('muse-asset://')) this.#assetPaths.set(asset.uri, file);
    return result;
  }

  audioPaths(project) {
    const paths = new Map();
    for (const track of project.tracks) {
      for (const { audioAssetId } of track.clips) {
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

  async manage({ action, path, title, snapshotId }) {
    switch (action) {
      case 'create':
        this.#replace(createEmptyProjectV2({ title }));
        break;
      case 'load': {
        const project = JSON.parse(await readFile(path, 'utf8'));
        if (!isProjectV2(project) &&
            (!project || !Number.isFinite(project.bpm) || project.schema !== undefined)) {
          throw new Error('Expected a MuseProject V1 or V2 document');
        }
        this.#replace(isProjectV2(project) ? project : migrateV1ToV2(project));
        break;
      }
      case 'save':
        await writeFile(path, JSON.stringify(this.#session.getProject(), null, 2) + '\n');
        return { path };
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

  #replace(project) {
    this.#session = new ProjectSession(project);
    this.#snapshots.clear();
  }
}
