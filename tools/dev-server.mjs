import { createHash } from 'node:crypto';
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateProjectV2 } from '../src/core/schema-v2.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SYNC_PATH = '/__muse_sync/';
const MAX_SYNC_BYTES = 16 * 1024 * 1024;
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function allowedSyncRequest(req) {
  const { host, origin, 'sec-fetch-site': site } = req.headers;
  return loopback.has(req.socket.remoteAddress) && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host ?? '')
    && (!origin || origin.toLowerCase() === ('http://' + host).toLowerCase())
    && (!site || site === 'same-origin' || site === 'none');
}

const stemUrl = /^\/__muse_sync\/stems\/([a-f0-9-]{36})\/(?:[0-9]|[1-5][0-9]|6[0-3])\.wav$/;
const MAX_PREVIEW_BYTES = 512 * 1024 * 1024;

// Only server-issued URL shapes are accepted. Never interpret a track ID as a path.
async function previewFile(req, res, pathname, cache) {
  const session = stemUrl.exec(pathname)?.[1];
  if (!session) return json(res, 404, {});
  if (req.method === 'GET') {
    const wav = cache.sessions.get(session)?.get(pathname);
    if (!wav) return json(res, 404, {});
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length, 'Cache-Control': 'no-store' });
    return res.end(wav);
  }
  if (req.method !== 'PUT' || req.headers['content-type'] !== 'audio/wav') return json(res, 415, {});
  const size = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(size) || size < 44 || size > 48000 * 600 * 6 + 44) return json(res, 413, {});
  if (cache.busy) return json(res, 409, {});
  cache.busy = true;
  try {
    const sessions = cache.sessions;
    const files = sessions.get(session) ?? new Map();
    if (files.has(pathname)) return json(res, 409, {});
    while (sessions.size && ((!sessions.has(session) && sessions.size >= 2) || cache.bytes + size > MAX_PREVIEW_BYTES)) {
      const old = [...sessions.keys()].find(id => id !== session && id !== cache.lastStemSession)
        ?? [...sessions.keys()].find(id => id !== session);
      if (!old) return json(res, 413, {});
      for (const buffer of sessions.get(old).values()) cache.bytes -= buffer.length;
      sessions.delete(old);
      if (old === cache.lastStemSession) cache.lastSync = cache.lastStemSession = null;
    }
    const wav = Buffer.allocUnsafe(size);
    let offset = 0;
    for await (const chunk of req) offset += chunk.copy(wav, offset);
    if (offset !== size || wav.toString('ascii', 0, 4) !== 'RIFF' ||
        wav.toString('ascii', 8, 12) !== 'WAVE' || wav.readUInt32LE(40) !== size - 44) return json(res, 400, {});
    files.set(pathname, wav);
    sessions.set(session, files);
    cache.bytes += size;
    return json(res, 201, {});
  } finally {
    cache.busy = false;
  }
}

const audioUrl = /^\/__muse_sync\/assets\/([a-f0-9]{64})\.(wav|flac)$/;

async function previewAudio(req, res, pathname, cache) {
  const match = audioUrl.exec(pathname);
  if (!match) return json(res, 404, {});
  if (req.method === 'HEAD' || req.method === 'GET') {
    const data = cache.assets.get(pathname);
    if (!data) return json(res, 404, {});
    res.writeHead(200, { 'Content-Type': 'audio/' + match[2], 'Content-Length': data.length, 'Cache-Control': 'no-store' });
    return res.end(req.method === 'GET' ? data : undefined);
  }
  const size = Number(req.headers['content-length']);
  if (req.method !== 'PUT' || req.headers['content-type'] !== 'audio/' + match[2]) return json(res, 415, {});
  if (!Number.isSafeInteger(size) || size < 12 || size > 128 * 1024 ** 2) return json(res, 413, {});
  if (cache.busy) return json(res, 409, {});
  if (cache.assets.has(pathname)) return json(res, 200, {});
  if (cache.assetBytes + size > MAX_PREVIEW_BYTES) return json(res, 413, {});
  cache.busy = true;
  try {
    const bytes = Buffer.alloc(size);
    const hash = createHash('sha256');
    let offset = 0;
    for await (const chunk of req) {
      hash.update(chunk);
      offset += chunk.copy(bytes, offset);
    }
    if (offset !== size || hash.digest('hex') !== match[1]) return json(res, 400, {});
    cache.assets.set(pathname, bytes);
    cache.assetBytes += size;
    return json(res, 201, {});
  } finally {
    cache.busy = false;
  }
}

