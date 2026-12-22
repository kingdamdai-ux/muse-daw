import { parametersFor } from './register-clap.mjs';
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
  ['synth-sub-bass', 'bass', 'Basses/Deep End', '862f4f56a4a03411de77727cb5384fa0c8675ec35153d71b4e3cf2dc84b9b53f'],
  ['synth-pluck-bass', 'bass', 'Basses/Attacky', 'cffb77ecfcd7fa2757bbfcdb3b6cc4a31c818b2761ec680685e46ec523d20717'],
  ['synth-poly', 'polysynth', 'Polysynths/FM Poly', '710df3655ea1c525ee9ac9e6f471c66a118c05abc8718a3151104d6d736a29d4'],
  ['synth-stab', 'polysynth', 'Polysynths/Fast Poly', 'd8ced84f5b4c630aaf71e6abbbc7a2a42cd882b94f09ff3eaa150870d090d47e'],
  ['synth-bright-lead', 'lead', 'Leads/Crisp PWM', 'd4e9369a01982cff11fdca4e74211685ea27956ff0fce89be55665897b7a3ad7'],
  ['synth-mono-lead', 'lead', 'Leads/Bitten', '3bc93a95682616deb8456c07cd99f19db887563d87b443b0cae40a3bf3e5c9c6'],
  ['synth-warm-pad', 'pad', 'Pads/FM Pad', '07a1481b01a9c9ad6337cefcd647f69ec6ba049c2420ed0ae2ce8d9f927c4c31'],
  ['synth-choir', 'pad', 'Pads/Distorted Choir 1', 'c6b1aabc469d269f5d9d7c7529ff1ba813220e07b8cf657cef628d10cd3fc689'],
  ['synth-pluck', 'pluck', 'Plucks/Bell 1', '8bb11753f84b7d8e1aa84c805fb4c6e4da471f5e32adc8269321f9297f7d6b6d'],
  ['synth-arp', 'seq', 'Sequences/Acid Seq 1', '2f880fe3394e4391a2c201f7e8b9dc834c07e1ec3782eeae62ca7bf8f0c285f7'],
  ['synth-epiano', 'keys', 'Keys/DX EP', '58dce856cd45ed4fc58db9208932180c3bfcb5fe52b74f8b493a943bc778a54d'],
  ['synth-brass', 'brass', 'Brass/Synth Brass 1', '3a0f79778474fb42b89104b0bc7711e59e0dd168057a29bce06ed4b2c73cfe14'],
];

async function verified(path, sha256) {
  if (createHash('sha256').update(await readFile(path)).digest('hex') !== sha256) {
    throw new Error('Unexpected Surge XT 1.3.4 file: ' + path);
  }
  return { path, sha256 };
}

// Cache only the metadata of the pinned, hash-verified factory presets.
const metadata = new Map();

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
    if (!metadata.has(hash)) {
      const parameters = await parametersFor(patches[id]);
      metadata.set(hash, { parameters, synthParameters: patches[id].synthParameters, synthParameterInfo: patches[id].synthParameterInfo });
    }
    Object.assign(patches[id], structuredClone(metadata.get(hash)));
  }
  return patches;
}

const fxPluginHash = '30845ff762cd3642925a977b35d1fa86998d53ee6363eaa26504cd6a5161546f';

export async function surgeEffects(root = process.env.MUSE_SURGE_ROOT) {
  if (!root) throw new Error('Set MUSE_SURGE_ROOT to the extracted portable folder');
  const dir = resolve(root, 'Surge Synth Team');
  if (!(await stat(join(dir, 'SurgeXTUserData'))).isDirectory()) throw new Error('Missing portable user folder');
  const plugin = await verified(join(dir, 'Surge XT Effects.clap'), fxPluginHash);
  const entry = {
    ...plugin, pluginId: 'org.surge-synth-team.surge-xt-fx', kind: 'effect',
    category: 'fx', name: 'Surge XT Effects',
  };
  entry.parameters = await parametersFor(entry, 'effect');
  return { 'surge-xt-fx': entry };
}
