import { ClapBackend } from './backends/clap.mjs';
import { HybridBackend } from './backends/hybrid.mjs';
import { WebHeadlessBackend } from './backends/web-headless.mjs';
import { toolSchemas, clapToolSchemas } from './tools/schemas.mjs';

export function serverConfig(name = 'web', platform = process.platform, arch = process.arch) {
  if (name === 'web') return { backend: new WebHeadlessBackend(), tools: toolSchemas };
  if (name !== 'clap' && name !== 'hybrid') throw new Error('Invalid MUSE_AUDIO_BACKEND. Expected web, clap or hybrid.');
  if (platform !== 'win32' || arch !== 'x64') {
    throw new Error('MUSE_AUDIO_BACKEND=' + name + ' requires Windows x64 and x64 Node.js.');
  }
  if (name === 'hybrid') return { backend: new HybridBackend(), tools: toolSchemas };
  return { backend: new ClapBackend(), tools: clapToolSchemas };
}