function handleSync(req, res, pathname, clients, cache) {
  if (!allowedSyncRequest(req)) {
    json(res, 403, { error: 'Loopback requests only' });
    return;
  }
  if (pathname === SYNC_PATH + 'status' && req.method === 'GET') return json(res, 200, { clientCount: clients.size });
  if (pathname.startsWith(SYNC_PATH + 'assets/')) return previewAudio(req, res, pathname, cache);
  if (pathname.startsWith(SYNC_PATH + 'stems/')) return previewFile(req, res, pathname, cache);
  if (pathname === SYNC_PATH + 'events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.write(': connected\n\n');
    if (cache.lastSync) res.write('event: sync\ndata: ' + JSON.stringify(cache.lastSync) + '\n\n');
    clients.add(res);
    const ping = setInterval(() => {
      if (res.writableLength > MAX_SYNC_BYTES) res.destroy();
      else res.write(': ping\n\n');
    }, 15000);
    ping.unref();
    res.once('close', () => {
      clearInterval(ping);
      clients.delete(res);
    });
    return;
  }
  if (pathname !== SYNC_PATH + 'push' || req.method !== 'POST') {
    json(res, 404, { error: 'Unknown sync endpoint' });
    return;
  }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    json(res, 415, { error: 'Expected application/json' });
    return;
  }
  if (Number(req.headers['content-length']) > MAX_SYNC_BYTES) {
    json(res, 413, { error: 'Sync request exceeds 16 MiB' });
    return;
  }
  let size = 0;
  let chunks = [];
  req.on('data', chunk => {
    if (!chunks) return;
    size += chunk.length;
    if (size > MAX_SYNC_BYTES) {
      chunks = null;
      json(res, 413, { error: 'Sync request exceeds 16 MiB' });
    } else chunks.push(chunk);
  });
  req.on('end', () => {
    if (!chunks) return;
    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks, size));
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error();
      const { project, play, seekBar } = payload;
      if (project !== undefined) validateProjectV2(project);
      if (payload.externalStemUrls !== undefined) {
        for (const [id, url] of Object.entries(payload.externalStemUrls)) {
          const session = stemUrl.exec(url)?.[1];
          if (!cache.sessions.get(session)?.has(url) || !project?.tracks.some(t => t.id === id)) throw new Error();
        }
      }
      if (play !== undefined && typeof play !== 'boolean') throw new Error();
      if (seekBar !== undefined && (!Number.isSafeInteger(seekBar) || seekBar < 1)) throw new Error();
    } catch {
      json(res, 400, { error: 'Invalid preview sync payload' });
      return;
    }
    let clientCount = 0;
    cache.lastSync = { ...payload, play: false };
    cache.lastStemSession = Object.values(payload.externalStemUrls ?? {})
      .map(url => stemUrl.exec(url)?.[1])
      .find(Boolean) ?? null;
    const event = 'event: sync\ndata: ' + JSON.stringify(payload) + '\n\n';
    for (const client of clients) {
      if (client.destroyed || client.writableEnded) continue;
      if (client.writableLength > MAX_SYNC_BYTES) {
        client.destroy();
        continue;
      }
      client.write(event);
      clientCount++;
    }
    json(res, 200, { connected: clientCount > 0, clientCount });
  });
  req.on('error', () => res.destroy());
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.sfz': 'text/plain; charset=utf-8',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

export function createDevServer(rootDir = ROOT_DIR, { stemFiles = new Map(), assetFiles = new Map() } = {}) {
  const clients = new Set();
  const cache = { assets: new Map(), assetBytes: 0, sessions: new Map(), bytes: 0, busy: false,
    lastSync: null, lastStemSession: null };
  return http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://localhost');
      const asset = reqUrl.pathname.startsWith('/__muse_assets/');
      if (asset || reqUrl.pathname.startsWith('/__muse_stems/')) {
        const file = (asset ? assetFiles : stemFiles).get(reqUrl.pathname);
        if (!allowedSyncRequest(req) || req.method !== 'GET' || !file) return json(res, 404, {});
        const { size } = await fs.stat(file);
        res.writeHead(200, { 'Content-Type': reqUrl.pathname.endsWith('.flac') ? 'audio/flac' : 'audio/wav', 'Content-Length': size, 'Cache-Control': 'no-store' });
        await pipeline(createReadStream(file), res);
        return;
      }
      if (reqUrl.pathname.startsWith(SYNC_PATH)) {
        await handleSync(req, res, reqUrl.pathname, clients, cache);
        return;
      }
      if (reqUrl.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      const relPath = decodeURIComponent(reqUrl.pathname === '/' ? '/index.html' : reqUrl.pathname);
      const safePath = path.resolve(rootDir, '.' + relPath);
      const relative = path.relative(rootDir, safePath);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      const stat = await fs.stat(safePath);
      const filePath = stat.isDirectory() ? path.join(safePath, 'index.html') : safePath;
      const ext = path.extname(filePath).toLowerCase();
      const body = await fs.readFile(filePath);
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        ...(ext === '.html' && { 'Server-Timing': 'muse-sync' }),
      });
      res.end(body);
    } catch (err) {
      if (res.headersSent) return res.destroy();
      const status = err?.code === 'ENOENT' ? 404 : 500;
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(status === 404 ? 'Not Found' : 'Internal Server Error');
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const server = createDevServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`muse-daw dev server running at http://localhost:${port}`);
  });
}
