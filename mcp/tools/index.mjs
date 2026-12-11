import { writeFile } from 'node:fs/promises';
import { validateSchema } from '../../src/core/schema-v2.js';
import { encodeMidi } from './midi.mjs';
import { editingTools, toolSchemas } from './schemas.mjs';

export { toolSchemas };

function delta(before, after) {
  return Number.isFinite(before) && Number.isFinite(after) ? after - before : null;
}

async function compareMix(backend, baselineProject, currentProject, range) {
  // If the arrangements differ, default to their common range for a like-for-like comparison.
  const options = {
    endBar: Math.min(baselineProject.transport.totalBars, currentProject.transport.totalBars),
    ...range,
    includeStems: false,
  };
  const baseline = await backend.analyzeMix({ ...options, project: baselineProject });
  const current = await backend.analyzeMix({ ...options, project: currentProject });
  const a = baseline.master;
  const b = current.master;
  return {
    baseline,
    current,
    delta: {
      integratedLufs: delta(a.integratedLufs, b.integratedLufs),
      truePeakDbtp: delta(a.truePeakDbtp, b.truePeakDbtp),
      samplePeakDbfs: delta(a.samplePeakDbfs, b.samplePeakDbfs),
      rmsDbfs: delta(a.rmsDbfs, b.rmsDbfs),
      crestFactorDb: delta(a.crestFactorDb, b.crestFactorDb),
      bandRmsDbfs: Object.fromEntries(Object.keys(a.bandRmsDbfs).map(band =>
        [band, delta(a.bandRmsDbfs[band], b.bandRmsDbfs[band])])),
    },
  };
}

export function createToolHandler(store, backend) {
  const handlers = {
    project_manage: args => store.manage(args),
    project_get_overview: args => store.session.getOverview(args),
    catalog_search_sounds: args => ({ sounds: backend.patchResolver.search(args) }),
    clip_read: args => store.session.readClipNotes(args),
    project_batch_edit: ({ operations }) => ({
      results: store.session.applyBatch(operations.map(op => op.tool
        ? { command: editingTools[op.tool][0], params: op.arguments }
        : op)),
    }),
    audio_analyze_mix: args => backend.analyzeMix({ ...args, project: store.session.getProject() }),
    audio_ab_compare: ({ baselineSnapshotId, ...range }) =>
      compareMix(backend, store.getSnapshot(baselineSnapshotId), store.session.getProject(), range),
    audio_export: async args => {
      const project = store.session.getProject();
      if (args.format !== 'midi') return backend.renderExport({ ...args, project });
      if (args.stems) throw new Error('Stem exports require an audio format');
      const data = encodeMidi(project, args);
      await writeFile(args.outputPath, data);
      return { outputPath: args.outputPath, format: args.format, bytes: data.length };
    },
    browser_preview_sync: () => ({ connected: false }),
  };
  for (const [name, [command]] of Object.entries(editingTools)) {
    handlers[name] = args => {
      const id = store.session[command](args);
      if (name === 'track_configure') return { trackId: id };
      if (name === 'bus_configure') return { busId: id };
      return { ok: true };
    };
  }
  const schemas = new Map(toolSchemas.map(({ name, inputSchema }) => [name, inputSchema]));
  return async (name, args = {}) => {
    if (!schemas.has(name)) throw new Error('Unknown tool: ' + name);
    validateSchema(args, schemas.get(name), 'arguments');
    return handlers[name](args);
  };
}
