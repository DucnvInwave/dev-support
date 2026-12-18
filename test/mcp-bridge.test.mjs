import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDevkit } from './helpers/devkit-server.mjs';

const bridgePath = fileURLToPath(new URL('../server/mcp-bridge.mjs', import.meta.url));

/** Runs the bridge as a client would: newline-delimited JSON-RPC over stdio. */
function startBridge(t, discovery, { command = process.execPath, env = {} } = {}) {
  const child = spawn(command, [bridgePath], { windowsHide: true, env: { ...process.env, DEVKIT_MCP_DISCOVERY: discovery, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  const waiting = new Map(), lines = [];
  child.stdout.setEncoding('utf8').on('data', text => {
    stdout += text;
    let index;
    while ((index = stdout.indexOf('\n')) >= 0) {
      const line = stdout.slice(0, index); stdout = stdout.slice(index + 1);
      lines.push(line);
      const message = JSON.parse(line); // throws on anything that is not JSON-RPC
      waiting.get(message.id)?.(message); waiting.delete(message.id);
    }
  });
  child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
  const closed = new Promise(resolve => child.once('close', resolve));
  t.after(async () => { child.stdin.end(); child.kill(); await closed; });
  let next = 1;
  const request = (method, params) => {
    const id = next++;
    const reply = new Promise((resolve, reject) => { waiting.set(id, resolve); setTimeout(() => reject(new Error(`No reply to ${method}`)), 15000).unref(); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return reply;
  };
  const notify = method => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  return { request, notify, lines, stderr: () => stderr, child, closed };
}
const init = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } };

test('bridge without Devkit: initialize and tools/list work, tool calls explain what to do, stdout stays JSON', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'devkit-bridge-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const bridge = startBridge(t, path.join(dir, 'missing.json'));
  const initialized = await bridge.request('initialize', init);
  assert.equal(initialized.result.serverInfo.name, 'devkit');
  bridge.notify('notifications/initialized');
  assert.equal((await bridge.request('tools/list')).result.tools.length, 16);
  const call = await bridge.request('tools/call', { name: 'devkit_status', arguments: {} });
  assert.equal(call.result.isError, true);
  assert.equal(call.result.content[0].text, 'Devkit chưa chạy hoặc chưa bật MCP. Mở Devkit và bật MCP trong Cài đặt.');
  assert.equal((await bridge.request('ping')).result && true, true);
  assert.equal((await bridge.request('resources/read', { uri: 'devkit://jobs/x/log' })).error.code, -32603);
  bridge.child.stdin.write('{ not json\n');
  await new Promise(resolve => setTimeout(resolve, 100));
  for (const line of bridge.lines) assert.equal(JSON.parse(line).jsonrpc, '2.0');
  assert.equal(bridge.lines.length, 6, 'the notification got no reply; the broken line got a parse error');
});

test('bridge with a stale discovery file reports Devkit as not running', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'devkit-bridge-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'mcp-endpoint.json');
  await writeFile(file, JSON.stringify({ url: 'http://127.0.0.1:9/mcp', token: 'x', instance: 'old' }));
  const bridge = startBridge(t, file);
  const call = await bridge.request('tools/call', { name: 'jobs_list', arguments: {} });
  assert.match(call.result.content[0].text, /Devkit chưa chạy/);
  assert.match(bridge.stderr(), /Không kết nối được/);
});

test('bridge forwards to the running Devkit and follows it to a new port without restarting', async t => {
  const devkit = await startDevkit(t, { mcp: { enabled: true } });
  const dir = await mkdtemp(path.join(tmpdir(), 'devkit-bridge-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'mcp-endpoint.json');
  // First the file points at a Devkit that has since closed…
  await writeFile(file, JSON.stringify({ url: 'http://127.0.0.1:9/mcp', token: 'x', instance: 'old' }));
  const bridge = startBridge(t, file);
  await bridge.request('initialize', init);
  assert.equal((await bridge.request('tools/call', { name: 'devkit_status', arguments: {} })).result.isError, true);
  // …then Devkit opens on another port and rewrites the file.
  for (let attempt = 0; attempt < 50; attempt++) { try { await copyFile(devkit.discovery, file); break; } catch { await new Promise(resolve => setTimeout(resolve, 50)); } }
  const status = await bridge.request('tools/call', { name: 'devkit_status', arguments: {} });
  assert.equal(status.result.isError, undefined, status.result.content?.[0]?.text);
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(JSON.parse(status.result.content[0].text).devkit, version);
  const denied = await bridge.request('tools/call', { name: 'perf_stop', arguments: {} });
  assert.match(denied.result.content[0].text, /Quyền điều khiển qua MCP đang tắt/);
  // Turning MCP off: the bridge reports Devkit's own message.
  await devkit.admin({ enabled: false });
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')) }));
  const off = await bridge.request('tools/call', { name: 'devkit_status', arguments: {} });
  assert.match(off.result.content[0].text, /MCP đang tắt/);
  const activity = await fetch(devkit.base + '/api/mcp').then(r => r.json());
  assert.deepEqual(activity.activity.map(entry => [entry.tool, entry.status]), [['perf_stop', 'denied'], ['devkit_status', 'ok']]);
});
