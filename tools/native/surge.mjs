import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// Pinned files from the official 1.3.4 x64 portable ZIP. Do not copy the binaries into Git.
const pluginHash = '6fb598b3759d359ef670e2632ca0d8ff2c19be5389c0ba4801168643d7c5d219';
const presets = [
  ['synth-bass', 'bass', 'Basses/Bass 1', '8ac06c3a958da5edff6697ab48345576ac778e41cc822ab94da63c9b0414f96d'],
  ['synth-chords', 'chords', 'Chords/Maj-Min Saw', 'a99cf929ec813e01c4b50880117e4c593bd59d20a5557250b31f7b0734ba68df'],
  ['synth-lead', 'lead', 'Leads/Butter', '67a5f29ae842f3119548f818e0be62acbe58fbbf73a21739bd0827c1f9c23ddb'],
  ['synth-pad', 'pad', 'Pads/Bell Pad', '530296d4697c601f24955b1b5f88e510e7eab3ae1034e31418de4a3bda9920ab'],
];

async function verified(path, sha256) {
  if (createHash('sha256').update(await readFile(path)).digest('hex') !== sha256) {
    throw new Error('Unexpected Surge XT 1.3.4 file: ' + path);
  }
  return { path, sha256 };
}

export async function surgePatches(root = process.env.MUSE_SURGE_ROOT) {
  if (!root) throw new Error('Set MUSE_SURGE_ROOT to the extracted portable folder');
  const dir = resolve(root, 'Surge Synth Team');
  if (!(await stat(join(dir, 'SurgeXTUserData'))).isDirectory()) throw new Error('Missing portable user folder');
  const plugin = await verified(join(dir, 'Surge XT.clap'), pluginHash);
  const patches = {};
  for (const [id, category, file, hash] of presets) {
    patches[id] = {
      ...plugin, pluginId: 'org.surge-synth-team.surge-xt', category, name: file.split('/')[1],
      preset: await verified(join(dir, 'SurgeXTData', 'patches_factory', file + '.fxp'), hash),
    };
  }
  return patches;
}
