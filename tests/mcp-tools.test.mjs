import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AudioBackendAdapter } from '../mcp/backends/backend-interface.mjs';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';

test('MCP tool arguments are validated before editing the project', async () => {
  const call = createToolHandler(new SessionStore(), new AudioBackendAdapter());
  await assert.rejects(call('project_manage', { action: 'load' }), /missing path/);
  await assert.rejects(call('track_configure', null), /expected object/);
  await assert.rejects(call('track_configure', { action: 'add', instrument: {} }), /missing patchId/);
  const { trackId } = await call('track_configure', { action: 'add' });
  await assert.rejects(call('clip_write', {
    trackId, startBar: 1, endBar: 1, notes: [{ pitch: 60, velocity: 90, duration: 1 }],
  }), /expected one of the allowed forms/);
  assert.deepEqual((await call('clip_read', { trackId, startBar: 1, endBar: 1 })).notes, []);
});

test('loading V1 migrates to IR v2 and failed loads preserve the current session', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-project-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'project.json');
  await writeFile(path, JSON.stringify({ title: 'V1 project', bpm: 90, stepCount: 32, tracks: [] }));
  const store = new SessionStore();
  const migrated = await store.manage({ action: 'load', path });
  assert.equal(migrated.schema, 'muse-daw.project/v2');
  assert.equal(migrated.transport.ppqn, 960);
  assert.equal(migrated.transport.initialBpm, 90);
  assert.equal(migrated.transport.totalBars, 2);
  const { snapshotId } = await store.manage({ action: 'snapshot' });
  await writeFile(path, '{}');
  await assert.rejects(store.manage({ action: 'load', path }), /Expected a MuseProject/);
  assert.deepEqual(store.session.getOverview({ includeBarSummary: false }), migrated);
  assert.deepEqual(await store.manage({ action: 'restore', snapshotId }), migrated);
});
