import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export function startClient(t, overrides = {}) {
  // Keep the default browser tests independent of the developer's local MCP selection.
  const env = { ...process.env, MUSE_AUDIO_BACKEND: undefined, ...overrides };
  const server = fileURLToPath(new URL('../mcp/server.mjs', import.meta.url));
  const child = spawn(process.execPath, [server], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
  const responses = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const closed = once(child, 'close');
  let stderr = '';
  let id = 0;
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
      assert.deepEqual(await closed, [0, null], stderr);
    } finally {
      clearTimeout(timer);
    }
  });

  const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  async function request(method, params) {
    send({ id: ++id, method, params });
    const line = await responses.next();
    assert.equal(line.done, false, stderr);
    const response = JSON.parse(line.value);
    assert.equal(response.jsonrpc, '2.0');
    assert.equal(response.id, id);
    assert.equal(response.error, undefined, JSON.stringify(response));
    return response.result;
  }
  async function call(name, args) {
    const result = await request('tools/call', { name, arguments: args });
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  return { send, request, call };
}
