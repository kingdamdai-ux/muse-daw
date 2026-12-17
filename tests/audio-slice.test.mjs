import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { encodeWav } from '../src/audio/render-engine.js';
import { detectAudioSlices } from '../src/audio/analysis/transients.js';

test('four attacks, read-only analysis and one undo for shared zones and pattern', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-chop-'));
  const path = join(dir, 'loop.wav'), store = new SessionStore();
  t.after(async () => { await store.dispose(); await rm(dir, { recursive: true, force: true }); });
  const call = createToolHandler(store, {});
  const pcm = Float32Array.from({ length: 48000 }, (_, i) => i % 12000 < 8000
    ? 0.5 * Math.sin(2 * Math.PI * [110, 440, 1760, 3520][Math.floor(i / 12000)] * i / 48000) : 0);
  assert.deepEqual(detectAudioSlices([new Float32Array(800)], 48000), []);
  const wav = encodeWav({ length: pcm.length, numberOfChannels: 2, sampleRate: 48000, getChannelData: () => pcm });
  await writeFile(path, new Uint8Array(await wav.arrayBuffer()));
  const before = store.session.getProject();
  const preview = await call('audio_slice', { path, dryRun: true });
  assert.equal(preview.sliceCount, 4);
  assert.ok(preview.slices.every((s, i) => Math.abs(s.startSec - i / 4) <= 0.005));
  assert.deepEqual(store.session.getProject(), before);
  const { assetId } = await call('audio_slice', { path, mode: 'grid' });
  const doc = store.session.getProject();
  assert.deepEqual(Object.keys(doc.assets), [assetId]);
  const track = doc.tracks.at(-1);
  assert.ok(track.instrument.zones.every((z, i) => z.assetId === assetId && z.endSec === (i + 1) / 4));
  assert.deepEqual(track.clips[0].notes.map(n => [n.pitch, n.tick]), [[36, 0], [37, 480], [38, 960], [39, 1440]]);
  assert.ok(store.session.undo());
  assert.deepEqual(store.session.getProject(), before);
});
