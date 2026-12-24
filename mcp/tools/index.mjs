import { analyzeProjectHarmony } from '../../src/core/harmony.js';
import { autoMix } from '../auto-mix.mjs';
import { autoMaster } from '../auto-master.mjs';
import { previewAssets } from '../audio-files.mjs';
import { compareMixToReference } from '../reference-compare.mjs';
import { writeFile } from 'node:fs/promises';
import { validateSchema } from '../../src/core/schema-v2.js';
import { encodeMidi, importMidi } from './midi.mjs';
import { editingTools, toolSchemas } from './schemas.mjs';

export { toolSchemas };

function delta(before, after) {
  return Number.isFinite(before) && Number.isFinite(after) ? after - before : null;
}

async function compareMix(analyzeMix, baselineProject, currentProject, range) {
  // If the arrangements differ, default to their common range for a like-for-like comparison.
  const options = {
    endBar: Math.min(baselineProject.transport.totalBars, currentProject.transport.totalBars),
    ...range,
    includeStems: false,
  };
  const baseline = await analyzeMix({ ...options, project: baselineProject });
  const current = await analyzeMix({ ...options, project: currentProject });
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

async function syncBrowserPreview(backend, project, { play, seekBar }, paths) {
  const base = process.env.MUSE_DEV_SERVER_URL ?? 'http://127.0.0.1:3000';
  const externalStemUrls = await backend.previewStems?.(project, new URL(base), paths);
  if (externalStemUrls === null) return { connected: false, clientCount: 0 };
  try {
    if (!await previewAssets(new URL(base), paths)) return { connected: false, clientCount: 0 };
    const url = new URL('/__muse_sync/push', base);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project, play, seekBar, externalStemUrls }),
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    });
    if (response.ok) {
      const { clientCount } = await response.json();
      if (Number.isSafeInteger(clientCount) && clientCount >= 0) return { connected: clientCount > 0, clientCount };
    }
  } catch {
    // Browser preview is optional. The editing session continues when it is unavailable.
  }
  return { connected: false, clientCount: 0 };
}

export function createToolHandler(store, backend, tools = toolSchemas) {
  const analyzeMix = options => backend.analyzeMix({ ...options, assetPaths: store.audioPaths(options.project) });
  const handlers = {
    audio_auto_mix: args => autoMix(store.session, analyzeMix, args),
    audio_auto_master: args => autoMaster(store.session, analyzeMix, args),
    sampler_configure: args => store.configureSampler(args),
    audio_pitch_correct: args => store.correctPitch(args),
    harmony_plan: args => store.planHarmony(args),
    ir_configure: args => store.configureImpulse(args),
    audio_harmonize: args => store.harmonize(args),
    audio_clean: args => store.clean(args),
    audio_separate_stems: args => store.separate(args),
    audio_detect_tempo: args => store.detectTempo(args),
    audio_to_midi: args => store.transcribe({ ...(!tools.some(t => t.name === 'audio_slice') && { patchId: 'basic-sine' }), ...args }),
    audio_slice: args => store.slice(args),
    track_comp: args => store.comp(args),
    track_bounce: args => store.bounce(backend, args),
    audio_clip_write: args => store.writeAudioClip(args),
    project_manage: args => store.manage(args),
    project_get_overview: args => store.session.getOverview(args),
    catalog_search_sounds: async args => ({ sounds: await backend.patchResolver.search(args) }),
    midi_import: args => importMidi(store.session, args),
    harmony_analyze: args => analyzeProjectHarmony(store.session.getProject(), args),
    clip_read: args => store.session.readClipNotes(args),
    project_batch_edit: ({ operations }) => ({
      results: store.session.applyBatch(operations.map(op => op.tool
        ? { command: editingTools[op.tool][0], params: op.arguments }
        : op)),
    }),
    audio_analyze_mix: args => analyzeMix({ ...args, project: store.session.getProject() }),
    audio_ab_compare: ({ baselineSnapshotId, ...range }) =>
      compareMix(analyzeMix, store.getSnapshot(baselineSnapshotId), store.session.getProject(), range),
    audio_compare_reference: args =>
      compareMixToReference(analyzeMix, store.session.getProject(), args),
    audio_export: async args => {
      if (args.includeReturns && !args.stems) throw new Error('includeReturns requires stems=true');
      if (args.stemMode && !args.stems) throw new Error('stemMode requires stems=true');
      const project = store.session.getProject();
      if (args.format !== 'midi') return backend.renderExport({ ...args, project, assetPaths: store.audioPaths(project) });
      if (args.stems) throw new Error('Stem exports require an audio format');
      const data = encodeMidi(project, args);
      await writeFile(args.outputPath, data);
      return { outputPath: args.outputPath, format: args.format, bytes: data.length };
    },
    browser_preview_sync: args => {
      const project = store.session.getProject();
      return syncBrowserPreview(backend, project, args, store.audioPaths(project));
    },
  };
  for (const [name, [command]] of Object.entries(editingTools)) {
    handlers[name] = args => {
      const id = store.session[command](args);
      if (name === 'track_configure') return { trackId: id };
      if (name === 'bus_configure') return { busId: id };
      return { ok: true };
    };
  }
  const schemas = new Map(tools.map(({ name, inputSchema }) => [name, inputSchema]));
  return async (name, args = {}) => {
    if (!schemas.has(name)) throw new Error('Unknown tool: ' + name);
    validateSchema(args, schemas.get(name), 'arguments');
    return handlers[name](args);
  };
}
