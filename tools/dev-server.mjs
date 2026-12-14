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

function handleSync(req, res, pathname, clients) {
  if (!allowedSyncRequest(req)) {
    json(res, 403, { error: 'Loopback requests only' });
    return;
  }
  if (pathname === SYNC_PATH + 'events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.write(': connected\n\n');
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
      if (play !== undefined && typeof play !== 'boolean') throw new Error();
      if (seekBar !== undefined && (!Number.isSafeInteger(seekBar) || seekBar < 1)) throw new Error();
    } catch {
      json(res, 400, { error: 'Invalid preview sync payload' });
      return;
    }
    let clientCount = 0;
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

export function createDevServer(rootDir = ROOT_DIR, { stemFiles = new Map() } = {}) {
  const clients = new Set();
  return http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://localhost');
      if (reqUrl.pathname.startsWith('/__muse_stems/')) {
        const file = stemFiles.get(reqUrl.pathname);
        if (!allowedSyncRequest(req) || req.method !== 'GET' || !file) return json(res, 404, {});
        const { size } = await fs.stat(file);
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': size, 'Cache-Control': 'no-store' });
        await pipeline(createReadStream(file), res);
        return;
      }
      if (reqUrl.pathname.startsWith(SYNC_PATH)) {
        handleSync(req, res, reqUrl.pathname, clients);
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
