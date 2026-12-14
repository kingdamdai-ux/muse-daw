import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ClapPatchResolver } from '../../mcp/backends/clap-catalog.mjs';

const host = fileURLToPath(new URL('build/Release/muse-clap-host.exe', import.meta.url));

export function inspectPlugin(pluginPath, pluginId, presetPath) {
  return new Promise((resolve, reject) => {
    const child = execFile(host, ['--inspect-plugin'], { windowsHide: true, timeout: 30000 }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(JSON.parse(stdout)); } catch (cause) { reject(cause); }
    });
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify({ pluginPath, pluginId, presetPath }));
  });
}

export async function parametersFor(plugin) {
  const info = await inspectPlugin(plugin.path, plugin.pluginId, plugin.preset?.path);
  if (!info.compatible || !info.stereoOutput || !info.clapInput) throw new Error('Unsupported CLAP audio or note ports');
  return Object.fromEntries(info.macros.filter(m => m.assigned).map(m =>
    [m.key, { min: 0, max: 1, default: m.default, label: m.label }]));
}

async function fingerprint(path) {
  return { path, sha256: createHash('sha256').update(await readFile(path)).digest('hex') };
}

async function register(options) {
  if (!options.plugin) throw new Error('Expected --plugin <file.clap>');
  const path = resolve(options.plugin);
  const { plugins } = await inspectPlugin(path);
  if (options.list) return plugins;
  const pluginId = options['plugin-id'] ?? (plugins.length === 1 && plugins[0].id);
  if (!plugins.some(p => p.id === pluginId)) throw new Error('Select a valid --plugin-id from --list');
  const patchId = options['patch-id'];
  const { name, category } = options;
  if (!patchId || !name || !category) throw new Error('Expected --patch-id, --name and --category');
  const entry = { patchId, name, category, pluginId, ...await fingerprint(path) };
  if (options.preset) entry.preset = await fingerprint(resolve(options.preset));
  entry.parameters = await parametersFor(entry);

  const file = options.map ? resolve(options.map) : join(process.env.LOCALAPPDATA, 'muse-daw', 'native-patch-map.json');
  if (!file.toLowerCase().endsWith('.json')) throw new Error('Expected a JSON map');
  await mkdir(dirname(file), { recursive: true });
  const temporary = file + '.' + randomUUID() + '.tmp';
  const lock = file + '.lock';
  await writeFile(lock, '', { flag: 'wx' });
  try {
    let patches = [];
    const previous = await readFile(file, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (previous !== undefined) {
      await new ClapPatchResolver(file).search();
      const map = JSON.parse(previous.replace(/^\uFEFF/, ''));
      patches = map.version === 2 ? map.patches : [{ ...map['basic-sine'], patchId: 'basic-sine' }];
    }
    const index = patches.findIndex(p => p.patchId === patchId);
    patches[index < 0 ? patches.length : index] = entry;
    await writeFile(temporary, JSON.stringify({ version: 2, patches }, null, 2) + '\n', { flag: 'wx' });
    const resolver = new ClapPatchResolver(temporary);
    const sounds = await resolver.search();
    await resolver.resolve(entry);
    await rename(temporary, file);
    return sounds.find(s => s.patchId === patchId);
  } finally {
    await Promise.all([temporary, lock].map(path => rm(path, { force: true })));
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const fields = ['plugin', 'plugin-id', 'patch-id', 'name', 'category', 'preset', 'map'];
  const { values } = parseArgs({ options: { list: { type: 'boolean' },
    ...Object.fromEntries(fields.map(key => [key, { type: 'string' }])) } });
  console.log(JSON.stringify(await register(values), null, 2));
}
