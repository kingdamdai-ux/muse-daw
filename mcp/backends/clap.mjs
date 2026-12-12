import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readFile, rename, rm, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AudioBackendAdapter, PatchResolver } from './backend-interface.mjs';
import { analyzeClapRender } from './clap-analysis.mjs';
import { prepareClapRender, referencePatch } from './clap-render.mjs';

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
    if (options.includeStems || options.includeMasking) {
      throw new Error('CLAP analysis does not support stems or masking');
    }
    return this.#runExclusive(() => analyzeClapRender(options, request => this.#render(request)));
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
    if (this.#disposed) throw new Error('CLAP backend disposed');
    const temporaryPath = resolve(outputPath) + '.' + randomUUID() + '.tmp';
    try {
      const result = await this.#runHost({ ...plan, plugin, outputPath: temporaryPath });
      if (result?.version !== plan.version || result.pluginId !== plugin.pluginId || result.frames !== plan.frames) {
        throw new Error('Unexpected CLAP host response');
      }
      const bytes = await verifyWav(temporaryPath, plan);
      if (this.#disposed) throw new Error('CLAP backend disposed');
      await rename(temporaryPath, outputPath);
      return { outputPath, format, bytes, sampleRate: plan.sampleRate };
    } finally {
      await rm(temporaryPath, { force: true });
    }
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
