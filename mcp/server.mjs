import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { serverConfig } from './server-config.mjs';
import { SessionStore } from './session-store.mjs';
import { createToolHandler } from './tools/index.mjs';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

async function serve(input, output, { backend, tools }) {
  const store = new SessionStore();
  const callTool = createToolHandler(store, backend, tools);
  const lines = createInterface({ input, crlfDelay: Infinity });
  const send = async payload => {
    if (!output.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n')) {
      await once(output, 'drain');
    }
  };

  async function dispatch(message) {
    if (message.method !== 'tools/call' && message.method !== 'initialize' &&
        message.method !== 'tools/list' && message.method !== 'ping') {
      return { error: { code: -32601, message: 'Method not found' } };
    }
    const { method, params = {} } = message;
    if (!object(params)) return { error: { code: -32602, message: 'Invalid params' } };
    switch (method) {
      case 'initialize':
        if (typeof params.protocolVersion !== 'string') {
          return { error: { code: -32602, message: 'Expected protocolVersion' } };
        }
        return { result: {
          protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'muse-daw-mcp', version: '0.2.0' },
        } };
      case 'ping':
        return { result: {} };
      case 'tools/list':
        return { result: { tools } };
      case 'tools/call': {
        if (typeof params.name !== 'string' || !params.name) {
          return { error: { code: -32602, message: 'Expected a tool name' } };
        }
        try {
          // MCP text carries JSON on all supported protocol versions, including 2024-11-05.
          const result = await callTool(params.name, params.arguments);
          return { result: { content: [{ type: 'text', text: JSON.stringify(result) }] } };
        } catch (error) {
          return { result: { isError: true, content: [{ type: 'text', text: error.message }] } };
        }
      }
    }
  }

  const stop = () => lines.close();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    // A single reader serializes edits, analysis, exports, and snapshot operations.
    for await (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        await send({ id: null, error: { code: -32700, message: 'Parse error' } });
        continue;
      }
      const hasId = object(message) && Object.hasOwn(message, 'id');
      const validId = !hasId || message.id === null || typeof message.id === 'string' ||
        Number.isFinite(message.id);
      if (!object(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || !validId) {
        await send({ id: null, error: { code: -32600, message: 'Invalid Request' } });
      } else if (hasId) {
        await send({ id: message.id, ...await dispatch(message) });
      }
      // Notifications, including notifications/initialized, receive no response.
    }
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    await store.dispose();
    await backend.dispose();
    input.pause();
  }
}

try {
  await serve(process.stdin, process.stdout, serverConfig(process.env.MUSE_AUDIO_BACKEND));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
