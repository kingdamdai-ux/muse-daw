import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { ProjectSession } from '../src/core/commands.js';
import { isProjectV2, migrateV1ToV2 } from '../src/core/migrate-v1.js';
import { createEmptyProjectV2 } from '../src/core/schema-v2.js';

export class SessionStore {
  #session = new ProjectSession();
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
