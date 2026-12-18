import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { startDevkit } from './helpers/devkit-server.mjs';

const exists = file => access(file).then(() => true, () => false);
const waitFor = async (check, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return true; await new Promise(resolve => setTimeout(resolve, 50)); } return false; };

test('/api/mcp: off by default, changes need the UI token, discovery file follows the switch', async t => {
  const { base, temp, discovery, admin } = await startDevkit(t);
  const state = await fetch(base + '/api/mcp').then(r => r.json());
  assert.equal(state.enabled, false);
  assert.deepEqual(state.allow, { control: false, external: false });
  assert.equal(state.endpoint, `${base}/mcp`);
  assert.equal(await exists(discovery), false, 'no discovery file while MCP is off');

  assert.equal((await admin({ enabled: true }, { 'X-Devkit-Token': '' })).status, 403);
  assert.equal((await admin({ enabled: true }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await admin({ enabled: 'yes' })).status, 400);
  const enabled = await admin({ enabled: true }).then(r => r.json());
  assert.equal(enabled.enabled, true);
  const published = JSON.parse(await readFile(discovery, 'utf8'));
  assert.equal(published.url, `${base}/mcp`);
  assert.equal(published.token, state.token);

  // Saving unrelated settings must not reset MCP (POST /api/settings rewrites settings.json).
  const { token } = await fetch(base + '/api/session').then(r => r.json());
  const saved = await fetch(base + '/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Devkit-Token': token }, body: JSON.stringify({ sdkRoot: '', adbPath: 'C:/adb.exe', firebasePath: '', appId: '1:123:android:abc' }) });
  assert.equal(saved.status, 200);
  assert.equal((await fetch(base + '/api/mcp').then(r => r.json())).enabled, true);
  assert.equal(JSON.parse(await readFile(path.join(temp, 'mcp.json'), 'utf8')).enabled, true);

  const rotated = await admin({ rotateToken: true }).then(r => r.json());
  assert.notEqual(rotated.token, state.token);
  assert.equal(JSON.parse(await readFile(discovery, 'utf8')).token, rotated.token);

  await admin({ enabled: false });
  assert.equal(await exists(discovery), false, 'turning MCP off removes the discovery file');
});

test('stopping Devkit from a terminal removes its discovery file', { skip: process.platform === 'win32' && 'Windows cannot deliver SIGINT to a child process' }, async t => {
  const { discovery, child, closed } = await startDevkit(t, { mcp: { enabled: true } });
  assert.ok(await waitFor(() => exists(discovery)));
  child.kill('SIGINT');
  assert.equal(await closed, 0);
  assert.equal(await exists(discovery), false);
});

test('/mcp: Host, Origin, on/off switch and Bearer token are checked before any tool runs', async t => {
  const { base, port, admin } = await startDevkit(t);
  const { token } = await fetch(base + '/api/mcp').then(r => r.json());
  const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } };
  const call = (message, headers = {}) => fetch(base + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, ...headers }, body: typeof message === 'string' ? message : JSON.stringify(message) });

  const off = await call(initialize);
  assert.equal(off.status, 403);
  assert.match((await off.json()).error.message, /MCP đang tắt\. Bật trong Devkit → MCP Server\./);
  await admin({ enabled: true });

  assert.equal((await call(initialize, { Origin: 'https://evil.example' })).status, 403, 'foreign origin is rejected even with the token');
  assert.equal((await call(initialize, { Authorization: '' })).status, 401);
  assert.equal((await call(initialize, { Authorization: `Bearer ${'0'.repeat(64)}` })).status, 401);
  const http = await import('node:http');
  const rebinding = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { Host: `evil.example:${port}`, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end(JSON.stringify(initialize));
  });
  assert.equal(rebinding, 403, 'DNS rebinding: unknown Host is rejected');
  assert.equal((await fetch(base + '/mcp', { headers: { Authorization: `Bearer ${token}` } })).status, 405);
  assert.equal((await fetch(base + '/mcp', { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })).status, 405);
  assert.equal((await call('{ broken')).status, 400);
  assert.equal((await call('x'.repeat(70 * 1024))).status, 413);

  const ok = await call(initialize);
  assert.equal(ok.status, 200);
  const { result } = await ok.json();
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(result.serverInfo.name, 'devkit');
  assert.equal(result.serverInfo.version, version);
  assert.equal((await call({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  assert.equal((await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' }).then(r => r.json())).result.tools.length, 16);
  // The UI session token is not an MCP token, and the MCP token does not unlock /api writes.
  const { token: uiToken } = await fetch(base + '/api/session').then(r => r.json());
  assert.equal((await call(initialize, { Authorization: `Bearer ${uiToken}` })).status, 401);
  assert.equal((await fetch(base + '/api/jobs', { method: 'DELETE', headers: { 'X-Devkit-Token': token } })).status, 403);
});

test('MCP has its own page (not inside Settings) with its script and tool guide', async t => {
  const { base } = await startDevkit(t);
  const page = await fetch(base + '/').then(r => r.text());
  assert.match(page, /data-view="mcp"[^>]*>.*MCP Server/, 'menu item');
  const settings = page.slice(page.indexOf('id="settings-view"'));
  const mcpView = page.slice(page.indexOf('id="mcp-view"'), page.indexOf('id="settings-view"'));
  assert.ok(mcpView.includes('id="mcp-settings"') && mcpView.includes('id="mcp-tool-groups"'), 'MCP controls and tool guide live in #mcp-view');
  assert.ok(!settings.slice(0, settings.indexOf('</section>')).includes('mcp-'), 'Settings no longer contains MCP');
  const state = await fetch(base + '/api/mcp').then(r => r.json());
  assert.equal(state.tools.length, 16);
  assert.ok(state.tools.every(tool => tool.example && tool.description && !tool.description.startsWith('[')));
  assert.deepEqual(state.tools.find(tool => tool.name === 'job_get').params.map(param => [param.name, param.required]), [['job_id', true], ['tail_lines', false]]);
  assert.equal(state.resources.length, 2);
  for (const id of ['mcp-settings', 'mcp-enabled', 'mcp-allow-control', 'mcp-allow-external', 'mcp-claude', 'mcp-codex', 'mcp-rotate', 'mcp-activity-rows']) assert.match(page, new RegExp(`id="${id}"`), id);
  const script = await fetch(base + '/mcp-ui.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/);
  const app = await fetch(base + '/app.js').then(r => r.text());
  assert.match(app, /job\.origin === 'mcp'/, 'history rows label MCP jobs');
  assert.match(await fetch(base + '/perf-ui.js').then(r => r.text()), /meta\.origin === 'mcp'/, 'perf sessions label MCP sessions');
});
