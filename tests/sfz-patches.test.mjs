import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSfz } from '../src/audio/instruments/sfz.js';
import { PatchResolver } from '../mcp/backends/backend-interface.mjs';

test('SFZ inherits mappings and preserves paths with spaces', () => {
  const [soft, bright, upper] = parseSfz(`
    <control> default_path=audio clips/
    <global> lokey=C3 hikey=C5
    <group> pitch_keycenter=C4
    <region> hivel=63 sample=Soft Piano.wav // comment
    <region> lovel=64 sample=Bright Piano.wav
    <group> key=73
    <region> sample=Upper.wav
  `);
  assert.deepEqual(soft, {
    lokey: 48, hikey: 72, pitch_keycenter: 60, lovel: 0, hivel: 63,
    defaultPath: 'audio clips/', sample: 'Soft Piano.wav',
  });
  assert.equal(bright.lovel, 64);
  assert.deepEqual([upper.lokey, upper.hikey, upper.pitch_keycenter], [73, 73, 73]);
});

test('SFZ errors identify unsupported settings and invalid regions', () => {
  assert.throws(() => parseSfz('<region> sample=x.wav bad=3'), /Unsupported SFZ opcode: bad/);
  assert.throws(() => parseSfz('<region> sample=x.wav hivel=128'), /Invalid SFZ hivel/);
  assert.throws(() => parseSfz('<region> sample=x.wav lokey=70 hikey=40'), /Invalid SFZ region/);
  assert.throws(() => parseSfz('<group> key=60'), /no regions/);
  assert.throws(() => parseSfz('<region> key=60'), /missing sample/);
});

test('MCP resolves the same SFZ demo asset that it advertises', () => {
  const resolver = new PatchResolver();
  const [patch] = resolver.search({ query: 'sfz-demo', kind: 'instrument' });
  assert.equal(patch.asset.kind, 'sfz');
  assert.deepEqual(resolver.resolve({ patchId: patch.patchId }).asset, patch.asset);
});
