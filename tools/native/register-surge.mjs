import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ClapPatchResolver } from '../../mcp/backends/clap-catalog.mjs';
import { surgeEffects, surgePatches } from './surge.mjs';

export async function registerSurge(localDir, { includeEffects = false } = {}) {
  const entries = includeEffects ? { ...await surgePatches(), ...await surgeEffects() } : await surgePatches();
  const patches = Object.entries(entries).map(([patchId, settings]) => ({ patchId, ...settings }));
  const path = join(localDir, 'muse-daw', 'native-patch-map.json');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ version: 2, patches }, null, 2) + '\n', { flag: 'wx' });
  return path;
}

export async function checkCatalog(path) {
  const resolver = new ClapPatchResolver(path);
  const sounds = await resolver.search();
  for (const sound of sounds) {
    if (sound.kind === 'effect') await resolver.resolveFx({ preset: sound.patchId });
    else await resolver.resolve(sound);
  }
  return sounds;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.env.MUSE_SURGE_ROOT;
  if (!root) throw new Error('Set MUSE_SURGE_ROOT first');
  const local = resolve(root, 'local');
  const path = process.argv[2] === '--check'
    ? join(local, 'muse-daw', 'native-patch-map.json') : await registerSurge(local);
  console.log(JSON.stringify(await checkCatalog(path), null, 2));
}
