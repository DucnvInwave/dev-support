import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMcpConfig } from '../server/mcp/config.mjs';
import { createDiscovery, readDiscovery } from '../server/mcp/discovery.mjs';

const temp = async t => { const dir = await mkdtemp(path.join(tmpdir(), 'devkit-mcp-config-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; };

test('MCP is off by default and its token survives a restart', async t => {
  const file = path.join(await temp(t), 'mcp.json');
  const first = await createMcpConfig({ file });
  assert.equal(first.enabled, false);
  assert.deepEqual(first.snapshot(), { enabled: false, allow: { control: false, external: false } });
  assert.match(first.token, /^[a-f0-9]{64}$/);
  assert.equal(first.allowed('read'), true);
  assert.equal(first.allowed('control'), false);
  const second = await createMcpConfig({ file });
  assert.equal(second.token, first.token);
});

test('token check rejects missing, wrong and differently sized values', async t => {
  const config = await createMcpConfig({ file: path.join(await temp(t), 'mcp.json') });
  assert.equal(config.checkAuthorization(`Bearer ${config.token}`), true);
  for (const value of [undefined, '', config.token, `Bearer ${'0'.repeat(64)}`, `Bearer ${config.token}0`, `Bearer ${config.token.slice(1)}`, `Basic ${config.token}`]) assert.equal(config.checkAuthorization(value), false, String(value));
});

test('rotating the token invalidates the old one; updates are validated and persisted', async t => {
  const file = path.join(await temp(t), 'mcp.json');
  const config = await createMcpConfig({ file });
  const old = config.token;
  const fresh = await config.rotateToken();
  assert.notEqual(fresh, old);
  assert.equal(config.checkAuthorization(`Bearer ${old}`), false);
  assert.equal(config.checkAuthorization(`Bearer ${fresh}`), true);
  await config.update({ enabled: true, allow: { control: true } });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { enabled: true, token: fresh, allow: { control: true, external: false } });
  for (const bad of [null, [], { enabled: 'yes' }, { allow: { delete: true } }, { allow: { control: 1 } }, { token: 'x' }, { rotateToken: false }]) await assert.rejects(config.update(bad), /không hợp lệ/, JSON.stringify(bad));
  assert.equal((await createMcpConfig({ file })).allowed('control'), true);
});

test('a corrupt mcp.json falls back to safe defaults', async t => {
  const file = path.join(await temp(t), 'mcp.json');
  await writeFile(file, '{ broken');
  const config = await createMcpConfig({ file });
  assert.equal(config.enabled, false);
  assert.match(config.token, /^[a-f0-9]{64}$/);
});

test('discovery file: one Devkit never removes the file another Devkit wrote', async t => {
  const file = path.join(await temp(t), 'nested', 'mcp-endpoint.json');
  const a = createDiscovery({ file, instance: 'a'.repeat(32), version: '1.0.0' });
  const b = createDiscovery({ file, instance: 'b'.repeat(32), version: '1.0.0' });
  await a.publish({ url: 'http://127.0.0.1:3210/mcp', token: 'x' });
  assert.equal((await readDiscovery(file)).instance, 'a'.repeat(32));
  await b.publish({ url: 'http://127.0.0.1:3211/mcp', token: 'y' });
  await a.withdraw();
  const current = await readDiscovery(file);
  assert.equal(current.url, 'http://127.0.0.1:3211/mcp');
  await b.withdraw();
  await assert.rejects(access(file));
});

test('discovery reader ignores files that do not point at this machine', async t => {
  const file = path.join(await temp(t), 'mcp-endpoint.json');
  await writeFile(file, JSON.stringify({ url: 'http://evil.example/mcp', token: 'x' }));
  assert.equal(await readDiscovery(file), null);
  assert.equal(await readDiscovery(path.join(path.dirname(file), 'missing.json')), null);
});
