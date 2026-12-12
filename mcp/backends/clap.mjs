import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AudioBackendAdapter, PatchResolver } from './backend-interface.mjs';
import { analyzeClapRender } from './clap-analysis.mjs';
import { prepareClapRender, referencePatch, selectClapTracks } from './clap-render.mjs';
import { finishZip, zipEntry } from '../../src/audio/stem-zip.js';

const hostPath = fileURLToPath(new URL('../../tools/native/build/Release/muse-clap-host.exe', import.meta.url));

async function fileIdentity(path) {
  try {
    const { dev, ino } = await stat(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

export class ClapPatchResolver extends PatchResolver {
  #mapPath;

  constructor(mapPath = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'muse-daw', 'native-patch-map.json')) {
    super();
    this.#mapPath = mapPath;
  }

  async checkOutputPath(outputPath, pluginPath, executable) {
    // Compare file identities so case variations and directory aliases cannot
    // turn a successful export into a replacement of an active input.
    const output = await fileIdentity(outputPath);
    if (output === null) return;
    for (const input of [this.#mapPath, pluginPath, executable]) {
      if (output === await fileIdentity(input)) throw new Error('WAV output conflicts with a CLAP input file');
    }
  }

  search(filters) {
    const entry = super.search(filters).find(item => item.patchId === referencePatch);
    if (!entry) return [];
    // Do not advertise the variable waveform and octave controls of Route A.
    delete entry.parameters;
    return [entry];
  }

  async resolve({ patchId }) {
    if (patchId !== referencePatch) return null;
    if (!this.#mapPath) throw new Error('Missing CLAP patch map location');
    let map;
    try {
      // Windows editors may write a UTF-8 BOM. Avoid returning the user's
      // local paths or JSON fragments in an MCP tool error.
      map = JSON.parse((await readFile(this.#mapPath, 'utf8')).replace(/^\uFEFF/, ''));
    } catch (cause) {
      const error = new Error('Cannot read native-patch-map.json. Check the CLAP setup and UTF-8 JSON.', { cause });
      error.code = cause.code;
      throw error;
    }
    const { path, pluginId, sha256 } = map?.[patchId] ?? {};
    if (typeof path !== 'string' || !isAbsolute(path) || !/\.clap$/i.test(path) ||
        typeof pluginId !== 'string' || !pluginId.trim() || pluginId.includes('\0') ||
        typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)) {
      throw new Error('Invalid CLAP patch map entry for ' + patchId);
    }
    const hash = createHash('sha256');
    try {
      for await (const chunk of createReadStream(path)) hash.update(chunk);
    } catch (cause) {
      throw new Error('Cannot read the CLAP plugin. Check the path in native-patch-map.json.', { cause });
    }
    if (hash.digest('hex') !== sha256.toLowerCase()) throw new Error('CLAP plugin SHA-256 mismatch');
    return { path, pluginId, sha256: sha256.toLowerCase() };
  }
}

// Protocol v1 uses a canonical 44-byte PCM header, with no optional chunks.
async function verifyWav(path, { frames, sampleRate }) {
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(44);
    const { bytesRead } = await file.read(header);
    const bytes = 44 + frames * 6;
    if (bytesRead !== 44 || (await file.stat()).size !== bytes ||
        header.toString('latin1', 0, 4) !== 'RIFF' || header.readUInt32LE(4) !== bytes - 8 ||
        header.toString('latin1', 8, 16) !== 'WAVEfmt ' || header.readUInt32LE(16) !== 16 ||
        header.readUInt16LE(20) !== 1 || header.readUInt16LE(22) !== 2 ||
        header.readUInt32LE(24) !== sampleRate || header.readUInt32LE(28) !== sampleRate * 6 ||
        header.readUInt16LE(32) !== 6 || header.readUInt16LE(34) !== 24 ||
        header.toString('latin1', 36, 40) !== 'data' || header.readUInt32LE(40) !== bytes - 44) {
      throw new Error('Invalid CLAP host WAV');
    }
    return bytes;
  } finally {
    await file.close();
  }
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
      const plan = prepareClapRender(request);
      const plugin = await this.patchResolver.resolve(request.project.tracks[0].instrument);
      return this.#renderFiles(request.project, plan, plugin, request.outputPath, dir);
    }));
  }

  async renderExport(options) {
    return this.#runExclusive(() => this.#render(options));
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
    const plan = prepareClapRender(options);
    const plugin = await this.patchResolver.resolve(project.tracks[0].instrument);
    await this.patchResolver.checkOutputPath(outputPath, plugin.path, this.#command[0]);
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
    return { bytes, sampleRate: plan.sampleRate, stems };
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
