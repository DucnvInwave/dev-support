import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const freePort = async () => { const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const { port } = server.address(); await new Promise(resolve => server.close(resolve)); return port; };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function startServer(t, env = {}) {
  const temp = await mkdtemp(path.join(tmpdir(), 'devkit-perf-api-'));
  const port = await freePort();
  if (env.settings) await writeFile(path.join(temp, 'settings.json'), JSON.stringify(env.settings));
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd, windowsHide: true, env: { ...process.env, PORT: String(port), DEVKIT_DATA_DIR: temp, DEVKIT_PERF_MOCK: '1', ...env.vars }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => { const closed = new Promise(resolve => child.once('close', resolve)); child.kill(); await closed; await rm(temp, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('Server startup timed out')), 10000); child.once('error', reject); child.stdout.on('data', chunk => { if (String(chunk).includes('Open http://')) { clearTimeout(timer); resolve(); } }); });
  const base = `http://127.0.0.1:${port}`;
  const { token, settings } = await fetch(base + '/api/session').then(r => r.json());
  const call = (route, { method = 'GET', data, auth = true } = {}) => fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(auth ? { 'X-Devkit-Token': token } : {}) }, body: data === undefined ? undefined : JSON.stringify(data) });
  return { base, call, temp, settings, token };
}

