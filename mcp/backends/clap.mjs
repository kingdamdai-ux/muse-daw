import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, stat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AudioBackendAdapter } from './backend-interface.mjs';
import { analyzeClapRender } from './clap-analysis.mjs';
import { needsClapV9, prepareClapRender, prepareClapRenderV4, prepareClapRenderV5, selectClapTracks } from './clap-render.mjs';
import { finishZip, zipEntry } from '../../src/audio/stem-zip.js';
import { verifyWav } from './clap-wav.mjs';
import { retainStem, stemKey } from './stem-cache.mjs';
import { ClapPatchResolver } from './clap-catalog.mjs';

export { ClapPatchResolver };

const hostPath = fileURLToPath(new URL('../../tools/native/build/Release/muse-clap-host.exe', import.meta.url));

function exportPlan(request) {
  const { project, startBar = 1, endBar, format } = request;
  const t = project.transport;
  const extended = t.totalBars > 8 || t.initialBpm !== 120 || t.initialTimeSignature.join('/') !== '4/4' ||
    t.groove?.enabled || project.tracks.some(track => track.swing || track.groove?.enabled) ||
    t.swing || t.tempoMap?.some(p => p.bpm !== 120) || t.timeSignatures?.some(m => m.numerator !== 4 || m.denominator !== 4) ||
    project.tracks.some(track => track.clips.some(clip => Object.values(clip.controllers ?? {}).some(l => l.points.length)));
  const v5 = project.tracks.some(needsClapV9) || project.tracks.length > 8 || project.tracks.some(track =>
    track.clips.some(clip => clip.notes?.some(note => note.detuneCents)) ||
    [track.instrument.params, track.automation].some(fields => Object.keys(fields ?? {}).some(k => /^macro[1-8]$/.test(k))));
  if (!extended && !v5) return prepareClapRender({ ...request, bindCatalog: true });
  if (format !== 'wav24_48k' || startBar !== 1 || (endBar !== undefined && endBar !== t.totalBars)) {
    throw new Error('CLAP render requires wav24_48k and the full song');
  }
  return v5 ? prepareClapRenderV5(request) : prepareClapRenderV4(request);
}

async function writeStemZip(path, stems) {
  const files = [], directory = [];
  let offset = 0;
  for (const [index, stem] of stems.entries()) {
    const name = stem.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
    const wav = new Blob([await readFile(stem.path)]);
    const entry = await zipEntry(`${index + 1}_${name}.wav`, wav, offset);
    files.push(entry.file);
    directory.push(entry.directory);
    offset += entry.file.size;
  }
  const zip = finishZip(files, directory, offset);
  await writeFile(path, zip.stream(), { flag: 'wx' });
  return zip.size;
}

export class ClapBackend extends AudioBackendAdapter {
  #command;
  #timeoutMs;
  #child;
  #pending;
  #disposed = false;

  // Only the embedding application can supply a command (e.g. a test host).
  constructor({ mapPath, command = [hostPath], timeoutMs = 30000 } = {}) {
    super(new ClapPatchResolver(mapPath));
    this.#command = [...command];
    this.#timeoutMs = timeoutMs;
  }

