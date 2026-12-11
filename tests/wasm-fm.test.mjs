import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { normalizeFmParams } from '../src/audio/instruments/wasm-fm.js';

test('bundled WASM evaluates the FM carrier and modulator over a full period', async () => {
  const bytes = await readFile(new URL('../assets/instruments/wasm-fm-keys/fm.wasm', import.meta.url));
  const { instance: { exports: { fm_sample } } } = await WebAssembly.instantiate(bytes);
  for (const ratio of [0.5, 2, 3.5]) {
    for (let frame = 0; frame < 1024; frame++) {
      const phase = frame / 257;
      const expected = Math.sin(2 * Math.PI * phase + 1.4 * Math.sin(2 * Math.PI * ratio * phase));
      assert.ok(Math.abs(fm_sample(phase, ratio, 1.4) - expected) < 0.00001);
    }
  }
});

test('FM control defaults and ranges match the advertised patch', () => {
  assert.deepEqual(normalizeFmParams({ ratio: 3 }), { ratio: 3, modulationIndex: 1.4, attackMs: 8, releaseMs: 180 });
  assert.throws(() => normalizeFmParams({ ratio: 0 }), /ratio must be between 0.25 and 8/);
  assert.throws(() => normalizeFmParams({ releaseMs: '100' }), /releaseMs must be between/);
});