test('perf API: record with the mock adapter, mark, stop, export and delete', { timeout: 30000 }, async t => {
  const { base, call, temp } = await startServer(t);
  for (const file of ['/perf-tools.js', '/perf-ui.js', '/perf-chart.js', '/perf-logs.js']) assert.equal((await fetch(base + file)).status, 200, file);
  const page = await fetch(base).then(r => r.text());
  assert.match(page, /Check performance/);
  // Android Monitor and Check performance sit together under the Analysis group in the sidebar.
  assert.match(page, /id="nav-group-analysis" aria-expanded="true"><span>Analysis<\/span>[\s\S]*?<\/button>\s*<button class="nav-item" data-view="monitor">[\s\S]*?data-view="perf"[\s\S]*?<\/div>/);

  const devices = await call('/api/perf/devices').then(r => r.json());
  const ios = devices.platforms.find(item => item.platform === 'ios');
  assert.ok(ios.tools.checks.some(check => check.key === 'python'), 'iOS reports the Python check');
  const mock = devices.platforms.find(item => item.platform === 'mock');
  assert.equal(mock.devices[0].id, 'mock-device-0001');
  assert.equal(mock.devices[0].shortId, 'mock…0001');

  const params = 'platform=mock&device=mock-device-0001';
  assert.equal((await call(`/api/perf/check?${params}`).then(r => r.json())).ready, true);
  assert.ok((await call(`/api/perf/apps?${params}`).then(r => r.json())).apps.length >= 1);
  const notRunning = await call(`/api/perf/resolve?${params}&bundle=com.example.other`);
  assert.equal(notRunning.status, 400); assert.equal((await notRunning.json()).code, 'APP_NOT_RUNNING');
  assert.equal((await call(`/api/perf/resolve?${params}&bundle=-rf.x`)).status, 400);
  assert.equal((await call(`/api/perf/resolve?platform=windows&device=x&bundle=com.a.b`).then(r => r.json())).code, 'INVALID_INPUT');

  const startBody = { platform: 'mock', device: 'mock-device-0001', bundle: 'com.amanotes.pamadancingroad', note: 'Gameplay' };
  assert.equal((await call('/api/perf/start', { method: 'POST', data: startBody, auth: false })).status, 403, 'write requests need the session token');
  const started = await call('/api/perf/start', { method: 'POST', data: startBody }).then(r => r.json());
  assert.equal(started.active, true);
  assert.equal(started.session.deviceId, undefined);
  const second = await call('/api/perf/start', { method: 'POST', data: startBody });
  assert.equal(second.status, 409);

  await wait(2600);
  const marker = await call('/api/perf/marker', { method: 'POST', data: { label: '=HYPERLINK("x")' } }).then(r => r.json());
  assert.equal(marker.type, 'marker');
  const live = await call('/api/perf/live?after=0').then(r => r.json());
  assert.ok(live.samples.length >= 3, `samples: ${live.samples.length}`);
  assert.ok(live.metrics['process.cpu'].count >= 1);
  const later = await call(`/api/perf/live?after=${live.samples.at(-1).seq}&afterEvent=${live.events.at(-1).id}`).then(r => r.json());
  assert.ok(later.samples.every(sample => sample.seq > live.samples.at(-1).seq));

  const sessionId = started.session.id;
  assert.equal((await call(`/api/perf/session?id=${sessionId}`, { method: 'DELETE' })).status, 409, 'a recording session cannot be deleted');
  const stopped = await call('/api/perf/stop', { method: 'POST', data: {} }).then(r => r.json());
  assert.equal(stopped.session.status, 'completed');
  assert.ok(stopped.session.summary['process.cpu'].validCount >= 2);
  assert.equal((await call('/api/perf/stop', { method: 'POST', data: {} }).then(r => r.json())).session.id, sessionId, 'stop is idempotent');

  const list = await call('/api/perf/sessions').then(r => r.json());
  assert.equal(list.sessions[0].id, sessionId);
  assert.equal(list.sessions[0].deviceId, undefined);

  const csv = await call(`/api/perf/export?id=${sessionId}&format=csv`);
  assert.match(csv.headers.get('content-disposition'), /^attachment; filename="com\.amanotes\.pamadancingroad-[\w-]+\.csv"$/);
  const csvBytes = Buffer.from(await csv.arrayBuffer());
  assert.equal(csvBytes.subarray(0, 3).toString('hex'), 'efbbbf', 'UTF-8 BOM so Excel reads Vietnamese text');
  const csvText = csvBytes.subarray(3).toString('utf8');
  assert.ok(csvText.startsWith('kind,seq,elapsed_ms'));
  assert.ok(csvText.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(!csvText.includes('mock-device-0001'));
  const exported = await call(`/api/perf/export?id=${sessionId}&format=json`).then(r => r.json());
  assert.equal(exported.schemaVersion, 1);
  assert.equal(exported.session.deviceId, undefined);
  assert.equal(exported.samples.length, stopped.session.sampleCount);
  assert.equal((await call(`/api/perf/export?id=${sessionId}&format=xml`)).status, 400);

  for (const bad of ['..%2F..%2Fsettings', 'abc', '']) assert.equal((await call(`/api/perf/session?id=${bad}`)).status, 400, bad);
  assert.equal((await call(`/api/perf/session?id=${sessionId}`, { method: 'DELETE', auth: false })).status, 403);
  assert.equal((await call(`/api/perf/session?id=${sessionId}`, { method: 'DELETE' })).status, 200);
  assert.equal((await call(`/api/perf/session?id=${sessionId}`)).status, 404);
  assert.deepEqual(await readdir(path.join(temp, 'perf-sessions')), []);
});

test('perf API: settings keep working for old clients and validate new fields', { timeout: 20000 }, async t => {
  const { call, settings } = await startServer(t, { settings: { sdkRoot: '', adbPath: '', firebasePath: '', appId: '1:528923424982:android:46195f809d709f94' } });
  assert.deepEqual(settings.perf, { intervalMs: 1000, reconnectTimeoutMs: 30000 });
  assert.equal(settings.pmd3Path, '');
  const old = { sdkRoot: '', adbPath: '', firebasePath: '', appId: '1:528923424982:android:46195f809d709f94' };
  assert.equal((await call('/api/settings', { method: 'POST', data: old })).status, 200, 'an old client without perf fields can still save');
  const saved = await call('/api/settings', { method: 'POST', data: { ...old, pmd3Path: '/opt/homebrew/bin/python3', perf: { intervalMs: 2000, reconnectTimeoutMs: 60000 } } }).then(r => r.json());
  assert.deepEqual(saved.perf, { intervalMs: 2000, reconnectTimeoutMs: 60000 });
  assert.equal(saved.pmd3Path, '/opt/homebrew/bin/python3');
  assert.equal((await call('/api/settings', { method: 'POST', data: old }).then(r => r.json())).perf.intervalMs, 2000, 'omitted perf settings are kept');
  for (const data of [{ ...old, pmd3Path: 'a\nb' }, { ...old, pmd3Path: 'x'.repeat(2049) }, { ...old, perf: { intervalMs: 100 } }, { ...old, perf: { reconnectTimeoutMs: 999999 } }, { ...old, perf: 'fast' }]) assert.equal((await call('/api/settings', { method: 'POST', data })).status, 400, JSON.stringify(data).slice(0, 80));
});

test('perf API: stopping Devkit saves the running session', { timeout: 30000 }, async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'devkit-perf-shutdown-'));
  try {
    const port = await freePort();
    const script = `
      const server = await import(${JSON.stringify(new URL('../server/index.mjs', import.meta.url).href)});
      const { url } = await server.ready;
      const { token } = await fetch(url + '/api/session').then(r => r.json());
      const response = await fetch(url + '/api/perf/start', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Devkit-Token': token }, body: JSON.stringify({ platform: 'mock', device: 'mock-device-0001', bundle: 'com.amanotes.pamadancingroad' }) });
      if (!response.ok) throw new Error(await response.text());
      await new Promise(resolve => setTimeout(resolve, 1600));
      await server.stopServer();
      console.log('STOPPED');`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd, windowsHide: true, env: { ...process.env, PORT: String(port), DEVKIT_DATA_DIR: temp, DEVKIT_PERF_MOCK: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
    const code = await new Promise(resolve => child.once('close', resolve));
    assert.equal(code, 0, output); assert.match(output, /STOPPED/);
    const [id] = await readdir(path.join(temp, 'perf-sessions'));
    const meta = JSON.parse(await readFile(path.join(temp, 'perf-sessions', id, 'session.json'), 'utf8'));
    assert.equal(meta.status, 'completed'); assert.equal(meta.endReason, 'SHUTDOWN');
    assert.ok(meta.sampleCount >= 1);
  } finally { await rm(temp, { recursive: true, force: true }); }
});