  async analyzeMix(options) {
    if (options.includeMasking) throw new Error('CLAP analysis does not support masking');
    return this.#runExclusive(() => analyzeClapRender(options, async (request, dir) => {
      const plan = exportPlan(request);
      const plugin = await this.patchResolver.bindPlan(request.project, plan);
      return this.#renderFiles(request.project, plan, plugin, request.outputPath, dir);
    }));
  }

  async renderExport(options) {
    return this.#runExclusive(() => this.#render(options));
  }

  checkFxOutput(outputPath, pluginPath) {
    return this.patchResolver.checkOutputPath(outputPath, pluginPath, this.#command[0]);
  }

  async hostFingerprint() {
    const { mtimeMs, size } = await stat(this.#command[0]);
    return { mtimeMs, size };
  }

  async renderAudioFx({ plugin, inputPath, outputPath, frames, params = {}, tempoSegments, paramEvents, sidechainPath }) {
    return this.#runExclusive(async () => {
      const temporaryPath = resolve(outputPath) + '.' + randomUUID() + '.tmp';
      const plan = { version: sidechainPath ? 8 : tempoSegments || paramEvents ? 7 : 6, sidechainPath, tempoSegments, paramEvents, sampleRate: 48000, blockSize: 512, frames };
      try {
        const result = await this.#runHost({
          ...plan, plugin, inputPath, outputPath: temporaryPath, params,
        });
        if (result?.version !== plan.version || result.pluginId !== plugin.pluginId || result.frames !== frames) {
          throw new Error('Unexpected CLAP host response');
        }
        await verifyWav(temporaryPath, plan);
        if (this.#disposed) throw new Error('CLAP backend disposed');
        await rename(temporaryPath, outputPath);
      } finally {
        await rm(temporaryPath, { force: true });
      }
    });
  }

  renderDryStems(project, groups, dir, outputPath, cache) {
    return this.#runExclusive(async () => {
      const all = new Map();
      const host = await this.hostFingerprint();
      for (const tracks of groups) {
        const batch = { ...project, tracks };
        const plan = prepareClapRenderV5({ project: batch, validationProject: project, dryUnityStems: true,
          trackIndices: tracks.map(t => project.tracks.findIndex(original => original.id === t.id)) });
        const plugin = await this.patchResolver.bindPlan(batch, plan, outputPath, this.#command[0]);
        const folder = await mkdtemp(join(dir, 'batch-'));
        const missing = [], inputs = [], keys = [], aliases = [];
        for (const [index, track] of tracks.entries()) {
          const input = plan.tracks[index];
          const key = stemKey(host, plugin, plan, input);
          const path = join(folder, 'cached-' + index + '.wav');
          if (await cache.acquire(key, path, plan)) {
            all.set(track.id, { key, trackId: track.id, name: track.name, role: track.role ?? track.kind, path, frames: plan.frames });
          } else if (keys.includes(key)) {
            aliases.push({ index: keys.indexOf(key), track, path });
          } else {
            missing.push(track);
            inputs.push(input);
            keys.push(key);
          }
        }
        if (!missing.length) continue;
        cache.hostStarted();
        const { stems } = await this.#renderFiles({ ...batch, tracks: missing }, { ...plan, tracks: inputs },
          plugin, join(folder, 'unused.wav'), folder);
        for (const [index, stem] of stems.entries()) {
          await cache.put(keys[index], stem.path, plan);
          all.set(stem.trackId, { ...stem, key: keys[index], frames: plan.frames });
        }
        for (const { index, track, path } of aliases) {
          await retainStem(stems[index].path, path);
          all.set(track.id, { key: keys[index], trackId: track.id, name: track.name, role: track.role ?? track.kind, path, frames: plan.frames });
        }
      }
      return project.tracks.flatMap(t => all.has(t.id) ? [all.get(t.id)] : []);
    });
  }

  async withDryStems(project, groups, consume, outputPath, cache) {
    const dir = await mkdtemp(join(tmpdir(), 'muse-hybrid-'));
    try {
      const stems = await this.renderDryStems(project, groups, dir, outputPath, cache);
      return await consume(stems);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async #runExclusive(operation) {
    if (this.#disposed) throw new Error('CLAP backend disposed');
    if (this.#pending) throw new Error('CLAP render already in progress');
    this.#pending = operation();
    try {
      return await this.#pending;
    } finally {
      this.#pending = undefined;
    }
  }

  async #render(options) {
    const { outputPath, format, project } = options;
    const plan = exportPlan(options);
    const plugin = await this.patchResolver.bindPlan(project, plan, outputPath, this.#command[0]);
    const temporaryPath = resolve(outputPath) + '.' + randomUUID() + '.tmp';
    try {
      let metadata;
      if (options.stems) {
        if (!project.tracks.some(track => !track.channel.mute)) {
          throw new Error('No unmuted tracks for CLAP stems');
        }
        const dir = await mkdtemp(join(tmpdir(), 'muse-clap-'));
        try {
          const { stems } = await this.#renderFiles(project, plan, plugin, join(dir, 'master.wav'), dir);
          const bytes = await writeStemZip(temporaryPath, stems);
          metadata = { bytes, stems: stems.map(({ trackId, name }) => ({ trackId, name })) };
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      } else {
        const { bytes } = await this.#renderFiles(project, plan, plugin, temporaryPath);
        metadata = { bytes };
      }
      if (this.#disposed) throw new Error('CLAP backend disposed');
      await rename(temporaryPath, outputPath);
      return { outputPath, format, sampleRate: plan.sampleRate, ...metadata };
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }

  async #renderFiles(project, plan, plugin, outputPath, stemDir) {
    const stems = [];
    if (stemDir) {
      const selection = selectClapTracks(project.tracks);
      for (const [index, track] of project.tracks.entries()) {
        if (!selection[index].inStems) continue;
        // Only numbered paths in the private directory are passed to the host.
        const path = join(stemDir, `track-${index}.wav`);
        plan.tracks[index].stemPath = path;
        stems.push({ trackId: track.id, name: track.name, role: track.role ?? track.kind, path });
      }
    }
    if (this.#disposed) throw new Error('CLAP backend disposed');
    const result = await this.#runHost({ ...plan, plugin, outputPath });
    if (result?.version !== plan.version || result.pluginId !== plugin.pluginId || result.frames !== plan.frames) {
      throw new Error('Unexpected CLAP host response');
    }
    const bytes = await verifyWav(outputPath, plan);
    for (const stem of stems) await verifyWav(stem.path, plan);
    if (this.#disposed) throw new Error('CLAP backend disposed');
    return { bytes, sampleRate: plan.sampleRate, stems, barFrames: plan.barFrames };
  }

  // One UTF-8 JSON request on stdin: render plan + plugin + temporary outputPath.
  // Only a clean exit with one { version, pluginId, frames } reply can publish a WAV.
  #runHost(request) {
    const [executable, ...args] = this.#command;
    return new Promise((resolveResult, reject) => {
      const child = this.#child = execFile(executable, args, {
        windowsHide: true, shell: false, maxBuffer: 65536, killSignal: 'SIGKILL',
      }, (error, stdout) => {
        clearTimeout(timer);
        this.#child = undefined;
        if (this.#disposed) return reject(new Error('CLAP backend disposed'));
        if (timedOut) return reject(new Error('CLAP host timed out'));
        if (error || inputError) {
          const cause = error ?? inputError;
          return reject(new Error('CLAP host failed (' + (cause.signal ?? cause.code) + ')', { cause }));
        }
        try {
          resolveResult(JSON.parse(stdout));
        } catch (cause) {
          reject(new Error('Invalid CLAP host JSON', { cause }));
        }
      });
      let timedOut = false, inputError;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, this.#timeoutMs);
      // A host that exits before reading the entire request can close stdin early.
      child.stdin.on('error', error => { inputError = error; });
      child.stdin.end(JSON.stringify(request) + '\n');
    });
  }

  async dispose() {
    this.#disposed = true;
    this.#child?.kill('SIGKILL');
    await this.#pending?.catch(() => {});
  }
}
