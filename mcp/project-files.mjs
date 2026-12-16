import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectAudio } from './audio-files.mjs';
import { packZipEntries, unpackZipBytes } from '../src/core/zip.js';
import { validateProjectV2 } from '../src/core/schema-v2.js';
import { isProjectV2, migrateV1ToV2 } from '../src/core/migrate-v1.js';

const packed = path => /\.musepack\.zip$/i.test(path);
const sidecar = path => path.replace(/(?:\.muse)?\.json$/i, '') + '.assets';
const prefix = 'muse-asset://';
const limit = 512 * 1024 ** 2;
export const tempAssets = () => mkdtemp(join(tmpdir(), 'muse-assets-'));

function references(project){
  const refs = new Map();
  for (const { uri } of Object.values(project.assets ?? {})){
    if (uri.startsWith(prefix)) refs.set(uri, uri.slice(prefix.length));
  }
  return refs;
}

function verify(name, bytes){
  if (name.split('.')[0] !== createHash('sha256').update(bytes).digest('hex')) throw new Error('Asset SHA-256 mismatch');
}

async function publish(path, data){
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tmp, data, { flag: 'wx' });
    await rename(tmp, path);
  } finally { await rm(tmp, { force: true }); }
}

export async function saveProject(project, paths, path, bundleAssets){
  validateProjectV2(project);
  if (Object.values(project.assets ?? {}).some(a => /^data:/i.test(a.uri))) throw new Error('Embedded audio is not portable');
  const json = Buffer.from(JSON.stringify(project, null, 2) + '\n');
  const entries = [{ name: 'project.muse.json', bytes: json }];
  const refs = references(project);
  let size = json.length;
  if (packed(path) || bundleAssets !== false){
    if (!packed(path) && refs.size) await mkdir(sidecar(path), { recursive: true });
    for (const [uri, name] of refs){
      const file = paths.get(uri);
      if (!file) throw new Error('Missing audio asset ' + name);
      const bytes = await readFile(file);
      verify(name, bytes);
      if (packed(path)){
        size += bytes.length;
        if (size > limit || entries.length >= 256) throw new Error('Musepack exceeds limits');
        entries.push({ name: 'assets/' + name, bytes });
      } else {
        const dest = join(sidecar(path), name);
        try { await writeFile(dest, bytes, { flag: 'wx' }); }
        catch (error){
          if (error.code !== 'EEXIST') throw error;
          verify(name, await readFile(dest));
        }
      }
    }
  }
  if (!packed(path)){
    await publish(path, json);
    return { path };
  }
  const zip = packZipEntries(entries);
  if (zip.length > limit) throw new Error('Musepack exceeds 512 MiB');
  await publish(path, zip);
  return { path, format: 'musepack', bundledAssets: refs.size };
}

export async function loadProject(path, known){
  if (packed(path) && (await stat(path)).size > limit) throw new Error('Musepack exceeds 512 MiB');
  const archive = packed(path) ? await unpackZipBytes(await readFile(path)) : null;
  const data = archive ? archive.get('project.muse.json') : await readFile(path);
  if (!data) throw new Error('Missing project.muse.json');
  const doc = JSON.parse(new TextDecoder().decode(data));
  if (!isProjectV2(doc) && (archive || !doc || !Number.isFinite(doc.bpm) || doc.schema !== undefined)){
    throw new Error('Expected a MuseProject V1 or V2 document');
  }
  const project = isProjectV2(doc) ? validateProjectV2(doc) : migrateV1ToV2(doc);
  const refs = references(project), paths = new Map();
  if (archive && archive.size !== refs.size + 1) throw new Error('Unexpected or missing musepack assets');
  let dir;
  try {
    for (const [uri, name] of refs){
      let file;
      if (archive){
        const bytes = archive.get('assets/' + name);
        if (!bytes) throw new Error('Missing asset ' + name);
        verify(name, bytes);
        dir ??= await tempAssets();
        file = join(dir, name);
        await writeFile(file, bytes, { flag: 'wx' });
      } else {
        file = join(sidecar(path), name);
        try { await stat(file); }
        catch (error){
          if (error.code !== 'ENOENT') throw error;
          if (!known.has(uri)) continue;
          // A JSON-only reload may reference the current session's temporary files.
          dir ??= await tempAssets();
          file = join(dir, name);
          await writeFile(file, await readFile(known.get(uri)), { flag: 'wx' });
        }
      }
      const info = await inspectAudio(file);
      if (info.hash !== name.split('.')[0]) throw new Error('Asset SHA-256 mismatch');
      paths.set(uri, file);
    }
    return { project, paths, dir };
  } catch (error){
    if (dir) await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
