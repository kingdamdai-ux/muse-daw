import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AudioBackendAdapter } from '../mcp/backends/backend-interface.mjs';
import { ClapBackend } from '../mcp/backends/clap.mjs';
import { WebHeadlessBackend } from '../mcp/backends/web-headless.mjs';
import { serverConfig } from '../mcp/server-config.mjs';
import { SessionStore } from '../mcp/session-store.mjs';
import { createToolHandler } from '../mcp/tools/index.mjs';
import { startClient } from './mcp-client.mjs';

test('MCP selects CLAP only for an explicit Windows x64 request', () => {
  assert.ok(serverConfig().backend instanceof WebHeadlessBackend);
  assert.ok(serverConfig('web').backend instanceof WebHeadlessBackend);
  assert.ok(serverConfig('clap', 'win32', 'x64').backend instanceof ClapBackend);
  assert.throws(() => serverConfig('clap', 'linux', 'x64'), /Windows x64/);
  assert.throws(() => serverConfig('clap', 'win32', 'arm64'), /Windows x64/);
  assert.throws(() => serverConfig(''), /MUSE_AUDIO_BACKEND/);
});

test('MCP fails startup for unknown backends without writing to stdout', () => {
  const server = fileURLToPath(new URL('../mcp/server.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [server], {
    env: { ...process.env, MUSE_AUDIO_BACKEND: 'unknown' },
    input: '', encoding: 'utf8', windowsHide: true, timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /MUSE_AUDIO_BACKEND/);
});

test('explicit web startup keeps the Route A catalog and export formats', async t => {
  const { request, call } = startClient(t, { MUSE_AUDIO_BACKEND: 'web' });
  const { tools } = await request('tools/list');
  const formats = tools.find(tool => tool.name === 'audio_export').inputSchema.properties.format.enum;
  assert.ok(formats.includes('mp3') && formats.includes('wav24_48k'));
  const { sounds } = await call('catalog_search_sounds', { query: 'sfz-grand-piano' });
  assert.equal(sounds[0].patchId, 'sfz-grand-piano');
});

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
